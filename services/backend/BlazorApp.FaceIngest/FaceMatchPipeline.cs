using System.Collections.Concurrent;
using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using BlazorApp.FaceIngest.LocalEngine;

namespace BlazorApp.FaceIngest;

/// <summary>固定的人员库编号（员工库与名单库由主 API 的管理子账号维护，接收端只搜索）。</summary>
internal static class FaceGroups
{
    public const string Staff = "staff";

    public const string Unwelcome = "unwelcome";

    /// <summary>当日访客库编号 <c>v{店}_{yyyyMMdd}</c>（营业日取门店本地日期，设计第 8 节）。</summary>
    public static string Visitor(string storeCode, DateOnly businessDate)
        => string.Create(CultureInfo.InvariantCulture, $"v{storeCode}_{businessDate:yyyyMMdd}");
}

/// <summary>
/// 一张待匹配的人脸小图（来自解析器的 Face 类图片）。
/// <paramref name="CameraScore"/> 是摄像机随抓拍给出的人脸评分（海康 faceScore，0–100）；摄像机没给时为 null。
/// </summary>
internal sealed record MatchFace(int PartIndex, ReadOnlyMemory<byte> Data, int? Width, int? Height, decimal? CameraScore = null);

/// <summary>一条待匹配的抓拍。</summary>
internal sealed record MatchCapture(
    string CaptureId,
    string CameraId,
    string StoreCode,
    DateTimeOffset ReceivedAtUtc,
    string BodySha256,
    IReadOnlyList<MatchFace> Faces);

/// <summary>
/// 一条抓拍的处理结果（不含任何生物信息）。<paramref name="Evaluation"/> 是这条抓拍的判定与员工 / 访客相似度，
/// 流水线与计数在同一次往返里写成一行 FaceMatchEvaluation（2026-10-16 起 Match 与 Capture 一样留存照片与事件行，另做计数与名单比对）；
/// 为 null 表示「没有可记的判定」（重复报文、没有人脸、没开任何比对、腾讯云调用失败 / 熔断），此时不写评估行（主 API 显示为未评估）。
/// <paramref name="EvaluationStored"/> 为 false 表示评估行写失败（计数不受影响），由处理器记 Warning。
/// </summary>
internal sealed record MatchOutcome(
    bool Duplicate,
    TrafficDelta Delta,
    int UnwelcomeTasks,
    EvaluationRecord? Evaluation = null,
    bool EvaluationStored = true);

/// <summary>
/// Match 比对流水线（设计第 5、8、14.3 节；原「匹配后丢弃」，2026-10-16 起照片与记录由处理器按 Capture 口径先留存，本类只做比对）。业务口径：
/// - 同一家店的处理<b>串行</b>（每店一把锁）：相邻两条抓拍不会同时判成「新访客」而重复建人；
/// - 每张人脸只发<b>一次</b> SearchFacesReturnsByGroup，groups 按档案开关：员工排除 → staff；去重 → 当日访客库；名单 → unwelcome；
/// - 员工命中优先；去重开启且无访客命中、质量达标 → 在当日访客库建一人并计「唯一访客」，命中则计「重复」；
///   名单命中（≥ 名单阈值，且条目有效）→ 存命中图到私有 COS 并建待复核任务（NotifiedAtUtc 留空，通知由主 API 发）；
/// - 质量不达标 → 低质量计数；腾讯云调用失败 → 有限次退避重试，超限放弃这张人脸的比对并计失败；
/// - 只写计数（FaceTrafficBucket）；本类不接触本地文件，也不写事件行 / 图片行（由处理器按 Capture 口径入库）；
///   同时把这条抓拍的判定与分数随 <see cref="MatchOutcome"/> 带回（口径同 Capture 评估：只看第一张人脸），由处理器写评估行；
/// - 同摄像机短时间相同请求体哈希不重复搜索也不重复计数；员工命中后同摄像机 StaffSuppressSeconds 内的相邻抓拍直接计员工；
/// - 日志只含摄像机 / 门店 / 结果枚举 / 取整分数 / 计数，不含图片、对象键、密钥、PersonId。
/// 同一个类也承担 Capture 模式的「评估」（只记分数，不写计数桶）。
/// </summary>
internal sealed class FaceMatchPipeline
{
    /// <summary>单条报文最多处理的人脸数，防止异常报文放大腾讯云调用量（海康正常一条一张）。</summary>
    internal const int MaxFacesPerCapture = 5;

    private static readonly TimeSpan WarningLogWindow = TimeSpan.FromMinutes(2);

    private readonly FaceMatchSettings _settings;
    private readonly IFaceMatcher _matcher;
    private readonly IVisitorRegistry _registry;
    private readonly IFaceMatchStore _store;
    private readonly IUnwelcomeHitImageStore _hitImages;
    private readonly TimeProvider _timeProvider;
    private readonly ILogger<FaceMatchPipeline> _logger;
    private readonly ThrottledLogGate _logGate;
    private readonly LocalFaceEngineSet? _localEngine;
    private readonly ConcurrentDictionary<string, SemaphoreSlim> _storeLocks = new(StringComparer.Ordinal);
    private readonly ConcurrentDictionary<string, DateTimeOffset> _lastStaffHit = new(StringComparer.Ordinal);
    private readonly ConcurrentDictionary<string, DateTimeOffset> _recentBodies = new(StringComparer.Ordinal);
    private readonly ConcurrentDictionary<string, DateTimeOffset> _ensuredGroups = new(StringComparer.Ordinal);
    // 关键逻辑：熔断按引擎分开记。腾讯云欠费 / 认证失败只该暂停腾讯云的调用，不能把用本地引擎的门店一起停掉，反过来也一样。
    private readonly long[] _breakerUntilTicks = new long[Enum.GetValues<FaceEngineKind>().Length];

    public FaceMatchPipeline(
        FaceMatchSettings settings,
        IFaceMatcher matcher,
        IVisitorRegistry registry,
        IFaceMatchStore store,
        IUnwelcomeHitImageStore hitImages,
        TimeProvider timeProvider,
        ILogger<FaceMatchPipeline> logger,
        LocalFaceEngineHost localEngineHost)
    {
        // 本地引擎不可用（没配置 / 模型加载失败）时为 null，见 ResolveEngine。
        _localEngine = localEngineHost.EngineSet;
        _settings = settings;
        _matcher = matcher;
        _registry = registry;
        _store = store;
        _hitImages = hitImages;
        _timeProvider = timeProvider;
        _logger = logger;
        _logGate = new ThrottledLogGate(timeProvider, WarningLogWindow);
    }

    // ---------------------------------------------------------------- Match 模式

    /// <summary>
    /// 处理一条 Match 模式的抓拍（处理器在事件行入库成功后调用）。成功返回计数增量与判定；
    /// 失败（数据库 / COS 异常）抛异常，处理器只记日志、不重试（照片与记录已留存，重试整条会重复存图）。
    /// </summary>
    public async Task<MatchOutcome> ProcessAsync(MatchCapture capture, EffectiveStoreMode mode, CancellationToken cancellationToken)
    {
        var storeLock = _storeLocks.GetOrAdd(capture.StoreCode, static _ => new SemaphoreSlim(1, 1));
        await storeLock.WaitAsync(cancellationToken);
        try
        {
            return await ProcessLockedAsync(capture, mode, cancellationToken);
        }
        finally
        {
            storeLock.Release();
        }
    }

    private async Task<MatchOutcome> ProcessLockedAsync(MatchCapture capture, EffectiveStoreMode mode, CancellationToken cancellationToken)
    {
        var now = _timeProvider.GetUtcNow();
        var bodyKey = capture.CameraId + "|" + capture.BodySha256;
        if (_recentBodies.TryGetValue(bodyKey, out var expiresAt) && expiresAt > now)
        {
            // 中文注释：同摄像机短时间内相同请求体 = 断网续传 / 重复推送，不重复搜索、也不重复计数；
            // 也没有新的判定可记（Evaluation 为 null）。处理器侧库里「同摄像机同哈希 24 小时」的重复判定通常已先挡掉。
            return new MatchOutcome(true, new TrafficDelta(), 0);
        }

        if (ResolveEngine(capture.StoreCode, mode) is not { } engine)
        {
            return await SkipWithoutEngineAsync(capture, bodyKey, now, cancellationToken);
        }

        var thresholds = _settings.ThresholdsFor(capture.StoreCode, engine.Kind);
        var counters = new Counters();
        VisitorGroup? visitorGroup = null;
        var visitorGroupResolved = false;
        var visitorsAdded = 0;
        var unwelcomeTasks = 0;

        // 关键逻辑：抓拍记录的判定与分数只取第一张人脸（与 Capture 评估 EvaluateAsync 同一口径，海康正常一条一张）；
        // 计数仍按每张人脸累加，不受影响。第一张脸走到「调用失败」等没有判定的分支时 evaluation 保持 null。
        EvaluationRecord? evaluation = null;
        var faceIndex = -1;
        void Judge(EvaluationDecision decision, double? staffScore, double? visitScore)
        {
            if (faceIndex == 0)
            {
                evaluation = new EvaluationRecord(capture.CaptureId, ToScore(staffScore), ToScore(visitScore), decision);
            }
        }

        foreach (var face in capture.Faces.Take(MaxFacesPerCapture))
        {
            cancellationToken.ThrowIfCancellationRequested();
            faceIndex++;
            counters.Capture++;

            if (mode.StaffExclusion && IsStaffSuppressed(capture))
            {
                // 员工抑制窗口内直接计员工、不搜索，所以没有分数。
                counters.StaffMatch++;
                Judge(EvaluationDecision.Staff, null, null);
                continue;
            }

            if (!PassesBasicQualityGate(face))
            {
                counters.LowQuality++;
                Judge(EvaluationDecision.LowQuality, null, null);
                continue;
            }

            if (!PassesCameraScoreGate(face))
            {
                // 关键逻辑：摄像机评分门槛只管客流统计。照常计低质量、写低质量判定，不搜访客库、也不建当日访客库；
                // 但名单比对不受它限制——评分低的抓拍里同样有名单上的人（生产上有评分 36 的真实命中），
                // 漏一次提醒的代价比多一次比对大。所以开了名单的门店单独再搜一次名单库，命中照常建任务。
                counters.LowQuality++;
                Judge(EvaluationDecision.LowQuality, null, null);
                if (mode.Unwelcome
                    && await SearchUnwelcomeOnlyAsync(engine, capture, face, thresholds, mode.StaffExclusion, now, cancellationToken) == UnwelcomeOnlyResult.TaskCreated)
                {
                    unwelcomeTasks++;
                }

                continue;
            }

            // 先确定这张脸要搜哪些库。访客库按营业日懒创建：整条抓拍都不达标时不会白建库。
            if (mode.TrafficDedup && !visitorGroupResolved)
            {
                var resolved = await ResolveVisitorGroupAsync(engine, capture, mode, now, cancellationToken);
                visitorGroupResolved = resolved.Resolved;
                visitorGroup = resolved.Group;
                if (resolved.ApiFailed)
                {
                    counters.ApiFailure++;
                    continue;
                }
            }

            var groups = new List<string>(3);
            if (mode.StaffExclusion)
            {
                groups.Add(FaceGroups.Staff);
            }

            if (mode.Unwelcome)
            {
                groups.Add(FaceGroups.Unwelcome);
            }

            if (visitorGroup is not null)
            {
                groups.Add(visitorGroup.GroupId);
            }

            if (groups.Count == 0)
            {
                // 中文注释：档案没开任何比对，只数「抓拍数」。
                continue;
            }

            var minScore = MinimumThreshold(mode, visitorGroup is not null, thresholds);
            var search = await CallAsync(
                static (state, ct) => state.Matcher.SearchAsync(new FaceSearchRequest(state.Groups, state.Face.Data, state.MinScore), ct),
                (engine.Matcher, Groups: (IReadOnlyList<string>)groups, Face: face, MinScore: (double?)minScore),
                capture,
                engine.Kind,
                cancellationToken);
            if (search.Error is { } searchError)
            {
                RecordFailure(counters, searchError);
                // 中文注释：质量类错误与计数口径一致记「质量不足」；其余失败（瞬时超限 / 账号级 / 熔断）没有判定，不写评估行。
                if (searchError.Kind == FaceMatchErrorKind.Quality)
                {
                    Judge(EvaluationDecision.LowQuality, null, null);
                }

                continue;
            }

            var result = search.Value!;
            if (result.Status == FaceSearchStatus.NoUsableFace)
            {
                counters.LowQuality++;
                Judge(EvaluationDecision.LowQuality, null, null);
                continue;
            }

            // 分数口径同 EvaluateAsync：员工分只在开了员工排除时取，访客分只在有当日访客库时取。
            // 注意 Match 的搜索带最低阈值，低于阈值的候选腾讯云不返回，所以分数可能为空（Capture 评估不带阈值）。
            var staffScore = mode.StaffExclusion ? result.BestIn(FaceGroups.Staff)?.Score : null;
            var visitScore = visitorGroup is not null ? result.BestIn(visitorGroup.GroupId)?.Score : null;

            // 员工命中优先：员工不计入访客，也不触发名单。
            if (mode.StaffExclusion && result.BestIn(FaceGroups.Staff) is { } staffHit && staffHit.Score >= thresholds.Staff)
            {
                counters.StaffMatch++;
                _lastStaffHit[capture.CameraId] = capture.ReceivedAtUtc;
                Judge(EvaluationDecision.Staff, staffScore, visitScore);
                continue;
            }

            if (mode.Unwelcome && result.BestIn(FaceGroups.Unwelcome) is { } listHit && listHit.Score >= thresholds.Unwelcome)
            {
                if (await TryCreateUnwelcomeTaskAsync(capture, face, listHit, now, cancellationToken))
                {
                    unwelcomeTasks++;
                }
            }

            if (visitorGroup is not null)
            {
                if (result.BestIn(visitorGroup.GroupId) is { } visitHit && visitHit.Score >= thresholds.Visitor)
                {
                    counters.Repeat++;
                    Judge(EvaluationDecision.RepeatVisitor, staffScore, visitScore);
                }
                else
                {
                    // 判定跟着实际计数走：建人成功 = 新访客；建人质量不过 = 质量不足；建人调用失败 = 没有判定。
                    switch (await CreateVisitorAsync(engine, capture, face, visitorGroup.GroupId, cancellationToken))
                    {
                        case VisitorCreation.Created:
                            counters.UniqueVisitor++;
                            visitorsAdded++;
                            Judge(EvaluationDecision.NewVisitor, staffScore, visitScore);
                            break;
                        case VisitorCreation.LowQuality:
                            counters.LowQuality++;
                            Judge(EvaluationDecision.LowQuality, staffScore, visitScore);
                            break;
                        default:
                            counters.ApiFailure++;
                            break;
                    }
                }
            }
            else
            {
                // 没有访客库（未开去重 / 迟到积压抓拍）且不是员工：与 EvaluateAsync 一致记 NoMatch（名单命中不单独成判定，命中看任务表）。
                Judge(EvaluationDecision.NoMatch, staffScore, visitScore);
            }
        }

        var delta = counters.ToDelta();
        var evaluationStored = true;
        // 影子模式不写计数桶（生产那边已经计过这条抓拍），增量照样随结果带回、由处理器记到本机。
        if (!delta.IsEmpty && !_settings.ShadowEnabled)
        {
            // 关键逻辑：一条抓拍的全部计数（含访客库行的 VisitorCount）在同一个事务里写一次；
            // 评估行在同一次往返里、计数提交之后写（合并写库），它失败不影响计数。
            evaluationStored = await _store.ApplyTrafficAsync(
                new TrafficUpdate(capture.StoreCode, HourStart(capture.ReceivedAtUtc), delta, visitorGroup?.GroupId, visitorsAdded),
                evaluation,
                cancellationToken);
        }

        // 只有落库成功才登记「已处理的请求体」，失败重试时不会被当成重复而漏计。
        RememberBody(bodyKey, now);
        return new MatchOutcome(false, delta, unwelcomeTasks, evaluation, evaluationStored);
    }

    // ---------------------------------------------------------------- Capture 模式评估

    /// <summary>
    /// Capture 模式的匹配评估（设计第 13.5 节，用于阈值标定）：对这条抓拍的第一张人脸做一次搜索，
    /// 把员工库 / 当日访客库的最高分和判定写入 FaceMatchEvaluation。不写计数桶、不影响留存。
    /// 为了能得到「访客分」，判定为新访客时同样会在当日访客库建人（内部知情人员，次日整库删除）。
    /// 调用方负责吞掉这里的异常：评估失败不能影响原有入库流程。
    /// </summary>
    public async Task EvaluateAsync(MatchCapture capture, EffectiveStoreMode mode, CancellationToken cancellationToken)
    {
        var face = capture.Faces.FirstOrDefault();
        // 影子模式不写评估行（处理器在影子模式下也不会调用这里，这是兜底）。
        if (face is null || _settings.ShadowEnabled)
        {
            return;
        }

        var storeLock = _storeLocks.GetOrAdd(capture.StoreCode, static _ => new SemaphoreSlim(1, 1));
        await storeLock.WaitAsync(cancellationToken);
        try
        {
            var now = _timeProvider.GetUtcNow();
            if (ResolveEngine(capture.StoreCode, mode) is not { } engine)
            {
                // 选了本地引擎但本地引擎不可用：不评估，也不改用腾讯云。
                WarnEngineUnavailable(capture);
                return;
            }

            var thresholds = _settings.ThresholdsFor(capture.StoreCode, engine.Kind);
            if (!PassesQualityGate(face))
            {
                await _store.InsertEvaluationAsync(new EvaluationRecord(capture.CaptureId, null, null, EvaluationDecision.LowQuality), cancellationToken);
                return;
            }

            VisitorGroup? visitorGroup = null;
            if (mode.TrafficDedup)
            {
                var resolved = await ResolveVisitorGroupAsync(engine, capture, mode, now, cancellationToken);
                if (resolved.ApiFailed)
                {
                    return;
                }

                visitorGroup = resolved.Group;
            }

            var groups = new List<string>(2);
            if (mode.StaffExclusion)
            {
                groups.Add(FaceGroups.Staff);
            }

            if (visitorGroup is not null)
            {
                groups.Add(visitorGroup.GroupId);
            }

            if (groups.Count == 0)
            {
                return;
            }

            // MinScore 为 null：标定要看到所有分数，而不只是过阈值的。
            var search = await CallAsync(
                static (state, ct) => state.Matcher.SearchAsync(new FaceSearchRequest(state.Groups, state.Face.Data, null), ct),
                (engine.Matcher, Groups: (IReadOnlyList<string>)groups, Face: face),
                capture,
                engine.Kind,
                cancellationToken);
            if (search.Error is not null)
            {
                return;
            }

            var result = search.Value!;
            if (result.Status == FaceSearchStatus.NoUsableFace)
            {
                await _store.InsertEvaluationAsync(new EvaluationRecord(capture.CaptureId, null, null, EvaluationDecision.LowQuality), cancellationToken);
                return;
            }

            var staffScore = mode.StaffExclusion ? result.BestIn(FaceGroups.Staff)?.Score : null;
            var visitScore = visitorGroup is not null ? result.BestIn(visitorGroup.GroupId)?.Score : null;
            var decision = EvaluationDecision.NoMatch;
            if (staffScore is double staff && staff >= thresholds.Staff)
            {
                decision = EvaluationDecision.Staff;
            }
            else if (visitorGroup is not null)
            {
                if (visitScore is double visit && visit >= thresholds.Visitor)
                {
                    decision = EvaluationDecision.RepeatVisitor;
                }
                else
                {
                    decision = EvaluationDecision.NewVisitor;
                    await CreateVisitorAsync(engine, capture, face, visitorGroup.GroupId, cancellationToken);
                }
            }

            await _store.InsertEvaluationAsync(
                new EvaluationRecord(capture.CaptureId, ToScore(staffScore), ToScore(visitScore), decision),
                cancellationToken);
        }
        finally
        {
            storeLock.Release();
        }
    }

    // ---------------------------------------------------------------- Capture 模式名单检查

    /// <summary>
    /// Capture 模式下的名单检查（只用于内部知情人员的端到端测试，设计第 14 节）：对这条抓拍的每张人脸
    /// 只搜名单库，命中（相似度 ≥ 名单阈值，条目未过期且门店在范围内）就和 Match 一样存命中图并建复核任务。
    /// 不写计数桶、不碰员工库和访客库，也不改变 Capture 原有的留存（事件行与图片照旧）。
    /// 调用方负责吞掉这里的异常：名单检查失败不能影响原有入库流程。
    /// </summary>
    /// <returns>本条抓拍新建的复核任务数。</returns>
    public async Task<int> CheckUnwelcomeAsync(MatchCapture capture, EffectiveStoreMode mode, CancellationToken cancellationToken)
    {
        if (!mode.Unwelcome || _settings.ShadowEnabled)
        {
            return 0;
        }

        if (ResolveEngine(capture.StoreCode, mode) is not { } engine)
        {
            // 选了本地引擎但本地引擎不可用：不查名单，也不改用腾讯云。
            WarnEngineUnavailable(capture);
            return 0;
        }

        var now = _timeProvider.GetUtcNow();
        var thresholds = _settings.ThresholdsFor(capture.StoreCode, engine.Kind);
        var tasks = 0;
        foreach (var face in capture.Faces.Take(MaxFacesPerCapture))
        {
            cancellationToken.ThrowIfCancellationRequested();
            // 名单检查只看尺寸与体积，不看摄像机评分（理由见 Match 流程里评分门槛那一段）。
            if (!PassesBasicQualityGate(face))
            {
                continue;
            }

            switch (await SearchUnwelcomeOnlyAsync(engine, capture, face, thresholds, staffFirst: false, now, cancellationToken))
            {
                case UnwelcomeOnlyResult.CallFailed:
                    // 账号级 / 请求级错误已在 CallAsync 里按节流告警并熔断；这里不再继续搜这条抓拍的其余人脸。
                    return tasks;
                case UnwelcomeOnlyResult.TaskCreated:
                    tasks++;
                    break;
            }
        }

        return tasks;
    }

    /// <summary>只为名单比对做的一次搜索的结果。</summary>
    private enum UnwelcomeOnlyResult
    {
        NoTask,
        TaskCreated,
        CallFailed,
    }

    /// <summary>
    /// 只为名单比对搜一次：不搜访客库、不计数、不写判定。用名单阈值作最低分，没过阈值的候选引擎不会返回，
    /// 也就不会有任何无关分数落下来。<paramref name="staffFirst"/> 时连员工库一起搜，员工命中就不算名单命中，
    /// 与 Match 主流程「员工命中优先」一致。调用失败已在 CallAsync 里按节流告警并熔断，这里只把结果带回。
    /// </summary>
    private async Task<UnwelcomeOnlyResult> SearchUnwelcomeOnlyAsync(
        EngineBinding engine,
        MatchCapture capture,
        MatchFace face,
        StoreThresholds thresholds,
        bool staffFirst,
        DateTimeOffset now,
        CancellationToken cancellationToken)
    {
        IReadOnlyList<string> groups = staffFirst ? [FaceGroups.Staff, FaceGroups.Unwelcome] : [FaceGroups.Unwelcome];
        var minScore = staffFirst ? Math.Min(thresholds.Staff, thresholds.Unwelcome) : thresholds.Unwelcome;
        var search = await CallAsync(
            static (state, ct) => state.Matcher.SearchAsync(new FaceSearchRequest(state.Groups, state.Face.Data, state.MinScore), ct),
            (engine.Matcher, Groups: groups, Face: face, MinScore: (double?)minScore),
            capture,
            engine.Kind,
            cancellationToken);
        if (search.Error is not null)
        {
            return UnwelcomeOnlyResult.CallFailed;
        }

        var result = search.Value!;
        if (result.Status == FaceSearchStatus.NoUsableFace
            || (staffFirst && result.BestIn(FaceGroups.Staff) is { } staffHit && staffHit.Score >= thresholds.Staff))
        {
            return UnwelcomeOnlyResult.NoTask;
        }

        return result.BestIn(FaceGroups.Unwelcome) is { } listHit
            && listHit.Score >= thresholds.Unwelcome
            && await TryCreateUnwelcomeTaskAsync(capture, face, listHit, now, cancellationToken)
            ? UnwelcomeOnlyResult.TaskCreated
            : UnwelcomeOnlyResult.NoTask;
    }

    // ---------------------------------------------------------------- 引擎选择

    /// <summary>一次处理实际使用的引擎及其实现。</summary>
    private readonly record struct EngineBinding(FaceEngineKind Kind, IFaceMatcher Matcher, IVisitorRegistry Registry);

    /// <summary>
    /// 选引擎：门店档案里明确选了的（后台门店档案页）优先，否则按配置（按门店覆盖 → 全局）。
    /// 返回 null 表示「选了本地引擎，但本地引擎不可用」。
    /// 关键逻辑：这种情况绝不改用腾讯云——门店选本地引擎的意思就是人脸不出本机，
    /// 悄悄改发腾讯云会违背这个意思，而且没人会发现。宁可这段时间不比对、计入失败并告警。
    /// </summary>
    private EngineBinding? ResolveEngine(string storeCode, EffectiveStoreMode mode)
        // 影子模式下所有门店强制用本地引擎：这台机器的用途就是试本地引擎，而且它可能根本没配腾讯云。
        => (_settings.ShadowEnabled ? FaceEngineKind.Local : mode.Engine ?? _settings.EngineFor(storeCode)) switch
        {
            FaceEngineKind.Local => _localEngine is null
                ? null
                : new EngineBinding(FaceEngineKind.Local, _localEngine.Matcher, _localEngine.Registry),
            _ => new EngineBinding(FaceEngineKind.Tencent, _matcher, _registry),
        };

    /// <summary>没有可用引擎时的 Match 处理：每张人脸计一次抓拍和一次失败，不发任何比对请求，没有判定。</summary>
    private async Task<MatchOutcome> SkipWithoutEngineAsync(MatchCapture capture, string bodyKey, DateTimeOffset now, CancellationToken cancellationToken)
    {
        WarnEngineUnavailable(capture);
        var counters = new Counters();
        var faces = Math.Min(capture.Faces.Count, MaxFacesPerCapture);
        counters.Capture += faces;
        counters.ApiFailure += faces;
        var delta = counters.ToDelta();
        if (!delta.IsEmpty && !_settings.ShadowEnabled)
        {
            await _store.ApplyTrafficAsync(new TrafficUpdate(capture.StoreCode, HourStart(capture.ReceivedAtUtc), delta, null, 0), null, cancellationToken);
        }

        RememberBody(bodyKey, now);
        return new MatchOutcome(false, delta, 0);
    }

    private void WarnEngineUnavailable(MatchCapture capture)
    {
        if (_logGate.TryAcquire("engine-unavailable|" + capture.StoreCode, out var suppressed))
        {
            _logger.LogWarning(
                "Face match skipped: store is configured for the local engine but it is not available; no request was sent to any engine store={StoreCode} camera={CameraId} suppressedSinceLastLog={SuppressedCount}",
                capture.StoreCode,
                capture.CameraId,
                suppressed);
        }
    }

    // ---------------------------------------------------------------- 访客库

    private async Task<VisitorGroupResolution> ResolveVisitorGroupAsync(
        EngineBinding engine,
        MatchCapture capture,
        EffectiveStoreMode mode,
        DateTimeOffset now,
        CancellationToken cancellationToken)
    {
        TimeZoneInfo timeZone;
        try
        {
            timeZone = TimeZoneInfo.FindSystemTimeZoneById(mode.TimeZoneId ?? string.Empty);
        }
        catch (Exception ex) when (ex is TimeZoneNotFoundException or InvalidTimeZoneException)
        {
            // 策略层已校验过时区；走到这里说明系统时区库在运行中变了，保守地不用去重。
            return new VisitorGroupResolution(true, null, false);
        }

        // 营业日 = 抓拍接收时刻在门店时区的本地日期（不依赖进程所在时区）。
        var localReceived = TimeZoneInfo.ConvertTime(capture.ReceivedAtUtc, timeZone);
        var businessDate = DateOnly.FromDateTime(localReceived.DateTime);
        var deleteAfterUtc = BusinessDayDeleteAfterUtc(businessDate, timeZone);
        if (now.UtcDateTime >= deleteAfterUtc)
        {
            // 中文注释：该营业日的访客库已到删除时间（可能已被主 API 删掉）。不能再往里建人，也不能重新建库留下无人清理的库：
            // 这类迟到的积压抓拍只计抓拍数，不做去重。
            return new VisitorGroupResolution(true, null, false);
        }

        var groupId = FaceGroups.Visitor(capture.StoreCode, businessDate);
        // 关键逻辑：「已建过库」按引擎分别记。门店中途换引擎时，新引擎那边还没有这个库，必须再建一次。
        var ensuredKey = engine.Kind + "|" + groupId;
        if (!_ensuredGroups.ContainsKey(ensuredKey))
        {
            // 顺序：先登记 FaceVisitGroup 行（让主 API 的清理任务知道有这个库），再去腾讯云建库。
            // 影子模式不登记 FaceVisitGroup 行：本机的访客库到点自己删，不需要主 API 来清理。
            if (!_settings.ShadowEnabled)
            {
                await _store.EnsureVisitGroupAsync(
                    new VisitGroupRecord(groupId, capture.StoreCode, businessDate, now.UtcDateTime, deleteAfterUtc),
                    cancellationToken);
            }

            var create = await CallAsync(
                static async (state, ct) =>
                {
                    await state.Registry.CreateGroupAsync(state.GroupId, state.DeleteAfterUtc, ct);
                    return true;
                },
                (engine.Registry, GroupId: groupId, DeleteAfterUtc: deleteAfterUtc),
                capture,
                engine.Kind,
                cancellationToken);
            if (create.Error is not null)
            {
                return new VisitorGroupResolution(false, null, true);
            }

            _ensuredGroups[ensuredKey] = deleteAfterUtc;
            PruneEnsuredGroups(now);
        }

        return new VisitorGroupResolution(true, new VisitorGroup(groupId), false);
    }

    /// <summary>门店本地「营业日次日 02:00」对应的 UTC（设计第 13.3 节 FaceVisitGroup.DeleteAfterUtc）。</summary>
    internal static DateTime BusinessDayDeleteAfterUtc(DateOnly businessDate, TimeZoneInfo timeZone)
    {
        var localDeadline = businessDate.AddDays(1).ToDateTime(new TimeOnly(2, 0), DateTimeKind.Unspecified);
        // 中文注释：夏令时切换日 02:00 可能不存在（春季前移），顺延一小时；秋季 02:00 出现两次时 .NET 取标准时间那一次。
        if (timeZone.IsInvalidTime(localDeadline))
        {
            localDeadline = localDeadline.AddHours(1);
        }

        return TimeZoneInfo.ConvertTimeToUtc(localDeadline, timeZone);
    }

    private async Task<VisitorCreation> CreateVisitorAsync(EngineBinding engine, MatchCapture capture, MatchFace face, string groupId, CancellationToken cancellationToken)
    {
        var personId = BuildVisitorPersonId(capture.CaptureId, face.PartIndex);
        var create = await CallAsync(
            static async (state, ct) =>
            {
                await state.Registry.CreatePersonAsync(state.GroupId, state.PersonId, state.Face.Data, ct);
                return true;
            },
            (engine.Registry, GroupId: groupId, PersonId: personId, Face: face),
            capture,
            engine.Kind,
            cancellationToken);
        if (create.Error is null)
        {
            return VisitorCreation.Created;
        }

        return create.Error.Kind == FaceMatchErrorKind.Quality ? VisitorCreation.LowQuality : VisitorCreation.Failed;
    }

    /// <summary>
    /// 访客 PersonId：由抓拍编号与人脸序号确定性生成（不可逆哈希，不含业务标识）。
    /// 重试 / 重处理得到同一个 ID，腾讯云返回「已存在」被当成成功，不会因重试多建人。
    /// </summary>
    internal static string BuildVisitorPersonId(string captureId, int partIndex)
    {
        var hash = SHA256.HashData(Encoding.UTF8.GetBytes(string.Create(CultureInfo.InvariantCulture, $"visitor:{captureId}:{partIndex}")));
        return "vp" + Convert.ToHexStringLower(hash.AsSpan(0, 16));
    }

    private static string BuildTaskId(string captureId, int partIndex)
    {
        var hash = SHA256.HashData(Encoding.UTF8.GetBytes(string.Create(CultureInfo.InvariantCulture, $"unwelcome-task:{captureId}:{partIndex}")));
        return Convert.ToHexStringLower(hash.AsSpan(0, 16));
    }

    private void PruneEnsuredGroups(DateTimeOffset now)
    {
        // 中文注释：过了删除时间的库不会再被用到，从缓存里清掉，避免长期运行缓存无限增长。
        foreach (var pair in _ensuredGroups)
        {
            if (pair.Value.UtcDateTime < now.UtcDateTime - TimeSpan.FromDays(1))
            {
                _ensuredGroups.TryRemove(pair.Key, out _);
            }
        }
    }

    // ---------------------------------------------------------------- 名单命中

    private async Task<bool> TryCreateUnwelcomeTaskAsync(
        MatchCapture capture,
        MatchFace face,
        FaceSearchHit hit,
        DateTimeOffset now,
        CancellationToken cancellationToken)
    {
        var entry = await _store.FindUnwelcomeEntryAsync(hit.PersonId, cancellationToken);
        if (entry is null)
        {
            if (_logGate.TryAcquire("unwelcome-no-entry|" + capture.StoreCode, out var suppressed))
            {
                _logger.LogWarning(
                    "Face match list hit without a matching entry row; no task created store={StoreCode} suppressedSinceLastLog={SuppressedCount}",
                    capture.StoreCode,
                    suppressed);
            }

            return false;
        }

        // 条目已过期，或限定了其它门店：命中不建任务（主 API 会按到期 DeletePerson，这里只是兜住延迟窗口）。
        if (entry.ExpiresAtUtc <= now.UtcDateTime || !StoreScopeAllows(entry.StoreScope, capture.StoreCode))
        {
            return false;
        }

        if (_settings.ShadowEnabled)
        {
            // 关键逻辑：影子模式只记「这里会建一个复核任务」。不存命中图、不建任务——店员不能因为影子机器收到提醒。
            _logger.LogInformation(
                "Face match list hit in shadow mode (no task created, no image stored) camera={CameraId} store={StoreCode} scoreRounded={ScoreRounded}",
                capture.CameraId,
                capture.StoreCode,
                (int)Math.Round(hit.Score, MidpointRounding.AwayFromZero));
            return true;
        }

        var taskId = BuildTaskId(capture.CaptureId, face.PartIndex);
        var imageSha256 = Convert.ToHexStringLower(SHA256.HashData(face.Data.Span));
        var objectKey = await _hitImages.SaveAsync(
            new UnwelcomeHitImage(taskId, capture.StoreCode, capture.CameraId, capture.ReceivedAtUtc, face.Data, imageSha256),
            cancellationToken);
        await _store.InsertMatchTaskAsync(
            new MatchTaskRecord(
                taskId,
                capture.StoreCode,
                capture.CameraId,
                capture.ReceivedAtUtc.UtcDateTime,
                entry.EntryId,
                ToScore(hit.Score)!.Value,
                objectKey,
                now.UtcDateTime.AddDays(_settings.UnwelcomeImageRetentionDays)),
            cancellationToken);
        _logger.LogInformation(
            "Face match list hit task created camera={CameraId} store={StoreCode} scoreRounded={ScoreRounded}",
            capture.CameraId,
            capture.StoreCode,
            (int)Math.Round(hit.Score, MidpointRounding.AwayFromZero));
        return true;
    }

    /// <summary>StoreScope 是门店编码列表（分隔符容错：逗号 / 分号 / 竖线 / 空白 / JSON 括号引号）；空表示不限制。</summary>
    internal static bool StoreScopeAllows(string? storeScope, string storeCode)
    {
        if (string.IsNullOrWhiteSpace(storeScope))
        {
            return true;
        }

        var tokens = storeScope.Split([',', ';', '|', ' ', '\t', '\r', '\n', '[', ']', '"', '\''], StringSplitOptions.RemoveEmptyEntries);
        return tokens.Any(token => string.Equals(token, storeCode, StringComparison.OrdinalIgnoreCase));
    }

    // ---------------------------------------------------------------- 腾讯云调用：退避、熔断、分类

    /// <summary>
    /// 带有限次退避的腾讯云调用。瞬时错误 / 限频指数退避（有上限）；质量类错误不重试；
    /// 账号级错误（认证 / 欠费 / 未开通）告警、不重试，并暂停调用一段时间（熔断）；其它请求级错误告警、不重试。
    /// 成功返回值，失败返回错误；<b>取消异常原样抛出</b>。
    /// </summary>
    private async Task<ApiResult<T>> CallAsync<TState, T>(
        Func<TState, CancellationToken, Task<T>> call,
        TState state,
        MatchCapture capture,
        FaceEngineKind engine,
        CancellationToken cancellationToken)
    {
        for (var attempt = 1; ; attempt++)
        {
            var now = _timeProvider.GetUtcNow();
            if (now.UtcTicks < Interlocked.Read(ref _breakerUntilTicks[(int)engine]))
            {
                // 熔断期内不发请求（避免对同一个账号级错误反复打腾讯云），直接按失败处理。
                return new ApiResult<T>(default, new FaceMatchApiException(FaceMatchErrorKind.AccountFatal, "Local.BreakerOpen", "Call"));
            }

            try
            {
                return new ApiResult<T>(await call(state, cancellationToken), null);
            }
            catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
            {
                throw;
            }
            catch (FaceMatchApiException ex)
            {
                var retryable = ex.Kind is FaceMatchErrorKind.Transient or FaceMatchErrorKind.RateLimited;
                if (!retryable || attempt >= _settings.ApiMaxAttempts)
                {
                    HandleFinalApiError(ex, capture, attempt, engine);
                    return new ApiResult<T>(default, ex);
                }

                await Task.Delay(ComputeRetryDelay(ex.Kind, attempt), _timeProvider, cancellationToken);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                // 中文注释：接口实现抛了意料之外的异常（不是腾讯云错误）：当作请求级错误丢弃这一张，只记类型。
                var wrapped = new FaceMatchApiException(FaceMatchErrorKind.RequestFatal, "Local." + ex.GetType().Name, "Call");
                HandleFinalApiError(wrapped, capture, attempt, engine);
                return new ApiResult<T>(default, wrapped);
            }
        }
    }

    internal TimeSpan ComputeRetryDelay(FaceMatchErrorKind kind, int attempt)
    {
        var baseMs = (double)_settings.ApiRetryBaseDelayMilliseconds * (kind == FaceMatchErrorKind.RateLimited ? 4 : 1);
        var delayMs = baseMs * Math.Pow(2, Math.Clamp(attempt - 1, 0, 20));
        return TimeSpan.FromMilliseconds(Math.Min(delayMs, _settings.ApiRetryMaxDelayMilliseconds));
    }

    private void HandleFinalApiError(FaceMatchApiException error, MatchCapture capture, int attempts, FaceEngineKind engine)
    {
        if (error.Kind == FaceMatchErrorKind.Quality)
        {
            return;
        }

        var level = LogLevel.Warning;
        if (error.Kind == FaceMatchErrorKind.AccountFatal && error.Code != "Local.BreakerOpen")
        {
            // 账号级错误：升级为 Error 告警，并熔断一段时间。
            level = LogLevel.Error;
            var until = _timeProvider.GetUtcNow().AddSeconds(_settings.FatalCooldownSeconds);
            Interlocked.Exchange(ref _breakerUntilTicks[(int)engine], until.UtcTicks);
        }
        else if (error.Code == "Local.BreakerOpen")
        {
            return;
        }

        if (_logGate.TryAcquire("api|" + engine + "|" + error.Code, out var suppressed))
        {
            _logger.Log(
                level,
                "Face match API call failed and was dropped camera={CameraId} store={StoreCode} engine={Engine} kind={Kind} code={Code} attempts={Attempts} suppressedSinceLastLog={SuppressedCount}",
                capture.CameraId,
                capture.StoreCode,
                engine,
                error.Kind,
                error.Code,
                attempts,
                suppressed);
        }
    }

    private static void RecordFailure(Counters counters, FaceMatchApiException error)
    {
        if (error.Kind == FaceMatchErrorKind.Quality)
        {
            counters.LowQuality++;
        }
        else
        {
            counters.ApiFailure++;
        }
    }

    // ---------------------------------------------------------------- 小工具

    /// <summary>完整质量闸门 = 尺寸与体积 + 摄像机评分。用于不涉及名单的比对（Capture 评估）。</summary>
    private bool PassesQualityGate(MatchFace face) => PassesBasicQualityGate(face) && PassesCameraScoreGate(face);

    /// <summary>
    /// 尺寸与体积闸门（本地免费）：最小边长与最小体积，用解析器已有的宽高，不引图像库。宽高未知按不达标处理。
    /// 这一关不过的图连人脸都难以检出，所有比对（含名单）都不做。
    /// </summary>
    private bool PassesBasicQualityGate(MatchFace face)
        => face.Width is int width && face.Height is int height
            && Math.Min(width, height) >= _settings.MinFaceEdgePixels
            && face.Data.Length >= _settings.MinFaceBytes;

    /// <summary>
    /// 摄像机评分闸门（<see cref="FaceMatchSettings.MinCameraFaceScore"/>，0 = 不启用）：评分低于门槛的图多半模糊、
    /// 侧脸或遮挡，客流比对会被判低质量，白白消耗一次调用。只拦客流与员工比对，名单比对不受它限制。
    /// 关键逻辑：摄像机没给评分（null）时不拦——没有依据判断质量，宁可照常比对，也不把整台摄像机的抓拍全部挡掉。
    /// </summary>
    private bool PassesCameraScoreGate(MatchFace face)
        => _settings.MinCameraFaceScore <= 0
            || face.CameraScore is not decimal cameraScore
            || cameraScore >= _settings.MinCameraFaceScore;

    private bool IsStaffSuppressed(MatchCapture capture)
    {
        if (_settings.StaffSuppressSeconds <= 0 || !_lastStaffHit.TryGetValue(capture.CameraId, out var last))
        {
            return false;
        }

        var elapsed = capture.ReceivedAtUtc - last;
        return elapsed >= TimeSpan.Zero && elapsed < TimeSpan.FromSeconds(_settings.StaffSuppressSeconds);
    }

    private static double MinimumThreshold(EffectiveStoreMode mode, bool hasVisitorGroup, StoreThresholds thresholds)
    {
        var min = double.MaxValue;
        if (mode.StaffExclusion)
        {
            min = Math.Min(min, thresholds.Staff);
        }

        if (hasVisitorGroup)
        {
            min = Math.Min(min, thresholds.Visitor);
        }

        if (mode.Unwelcome)
        {
            min = Math.Min(min, thresholds.Unwelcome);
        }

        return min;
    }

    private void RememberBody(string key, DateTimeOffset now)
    {
        if (_settings.DuplicateBodyWindowSeconds <= 0)
        {
            return;
        }

        _recentBodies[key] = now.AddSeconds(_settings.DuplicateBodyWindowSeconds);
        if (_recentBodies.Count > 5000)
        {
            foreach (var pair in _recentBodies)
            {
                if (pair.Value <= now)
                {
                    _recentBodies.TryRemove(pair.Key, out _);
                }
            }
        }
    }

    internal static DateTime HourStart(DateTimeOffset utc)
    {
        var value = utc.UtcDateTime;
        return new DateTime(value.Year, value.Month, value.Day, value.Hour, 0, 0, DateTimeKind.Utc);
    }

    private static decimal? ToScore(double? score)
        => score is double value ? Math.Round((decimal)value, 4, MidpointRounding.AwayFromZero) : null;

    private sealed record VisitorGroup(string GroupId);

    private sealed record VisitorGroupResolution(bool Resolved, VisitorGroup? Group, bool ApiFailed);

    private enum VisitorCreation
    {
        Created,
        LowQuality,
        Failed,
    }

    private sealed record ApiResult<T>(T? Value, FaceMatchApiException? Error);

    private sealed class Counters
    {
        public int Capture;
        public int StaffMatch;
        public int UniqueVisitor;
        public int Repeat;
        public int LowQuality;
        public int ApiFailure;

        public TrafficDelta ToDelta() => new()
        {
            Capture = Capture,
            StaffMatch = StaffMatch,
            UniqueVisitor = UniqueVisitor,
            Repeat = Repeat,
            LowQuality = LowQuality,
            ApiFailure = ApiFailure,
        };
    }
}

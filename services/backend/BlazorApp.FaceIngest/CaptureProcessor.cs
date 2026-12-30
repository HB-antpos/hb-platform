using System.Collections.Concurrent;
using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using BlazorApp.FaceIngest.LocalEngine;

namespace BlazorApp.FaceIngest;

/// <summary>
/// 后台处理器的一轮逻辑（与接收端点完全解耦：处理慢、DB 挂、COS 挂都不影响接收回 200）。业务口径：
/// - 找 raw/ 下已完整（有 .json）且没有 .processed / .failed 标记、.retry 已到期的报文，按接收时间从旧到新，每轮最多 ProcessingBatchSize 条，串行处理；
/// - 一条：读元数据 + .bin → 宽容解析（不抛异常）→ 存图（COS 或本地 images/）→ 写库（连库时）或写本地 .parsed.json 摘要（不连库时）→ 写 .processed；
/// - 存图 / 写库 / 读文件失败：写 .retry（attempts 递增，指数退避 30 秒起、单次最长 6 小时），达到 ProcessingMaxAttempts 改写 .failed；
///   元数据损坏这类重试也没用的错误直接写 .failed。原始报文一律保留到保留期，供排障；
/// - 标记、日志、摘要、DB 字段都不含 token（元数据里本来就已打码，处理器也从不接触 token）。
/// 人脸比对（设计 docs/design/face-matching-service-20261012.md 第 13.5 节）：解析元数据后先按 <see cref="StoreModePolicy"/> 取该店有效模式：
/// - Off：不调用腾讯云、不存图、不写事件行，读完即删本地报文（不留生物数据）；
/// - Capture：上面描述的现有行为<b>完全不变</b>；档案开了评估时，入库成功后再做一次匹配评估并写 FaceMatchEvaluation，评估失败只记日志；
/// - Match：2026-10-16 起与 Capture 一样留存抓拍照片与记录（存图、事件行 + 图片行、原始报文、重试 / .processed / .failed 语义、保留期都同 Capture），
///   入库成功且是新的非重复事件后，再交给 <see cref="FaceMatchPipeline"/> 累加客流计数、当日访客去重、名单比对，并写一行 FaceMatchEvaluation；
///   这一步失败只记节流 Warning，不影响已成功的入库（不重试整条，否则会重复存图）。Match 下不再另做 Capture 的评估 / 名单检查。
/// 抽成独立类是为了测试能直接调用 <see cref="RunOnceAsync"/>，不依赖真实时钟等待。
/// </summary>
internal sealed partial class CaptureProcessor
{
    /// <summary>首次重试等待。</summary>
    internal static readonly TimeSpan RetryBaseDelay = TimeSpan.FromSeconds(30);

    /// <summary>单次重试等待上限。</summary>
    internal static readonly TimeSpan RetryMaxDelay = TimeSpan.FromHours(6);

    /// <summary>同一摄像机 LastSeenAtUtc 至多每 5 分钟更新一次。</summary>
    internal static readonly TimeSpan LastSeenThrottle = TimeSpan.FromMinutes(5);

    private const int MaxErrorLength = 300;

    private readonly FaceIngestSettingsMonitor _settings;
    private readonly RawCaptureStore _store;
    private readonly IImageStore _imageStore;
    private readonly ICaptureEventWriter? _writer;
    private readonly StoreModePolicy _modePolicy;
    private readonly FaceMatchPipeline? _pipeline;
    private readonly FaceMatchSettings _matchSettings;
    private readonly ShadowResultLog _shadowLog;
    private readonly TimeProvider _timeProvider;
    private readonly ILogger<CaptureProcessor> _logger;
    private readonly ThrottledLogGate _failureLogGate;
    // 按门店并行处理时多条抓拍会同时更新它，所以用并发字典（同一台摄像机的抓拍只在一条处理线上，键不会互相覆盖）。
    private readonly ConcurrentDictionary<string, DateTime> _lastSeenTouched = new(StringComparer.Ordinal);
    private readonly ICameraRegistrySource _cameraSource;

    // 中文注释：早于昨天、且所有报文都已有终态标记的日期目录，不再每轮重复扫描（新报文只会进今天的目录）。
    private readonly HashSet<string> _settledDateDirectories = new(StringComparer.Ordinal);

    public CaptureProcessor(
        FaceIngestSettingsMonitor settings,
        RawCaptureStore store,
        IImageStore imageStore,
        IServiceProvider services,
        StoreModePolicy modePolicy,
        TimeProvider timeProvider,
        ILogger<CaptureProcessor> logger)
    {
        _settings = settings;
        _store = store;
        _imageStore = imageStore;
        // 关键逻辑：只有配置了数据库才写库；否则只写本地摘要（cameras.json 模式，P0 环境平滑升级）。
        _writer = settings.Current.DatabaseConfigured ? services.GetRequiredService<ICaptureEventWriter>() : null;
        // 中文注释：门店档案与计数都在库里，没配数据库就没有 Off / Match，处理器保持 P1 现状。
        _modePolicy = modePolicy;
        _pipeline = settings.Current.DatabaseConfigured ? services.GetRequiredService<FaceMatchPipeline>() : null;
        _cameraSource = services.GetRequiredService<ICameraRegistrySource>();
        _matchSettings = services.GetRequiredService<FaceMatchSettings>();
        _shadowLog = services.GetRequiredService<ShadowResultLog>();
        _timeProvider = timeProvider;
        _logger = logger;
        _failureLogGate = new ThrottledLogGate(timeProvider, TimeSpan.FromSeconds(60));
    }

    /// <summary>是否写库。</summary>
    public bool DatabaseEnabled => _writer is not null;

    /// <summary>执行一轮处理并返回摘要。取消时抛 <see cref="OperationCanceledException"/>，未完成的那条下轮重做（幂等）。</summary>
    public async Task<ProcessingSummary> RunOnceAsync(CancellationToken cancellationToken)
    {
        if (_modePolicy.ShouldDeferProcessing)
        {
            // 中文注释：启动瞬间档案还没来得及读：这一轮先不处理（报文留在盘上，下一轮再来），避免误判成「读不到 → Off」而丢数据。
            return new ProcessingSummary(0, 0, 0, 0);
        }

        var settings = _settings.Current;
        var now = _timeProvider.GetUtcNow();
        var candidates = FindCandidates(settings.ProcessingBatchSize, now, cancellationToken);
        var groups = GroupByStore(candidates);
        // 下标：0 已处理、1 待重试、2 失败。并行时用 Interlocked 累加。
        var counts = new int[3];

        async ValueTask ProcessGroupAsync(List<Candidate> group, CancellationToken token)
        {
            // 关键逻辑：同一家门店的抓拍一条接一条、按到达顺序处理——同一个人相邻两次抓拍，先到的那条才是「新访客」。
            foreach (var candidate in group)
            {
                token.ThrowIfCancellationRequested();
                var index = await ProcessOneAsync(candidate, settings, token) switch
                {
                    ItemOutcome.Processed => 0,
                    ItemOutcome.Retry => 1,
                    _ => 2,
                };
                Interlocked.Increment(ref counts[index]);
            }
        }

        var parallelism = Math.Max(1, settings.ProcessingParallelism);
        if (parallelism == 1 || groups.Count <= 1)
        {
            foreach (var group in groups)
            {
                await ProcessGroupAsync(group, cancellationToken);
            }
        }
        else
        {
            // 不同门店之间并行（合并写库之后每条抓拍仍有几次跨地域的数据库往返与上传，多店时并行才跟得上高峰）。
            await Parallel.ForEachAsync(
                groups,
                new ParallelOptions { MaxDegreeOfParallelism = parallelism, CancellationToken = cancellationToken },
                ProcessGroupAsync);
        }

        return new ProcessingSummary(candidates.Count, counts[0], counts[1], counts[2]);
    }

    /// <summary>
    /// 按门店分组，组内保持原有顺序（按接收时间从旧到新），组之间按各组第一条的先后排列。
    /// 门店取摄像机登记表里的门店；登记表里找不到的摄像机（刚停用 / 来源未就绪）单独成组，不与别的摄像机混在一起。
    /// 分组只影响「谁和谁并行」，不影响每条抓拍怎么处理（门店以报文元数据为准）。
    /// </summary>
    private List<List<Candidate>> GroupByStore(List<Candidate> candidates)
    {
        var storeByCamera = (_cameraSource.Current?.Cameras ?? [])
            .GroupBy(static camera => camera.CameraId, StringComparer.Ordinal)
            .ToDictionary(static group => group.Key, static group => group.First().StoreCode, StringComparer.Ordinal);
        var groups = new List<List<Candidate>>();
        var groupByKey = new Dictionary<string, List<Candidate>>(StringComparer.OrdinalIgnoreCase);
        foreach (var candidate in candidates)
        {
            var cameraId = Path.GetFileName(candidate.Directory);
            var key = storeByCamera.TryGetValue(cameraId, out var storeCode) ? "store:" + storeCode : "camera:" + cameraId;
            if (!groupByKey.TryGetValue(key, out var group))
            {
                groupByKey[key] = group = [];
                groups.Add(group);
            }

            group.Add(candidate);
        }

        return groups;
    }

    // ---------------------------------------------------------------- 找待处理报文

    private List<Candidate> FindCandidates(int batchSize, DateTimeOffset now, CancellationToken cancellationToken)
    {
        var result = new List<Candidate>();
        var rawRoot = _store.RawRootPath;
        if (!Directory.Exists(rawRoot))
        {
            return result;
        }

        List<(string Path, string Name, DateOnly Date)> dateDirectories;
        try
        {
            dateDirectories = [.. Directory.EnumerateDirectories(rawRoot)
                .Select(path => (Path: path, Name: System.IO.Path.GetFileName(path)))
                .Select(entry => (entry.Path, entry.Name, Date: CaptureFileNames.TryParseDateDirectory(entry.Name)))
                .Where(entry => entry.Date is not null)
                .Select(entry => (entry.Path, entry.Name, entry.Date!.Value))
                .OrderBy(entry => entry.Name, StringComparer.Ordinal)];
        }
        catch (Exception ex) when (RawCaptureStore.IsStorageFailure(ex))
        {
            _logger.LogWarning(ex, "Face ingest processor could not enumerate raw storage; skipping this round.");
            return result;
        }

        var existingNames = dateDirectories.Select(static entry => entry.Name).ToHashSet(StringComparer.Ordinal);
        _settledDateDirectories.RemoveWhere(name => !existingNames.Contains(name));
        var yesterday = DateOnly.FromDateTime(now.UtcDateTime).AddDays(-1);

        foreach (var (datePath, dateName, date) in dateDirectories)
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (_settledDateDirectories.Contains(dateName))
            {
                continue;
            }

            var pending = new List<Candidate>();
            var allTerminal = true;
            try
            {
                foreach (var cameraDirectory in Directory.EnumerateDirectories(datePath))
                {
                    if (!FaceIngestSettings.IsValidCameraId(Path.GetFileName(cameraDirectory)))
                    {
                        continue;
                    }

                    var names = Directory.EnumerateFiles(cameraDirectory)
                        .Select(static path => Path.GetFileName(path))
                        .ToHashSet(StringComparer.Ordinal);
                    foreach (var name in names)
                    {
                        if (CaptureFileNames.Classify(name) != CaptureFileKind.Metadata)
                        {
                            continue;
                        }

                        var baseName = name[..^CaptureFileNames.MetadataExtension.Length];
                        if (names.Contains(baseName + CaptureFileNames.ProcessedMarkerExtension)
                            || names.Contains(baseName + CaptureFileNames.FailedMarkerExtension))
                        {
                            continue;
                        }

                        allTerminal = false;
                        RetryState? retry = null;
                        if (names.Contains(baseName + CaptureFileNames.RetryMarkerExtension))
                        {
                            retry = ReadRetryState(Path.Combine(cameraDirectory, baseName + CaptureFileNames.RetryMarkerExtension));
                            if (retry is not null && retry.NextAttemptUtc > now)
                            {
                                continue;
                            }
                        }

                        pending.Add(new Candidate(cameraDirectory, baseName, retry?.Attempts ?? 0));
                    }
                }
            }
            catch (Exception ex) when (RawCaptureStore.IsStorageFailure(ex))
            {
                _logger.LogWarning(ex, "Face ingest processor could not enumerate {DateDirectory}; will retry next round.", dateName);
                continue;
            }

            if (allTerminal && date < yesterday)
            {
                _settledDateDirectories.Add(dateName);
            }

            // 中文注释：文件名以 UTC 毫秒时间戳开头，按名字排序即按接收时间从旧到新（同一天跨摄像机也成立）。
            foreach (var candidate in pending.OrderBy(static c => c.BaseName, StringComparer.Ordinal))
            {
                result.Add(candidate);
                if (result.Count >= batchSize)
                {
                    return result;
                }
            }
        }

        return result;
    }

    private RetryState? ReadRetryState(string path)
    {
        try
        {
            var marker = JsonSerializer.Deserialize<RetryMarker>(File.ReadAllBytes(path), ProcessingMarkers.JsonOptions);
            return marker is null ? null : new RetryState(Math.Max(0, marker.Attempts), marker.NextAttemptUtc);
        }
        catch (Exception ex) when (ex is JsonException || RawCaptureStore.IsStorageFailure(ex))
        {
            // 中文注释：标记损坏不阻塞处理：当作到期、尝试次数从 0 算（最多多试几次，不会丢数据）。
            _logger.LogWarning("Face ingest retry marker unreadable; treating as due. file={FileName} error={ErrorType}", Path.GetFileName(path), ex.GetType().Name);
            return null;
        }
    }

    // ---------------------------------------------------------------- 处理一条

    private async Task<ItemOutcome> ProcessOneAsync(Candidate candidate, FaceIngestSettings settings, CancellationToken cancellationToken)
    {
        var startTimestamp = _timeProvider.GetTimestamp();
        var basePath = Path.Combine(candidate.Directory, candidate.BaseName);
        var attempts = candidate.PreviousAttempts + 1;

        CaptureMetadata metadata;
        DateTimeOffset receivedAtUtc;
        try
        {
            metadata = JsonSerializer.Deserialize<CaptureMetadata>(
                    await File.ReadAllBytesAsync(basePath + CaptureFileNames.MetadataExtension, cancellationToken),
                    CaptureMetadata.JsonOptions)
                ?? throw new InvalidDataException("metadata is empty");
            receivedAtUtc = ValidateMetadata(metadata, candidate.BaseName);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex) when (ex is not (JsonException or InvalidDataException) && RawCaptureStore.IsStorageFailure(ex))
        {
            // 中文注释：读文件失败（被并发清理、权限、盘故障）可能是暂时的，按退避重试。
            return await RecordFailureAsync(candidate, basePath, attempts, settings, ex, cancellationToken);
        }
        catch (Exception ex)
        {
            // 中文注释：元数据损坏 / 不合规，重试也不会好，直接标记 .failed，原始报文留给人工排查；
            // 兜住所有异常是为了一条坏数据不会让整轮处理反复失败（毒丸）。
            return FailPermanently(candidate, basePath, attempts, ex);
        }

        // 关键逻辑：先按门店档案取有效模式。Off 不走下面的「存图 + 写事件行」，也不会留下 .processed 等本地残留；
        // Capture 与 Match（2026-10-16 起）都走完整入库，Match 只在入库成功后多做计数 / 去重 / 名单。
        var storeMode = _modePolicy.Resolve(metadata.StoreCode);
        if (_matchSettings.ShadowEnabled)
        {
            // 关键逻辑：影子模式在任何模式判断之前分流，下面的正常入库路径一步都不走——这台机器收的是生产抓拍的副本。
            return await ProcessShadowAsync(candidate, basePath, metadata, receivedAtUtc, storeMode, startTimestamp, settings, attempts, cancellationToken);
        }

        if (storeMode.Kind == StoreModeKind.Off)
        {
            return await DiscardWithoutProcessingAsync(basePath, metadata, receivedAtUtc, storeMode, startTimestamp, cancellationToken);
        }

        try
        {
            var body = await File.ReadAllBytesAsync(basePath + CaptureFileNames.BodyExtension, cancellationToken);
            var bodySha256 = Convert.ToHexStringLower(SHA256.HashData(body));
            var parsed = HikvisionPushParser.Parse(body, metadata.ContentType);

            var createdAtUtc = _timeProvider.GetUtcNow().UtcDateTime;
            var imageRecords = new List<CaptureImageRecord>();
            foreach (var image in parsed.Images)
            {
                var imageSha256 = Convert.ToHexStringLower(SHA256.HashData(image.Data.Span));
                var stored = await _imageStore.SaveImageAsync(
                    new ImageWriteRequest(metadata.CaptureId, metadata.CameraId, metadata.StoreCode, receivedAtUtc, image.PartIndex, image.Data, image.ContentType ?? "image/jpeg", imageSha256),
                    cancellationToken);
                var face = image.FaceIndex is int faceIndex && faceIndex < parsed.Faces.Count ? parsed.Faces[faceIndex] : null;
                imageRecords.Add(new CaptureImageRecord
                {
                    ImageId = BuildImageId(metadata.CaptureId, image.PartIndex),
                    CaptureId = metadata.CaptureId,
                    Kind = image.Kind,
                    PartIndex = image.PartIndex,
                    FaceIndex = image.FaceIndex,
                    Storage = stored.Storage,
                    ObjectKey = stored.ObjectKey,
                    ContentType = Truncate(image.ContentType, 64),
                    ByteSize = image.Data.Length,
                    Sha256 = imageSha256,
                    Width = image.Width,
                    Height = image.Height,
                    RectX = face?.RectX,
                    RectY = face?.RectY,
                    RectW = face?.RectW,
                    RectH = face?.RectH,
                    RectNormalized = face?.RectNormalized,
                    FaceScore = face?.FaceScore,
                    CameraFaceId = face?.CameraFaceId,
                    AttributesJson = face?.AttributesJson,
                    CreatedAtUtc = createdAtUtc,
                });
            }

            var rawStored = await _imageStore.SaveRawBodyAsync(
                new RawBodyWriteRequest(metadata.CaptureId, metadata.CameraId, metadata.StoreCode, receivedAtUtc, body, bodySha256),
                cancellationToken);
            var captureEvent = BuildCaptureEvent(
                metadata,
                receivedAtUtc,
                body.LongLength,
                bodySha256,
                parsed,
                rawStored?.Storage ?? LocalImageStore.Name,
                rawStored?.ObjectKey,
                createdAtUtc);

            string? duplicateOf = null;
            if (_writer is not null)
            {
                var outcome = await _writer.WriteAsync(captureEvent, imageRecords, cancellationToken);
                duplicateOf = outcome.DuplicateOfCaptureId;
                await TouchLastSeenAsync(metadata.CameraId, captureEvent.ReceivedAtUtc, cancellationToken);
                if (storeMode.Kind == StoreModeKind.Match)
                {
                    // 中文注释：Match 的计数 / 去重 / 名单只对「本次新插入、且不是重复报文」的事件做一次：
                    // 重复报文不重复计数；事件行已存在（上次入库成功但没写成 .processed 而重处理）也不再计，宁少计不重复计。
                    if (outcome.EventInserted && duplicateOf is null && _pipeline is not null)
                    {
                        await TryProcessMatchAsync(metadata, receivedAtUtc, bodySha256, parsed, storeMode, cancellationToken);
                    }
                }
                else if (storeMode.Evaluate && duplicateOf is null && _pipeline is not null)
                {
                    // 中文注释：Capture 模式的匹配评估（阈值标定）。放在事件行写成功之后，失败只记日志，不影响本条的入库结果。
                    await TryEvaluateAsync(metadata, receivedAtUtc, bodySha256, parsed, storeMode, cancellationToken);
                }

                // 中文注释：Match 的名单已在 TryProcessMatchAsync 的那一次搜索里做过，这里只给 Capture，避免重复搜索、重复建任务。
                if (storeMode.Kind != StoreModeKind.Match && storeMode.Unwelcome && duplicateOf is null && _pipeline is not null)
                {
                    // 中文注释：Capture 模式的名单检查（仅内部知情人员的端到端测试）。同样放在事件行写成功之后，失败只记日志。
                    await TryCheckUnwelcomeAsync(metadata, receivedAtUtc, bodySha256, parsed, storeMode, cancellationToken);
                }
            }
            else
            {
                var summary = ProcessingMarkers.BuildParsedSummary(captureEvent, parsed, imageRecords);
                await AtomicFile.WriteAsync(basePath + CaptureFileNames.ParsedSummaryExtension, summary, cancellationToken);
            }

            await AtomicFile.WriteAsync(
                basePath + CaptureFileNames.ProcessedMarkerExtension,
                JsonSerializer.SerializeToUtf8Bytes(
                    new ProcessedMarker
                    {
                        CaptureId = metadata.CaptureId,
                        ProcessedAtUtc = _timeProvider.GetUtcNow(),
                        Attempts = attempts,
                        ParseStatus = parsed.Status.ToString(),
                        FaceCount = parsed.FaceCount,
                        ImageCount = imageRecords.Count,
                        ImageStorage = _imageStore.StorageName,
                        RawStorage = captureEvent.RawStorage,
                        DatabaseWritten = _writer is not null,
                        DuplicateOfCaptureId = duplicateOf,
                    },
                    ProcessingMarkers.JsonOptions),
                cancellationToken);
            TryDeleteMarker(basePath + CaptureFileNames.RetryMarkerExtension);

            var durationMs = Math.Round(_timeProvider.GetElapsedTime(startTimestamp).TotalMilliseconds, 1);
            _logger.LogInformation(
                "Face ingest capture processed capture={CaptureIdPrefix} camera={CameraId} faces={FaceCount} images={ImageCount} parseStatus={ParseStatus} storage={Storage} database={DatabaseWritten} duplicateOf={DuplicateOfPrefix} attempts={Attempts} durationMs={DurationMs}",
                metadata.CaptureId[..8],
                metadata.CameraId,
                parsed.FaceCount,
                imageRecords.Count,
                parsed.Status,
                _imageStore.StorageName,
                _writer is not null,
                duplicateOf?[..8],
                attempts,
                durationMs);
            return ItemOutcome.Processed;
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex)
        {
            return await RecordFailureAsync(candidate, basePath, attempts, settings, ex, cancellationToken);
        }
    }

    // ---------------------------------------------------------------- 影子模式

    /// <summary>
    /// 影子模式（docs/plans/2026-12-03-face-match-aws-self-hosted.md 阶段 2）：这台机器收到的是生产抓拍的镜像副本。
    /// 只用本地引擎判定、把结果追加到本机文件；不存图、不存原始报文、不写事件行、不更新摄像机最近在线时间、
    /// 不写计数 / 评估、不建复核任务，处理完本地报文即删。门店档案照常读取（只读），决定这家店要做哪些比对。
    /// 比对出错只记节流日志并记为失败，不重试（重试会让同一条抓拍判两次）。
    /// </summary>
    private async Task<ItemOutcome> ProcessShadowAsync(
        Candidate candidate,
        string basePath,
        CaptureMetadata metadata,
        DateTimeOffset receivedAtUtc,
        EffectiveStoreMode storeMode,
        long startTimestamp,
        FaceIngestSettings settings,
        int attempts,
        CancellationToken cancellationToken)
    {
        if (storeMode.Kind == StoreModeKind.Off || !_matchSettings.MatcherEnabled || _pipeline is null)
        {
            await FinishLocalDiscardAsync(basePath, metadata.CaptureId, cancellationToken);
            _logger.LogInformation(
                "Face ingest capture discarded in shadow mode camera={CameraId} store={StoreCode} reason={Reason}",
                metadata.CameraId,
                metadata.StoreCode,
                storeMode.Kind == StoreModeKind.Off ? storeMode.Reason : "matching-disabled");
            return ItemOutcome.Processed;
        }

        string bodySha256;
        List<MatchFace> faces;
        try
        {
            var body = await File.ReadAllBytesAsync(basePath + CaptureFileNames.BodyExtension, cancellationToken);
            bodySha256 = Convert.ToHexStringLower(SHA256.HashData(body));
            faces = BuildMatchFaces(HikvisionPushParser.Parse(body, metadata.ContentType));
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex)
        {
            return await RecordFailureAsync(candidate, basePath, attempts, settings, ex, cancellationToken);
        }

        MatchOutcome? outcome = null;
        try
        {
            outcome = await _pipeline.ProcessAsync(
                new MatchCapture(metadata.CaptureId, metadata.CameraId, metadata.StoreCode, receivedAtUtc, bodySha256, faces),
                storeMode,
                cancellationToken);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex)
        {
            if (_failureLogGate.TryAcquire("shadow:" + ex.GetType().Name, out var suppressed))
            {
                _logger.LogWarning(
                    "Face match in shadow mode failed for a capture and was recorded as a failure camera={CameraId} store={StoreCode} error={Error} suppressedSinceLastLog={SuppressedCount}",
                    metadata.CameraId,
                    metadata.StoreCode,
                    DescribeError(ex),
                    suppressed);
            }
        }

        var faceCount = Math.Min(faces.Count, FaceMatchPipeline.MaxFacesPerCapture);
        var delta = outcome?.Delta ?? new TrafficDelta();
        var durationMs = Math.Round(_timeProvider.GetElapsedTime(startTimestamp).TotalMilliseconds, 1);
        _shadowLog.Append(new ShadowResult(
            receivedAtUtc,
            metadata.CameraId,
            metadata.StoreCode,
            bodySha256,
            outcome?.Duplicate ?? false,
            faceCount,
            outcome?.Evaluation?.Decision.ToString(),
            outcome?.Evaluation?.StaffScore,
            outcome?.Evaluation?.VisitScore,
            delta.StaffMatch,
            delta.UniqueVisitor,
            delta.Repeat,
            delta.LowQuality,
            outcome is null ? faceCount : delta.ApiFailure,
            outcome?.UnwelcomeTasks ?? 0,
            durationMs));

        await FinishLocalDiscardAsync(basePath, metadata.CaptureId, cancellationToken);
        _logger.LogInformation(
            "Face ingest capture matched in shadow mode camera={CameraId} store={StoreCode} faces={Faces} decision={Decision} unwelcomeHits={UnwelcomeHits} durationMs={DurationMs}",
            metadata.CameraId,
            metadata.StoreCode,
            faceCount,
            outcome?.Evaluation?.Decision.ToString() ?? "none",
            outcome?.UnwelcomeTasks ?? 0,
            durationMs);
        return ItemOutcome.Processed;
    }

    // ---------------------------------------------------------------- 人脸比对：Off / Match / 评估

    /// <summary>Off：不匹配、不留生物数据——读完元数据就删本地报文。摄像机 LastSeen 仍照常更新（不涉及生物信息）。</summary>
    private async Task<ItemOutcome> DiscardWithoutProcessingAsync(
        string basePath,
        CaptureMetadata metadata,
        DateTimeOffset receivedAtUtc,
        EffectiveStoreMode mode,
        long startTimestamp,
        CancellationToken cancellationToken)
    {
        if (_writer is not null)
        {
            await TouchLastSeenAsync(metadata.CameraId, receivedAtUtc.UtcDateTime, cancellationToken);
        }

        await FinishLocalDiscardAsync(basePath, metadata.CaptureId, cancellationToken);
        _logger.LogInformation(
            "Face ingest capture discarded camera={CameraId} store={StoreCode} mode=Off reason={Reason} durationMs={DurationMs}",
            metadata.CameraId,
            metadata.StoreCode,
            mode.Reason,
            Math.Round(_timeProvider.GetElapsedTime(startTimestamp).TotalMilliseconds, 1));
        return ItemOutcome.Processed;
    }

    /// <summary>
    /// Match 模式在入库成功之后的比对：<see cref="FaceMatchPipeline.ProcessAsync"/>（客流计数 + 当日访客去重 + 名单命中建任务），
    /// 再按流水线带回的判定写一行 FaceMatchEvaluation。照片与记录已经按 Capture 口径留存，所以这里任何异常（腾讯云 / 数据库 / COS）
    /// 只记节流 Warning、不重试、不抛出（取消除外）——重试整条会重复存图；代价是这条抓拍可能少计（见 runbook 17.2）。
    /// </summary>
    private async Task TryProcessMatchAsync(
        CaptureMetadata metadata,
        DateTimeOffset receivedAtUtc,
        string bodySha256,
        ParsedPush parsed,
        EffectiveStoreMode mode,
        CancellationToken cancellationToken)
    {
        MatchOutcome outcome;
        try
        {
            // 中文注释：ReceivedAtUtc 与事件行同一个值，名单命中任务的 CapturedAtUtc 因此与事件行完全相同（主 API 按「摄像机 + 时间」关联）。
            outcome = await _pipeline!.ProcessAsync(
                new MatchCapture(metadata.CaptureId, metadata.CameraId, metadata.StoreCode, receivedAtUtc, bodySha256, BuildMatchFaces(parsed)),
                mode,
                cancellationToken);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex)
        {
            if (_failureLogGate.TryAcquire("match:" + ex.GetType().Name, out var suppressed))
            {
                _logger.LogWarning(
                    "Face match processing in Match mode failed and was skipped; the capture is stored but its counts may be missing camera={CameraId} store={StoreCode} error={Error} suppressedSinceLastLog={SuppressedCount}",
                    metadata.CameraId,
                    metadata.StoreCode,
                    DescribeError(ex),
                    suppressed);
            }

            return;
        }

        var delta = outcome.Delta;
        _logger.LogInformation(
            "Face ingest capture matched camera={CameraId} store={StoreCode} mode=Match duplicate={Duplicate} faces={Faces} staff={Staff} unique={Unique} repeat={Repeat} lowQuality={LowQuality} apiFailure={ApiFailure} unwelcomeTasks={UnwelcomeTasks} decision={Decision}",
            metadata.CameraId,
            metadata.StoreCode,
            outcome.Duplicate,
            delta.Capture,
            delta.StaffMatch,
            delta.UniqueVisitor,
            delta.Repeat,
            delta.LowQuality,
            delta.ApiFailure,
            outcome.UnwelcomeTasks,
            outcome.Evaluation?.Decision.ToString() ?? "none");

        // 评估行已随计数在同一次往返里写过；写失败时计数不受影响，这里只记节流 Warning（文案与原来单独写评估行时一致）。
        if (outcome.Evaluation is not null && !outcome.EvaluationStored
            && _failureLogGate.TryAcquire("match-evaluation", out var evaluationSuppressed))
        {
            _logger.LogWarning(
                "Face match evaluation row in Match mode failed and was skipped; counts are unaffected camera={CameraId} store={StoreCode} suppressedSinceLastLog={SuppressedCount}",
                metadata.CameraId,
                metadata.StoreCode,
                evaluationSuppressed);
        }
    }

    /// <summary>Capture 模式的匹配评估。任何异常（腾讯云 / 数据库）只记节流 Warning，绝不影响原有入库流程。</summary>
    private async Task TryEvaluateAsync(
        CaptureMetadata metadata,
        DateTimeOffset receivedAtUtc,
        string bodySha256,
        ParsedPush parsed,
        EffectiveStoreMode mode,
        CancellationToken cancellationToken)
    {
        try
        {
            await _pipeline!.EvaluateAsync(
                new MatchCapture(metadata.CaptureId, metadata.CameraId, metadata.StoreCode, receivedAtUtc, bodySha256, BuildMatchFaces(parsed)),
                mode,
                cancellationToken);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex)
        {
            if (_failureLogGate.TryAcquire("evaluate:" + ex.GetType().Name, out var suppressed))
            {
                _logger.LogWarning(
                    "Face match evaluation failed and was skipped camera={CameraId} store={StoreCode} error={Error} suppressedSinceLastLog={SuppressedCount}",
                    metadata.CameraId,
                    metadata.StoreCode,
                    DescribeError(ex),
                    suppressed);
            }
        }
    }

    /// <summary>Capture 模式的名单检查。任何异常（腾讯云 / 数据库 / COS）只记节流 Warning，绝不影响原有入库流程。</summary>
    private async Task TryCheckUnwelcomeAsync(
        CaptureMetadata metadata,
        DateTimeOffset receivedAtUtc,
        string bodySha256,
        ParsedPush parsed,
        EffectiveStoreMode mode,
        CancellationToken cancellationToken)
    {
        try
        {
            await _pipeline!.CheckUnwelcomeAsync(
                new MatchCapture(metadata.CaptureId, metadata.CameraId, metadata.StoreCode, receivedAtUtc, bodySha256, BuildMatchFaces(parsed)),
                mode,
                cancellationToken);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex)
        {
            if (_failureLogGate.TryAcquire("capture-unwelcome:" + ex.GetType().Name, out var suppressed))
            {
                _logger.LogWarning(
                    "Face match list check in Capture mode failed and was skipped camera={CameraId} store={StoreCode} error={Error} suppressedSinceLastLog={SuppressedCount}",
                    metadata.CameraId,
                    metadata.StoreCode,
                    DescribeError(ex),
                    suppressed);
            }
        }
    }

    private static List<MatchFace> BuildMatchFaces(ParsedPush parsed)
        => [.. parsed.Images
            .Where(static image => image.Kind == CaptureImageKind.Face)
            .Select(image => new MatchFace(image.PartIndex, image.Data, image.Width, image.Height, CameraScoreOf(parsed, image)))];

    /// <summary>这张人脸图对应的摄像机评分：按图片的人脸序号到事件体 faces[] 里取（与图片行入库用的是同一种对应方式）；对不上为 null。</summary>
    private static decimal? CameraScoreOf(ParsedPush parsed, ParsedImage image)
        => image.FaceIndex is int faceIndex && faceIndex >= 0 && faceIndex < parsed.Faces.Count
            ? parsed.Faces[faceIndex].FaceScore
            : null;

    /// <summary>
    /// 事件行拼装。ReceivedAtUtc 取元数据里的接收时间——Match 下与名单命中任务 FaceMatchTask.CapturedAtUtc 是同一个值，
    /// 主 API 按「摄像机 + 完全相同时间」关联命中。
    /// </summary>
    private static CaptureEventRecord BuildCaptureEvent(
        CaptureMetadata metadata,
        DateTimeOffset receivedAtUtc,
        long bodyBytes,
        string bodySha256,
        ParsedPush parsed,
        string rawStorage,
        string? rawObjectKey,
        DateTime createdAtUtc)
    {
        var parseNote = parsed.Note;
        if (!string.Equals(bodySha256, metadata.BodySha256, StringComparison.OrdinalIgnoreCase))
        {
            // 中文注释：落盘后被改动或磁盘损坏；以实际内容为准并记在 note 里。
            parseNote = JoinNote("body sha256 differs from metadata; actual content used", parseNote);
        }

        return new CaptureEventRecord
        {
            CaptureId = metadata.CaptureId,
            CameraId = metadata.CameraId,
            StoreCode = metadata.StoreCode,
            ReceivedAtUtc = receivedAtUtc.UtcDateTime,
            CameraEventTime = parsed.CameraEventTime,
            EventType = parsed.EventType,
            EventState = parsed.EventState,
            CameraMac = parsed.MacAddress,
            CameraChannel = parsed.Channel,
            BodySha256 = bodySha256,
            BodyBytes = bodyBytes,
            IsRetransmission = parsed.IsRetransmission,
            FaceCount = parsed.FaceCount,
            ParseStatus = parsed.Status,
            ParseNote = Truncate(parseNote, 500),
            RawStorage = rawStorage,
            RawObjectKey = rawObjectKey,
            CreatedAtUtc = createdAtUtc,
        };
    }

    /// <summary>
    /// 删除一条报文的全部本地文件并同步容量统计。若 .json 都删不掉（权限 / 盘故障），写一个 .processed 标记防止被反复处理
    /// 重复计数，残留文件交给保留期清理任务兜底，并记 Error。
    /// </summary>
    private async Task FinishLocalDiscardAsync(string basePath, string captureId, CancellationToken cancellationToken)
    {
        if (DiscardLocalCapture(basePath))
        {
            return;
        }

        try
        {
            await AtomicFile.WriteAsync(
                basePath + CaptureFileNames.ProcessedMarkerExtension,
                JsonSerializer.SerializeToUtf8Bytes(
                    new ProcessedMarker
                    {
                        CaptureId = captureId,
                        ProcessedAtUtc = _timeProvider.GetUtcNow(),
                        Attempts = 1,
                        ParseStatus = "Discarded",
                        FaceCount = 0,
                        ImageCount = 0,
                        ImageStorage = "none",
                        RawStorage = "none",
                        DatabaseWritten = false,
                    },
                    ProcessingMarkers.JsonOptions),
                cancellationToken);
        }
        catch (Exception markerError) when (RawCaptureStore.IsStorageFailure(markerError))
        {
            _logger.LogError(markerError, "Face ingest could not write processed marker after a failed local delete capture={CaptureIdPrefix}.", captureId[..8]);
        }

        _logger.LogError("Face ingest could not delete local capture files; retention cleanup will remove them. capture={CaptureIdPrefix}", captureId[..8]);
    }

    /// <summary>删除 .json、.bin 及全部旁路标记 / 临时文件，并扣减容量统计。全部删除成功返回 true。</summary>
    private bool DiscardLocalCapture(string basePath)
    {
        var allDeleted = true;
        long files = 0;
        long bytes = 0;
        // 中文注释：先删 .json（它是「该条完整」的标志，没了就不会再被当候选），再删 .bin；
        // 万一中途崩溃只剩 .bin 孤儿，由保留期清理任务兜底（设计要求的「异常残留按现有保留策略清理」）。
        foreach (var extension in new[] { CaptureFileNames.MetadataExtension, CaptureFileNames.BodyExtension })
        {
            var path = basePath + extension;
            try
            {
                var info = new FileInfo(path);
                if (!info.Exists)
                {
                    continue;
                }

                var length = info.Length;
                info.Delete();
                files++;
                bytes += length;
            }
            catch (Exception ex) when (RawCaptureStore.IsStorageFailure(ex))
            {
                allDeleted = false;
                _logger.LogWarning(ex, "Face ingest could not delete {FileName}.", Path.GetFileName(path));
            }
        }

        foreach (var extension in new[]
                 {
                     CaptureFileNames.RetryMarkerExtension,
                     CaptureFileNames.FailedMarkerExtension,
                     CaptureFileNames.ProcessedMarkerExtension,
                     CaptureFileNames.ParsedSummaryExtension,
                 })
        {
            TryDeleteMarker(basePath + extension);
            TryDeleteMarker(basePath + extension + CaptureFileNames.TempExtension);
        }

        if (files > 0)
        {
            _store.OnFilesDeleted(files, bytes);
        }

        return allDeleted;
    }

    /// <summary>校验元数据里会进路径 / 对象键 / DB 的字段，返回接收时间。不合法抛 <see cref="InvalidDataException"/>。</summary>
    private static DateTimeOffset ValidateMetadata(CaptureMetadata metadata, string baseName)
    {
        // 中文注释：反序列化不校验可空性，必填字段可能是 null，先挡掉。
        if (metadata.CaptureId is null || metadata.CameraId is null || metadata.StoreCode is null
            || metadata.ReceivedAtUtc is null || metadata.BodySha256 is null)
        {
            throw new InvalidDataException("metadata is missing required fields");
        }

        if (!CaptureIdPattern().IsMatch(metadata.CaptureId) || !baseName.EndsWith("_" + metadata.CaptureId, StringComparison.Ordinal))
        {
            throw new InvalidDataException("metadata captureId is invalid or does not match the file name");
        }

        if (!FaceIngestSettings.IsValidCameraId(metadata.CameraId) || !FaceIngestSettings.IsValidStoreCode(metadata.StoreCode))
        {
            throw new InvalidDataException("metadata cameraId or storeCode is invalid");
        }

        if (!DateTimeOffset.TryParse(metadata.ReceivedAtUtc, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal, out var receivedAtUtc))
        {
            throw new InvalidDataException("metadata receivedAtUtc is invalid");
        }

        return receivedAtUtc;
    }

    private async Task TouchLastSeenAsync(string cameraId, DateTime receivedAtUtc, CancellationToken cancellationToken)
    {
        // 中文注释：节流：同一摄像机距上次更新不足 5 分钟就跳过；失败只节流记 Warning，不影响这条的处理结果、也不重试。
        if (_lastSeenTouched.TryGetValue(cameraId, out var last) && receivedAtUtc - last < LastSeenThrottle)
        {
            return;
        }

        try
        {
            await _writer!.TouchCameraLastSeenAsync(cameraId, receivedAtUtc, cancellationToken);
            _lastSeenTouched[cameraId] = receivedAtUtc > last ? receivedAtUtc : last;
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex)
        {
            if (_failureLogGate.TryAcquire("last-seen:" + ex.GetType().Name, out var suppressed))
            {
                _logger.LogWarning(
                    "Face ingest camera LastSeenAtUtc update failed camera={CameraId} error={Error} suppressedSinceLastLog={SuppressedCount}",
                    cameraId,
                    DescribeError(ex),
                    suppressed);
            }
        }
    }

    private async Task<ItemOutcome> RecordFailureAsync(
        Candidate candidate,
        string basePath,
        int attempts,
        FaceIngestSettings settings,
        Exception error,
        CancellationToken cancellationToken)
    {
        var now = _timeProvider.GetUtcNow();
        var description = DescribeError(error);
        var giveUp = attempts >= settings.ProcessingMaxAttempts;
        try
        {
            if (giveUp)
            {
                await AtomicFile.WriteAsync(
                    basePath + CaptureFileNames.FailedMarkerExtension,
                    JsonSerializer.SerializeToUtf8Bytes(
                        new FailedMarker { CaptureId = CaptureIdFrom(candidate.BaseName), Attempts = attempts, FailedAtUtc = now, LastError = description, Permanent = false },
                        ProcessingMarkers.JsonOptions),
                    cancellationToken);
                TryDeleteMarker(basePath + CaptureFileNames.RetryMarkerExtension);
            }
            else
            {
                var delay = ComputeRetryDelay(attempts);
                await AtomicFile.WriteAsync(
                    basePath + CaptureFileNames.RetryMarkerExtension,
                    JsonSerializer.SerializeToUtf8Bytes(
                        new RetryMarker { CaptureId = CaptureIdFrom(candidate.BaseName), Attempts = attempts, LastAttemptUtc = now, NextAttemptUtc = now + delay, LastError = description },
                        ProcessingMarkers.JsonOptions),
                    cancellationToken);
            }
        }
        catch (Exception markerError) when (RawCaptureStore.IsStorageFailure(markerError))
        {
            // 中文注释：连标记都写不了（磁盘满 / 权限），下一轮会按「上次尝试次数」再来一次，不会丢数据。
            _logger.LogError(markerError, "Face ingest processor could not write failure marker for capture={CaptureIdPrefix}.", CaptureIdFrom(candidate.BaseName)[..8]);
        }

        if (_failureLogGate.TryAcquire("process:" + error.GetType().Name, out var suppressed))
        {
            _logger.LogWarning(
                "Face ingest capture processing failed capture={CaptureIdPrefix} attempts={Attempts} maxAttempts={MaxAttempts} giveUp={GiveUp} error={Error} suppressedSinceLastLog={SuppressedCount}",
                CaptureIdFrom(candidate.BaseName)[..8],
                attempts,
                settings.ProcessingMaxAttempts,
                giveUp,
                description,
                suppressed);
        }

        return giveUp ? ItemOutcome.Failed : ItemOutcome.Retry;
    }

    private ItemOutcome FailPermanently(Candidate candidate, string basePath, int attempts, Exception error)
    {
        var description = DescribeError(error);
        try
        {
            File.WriteAllBytes(
                basePath + CaptureFileNames.FailedMarkerExtension + CaptureFileNames.TempExtension,
                JsonSerializer.SerializeToUtf8Bytes(
                    new FailedMarker { CaptureId = CaptureIdFrom(candidate.BaseName), Attempts = attempts, FailedAtUtc = _timeProvider.GetUtcNow(), LastError = description, Permanent = true },
                    ProcessingMarkers.JsonOptions));
            File.Move(
                basePath + CaptureFileNames.FailedMarkerExtension + CaptureFileNames.TempExtension,
                basePath + CaptureFileNames.FailedMarkerExtension,
                overwrite: true);
            TryDeleteMarker(basePath + CaptureFileNames.RetryMarkerExtension);
        }
        catch (Exception markerError) when (RawCaptureStore.IsStorageFailure(markerError))
        {
            _logger.LogError(markerError, "Face ingest processor could not write failure marker for capture={CaptureIdPrefix}.", CaptureIdFrom(candidate.BaseName)[..8]);
        }

        _logger.LogWarning(
            "Face ingest capture metadata unusable; marked failed without retry capture={CaptureIdPrefix} error={Error}",
            CaptureIdFrom(candidate.BaseName)[..8],
            description);
        return ItemOutcome.Failed;
    }

    /// <summary>指数退避：30 秒 × 2^(attempts-1)，单次最长 6 小时。</summary>
    internal static TimeSpan ComputeRetryDelay(int attempts)
    {
        var exponent = Math.Clamp(attempts - 1, 0, 30);
        var seconds = RetryBaseDelay.TotalSeconds * Math.Pow(2, exponent);
        return seconds >= RetryMaxDelay.TotalSeconds ? RetryMaxDelay : TimeSpan.FromSeconds(seconds);
    }

    /// <summary>确定性图片编号：SHA-256("{captureId}:{partIndex}") 前 16 字节的小写十六进制（32 位），重处理得到同一编号。</summary>
    internal static string BuildImageId(string captureId, int partIndex)
    {
        var hash = SHA256.HashData(Encoding.UTF8.GetBytes(string.Create(CultureInfo.InvariantCulture, $"{captureId}:{partIndex}")));
        return Convert.ToHexStringLower(hash.AsSpan(0, 16));
    }

    private void TryDeleteMarker(string path)
    {
        try
        {
            File.Delete(path);
        }
        catch (Exception ex) when (RawCaptureStore.IsStorageFailure(ex))
        {
            _logger.LogWarning(ex, "Face ingest processor could not delete marker {FileName}.", Path.GetFileName(path));
        }
    }

    /// <summary>错误摘要（类型 + 消息，截断 300 字）。消息来自 SqlClient / HttpClient / 本服务自己，不含 token、URL 签名或连接串。</summary>
    private static string DescribeError(Exception error)
    {
        var text = error.GetType().Name + ": " + error.Message.ReplaceLineEndings(" ");
        return text.Length <= MaxErrorLength ? text : text[..MaxErrorLength];
    }

    private static string CaptureIdFrom(string baseName)
    {
        var underscore = baseName.LastIndexOf('_');
        var id = underscore >= 0 ? baseName[(underscore + 1)..] : baseName;
        return id.Length >= 8 ? id : id.PadRight(8, '?');
    }

    private static string? JoinNote(string first, string? rest)
        => string.IsNullOrEmpty(rest) ? first : first + "; " + rest;

    private static string? Truncate(string? value, int maxLength)
        => value is null || value.Length <= maxLength ? value : value[..(maxLength - 1)] + "…";

    [GeneratedRegex(@"^[0-9a-f]{32}\z", RegexOptions.CultureInvariant)]
    private static partial Regex CaptureIdPattern();

    private sealed record Candidate(string Directory, string BaseName, int PreviousAttempts);

    private sealed record RetryState(int Attempts, DateTimeOffset NextAttemptUtc);

    private enum ItemOutcome
    {
        Processed,
        Retry,
        Failed,
    }
}

/// <summary>一轮处理摘要（用于日志与测试断言）。</summary>
internal sealed record ProcessingSummary(int Candidates, int Processed, int Retried, int Failed);

/// <summary>
/// 后台处理服务：启动后每 ProcessingIntervalSeconds 秒跑一轮（周期与开关支持热更新）。
/// ProcessingEnabled=false 时空转，只接收落盘（P0 行为）。整轮异常只记 Error，不让服务崩溃。
/// </summary>
internal sealed class CaptureProcessingService : BackgroundService
{
    private readonly CaptureProcessor _processor;
    private readonly FaceIngestSettingsMonitor _settings;
    private readonly TimeProvider _timeProvider;
    private readonly ILogger<CaptureProcessingService> _logger;

    public CaptureProcessingService(
        CaptureProcessor processor,
        FaceIngestSettingsMonitor settings,
        TimeProvider timeProvider,
        ILogger<CaptureProcessingService> logger)
    {
        _processor = processor;
        _settings = settings;
        _timeProvider = timeProvider;
        _logger = logger;
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        await Task.Yield();
        _logger.LogInformation(
            "Face ingest processor started processingEnabled={ProcessingEnabled} database={DatabaseEnabled}",
            _settings.Current.ProcessingEnabled,
            _processor.DatabaseEnabled);
        while (!stoppingToken.IsCancellationRequested)
        {
            var settings = _settings.Current;
            if (settings.ProcessingEnabled)
            {
                try
                {
                    await _processor.RunOnceAsync(stoppingToken);
                }
                catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
                {
                    return;
                }
                catch (Exception ex)
                {
                    _logger.LogError(ex, "Face ingest processing round failed; will retry next interval.");
                }
            }

            try
            {
                await Task.Delay(TimeSpan.FromSeconds(Math.Max(1, settings.ProcessingIntervalSeconds)), _timeProvider, stoppingToken);
            }
            catch (OperationCanceledException)
            {
                return;
            }
        }
    }
}

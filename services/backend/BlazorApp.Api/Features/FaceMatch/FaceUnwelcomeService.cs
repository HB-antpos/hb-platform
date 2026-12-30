using BlazorApp.Api.Data;
using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Features.FaceMatch;

/// <summary>
/// 不受欢迎人员名单（原「黑名单」，设计第 14 节）。硬条件全部在这里强制：
/// 1. 事件类别是枚举 ViolenceOrThreat / OrganisedOrRepeatTheft / Other，没有「一般偷窃」；Other 必须有说明，非管理员需要两位不同的批准人；
/// 2. 证据引用必填、到期日必填且上限 12 个月；
/// 3. 非管理员：提交人 ≠ 批准人；<b>管理员一个人批准即可生效（2026-10-13 用户决定）</b>：可以批准自己提交的条目，
///    Other 类别也只需一位管理员批准，自批 / 单人批准在审计里留痕（Result 为 active;self-approved / active;admin-solo）。
///    批准后才把照片放进人脸库，且至少一个生效门店已开启名单（UnwelcomeListEnabled，只看这个开关；
///    专项评估 / 律师确认等记录缺口在门店档案里是警告，不在这里拦截）——开关没开之前，照片只留在私有桶里，不会发往腾讯云；
///    <b>照片能不能用由门店实际使用的引擎说了算（2026-12-30 用户决定）</b>：生效门店全部用自建引擎时，自建引擎收下即生效，
///    腾讯云照样尝试写一份（留着能切回去），失败只提示；其余情况仍以腾讯云为准。自建引擎连不上时退回腾讯云的规则；
/// 4. 撤回 / 到期：先把状态改成 Withdrawn / Expired（接收端只用 Active 条目，立即停止匹配），再 DeletePerson 并删参考照片，
///    删不干净的由后台任务重试（照片键清空即清理完成的标志）；
///    <b>到期后的宽限期（2026-12-03 用户决定）</b>：生效过的条目到期时照旧立即 DeletePerson（停止比对），但参考照片在私有桶里
///    多留 <see cref="FaceMatchUnwelcomeOptions.ExpiredGraceDays"/> 天，期内持有 Approve 权限的人可以续期（重新建人并恢复生效），
///    过期不续则删照片；撤回不享受宽限期（立即清理），宽限期内的条目也可以撤回来提前清理；
/// 5. 复核一个人就够（2026-10-13 用户决定）：任何有复核权限的人判断一次即结案——「是同一个人」→ Confirmed，「不是」→ Dismissed，
///    Dismissed 后命中图提前到期删除；旧版遗留的「已一审、待二审」任务由下一位复核人（含第一复核人本人）直接结案；
/// 6. 命中图与参考照片只经服务端转发查看（对象键只来自数据库、归属校验、只给 Review 权限），每次查看都写持久审计。
/// 全部响应不含姓名与事件细节。
/// </summary>
public sealed class FaceUnwelcomeService(
    SqlSugarContext context,
    IFaceLibrary library,
    IFaceLocalLibraryClient localLibrary,
    FaceLocalLibrarySyncState localState,
    IFaceMatchObjectStore objectStore,
    IFaceMatchSettingsProvider settingsProvider,
    IFaceMatchAudit audit,
    FaceHitAlerts hitAlerts,
    TimeProvider timeProvider,
    ILogger<FaceUnwelcomeService> logger
) : IFaceUnwelcomeService
{
    public const int MaxPageSize = 100;
    private const int MaxEvidenceRefLength = 100;
    private const int MaxCategoryNoteLength = 200;
    private const int MaxDisputeNoteLength = 500;
    private const int MaxReasonLength = 200;
    private const int StatsMinReviewedForFlag = 5;
    private const decimal StatsDismissRateForFlag = 0.8m;

    /// <summary>缩略图响应里回显编号的最大长度（非法的超长输入不原样回显）。</summary>
    private const int MaxEchoIdLength = 64;

    /// <summary>
    /// 批准时先探一下自建引擎在不在：它的机器夜间关机，关着时连接会一直挂起，不能让批准的人等到客户端的两分钟时限。
    /// </summary>
    private static readonly TimeSpan LocalProbeTimeout = TimeSpan.FromSeconds(8);

    /// <summary>探到之后，上传照片并在对端逐张算特征的时限（最多 5 张）。</summary>
    private static readonly TimeSpan LocalStoreTimeout = TimeSpan.FromSeconds(30);

    /// <summary>审计结果后缀：条目已生效，但腾讯云没有收下（切回腾讯云引擎前按它找出要补的人）。Result 列最长 32 位。</summary>
    internal const string NoTencentAuditSuffix = ";no-tencent";

    private readonly ISqlSugarClient _db = context.Db;

    /// <summary>到期后参考照片的宽限期（天）；每次读最新配置。</summary>
    private int ExpiredGraceDays => FaceMatchRules.NormalizeExpiredGraceDays(settingsProvider.Options.Unwelcome.ExpiredGraceDays);

    // ---------- 条目 ----------

    public async Task<FaceMatchPageDto<FaceUnwelcomeEntryDto>> ListEntriesAsync(
        string? status, string? storeCode, int page, int pageSize, FaceMatchActor actor, bool canApprove,
        CancellationToken cancellationToken = default)
    {
        var size = Math.Clamp(pageSize <= 0 ? 20 : pageSize, 1, MaxPageSize);
        var number = Math.Max(1, page);
        var statusValue = ParseEntryStatus(status);
        var statusFilter = statusValue.GetValueOrDefault();
        var code = string.IsNullOrWhiteSpace(storeCode) ? null : storeCode.Trim();
        var allowedStores = await GetAllowedStoresAsync(actor, cancellationToken);

        var rows = await _db.Queryable<FaceUnwelcomeEntry>()
            .WhereIF(statusValue.HasValue, e => e.Status == statusFilter)
            .OrderBy(e => e.SubmittedAtUtc, OrderByType.Desc)
            .ToListAsync(cancellationToken);

        // 门店范围在内存里过滤（条目总量很小）：管理员不限；其他人只能看到与自己门店有交集的条目。
        var visible = rows
            .Where(e => code == null || FaceMatchRules.SplitStoreScope(e.StoreScope).Contains(code, StringComparer.Ordinal))
            .Where(e => allowedStores == null || FaceMatchRules.SplitStoreScope(e.StoreScope).Any(allowedStores.Contains))
            .ToList();

        var pageRows = visible.Skip((number - 1) * size).Take(size).ToList();
        var names = await FaceMatchErrors.LoadUserNamesAsync(
            _db,
            pageRows.SelectMany(e => new[] { e.SubmittedBy, e.ApprovedBy, e.SecondApprovedBy }),
            cancellationToken);
        return new FaceMatchPageDto<FaceUnwelcomeEntryDto>
        {
            Items = pageRows.Select(e => ToDto(e, names, actor, canApprove)).ToList(),
            Page = number,
            PageSize = size,
            HasMore = visible.Count > number * size,
        };
    }

    public async Task<FaceUnwelcomeEntryDto> CreateEntryAsync(
        FaceUnwelcomeEntryCreateRequest request, IReadOnlyList<FaceMatchUpload> photos, FaceMatchActor actor,
        CancellationToken cancellationToken = default)
    {
        if (request.IncidentCategory is not int category || !FaceIncidentCategory.IsValid(category))
        {
            throw FaceMatchErrors.Invalid("incidentCategory", "事件类别只能是暴力或威胁、有组织或反复盗窃、其他。");
        }

        if (!FaceMatchRules.TryNormalizeText(request.CategoryNote, MaxCategoryNoteLength, out var categoryNote))
        {
            throw FaceMatchErrors.Invalid("categoryNote", "类别说明过长或含非法字符（最长 200）。");
        }

        if (category == FaceIncidentCategory.Other && categoryNote == null)
        {
            throw FaceMatchErrors.Invalid("categoryNote", "「其他」类别必须填写说明，并需要两位不同的批准人。");
        }

        if (!FaceMatchRules.TryNormalizeText(request.EvidenceRef, MaxEvidenceRefLength, out var evidenceRef) || evidenceRef == null)
        {
            throw FaceMatchErrors.Invalid("evidenceRef", "证据引用必填（事件记录编号或警方报告编号，最长 100，不要填个人隐私细节）。");
        }

        var nowUtc = timeProvider.GetUtcNow().UtcDateTime;
        if (request.ExpiresAtUtc is not DateTime expiresRaw)
        {
            throw FaceMatchErrors.Invalid("expiresAtUtc", "到期日必填。");
        }

        var expiresAtUtc = DateTime.SpecifyKind(expiresRaw.ToUniversalTime(), DateTimeKind.Utc);
        if (expiresAtUtc <= nowUtc)
        {
            throw FaceMatchErrors.Invalid("expiresAtUtc", "到期日必须晚于当前时间。");
        }

        if (expiresAtUtc > nowUtc.AddMonths(FaceMatchRules.MaxUnwelcomeLifetimeMonths))
        {
            throw FaceMatchErrors.Invalid("expiresAtUtc", $"到期日不能超过 {FaceMatchRules.MaxUnwelcomeLifetimeMonths} 个月。");
        }

        var scope = await NormalizeStoreScopeAsync(request.StoreScope, actor, cancellationToken);

        if (photos.Count is < 1 or > FaceMatchRules.MaxUnwelcomePhotos)
        {
            throw FaceMatchErrors.Invalid("photos", $"参考照片需要 1–{FaceMatchRules.MaxUnwelcomePhotos} 张。");
        }

        var detected = new List<DetectedImage>();
        foreach (var photo in photos)
        {
            if (photo.Bytes.Length == 0 || photo.Bytes.Length > FaceMatchRules.MaxImageBytes)
            {
                throw FaceMatchErrors.Invalid("photos", "参考照片为空或单张超过 5MB。");
            }

            detected.Add(FaceMatchRules.DetectImage(photo.Bytes)
                ?? throw FaceMatchErrors.Invalid("photos", "参考照片只支持 JPG 或 PNG。"));
        }

        if (!objectStore.IsConfigured)
        {
            throw FaceMatchErrors.StoreNotConfigured();
        }

        var entryId = FaceMatchRules.NewId();
        var keys = detected.Select((d, i) => FaceMatchObjectKeys.Unwelcome(entryId, i, d.Extension)).ToList();
        var uploaded = new List<string>();
        try
        {
            for (var i = 0; i < photos.Count; i++)
            {
                await objectStore.PutAsync(keys[i], photos[i].Bytes, detected[i].ContentType, cancellationToken);
                uploaded.Add(keys[i]);
            }

            var entry = new FaceUnwelcomeEntry
            {
                EntryId = entryId,
                TencentPersonId = FaceMatchRules.UnwelcomePersonId(entryId),
                IncidentCategory = (byte)category,
                EvidenceRef = evidenceRef,
                StoreScope = FaceMatchRules.JoinStoreScope(scope),
                SubmittedBy = actor.Id,
                SubmittedAtUtc = nowUtc,
                ReviewDueAtUtc = ReviewDue(expiresAtUtc, nowUtc),
                ExpiresAtUtc = expiresAtUtc,
                Status = FaceUnwelcomeEntryStatus.Pending,
                PhotoObjectKeysJson = FaceMatchRules.SerializeKeys(keys),
                CategoryNote = categoryNote,
            };
            await _db.Insertable(entry).ExecuteCommandAsync(cancellationToken);
            await audit.WriteAsync(actor, FaceMatchAuditActions.EntrySubmit, null, entryId, request.FromCapture ? $"category={category};capture" : $"category={category}", cancellationToken);

            var names = await FaceMatchErrors.LoadUserNamesAsync(_db, [entry.SubmittedBy], cancellationToken);
            return ToDto(entry, names, actor, canApprove: false);
        }
        catch (FaceMatchStoreException ex)
        {
            await TryDeleteObjectsAsync(uploaded, CancellationToken.None);
            throw FaceMatchErrors.FromStore(ex);
        }
        catch
        {
            await TryDeleteObjectsAsync(uploaded, CancellationToken.None);
            throw;
        }
    }

    public async Task<FaceUnwelcomeEntryDto> ApproveEntryAsync(
        string entryId, FaceMatchActor actor, CancellationToken cancellationToken = default)
    {
        var entry = await RequireEntryAsync(entryId, actor, cancellationToken);
        if (entry.Status != FaceUnwelcomeEntryStatus.Pending)
        {
            throw new FaceMatchException(409, "FACE_MATCH_ENTRY_NOT_PENDING", "该条目不是待批准状态。");
        }

        // 管理员一个人批准即可生效：不受「提交人 ≠ 批准人」和「Other 需要两位」的限制；非管理员规则不变。
        var adminSolo = actor.IsAdmin;
        var selfApproval = string.Equals(entry.SubmittedBy, actor.Id, StringComparison.OrdinalIgnoreCase);
        if (selfApproval && !adminSolo)
        {
            throw new FaceMatchException(409, "FACE_MATCH_APPROVER_IS_SUBMITTER", "批准人不能是提交人本人（管理员除外）。");
        }

        if (!adminSolo && string.Equals(entry.ApprovedBy, actor.Id, StringComparison.OrdinalIgnoreCase))
        {
            throw new FaceMatchException(409, "FACE_MATCH_ALREADY_APPROVED_BY_YOU", "你已经批准过该条目，「其他」类别需要另一位批准人。");
        }

        var nowUtc = timeProvider.GetUtcNow().UtcDateTime;
        if (entry.ExpiresAtUtc <= nowUtc)
        {
            throw new FaceMatchException(409, "FACE_MATCH_ENTRY_EXPIRED", "该条目已过到期日，不能再批准。");
        }

        var policyNeeded = ApprovalsNeeded(entry);
        var needed = adminSolo ? 1 : policyNeeded;
        var done = ApprovalsDone(entry);
        var names = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        IReadOnlyList<string> notices = [];

        if (done + 1 < needed)
        {
            // 「其他」类别：第一位批准人只记录，不入名单；第二位不同的批准人才会生效。
            var actorId = actor.Id;
            var pendingStatus = FaceUnwelcomeEntryStatus.Pending;
            var rows = await _db.Updateable<FaceUnwelcomeEntry>()
                .SetColumns(e => new FaceUnwelcomeEntry { ApprovedBy = actorId, ApprovedAtUtc = nowUtc })
                .Where(e => e.EntryId == entry.EntryId && e.Status == pendingStatus && e.ApprovedBy == null)
                .ExecuteCommandAsync(cancellationToken);
            if (rows == 0)
            {
                throw new FaceMatchException(409, "FACE_MATCH_ENTRY_CHANGED", "条目刚刚被其他人修改，请刷新后重试。");
            }

            entry.ApprovedBy = actor.Id;
            entry.ApprovedAtUtc = nowUtc;
            await audit.WriteAsync(actor, FaceMatchAuditActions.EntryApprove, null, entry.EntryId, "first-of-two", cancellationToken);
        }
        else
        {
            var enrollment = await ActivateAsync(entry, actor, nowUtc, cancellationToken);
            notices = enrollment.Notices;
            // 审计留痕：自批、管理员单人批准 Other 类别（本应两位）都要看得出来。Result 列最长 32 位。
            var approvalResult = selfApproval
                ? "active;self-approved"
                : adminSolo && policyNeeded > 1 && done == 0 ? "active;admin-solo" : "active";
            await audit.WriteAsync(
                actor, FaceMatchAuditActions.EntryApprove, null, entry.EntryId, approvalResult + enrollment.AuditSuffix, cancellationToken);
        }

        await FillNamesAsync(names, [entry], cancellationToken);
        return ToDto(entry, names, actor, canApprove: false) with { ActivationNotices = notices };
    }

    /// <summary>
    /// 最后一位批准人通过：读私有桶里的参考照片 → 放进人脸库（见 <see cref="EnrollPersonAsync"/>）→ 条目改 Active。
    /// 没有任何生效门店开启名单（UnwelcomeListEnabled）时拒绝（开关没开就不把照片发往境外）；DB 更新失败或被并发改动时回滚刚建的人员。
    /// </summary>
    private async Task<LibraryEnrollment> ActivateAsync(FaceUnwelcomeEntry entry, FaceMatchActor actor, DateTime nowUtc, CancellationToken cancellationToken)
    {
        var source = await RequireActivationReadyAsync(entry, cancellationToken);

        var enrollment = new LibraryEnrollment();
        try
        {
            await EnrollPersonAsync(entry, source, enrollment, replaceExisting: false, cancellationToken);

            var isSecond = entry.ApprovedBy != null;
            // 表达式里只放局部变量：SqlSugar 会把方法调用 / 三元表达式翻译成 SQL。
            var reviewDue = ReviewDue(entry.ExpiresAtUtc, nowUtc);
            var firstApprover = entry.ApprovedBy;
            var activeStatus = FaceUnwelcomeEntryStatus.Active;
            var pendingStatus = FaceUnwelcomeEntryStatus.Pending;
            var actorId = actor.Id;
            var rows = isSecond
                ? await _db.Updateable<FaceUnwelcomeEntry>()
                    .SetColumns(e => new FaceUnwelcomeEntry
                    {
                        Status = activeStatus,
                        SecondApprovedBy = actorId,
                        SecondApprovedAtUtc = nowUtc,
                        ReviewDueAtUtc = reviewDue,
                        ActivatedAtUtc = nowUtc,
                    })
                    .Where(e => e.EntryId == entry.EntryId && e.Status == pendingStatus && e.ApprovedBy == firstApprover)
                    .ExecuteCommandAsync(cancellationToken)
                : await _db.Updateable<FaceUnwelcomeEntry>()
                    .SetColumns(e => new FaceUnwelcomeEntry
                    {
                        Status = activeStatus,
                        ApprovedBy = actorId,
                        ApprovedAtUtc = nowUtc,
                        ReviewDueAtUtc = reviewDue,
                        ActivatedAtUtc = nowUtc,
                    })
                    .Where(e => e.EntryId == entry.EntryId && e.Status == pendingStatus && e.ApprovedBy == null)
                    .ExecuteCommandAsync(cancellationToken);
            if (rows == 0)
            {
                throw new FaceMatchException(409, "FACE_MATCH_ENTRY_CHANGED", "条目刚刚被其他人修改，请刷新后重试。");
            }

            entry.Status = FaceUnwelcomeEntryStatus.Active;
            if (isSecond)
            {
                entry.SecondApprovedBy = actor.Id;
                entry.SecondApprovedAtUtc = nowUtc;
            }
            else
            {
                entry.ApprovedBy = actor.Id;
                entry.ApprovedAtUtc = nowUtc;
            }

            entry.ReviewDueAtUtc = ReviewDue(entry.ExpiresAtUtc, nowUtc);
            entry.ActivatedAtUtc = nowUtc;
            return enrollment;
        }
        catch (Exception ex) when (ex is FaceLibraryException or FaceMatchStoreException or FaceMatchException)
        {
            await RollbackEnrollmentAsync(entry, enrollment);
            throw ConvertActivationFailure(ex);
        }
    }

    /// <summary>
    /// 入名单（批准生效 / 到期后续期）的前置条件：功能开启、腾讯云可用、私有桶已配置、至少一个生效门店开启了名单、参考照片还在。
    /// 返回参考照片的对象键，以及照片能不能用由谁说了算。
    /// </summary>
    private async Task<ActivationSource> RequireActivationReadyAsync(FaceUnwelcomeEntry entry, CancellationToken cancellationToken)
    {
        var settings = settingsProvider.Resolved;
        if (!settings.Enabled || !library.IsAvailable)
        {
            throw FaceMatchErrors.Disabled(settings.DisabledReason);
        }

        if (!objectStore.IsConfigured)
        {
            throw FaceMatchErrors.StoreNotConfigured();
        }

        var scope = FaceMatchRules.SplitStoreScope(entry.StoreScope);
        var enabledStores = await _db.Queryable<FaceStoreProfile>()
            .Where(p => scope.Contains(p.StoreCode) && p.UnwelcomeListEnabled)
            .Select(p => new { p.StoreCode, p.Engine })
            .ToListAsync(cancellationToken);
        if (enabledStores.Count == 0)
        {
            throw new FaceMatchException(
                409, "FACE_MATCH_UNWELCOME_NOT_ENABLED",
                "生效门店都还没有开启「不受欢迎人员名单」，不能批准入名单；请先在门店档案里开启。");
        }

        var keys = FaceMatchRules.ParseKeys(entry.PhotoObjectKeysJson);
        if (keys.Count == 0)
        {
            throw FaceMatchErrors.ImageGone();
        }

        // 只要有一家店用的不是自建引擎（腾讯云，或「跟随接收服务配置」——这里看不到那份配置），就仍以腾讯云为准：
        // 否则条目显示已生效，那家店却比对不到这个人。
        return new ActivationSource(keys, enabledStores.All(p => p.Engine == FaceStoreEngine.Local));
    }

    /// <summary>生效前的准备结果：参考照片的对象键；<paramref name="LocalDecides"/> 为 true 表示照片能不能用由自建引擎说了算。</summary>
    private sealed record ActivationSource(IReadOnlyList<string> Keys, bool LocalDecides);

    /// <summary>一次放库的进度：后续任何一步失败时据此回滚；成功后据此给操作人提示、写审计。</summary>
    private sealed class LibraryEnrollment
    {
        public bool TencentCreated { get; set; }
        public bool LocalStored { get; set; }
        public bool LocalRejectedSome { get; set; }

        /// <summary>自建引擎已收下、腾讯云没有建出这个人。</summary>
        public bool TencentBackupMissing => LocalStored && !TencentCreated;

        public string AuditSuffix => TencentBackupMissing ? NoTencentAuditSuffix : string.Empty;

        public IReadOnlyList<string> Notices =>
        [
            .. TencentBackupMissing ? new[] { FaceUnwelcomeActivationNotices.TencentBackupMissing } : [],
            .. LocalRejectedSome ? new[] { FaceUnwelcomeActivationNotices.PhotosRejected } : [],
        ];
    }

    /// <summary>
    /// 把参考照片放进人脸库。以腾讯云为准的条目：腾讯云收下才算数（自建那份由 <see cref="FaceLocalLibrarySync"/> 每分钟核对补上）。
    /// 以自建引擎为准的条目：
    /// 1. 自建引擎一张可用的人脸都没检出 → 照片不可用，也不再把照片发往腾讯云；
    /// 2. 自建引擎收下 → 腾讯云尽力写一份，失败只记日志和提示，不影响生效；
    /// 3. 自建引擎连不上 → 退回「腾讯云收下才算数」（自建那份等它恢复后由核对任务补上），夜间关机时段照样能批准。
    /// </summary>
    private async Task EnrollPersonAsync(
        FaceUnwelcomeEntry entry, ActivationSource source, LibraryEnrollment enrollment, bool replaceExisting, CancellationToken cancellationToken)
    {
        var images = new List<byte[]>();
        foreach (var key in source.Keys)
        {
            images.Add(await objectStore.ReadAsync(key, FaceMatchRules.MaxImageBytes, cancellationToken));
        }

        if (!source.LocalDecides)
        {
            await CreateTencentPersonAsync(entry, images, enrollment, replaceExisting, cancellationToken);
            return;
        }

        var localAccepted = await TryStoreLocallyAsync(entry, source.Keys, images, enrollment, cancellationToken);
        try
        {
            await CreateTencentPersonAsync(entry, images, enrollment, replaceExisting, cancellationToken);
        }
        catch (FaceLibraryException ex) when (localAccepted)
        {
            logger.LogWarning(
                "名单条目已由自建引擎收下，腾讯云备份未完成: Entry={EntryId}, Kind={Kind}, Code={Code}", entry.EntryId, ex.Kind, ex.Code);
        }
        catch (FaceLibraryException ex) when (ex.Kind == FaceLibraryFailureKind.InvalidImage)
        {
            // 自建引擎没机会看这些照片，不能告诉用户「照片不可用」。
            throw FaceMatchErrors.LocalEngineOffline();
        }
    }

    /// <summary>
    /// 让自建引擎当场收下这个人。返回 true = 已收下；false = 连不上（没配置 / 关机 / 超时 / 鉴权失败）；
    /// 一张可用的人脸都没有时抛「照片不可用」。同步标签与核对任务一致，条目生效后核对任务不会重传。
    /// 条目此刻还没生效也不要紧：接收端命中后只认 Active 条目，核对任务也会把多出来的人删掉。
    /// </summary>
    private async Task<bool> TryStoreLocallyAsync(
        FaceUnwelcomeEntry entry, IReadOnlyList<string> keys, IReadOnlyList<byte[]> images, LibraryEnrollment enrollment, CancellationToken cancellationToken)
    {
        if (!localLibrary.IsConfigured)
        {
            return false;
        }

        FaceLocalLibraryPutResult result;
        try
        {
            using (var probe = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken))
            {
                probe.CancelAfter(LocalProbeTimeout);
                await localLibrary.ListAsync(FaceMatchRules.UnwelcomeGroupId, probe.Token);
            }

            using var store = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
            store.CancelAfter(LocalStoreTimeout);
            result = await localLibrary.PutPersonAsync(
                FaceMatchRules.UnwelcomeGroupId, entry.TencentPersonId, FaceLocalLibrarySync.BuildTag(keys), images, store.Token);
        }
        catch (Exception ex) when (ex is FaceLocalLibraryException
            || (ex is OperationCanceledException && !cancellationToken.IsCancellationRequested))
        {
            logger.LogWarning(
                "名单条目入库时自建引擎不可用，改以腾讯云为准: Entry={EntryId}, Code={Code}",
                entry.EntryId, ex is FaceLocalLibraryException local ? local.Code : "timeout");
            return false;
        }

        if (!result.Stored)
        {
            throw FaceMatchErrors.PhotoUnusable();
        }

        localState.Forget(FaceMatchRules.UnwelcomeGroupId, entry.TencentPersonId);
        enrollment.LocalStored = true;
        enrollment.LocalRejectedSome = result.RejectedPhotoIndexes.Count > 0;
        return true;
    }

    /// <summary>
    /// 在腾讯云名单库建人（第 1 张建人，其余追加人脸）。有一张照片没通过腾讯云的人脸检测就抛出；
    /// 人员一建出来就记进 <paramref name="enrollment"/>，调用方据此回滚。
    /// </summary>
    private async Task CreateTencentPersonAsync(
        FaceUnwelcomeEntry entry, IReadOnlyList<byte[]> images, LibraryEnrollment enrollment, bool replaceExisting, CancellationToken cancellationToken)
    {
        if (replaceExisting)
        {
            // 兜底：上一次续期失败后回滚没删掉的人员会让 CreatePerson 报「人员已存在」；先删一次（不存在视为成功）让续期可以重试。
            await library.DeletePersonAsync(entry.TencentPersonId, cancellationToken);
        }

        await library.EnsureGroupAsync(FaceMatchRules.UnwelcomeGroupId, FaceMatchRules.UnwelcomeGroupId, cancellationToken);
        await library.CreatePersonAsync(
            FaceMatchRules.UnwelcomeGroupId, entry.TencentPersonId, entry.EntryId, images[0], cancellationToken);
        enrollment.TencentCreated = true;
        if (images.Count > 1)
        {
            var created = await library.CreateFacesAsync(entry.TencentPersonId, images.Skip(1).ToList(), cancellationToken);
            if (created.Count < images.Count - 1)
            {
                throw new FaceLibraryException(
                    FaceLibraryFailureKind.InvalidImage, "PartialFaces", "部分参考照片没有通过腾讯云的人脸检测。");
            }
        }
    }

    /// <summary>条目没能生效：把刚放进两边人脸库的人员删掉。</summary>
    private async Task RollbackEnrollmentAsync(FaceUnwelcomeEntry entry, LibraryEnrollment enrollment)
    {
        if (enrollment.TencentCreated)
        {
            await TryDeletePersonAsync(entry.TencentPersonId);
        }

        if (!enrollment.LocalStored)
        {
            return;
        }

        try
        {
            using var timeout = new CancellationTokenSource(LocalProbeTimeout);
            await localLibrary.DeletePersonAsync(FaceMatchRules.UnwelcomeGroupId, entry.TencentPersonId, timeout.Token);
        }
        catch (Exception ex) when (ex is FaceLocalLibraryException or OperationCanceledException)
        {
            // 不用人工处理：条目不是 Active，接收端不会认；核对任务下一轮会把这个多出来的人删掉。
            logger.LogWarning("名单入库失败后回滚自建引擎人员未完成，由核对任务清理: Entry={EntryId}", entry.EntryId);
        }
    }

    /// <summary>把腾讯云 / 私有桶的失败转换成对外的错误（FaceMatchException 原样返回）。</summary>
    private static Exception ConvertActivationFailure(Exception ex) => ex switch
    {
        FaceLibraryException library => FaceMatchErrors.FromLibrary(library),
        FaceMatchStoreException store => FaceMatchErrors.FromStore(store),
        _ => ex,
    };

    /// <summary>
    /// 续期。两种情况：
    /// 1. 条目生效中：只把到期日往后延（腾讯云人员不动），到期提醒日随之重算；
    /// 2. 条目已到期但仍在宽限期内（生效过、参考照片还在）：用留存的参考照片重新在腾讯云建人，条目恢复生效。
    /// 其余状态（待批准 / 已撤回 / 照片已清理）不能续期。新到期日必须晚于当前时间与原到期日，且距今不超过 12 个月。
    /// 权限：续期等同于重新批准保留这个人的生物识别信息，由控制器要求 Approve；这里不再区分提交人 / 批准人
    /// （条目已经按规则批准生效过一次）。每次续期写审计。
    /// </summary>
    public async Task<FaceUnwelcomeEntryDto> RenewEntryAsync(
        string entryId, FaceUnwelcomeRenewRequest request, FaceMatchActor actor, CancellationToken cancellationToken = default)
    {
        var entry = await RequireEntryAsync(entryId, actor, cancellationToken);
        var nowUtc = timeProvider.GetUtcNow().UtcDateTime;
        if (request.ExpiresAtUtc is not DateTime expiresRaw)
        {
            throw FaceMatchErrors.Invalid("expiresAtUtc", "新的到期日必填。");
        }

        var newExpiresAtUtc = DateTime.SpecifyKind(expiresRaw.ToUniversalTime(), DateTimeKind.Utc);
        if (newExpiresAtUtc <= nowUtc)
        {
            throw FaceMatchErrors.Invalid("expiresAtUtc", "新的到期日必须晚于当前时间。");
        }

        if (newExpiresAtUtc > nowUtc.AddMonths(FaceMatchRules.MaxUnwelcomeLifetimeMonths))
        {
            throw FaceMatchErrors.Invalid("expiresAtUtc", $"新的到期日距今不能超过 {FaceMatchRules.MaxUnwelcomeLifetimeMonths} 个月。");
        }

        if (newExpiresAtUtc <= entry.ExpiresAtUtc)
        {
            throw FaceMatchErrors.Invalid("expiresAtUtc", "新的到期日必须晚于原到期日（续期只能往后延）。");
        }

        string result;
        IReadOnlyList<string> notices = [];
        if (entry.Status == FaceUnwelcomeEntryStatus.Active)
        {
            // 生效中：只改到期日。条件更新只认「仍是 Active」——后台任务刚把它停用（Expired）时这里更新不到，
            // 让用户刷新后走「到期后续期」，避免出现「状态已到期、到期日却在未来」的条目。
            var reviewDue = ReviewDue(newExpiresAtUtc, nowUtc);
            var activeStatus = FaceUnwelcomeEntryStatus.Active;
            var rows = await _db.Updateable<FaceUnwelcomeEntry>()
                .SetColumns(e => new FaceUnwelcomeEntry { ExpiresAtUtc = newExpiresAtUtc, ReviewDueAtUtc = reviewDue })
                .Where(e => e.EntryId == entry.EntryId && e.Status == activeStatus)
                .ExecuteCommandAsync(cancellationToken);
            if (rows == 0)
            {
                throw new FaceMatchException(409, "FACE_MATCH_ENTRY_CHANGED", "条目刚刚被其他人修改，请刷新后重试。");
            }

            entry.ExpiresAtUtc = newExpiresAtUtc;
            entry.ReviewDueAtUtc = reviewDue;
            result = "extended";
        }
        else if (FaceMatchRules.IsInExpiredGrace(entry, nowUtc, ExpiredGraceDays))
        {
            if (entry.PersonDeletedAtUtc == null)
            {
                // 刚到期、后台任务还没把腾讯云人员删完：这时重新建人会和那次删除撞在一起（建好的人员被随后到达的删除删掉）。
                throw new FaceMatchException(
                    409, "FACE_MATCH_ENTRY_CLEANUP_IN_PROGRESS", "条目刚到期，系统正在停用它，请几分钟后再续期。");
            }

            var enrollment = await ReactivateAsync(entry, newExpiresAtUtc, nowUtc, cancellationToken);
            notices = enrollment.Notices;
            result = "reactivated" + enrollment.AuditSuffix;
        }
        else
        {
            throw new FaceMatchException(
                409, "FACE_MATCH_ENTRY_NOT_RENEWABLE",
                "只有生效中、或到期后仍在宽限期内的条目可以续期；参考照片清理后请重新提交。");
        }

        await audit.WriteAsync(actor, FaceMatchAuditActions.EntryRenew, null, entry.EntryId, result, cancellationToken);

        var names = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        await FillNamesAsync(names, [entry], cancellationToken);
        // 能调用到这里的人一定持有 Approve（控制器策略），返回值里的 canApprove / canRenew 按持有计算。
        return ToDto(entry, names, actor, canApprove: true) with { ActivationNotices = notices };
    }

    /// <summary>
    /// 到期后续期：重新把照片放进人脸库 → 条目恢复 Active 并写新到期日。条件更新要求条目仍是「已到期、人员已删、照片还在」，
    /// 更新不到（期间被撤回 / 被别人续期 / 照片被清理）或任何一步失败都回滚刚建的人员。
    /// </summary>
    private async Task<LibraryEnrollment> ReactivateAsync(
        FaceUnwelcomeEntry entry, DateTime newExpiresAtUtc, DateTime nowUtc, CancellationToken cancellationToken)
    {
        var source = await RequireActivationReadyAsync(entry, cancellationToken);

        var enrollment = new LibraryEnrollment();
        try
        {
            await EnrollPersonAsync(entry, source, enrollment, replaceExisting: true, cancellationToken);

            // 表达式里只放局部变量：SqlSugar 会把方法调用翻译成 SQL；清空可空列用值为 null 的局部变量（生成参数化的 NULL）。
            var reviewDue = ReviewDue(newExpiresAtUtc, nowUtc);
            var activeStatus = FaceUnwelcomeEntryStatus.Active;
            var expiredStatus = FaceUnwelcomeEntryStatus.Expired;
            DateTime? notDeleted = null;
            var rows = await _db.Updateable<FaceUnwelcomeEntry>()
                .SetColumns(e => new FaceUnwelcomeEntry
                {
                    Status = activeStatus,
                    ExpiresAtUtc = newExpiresAtUtc,
                    ReviewDueAtUtc = reviewDue,
                    ActivatedAtUtc = nowUtc,
                    PersonDeletedAtUtc = notDeleted,
                })
                .Where(e => e.EntryId == entry.EntryId
                    && e.Status == expiredStatus
                    && e.PersonDeletedAtUtc != null
                    && e.PhotoObjectKeysJson != "[]")
                .ExecuteCommandAsync(cancellationToken);
            if (rows == 0)
            {
                throw new FaceMatchException(409, "FACE_MATCH_ENTRY_CHANGED", "条目刚刚被其他人修改，请刷新后重试。");
            }

            entry.Status = FaceUnwelcomeEntryStatus.Active;
            entry.ExpiresAtUtc = newExpiresAtUtc;
            entry.ReviewDueAtUtc = reviewDue;
            entry.ActivatedAtUtc = nowUtc;
            entry.PersonDeletedAtUtc = null;
            return enrollment;
        }
        catch (Exception ex) when (ex is FaceLibraryException or FaceMatchStoreException or FaceMatchException)
        {
            await RollbackEnrollmentAsync(entry, enrollment);
            throw ConvertActivationFailure(ex);
        }
    }

    public async Task<FaceUnwelcomeEntryDto> WithdrawEntryAsync(
        string entryId, FaceUnwelcomeWithdrawRequest request, FaceMatchActor actor, CancellationToken cancellationToken = default)
    {
        if (!FaceMatchRules.TryNormalizeText(request.Reason, MaxReasonLength, out _))
        {
            throw FaceMatchErrors.Invalid("reason", "撤回原因过长或含非法字符（最长 200）。");
        }

        var entry = await RequireEntryAsync(entryId, actor, cancellationToken);
        var nowUtc = timeProvider.GetUtcNow().UtcDateTime;
        // 待批准 / 生效中可以撤回；到期后还在宽限期内（参考照片按规则保留着）的也可以撤回——不想等宽限期结束、要求立即清理照片时用。
        if (entry.Status is FaceUnwelcomeEntryStatus.Pending or FaceUnwelcomeEntryStatus.Active
            || FaceMatchRules.IsInExpiredGrace(entry, nowUtc, ExpiredGraceDays))
        {
            // 先把状态改掉（接收端只用 Active 条目，立刻停止匹配），再清理腾讯云人员与参考照片。
            var withdrawnStatus = FaceUnwelcomeEntryStatus.Withdrawn;
            var pendingStatus = FaceUnwelcomeEntryStatus.Pending;
            var activeStatus = FaceUnwelcomeEntryStatus.Active;
            var expiredStatus = FaceUnwelcomeEntryStatus.Expired;
            var rows = await _db.Updateable<FaceUnwelcomeEntry>()
                .SetColumns(e => new FaceUnwelcomeEntry { Status = withdrawnStatus })
                .Where(e => e.EntryId == entry.EntryId
                    && (e.Status == pendingStatus || e.Status == activeStatus || e.Status == expiredStatus))
                .ExecuteCommandAsync(cancellationToken);
            if (rows > 0)
            {
                entry.Status = FaceUnwelcomeEntryStatus.Withdrawn;
                await audit.WriteAsync(actor, FaceMatchAuditActions.EntryWithdraw, null, entry.EntryId, "ok", cancellationToken);
                await CleanupEntryAsync(entry, CancellationToken.None);
            }
        }

        var names = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        await FillNamesAsync(names, [entry], cancellationToken);
        return ToDto(entry, names, actor, canApprove: false);
    }

    public async Task<FaceUnwelcomeEntryDto> SetDisputeNoteAsync(
        string entryId, FaceUnwelcomeDisputeRequest request, FaceMatchActor actor, CancellationToken cancellationToken = default)
    {
        if (!FaceMatchRules.TryNormalizeText(request.Note, MaxDisputeNoteLength, out var note))
        {
            throw FaceMatchErrors.Invalid("note", "申诉 / 更正说明过长或含非法字符（最长 500）。");
        }

        var entry = await RequireEntryAsync(entryId, actor, cancellationToken);
        entry.DisputeNote = note;
        await _db.Updateable(entry).UpdateColumns(e => new { e.DisputeNote }).ExecuteCommandAsync(cancellationToken);
        await audit.WriteAsync(actor, FaceMatchAuditActions.EntryDispute, null, entry.EntryId, "ok", cancellationToken);

        var names = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        await FillNamesAsync(names, [entry], cancellationToken);
        return ToDto(entry, names, actor, canApprove: false);
    }

    /// <summary>
    /// 清理一条已失效（Withdrawn / Expired）条目，分两步，每步做完都落库，没做完的后台任务下一轮接着做：
    /// 1. DeletePerson（不存在视为成功）→ 记下 PersonDeletedAtUtc（停止比对；之后不再重复调用腾讯云）；
    /// 2. 删参考照片 → 照片键清空（「清理完成」的标志）。生效过的条目到期后处于宽限期时这一步先不做，照片留着等续期，
    ///    宽限期结束后再删；撤回的条目与从未生效就过期的条目立即删。
    /// 返回 true 表示这一轮该做的都做完了（宽限期内只做完第 1 步也算），false 表示有步骤失败、需要下一轮重试。
    /// 传入的 entry 会同步成最新状态（调用方接着用它生成返回值）。
    /// </summary>
    internal async Task<bool> CleanupEntryAsync(FaceUnwelcomeEntry entry, CancellationToken cancellationToken)
    {
        if (FaceMatchRules.ParseKeys(entry.PhotoObjectKeysJson).Count == 0)
        {
            return true;
        }

        if (!library.IsAvailable)
        {
            return false;
        }

        // 动手前重新读一次：调用方手里的行可能是几秒前读的，期间条目可能刚被续期恢复成生效——那就什么都不能删。
        var current = await _db.Queryable<FaceUnwelcomeEntry>().FirstAsync(e => e.EntryId == entry.EntryId, cancellationToken);
        if (current == null
            || current.Status is not (FaceUnwelcomeEntryStatus.Expired or FaceUnwelcomeEntryStatus.Withdrawn))
        {
            return true;
        }

        var nowUtc = timeProvider.GetUtcNow().UtcDateTime;
        var expiredStatus = FaceUnwelcomeEntryStatus.Expired;
        var withdrawnStatus = FaceUnwelcomeEntryStatus.Withdrawn;
        if (current.PersonDeletedAtUtc == null)
        {
            try
            {
                await library.DeletePersonAsync(current.TencentPersonId, cancellationToken);
            }
            catch (FaceLibraryException ex)
            {
                logger.LogWarning("名单条目清理时腾讯云删除未完成: Entry={EntryId}, Kind={Kind}, Code={Code}", entry.EntryId, ex.Kind, ex.Code);
                return false;
            }

            // 先删后记：续期要等这个标记出现才允许重新建人，所以「删除」和「重新建人」不会交叉。
            await _db.Updateable<FaceUnwelcomeEntry>()
                .SetColumns(e => new FaceUnwelcomeEntry { PersonDeletedAtUtc = nowUtc })
                .Where(e => e.EntryId == current.EntryId
                    && (e.Status == expiredStatus || e.Status == withdrawnStatus)
                    && e.PersonDeletedAtUtc == null)
                .ExecuteCommandAsync(cancellationToken);
            current.PersonDeletedAtUtc = nowUtc;
            entry.PersonDeletedAtUtc = nowUtc;
        }

        if (FaceMatchRules.ShouldKeepExpiredPhotos(current, nowUtc, ExpiredGraceDays))
        {
            // 宽限期内：腾讯云人员已删、比对已停，参考照片留在私有桶等续期。
            return true;
        }

        var keys = FaceMatchRules.ParseKeys(current.PhotoObjectKeysJson);
        if (!await TryDeleteObjectsAsync(keys, cancellationToken))
        {
            return false;
        }

        // 只在条目仍然失效时清空照片键（续期成功的条目不会走到这里，条件更新是最后一道保险）。
        await _db.Updateable<FaceUnwelcomeEntry>()
            .SetColumns(e => new FaceUnwelcomeEntry { PhotoObjectKeysJson = "[]" })
            .Where(e => e.EntryId == current.EntryId && (e.Status == expiredStatus || e.Status == withdrawnStatus))
            .ExecuteCommandAsync(cancellationToken);
        entry.PhotoObjectKeysJson = "[]";
        return true;
    }

    // ---------- 复核任务 ----------

    public async Task<FaceMatchPageDto<FaceUnwelcomeTaskDto>> ListTasksAsync(
        string? status, string? storeCode, int page, int pageSize, FaceMatchActor actor, CancellationToken cancellationToken = default)
    {
        var size = Math.Clamp(pageSize <= 0 ? 20 : pageSize, 1, MaxPageSize);
        var number = Math.Max(1, page);
        var statusValue = ParseReviewStatus(status);
        var statusFilter = statusValue.GetValueOrDefault();
        var code = string.IsNullOrWhiteSpace(storeCode) ? null : storeCode.Trim();
        var allowedStores = await GetAllowedStoresAsync(actor, cancellationToken);
        var allowedList = allowedStores?.ToList() ?? [];

        var rows = await _db.Queryable<FaceMatchTask>()
            .WhereIF(statusValue.HasValue, t => t.ReviewStatus == statusFilter)
            .WhereIF(code != null, t => t.StoreCode == code)
            .WhereIF(allowedStores != null, t => allowedList.Contains(t.StoreCode))
            .OrderBy(t => t.CapturedAtUtc, OrderByType.Desc)
            .Skip((number - 1) * size)
            .Take(size + 1)
            .ToListAsync(cancellationToken);

        var pageRows = rows.Take(size).ToList();
        var dtos = await BuildTaskDtosAsync(pageRows, actor, cancellationToken);
        return new FaceMatchPageDto<FaceUnwelcomeTaskDto>
        {
            Items = dtos,
            Page = number,
            PageSize = size,
            HasMore = rows.Count > size,
        };
    }

    public async Task<FaceUnwelcomeTaskDto> ReviewTaskAsync(
        string taskId, FaceUnwelcomeReviewRequest request, FaceMatchActor actor, CancellationToken cancellationToken = default)
    {
        var verdict = request.Verdict?.Trim();
        if (verdict is not ("match" or "notMatch"))
        {
            throw FaceMatchErrors.Invalid("verdict", "复核结论只能是 match（是同一个人）或 notMatch（不是）。");
        }

        var task = await RequireTaskAsync(taskId, actor, cancellationToken);
        if (!string.IsNullOrWhiteSpace(task.MergedIntoTaskId) && task.ReviewStatus == FaceMatchReviewStatus.Pending)
        {
            // 这一条已并入更早的命中：结论记在主任务上，同一个人只判断一次。
            task = await RequireTaskAsync(task.MergedIntoTaskId, actor, cancellationToken);
        }

        if (task.ReviewStatus != FaceMatchReviewStatus.Pending)
        {
            throw new FaceMatchException(409, "FACE_MATCH_TASK_CLOSED", "该任务已经复核结束。");
        }

        if (string.IsNullOrEmpty(task.ImageObjectKey))
        {
            // 命中图已到期删除：没有可对照的现场图，不能再复核。
            throw FaceMatchErrors.ImageGone();
        }

        var nowUtc = timeProvider.GetUtcNow().UtcDateTime;
        // 一个人就够：判断一次即结案。驳回后命中图不再有留存必要：提前到期，由后台任务删除（只保留元数据与分数用于误报统计）。
        var dismissed = verdict == "notMatch";
        var imageDeleteAt = dismissed && task.ImageDeleteAtUtc > nowUtc ? nowUtc : task.ImageDeleteAtUtc;
        // 表达式里只放局部变量：SqlSugar 会把三元表达式 / 方法调用翻译成 SQL。
        var newStatus = dismissed ? FaceMatchReviewStatus.Dismissed : FaceMatchReviewStatus.Confirmed;
        var pendingStatus = FaceMatchReviewStatus.Pending;
        var actorId = actor.Id;
        string step;
        int rows;
        if (string.IsNullOrEmpty(task.FirstReviewerId))
        {
            step = "first";
            rows = await _db.Updateable<FaceMatchTask>()
                .SetColumns(t => new FaceMatchTask
                {
                    FirstReviewerId = actorId,
                    FirstReviewedAtUtc = nowUtc,
                    ReviewStatus = newStatus,
                    ImageDeleteAtUtc = imageDeleteAt,
                })
                .Where(t => t.TaskId == task.TaskId && t.ReviewStatus == pendingStatus && t.FirstReviewerId == null)
                .ExecuteCommandAsync(cancellationToken);
            task.FirstReviewerId = actor.Id;
            task.FirstReviewedAtUtc = nowUtc;
        }
        else
        {
            // 旧版遗留：第一复核人已判断「是同一个人」、还在等第二个人（两人复核已取消）。
            // 现在由当前这位复核人直接结案（允许就是第一复核人本人），记在 Second* 列里留痕。
            step = "legacy-second";
            var firstReviewer = task.FirstReviewerId;
            rows = await _db.Updateable<FaceMatchTask>()
                .SetColumns(t => new FaceMatchTask
                {
                    SecondReviewerId = actorId,
                    SecondReviewedAtUtc = nowUtc,
                    ReviewStatus = newStatus,
                    ImageDeleteAtUtc = imageDeleteAt,
                })
                .Where(t => t.TaskId == task.TaskId
                    && t.ReviewStatus == pendingStatus
                    && t.SecondReviewerId == null
                    && t.FirstReviewerId == firstReviewer)
                .ExecuteCommandAsync(cancellationToken);
            task.SecondReviewerId = actor.Id;
            task.SecondReviewedAtUtc = nowUtc;
        }

        task.ReviewStatus = newStatus;
        task.ImageDeleteAtUtc = imageDeleteAt;

        if (rows == 0)
        {
            throw new FaceMatchException(409, "FACE_MATCH_TASK_CHANGED", "任务刚刚被其他人复核，请刷新后重试。");
        }

        await hitAlerts.OnConcludedAsync(task.TaskId, FaceMatchAudit.Sanitize(actor.Name, 100) ?? actor.Id, cancellationToken);
        await audit.WriteAsync(actor, FaceMatchAuditActions.TaskReview, task.StoreCode, task.TaskId, $"{step}:{verdict}", cancellationToken);
        return (await BuildTaskDtosAsync([task], actor, cancellationToken))[0];
    }

    public async Task<FaceMatchImageContent> GetTaskImageAsync(string taskId, FaceMatchActor actor, CancellationToken cancellationToken = default)
    {
        string? storeCode = null;
        try
        {
            var task = await RequireTaskAsync(taskId, actor, cancellationToken);
            storeCode = task.StoreCode;
            if (!FaceMatchObjectKeys.IsAllowedHitImageKey(task.ImageObjectKey))
            {
                throw FaceMatchErrors.ImageGone();
            }

            var content = await ReadImageAsync(task.ImageObjectKey, cancellationToken);
            await audit.WriteAsync(actor, FaceMatchAuditActions.TaskViewCapture, task.StoreCode, task.TaskId, "ok", cancellationToken);
            return content;
        }
        catch (FaceMatchException ex) when (ex.Code != "FACE_MATCH_AUDIT_FAILED")
        {
            await TryAuditRejectedAsync(actor, FaceMatchAuditActions.TaskViewCapture, storeCode, taskId, ex.Code);
            throw;
        }
    }

    public async Task<FaceMatchImageContent> GetReferencePhotoAsync(
        string taskId, int index, FaceMatchActor actor, CancellationToken cancellationToken = default)
    {
        string? storeCode = null;
        var targetRef = $"{taskId}:{index}";
        try
        {
            var task = await RequireTaskAsync(taskId, actor, cancellationToken);
            storeCode = task.StoreCode;
            var entry = await _db.Queryable<FaceUnwelcomeEntry>().FirstAsync(e => e.EntryId == task.EntryId, cancellationToken)
                ?? throw FaceMatchErrors.ImageGone();
            // 条目已撤回 / 过期时照片已清理（或即将清理），不再提供查看。
            if (entry.Status is not (FaceUnwelcomeEntryStatus.Active or FaceUnwelcomeEntryStatus.Pending))
            {
                throw FaceMatchErrors.ImageGone();
            }

            var keys = FaceMatchRules.ParseKeys(entry.PhotoObjectKeysJson);
            if (index < 0 || index >= keys.Count || !FaceMatchObjectKeys.IsSafeKey(keys[index]))
            {
                throw FaceMatchErrors.ImageGone();
            }

            var content = await ReadImageAsync(keys[index], cancellationToken);
            await audit.WriteAsync(actor, FaceMatchAuditActions.TaskViewReference, task.StoreCode, targetRef, "ok", cancellationToken);
            return content;
        }
        catch (FaceMatchException ex) when (ex.Code != "FACE_MATCH_AUDIT_FAILED")
        {
            await TryAuditRejectedAsync(actor, FaceMatchAuditActions.TaskViewReference, storeCode, targetRef, ex.Code);
            throw;
        }
    }

    /// <summary>
    /// 名单条目参考照片：给条目列表的「查看照片」用（批准前核对照片、管理人回看）。
    /// 门店范围与不存在共用 404（RequireEntryAsync）；待批准 / 已生效条目可看，到期后仍在宽限期内（续期前要核对是谁）的也可看；
    /// 已撤回、或到期且过了宽限期的条目照片已清理或即将清理，返回 FACE_MATCH_IMAGE_GONE；
    /// 对象键只来自数据库并校验前缀，每次查看（含被拒绝）都写持久审计，审计写不进去就不返回图片。
    /// </summary>
    public async Task<FaceMatchImageContent> GetEntryPhotoAsync(
        string entryId, int index, FaceMatchActor actor, CancellationToken cancellationToken = default)
    {
        string? storeCode = null;
        var targetRef = $"{entryId}:{index}";
        try
        {
            var entry = await RequireEntryAsync(entryId, actor, cancellationToken);
            // 条目可能覆盖多家门店：审计门店只在单店条目时填，多店留空（与缩略图批量审计口径一致）。
            var scope = FaceMatchRules.SplitStoreScope(entry.StoreScope);
            storeCode = scope.Count == 1 ? scope[0] : null;
            if (!FaceMatchRules.IsEntryPhotoViewable(entry, timeProvider.GetUtcNow().UtcDateTime, ExpiredGraceDays))
            {
                throw FaceMatchErrors.ImageGone();
            }

            var keys = FaceMatchRules.ParseKeys(entry.PhotoObjectKeysJson);
            if (index < 0 || index >= keys.Count || !FaceMatchObjectKeys.IsSafeKey(keys[index]))
            {
                throw FaceMatchErrors.ImageGone();
            }

            var content = await ReadImageAsync(keys[index], cancellationToken);
            await audit.WriteAsync(actor, FaceMatchAuditActions.EntryViewPhoto, storeCode, targetRef, "ok", cancellationToken);
            return content;
        }
        catch (FaceMatchException ex) when (ex.Code != "FACE_MATCH_AUDIT_FAILED")
        {
            await TryAuditRejectedAsync(actor, FaceMatchAuditActions.EntryViewPhoto, storeCode, targetRef, ex.Code);
            throw;
        }
    }

    /// <summary>
    /// 条目列表的缩略图：每个条目取第 1 张参考照片，服务端缩成最长边 128 像素、不带元数据的 JPEG（与抓拍缩略图同一个缩图函数）。
    /// 保护措施与「查看照片」一致，只是批量：
    /// 1. 客户端只传条目编号，对象键只来自数据库并校验前缀；编号非法、不存在、不在自己门店范围的项一律 denied（不泄露编号是否存在）；
    /// 2. 可见规则同「查看照片」：待批准 / 已生效 / 到期后仍在宽限期内；已撤回或过了宽限期的项是 gone；
    /// 3. 单项读取失败只让该项 gone，失败原因只汇总计数（日志里没有编号、对象键与图片）；
    /// 4. 一次请求恰好写一条审计（不逐张记、不含编号），写失败整个请求失败、不返回任何图片字节。
    /// </summary>
    public async Task<FaceThumbnailResponse> GetEntryThumbnailsAsync(
        FaceUnwelcomeEntryThumbnailRequest request, FaceMatchActor actor, CancellationToken cancellationToken = default)
    {
        var ids = request?.EntryIds;
        if (ids == null || ids.Count < 1 || ids.Count > FaceThumbnailService.MaxItems)
        {
            throw FaceMatchErrors.Invalid("entryIds", $"一次请求需要 1 到 {FaceThumbnailService.MaxItems} 个条目编号。");
        }

        var requested = ids.Select(raw => raw ?? string.Empty).ToList();
        var distinct = requested.Where(FaceMatchObjectKeys.IsValidId).Distinct(StringComparer.Ordinal).ToList();
        var allowedStores = await GetAllowedStoresAsync(actor, cancellationToken);
        var rows = distinct.Count == 0
            ? []
            : await _db.Queryable<FaceUnwelcomeEntry>().Where(e => distinct.Contains(e.EntryId)).ToListAsync(cancellationToken);

        // 解析：编号 → 状态 + 要读的对象键。不在结果里的编号（不存在 / 越权）对外就是 denied。
        var nowUtc = timeProvider.GetUtcNow().UtcDateTime;
        var graceDays = ExpiredGraceDays;
        var statuses = new Dictionary<string, string>(StringComparer.Ordinal);
        var toRead = new Dictionary<string, string>(StringComparer.Ordinal);
        var touchedStores = new HashSet<string>(StringComparer.Ordinal);
        foreach (var row in rows)
        {
            var scope = FaceMatchRules.SplitStoreScope(row.StoreScope);
            if (allowedStores != null && !scope.Any(allowedStores.Contains))
            {
                continue;
            }

            var entryId = row.EntryId.Trim();
            touchedStores.UnionWith(scope);
            var keys = FaceMatchRules.ParseKeys(row.PhotoObjectKeysJson);
            if (!FaceMatchRules.IsEntryPhotoViewable(row, nowUtc, graceDays))
            {
                statuses[entryId] = FaceThumbnailStatuses.Gone;
            }
            else if (keys.Count == 0)
            {
                statuses[entryId] = FaceThumbnailStatuses.None;
            }
            else if (!FaceMatchObjectKeys.IsSafeKey(keys[0]))
            {
                // 键形态不合法（库里被改成别的目录等）：不去读，按读取不到处理。
                statuses[entryId] = FaceThumbnailStatuses.Gone;
            }
            else
            {
                toRead[entryId] = keys[0];
            }
        }

        // 并发读取并缩图（与抓拍缩略图同样最多 4 路）；每项返回缩略图或失败原因。
        using var gate = new SemaphoreSlim(FaceThumbnailService.MaxConcurrentReads);
        var work = toRead.Select(async pair =>
        {
            await gate.WaitAsync(cancellationToken);
            try
            {
                return await ReadEntryThumbnailAsync(pair.Key, pair.Value, cancellationToken);
            }
            finally
            {
                gate.Release();
            }
        }).ToList();
        var thumbnails = new Dictionary<string, string>(StringComparer.Ordinal);
        var failures = new Dictionary<string, int>(StringComparer.Ordinal);
        foreach (var (entryId, base64, failure) in await Task.WhenAll(work))
        {
            if (base64 != null)
            {
                statuses[entryId] = FaceThumbnailStatuses.Ok;
                thumbnails[entryId] = base64;
            }
            else
            {
                statuses[entryId] = FaceThumbnailStatuses.Gone;
                failures[failure!] = failures.GetValueOrDefault(failure!) + 1;
            }
        }

        if (failures.Count > 0)
        {
            // 只有汇总计数与原因（错误种类 / 异常类型），没有编号、对象键或图片。
            logger.LogWarning(
                "名单条目缩略图批量读取有 {Count} 项失败: {Reasons}",
                failures.Values.Sum(),
                string.Join(", ", failures.OrderBy(p => p.Key, StringComparer.Ordinal).Select(p => $"{p.Key}={p.Value}")));
        }

        // 一次请求恰好一条审计：先于返回字节写入，写失败则整体失败。门店只在本批条目都只属于同一家店时填。
        await audit.WriteAsync(
            actor,
            FaceMatchAuditActions.EntryThumbnailsView,
            touchedStores.Count == 1 ? touchedStores.First() : null,
            targetRef: null,
            $"n={thumbnails.Count}",
            cancellationToken);

        // 与请求同序返回（重复的编号各自返回一份）。
        return new FaceThumbnailResponse
        {
            Items = requested.Select(id =>
            {
                var status = statuses.GetValueOrDefault(id, FaceThumbnailStatuses.Denied);
                return new FaceThumbnailItemDto
                {
                    Kind = FaceThumbnailKinds.Entry,
                    Id = id.Length > MaxEchoIdLength ? id[..MaxEchoIdLength] : id,
                    Status = status,
                    ImageBase64 = status == FaceThumbnailStatuses.Ok ? thumbnails[id] : null,
                };
            }).ToList(),
        };
    }

    /// <summary>读一张参考照片并缩图；失败返回原因（只是种类，不含键 / 地址 / 消息）。取消请求原样抛出。</summary>
    private async Task<(string EntryId, string? Base64, string? Failure)> ReadEntryThumbnailAsync(
        string entryId, string objectKey, CancellationToken cancellationToken)
    {
        try
        {
            var bytes = await objectStore.ReadAsync(objectKey, FaceMatchRules.MaxImageBytes, cancellationToken);
            if (FaceMatchRules.DetectImage(bytes) == null)
            {
                return (entryId, null, "type-unsupported");
            }

            var thumbnail = FaceThumbnailService.MakeThumbnail(bytes);
            return thumbnail == null ? (entryId, null, "undecodable") : (entryId, Convert.ToBase64String(thumbnail), null);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (FaceMatchStoreException ex)
        {
            return (entryId, null, $"store-{ex.Kind}");
        }
        catch (Exception ex)
        {
            return (entryId, null, ex.GetType().Name);
        }
    }

    /// <summary>系统自动确认的任务（复核人记为 system）：没有人判断过，误报统计里单独计数，不进驳回率。</summary>
    private static bool IsAutoConfirmed(byte reviewStatus, string? firstReviewerId) =>
        FaceMatchRules.IsAutoConfirmed(reviewStatus, firstReviewerId);

    /// <summary>人工确认的任务（Confirmed 且不是系统自动确认）。</summary>
    private static bool IsManuallyConfirmed(byte reviewStatus, string? firstReviewerId) =>
        reviewStatus == FaceMatchReviewStatus.Confirmed && !IsAutoConfirmed(reviewStatus, firstReviewerId);

    public async Task<FaceUnwelcomeStatsDto> GetStatsAsync(FaceMatchActor actor, CancellationToken cancellationToken = default)
    {
        var allowedStores = await GetAllowedStoresAsync(actor, cancellationToken);
        var allowedList = allowedStores?.ToList() ?? [];
        var tasks = await _db.Queryable<FaceMatchTask>()
            .WhereIF(allowedStores != null, t => allowedList.Contains(t.StoreCode))
            .Select(t => new { t.EntryId, t.Score, t.ReviewStatus, t.FirstReviewerId })
            .ToListAsync(cancellationToken);

        var entryIds = tasks.Select(t => t.EntryId).Distinct().ToList();
        var statuses = entryIds.Count == 0
            ? new Dictionary<string, byte>()
            : (await _db.Queryable<FaceUnwelcomeEntry>()
                    .Where(e => entryIds.Contains(e.EntryId))
                    .Select(e => new { e.EntryId, e.Status })
                    .ToListAsync(cancellationToken))
                .ToDictionary(e => e.EntryId, e => e.Status);

        var entries = tasks
            .GroupBy(t => t.EntryId)
            .Select(g =>
            {
                var dismissed = g.Count(t => t.ReviewStatus == FaceMatchReviewStatus.Dismissed);
                var confirmed = g.Count(t => IsManuallyConfirmed(t.ReviewStatus, t.FirstReviewerId));   // 驳回率只看人工判断
                var autoConfirmed = g.Count(t => IsAutoConfirmed(t.ReviewStatus, t.FirstReviewerId));
                var closed = dismissed + confirmed;
                decimal? rate = closed == 0 ? null : Math.Round((decimal)dismissed / closed, 4);
                return new FaceUnwelcomeStatsEntryDto
                {
                    EntryId = g.Key,
                    StatusName = statuses.TryGetValue(g.Key, out var s) ? FaceMatchRules.EntryStatusName(s) : "unknown",
                    TaskCount = g.Count(),
                    PendingCount = g.Count(t => t.ReviewStatus == FaceMatchReviewStatus.Pending),
                    DismissedCount = dismissed,
                    ConfirmedCount = confirmed,
                    AutoConfirmedCount = autoConfirmed,
                    DismissRate = rate,
                    SuggestReview = closed >= StatsMinReviewedForFlag && rate >= StatsDismissRateForFlag,
                };
            })
            .OrderByDescending(e => e.SuggestReview)
            .ThenByDescending(e => e.TaskCount)
            .ToList();

        // 每 5 分一档（0–4 … 95–100，最后一档含 100），用于看驳回率随相似度的变化来调阈值。
        var buckets = new List<FaceUnwelcomeStatsBucketDto>();
        for (var from = 0; from < 100; from += 5)
        {
            var low = from;
            var high = from + 5;
            var inBucket = tasks.Where(t => t.Score >= low && (t.Score < high || (high == 100 && t.Score <= 100))).ToList();
            buckets.Add(new FaceUnwelcomeStatsBucketDto
            {
                From = low,
                To = high == 100 ? 100 : high - 1,
                Total = inBucket.Count,
                DismissedCount = inBucket.Count(t => t.ReviewStatus == FaceMatchReviewStatus.Dismissed),
                ConfirmedCount = inBucket.Count(t => IsManuallyConfirmed(t.ReviewStatus, t.FirstReviewerId)),
                AutoConfirmedCount = inBucket.Count(t => IsAutoConfirmed(t.ReviewStatus, t.FirstReviewerId)),
            });
        }

        var totalDismissed = tasks.Count(t => t.ReviewStatus == FaceMatchReviewStatus.Dismissed);
        var totalConfirmed = tasks.Count(t => IsManuallyConfirmed(t.ReviewStatus, t.FirstReviewerId));
        var totalAutoConfirmed = tasks.Count(t => IsAutoConfirmed(t.ReviewStatus, t.FirstReviewerId));
        return new FaceUnwelcomeStatsDto
        {
            TaskCount = tasks.Count,
            PendingCount = tasks.Count(t => t.ReviewStatus == FaceMatchReviewStatus.Pending),
            DismissedCount = totalDismissed,
            ConfirmedCount = totalConfirmed,
            AutoConfirmedCount = totalAutoConfirmed,
            DismissRate = totalDismissed + totalConfirmed == 0
                ? null
                : Math.Round((decimal)totalDismissed / (totalDismissed + totalConfirmed), 4),
            Entries = entries,
            ScoreBuckets = buckets,
        };
    }

    // ---------- 内部辅助 ----------

    private async Task<FaceMatchImageContent> ReadImageAsync(string objectKey, CancellationToken cancellationToken)
    {
        try
        {
            var bytes = await objectStore.ReadAsync(objectKey, FaceMatchRules.MaxImageBytes, cancellationToken);
            var image = FaceMatchRules.DetectImage(bytes) ?? throw new FaceMatchException(
                415, "FACE_MATCH_IMAGE_UNSUPPORTED", "图片类型不受支持，已拒绝。");
            return new FaceMatchImageContent(bytes, image.ContentType);
        }
        catch (FaceMatchStoreException ex)
        {
            throw FaceMatchErrors.FromStore(ex);
        }
    }

    /// <summary>被拒绝的查看尝试也记审计（Result 为错误码）；审计本身写失败不能盖掉原始错误。</summary>
    private async Task TryAuditRejectedAsync(FaceMatchActor actor, string action, string? storeCode, string targetRef, string code)
    {
        try
        {
            await audit.WriteAsync(actor, action, storeCode, targetRef, code, CancellationToken.None);
        }
        catch (FaceMatchException)
        {
            // 审计写入失败已在 FaceMatchAudit 里记 Error 日志。
        }
    }

    private async Task<List<FaceUnwelcomeTaskDto>> BuildTaskDtosAsync(
        IReadOnlyList<FaceMatchTask> tasks, FaceMatchActor actor, CancellationToken cancellationToken)
    {
        if (tasks.Count == 0)
        {
            return [];
        }

        var storeCodes = tasks.Select(t => t.StoreCode).Distinct().ToList();
        var storeNames = (await _db.Queryable<Store>()
                .Where(s => storeCodes.Contains(s.StoreCode) && !s.IsDeleted)
                .Select(s => new { s.StoreCode, s.StoreName })
                .ToListAsync(cancellationToken))
            .GroupBy(s => s.StoreCode)
            .ToDictionary(g => g.Key, g => g.First().StoreName);
        var entryIds = tasks.Select(t => t.EntryId).Distinct().ToList();
        var entries = (await _db.Queryable<FaceUnwelcomeEntry>().Where(e => entryIds.Contains(e.EntryId)).ToListAsync(cancellationToken))
            .ToDictionary(e => e.EntryId);
        var names = await FaceMatchErrors.LoadUserNamesAsync(
            _db, tasks.SelectMany(t => new[] { t.FirstReviewerId, t.SecondReviewerId }), cancellationToken);
        var highBand = settingsProvider.Options.Unwelcome.HighBandScore;
        var allowedStores = await GetAllowedStoresAsync(actor, cancellationToken);
        // 命中通知的发送情况（发给几个人、几个人已读），与「抓拍与比对结果」页同一口径。
        var notifyInfos = await FaceHitNotifyLookup.LoadAsync(_db, tasks, cancellationToken);

        return tasks.Select(t =>
        {
            entries.TryGetValue(t.EntryId, out var entry);
            var notify = notifyInfos.GetValueOrDefault(t.TaskId);
            var referenceCount = entry is { Status: FaceUnwelcomeEntryStatus.Active or FaceUnwelcomeEntryStatus.Pending }
                ? FaceMatchRules.ParseKeys(entry.PhotoObjectKeysJson).Count
                : 0;
            var imageAvailable = !string.IsNullOrEmpty(t.ImageObjectKey);
            var pending = t.ReviewStatus == FaceMatchReviewStatus.Pending;
            // 一个人就够：待复核的任务一律是 first（含旧版遗留的「已一审待二审」任务），不再返回 second，也不再排除第一复核人。
            var nextStep = pending ? "first" : "none";
            var inScope = allowedStores == null || allowedStores.Contains(t.StoreCode);
            var canReview = pending && imageAvailable && inScope;
            return new FaceUnwelcomeTaskDto
            {
                TaskId = t.TaskId,
                StoreCode = t.StoreCode,
                StoreName = storeNames.GetValueOrDefault(t.StoreCode),
                CameraId = t.CameraId,
                CapturedAtUtc = FaceMatchRules.AsUtc(t.CapturedAtUtc),
                EntryId = t.EntryId,
                Score = t.Score,
                ScorePercent = (int)Math.Clamp(Math.Round(t.Score, MidpointRounding.AwayFromZero), 0, 100),
                Band = t.Score >= highBand ? "high" : "normal",
                ReviewStatus = t.ReviewStatus,
                ReviewStatusName = FaceMatchRules.ReviewStatusName(t.ReviewStatus),
                FirstReviewerName = t.FirstReviewerId != null ? names.GetValueOrDefault(t.FirstReviewerId) : null,
                FirstReviewedAtUtc = FaceMatchRules.AsUtc(t.FirstReviewedAtUtc),
                SecondReviewerName = t.SecondReviewerId != null ? names.GetValueOrDefault(t.SecondReviewerId) : null,
                SecondReviewedAtUtc = FaceMatchRules.AsUtc(t.SecondReviewedAtUtc),
                // 系统自动确认的任务：复核人列记的是 system（不是用户），页面据此显示「自动确认」。
                AutoConfirmed = IsAutoConfirmed(t.ReviewStatus, t.FirstReviewerId),
                ImageAvailable = imageAvailable,
                ImageDeleteAtUtc = FaceMatchRules.AsUtc(t.ImageDeleteAtUtc),
                ReferencePhotoCount = referenceCount,
                NextStep = nextStep,
                CanReview = canReview,
                NotifyState = notify?.State ?? FaceHitNotifyStates.Pending,
                NotifiedAtUtc = notify?.NotifiedAtUtc,
                NotifyRecipientCount = notify?.RecipientCount ?? 0,
                NotifyReadCount = notify?.ReadCount ?? 0,
            };
        }).ToList();
    }

    /// <summary>取任务并校验门店范围（非管理员只能看自己门店的任务）；不存在与越权共用同一个 404，不泄露「某个编号是否存在」。</summary>
    private async Task<FaceMatchTask> RequireTaskAsync(string taskId, FaceMatchActor actor, CancellationToken cancellationToken)
    {
        if (!FaceMatchObjectKeys.IsValidId(taskId))
        {
            throw FaceMatchErrors.NotFound("任务");
        }

        var task = await _db.Queryable<FaceMatchTask>().FirstAsync(t => t.TaskId == taskId, cancellationToken)
            ?? throw FaceMatchErrors.NotFound("任务");
        var allowed = await GetAllowedStoresAsync(actor, cancellationToken);
        if (allowed != null && !allowed.Contains(task.StoreCode))
        {
            throw FaceMatchErrors.NotFound("任务");
        }

        return task;
    }

    private async Task<FaceUnwelcomeEntry> RequireEntryAsync(string entryId, FaceMatchActor actor, CancellationToken cancellationToken)
    {
        if (!FaceMatchObjectKeys.IsValidId(entryId))
        {
            throw FaceMatchErrors.NotFound("条目");
        }

        var entry = await _db.Queryable<FaceUnwelcomeEntry>().FirstAsync(e => e.EntryId == entryId, cancellationToken)
            ?? throw FaceMatchErrors.NotFound("条目");
        var allowed = await GetAllowedStoresAsync(actor, cancellationToken);
        if (allowed != null && !FaceMatchRules.SplitStoreScope(entry.StoreScope).Any(allowed.Contains))
        {
            throw FaceMatchErrors.NotFound("条目");
        }

        return entry;
    }

    /// <summary>非管理员可见的门店编码集合；管理员返回 null（不限）。</summary>
    private Task<HashSet<string>?> GetAllowedStoresAsync(FaceMatchActor actor, CancellationToken cancellationToken) =>
        FaceMatchScope.GetAllowedStoresAsync(_db, actor, cancellationToken);

    private async Task<List<string>> NormalizeStoreScopeAsync(
        IReadOnlyList<string>? requested, FaceMatchActor actor, CancellationToken cancellationToken)
    {
        var codes = (requested ?? [])
            .Select(c => c?.Trim() ?? string.Empty)
            .Where(c => c.Length > 0)
            .Distinct(StringComparer.Ordinal)
            .ToList();
        if (codes.Count == 0 || codes.Count > FaceMatchRules.MaxStoreScopeStores)
        {
            throw FaceMatchErrors.Invalid("storeScope", $"请选择 1–{FaceMatchRules.MaxStoreScopeStores} 个生效门店。");
        }

        if (codes.Any(c => !BlazorApp.Api.Features.FaceCameras.FaceCameraRules.IsValidStoreCode(c)))
        {
            throw FaceMatchErrors.Invalid("storeScope", "门店编码格式不正确。");
        }

        var existing = (await _db.Queryable<Store>()
                .Where(s => codes.Contains(s.StoreCode) && !s.IsDeleted)
                .Select(s => s.StoreCode)
                .ToListAsync(cancellationToken))
            .ToHashSet(StringComparer.Ordinal);
        if (codes.Any(c => !existing.Contains(c)))
        {
            throw FaceMatchErrors.Invalid("storeScope", "存在不存在或已停用的门店。");
        }

        var allowed = await GetAllowedStoresAsync(actor, cancellationToken);
        if (allowed != null && codes.Any(c => !allowed.Contains(c)))
        {
            throw new FaceMatchException(403, "FACE_MATCH_STORE_FORBIDDEN", "只能为自己所属门店提交条目。");
        }

        return codes.OrderBy(c => c, StringComparer.Ordinal).ToList();
    }

    private async Task FillNamesAsync(Dictionary<string, string> names, IEnumerable<FaceUnwelcomeEntry> entries, CancellationToken cancellationToken)
    {
        var loaded = await FaceMatchErrors.LoadUserNamesAsync(
            _db, entries.SelectMany(e => new[] { e.SubmittedBy, e.ApprovedBy, e.SecondApprovedBy }), cancellationToken);
        foreach (var pair in loaded)
        {
            names[pair.Key] = pair.Value;
        }
    }

    private async Task<bool> TryDeleteObjectsAsync(IReadOnlyList<string> keys, CancellationToken cancellationToken)
    {
        var allDeleted = true;
        foreach (var key in keys)
        {
            try
            {
                await objectStore.DeleteAsync(key, cancellationToken);
            }
            catch (FaceMatchStoreException ex)
            {
                allDeleted = false;
                logger.LogWarning("名单参考照片删除失败，稍后由后台任务重试: Kind={Kind}", ex.Kind);
            }
        }

        return allDeleted;
    }

    private async Task TryDeletePersonAsync(string personId)
    {
        try
        {
            await library.DeletePersonAsync(personId, CancellationToken.None);
        }
        catch (FaceLibraryException ex)
        {
            logger.LogError("名单入库失败后回滚腾讯云人员失败，需人工核对: PersonId={PersonId}, Code={Code}", personId, ex.Code);
        }
    }

    private static DateTime ReviewDue(DateTime expiresAtUtc, DateTime nowUtc)
    {
        var due = expiresAtUtc.AddDays(-FaceMatchRules.ExpiryReminderDays);
        return due < nowUtc ? nowUtc : due;
    }

    /// <summary>
    /// 条目需要的批准数：Other 为 2。已生效但只有一位批准人（管理员单人批准）的 Other 条目按实际的 1 显示，
    /// 避免页面出现「已生效 1 / 2」的矛盾。
    /// </summary>
    private static int ApprovalsNeeded(FaceUnwelcomeEntry entry) =>
        entry.IncidentCategory == FaceIncidentCategory.Other
            && !(entry.Status == FaceUnwelcomeEntryStatus.Active && entry.SecondApprovedBy == null)
            ? 2
            : 1;

    private static int ApprovalsDone(FaceUnwelcomeEntry entry) =>
        (entry.ApprovedBy != null ? 1 : 0) + (entry.SecondApprovedBy != null ? 1 : 0);

    // 状态筛选同时接受名称与数值（条目 0–3、任务 0–2），与 Web 页面传数字的做法兼容。
    private static byte? ParseEntryStatus(string? status) => status?.Trim().ToLowerInvariant() switch
    {
        null or "" or "all" => null,
        "pending" or "0" => FaceUnwelcomeEntryStatus.Pending,
        "active" or "1" => FaceUnwelcomeEntryStatus.Active,
        "expired" or "2" => FaceUnwelcomeEntryStatus.Expired,
        "withdrawn" or "3" => FaceUnwelcomeEntryStatus.Withdrawn,
        _ => throw FaceMatchErrors.Invalid("status", "状态筛选只能是 pending / active / expired / withdrawn（或 0–3）。"),
    };

    private static byte? ParseReviewStatus(string? status) => status?.Trim().ToLowerInvariant() switch
    {
        null or "" or "all" => null,
        "pending" or "0" => FaceMatchReviewStatus.Pending,
        "dismissed" or "1" => FaceMatchReviewStatus.Dismissed,
        "confirmed" or "2" => FaceMatchReviewStatus.Confirmed,
        _ => throw FaceMatchErrors.Invalid("status", "状态筛选只能是 pending / dismissed / confirmed（或 0–2）。"),
    };

    private FaceUnwelcomeEntryDto ToDto(
        FaceUnwelcomeEntry e, IReadOnlyDictionary<string, string> names, FaceMatchActor actor, bool canApprove)
    {
        var nowUtc = timeProvider.GetUtcNow().UtcDateTime;
        var needed = ApprovalsNeeded(e);
        var done = ApprovalsDone(e);
        var daysToExpiry = (int)Math.Floor((e.ExpiresAtUtc - nowUtc).TotalDays);
        var photoKeys = FaceMatchRules.ParseKeys(e.PhotoObjectKeysJson);
        var active = e.Status == FaceUnwelcomeEntryStatus.Active;
        var graceDays = ExpiredGraceDays;
        var inGrace = FaceMatchRules.IsInExpiredGrace(e, nowUtc, graceDays);
        return new FaceUnwelcomeEntryDto
        {
            EntryId = e.EntryId,
            IncidentCategory = e.IncidentCategory,
            IncidentCategoryName = FaceMatchRules.CategoryName(e.IncidentCategory),
            CategoryNote = e.CategoryNote,
            EvidenceRef = e.EvidenceRef,
            StoreScope = FaceMatchRules.SplitStoreScope(e.StoreScope),
            SubmittedById = e.SubmittedBy,
            SubmittedByName = names.GetValueOrDefault(e.SubmittedBy) ?? e.SubmittedBy,
            SubmittedAtUtc = FaceMatchRules.AsUtc(e.SubmittedAtUtc),
            ApprovedByName = e.ApprovedBy != null ? names.GetValueOrDefault(e.ApprovedBy) : null,
            ApprovedAtUtc = FaceMatchRules.AsUtc(e.ApprovedAtUtc),
            SecondApprovedByName = e.SecondApprovedBy != null ? names.GetValueOrDefault(e.SecondApprovedBy) : null,
            SecondApprovedAtUtc = FaceMatchRules.AsUtc(e.SecondApprovedAtUtc),
            ApprovalsNeeded = needed,
            ApprovalsDone = done,
            ReviewDueAtUtc = FaceMatchRules.AsUtc(e.ReviewDueAtUtc),
            ExpiresAtUtc = FaceMatchRules.AsUtc(e.ExpiresAtUtc),
            Status = e.Status,
            StatusName = FaceMatchRules.EntryStatusName(e.Status),
            PhotoCount = photoKeys.Count,
            DisputeNote = e.DisputeNote,
            // 自建引擎关机时批准的条目是按腾讯云的结论生效的，等它开机核对时仍可能一张都用不了：必须让人在页面上看见。
            LocalPhotosUnusable = active
                && localState.IsRejected(FaceMatchRules.UnwelcomeGroupId, e.TencentPersonId, FaceLocalLibrarySync.BuildTag(photoKeys)),
            ExpiringSoon = active && e.ExpiresAtUtc - nowUtc <= TimeSpan.FromDays(FaceMatchRules.ExpiryReminderDays),
            DaysToExpiry = daysToExpiry,
            // 管理员一个人批准即可生效：不排除自己提交的，也不排除自己已批准过一次的；非管理员两条都排除。
            CanApprove = canApprove
                && e.Status == FaceUnwelcomeEntryStatus.Pending
                && (actor.IsAdmin
                    || (!string.Equals(e.SubmittedBy, actor.Id, StringComparison.OrdinalIgnoreCase)
                        && !string.Equals(e.ApprovedBy, actor.Id, StringComparison.OrdinalIgnoreCase))),
            // 没清完 = 腾讯云人员还没删，或照片已经不该留（撤回 / 过了宽限期）却还在；宽限期内「人员已删、照片留着」是有意保留。
            CleanupPending = e.Status is FaceUnwelcomeEntryStatus.Expired or FaceUnwelcomeEntryStatus.Withdrawn
                && photoKeys.Count > 0
                && (e.PersonDeletedAtUtc == null || !FaceMatchRules.ShouldKeepExpiredPhotos(e, nowUtc, graceDays)),
            // 到期后续期要等腾讯云人员删除完成（PersonDeletedAtUtc 有值），否则重新建人会和那次删除撞在一起。
            CanRenew = canApprove && (active || (inGrace && e.PersonDeletedAtUtc != null)),
            RenewableUntilUtc = inGrace ? FaceMatchRules.AsUtc(FaceMatchRules.RenewableUntilUtc(e, graceDays)) : null,
        };
    }
}

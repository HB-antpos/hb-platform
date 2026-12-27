using BlazorApp.Api.Data;
using BlazorApp.Api.Interfaces;
using BlazorApp.Api.Services;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Helper;
using BlazorApp.Shared.Models;
using Microsoft.Extensions.Options;
using SqlSugar;

namespace BlazorApp.Api.Features.EmployeeAvatars;

/// <summary>
/// 员工真实头像：本人现场拍 → 自动检查 → 店长或管理员审核 → 通过后同事才看得到。
/// 换新照片时旧的一直用到新的通过为止。照片只给同事认人用，不进人脸登记，也不拿去比对。
/// </summary>
public sealed class EmployeeAvatarService(
    SqlSugarContext context,
    ICurrentUserService currentUser,
    ICurrentUserManageableStoreScopeService manageableStores,
    IHttpContextAccessor httpContextAccessor,
    IEmployeeAvatarPhotoInspector inspector,
    IEmployeeAvatarStore store,
    IChatReachChecker chatReach,
    IEmployeeAvatarNotifier notifier,
    IOptionsMonitor<EmployeeAvatarOptions> options,
    TimeProvider timeProvider,
    ILogger<EmployeeAvatarService> logger)
{
    public const string NotOpenCode = "AVATAR_NOT_OPEN";
    public const string InvalidImageCode = "AVATAR_IMAGE_INVALID";
    public const string CheckFailedCode = "AVATAR_CHECK_FAILED";
    public const string StorageCode = "AVATAR_STORAGE_FAILED";
    public const string ConflictCode = "AVATAR_CONFLICT";
    public const string ForbiddenCode = "AVATAR_FORBIDDEN";
    public const string NotFoundCode = "AVATAR_NOT_FOUND";
    public const string InvalidReasonCode = "AVATAR_REASON_INVALID";

    public const int MaximumUploadBytes = 5 * 1024 * 1024;
    public const int MaximumThumbnails = 200;
    private const int MaximumReviewRows = 200;
    private const int MaximumNoteLength = 300;

    // 解码一张照片要几十 MB 内存：全进程同时最多处理两张，其余排队，不拖垮主后台。
    private static readonly SemaphoreSlim InspectionGate = new(2, 2);

    private readonly ISqlSugarClient _db = context.Db;

    // ------------------------------------------------------------------ 本人

    public async Task<ApiResponse<EmployeeAvatarMineDto>> GetMineAsync(CancellationToken cancellationToken)
    {
        var user = await FindRequiredUserAsync(currentUser.GetCurrentUserGuid());
        return ApiResponse<EmployeeAvatarMineDto>.OK(
            user == null ? new EmployeeAvatarMineDto() : await BuildMineAsync(user, cancellationToken));
    }

    /// <summary>只检查，不保存。没过的照片到这里就丢掉了。</summary>
    public async Task<ApiResponse<EmployeeAvatarCheckDto>> CheckAsync(byte[] content, CancellationToken cancellationToken)
    {
        if (await FindRequiredUserAsync(currentUser.GetCurrentUserGuid()) == null)
        {
            return NotOpen<EmployeeAvatarCheckDto>();
        }

        var inspection = await InspectAsync(content, cancellationToken);
        return inspection == null ? InvalidImage<EmployeeAvatarCheckDto>() : ApiResponse<EmployeeAvatarCheckDto>.OK(ToCheck(inspection));
    }

    /// <summary>提交审核。forceReview：自动检查连续几次没过、本人仍要交，照收，把没过的原因留给审核的人看。</summary>
    public async Task<ApiResponse<EmployeeAvatarMineDto>> SubmitAsync(
        byte[] content, bool forceReview, CancellationToken cancellationToken)
    {
        var user = await FindRequiredUserAsync(currentUser.GetCurrentUserGuid());
        if (user == null)
        {
            return NotOpen<EmployeeAvatarMineDto>();
        }

        var inspection = await InspectAsync(content, cancellationToken);
        if (inspection == null)
        {
            return InvalidImage<EmployeeAvatarMineDto>();
        }

        if (inspection.Issues.Count > 0 && !forceReview)
        {
            return ApiResponse<EmployeeAvatarMineDto>.Error("照片没通过自动检查，请重拍", CheckFailedCode, ToCheck(inspection));
        }

        var id = Guid.NewGuid().ToString();
        // 对象键带随机编号，换照片一定换地址，不会读到旧缓存；键里不带姓名。
        var submission = new EmployeeAvatarSubmission
        {
            Id = id,
            UserGUID = user.UserGUID,
            Status = EmployeeAvatarStatuses.Pending,
            PhotoKey = $"employee-avatars/{user.UserGUID}/{id}-photo.jpg",
            ThumbKey = $"employee-avatars/{user.UserGUID}/{id}-thumb.jpg",
            AutoChecked = inspection.AutoChecked,
            CheckIssues = inspection.Issues.Count == 0 ? null : string.Join(',', inspection.Issues),
            SubmittedAtUtc = UtcNow,
        };
        List<string> replaced;
        try
        {
            // 上传不跟随请求取消：手机中途断开时，传到一半的照片是否已经存下说不清。
            if (!await store.SaveAsync(submission.PhotoKey, inspection.Photo, CancellationToken.None)
                || !await store.SaveAsync(submission.ThumbKey, inspection.Thumb, CancellationToken.None))
            {
                await DiscardPhotosAsync(submission);
                return ApiResponse<EmployeeAvatarMineDto>.Error("照片保存失败，请稍后再试", StorageCode);
            }

            await using var gate = await LockAsync(user.UserGUID);
            replaced = await _db.Queryable<EmployeeAvatarSubmission>()
                .Where(item => item.UserGUID == user.UserGUID && item.Status == EmployeeAvatarStatuses.Pending)
                .Select(item => item.Id)
                .ToListAsync(cancellationToken);
            await InTransactionAsync(async () =>
            {
                // 审核前又交了一张：上一张作废，审核的人只看最新的。
                await EndAsync(user.UserGUID, EmployeeAvatarStatuses.Pending, EmployeeAvatarStatuses.Superseded);
                await _db.Insertable(submission).ExecuteCommandAsync();
            });
        }
        catch
        {
            // 没有入库的照片没有任何记录指向它，后台清理找不到，必须当场删。
            await DiscardPhotosAsync(submission);
            throw;
        }

        foreach (var old in replaced)
        {
            await notifier.RevokeSubmittedAsync(old);
        }

        await notifier.NotifySubmittedAsync(submission, user);
        return ApiResponse<EmployeeAvatarMineDto>.OK(await BuildMineAsync(user, cancellationToken));
    }

    /// <summary>本人撤回待审的（<paramref name="current"/> = false）或撤下现在用的（true）。照片马上删，删不掉的由后台清理补。</summary>
    public async Task<ApiResponse<EmployeeAvatarMineDto>> RemoveMineAsync(bool current, CancellationToken cancellationToken)
    {
        // 不看开关：开关关了以后，本人仍然有权把自己的照片删掉。
        var userGuid = currentUser.GetCurrentUserGuid();
        var status = current ? EmployeeAvatarStatuses.Approved : EmployeeAvatarStatuses.Pending;
        EmployeeAvatarSubmission? row;
        await using (await LockAsync(userGuid))
        {
            row = await FindByStatusAsync(userGuid, status);
            if (row != null)
            {
                await EndAsync(userGuid, status, current ? EmployeeAvatarStatuses.Removed : EmployeeAvatarStatuses.Withdrawn);
            }
        }

        if (row != null)
        {
            if (!current)
            {
                await notifier.RevokeSubmittedAsync(row.Id);
            }

            await EmployeeAvatarCleanup.DeletePhotosAsync(_db, store, row, UtcNow, cancellationToken);
        }

        return await GetMineAsync(cancellationToken);
    }

    // ------------------------------------------------------------------ 看别人的

    /// <summary>各处列表的小头像。只返回审核通过的；没有的不在结果里，客户端显示字母。</summary>
    public async Task<ApiResponse<EmployeeAvatarThumbnailsDto>> GetThumbnailsAsync(
        EmployeeAvatarThumbnailsRequest request, CancellationToken cancellationToken)
    {
        var current = options.CurrentValue;
        // 试用期间只有试用范围里的人看得到，别的店照旧显示字母。
        if (await FindRequiredUserAsync(currentUser.GetCurrentUserGuid()) == null)
        {
            return ApiResponse<EmployeeAvatarThumbnailsDto>.OK(new EmployeeAvatarThumbnailsDto());
        }

        var guids = (request.UserGuids ?? []).Where(guid => !string.IsNullOrWhiteSpace(guid) && guid.Length <= 50)
            .Distinct(StringComparer.OrdinalIgnoreCase).Take(MaximumThumbnails).ToArray();
        var rows = guids.Length == 0
            ? []
            : await EmployeeAvatarScope.RequiredUsers(_db, current)
                .InnerJoin<EmployeeAvatarSubmission>((user, item) => user.UserGUID == item.UserGUID)
                .Where((user, item) => guids.Contains(user.UserGUID)
                    && item.Status == EmployeeAvatarStatuses.Approved && item.PhotosDeletedAtUtc == null)
                .Select((user, item) => new { item.UserGUID, item.ThumbKey })
                .ToListAsync(cancellationToken);
        return ApiResponse<EmployeeAvatarThumbnailsDto>.OK(new EmployeeAvatarThumbnailsDto
        {
            Enabled = true,
            Items = rows.Select(row => new EmployeeAvatarThumbnailDto { UserGuid = row.UserGUID, Url = store.GetThumbUrl(row.ThumbKey) }).ToList(),
        });
    }

    /// <summary>某个人的半身大图：本人、管理员、有权审他的人、同店同事，以及群聊里能和他私聊的人。</summary>
    public async Task<ApiResponse<EmployeeAvatarPhotoDto>> GetPhotoAsync(string userGuid, CancellationToken cancellationToken)
    {
        var self = currentUser.GetCurrentUserGuid();
        if (await FindRequiredUserAsync(self) == null || await FindRequiredUserAsync(userGuid) is not { } target)
        {
            return ApiResponse<EmployeeAvatarPhotoDto>.OK(new EmployeeAvatarPhotoDto());
        }

        if (!await CanSeePhotoAsync(self, target.UserGUID, cancellationToken))
        {
            return Forbidden<EmployeeAvatarPhotoDto>("只能看能和你私聊的同事的照片");
        }

        var row = await FindByStatusAsync(target.UserGUID, EmployeeAvatarStatuses.Approved);
        return ApiResponse<EmployeeAvatarPhotoDto>.OK(new EmployeeAvatarPhotoDto { Url = PhotoUrl(row) });
    }

    private async Task<bool> CanSeePhotoAsync(string self, string target, CancellationToken cancellationToken)
    {
        if (string.Equals(self, target, StringComparison.OrdinalIgnoreCase)
            || EmployeeAvatarScope.HasAnyRole(httpContextAccessor.HttpContext?.User, Permissions.SuperAdminRoleNames))
        {
            return true;
        }

        var sameStore = await _db.Queryable<UserStore>()
            .InnerJoin<UserStore>((mine, theirs) => mine.StoreGUID == theirs.StoreGUID)
            .InnerJoin<Store>((mine, theirs, shop) => mine.StoreGUID == shop.StoreGUID)
            .Where((mine, theirs, shop) => mine.UserGUID == self && theirs.UserGUID == target
                && !mine.IsDeleted && !theirs.IsDeleted && !shop.IsDeleted)
            .AnyAsync();
        // 同店的已经够了；不同店但在同一个群的，群聊服务才知道。
        return sameStore || await chatReach.CanReachAsync(self, target, cancellationToken);
    }

    // ------------------------------------------------------------------ 审核

    public async Task<ApiResponse<EmployeeAvatarReviewSummaryDto>> GetReviewSummaryAsync(CancellationToken cancellationToken)
    {
        var current = options.CurrentValue;
        var reviewer = await ResolveReviewerAsync();
        if (!current.Enabled || reviewer == null)
        {
            return ApiResponse<EmployeeAvatarReviewSummaryDto>.OK(new EmployeeAvatarReviewSummaryDto());
        }

        return ApiResponse<EmployeeAvatarReviewSummaryDto>.OK(new EmployeeAvatarReviewSummaryDto
        {
            Enabled = true,
            PendingCount = await PendingFor(reviewer).CountAsync(cancellationToken),
            MissingCount = await MissingFor(reviewer).CountAsync(cancellationToken),
        });
    }

    /// <summary>等我审的，先交的排前面。</summary>
    public async Task<ApiResponse<List<EmployeeAvatarReviewItemDto>>> GetPendingAsync(CancellationToken cancellationToken)
    {
        var reviewer = await ResolveReviewerAsync();
        if (!options.CurrentValue.Enabled || reviewer == null)
        {
            return ApiResponse<List<EmployeeAvatarReviewItemDto>>.OK([]);
        }

        var rows = await PendingFor(reviewer)
            .OrderBy((user, item) => item.SubmittedAtUtc)
            .Take(MaximumReviewRows)
            .Select((user, item) => item)
            .ToListAsync(cancellationToken);
        return ApiResponse<List<EmployeeAvatarReviewItemDto>>.OK(await BuildReviewItemsAsync(rows, reviewer, cancellationToken));
    }

    /// <summary>还没有头像也没有待审照片的人。</summary>
    public async Task<ApiResponse<List<EmployeeAvatarMissingDto>>> GetMissingAsync(CancellationToken cancellationToken)
    {
        var reviewer = await ResolveReviewerAsync();
        if (!options.CurrentValue.Enabled || reviewer == null)
        {
            return ApiResponse<List<EmployeeAvatarMissingDto>>.OK([]);
        }

        var users = await MissingFor(reviewer).OrderBy(user => user.Username).Take(500).ToListAsync(cancellationToken);
        var guids = users.Select(user => user.UserGUID).ToArray();
        var stores = await GetStoreNamesAsync(guids, reviewer, cancellationToken);
        var latest = guids.Length == 0
            ? []
            : await _db.Queryable<EmployeeAvatarSubmission>().Where(item => guids.Contains(item.UserGUID))
                .Select(item => new { item.UserGUID, item.Status, item.SubmittedAtUtc })
                .ToListAsync(cancellationToken);
        var rejected = latest.GroupBy(item => item.UserGUID, StringComparer.OrdinalIgnoreCase)
            .Where(group => group.MaxBy(item => item.SubmittedAtUtc)!.Status == EmployeeAvatarStatuses.Rejected)
            .Select(group => group.Key)
            .ToHashSet(StringComparer.OrdinalIgnoreCase);
        return ApiResponse<List<EmployeeAvatarMissingDto>>.OK(users.Select(user => new EmployeeAvatarMissingDto
        {
            UserGuid = user.UserGUID,
            DisplayName = DisplayName(user),
            FullName = user.FullName,
            Username = user.Username,
            StoreNames = stores.GetValueOrDefault(user.UserGUID) ?? [],
            DueAtUtc = DueAt(user),
            LastRejected = rejected.Contains(user.UserGUID),
        }).ToList());
    }

    /// <summary>通知点进来看的那一条。已经被别人处理了也能打开，照片还在就看得到。</summary>
    public async Task<ApiResponse<EmployeeAvatarReviewItemDto>> GetReviewAsync(string id, CancellationToken cancellationToken)
    {
        var (row, reviewer, _) = await FindReviewableAsync(id);
        return row == null || reviewer == null
            ? NotFound<EmployeeAvatarReviewItemDto>()
            : ApiResponse<EmployeeAvatarReviewItemDto>.OK((await BuildReviewItemsAsync([row], reviewer, cancellationToken)).Single());
    }

    public Task<ApiResponse<bool>> ApproveAsync(string id) => DecideAsync(id, null, null);

    public Task<ApiResponse<bool>> RejectAsync(string id, EmployeeAvatarRejectRequest request)
    {
        var note = request.Note?.Trim();
        return !EmployeeAvatarRejectReasons.All.Contains(request.Reason, StringComparer.Ordinal) || note?.Length > MaximumNoteLength
            ? Task.FromResult(ApiResponse<bool>.Error("请选择退回原因，留言不超过 300 个字", InvalidReasonCode))
            : DecideAsync(id, request.Reason, string.IsNullOrEmpty(note) ? null : note);
    }

    private async Task<ApiResponse<bool>> DecideAsync(string id, string? rejectReason, string? note)
    {
        var (row, reviewer, target) = await FindReviewableAsync(id);
        if (row == null || reviewer == null || target == null)
        {
            return NotFound<bool>();
        }

        var approved = rejectReason == null;
        var now = UtcNow;
        var actorName = await GetActorNameAsync(reviewer.UserGuid);
        var decided = 0;
        await using (await LockAsync(row.UserGUID))
        {
            await InTransactionAsync(async () =>
            {
                // 先占住这一条再动现行的：已经被别人审了、被本人撤回或换掉时影响 0 行，什么都不改。
                var update = _db.Updateable<EmployeeAvatarSubmission>()
                    .SetColumns(item => item.DecidedAtUtc == now)
                    .SetColumns(item => item.DecidedByUserGuid == reviewer.UserGuid)
                    .SetColumns(item => item.DecidedByName == actorName)
                    .SetColumns(item => item.RejectReason == rejectReason)
                    .SetColumns(item => item.RejectNote == note);
                if (approved)
                {
                    // 每人只能有一条现行：旧的先换下，新的才写得进去。
                    if (!await _db.Queryable<EmployeeAvatarSubmission>()
                            .AnyAsync(item => item.Id == id && item.Status == EmployeeAvatarStatuses.Pending))
                    {
                        return;
                    }

                    await EndAsync(row.UserGUID, EmployeeAvatarStatuses.Approved, EmployeeAvatarStatuses.Superseded);
                    update = update.SetColumns(item => item.Status == EmployeeAvatarStatuses.Approved);
                }
                else
                {
                    update = update.SetColumns(item => item.Status == EmployeeAvatarStatuses.Rejected)
                        .SetColumns(item => item.EndedAtUtc == now);
                }

                decided = await update
                    .Where(item => item.Id == id && item.Status == EmployeeAvatarStatuses.Pending)
                    .ExecuteCommandAsync();
            });
        }

        if (decided != 1)
        {
            return ApiResponse<bool>.Error("这张照片已经处理过，或本人换了新的，请刷新", ConflictCode);
        }

        logger.LogInformation("员工头像已审核: Submission={Id}, Approved={Approved}", id, approved);
        await notifier.RevokeSubmittedAsync(id);
        await notifier.NotifyDecidedAsync(row, approved);
        return ApiResponse<bool>.OK(true);
    }

    // ------------------------------------------------------------------ 内部

    private DateTime UtcNow => timeProvider.GetUtcNow().UtcDateTime;

    private async Task<User?> FindRequiredUserAsync(string? userGuid)
    {
        var current = options.CurrentValue;
        return !current.Enabled || string.IsNullOrWhiteSpace(userGuid)
            ? null
            : await EmployeeAvatarScope.RequiredUsers(_db, current).Where(user => user.UserGUID == userGuid).FirstAsync();
    }

    private Task<EmployeeAvatarSubmission?> FindByStatusAsync(string userGuid, string status) =>
        _db.Queryable<EmployeeAvatarSubmission>().Where(item => item.UserGUID == userGuid && item.Status == status).FirstAsync()!;

    private async Task<EmployeeAvatarScope.Reviewer?> ResolveReviewerAsync()
    {
        var principal = httpContextAccessor.HttpContext?.User;
        var self = currentUser.GetCurrentUserGuid();
        if (principal?.Identity?.IsAuthenticated != true || string.IsNullOrWhiteSpace(self))
        {
            return null;
        }

        if (EmployeeAvatarScope.HasAnyRole(principal, Permissions.SuperAdminRoleNames))
        {
            return new EmployeeAvatarScope.Reviewer(self, true, []);
        }

        // 审核只归店长和管理员：仓库经理就算有分店清单、被手工给了权限也不放行。
        // 试用期间店长自己也要在试用范围里，别的店的店长看不到试用员工的照片。
        if (!EmployeeAvatarScope.HasAnyRole(principal, Permissions.StoreManagerRoleNames) || await FindRequiredUserAsync(self) == null)
        {
            return null;
        }

        var scope = await manageableStores.GetScopeAsync();
        return scope.IsAllowed && scope.StoreGuids.Count > 0
            ? new EmployeeAvatarScope.Reviewer(self, false, [.. scope.StoreGuids])
            : null;
    }

    private ISugarQueryable<User, EmployeeAvatarSubmission> PendingFor(EmployeeAvatarScope.Reviewer reviewer) =>
        EmployeeAvatarScope.RequiredUsers(_db, options.CurrentValue).ReviewableBy(reviewer)
            .InnerJoin<EmployeeAvatarSubmission>((user, item) =>
                user.UserGUID == item.UserGUID && item.Status == EmployeeAvatarStatuses.Pending);

    private ISugarQueryable<User> MissingFor(EmployeeAvatarScope.Reviewer reviewer) =>
        EmployeeAvatarScope.RequiredUsers(_db, options.CurrentValue).ReviewableBy(reviewer)
            .Where(user => !SqlFunc.Subqueryable<EmployeeAvatarSubmission>()
                .Where(item => item.UserGUID == user.UserGUID
                    && (item.Status == EmployeeAvatarStatuses.Pending || item.Status == EmployeeAvatarStatuses.Approved))
                .Any());

    /// <summary>不在审核范围里的一律当作不存在，不透露有没有这条。</summary>
    private async Task<(EmployeeAvatarSubmission? Row, EmployeeAvatarScope.Reviewer? Reviewer, User? Target)> FindReviewableAsync(string id)
    {
        var current = options.CurrentValue;
        var reviewer = await ResolveReviewerAsync();
        var row = current.Enabled && reviewer != null
            ? await _db.Queryable<EmployeeAvatarSubmission>().Where(item => item.Id == id).FirstAsync()
            : null;
        if (row == null)
        {
            return default;
        }

        var target = await EmployeeAvatarScope.RequiredUsers(_db, current).ReviewableBy(reviewer!)
            .Where(user => user.UserGUID == row.UserGUID).FirstAsync();
        return target == null ? default : (row, reviewer, target);
    }

    private async Task<EmployeeAvatarMineDto> BuildMineAsync(User user, CancellationToken cancellationToken)
    {
        var rows = await _db.Queryable<EmployeeAvatarSubmission>().Where(item => item.UserGUID == user.UserGUID)
            .OrderByDescending(item => item.SubmittedAtUtc).Take(20).ToListAsync(cancellationToken);
        var pending = rows.FirstOrDefault(item => item.Status == EmployeeAvatarStatuses.Pending);
        var approved = await FindByStatusAsync(user.UserGUID, EmployeeAvatarStatuses.Approved);
        // 最近一次是被退回的才提示退回；退回以后又交了、又撤了的，不再提旧的那次。
        var rejected = rows.FirstOrDefault() is { Status: EmployeeAvatarStatuses.Rejected } last ? last : null;
        var shown = pending ?? rejected ?? approved;
        return new EmployeeAvatarMineDto
        {
            Enabled = true,
            Status = shown?.Status ?? "None",
            SubmissionId = shown?.Id,
            DueAtUtc = approved == null ? DueAt(user) : null,
            HasCurrent = approved != null,
            CurrentThumbUrl = approved is { PhotosDeletedAtUtc: null } ? store.GetThumbUrl(approved.ThumbKey) : null,
            CurrentPhotoUrl = PhotoUrl(approved),
            PendingPhotoUrl = PhotoUrl(pending),
            SubmittedAtUtc = shown?.SubmittedAtUtc,
            DecidedAtUtc = shown?.DecidedAtUtc,
            RejectReason = rejected?.RejectReason,
            RejectNote = rejected?.RejectNote,
            DecidedByName = rejected?.DecidedByName,
        };
    }

    /// <summary>期限 = 开始日和账号开通日里晚的那个，再加 14 天。过期只提醒，不限制任何功能。</summary>
    private DateTime? DueAt(User user)
    {
        var current = options.CurrentValue;
        if (current.StartsAt is not { } startsAt)
        {
            return null;
        }

        var start = startsAt.UtcDateTime > user.CreatedAt ? startsAt.UtcDateTime : user.CreatedAt;
        return DateTime.SpecifyKind(start, DateTimeKind.Utc).AddDays(current.DeadlineDays);
    }

    private string? PhotoUrl(EmployeeAvatarSubmission? row) =>
        row is { PhotosDeletedAtUtc: null } ? store.GetPhotoUrl(row.PhotoKey) : null;

    private async Task<List<EmployeeAvatarReviewItemDto>> BuildReviewItemsAsync(
        List<EmployeeAvatarSubmission> rows, EmployeeAvatarScope.Reviewer reviewer, CancellationToken cancellationToken)
    {
        var guids = rows.Select(row => row.UserGUID).Distinct().ToArray();
        if (guids.Length == 0)
        {
            return [];
        }

        var users = (await _db.Queryable<User>().Where(user => guids.Contains(user.UserGUID)).ToListAsync(cancellationToken))
            .ToDictionary(user => user.UserGUID, StringComparer.OrdinalIgnoreCase);
        var stores = await GetStoreNamesAsync(guids, reviewer, cancellationToken);
        var approved = (await _db.Queryable<EmployeeAvatarSubmission>()
                .Where(item => guids.Contains(item.UserGUID) && item.Status == EmployeeAvatarStatuses.Approved)
                .ToListAsync(cancellationToken))
            .ToDictionary(item => item.UserGUID, StringComparer.OrdinalIgnoreCase);
        return rows.Select(row =>
        {
            var user = users[row.UserGUID];
            var currentRow = approved.GetValueOrDefault(row.UserGUID);
            return new EmployeeAvatarReviewItemDto
            {
                Id = row.Id,
                UserGuid = row.UserGUID,
                DisplayName = DisplayName(user),
                FullName = user.FullName,
                Username = user.Username,
                StoreNames = stores.GetValueOrDefault(row.UserGUID) ?? [],
                Status = row.Status,
                SubmittedAtUtc = row.SubmittedAtUtc,
                AutoChecked = row.AutoChecked,
                CheckIssues = [.. (row.CheckIssues ?? string.Empty).Split(',', StringSplitOptions.RemoveEmptyEntries)],
                ThumbUrl = row.PhotosDeletedAtUtc == null ? store.GetThumbUrl(row.ThumbKey) : null,
                PhotoUrl = PhotoUrl(row),
                CurrentPhotoUrl = currentRow?.Id == row.Id ? null : PhotoUrl(currentRow),
                DecidedAtUtc = row.DecidedAtUtc,
                DecidedByName = row.DecidedByName,
            };
        }).ToList();
    }

    /// <summary>名字旁边的分店。店长只看得到自己管理的那几家，不透露这个人还在哪家店。</summary>
    private async Task<Dictionary<string, List<string>>> GetStoreNamesAsync(
        string[] guids, EmployeeAvatarScope.Reviewer reviewer, CancellationToken cancellationToken)
    {
        if (guids.Length == 0)
        {
            return [];
        }

        var allowed = reviewer.StoreGuids;
        var rows = await _db.Queryable<UserStore>()
            .InnerJoin<Store>((link, shop) => link.StoreGUID == shop.StoreGUID)
            .Where((link, shop) => guids.Contains(link.UserGUID) && !link.IsDeleted && !shop.IsDeleted)
            .WhereIF(!reviewer.IsAdmin, (link, shop) => allowed.Contains(link.StoreGUID))
            .Select((link, shop) => new { link.UserGUID, shop.StoreName })
            .ToListAsync(cancellationToken);
        return rows.GroupBy(row => row.UserGUID, StringComparer.OrdinalIgnoreCase)
            .ToDictionary(group => group.Key, group => group.Select(row => row.StoreName).Distinct().Order().ToList(), StringComparer.OrdinalIgnoreCase);
    }

    private async Task<string> GetActorNameAsync(string userGuid)
    {
        var user = await _db.Queryable<User>().Where(item => item.UserGUID == userGuid).FirstAsync();
        return user == null ? currentUser.GetCurrentUsername() : DisplayName(user);
    }

    internal static string DisplayName(User user) =>
        PersonNameFormatter.ChatName(user.Nickname, user.GivenName, user.FamilyName, user.FullName, user.Username);

    private Task<int> EndAsync(string userGuid, string from, string to)
    {
        var now = UtcNow;
        return _db.Updateable<EmployeeAvatarSubmission>()
            .SetColumns(item => item.Status == to)
            .SetColumns(item => item.EndedAtUtc == now)
            .Where(item => item.UserGUID == userGuid && item.Status == from)
            .ExecuteCommandAsync();
    }

    private Task<IAsyncDisposable> LockAsync(string userGuid) =>
        EmployeeProfileMediaLock.AcquireAsync(_db, userGuid, "avatar-submission", logger);

    private async Task InTransactionAsync(Func<Task> work)
    {
        await _db.Ado.BeginTranAsync();
        try
        {
            await work();
            await _db.Ado.CommitTranAsync();
        }
        catch
        {
            await _db.Ado.RollbackTranAsync();
            throw;
        }
    }

    private async Task<EmployeeAvatarInspection?> InspectAsync(byte[] content, CancellationToken cancellationToken)
    {
        await InspectionGate.WaitAsync(cancellationToken);
        try
        {
            return inspector.Inspect(content);
        }
        finally
        {
            InspectionGate.Release();
        }
    }

    private async Task DiscardPhotosAsync(EmployeeAvatarSubmission submission)
    {
        // 不跟随请求取消：手机断开时也要删干净。
        var photo = await store.DeleteAsync(submission.PhotoKey, CancellationToken.None);
        var thumb = await store.DeleteAsync(submission.ThumbKey, CancellationToken.None);
        if (photo && thumb)
        {
            return;
        }

        // 当场没删掉：补一条「已撤回」的记录，后台清理每小时会接着删，照片不会没人认领。
        try
        {
            submission.Status = EmployeeAvatarStatuses.Withdrawn;
            submission.EndedAtUtc = UtcNow;
            await _db.Insertable(submission).ExecuteCommandAsync();
        }
        catch (Exception ex)
        {
            logger.LogError(ex, "头像照片没删掉也没能登记，需要人工删除: Submission={Id}", submission.Id);
        }
    }

    private static EmployeeAvatarCheckDto ToCheck(EmployeeAvatarInspection inspection) => new()
    {
        Passed = inspection.Issues.Count == 0,
        AutoChecked = inspection.AutoChecked,
        Issues = [.. inspection.Issues],
        ThumbBase64 = inspection.Issues.Count == 0 ? Convert.ToBase64String(inspection.Thumb) : null,
    };

    private static ApiResponse<T> NotOpen<T>() => ApiResponse<T>.Error("头像功能还没对你开放", NotOpenCode);

    private static ApiResponse<T> InvalidImage<T>() => ApiResponse<T>.Error("照片打不开或太小，请重拍", InvalidImageCode);

    private static ApiResponse<T> Forbidden<T>(string message) => ApiResponse<T>.Error(message, ForbiddenCode);

    private static ApiResponse<T> NotFound<T>() => ApiResponse<T>.Error("没有这张照片，或不归你审核", NotFoundCode);
}

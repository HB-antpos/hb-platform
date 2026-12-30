using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using BlazorApp.Api.Data;
using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Features.FaceMatch;

/// <summary>
/// 名单比对成功后的「照片提醒」（docs/plans/2026-12-24-face-hit-photo-alert.md，用户 2026-12-24 决定）：
/// 1. 合并：同店同一名单条目离上一次拍到不超过 30 分钟，并入同一条命中，不再提醒；
/// 2. 收银端：打开了开关的门店，给本店全部收银设备生成一条带两张照片的紧急消息，30 分钟后自动收起；
/// 3. 联动：命中有结论（人工判断或系统自动确认）后，合并进来的命中跟随同一结论，收银端的消息撤回；
/// 4. 照片：收银端拿到的是主后台的一次性随机地址，不是对象存储地址，所以能随时让它失效，每次读取都写审计。
/// </summary>
public sealed class FaceHitAlerts(
    SqlSugarContext context,
    IFaceMatchObjectStore objectStore,
    IFaceMatchSettingsProvider settingsProvider,
    IFaceMatchAudit audit,
    TimeProvider timeProvider,
    ILogger<FaceHitAlerts> logger)
{
    /// <summary>离上一次拍到同一个人不超过这么久就并入同一条（滑动窗口：每次拍到都重新计时）。</summary>
    public static readonly TimeSpan MergeWindow = TimeSpan.FromMinutes(30);

    /// <summary>提醒发出后这么久没人处理，才按门店阈值自动确认；收银端的消息也在这时自动收起。</summary>
    public static readonly TimeSpan HandleWindow = TimeSpan.FromMinutes(30);

    internal const string PhotoRoute = "api/public/pos-message-photos";

    /// <summary>收银屏消息的发送幂等键前缀，后面是任务编号。</summary>
    internal const string ClientRequestIdPrefix = "face-hit:";

    /// <summary>收银端照片的顺序，也是左右位置：0 = 名单原始照片（左），1 = 当前抓拍照片（右）。</summary>
    internal const int ReferenceOrder = 0;
    internal const int CaptureOrder = 1;

    private const string SenderId = "system:face-match";
    private const string MessageBody = "Possible match. Please check the two photos.";
    private const int TokenBytes = 32;

    private readonly ISqlSugarClient _db = context.Db;

    // ---------- 合并 ----------

    /// <summary>
    /// 找这条命中应并入的主任务编号；没有返回 null。只看<b>已经处理过提醒</b>的命中（NotifiedAtUtc 非空）：
    /// 前一条还没发出提醒时不能并进去，否则两条都没人收到。
    /// </summary>
    public async Task<string?> FindMergeRootAsync(FaceMatchTask task, CancellationToken cancellationToken)
    {
        var taskId = task.TaskId;
        var storeCode = task.StoreCode;
        var entryId = task.EntryId;
        var from = task.CapturedAtUtc - MergeWindow;
        var to = task.CapturedAtUtc + MergeWindow;
        var previous = await _db.Queryable<FaceMatchTask>()
            .Where(t => t.StoreCode == storeCode
                && t.EntryId == entryId
                && t.TaskId != taskId
                && t.NotifiedAtUtc != null
                && t.CapturedAtUtc >= from
                && t.CapturedAtUtc <= to)
            .OrderBy(t => t.CapturedAtUtc, OrderByType.Desc)
            .FirstAsync(cancellationToken);
        // 一律指向最早那条，不形成链。
        return previous == null ? null : string.IsNullOrWhiteSpace(previous.MergedIntoTaskId) ? previous.TaskId : previous.MergedIntoTaskId;
    }

    /// <summary>把命中并入主任务并标记为已处理提醒；主任务已有结论时立刻跟随。返回是否真的写入。</summary>
    public async Task<bool> MergeAsync(FaceMatchTask task, string rootTaskId, CancellationToken cancellationToken)
    {
        var taskId = task.TaskId;
        var nowUtc = timeProvider.GetUtcNow().UtcDateTime;
        var rows = await _db.Updateable<FaceMatchTask>()
            .SetColumns(t => new FaceMatchTask { MergedIntoTaskId = rootTaskId, NotifiedAtUtc = nowUtc })
            .Where(t => t.TaskId == taskId && t.NotifiedAtUtc == null)
            .ExecuteCommandAsync(cancellationToken);
        if (rows == 0)
        {
            return false;
        }

        // 先写合并关系，再读主任务：复核是「先写主任务、再带上合并进来的」，两边无论谁先谁后都不会漏掉这一条。
        await ApplyConclusionToMergedAsync(rootTaskId, cancellationToken);
        return true;
    }

    /// <summary>合并进来、还没有结论的命中跟随主任务的结论；「不是同一个人」时抓拍图一并提前到期。</summary>
    public async Task ApplyConclusionToMergedAsync(string rootTaskId, CancellationToken cancellationToken)
    {
        // 主库连接默认脏读；结论必须读已提交的。
        var root = await _db.Queryable<FaceMatchTask>().With(SqlWith.Null).FirstAsync(t => t.TaskId == rootTaskId, cancellationToken);
        var pending = FaceMatchReviewStatus.Pending;
        if (root == null || root.ReviewStatus == pending)
        {
            return;
        }

        // 旧数据里结论可能记在第二复核人上：谁最后判断就跟谁。
        var status = root.ReviewStatus;
        var reviewerId = root.SecondReviewerId ?? root.FirstReviewerId;
        var reviewedAt = root.SecondReviewedAtUtc ?? root.FirstReviewedAtUtc;
        await _db.Updateable<FaceMatchTask>()
            .SetColumns(t => new FaceMatchTask { ReviewStatus = status, FirstReviewerId = reviewerId, FirstReviewedAtUtc = reviewedAt })
            .Where(t => t.MergedIntoTaskId == rootTaskId && t.ReviewStatus == pending)
            .ExecuteCommandAsync(cancellationToken);

        if (status == FaceMatchReviewStatus.Dismissed)
        {
            var nowUtc = timeProvider.GetUtcNow().UtcDateTime;
            await _db.Updateable<FaceMatchTask>()
                .SetColumns(t => new FaceMatchTask { ImageDeleteAtUtc = nowUtc })
                .Where(t => t.MergedIntoTaskId == rootTaskId && t.ImageDeleteAtUtc > nowUtc)
                .ExecuteCommandAsync(cancellationToken);
        }
    }

    /// <summary>命中有了结论：带上合并进来的命中，并收起收银端的消息。失败只记日志，不影响已经写入的结论。</summary>
    public async Task OnConcludedAsync(string taskId, string concludedBy, CancellationToken cancellationToken)
    {
        try
        {
            await ApplyConclusionToMergedAsync(taskId, cancellationToken);
            await RevokePosMessageAsync(taskId, concludedBy, cancellationToken);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            logger.LogWarning(ex, "命中结论已写入，但合并的命中或收银端消息没有同步: Task={TaskId}", taskId);
        }
    }

    // ---------- 收银端消息 ----------

    /// <summary>
    /// 给本店全部收银设备生成一条照片提醒；开关没开、抓拍已超过 30 分钟、没有名单照片时不生成。
    /// 幂等：同一个任务只会有一条。任何失败都只记日志，绝不影响手机通知。返回是否新生成。
    /// </summary>
    public async Task<bool> ShowOnPosAsync(FaceMatchTask task, CancellationToken cancellationToken)
    {
        try
        {
            var nowUtc = timeProvider.GetUtcNow().UtcDateTime;
            if (task.CapturedAtUtc < nowUtc - HandleWindow || !FaceMatchObjectKeys.IsAllowedHitImageKey(task.ImageObjectKey))
            {
                return false;
            }

            var storeCode = task.StoreCode;
            var enabled = await _db.Queryable<FaceStoreProfile>()
                .AnyAsync(p => p.StoreCode == storeCode && p.HitPhotoPosEnabled, cancellationToken);
            if (!enabled || await FindReferenceKeyAsync(task.EntryId, cancellationToken) == null)
            {
                return false;
            }

            var requestId = ClientRequestIdPrefix + task.TaskId;
            if (await _db.Queryable<PosScreenMessage>().AnyAsync(m => m.ClientRequestId == requestId, cancellationToken))
            {
                return false;
            }

            var expiresAt = nowUtc + HandleWindow;
            var message = new PosScreenMessage
            {
                Id = Guid.NewGuid().ToString(),
                StoreCode = storeCode,
                TargetAllDevices = true,
                Body = MessageBody,
                IsUrgent = true,
                AckMode = "any",
                ExpiresAtUtc = expiresAt,
                SenderUserId = SenderId,
                SenderName = "HB",
                CreatedAtUtc = nowUtc,
                ClientRequestId = requestId,
            };
            var images = new[] { ReferenceOrder, CaptureOrder }.Select(order => NewImage(message.Id, order, nowUtc, expiresAt)).ToList();
            var faceHit = new PosScreenMessageFaceHit
            {
                MessageId = message.Id,
                TaskId = task.TaskId,
                ScorePercent = ToPercent(task.Score),
                CapturedAtUtc = task.CapturedAtUtc,
            };

            // 同一个事务：收银接口服务读到消息时必须同时读到「这是比对提醒」的标记，否则会当成普通消息发给旧版收银端。
            var result = await _db.Ado.UseTranAsync(async () =>
            {
                await _db.Insertable(faceHit).ExecuteCommandAsync(cancellationToken);
                await _db.Insertable(images).ExecuteCommandAsync(cancellationToken);
                await _db.Insertable(message).ExecuteCommandAsync(cancellationToken);
            });
            if (!result.IsSuccess)
            {
                throw result.ErrorException ?? new InvalidOperationException("Pos face hit message was not saved.");
            }

            return true;
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            logger.LogWarning(ex, "收银端照片提醒生成失败: Task={TaskId}", task.TaskId);
            return false;
        }
    }

    /// <summary>撤回这条命中的收银端消息，并让照片地址立即失效；没有消息时什么都不做。</summary>
    private async Task RevokePosMessageAsync(string taskId, string revokedBy, CancellationToken cancellationToken)
    {
        var requestId = ClientRequestIdPrefix + taskId;
        var message = await _db.Queryable<PosScreenMessage>().FirstAsync(m => m.ClientRequestId == requestId, cancellationToken);
        if (message == null)
        {
            return;
        }

        var messageId = message.Id;
        var nowUtc = timeProvider.GetUtcNow().UtcDateTime;
        await _db.Updateable<PosScreenMessage>()
            .SetColumns(m => new PosScreenMessage { RevokedAtUtc = nowUtc, RevokedBy = revokedBy })
            .Where(m => m.Id == messageId && m.RevokedAtUtc == null)
            .ExecuteCommandAsync(cancellationToken);
        // 照片读取本来就会检查撤回；把地址也清掉，库里不留能用的令牌。
        await _db.Updateable<PosScreenMessageImage>()
            .SetColumns(i => i.DownloadUrl == null)
            .Where(i => i.MessageId == messageId)
            .ExecuteCommandAsync(cancellationToken);
    }

    // ---------- 收银端照片 ----------

    /// <summary>
    /// 收银端凭一次性地址读取照片。令牌不对、过期、已撤回、已判断为不是同一个人、照片已清理：一律返回 null（对外同一个 404）。
    /// 不信任消息行里的任何对象键：每次都从命中任务和名单条目现查，照片一被清理就读不到。每次成功读取都写审计。
    /// </summary>
    public async Task<FaceMatchImageContent?> ReadPosPhotoAsync(string imageId, string token, CancellationToken cancellationToken)
    {
        if (!Guid.TryParseExact(imageId, "D", out _) || string.IsNullOrEmpty(token) || token.Length != TokenBytes * 2)
        {
            return null;
        }

        var nowUtc = timeProvider.GetUtcNow().UtcDateTime;
        var image = await _db.Queryable<PosScreenMessageImage>().With(SqlWith.Null).FirstAsync(i => i.Id == imageId, cancellationToken);
        if (image?.DownloadUrl == null || image.MessageId == null || image.DownloadUrlExpiresAtUtc is not { } expiresAt || expiresAt <= nowUtc)
        {
            return null;
        }

        var stored = image.DownloadUrl[(image.DownloadUrl.LastIndexOf('/') + 1)..];
        if (!CryptographicOperations.FixedTimeEquals(Encoding.UTF8.GetBytes(stored), Encoding.UTF8.GetBytes(token)))
        {
            return null;
        }

        var messageId = image.MessageId;
        var faceHit = await _db.Queryable<PosScreenMessageFaceHit>().FirstAsync(f => f.MessageId == messageId, cancellationToken);
        var active = await _db.Queryable<PosScreenMessage>().With(SqlWith.Null)
            .AnyAsync(m => m.Id == messageId && m.RevokedAtUtc == null && m.ExpiresAtUtc > nowUtc, cancellationToken);
        if (faceHit == null || !active)
        {
            return null;
        }

        var taskId = faceHit.TaskId;
        var task = await _db.Queryable<FaceMatchTask>().With(SqlWith.Null).FirstAsync(t => t.TaskId == taskId, cancellationToken);
        if (task == null || task.ReviewStatus == FaceMatchReviewStatus.Dismissed)
        {
            return null;
        }

        var isCapture = image.SortOrder == CaptureOrder;
        var key = isCapture
            ? FaceMatchObjectKeys.IsAllowedHitImageKey(task.ImageObjectKey) ? task.ImageObjectKey : null
            : await FindReferenceKeyAsync(task.EntryId, cancellationToken);
        if (key == null)
        {
            return null;
        }

        FaceMatchImageContent content;
        try
        {
            var bytes = await objectStore.ReadAsync(key, FaceMatchRules.MaxImageBytes, cancellationToken);
            if (FaceMatchRules.DetectImage(bytes) is not { } detected)
            {
                return null;
            }

            content = new FaceMatchImageContent(bytes, detected.ContentType);
        }
        catch (FaceMatchStoreException ex) when (ex.Kind == FaceMatchStoreFailureKind.NotFound)
        {
            return null;
        }

        // 审计写不进去会抛出，照片也就不会返回。地址本身不带设备身份，所以操作人只记到「哪家店的收银端」。
        await audit.WriteAsync(
            new FaceMatchActor($"pos-screen:{task.StoreCode}", "pos-screen"),
            isCapture ? FaceMatchAuditActions.TaskViewCapture : FaceMatchAuditActions.TaskViewReference,
            task.StoreCode,
            isCapture ? taskId : $"{taskId}:0",
            "ok",
            cancellationToken);
        return content;
    }

    internal static int ToPercent(decimal score) =>
        (int)Math.Clamp(Math.Round(score, MidpointRounding.AwayFromZero), 0, 100);

    /// <summary>名单条目第一张参考照片的对象键；条目已撤回 / 过期或没有照片时返回 null。</summary>
    private async Task<string?> FindReferenceKeyAsync(string entryId, CancellationToken cancellationToken)
    {
        var entry = await _db.Queryable<FaceUnwelcomeEntry>().FirstAsync(e => e.EntryId == entryId, cancellationToken);
        if (entry is not { Status: FaceUnwelcomeEntryStatus.Active or FaceUnwelcomeEntryStatus.Pending })
        {
            return null;
        }

        var key = FaceMatchRules.ParseKeys(entry.PhotoObjectKeysJson).FirstOrDefault();
        return FaceMatchObjectKeys.IsSafeKey(key) ? key : null;
    }

    private PosScreenMessageImage NewImage(string messageId, int order, DateTime nowUtc, DateTime expiresAtUtc)
    {
        var id = Guid.NewGuid().ToString();
        var token = Convert.ToHexString(RandomNumberGenerator.GetBytes(TokenBytes)).ToLower(CultureInfo.InvariantCulture);
        return new PosScreenMessageImage
        {
            Id = id,
            MessageId = messageId,
            // 不抄对象键：读取时从命中任务和名单条目现查。
            ObjectKey = string.Empty,
            ContentType = "image/jpeg",
            SortOrder = order,
            UploadedBy = SenderId,
            CreatedAtUtc = nowUtc,
            DownloadUrl = $"{settingsProvider.Options.ResolvePosPhotoBaseUrl()}/{PhotoRoute}/{id}/{token}",
            DownloadUrlExpiresAtUtc = expiresAtUtc,
        };
    }
}

using BlazorApp.Api.Data;
using BlazorApp.Api.Features.Notifications;
using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Services.PosMessages;

/// <summary>
/// 收银屏消息「确认后推送给发送人」的一轮处理：扫回执表里「已确认、还没告诉发送人」的行，经通知平台发站内通知 + 推送，
/// 发完写 <see cref="PosScreenMessageReceipt.SenderNotifiedAtUtc"/>。
/// <list type="bullet">
/// <item>回执由 POS API 写在主库，这里读到的都是已经提交的行，所以推送一定发生在回执落库之后。</item>
/// <item>any 模式（一台确认即可）一条消息只推一次：幂等键只带消息 id，两台几乎同时确认也只有最早的那台会推出去；
/// each 模式（每台都要确认）每台各推一次：幂等键带消息 id + 设备编号。</item>
/// <item>先发布、后写标记，两步都不在事务里（发布器自带事务，不能嵌套）。发布失败不写标记，下一轮重试；
/// 发布成功但写标记失败，下一轮用同一个幂等键再发，发布器返回「已发过」，不会重复推。</item>
/// <item>表不存在（迁移还没执行）时安静跳过，不报错。</item>
/// </list>
/// </summary>
public sealed class PosMessageAckNotifier
{
    /// <summary>通知创建人（写入 AppNotification.CreatedBy）。</summary>
    internal const string SystemCreatedBy = "system:pos-messages";

    // 与其他业务通知同一约定：标题正文是后端固定的英文，员工 App 中英文界面都原样展示。
    internal const string NotificationTitle = "POS screen message confirmed";

    /// <summary>每轮最多处理的回执数；积压时分多轮处理完。</summary>
    internal const int BatchLimit = 200;

    private const int LookupChunkSize = 500;

    private readonly ISqlSugarClient db;
    private readonly INotificationPublisher publisher;
    private readonly TimeProvider timeProvider;
    private readonly ILogger<PosMessageAckNotifier> logger;

    public PosMessageAckNotifier(
        SqlSugarContext context,
        INotificationPublisher publisher,
        TimeProvider timeProvider,
        ILogger<PosMessageAckNotifier> logger)
        : this(context.Db, publisher, timeProvider, logger) { }

    // 测试直接传 SQLite 客户端；设为 internal，DI 只会看到上面那个公开构造函数。
    internal PosMessageAckNotifier(
        ISqlSugarClient db,
        INotificationPublisher publisher,
        TimeProvider timeProvider,
        ILogger<PosMessageAckNotifier> logger)
    {
        this.db = db;
        this.publisher = publisher;
        this.timeProvider = timeProvider;
        this.logger = logger;
    }

    /// <summary>
    /// 只读已提交的数据：主库连接默认给查询加 WITH (NOLOCK)（脏读），那样会读到 POS API 还没提交、之后可能回滚的确认，
    /// 把一条没落库的确认推给发送人。SqlWith.Null = 不加任何表提示。
    /// </summary>
    private ISugarQueryable<T> Committed<T>() => db.Queryable<T>().With(SqlWith.Null);

    /// <summary>跑一轮，返回本轮新推送出去的通知数（幂等命中、没有接收人的不算）。</summary>
    public async Task<int> RunOnceAsync(CancellationToken cancellationToken)
    {
        if (!TablesExist())
        {
            return 0;
        }

        var pending = await Committed<PosScreenMessageReceipt>()
            .Where(item => item.AckedAtUtc != null && item.SenderNotifiedAtUtc == null)
            .OrderBy(item => item.AckedAtUtc)
            .Take(BatchLimit)
            .ToListAsync(cancellationToken);
        if (pending.Count == 0)
        {
            return 0;
        }

        var messages = await LoadMessagesAsync(pending.Select(item => item.MessageId), cancellationToken);
        var published = 0;
        foreach (var group in pending.GroupBy(item => item.MessageId, StringComparer.Ordinal))
        {
            cancellationToken.ThrowIfCancellationRequested();
            try
            {
                if (!messages.TryGetValue(group.Key, out var message))
                {
                    // 消息行找不到（不应该发生）：没有发送人可推，标记掉，免得每一轮都重扫。
                    await MarkNotifiedAsync(group, cancellationToken);
                    continue;
                }

                if (PosMessageRules.IsFaceHitRequestId(message.ClientRequestId))
                {
                    // 名单比对提醒由系统生成，没有发送人可推；谁看到了在命中详情里看。
                    await MarkNotifiedAsync(group, cancellationToken);
                    continue;
                }

                published += message.AckMode == PosMessageAckModes.Any
                    ? await NotifyAnyAsync(message, group.ToList(), cancellationToken)
                    : await NotifyEachAsync(message, group.ToList(), cancellationToken);
            }
            catch (Exception error) when (!cancellationToken.IsCancellationRequested)
            {
                // 单条消息失败只记日志、不写标记，下一轮按同一个幂等键重试，不影响其他消息。
                logger.LogWarning(error, "收银屏消息 {MessageId} 已被确认，但推送给发送人失败，下一轮重试", group.Key);
            }
        }

        return published;
    }

    /// <summary>
    /// any 模式：整条消息只推一次，推的是最早确认的那台。幂等键只带消息 id，
    /// 所以即使两台几乎同时确认、或者这条消息之前已经推过，也不会推第二次；本轮这条消息的回执全部标记为已处理。
    /// </summary>
    private async Task<int> NotifyAnyAsync(
        PosScreenMessage message,
        IReadOnlyList<PosScreenMessageReceipt> receipts,
        CancellationToken cancellationToken)
    {
        var messageId = message.Id;
        // 最早确认的那台要在这条消息的全部回执里找，不能只看本轮还没处理的（更早的那台可能上一轮已经推过了）。
        var first = await Committed<PosScreenMessageReceipt>()
            .Where(item => item.MessageId == messageId && item.AckedAtUtc != null)
            .OrderBy(item => item.AckedAtUtc)
            .FirstAsync(cancellationToken);
        var result = await PublishAsync(message, first ?? receipts[0], BuildAnyDedupeKey(messageId), cancellationToken);
        await MarkNotifiedAsync(receipts, cancellationToken);
        return IsNewlyPublished(result) ? 1 : 0;
    }

    /// <summary>each 模式：每台确认各推一次，幂等键带设备编号；一台失败不影响同一条消息的其他设备。</summary>
    private async Task<int> NotifyEachAsync(
        PosScreenMessage message,
        IReadOnlyList<PosScreenMessageReceipt> receipts,
        CancellationToken cancellationToken)
    {
        var published = 0;
        foreach (var receipt in receipts)
        {
            cancellationToken.ThrowIfCancellationRequested();
            try
            {
                var result = await PublishAsync(
                    message,
                    receipt,
                    BuildEachDedupeKey(message.Id, receipt.DeviceCode),
                    cancellationToken);
                await MarkNotifiedAsync([receipt], cancellationToken);
                published += IsNewlyPublished(result) ? 1 : 0;
            }
            catch (Exception error) when (!cancellationToken.IsCancellationRequested)
            {
                logger.LogWarning(
                    error,
                    "收银屏消息 {MessageId} 在设备 {DeviceCode} 上已被确认，但推送给发送人失败，下一轮重试",
                    message.Id,
                    receipt.DeviceCode);
            }
        }

        return published;
    }

    private Task<NotificationPublishResult> PublishAsync(
        PosScreenMessage message,
        PosScreenMessageReceipt receipt,
        string dedupeKey,
        CancellationToken cancellationToken) =>
        publisher.PublishAsync(
            new NotificationPublishRequest
            {
                Type = AppNotificationTypes.PosMessageAcknowledged,
                Title = NotificationTitle,
                Body = BuildBody(receipt.AckedByCashierName, receipt.DeviceCode, message.StoreCode),
                Audience = NotificationAudience.ForUsers(message.SenderUserId),
                StoreCode = message.StoreCode,
                // 只放标识，不放消息正文；App 点通知按 messageId 跳到 /pos-messages/detail。
                Data = new Dictionary<string, string>
                {
                    ["messageId"] = message.Id,
                    ["storeCode"] = message.StoreCode,
                    ["deviceCode"] = receipt.DeviceCode.Trim(),
                },
                DedupeKey = dedupeKey,
                CreatedBy = SystemCreatedBy,
            },
            cancellationToken);

    /// <summary>条件更新「还没标记」的行：标记只写一次，重复执行是空操作。pos-api 不碰这一列。</summary>
    private async Task MarkNotifiedAsync(
        IEnumerable<PosScreenMessageReceipt> receipts,
        CancellationToken cancellationToken)
    {
        DateTime? notifiedAtUtc = timeProvider.GetUtcNow().UtcDateTime;
        foreach (var receipt in receipts)
        {
            var messageId = receipt.MessageId;
            var deviceCode = receipt.DeviceCode;
            await db.Updateable<PosScreenMessageReceipt>()
                .SetColumns(item => new PosScreenMessageReceipt { SenderNotifiedAtUtc = notifiedAtUtc })
                .Where(item => item.MessageId == messageId
                    && item.DeviceCode == deviceCode
                    && item.SenderNotifiedAtUtc == null)
                .ExecuteCommandAsync(cancellationToken);
        }
    }

    private async Task<Dictionary<string, PosScreenMessage>> LoadMessagesAsync(
        IEnumerable<string> messageIds,
        CancellationToken cancellationToken)
    {
        var result = new Dictionary<string, PosScreenMessage>(StringComparer.Ordinal);
        foreach (var chunk in messageIds.Distinct(StringComparer.Ordinal).Chunk(LookupChunkSize))
        {
            var batch = chunk.ToList();
            foreach (var message in await Committed<PosScreenMessage>()
                         .Where(item => batch.Contains(item.Id))
                         .ToListAsync(cancellationToken))
            {
                result[message.Id] = message;
            }
        }

        return result;
    }

    /// <summary>两张表都在才干活：迁移 20261209.001 还没执行时每轮安静跳过。</summary>
    private bool TablesExist() =>
        db.DbMaintenance.IsAnyTable("PosScreenMessageReceipt", false)
        && db.DbMaintenance.IsAnyTable("PosScreenMessage", false);

    private static bool IsNewlyPublished(NotificationPublishResult result) =>
        result is { NotificationId: not null, Deduplicated: false };

    internal static string BuildAnyDedupeKey(string messageId) => $"pos-message:ack:{messageId}";

    internal static string BuildEachDedupeKey(string messageId, string deviceCode) =>
        $"pos-message:ack:{messageId}:{deviceCode.Trim()}";

    /// <summary>
    /// 英文正文：谁在哪台设备上确认了。没人登录时（登录页上确认）只写设备。
    /// 例：<c>Amy confirmed your message on POS_1013_0256 (store 1013).</c>
    /// </summary>
    internal static string BuildBody(string? cashierName, string deviceCode, string storeCode)
    {
        var device = deviceCode.Trim();
        var cashier = cashierName?.Trim();
        return string.IsNullOrEmpty(cashier)
            ? $"Your message was confirmed on {device} (store {storeCode})."
            : $"{cashier} confirmed your message on {device} (store {storeCode}).";
    }
}

/// <summary>
/// 收银屏消息确认推送的后台任务：按固定间隔开一个新的 DI 作用域跑 <see cref="PosMessageAckNotifier"/>。
/// 配置节 PosMessageAckNotifications（Enabled 默认 true / IntervalSeconds 默认 20）。
/// 表由迁移 20261209.001-pos-screen-message 创建；没迁移时每轮安静跳过。
/// </summary>
public sealed class PosMessageAckNotificationWorker(
    IServiceScopeFactory scopeFactory,
    IConfiguration configuration,
    ILogger<PosMessageAckNotificationWorker> logger
) : BackgroundService
{
    internal const string ConfigSection = "PosMessageAckNotifications";
    internal const int DefaultIntervalSeconds = 20;

    /// <summary>启动后的等待时间，避开启动迁移与缓存预热的高峰。</summary>
    internal TimeSpan StartupDelay { get; init; } = TimeSpan.FromMinutes(1);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        if (!configuration.GetValue($"{ConfigSection}:Enabled", true))
        {
            logger.LogInformation("收银屏消息确认推送已关闭（{Section}:Enabled=false）", ConfigSection);
            return;
        }

        if (!await DelayAsync(StartupDelay, stoppingToken))
        {
            return;
        }

        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                using var scope = scopeFactory.CreateScope();
                var published = await scope.ServiceProvider
                    .GetRequiredService<PosMessageAckNotifier>()
                    .RunOnceAsync(stoppingToken);
                if (published > 0)
                {
                    logger.LogInformation("收银屏消息确认推送完成: 本轮推送 {Published} 条", published);
                }
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                break;
            }
            catch (Exception error)
            {
                // 整轮失败（例如数据库暂时不可用）只记日志，下一轮重试。
                logger.LogError(error, "收银屏消息确认推送失败，下一轮重试");
            }

            var intervalSeconds = Math.Max(
                5,
                configuration.GetValue($"{ConfigSection}:IntervalSeconds", DefaultIntervalSeconds));
            if (!await DelayAsync(TimeSpan.FromSeconds(intervalSeconds), stoppingToken))
            {
                break;
            }
        }
    }

    private static async Task<bool> DelayAsync(TimeSpan delay, CancellationToken stoppingToken)
    {
        try
        {
            await Task.Delay(delay, stoppingToken);
            return true;
        }
        catch (OperationCanceledException)
        {
            // 停机信号：由调用方退出循环。
            return false;
        }
    }
}

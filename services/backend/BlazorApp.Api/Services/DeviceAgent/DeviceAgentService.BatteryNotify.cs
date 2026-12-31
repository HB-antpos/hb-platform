using System.Globalization;
using BlazorApp.Api.Features.Notifications;
using BlazorApp.Api.Models;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.Models;

namespace BlazorApp.Api.Services.DeviceAgent;

/// <summary>8 点汇总这一次做了什么，写日志用。Sent=false 时 Reason 说明为什么没发。</summary>
public sealed record DeviceAgentBatterySummaryResult(bool Sent, string Reason, int Alerts, int Devices, int Recipients);

/// <summary>
/// 电池提醒（第 2 期）：告警级即时推送与每天悉尼 8 点的汇总，都走通知平台（站内通知 + App 推送），
/// 收件人是全公司持有 <see cref="Permissions.DeviceRegistration.DeviceAgent.BatteryAlert"/> 的人（只发总部）。
/// 策略 battery.notify.enabled 是总开关，默认开（用户 12-06 定）；关着时告警照常开在网页 / App 上，只是不发通知。
/// 通知文案为英文（与通知平台其它类型一致），不带证据原文（证据是中文、可能含时间与电量），只带类型、门店与机型。
/// </summary>
public sealed partial class DeviceAgentService
{
    /// <summary>同一台同一类告警，即时推送至少隔这么久（关了再开也算）。</summary>
    internal static readonly TimeSpan BatteryPushCooldown = TimeSpan.FromHours(24);

    /// <summary>8 点汇总看过去多久里开着过的告警。</summary>
    internal static readonly TimeSpan BatterySummaryWindow = TimeSpan.FromHours(24);

    /// <summary>
    /// 会即时推送的告警类型：实时类里除了「快没电」（快没电只在网页 / App 标出，不推送）。
    /// 长期发热、循环次数是每日任务凌晨判的，不打扰人，进 8 点汇总。
    /// </summary>
    internal static readonly string[] BatteryInstantPushTypes =
    [
        DeviceAgentBatteryAlertTypes.Overheat,
        DeviceAgentBatteryAlertTypes.PluggedDrain,
        DeviceAgentBatteryAlertTypes.NotCharging,
        DeviceAgentBatteryAlertTypes.BatteryHealth,
    ];

    /// <summary>当前策略里的电池一节（缺的节补默认值）。没有策略或读不出来时按默认值（提醒开、阈值同第 1 期），不让心跳失败。</summary>
    private async Task<DeviceAgentBatteryPolicy> LoadBatteryPolicyAsync()
    {
        var row = await LoadPolicyRowAsync();
        return DeviceAgentBatteryPolicyRules.OrDefault(row is null ? null : ParseDocument(row.DocumentJson)?.Battery);
    }

    /// <summary>
    /// 告警级即时推送：escalated 里属于 <see cref="BatteryInstantPushTypes"/> 的，同台同类 24 小时内没推过才推。
    /// 幂等键 battery:{deviceId}:{type}:{开告警时间}，同一条告警不会推两次；推成功（有人收到）才记 NotifiedAtUtc。
    /// 必须在告警落库之后、任何事务之外调用；失败只记日志，不影响心跳。
    /// </summary>
    private async Task PushBatteryAlertsAsync(
        DeviceAgentDevice device,
        IReadOnlyList<DeviceAgentBatteryAlert> escalated,
        DeviceAgentBatteryPolicy policy,
        DateTime now)
    {
        if (notificationPublisher is null || !policy.Notify.Enabled || escalated.Count == 0)
        {
            return;
        }

        foreach (var alert in escalated.Where(item => BatteryInstantPushTypes.Contains(item.AlertType)))
        {
            try
            {
                var since = now - BatteryPushCooldown;
                var type = alert.AlertType;
                var recentlyPushed = await db.Queryable<DeviceAgentBatteryAlert>()
                    .Where(item => item.DeviceRowId == device.Id
                        && item.AlertType == type
                        && item.NotifiedAtUtc != null
                        && item.NotifiedAtUtc >= since)
                    .AnyAsync();
                if (recentlyPushed)
                {
                    continue;
                }

                var result = await notificationPublisher.PublishAsync(BuildBatteryAlertNotification(device, alert));
                if (result.NotificationId is null)
                {
                    // 没有接收人（还没给任何人授权）：不记推送时间，库里的 NotifiedAtUtc 只代表真的发出去过。
                    continue;
                }

                var id = alert.Id;
                await db.Updateable<DeviceAgentBatteryAlert>()
                    .SetColumns(item => new DeviceAgentBatteryAlert { NotifiedAtUtc = now })
                    .Where(item => item.Id == id)
                    .ExecuteCommandAsync();
            }
            catch (Exception error) when (error is not OperationCanceledException)
            {
                logger.LogError(error, "设备管家设备 {DeviceId} 的电池告警 {AlertType} 推送失败", device.DeviceId, alert.AlertType);
            }
        }
    }

    /// <summary>
    /// 每天悉尼 8 点的电池汇总（由 DeviceAgentBatteryDailyWorker 在 08:00–12:00 之间调一次）：
    /// 过去 24 小时里开着过的电池告警（不含「快没电」，不含已吊销的平板），一条通知列出各类数量与涉及的门店；没有就不发。
    /// 幂等键 battery-daily:{悉尼日期}，服务重启后同一天再调也不会重发。
    /// </summary>
    public async Task<DeviceAgentBatterySummaryResult> SendBatteryDailySummaryAsync(CancellationToken cancellationToken)
    {
        var policy = await LoadBatteryPolicyAsync();
        if (!policy.Notify.Enabled)
        {
            return new(false, "notify-disabled", 0, 0, 0);
        }

        if (notificationPublisher is null)
        {
            return new(false, "no-publisher", 0, 0, 0);
        }

        var now = UtcNow;
        var since = now - BatterySummaryWindow;
        var lowBattery = DeviceAgentBatteryAlertTypes.LowBattery;
        var alerts = await db.Queryable<DeviceAgentBatteryAlert>()
            .Where(item => !item.IsDeleted
                && item.AlertType != lowBattery
                && item.OpenedAtUtc <= now
                && (item.ClosedAtUtc == null || item.ClosedAtUtc >= since))
            .ToListAsync();
        var activeDevices = (await db.Queryable<DeviceAgentDevice>()
                .Where(item => !item.IsDeleted && item.RevokedAtUtc == null)
                .Select(item => item.Id)
                .ToListAsync())
            .ToHashSet();
        alerts = alerts.Where(item => activeDevices.Contains(item.DeviceRowId)).ToList();
        if (alerts.Count == 0)
        {
            return new(false, "no-alerts", 0, 0, 0);
        }

        var date = DeviceAgentBatteryRules.SydneyToday(now);
        var result = await notificationPublisher.PublishAsync(BuildBatterySummaryNotification(alerts, date), cancellationToken);
        var devices = alerts.Select(item => item.DeviceRowId).Distinct().Count();
        return new(
            result.NotificationId is not null && !result.Deduplicated,
            result.Deduplicated ? "deduplicated" : result.NotificationId is null ? "no-recipients" : "sent",
            alerts.Count,
            devices,
            result.RecipientCount);
    }

    // ---------------------------------------------------------------- 文案（英文；纯函数，便于单测）

    internal static NotificationPublishRequest BuildBatteryAlertNotification(DeviceAgentDevice device, DeviceAgentBatteryAlert alert)
    {
        var tablet = string.IsNullOrWhiteSpace(device.Model) ? "Tablet" : $"Tablet {device.Model.Trim()}";
        return new NotificationPublishRequest
        {
            Type = AppNotificationTypes.DeviceAgentBatteryAlert,
            Title = $"Tablet battery alert · Store {alert.StoreCode}",
            Body = $"{tablet} at store {alert.StoreCode}: {BatteryAlertName(alert.AlertType)}. Open Device agent for details.",
            Audience = NotificationAudience.ForPermissionHolders(Permissions.DeviceRegistration.DeviceAgent.BatteryAlert),
            Data = new Dictionary<string, string>
            {
                ["deviceId"] = alert.DeviceId,
                ["storeCode"] = alert.StoreCode,
                ["alertType"] = alert.AlertType,
            },
            StoreCode = alert.StoreCode,
            DedupeKey = $"battery:{alert.DeviceId}:{alert.AlertType}:{alert.OpenedAtUtc.ToString("yyyyMMddHHmmss", CultureInfo.InvariantCulture)}",
            CreatedBy = "device-agent",
        };
    }

    internal static NotificationPublishRequest BuildBatterySummaryNotification(IReadOnlyList<DeviceAgentBatteryAlert> alerts, DateOnly sydneyDate)
    {
        var tablets = alerts.Select(item => item.DeviceRowId).Distinct().Count();
        var stores = alerts.Select(item => item.StoreCode).Distinct(StringComparer.OrdinalIgnoreCase).OrderBy(item => item, StringComparer.Ordinal).ToList();
        var stillOpen = alerts.Count(item => item.ClosedAtUtc is null);
        // 按类型计台数，按严重程度（同类里有告警级的排前）再按台数排。
        var parts = alerts
            .GroupBy(item => item.AlertType)
            .Select(group => (
                Type: group.Key,
                Tablets: group.Select(item => item.DeviceRowId).Distinct().Count(),
                Severity: group.Max(item => item.Severity)))
            .OrderByDescending(item => item.Severity)
            .ThenByDescending(item => item.Tablets)
            .ThenBy(item => item.Type, StringComparer.Ordinal)
            .Select(item => $"{BatteryAlertName(item.Type).ToLowerInvariant()} ×{item.Tablets}");
        var storeText = stores.Count <= 5
            ? string.Join(", ", stores)
            : string.Join(", ", stores.Take(5)) + $" and {stores.Count - 5} more";
        return new NotificationPublishRequest
        {
            Type = AppNotificationTypes.DeviceAgentBatteryDaily,
            Title = "Tablet battery daily summary",
            Body = $"{Plural(tablets, "tablet")} with battery issues in the last 24 hours ({string.Join(", ", parts)}). "
                + $"{stillOpen} still open. Stores: {storeText}.",
            Audience = NotificationAudience.ForPermissionHolders(Permissions.DeviceRegistration.DeviceAgent.BatteryAlert),
            Data = new Dictionary<string, string>
            {
                ["date"] = sydneyDate.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
            },
            DedupeKey = $"battery-daily:{sydneyDate.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture)}",
            CreatedBy = "device-agent",
        };
    }

    /// <summary>告警类型的英文名（通知文案用；网页 / App 各自按类型显示本地化名称）。</summary>
    internal static string BatteryAlertName(string alertType) => alertType switch
    {
        DeviceAgentBatteryAlertTypes.Overheat => "Overheating",
        DeviceAgentBatteryAlertTypes.PluggedDrain => "Draining while plugged in",
        DeviceAgentBatteryAlertTypes.NotCharging => "Not charging while plugged in",
        DeviceAgentBatteryAlertTypes.BatteryHealth => "Battery fault reported",
        DeviceAgentBatteryAlertTypes.ChronicHeat => "Running hot for days",
        DeviceAgentBatteryAlertTypes.HighCycleCount => "High charge cycle count",
        DeviceAgentBatteryAlertTypes.LowBattery => "Low battery",
        _ => "Battery issue",
    };

    private static string Plural(int count, string noun) => count == 1 ? $"1 {noun}" : $"{count} {noun}s";
}

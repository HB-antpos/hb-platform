using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

namespace BlazorApp.Api.Services.DeviceAgent;

/// <summary>
/// 设备管家电池监控的每日任务触发器，每 5 分钟看一眼（只是比较时间，不查库）：
/// 1. 悉尼时间过了 04:10 且今天还没跑成功，就跑一次 <see cref="IDeviceAgentService.RunBatteryDailyAsync"/>
///    （重算近 3 天日汇总、长期规则、清理过期数据）；同一拍里接着跑远程照片的 30 天到期清理
///    （<see cref="IDeviceAgentService.PurgeExpiredPhotosAsync"/>）；
/// 2. 悉尼时间 08:00–12:00 之间且今天还没发过，就发一次电池汇总通知 <see cref="IDeviceAgentService.SendBatteryDailySummaryAsync"/>
///    （提醒开关关着、没有告警时不发；过了中午还没发成就算了，免得下午收到「早上」的汇总）。
/// 失败只记日志，下一拍重试；服务重启后同一天可能再跑一次：每日任务可重复执行（先删后写、按截止时间清理），
/// 汇总通知有按日期的幂等键，不会重发。配置节 DeviceAgentBatteryDaily:Enabled 只用于运维临时停掉（几件事一起停）。
/// </summary>
public sealed class DeviceAgentBatteryDailyWorker(
    IServiceScopeFactory scopeFactory,
    IConfiguration configuration,
    TimeProvider timeProvider,
    ILogger<DeviceAgentBatteryDailyWorker> logger
) : BackgroundService
{
    /// <summary>悉尼时间每天几点之后才跑：避开凌晨休眠与 23:00 前后的全量刷新高峰，且前一天的样本基本都已上报。</summary>
    internal static readonly TimeSpan RunAfterLocalTime = new(4, 10, 0);

    /// <summary>电池汇总通知的发送时段（悉尼时间）：8 点起，到中午为止。</summary>
    internal static readonly TimeSpan SummaryFromLocalTime = new(8, 0, 0);
    internal static readonly TimeSpan SummaryUntilLocalTime = new(12, 0, 0);

    /// <summary>5 分钟一拍，汇总在 8:00–8:05 之间发出；每拍只比较时间，到点才开作用域查库。</summary>
    private static readonly TimeSpan TickInterval = TimeSpan.FromMinutes(5);

    /// <summary>
    /// 现在该不该跑每日任务：悉尼本地时间已过 <see cref="RunAfterLocalTime"/>，且今天还没成功跑过。
    /// 抽成纯函数，单元测试直接覆盖时区与跨日的判断。
    /// </summary>
    internal static bool ShouldRun(DateTime utcNow, DateOnly? lastSuccessDate, out DateOnly sydneyToday)
    {
        var local = ToSydney(utcNow);
        sydneyToday = DateOnly.FromDateTime(local);
        return local.TimeOfDay >= RunAfterLocalTime && lastSuccessDate != sydneyToday;
    }

    /// <summary>现在该不该发汇总：悉尼本地时间在 08:00–12:00 之间，且今天还没发过（或判断过不用发）。</summary>
    internal static bool ShouldSendSummary(DateTime utcNow, DateOnly? lastSummaryDate, out DateOnly sydneyToday)
    {
        var local = ToSydney(utcNow);
        sydneyToday = DateOnly.FromDateTime(local);
        return local.TimeOfDay >= SummaryFromLocalTime
            && local.TimeOfDay < SummaryUntilLocalTime
            && lastSummaryDate != sydneyToday;
    }

    private static DateTime ToSydney(DateTime utcNow) =>
        TimeZoneInfo.ConvertTimeFromUtc(DateTime.SpecifyKind(utcNow, DateTimeKind.Utc), DeviceAgentBatteryRules.SydneyZone);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        if (!configuration.GetValue("DeviceAgentBatteryDaily:Enabled", true))
        {
            return;
        }

        // 启动后稍等，避开启动迁移检查与缓存预热的高峰。
        await DelayAsync(TimeSpan.FromMinutes(2), stoppingToken);

        DateOnly? lastSuccessDate = null;
        DateOnly? lastSummaryDate = null;
        while (!stoppingToken.IsCancellationRequested)
        {
            if (ShouldRun(timeProvider.GetUtcNow().UtcDateTime, lastSuccessDate, out var today))
            {
                var batteryDone = false;
                try
                {
                    using var scope = scopeFactory.CreateScope();
                    var service = scope.ServiceProvider.GetRequiredService<IDeviceAgentService>();
                    var result = await service.RunBatteryDailyAsync(stoppingToken);
                    batteryDone = true;
                    logger.LogInformation(
                        "设备管家电池每日任务完成：日汇总 {DailyRows} 行，告警开或更新 {Opened} 条、关闭 {Closed} 条；"
                            + "清理样本 {Samples} 行、日汇总 {Daily} 行、旧告警 {Alerts} 行、位置 {Locations} 行",
                        result.DailyRows,
                        result.AlertsOpenedOrUpdated,
                        result.AlertsClosed,
                        result.SamplesPurged,
                        result.DailyPurged,
                        result.AlertsPurged,
                        result.LocationsPurged
                    );
                }
                catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
                {
                    break;
                }
                catch (Exception ex)
                {
                    logger.LogError(ex, "设备管家电池每日任务失败，下一拍（5 分钟后）重试");
                }

                // 远程拍照第 1 期：照片收到后 30 天自动删（保全的不删）。与电池任务互不影响，抛异常的那样下一拍重试；
                // 两样都跑完才算今天跑完（两样都可重复执行）。
                var photosDone = false;
                try
                {
                    using var scope = scopeFactory.CreateScope();
                    var service = scope.ServiceProvider.GetRequiredService<IDeviceAgentService>();
                    var purge = await service.PurgeExpiredPhotosAsync(stoppingToken);
                    // 个别 COS 对象没删掉不算失败：留到明天再试，免得一整天每 5 分钟把电池任务也重跑一遍。
                    photosDone = true;
                    if (purge.Purged > 0 || purge.Failed > 0)
                    {
                        logger.LogInformation(
                            "设备管家远程照片到期清理：删除 {Purged} 张，失败 {Failed} 张",
                            purge.Purged,
                            purge.Failed
                        );
                    }
                }
                catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
                {
                    break;
                }
                catch (Exception ex)
                {
                    logger.LogError(ex, "设备管家远程照片到期清理失败，下一拍（5 分钟后）重试");
                }

                if (batteryDone && photosDone)
                {
                    lastSuccessDate = today;
                }
            }

            // 电池第 2 期：悉尼 08:00–12:00 之间每天发一次电池汇总通知，与上面的每日任务各管各的。
            if (ShouldSendSummary(timeProvider.GetUtcNow().UtcDateTime, lastSummaryDate, out var summaryDay))
            {
                try
                {
                    using var scope = scopeFactory.CreateScope();
                    var service = scope.ServiceProvider.GetRequiredService<IDeviceAgentService>();
                    var result = await service.SendBatteryDailySummaryAsync(stoppingToken);
                    // 发了、开关关着、没有告警都算今天处理完了；只有抛异常才下一拍重试。
                    lastSummaryDate = summaryDay;
                    logger.LogInformation(
                        "设备管家电池汇总通知：{Outcome}，告警 {Alerts} 条、平板 {Devices} 台、收件人 {Recipients} 人",
                        result.Reason,
                        result.Alerts,
                        result.Devices,
                        result.Recipients
                    );
                }
                catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
                {
                    break;
                }
                catch (Exception ex)
                {
                    logger.LogError(ex, "设备管家电池汇总通知失败，稍后重试");
                }
            }

            await DelayAsync(TickInterval, stoppingToken);
        }
    }

    private static async Task DelayAsync(TimeSpan delay, CancellationToken stoppingToken)
    {
        try
        {
            await Task.Delay(delay, stoppingToken);
        }
        catch (OperationCanceledException)
        {
            // 停机信号：由外层循环条件退出。
        }
    }
}

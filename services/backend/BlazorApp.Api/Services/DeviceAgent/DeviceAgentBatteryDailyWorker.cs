using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

namespace BlazorApp.Api.Services.DeviceAgent;

/// <summary>
/// 设备管家电池监控的每日任务触发器：每 30 分钟看一眼，悉尼时间过了 04:10 且今天还没跑成功就跑一次
/// <see cref="IDeviceAgentService.RunBatteryDailyAsync"/>（重算近 3 天日汇总、长期规则、清理过期数据）。
/// 失败只记日志，下一拍重试；服务重启后同一天可能再跑一次，任务本身可重复执行（先删后写、按截止时间清理）。
/// 同一拍里接着跑远程照片的 30 天到期清理（<see cref="IDeviceAgentService.PurgeExpiredPhotosAsync"/>）。
/// 配置节 DeviceAgentBatteryDaily:Enabled 只用于运维临时停掉。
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

    private static readonly TimeSpan TickInterval = TimeSpan.FromMinutes(30);

    /// <summary>
    /// 现在该不该跑：悉尼本地时间已过 <see cref="RunAfterLocalTime"/>，且今天还没成功跑过。
    /// 抽成纯函数，单元测试直接覆盖时区与跨日的判断。
    /// </summary>
    internal static bool ShouldRun(DateTime utcNow, DateOnly? lastSuccessDate, out DateOnly sydneyToday)
    {
        var local = TimeZoneInfo.ConvertTimeFromUtc(
            DateTime.SpecifyKind(utcNow, DateTimeKind.Utc),
            DeviceAgentBatteryRules.SydneyZone
        );
        sydneyToday = DateOnly.FromDateTime(local);
        return local.TimeOfDay >= RunAfterLocalTime && lastSuccessDate != sydneyToday;
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        if (!configuration.GetValue("DeviceAgentBatteryDaily:Enabled", true))
        {
            return;
        }

        // 启动后稍等，避开启动迁移检查与缓存预热的高峰。
        await DelayAsync(TimeSpan.FromMinutes(2), stoppingToken);

        DateOnly? lastSuccessDate = null;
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
                    logger.LogError(ex, "设备管家电池每日任务失败，30 分钟后重试");
                }

                // 远程拍照第 1 期：照片收到后 30 天自动删（保全的不删）。与电池任务互不影响，抛异常的那样下一拍重试；
                // 两样都跑完才算今天跑完（两样都可重复执行）。
                var photosDone = false;
                try
                {
                    using var scope = scopeFactory.CreateScope();
                    var service = scope.ServiceProvider.GetRequiredService<IDeviceAgentService>();
                    var purge = await service.PurgeExpiredPhotosAsync(stoppingToken);
                    // 个别 COS 对象没删掉不算失败：留到明天再试，免得一整天每 30 分钟把电池任务也重跑一遍。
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
                    logger.LogError(ex, "设备管家远程照片到期清理失败，30 分钟后重试");
                }

                if (batteryDone && photosDone)
                {
                    lastSuccessDate = today;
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

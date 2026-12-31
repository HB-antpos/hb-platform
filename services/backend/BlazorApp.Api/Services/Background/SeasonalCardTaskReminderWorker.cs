using BlazorApp.Api.Services.React;

namespace BlazorApp.Api.Services.Background;

/// <summary>
/// 贺卡填报任务的截止前自动提醒：每 5 分钟看一次有没有到点的店（截止前 3 天、前 1 天，门店本地上午 10 点）。
/// 发没发过记在任务分店行和通知幂等键里，进程重启不会重复发。配置 SeasonalCards:TaskReminderEnabled = false 可关闭。
/// </summary>
public sealed class SeasonalCardTaskReminderWorker(
    IServiceScopeFactory scopeFactory,
    IConfiguration configuration,
    ILogger<SeasonalCardTaskReminderWorker> logger
) : BackgroundService
{
    private static readonly TimeSpan StartupDelay = TimeSpan.FromMinutes(2);
    private static readonly TimeSpan PollInterval = TimeSpan.FromMinutes(5);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        if (!configuration.GetValue("SeasonalCards:TaskReminderEnabled", true))
        {
            return;
        }

        try
        {
            // 启动后稍等，避开启动检查与缓存预热的高峰。
            await Task.Delay(StartupDelay, stoppingToken);
            while (true)
            {
                await RunOnceAsync(stoppingToken);
                await Task.Delay(PollInterval, stoppingToken);
            }
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
        {
            // 停机信号，正常退出。
        }
    }

    private async Task RunOnceAsync(CancellationToken stoppingToken)
    {
        try
        {
            using var scope = scopeFactory.CreateScope();
            var reminded = await scope.ServiceProvider
                .GetRequiredService<SeasonalCardTaskNotifier>()
                .RunAutoAsync(stoppingToken);
            if (reminded > 0)
            {
                logger.LogInformation("贺卡任务截止前自动提醒了 {Count} 家分店", reminded);
            }
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            logger.LogError(ex, "贺卡任务自动提醒后台任务失败");
        }
    }
}

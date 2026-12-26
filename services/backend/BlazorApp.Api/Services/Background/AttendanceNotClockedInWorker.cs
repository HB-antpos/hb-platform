using BlazorApp.Api.Features.Chat;
using BlazorApp.Api.Interfaces.React;

namespace BlazorApp.Api.Services.Background;

/// <summary>
/// 每分钟看一遍有没有到点还没打上班卡的人，往门店群发「未打卡」。规则在 AttendanceReactService.SendNotClockedInCardsAsync。
/// 上次有卡片没发出去（包括刚重启），顺便把最近的打卡补报一遍。
/// 打卡卡片的开关（ChatService:PunchCardsEnabled）关着时不查库。
/// </summary>
internal sealed class AttendanceNotClockedInWorker(
    IServiceScopeFactory scopeFactory,
    IChatPunchCardSender sender,
    ILogger<AttendanceNotClockedInWorker> logger
) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromMinutes(1));
        try
        {
            // 第一轮也等一分钟，避开启动迁移检查与缓存预热的高峰。
            while (await timer.WaitForNextTickAsync(stoppingToken))
            {
                await RunOnceAsync(stoppingToken);
            }
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
        {
            // 停机。
        }
    }

    internal async Task RunOnceAsync(CancellationToken cancellationToken)
    {
        if (!sender.IsEnabled)
        {
            return;
        }

        if (sender.TakeResendRequest())
        {
            try
            {
                using var scope = scopeFactory.CreateScope();
                await scope.ServiceProvider.GetRequiredService<IAttendanceReactService>().ResendRecentPunchCardsAsync(cancellationToken);
            }
            catch (Exception ex) when (ex is not OperationCanceledException || !cancellationToken.IsCancellationRequested)
            {
                sender.RequestResend();
                logger.LogError(ex, "打卡卡片补报失败，下一分钟再试");
            }
        }

        try
        {
            using var scope = scopeFactory.CreateScope();
            await scope.ServiceProvider.GetRequiredService<IAttendanceReactService>().SendNotClockedInCardsAsync(cancellationToken);
        }
        catch (Exception ex) when (ex is not OperationCanceledException || !cancellationToken.IsCancellationRequested)
        {
            logger.LogError(ex, "未打卡检查失败，下一分钟再试");
        }
    }
}

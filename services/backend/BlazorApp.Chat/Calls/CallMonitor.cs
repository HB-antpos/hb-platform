namespace BlazorApp.Chat.Calls;

/// <summary>
/// 通话的三个后台循环：每秒处理响到时间、被移出群、打满 60 分钟；每五秒问 LiveKit 谁掉线了；每分钟核对在通话里的人还有没有权限。
/// </summary>
internal sealed class CallMonitor(CallService calls, TimeProvider timeProvider, ILogger<CallMonitor> logger) : BackgroundService
{
    private static readonly TimeSpan SweepInterval = TimeSpan.FromSeconds(1);
    private static readonly TimeSpan ReconcileInterval = TimeSpan.FromSeconds(5);
    private static readonly TimeSpan RefreshInterval = TimeSpan.FromMinutes(1);

    protected override Task ExecuteAsync(CancellationToken stoppingToken) =>
        // 总开关关着也要跑：关的那一刻还在打的电话要照常收尾。
        Task.WhenAll(
            LoopAsync("收尾", SweepInterval, calls.SweepAsync, stoppingToken),
            LoopAsync("查掉线", ReconcileInterval, calls.ReconcileAsync, stoppingToken),
            LoopAsync("核对权限", RefreshInterval, calls.RefreshParticipantsAsync, stoppingToken));

    private async Task LoopAsync(string what, TimeSpan interval, Func<CancellationToken, Task> step, CancellationToken stoppingToken)
    {
        try
        {
            using var timer = new PeriodicTimer(interval, timeProvider);
            while (await timer.WaitForNextTickAsync(stoppingToken))
            {
                try
                {
                    await step(stoppingToken);
                }
                catch (Exception ex) when (!stoppingToken.IsCancellationRequested)
                {
                    // 后台任务里的异常会让整个服务退出，所以全部接住，下一轮再试。
                    logger.LogError(ex, "通话后台任务「{What}」这一轮失败", what);
                }
            }
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
        {
            // 正常停机。
        }
    }
}

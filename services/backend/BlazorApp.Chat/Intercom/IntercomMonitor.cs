namespace BlazorApp.Chat.Intercom;

/// <summary>
/// 对讲的三个后台循环：每四分之一秒收回说满 30 秒或断线的话；每分钟把开着对讲的人重新查一遍在不在班；
/// 每十分钟让第二天还留在群里的临时成员退出。
/// </summary>
internal sealed class IntercomMonitor(IntercomService intercom, TimeProvider timeProvider, ILogger<IntercomMonitor> logger)
    : BackgroundService
{
    private static readonly TimeSpan SweepInterval = TimeSpan.FromMilliseconds(250);
    private static readonly TimeSpan RecheckInterval = TimeSpan.FromSeconds(60);
    private static readonly TimeSpan ExpireInterval = TimeSpan.FromMinutes(10);

    protected override Task ExecuteAsync(CancellationToken stoppingToken) =>
        Task.WhenAll(
            LoopAsync("收回说话", SweepInterval, now => intercom.SweepTalksAsync(now, stoppingToken), stoppingToken),
            LoopAsync("在班重查", RecheckInterval, now => intercom.RecheckAllAsync(now, stoppingToken), stoppingToken),
            LoopAsync("临时成员退群", ExpireInterval, now => intercom.ExpireShiftMembersAsync(now, stoppingToken), stoppingToken));

    private async Task LoopAsync(string what, TimeSpan interval, Func<DateTimeOffset, Task> step, CancellationToken stoppingToken)
    {
        try
        {
            using var timer = new PeriodicTimer(interval, timeProvider);
            while (await timer.WaitForNextTickAsync(stoppingToken))
            {
                try
                {
                    await step(timeProvider.GetUtcNow());
                }
                catch (Exception ex) when (!stoppingToken.IsCancellationRequested)
                {
                    // 后台任务里的异常会让整个服务退出，所以全部接住，下一轮再试。
                    logger.LogError(ex, "对讲后台任务「{What}」这一轮失败", what);
                }
            }
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
        {
            // 正常停机。
        }
    }
}

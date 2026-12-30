using BlazorApp.Chat.MainApi;

namespace BlazorApp.Chat.Directory;

/// <summary>
/// 启动时和之后每小时，把主后台的人员目录整份同步过来。失败就沿用上一份，5 分钟后再试。
/// 选人页打开时也会补一次（<see cref="RefreshIfStaleAsync"/>），后台刚授权的人不用等到下一个整点。
/// </summary>
public sealed class DirectorySyncService(
    IMainApiClient mainApi,
    DirectoryStore store,
    TimeProvider timeProvider,
    ILogger<DirectorySyncService> logger) : BackgroundService
{
    private static readonly TimeSpan Interval = TimeSpan.FromHours(1);
    private static readonly TimeSpan RetryInterval = TimeSpan.FromMinutes(5);

    /// <summary>选人页：上次成功同步超过这么久才再问主后台，连着打开几次只问一次。</summary>
    public static readonly TimeSpan OnDemandFreshFor = TimeSpan.FromSeconds(30);

    /// <summary>选人页最多为同步等这么久；主后台慢就先用现有名单，同步在后台接着做完。</summary>
    public static readonly TimeSpan OnDemandWait = TimeSpan.FromSeconds(5);

    private readonly Lock _onDemandGate = new();
    private Task? _onDemand;
    private long _lastSucceededTicks;

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        while (!stoppingToken.IsCancellationRequested)
        {
            var succeeded = await SyncAsync(stoppingToken);
            try
            {
                await Task.Delay(succeeded ? Interval : RetryInterval, timeProvider, stoppingToken);
            }
            catch (OperationCanceledException)
            {
                return;
            }
        }
    }

    /// <summary>
    /// 选人页打开时调用：名单超过 <see cref="OnDemandFreshFor"/> 没成功同步，就先同步再查。
    /// 同一时间只跑一次同步，别的请求等同一次；失败不记时间，下次打开再试。
    /// </summary>
    public async Task RefreshIfStaleAsync(CancellationToken cancellationToken)
    {
        Task running;
        lock (_onDemandGate)
        {
            if (_onDemand is not { IsCompleted: false })
            {
                if (timeProvider.GetUtcNow().UtcTicks - Interlocked.Read(ref _lastSucceededTicks) < OnDemandFreshFor.Ticks)
                {
                    return;
                }

                // 不跟着这次请求取消：选人页关掉了，同步也照样做完，下一个人打开时直接用。
                _onDemand = Task.Run(() => SyncAsync(CancellationToken.None), CancellationToken.None);
            }

            running = _onDemand;
        }

        try
        {
            await running.WaitAsync(OnDemandWait, timeProvider, cancellationToken);
        }
        catch (TimeoutException)
        {
            logger.LogWarning("主后台 {Seconds} 秒内没给人员目录，选人先用现有名单", OnDemandWait.TotalSeconds);
        }
    }

    public async Task<bool> SyncAsync(CancellationToken cancellationToken)
    {
        try
        {
            var directory = await mainApi.GetDirectoryAsync(cancellationToken);
            var now = timeProvider.GetUtcNow();
            await store.ReplaceAllAsync(directory, now, cancellationToken);
            // 整点同步和选人页补的同步都算：刚同步过，选人页就不再问主后台。
            Interlocked.Exchange(ref _lastSucceededTicks, now.UtcTicks);
            logger.LogInformation("人员目录已同步：{Users} 人，{Stores} 家店", directory.Users.Count, directory.Stores.Count);
            return true;
        }
        catch (Exception ex) when (!cancellationToken.IsCancellationRequested)
        {
            // 后台任务里的异常会让整个服务退出，所以全部接住：目录旧一点，聊天照常。
            logger.LogError(ex, "人员目录同步失败，沿用上一份");
            return false;
        }
        catch (OperationCanceledException)
        {
            return false;
        }
    }
}

using BlazorApp.Chat.MainApi;

namespace BlazorApp.Chat.Directory;

/// <summary>启动时和之后每小时，把主后台的人员目录整份同步过来。失败就沿用上一份，5 分钟后再试。</summary>
public sealed class DirectorySyncService(
    IMainApiClient mainApi,
    DirectoryStore store,
    TimeProvider timeProvider,
    ILogger<DirectorySyncService> logger) : BackgroundService
{
    private static readonly TimeSpan Interval = TimeSpan.FromHours(1);
    private static readonly TimeSpan RetryInterval = TimeSpan.FromMinutes(5);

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

    public async Task<bool> SyncAsync(CancellationToken cancellationToken)
    {
        try
        {
            var directory = await mainApi.GetDirectoryAsync(cancellationToken);
            await store.ReplaceAllAsync(directory, timeProvider.GetUtcNow(), cancellationToken);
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

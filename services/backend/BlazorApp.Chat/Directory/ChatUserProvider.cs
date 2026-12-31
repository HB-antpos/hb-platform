using System.Collections.Concurrent;
using BlazorApp.Chat.MainApi;

namespace BlazorApp.Chat.Directory;

/// <summary>取「这个账号现在能不能用群聊」。本地记录超过 5 分钟没更新，就先向主后台单独查一次。</summary>
public sealed class ChatUserProvider(
    DirectoryStore store,
    IMainApiClient mainApi,
    TimeProvider timeProvider,
    ILogger<ChatUserProvider> logger)
{
    public static readonly TimeSpan FreshFor = TimeSpan.FromMinutes(5);
    public static readonly TimeSpan RetryUnavailableAfter = TimeSpan.FromSeconds(30);

    private readonly ConcurrentDictionary<string, Lazy<Task>> _refreshing = new();
    private long _mainApiRetryAtTicks;

    /// <summary>返回 null 表示账号停用、不存在或没有「使用群聊」权限。</summary>
    /// <exception cref="ChatException">本地没有这个人，主后台又连不上（503）。</exception>
    public async Task<ChatUser?> GetActiveUserAsync(string userGuid, CancellationToken cancellationToken)
    {
        var user = await store.FindUserAsync(userGuid, cancellationToken);
        if (user == null || timeProvider.GetUtcNow() - user.SyncedAt >= FreshFor)
        {
            // 主后台刚失败过就先用旧的，不让每个请求都等一次超时。本地没有这个人时别无选择，只能问。
            if (user == null || timeProvider.GetUtcNow().UtcTicks >= Interlocked.Read(ref _mainApiRetryAtTicks))
            {
                var pending = _refreshing.GetOrAdd(userGuid, guid => new Lazy<Task>(() => RefreshAsync(guid)));
                await pending.Value.WaitAsync(cancellationToken);
                user = await store.FindUserAsync(userGuid, cancellationToken);
            }
        }

        return user is { IsEnabled: true, CanUse: true } ? user : null;
    }

    private async Task RefreshAsync(string userGuid)
    {
        try
        {
            var latest = await mainApi.GetUserAsync(userGuid, CancellationToken.None);
            await store.ReplaceUserAsync(userGuid, latest, timeProvider.GetUtcNow(), CancellationToken.None);
        }
        catch (MainApiUnavailableException ex)
        {
            Interlocked.Exchange(ref _mainApiRetryAtTicks, (timeProvider.GetUtcNow() + RetryUnavailableAfter).UtcTicks);
            logger.LogWarning("主后台暂时连不上，沿用本地的人员目录：{Reason}", ex.Message);
            if (await store.FindUserAsync(userGuid, CancellationToken.None) == null)
            {
                throw ChatException.AuthUnavailable();
            }
        }
        finally
        {
            _refreshing.TryRemove(userGuid, out _);
        }
    }
}

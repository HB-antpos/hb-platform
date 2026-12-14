using System.Collections.Concurrent;
using System.Threading.Channels;
using BlazorApp.Chat.Attachments;
using BlazorApp.Chat.MainApi;

namespace BlazorApp.Chat.Tests.Infrastructure;

internal sealed class ManualTimeProvider(DateTimeOffset start) : TimeProvider
{
    public DateTimeOffset Now { get; set; } = start;

    public override DateTimeOffset GetUtcNow() => Now;
}

/// <summary>假的主后台：默认连不上，测试自己决定每个令牌的结论。</summary>
internal sealed class FakeMainApi : IMainApiClient
{
    private int _calls;

    public Func<string, Task<MainApiTokenResult>> OnVerify { get; set; } = _ => throw new MainApiUnavailableException("测试：连不上");

    public Func<Task<MainApiDirectory>> OnDirectory { get; set; } = () => throw new MainApiUnavailableException("测试：连不上");

    public Func<string, Task<MainApiUser?>> OnUser { get; set; } = _ => throw new MainApiUnavailableException("测试：连不上");

    public int Calls => _calls;

    /// <summary>收到的推送。默认照单全收；测试可以换成抛异常。</summary>
    public Channel<MainApiPush> Pushes { get; } = Channel.CreateUnbounded<MainApiPush>();

    public Action<MainApiPush> OnPush { get; set; } = _ => { };

    public Task SendPushAsync(MainApiPush push, CancellationToken cancellationToken)
    {
        OnPush(push);
        Pushes.Writer.TryWrite(push);
        return Task.CompletedTask;
    }

    public Task<MainApiDirectory> GetDirectoryAsync(CancellationToken cancellationToken) => OnDirectory();

    public Task<MainApiUser?> GetUserAsync(string userGuid, CancellationToken cancellationToken) => OnUser(userGuid);

    public Task<MainApiTokenResult> VerifyTokenAsync(string accessToken, CancellationToken cancellationToken)
    {
        Interlocked.Increment(ref _calls);
        return OnVerify(accessToken);
    }

    public void Accept(string userGuid, DateTimeOffset expiresAt) =>
        OnVerify = _ => Task.FromResult(new MainApiTokenResult(true, userGuid, expiresAt, null));

    public void Reject() => OnVerify = _ => Task.FromResult(new MainApiTokenResult(false, null, null, "session-inactive"));

    public void GoDown() => OnVerify = _ => throw new MainApiUnavailableException("测试：连不上");
}

/// <summary>假的对象存储：记住「传上去」的文件大小。</summary>
internal sealed class FakeObjectStore : IChatObjectStore
{
    public ConcurrentDictionary<string, long> Files { get; } = new();

    public bool IsDown { get; set; }

    public bool IsConfigured { get; set; } = true;

    public string CreateUploadUrl(string objectKey, string contentType, TimeSpan validFor) => $"https://cos.test/{objectKey}?put";

    public string CreateDownloadUrl(string objectKey, TimeSpan validFor) => $"https://cos.test/{objectKey}?get";

    public Task<long?> GetSizeAsync(string objectKey, CancellationToken cancellationToken)
    {
        ThrowIfDown();
        return Task.FromResult(Files.TryGetValue(objectKey, out var size) ? size : (long?)null);
    }

    public Task DeleteAsync(string objectKey, CancellationToken cancellationToken)
    {
        ThrowIfDown();
        Files.TryRemove(objectKey, out _);
        return Task.CompletedTask;
    }

    private void ThrowIfDown()
    {
        if (IsDown)
        {
            throw new ObjectStoreException("测试：连不上");
        }
    }
}

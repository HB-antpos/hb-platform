using System.Collections.Concurrent;
using System.Threading.Channels;
using BlazorApp.Chat.Attachments;
using BlazorApp.Chat.Calls;
using BlazorApp.Chat.Intercom;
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

    /// <summary>谁在班。没写的人是「今天还没打卡」，有群聊和对讲权限。</summary>
    public ConcurrentDictionary<string, MainApiOnShift> Shifts { get; } = new(StringComparer.OrdinalIgnoreCase);

    /// <summary>在班查询连不上。</summary>
    public bool OnShiftDown { get; set; }

    public Task<IReadOnlyDictionary<string, MainApiOnShift>> QueryOnShiftAsync(
        IReadOnlyCollection<string> userGuids, CancellationToken cancellationToken) =>
        OnShiftDown
            ? throw new MainApiUnavailableException("测试：连不上")
            : Task.FromResult<IReadOnlyDictionary<string, MainApiOnShift>>(userGuids.ToDictionary(
                userGuid => userGuid,
                userGuid => Shifts.GetValueOrDefault(userGuid) ?? new MainApiOnShift(userGuid, true, true, false, null, null, "waitingClockIn"),
                StringComparer.OrdinalIgnoreCase));

    /// <summary>在这家店打了上班卡。</summary>
    public void ClockIn(string userGuid, string storeCode, string punchGuid = "punch-1") =>
        Shifts[userGuid] = new MainApiOnShift(userGuid, true, true, true, storeCode, punchGuid, null, DateTime.UtcNow);

    /// <summary>不在班了：clockedOut 下班、storeClosed 日结、waitingClockIn 到了第二天。</summary>
    public void OffShift(string userGuid, string reason = "clockedOut", bool enabled = true, bool permitted = true) =>
        Shifts[userGuid] = new MainApiOnShift(userGuid, enabled, permitted, false, null, null, reason);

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

/// <summary>假的叫醒推送：只记下发给了谁。</summary>
internal sealed class FakeIntercomWake : IIntercomWake
{
    public ConcurrentQueue<(IntercomPushTarget Target, IntercomTalkPush Talk)> Talks { get; } = new();

    public ConcurrentQueue<(IntercomPushTarget Target, string Reason)> Closed { get; } = new();

    public ConcurrentQueue<Guid> ClosedSessionIds { get; } = new();

    public void TalkStarted(IReadOnlyList<IntercomPushTarget> targets, IntercomTalkPush talk)
    {
        foreach (var target in targets)
        {
            Talks.Enqueue((target, talk));
        }
    }

    public void SessionClosed(IntercomPushTarget target, Guid sessionId, string reason)
    {
        Closed.Enqueue((target, reason));
        ClosedSessionIds.Enqueue(sessionId);
    }
}

/// <summary>假的 LiveKit：记住开了哪些房间、谁连着、请出过谁。</summary>
internal sealed class FakeCallMedia : ICallMedia
{
    public ConcurrentDictionary<Guid, int> Rooms { get; } = new();

    /// <summary>每个房间里现在连着谁。没写就是没人连着。</summary>
    public ConcurrentDictionary<Guid, string[]> Connected { get; } = new();

    public ConcurrentQueue<(Guid CallId, string UserGuid)> Removed { get; } = new();

    public bool IsDown { get; set; }

    public string Url => "wss://rtc.invalid";

    public string CreateJoinToken(Guid callId, string userGuid, string displayName) => $"join:{callId}:{userGuid}:{displayName}";

    public Task CreateRoomAsync(Guid callId, int maxParticipants, CancellationToken cancellationToken)
    {
        ThrowIfDown();
        Rooms[callId] = maxParticipants;
        return Task.CompletedTask;
    }

    public Task<IReadOnlyList<string>> GetConnectedAsync(Guid callId, CancellationToken cancellationToken)
    {
        ThrowIfDown();
        return Task.FromResult<IReadOnlyList<string>>(Connected.GetValueOrDefault(callId) ?? []);
    }

    public Task RemoveAsync(Guid callId, string userGuid, CancellationToken cancellationToken)
    {
        ThrowIfDown();
        Removed.Enqueue((callId, userGuid));
        return Task.CompletedTask;
    }

    public Task DeleteRoomAsync(Guid callId, CancellationToken cancellationToken)
    {
        ThrowIfDown();
        Rooms.TryRemove(callId, out _);
        return Task.CompletedTask;
    }

    private void ThrowIfDown()
    {
        if (IsDown)
        {
            throw new CallMediaException("测试：连不上");
        }
    }
}

/// <summary>假的来电推送：只记下发给了谁。</summary>
internal sealed class FakeCallWake : ICallWake
{
    public ConcurrentQueue<(CallPushTarget Target, CallPush Call)> Rings { get; } = new();

    public ConcurrentQueue<CallPushTarget> Tests { get; } = new();

    public void Ring(IReadOnlyList<CallPushTarget> targets, CallPush call)
    {
        foreach (var target in targets)
        {
            Rings.Enqueue((target, call));
        }
    }

    public void Test(CallPushTarget target) => Tests.Enqueue(target);
}

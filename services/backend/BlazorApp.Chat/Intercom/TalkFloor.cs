using System.Runtime.CompilerServices;
using BlazorApp.Chat.Messages;

namespace BlazorApp.Chat.Intercom;

/// <summary>一次说话。声音只在内存里，说完留十几秒给晚到的手机，然后丢掉；不落盘。</summary>
internal sealed class Talk(
    Guid id, string storeCode, Guid conversationId, Guid sessionId, string userGuid, string displayName,
    PersonDto? recipient, int audience, DateTimeOffset startedAt)
{
    private readonly List<byte[]> _chunks = [];
    private readonly HashSet<Guid> _listeners = [];
    private TaskCompletionSource _changed = new(TaskCreationOptions.RunContinuationsAsynchronously);

    public Guid Id { get; } = id;

    public string StoreCode { get; } = storeCode;

    public Guid ConversationId { get; } = conversationId;

    public Guid SessionId { get; } = sessionId;

    public string UserGuid { get; } = userGuid;

    public string DisplayName { get; } = displayName;

    /// <summary>点名只对谁说；对全店说时为空。</summary>
    public PersonDto? Recipient { get; } = recipient;

    /// <summary>开始说话时，有多少人该听到：对全店说是店里其他开着对讲的人数，点名时是 1。</summary>
    public int Audience { get; } = audience;

    public DateTimeOffset StartedAt { get; } = startedAt;

    public DateTimeOffset EndsAt { get; } = startedAt + TalkFloor.MaxDuration;

    public DateTimeOffset LastAudioAt { get; private set; } = startedAt;

    public DateTimeOffset? EndedAt { get; private set; }

    public string? EndReason { get; private set; }

    public long TotalBytes { get; private set; }

    public int ChunkCount => _chunks.Count;

    /// <summary>这个人能不能知道、能不能听这次说话。点名时只有说的人和被点名的人可以。</summary>
    public bool IsVisibleTo(string userGuid) =>
        Recipient == null || SameUser(userGuid, UserGuid) || SameUser(userGuid, Recipient.UserGuid);

    public int HeardCount => _listeners.Count;

    // 以下几个方法都要在 TalkFloor 的锁里调用。

    private static bool SameUser(string left, string right) => string.Equals(left, right, StringComparison.OrdinalIgnoreCase);

    public void Append(byte[] chunk, DateTimeOffset now)
    {
        _chunks.Add(chunk);
        TotalBytes += chunk.Length;
        LastAudioAt = now;
        Wake();
    }

    public void End(string reason, DateTimeOffset now)
    {
        EndedAt = now;
        EndReason = reason;
        Wake();
    }

    public (IReadOnlyList<byte[]> Chunks, bool Ended, Task Changed) ReadFrom(int index, Guid listenerSessionId)
    {
        _listeners.Add(listenerSessionId);
        return (index < _chunks.Count ? _chunks.GetRange(index, _chunks.Count - index) : [], EndedAt != null, _changed.Task);
    }

    private void Wake()
    {
        var waiting = _changed;
        _changed = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        waiting.TrySetResult();
    }
}

internal enum AppendResult
{
    Accepted,

    /// <summary>这一段已经收过了（网络重试），不再追加。</summary>
    Duplicate,

    /// <summary>不是这个人在说，或者已经说完、被收回。手机应该停止录音。</summary>
    NotSpeaking,

    /// <summary>中间缺了一段。手机按返回的序号重发。</summary>
    OutOfOrder,
}

/// <summary>
/// 抢话和声音转发。一家店同时只有一个人说，先到先得，由这里判定，不看手机的时间。
/// 说话的人把压缩好的声音一小段一小段传上来，听的人从头按顺序取：被推送叫醒、晚了一两秒才连上的手机也不会丢开头。
/// 服务是单实例，放内存就够；重启时正在说的那句会断。
/// </summary>
internal sealed class TalkFloor
{
    /// <summary>一次最多说这么久，到点由服务端收回。</summary>
    public static readonly TimeSpan MaxDuration = TimeSpan.FromSeconds(30);

    /// <summary>这么久没传来声音，就当说话的人断线了，让出来。</summary>
    public static readonly TimeSpan SilenceLimit = TimeSpan.FromSeconds(3);

    /// <summary>说完以后声音再留这么久，给晚到的手机取完。</summary>
    public static readonly TimeSpan KeepAfterEnd = TimeSpan.FromSeconds(15);

    /// <summary>有人点名对我说完以后这么久之内，锁屏上按「对话」只回给他，之后恢复对全店说。</summary>
    public static readonly TimeSpan ReplyWindow = TimeSpan.FromSeconds(30);

    /// <summary>一小段的上限。正常每段几百毫秒、一两 KB。</summary>
    public const int MaxChunkBytes = 32 * 1024;

    /// <summary>一次说话的上限。30 秒的语音约 100 KB，远远用不到；设小一点是不让人拿它占内存。</summary>
    public const long MaxTalkBytes = 512 * 1024;

    private readonly object _gate = new();
    private readonly Dictionary<Guid, Talk> _talks = [];
    private readonly Dictionary<string, Talk> _speaking = new(StringComparer.Ordinal);

    // 「店 + 被点名的人」最近一次被谁点名、什么时候说完。说话本身十几秒就丢了，这里要单独记。
    private readonly Dictionary<(string StoreCode, string UserGuid), (string SpeakerGuid, DateTimeOffset EndedAt)> _replies = [];

    /// <summary>
    /// 没人在说就开始新的一次（<c>IsNew</c>）。有人在说时返回正在说的那一次：<c>Mine</c> 为 false 表示被别人占着；
    /// 为 true 表示是这台手机自己重发了「开始」（没收到上一次的回复），还是原来那一次。
    /// 同一台手机换了说话对象不算重发：沿用原来那一次的话，点名的话会被原来的人听到。
    /// </summary>
    public (Talk Talk, bool Mine, bool IsNew) TryStart(
        string storeCode, Guid conversationId, Guid sessionId, string userGuid, string displayName,
        PersonDto? recipient, int audience, DateTimeOffset now)
    {
        lock (_gate)
        {
            if (_speaking.TryGetValue(storeCode, out var current))
            {
                return (current, current.SessionId == sessionId && current.Recipient?.UserGuid == recipient?.UserGuid, false);
            }

            var talk = new Talk(Guid.NewGuid(), storeCode, conversationId, sessionId, userGuid, displayName, recipient, audience, now);
            _talks[talk.Id] = talk;
            _speaking[storeCode] = talk;
            return (talk, true, true);
        }
    }

    /// <param name="seq">这是第几段，从 0 开始。</param>
    /// <returns>
    /// <c>Expected</c> 是服务端等着收的下一段序号。<c>Ended</c> 不为空表示这一段把说话撑过了上限、被当场收回，
    /// 调用方要像别的结束一样记录并通知。
    /// </returns>
    public (AppendResult Result, int Expected, Talk? Ended) Append(
        Guid talkId, Guid sessionId, int seq, byte[] chunk, DateTimeOffset now)
    {
        lock (_gate)
        {
            if (!_talks.TryGetValue(talkId, out var talk) || talk.SessionId != sessionId || talk.EndedAt != null)
            {
                return (AppendResult.NotSpeaking, 0, null);
            }

            if (seq < talk.ChunkCount)
            {
                return (AppendResult.Duplicate, talk.ChunkCount, null);
            }

            if (seq > talk.ChunkCount)
            {
                return (AppendResult.OutOfOrder, talk.ChunkCount, null);
            }

            if (talk.TotalBytes + chunk.Length > MaxTalkBytes)
            {
                return (AppendResult.NotSpeaking, 0, End(talk, IntercomEndReasons.TalkTimeLimit, now));
            }

            talk.Append(chunk, now);
            return (AppendResult.Accepted, talk.ChunkCount, null);
        }
    }

    /// <summary>说话的人松手。返回刚结束的那一次；不是他在说，或者早就结束了，返回 null。</summary>
    public Talk? Stop(Guid talkId, Guid sessionId, DateTimeOffset now)
    {
        lock (_gate)
        {
            return _talks.TryGetValue(talkId, out var talk) && talk.SessionId == sessionId && talk.EndedAt == null
                ? End(talk, IntercomEndReasons.TalkReleased, now)
                : null;
        }
    }

    /// <summary>这台手机的对讲被关了：他正在说的话立刻收回。</summary>
    public Talk? StopSession(Guid sessionId, DateTimeOffset now)
    {
        lock (_gate)
        {
            var talk = _speaking.Values.FirstOrDefault(talk => talk.SessionId == sessionId);
            return talk == null ? null : End(talk, IntercomEndReasons.TalkSessionClosed, now);
        }
    }

    /// <summary>收回说满 30 秒的和断线的，丢掉放够久的。返回这次被收回的，和这次丢掉的。</summary>
    public (IReadOnlyList<Talk> Ended, IReadOnlyList<Talk> Dropped) Sweep(DateTimeOffset now)
    {
        lock (_gate)
        {
            var ended = new List<Talk>();
            foreach (var talk in _speaking.Values.ToList())
            {
                if (now >= talk.EndsAt)
                {
                    ended.Add(End(talk, IntercomEndReasons.TalkTimeLimit, now));
                }
                else if (now - talk.LastAudioAt >= SilenceLimit)
                {
                    ended.Add(End(talk, IntercomEndReasons.TalkSpeakerLost, now));
                }
            }

            var dropped = _talks.Values.Where(talk => talk.EndedAt is { } endedAt && now - endedAt >= KeepAfterEnd).ToList();
            foreach (var talk in dropped)
            {
                _talks.Remove(talk.Id);
            }

            foreach (var (key, _) in _replies.Where(reply => now - reply.Value.EndedAt >= ReplyWindow).ToList())
            {
                _replies.Remove(key);
            }

            return (ended, dropped);
        }
    }

    public Talk? Speaking(string storeCode)
    {
        lock (_gate)
        {
            return _speaking.GetValueOrDefault(storeCode);
        }
    }

    /// <summary>没选人就按了「对话」时该回给谁：30 秒内点名对他说过话的人。没有就是 null，对全店说。</summary>
    public string? ReplyTo(string storeCode, string userGuid, DateTimeOffset now)
    {
        lock (_gate)
        {
            return _replies.TryGetValue((storeCode, userGuid.ToLowerInvariant()), out var reply) && now - reply.EndedAt < ReplyWindow
                ? reply.SpeakerGuid
                : null;
        }
    }

    public Talk? Find(Guid talkId)
    {
        lock (_gate)
        {
            return _talks.GetValueOrDefault(talkId);
        }
    }

    /// <summary>从第 <paramref name="fromSeq"/> 段起按顺序给出声音，说完并且取完以后结束。</summary>
    public async IAsyncEnumerable<byte[]> ReadAsync(
        Talk talk, int fromSeq, Guid listenerSessionId, [EnumeratorCancellation] CancellationToken cancellationToken)
    {
        var next = Math.Max(fromSeq, 0);
        while (true)
        {
            IReadOnlyList<byte[]> chunks;
            bool ended;
            Task changed;
            lock (_gate)
            {
                (chunks, ended, changed) = talk.ReadFrom(next, listenerSessionId);
            }

            foreach (var chunk in chunks)
            {
                yield return chunk;
            }

            next += chunks.Count;
            if (ended)
            {
                yield break;
            }

            await changed.WaitAsync(cancellationToken);
        }
    }

    /// <summary>
    /// 取一次：第 <paramref name="fromSeq"/> 段起现有的声音；一段都没有时最多等 <paramref name="wait"/>。
    /// 给中间有代理会攒着响应的线路用：每次都是一个完整的普通响应。
    /// </summary>
    public async Task<(IReadOnlyList<byte[]> Chunks, bool Ended)> ReadOnceAsync(
        Talk talk, int fromSeq, Guid listenerSessionId, TimeSpan wait, CancellationToken cancellationToken)
    {
        var next = Math.Max(fromSeq, 0);
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(wait);
        while (true)
        {
            IReadOnlyList<byte[]> chunks;
            bool ended;
            Task changed;
            lock (_gate)
            {
                (chunks, ended, changed) = talk.ReadFrom(next, listenerSessionId);
            }

            if (chunks.Count > 0 || ended)
            {
                return (chunks, ended);
            }

            try
            {
                await changed.WaitAsync(timeout.Token);
            }
            catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
            {
                // 等够了还是没有新的声音：回一个空的，手机接着来取。
                return ([], false);
            }
        }
    }

    private Talk End(Talk talk, string reason, DateTimeOffset now)
    {
        talk.End(reason, now);
        _speaking.Remove(talk.StoreCode);
        if (talk.Recipient != null)
        {
            _replies[(talk.StoreCode, talk.Recipient.UserGuid.ToLowerInvariant())] = (talk.UserGuid, now);
        }

        return talk;
    }
}

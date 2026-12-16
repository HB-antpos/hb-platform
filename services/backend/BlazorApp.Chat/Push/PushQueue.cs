using System.Threading.Channels;

namespace BlazorApp.Chat.Push;

/// <summary>要推送的一件事。只记位置，内容和收件人到真正推的时候再查：排队期间撤回的消息就不会推出去。</summary>
/// <param name="Seq">消息的序号；群公告用它那条系统消息的序号。</param>
/// <param name="ActorGuid">发消息或改公告的人，不推给他自己。</param>
internal sealed record PushJob(Guid ConversationId, long Seq, string ActorGuid, bool IsNotice, DateTimeOffset CreatedAt)
{
    /// <summary>不跟着某条消息走的推送（排班发布、班被改了）。有它时 <see cref="Seq"/> 没有意义。</summary>
    public CustomPush? Custom { get; init; }

    /// <summary>已经推过的人。分几批推、中间某批失败要重试时，不重复推给前面的人。</summary>
    public HashSet<string> Pushed { get; } = new(StringComparer.Ordinal);
}

/// <summary>正文现成、收件人指定的推送。</summary>
/// <param name="OnlyUsers">只推给这几个人（还得在群里）；空 = 群里所有人。</param>
/// <param name="IgnoreMuted">开了免打扰的人也推。</param>
/// <param name="Key">去重用：同一件事重复排队，主后台只发一次。</param>
/// <param name="Title">空 = 用群名。</param>
/// <param name="Data">除群编号以外，点开推送时 App 还要知道的。</param>
internal sealed record CustomPush(
    string Body, IReadOnlyList<string>? OnlyUsers, bool IgnoreMuted, string Key, string? Title = null,
    IReadOnlyDictionary<string, string>? Data = null);

/// <summary>发消息的请求只负责排队，不等推送。放内存：重启时丢掉没推的，消息本身不丢。</summary>
public sealed class PushQueue(TimeProvider timeProvider)
{
    // 主后台长时间连不上时不能把内存撑满；丢最旧的，它们反正也快过时了。
    private readonly Channel<PushJob> _jobs = Channel.CreateBounded<PushJob>(
        new BoundedChannelOptions(5_000) { FullMode = BoundedChannelFullMode.DropOldest, SingleReader = true });

    internal ChannelReader<PushJob> Reader => _jobs.Reader;

    public void Enqueue(Guid conversationId, long seq, string actorGuid, bool isNotice = false) =>
        _jobs.Writer.TryWrite(new PushJob(conversationId, seq, actorGuid, isNotice, timeProvider.GetUtcNow()));

    /// <summary>排队一条正文现成的推送。不推给 <paramref name="actorGuid"/> 自己。</summary>
    internal void EnqueueCustom(
        Guid conversationId, string actorGuid, string body, IReadOnlyList<string>? onlyUsers, bool ignoreMuted, string key,
        string? title = null, IReadOnlyDictionary<string, string>? data = null) =>
        _jobs.Writer.TryWrite(new PushJob(conversationId, 0, actorGuid, false, timeProvider.GetUtcNow())
        {
            Custom = new CustomPush(body, onlyUsers, ignoreMuted, key, title, data),
        });
}

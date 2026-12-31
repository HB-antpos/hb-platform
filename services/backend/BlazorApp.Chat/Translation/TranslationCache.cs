using Microsoft.Extensions.Caching.Memory;

namespace BlazorApp.Chat.Translation;

/// <summary>
/// 已经翻过的消息和群公告，只放在内存里，最多留 24 小时，重启就没有。不进数据库：内容没有多存一份。
/// 消息撤回时马上清掉；那一刻正在翻的，翻完也不给、不留。
/// </summary>
public sealed class TranslationCache(TimeProvider timeProvider) : IDisposable
{
    public static readonly TimeSpan KeepFor = TimeSpan.FromHours(24);

    /// <summary>群公告没有消息序号，用 0 占位（消息从 1 开始）。</summary>
    public const long NoticeSeq = 0;

    // 总共最多留一千万字，约 20 MB。
    private readonly MemoryCache _cache = new(new MemoryCacheOptions { SizeLimit = 10_000_000 });
    private readonly Lock _gate = new();
    private readonly HashSet<Ticket> _working = [];

    /// <summary>
    /// 开始翻一条。必须在去数据库取原文**之前**调：先取原文再登记的话，中间那一小会儿撤回的就漏掉了。
    /// </summary>
    public Ticket Begin(Guid conversationId, long seq)
    {
        var ticket = new Ticket(this, conversationId, seq);
        lock (_gate)
        {
            _working.Add(ticket);
        }

        return ticket;
    }

    /// <summary>消息撤回了：两个方向的译文都清掉。</summary>
    public void Forget(Guid conversationId, long seq)
    {
        lock (_gate)
        {
            _cache.Remove(new Key(conversationId, seq, TranslationTargets.Chinese));
            _cache.Remove(new Key(conversationId, seq, TranslationTargets.English));
            foreach (var ticket in _working.Where(ticket => ticket.ConversationId == conversationId && ticket.Seq == seq))
            {
                ticket.IsForgotten = true;
            }
        }
    }

    public void Dispose() => _cache.Dispose();

    /// <param name="Version">群公告的修改时间：公告改过，以前的译文就不算数。消息不会变，是空的。</param>
    private sealed record Entry(string Text, DateTimeOffset? Version, DateTimeOffset ExpiresAt);

    private readonly record struct Key(Guid ConversationId, long Seq, string Target);

    /// <summary>正在翻的一条。用完要释放。</summary>
    public sealed class Ticket : IDisposable
    {
        private readonly TranslationCache _owner;

        internal Ticket(TranslationCache owner, Guid conversationId, long seq)
        {
            _owner = owner;
            ConversationId = conversationId;
            Seq = seq;
        }

        internal Guid ConversationId { get; }

        internal long Seq { get; }

        internal bool IsForgotten { get; set; }

        public string? Find(string target, DateTimeOffset? version = null) =>
            _owner._cache.TryGetValue(new Key(ConversationId, Seq, target), out Entry? entry)
            && entry!.Version == version && _owner.Now < entry.ExpiresAt
                ? entry.Text
                : null;

        /// <summary>留下译文。翻的这段时间里消息被撤回了就不留，返回 false。</summary>
        public bool TryKeep(string target, string text, DateTimeOffset? version = null)
        {
            lock (_owner._gate)
            {
                if (IsForgotten)
                {
                    return false;
                }

                _owner._cache.Set(
                    new Key(ConversationId, Seq, target),
                    new Entry(text, version, _owner.Now + KeepFor),
                    new MemoryCacheEntryOptions { Size = text.Length + 100, AbsoluteExpirationRelativeToNow = KeepFor });
                return true;
            }
        }

        public void Dispose()
        {
            lock (_owner._gate)
            {
                _owner._working.Remove(this);
            }
        }
    }

    private DateTimeOffset Now => timeProvider.GetUtcNow();
}

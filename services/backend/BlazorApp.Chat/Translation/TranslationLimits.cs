using System.Threading.RateLimiting;

namespace BlazorApp.Chat.Translation;

/// <summary>
/// 翻译按用量收费，所以要封顶。服务是单实例，计数放内存就够；重启会清零，
/// 真正兜底的是 Claude 后台给这个密钥设的每月上限。
/// </summary>
internal sealed class TranslationLimits(int dailyTotal, TimeProvider timeProvider) : IDisposable
{
    public const int DraftsPerMinute = 30;
    public const int ViewsPerMinute = 20;
    public const int DailyPerUser = 300;

    private readonly PartitionedRateLimiter<string> _drafts = PerMinute(DraftsPerMinute);
    private readonly PartitionedRateLimiter<string> _views = PerMinute(ViewsPerMinute);
    private readonly Lock _gate = new();
    private readonly Dictionary<string, int> _usedByUser = new(StringComparer.Ordinal);
    private DateOnly _day;
    private int _used;

    /// <summary>这一分钟还能不能翻正在写的字。</summary>
    public bool TryDraft(string userGuid) => TryTake(_drafts, userGuid);

    /// <summary>这一分钟还能不能翻别人写的。</summary>
    public bool TryView(string userGuid) => TryTake(_views, userGuid);

    /// <summary>今天还有没有次数。真的要去问 Claude 之前调；从内存里拿到现成译文的不算。</summary>
    public bool TryDaily(string userGuid)
    {
        lock (_gate)
        {
            // 按澳洲东部标准时间换天，不跟夏令时：差一小时不影响什么。
            var today = DateOnly.FromDateTime(timeProvider.GetUtcNow().UtcDateTime.AddHours(10));
            if (today != _day)
            {
                (_day, _used) = (today, 0);
                _usedByUser.Clear();
            }

            var mine = _usedByUser.GetValueOrDefault(userGuid);
            if (_used >= dailyTotal || mine >= DailyPerUser)
            {
                return false;
            }

            _used++;
            _usedByUser[userGuid] = mine + 1;
            return true;
        }
    }

    public void Dispose()
    {
        _drafts.Dispose();
        _views.Dispose();
    }

    private static bool TryTake(PartitionedRateLimiter<string> limiter, string userGuid)
    {
        using var lease = limiter.AttemptAcquire(userGuid);
        return lease.IsAcquired;
    }

    private static PartitionedRateLimiter<string> PerMinute(int permits) =>
        PartitionedRateLimiter.Create<string, string>(userGuid =>
            RateLimitPartition.GetSlidingWindowLimiter(userGuid, _ => new SlidingWindowRateLimiterOptions
            {
                PermitLimit = permits,
                Window = TimeSpan.FromMinutes(1),
                SegmentsPerWindow = 6,
            }));
}

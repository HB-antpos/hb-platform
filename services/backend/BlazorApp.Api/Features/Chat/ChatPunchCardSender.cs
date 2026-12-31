using System.Net.Http.Json;
using System.Text.Json.Serialization;
using System.Threading.Channels;
using BlazorApp.Api.Interfaces.React;
using Microsoft.Extensions.Options;

namespace BlazorApp.Api.Features.Chat;

/// <summary>门店群里的一张打卡卡片。时间都是门店当地的「HH:mm」，看的人在哪个时区都显示一样。</summary>
/// <param name="Key">同一件事只发一张，群聊服务靠它去重，所以重发是安全的。</param>
/// <param name="Event">见 <see cref="ChatPunchCardEvents"/>。</param>
/// <param name="Tone">时间块的颜色，见 <see cref="ChatPunchCardTones"/>；未打卡和用餐的颜色是固定的，为空。</param>
/// <param name="Time">打卡时间，或用餐开始时间；未打卡时为空。</param>
/// <param name="EndTime">用餐结束时间。</param>
/// <param name="RosterStart">排班开始；没排班和用餐时为空。</param>
/// <param name="RosterEnd">排班结束。</param>
/// <param name="WorkDate">门店当地哪一天。只在主后台里用，发送前按它去读当天的打卡，不发出去。</param>
/// <param name="Day">这个人当天的全部打卡，发送前才填。App 靠它把一天合成一张；没有时照旧一次打卡一张。</param>
/// <param name="IsDayUpdate">不是新卡片：排班改了，群里已有的那张就地换成新的 <paramref name="Day"/>。见 <see cref="ForDayUpdate"/>。</param>
public sealed record ChatPunchCard(
    string Key,
    string StoreCode,
    string UserGuid,
    string Name,
    string Event,
    string? Tone = null,
    string? Time = null,
    string? EndTime = null,
    string? RosterStart = null,
    string? RosterEnd = null,
    [property: JsonIgnore] DateTime WorkDate = default,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] ChatPunchDay? Day = null,
    [property: JsonIgnore] bool IsDayUpdate = false
)
{
    /// <summary>
    /// 和卡片排同一个队：改排班前后刚好有人打卡时，后处理的那个读到的一定是最新的排班，不会被旧内容盖回去。
    /// 群聊服务只用分店和当天内容，姓名这些留空；编号只写在日志里。
    /// </summary>
    public static ChatPunchCard ForDayUpdate(string storeCode, string userGuid, DateTime workDate) =>
        new($"day-update:{userGuid}:{workDate:yyyy-MM-dd}", storeCode, userGuid, string.Empty, string.Empty, WorkDate: workDate.Date, IsDayUpdate: true);
}

public static class ChatPunchCardEvents
{
    public const string ClockIn = "clock_in";
    public const string ClockOut = "clock_out";
    public const string NotClockedIn = "not_clocked_in";
    public const string MealStarted = "meal_started";
    public const string MealEnded = "meal_ended";
}

public static class ChatPunchCardTones
{
    /// <summary>绿：早到、准时、晚走。</summary>
    public const string OnTime = "on_time";

    /// <summary>橘：超过迟到宽限，还没到严重迟到。</summary>
    public const string Late = "late";

    /// <summary>红：严重迟到。</summary>
    public const string VeryLate = "very_late";

    /// <summary>灰：没排班、没到点就打下班卡、离店后回来。</summary>
    public const string Neutral = "neutral";

    /// <summary>
    /// 只在 <see cref="ChatPunchDay"/> 里用：没到点就下班。排班结束前可能还会回来，App 先显示灰色，结束了还没回来才变橘色。
    /// </summary>
    public const string Early = "early";
}

public interface IChatPunchCardSender
{
    /// <summary>群聊服务配好了并且开关打开。关着时调用方可以省掉查姓名、查排班。</summary>
    bool IsEnabled { get; }

    /// <summary>只放进内存队列，立即返回，永远不抛异常、不影响打卡。必须在事务提交之后调用。</summary>
    void Send(ChatPunchCard card);

    /// <summary>
    /// 该不该把最近的打卡重新报一遍：进程刚启动（重启时没发完的丢了），或者有卡片试完几次还是没发出去。
    /// 看过就清掉；前面的还没发完时先不报，免得越积越多。
    /// </summary>
    bool TakeResendRequest();

    /// <summary>补报没做成，下一轮再来。</summary>
    void RequestResend();
}

/// <summary>
/// 把打卡卡片发给群聊服务。和「打卡有变化」通知分开排队：那个丢了有每分钟的重查兜底，不用重试；
/// 卡片丢了，合并后的那张会一直缺一截，所以发不出去会再试两次，还不行就等下一分钟补报；等待期间不能拖住那边的对讲开关。
/// </summary>
internal sealed class ChatPunchCardSender(
    IServiceScopeFactory scopeFactory,
    IHttpClientFactory httpClientFactory,
    IOptionsMonitor<ChatServiceOptions> options,
    ILogger<ChatPunchCardSender> logger
) : BackgroundService, IChatPunchCardSender
{
    private const int QueueCapacity = 1000;

    // 群聊服务长时间不通时丢最旧的，不让队列无限增长。
    private readonly Channel<ChatPunchCard> _queue = Channel.CreateBounded<ChatPunchCard>(
        new BoundedChannelOptions(QueueCapacity) { FullMode = BoundedChannelFullMode.DropOldest, SingleReader = true }
    );

    /// <summary>1 表示要补报。启动时就是 1。</summary>
    private int _resendRequested = 1;

    /// <summary>每次重试之前等多久。测试里改成不等。</summary>
    internal TimeSpan[] RetryDelays { get; init; } = [TimeSpan.FromSeconds(2), TimeSpan.FromSeconds(10)];

    public bool IsEnabled => options.CurrentValue is { IsConfigured: true, PunchCardsEnabled: true };

    public void Send(ChatPunchCard card)
    {
        if (IsEnabled)
        {
            _queue.Writer.TryWrite(card);
        }
    }

    public bool TakeResendRequest() => _queue.Reader.Count == 0 && Interlocked.Exchange(ref _resendRequested, 0) == 1;

    public void RequestResend() => Interlocked.Exchange(ref _resendRequested, 1);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        try
        {
            // 一张一张按顺序发，群里的先后和打卡的先后一致。
            await foreach (var card in _queue.Reader.ReadAllAsync(stoppingToken))
            {
                await DeliverAsync(card, stoppingToken);
            }
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
        {
            // 进程正在退出：没发完的由下次启动后补报。
        }
    }

    internal async Task DeliverAsync(ChatPunchCard card, CancellationToken cancellationToken)
    {
        for (var attempt = 0; ; attempt++)
        {
            var isLastAttempt = attempt >= RetryDelays.Length;
            var (ready, failure) = await TryAttachDayAsync(card, cancellationToken);
            if (failure == null && ready == null)
            {
                return;
            }

            // 当天的打卡一直读不出来：最后一次照旧发单独的一张，总比什么都没有好。只是换内容的，没有内容就没什么可发。
            if (failure == null || (isLastAttempt && !card.IsDayUpdate))
            {
                failure = await TrySendAsync(ready ?? card, cancellationToken);
            }
            if (failure == null)
            {
                return;
            }

            if (!failure.CanRetry || isLastAttempt)
            {
                if (failure.CanRetry)
                {
                    RequestResend();
                }
                logger.LogWarning(
                    "打卡卡片没发到群聊服务: Key={Key}, Store={StoreCode}, Error={Error}", card.Key, card.StoreCode, failure.Reason);
                return;
            }

            await Task.Delay(RetryDelays[attempt], cancellationToken);
        }
    }

    /// <summary>每次发之前都重新读，等重试的十几秒里可能又打了卡。两个都为空表示这张不用发了。</summary>
    private async Task<(ChatPunchCard? Ready, Failure? Failure)> TryAttachDayAsync(ChatPunchCard card, CancellationToken cancellationToken)
    {
        try
        {
            await using var scope = scopeFactory.CreateAsyncScope();
            return (await scope.ServiceProvider.GetRequiredService<IAttendanceReactService>().AttachPunchDayAsync(card, cancellationToken), null);
        }
        catch (Exception ex) when (ex is not OperationCanceledException || !cancellationToken.IsCancellationRequested)
        {
            logger.LogWarning(ex, "当天的打卡没读出来: Key={Key}, Store={StoreCode}", card.Key, card.StoreCode);
            return (null, new Failure(ex.GetType().Name, CanRetry: true));
        }
    }

    private async Task<Failure?> TrySendAsync(ChatPunchCard card, CancellationToken cancellationToken)
    {
        var current = options.CurrentValue;
        if (!current.IsConfigured)
        {
            return null;
        }

        try
        {
            using var request = new HttpRequestMessage(
                HttpMethod.Post, $"{current.BaseUrl!.Trim().TrimEnd('/')}/internal/{(card.IsDayUpdate ? "punch-day" : "punch-card")}")
            {
                Content = JsonContent.Create(card),
            };
            request.Headers.TryAddWithoutValidation(ChatPunchChangeNotifier.InternalKeyHeader, current.InternalKey!.Trim());
            using var response = await httpClientFactory.CreateClient(ChatPunchChangeNotifier.HttpClientName)
                .SendAsync(request, cancellationToken);
            // 4xx 是密钥或内容不对，重试也一样。
            return response.IsSuccessStatusCode ? null : new Failure(((int)response.StatusCode).ToString(), (int)response.StatusCode >= 500);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex)
        {
            // 只记异常类型：异常内容会带内网地址。
            return new Failure(ex.GetType().Name, CanRetry: true);
        }
    }

    private sealed record Failure(string Reason, bool CanRetry);
}

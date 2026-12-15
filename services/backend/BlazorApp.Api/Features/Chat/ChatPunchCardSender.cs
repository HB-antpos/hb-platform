using System.Net.Http.Json;
using System.Threading.Channels;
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
    string? RosterEnd = null
);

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
}

public interface IChatPunchCardSender
{
    /// <summary>群聊服务配好了并且开关打开。关着时调用方可以省掉查姓名、查排班。</summary>
    bool IsEnabled { get; }

    /// <summary>只放进内存队列，立即返回，永远不抛异常、不影响打卡。必须在事务提交之后调用。</summary>
    void Send(ChatPunchCard card);
}

/// <summary>
/// 把打卡卡片发给群聊服务。和「打卡有变化」通知分开排队：那个丢了有每分钟的重查兜底，不用重试；
/// 卡片丢了就真的没有了，所以发不出去会再试两次，等待期间不能拖住那边的对讲开关。
/// </summary>
internal sealed class ChatPunchCardSender(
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
            // 进程正在退出：没发完的卡片不补，考勤记录本身不受影响。
        }
    }

    internal async Task DeliverAsync(ChatPunchCard card, CancellationToken cancellationToken)
    {
        for (var attempt = 0; ; attempt++)
        {
            var failure = await TrySendAsync(card, cancellationToken);
            if (failure == null)
            {
                return;
            }

            if (!failure.CanRetry || attempt >= RetryDelays.Length)
            {
                logger.LogWarning(
                    "打卡卡片没发到群聊服务: Key={Key}, Store={StoreCode}, Error={Error}", card.Key, card.StoreCode, failure.Reason);
                return;
            }

            await Task.Delay(RetryDelays[attempt], cancellationToken);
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
                HttpMethod.Post, $"{current.BaseUrl!.Trim().TrimEnd('/')}/internal/punch-card")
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

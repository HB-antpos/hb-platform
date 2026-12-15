using System.Collections.Concurrent;
using System.Net.Http.Json;
using BlazorApp.Api.Interfaces.React;
using Microsoft.Extensions.Options;

namespace BlazorApp.Api.Features.Chat;

/// <summary>一个班。日期「yyyy-MM-dd」、时间「HH:mm」都是门店当地的。</summary>
public sealed record ChatRosterShift(string UserGuid, string DisplayName, string Date, string Start, string End);

public sealed record ChatRosterActor(string UserGuid, string DisplayName);

/// <summary>一家店一周已发布的排班，发给群聊服务，显示在门店群顶上那一行。每次都是这一周现在的全部内容。</summary>
/// <param name="WeekStart">这一周的周一。</param>
/// <param name="UtcOffsetMinutes">门店当地时间比 UTC 快多少分钟；群聊服务靠它算「今天」和「本周」。</param>
/// <param name="Published">这一周有已发布的班（算在请假过滤之前：整周同事都请假也不能说成「没发布」）。</param>
/// <param name="Actor">刚改了排班的人；定时对账发的没有。有人改的，群里才出提示、才推送。</param>
public sealed record ChatRosterWeek(
    string StoreCode,
    string WeekStart,
    int UtcOffsetMinutes,
    bool Published,
    IReadOnlyList<ChatRosterShift> Shifts,
    ChatRosterActor? Actor = null
);

public interface IChatRosterPinSender
{
    /// <summary>群聊服务配好了、开关打开，并且这家店在名单里（名单留空 = 所有分店）。关着时调用方可以省掉查库。</summary>
    bool IsEnabledFor(string? storeCode);

    /// <summary>
    /// 这家店这一周的已发布排班可能变了。只记一笔，立即返回，永远不抛异常、不影响排班。必须在事务提交之后调用。
    /// </summary>
    void NotifyChanged(string storeCode, DateTime weekStart, ChatRosterActor? actor);
}

/// <summary>
/// 把已发布的排班同步到群聊门店群顶上那一行。
/// 店长在网页上是一格一格保存的，连着改十几格会触发十几次，所以等一分钟没有新改动再发，发的是整周内容而不是「改了哪一格」；
/// 另外每 30 分钟把各店本周、下周全部重发一遍对账：请假被批准、周一换周、发送失败、进程重启丢了队列，都靠它补上。
/// 群聊服务超过 3 小时没收到对账就不再显示，所以这里停了（开关关了、进程挂了）不会留下一条过期的排班。
/// </summary>
internal sealed class ChatRosterPinSender(
    IServiceScopeFactory scopeFactory,
    IHttpClientFactory httpClientFactory,
    IOptionsMonitor<ChatServiceOptions> options,
    TimeProvider timeProvider,
    ILogger<ChatRosterPinSender> logger
) : BackgroundService, IChatRosterPinSender
{
    private static readonly TimeSpan Tick = TimeSpan.FromSeconds(5);

    // 启动后先等一会儿再做第一轮对账，避开启动迁移检查与缓存预热的高峰。
    private static readonly TimeSpan FirstReconcileDelay = TimeSpan.FromMinutes(1);

    // 等着发的：哪家店、哪一周、最后一次是谁什么时候改的。同一周只留一条，后改的盖掉先改的。
    private readonly ConcurrentDictionary<(string StoreCode, DateTime WeekStart), Pending> _pending = new();

    /// <summary>这么久没有新改动才发。</summary>
    internal TimeSpan QuietPeriod { get; init; } = TimeSpan.FromMinutes(1);

    internal TimeSpan ReconcileInterval { get; init; } = TimeSpan.FromMinutes(30);

    /// <summary>每次重试之前等多久。测试里改成不等。</summary>
    internal TimeSpan[] RetryDelays { get; init; } = [TimeSpan.FromSeconds(2), TimeSpan.FromSeconds(10)];

    public bool IsEnabledFor(string? storeCode)
    {
        var current = options.CurrentValue;
        if (!current.IsConfigured || !current.RosterPinEnabled || string.IsNullOrWhiteSpace(storeCode))
        {
            return false;
        }

        var only = (current.RosterPinStoreCodes ?? string.Empty)
            .Split([',', ';', ' '], StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        return only.Length == 0 || only.Contains(storeCode.Trim(), StringComparer.OrdinalIgnoreCase);
    }

    public void NotifyChanged(string storeCode, DateTime weekStart, ChatRosterActor? actor)
    {
        if (IsEnabledFor(storeCode))
        {
            _pending[(storeCode.Trim(), weekStart.Date)] = new Pending(timeProvider.GetUtcNow(), actor);
        }
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(Tick, timeProvider);
        var nextReconcile = timeProvider.GetUtcNow() + FirstReconcileDelay;
        try
        {
            while (await timer.WaitForNextTickAsync(stoppingToken))
            {
                await FlushAsync(stoppingToken);
                if (timeProvider.GetUtcNow() >= nextReconcile)
                {
                    await ReconcileAsync(stoppingToken);
                    nextReconcile = timeProvider.GetUtcNow() + ReconcileInterval;
                }
            }
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
        {
            // 进程正在退出：没发的不补，重启后的第一轮对账会补上（那一轮没有「谁改的」，群里不出提示）。
        }
    }

    /// <summary>把安静够久的那些发出去。返回发了几周。</summary>
    internal async Task<int> FlushAsync(CancellationToken cancellationToken)
    {
        var now = timeProvider.GetUtcNow();
        var sent = 0;
        foreach (var entry in _pending.ToArray())
        {
            // 只拿走我看到的这一条：刚好又改了一次的话它已经换成新的了，留着等它再安静一分钟。
            if (now - entry.Value.ChangedAt < QuietPeriod || !_pending.TryRemove(entry))
            {
                continue;
            }

            await SendWeekAsync(entry.Key.StoreCode, entry.Key.WeekStart, entry.Value.Actor, cancellationToken);
            sent++;
        }

        return sent;
    }

    /// <summary>对账：各店本周、下周的排班全部重发一遍。群聊服务比一下内容，没变就什么都不做。</summary>
    internal async Task ReconcileAsync(CancellationToken cancellationToken)
    {
        var current = options.CurrentValue;
        if (!current.IsConfigured || !current.RosterPinEnabled)
        {
            return;
        }

        try
        {
            IReadOnlyList<(string StoreCode, DateTime WeekStart)> weeks;
            using (var scope = scopeFactory.CreateScope())
            {
                weeks = await scope.ServiceProvider.GetRequiredService<IAttendanceReactService>()
                    .ListChatRosterWeeksAsync(cancellationToken);
            }

            foreach (var week in weeks)
            {
                // 有人刚改过、还在等那一分钟的，留给那一次发：这里抢先发了，内容就已经是新的，
                // 那一次会被群聊服务当成「没变」，群里就没有「谁更新了排班」的提示了。
                if (IsEnabledFor(week.StoreCode) && !_pending.ContainsKey((week.StoreCode.Trim(), week.WeekStart.Date)))
                {
                    await SendWeekAsync(week.StoreCode, week.WeekStart, null, cancellationToken);
                }
            }
        }
        catch (Exception ex) when (ex is not OperationCanceledException || !cancellationToken.IsCancellationRequested)
        {
            logger.LogError(ex, "排班对账失败，下一轮再试");
        }
    }

    private async Task SendWeekAsync(string storeCode, DateTime weekStart, ChatRosterActor? actor, CancellationToken cancellationToken)
    {
        ChatRosterWeek week;
        try
        {
            // 发的时候才读库：等的那一分钟里又改了什么，都在这一次里。
            using var scope = scopeFactory.CreateScope();
            week = await scope.ServiceProvider.GetRequiredService<IAttendanceReactService>()
                .BuildChatRosterWeekAsync(storeCode, weekStart, cancellationToken) with { Actor = actor };
        }
        catch (Exception ex) when (ex is not OperationCanceledException || !cancellationToken.IsCancellationRequested)
        {
            logger.LogWarning(ex, "排班没读出来，等下一轮对账: Store={StoreCode}, Week={WeekStart:yyyy-MM-dd}", storeCode, weekStart);
            return;
        }

        await DeliverAsync(week, cancellationToken);
    }

    internal async Task DeliverAsync(ChatRosterWeek week, CancellationToken cancellationToken)
    {
        for (var attempt = 0; ; attempt++)
        {
            var failure = await TrySendAsync(week, cancellationToken);
            if (failure == null)
            {
                return;
            }

            if (!failure.CanRetry || attempt >= RetryDelays.Length)
            {
                logger.LogWarning(
                    "排班没发到群聊服务，等下一轮对账: Store={StoreCode}, Week={WeekStart}, Error={Error}",
                    week.StoreCode, week.WeekStart, failure.Reason);
                return;
            }

            await Task.Delay(RetryDelays[attempt], cancellationToken);
        }
    }

    private async Task<Failure?> TrySendAsync(ChatRosterWeek week, CancellationToken cancellationToken)
    {
        var current = options.CurrentValue;
        if (!current.IsConfigured)
        {
            return null;
        }

        try
        {
            using var request = new HttpRequestMessage(
                HttpMethod.Post, $"{current.BaseUrl!.Trim().TrimEnd('/')}/internal/roster-pin")
            {
                Content = JsonContent.Create(week),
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

    private sealed record Pending(DateTimeOffset ChangedAt, ChatRosterActor? Actor);

    private sealed record Failure(string Reason, bool CanRetry);
}

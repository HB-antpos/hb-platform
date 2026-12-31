using System.Net;
using System.Text.Json;
using BlazorApp.Api.Features.Chat;
using BlazorApp.Api.Interfaces.React;
using BlazorApp.Api.Services.Background;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Moq;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>打卡卡片的发送：开关没开不发；按顺序发、带共享密钥；连不上会重试，内容不对不重试；怎么失败都不抛异常。</summary>
public sealed class ChatPunchCardSenderTests
{
    private static readonly ChatPunchCard Card = new(
        "punch:p-1", "1013", "staff", "Liam", ChatPunchCardEvents.ClockIn, ChatPunchCardTones.Late, "09:08", RosterStart: "09:00", RosterEnd: "17:30");

    [Fact]
    public async Task 后台按顺序发出_地址_密钥_内容都对()
    {
        var handler = new Handler(2, _ => HttpStatusCode.OK);
        using var sender = Create(handler);
        await sender.StartAsync(default);

        sender.Send(Card);
        sender.Send(Card with { Key = "punch:p-2" });
        await handler.Done.Task.WaitAsync(TimeSpan.FromSeconds(5));
        await sender.StopAsync(default);

        Assert.Equal(["punch:p-1", "punch:p-2"], handler.Requests.Select(item => item.Body.GetProperty("key").GetString()));
        var first = handler.Requests[0];
        Assert.Equal(("http://10.0.0.5:5005/internal/punch-card", "secret"), (first.Url, first.Key));
        Assert.Equal(
            """{"key":"punch:p-1","storeCode":"1013","userGuid":"staff","name":"Liam","event":"clock_in","tone":"late","time":"09:08","endTime":null,"rosterStart":"09:00","rosterEnd":"17:30"}""",
            first.Body.GetRawText());
    }

    [Theory]
    [InlineData("http://10.0.0.5:5005/", "secret", false)]
    [InlineData(null, "secret", true)]
    [InlineData("http://10.0.0.5:5005/", " ", true)]
    public async Task 开关没开_或者地址密钥没配齐_不发(string? baseUrl, string key, bool switchedOn)
    {
        var handler = new Handler(1, _ => HttpStatusCode.OK);
        using var sender = Create(handler, baseUrl, key, switchedOn);
        await sender.StartAsync(default);

        Assert.False(sender.IsEnabled);
        sender.Send(Card);
        await Task.Delay(50);
        await sender.StopAsync(default);

        Assert.Empty(handler.Requests);
    }

    [Theory]
    [InlineData(HttpStatusCode.ServiceUnavailable, 3)]
    [InlineData(HttpStatusCode.BadRequest, 1)]
    [InlineData(HttpStatusCode.NotFound, 1)]
    public async Task 服务端出错再试两次_内容或密钥不对不再试(HttpStatusCode status, int expected)
    {
        var handler = new Handler(expected, _ => status);
        using var sender = Create(handler);

        await sender.DeliverAsync(Card, default);

        Assert.Equal(expected, handler.Requests.Count);
    }

    [Fact]
    public async Task 第一次连不上_重试成功就不再发()
    {
        var handler = new Handler(2, attempt => attempt == 1 ? throw new HttpRequestException("refused") : HttpStatusCode.OK);
        using var sender = Create(handler);

        await sender.DeliverAsync(Card, default);

        Assert.Equal(2, handler.Requests.Count);
    }

    [Fact]
    public async Task 发之前才填当天的打卡_重试时重新读一遍()
    {
        var reads = 0;
        var handler = new Handler(2, attempt => attempt == 1 ? HttpStatusCode.ServiceUnavailable : HttpStatusCode.OK);
        using var sender = Create(handler, attach: card => card with { Day = DayOf(++reads) });

        await sender.DeliverAsync(Card with { WorkDate = new DateTime(2026, 12, 26) }, default);

        Assert.Equal(["09:01", "09:02"], handler.Requests.Select(item =>
            item.Body.GetProperty("day").GetProperty("shifts")[0].GetProperty("segments")[0].GetProperty("in").GetString()));
        Assert.Equal(
            """{"key":"1013|staff|2026-12-26","workDate":"2026-12-26","utcOffsetMinutes":600,"shifts":[{"rosterStart":"09:00","rosterEnd":"17:30","segments":[{"in":"09:02","inTone":"on_time","out":null,"outTone":null}]}],"meals":[{"start":"12:31","end":null}]}""",
            handler.Requests[1].Body.GetProperty("day").GetRawText());
        Assert.False(handler.Requests[1].Body.TryGetProperty("workDate", out _));

        static ChatPunchDay DayOf(int minute) => new(
            "1013|staff|2026-12-26", "2026-12-26", 600,
            [new ChatPunchShift("09:00", "17:30", [new ChatPunchSegment($"09:0{minute}", "on_time", null, null)])],
            [new ChatPunchMeal("12:31", null)]);
    }

    [Fact]
    public async Task 排队时已经打了卡_未打卡就不发了()
    {
        var handler = new Handler(1, _ => HttpStatusCode.OK);
        using var sender = Create(handler, attach: _ => null);

        await sender.DeliverAsync(Card, default);

        Assert.Empty(handler.Requests);
    }

    [Fact]
    public async Task 当天的打卡读不出来_再试两次_最后照旧发单独一张()
    {
        var reads = 0;
        var handler = new Handler(1, _ => HttpStatusCode.OK);
        using var sender = Create(handler, attach: _ => throw new InvalidOperationException($"第 {++reads} 次"));

        await sender.DeliverAsync(Card, default);

        Assert.Equal(3, reads);
        Assert.False(Assert.Single(handler.Requests).Body.TryGetProperty("day", out _));
    }

    [Fact]
    public async Task 改排班_走换内容的地址_没有班可写也发_和卡片排同一个队()
    {
        var handler = new Handler(2, _ => HttpStatusCode.OK);
        using var sender = Create(handler, attach: card => card with { Day = new ChatPunchDay("k", "2026-12-26", 600, [], []) });
        await sender.StartAsync(default);

        sender.Send(Card);
        sender.Send(ChatPunchCard.ForDayUpdate("1013", "staff", new DateTime(2026, 12, 26, 9, 0, 0)));
        await handler.Done.Task.WaitAsync(TimeSpan.FromSeconds(5));
        await sender.StopAsync(default);

        Assert.Equal(
            ["http://10.0.0.5:5005/internal/punch-card", "http://10.0.0.5:5005/internal/punch-day"], handler.Requests.Select(item => item.Url));
        var update = handler.Requests[1];
        Assert.Equal(("secret", "1013"), (update.Key, update.Body.GetProperty("storeCode").GetString()));
        Assert.Equal(
            """{"key":"k","workDate":"2026-12-26","utcOffsetMinutes":600,"shifts":[],"meals":[]}""", update.Body.GetProperty("day").GetRawText());
        Assert.False(update.Body.TryGetProperty("isDayUpdate", out _));
    }

    [Fact]
    public async Task 改排班_当天内容读不出来_试完就算了_不发空的()
    {
        var reads = 0;
        var handler = new Handler(1, _ => HttpStatusCode.OK);
        using var sender = Create(handler, attach: _ => throw new InvalidOperationException($"第 {++reads} 次"));

        await sender.DeliverAsync(ChatPunchCard.ForDayUpdate("1013", "staff", new DateTime(2026, 12, 26)), default);

        Assert.Equal(3, reads);
        Assert.Empty(handler.Requests);
    }

    [Fact]
    public async Task 刚启动_或者有卡片没发出去_要补报一次_内容不对的不用()
    {
        var status = HttpStatusCode.OK;
        using var sender = Create(new Handler(100, _ => status));
        Assert.True(sender.TakeResendRequest());
        Assert.False(sender.TakeResendRequest());

        await sender.DeliverAsync(Card, default);
        status = HttpStatusCode.BadRequest;
        await sender.DeliverAsync(Card, default);
        Assert.False(sender.TakeResendRequest());

        status = HttpStatusCode.ServiceUnavailable;
        await sender.DeliverAsync(Card, default);
        // 前面的还排着队：先不补报，标记留着。
        sender.Send(Card);
        Assert.False(sender.TakeResendRequest());
        await sender.StartAsync(default);
        // .NET 10 起后台任务整段在线程池里跑，StartAsync 返回时排着的那张未必已经取走：等它取走再看标记（最多等 5 秒）。
        var resend = false;
        for (var attempt = 0; attempt < 500 && !(resend = sender.TakeResendRequest()); attempt++)
        {
            await Task.Delay(10);
        }

        await sender.StopAsync(default);
        Assert.True(resend);
    }

    [Fact]
    public async Task 每分钟的检查_要补报时才补报_没做成下一分钟再来()
    {
        var sender = new Mock<IChatPunchCardSender>();
        sender.SetupGet(item => item.IsEnabled).Returns(true);
        sender.SetupSequence(item => item.TakeResendRequest()).Returns(true).Returns(true).Returns(false);
        var attendance = new Mock<IAttendanceReactService>();
        attendance.SetupSequence(item => item.ResendRecentPunchCardsAsync(It.IsAny<CancellationToken>()))
            .ThrowsAsync(new InvalidOperationException("库连不上"))
            .ReturnsAsync(2);
        using var services = new ServiceCollection().AddSingleton(attendance.Object).BuildServiceProvider();
        using var worker = new AttendanceNotClockedInWorker(
            services.GetRequiredService<IServiceScopeFactory>(), sender.Object, NullLogger<AttendanceNotClockedInWorker>.Instance);

        for (var minute = 0; minute < 3; minute++)
        {
            await worker.RunOnceAsync(default);
        }

        sender.Verify(item => item.RequestResend(), Times.Once);
        attendance.Verify(item => item.ResendRecentPunchCardsAsync(It.IsAny<CancellationToken>()), Times.Exactly(2));
        attendance.Verify(item => item.SendNotClockedInCardsAsync(It.IsAny<CancellationToken>()), Times.Exactly(3));
    }

    private static ChatPunchCardSender Create(
        HttpMessageHandler handler,
        string? baseUrl = "http://10.0.0.5:5005/",
        string? key = "secret",
        bool switchedOn = true,
        Func<ChatPunchCard, ChatPunchCard?>? attach = null)
    {
        // 默认照原样返回：没有当天内容，发出去的和以前一样。
        var attendance = new Mock<IAttendanceReactService>();
        attendance.Setup(item => item.AttachPunchDayAsync(It.IsAny<ChatPunchCard>(), It.IsAny<CancellationToken>()))
            .ReturnsAsync((ChatPunchCard card, CancellationToken _) => attach == null ? card : attach(card));
        var services = new ServiceCollection().AddSingleton(attendance.Object).BuildServiceProvider();
        var options = new Mock<IOptionsMonitor<ChatServiceOptions>>();
        options.SetupGet(item => item.CurrentValue)
            .Returns(new ChatServiceOptions { BaseUrl = baseUrl, InternalKey = key, PunchCardsEnabled = switchedOn });
        return new ChatPunchCardSender(
            services.GetRequiredService<IServiceScopeFactory>(), new PushStubHttpClientFactory(handler), options.Object, NullLogger<ChatPunchCardSender>.Instance)
        {
            RetryDelays = [TimeSpan.Zero, TimeSpan.Zero],
        };
    }

    private sealed record Recorded(string Url, JsonElement Body, string? Key);

    private sealed class Handler(int expected, Func<int, HttpStatusCode> respond) : HttpMessageHandler
    {
        public List<Recorded> Requests { get; } = [];

        public TaskCompletionSource Done { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            Requests.Add(new Recorded(
                request.RequestUri!.ToString(),
                JsonDocument.Parse(await request.Content!.ReadAsStringAsync(cancellationToken)).RootElement,
                request.Headers.TryGetValues(ChatPunchChangeNotifier.InternalKeyHeader, out var values) ? values.Single() : null));
            if (Requests.Count == expected)
            {
                Done.TrySetResult();
            }

            return new HttpResponseMessage(respond(Requests.Count));
        }
    }
}

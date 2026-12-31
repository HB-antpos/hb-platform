using System.Net;
using System.Text.Json;
using BlazorApp.Api.Features.Chat;
using BlazorApp.Api.Interfaces.React;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Moq;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 排班同步到群聊的发送：开关和分店名单；连着改很多格只发一次；对账把各店各周重发一遍；连不上会重试；怎么失败都不抛异常。
/// </summary>
public sealed class ChatRosterPinSenderTests
{
    private static readonly DateTime Week = new(2026, 12, 14);
    private static readonly ChatRosterActor Mia = new("mia", "Mia");

    [Theory]
    [InlineData("http://10.0.0.5:5005/", "secret", true, null, "1013", true)]
    [InlineData("http://10.0.0.5:5005/", "secret", false, null, "1013", false)]
    [InlineData(null, "secret", true, null, "1013", false)]
    [InlineData("http://10.0.0.5:5005/", " ", true, null, "1013", false)]
    // 名单：只开这几家店。
    [InlineData("http://10.0.0.5:5005/", "secret", true, "1042, 1013", "1013", true)]
    [InlineData("http://10.0.0.5:5005/", "secret", true, "1042", "1013", false)]
    [InlineData("http://10.0.0.5:5005/", "secret", true, " ", "1013", true)]
    public async Task 开关没开_没配齐_或者不在名单里的店_不发(
        string? baseUrl, string key, bool switchedOn, string? only, string storeCode, bool expected)
    {
        var world = new World(new ChatServiceOptions
        {
            BaseUrl = baseUrl, InternalKey = key, RosterPinEnabled = switchedOn, RosterPinStoreCodes = only,
        });
        world.Attendance.Setup(item => item.ListChatRosterWeeksAsync(It.IsAny<CancellationToken>())).ReturnsAsync([(storeCode, Week)]);

        Assert.Equal(expected, world.Sender.IsEnabledFor(storeCode));
        world.Sender.NotifyChanged(storeCode, Week, Mia);
        world.Time.Advance(TimeSpan.FromMinutes(2));
        await world.Sender.FlushAsync(default);
        await world.Sender.ReconcileAsync(default);

        Assert.Equal(expected ? 2 : 0, world.Handler.Requests.Count);
    }

    [Fact]
    public async Task 连着改很多格_安静一分钟后才发_只发一次_内容是当时库里的整周_带最后改的人()
    {
        var world = new World();
        world.Attendance.Setup(item => item.BuildChatRosterWeekAsync("1013", Week, It.IsAny<CancellationToken>()))
            .ReturnsAsync(new ChatRosterWeek(
                "1013", "2026-12-14", 660, true, [new ChatRosterShift("liam", "Liam", "2026-12-17", "09:00", "17:30")]));

        // 周中任何一天、带不带时间，都归到同一周同一条。
        world.Sender.NotifyChanged("1013", Week, Mia);
        world.Time.Advance(TimeSpan.FromSeconds(40));
        world.Sender.NotifyChanged(" 1013 ", Week.AddHours(9), new ChatRosterActor("noah", "Noah"));
        world.Time.Advance(TimeSpan.FromSeconds(40));
        // 离最后一次改动才 40 秒。
        Assert.Equal(0, await world.Sender.FlushAsync(default));
        Assert.Empty(world.Handler.Requests);

        world.Time.Advance(TimeSpan.FromSeconds(20));
        Assert.Equal(1, await world.Sender.FlushAsync(default));
        Assert.Equal(0, await world.Sender.FlushAsync(default));

        var request = Assert.Single(world.Handler.Requests);
        Assert.Equal(("http://10.0.0.5:5005/internal/roster-pin", "secret"), (request.Url, request.Key));
        Assert.Equal(
            """{"storeCode":"1013","weekStart":"2026-12-14","utcOffsetMinutes":660,"published":true,"shifts":[{"userGuid":"liam","displayName":"Liam","date":"2026-12-17","start":"09:00","end":"17:30"}],"actor":{"userGuid":"noah","displayName":"Noah"}}""",
            request.Body.GetRawText());
    }

    [Fact]
    public async Task 对账_各店各周都重发_不带是谁改的_有人刚改过还在等的那一周留给那一次发()
    {
        var world = new World();
        world.Attendance.Setup(item => item.ListChatRosterWeeksAsync(It.IsAny<CancellationToken>()))
            .ReturnsAsync([("1013", Week), ("1013", Week.AddDays(7)), ("1020", Week)]);
        // 抢先发了的话，等一分钟后那一次会被群聊服务当成「内容没变」，群里就没有「谁更新了排班」了。
        world.Sender.NotifyChanged("1013", Week, Mia);

        await world.Sender.ReconcileAsync(default);

        Assert.Equal(
            [("1013", "2026-12-21"), ("1020", "2026-12-14")],
            world.Handler.Requests.Select(item => (item.Body.GetProperty("storeCode").GetString()!, item.Body.GetProperty("weekStart").GetString()!)));
        Assert.All(world.Handler.Requests, item => Assert.Equal(JsonValueKind.Null, item.Body.GetProperty("actor").ValueKind));

        // 那一周到点后照常发，带着改的人。
        world.Time.Advance(TimeSpan.FromMinutes(1));
        Assert.Equal(1, await world.Sender.FlushAsync(default));
        Assert.Equal("mia", world.Handler.Requests[^1].Body.GetProperty("actor").GetProperty("userGuid").GetString());
    }

    [Theory]
    [InlineData(HttpStatusCode.ServiceUnavailable, 3)]
    [InlineData(HttpStatusCode.BadRequest, 1)]
    [InlineData(HttpStatusCode.NotFound, 1)]
    public async Task 服务端出错再试两次_内容或密钥不对不再试(HttpStatusCode status, int expected)
    {
        var world = new World(respond: _ => status);

        await world.Sender.DeliverAsync(new ChatRosterWeek("1013", "2026-12-14", 660, true, []), default);

        Assert.Equal(expected, world.Handler.Requests.Count);
    }

    [Fact]
    public async Task 读库出错_连不上_都不抛异常_这一周等下一轮对账()
    {
        var world = new World(respond: _ => throw new HttpRequestException("refused"));
        world.Attendance.Setup(item => item.BuildChatRosterWeekAsync("1020", Week, It.IsAny<CancellationToken>()))
            .ThrowsAsync(new InvalidOperationException("db down"));
        world.Attendance.Setup(item => item.ListChatRosterWeeksAsync(It.IsAny<CancellationToken>()))
            .ThrowsAsync(new InvalidOperationException("db down"));

        world.Sender.NotifyChanged("1013", Week, Mia);
        world.Sender.NotifyChanged("1020", Week, Mia);
        world.Time.Advance(TimeSpan.FromMinutes(1));
        Assert.Equal(2, await world.Sender.FlushAsync(default));
        await world.Sender.ReconcileAsync(default);

        // 1013 连了三次都不通；1020 库里没读出来，根本没发。
        Assert.Equal(3, world.Handler.Requests.Count);
    }

    private sealed class World
    {
        public World(ChatServiceOptions? options = null, Func<int, HttpStatusCode>? respond = null)
        {
            Handler = new Handler(respond ?? (_ => HttpStatusCode.OK));
            // 没单独设置的店和周：给一份空的已发布排班。
            Attendance.Setup(item => item.BuildChatRosterWeekAsync(It.IsAny<string>(), It.IsAny<DateTime>(), It.IsAny<CancellationToken>()))
                .Returns((string storeCode, DateTime weekStart, CancellationToken _) =>
                    Task.FromResult(new ChatRosterWeek(storeCode, weekStart.ToString("yyyy-MM-dd"), 660, true, [])));
            var monitor = new Mock<IOptionsMonitor<ChatServiceOptions>>();
            monitor.SetupGet(item => item.CurrentValue).Returns(options ?? new ChatServiceOptions
            {
                BaseUrl = "http://10.0.0.5:5005/", InternalKey = "secret", RosterPinEnabled = true,
            });
            var services = new ServiceCollection().AddSingleton(Attendance.Object).BuildServiceProvider();
            Sender = new ChatRosterPinSender(
                services.GetRequiredService<IServiceScopeFactory>(), new PushStubHttpClientFactory(Handler), monitor.Object, Time,
                NullLogger<ChatRosterPinSender>.Instance)
            {
                RetryDelays = [TimeSpan.Zero, TimeSpan.Zero],
            };
        }

        public Mock<IAttendanceReactService> Attendance { get; } = new();

        public Clock Time { get; } = new();

        public Handler Handler { get; }

        public ChatRosterPinSender Sender { get; }
    }

    private sealed class Clock : TimeProvider
    {
        private DateTimeOffset _now = new(2026, 12, 15, 1, 0, 0, TimeSpan.Zero);

        public override DateTimeOffset GetUtcNow() => _now;

        public void Advance(TimeSpan by) => _now += by;
    }

    private sealed record Recorded(string Url, JsonElement Body, string? Key);

    private sealed class Handler(Func<int, HttpStatusCode> respond) : HttpMessageHandler
    {
        public List<Recorded> Requests { get; } = [];

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            Requests.Add(new Recorded(
                request.RequestUri!.ToString(),
                JsonDocument.Parse(await request.Content!.ReadAsStringAsync(cancellationToken)).RootElement,
                request.Headers.TryGetValues(ChatPunchChangeNotifier.InternalKeyHeader, out var values) ? values.Single() : null));
            return new HttpResponseMessage(respond(Requests.Count));
        }
    }
}

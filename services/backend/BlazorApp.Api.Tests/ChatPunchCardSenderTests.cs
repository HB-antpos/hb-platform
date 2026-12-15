using System.Net;
using System.Text.Json;
using BlazorApp.Api.Features.Chat;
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

    private static ChatPunchCardSender Create(
        HttpMessageHandler handler, string? baseUrl = "http://10.0.0.5:5005/", string? key = "secret", bool switchedOn = true)
    {
        var options = new Mock<IOptionsMonitor<ChatServiceOptions>>();
        options.SetupGet(item => item.CurrentValue)
            .Returns(new ChatServiceOptions { BaseUrl = baseUrl, InternalKey = key, PunchCardsEnabled = switchedOn });
        return new ChatPunchCardSender(
            new PushStubHttpClientFactory(handler), options.Object, NullLogger<ChatPunchCardSender>.Instance)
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

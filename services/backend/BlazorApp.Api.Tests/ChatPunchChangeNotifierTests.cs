using System.Net;
using BlazorApp.Api.Features.Chat;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Moq;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>打卡变化通知：只传账号编号，带共享密钥；发不出去不重试、不抛异常；没配置就什么都不做。</summary>
public sealed class ChatPunchChangeNotifierTests
{
    [Fact]
    public async Task 配置齐全_后台发出_只传账号编号并带共享密钥()
    {
        var handler = new RecordingHandler(_ => new HttpResponseMessage(HttpStatusCode.OK));
        using var notifier = Create(handler, "http://10.0.0.5:5005/", "secret");
        await notifier.StartAsync(default);

        notifier.NotifyPunchChanged(" staff ");
        notifier.NotifyPunchChanged("  ");
        notifier.NotifyPunchChanged(null);

        var request = await handler.First.Task.WaitAsync(TimeSpan.FromSeconds(5));
        await notifier.StopAsync(default);
        Assert.Equal("http://10.0.0.5:5005/internal/on-shift-changed", request.Url);
        Assert.Equal("{\"userGuid\":\"staff\"}", request.Body);
        Assert.Equal("secret", request.Key);
        Assert.Equal(1, handler.Count);
    }

    [Theory]
    [InlineData(null, "secret")]
    [InlineData("http://10.0.0.5:5005", " ")]
    public async Task 地址或密钥没配_不发请求(string? baseUrl, string key)
    {
        var handler = new RecordingHandler(_ => new HttpResponseMessage(HttpStatusCode.OK));
        using var notifier = Create(handler, baseUrl, key);

        notifier.NotifyPunchChanged("staff");
        await notifier.SendAsync("staff", default);

        Assert.Equal(0, handler.Count);
    }

    [Fact]
    public async Task 群聊服务报错或连不上_不抛异常_也不重试()
    {
        var failed = new RecordingHandler(_ => new HttpResponseMessage(HttpStatusCode.BadGateway));
        using (var notifier = Create(failed, "http://chat", "secret"))
        {
            await notifier.SendAsync("staff", default);
        }

        var unreachable = new RecordingHandler(_ => throw new HttpRequestException("refused"));
        using (var notifier = Create(unreachable, "http://chat", "secret"))
        {
            await notifier.SendAsync("staff", default);
        }

        Assert.Equal((1, 1), (failed.Count, unreachable.Count));
    }

    private static ChatPunchChangeNotifier Create(HttpMessageHandler handler, string? baseUrl, string? key)
    {
        var options = new Mock<IOptionsMonitor<ChatServiceOptions>>();
        options.SetupGet(item => item.CurrentValue).Returns(new ChatServiceOptions { BaseUrl = baseUrl, InternalKey = key });
        return new ChatPunchChangeNotifier(
            new PushStubHttpClientFactory(handler), options.Object, NullLogger<ChatPunchChangeNotifier>.Instance);
    }

    private sealed record Recorded(string Url, string Body, string? Key);

    private sealed class RecordingHandler(Func<HttpRequestMessage, HttpResponseMessage> respond) : HttpMessageHandler
    {
        private int _count;

        public int Count => _count;

        public TaskCompletionSource<Recorded> First { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            Interlocked.Increment(ref _count);
            var response = respond(request);
            First.TrySetResult(new Recorded(
                request.RequestUri!.ToString(),
                await request.Content!.ReadAsStringAsync(cancellationToken),
                request.Headers.TryGetValues(ChatPunchChangeNotifier.InternalKeyHeader, out var values) ? values.Single() : null));
            return response;
        }
    }
}

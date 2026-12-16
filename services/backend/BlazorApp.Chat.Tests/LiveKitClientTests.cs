using System.Buffers.Text;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using BlazorApp.Chat.Calls;
using BlazorApp.Chat.Tests.Infrastructure;
using Microsoft.Extensions.Options;

namespace BlazorApp.Chat.Tests;

/// <summary>发给 LiveKit 的请求和令牌长什么样。不连外网。</summary>
public sealed class LiveKitClientTests
{
    private const string Secret = "0123456789abcdef0123456789abcdef-call";
    private static readonly Guid CallId = Guid.Parse("7a0c0000-0000-0000-0000-000000000001");
    private static readonly ManualTimeProvider Time = new(DateTimeOffset.FromUnixTimeSeconds(1_800_000_000));

    [Fact]
    public void 进房令牌_只能进这一间_只能发麦克风和摄像头()
    {
        var claims = Verify(Client(_ => throw new InvalidOperationException("不该发请求")).Client.CreateJoinToken(CallId, "mia", "Mia"));

        Assert.Equal(("hb-call", "mia", "Mia"), (
            claims.GetProperty("iss").GetString(), claims.GetProperty("sub").GetString(), claims.GetProperty("name").GetString()));
        Assert.Equal(Time.Now.AddMinutes(10).AddSeconds(30).ToUnixTimeSeconds(), claims.GetProperty("exp").GetInt64());
        var video = claims.GetProperty("video");
        Assert.Equal((CallId.ToString(), true, false), (
            video.GetProperty("room").GetString(), video.GetProperty("roomJoin").GetBoolean(), video.GetProperty("canPublishData").GetBoolean()));
        Assert.Equal(["camera", "microphone"], video.GetProperty("canPublishSources").EnumerateArray().Select(item => item.GetString()));
        Assert.False(video.TryGetProperty("roomAdmin", out _));
    }

    [Fact]
    public async Task 管理接口的地址_权限和内容()
    {
        var (client, requests) = Client(request => Json(
            HttpStatusCode.OK,
            request.RequestUri!.AbsolutePath.EndsWith("ListParticipants")
                ? """{"participants":[{"identity":"mia","state":"ACTIVE"},{"identity":"ava","state":"DISCONNECTED"},{"identity":"liam"}]}"""
                : "{}"));

        await client.CreateRoomAsync(CallId, 6, CancellationToken.None);
        Assert.Equal(["mia", "liam"], await client.GetConnectedAsync(CallId, CancellationToken.None));
        await client.RemoveAsync(CallId, "ava", CancellationToken.None);
        await client.DeleteRoomAsync(CallId, CancellationToken.None);

        Assert.Equal(
            new[] { "CreateRoom", "ListParticipants", "RemoveParticipant", "DeleteRoom" }
                .Select(method => $"https://rtc.test/twirp/livekit.RoomService/{method}"),
            requests.Select(request => request.Url));
        Assert.Equal((CallId.ToString(), 6), (
            requests[0].Body.GetProperty("name").GetString(), requests[0].Body.GetProperty("maxParticipants").GetInt32()));
        Assert.Equal("ava", requests[2].Body.GetProperty("identity").GetString());
        Assert.True(Verify(requests[0].Token).GetProperty("video").GetProperty("roomCreate").GetBoolean());
        Assert.Equal((true, CallId.ToString()), (
            Verify(requests[1].Token).GetProperty("video").GetProperty("roomAdmin").GetBoolean(),
            Verify(requests[1].Token).GetProperty("video").GetProperty("room").GetString()));
    }

    [Fact]
    public async Task 房间已经没了不算错_地址配错和连不上要报错()
    {
        var gone = Client(_ => Json(HttpStatusCode.NotFound, """{"code":"not_found","msg":"room does not exist"}""")).Client;
        Assert.Empty(await gone.GetConnectedAsync(CallId, CancellationToken.None));
        await gone.DeleteRoomAsync(CallId, CancellationToken.None);

        foreach (var respond in new Func<HttpRequestMessage, HttpResponseMessage>[]
        {
            _ => Json(HttpStatusCode.NotFound, """{"code":"bad_route"}"""),
            _ => Json(HttpStatusCode.NotFound, "<html>nginx</html>"),
            _ => Json(HttpStatusCode.Unauthorized, "{}"),
            _ => throw new HttpRequestException("连不上"),
            _ => throw new TaskCanceledException("超时"),
        })
        {
            var error = await Assert.ThrowsAsync<CallMediaException>(
                () => Client(respond).Client.GetConnectedAsync(CallId, CancellationToken.None));
            Assert.DoesNotContain(Secret, error.ToString());
        }
    }

    [Fact]
    public void 启动检查_三项要么填对要么不填_错误信息不带密钥()
    {
        Assert.True(Validate(_ => { }).Succeeded);
        Assert.True(Validate(Fill).Succeeded);
        foreach (var breakIt in new Action<ChatOptions.CallOptions>[]
        {
            call => call.ApiKey = null,
            call => call.ApiSecret = "secret-too-short",
            call => call.LiveKitUrl = "https://rtc.test",
            call => call.LiveKitUrl = "wss://rtc.test/path",
            call => call.MaxParticipants = 1,
        })
        {
            var result = Validate(call =>
            {
                Fill(call);
                breakIt(call);
            });
            Assert.True(result.Failed);
            Assert.DoesNotContain("secret-too-short", result.FailureMessage);
            Assert.DoesNotContain(Secret, result.FailureMessage);
        }

        static ValidateOptionsResult Validate(Action<ChatOptions.CallOptions> change)
        {
            var options = new ChatOptions
            {
                Database = { ConnectionString = "Host=db" },
                MainApi = { BaseUrl = "http://10.0.0.2:5002", Token = "hbsvc_x" },
            };
            change(options.Call);
            return new ChatOptionsValidator().Validate(null, options);
        }
    }

    private static void Fill(ChatOptions.CallOptions call)
    {
        call.LiveKitUrl = "wss://rtc.test";
        call.ApiKey = "hb-call";
        call.ApiSecret = Secret;
    }

    private static JsonElement Verify(string jwt)
    {
        var parts = jwt.Split('.');
        Assert.Equal(
            Base64Url.EncodeToString(HMACSHA256.HashData(Encoding.UTF8.GetBytes(Secret), Encoding.ASCII.GetBytes($"{parts[0]}.{parts[1]}"))),
            parts[2]);
        Assert.Equal("HS256", JsonSerializer.Deserialize<JsonElement>(Base64Url.DecodeFromChars(parts[0])).GetProperty("alg").GetString());
        return JsonSerializer.Deserialize<JsonElement>(Base64Url.DecodeFromChars(parts[1]));
    }

    private static HttpResponseMessage Json(HttpStatusCode status, string body) =>
        new(status) { Content = new StringContent(body, Encoding.UTF8, body.StartsWith('<') ? "text/html" : "application/json") };

    private static (LiveKitClient Client, List<(string Url, string Token, JsonElement Body)> Requests) Client(
        Func<HttpRequestMessage, HttpResponseMessage> respond)
    {
        var requests = new List<(string, string, JsonElement)>();
        var options = new ChatOptions();
        Fill(options.Call);
        return (new LiveKitClient(new HttpClient(new Handler(respond, requests)), Options.Create(options), Time), requests);
    }

    private sealed class Handler(Func<HttpRequestMessage, HttpResponseMessage> respond, List<(string, string, JsonElement)> requests)
        : HttpMessageHandler
    {
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            requests.Add((
                request.RequestUri!.ToString(), request.Headers.Authorization!.Parameter!,
                JsonSerializer.Deserialize<JsonElement>(await request.Content!.ReadAsStringAsync(cancellationToken))));
            return respond(request);
        }
    }
}

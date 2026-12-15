using System.Net;
using System.Text;
using BlazorApp.Chat.MainApi;
using Microsoft.Extensions.DependencyInjection;

namespace BlazorApp.Chat.Tests;

public sealed class MainApiClientTests
{
    // 与主后台 InternalChatController 实际返回的格式一致（空字段不返回）。
    private const string ValidResponse =
        """{"success":true,"isSuccess":true,"message":"操作成功","data":{"isValid":true,"userGuid":"mia","expiresAtUtc":"2026-12-14T01:15:00Z","tokenKind":"personal-account"}}""";

    [Fact]
    public async Task 确认令牌_地址和服务令牌正确_员工令牌只放在正文里_截止时间含主后台的宽限()
    {
        HttpRequestMessage? sent = null;
        string? body = null;
        var client = Create(async request =>
        {
            sent = request;
            body = await request.Content!.ReadAsStringAsync();
            return Respond(HttpStatusCode.OK, ValidResponse);
        });

        var result = await client.VerifyTokenAsync("a.b.c", default);

        Assert.Equal(
            new MainApiTokenResult(true, "mia", new DateTimeOffset(2026, 12, 14, 1, 20, 0, TimeSpan.Zero), null), result);
        Assert.Equal("http://main:5002/api/internal/v1/chat/tokens/verify", sent!.RequestUri!.ToString());
        Assert.Equal("Bearer hbsvc_test", sent.Headers.Authorization!.ToString());
        Assert.Equal("""{"accessToken":"a.b.c"}""", body);
    }

    [Fact]
    public async Task 时间没带时区标记_按UTC读()
    {
        var client = Create(_ => Task.FromResult(Respond(HttpStatusCode.OK, ValidResponse.Replace("00Z", "00"))));

        Assert.Equal(
            new DateTimeOffset(2026, 12, 14, 1, 20, 0, TimeSpan.Zero), (await client.VerifyTokenAsync("a.b.c", default)).ExpiresAt);
    }

    [Theory]
    [InlineData("""{"success":true,"data":{"isValid":false,"reason":"session-inactive"}}""", "session-inactive")]
    [InlineData("""{"success":true,"data":{"isValid":true,"userGuid":"pda","expiresAtUtc":"2026-12-14T01:15:00Z","tokenKind":"device"}}""", "unexpected-token-kind")]
    public async Task 无效或不是员工本人的令牌_返回否定结论(string json, string reason)
    {
        var client = Create(_ => Task.FromResult(Respond(HttpStatusCode.OK, json)));

        Assert.Equal(new MainApiTokenResult(false, null, null, reason), await client.VerifyTokenAsync("a.b.c", default));
    }

    [Theory]
    [InlineData(HttpStatusCode.Unauthorized, "{}")]
    [InlineData(HttpStatusCode.Forbidden, "{}")]
    [InlineData(HttpStatusCode.Redirect, "")]
    [InlineData(HttpStatusCode.BadGateway, "<html>")]
    [InlineData(HttpStatusCode.OK, "<html>")]
    [InlineData(HttpStatusCode.OK, """{"success":false}""")]
    [InlineData(HttpStatusCode.OK, """{"success":true,"data":{"isValid":true,"tokenKind":"personal-account"}}""")]
    public async Task 主后台报错或返回看不懂的内容_一律算暂时不知道_不能当成登录无效(HttpStatusCode status, string body)
    {
        var client = Create(_ => Task.FromResult(Respond(status, body)));

        var error = await Assert.ThrowsAsync<MainApiUnavailableException>(() => client.VerifyTokenAsync("secret.b.c", default));

        Assert.DoesNotContain("secret", error.ToString());
    }

    [Fact]
    public async Task 连不上和超时算暂时不知道_调用方自己取消则照常取消()
    {
        await Assert.ThrowsAsync<MainApiUnavailableException>(() =>
            Create(_ => throw new HttpRequestException("refused")).VerifyTokenAsync("a.b.c", default));
        await Assert.ThrowsAsync<MainApiUnavailableException>(() =>
            Create(_ => throw new TaskCanceledException("timeout")).VerifyTokenAsync("a.b.c", default));

        using var cancelled = new CancellationTokenSource();
        await cancelled.CancelAsync();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() =>
            Create(_ => Task.FromResult(Respond(HttpStatusCode.OK, ValidResponse))).VerifyTokenAsync("a.b.c", cancelled.Token));
    }

    [Fact]
    public async Task 人员目录_地址和字段与主后台一致()
    {
        string? path = null;
        var client = Create(request =>
        {
            path = request.RequestUri!.AbsolutePath;
            return Task.FromResult(Respond(HttpStatusCode.OK,
                """{"success":true,"data":{"generatedAtUtc":"2026-12-14T01:00:00Z","stores":[{"storeCode":"1001","storeName":"Kotara"}],"users":[{"userGuid":"mia","displayName":"Mia","stores":[{"storeCode":"1001","isPrimary":true}],"permissions":["Chat.Use"],"level":70},{"userGuid":"old","displayName":"Old","stores":[],"permissions":[]}]}}"""));
        });

        var directory = await client.GetDirectoryAsync(default);

        Assert.Equal("/api/internal/v1/chat/directory", path);
        Assert.Equal(new MainApiStore("1001", "Kotara"), Assert.Single(directory.Stores));
        var user = directory.Users[0];
        Assert.Equal(("mia", "Mia", "Chat.Use", 70), (user.UserGuid, user.DisplayName, Assert.Single(user.Permissions), user.Level));
        // 主后台还是旧版、没带角色等级时按 0 算：谁也禁言不了，不会放错。
        Assert.Equal(0, directory.Users[1].Level);
        Assert.Equal(new MainApiUserStore("1001", true), Assert.Single(user.Stores));
    }

    [Fact]
    public async Task 查单人_明确停用才算停用_字段缺失算接口出错()
    {
        string? path = null;
        var body = """{"success":true,"data":{"userGuid":"a/b","isEnabled":false}}""";
        var client = Create(request =>
        {
            path = request.RequestUri!.AbsoluteUri;
            return Task.FromResult(Respond(HttpStatusCode.OK, body));
        });

        Assert.Null(await client.GetUserAsync("a/b", default));
        Assert.Equal("http://main:5002/api/internal/v1/chat/directory/users/a%2Fb", path);

        foreach (var broken in new[] { "{}", """{"isEnabled":true}""", """{"isEnabled":true,"user":{"userGuid":"mia"}}""" })
        {
            body = $$"""{"success":true,"data":{{broken}}}""";
            await Assert.ThrowsAsync<MainApiUnavailableException>(() => client.GetUserAsync("mia", default));
        }

        body = """{"success":true,"data":{"stores":[]}}""";
        await Assert.ThrowsAsync<MainApiUnavailableException>(() => client.GetDirectoryAsync(default));
    }

    [Fact]
    public async Task 发推送_字段与主后台一致_明确拒绝和暂时不行要分得开()
    {
        string? body = null;
        var status = HttpStatusCode.OK;
        var client = Create(async request =>
        {
            Assert.Equal("/api/internal/v1/chat/push", request.RequestUri!.AbsolutePath);
            body = await request.Content!.ReadAsStringAsync();
            return Respond(status, """{"success":true,"data":{"deviceCount":0,"deduplicated":false}}""");
        });
        var push = new MainApiPush(
            ["liam"], "T", "B", new Dictionary<string, string> { ["conversationId"] = "c" }, "k", new DateTime(2026, 12, 14, 1, 0, 0, DateTimeKind.Utc));

        await client.SendPushAsync(push, default);
        Assert.Equal(
            """{"userGuids":["liam"],"title":"T","body":"B","data":{"conversationId":"c"},"dedupeKey":"k","expiresAtUtc":"2026-12-14T01:00:00Z"}""",
            body);

        foreach (var (code, rejected) in new[] { (400, true), (403, true), (429, false), (502, false) })
        {
            status = (HttpStatusCode)code;
            var error = await Assert.ThrowsAsync<MainApiUnavailableException>(() => client.SendPushAsync(push, default));
            Assert.Equal(rejected, error.IsRejected);
        }
    }

    private static MainApiClient Create(Func<HttpRequestMessage, Task<HttpResponseMessage>> respond)
    {
        var services = new ServiceCollection()
            .Configure<ChatOptions>(options =>
            {
                options.MainApi.BaseUrl = "http://main:5002/";
                options.MainApi.Token = " hbsvc_test ";
            })
            .BuildServiceProvider();
        var http = new HttpClient(new StubHandler(respond));
        MainApiClient.Configure(services, http);
        return new MainApiClient(http);
    }

    private static HttpResponseMessage Respond(HttpStatusCode status, string body) =>
        new(status) { Content = new StringContent(body, Encoding.UTF8, "application/json") };

    private sealed class StubHandler(Func<HttpRequestMessage, Task<HttpResponseMessage>> respond) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            return respond(request);
        }
    }
}

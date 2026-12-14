using System.Net;
using System.Net.Http.Headers;
using System.Text.Json;
using BlazorApp.Chat.Database;
using BlazorApp.Chat.MainApi;
using BlazorApp.Chat.Tests.Infrastructure;
using Microsoft.Extensions.Options;

namespace BlazorApp.Chat.Tests;

/// <summary>整个服务真的跑起来：真 PostgreSQL，主后台用假的。</summary>
public sealed class ChatAppTests
{
    [Fact]
    public async Task 健康检查不用登录_数据库连不上时返回503且不透露原因()
    {
        await using var database = await ChatTestDatabase.CreateAsync();
        await using var app = new ChatApp(database.ConnectionString);
        using var client = app.CreateClient();

        var healthy = await client.GetAsync("/chat-api/health");
        Assert.Equal(HttpStatusCode.OK, healthy.StatusCode);
        Assert.Equal(
            $$"""{"status":"healthy","schemaVersion":{{SchemaMigrator.LoadEmbedded().Count}}}""", await healthy.Content.ReadAsStringAsync());

        await database.DisposeAsync();
        var broken = await client.GetAsync("/chat-api/health");
        Assert.Equal(HttpStatusCode.ServiceUnavailable, broken.StatusCode);
        Assert.Equal("""{"status":"unhealthy"}""", await broken.Content.ReadAsStringAsync());
    }

    [Fact]
    public async Task 登录有效才能访问_无效401_没法确认503()
    {
        await using var database = await ChatTestDatabase.CreateAsync();
        await using var app = new ChatApp(database.ConnectionString);
        using var client = app.CreateClient();

        await AssertErrorAsync(await client.GetAsync("/chat-api/v1/me"), HttpStatusCode.Unauthorized, ChatErrorCodes.Unauthorized);

        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", "unknown.b.c");
        var unavailable = await client.GetAsync("/chat-api/v1/me");
        await AssertErrorAsync(unavailable, HttpStatusCode.ServiceUnavailable, ChatErrorCodes.AuthUnavailable);
        Assert.Equal(TimeSpan.FromSeconds(5), unavailable.Headers.RetryAfter!.Delta);

        app.MainApi.Accept("mia", DateTimeOffset.UtcNow.AddMinutes(15));
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", "good.b.c");
        // 登录有效，但人员目录里没有这个人、主后台又查不到：也是稍后重试，不是没有权限。
        await AssertErrorAsync(await client.GetAsync("/chat-api/v1/me"), HttpStatusCode.ServiceUnavailable, ChatErrorCodes.AuthUnavailable);
        app.MainApi.OnUser = _ => Task.FromResult<MainApiUser?>(new MainApiUser("mia", "Mia", [], ["Chat.Use"]));
        Assert.Contains("\"displayName\":\"Mia\"", await client.GetStringAsync("/chat-api/v1/me"));

        app.MainApi.Reject();
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", "bad.b.c");
        await AssertErrorAsync(await client.GetAsync("/chat-api/v1/me"), HttpStatusCode.Unauthorized, ChatErrorCodes.Unauthorized);
    }

    [Fact]
    public async Task 地址不存在也先要求登录()
    {
        await using var database = await ChatTestDatabase.CreateAsync();
        await using var app = new ChatApp(database.ConnectionString);
        using var client = app.CreateClient();

        Assert.Equal(HttpStatusCode.Unauthorized, (await client.GetAsync("/chat-api/v1/nothing")).StatusCode);

        app.MainApi.Accept("mia", DateTimeOffset.UtcNow.AddMinutes(15));
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", "good.b.c");
        Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync("/chat-api/v1/nothing")).StatusCode);
    }

    [Fact]
    public async Task 没执行迁移_拒绝启动()
    {
        await using var database = await ChatTestDatabase.CreateAsync(migrate: false);
        await using var app = new ChatApp(database.ConnectionString);

        Assert.Contains("CHAT_SCHEMA_OUTDATED", Assert.ThrowsAny<Exception>(() => app.CreateClient()).ToString());
    }

    [Theory]
    [InlineData("Chat:Database:ConnectionString", "")]
    [InlineData("Chat:MainApi:BaseUrl", "main:5002")]
    [InlineData("Chat:MainApi:BaseUrl", "")]
    [InlineData("Chat:MainApi:Token", "eyJ.not-a-service-token")]
    [InlineData("Chat:Storage:Bucket", "chat-1300000000")]
    public void 配置缺失或写错_拒绝启动_报错写明哪一项但不带值(string key, string value)
    {
        using var app = new ChatApp("Host=unused", (key, value));

        var error = Assert.ThrowsAny<Exception>(() => app.CreateClient());

        var validation = Assert.IsType<OptionsValidationException>(error.GetBaseException());
        Assert.Contains(key[..key.LastIndexOf(':')], validation.Message);
        Assert.DoesNotContain("not-a-service-token", validation.Message);
    }

    private static async Task AssertErrorAsync(HttpResponseMessage response, HttpStatusCode status, string errorCode)
    {
        Assert.Equal(status, response.StatusCode);
        using var json = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        Assert.False(json.RootElement.GetProperty("success").GetBoolean());
        Assert.Equal(errorCode, json.RootElement.GetProperty("errorCode").GetString());
        Assert.NotEmpty(json.RootElement.GetProperty("message").GetString()!);
    }
}

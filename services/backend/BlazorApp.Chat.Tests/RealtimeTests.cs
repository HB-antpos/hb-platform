using System.Net;
using System.Text.Json;
using BlazorApp.Chat.MainApi;
using BlazorApp.Chat.Tests.Infrastructure;
using Listener = BlazorApp.Chat.Tests.Infrastructure.ChatListener;

namespace BlazorApp.Chat.Tests;

public sealed class RealtimeTests
{
    private static readonly TimeSpan Wait = TimeSpan.FromSeconds(10);

    [Fact]
    public async Task 消息_已读_撤回实时推给群里的人_群外的人收不到()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var group = await scenario.CreateGroupAsync("mia", "liam");
        await using var liam = await Listener.ConnectAsync(scenario, "liam");
        await using var zoe = await Listener.ConnectAsync(scenario, "zoe");

        var sent = await scenario.As("mia").SayAsync(group, "@Liam 早", new[] { "liam" });
        var message = await liam.NextAsync("message");
        Assert.Equal("@Liam 早", message.GetProperty("body").GetString());
        Assert.Equal(sent.GetProperty("id").GetString(), message.GetProperty("id").GetString());
        // 已读人数只给发的人看。
        Assert.Equal(JsonValueKind.Null, message.GetProperty("readCount").ValueKind);
        var read = await liam.NextAsync("read");
        Assert.Equal(("mia", 2), (read.GetProperty("userGuid").GetString(), read.GetProperty("toSeq").GetInt64()));

        await scenario.As("mia").PostAsync($"messages/{sent.GetProperty("id").GetString()}/recall");
        Assert.Equal(2, (await liam.NextAsync("messageRecalled")).GetProperty("seq").GetInt64());
        Assert.Empty(zoe.Received);
    }

    [Fact]
    public async Task 被拉进群和移出群都会通知本人_移出后收不到新消息()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var group = await scenario.CreateGroupAsync("mia");
        await using var liam = await Listener.ConnectAsync(scenario, "liam");
        var mia = scenario.As("mia");

        await mia.PostAsync($"conversations/{group}/members", new { userGuids = new[] { "liam" } });
        Assert.Equal(group, (await liam.NextAsync("conversationChanged")).GetProperty("conversationId").GetString());
        await liam.NextAsync("message");

        await mia.DeleteAsync($"conversations/{group}/members/liam");
        Assert.Equal(group, (await liam.NextAsync("conversationRemoved")).GetProperty("conversationId").GetString());
        await mia.SayAsync(group, "Liam 看不到");
        // 用另一个群的消息当标记：它到了，前面那条就确定没有推过来。
        var other = await scenario.CreateGroupAsync("liam", "mia");
        await liam.NextAsync("conversationChanged");
        await mia.SayAsync(other, "标记");
        Assert.Equal("标记", (await liam.NextAsync("message")).GetProperty("body").GetString());
    }

    [Fact]
    public async Task 公告群的已读不广播_只同步给自己()
    {
        await using var scenario = await ChatScenario.StartAsync();
        var id = (await scenario.Database.ScalarAsync<Guid>("SELECT id FROM conversation WHERE kind = 'announcement'")).ToString();
        await using var liam = await Listener.ConnectAsync(scenario, "liam");
        await using var ava = await Listener.ConnectAsync(scenario, "ava");
        await scenario.As("hq").SayAsync(id, "公告");
        await liam.NextAsync("message");
        await ava.NextAsync("message");

        await scenario.As("liam").PostAsync($"conversations/{id}/read", new { seq = 1 });
        Assert.Equal("liam", (await liam.NextAsync("read")).GetProperty("userGuid").GetString());
        Assert.Empty(ava.Received);
    }

    [Fact]
    public async Task 令牌到期_服务端断开连接()
    {
        await using var scenario = await ChatScenario.StartAsync();
        scenario.App.MainApi.OnVerify = _ =>
            Task.FromResult(new MainApiTokenResult(true, "liam", DateTimeOffset.UtcNow.AddSeconds(3), null));
        await using var liam = await Listener.ConnectAsync(scenario, "liam");
        await liam.Closed.WaitAsync(Wait);
    }

    [Fact]
    public async Task 没有群聊权限连不上_查询串里的令牌只有实时通道认()
    {
        await using var scenario = await ChatScenario.StartAsync();
        using var client = scenario.App.CreateClient();
        Assert.Equal(HttpStatusCode.Unauthorized, (await client.GetAsync("/chat-api/v1/me?access_token=liam.x.y")).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await client.PostAsync("/chat-api/hubs/chat/negotiate", null)).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await client.PostAsync("/chat-api/hubs/chat/negotiate?access_token=liam.x.y", null)).StatusCode);

        scenario.App.MainApi.OnUser = _ => Task.FromResult<MainApiUser?>(null);
        Assert.Equal(HttpStatusCode.Forbidden, (await client.PostAsync("/chat-api/hubs/chat/negotiate?access_token=stranger.x.y", null)).StatusCode);
    }
}

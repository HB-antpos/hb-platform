using System.Net;
using System.Text.Json;
using System.Threading.Channels;
using BlazorApp.Chat.MainApi;
using BlazorApp.Chat.Tests.Infrastructure;
using Microsoft.AspNetCore.Http.Connections;
using Microsoft.AspNetCore.SignalR.Client;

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

    /// <summary>像 App 一样连：WebSocket，令牌在查询串里。</summary>
    private sealed class Listener : IAsyncDisposable
    {
        private static readonly string[] Events = ["message", "messageRecalled", "read", "conversationChanged", "conversationRemoved"];
        private readonly HubConnection _connection;
        private readonly Channel<(string Name, JsonElement Payload)> _events = Channel.CreateUnbounded<(string, JsonElement)>();
        private readonly TaskCompletionSource _closed = new();

        private Listener(ChatScenario scenario, string userGuid)
        {
            var server = scenario.App.Server;
            _connection = new HubConnectionBuilder()
                .WithUrl(new Uri(server.BaseAddress, "/chat-api/hubs/chat"), options =>
                {
                    options.Transports = HttpTransportType.WebSockets;
                    options.SkipNegotiation = true;
                    options.WebSocketFactory = async (context, cancellationToken) => await server.CreateWebSocketClient()
                        .ConnectAsync(new UriBuilder(context.Uri) { Query = $"access_token={userGuid}.x.y" }.Uri, cancellationToken);
                })
                .Build();
            _connection.Closed += _ =>
            {
                _closed.TrySetResult();
                return Task.CompletedTask;
            };
            foreach (var name in Events)
            {
                _connection.On<JsonElement>(name, payload => _events.Writer.TryWrite((name, payload)));
            }
        }

        public Task Closed => _closed.Task;

        public IReadOnlyList<string> Received
        {
            get
            {
                var names = new List<string>();
                while (_events.Reader.TryRead(out var item))
                {
                    names.Add(item.Name);
                }

                return names;
            }
        }

        public static async Task<Listener> ConnectAsync(ChatScenario scenario, string userGuid)
        {
            var listener = new Listener(scenario, userGuid);
            await listener._connection.StartAsync().WaitAsync(Wait);
            return listener;
        }

        /// <summary>等下一个这种事件，跳过其他的。</summary>
        public async Task<JsonElement> NextAsync(string name)
        {
            using var timeout = new CancellationTokenSource(Wait);
            while (true)
            {
                var item = await _events.Reader.ReadAsync(timeout.Token);
                if (item.Name == name)
                {
                    return item.Payload;
                }
            }
        }

        public async ValueTask DisposeAsync() => await _connection.DisposeAsync();
    }
}

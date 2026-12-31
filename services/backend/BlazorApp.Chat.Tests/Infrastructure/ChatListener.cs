using System.Text.Json;
using System.Threading.Channels;
using Microsoft.AspNetCore.Http.Connections;
using Microsoft.AspNetCore.SignalR.Client;

namespace BlazorApp.Chat.Tests.Infrastructure;

/// <summary>像 App 一样连：WebSocket，令牌在查询串里。</summary>
internal sealed class ChatListener : IAsyncDisposable
{
    private static readonly TimeSpan Wait = TimeSpan.FromSeconds(10);
    private static readonly string[] Events =
    [
        "message", "messageRecalled", "read", "conversationChanged", "conversationRemoved",
        "intercomChanged", "intercomPresence", "intercomTalk", "intercomTalkEnded", "rosterChanged",
        "callIncoming", "callChanged",
    ];
    private readonly HubConnection _connection;
    private readonly Channel<(string Name, JsonElement Payload)> _events = Channel.CreateUnbounded<(string, JsonElement)>();
    private readonly TaskCompletionSource _closed = new();

    private ChatListener(ChatScenario scenario, string userGuid)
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

    public static async Task<ChatListener> ConnectAsync(ChatScenario scenario, string userGuid)
    {
        var listener = new ChatListener(scenario, userGuid);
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

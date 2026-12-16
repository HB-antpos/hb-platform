using System.Net;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using BlazorApp.Chat.Intercom;
using Microsoft.Extensions.Options;

namespace BlazorApp.Chat.Calls;

/// <summary>LiveKit 连不上、超时或报错。</summary>
public sealed class CallMediaException(string message, Exception? inner = null) : Exception(message, inner);

/// <summary>转发声音和画面的服务器。一通电话就是它的一个房间，房间名是通话编号，人在里面的编号是账号编号。</summary>
public interface ICallMedia
{
    /// <summary>App 要连的地址（wss://…）。</summary>
    string Url { get; }

    string CreateJoinToken(Guid callId, string userGuid, string displayName);

    Task CreateRoomAsync(Guid callId, int maxParticipants, CancellationToken cancellationToken);

    /// <summary>房间里现在连着谁。房间不存在时是空的。</summary>
    Task<IReadOnlyList<string>> GetConnectedAsync(Guid callId, CancellationToken cancellationToken);

    /// <summary>把人请出去。他已经不在时也算成功。</summary>
    Task RemoveAsync(Guid callId, string userGuid, CancellationToken cancellationToken);

    /// <summary>关掉房间，里面的人都断开。房间已经没有时也算成功。</summary>
    Task DeleteRoomAsync(Guid callId, CancellationToken cancellationToken);
}

/// <summary>调自建 LiveKit 的管理接口（Twirp，JSON 格式）。只用到四个方法，不为它引入一个 SDK。</summary>
internal sealed class LiveKitClient(HttpClient http, IOptions<ChatOptions> options, TimeProvider timeProvider) : ICallMedia
{
    /// <summary>
    /// 进房令牌只在连上的那一刻检查，连上以后 LiveKit 自己给手机换新的，断线重连不受影响。
    /// 留几分钟是给接听后网络慢、手机钟不准的情况。
    /// </summary>
    private static readonly TimeSpan JoinTokenLifetime = TimeSpan.FromMinutes(10);

    private static readonly TimeSpan AdminTokenLifetime = TimeSpan.FromMinutes(1);

    /// <summary>允许两台服务器的钟差这么多。</summary>
    private static readonly TimeSpan ClockSkew = TimeSpan.FromSeconds(30);

    private readonly ChatOptions.CallOptions _options = options.Value.Call;

    public string Url => _options.LiveKitUrl!.TrimEnd('/');

    public string CreateJoinToken(Guid callId, string userGuid, string displayName) =>
        CreateToken(
            userGuid,
            displayName,
            JoinTokenLifetime,
            // 只能进这一间，只能发自己的声音和画面。
            new
            {
                room = RoomOf(callId),
                roomJoin = true,
                canPublish = true,
                canSubscribe = true,
                canPublishData = false,
                canPublishSources = new[] { "camera", "microphone" },
            });

    public Task CreateRoomAsync(Guid callId, int maxParticipants, CancellationToken cancellationToken) =>
        CallAsync(
            "CreateRoom",
            new { roomCreate = true },
            // 房间由群聊服务关，这两个时间只是兜底：群聊服务没来得及关的，空了以后它自己会清掉。
            new { name = RoomOf(callId), emptyTimeout = 300, departureTimeout = 120, maxParticipants },
            cancellationToken);

    public async Task<IReadOnlyList<string>> GetConnectedAsync(Guid callId, CancellationToken cancellationToken)
    {
        var room = RoomOf(callId);
        var result = await CallAsync("ListParticipants", new { roomAdmin = true, room }, new { room }, cancellationToken);
        return result is { } body && body.TryGetProperty("participants", out var participants)
            ? participants.EnumerateArray()
                .Where(participant => !participant.TryGetProperty("state", out var state) || state.GetString() != "DISCONNECTED")
                .Select(participant => participant.GetProperty("identity").GetString()!)
                .ToList()
            : [];
    }

    public Task RemoveAsync(Guid callId, string userGuid, CancellationToken cancellationToken)
    {
        var room = RoomOf(callId);
        return CallAsync("RemoveParticipant", new { roomAdmin = true, room }, new { room, identity = userGuid }, cancellationToken);
    }

    public Task DeleteRoomAsync(Guid callId, CancellationToken cancellationToken) =>
        CallAsync("DeleteRoom", new { roomCreate = true }, new { room = RoomOf(callId) }, cancellationToken);

    private static string RoomOf(Guid callId) => callId.ToString();

    private string CreateToken(string? identity, string? name, TimeSpan lifetime, object video)
    {
        var now = timeProvider.GetUtcNow();
        var claims = new Dictionary<string, object>
        {
            ["iss"] = _options.ApiKey!,
            ["nbf"] = (now - ClockSkew).ToUnixTimeSeconds(),
            ["exp"] = (now + lifetime + ClockSkew).ToUnixTimeSeconds(),
            ["video"] = video,
        };
        if (identity != null)
        {
            claims["sub"] = identity;
            claims["name"] = name ?? "";
        }

        return IntercomSecrets.Jwt(
            new { alg = "HS256", typ = "JWT" }, claims, data => HMACSHA256.HashData(Encoding.UTF8.GetBytes(_options.ApiSecret!), data));
    }

    /// <summary>返回 null 表示要找的房间或人已经不在了。</summary>
    private async Task<JsonElement?> CallAsync(string method, object grant, object body, CancellationToken cancellationToken)
    {
        // App 连的是 wss://，管理接口在同一个地址的 https:// 上。
        var address = $"{(Url.StartsWith("wss://", StringComparison.Ordinal) ? "https" : "http")}{Url[Url.IndexOf(':')..]}";
        try
        {
            using var request = new HttpRequestMessage(HttpMethod.Post, $"{address}/twirp/livekit.RoomService/{method}")
            {
                Content = JsonContent.Create(body),
            };
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", CreateToken(null, null, AdminTokenLifetime, grant));
            using var response = await http.SendAsync(request, cancellationToken);
            if (response.StatusCode == HttpStatusCode.NotFound)
            {
                // 地址配错时也是 404，但没有这个错误码：不能当成「房间没了」把正在打的电话挂掉。
                var error = await response.Content.ReadFromJsonAsync<JsonElement>(cancellationToken);
                return error.TryGetProperty("code", out var code) && code.GetString() == "not_found"
                    ? null
                    : throw new CallMediaException("LiveKit 返回 HTTP 404。");
            }

            return response.IsSuccessStatusCode
                ? await response.Content.ReadFromJsonAsync<JsonElement>(cancellationToken)
                : throw new CallMediaException($"LiveKit 返回 HTTP {(int)response.StatusCode}。");
        }
        catch (Exception ex) when (
            ex is HttpRequestException or JsonException or NotSupportedException or InvalidOperationException
            || (ex is OperationCanceledException && !cancellationToken.IsCancellationRequested))
        {
            throw new CallMediaException($"调用 LiveKit 失败：{ex.GetType().Name}。", ex);
        }
    }
}

using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using BlazorApp.Chat.Auth;
using Microsoft.Extensions.Options;

namespace BlazorApp.Chat.Intercom;

/// <summary>
/// 对讲的三组接口：
/// App 界面用的（带登录令牌）在 <c>/chat-api/v1/intercom</c>；
/// 手机原生层用的（带对讲令牌）在 <c>/chat-api/v1/intercom/rt</c>，锁屏时 JS 没在跑、登录令牌也早过期了，收听和说话都走这一组；
/// 主后台通知打卡变化的在 <c>/internal</c>，不经过 Nginx 对外转发。
/// </summary>
internal static class IntercomEndpoints
{
    public const string InternalKeyHeader = "X-Chat-Internal-Key";

    /// <summary>分次取声音时，下一次该从第几段取。</summary>
    public const string NextSeqHeader = "X-Intercom-Next-Seq";

    /// <summary>分次取声音时，这次说话是不是已经说完并且取完了。</summary>
    public const string EndedHeader = "X-Intercom-Ended";

    /// <summary>对讲令牌放在 <c>Authorization: Intercom …</c> 里，和登录令牌的 Bearer 分开，两种不会认错。</summary>
    public const string SessionScheme = "Intercom";

    /// <param name="v1">已经要求账号启用并且有「使用群聊」权限。</param>
    public static void MapApp(RouteGroupBuilder v1)
    {
        var intercom = v1.MapGroup("/intercom");
        intercom.MapGet("/state", async (HttpContext http, IntercomService service, CancellationToken ct) =>
            ChatResponse.Ok(await service.GetStateAsync(http.GetChatUser(), ct)));
        intercom.MapPost("/open", async (
            HttpContext http, IntercomService service, OpenIntercomRequest request, CancellationToken ct) =>
            ChatResponse.Ok(await service.OpenAsync(http.GetChatUser(), request, ct)));
        intercom.MapPost("/close", async (HttpContext http, IntercomService service, CancellationToken ct) =>
        {
            await service.CloseAsync(http.GetChatUser(), ct);
            return ChatResponse.Ok<object?>(null);
        });
        // conversationId：看哪个门店群的。不带就是在班的那家店（或者手动开着的那家）。
        intercom.MapGet("/members", async (
            HttpContext http, IntercomService service, Guid? conversationId, CancellationToken ct) =>
            ChatResponse.Ok(await service.GetMembersAsync(http.GetChatUser(), conversationId, ct)));
    }

    /// <param name="rt">不走登录认证，每个接口自己认对讲令牌。</param>
    public static void MapDevice(RouteGroupBuilder rt)
    {
        rt.MapGet("/current", async (HttpContext http, IntercomService service, CancellationToken ct) =>
            ChatResponse.Ok(service.GetCurrent(await SessionAsync(http, service, ct))));
        rt.MapPut("/push-token", async (
            HttpContext http, IntercomService service, IntercomPushTokenRequest request, CancellationToken ct) =>
        {
            await service.SetPushTokenAsync(await SessionAsync(http, service, ct), request, ct);
            return ChatResponse.Ok<object?>(null);
        });
        rt.MapPost("/leave", async (HttpContext http, IntercomService service, CancellationToken ct) =>
        {
            await service.LeaveAsync(await SessionAsync(http, service, ct), ct);
            return ChatResponse.Ok<object?>(null);
        });

        rt.MapPost("/talk/start", async (
            HttpContext http, IntercomService service, StartTalkRequest? request, CancellationToken ct) =>
            ChatResponse.Ok(await service.StartTalkAsync(await SessionAsync(http, service, ct), request, ct)));
        rt.MapPost("/talk/{talkId:guid}/stop", async (HttpContext http, IntercomService service, Guid talkId, CancellationToken ct) =>
        {
            await service.StopTalkAsync(await SessionAsync(http, service, ct), talkId);
            return ChatResponse.Ok<object?>(null);
        });
        // 说话的人每隔几百毫秒传一小段压缩好的声音，正文就是原始字节。seq 从 0 起，重发同一段不会重复。
        rt.MapPost("/talk/{talkId:guid}/audio", async (
            HttpContext http, IntercomService service, Guid talkId, int seq, CancellationToken ct) =>
        {
            var session = await SessionAsync(http, service, ct);
            return ChatResponse.Ok(await service.AppendAudioAsync(session, talkId, seq, await ReadChunkAsync(http.Request, ct)));
        });
        // 听的人从第 from 段起一直收到说完。被推送叫醒、晚到的手机传 0，从头听，不丢开头。
        // 默认是一个边说边发的长响应；poll=true 时每次只回现有的几段（没有就最多等 2 秒），
        // 响应头写明下一段的序号和是否说完，手机接着来取。中间有代理把长响应攒到最后才发的线路用后一种。
        rt.MapGet("/talk/{talkId:guid}/audio", async (
            HttpContext http, IntercomService service, Guid talkId, int? from, bool? poll, CancellationToken ct) =>
        {
            var session = await SessionAsync(http, service, ct);
            var talk = service.RequireTalk(session, talkId);
            http.Response.ContentType = "application/octet-stream";
            http.Response.Headers.CacheControl = "no-store";
            if (poll == true)
            {
                var start = Math.Max(from ?? 0, 0);
                var (chunks, ended) = await service.ListenOnceAsync(session, talk, start, ct);
                http.Response.Headers[NextSeqHeader] = (start + chunks.Count).ToString();
                http.Response.Headers[EndedHeader] = ended ? "true" : "false";
                http.Response.ContentLength = chunks.Sum(chunk => (long)chunk.Length);
                foreach (var chunk in chunks)
                {
                    await http.Response.Body.WriteAsync(chunk, ct);
                }

                return;
            }

            // 告诉主服务器的 Nginx 不要攒着再发，否则要等说完才听得到。
            http.Response.Headers["X-Accel-Buffering"] = "no";
            await http.Response.StartAsync(ct);
            await foreach (var chunk in service.ListenAsync(session, talk, from ?? 0, ct))
            {
                await http.Response.Body.WriteAsync(chunk, ct);
                await http.Response.Body.FlushAsync(ct);
            }
        });
    }

    /// <summary>主后台在打卡事务提交后调用，只传账号编号。密钥没配或不对一律 404，不透露有这个接口。</summary>
    public static void MapInternal(IEndpointRouteBuilder app) =>
        app.MapPost("/internal/on-shift-changed", async (
            HttpContext http, IntercomService service, IOptions<ChatOptions> options, CancellationToken ct) =>
        {
            var expected = options.Value.Intercom.InternalKey?.Trim();
            if (string.IsNullOrEmpty(expected)
                || !CryptographicOperations.FixedTimeEquals(
                    Encoding.UTF8.GetBytes(expected), Encoding.UTF8.GetBytes(http.Request.Headers[InternalKeyHeader].ToString())))
            {
                return Results.NotFound();
            }

            // 正文在核对完密钥以后才读：交给框架绑定的话，没带密钥但正文不对的请求会先得到 400，等于承认有这个接口。
            OnShiftChangedRequest? request;
            try
            {
                request = await http.Request.ReadFromJsonAsync<OnShiftChangedRequest>(ct);
            }
            catch (Exception ex) when (ex is JsonException or InvalidOperationException)
            {
                return Results.BadRequest();
            }

            if (string.IsNullOrWhiteSpace(request?.UserGuid) || request.UserGuid.Length > 100)
            {
                return Results.BadRequest();
            }

            // 主后台这时连不上就回 503；它不重试，由每分钟的重查兜住。
            return await service.RecheckUserAsync(request.UserGuid.Trim(), ct)
                ? Results.Ok()
                : Results.StatusCode(StatusCodes.Status503ServiceUnavailable);
        }).AllowAnonymous();

    private static Task<IntercomSession> SessionAsync(HttpContext http, IntercomService service, CancellationToken ct) =>
        service.RequireSessionAsync(
            AuthenticationHeaderValue.TryParse(http.Request.Headers.Authorization, out var header)
            && string.Equals(header.Scheme, SessionScheme, StringComparison.OrdinalIgnoreCase)
                ? header.Parameter
                : null,
            ct);

    private static async Task<byte[]> ReadChunkAsync(HttpRequest request, CancellationToken ct)
    {
        // 多读一个字节，用来发现超长；不信请求头里写的长度。
        var buffer = new byte[TalkFloor.MaxChunkBytes + 1];
        var length = 0;
        int read;
        while (length < buffer.Length && (read = await request.Body.ReadAsync(buffer.AsMemory(length), ct)) > 0)
        {
            length += read;
        }

        return length is > 0 and <= TalkFloor.MaxChunkBytes
            ? buffer[..length]
            : throw ChatException.Invalid($"一段声音要在 1 到 {TalkFloor.MaxChunkBytes} 字节之间");
    }

    internal sealed record OnShiftChangedRequest(string? UserGuid);
}

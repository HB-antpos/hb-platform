using System.Net.Http.Headers;
using BlazorApp.Chat.Auth;

namespace BlazorApp.Chat.Intercom;

/// <summary>
/// 对讲的两组接口：
/// App 界面用的（带登录令牌）在 <c>/chat-api/v1/intercom</c>；
/// 手机原生层用的（带对讲令牌）在 <c>/chat-api/v1/intercom/rt</c>，锁屏时 JS 没在跑、登录令牌也早过期了，收听和说话都走这一组。
/// 主后台通知打卡变化的在 <see cref="InternalEndpoints"/>。
/// </summary>
internal static class IntercomEndpoints
{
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
}

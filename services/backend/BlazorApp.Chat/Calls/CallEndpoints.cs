using System.Net.Http.Headers;
using BlazorApp.Chat.Auth;

namespace BlazorApp.Chat.Calls;

/// <summary>
/// 通话的两组接口：
/// App 界面用的（带登录令牌）在 <c>/chat-api/v1/calls</c>；
/// 这一通电话里的操作（带通话令牌）和 PDA 等来电（带等来电令牌）在 <c>/chat-api/v1/calls/rt</c>：锁屏时登录令牌早已过期。
/// </summary>
internal static class CallEndpoints
{
    /// <summary>通话令牌放在 <c>Authorization: Call …</c> 里。</summary>
    public const string TicketScheme = "Call";

    /// <summary>等来电令牌放在 <c>Authorization: CallDevice …</c> 里。</summary>
    public const string DeviceScheme = "CallDevice";

    /// <param name="v1">已经要求账号启用并且有「使用群聊」权限。通话权限每个接口自己查。</param>
    public static void MapApp(RouteGroupBuilder v1)
    {
        var calls = v1.MapGroup("/calls");
        calls.MapGet("", async (
            HttpContext http, CallService service, bool? missed, DateTimeOffset? before, int? limit, CancellationToken ct) =>
            ChatResponse.Ok(await service.GetRecordsAsync(http.GetChatUser(), missed ?? false, before, limit, ct)));
        calls.MapPost("", async (HttpContext http, CallService service, StartCallRequest request, CancellationToken ct) =>
            ChatResponse.Ok(await service.StartAsync(http.GetChatUser(), request, ct)));
        // 我现在响着或者在打的那一通；没有时 data 是空的。
        calls.MapGet("/active", async (HttpContext http, CallService service, CancellationToken ct) =>
            ChatResponse.Ok(await service.GetActiveAsync(http.GetChatUser().UserGuid, ct)));
        calls.MapPost("/{id:guid}/join", async (
            HttpContext http, CallService service, Guid id, AnswerCallRequest request, CancellationToken ct) =>
            ChatResponse.Ok(await service.JoinAsync(http.GetChatUser(), id, request, ct)));
        calls.MapGet("/people", async (HttpContext http, CallService service, Guid conversationId, CancellationToken ct) =>
            ChatResponse.Ok(await service.GetPeopleAsync(http.GetChatUser(), conversationId, ct)));

        calls.MapPut("/device", async (
            HttpContext http, CallService service, RegisterCallDeviceRequest request, CancellationToken ct) =>
        {
            await service.RegisterDeviceAsync(http.GetChatUser(), request, ct);
            return ChatResponse.Ok<object?>(null);
        });
        calls.MapDelete("/device/{deviceId}", async (HttpContext http, CallService service, string deviceId, CancellationToken ct) =>
        {
            await service.RemoveDeviceAsync(http.GetChatUser(), deviceId, ct);
            return ChatResponse.Ok<object?>(null);
        });
        calls.MapPost("/test-ring", async (HttpContext http, CallService service, TestRingRequest request, CancellationToken ct) =>
        {
            await service.TestRingAsync(http.GetChatUser(), request, ct);
            return ChatResponse.Ok<object?>(null);
        });
    }

    /// <param name="rt">不走登录认证，每个接口自己认通话令牌或等来电令牌。</param>
    public static void MapDevice(RouteGroupBuilder rt)
    {
        rt.MapGet("/current", async (HttpContext http, CallService service, CancellationToken ct) =>
            ChatResponse.Ok(await service.GetCurrentAsync(Leg(http, service), ct)));
        rt.MapPost("/answer", async (HttpContext http, CallService service, AnswerCallRequest request, CancellationToken ct) =>
            ChatResponse.Ok(await service.AnswerAsync(Leg(http, service), request, ct)));
        // 拒接和挂断是同一个：响着就是拒接，接了就是挂断。
        rt.MapPost("/leave", async (HttpContext http, CallService service, CancellationToken ct) =>
        {
            await service.LeaveAsync(Leg(http, service), ct);
            return ChatResponse.Ok<object?>(null);
        });
        rt.MapPost("/invite", async (HttpContext http, CallService service, InviteToCallRequest request, CancellationToken ct) =>
            ChatResponse.Ok(await service.InviteAsync(Leg(http, service), request, ct)));

        // 没有谷歌服务的 PDA 挂着等来电，最多 50 秒回一次。skip 是手机已经知道的那一通。
        rt.MapGet("/wait", async (HttpContext http, CallService service, Guid? skip, CancellationToken ct) =>
            ChatResponse.Ok(await service.WaitAsync(TokenOf(http, DeviceScheme), skip, ct)));
    }

    private static CallLeg Leg(HttpContext http, CallService service) => service.RequireLeg(TokenOf(http, TicketScheme));

    private static string? TokenOf(HttpContext http, string scheme) =>
        AuthenticationHeaderValue.TryParse(http.Request.Headers.Authorization, out var header)
        && string.Equals(header.Scheme, scheme, StringComparison.OrdinalIgnoreCase)
            ? header.Parameter
            : null;
}

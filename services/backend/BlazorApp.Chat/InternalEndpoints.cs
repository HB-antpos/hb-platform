using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using BlazorApp.Chat.Conversations;
using BlazorApp.Chat.Directory;
using BlazorApp.Chat.Intercom;
using BlazorApp.Chat.Messages;
using BlazorApp.Chat.Roster;
using Microsoft.Extensions.Options;

namespace BlazorApp.Chat;

/// <summary>
/// 主后台在打卡、改排班的事务提交后调用的接口，在 <c>/internal</c> 下，不经过 Nginx 对外转发。
/// 密钥没配或不对一律 404，不透露有这些接口。
/// </summary>
internal static class InternalEndpoints
{
    public const string KeyHeader = "X-Chat-Internal-Key";

    internal sealed record OnShiftChangedRequest(string? UserGuid);

    internal sealed record CanReachRequest(string? UserGuid, string? TargetUserGuid)
    {
        public bool IsValid => UserGuid is { Length: > 0 and <= 100 } && TargetUserGuid is { Length: > 0 and <= 100 };
    }

    public static void Map(IEndpointRouteBuilder app)
    {
        // 打卡有变化，只传账号编号。主后台这时连不上就回 503；它不重试，由每分钟的重查兜住。
        MapPost<OnShiftChangedRequest>(
            app,
            "/internal/on-shift-changed",
            request => !string.IsNullOrWhiteSpace(request.UserGuid) && request.UserGuid.Length <= 100,
            async (request, services, ct) =>
                await services.GetRequiredService<IntercomService>().RecheckUserAsync(request.UserGuid!.Trim(), ct)
                    ? Results.Ok()
                    : Results.StatusCode(StatusCodes.Status503ServiceUnavailable));

        // 往门店群发一张打卡卡片。
        MapPost<PunchCardRequest>(
            app,
            "/internal/punch-card",
            request => request.IsValid,
            async (request, services, ct) =>
            {
                await services.GetRequiredService<PunchCardService>().PostAsync(request, ct);
                return Results.Ok();
            });

        // 改了排班：已经发出去的那张打卡卡片就地换成新内容，不发新消息。
        MapPost<PunchDayRequest>(
            app,
            "/internal/punch-day",
            request => request.IsValid,
            async (request, services, ct) =>
            {
                await services.GetRequiredService<PunchCardService>().UpdateDayAsync(request, ct);
                return Results.Ok();
            });

        // 一家店一周的排班（整周内容）。有人改了排班时发，另外每 30 分钟全部重发一遍对账。
        MapPost<RosterPinRequest>(
            app,
            "/internal/roster-pin",
            request => request.IsValid,
            async (request, services, ct) =>
            {
                await services.GetRequiredService<RosterService>().ApplyAsync(request, ct);
                return Results.Ok();
            });

        // 这个人能不能和那个人私聊。主后台用来判断能不能看对方的半身照片，规则只有这里一份。
        MapPost<CanReachRequest>(
            app,
            "/internal/can-reach",
            request => request.IsValid,
            async (request, services, ct) =>
            {
                var user = await services.GetRequiredService<ChatUserProvider>().GetActiveUserAsync(request.UserGuid!, ct);
                // 是否开放私聊平时由登录校验补上，这里没有经过登录，自己补。
                var scope = user == null ? null : services.GetRequiredService<IOptions<ChatOptions>>().Value.Direct.ScopeFor(user);
                var allowed = scope != null
                    && await services.GetRequiredService<DirectService>()
                        .CanReachAsync(user! with { DirectScope = scope }, request.TargetUserGuid!, ct);
                return Results.Ok(new { allowed });
            });
    }

    private static void MapPost<TRequest>(
        IEndpointRouteBuilder app,
        string path,
        Func<TRequest, bool> isValid,
        Func<TRequest, IServiceProvider, CancellationToken, Task<IResult>> handle)
        where TRequest : class =>
        app.MapPost(path, async (HttpContext http, IOptions<ChatOptions> options, CancellationToken ct) =>
        {
            var expected = options.Value.Intercom.InternalKey?.Trim();
            if (string.IsNullOrEmpty(expected)
                || !CryptographicOperations.FixedTimeEquals(
                    Encoding.UTF8.GetBytes(expected), Encoding.UTF8.GetBytes(http.Request.Headers[KeyHeader].ToString())))
            {
                return Results.NotFound();
            }

            // 正文在核对完密钥以后才读：交给框架绑定的话，没带密钥但正文不对的请求会先得到 400，等于承认有这个接口。
            TRequest? request;
            try
            {
                request = await http.Request.ReadFromJsonAsync<TRequest>(ct);
            }
            catch (Exception ex) when (ex is JsonException or InvalidOperationException)
            {
                return Results.BadRequest();
            }

            return request != null && isValid(request)
                ? await handle(request, http.RequestServices, ct)
                : Results.BadRequest();
        }).AllowAnonymous();
}

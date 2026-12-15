using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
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

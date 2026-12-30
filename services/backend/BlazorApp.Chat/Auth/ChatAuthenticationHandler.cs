using System.Net.Http.Headers;
using System.Security.Claims;
using System.Text.Encodings.Web;
using BlazorApp.Chat.Realtime;
using Microsoft.AspNetCore.Authentication;
using Microsoft.Extensions.Options;

namespace BlazorApp.Chat.Auth;

/// <summary>用 <see cref="ChatTokenValidator"/> 的结论给请求定身份。401 和 503 分开，App 靠它决定是刷新登录还是稍后重试。</summary>
internal sealed class ChatAuthenticationHandler(
    IOptionsMonitor<AuthenticationSchemeOptions> options,
    ILoggerFactory logger,
    UrlEncoder encoder,
    ChatTokenValidator validator) : AuthenticationHandler<AuthenticationSchemeOptions>(options, logger, encoder)
{
    public const string SchemeName = "ChatToken";

    private bool _unavailable;

    protected override async Task<AuthenticateResult> HandleAuthenticateAsync()
    {
        if (ReadToken() is not { } token)
        {
            return AuthenticateResult.NoResult();
        }

        var validation = await validator.ValidateAsync(token, Context.RequestAborted);
        if (validation.Verdict != TokenVerdict.Valid)
        {
            _unavailable = validation.Verdict == TokenVerdict.Unavailable;
            return AuthenticateResult.Fail(_unavailable ? "暂时没法确认登录" : "登录无效");
        }

        var identity = new ClaimsIdentity([new Claim(ClaimTypes.NameIdentifier, validation.UserGuid!)], SchemeName);
        // 带上令牌的到期时间：实时通道的长连接靠它在到期时断开。
        var properties = new AuthenticationProperties { ExpiresUtc = validation.ExpiresAt };
        return AuthenticateResult.Success(new AuthenticationTicket(new ClaimsPrincipal(identity), properties, SchemeName));
    }

    private string? ReadToken()
    {
        if (AuthenticationHeaderValue.TryParse(Request.Headers.Authorization, out var header)
            && string.Equals(header.Scheme, "Bearer", StringComparison.OrdinalIgnoreCase)
            && !string.IsNullOrWhiteSpace(header.Parameter))
        {
            return header.Parameter;
        }

        // WebSocket 握手带不了请求头，SignalR 把令牌放在查询串里。只有实时通道认这种写法，其他接口的地址里不该出现令牌。
        return Request.Path.StartsWithSegments(ChatHub.PathPrefix)
            && Request.Query["access_token"].ToString() is { Length: > 0 } token
            ? token
            : null;
    }

    protected override Task HandleChallengeAsync(AuthenticationProperties properties)
    {
        if (_unavailable)
        {
            Response.StatusCode = StatusCodes.Status503ServiceUnavailable;
            Response.Headers.RetryAfter = "5";
            return Response.WriteAsJsonAsync(
                ChatResponse.Error(ChatErrorCodes.AuthUnavailable, "暂时无法确认登录状态，请稍后重试"));
        }

        Response.StatusCode = StatusCodes.Status401Unauthorized;
        Response.Headers.WWWAuthenticate = "Bearer";
        return Response.WriteAsJsonAsync(ChatResponse.Error(ChatErrorCodes.Unauthorized, "登录已失效，请重新登录"));
    }

    protected override Task HandleForbiddenAsync(AuthenticationProperties properties)
    {
        Response.StatusCode = StatusCodes.Status403Forbidden;
        return Response.WriteAsJsonAsync(ChatResponse.Error(ChatErrorCodes.Forbidden, "没有权限"));
    }
}

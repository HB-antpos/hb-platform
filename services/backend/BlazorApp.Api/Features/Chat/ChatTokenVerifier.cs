using System.Security.Claims;
using BlazorApp.Api.Services;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.Extensions.Options;

namespace BlazorApp.Api.Features.Chat;

public interface IChatTokenVerifier
{
    Task<ChatTokenVerifyResult> VerifyAsync(string? accessToken, CancellationToken cancellationToken);
}

/// <summary>
/// 替群聊服务确认一个员工登录令牌现在是否有效。群聊服务不持有 JWT 密钥，也看不到会话表，只认这里的结论。
/// <para>
/// 验签用的就是主后台 JwtBearer 当前生效的那份参数，会话检查走 <see cref="IAuthSessionValidator"/>，
/// 与员工直接请求主后台时同一口径；不刷新会话的活跃时间，也不把令牌内容写进日志。
/// </para>
/// </summary>
internal sealed class ChatTokenVerifier(
    IOptionsMonitor<JwtBearerOptions> jwtBearerOptions,
    IAuthSessionValidator sessionValidator
) : IChatTokenVerifier
{
    public async Task<ChatTokenVerifyResult> VerifyAsync(string? accessToken, CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(accessToken))
        {
            return Reject(ChatTokenRejectReasons.InvalidToken);
        }

        var options = jwtBearerOptions.Get(JwtBearerDefaults.AuthenticationScheme);
        ClaimsIdentity? identity = null;
        DateTime expiresAtUtc = default;
        foreach (var handler in options.TokenHandlers)
        {
            // 验不过时结果里带异常，不会抛出；异常内容可能含令牌片段，不记日志。
            var validation = await handler.ValidateTokenAsync(accessToken.Trim(), options.TokenValidationParameters);
            if (validation.IsValid)
            {
                identity = validation.ClaimsIdentity;
                expiresAtUtc = validation.SecurityToken.ValidTo;
                break;
            }
        }

        if (identity == null)
        {
            return Reject(ChatTokenRejectReasons.InvalidToken);
        }

        // 带 token_use 的是设备账号和浏览器扩展，不代表某个员工本人在用手机；没有 sessionId 的无法判断是否已被吊销。
        var sessionId = identity.FindFirst("sessionId")?.Value;
        if (identity.HasClaim(claim => claim.Type == "token_use") || string.IsNullOrWhiteSpace(sessionId))
        {
            return Reject(ChatTokenRejectReasons.NotPersonalAccount);
        }

        var userGuid = identity.FindFirst(ClaimTypes.NameIdentifier)?.Value ?? identity.FindFirst("userId")?.Value;
        if (string.IsNullOrWhiteSpace(userGuid))
        {
            return Reject(ChatTokenRejectReasons.InvalidToken);
        }

        var session = await sessionValidator.ValidateWebAccessSessionAsync(userGuid, sessionId, cancellationToken);
        return session.IsValid
            ? new ChatTokenVerifyResult(true, userGuid, expiresAtUtc, ChatTokenKinds.PersonalAccount, null)
            : Reject(ChatTokenRejectReasons.SessionInactive);
    }

    private static ChatTokenVerifyResult Reject(string reason) => new(false, null, null, null, reason);
}

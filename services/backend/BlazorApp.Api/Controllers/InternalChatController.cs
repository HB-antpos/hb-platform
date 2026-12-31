using BlazorApp.Api.Authentication;
using BlazorApp.Api.Features.Chat;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.DTOs;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace BlazorApp.Api.Controllers;

/// <summary>
/// 只给独立的群聊服务调用的内部接口，只认用途为 chat-service 的服务令牌；员工账号（含管理员）的令牌一律进不来。
/// 每类接口一个权限范围，见 <see cref="ServiceApiScopes"/>。
/// </summary>
[ApiController]
[Route("api/internal/v1/chat")]
// 中文注释：类上先限定认证方案，新加接口忘了写范围时也不会放进员工令牌。
[Authorize(AuthenticationSchemes = ServiceApiTokenAuthenticationDefaults.AuthenticationScheme)]
public sealed class InternalChatController(
    IChatTokenVerifier tokenVerifier,
    IChatDirectoryService directory,
    IChatOnShiftService onShift,
    IChatPushService push
) : ControllerBase
{
    public const string InvalidRequestErrorCode = "CHAT_INVALID_REQUEST";

    /// <summary>确认一个员工登录令牌。令牌无效也返回 200，结论在 isValid 里；非 200 只表示主后台自己出了问题。</summary>
    [HttpPost("tokens/verify")]
    [Authorize(
        AuthenticationSchemes = ServiceApiTokenAuthenticationDefaults.AuthenticationScheme,
        Policy = ServiceApiScopes.ChatVerifyTokens
    )]
    public async Task<IActionResult> VerifyToken(
        [FromBody] ChatTokenVerifyRequest request,
        CancellationToken cancellationToken
    ) =>
        Ok(ApiResponse<ChatTokenVerifyResult>.OK(await tokenVerifier.VerifyAsync(request.AccessToken, cancellationToken)));

    [HttpGet("directory")]
    [Authorize(
        AuthenticationSchemes = ServiceApiTokenAuthenticationDefaults.AuthenticationScheme,
        Policy = ServiceApiScopes.ChatReadDirectory
    )]
    public async Task<IActionResult> Directory(CancellationToken cancellationToken) =>
        Ok(ApiResponse<ChatDirectoryDto>.OK(await directory.GetDirectoryAsync(cancellationToken)));

    [HttpGet("directory/users/{userGuid}")]
    [Authorize(
        AuthenticationSchemes = ServiceApiTokenAuthenticationDefaults.AuthenticationScheme,
        Policy = ServiceApiScopes.ChatReadDirectory
    )]
    public async Task<IActionResult> DirectoryUser(string userGuid, CancellationToken cancellationToken) =>
        Ok(ApiResponse<ChatDirectoryUserLookupDto>.OK(await directory.GetUserAsync(userGuid, cancellationToken)));

    [HttpPost("on-shift/query")]
    [Authorize(
        AuthenticationSchemes = ServiceApiTokenAuthenticationDefaults.AuthenticationScheme,
        Policy = ServiceApiScopes.ChatReadOnShift
    )]
    public async Task<IActionResult> QueryOnShift(
        [FromBody] ChatOnShiftQueryRequest request,
        CancellationToken cancellationToken
    )
    {
        if (request.UserGuids is not { Count: > 0 and <= ChatOnShiftService.MaxUsers })
        {
            return Invalid($"一次要查 1 到 {ChatOnShiftService.MaxUsers} 个账号");
        }

        return Ok(ApiResponse<IReadOnlyList<ChatOnShiftDto>>.OK(
            await onShift.QueryAsync(request.UserGuids, cancellationToken)));
    }

    [HttpPost("push")]
    [Authorize(
        AuthenticationSchemes = ServiceApiTokenAuthenticationDefaults.AuthenticationScheme,
        Policy = ServiceApiScopes.ChatSendPush
    )]
    public async Task<IActionResult> Push([FromBody] ChatPushRequest request, CancellationToken cancellationToken)
    {
        if (request.UserGuids is not { Count: > 0 and <= ChatPushService.MaxUsers })
        {
            return Invalid($"一次要推给 1 到 {ChatPushService.MaxUsers} 个账号");
        }

        try
        {
            return Ok(ApiResponse<ChatPushResult>.OK(await push.SendAsync(request, cancellationToken)));
        }
        catch (ArgumentException ex)
        {
            return Invalid(ex.Message);
        }
    }

    private BadRequestObjectResult Invalid(string message) =>
        BadRequest(ApiResponse<object>.Error(message, InvalidRequestErrorCode));
}

using System.Security.Claims;
using BlazorApp.Chat.Directory;
using Microsoft.AspNetCore.Authorization;
using Microsoft.Extensions.Options;

namespace BlazorApp.Chat.Auth;

/// <summary>登录有效之外，还要账号启用并且有「使用群聊」权限。普通接口和实时通道都走这一条。</summary>
internal sealed class ActiveChatUserRequirement : IAuthorizationRequirement;

internal sealed class ActiveChatUserHandler(ChatUserProvider users, IOptions<ChatOptions> options)
    : AuthorizationHandler<ActiveChatUserRequirement>
{
    protected override async Task HandleRequirementAsync(
        AuthorizationHandlerContext context, ActiveChatUserRequirement requirement)
    {
        if (context.Resource is not HttpContext httpContext
            || context.User.FindFirstValue(ClaimTypes.NameIdentifier) is not { } userGuid)
        {
            return;
        }

        if (await users.GetActiveUserAsync(userGuid, httpContext.RequestAborted) is { } user)
        {
            httpContext.Features.Set(user with { DirectScope = options.Value.Direct.ScopeFor(user) });
            context.Succeed(requirement);
        }
    }
}

internal static class ChatUserHttpContextExtensions
{
    /// <summary>当前员工。只在要求了 <see cref="ActiveChatUserRequirement"/> 的接口里能取到。</summary>
    public static ChatUser GetChatUser(this HttpContext context) =>
        context.Features.Get<ChatUser>() ?? throw new InvalidOperationException("这个接口没有要求群聊权限。");
}

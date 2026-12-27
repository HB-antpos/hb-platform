using System.Net.Http.Json;
using BlazorApp.Api.Features.Chat;
using Microsoft.Extensions.Options;

namespace BlazorApp.Api.Features.EmployeeAvatars;

/// <summary>问群聊服务：这个人能不能和那个人私聊。规则只有群聊服务那一份，这里不另写。</summary>
public interface IChatReachChecker
{
    /// <summary>群聊服务没配、连不上或还没更新时返回 false。</summary>
    Task<bool> CanReachAsync(string userGuid, string targetUserGuid, CancellationToken cancellationToken);
}

internal sealed class ChatReachChecker(
    IHttpClientFactory httpClientFactory, IOptionsMonitor<ChatServiceOptions> options, ILogger<ChatReachChecker> logger) : IChatReachChecker
{
    internal sealed record Reply(bool Allowed);

    public async Task<bool> CanReachAsync(string userGuid, string targetUserGuid, CancellationToken cancellationToken)
    {
        var current = options.CurrentValue;
        if (!current.IsConfigured)
        {
            return false;
        }

        try
        {
            using var request = new HttpRequestMessage(
                HttpMethod.Post, $"{current.BaseUrl!.Trim().TrimEnd('/')}/internal/can-reach")
            {
                Content = JsonContent.Create(new { userGuid, targetUserGuid }),
            };
            request.Headers.TryAddWithoutValidation(ChatPunchChangeNotifier.InternalKeyHeader, current.InternalKey!.Trim());
            using var response = await httpClientFactory.CreateClient(ChatPunchChangeNotifier.HttpClientName)
                .SendAsync(request, cancellationToken);
            return response.IsSuccessStatusCode
                && await response.Content.ReadFromJsonAsync<Reply>(cancellationToken) is { Allowed: true };
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex)
        {
            // 只记异常类型：异常内容会带内网地址。
            logger.LogWarning("没能向群聊服务确认能否私聊: {ErrorType}", ex.GetType().Name);
            return false;
        }
    }
}

using BlazorApp.Api.Features.Notifications;
using BlazorApp.Shared.Models;

namespace BlazorApp.Api.Features.Chat;

public interface IChatPushService
{
    /// <exception cref="ArgumentException">标题、正文、跳转参数为空或超长。</exception>
    Task<ChatPushResult> SendAsync(ChatPushRequest request, CancellationToken cancellationToken);
}

/// <summary>
/// 替群聊服务发系统推送。推给谁、免打扰、频率都由群聊服务决定，这里只负责排进现有的推送队列。
/// 类型固定为群聊，群聊服务不能借它发别的通知。
/// </summary>
internal sealed class ChatPushService(IPushOnlyNotificationPublisher publisher) : IChatPushService
{
    internal const int MaxUsers = 500;
    internal const string CreatedBy = "ChatService";

    public async Task<ChatPushResult> SendAsync(ChatPushRequest request, CancellationToken cancellationToken)
    {
        var result = await publisher.PublishPushOnlyAsync(
            new NotificationPublishRequest
            {
                Type = AppNotificationTypes.ChatMessage,
                Title = request.Title ?? string.Empty,
                Body = request.Body ?? string.Empty,
                Audience = new NotificationAudience { UserGuids = request.UserGuids ?? [] },
                Priority = request.HighPriority ? AppNotificationPriorities.High : AppNotificationPriorities.Normal,
                Data = request.Data,
                // 加前缀，避免和主后台自己的幂等键撞上。
                DedupeKey = string.IsNullOrWhiteSpace(request.DedupeKey) ? null : $"chat:{request.DedupeKey.Trim()}",
                ExpiresAtUtc = ToUtc(request.ExpiresAtUtc),
                CreatedBy = CreatedBy,
            },
            cancellationToken
        );
        return new ChatPushResult(result.DeviceCount, result.Deduplicated);
    }

    /// <summary>约定传 UTC；没带时区标记的也当 UTC，不能按服务器本地时间换算。</summary>
    private static DateTime? ToUtc(DateTime? value) => value switch
    {
        null => null,
        { Kind: DateTimeKind.Unspecified } => DateTime.SpecifyKind(value.Value, DateTimeKind.Utc),
        _ => value.Value.ToUniversalTime(),
    };
}

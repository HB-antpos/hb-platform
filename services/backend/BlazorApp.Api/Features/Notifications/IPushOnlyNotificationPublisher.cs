namespace BlazorApp.Api.Features.Notifications;

/// <summary>
/// 只发系统推送、不进收件箱、不走实时通道的发布入口，目前只给群聊用（群聊自己有未读数和实时通道）。
/// 与 <see cref="INotificationPublisher"/> 分开，是为了让现有通知的行为一个字段都不变。
/// </summary>
public interface IPushOnlyNotificationPublisher
{
    Task<PushOnlyPublishResult> PublishPushOnlyAsync(
        NotificationPublishRequest request,
        CancellationToken cancellationToken = default
    );
}

/// <param name="DeviceCount">排进发送队列的手机数；为 0 时没有写入任何记录。</param>
/// <param name="Deduplicated">幂等键已存在，本次没有再发。</param>
public sealed record PushOnlyPublishResult(int DeviceCount, bool Deduplicated);

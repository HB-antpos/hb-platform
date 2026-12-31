using System.Windows.Media;
using Hbpos.Contracts.ScreenMessages;

namespace Hbpos.Client.Wpf.Services;

/// <summary>一次轮询的结果。Changed 为 false 时 Messages 为空，屏幕上已有的消息保持不动。</summary>
public sealed record ScreenMessagePollResult(
    bool Changed,
    IReadOnlyList<PosScreenMessageDto> Messages,
    DateTimeOffset? ServerTimeUtc);

public enum ScreenMessageAckOutcome
{
    /// <summary>服务端已记下回执。</summary>
    Acked,

    /// <summary>服务端说这条消息已经不在了（撤回 / 过期），卡片直接撤掉。</summary>
    Gone,

    /// <summary>网络不通或服务端出错：卡片保留，由收银员稍后再按一次。</summary>
    Failed
}

public interface IScreenMessageService
{
    /// <summary>
    /// 拉取本机应显示的消息。设备还没认证时不发请求、返回 null。
    /// 请求失败抛异常：调用方只记日志，屏幕上已有的消息不清空。
    /// </summary>
    Task<ScreenMessagePollResult?> PollAsync(CancellationToken cancellationToken = default);

    /// <summary>确认一条消息；不抛异常，失败以 <see cref="ScreenMessageAckOutcome.Failed"/> 返回，不自动重试。</summary>
    Task<ScreenMessageAckOutcome> AckAsync(
        string messageId,
        string? cashierId,
        string? cashierName,
        int minimizeCount,
        CancellationToken cancellationToken = default);

    /// <summary>下载并解码一张消息图片；失败返回 null（界面显示占位，不影响确认）。</summary>
    Task<ImageSource?> LoadImageAsync(PosScreenMessageImageDto image, CancellationToken cancellationToken = default);
}

/// <summary>
/// 收银屏消息的业务编排：记住上次的列表指纹、拼确认回执、下载图片。
/// 显示规则在 <see cref="ScreenMessageBoard"/>，界面状态在 ScreenMessageViewModel。
/// </summary>
public sealed class ScreenMessageService(
    IScreenMessageApiClient apiClient,
    IScreenMessageImageLoader imageLoader,
    DeviceAuthorizationState deviceAuthorization,
    IAppVersionProvider? appVersionProvider = null,
    IBalloonBookingService? balloonBookings = null,
    TimeProvider? timeProvider = null) : IScreenMessageService
{
    // 进程启动后第一次拉取用空指纹，保证重启后屏幕上的消息能重新弹出来。
    private string _knownHash = string.Empty;

    public async Task<ScreenMessagePollResult?> PollAsync(CancellationToken cancellationToken = default)
    {
        if (deviceAuthorization.Current is null)
        {
            // 设备还没认证（未注册 / 启动早期）：请求一定会被拒绝，不发。
            return null;
        }

        // 充气预定搭同一趟轮询拉，不另开一条线。
        var includeBookings = balloonBookings?.IsEnabled == true;
        var requestedAt = (timeProvider ?? TimeProvider.System).GetUtcNow();
        var requestHash = Volatile.Read(ref _knownHash);
        var sync = await apiClient.GetPendingAsync(requestHash, includeBookings, cancellationToken).ConfigureAwait(false);
        DateTimeOffset? serverTime = sync.ServerTimeUtc == default ? null : sync.ServerTimeUtc;
        if (balloonBookings is not null)
        {
            if (includeBookings)
            {
                // 预定没存成时抛异常，下面的指纹就不更新：下一轮重新拉整份，不会漏掉。
                await balloonBookings.AcceptServerListAsync(
                    sync.Changed ? sync.Bookings : null,
                    requestedAt,
                    serverTime,
                    cancellationToken).ConfigureAwait(false);
            }

            // 开关刚关掉时，之前没传完的操作也要传完。
            balloonBookings.SyncInBackground();
        }

        if (!sync.Changed)
        {
            return new ScreenMessagePollResult(false, [], serverTime);
        }

        Volatile.Write(ref _knownHash, sync.Hash ?? string.Empty);
        return new ScreenMessagePollResult(true, sync.Messages ?? [], serverTime);
    }

    public async Task<ScreenMessageAckOutcome> AckAsync(
        string messageId,
        string? cashierId,
        string? cashierName,
        int minimizeCount,
        CancellationToken cancellationToken = default)
    {
        try
        {
            var request = new PosScreenMessageAckRequest(
                NullIfBlank(cashierId),
                NullIfBlank(cashierName),
                Math.Max(0, minimizeCount),
                appVersionProvider?.CurrentVersion);
            var result = await apiClient.AckAsync(messageId, request, cancellationToken).ConfigureAwait(false);
            return result is null ? ScreenMessageAckOutcome.Gone : ScreenMessageAckOutcome.Acked;
        }
        catch (Exception ex)
        {
            // 断网、超时、服务端 5xx 都按「没确认上」处理：卡片保留，由收银员稍后再按一次。
            ConsoleLog.Write("ScreenMessage", $"ack failed id={messageId} error={ex.GetType().Name}");
            return ScreenMessageAckOutcome.Failed;
        }
    }

    public Task<ImageSource?> LoadImageAsync(
        PosScreenMessageImageDto image,
        CancellationToken cancellationToken = default) =>
        imageLoader.LoadAsync(image, cancellationToken);

    private static string? NullIfBlank(string? value) =>
        string.IsNullOrWhiteSpace(value) ? null : value.Trim();
}

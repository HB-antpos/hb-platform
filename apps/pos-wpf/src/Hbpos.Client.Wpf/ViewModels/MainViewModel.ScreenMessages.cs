using Hbpos.Client.Wpf.Services;

namespace Hbpos.Client.Wpf.ViewModels;

/// <summary>
/// 收银屏消息：总部 / 店长在员工 App 里发给本店收银设备的文字和图片。
/// 主界面只做两件事：把界面状态交给主窗口绑定，以及搭连通性探测的节拍去拉取。
/// 显示规则在 <see cref="ScreenMessageBoard"/>，界面状态在 <see cref="ScreenMessageViewModel"/>。
/// </summary>
public sealed partial class MainViewModel
{
    private ScreenMessageViewModel? _screenMessages;
    private int _screenMessagePollFailing;

    /// <summary>主窗口里大卡片与底部消息条的数据来源；未配置（部分测试）时为 null，两处都不显示。</summary>
    public ScreenMessageViewModel? ScreenMessages => _screenMessages;

    /// <summary>注入收银屏消息界面状态；与 ConfigurePosSettings 一样由组合根在创建后调用。</summary>
    internal void ConfigureScreenMessages(ScreenMessageViewModel? screenMessages)
    {
        _screenMessages = screenMessages;
        OnPropertyChanged(nameof(ScreenMessages));
    }

    /// <summary>
    /// 挂在连通性探测流程里拉取收银屏消息：营业时间每 15 秒一拍，夜间随探测一起放慢；停在登录页也照常拉。
    /// 失败只记日志（连续失败只记第一次），屏幕上已有的消息保持不动，也不影响心跳和后面的同步。
    /// </summary>
    private async Task TrySyncScreenMessagesAsync(CancellationToken cancellationToken)
    {
        if (_screenMessages is null || IsLifetimeEnding)
        {
            return;
        }

        try
        {
            await _screenMessages.PollAsync(cancellationToken);
            if (Interlocked.Exchange(ref _screenMessagePollFailing, 0) == 1)
            {
                ConsoleLog.Write("ScreenMessage", "poll recovered");
            }
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested || IsLifetimeEnding)
        {
            // 关闭时的预期取消。
        }
        catch (Exception ex)
        {
            if (Interlocked.Exchange(ref _screenMessagePollFailing, 1) == 0)
            {
                ConsoleLog.Write("ScreenMessage", $"poll failed error={ex.GetType().Name}");
            }
        }
    }
}

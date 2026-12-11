namespace Hbpos.Client.Wpf.Models;

/// <summary>
/// 收银机当前的联网状态。离线分两种，能用的付款方式不一样：
/// 服务器断开时本机直连的刷卡机（Zeller、Square 直连）还能刷；没有网络时只剩现金和手动刷卡。
/// </summary>
public enum PosLinkState
{
    // 特意不占用 0：没赋值的默认值不能被当成「在线」（测试里的空实现代理会返回默认值）。

    /// <summary>我们的服务器连得上。</summary>
    Online = 1,

    /// <summary>设备有网络，但连不上我们的服务器。</summary>
    ServerUnreachable = 2,

    /// <summary>设备本身没有网络。</summary>
    NoNetwork = 3
}

public static class PosLinkStateExtensions
{
    /// <summary>状态栏上显示的联网状态文案键：离线分开写「服务器断开」和「没有网络」。</summary>
    public static string ToStatusTextKey(this PosLinkState state) => state switch
    {
        PosLinkState.Online => "pos.status.online",
        PosLinkState.NoNetwork => "pos.status.noNetwork",
        _ => "pos.status.serverUnreachable"
    };
}

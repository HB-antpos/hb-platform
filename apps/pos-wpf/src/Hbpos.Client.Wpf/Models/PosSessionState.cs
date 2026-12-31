namespace Hbpos.Client.Wpf.Models;

using Hbpos.Contracts.Cashiers;

public sealed record PosSessionState(
    string SystemName,
    string StoreCode,
    string StoreName,
    string DeviceCode,
    string CashierId,
    string CashierName,
    bool IsOnline,
    int PendingSyncCount,
    CashierSessionDto? CashierSession = null)
{
    /// <summary>
    /// 设备本身有没有网络。只在 <see cref="IsOnline"/> 为 false 时有意义：服务器探测失败后才去测一次。
    /// 默认 true（没测过就不说「没有网络」），所以其余构造会话的地方都不用改。
    /// </summary>
    public bool IsNetworkAvailable { get; init; } = true;

    /// <summary>联网三态：服务器连得上一律算在线；连不上时再看设备有没有网络。</summary>
    public PosLinkState LinkState => IsOnline
        ? PosLinkState.Online
        : IsNetworkAvailable ? PosLinkState.ServerUnreachable : PosLinkState.NoNetwork;
}

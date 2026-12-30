using System.Net.NetworkInformation;
using Hbpos.Client.Wpf.Services.NetworkDiagnostics;

namespace Hbpos.Client.Wpf.Services;

/// <summary>设备本身有没有网络（能不能连到外网），与「我们的服务器通不通」分开判断。</summary>
public interface IDeviceNetworkStatus
{
    Task<bool> HasNetworkAsync(CancellationToken cancellationToken = default);
}

/// <summary>
/// 只在服务器探测失败后才调用：先看有没有启用的网卡，再对几个公共地址各做一次 TCP 连接，任意一个连上就算有网络。
/// 不用 Windows 自带的「是否已联网」：门店路由器挡掉微软探测地址时它会误报没有网络，直连的刷卡机就被白白禁用。
/// 只建立连接、不发送任何数据。
/// </summary>
public sealed class DeviceNetworkStatus(INetworkProbe probe, Func<bool>? hasActiveInterface = null) : IDeviceNetworkStatus
{
    // 单个地址最多等 3 秒；几个地址同时连，所以整体也最多多等 3 秒（服务器探测本身已等过最多 8 秒）。
    internal static readonly TimeSpan ProbeTimeout = TimeSpan.FromSeconds(3);

    // 两家公共 DNS 的 443 和 53 端口：分属不同运营商，其中一家被挡或故障也不会误判。
    internal static readonly (string Address, int Port)[] Targets =
    [
        ("1.1.1.1", 443),
        ("8.8.8.8", 443),
        ("1.1.1.1", 53),
        ("8.8.8.8", 53)
    ];

    public async Task<bool> HasNetworkAsync(CancellationToken cancellationToken = default)
    {
        if (!HasActiveInterface())
        {
            return false;
        }

        var pending = Targets
            .Select(target => ConnectSafeAsync(target.Address, target.Port, cancellationToken))
            .ToList();
        while (pending.Count > 0)
        {
            var finished = await Task.WhenAny(pending);
            pending.Remove(finished);
            if (await finished)
            {
                // 其余连接各自在超时内结束；ConnectSafeAsync 不会抛出，不用再等它们。
                return true;
            }
        }

        cancellationToken.ThrowIfCancellationRequested();
        return false;
    }

    private bool HasActiveInterface()
    {
        try
        {
            return (hasActiveInterface ?? NetworkInterface.GetIsNetworkAvailable)();
        }
        catch (Exception ex) when (ex is not OutOfMemoryException and not StackOverflowException)
        {
            // 读不到网卡状态不等于没有网络，交给下面的实际连接去判断。
            return true;
        }
    }

    private async Task<bool> ConnectSafeAsync(string address, int port, CancellationToken cancellationToken)
    {
        try
        {
            return !(await probe.ConnectAsync(address, port, ProbeTimeout, cancellationToken)).Failed;
        }
        catch (Exception ex) when (ex is not OutOfMemoryException and not StackOverflowException)
        {
            // 取消或意外错误都按「这个地址没连上」算；是否取消由调用方在全部失败后统一判断。
            return false;
        }
    }
}

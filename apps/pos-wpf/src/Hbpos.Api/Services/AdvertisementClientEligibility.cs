using Hbpos.Contracts.Devices;

namespace Hbpos.Api.Services;

/// <summary>
/// 哪些收银端可以下发客显广告。
/// 关键规则：平板（安卓 / iPad）一律下发；Windows 收银机（WPF）只有登记表里上报的版本不低于
/// <see cref="MinimumWindowsClientVersion"/> 才下发。1.0.120 起 WPF 客显视频改用原生播放（#1638），
/// 更早的版本播视频不稳，所以旧版 WPF 不发广告——它拿到空列表会清空广告位，不需要升级客户端。
/// </summary>
public static class AdvertisementClientEligibility
{
    public static readonly Version MinimumWindowsClientVersion = new(1, 0, 120);

    /// <param name="registeredDeviceSystem">登记表里的设备系统；登记表优先，claims 里的只作兜底。</param>
    /// <param name="claimDeviceSystem">设备令牌里的设备系统。</param>
    /// <param name="registeredAppVersion">心跳写入登记表的应用版本。</param>
    public static bool IsEligible(
        string? registeredDeviceSystem,
        string? claimDeviceSystem,
        string? registeredAppVersion)
    {
        var deviceSystem = string.IsNullOrWhiteSpace(registeredDeviceSystem)
            ? claimDeviceSystem
            : registeredDeviceSystem;
        if (!string.Equals(deviceSystem?.Trim(), DeviceSystems.Windows, StringComparison.OrdinalIgnoreCase))
        {
            return true;
        }

        // Windows 拿不到版本（没登记、没上报、开发构建 0.0.0-local）一律当旧版，宁可少播也不给旧版发视频。
        var version = ParseVersion(registeredAppVersion);
        return version is not null && version >= MinimumWindowsClientVersion;
    }

    internal static Version? ParseVersion(string? value)
    {
        var candidate = value?.Trim();
        if (string.IsNullOrEmpty(candidate))
        {
            return null;
        }

        // 只取数字段：兼容 "1.0.120-beta"、"1.0.120+abc"、"1.0.120 (5)" 这类带后缀的写法。
        var end = candidate.IndexOfAny(['-', '+', ' ', '(']);
        if (end >= 0)
        {
            candidate = candidate[..end];
        }

        return Version.TryParse(candidate, out var parsed) ? parsed : null;
    }
}

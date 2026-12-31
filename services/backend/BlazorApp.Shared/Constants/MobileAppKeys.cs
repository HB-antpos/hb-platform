namespace BlazorApp.Shared.Constants;

/// <summary>
/// 服务端受控的移动应用数据分区键。外部 webhook 只能通过已配置的 EAS project 映射获得该值。
/// </summary>
public static class MobileAppKeys
{
    public const string Mobile = "mobile";

    public const string PosHandheld = "pos-handheld";

    /// <summary>
    /// HB POS 大屏收银（EAS 项目 hb-pos-ipad）。这里只用于安卓平板 APK 构建的登记、列表与下载，
    /// 以及安卓 Pad POS 原生最低构建号策略读取最新严格公开包；
    /// OTA 登记、OTA 发布事实与更新策略仍只认 Mobile / PosHandheld（各调用点显式限制），
    /// iPad 的 OTA 走独立的 PosIpadOta* 表，不经过本分区键。
    /// </summary>
    public const string PosIpad = "pos-ipad";

    public static bool TryNormalize(string? value, out string normalized)
    {
        var candidate = (value ?? string.Empty).Trim();
        if (string.Equals(candidate, Mobile, StringComparison.OrdinalIgnoreCase))
        {
            normalized = Mobile;
            return true;
        }

        if (string.Equals(candidate, PosHandheld, StringComparison.OrdinalIgnoreCase))
        {
            normalized = PosHandheld;
            return true;
        }

        if (string.Equals(candidate, PosIpad, StringComparison.OrdinalIgnoreCase))
        {
            normalized = PosIpad;
            return true;
        }

        normalized = string.Empty;
        return false;
    }

    public static bool TryNormalizeOrLegacyMobile(string? value, out string normalized)
    {
        if (string.IsNullOrWhiteSpace(value))
        {
            normalized = Mobile;
            return true;
        }

        return TryNormalize(value, out normalized);
    }
}

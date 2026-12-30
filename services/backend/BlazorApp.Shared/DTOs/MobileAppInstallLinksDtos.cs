namespace BlazorApp.Shared.DTOs;

/// <summary>
/// 移动端「App 安装」页：员工 App 两端、安卓平板 POS、WPF 收银端的最新正式版本及安装地址，
/// 任一项暂无可下载版本时为 null。
/// </summary>
public sealed class MobileAppInstallLinksDto
{
    public MobileAppInstallIosDto? Ios { get; init; }
    public MobileAppInstallAndroidDto? Android { get; init; }
    /// <summary>安卓平板大屏收银（EAS 项目 hb-pos-ipad）的 production APK。</summary>
    public MobileAppInstallAndroidDto? AndroidTablet { get; init; }
    /// <summary>WPF 收银端：生产更新策略当前指向的安装程序。</summary>
    public MobileAppInstallWpfDto? Wpf { get; init; }
}

public sealed class MobileAppInstallWpfDto
{
    public string Version { get; init; } = string.Empty;
    /// <summary>该版本安装程序的直接地址（COS）；客户端优先展示匿名稳定入口，连本机调试后端时退回这里。</summary>
    public string DownloadUrl { get; init; } = string.Empty;
    public long FileSize { get; init; }
    public DateTime PublishedAt { get; init; }
}

public sealed class MobileAppInstallIosDto
{
    public string Version { get; init; } = string.Empty;
    public string BuildNumber { get; init; } = string.Empty;
    public string AppStoreUrl { get; init; } = string.Empty;
    public DateTime AppleVerifiedAtUtc { get; init; }
}

public sealed class MobileAppInstallAndroidDto
{
    public string EasBuildId { get; init; } = string.Empty;
    public string? AppVersion { get; init; }
    public string? AppBuildVersion { get; init; }
    /// <summary>本次构建的直接下载地址：优先腾讯云镜像，其次 EAS 产物；客户端可再换成稳定入口。</summary>
    public string DownloadUrl { get; init; } = string.Empty;
    public long? ArtifactSize { get; init; }
    public DateTime? CompletedAt { get; init; }
}

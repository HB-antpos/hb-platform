namespace BlazorApp.Api.Services;

public sealed class RemoteMaintenanceOptions
{
    public const string SectionName = "RemoteMaintenance";

    public bool Enabled { get; set; }
    public string IdServer { get; set; } = "hotbargain.vip:21116";
    public string RelayServer { get; set; } = "hotbargain.vip:21117";
    public string PublicKey { get; set; } = string.Empty;
    public string? ArtifactRootPath { get; set; }
    public RemoteMaintenanceArtifactOptions RustdeskArtifact { get; set; } = new();
    public RemoteMaintenanceArtifactOptions StatusAgentArtifact { get; set; } = new();
    /// <summary>
    /// 安卓平板 POS（设备系统 AndroidTablet）用的定制版 RustDesk APK；可选。
    /// 没配或不完整时只影响安卓接口，Windows 的 manifest / prepare / commit / 下载完全不受影响。
    /// </summary>
    public RemoteMaintenanceAndroidArtifactOptions? AndroidRustdeskArtifact { get; set; }
    /// <summary>
    /// 公司版 RustDesk 试点安装包；可选。只有设备管家策略里「RustDesk 试点门店」的受管平板会装它，
    /// 其余平板和收银 App 引导安装仍用 <see cref="AndroidRustdeskArtifact"/>。versionCode 不高于正式包时不生效。
    /// </summary>
    public RemoteMaintenanceAndroidArtifactOptions? AndroidRustdeskPilotArtifact { get; set; }
    /// <summary>
    /// 安卓平板 POS 登记 RustDesk ID / 固定密码并进公司地址簿的总开关，默认关。
    /// 关闭时 android-register 拒绝登记，地址簿不出安卓行；Windows 远程维护不受影响。
    /// </summary>
    public bool AndroidRegistrationEnabled { get; set; }
    public string InterApiKey { get; set; } = string.Empty;
    public int OnlineThresholdSeconds { get; set; } = 60;
    public int HeartbeatMinIntervalSeconds { get; set; } = 10;
    public int MaxPageSize { get; set; } = 100;
    public string? HeartbeatBaseUrl { get; set; }
}

public sealed class RemoteMaintenanceArtifactOptions
{
    public string Version { get; set; } = string.Empty;
    public string FileName { get; set; } = string.Empty;
    public string Path { get; set; } = string.Empty;
    public string Sha256 { get; set; } = string.Empty;
    public long SizeBytes { get; set; }
}

public sealed class RemoteMaintenanceAndroidArtifactOptions
{
    /// <summary>中心下发版本，如 1.4.9-hb1。</summary>
    public string Version { get; set; } = string.Empty;
    /// <summary>APK 内 versionCode，平板据此判断是否需要升级。</summary>
    public long VersionCode { get; set; }
    /// <summary>APK 内 versionName（上游版本号），如 1.4.9。</summary>
    public string VersionName { get; set; } = string.Empty;
    public string FileName { get; set; } = string.Empty;
    public string Path { get; set; } = string.Empty;
    public string Sha256 { get; set; } = string.Empty;
    public long SizeBytes { get; set; }
    /// <summary>必须等于 com.hbweb.rustdesk，否则视为未就绪（防止误配成上游 RustDesk 包）。</summary>
    public string PackageName { get; set; } = string.Empty;
    /// <summary>APK 签名证书 SHA-256（64 位十六进制，可带冒号），平板安装前核对签名。</summary>
    public string SigningCertificateSha256 { get; set; } = string.Empty;
}

public sealed record RemoteMaintenanceArtifactFile(
    string Kind,
    string FileName,
    string Path,
    long SizeBytes,
    string Sha256);

public sealed record RemoteMaintenanceResult<T>(
    bool Success,
    T? Data,
    string? Code = null,
    string? Message = null)
{
    public static RemoteMaintenanceResult<T> Ok(T value) => new(true, value);
    public static RemoteMaintenanceResult<T> Fail(string code, string message) =>
        new(false, default, code, message);
}

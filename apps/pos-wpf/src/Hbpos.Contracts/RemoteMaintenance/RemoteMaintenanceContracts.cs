namespace Hbpos.Contracts.RemoteMaintenance;

public sealed record RemoteMaintenancePrepareRequest(Guid OperationId, string ComputerName);

public sealed record RemoteMaintenanceCommitRequest(
    Guid OperationId,
    string RustdeskId,
    string ClientVersion,
    string Password);

public sealed record RemoteMaintenancePrepareResponse(
    Guid OperationId,
    Guid DeviceId,
    RemoteMaintenanceClientConfig Config,
    RemoteMaintenanceManifest ArtifactManifest);

public sealed record RemoteMaintenanceCommitResponse(
    Guid DeviceId,
    string MonitorToken,
    string HeartbeatUrl);

public sealed record RemoteMaintenanceClientConfig(
    string IdServer,
    string RelayServer,
    string PublicKey);

public sealed record RemoteMaintenanceManifest(
    string IdServer,
    string RelayServer,
    string PublicKey,
    RemoteMaintenanceArtifact Rustdesk,
    RemoteMaintenanceArtifact StatusAgent);

public sealed record RemoteMaintenanceArtifact(
    string Version,
    string FileName,
    string DownloadUrl,
    string Sha256,
    long SizeBytes);

/// <summary>
/// 安卓平板 POS 登记公司版 RustDesk 的 ID 与固定密码（转发中心 android-register）。
/// 同一 OperationId 重放须用同一密码；换 OperationId 会覆盖旧密码与 monitor token。响应沿用 <see cref="RemoteMaintenanceCommitResponse"/>。
/// </summary>
public sealed record RemoteMaintenanceAndroidRegisterRequest(
    Guid OperationId,
    string RustdeskId,
    string ClientVersion,
    string Password,
    string DeviceModel);

/// <summary>
/// 安卓平板 POS 上报 RustDesk 状态。POS API 用 MonitorToken 作为 Bearer 转发到中心 devices/{DeviceId}/heartbeat；
/// Sequence 必须严格递增，ServiceStatus 取 running / stopped / notInstalled 等中心约定值。
/// </summary>
public sealed record RemoteMaintenanceAndroidHeartbeatRequest(
    Guid DeviceId,
    string MonitorToken,
    long Sequence,
    string ClientVersion,
    string ServiceStatus);

/// <summary>安卓平板 POS 拉取的 RustDesk 服务器配置与 APK 信息（中心 android-client 的转发结果）。</summary>
public sealed record RemoteMaintenanceAndroidClientResponse(
    string IdServer,
    string RelayServer,
    string PublicKey,
    RemoteMaintenanceAndroidArtifact Artifact);

/// <summary>
/// 定制版 RustDesk 安卓 APK 元数据。Sha256 为小写十六进制；SigningCertificateSha256 为大写十六进制、无冒号；
/// 经 POS API 返回时 DownloadUrl 是相对 POS API 的路径 api/remote-maintenance/artifacts/rustdesk-android。
/// </summary>
public sealed record RemoteMaintenanceAndroidArtifact(
    string Version,
    long VersionCode,
    string VersionName,
    string FileName,
    string Sha256,
    long SizeBytes,
    string PackageName,
    string SigningCertificateSha256,
    string DownloadUrl);

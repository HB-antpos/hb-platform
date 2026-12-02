using System.Text.Json.Serialization;

namespace BlazorApp.Shared.DTOs;

public static class AppUpdateApps
{
    public const string MobileIos = "mobile-ios";
    public const string MobileAndroid = "mobile-android";
    public const string PosIpad = "pos-ipad";
    public const string PosHandheld = "pos-handheld";

    /// <summary>
    /// 安卓 Pad POS（EAS 项目 hb-pos-ipad 的安卓 APK）原生最低构建号策略的 PolicyKey，
    /// 与 Mobile 安卓共用 MobileAndroidNativeUpdatePolicy 表、按 PolicyKey 隔离。
    /// </summary>
    public const string PosIpadAndroid = "pos-ipad-android";
}

public static class AppUpdateStates
{
    public const string None = "none";
    public const string Optional = "optional";
    public const string Required = "required";
}

public static class AppUpdatePolicyErrorCodes
{
    public const string VersionRequired = "APP_UPDATE_POLICY_VERSION_REQUIRED";
    public const string VersionConflict = "APP_UPDATE_POLICY_VERSION_CONFLICT";
}

public static class PosHandheldUpdateLanes
{
    public const string AndroidNative = "android-native";
    public const string IosNative = "ios-native";
    public const string AndroidOta = "android-ota";
    public const string IosOta = "ios-ota";

    public static readonly string[] All =
        [AndroidNative, IosNative, AndroidOta, IosOta];
}

public static class PosHandheldUpdatePolicyErrorCodes
{
    public const string LaneInvalid = "POS_HANDHELD_UPDATE_LANE_INVALID";
    public const string CandidateRequired = "POS_HANDHELD_UPDATE_CANDIDATE_REQUIRED";
    public const string CandidateInvalid = "POS_HANDHELD_UPDATE_CANDIDATE_INVALID";
    public const string CandidateFingerprintMismatch =
        "POS_HANDHELD_UPDATE_CANDIDATE_FINGERPRINT_MISMATCH";
    public const string OtaCandidateNotChannelHead =
        "POS_HANDHELD_OTA_CANDIDATE_NOT_CHANNEL_HEAD";
    public const string NativeMinimumInvalid = "POS_HANDHELD_NATIVE_MINIMUM_INVALID";
    public const string OtaMinimumNotAllowed = "POS_HANDHELD_OTA_MINIMUM_NOT_ALLOWED";
    public const string ReleaseMessageInvalid = "POS_HANDHELD_RELEASE_MESSAGE_INVALID";
}

public static class AppUpdateTargetScopes
{
    public const string All = "all";
    public const string Stores = "stores";

    /// <summary>按设备投放；目前只有安卓原生强制策略支持。</summary>
    public const string Devices = "devices";
}

public sealed class IosAppStoreReleaseCreateRequest
{
    public string App { get; set; } = string.Empty;
    public string AppStoreId { get; set; } = string.Empty;
    public string BuildNumber { get; set; } = string.Empty;
    public string Storefront { get; set; } = "au";
}

public sealed class IosAppStoreReleaseQuery
{
    public string? App { get; set; }
    public string? Storefront { get; set; } = "au";
}

public sealed class IosAppStoreReleaseDto
{
    public Guid Id { get; set; }
    public string App { get; set; } = string.Empty;
    public string AppStoreId { get; set; } = string.Empty;
    public string BundleIdentifier { get; set; } = string.Empty;
    public string Version { get; set; } = string.Empty;
    public string BuildNumber { get; set; } = string.Empty;
    public string Storefront { get; set; } = string.Empty;
    public string AppStoreUrl { get; set; } = string.Empty;
    public DateTime AppleVerifiedAtUtc { get; set; }
    public DateTime CreatedAt { get; set; }
    public string? CreatedBy { get; set; }
}

public class NativeUpdatePolicyRequest
{
    public long? ExpectedPolicyVersion { get; set; }
    public bool Enabled { get; set; }
    public Guid? ReleaseId { get; set; }
    public string? MinimumSupportedVersion { get; set; }
    public string? ReleaseMessage { get; set; }
}

public sealed class MobileIosNativeUpdatePolicyRequest : NativeUpdatePolicyRequest
{
    public int? MinimumSupportedBuildNumber { get; set; }
}

public sealed class PosIpadNativeUpdatePolicyRequest : NativeUpdatePolicyRequest
{
    public int? MinimumSupportedBuildNumber { get; set; }
    public string? TargetScope { get; set; } = AppUpdateTargetScopes.All;
    public List<string> TargetStoreGuids { get; set; } = new();
}

public sealed class NativeUpdatePolicyDto
{
    public Guid? Id { get; set; }
    public bool Enabled { get; set; }
    public long PolicyVersion { get; set; }
    public Guid? ReleaseId { get; set; }
    public string? LatestVersion { get; set; }
    public string? MinimumSupportedVersion { get; set; }
    public int? MinimumSupportedBuildNumber { get; set; }
    public string? AppStoreUrl { get; set; }
    public string? ReleaseMessage { get; set; }
    public string TargetScope { get; set; } = AppUpdateTargetScopes.All;
    public List<string> TargetStoreGuids { get; set; } = new();
    public DateTime? UpdatedAt { get; set; }
    public string? UpdatedBy { get; set; }
}

/// <summary>
/// 安卓原生最低构建号策略保存错误码（Mobile 安卓与安卓 Pad POS 共用；版本冲突沿用 <see cref="AppUpdatePolicyErrorCodes"/>）。
/// </summary>
public static class MobileAndroidNativeUpdatePolicyErrorCodes
{
    public const string ReleaseMessageTooLong = "RELEASE_MESSAGE_TOO_LONG";
    public const string MinimumBuildRequired = "MINIMUM_BUILD_REQUIRED";
    public const string MinimumBuildInvalid = "MINIMUM_BUILD_INVALID";
    public const string MinimumBuildAboveLatest = "MINIMUM_BUILD_ABOVE_LATEST";

    // 投放作用域（仅安卓 Pad POS 支持非 all）。
    public const string TargetScopeInvalid = "TARGET_SCOPE_INVALID";
    public const string TargetScopeNotSupported = "TARGET_SCOPE_NOT_SUPPORTED";
    public const string TargetStoresRequired = "TARGET_STORES_REQUIRED";
    public const string TargetStoresInvalid = "TARGET_STORES_INVALID";
    public const string TargetDevicesRequired = "TARGET_DEVICES_REQUIRED";
    public const string TargetDevicesInvalid = "TARGET_DEVICES_INVALID";
    public const string DeviceDbUnavailable = "TARGET_DEVICE_DB_UNAVAILABLE";

    public const string SaveFailed = "MOBILE_ANDROID_NATIVE_POLICY_SAVE_FAILED";
    public const string PosIpadAndroidSaveFailed = "POS_IPAD_ANDROID_NATIVE_POLICY_SAVE_FAILED";
}

public sealed class MobileAndroidNativeUpdatePolicyRequest
{
    public long? ExpectedPolicyVersion { get; set; }
    public bool Enabled { get; set; }
    public int? MinimumSupportedBuildNumber { get; set; }
    public string? ReleaseMessage { get; set; }

    /// <summary>
    /// 投放作用域 all / stores / devices。缺省（不传）= 保持策略当前的灰度范围，
    /// 这样还不认识作用域的旧管理页只改更新说明再保存时，不会把灰度中的强制安装悄悄放大到全量；
    /// 要改成全量必须显式传 all。没有现有策略时缺省等同 all。Mobile 安卓只接受 all。
    /// </summary>
    public string? TargetScope { get; set; }

    /// <summary>stores 作用域的目标门店 GUID。</summary>
    public List<string> TargetStoreGuids { get; set; } = new();

    /// <summary>devices 作用域的目标设备（POSM 设备注册 ID）。</summary>
    public List<int> TargetDeviceRegistrationIds { get; set; } = new();
}

/// <summary>
/// 管理端读取 / 保存后的安卓原生策略。可空字段显式输出 null，避免全局 WhenWritingNull 吞掉字段。
/// </summary>
public sealed class MobileAndroidNativeUpdatePolicyDto
{
    public bool Enabled { get; set; }

    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public int? MinimumSupportedBuildNumber { get; set; }

    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public string? ReleaseMessage { get; set; }

    public string TargetScope { get; set; } = AppUpdateTargetScopes.All;
    public List<string> TargetStoreGuids { get; set; } = new();
    public List<int> TargetDeviceRegistrationIds { get; set; } = new();

    /// <summary>
    /// 已选设备的可读信息（设备编号、门店、备注），供管理页直接显示，免得只看到一串注册 ID。
    /// 只在读到 / 保存后的响应里附带；设备库不可用或设备记录已不存在时，对应设备没有条目。
    /// </summary>
    public List<AndroidNativeTargetDeviceDto> TargetDevices { get; set; } = new();

    public long PolicyVersion { get; set; }

    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public DateTime? UpdatedAt { get; set; }

    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public string? UpdatedBy { get; set; }

    /// <summary>
    /// 当前公开 production 安卓包（与匿名 android-latest 同一筛选）；没有时为 null。
    /// </summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public MobileAndroidLatestBuildDto? LatestBuild { get; set; }
}

public sealed class AndroidNativeTargetDeviceDto
{
    public int DeviceRegistrationId { get; set; }
    public string SystemDeviceNumber { get; set; } = string.Empty;

    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public string? StoreCode { get; set; }

    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public string? Remarks { get; set; }
}

public sealed class MobileAndroidLatestBuildDto
{
    public string EasBuildId { get; set; } = string.Empty;

    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public string? AppVersion { get; set; }

    /// <summary>安卓 versionCode（表里是字符串，这里已解析为正整数）。</summary>
    public int AppBuildVersion { get; set; }

    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public DateTime? CompletedAt { get; set; }
}

/// <summary>
/// 匿名判定结果。state 只有 none / required；所有字段即使为 null 也必须输出。
/// </summary>
public sealed class MobileAndroidNativeUpdateDecisionDto
{
    public string State { get; set; } = AppUpdateStates.None;
    public string PolicyVersion { get; set; } = AppUpdateStates.None;

    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public int? MinimumSupportedBuildNumber { get; set; }

    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public string? LatestVersion { get; set; }

    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public int? LatestBuildNumber { get; set; }

    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public string? ReleaseMessage { get; set; }
}

public sealed class AppUpdateTargetStoreOptionDto
{
    public string StoreGuid { get; set; } = string.Empty;
    public string StoreCode { get; set; } = string.Empty;
    public string StoreName { get; set; } = string.Empty;
}

public sealed class NativeAppUpdateDecisionDto
{
    public string State { get; set; } = AppUpdateStates.None;
    public string PolicyVersion { get; set; } = AppUpdateStates.None;

    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public string? LatestVersion { get; set; }

    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public string? MinimumSupportedVersion { get; set; }

    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public string? AppStoreUrl { get; set; }

    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public string? ReleaseMessage { get; set; }
}

public sealed class PosIpadNativeDecisionRequest
{
    public string? StoreCode { get; set; }
    public string? Version { get; set; }
    public string? Build { get; set; }
}

/// <summary>
/// HB POS 大屏收银（同一个 hb-pos-ipad 项目）OTA 的平台维度：ios = iPad，android = 安卓平板。
/// EAS Update 按平台分别产出更新，所以发布、基线、覆盖都按平台隔离。
/// </summary>
public static class PosIpadOtaPlatforms
{
    public const string Ios = "ios";
    public const string Android = "android";

    /// <summary>
    /// 缺省（null / 空白）按 ios 处理，兼容平台维度上线前的调用方（旧发布脚本、旧后台页面）；
    /// 其他值只认 ios / android（忽略大小写），其余一律无效。
    /// </summary>
    public static bool TryNormalize(string? value, out string platform)
    {
        var trimmed = value?.Trim();
        if (string.IsNullOrEmpty(trimmed))
        {
            platform = Ios;
            return true;
        }

        platform = trimmed.ToLowerInvariant();
        return platform is Ios or Android;
    }
}

public sealed class PosIpadOtaReleaseCreateRequest
{
    /// <summary>ios / android；缺省 ios。</summary>
    public string? Platform { get; set; }
    public string UpdateGroupId { get; set; } = string.Empty;

    /// <summary>iOS 发布必填，安卓发布必须为空。</summary>
    public string? IosUpdateId { get; set; }

    /// <summary>安卓发布必填，iOS 发布必须为空。</summary>
    public string? AndroidUpdateId { get; set; }
    public string Channel { get; set; } = string.Empty;
    public string RuntimeVersion { get; set; } = string.Empty;
    public string? GitCommitHash { get; set; }
    public string? DashboardUrl { get; set; }
    public DateTime? PublishedAtUtc { get; set; }
    public bool IsRollback { get; set; }
    public Guid? RollbackOfReleaseId { get; set; }
}

public sealed class PosIpadOtaChannelPreflightRequest
{
    public string Channel { get; set; } = string.Empty;
}

public sealed class PosIpadOtaChannelPreflightDto
{
    public string Channel { get; set; } = string.Empty;
    public bool Available { get; set; }
}

public sealed class PosIpadOtaReleaseDto
{
    public Guid Id { get; set; }
    public string Environment { get; set; } = string.Empty;
    public string Platform { get; set; } = PosIpadOtaPlatforms.Ios;
    public string UpdateGroupId { get; set; } = string.Empty;
    public string? IosUpdateId { get; set; }
    public string? AndroidUpdateId { get; set; }
    public string Channel { get; set; } = string.Empty;
    public string RuntimeVersion { get; set; } = string.Empty;
    public string? GitCommitHash { get; set; }
    public string? DashboardUrl { get; set; }
    public DateTime PublishedAtUtc { get; set; }
    public bool IsRollback { get; set; }
    public Guid? RollbackOfReleaseId { get; set; }
    public DateTime CreatedAt { get; set; }
    public string? CreatedBy { get; set; }
}

public sealed class PosIpadOtaRolloutRequest
{
    public long? ExpectedPolicyVersion { get; set; }
    public bool Enabled { get; set; }
    public Guid? ReleaseId { get; set; }
    public bool ForceUpdate { get; set; }
    public string? TargetScope { get; set; } = AppUpdateTargetScopes.All;
    public List<string> TargetStoreGuids { get; set; } = new();
    public string? ReleaseMessage { get; set; }
}

public sealed class PosIpadOtaRolloutDto
{
    public Guid? Id { get; set; }
    public string Platform { get; set; } = PosIpadOtaPlatforms.Ios;
    public bool Enabled { get; set; }
    public long PolicyVersion { get; set; }
    public Guid? ReleaseId { get; set; }
    public bool ForceUpdate { get; set; }
    public string TargetScope { get; set; } = AppUpdateTargetScopes.All;
    public List<string> TargetStoreGuids { get; set; } = new();
    public string? ReleaseMessage { get; set; }
    public PosIpadOtaReleaseDto? Release { get; set; }
    public DateTime? UpdatedAt { get; set; }
    public string? UpdatedBy { get; set; }
}

public sealed class PosIpadOtaDecisionRequest
{
    public string? StoreCode { get; set; }

    /// <summary>设备认证里的系统设备编号（hbpos_device_code）；缺失时跳过设备覆盖层。</summary>
    public string? DeviceCode { get; set; }

    /// <summary>设备认证里的硬件识别码（hbpos_hardware_id）；缺失时跳过设备覆盖层。</summary>
    public string? HardwareId { get; set; }

    public string? RuntimeVersion { get; set; }
    public string? CurrentUpdateId { get; set; }
    public string? CurrentUpdateGroupId { get; set; }
}

public static class PosIpadOtaAssignmentTargetTypes
{
    public const string Store = "store";
    public const string Device = "device";
}

/// <summary>
/// 创建或修改 iPad OTA 覆盖。创建时 TargetType 与目标必填；修改时目标不可变，只认版本与投放方式字段。
/// </summary>
public sealed class PosIpadOtaAssignmentRequest
{
    public string? TargetType { get; set; }
    public string? StoreGuid { get; set; }
    public int? DeviceRegistrationId { get; set; }
    public Guid? ReleaseId { get; set; }
    public bool ForceUpdate { get; set; }
    public string? ReleaseMessage { get; set; }
    public string? Note { get; set; }
    public DateTime? ExpiresAtUtc { get; set; }
    public bool Enabled { get; set; } = true;

    /// <summary>修改 / 删除时必填：该覆盖行当前的 PolicyVersion，用于乐观并发。</summary>
    public long? ExpectedPolicyVersion { get; set; }
}

public sealed class PosIpadOtaAssignmentDto
{
    public Guid Id { get; set; }
    public string Platform { get; set; } = PosIpadOtaPlatforms.Ios;
    public string TargetType { get; set; } = PosIpadOtaAssignmentTargetTypes.Store;
    public string? StoreGuid { get; set; }
    public string? StoreCode { get; set; }
    public string? StoreName { get; set; }
    public int? DeviceRegistrationId { get; set; }
    public string? DeviceNumber { get; set; }
    public string? DeviceRemarks { get; set; }
    public string? DeviceAppVersion { get; set; }
    public bool Enabled { get; set; }
    public DateTime? ExpiresAtUtc { get; set; }
    public bool IsExpired { get; set; }
    public long PolicyVersion { get; set; }
    public Guid ReleaseId { get; set; }
    public PosIpadOtaReleaseDto? Release { get; set; }
    public bool ForceUpdate { get; set; }
    public string? ReleaseMessage { get; set; }
    public string? Note { get; set; }
    public DateTime? UpdatedAt { get; set; }
    public string? UpdatedBy { get; set; }
}

public sealed class PosIpadOtaTargetDeviceOptionDto
{
    public int DeviceRegistrationId { get; set; }
    public string SystemDeviceNumber { get; set; } = string.Empty;
    public string? StoreCode { get; set; }
    public string? StoreName { get; set; }
    public string? Remarks { get; set; }
    public string? AppVersion { get; set; }
    public bool IsOnline { get; set; }
    public DateTime? LastHeartbeatAt { get; set; }
}

public sealed class PosIpadOtaDecisionDto
{
    public string State { get; set; } = AppUpdateStates.None;
    public string PolicyVersion { get; set; } = AppUpdateStates.None;

    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public string? Channel { get; set; }

    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public string? RuntimeVersion { get; set; }

    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public string? IosUpdateId { get; set; }

    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public string? UpdateGroupId { get; set; }

    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public string? ReleaseMessage { get; set; }
}

/// <summary>
/// 安卓平板 OTA 决策。字段与 <see cref="PosIpadOtaDecisionDto"/> 一一对应，只是用 androidUpdateId 代替 iosUpdateId；
/// 单独成类是为了让 iPad 的七字段合同保持原样（POS API 与 App 都按字段集严格校验）。
/// </summary>
public sealed class PosIpadAndroidOtaDecisionDto
{
    public string State { get; set; } = AppUpdateStates.None;
    public string PolicyVersion { get; set; } = AppUpdateStates.None;

    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public string? Channel { get; set; }

    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public string? RuntimeVersion { get; set; }

    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public string? AndroidUpdateId { get; set; }

    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public string? UpdateGroupId { get; set; }

    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public string? ReleaseMessage { get; set; }
}

public sealed class PosHandheldNativeDecisionRequest
{
    public string? StoreCode { get; set; }
    public string? Platform { get; set; }
    public string? Version { get; set; }
    public string? Build { get; set; }
}

public sealed class PosHandheldNativeDecisionDto
{
    public string State { get; set; } = AppUpdateStates.None;
    public string PolicyVersion { get; set; } = AppUpdateStates.None;
    public string Platform { get; set; } = string.Empty;
    public bool Required { get; set; }

    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public string? LatestVersion { get; set; }

    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public string? LatestBuild { get; set; }

    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public string? MinimumSupportedVersion { get; set; }

    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public string? Distribution { get; set; }

    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public string? DownloadUrl { get; set; }

    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public long? FileSize { get; set; }

    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public string? Sha256 { get; set; }

    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public string? PackageName { get; set; }

    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public string? SigningCertificateSha256 { get; set; }

    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public string? BundleIdentifier { get; set; }

    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public string? AppStoreId { get; set; }

    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public string? ReleaseMessage { get; set; }
}

public sealed class PosHandheldOtaDecisionRequest
{
    public string? StoreCode { get; set; }
    public string? Platform { get; set; }
    public string? RuntimeVersion { get; set; }
    public string? CurrentUpdateId { get; set; }
    public string? CurrentUpdateGroupId { get; set; }
}

public sealed class PosHandheldOtaDecisionDto
{
    public string State { get; set; } = AppUpdateStates.None;
    public string PolicyVersion { get; set; } = AppUpdateStates.None;
    public string AppKey { get; set; } = "pos-handheld";

    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public string? ProjectName { get; set; }

    public string Platform { get; set; } = string.Empty;
    public bool Required { get; set; }

    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public string? Channel { get; set; }

    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public string? RuntimeVersion { get; set; }

    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public string? UpdateId { get; set; }

    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public string? UpdateGroupId { get; set; }

    [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
    public string? ReleaseMessage { get; set; }
}

public sealed class PosHandheldUpdatePolicyRequest
{
    public long? ExpectedPolicyVersion { get; set; }
    public bool Enabled { get; set; }
    public bool Required { get; set; }
    public Guid? CandidateId { get; set; }
    public string? MinimumSupportedVersion { get; set; }
    public int? MinimumSupportedBuildNumber { get; set; }
    public string? ReleaseMessage { get; set; }
}

public sealed class PosHandheldUpdatePolicyDto
{
    public Guid? Id { get; set; }
    public string Lane { get; set; } = string.Empty;
    public bool Managed { get; set; }
    public string Source { get; set; } = "legacy";
    public bool Enabled { get; set; }
    public bool Required { get; set; }
    public long PolicyVersion { get; set; }
    public Guid? CandidateId { get; set; }
    public bool CandidateValid { get; set; }
    public string? BlockedReason { get; set; }
    public PosHandheldUpdateCandidateDto? Candidate { get; set; }
    public string? MinimumSupportedVersion { get; set; }
    public int? MinimumSupportedBuildNumber { get; set; }
    public string? ReleaseMessage { get; set; }
    public DateTime? UpdatedAt { get; set; }
    public string? UpdatedBy { get; set; }
}

public sealed class PosHandheldUpdateCandidateDto
{
    public Guid Id { get; set; }
    public string Lane { get; set; } = string.Empty;
    public string Kind { get; set; } = string.Empty;
    public string Platform { get; set; } = string.Empty;
    public string ProjectName { get; set; } = string.Empty;
    public string? Profile { get; set; }
    public string? Version { get; set; }
    public string? BuildNumber { get; set; }
    public string? RuntimeVersion { get; set; }
    public string? Channel { get; set; }
    public string? UpdateId { get; set; }
    public string? UpdateGroupId { get; set; }
    public string? ArtifactUrl { get; set; }
    public long? FileSize { get; set; }
    public string? Sha256 { get; set; }
    public string? Distribution { get; set; }
    public string? PackageName { get; set; }
    public string? SigningCertificateSha256 { get; set; }
    public string? AppStoreId { get; set; }
    public string? BundleIdentifier { get; set; }
    public string? ReleaseMessage { get; set; }
    public Guid? ReleaseBatchId { get; set; }
    public bool Legacy { get; set; }
    public string? FactFingerprint { get; set; }
    public string? GitCommitHash { get; set; }
    public string? DashboardUrl { get; set; }
    public bool IsRollback { get; set; }
    public Guid? RollbackOfReleaseId { get; set; }
    public string? RegistrationSource { get; set; }
    public string? RegisteredBy { get; set; }
    public DateTime PublishedAtUtc { get; set; }
    public bool IsCurrentHead { get; set; }
    public bool Activatable { get; set; }
    public string? BlockedReason { get; set; }
}

public sealed class PosHandheldUpdatePolicyRevisionDto
{
    public Guid Id { get; set; }
    public string Lane { get; set; } = string.Empty;
    public long PolicyVersion { get; set; }
    public string Action { get; set; } = "save";
    public PosHandheldUpdatePolicyDto Snapshot { get; set; } = new();
    public DateTime CreatedAt { get; set; }
    public string? CreatedBy { get; set; }
}

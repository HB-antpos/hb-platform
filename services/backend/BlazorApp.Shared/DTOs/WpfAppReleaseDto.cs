namespace BlazorApp.Shared.DTOs
{
    public class WpfAppReleaseDto
    {
        public Guid Id { get; set; }
        public string Channel { get; set; } = string.Empty;
        public string Version { get; set; } = string.Empty;
        public string FileName { get; set; } = string.Empty;
        public long FileSize { get; set; }
        public string Sha256 { get; set; } = string.Empty;
        public string DownloadUrl { get; set; } = string.Empty;
        public string CosObjectKey { get; set; } = string.Empty;
        public string InstallerType { get; set; } = string.Empty;
        public string? InstallerArguments { get; set; }
        public string? ReleaseNotes { get; set; }
        public bool IsActive { get; set; }
        public bool IsCurrent { get; set; }
        public bool IsRollback { get; set; }
        public bool ForceUpdate { get; set; }
        public string? MinimumSupportedVersion { get; set; }
        public string? TargetVersion { get; set; }
        public string TargetScope { get; set; } = "all";
        public List<string> TargetStoreGuids { get; set; } = new();
        public List<int> TargetDeviceRegistrationIds { get; set; } = new();
        public List<WpfUpdateTargetStoreSummaryDto> TargetStoreSummaries { get; set; } = new();
        public List<WpfUpdateTargetDeviceSummaryDto> TargetDeviceSummaries { get; set; } = new();
        public DateTime? PolicyUpdatedAt { get; set; }
        public string? PolicyUpdatedBy { get; set; }
        public DateTime PublishedAt { get; set; }
        public DateTime CreatedAt { get; set; }
        public DateTime? UpdatedAt { get; set; }
    }

    public class WpfAppReleaseQuery
    {
        public int Page { get; set; } = 1;
        public int PageSize { get; set; } = 20;
        public string? Channel { get; set; } = "production";
        public bool IncludeDisabled { get; set; }
    }

    public class WpfAppReleaseCreateRequest
    {
        public string? Channel { get; set; } = "production";
        public string Version { get; set; } = string.Empty;
        public string FileName { get; set; } = string.Empty;
        public long FileSize { get; set; }
        public string Sha256 { get; set; } = string.Empty;
        public string? DownloadUrl { get; set; }
        // 中文注释：创建发布时服务端会忽略调用方传入的 CosObjectKey，并按 channel/version/fileName 自行生成确定性对象 key；保留字段仅用于兼容现有前端和调用方。
        public string? CosObjectKey { get; set; }
        public string? InstallerType { get; set; } = "exe";
        public string? InstallerArguments { get; set; }
        public string? ReleaseNotes { get; set; }
        public DateTime? PublishedAt { get; set; }
        public bool IsActive { get; set; } = true;
    }

    public class WpfAppReleaseUpdateRequest
    {
        public string? DownloadUrl { get; set; }
        public string? Sha256 { get; set; }
        public string? InstallerType { get; set; }
        public string? InstallerArguments { get; set; }
        public string? ReleaseNotes { get; set; }
        public bool? IsActive { get; set; }
    }

    public class WpfUpdatePolicyDto
    {
        public Guid Id { get; set; }
        public string Channel { get; set; } = string.Empty;
        public string TargetVersion { get; set; } = string.Empty;
        public string? MinimumSupportedVersion { get; set; }
        public bool ForceUpdate { get; set; }
        public DateTime CreatedAt { get; set; }
        public DateTime? UpdatedAt { get; set; }
        public string TargetScope { get; set; } = "all";
        public List<string> TargetStoreGuids { get; set; } = new();
        public List<int> TargetDeviceRegistrationIds { get; set; } = new();
        public List<WpfUpdateTargetStoreSummaryDto> TargetStoreSummaries { get; set; } = new();
        public List<WpfUpdateTargetDeviceSummaryDto> TargetDeviceSummaries { get; set; } = new();
        public DateTime? PolicyUpdatedAt { get; set; }
        public string? PolicyUpdatedBy { get; set; }
    }

    public class WpfUpdatePolicyRequest
    {
        public string? Channel { get; set; } = "production";
        public string TargetVersion { get; set; } = string.Empty;
        public string MinimumSupportedVersion { get; set; } = string.Empty;
        public bool ForceUpdate { get; set; }
        public bool RollbackConfirmed { get; set; }
        public string? TargetScope { get; set; } = "all";
        public List<string> TargetStoreGuids { get; set; } = new();
        public List<int> TargetDeviceRegistrationIds { get; set; } = new();
    }

    public class WpfUpdateCheckResponse
    {
        public bool UpdateAvailable { get; set; }
        public bool ForceUpdate { get; set; }
        public bool IsRollback { get; set; }
        public bool CheckFailed { get; set; }
        public string? ErrorCode { get; set; }
        public string? ErrorMessage { get; set; }
        public string CurrentVersion { get; set; } = string.Empty;
        public string? TargetVersion { get; set; }
        public string? MinimumSupportedVersion { get; set; }
        public string? DownloadUrl { get; set; }
        public string? FileName { get; set; }
        public long? FileSize { get; set; }
        public string? Sha256 { get; set; }
        public string? InstallerType { get; set; }
        public string? InstallerArguments { get; set; }
        public string? ReleaseNotes { get; set; }
    }

    /// <summary>
    /// 经中心端严格设备身份校验后的更新检查上下文，不直接由外部请求绑定。
    /// </summary>
    public class WpfUpdateCheckDeviceIdentity
    {
        public int DeviceRegistrationId { get; set; }
        public string? StoreCode { get; set; }
    }

    public class WpfUpdateTargetStoreOptionDto
    {
        public string StoreGuid { get; set; } = string.Empty;
        public string StoreCode { get; set; } = string.Empty;
        public string StoreName { get; set; } = string.Empty;
    }

    public class WpfUpdateTargetStoreOptionsResponse
    {
        public List<WpfUpdateTargetStoreOptionDto> Items { get; set; } = new();
    }

    /// <summary>
    /// 已选分店的只读展示摘要。分店已停用或历史记录不可再匹配时，仍保留 StoreGuid。
    /// </summary>
    public class WpfUpdateTargetStoreSummaryDto
    {
        public string StoreGuid { get; set; } = string.Empty;
        public string? StoreCode { get; set; }
        public string? StoreName { get; set; }
    }

    /// <summary>
    /// 已选设备的只读展示摘要；绝不包含硬件识别码或设备授权码。
    /// </summary>
    public class WpfUpdateTargetDeviceSummaryDto
    {
        public int DeviceRegistrationId { get; set; }
        public string? SystemDeviceNumber { get; set; }
        public string? StoreCode { get; set; }
        public string? StoreName { get; set; }
        public string? Remarks { get; set; }
    }

    public class WpfUpdateTargetDeviceOptionDto
    {
        public int DeviceRegistrationId { get; set; }
        public string SystemDeviceNumber { get; set; } = string.Empty;
        public string? StoreCode { get; set; }
        public string? StoreName { get; set; }
        public string? Remarks { get; set; }
    }

    public class WpfAppReleaseUploadInitRequest
    {
        public string? Channel { get; set; } = "production";
        public string Version { get; set; } = string.Empty;
        public string FileName { get; set; } = string.Empty;
        public string ContentType { get; set; } = "application/octet-stream";
        public long FileSize { get; set; }
        public string? Sha256 { get; set; }
        public bool Multipart { get; set; }
    }

    public class WpfAppReleaseUploadInitResponse
    {
        public string ObjectKey { get; set; } = string.Empty;
        public string FileName { get; set; } = string.Empty;
        public string? DownloadUrl { get; set; }
        public DirectUploadSignature? DirectUpload { get; set; }
        public MultipartUploadInit? MultipartUpload { get; set; }
    }

    // ---- 额外推送规则（默认策略之外，指定分店 / 指定机器各走各的版本） ----

    /// <summary>
    /// 一条额外推送规则。匹配顺序：指定机器的规则 → 指定分店的规则 → 默认策略。
    /// </summary>
    public class WpfUpdateRuleDto
    {
        public Guid Id { get; set; }
        public string Channel { get; set; } = string.Empty;
        public string Name { get; set; } = string.Empty;
        public string TargetVersion { get; set; } = string.Empty;
        public string? MinimumSupportedVersion { get; set; }
        public bool ForceUpdate { get; set; }
        /// <summary>stores 或 devices。</summary>
        public string TargetScope { get; set; } = "stores";
        public List<string> TargetStoreGuids { get; set; } = new();
        public List<int> TargetDeviceRegistrationIds { get; set; } = new();
        public List<WpfUpdateTargetStoreSummaryDto> TargetStoreSummaries { get; set; } = new();
        public List<WpfUpdateTargetDeviceSummaryDto> TargetDeviceSummaries { get; set; } = new();
        public DateTime UpdatedAt { get; set; }
        public string? UpdatedBy { get; set; }
        /// <summary>命中这条规则的机器统计；没有机器名单（POSM 不可用）时为 null。</summary>
        public WpfUpdateRuleStatsDto? Stats { get; set; }
    }

    /// <summary>
    /// 命中某条规则（或默认策略）的机器数，按机器最近一次上报的版本和目标版本比较。
    /// </summary>
    public class WpfUpdateRuleStatsDto
    {
        public int Total { get; set; }
        /// <summary>已是目标版本。</summary>
        public int Latest { get; set; }
        /// <summary>低于目标版本，待升级。</summary>
        public int Behind { get; set; }
        /// <summary>高于目标版本，下次检查更新会降级。</summary>
        public int Ahead { get; set; }
        /// <summary>没上报过版本。</summary>
        public int Unreported { get; set; }
    }

    public class WpfUpdateRuleListResponse
    {
        public List<WpfUpdateRuleDto> Rules { get; set; } = new();
        /// <summary>没被任何规则命中、走默认策略的机器统计；没有默认策略或没有机器名单时为 null。</summary>
        public WpfUpdateRuleStatsDto? DefaultPolicyStats { get; set; }
        /// <summary>规则和默认策略都没覆盖到的机器数（默认策略只放量到部分分店 / 机器时出现）。</summary>
        public int NotTargetedCount { get; set; }
    }

    public class WpfUpdateRuleRequest
    {
        public string Name { get; set; } = string.Empty;
        public string TargetVersion { get; set; } = string.Empty;
        public string MinimumSupportedVersion { get; set; } = string.Empty;
        public bool ForceUpdate { get; set; }
        public string? TargetScope { get; set; } = "stores";
        public List<string> TargetStoreGuids { get; set; } = new();
        public List<int> TargetDeviceRegistrationIds { get; set; } = new();
        /// <summary>保存后有机器会被降级时，必须显式确认才能保存。</summary>
        public bool DowngradeConfirmed { get; set; }
    }

    /// <summary>
    /// 预览一次规则改动的影响。Action = save 时带 Rule（RuleId 为空是新增），Action = delete 时只带 RuleId。
    /// </summary>
    public class WpfUpdateRuleImpactRequest
    {
        public string Action { get; set; } = "save";
        public Guid? RuleId { get; set; }
        public WpfUpdateRuleRequest? Rule { get; set; }
    }

    public class WpfUpdateRuleImpactDto
    {
        public int UpgradeCount { get; set; }
        public int DowngradeCount { get; set; }
        /// <summary>换了规则但已经是新目标版本，不会更新。</summary>
        public int UnchangedCount { get; set; }
        /// <summary>改动后规则和默认策略都覆盖不到，停在当前版本不再推送。</summary>
        public int NotTargetedCount { get; set; }
        /// <summary>受影响但没上报过版本、判断不了升降级的机器数；这些机器不在 Items 里。</summary>
        public int UnreportedCount { get; set; }
        public List<WpfUpdateRuleImpactItemDto> Items { get; set; } = new();
    }

    public class WpfUpdateRuleImpactItemDto
    {
        public int DeviceRegistrationId { get; set; }
        public string? SystemDeviceNumber { get; set; }
        public string? StoreCode { get; set; }
        public string? StoreName { get; set; }
        public string? CurrentVersion { get; set; }
        /// <summary>rule / default / none。</summary>
        public string BeforeSource { get; set; } = "none";
        public string? BeforeRuleName { get; set; }
        public string? BeforeTargetVersion { get; set; }
        public string AfterSource { get; set; } = "none";
        public string? AfterRuleName { get; set; }
        public string? AfterTargetVersion { get; set; }
        /// <summary>upgrade / downgrade / unchanged / notTargeted。</summary>
        public string Change { get; set; } = "unchanged";
    }

    /// <summary>
    /// 范围冲突的一项：这家分店或这台机器已经在同一渠道的另一条规则里。
    /// </summary>
    public class WpfUpdateRuleTargetConflictDto
    {
        public string? StoreGuid { get; set; }
        public int? DeviceRegistrationId { get; set; }
        public Guid RuleId { get; set; }
        public string? RuleName { get; set; }
    }

    /// <summary>
    /// 一台 Windows 收银机的最小信息，用来算规则命中和改动影响；绝不包含硬件识别码或授权码。
    /// </summary>
    public class WpfUpdateRosterDevice
    {
        public int DeviceRegistrationId { get; set; }
        public string? SystemDeviceNumber { get; set; }
        public string? StoreCode { get; set; }
        public string? AppVersion { get; set; }
    }
}

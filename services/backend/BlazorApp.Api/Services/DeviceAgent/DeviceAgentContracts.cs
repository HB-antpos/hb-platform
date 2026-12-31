using System.Text.Json;
using System.Text.Json.Serialization;

namespace BlazorApp.Api.Services.DeviceAgent;

public static class DeviceAgentErrorCodes
{
    public const string InvalidRequest = "DEVICE_AGENT_INVALID_REQUEST";
    public const string EnrollTokenInvalid = "DEVICE_AGENT_ENROLL_TOKEN_INVALID";
    public const string EnrollTokenExpired = "DEVICE_AGENT_ENROLL_TOKEN_EXPIRED";
    public const string EnrollTokenUsed = "DEVICE_AGENT_ENROLL_TOKEN_USED";
    public const string EnrollStoreMismatch = "DEVICE_AGENT_ENROLL_STORE_MISMATCH";
    public const string Unauthorized = "DEVICE_AGENT_UNAUTHORIZED";
    public const string PolicyNotConfigured = "DEVICE_AGENT_POLICY_NOT_CONFIGURED";
    public const string PolicyUnresolved = "DEVICE_AGENT_POLICY_UNRESOLVED";
    public const string PolicyInvalid = "DEVICE_AGENT_POLICY_INVALID";
    public const string PolicyVersionRequired = "DEVICE_AGENT_POLICY_VERSION_REQUIRED";
    public const string PolicyVersionConflict = "DEVICE_AGENT_POLICY_VERSION_CONFLICT";
    public const string PolicySaveFailed = "DEVICE_AGENT_POLICY_SAVE_FAILED";
    public const string StoreNotFound = "DEVICE_AGENT_STORE_NOT_FOUND";
    public const string DeviceNotFound = "DEVICE_AGENT_DEVICE_NOT_FOUND";
    public const string DeviceRevoked = "DEVICE_AGENT_DEVICE_REVOKED";
    public const string ArtifactNotFound = "DEVICE_AGENT_ARTIFACT_NOT_FOUND";
    public const string LockResetUnavailable = "DEVICE_AGENT_LOCK_RESET_UNAVAILABLE";
    public const string CommandPending = "DEVICE_AGENT_COMMAND_PENDING";

    /// <summary>这台平板现在不能「查找」：策略没覆盖它，或者管家还没开始上报位置（版本太旧、还没同步到新策略）。</summary>
    public const string FindDeviceUnavailable = "DEVICE_AGENT_FIND_DEVICE_UNAVAILABLE";

    /// <summary>这台平板现在不能远程拍照（拍照范围没覆盖、管家没报相机、没拿到相机权限、相机被停用或没有镜头）。</summary>
    public const string PhotoUnavailable = "DEVICE_AGENT_PHOTO_UNAVAILABLE";

    /// <summary>这台平板 24 小时内（滚动）已经下过 3 条拍照指令。</summary>
    public const string PhotoQuotaExceeded = "DEVICE_AGENT_PHOTO_QUOTA_EXCEEDED";

    /// <summary>服务器没配照片存储（COS），或存取失败；平板上传遇到它会下一轮重试。</summary>
    public const string PhotoStorageUnavailable = "DEVICE_AGENT_PHOTO_STORAGE_UNAVAILABLE";

    /// <summary>平板上传的照片被永久拒收（指令不对、超过 24 小时、不是合格 JPEG…），管家不再重试这一张。</summary>
    public const string PhotoUploadRejected = "DEVICE_AGENT_PHOTO_UPLOAD_REJECTED";

    /// <summary>照片不存在、已删除或已过期。</summary>
    public const string PhotoNotFound = "DEVICE_AGENT_PHOTO_NOT_FOUND";

    /// <summary>照片在保全中，要先取消保全才能删除。</summary>
    public const string PhotoHeld = "DEVICE_AGENT_PHOTO_HELD";

    /// <summary>单台平板的锁机设置没存进去（数据库出错），可以重试。</summary>
    public const string KioskOverrideSaveFailed = "DEVICE_AGENT_KIOSK_OVERRIDE_SAVE_FAILED";

    /// <summary>这台平板现在不能标记丢失：管家太旧，或查找设备没覆盖它。</summary>
    public const string LostModeUnavailable = "DEVICE_AGENT_LOST_MODE_UNAVAILABLE";

    /// <summary>平板在丢失模式中：不能重复标记，也不能单独重置锁屏密码（会把 PIN 清掉），要用「已找回」。</summary>
    public const string LostModeActive = "DEVICE_AGENT_LOST_MODE_ACTIVE";
    public const string LostCaseNotFound = "DEVICE_AGENT_LOST_CASE_NOT_FOUND";

    /// <summary>案件状态不允许这个操作（例如已经点过已找回、已结案）。</summary>
    public const string LostCaseState = "DEVICE_AGENT_LOST_CASE_STATE";

    /// <summary>解锁 PIN 已清除（案件结了），或密文解不开。</summary>
    public const string LostPinUnavailable = "DEVICE_AGENT_LOST_PIN_UNAVAILABLE";

    /// <summary>这个案件不能自动拍照：平板不在拍照范围、标记时没勾、或「员工未归还」。</summary>
    public const string LostAutoPhotoUnavailable = "DEVICE_AGENT_LOST_AUTO_PHOTO_UNAVAILABLE";
    public const string LostSaveFailed = "DEVICE_AGENT_LOST_SAVE_FAILED";
}

/// <summary>指令类型。字符串与管家 DeviceCommands 里的常量一致，改名等于改接口。</summary>
public static class DeviceAgentCommandTypes
{
    /// <summary>清空锁屏密码（店员忘记密码时由总部下达）。</summary>
    public const string ResetLockPassword = "reset_lock_password";

    /// <summary>立即取一次新位置，随执行这条指令的那一轮心跳上报。</summary>
    public const string Locate = "locate";

    /// <summary>以最大音量响铃 60 秒并弹出全屏页（找平板用）。</summary>
    public const string Ring = "ring";

    /// <summary>停止响铃。</summary>
    public const string StopRing = "stop_ring";

    /// <summary>「查找设备」的三种指令，设备列表里「最近一条查找指令」按这个集合取。</summary>
    public static readonly string[] FindDevice = [Locate, Ring, StopRing];

    /// <summary>
    /// 远程拍照：前摄、后摄各拍一张，拍完各自上传。不在 <see cref="FindDevice"/> 里：
    /// 拍照有单独的权限码与「最近一条拍照指令」，不和定位 / 响铃混在一起显示。
    /// </summary>
    public const string Photo = "photo";
}

public static class DeviceAgentCommandStatuses
{
    public const string Pending = "Pending";
    public const string Done = "Done";
    public const string Failed = "Failed";

    /// <summary>平板上的管家不认识这种指令。</summary>
    public const string Unsupported = "Unsupported";

    /// <summary>管家说已经处理到更大的编号，却没带这一条的结果：做没做成不知道。</summary>
    public const string Unknown = "Unknown";

    /// <summary>只出现在给管理端的结果里：还没被平板取走就过了有效期。库里仍是 Pending。</summary>
    public const string Expired = "Expired";

    /// <summary>还没被平板取走就被总部撤回（下「停止响铃」时，没送达的响铃指令改成这个状态）。</summary>
    public const string Cancelled = "Cancelled";
}

/// <summary>管家只认的包名。与管家里写死的白名单一致（apps/device-agent-android 的 ManagedPackages）。</summary>
public static class DeviceAgentPackages
{
    public const string Cashier = "com.hbweb.posipad";
    public const string Rustdesk = "com.hbweb.rustdesk";

    /// <summary>管家自己。出现在策略里表示「把自己升到这一版」，管家只接受与自己同一张证书签的包。</summary>
    public const string Agent = "com.hbweb.deviceagent";
}

// ---------- 管家 ↔ 主后台 ----------

public sealed class DeviceAgentEnrollRequest
{
    /// <summary>一次性开通码。</summary>
    public string? Token { get; set; }

    /// <summary>门店号。可以不带（按开通码绑定的门店）；带了就必须与开通码一致。</summary>
    public string? StoreCode { get; set; }

    /// <summary>平板现状，与心跳同形。</summary>
    public JsonElement? Device { get; set; }
}

public sealed record DeviceAgentEnrollResponse(string DeviceId, string DeviceKey, string StoreCode);

public sealed record DeviceAgentHeartbeatResponse(DateTime ReceivedAtUtc);

/// <summary>
/// 唤醒通道（长轮询）的回答。HasCommands=true：有比 after 大的待执行指令，管家立刻同步一轮；
/// Enabled=false：这台平板不在「查找设备」范围内，管家停掉唤醒通道，等策略重新打开；
/// SyncNow=true：丢失模式有变化（标记、改留言、已找回），没有新指令也立刻同步一轮。旧版管家不认识这一项，直接忽略。
/// </summary>
public sealed record DeviceAgentWaitResponse(bool HasCommands, bool Enabled, bool SyncNow = false);

/// <summary>下发给管家的策略。字段名与管家的 PolicyParser 一一对应，改名等于改接口。</summary>
public sealed class DeviceAgentWirePolicy
{
    public long PolicyVersion { get; init; }

    /// <summary>
    /// 这台平板在总部登记的门店号。管家只拿它更新屏幕上显示的门店，不参与任何判断（范围都由服务端算好再下发）。
    /// 旧版管家不认识这一项，直接忽略。
    /// </summary>
    public string? StoreCode { get; init; }

    /// <summary>
    /// 这家门店在门店档案里的名称，同样只用于屏幕显示。档案里查不到（门店已删）时为 null，管家只显示门店号。
    /// 0.1.7 及更早的管家不认识这一项，直接忽略。
    /// </summary>
    public string? StoreName { get; init; }

    public List<DeviceAgentWireApp> Apps { get; init; } = new();
    public DeviceAgentSystemUpdatePolicy SystemUpdate { get; init; } = new();
    public List<string> Restrictions { get; init; } = new();

    /// <summary>关锁屏、插电常亮。旧版管家不认识这一项，会直接忽略。</summary>
    public DeviceAgentScreenPolicy Screen { get; init; } = new();

    /// <summary>给这一台平板的待执行指令，按编号从小到大。管家只执行比它「已处理到的编号」大的。</summary>
    public List<DeviceAgentWireCommand> Commands { get; init; } = new();

    /// <summary>锁机。不在范围内的平板只收到 {"enabled": false}。旧版管家不认识这一项，见到 enabled=true 会报「不支持」。</summary>
    public DeviceAgentWireKioskPolicy Kiosk { get; init; } = DeviceAgentWireKioskPolicy.Disabled;

    /// <summary>查找设备（定位上报、远程响铃、唤醒通道）。每份策略都带；旧版管家不认识这一项，直接忽略。</summary>
    public DeviceAgentWireFindDevicePolicy FindDevice { get; init; } = new();

    /// <summary>
    /// 电池监控的采样间隔。每份策略都带，对所有受管平板一样；旧版管家不认识这一项，直接忽略。
    /// 只下发采样间隔：阈值与提醒开关只在主后台用，不发给平板（第 2 期起与策略正文的类型分开）。
    /// </summary>
    public DeviceAgentWireBatteryPolicy Battery { get; init; } = new();

    /// <summary>丢失模式。每份策略都带；不在丢失中只发 {"active": false}。旧版管家不认识这一项，直接忽略。</summary>
    public DeviceAgentWireLostMode LostMode { get; init; } = DeviceAgentWireLostMode.Inactive;
}

/// <summary>下发给管家的电池一节。字段名与管家的 PolicyParser 一一对应，改名等于改接口。</summary>
public sealed class DeviceAgentWireBatteryPolicy
{
    public int SampleIntervalMinutes { get; init; } = DeviceAgentBatteryPolicy.DefaultSampleIntervalMinutes;
}

/// <summary>下发给管家的「查找设备」开关：这台平板在不在范围内，已经由服务端按门店算好。</summary>
public sealed class DeviceAgentWireFindDevicePolicy
{
    public bool Enabled { get; init; }

    /// <summary>远程拍照。每份策略都带；enabled 已按「查找设备范围 ∧ 拍照范围」算好，旧版管家不认识这一项，直接忽略。</summary>
    public DeviceAgentWireFindDevicePhotoPolicy Photo { get; init; } = new();
}

/// <summary>下发给管家的远程拍照开关。关的时候管家把相机权限固定成拒绝、删掉本机还没传的照片。</summary>
public sealed class DeviceAgentWireFindDevicePhotoPolicy
{
    public bool Enabled { get; init; }

    /// <summary>拍完立刻亮屏弹 10 秒提示（方案拍板第 1 条：默认开）。</summary>
    public bool NoticeAfterCapture { get; init; } = true;
}

/// <summary>
/// 下发给管家的锁机要求（这台平板该怎样）。字段名与管家的 PolicyParser 一一对应，改名等于改接口。
/// 不启用时只带 enabled：其余字段为 null 且不写进 JSON，所以无论全局序列化选项怎么配，都只发出 {"enabled": false}。
/// </summary>
public sealed class DeviceAgentWireKioskPolicy
{
    public static DeviceAgentWireKioskPolicy Disabled => new() { Enabled = false };

    public bool Enabled { get; init; }

    /// <summary>登记时间 + 宽限分钟数，Unix 毫秒；已过为 0。在此之前管家不锁。</summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public long? NotBeforeMs { get; init; }

    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? SettingsAccess { get; init; }

    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public List<string>? SystemUi { get; init; }

    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public bool? AutoLaunchCashier { get; init; }

    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public bool? BlockDebugging { get; init; }

    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public DeviceAgentWireKioskBrowser? Browser { get; init; }

    /// <summary>额外常驻放行的包名。三个受管包不在这里，管家自己加。</summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public List<string>? ExtraPackages { get; init; }

    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public List<string>? MaintenancePackages { get; init; }
}

/// <summary>浏览器不放行时只带 enabled，其余字段不写进 JSON。</summary>
public sealed class DeviceAgentWireKioskBrowser
{
    public bool Enabled { get; init; }

    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? PackageName { get; init; }

    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? StartUrl { get; init; }

    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public List<string>? AllowedUrls { get; init; }
}

public sealed class DeviceAgentWireCommand
{
    public long Id { get; init; }
    public string Type { get; init; } = string.Empty;
}

public sealed class DeviceAgentWireApp
{
    public string Package { get; init; } = string.Empty;
    public long VersionCode { get; init; }

    /// <summary>安装包 SHA-256，小写十六进制。</summary>
    public string Sha256 { get; init; } = string.Empty;

    /// <summary>下载地址；不给表示走凭管家凭据下载的接口（公司版 RustDesk）。</summary>
    public string? Url { get; init; }
    public bool BlockUninstall { get; init; }
    public List<string> RuntimePermissions { get; init; } = new();
    public bool ReinstallIfForeignInstaller { get; init; }

    /// <summary>
    /// 只在这个时间段里升级已经装着的应用（按平板本机时间）；为 null 表示不限制。全新安装不受它限制。
    /// 管家读不懂这一项时会暂停升级而不是当成不限制，所以这里只下发校验过的时间段。
    /// </summary>
    public DeviceAgentWireUpgradeWindow? UpgradeWindow { get; init; }
}

/// <summary>分钟数从零点算起，含开始、不含结束，允许跨午夜。</summary>
public sealed record DeviceAgentWireUpgradeWindow(int StartMinutes, int EndMinutes);

public sealed record DeviceAgentArtifactFile(string Path, string FileName, long SizeBytes, string Sha256);

// ---------- 总部保存的策略正文 ----------

/// <summary>
/// 总部保存的策略。这里只写「要哪一版」，安装包的校验值和下载地址在下发时由服务端现查，
/// 所以管理端不可能手填出一个校验值对不上的策略。
/// </summary>
public sealed class DeviceAgentPolicyDocument
{
    public DeviceAgentCashierPolicy Cashier { get; set; } = new();
    public DeviceAgentRustdeskPolicy Rustdesk { get; set; } = new();

    /// <summary>管家升级自己。这一项是后加的，旧策略正文里没有，按「不启用」处理。</summary>
    public DeviceAgentSelfUpdatePolicy Agent { get; set; } = new();
    public DeviceAgentSystemUpdatePolicy SystemUpdate { get; set; } = new();

    /// <summary>用户限制，只接受 DeviceAgentService.SupportedRestrictions 里的 14 个键（no_debugging_features 不在其中）。</summary>
    public List<string> Restrictions { get; set; } = new();

    /// <summary>关锁屏、插电常亮。这一项是后加的，旧策略正文里没有，两项都按「不管」处理。</summary>
    public DeviceAgentScreenPolicy Screen { get; set; } = new();

    /// <summary>锁机。这一项是后加的，旧策略正文里没有，按默认值（不启用）处理。</summary>
    public DeviceAgentKioskPolicy Kiosk { get; set; } = new();

    /// <summary>查找设备（定位上报 + 远程响铃）。这一项是后加的，旧策略正文里没有，按不启用处理。</summary>
    public DeviceAgentFindDevicePolicy FindDevice { get; set; } = new();

    /// <summary>电池监控（采样间隔、提醒开关、判定阈值）。这一项是后加的，旧策略正文里没有，全部按默认值处理。</summary>
    public DeviceAgentBatteryPolicy Battery { get; set; } = new();
}

/// <summary>
/// 电池监控：对所有受管平板常开，不跟查找设备的开关和门店范围走（电池数据不涉及隐私，读取也不需要权限）。
/// 管家插着电每 SampleIntervalMinutes 分钟采一次，没插电每 max(15, SampleIntervalMinutes) 分钟采一次；
/// 0 表示不排采样闹钟，只在每次同步发心跳前采一条。只有采样间隔下发给管家（见 <see cref="DeviceAgentWireBatteryPolicy"/>）。
/// 第 2 期加了 Notify（提醒总开关）与 Thresholds（判定阈值），旧正文没有这两节时按默认值（提醒开、阈值同第 1 期常量）。
/// </summary>
public sealed class DeviceAgentBatteryPolicy
{
    public const int DefaultSampleIntervalMinutes = 5;
    public const int MaxSampleIntervalMinutes = 60;

    public int SampleIntervalMinutes { get; set; } = DefaultSampleIntervalMinutes;

    /// <summary>电池提醒（站内通知 + 推送）。默认开（用户 12-06 定）；不想收可在策略页关掉。</summary>
    public DeviceAgentBatteryNotifyPolicy Notify { get; set; } = new();

    /// <summary>判定阈值。缺项按默认值（反序列化时属性初始值生效）。</summary>
    public DeviceAgentBatteryThresholds Thresholds { get; set; } = new();
}

/// <summary>
/// 电池提醒总开关：管每天悉尼 8 点的汇总和告警级即时推送（都是站内通知 + App 推送，收件人是持有
/// DeviceRegistration.DeviceAgent.BatteryAlert 的人，超级管理员角色自动包含）。关着时告警照常开在网页 / App 上，只是不发通知。
/// 默认开（用户 12-06 定）：正文里没写 enabled 时按开，只有明确写 false 才关。
/// </summary>
public sealed class DeviceAgentBatteryNotifyPolicy
{
    public bool Enabled { get; set; } = true;
}

/// <summary>
/// 电池判定阈值（方案「判定规则和默认阈值」）。默认值就是第 1 期写在主后台里的常量。
/// 不在这里的都写死：42 / 45 ℃ 两条汇总线（是每日汇总表的列定义）、7 天窗口、60 分钟 / 2 小时 / 4 小时三个掉电窗口、
/// 刚插电 10 分钟不当起点、≥ 95% 不当起点、80–90% 充电上限识别、温控级别 3、24 小时陈旧结案。
/// 取值范围在 <see cref="DeviceAgentBatteryThresholdLimits"/>，保存策略时逐项校验。
/// </summary>
public sealed class DeviceAgentBatteryThresholds
{
    /// <summary>过热：最近两个样本都 ≥ 该温度（℃）。</summary>
    public int OverheatC { get; set; } = 50;

    /// <summary>发热日：一天里电池 ≥ 45 ℃ 累计满这么多分钟。</summary>
    public int HotDayMinutes { get; set; } = 60;

    /// <summary>长期发热：近 7 天发热日 ≥ 该值为关注。</summary>
    public int ChronicHeatWatchDays { get; set; } = 3;

    /// <summary>长期发热：近 7 天发热日 ≥ 该值为告警。</summary>
    public int ChronicHeatAlertDays { get; set; } = 5;

    /// <summary>插电掉电：60 分钟内掉 ≥ 该百分点为关注。</summary>
    public int DrainWatch60MinPercent { get; set; } = 5;

    /// <summary>插电掉电：4 小时内掉 ≥ 该百分点为关注。</summary>
    public int DrainWatch4HourPercent { get; set; } = 8;

    /// <summary>插电掉电：2 小时内掉 ≥ 该百分点为告警。</summary>
    public int DrainAlert2HourPercent { get; set; } = 10;

    /// <summary>插电掉电时电量低于该值直接升告警；同时是「充不进电」直接升告警的电量线。0 = 不按电量升级。</summary>
    public int DrainCriticalLevel { get; set; } = 30;

    /// <summary>充不进电：插着电不充连续满该分钟为关注。</summary>
    public int NotChargingWatchMinutes { get; set; } = 30;

    /// <summary>充不进电：连续满该分钟为告警。</summary>
    public int NotChargingAlertMinutes { get; set; } = 120;

    /// <summary>充不进电：电量 ≥ 该值不判。</summary>
    public int NotChargingLevelCeiling { get; set; } = 80;

    /// <summary>快没电：没插电且电量 ≤ 该值为关注（只标不推）。</summary>
    public int LowBatteryWatchLevel { get; set; } = 20;

    /// <summary>快没电：≤ 该值为告警（只标不推）。</summary>
    public int LowBatteryAlertLevel { get; set; } = 10;

    public int CycleCountWatch { get; set; } = 800;

    public int CycleCountAlert { get; set; } = 1000;
}

/// <summary>阈值的取值范围（含两端）。与 Web 策略页的输入框范围一致；跨字段约束（告警不低于关注）在校验里另查。</summary>
public static class DeviceAgentBatteryThresholdLimits
{
    public const int OverheatCMin = 45;
    public const int OverheatCMax = 70;
    public const int HotDayMinutesMin = 10;
    public const int HotDayMinutesMax = 720;
    public const int ChronicHeatDaysMax = 7;
    public const int DrainPercentMin = 1;
    public const int DrainPercentMax = 50;
    public const int DrainCriticalLevelMax = 99;

    /// <summary>
    /// 「充不进电」的时长上限：实时规则只看最近 4 小时的样本，持续时长最多算到不足 4 小时，
    /// 按 5 分钟采样（或只随 15 分钟心跳采）留出余量取 210 分钟，超过就永远判不出来。
    /// </summary>
    public const int NotChargingMinutesMin = 10;
    public const int NotChargingMinutesMax = 210;
    public const int LowBatteryWatchLevelMax = 99;
    public const int CycleCountMax = 100_000;
}

/// <summary>
/// 查找设备：平板定时上报位置（经纬度、所连 Wi-Fi、电量），总部可让它立即定位、响铃。
/// 范围写法与管家自升级相同：必须明确选门店或打开「全部门店」，名单留空不代表全部。
/// 打开前门店要张贴告示（方案「权限与隐私」），所以默认关、按门店逐步打开。
/// </summary>
public sealed class DeviceAgentFindDevicePolicy
{
    public bool Enabled { get; set; }
    public bool AllStores { get; set; }
    public List<string> StoreCodes { get; set; } = new();

    /// <summary>远程拍照子开关。这一项是后加的，旧策略正文里没有，按不启用处理。</summary>
    public DeviceAgentFindDevicePhotoPolicy Photo { get; set; } = new();

    /// <summary>
    /// 丢失时屏幕上写什么、打哪个电话。这一项是后加的：读出来为 null（旧正文）按默认文字；
    /// 保存时为 null（还不认识这一节的旧网页、旧员工 App）保持原样，不能把总部填好的电话清掉。
    /// </summary>
    public DeviceAgentLostNoticePolicy? LostNotice { get; set; }
}

/// <summary>
/// 丢失提示：标题由平板的全屏页直接用，电话和留言是标记丢失时的预填，每个案件仍可单独改。
/// 「本设备已锁定，可能正在定位和拍照」是告知内容，由平板按案件自动显示，这里改不掉。
/// </summary>
public sealed class DeviceAgentLostNoticePolicy
{
    /// <summary>默认联系电话。留空表示标记时现填。</summary>
    public string ContactPhone { get; set; } = string.Empty;

    /// <summary>被盗、找不到、其它。</summary>
    public DeviceAgentLostNoticeText Lost { get; set; } = new();

    /// <summary>员工未归还：不说是丢失的平板，只请对方联系。</summary>
    public DeviceAgentLostNoticeText NotReturned { get; set; } = new();
}

/// <summary>一套丢失提示文字。哪一项留空就用默认文字（见 DeviceAgentLostNoticeRules）。</summary>
public sealed class DeviceAgentLostNoticeText
{
    public string TitleEn { get; set; } = string.Empty;
    public string TitleZh { get; set; } = string.Empty;
    public string Message { get; set; } = string.Empty;
}

/// <summary>
/// 远程拍照（查找设备的子开关）：范围写法同查找设备，必须明确选门店或打开「全部门店」，名单留空不代表全部；
/// 启用拍照要求查找设备也启用。打开前要法务确认、提前 14 天书面告知员工（方案拍板第 7 条），所以默认关。
/// </summary>
public sealed class DeviceAgentFindDevicePhotoPolicy
{
    public bool Enabled { get; set; }
    public bool AllStores { get; set; }
    public List<string> StoreCodes { get; set; } = new();

    /// <summary>拍完立刻在平板上亮屏弹 10 秒提示。</summary>
    public bool NoticeAfterCapture { get; set; } = true;
}

/// <summary>
/// 锁机：平板只能用收银 App、公司版 RustDesk、浏览器和系统设置（锁定任务模式，管家当桌面）。
/// 范围与管家自升级同一种写法：必须明确选门店或打开「全部」，名单留空不代表全部。
/// 默认值就是方案里定下的推荐值；不启用时各字段照样校验、原样保存，方便先配好再打开。
/// </summary>
public sealed class DeviceAgentKioskPolicy
{
    public bool Enabled { get; set; }
    public bool AllStores { get; set; }
    public List<string> StoreCodes { get; set; } = new();

    /// <summary>full：整包放行系统设置；none：不放。没选的 shortcuts 服务端拒收。</summary>
    public string SettingsAccess { get; set; } = DeviceAgentKioskValues.SettingsFull;

    /// <summary>
    /// 锁着时保留的系统界面：systemInfo / home / overview / notifications / powerMenu。
    /// 默认开最近任务（overview）：收银、远程协助等名单内的 App 之间直接切换（用户 12-06 定）。
    /// </summary>
    public List<string> SystemUi { get; set; } = ["systemInfo", "home", "overview", "powerMenu"];

    /// <summary>桌面页无人操作时自动回到收银 App。</summary>
    public bool AutoLaunchCashier { get; set; } = true;

    /// <summary>新登记的平板在这段时间内不锁（0–1440 分钟）。</summary>
    public int EnrollGraceMinutes { get; set; } = 120;

    /// <summary>
    /// 锁着时禁 USB 调试、无线调试和开发者选项；解除锁机时管家撤掉。
    /// 默认关（用户 12-06 定）：开着时锁出了问题、应答码和策略又都解不开的平板连 adb 都没有，只能恢复出厂；要禁由总部在策略页逐次打开。
    /// </summary>
    public bool BlockDebugging { get; set; } = false;

    public DeviceAgentKioskBrowserPolicy Browser { get; set; } = new();

    /// <summary>额外常驻放行的包名（只进名单，桌面页不给入口）。默认带系统界面包：USB 授权框归它。</summary>
    public List<string> ExtraPackages { get; set; } = [DeviceAgentKioskValues.SystemUiPackage];

    /// <summary>维护模式期间临时放行的包名。</summary>
    public List<string> MaintenancePackages { get; set; } = new();
}

public sealed class DeviceAgentKioskBrowserPolicy
{
    public bool Enabled { get; set; } = true;
    public string PackageName { get; set; } = DeviceAgentKioskValues.ChromePackage;

    /// <summary>点「浏览器」入口时打开的网址；空着就打开浏览器本身。</summary>
    public string StartUrl { get; set; } = string.Empty;

    /// <summary>只允许访问这些网站；空着是不限制。只有 Chrome 认这份受管配置。</summary>
    public List<string> AllowedUrls { get; set; } = new();
}

/// <summary>锁机用到的固定取值。字符串与管家 KioskPolicy / PolicyParser 一致，改名等于改接口。</summary>
public static class DeviceAgentKioskValues
{
    public const string SettingsFull = "full";
    public const string SettingsNone = "none";
    public const string ChromePackage = "com.android.chrome";
    public const string SettingsPackage = "com.android.settings";
    public const string SystemUiPackage = "com.android.systemui";

    public static readonly string[] SettingsAccessValues = [SettingsFull, SettingsNone];
    public static readonly string[] SystemUiValues = ["systemInfo", "home", "overview", "notifications", "powerMenu"];

    /// <summary>应用商店、系统安装器：不能常驻放行（只能进维护名单）。</summary>
    public static readonly string[] DeniedPackages =
    [
        "com.android.vending",
        "com.android.packageinstaller",
        "com.google.android.packageinstaller",
        "com.sec.android.app.samsungapps",
    ];

    /// <summary>管家自己加进名单的三个受管包，策略里不许出现。</summary>
    public static readonly string[] ManagedPackages =
        [DeviceAgentPackages.Agent, DeviceAgentPackages.Cashier, DeviceAgentPackages.Rustdesk];

    /// <summary>应答码的四种动作，编进应答码里（店员改不了）。</summary>
    public static readonly string[] UnlockActions = ["maintenance15", "maintenance60", "maintenance240", "suspend"];

    /// <summary>心跳里 kiosk.state 的取值。</summary>
    public static readonly string[] States =
        ["OFF", "LOCKED", "GRACE", "PENDING_HOME", "MAINTENANCE", "SUSPENDED", "SELF_RELEASED", "BLOCKED", "FAILED"];
}

/// <summary>
/// 屏幕相关的基线，为远程协助而设：安卓 16 平板一上锁屏，系统就强制结束所有录屏，RustDesk 随即黑屏；
/// 不出锁屏、插电时不熄屏，远程才能一直看得到画面。两项都只撤销管家自己改过的。
/// </summary>
public sealed class DeviceAgentScreenPolicy
{
    /// <summary>关掉锁屏（设备所有者 setKeyguardDisabled）。平板设了锁屏密码 / PIN 时安卓不允许，管家会在心跳里上报。</summary>
    public bool KeyguardDisabled { get; set; }

    /// <summary>插着电（交流、USB、无线、底座）时屏幕不熄灭。关掉时管家把这项系统设置还原成它改之前的值。</summary>
    public bool StayOnWhilePluggedIn { get; set; }
}

public sealed class DeviceAgentCashierPolicy
{
    public bool Enabled { get; set; }

    /// <summary>所有受管平板的目标版本号（versionCode）。必须是版本中心里的收银正式包。</summary>
    public long? TargetVersionCode { get; set; }

    /// <summary>试点版本号：只对 <see cref="PilotStoreCodes"/> 里的门店生效，用来先在少数门店试新包。</summary>
    public long? PilotVersionCode { get; set; }
    public List<string> PilotStoreCodes { get; set; } = new();
    public bool BlockUninstall { get; set; }
    public List<string> RuntimePermissions { get; set; } = new();

    /// <summary>收银中不升级：只在这个时间段里升级收银 App。这一项是后加的，旧策略正文里没有，按「不限制」处理。</summary>
    public DeviceAgentUpgradeWindowPolicy UpgradeWindow { get; set; } = new();
}

/// <summary>
/// 每天允许升级的时间段，按平板本机时间（各门店所在时区），允许跨午夜。
/// 覆盖安装会直接结束正在运行的收银进程，管家不知道是否正在交易，所以用时间段把升级挡在营业时间之外。
/// 新平板的全新安装不受它限制。
/// </summary>
public sealed class DeviceAgentUpgradeWindowPolicy
{
    public bool Enabled { get; set; }

    /// <summary>启用时必填：分钟数从零点算起。</summary>
    public int? StartMinutes { get; set; }
    public int? EndMinutes { get; set; }
}

public sealed class DeviceAgentRustdeskPolicy
{
    public bool Enabled { get; set; }
    public bool BlockUninstall { get; set; }

    /// <summary>不是管家装的就先卸载再全新安装（会丢 RustDesk 的本机配置），总部明确打开才生效。</summary>
    public bool ReinstallIfForeignInstaller { get; set; }

    /// <summary>
    /// 试点门店：这些门店装服务器上的「试点安装包」（versionCode 更高时），其余门店装正式包。
    /// 后加的字段，旧策略正文里没有，按「没有试点」处理。
    /// </summary>
    public List<string> PilotStoreCodes { get; set; } = new();

    /// <summary>只在这个时间段里覆盖升级 / 先卸再装 RustDesk（会断开正在进行的远程协助）；全新安装不受限。后加的字段，旧正文按「不限制」处理。</summary>
    public DeviceAgentUpgradeWindowPolicy UpgradeWindow { get; set; } = new();
}

/// <summary>
/// 管家升级自己。升到哪一版不在策略里写：永远是服务器上配置的那个管家安装包。
/// 管家是设备所有者，安卓不允许降级，发坏一版没有回滚手段，所以范围必须明确二选一：
/// 指定门店（先试点），或明确打开「全部门店」。门店留空不代表全部。
/// </summary>
public sealed class DeviceAgentSelfUpdatePolicy
{
    public bool Enabled { get; set; }

    /// <summary>对所有受管平板生效。为 false 时只对 <see cref="StoreCodes"/> 里的门店生效。</summary>
    public bool AllStores { get; set; }
    public List<string> StoreCodes { get; set; } = new();
}

public sealed class DeviceAgentSystemUpdatePolicy
{
    /// <summary>none / automatic / postpone / windowed。</summary>
    public string Type { get; set; } = "none";

    /// <summary>windowed 时必填：每天允许装系统更新的时间窗，分钟数从零点算起，允许跨午夜。</summary>
    public int? StartMinutes { get; set; }
    public int? EndMinutes { get; set; }
}

// ---------- 管理端 ----------

public sealed class DeviceAgentPolicyDto
{
    /// <summary>0 表示还没保存过策略：此时管家取不到策略，什么都不做。</summary>
    public long PolicyVersion { get; init; }
    public DeviceAgentPolicyDocument Document { get; init; } = new();
    public DateTime? UpdatedAtUtc { get; init; }
    public string? UpdatedBy { get; init; }

    /// <summary>按当前策略现在下发会遇到的问题（例如钉住的安装包已不在版本中心）。非空时管家取策略会失败并沿用上一份。</summary>
    public List<string> Problems { get; init; } = new();

    /// <summary>服务器上现在放着的管家安装包版本号；没配或没通过校验为 null，此时不能启用管家自升级。</summary>
    public long? AvailableAgentVersionCode { get; init; }

    /// <summary>服务器上公司版 RustDesk 正式包 / 试点包的 versionCode；未就绪为 null。</summary>
    public long? AvailableRustdeskVersionCode { get; init; }
    public long? AvailableRustdeskPilotVersionCode { get; init; }

    /// <summary>版本中心里现在能选的收银正式包（版本号从新到旧），给策略页的版本号下拉用；与保存时的校验同一口径。</summary>
    public List<DeviceAgentCashierBuildOption> AvailableCashierBuilds { get; init; } = new();
}

public sealed class DeviceAgentCashierBuildOption
{
    public long VersionCode { get; init; }

    /// <summary>包的版本名（如 1.0.14），只用于显示。</summary>
    public string? AppVersion { get; init; }
    public DateTime? CompletedAtUtc { get; init; }
}

public sealed class DeviceAgentSavePolicyRequest
{
    /// <summary>读到的版本号；首次保存传 0。与库里不一致时回 409，防止两个人互相覆盖。</summary>
    public long? ExpectedPolicyVersion { get; set; }
    public DeviceAgentPolicyDocument? Document { get; set; }
}

public sealed class DeviceAgentCreateEnrollmentTokenRequest
{
    public string? StoreCode { get; set; }

    /// <summary>有效分钟数，默认 24 小时，最短 5 分钟，最长 7 天。</summary>
    public int? ValidMinutes { get; set; }
    public string? Note { get; set; }
}

/// <summary>把一台受管平板改到另一家门店。只改总部这边的归属，凭据不变，平板上不用做任何操作。</summary>
public sealed class DeviceAgentChangeStoreRequest
{
    public string? StoreCode { get; set; }
}

/// <summary>
/// 开通码明文只在生成时返回这一次，库里只存哈希。
/// ProvisioningQrPayload 是开机向导扫码开通用的二维码内容（里面带着同一个开通码，同样只出现这一次）；
/// 服务器上没放管家安装包时为 null——没有包可下，扫了也开通不了，只能走手填开通码那条路。
/// </summary>
public sealed record DeviceAgentEnrollmentTokenCreatedDto(
    string Token,
    string StoreCode,
    DateTime ExpiresAtUtc,
    string? ProvisioningQrPayload = null);

public sealed class DeviceAgentDeviceDto
{
    public string DeviceId { get; init; } = string.Empty;
    public string StoreCode { get; init; } = string.Empty;
    public string? SerialNumber { get; init; }
    public string? Manufacturer { get; init; }
    public string? Model { get; init; }
    public string? AndroidRelease { get; init; }
    public int? SdkInt { get; init; }
    public string? SecurityPatch { get; init; }
    public long? AgentVersionCode { get; init; }
    public string? AgentVersionName { get; init; }
    public bool? IsDeviceOwner { get; init; }
    public long? AppliedPolicyVersion { get; init; }
    public DateTime EnrolledAtUtc { get; init; }
    public DateTime? LastHeartbeatAtUtc { get; init; }

    /// <summary>最近一次心跳原文（每个受管应用的版本、安装者、最近一次安装结果等）。</summary>
    public JsonElement? LastHeartbeat { get; init; }
    public DateTime? RevokedAtUtc { get; init; }
    public string? RevokedBy { get; init; }

    /// <summary>现在能不能下「重置锁屏密码」：没被吊销，管家报告重置令牌已生效，而且不在丢失模式中（重置会清掉丢失 PIN）。</summary>
    public bool CanResetLockPassword { get; set; }

    /// <summary>最近一条「重置锁屏密码」指令；从没下过为 null。</summary>
    public DeviceAgentCommandDto? LatestLockResetCommand { get; init; }

    /// <summary>心跳里报的锁机状态（OFF / LOCKED / GRACE …）；旧版管家不报、或读不懂时为 null。</summary>
    public string? KioskState { get; init; }

    /// <summary>锁机这一项需不需要人去看（按方案的 state 表，加上锁着时 RustDesk 无障碍被关）。</summary>
    public bool KioskNeedsAttention { get; init; }

    /// <summary>
    /// 需处理的原因：STATE（状态本身就要处理）、PENDING_TOO_LONG（等回主屏超过 24 小时）、
    /// MAINTENANCE_EXPIRED（维护模式到期仍没退出）、RUSTDESK_ACCESSIBILITY_OFF（锁着时远程协助的无障碍被关）。不需处理为 null。
    /// </summary>
    public string? KioskAttentionReason { get; init; }

    /// <summary>这台平板的锁机设置：follow（跟随策略，默认）/ lock（强制锁机）/ unlock（强制不锁）。见 <see cref="DeviceAgentKioskOverrideModes"/>。</summary>
    public string KioskOverride { get; set; } = DeviceAgentKioskOverrideModes.Follow;

    /// <summary>最近一次设置锁机时写的备注；没写为 null。</summary>
    public string? KioskOverrideNote { get; set; }

    public DateTime? KioskOverrideChangedAtUtc { get; set; }

    public string? KioskOverrideChangedBy { get; set; }

    /// <summary>按当前策略和本机设置，总部要求这台平板锁机吗（下发给管家的 kiosk.enabled）。平板实际状态看 KioskState。</summary>
    public bool KioskEffectiveLocked { get; set; }

    /// <summary>
    /// 上一项是怎么来的：policyOff（策略里锁机总开关关着，本机设置不起作用）、store（跟随策略，按门店范围）、
    /// device（本机强制锁机 / 强制不锁）。见 <see cref="DeviceAgentKioskEffectiveSources"/>。
    /// </summary>
    public string KioskEffectiveSource { get; set; } = DeviceAgentKioskEffectiveSources.PolicyOff;

    /// <summary>开着的丢失案件（丢失中，或已点「已找回」等平板确认）；没有为 null。</summary>
    public DeviceAgentLostCaseSummaryDto? LostCase { get; set; }

    /// <summary>现在能不能标记丢失。</summary>
    public bool CanMarkLost { get; set; }

    /// <summary>不能标记的原因：REVOKED / ALREADY_LOST / NOT_SUPPORTED（管家太旧）/ NOT_IN_SCOPE（查找设备没覆盖）。能标记为 null。</summary>
    public string? LostUnavailableReason { get; set; }

    /// <summary>当前策略的「查找设备」覆盖这台平板。</summary>
    public bool FindDeviceInScope { get; init; }

    /// <summary>最近一次心跳里带着位置一节：管家支持并已开始上报。位置本身不在这个 DTO 里，要走位置历史接口（单独权限）。</summary>
    public bool FindDeviceReporting { get; init; }

    /// <summary>现在能不能下「立即定位 / 响铃 / 停止响铃」：没被吊销、在范围内、已开始上报。</summary>
    public bool CanFindDevice { get; init; }

    /// <summary>最近一条查找类指令（locate / ring / stop_ring）；从没下过为 null。</summary>
    public DeviceAgentCommandDto? LatestFindCommand { get; init; }

    /// <summary>最近一次心跳里带着 battery 一节（管家版本支持电池监控）。当前电池状态在心跳原文的 battery.current 里。</summary>
    public bool BatteryReporting { get; init; }

    /// <summary>这台平板未结案的电池告警，按级别降序、开始时间降序；没有为空列表。</summary>
    public List<DeviceAgentBatteryAlertDto> BatteryAlerts { get; init; } = new();

    /// <summary>当前策略的「查找设备」与「远程拍照」都覆盖这台平板的门店。</summary>
    public bool PhotoInScope { get; init; }

    /// <summary>最近一次心跳带了 camera 一节（管家支持并已按策略打开拍照）。</summary>
    public bool PhotoReporting { get; init; }

    /// <summary>现在能不能下拍照指令（不含次数与「已有一条在等」，那两项看 photo-precheck）。</summary>
    public bool CanTakePhoto { get; init; }

    /// <summary>不能拍的原因：REVOKED / NOT_IN_SCOPE / NOT_REPORTING / PERMISSION_NOT_GRANTED / CAMERA_DISABLED / NO_CAMERA；能拍为 null。</summary>
    public string? PhotoUnavailableReason { get; init; }

    /// <summary>最近一条拍照指令；从没下过为 null。</summary>
    public DeviceAgentCommandDto? LatestPhotoCommand { get; init; }

    /// <summary>最近那条拍照指令已经传上来几张（0–2）。</summary>
    public int LatestPhotoUploadedCount { get; init; }

    /// <summary>估算健康度（第 2 期，只显示、不告警）：近 30 天最近一份带估算容量的每日汇总；没有为 null。</summary>
    public DeviceAgentBatteryHealthDto? BatteryHealth { get; init; }

    /// <summary>这台平板当前注册的收银端（ID、登记状态、在不在线）；没报上来时说明为什么没有。</summary>
    public DeviceAgentCashierRegisterDto CashierRegister { get; set; } = new();
}

/// <summary>平板当前注册的收银端。ID 由平板上的收银 App 报给管家，状态来自收银端登记表（「设备管理」页那张表）。</summary>
public sealed class DeviceAgentCashierRegisterDto
{
    /// <summary>收银端 ID（系统设备编号，如 POS_1042_0713）；平板没报过为 null。</summary>
    public string? DeviceCode { get; init; }

    /// <summary>见 <see cref="DeviceAgentCashierRegisterStates"/>。</summary>
    public string State { get; init; } = DeviceAgentCashierRegisterStates.NoHeartbeat;

    public bool NeedsAttention { get; init; }

    /// <summary>收银端登记在哪家店：以登记表为准，登记表没查到时用收银 App 自己报的。</summary>
    public string? StoreCode { get; init; }

    /// <summary>收银端现在在不在线（口径与「设备管理」页一致）。</summary>
    public bool Online { get; init; }

    /// <summary>收银端最近一次连上收银后台的时间；登记表里没有为 null。</summary>
    public DateTime? LastSeenAtUtc { get; init; }

    /// <summary>收银 App 最近一次把 ID 报给管家的时间（平板时钟）。</summary>
    public DateTime? ReportedAtUtc { get; init; }

    /// <summary>平板上装的收银 App 版本号；没装为 null。</summary>
    public long? InstalledAppVersionCode { get; init; }

    /// <summary>收银 App 从这个版本起才会把 ID 报给管家。</summary>
    public long MinimumAppVersionCode { get; init; } = DeviceAgentCashierRegisterStates.MinimumCashierVersionCode;
}

/// <summary>收银端这一项的状态。两端页面按它选文案，新增取值时网页和员工 App 的文案要一起加。</summary>
public static class DeviceAgentCashierRegisterStates
{
    /// <summary>收银 App 从 versionCode 22 起才含「向管家报收银端身份」（#1605；21 是在它之前出的包）。</summary>
    public const long MinimumCashierVersionCode = 22;

    /// <summary>登记表 设备状态 = 启用。</summary>
    internal const int EnabledStatus = 1;

    // ---- 有 ID
    public const string Ok = "OK";
    public const string StoreMismatch = "STORE_MISMATCH";
    public const string Disabled = "DISABLED";
    public const string Locked = "LOCKED";
    public const string Pending = "PENDING";

    /// <summary>登记表里没有这个 ID，或状态是「未注册」。</summary>
    public const string NotRegistered = "NOT_REGISTERED";

    /// <summary>另一条更新的管家记录也报了这个 ID，以那条为准。</summary>
    public const string Superseded = "SUPERSEDED";

    /// <summary>登记表这次没查到，状态未知。</summary>
    public const string Unknown = "UNKNOWN";

    /// <summary>管家记录已吊销；ID（如果有）是吊销前最后一次报的。</summary>
    public const string Revoked = "REVOKED";

    // ---- 没有 ID
    public const string NoHeartbeat = "NO_HEARTBEAT";
    public const string AppMissing = "APP_MISSING";
    public const string AppTooOld = "APP_TOO_OLD";

    /// <summary>收银 App 够新但没报：没注册收银端，或还没有收银员登录过。</summary>
    public const string NotReported = "NOT_REPORTED";

    /// <summary>要人去处理的：要么收不了银，要么登记在别的店。</summary>
    internal static readonly string[] NeedsAttention = [StoreMismatch, Disabled, Locked, Pending, NotRegistered];
}

/// <summary>
/// 估算健康度。估算满电容量 = CHARGE_COUNTER ÷ 电量%（电量 ≥ 90% 且插着电时，每日任务按最近一次心跳算）。
/// 有的电量计只是按设计容量倒推，估出来永远约等于 100%，所以只是参考。
/// </summary>
public sealed class DeviceAgentBatteryHealthDto
{
    public int EstimatedCapacityMah { get; init; }

    /// <summary>机型标称容量；主后台对照表里没有这个机型为 null。</summary>
    public int? NominalCapacityMah { get; init; }

    /// <summary>round(估算 ÷ 标称 × 100)；没有标称为 null。</summary>
    public int? HealthPercent { get; init; }

    /// <summary>来自哪一天的每日汇总（悉尼日期 yyyy-MM-dd）。</summary>
    public string StatDate { get; init; } = string.Empty;
}

/// <summary>一次电池异常。AlertType 见 <see cref="DeviceAgentBatteryAlertTypes"/>；Severity 1 关注、2 告警。</summary>
public sealed class DeviceAgentBatteryAlertDto
{
    public long Id { get; init; }
    public string AlertType { get; init; } = string.Empty;
    public int Severity { get; init; }
    public DateTime OpenedAtUtc { get; init; }
    public DateTime LastSeenAtUtc { get; init; }
    public DateTime? ClosedAtUtc { get; init; }

    /// <summary>主后台写好的中文证据说明，网页原样显示。</summary>
    public string? Detail { get; init; }
}

/// <summary>一台平板的电池曲线与告警（GET devices/{deviceId}/battery?days=1|7|30）。</summary>
public sealed class DeviceAgentBatteryHistoryDto
{
    public string DeviceId { get; init; } = string.Empty;
    public string StoreCode { get; init; } = string.Empty;
    public int Days { get; init; }
    public DateTime? LastHeartbeatAtUtc { get; init; }

    /// <summary>days=1/7 时是这段时间的原始样本（时间已按时钟差校正），按时间升序；days=30 时为空。</summary>
    public List<DeviceAgentBatterySampleDto> Samples { get; init; } = new();

    /// <summary>最近 days 个悉尼日（不含今天）的每日汇总，按日期升序；没数据的天不出现。</summary>
    public List<DeviceAgentBatteryDailyDto> Daily { get; init; } = new();

    /// <summary>未结的告警加最近 30 天内结案的，按开始时间降序。</summary>
    public List<DeviceAgentBatteryAlertDto> Alerts { get; init; } = new();
}

public sealed class DeviceAgentBatterySampleDto
{
    public DateTime SampledAtUtc { get; init; }
    public int? Level { get; init; }
    public int? Status { get; init; }
    public int? Plugged { get; init; }
    public int? TemperatureDeciC { get; init; }
    public int? VoltageMv { get; init; }
    public int? Health { get; init; }
    public int? ChargingState { get; init; }
    public int? ThermalStatus { get; init; }
}

public sealed class DeviceAgentBatteryDailyDto
{
    /// <summary>悉尼日期，yyyy-MM-dd。</summary>
    public string StatDate { get; init; } = string.Empty;
    public int SampleCount { get; init; }
    public int PluggedMinutes { get; init; }
    public int? MinLevel { get; init; }
    public int? MaxLevel { get; init; }
    public int? MaxTemperatureDeciC { get; init; }
    public int? AvgTemperatureDeciC { get; init; }
    public int MinutesAtOrAbove42C { get; init; }
    public int MinutesAtOrAbove45C { get; init; }
    public int PluggedNotChargingMinutes { get; init; }
    public int? MaxPluggedDropIn60Min { get; init; }
    public int? LastHealth { get; init; }
    public int? LastCycleCount { get; init; }
    public int? MaxThermalStatus { get; init; }

    /// <summary>估算满电容量（mAh，第 2 期）；这一天没估出来为 null。</summary>
    public int? EstimatedCapacityMah { get; init; }
}

/// <summary>一台平板的位置记录（新的在前）。坐标属于敏感信息，只走这个要单独权限的接口。</summary>
public sealed class DeviceAgentLocationHistoryDto
{
    public string DeviceId { get; init; } = string.Empty;
    public string StoreCode { get; init; } = string.Empty;

    /// <summary>平板最近一次心跳的时间。位置没变时不会每次都写记录，「最后在线」看这一项。</summary>
    public DateTime? LastHeartbeatAtUtc { get; init; }
    public List<DeviceAgentLocationDto> Items { get; init; } = new();
}

public sealed class DeviceAgentLocationDto
{
    public long Id { get; init; }

    /// <summary>periodic（定时上报）/ locate（总部「立即定位」）/ lost（丢失模式高频定位）。</summary>
    public string Reason { get; init; } = string.Empty;

    /// <summary>平板取到位置的时间（平板时钟）；没取到位置为 null（丢失模式的点没取到也有）。</summary>
    public DateTime? CapturedAtUtc { get; init; }

    /// <summary>主后台收到的时间（服务器时钟）。</summary>
    public DateTime ReceivedAtUtc { get; init; }
    public double? Latitude { get; init; }
    public double? Longitude { get; init; }
    public double? AccuracyMeters { get; init; }
    public string? Provider { get; init; }

    /// <summary>平板这一轮没取到新位置，报的是系统缓存的旧位置。</summary>
    public bool IsStale { get; init; }
    public string? WifiSsid { get; init; }
    public string? WifiBssid { get; init; }

    /// <summary>平板连进来的公网 IP（主后台记的，不是平板报的）。</summary>
    public string? ClientIp { get; init; }
    public int? BatteryPercent { get; init; }
    public bool? Charging { get; init; }

    /// <summary>PERMISSION_DENIED / LOCATION_OFF / NO_FIX；取到位置为 null。</summary>
    public string? ErrorCode { get; init; }
}

/// <summary>总部给店里生成锁机应答码：店员报平板上显示的口令，选一个动作。</summary>
public sealed class DeviceAgentKioskUnlockCodeRequest
{
    /// <summary>平板显示的 8 位口令（去歧义字母表）。去首尾空格、不分大小写。</summary>
    public string? Challenge { get; set; }

    /// <summary>maintenance15 / maintenance60 / maintenance240 / suspend。</summary>
    public string? Action { get; set; }
}

/// <summary>8 位十进制应答码。服务端不落库。</summary>
public sealed record DeviceAgentKioskUnlockCodeDto(string Code);

public sealed class DeviceAgentCommandDto
{
    public long CommandId { get; init; }
    public string Type { get; init; } = string.Empty;

    /// <summary>Pending / Done / Failed / Unsupported / Unknown / Expired / Cancelled。</summary>
    public string Status { get; init; } = string.Empty;
    public string RequestedBy { get; init; } = string.Empty;
    public DateTime RequestedAtUtc { get; init; }
    public DateTime ExpiresAtUtc { get; init; }
    public DateTime? DeliveredAtUtc { get; init; }
    public DateTime? FinishedAtUtc { get; init; }
    public string? ResultDetail { get; init; }
}

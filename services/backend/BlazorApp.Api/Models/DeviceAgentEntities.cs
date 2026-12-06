using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Models;

/// <summary>
/// 一台装了「设备管家」并登记到总部的门店安卓平板。
/// 表由版本化迁移 20261205.001 创建，实体不进 SqlSugarContext 的自动建表清单。
/// </summary>
[SugarTable("DeviceAgentDevice")]
public sealed class DeviceAgentDevice : BaseEntity
{
    [SugarColumn(IsPrimaryKey = true, IsIdentity = false)]
    public Guid Id { get; set; } = Guid.NewGuid();

    /// <summary>发给管家的设备编号（32 位十六进制），放在请求头 X-Device-Agent-Id 里。</summary>
    [SugarColumn(Length = 40, IsNullable = false)]
    public string DeviceId { get; set; } = string.Empty;

    /// <summary>本机凭据的 SHA-256（小写十六进制）。明文只在登记成功时返回一次，库里不存。</summary>
    [SugarColumn(Length = 64, IsNullable = false)]
    public string KeyHash { get; set; } = string.Empty;

    [SugarColumn(Length = 40, IsNullable = false)]
    public string StoreCode { get; set; } = string.Empty;

    [SugarColumn(Length = 80, IsNullable = true)]
    public string? SerialNumber { get; set; }

    [SugarColumn(Length = 80, IsNullable = true)]
    public string? Manufacturer { get; set; }

    [SugarColumn(Length = 80, IsNullable = true)]
    public string? Model { get; set; }

    [SugarColumn(Length = 40, IsNullable = true)]
    public string? AndroidRelease { get; set; }

    [SugarColumn(IsNullable = true)]
    public int? SdkInt { get; set; }

    [SugarColumn(Length = 40, IsNullable = true)]
    public string? SecurityPatch { get; set; }

    [SugarColumn(IsNullable = true)]
    public long? AgentVersionCode { get; set; }

    [SugarColumn(Length = 40, IsNullable = true)]
    public string? AgentVersionName { get; set; }

    /// <summary>管家自报是否仍是设备所有者；为否说明这台平板已经管不住了。</summary>
    [SugarColumn(IsNullable = true)]
    public bool? IsDeviceOwner { get; set; }

    [SugarColumn(IsNullable = true)]
    public long? AppliedPolicyVersion { get; set; }

    [SugarColumn(IsNullable = false, ColumnDataType = "datetime2")]
    public DateTime EnrolledAtUtc { get; set; }

    [SugarColumn(IsNullable = false)]
    public Guid EnrollmentTokenId { get; set; }

    [SugarColumn(IsNullable = true, ColumnDataType = "datetime2")]
    public DateTime? LastHeartbeatAtUtc { get; set; }

    /// <summary>最近一次心跳的原文，管理端据此展示每个受管应用装到哪一版、卡在哪里。</summary>
    [SugarColumn(ColumnDataType = StaticConfig.CodeFirst_BigString, IsNullable = true)]
    public string? LastHeartbeatJson { get; set; }

    /// <summary>吊销后这台平板的凭据立即失效：取不到策略，也下不了安装包。</summary>
    [SugarColumn(IsNullable = true, ColumnDataType = "datetime2")]
    public DateTime? RevokedAtUtc { get; set; }

    [SugarColumn(Length = 100, IsNullable = true)]
    public string? RevokedBy { get; set; }

    /// <summary>
    /// 这台平板的锁机设置：null 或 follow = 跟随策略（按门店范围），lock = 强制锁机，unlock = 强制不锁。
    /// 只在策略里锁机总开关打开时起作用。列由版本化迁移 20261206.006 加上；每次修改另记一行 DeviceAgentKioskOverrideChange。
    /// </summary>
    [SugarColumn(Length = 10, IsNullable = true)]
    public string? KioskOverride { get; set; }

    /// <summary>最近一次设置锁机时写的备注（为什么强制，例如「测试机」「屏幕坏了待修」）。</summary>
    [SugarColumn(Length = 200, IsNullable = true)]
    public string? KioskOverrideNote { get; set; }

    [SugarColumn(IsNullable = true, ColumnDataType = "datetime2")]
    public DateTime? KioskOverrideChangedAtUtc { get; set; }

    [SugarColumn(Length = 100, IsNullable = true)]
    public string? KioskOverrideChangedBy { get; set; }
}

/// <summary>
/// 一次性开通码：绑定门店、限时、只能用一次。库里只存哈希。
/// 表由版本化迁移 20261205.001 创建，实体不进 SqlSugarContext 的自动建表清单。
/// </summary>
[SugarTable("DeviceAgentEnrollmentToken")]
public sealed class DeviceAgentEnrollmentToken : BaseEntity
{
    [SugarColumn(IsPrimaryKey = true, IsIdentity = false)]
    public Guid Id { get; set; } = Guid.NewGuid();

    [SugarColumn(Length = 64, IsNullable = false)]
    public string TokenHash { get; set; } = string.Empty;

    [SugarColumn(Length = 40, IsNullable = false)]
    public string StoreCode { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false, ColumnDataType = "datetime2")]
    public DateTime ExpiresAtUtc { get; set; }

    [SugarColumn(IsNullable = true, ColumnDataType = "datetime2")]
    public DateTime? UsedAtUtc { get; set; }

    [SugarColumn(Length = 40, IsNullable = true)]
    public string? UsedByDeviceId { get; set; }

    [SugarColumn(Length = 200, IsNullable = true)]
    public string? Note { get; set; }
}

/// <summary>
/// 总部给受管平板定的策略，全局一行。正文是 JSON，每保存一次版本号加一。
/// 表由版本化迁移 20261205.001 创建，实体不进 SqlSugarContext 的自动建表清单。
/// </summary>
[SugarTable("DeviceAgentPolicy")]
public sealed class DeviceAgentPolicy : BaseEntity
{
    public const string DefaultPolicyKey = "android-pad";

    [SugarColumn(IsPrimaryKey = true, IsIdentity = false)]
    public Guid Id { get; set; } = Guid.NewGuid();

    [SugarColumn(Length = 40, IsNullable = false)]
    public string PolicyKey { get; set; } = DefaultPolicyKey;

    [SugarColumn(IsNullable = false)]
    public long PolicyVersion { get; set; }

    [SugarColumn(ColumnDataType = StaticConfig.CodeFirst_BigString, IsNullable = false)]
    public string DocumentJson { get; set; } = "{}";
}

/// <summary>
/// 总部给某一台受管平板下的一次性指令（目前只有「重置锁屏密码」）及其执行结果。
/// CommandId 自增：管家只执行比「已处理到的编号」大的指令，编号必须只增不减。
/// 表由版本化迁移 20261206.001 创建，实体不进 SqlSugarContext 的自动建表清单。
/// </summary>
[SugarTable("DeviceAgentCommand")]
public sealed class DeviceAgentCommand : BaseEntity
{
    [SugarColumn(IsPrimaryKey = true, IsIdentity = true)]
    public long CommandId { get; set; }

    /// <summary>DeviceAgentDevice.Id。</summary>
    [SugarColumn(IsNullable = false)]
    public Guid DeviceRowId { get; set; }

    [SugarColumn(Length = 40, IsNullable = false)]
    public string DeviceId { get; set; } = string.Empty;

    [SugarColumn(Length = 40, IsNullable = false)]
    public string StoreCode { get; set; } = string.Empty;

    [SugarColumn(Length = 64, IsNullable = false)]
    public string CommandType { get; set; } = string.Empty;

    /// <summary>Pending / Done / Failed / Unsupported / Unknown。过期不改这一列，由 ExpiresAtUtc 判断。</summary>
    [SugarColumn(Length = 20, IsNullable = false)]
    public string Status { get; set; } = string.Empty;

    [SugarColumn(Length = 100, IsNullable = false)]
    public string RequestedBy { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false, ColumnDataType = "datetime2")]
    public DateTime RequestedAtUtc { get; set; }

    /// <summary>过了这个时间还没被平板取走就不再下发：清空密码不该在没人记得的时候才发生。</summary>
    [SugarColumn(IsNullable = false, ColumnDataType = "datetime2")]
    public DateTime ExpiresAtUtc { get; set; }

    /// <summary>第一次随策略发给平板的时间。</summary>
    [SugarColumn(IsNullable = true, ColumnDataType = "datetime2")]
    public DateTime? DeliveredAtUtc { get; set; }

    [SugarColumn(IsNullable = true, ColumnDataType = "datetime2")]
    public DateTime? FinishedAtUtc { get; set; }

    [SugarColumn(Length = 200, IsNullable = true)]
    public string? ResultDetail { get; set; }
}

/// <summary>
/// 受管平板的位置记录（查找设备）。不是每次心跳都写：位置、所连 Wi-Fi、公网 IP、错误变了，
/// 或离上一条满一小时，或是总部「立即定位」的结果，才写一行（规则在 DeviceAgentLocationRules）。
/// 按 ReceivedAtUtc 保留 90 天。表由版本化迁移 20261206.002 创建，实体不进 SqlSugarContext 的自动建表清单。
/// </summary>
[SugarTable("DeviceAgentLocation")]
public sealed class DeviceAgentLocation : BaseEntity
{
    [SugarColumn(IsPrimaryKey = true, IsIdentity = true)]
    public long Id { get; set; }

    /// <summary>DeviceAgentDevice.Id。</summary>
    [SugarColumn(IsNullable = false)]
    public Guid DeviceRowId { get; set; }

    [SugarColumn(Length = 40, IsNullable = false)]
    public string DeviceId { get; set; } = string.Empty;

    /// <summary>写入时这台平板登记的门店（之后改门店不回改历史）。</summary>
    [SugarColumn(Length = 40, IsNullable = false)]
    public string StoreCode { get; set; } = string.Empty;

    /// <summary>periodic / locate / lost（丢失模式高频定位补传的点）。</summary>
    [SugarColumn(Length = 20, IsNullable = false)]
    public string Reason { get; set; } = string.Empty;

    /// <summary>
    /// DeviceAgentLostCase.Id：丢失期间记下的位置属于哪个案件；平时为 null。
    /// 有值的行不跟着 90 天规则清，等案件结案再过保留期才清。列由迁移 20261207.001 增加。
    /// </summary>
    [SugarColumn(IsNullable = true)]
    public long? LostCaseId { get; set; }

    /// <summary>平板取到位置的时间（平板时钟，可能不准）；没取到位置为 null。</summary>
    [SugarColumn(IsNullable = true, ColumnDataType = "datetime2")]
    public DateTime? CapturedAtUtc { get; set; }

    /// <summary>主后台收到心跳的时间。排序、保留期都按这一列（服务器时钟）。</summary>
    [SugarColumn(IsNullable = false, ColumnDataType = "datetime2")]
    public DateTime ReceivedAtUtc { get; set; }

    [SugarColumn(IsNullable = true)]
    public double? Latitude { get; set; }

    [SugarColumn(IsNullable = true)]
    public double? Longitude { get; set; }

    [SugarColumn(IsNullable = true)]
    public double? AccuracyMeters { get; set; }

    [SugarColumn(Length = 20, IsNullable = true)]
    public string? Provider { get; set; }

    [SugarColumn(IsNullable = false)]
    public bool IsStale { get; set; }

    [SugarColumn(Length = 64, IsNullable = true)]
    public string? WifiSsid { get; set; }

    [SugarColumn(Length = 17, IsNullable = true)]
    public string? WifiBssid { get; set; }

    [SugarColumn(Length = 50, IsNullable = true)]
    public string? ClientIp { get; set; }

    [SugarColumn(IsNullable = true)]
    public int? BatteryPercent { get; set; }

    [SugarColumn(IsNullable = true)]
    public bool? Charging { get; set; }

    [SugarColumn(Length = 40, IsNullable = true)]
    public string? ErrorCode { get; set; }
}

/// <summary>
/// 受管平板的一个电池采样点（电池监控第 1 期）。管家插着电每 5 分钟、没插电每 15 分钟本地采一次，随心跳补报。
/// 量最大，所以照 FaceTrafficHourly 的写法不带审计列；主键 (DeviceRowId, Seq) 兼做去重。
/// 按 SampledAtUtc 保留 30 天。表由版本化迁移 20261206.003 创建，实体不进 SqlSugarContext 的自动建表清单。
/// 枚举类字段一律存安卓常量的原值（见方案「采集」表），由网页翻译成文字。
/// </summary>
[SugarTable("DeviceAgentBatterySample")]
public sealed class DeviceAgentBatterySample
{
    /// <summary>DeviceAgentDevice.Id。</summary>
    [SugarColumn(IsPrimaryKey = true, IsNullable = false)]
    public Guid DeviceRowId { get; set; }

    /// <summary>管家本地自增的样本序号，跨重启、跨升级递增。</summary>
    [SugarColumn(IsPrimaryKey = true, IsNullable = false)]
    public long Seq { get; set; }

    /// <summary>采样时间：平板时钟按心跳 sentAtMs 与服务器时间的差校正后的 UTC。</summary>
    [SugarColumn(IsNullable = false)]
    public DateTime SampledAtUtc { get; set; }

    /// <summary>主后台收到这批样本的时间。</summary>
    [SugarColumn(IsNullable = false)]
    public DateTime ReceivedAtUtc { get; set; }

    /// <summary>电量 0–100。</summary>
    [SugarColumn(IsNullable = true)]
    public byte? Level { get; set; }

    /// <summary>EXTRA_STATUS：1 未知、2 充电中、3 放电、4 未在充电、5 已充满。</summary>
    [SugarColumn(IsNullable = true)]
    public byte? Status { get; set; }

    /// <summary>EXTRA_PLUGGED 位掩码：0 没插电、1 交流、2 USB、4 无线、8 底座。</summary>
    [SugarColumn(IsNullable = true)]
    public byte? Plugged { get; set; }

    /// <summary>EXTRA_HEALTH：1 未知、2 良好、3 过热、4 损坏、5 过压、6 未知故障、7 过冷。</summary>
    [SugarColumn(IsNullable = true)]
    public byte? Health { get; set; }

    /// <summary>EXTRA_CHARGING_STATUS（安卓 14 起）：1 正常、2 过冷停充、3 过热停充、4 长寿命限充、5 自适应。</summary>
    [SugarColumn(IsNullable = true)]
    public byte? ChargingState { get; set; }

    /// <summary>PowerManager 温控级别 0–6。</summary>
    [SugarColumn(IsNullable = true)]
    public byte? ThermalStatus { get; set; }

    /// <summary>电池温度，单位 0.1 ℃。</summary>
    [SugarColumn(IsNullable = true)]
    public short? TemperatureDeciC { get; set; }

    [SugarColumn(IsNullable = true)]
    public short? VoltageMv { get; set; }
}

/// <summary>
/// 一台平板一个悉尼日的电池汇总（每日任务写，同一天重算覆盖）。按 StatDate 保留 400 天。
/// 表由版本化迁移 20261206.003 创建，实体不进 SqlSugarContext 的自动建表清单。
/// </summary>
[SugarTable("DeviceAgentBatteryDaily")]
public sealed class DeviceAgentBatteryDaily
{
    [SugarColumn(IsPrimaryKey = true, IsNullable = false)]
    public Guid DeviceRowId { get; set; }

    /// <summary>悉尼日期（只取日期部分）。</summary>
    [SugarColumn(IsPrimaryKey = true, IsNullable = false, ColumnDataType = "date")]
    public DateTime StatDate { get; set; }

    [SugarColumn(IsNullable = false)]
    public int SampleCount { get; set; }

    /// <summary>插着电的分钟数（按样本间隔累计，间隔超过 20 分钟的那一段不计）。</summary>
    [SugarColumn(IsNullable = false)]
    public int PluggedMinutes { get; set; }

    [SugarColumn(IsNullable = true)]
    public byte? MinLevel { get; set; }

    [SugarColumn(IsNullable = true)]
    public byte? MaxLevel { get; set; }

    [SugarColumn(IsNullable = true)]
    public short? MaxTemperatureDeciC { get; set; }

    [SugarColumn(IsNullable = true)]
    public short? AvgTemperatureDeciC { get; set; }

    [SugarColumn(IsNullable = false)]
    public int MinutesAtOrAbove42C { get; set; }

    /// <summary>电池温度 ≥ 45 ℃ 的累计分钟数；≥ 60 分钟算一个「发热日」。</summary>
    [SugarColumn(IsNullable = false)]
    public int MinutesAtOrAbove45C { get; set; }

    /// <summary>插着电、状态却是「放电 / 未在充电」的累计分钟数。</summary>
    [SugarColumn(IsNullable = false)]
    public int PluggedNotChargingMinutes { get; set; }

    /// <summary>一直插着电的任一 60 分钟内最多掉了几个百分点。</summary>
    [SugarColumn(IsNullable = true)]
    public byte? MaxPluggedDropIn60Min { get; set; }

    [SugarColumn(IsNullable = true)]
    public byte? LastHealth { get; set; }

    /// <summary>汇总时平板最近一次心跳里报的循环次数（只随 current 报，不进样本）。</summary>
    [SugarColumn(IsNullable = true)]
    public int? LastCycleCount { get; set; }

    /// <summary>估算满电容量（mAh，第 2 期起每日任务按最近一次心跳的 CHARGE_COUNTER ÷ 电量% 估，只给「昨天」写；估不出为 null）。</summary>
    [SugarColumn(IsNullable = true)]
    public int? EstimatedCapacityMah { get; set; }

    [SugarColumn(IsNullable = true)]
    public byte? MaxThermalStatus { get; set; }

    [SugarColumn(IsNullable = false)]
    public DateTime ComputedAtUtc { get; set; }
}

/// <summary>
/// 一次电池异常。同一台平板同一类告警同时只开一条：持续中只更新 LastSeenAtUtc（级别只升不降），结案写 ClosedAtUtc。
/// 结案后保留 1 年。表由版本化迁移 20261206.003 创建，实体不进 SqlSugarContext 的自动建表清单。
/// </summary>
[SugarTable("DeviceAgentBatteryAlert")]
public sealed class DeviceAgentBatteryAlert : BaseEntity
{
    [SugarColumn(IsPrimaryKey = true, IsIdentity = true)]
    public long Id { get; set; }

    [SugarColumn(IsNullable = false)]
    public Guid DeviceRowId { get; set; }

    [SugarColumn(Length = 40, IsNullable = false)]
    public string DeviceId { get; set; } = string.Empty;

    /// <summary>开告警时这台平板登记的门店。</summary>
    [SugarColumn(Length = 40, IsNullable = false)]
    public string StoreCode { get; set; } = string.Empty;

    /// <summary>CHRONIC_HEAT / OVERHEAT / PLUGGED_DRAIN / NOT_CHARGING / BATTERY_HEALTH / HIGH_CYCLE_COUNT / LOW_BATTERY。</summary>
    [SugarColumn(Length = 40, IsNullable = false)]
    public string AlertType { get; set; } = string.Empty;

    /// <summary>1 关注、2 告警。</summary>
    [SugarColumn(IsNullable = false)]
    public byte Severity { get; set; }

    [SugarColumn(IsNullable = false)]
    public DateTime OpenedAtUtc { get; set; }

    [SugarColumn(IsNullable = false)]
    public DateTime LastSeenAtUtc { get; set; }

    [SugarColumn(IsNullable = true)]
    public DateTime? ClosedAtUtc { get; set; }

    /// <summary>证据说明（中文），例如「13:05–14:10 插着电从 62% 掉到 55%」。</summary>
    [SugarColumn(Length = 400, IsNullable = true)]
    public string? Detail { get; set; }

    /// <summary>告警级即时推送发出的时间（第 2 期）；同台同类 24 小时内推过就不再推。没推过为 null。</summary>
    [SugarColumn(IsNullable = true)]
    public DateTime? NotifiedAtUtc { get; set; }
}

/// <summary>
/// 一张远程照片（查找设备 · 远程拍照第 1 期）。一条 photo 指令最多前后两张；照片字节在腾讯云 COS 私有对象里，这里只记索引。
/// 收到后 30 天到期（ExpiresAtUtc），每日任务删掉 COS 对象后写 PurgedAtUtc；保全中（HeldAtUtc 非空）的不自动删。
/// 手动删除也是删 COS 对象 + 写 PurgedAtUtc，行本身留着作审计。是到期删还是手动删看审计流水。
/// 表由版本化迁移 20261206.004 创建，实体不进 SqlSugarContext 的自动建表清单。
/// </summary>
[SugarTable("DeviceAgentPhoto")]
public sealed class DeviceAgentPhoto : BaseEntity
{
    [SugarColumn(IsPrimaryKey = true, IsIdentity = true)]
    public long Id { get; set; }

    /// <summary>对外的照片编号（接口路径里用这个），不暴露自增号。</summary>
    [SugarColumn(IsNullable = false)]
    public Guid PhotoGuid { get; set; }

    /// <summary>DeviceAgentCommand.CommandId（类型 photo）。</summary>
    [SugarColumn(IsNullable = false)]
    public long CommandId { get; set; }

    /// <summary>DeviceAgentDevice.Id。</summary>
    [SugarColumn(IsNullable = false)]
    public Guid DeviceRowId { get; set; }

    [SugarColumn(Length = 40, IsNullable = false)]
    public string DeviceId { get; set; } = string.Empty;

    /// <summary>收到照片时这台平板登记的门店（之后改门店不回改）。</summary>
    [SugarColumn(Length = 40, IsNullable = false)]
    public string StoreCode { get; set; } = string.Empty;

    /// <summary>front / back。</summary>
    [SugarColumn(Length = 10, IsNullable = false)]
    public string Lens { get; set; } = string.Empty;

    /// <summary>平板记下的拍照时刻（平板时钟，可能不准）；没报或不合理为 null。</summary>
    [SugarColumn(IsNullable = true, ColumnDataType = "datetime2")]
    public DateTime? CapturedAtUtc { get; set; }

    /// <summary>主后台收到照片的时间（服务器时钟），到期时间按它算。</summary>
    [SugarColumn(IsNullable = false, ColumnDataType = "datetime2")]
    public DateTime ReceivedAtUtc { get; set; }

    [SugarColumn(IsNullable = false)]
    public int Width { get; set; }

    [SugarColumn(IsNullable = false)]
    public int Height { get; set; }

    [SugarColumn(IsNullable = false)]
    public int Bytes { get; set; }

    /// <summary>照片字节的 SHA-256（小写十六进制），交警方时可以证明没改过。</summary>
    [SugarColumn(Length = 64, IsNullable = false)]
    public string Sha256 { get; set; } = string.Empty;

    /// <summary>管家判断拍到的是黑的（在包里、扣着放、关了灯）。</summary>
    [SugarColumn(IsNullable = false)]
    public bool IsDark { get; set; }

    /// <summary>COS 对象键，带随机段，知道指令编号也猜不出来。</summary>
    [SugarColumn(Length = 300, IsNullable = false)]
    public string ObjectKey { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false, ColumnDataType = "datetime2")]
    public DateTime ExpiresAtUtc { get; set; }

    [SugarColumn(Length = 100, IsNullable = true)]
    public string? HeldBy { get; set; }

    /// <summary>保全时间；非空表示保全中，不自动删。</summary>
    [SugarColumn(IsNullable = true, ColumnDataType = "datetime2")]
    public DateTime? HeldAtUtc { get; set; }

    [SugarColumn(Length = 200, IsNullable = true)]
    public string? HoldReason { get; set; }

    /// <summary>COS 对象已删除的时间（到期清理或手动删除）。非空后不能再取图。</summary>
    [SugarColumn(IsNullable = true, ColumnDataType = "datetime2")]
    public DateTime? PurgedAtUtc { get; set; }
}

/// <summary>
/// 远程照片的审计流水，只增不改（不带审计列）：下指令、上传、看、下载、保全、取消保全、手动删除、到期清理各写一行。
/// 保留年限待法务定，第 1 期不自动清。表由版本化迁移 20261206.004 创建，实体不进 SqlSugarContext 的自动建表清单。
/// </summary>
[SugarTable("DeviceAgentPhotoEvent")]
public sealed class DeviceAgentPhotoEvent
{
    [SugarColumn(IsPrimaryKey = true, IsIdentity = true)]
    public long Id { get; set; }

    [SugarColumn(IsNullable = false, ColumnDataType = "datetime2")]
    public DateTime AtUtc { get; set; }

    /// <summary>REQUESTED / UPLOADED / VIEWED / DOWNLOADED / HELD / UNHELD / DELETED / PURGED。</summary>
    [SugarColumn(Length = 20, IsNullable = false)]
    public string EventType { get; set; } = string.Empty;

    /// <summary>操作人账号；平板上传记 device-agent，到期清理记 system。</summary>
    [SugarColumn(Length = 100, IsNullable = false)]
    public string Actor { get; set; } = string.Empty;

    [SugarColumn(Length = 50, IsNullable = true)]
    public string? ClientIp { get; set; }

    [SugarColumn(IsNullable = false)]
    public long CommandId { get; set; }

    /// <summary>DeviceAgentPhoto.Id；下指令（REQUESTED）时还没有照片，为 null。</summary>
    [SugarColumn(IsNullable = true)]
    public long? PhotoId { get; set; }

    [SugarColumn(IsNullable = false)]
    public Guid DeviceRowId { get; set; }

    [SugarColumn(Length = 40, IsNullable = false)]
    public string StoreCode { get; set; } = string.Empty;

    /// <summary>下指令时的理由代码（NOT_FOUND_IN_STORE / SUSPECTED_STOLEN / OTHER）；其它事件为 null。</summary>
    [SugarColumn(Length = 40, IsNullable = true)]
    public string? ReasonCode { get; set; }

    /// <summary>理由说明、保全 / 删除理由、上传的尺寸等。</summary>
    [SugarColumn(Length = 200, IsNullable = true)]
    public string? Detail { get; set; }
}

/// <summary>
/// 单台平板「锁机设置」的修改记录：每改一次写一行，记下谁、什么时候、从什么改成什么。
/// 当前设置在 DeviceAgentDevice.KioskOverride 上，这张表只用来追溯，不参与下发。
/// 表由版本化迁移 20261206.006 创建，实体不进 SqlSugarContext 的自动建表清单。
/// </summary>
[SugarTable("DeviceAgentKioskOverrideChange")]
public sealed class DeviceAgentKioskOverrideChange : BaseEntity
{
    [SugarColumn(IsPrimaryKey = true, IsIdentity = true)]
    public long Id { get; set; }

    /// <summary>DeviceAgentDevice.Id。</summary>
    [SugarColumn(IsNullable = false)]
    public Guid DeviceRowId { get; set; }

    [SugarColumn(Length = 40, IsNullable = false)]
    public string DeviceId { get; set; } = string.Empty;

    /// <summary>修改时这台平板登记的门店（之后改门店不回改）。</summary>
    [SugarColumn(Length = 40, IsNullable = false)]
    public string StoreCode { get; set; } = string.Empty;

    /// <summary>改之前的设置：follow / lock / unlock。</summary>
    [SugarColumn(Length = 10, IsNullable = false)]
    public string FromMode { get; set; } = string.Empty;

    /// <summary>改之后的设置：follow / lock / unlock。</summary>
    [SugarColumn(Length = 10, IsNullable = false)]
    public string ToMode { get; set; } = string.Empty;

    [SugarColumn(Length = 200, IsNullable = true)]
    public string? Note { get; set; }

    [SugarColumn(Length = 100, IsNullable = false)]
    public string ChangedBy { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false, ColumnDataType = "datetime2")]
    public DateTime ChangedAtUtc { get; set; }
}

/// <summary>
/// 丢失案件（查找设备 · 丢失模式）：从「标记丢失」到平板确认解除。一台平板最多一个开着的（过滤唯一索引 DeviceRowId WHERE IsOpen = 1）。
/// 表由版本化迁移 20261207.001 创建，实体不进 SqlSugarContext 的自动建表清单。
/// </summary>
[SugarTable("DeviceAgentLostCase")]
public sealed class DeviceAgentLostCase : BaseEntity
{
    [SugarColumn(IsPrimaryKey = true, IsIdentity = true)]
    public long Id { get; set; }

    /// <summary>DeviceAgentDevice.Id。</summary>
    [SugarColumn(IsNullable = false)]
    public Guid DeviceRowId { get; set; }

    [SugarColumn(Length = 40, IsNullable = false)]
    public string DeviceId { get; set; } = string.Empty;

    /// <summary>标记时这台平板登记的门店（之后改门店不回改）。</summary>
    [SugarColumn(Length = 40, IsNullable = false)]
    public string StoreCode { get; set; } = string.Empty;

    /// <summary>OPEN、RELEASING 都是 true，CLOSED 才是 false。</summary>
    [SugarColumn(IsNullable = false)]
    public bool IsOpen { get; set; }

    /// <summary>OPEN 丢失中 / RELEASING 已点「已找回」、等平板确认 / CLOSED 已结案。</summary>
    [SugarColumn(Length = 12, IsNullable = false)]
    public string Status { get; set; } = string.Empty;

    /// <summary>STOLEN / MISSING / NOT_RETURNED / OTHER。NOT_RETURNED（员工未归还）不高频定位、不自动拍照。</summary>
    [SugarColumn(Length = 20, IsNullable = false)]
    public string ReasonCode { get; set; } = string.Empty;

    [SugarColumn(Length = 200, IsNullable = true)]
    public string? ReasonNote { get; set; }

    /// <summary>锁屏上显示的电话。</summary>
    [SugarColumn(Length = 30, IsNullable = false)]
    public string ContactPhone { get; set; } = string.Empty;

    /// <summary>锁屏上显示的留言（最多 120 字）。</summary>
    [SugarColumn(Length = 200, IsNullable = false)]
    public string Message { get; set; } = string.Empty;

    /// <summary>从 1 起，改一次留言 / 电话加 1。平板靠它知道内容变了。</summary>
    [SugarColumn(IsNullable = false)]
    public int Rev { get; set; }

    /// <summary>解锁 PIN 的 DataProtection 密文；结案时清空。库里从不存明文。</summary>
    [SugarColumn(ColumnDataType = StaticConfig.CodeFirst_BigString, IsNullable = true)]
    public string? PinCipher { get; set; }

    /// <summary>主后台第一次收到「PIN 已设上」的时间。有值后策略不再下发 PIN。</summary>
    [SugarColumn(IsNullable = true, ColumnDataType = "datetime2")]
    public DateTime? PinAppliedAtUtc { get; set; }

    /// <summary>主后台第一次收到「已锁屏」的时间。</summary>
    [SugarColumn(IsNullable = true, ColumnDataType = "datetime2")]
    public DateTime? LockedAtUtc { get; set; }

    /// <summary>重新联网时自动拍照：标记时单独勾，默认不勾；点「停止」后为 false。</summary>
    [SugarColumn(IsNullable = false)]
    public bool AutoPhoto { get; set; }

    /// <summary>自动拍照到什么时候自动停（标记或续期后 72 小时）。从没勾过为 null。</summary>
    [SugarColumn(IsNullable = true, ColumnDataType = "datetime2")]
    public DateTime? AutoPhotoUntilUtc { get; set; }

    [SugarColumn(IsNullable = true, ColumnDataType = "datetime2")]
    public DateTime? LastAutoPhotoAtUtc { get; set; }

    /// <summary>
    /// 上一次判定「这次重新联网要不要拍」的时间。早于 LastReconnectAtUtc = 这次联网还没判过；
    /// 靠它做条件更新，保证一次联网只判一次。
    /// </summary>
    [SugarColumn(IsNullable = true, ColumnDataType = "datetime2")]
    public DateTime? AutoPhotoCheckedAtUtc { get; set; }

    /// <summary>平板最近一次联系主后台的时间（不到 60 秒不重复写库，所以可能晚一分钟）。</summary>
    [SugarColumn(IsNullable = true, ColumnDataType = "datetime2")]
    public DateTime? LastContactAtUtc { get; set; }

    [SugarColumn(IsNullable = true, ColumnDataType = "datetime2")]
    public DateTime? LastReconnectAtUtc { get; set; }

    [SugarColumn(IsNullable = false)]
    public int ReconnectCount { get; set; }

    /// <summary>有一次重新联网还没人点「知道了」。</summary>
    [SugarColumn(IsNullable = false)]
    public bool ReconnectUnacknowledged { get; set; }

    /// <summary>已收到的最大位置序号。平板没收到响应重传时，靠它不重复写。</summary>
    [SugarColumn(IsNullable = false)]
    public long LastLocationSeq { get; set; }

    [SugarColumn(Length = 100, IsNullable = false)]
    public string MarkedBy { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false, ColumnDataType = "datetime2")]
    public DateTime MarkedAtUtc { get; set; }

    [SugarColumn(Length = 100, IsNullable = true)]
    public string? FoundBy { get; set; }

    [SugarColumn(IsNullable = true, ColumnDataType = "datetime2")]
    public DateTime? FoundAtUtc { get; set; }

    /// <summary>FOUND 已找回 / MISTAKEN 误标。</summary>
    [SugarColumn(Length = 20, IsNullable = true)]
    public string? FoundReason { get; set; }

    [SugarColumn(Length = 200, IsNullable = true)]
    public string? FoundNote { get; set; }

    [SugarColumn(IsNullable = true, ColumnDataType = "datetime2")]
    public DateTime? ClosedAtUtc { get; set; }

    /// <summary>结案后，这个案件的位置和自动拍的照片留到什么时候（结案 + 90 天）；没结案为 null，一直留着。</summary>
    [SugarColumn(IsNullable = true, ColumnDataType = "datetime2")]
    public DateTime? RetainUntilUtc { get; set; }
}

/// <summary>
/// 丢失案件的事件流水，只增不改，给案件时间线和审计用。只有文字行，不随位置和照片一起清。
/// 表由版本化迁移 20261207.001 创建，实体不进 SqlSugarContext 的自动建表清单。
/// </summary>
[SugarTable("DeviceAgentLostEvent")]
public sealed class DeviceAgentLostEvent
{
    [SugarColumn(IsPrimaryKey = true, IsIdentity = true)]
    public long Id { get; set; }

    [SugarColumn(IsNullable = false)]
    public long CaseId { get; set; }

    /// <summary>DeviceAgentDevice.Id。</summary>
    [SugarColumn(IsNullable = false)]
    public Guid DeviceRowId { get; set; }

    /// <summary>取值见 DeviceAgentLostEventTypes。</summary>
    [SugarColumn(Length = 30, IsNullable = false)]
    public string EventType { get; set; } = string.Empty;

    /// <summary>操作人账号；平板上报记 device-agent，主后台自动做的记 system。</summary>
    [SugarColumn(Length = 100, IsNullable = false)]
    public string Actor { get; set; } = string.Empty;

    [SugarColumn(Length = 50, IsNullable = true)]
    public string? ClientIp { get; set; }

    /// <summary>DeviceAgentCommand.CommandId：自动拍照下的拍照指令、解除时下的重置密码指令；其它事件为 null。</summary>
    [SugarColumn(IsNullable = true)]
    public long? CommandId { get; set; }

    [SugarColumn(Length = 400, IsNullable = true)]
    public string? Detail { get; set; }

    [SugarColumn(IsNullable = false, ColumnDataType = "datetime2")]
    public DateTime AtUtc { get; set; }
}

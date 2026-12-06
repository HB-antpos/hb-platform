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

    /// <summary>periodic / locate。</summary>
    [SugarColumn(Length = 20, IsNullable = false)]
    public string Reason { get; set; } = string.Empty;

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

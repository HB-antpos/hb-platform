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

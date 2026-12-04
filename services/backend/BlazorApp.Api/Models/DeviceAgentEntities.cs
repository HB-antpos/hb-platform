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

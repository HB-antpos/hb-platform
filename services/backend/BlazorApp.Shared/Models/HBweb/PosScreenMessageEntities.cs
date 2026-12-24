using SqlSugar;

namespace BlazorApp.Shared.Models;

// 收银屏消息的五张表，全部由版本号迁移 20261209.001-pos-screen-message 创建。
// 实体不进 SqlSugarContext 的自动建表清单，也不进任何 InitTables；所有时间列都是 UTC 的 datetime2。

/// <summary>
/// 一条收银屏消息：总部 / 店长在员工 App 发给一家分店的收银设备（Windows 收银、大屏平板），在收银屏上常驻到
/// 「确认 / 撤回 / 到期」为止。AckMode：any = 一台确认即全店收起；each = 每台都要确认。
/// </summary>
[SugarTable("PosScreenMessage")]
public sealed class PosScreenMessage
{
    /// <summary>小写 guid。</summary>
    [SugarColumn(IsPrimaryKey = true, IsNullable = false, Length = 36)]
    public string Id { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false, Length = 50)]
    public string StoreCode { get; set; } = string.Empty;

    /// <summary>true = 该店全部收银设备；false = 见 <see cref="PosScreenMessageDevice"/>。</summary>
    [SugarColumn(IsNullable = false)]
    public bool TargetAllDevices { get; set; }

    /// <summary>列宽 1000；接口限制 1–300 个字符。</summary>
    [SugarColumn(IsNullable = false, Length = 1000)]
    public string Body { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false)]
    public bool IsUrgent { get; set; }

    [SugarColumn(IsNullable = false, Length = 16)]
    public string AckMode { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false, ColumnDataType = "datetime2")]
    public DateTime ExpiresAtUtc { get; set; }

    /// <summary>发送人的账号 guid；确认后的推送按它找人。</summary>
    [SugarColumn(IsNullable = false, Length = 64)]
    public string SenderUserId { get; set; } = string.Empty;

    /// <summary>发送人的显示名（收银屏卡片上展示）。</summary>
    [SugarColumn(IsNullable = false, Length = 100)]
    public string SenderName { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false, ColumnDataType = "datetime2")]
    public DateTime CreatedAtUtc { get; set; }

    [SugarColumn(IsNullable = true, ColumnDataType = "datetime2")]
    public DateTime? RevokedAtUtc { get; set; }

    [SugarColumn(IsNullable = true, Length = 100)]
    public string? RevokedBy { get; set; }

    /// <summary>发送幂等键：非空时唯一（过滤唯一索引），同一个键重复提交返回同一条消息。</summary>
    [SugarColumn(IsNullable = true, Length = 64)]
    public string? ClientRequestId { get; set; }
}

/// <summary>TargetAllDevices = false 时的目标设备，主键 (MessageId, DeviceCode)。</summary>
[SugarTable("PosScreenMessageDevice")]
public sealed class PosScreenMessageDevice
{
    [SugarColumn(IsPrimaryKey = true, IsNullable = false, Length = 36)]
    public string MessageId { get; set; } = string.Empty;

    [SugarColumn(IsPrimaryKey = true, IsNullable = false, Length = 100)]
    public string DeviceCode { get; set; } = string.Empty;
}

/// <summary>
/// 消息图片。申请直传时先写一行（MessageId 为 null），发送时才挂到消息上，并签好一个有效期盖过消息截止时间的私有下载地址，
/// 收银端直接用这个地址下载，不带设备凭据。
/// </summary>
[SugarTable("PosScreenMessageImage")]
public sealed class PosScreenMessageImage
{
    [SugarColumn(IsPrimaryKey = true, IsNullable = false, Length = 36)]
    public string Id { get; set; } = string.Empty;

    [SugarColumn(IsNullable = true, Length = 36)]
    public string? MessageId { get; set; }

    [SugarColumn(IsNullable = false, Length = 300)]
    public string ObjectKey { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false, Length = 64)]
    public string ContentType { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false)]
    public long SizeBytes { get; set; }

    [SugarColumn(IsNullable = true)]
    public int? Width { get; set; }

    [SugarColumn(IsNullable = true)]
    public int? Height { get; set; }

    [SugarColumn(IsNullable = false)]
    public int SortOrder { get; set; }

    /// <summary>上传人的账号 guid；发送时只认本人上传的图片。</summary>
    [SugarColumn(IsNullable = false, Length = 64)]
    public string UploadedBy { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false, ColumnDataType = "datetime2")]
    public DateTime CreatedAtUtc { get; set; }

    [SugarColumn(IsNullable = true, Length = 2000)]
    public string? DownloadUrl { get; set; }

    [SugarColumn(IsNullable = true, ColumnDataType = "datetime2")]
    public DateTime? DownloadUrlExpiresAtUtc { get; set; }
}

/// <summary>
/// 回执：每条消息每台设备一行，主键 (MessageId, DeviceCode)。由 Hbpos.Api 写；
/// 只有 <see cref="SenderNotifiedAtUtc"/> 由主后台的推送任务写（推送给发送人之后）。
/// </summary>
[SugarTable("PosScreenMessageReceipt")]
public sealed class PosScreenMessageReceipt
{
    [SugarColumn(IsPrimaryKey = true, IsNullable = false, Length = 36)]
    public string MessageId { get; set; } = string.Empty;

    [SugarColumn(IsPrimaryKey = true, IsNullable = false, Length = 100)]
    public string DeviceCode { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false, Length = 50)]
    public string StoreCode { get; set; } = string.Empty;

    [SugarColumn(IsNullable = true, Length = 32)]
    public string? DeviceSystem { get; set; }

    /// <summary>第一次把这条消息下发给这台设备的时间。</summary>
    [SugarColumn(IsNullable = false, ColumnDataType = "datetime2")]
    public DateTime DeliveredAtUtc { get; set; }

    [SugarColumn(IsNullable = true, ColumnDataType = "datetime2")]
    public DateTime? AckedAtUtc { get; set; }

    [SugarColumn(IsNullable = true, Length = 64)]
    public string? AckedByCashierId { get; set; }

    [SugarColumn(IsNullable = true, Length = 100)]
    public string? AckedByCashierName { get; set; }

    [SugarColumn(IsNullable = false)]
    public int MinimizeCount { get; set; }

    [SugarColumn(IsNullable = true, Length = 64)]
    public string? AppVersion { get; set; }

    [SugarColumn(IsNullable = true, ColumnDataType = "datetime2")]
    public DateTime? SenderNotifiedAtUtc { get; set; }
}

/// <summary>哪些设备的收银程序已经支持收银屏消息（轮询过消息接口）。由 Hbpos.Api 写，主后台只读。</summary>
[SugarTable("PosScreenMessageClient")]
public sealed class PosScreenMessageClient
{
    [SugarColumn(IsPrimaryKey = true, IsNullable = false, Length = 100)]
    public string DeviceCode { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false, Length = 50)]
    public string StoreCode { get; set; } = string.Empty;

    [SugarColumn(IsNullable = true, Length = 32)]
    public string? DeviceSystem { get; set; }

    [SugarColumn(IsNullable = true, Length = 64)]
    public string? AppVersion { get; set; }

    [SugarColumn(IsNullable = false, ColumnDataType = "datetime2")]
    public DateTime FirstSeenAtUtc { get; set; }

    [SugarColumn(IsNullable = false, ColumnDataType = "datetime2")]
    public DateTime LastSeenAtUtc { get; set; }
}

/// <summary>
/// 标明一条收银屏消息是「名单比对提醒」（迁移 20261224.001-face-hit-photo-alert）。这类消息由系统生成：
/// 图片 SortOrder 0 = 名单原始照片、1 = 当前抓拍照片；不进员工 App 的消息列表，确认后也不推送给发送人；
/// 只下发给认识它的新版收银端。
/// </summary>
[SugarTable("PosScreenMessageFaceHit")]
public sealed class PosScreenMessageFaceHit
{
    [SugarColumn(IsPrimaryKey = true, IsNullable = false, Length = 36)]
    public string MessageId { get; set; } = string.Empty;

    /// <summary>对应的命中任务 FaceMatchTask.TaskId。</summary>
    [SugarColumn(IsNullable = false, Length = 32)]
    public string TaskId { get; set; } = string.Empty;

    /// <summary>相似度 0–100，不是「同一个人的概率」。</summary>
    [SugarColumn(IsNullable = false)]
    public int ScorePercent { get; set; }

    [SugarColumn(IsNullable = false, ColumnDataType = "datetime2")]
    public DateTime CapturedAtUtc { get; set; }
}

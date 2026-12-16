using SqlSugar;

namespace BlazorApp.Shared.Models;

// 员工 App 邮件的三张表，全部由版本号迁移 20261216.002-mail-accounts 创建。
// 实体不进 SqlSugarContext 的自动建表清单，也不进任何 InitTables；所有时间列都是 UTC 的 datetime2。
// 列宽必须与 MailAccountSchema 一致（迁移的 VerifySql 会校验）。

/// <summary>
/// 接入的邮箱。Kind = store：分店邮箱（StoreCode 必填，一家店一条）；Kind = personal：员工自己的工作邮箱（OwnerUserGuid 必填，一人可以有多条）。
/// 密码用 DataProtection（独立 purpose）加密后存 EncryptedPassword，接口永远不返回。
/// Status：active 正常；disabled 管理员停用；auth_failed 登录被邮件服务器拒绝（停止重试，等人重新填密码）。
/// </summary>
[SugarTable("MailAccount")]
public sealed class MailAccount
{
    [SugarColumn(IsPrimaryKey = true, IsNullable = false, Length = 36)]
    public string Id { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false, Length = 16)]
    public string Kind { get; set; } = string.Empty;

    [SugarColumn(IsNullable = true, Length = 50)]
    public string? StoreCode { get; set; }

    [SugarColumn(IsNullable = true, Length = 64)]
    public string? OwnerUserGuid { get; set; }

    [SugarColumn(IsNullable = false, Length = 254)]
    public string Address { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false, Length = 2000)]
    public string EncryptedPassword { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false, Length = 16)]
    public string Status { get; set; } = string.Empty;

    [SugarColumn(IsNullable = true, ColumnDataType = "datetime2")]
    public DateTime? LastSuccessAtUtc { get; set; }

    [SugarColumn(IsNullable = true, ColumnDataType = "datetime2")]
    public DateTime? LastFailureAtUtc { get; set; }

    [SugarColumn(IsNullable = true, Length = 200)]
    public string? LastFailureReason { get; set; }

    [SugarColumn(IsNullable = false, ColumnDataType = "datetime2")]
    public DateTime CreatedAtUtc { get; set; }

    [SugarColumn(IsNullable = false, Length = 100)]
    public string CreatedBy { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false, ColumnDataType = "datetime2")]
    public DateTime UpdatedAtUtc { get; set; }

    [SugarColumn(IsNullable = false, Length = 100)]
    public string UpdatedBy { get; set; } = string.Empty;
}

/// <summary>每人每个邮箱的偏好：新信推送开关、签名。主键 (AccountId, UserGuid)。</summary>
[SugarTable("MailAccountPreference")]
public sealed class MailAccountPreference
{
    [SugarColumn(IsPrimaryKey = true, IsNullable = false, Length = 36)]
    public string AccountId { get; set; } = string.Empty;

    [SugarColumn(IsPrimaryKey = true, IsNullable = false, Length = 64)]
    public string UserGuid { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false)]
    public bool PushEnabled { get; set; }

    [SugarColumn(IsNullable = true, Length = 1000)]
    public string? Signature { get; set; }

    [SugarColumn(IsNullable = false, ColumnDataType = "datetime2")]
    public DateTime UpdatedAtUtc { get; set; }
}

/// <summary>
/// 从 App 发出的每封信一行：谁、从哪个邮箱、发给谁、主题、结果。不存正文和附件内容。
/// (AccountId, ClientRequestId) 唯一：网络重试同一次发送不会发出两封。Status：sending / sent / failed / bounced。
/// </summary>
[SugarTable("MailSendJob")]
public sealed class MailSendJob
{
    [SugarColumn(IsPrimaryKey = true, IsNullable = false, Length = 36)]
    public string Id { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false, Length = 36)]
    public string AccountId { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false, Length = 64)]
    public string ClientRequestId { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false, Length = 64)]
    public string SenderUserGuid { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false, Length = 100)]
    public string SenderName { get; set; } = string.Empty;

    /// <summary>收件人地址，逗号分隔（含抄送）。</summary>
    [SugarColumn(IsNullable = false, Length = 2000)]
    public string ToAddresses { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false, Length = 500)]
    public string Subject { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false)]
    public int AttachmentCount { get; set; }

    [SugarColumn(IsNullable = false, Length = 16)]
    public string Status { get; set; } = string.Empty;

    [SugarColumn(IsNullable = true, Length = 500)]
    public string? FailureReason { get; set; }

    [SugarColumn(IsNullable = true, Length = 300)]
    public string? MessageIdHeader { get; set; }

    /// <summary>已把一份存进邮箱的「已发送」文件夹（别的邮箱 app 里也看得到）。</summary>
    [SugarColumn(IsNullable = false)]
    public bool SentCopySaved { get; set; }

    [SugarColumn(IsNullable = false, ColumnDataType = "datetime2")]
    public DateTime CreatedAtUtc { get; set; }

    [SugarColumn(IsNullable = true, ColumnDataType = "datetime2")]
    public DateTime? FinishedAtUtc { get; set; }
}

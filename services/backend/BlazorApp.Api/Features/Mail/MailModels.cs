namespace BlazorApp.Api.Features.Mail;

/// <summary>邮件接口的错误码；控制器按它映射 HTTP 状态。</summary>
public static class MailErrorCodes
{
    public const string Disabled = "MAIL_DISABLED";
    public const string InvalidRequest = "MAIL_INVALID_REQUEST";
    public const string Forbidden = "MAIL_FORBIDDEN";
    public const string NotFound = "MAIL_NOT_FOUND";
    public const string Conflict = "MAIL_CONFLICT";

    /// <summary>邮件服务器拒绝了这个邮箱的登录（密码不对或被改了）。HTTP 409，App 提示「重新输入密码」。</summary>
    public const string AuthFailed = "MAIL_AUTH_FAILED";

    /// <summary>连不上邮件服务器或临时出错。HTTP 502。</summary>
    public const string Unavailable = "MAIL_UNAVAILABLE";

    public const string RateLimited = "MAIL_RATE_LIMITED";
}

public static class MailKinds
{
    public const string Store = "store";
    public const string Personal = "personal";
}

public static class MailAccountStatuses
{
    public const string Active = "active";
    public const string Disabled = "disabled";
    public const string AuthFailed = "auth_failed";
}

public static class MailSendStatuses
{
    public const string Sending = "sending";
    public const string Sent = "sent";
    public const string Failed = "failed";
    public const string Bounced = "bounced";
}

/// <summary>连接邮件服务器要用的凭据（已解密，只在内存里）。</summary>
public sealed record MailCredentials(string Address, string Password);

public sealed record MailFolderDto(string Key, string Name, int Total, int Unread);

public sealed record MailAddressDto(string? Name, string Address);

public sealed record MailSummaryDto(
    string Uid,
    string Folder,
    string Subject,
    MailAddressDto? From,
    DateTime? DateUtc,
    string Preview,
    bool IsRead,
    bool HasAttachments);

public sealed record MailListDto(IReadOnlyList<MailSummaryDto> Items, int Total, bool HasMore);

public sealed record MailAttachmentDto(int Index, string FileName, string ContentType, long SizeBytes);

public sealed record MailDetailDto(
    string Uid,
    string Folder,
    string Subject,
    MailAddressDto? From,
    IReadOnlyList<MailAddressDto> To,
    IReadOnlyList<MailAddressDto> Cc,
    DateTime? DateUtc,
    bool IsRead,
    /// <summary>已按白名单清洗的 HTML 正文（没有脚本 / 外部图片 / 外链样式）；纯文本信为 null。</summary>
    string? SafeHtml,
    string Text,
    /// <summary>正文里被拦掉的外部图片数；App 提示「已隐藏 N 张外部图片」。</summary>
    int BlockedImageCount,
    IReadOnlyList<MailAttachmentDto> Attachments,
    string? MessageId);

public sealed record MailAttachmentContent(string FileName, string ContentType, byte[] Bytes);

/// <summary>要发出的一封信；附件内容已在内存里（大小在服务里校验过）。</summary>
public sealed record MailOutgoing(
    MailCredentials From,
    string? FromDisplayName,
    IReadOnlyList<string> To,
    IReadOnlyList<string> Cc,
    string Subject,
    string Text,
    string? InReplyToMessageId,
    IReadOnlyList<MailAttachmentContent> Attachments);

public sealed record MailSendOutcome(string MessageId, bool SentCopySaved);

/// <summary>网关抛出的异常：Kind 区分登录失败 / 服务器不可用 / 请求本身有问题。</summary>
public sealed class MailGatewayException(MailGatewayFailure kind, string message, Exception? inner = null)
    : Exception(message, inner)
{
    public MailGatewayFailure Kind { get; } = kind;
}

public enum MailGatewayFailure
{
    AuthFailed,
    Unavailable,
    NotFound,
    Rejected,
}

// 请求 / 响应体
public sealed class ConnectMailAccountRequest
{
    public string? Address { get; set; }
    public string? Password { get; set; }
}

public sealed class StoreMailAccountRequest
{
    public string? StoreCode { get; set; }
    public string? Address { get; set; }
    public string? Password { get; set; }
}

public sealed class SendMailRequest
{
    public string? AccountId { get; set; }
    public string? ClientRequestId { get; set; }
    public List<string>? To { get; set; }
    public List<string>? Cc { get; set; }
    public string? Subject { get; set; }
    public string? Text { get; set; }

    /// <summary>回复 / 转发时原信的 Message-ID，用来串起会话。</summary>
    public string? InReplyToMessageId { get; set; }

    public List<SendMailAttachment>? Attachments { get; set; }
}

public sealed class SendMailAttachment
{
    public string? FileName { get; set; }
    public string? ContentType { get; set; }
    public string? ContentBase64 { get; set; }
}

public sealed class MailPreferenceRequest
{
    public bool? PushEnabled { get; set; }
    public string? Signature { get; set; }
}

public sealed record MailAccountDto(
    string Id,
    string Kind,
    string? StoreCode,
    string Address,
    string Status,
    string? LastFailureReason,
    DateTime? LastSuccessAtUtc,
    bool PushEnabled,
    string? Signature);

/// <summary>网页后台的分店邮箱一行：看不到正文，只看接入状态。</summary>
public sealed record StoreMailAccountAdminDto(
    string Id,
    string StoreCode,
    string Address,
    string Status,
    string? LastFailureReason,
    DateTime? LastSuccessAtUtc,
    DateTime? LastFailureAtUtc,
    DateTime UpdatedAtUtc,
    string UpdatedBy);

public sealed record MailSendJobDto(
    string Id,
    string AccountId,
    string Address,
    string SenderName,
    string ToAddresses,
    string Subject,
    int AttachmentCount,
    string Status,
    string? FailureReason,
    DateTime CreatedAtUtc,
    DateTime? FinishedAtUtc);

public sealed record MailSendResultDto(string JobId, string Status, bool SentCopySaved);

public sealed record MailActor(
    string UserGuid,
    string UserName,
    string DisplayName,
    bool IsAdmin,
    IReadOnlyCollection<string> StoreCodes,
    bool CanUseStore,
    bool CanUsePersonal)
{
    public bool CanAccessStore(string storeCode) =>
        IsAdmin || StoreCodes.Contains(storeCode, StringComparer.OrdinalIgnoreCase);
}

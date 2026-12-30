namespace BlazorApp.Api.Features.Mail;

/// <summary>邮件接口的错误码；控制器按它映射 HTTP 状态。</summary>
public static class MailErrorCodes
{
    public const string Disabled = "MAIL_DISABLED";
    public const string InvalidRequest = "MAIL_INVALID_REQUEST";
    /// <summary>既不是公司邮箱也不是 Gmail，不支持接入。</summary>
    public const string UnsupportedAddress = "MAIL_ADDRESS_UNSUPPORTED";
    public const string Forbidden = "MAIL_FORBIDDEN";
    public const string NotFound = "MAIL_NOT_FOUND";
    public const string Conflict = "MAIL_CONFLICT";

    /// <summary>邮件服务器拒绝了这个邮箱的登录（密码不对或被改了）。HTTP 409，App 提示「重新输入密码」。</summary>
    public const string AuthFailed = "MAIL_AUTH_FAILED";

    /// <summary>连不上邮件服务器或临时出错。HTTP 502。</summary>
    public const string Unavailable = "MAIL_UNAVAILABLE";

    public const string RateLimited = "MAIL_RATE_LIMITED";

    /// <summary>这个邮箱没开放翻译。HTTP 403，App 把翻译入口收起来。</summary>
    public const string TranslateNotAllowed = "MAIL_TRANSLATE_NOT_ALLOWED";

    /// <summary>今天的翻译次数用完了。HTTP 429。</summary>
    public const string TranslateLimit = "MAIL_TRANSLATE_LIMIT";

    /// <summary>没翻译成，可以重试。HTTP 502。</summary>
    public const string TranslateFailed = "MAIL_TRANSLATE_FAILED";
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

/// <summary>
/// 文件夹键：系统文件夹用固定的小写键（inbox / sent …）；用户自己建的文件夹（Gmail 标签、公司邮箱的文件夹）
/// 用 <c>folder:</c> + 服务器上的全名的 base64url。全名有大小写、分隔符、中文和 % 之类的字符，编码后在网址参数和 App 路由里来回传都不会走样。
/// </summary>
public static class MailFolderKeys
{
    public const string CustomPrefix = "folder:";

    public static string ForCustom(string fullName) =>
        CustomPrefix + Convert.ToBase64String(System.Text.Encoding.UTF8.GetBytes(fullName)).TrimEnd('=').Replace('+', '-').Replace('/', '_');

    /// <summary>是自建文件夹的键就解出全名；格式不对返回 false。</summary>
    public static bool TryParseCustom(string key, out string fullName)
    {
        fullName = string.Empty;
        if (!key.StartsWith(CustomPrefix, StringComparison.Ordinal)) return false;
        var encoded = key[CustomPrefix.Length..].Replace('-', '+').Replace('_', '/');
        encoded = encoded.PadRight(encoded.Length + (4 - encoded.Length % 4) % 4, '=');
        try
        {
            fullName = System.Text.Encoding.UTF8.GetString(Convert.FromBase64String(encoded));
        }
        catch (FormatException)
        {
            return false;
        }

        return fullName.Length > 0;
    }

    /// <summary>接口收到的文件夹参数：空的当收件箱；系统键转小写；自建文件夹的键大小写有意义，原样保留。</summary>
    public static string Normalize(string? folder)
    {
        var value = folder?.Trim();
        if (string.IsNullOrEmpty(value)) return "inbox";
        return value.StartsWith(CustomPrefix, StringComparison.OrdinalIgnoreCase)
            ? CustomPrefix + value[CustomPrefix.Length..]
            : value.ToLowerInvariant();
    }
}

/// <summary>
/// 信件列表的筛选：全部 / 未读 / 已读 / 加了星标 / 带附件。都在邮件服务器上搜，分页和总数跟着筛选走。
/// 旧版 App 只会传 unreadOnly=true，等同 unread。
/// </summary>
public static class MailListFilters
{
    public const string All = "all";
    public const string Unread = "unread";
    public const string Read = "read";
    public const string Flagged = "flagged";
    public const string Attachments = "attachments";

    /// <summary>不认识的值当「全部」：新版 App 以后加了新筛选、后台还没跟上时，至少还能看到信。</summary>
    public static string Normalize(string? filter, bool unreadOnly)
    {
        var value = filter?.Trim().ToLowerInvariant();
        if (string.IsNullOrEmpty(value)) return unreadOnly ? Unread : All;
        return value is Unread or Read or Flagged or Attachments ? value : All;
    }
}

public sealed record MailAddressDto(string? Name, string Address);

public sealed record MailSummaryDto(
    string Uid,
    string Folder,
    string Subject,
    MailAddressDto? From,
    DateTime? DateUtc,
    string Preview,
    bool IsRead,
    bool HasAttachments,
    /// <summary>加了星标（IMAP \Flagged；Gmail 的星标就是它）。</summary>
    bool IsFlagged = false);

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

/// <summary>把同一个文件夹里的几封信一起标成已读 / 未读。</summary>
public sealed class MailBulkReadRequest
{
    public string? Folder { get; set; }
    public List<string>? Uids { get; set; }
    public bool Read { get; set; } = true;
}

/// <summary>批量标记的结果：实际处理了几封（去重后）。</summary>
public sealed record MailBulkReadResultDto(int Count);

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
    string? Signature,
    bool CanTranslate,
    // 分店邮箱显示用的分店名称；个人邮箱和查不到分店时为 null，App 退回显示分店代码。
    string? StoreName = null);

/// <summary>翻译一封信里的一段（长信由 App 切成几段分别来问）。</summary>
public sealed class MailTranslationRequest
{
    /// <summary>zh 或 en。</summary>
    public string? Target { get; set; }

    /// <summary>这封信的主题，每段都带上：断开以后不看主题会看不懂。没有就不填。</summary>
    public string? Subject { get; set; }

    public string? Text { get; set; }
}

/// <summary>译文。Missing 是原文里有、译文里找不到的数字和货号，App 标黄提醒看原文。</summary>
public sealed record MailTranslationDto(string Subject, string Text, IReadOnlyList<string> Missing);

/// <summary>把要说的中文写成一封完整的英文信。</summary>
public sealed class MailDraftTranslationRequest
{
    public string? Text { get; set; }

    /// <summary>新写的信才传；回复和转发的主题不翻。</summary>
    public string? Subject { get; set; }

    /// <summary>要回的那封信的最新一段，只用来定称呼、语气和用词。新写的信和转发不传。</summary>
    public string? Original { get; set; }
}

/// <summary>
/// 从称呼到落款的完整英文信。Missing 是中文里有、英文里找不到的数字和货号；Extra 是英文里多出来、中文没写的数字。
/// </summary>
public sealed record MailDraftTranslationDto(string Subject, string Text, IReadOnlyList<string> Missing, IReadOnlyList<string> Extra);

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

/// <param name="IsAdmin">分店不受限。仓库经理在旧口径下也算，所以不能拿它当「是不是管理员」。</param>
/// <param name="IsSuperAdmin">主后台的管理员角色，仓库经理不算。翻译只给管理员用时看它。</param>
public sealed record MailActor(
    string UserGuid,
    string UserName,
    string DisplayName,
    bool IsAdmin,
    IReadOnlyCollection<string> StoreCodes,
    bool CanUseStore,
    bool CanUsePersonal,
    bool IsSuperAdmin = false)
{
    public bool CanAccessStore(string storeCode) =>
        IsAdmin || StoreCodes.Contains(storeCode, StringComparer.OrdinalIgnoreCase);
}

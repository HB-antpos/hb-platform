namespace BlazorApp.Api.Features.Mail;

/// <summary>一个邮箱该连哪台服务器。SavesSentCopy：服务器发信后自己会存「已发送」，我们不能再存一份。</summary>
public sealed record MailServer(string ImapHost, int ImapPort, string SmtpHost, int SmtpPort, bool IsGmail)
{
    public bool SavesSentCopy => IsGmail;
}

/// <summary>
/// 按邮箱地址的后缀选邮件服务器：Gmail 连 Google，其余连公司 cPanel 服务器。
/// 服务器由地址推出来，不存库，也不让用户自己填主机名（否则能让主后台去连任意地址）。
/// </summary>
public static class MailServers
{
    /// <summary>Google 的应用专用密码固定 16 位；Google 页面上显示成四组，中间带空格。</summary>
    public const int GmailAppPasswordLength = 16;

    public static MailServer For(MailOptions options, string address) => IsGmail(address)
        ? new MailServer("imap.gmail.com", 993, "smtp.gmail.com", 465, true)
        : new MailServer(options.Host, options.ImapPort, options.Host, options.SmtpPort, false);

    public static bool IsGmail(string address) => Domain(address) is "gmail.com" or "googlemail.com";

    public static bool IsCompany(MailOptions options, string address) =>
        options.CompanyDomains.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .Contains(Domain(address), StringComparer.OrdinalIgnoreCase);

    /// <summary>去掉从 Google 页面复制专用密码时带上的空格（含不换行空格）。公司邮箱的密码不能动，空格可能是密码的一部分。</summary>
    public static string NormalizePassword(string address, string password) =>
        IsGmail(address) ? string.Concat(password.Where(c => !char.IsWhiteSpace(c))) : password;

    private static string Domain(string address) => address[(address.LastIndexOf('@') + 1)..].ToLowerInvariant();
}

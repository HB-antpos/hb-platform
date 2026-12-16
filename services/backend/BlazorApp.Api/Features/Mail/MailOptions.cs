using Microsoft.AspNetCore.DataProtection;

namespace BlazorApp.Api.Features.Mail;

/// <summary>配置节 Mail：邮件服务器地址与限额。默认值对应公司 cPanel 邮件服务器（mail.hotbargain.com.au）。</summary>
public sealed class MailOptions
{
    public const string SectionName = "Mail";

    /// <summary>总开关：关闭时所有邮件接口返回「功能未开启」，不会去连邮件服务器。</summary>
    public bool Enabled { get; set; } = true;

    public string Host { get; set; } = "mail.hotbargain.com.au";
    public int ImapPort { get; set; } = 993;
    public int SmtpPort { get; set; } = 465;

    /// <summary>单封信所有附件合计上限（字节），默认 20 MB；服务器自己的上限是 50 MB。</summary>
    public long MaxAttachmentBytes { get; set; } = 20L * 1024 * 1024;

    public int MaxRecipients { get; set; } = 30;

    /// <summary>每个邮箱每小时最多从 App 发几封，防止账号被盗用或误操作刷屏。</summary>
    public int MaxSendsPerHour { get; set; } = 60;

    public int ConnectTimeoutSeconds { get; set; } = 15;
}

/// <summary>邮箱密码加解密：复用主后端持久化 key ring，但用独立 purpose，和发票邮箱 / 远程维护的密文互不相通。</summary>
public interface IMailPasswordProtector
{
    string Protect(string password);
    string Unprotect(string protectedPassword);
}

public sealed class MailPasswordProtector : IMailPasswordProtector
{
    public const string Purpose = "HB.Platform.Mail.AccountPassword.v1";
    private readonly IDataProtector _protector;

    public MailPasswordProtector(IDataProtectionProvider provider) => _protector = provider.CreateProtector(Purpose);

    public string Protect(string password) => _protector.Protect(password);
    public string Unprotect(string protectedPassword) => _protector.Unprotect(protectedPassword);
}

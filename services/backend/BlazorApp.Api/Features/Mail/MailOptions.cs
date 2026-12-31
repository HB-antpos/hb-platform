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

    /// <summary>上面这台公司邮件服务器管哪些后缀，逗号分隔。接入时只收这些和 Gmail，别的地址不拿去试登录。</summary>
    public string CompanyDomains { get; set; } = "hotbargain.com.au";

    /// <summary>单封信所有附件合计上限（字节），默认 20 MB；服务器自己的上限是 50 MB。</summary>
    public long MaxAttachmentBytes { get; set; } = 20L * 1024 * 1024;

    public int MaxRecipients { get; set; } = 30;

    /// <summary>每个邮箱每小时最多从 App 发几封，防止账号被盗用或误操作刷屏。</summary>
    public int MaxSendsPerHour { get; set; } = 60;

    public int ConnectTimeoutSeconds { get; set; } = 15;

    public TranslationOptions Translation { get; set; } = new();

    /// <summary>
    /// 中英翻译（用 Claude 官方接口）。默认关着：邮件里有客户和供应商的资料，律师确认隐私政策前只开给名单里的邮箱。
    /// 没开放时 App 里没有翻译按钮和开关，收发邮件不受影响。
    /// </summary>
    public sealed class TranslationOptions
    {
        public bool Enabled { get; set; }

        /// <summary>只给管理员用。默认就是，漏配也不会放开；改成 false 才开给其他有邮件权限的人。名单照样要填。</summary>
        public bool AdminOnly { get; set; } = true;

        /// <summary>开给哪些邮箱：填邮箱地址，逗号分隔；填 * 是所有接入的邮箱。不填就谁都不开，免得漏填时全部打开。</summary>
        public string? Addresses { get; set; }

        /// <summary>和群聊翻译用同一个密钥，每月上限一起算；不和看图翻译共用。</summary>
        public string? ApiKey { get; set; }

        /// <summary>和看图翻译、群聊翻译同一个。嫌贵或嫌慢可以换成 claude-haiku-5-5（便宜约 20 倍）。</summary>
        public string Model { get; set; } = "claude-sonnet-5-5";

        /// <summary>全公司一天最多翻多少次，到了就停，第二天恢复。</summary>
        public int DailyLimit { get; set; } = 10_000;

        public bool IsEnabledFor(MailActor actor, string address) =>
            Enabled && !string.IsNullOrWhiteSpace(ApiKey)
            && (!AdminOnly || actor.IsSuperAdmin)
            && (Addresses ?? "").Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
                .Any(item => item == "*" || string.Equals(item, address, StringComparison.OrdinalIgnoreCase));
    }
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

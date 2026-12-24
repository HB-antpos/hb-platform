namespace BlazorApp.Api.Features.Mail;

/// <summary>
/// 对邮件服务器（IMAP 收 / SMTP 发）的唯一出入口。服务层只依赖这个接口，测试用假实现，
/// 不会连任何真实邮箱。所有方法失败都抛 <see cref="MailGatewayException"/>。
/// 文件夹用固定的键：inbox / sent / drafts / trash / junk / archive；用户自建的文件夹用 <see cref="MailFolderKeys"/> 的 folder: 键。
/// </summary>
public interface IMailGateway
{
    /// <summary>只试一次登录；密码不对抛 AuthFailed，连不上抛 Unavailable。</summary>
    Task CheckLoginAsync(MailCredentials credentials, CancellationToken cancellationToken);

    /// <summary>includeCustom=true 时，在系统文件夹后面再附上用户自己建的文件夹（Gmail 标签 / 公司邮箱的文件夹）。</summary>
    Task<IReadOnlyList<MailFolderDto>> ListFoldersAsync(MailCredentials credentials, bool includeCustom, CancellationToken cancellationToken);

    /// <summary>新的在前；search 搜主题 / 发件人 / 收件人；filter 是 <see cref="MailListFilters"/> 里的值；offset 从 0 起。</summary>
    Task<MailListDto> ListAsync(
        MailCredentials credentials,
        string folderKey,
        string? search,
        string filter,
        int offset,
        int limit,
        CancellationToken cancellationToken);

    /// <summary>取详情；markRead=true 时打已读标记。</summary>
    Task<MailDetailDto> GetAsync(
        MailCredentials credentials,
        string folderKey,
        string uid,
        bool markRead,
        CancellationToken cancellationToken);

    Task<MailAttachmentContent> GetAttachmentAsync(
        MailCredentials credentials,
        string folderKey,
        string uid,
        int attachmentIndex,
        CancellationToken cancellationToken);

    /// <summary>同一个文件夹里的一封或几封信一起标已读 / 未读：一次登录、一条 STORE 命令。</summary>
    Task SetReadAsync(MailCredentials credentials, string folderKey, IReadOnlyList<string> uids, bool read, CancellationToken cancellationToken);

    /// <summary>移到「已删除」（可恢复）；不做永久删除。</summary>
    Task MoveToTrashAsync(MailCredentials credentials, string folderKey, string uid, CancellationToken cancellationToken);

    /// <summary>发信并尽量把副本存进「已发送」。副本存失败不算发信失败（SentCopySaved=false）。</summary>
    Task<MailSendOutcome> SendAsync(MailOutgoing message, CancellationToken cancellationToken);
}

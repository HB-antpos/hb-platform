using MailKit;
using MailKit.Net.Imap;
using MailKit.Net.Smtp;
using MailKit.Search;
using MailKit.Security;
using Microsoft.Extensions.Options;
using MimeKit;

namespace BlazorApp.Api.Features.Mail;

/// <summary>
/// <see cref="IMailGateway"/> 的 MailKit 实现：每次调用开一条 IMAP / SMTP 连接，用完即关（App 请求稀疏，不做连接池，
/// 也就不会长期占着邮件服务器的并发连接数）。连哪台由 <see cref="MailServers"/> 按地址后缀决定：
/// 公司的 cPanel Dovecot 没有 SPECIAL-USE，文件夹按名字查找；Gmail 的文件夹名跟着界面语言变，按用途查找。
/// 注意：这个类只做协议翻译，不做权限判断、不碰数据库；密码只在调用栈里存在。
/// </summary>
public sealed class MailKitGateway : IMailGateway
{
    private static readonly Dictionary<string, string[]> FolderNames = new()
    {
        ["inbox"] = ["INBOX"],
        ["sent"] = ["Sent", "Sent Items", "Sent Messages"],
        ["drafts"] = ["Drafts"],
        ["trash"] = ["Trash", "Deleted Items", "Deleted Messages"],
        ["junk"] = ["Junk", "Spam", "Junk E-mail", "Junk Email"],
        ["archive"] = ["Archive", "Archives"],
    };

    private static readonly Dictionary<string, string> DisplayNames = new()
    {
        ["inbox"] = "收件箱", ["sent"] = "已发送", ["drafts"] = "草稿", ["trash"] = "已删除", ["junk"] = "垃圾邮件", ["archive"] = "归档",
    };

    // Gmail 没有「归档」文件夹（归档 = 只留在「所有邮件」里），所以不列。
    private static readonly Dictionary<string, SpecialFolder> GmailFolders = new()
    {
        ["sent"] = SpecialFolder.Sent, ["drafts"] = SpecialFolder.Drafts, ["trash"] = SpecialFolder.Trash, ["junk"] = SpecialFolder.Junk,
    };

    // 系统文件夹（带 SPECIAL-USE 用途）和不能打开的容器（如 Gmail 的 [Gmail]）带这些属性，不算自建文件夹。
    private const FolderAttributes SystemAttributes =
        FolderAttributes.Inbox | FolderAttributes.All | FolderAttributes.Archive | FolderAttributes.Drafts
        | FolderAttributes.Flagged | FolderAttributes.Important | FolderAttributes.Junk | FolderAttributes.Sent
        | FolderAttributes.Trash | FolderAttributes.NoSelect | FolderAttributes.NonExistent;

    /// <summary>自建文件夹里的信超过这个数就不按收信时间重排（要多取一轮日期），退回按编号排。</summary>
    internal const int MaxDateSortCount = 5000;

    private readonly MailOptions _options;

    public MailKitGateway(IOptions<MailOptions> options) => _options = options.Value;

    public async Task CheckLoginAsync(MailCredentials credentials, CancellationToken cancellationToken)
    {
        // 连上、登录、立刻断开；失败按 Guard 的规则翻译。
        await Guard(async () =>
        {
            using var client = await OpenImapAsync(credentials, cancellationToken);
            return 0;
        });
    }

    public async Task<IReadOnlyList<MailFolderDto>> ListFoldersAsync(MailCredentials credentials, bool includeCustom, CancellationToken cancellationToken)
    {
        return await Guard(async () =>
        {
            using var client = await OpenImapAsync(credentials, cancellationToken);
            var result = new List<MailFolderDto>();
            foreach (var key in FolderNames.Keys)
            {
                var folder = await FindFolderAsync(client, key, cancellationToken);
                if (folder is null)
                {
                    continue;
                }

                await folder.StatusAsync(StatusItems.Count | StatusItems.Unread, cancellationToken);
                result.Add(new MailFolderDto(key, DisplayNames[key], folder.Count, folder.Unread));
            }

            if (includeCustom)
            {
                result.AddRange(await ListCustomFoldersAsync(client, cancellationToken));
            }

            return (IReadOnlyList<MailFolderDto>)result;
        });
    }

    public async Task<MailListDto> ListAsync(
        MailCredentials credentials, string folderKey, string? search, string filter, int offset, int limit,
        CancellationToken cancellationToken)
    {
        return await Guard(async () =>
        {
            using var client = await OpenImapAsync(credentials, cancellationToken);
            var folder = await RequireFolderAsync(client, folderKey, cancellationToken);
            await folder.OpenAsync(FolderAccess.ReadOnly, cancellationToken);

            var query = FilterQuery(client, filter);
            var term = search?.Trim();
            if (!string.IsNullOrEmpty(term))
            {
                query = query.And(SearchQuery.SubjectContains(term)
                    .Or(SearchQuery.FromContains(term)).Or(SearchQuery.ToContains(term)));
            }

            var uids = await folder.SearchAsync(query, cancellationToken);
            var ordered = uids.OrderByDescending(u => u.Id).ToList(); // UID 越大越新
            if (folderKey.StartsWith(MailFolderKeys.CustomPrefix, StringComparison.Ordinal))
            {
                ordered = await SortByArrivalAsync(folder, ordered, cancellationToken);
            }

            var page = ordered.Skip(offset).Take(limit).ToList();
            var rank = page.Select((id, index) => (id, index)).ToDictionary(x => x.id, x => x.index);
            var items = new List<MailSummaryDto>(page.Count);
            if (page.Count > 0)
            {
                var summaries = await folder.FetchAsync(
                    page,
                    MessageSummaryItems.UniqueId | MessageSummaryItems.Envelope | MessageSummaryItems.Flags
                    | MessageSummaryItems.BodyStructure | MessageSummaryItems.PreviewText,
                    cancellationToken);
                items = summaries.OrderBy(s => rank.GetValueOrDefault(s.UniqueId, int.MaxValue)).Select(s => new MailSummaryDto(
                    s.UniqueId.Id.ToString(),
                    folderKey,
                    s.Envelope?.Subject ?? string.Empty,
                    ToAddress(s.Envelope?.From.Mailboxes.FirstOrDefault()),
                    s.Date.UtcDateTime == default ? null : s.Date.UtcDateTime,
                    Truncate(s.PreviewText, 140),
                    s.Flags?.HasFlag(MessageFlags.Seen) == true,
                    s.Attachments.Any(),
                    s.Flags?.HasFlag(MessageFlags.Flagged) == true)).ToList();
            }

            return new MailListDto(items, ordered.Count, offset + page.Count < ordered.Count);
        });
    }

    public async Task<MailDetailDto> GetAsync(
        MailCredentials credentials, string folderKey, string uid, bool markRead, CancellationToken cancellationToken)
    {
        return await Guard(async () =>
        {
            using var client = await OpenImapAsync(credentials, cancellationToken);
            var folder = await RequireFolderAsync(client, folderKey, cancellationToken);
            await folder.OpenAsync(markRead ? FolderAccess.ReadWrite : FolderAccess.ReadOnly, cancellationToken);
            var id = ParseUid(uid);
            var message = await GetMessageAsync(folder, id, cancellationToken);
            var flags = (await folder.FetchAsync([id], MessageSummaryItems.Flags, cancellationToken)).FirstOrDefault()?.Flags;
            var wasRead = flags?.HasFlag(MessageFlags.Seen) == true;
            if (markRead && !wasRead)
            {
                await folder.AddFlagsAsync(id, MessageFlags.Seen, true, cancellationToken);
                wasRead = true;
            }

            var (safeHtml, blocked) = message.HtmlBody is { Length: > 0 } html
                ? MailHtmlSanitizer.Sanitize(html)
                : (null, 0);
            var attachments = message.Attachments.Select((entity, index) => new MailAttachmentDto(
                index, AttachmentFileName(entity, index), entity.ContentType.MimeType, AttachmentSize(entity))).ToList();
            return new MailDetailDto(
                uid, folderKey, message.Subject ?? string.Empty,
                ToAddress(message.From.Mailboxes.FirstOrDefault()),
                message.To.Mailboxes.Select(m => ToAddress(m)!).ToList(),
                message.Cc.Mailboxes.Select(m => ToAddress(m)!).ToList(),
                message.Date == DateTimeOffset.MinValue ? null : message.Date.UtcDateTime,
                wasRead, safeHtml, PlainText(message),
                blocked, attachments, message.MessageId);
        });
    }

    public async Task<MailAttachmentContent> GetAttachmentAsync(
        MailCredentials credentials, string folderKey, string uid, int attachmentIndex, CancellationToken cancellationToken)
    {
        return await Guard(async () =>
        {
            using var client = await OpenImapAsync(credentials, cancellationToken);
            var folder = await RequireFolderAsync(client, folderKey, cancellationToken);
            await folder.OpenAsync(FolderAccess.ReadOnly, cancellationToken);
            var message = await GetMessageAsync(folder, ParseUid(uid), cancellationToken);
            var attachments = message.Attachments.ToList();
            if (attachmentIndex < 0 || attachmentIndex >= attachments.Count)
            {
                throw new MailGatewayException(MailGatewayFailure.NotFound, "附件不存在");
            }

            var entity = attachments[attachmentIndex];
            using var stream = new MemoryStream();
            if (entity is MimePart part && part.Content is not null)
            {
                await part.Content.DecodeToAsync(stream, cancellationToken);
            }
            else if (entity is MessagePart messagePart)
            {
                await messagePart.Message.WriteToAsync(stream, cancellationToken);
            }

            return new MailAttachmentContent(AttachmentFileName(entity, attachmentIndex), entity.ContentType.MimeType, stream.ToArray());
        });
    }

    public async Task SetReadAsync(
        MailCredentials credentials, string folderKey, IReadOnlyList<string> uids, bool read, CancellationToken cancellationToken)
    {
        // 先把编号全部解析完再连服务器：有一个不对就整批不动，不会出现标了一半的情况。
        var ids = ParseUids(uids);
        if (ids.Count == 0) return;
        await Guard(async () =>
        {
            using var client = await OpenImapAsync(credentials, cancellationToken);
            var folder = await RequireFolderAsync(client, folderKey, cancellationToken);
            await folder.OpenAsync(FolderAccess.ReadWrite, cancellationToken);
            await MarkSeenAsync(folder, ids, read, cancellationToken);

            return 0;
        });
    }

    public async Task MoveToTrashAsync(MailCredentials credentials, string folderKey, string uid, CancellationToken cancellationToken)
    {
        await Guard(async () =>
        {
            using var client = await OpenImapAsync(credentials, cancellationToken);
            var folder = await RequireFolderAsync(client, folderKey, cancellationToken);
            var trash = await FindFolderAsync(client, "trash", cancellationToken)
                ?? throw new MailGatewayException(MailGatewayFailure.Rejected, "邮箱里没有「已删除」文件夹");
            await folder.OpenAsync(FolderAccess.ReadWrite, cancellationToken);
            await folder.MoveToAsync(ParseUid(uid), trash, cancellationToken);
            return 0;
        });
    }

    public async Task<MailSendOutcome> SendAsync(MailOutgoing outgoing, CancellationToken cancellationToken)
    {
        return await Guard(async () =>
        {
            var message = BuildMessage(outgoing);
            var server = MailServers.For(_options, outgoing.From.Address);
            using (var smtp = new SmtpClient { Timeout = _options.ConnectTimeoutSeconds * 1000 })
            {
                await smtp.ConnectAsync(server.SmtpHost, server.SmtpPort, SecureSocketOptions.SslOnConnect, cancellationToken);
                await smtp.AuthenticateAsync(outgoing.From.Address, outgoing.From.Password, cancellationToken);
                await smtp.SendAsync(message, cancellationToken);
                await smtp.DisconnectAsync(true, cancellationToken);
            }

            // Gmail 发信后自己会存进「已发送」，再存一份就重复了。
            if (server.SavesSentCopy)
            {
                return new MailSendOutcome(message.MessageId ?? string.Empty, true);
            }

            // 信已发出；存「已发送」副本失败只记结果，不当作发信失败（否则用户会重发，收件人收到两封）。
            var saved = false;
            try
            {
                using var imap = await OpenImapAsync(outgoing.From, cancellationToken);
                var sent = await FindFolderAsync(imap, "sent", cancellationToken);
                if (sent is not null)
                {
                    await sent.AppendAsync(message, MessageFlags.Seen, cancellationToken);
                    saved = true;
                }
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                saved = false;
            }

            return new MailSendOutcome(message.MessageId ?? string.Empty, saved);
        });
    }

    internal static MimeMessage BuildMessage(MailOutgoing outgoing)
    {
        var message = new MimeMessage();
        message.From.Add(new MailboxAddress(outgoing.FromDisplayName ?? string.Empty, outgoing.From.Address));
        foreach (var to in outgoing.To) message.To.Add(MailboxAddress.Parse(to));
        foreach (var cc in outgoing.Cc) message.Cc.Add(MailboxAddress.Parse(cc));
        message.Subject = outgoing.Subject;
        message.MessageId = MimeKit.Utils.MimeUtils.GenerateMessageId();
        if (!string.IsNullOrWhiteSpace(outgoing.InReplyToMessageId))
        {
            message.InReplyTo = outgoing.InReplyToMessageId;
            message.References.Add(outgoing.InReplyToMessageId);
        }

        var body = new BodyBuilder { TextBody = outgoing.Text };
        foreach (var attachment in outgoing.Attachments)
        {
            body.Attachments.Add(attachment.FileName, attachment.Bytes, ContentType.Parse(attachment.ContentType));
        }

        message.Body = body.ToMessageBody();
        return message;
    }

    // ───────────────────────── 内部工具 ─────────────────────────

    private async Task<ImapClient> OpenImapAsync(MailCredentials credentials, CancellationToken cancellationToken)
    {
        var server = MailServers.For(_options, credentials.Address);
        var client = new ImapClient { Timeout = _options.ConnectTimeoutSeconds * 1000 };
        try
        {
            await client.ConnectAsync(server.ImapHost, server.ImapPort, SecureSocketOptions.SslOnConnect, cancellationToken);
            await client.AuthenticateAsync(credentials.Address, credentials.Password, cancellationToken);
            return client;
        }
        catch
        {
            client.Dispose();
            throw;
        }
    }

    /// <summary>
    /// 用户自己建的文件夹：Gmail 里是自建标签，公司邮箱（分店邮箱、个人工作邮箱）里是自己建的文件夹。
    /// 一条 LIST 带回计数（服务器支持 LIST-STATUS 时；不支持 MailKit 会逐个 STATUS）。
    /// 子文件夹显示全名、统一用「/」分隔，公司邮箱去掉前面的「INBOX.」，如 Suppliers/Toys。
    /// </summary>
    internal static async Task<IEnumerable<MailFolderDto>> ListCustomFoldersAsync(ImapClient client, CancellationToken cancellationToken)
    {
        var all = await client.GetFoldersAsync(
            client.PersonalNamespaces[0], StatusItems.Count | StatusItems.Unread, false, cancellationToken);
        return all.Where(f => IsCustomFolder(client, f, all))
            .Select(f => new MailFolderDto(MailFolderKeys.ForCustom(f.FullName), CustomDisplayName(f), f.Count, f.Unread))
            .ToList();
    }

    /// <summary>
    /// 是不是用户自己建的文件夹：收件箱、不能打开的容器、带用途属性的系统文件夹都不算；
    /// 公司邮箱没有用途属性，再排除按名字认出来的已发送 / 草稿 / 已删除 / 垃圾邮件 / 归档（和 <see cref="FindFolderAsync"/> 同一规则），
    /// 免得同一个文件夹既是页签又出现在下拉里。
    /// </summary>
    internal static bool IsCustomFolder(ImapClient client, IMailFolder folder, IList<IMailFolder> all)
    {
        if ((folder.Attributes & SystemAttributes) != 0 || string.Equals(folder.FullName, "INBOX", StringComparison.OrdinalIgnoreCase))
        {
            return false;
        }

        if (client.Capabilities.HasFlag(ImapCapabilities.GMailExt1))
        {
            return true;
        }

        return !FolderNames.Where(kv => kv.Key != "inbox").Any(kv => ReferenceEquals(MatchByName(all, kv.Value), folder));
    }

    private static string CustomDisplayName(IMailFolder folder)
    {
        var name = folder.FullName;
        var separator = folder.DirectorySeparator;
        // cPanel（Dovecot）的文件夹都挂在 INBOX 下面（INBOX.Suppliers.Toys），去掉这一层再显示。
        var inboxPrefix = "INBOX" + separator;
        if (separator != '\0' && name.StartsWith(inboxPrefix, StringComparison.OrdinalIgnoreCase))
        {
            name = name[inboxPrefix.Length..];
        }

        return separator is '\0' or '/' ? name : name.Replace(separator, '/');
    }

    private static IMailFolder? MatchByName(IEnumerable<IMailFolder> all, string[] names) =>
        all.FirstOrDefault(f => names.Any(n => string.Equals(f.Name, n, StringComparison.OrdinalIgnoreCase)));

    /// <summary>
    /// 自建文件夹里的编号是放进来的先后，不是收信先后：把一批旧信挪进来（或给旧信补贴 Gmail 标签），旧信会拿到最大的编号排到最前。
    /// 所以按收信时间（INTERNALDATE）重排；信太多时多取一轮日期太慢，退回按编号。
    /// </summary>
    internal static async Task<List<UniqueId>> SortByArrivalAsync(IMailFolder folder, List<UniqueId> ordered, CancellationToken cancellationToken)
    {
        if (ordered.Count is < 2 or > MaxDateSortCount)
        {
            return ordered;
        }

        var dates = await folder.FetchAsync(ordered, MessageSummaryItems.UniqueId | MessageSummaryItems.InternalDate, cancellationToken);
        var arrived = dates.Where(s => s.InternalDate is not null).ToDictionary(s => s.UniqueId, s => s.InternalDate!.Value);
        // 稳定排序：同一时间的保持编号倒序。
        return ordered.OrderByDescending(id => arrived.TryGetValue(id, out var at) ? at : DateTimeOffset.MinValue).ToList();
    }

    internal static async Task<IMailFolder?> FindFolderAsync(ImapClient client, string key, CancellationToken cancellationToken)
    {
        if (key == "inbox")
        {
            return client.Inbox;
        }

        // 自建文件夹：解出全名后在文件夹列表里找，并确认它确实是自建的，不能借这个键打开系统文件夹。
        // 用列表比对而不是按名字单查：名字里的 % 和 * 在 IMAP 的 LIST 里是通配符。
        if (MailFolderKeys.TryParseCustom(key, out var fullName))
        {
            var folders = await client.GetFoldersAsync(client.PersonalNamespaces[0], cancellationToken: cancellationToken);
            var folder = folders.FirstOrDefault(f => f.FullName == fullName);
            return folder is not null && IsCustomFolder(client, folder, folders) ? folder : null; // null：被删了或改了名
        }

        // 有 X-GM-EXT-1 的是 Gmail：只按用途找。不退回按名字找，因为用户自己建的标签也可能叫 Sent / Archive。
        if (client.Capabilities.HasFlag(ImapCapabilities.GMailExt1))
        {
            return GmailFolders.TryGetValue(key, out var special) ? client.GetFolder(special) : null;
        }

        var all = await client.GetFoldersAsync(client.PersonalNamespaces[0], cancellationToken: cancellationToken);
        return MatchByName(all, FolderNames[key]);
    }

    private static async Task<IMailFolder> RequireFolderAsync(ImapClient client, string key, CancellationToken cancellationToken)
    {
        if (!FolderNames.ContainsKey(key) && !key.StartsWith(MailFolderKeys.CustomPrefix, StringComparison.Ordinal))
        {
            throw new MailGatewayException(MailGatewayFailure.NotFound, "文件夹不存在");
        }

        return await FindFolderAsync(client, key, cancellationToken)
            ?? throw new MailGatewayException(MailGatewayFailure.NotFound, "邮箱里没有这个文件夹");
    }

    /// <summary>
    /// 列表筛选对应的 IMAP 搜索条件。「带附件」IMAP 没有标准写法：Gmail 用它自己的 has:attachment（和网页版一致）；
    /// 公司邮箱（Dovecot）按信头 Content-Type 是 multipart/mixed 来找——带附件的信几乎都是这种格式，
    /// 少数只有内嵌图片的信也会被算进来。
    /// </summary>
    internal static SearchQuery FilterQuery(IImapClient client, string filter) => filter switch
    {
        MailListFilters.Unread => SearchQuery.NotSeen,
        MailListFilters.Read => SearchQuery.Seen,
        MailListFilters.Flagged => SearchQuery.Flagged,
        MailListFilters.Attachments => client.Capabilities.HasFlag(ImapCapabilities.GMailExt1)
            ? SearchQuery.GMailRawSearch("has:attachment")
            : SearchQuery.HeaderContains("Content-Type", "multipart/mixed"),
        _ => SearchQuery.All,
    };

    /// <summary>几封信的编号一起解析、去重、从小到大排好（连号会被压成 3:5 这种区间，命令更短）；有一个不是合法编号就整批当「邮件不存在」。</summary>
    internal static List<UniqueId> ParseUids(IReadOnlyList<string> uids) => uids.Select(ParseUid).Distinct().OrderBy(u => u.Id).ToList();

    /// <summary>
    /// 一条 UID STORE 带上全部编号打 / 去 \Seen；silent=true 不要服务器逐封回报新标记。
    /// 已经被删掉或挪走的编号服务器会直接跳过，不算失败。
    /// </summary>
    internal static async Task MarkSeenAsync(IMailFolder folder, IList<UniqueId> ids, bool read, CancellationToken cancellationToken)
    {
        if (read)
        {
            await folder.AddFlagsAsync(ids, MessageFlags.Seen, true, cancellationToken);
        }
        else
        {
            await folder.RemoveFlagsAsync(ids, MessageFlags.Seen, true, cancellationToken);
        }
    }

    private static UniqueId ParseUid(string uid) =>
        uint.TryParse(uid, out var value) && value > 0
            ? new UniqueId(value)
            : throw new MailGatewayException(MailGatewayFailure.NotFound, "邮件不存在");

    private static async Task<MimeMessage> GetMessageAsync(IMailFolder folder, UniqueId id, CancellationToken cancellationToken)
    {
        try
        {
            return await folder.GetMessageAsync(id, cancellationToken);
        }
        catch (MessageNotFoundException)
        {
            throw new MailGatewayException(MailGatewayFailure.NotFound, "邮件不存在或已被移走");
        }
    }

    // 纯文本正文：优先用邮件自带的 text/plain；只有 HTML 的邮件把 HTML 转成文字（员工 App 目前只显示文字，不加载任何网页内容）。
    private static string PlainText(MimeMessage message)
    {
        var text = message.TextBody;
        if (!string.IsNullOrWhiteSpace(text))
        {
            return text;
        }

        var html = message.HtmlBody;
        return string.IsNullOrWhiteSpace(html) ? string.Empty : MailHtmlSanitizer.ToPlainText(html);
    }

    private static MailAddressDto? ToAddress(MailboxAddress? mailbox) =>
        mailbox is null ? null : new MailAddressDto(string.IsNullOrWhiteSpace(mailbox.Name) ? null : mailbox.Name, mailbox.Address);

    private static string AttachmentFileName(MimeEntity entity, int index) =>
        (entity as MimePart)?.FileName ?? entity.ContentDisposition?.FileName ?? $"attachment-{index + 1}";

    private static long AttachmentSize(MimeEntity entity) =>
        entity is MimePart { Content: not null } part ? part.Content.Stream.Length : 0;

    private static string Truncate(string? text, int max)
    {
        var flat = (text ?? string.Empty).ReplaceLineEndings(" ").Trim();
        return flat.Length <= max ? flat : flat[..max];
    }

    /// <summary>把 MailKit / 网络异常统一翻译成 <see cref="MailGatewayException"/>。</summary>
    internal static async Task<T> Guard<T>(Func<Task<T>> action)
    {
        try
        {
            return await action();
        }
        catch (MailGatewayException)
        {
            throw;
        }
        catch (AuthenticationException ex) when (ex.Message.Contains("simultaneous connections", StringComparison.OrdinalIgnoreCase))
        {
            // Gmail 同时连接太多时也在登录这一步拒绝；密码没错，不能标成登录失败。
            throw new MailGatewayException(MailGatewayFailure.Unavailable, "邮箱现在太忙，请稍后再试", ex);
        }
        catch (AuthenticationException ex)
        {
            throw new MailGatewayException(MailGatewayFailure.AuthFailed, "邮箱登录失败，请检查邮箱地址和密码", ex);
        }
        catch (SmtpCommandException ex) when ((int)ex.StatusCode >= 500 && (int)ex.StatusCode < 600)
        {
            throw new MailGatewayException(MailGatewayFailure.Rejected, $"邮件服务器拒绝了这封信：{ex.StatusCode}", ex);
        }
        catch (ImapCommandException ex) when (ex.Response == ImapCommandResponse.No)
        {
            throw new MailGatewayException(MailGatewayFailure.Rejected, "邮件服务器拒绝了这个操作", ex);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            throw new MailGatewayException(MailGatewayFailure.Unavailable, "连不上邮件服务器，请稍后再试", ex);
        }
    }
}

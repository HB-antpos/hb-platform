using System.Text.Json;
using System.Threading.RateLimiting;
using BlazorApp.Chat.Attachments;
using BlazorApp.Chat.Conversations;
using BlazorApp.Chat.Database;
using BlazorApp.Chat.Directory;
using BlazorApp.Chat.Push;
using BlazorApp.Chat.Realtime;
using BlazorApp.Chat.Translation;
using Npgsql;

namespace BlazorApp.Chat.Messages;

/// <summary>取消息、发消息、标已读、撤回。</summary>
public sealed class MessageService(
    NpgsqlDataSource dataSource, RealtimePublisher realtime, PushQueue push, AttachmentService attachments,
    TranslationCache translations, TimeProvider timeProvider)
    : IDisposable
{
    public const int MaxBodyLength = 2000;
    public const int MaxPageSize = 100;

    /// <summary>自己的消息只能在这段时间内撤回。App 的 mute.ts 和中英文提示里也写着同一个时限，要一起改。</summary>
    public static readonly TimeSpan RecallWindow = TimeSpan.FromMinutes(30);

    /// <summary>问撤回时往前多看多久。</summary>
    private static readonly TimeSpan ChangesOverlap = TimeSpan.FromMinutes(10);

    // 每人每 10 秒最多 20 条。服务是单实例，计数放内存就够；没人用的计数会自动清掉。
    private readonly PartitionedRateLimiter<string> _sendLimiter = PartitionedRateLimiter.Create<string, string>(userGuid =>
        RateLimitPartition.GetSlidingWindowLimiter(userGuid, _ => new SlidingWindowRateLimiterOptions
        {
            PermitLimit = 20,
            Window = TimeSpan.FromSeconds(10),
            SegmentsPerWindow = 5,
        }));

    public void Dispose() => _sendLimiter.Dispose();

    /// <summary>
    /// 不传序号取最近一页；<paramref name="beforeSeq"/> 往前翻；<paramref name="afterSeq"/> 补断线期间缺的；
    /// <paramref name="keyword"/> 在群内搜文字和商品；<paramref name="kinds"/> 只看某几种消息，「照片和商品」用。后两项可以和往前翻一起用。
    /// 总部看自己不在的群时留记录。
    /// </summary>
    public async Task<MessagePage> GetPageAsync(
        ChatUser user, Guid conversationId, long? beforeSeq, long? afterSeq, int? limit, MessageFilter filter,
        CancellationToken cancellationToken)
    {
        if (beforeSeq != null && afterSeq != null)
        {
            throw ChatException.Invalid("beforeSeq 和 afterSeq 只能传一个");
        }

        var size = Math.Clamp(limit ?? 50, 1, MaxPageSize);
        var text = ChatInput.Optional(filter.Keyword, 50, "搜索内容");
        var sender = ChatInput.Optional(filter.SenderGuid, 100, "账号编号");
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        var access = await ConversationAccess.LoadAsync(connection, conversationId, user, lockRow: false, cancellationToken);
        await access.RecordAdminViewAsync(connection, timeProvider.GetUtcNow(), cancellationToken);

        // 多取一条，用来判断后面还有没有。
        var messages = await MessageStore.QueryAsync(
            connection,
            user.UserGuid,
            $"""
            WHERE msg.conversation_id = $2
              AND ($3::bigint IS NULL OR msg.seq < $3) AND ($4::bigint IS NULL OR msg.seq > $4)
              AND ($5::text IS NULL OR msg.body ILIKE $5
                   OR (msg.kind IN ('product', 'file') AND (msg.payload ->> 'name' ILIKE $5 OR msg.payload ->> 'itemNumber' ILIKE $5)))
              AND ($6::text[] IS NULL OR (msg.kind = ANY ($6) AND msg.recalled_at IS NULL))
              AND msg.seq > $7
              AND ($8::text IS NULL OR msg.sender_guid = $8)
              AND ($9::timestamptz IS NULL OR msg.created_at >= $9) AND ($10::timestamptz IS NULL OR msg.created_at < $10)
            ORDER BY msg.seq {(afterSeq == null ? "DESC" : "ASC")}
            LIMIT {size + 1}
            """,
            [
                conversationId, beforeSeq, afterSeq, text == null ? null : DatabaseExtensions.ToLikePattern(text),
                filter.Kinds is { Length: > 0 } kinds ? kinds : null,
                // 打卡当天临时进群的人看不到进群之前的消息。
                access.VisibleAfterSeq,
                // 数据库驱动只收 UTC 的时间。
                sender, filter.From?.ToUniversalTime(), filter.To?.ToUniversalTime(),
            ],
            cancellationToken);
        var hasMore = messages.Count > size;
        if (hasMore)
        {
            messages.RemoveAt(size);
        }

        return new MessagePage(messages.OrderBy(message => message.Seq).ToList(), hasMore);
    }

    public async Task<MessageDto> SendAsync(
        ChatUser user, Guid conversationId, SendMessageRequest request, CancellationToken cancellationToken)
    {
        var clientMessageId = ChatInput.Required(request.ClientMessageId, 64, "消息编号");
        var (body, payload) = ReadContent(request);
        // @自己没有意义，去掉。
        var mentions = ChatInput.UserGuids(request.Mentions, 50).Where(guid => guid != user.UserGuid).ToArray();
        using (var lease = _sendLimiter.AttemptAcquire(user.UserGuid))
        {
            if (!lease.IsAcquired)
            {
                throw new ChatException(StatusCodes.Status429TooManyRequests, ChatErrorCodes.TooManyRequests, "发得太快了，请稍等几秒");
            }
        }

        if (request.AttachmentId is { } uploaded)
        {
            await attachments.EnsureUploadedAsync(user, conversationId, request.Kind!, uploaded, cancellationToken);
        }

        var now = timeProvider.GetUtcNow();
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
        var access = await ConversationAccess.LoadAsync(connection, conversationId, user, lockRow: true, cancellationToken);
        access.RequireMember();

        // 先认重复再看能不能发：第一次已经发成功、重试时刚好开了禁言，也要回成功，不然 App 会显示没发出去。
        if (await FindSentAsync(connection, user, clientMessageId, cancellationToken) is { } sent)
        {
            return sent.ConversationId == conversationId
                ? await MessageStore.GetAsync(connection, user.UserGuid, conversationId, sent.Seq, cancellationToken)
                : throw DuplicateClientMessage();
        }

        access.RequireCanSend(now);

        if (request.ReplyToSeq is { } replyToSeq)
        {
            // 打卡临时进群的人不能引用进群之前的消息：回复里会带上那条的开头，等于看到了。
            var canReply = await connection.QueryAsync(
                """
                SELECT seq FROM message
                WHERE conversation_id = $1 AND seq = $2 AND seq > $3 AND kind NOT IN ('system', 'punch') AND recalled_at IS NULL
                """,
                [conversationId, replyToSeq, access.VisibleAfterSeq], reader => reader.GetInt64(0), cancellationToken);
            if (canReply.Count == 0)
            {
                throw ChatException.Invalid("引用的消息不存在或已撤回");
            }
        }

        var seq = await MessageStore.NextSeqAsync(connection, conversationId, cancellationToken);
        try
        {
            await connection.ExecuteAsync(
                """
                INSERT INTO message (conversation_id, seq, kind, sender_guid, client_message_id, body, payload, reply_to_seq, created_at)
                VALUES ($1, $2, $3, $4, $5, $6::text, $7::jsonb, $8::bigint, $9)
                """,
                [conversationId, seq, request.Kind, user.UserGuid, clientMessageId, body, payload, request.ReplyToSeq, now],
                cancellationToken);
        }
        catch (PostgresException ex) when (ex.SqlState == PostgresErrorCodes.UniqueViolation)
        {
            // 同一个编号同时发到了两个群：同群的重试在上面就认出来了。
            throw DuplicateClientMessage();
        }

        if (request.AttachmentId is { } attachmentId)
        {
            // 附件要指向已经存在的消息，所以先写消息，再回填附加数据。
            payload = await AttachmentService.AttachAsync(connection, conversationId, attachmentId, seq, cancellationToken);
            await connection.ExecuteAsync(
                "UPDATE message SET payload = $3::jsonb WHERE conversation_id = $1 AND seq = $2",
                [conversationId, seq, payload], cancellationToken);
        }

        // 私聊里没有 @：不然开了免打扰的人也会被推。
        if (mentions.Length > 0 && access.Direct == null)
        {
            // 只记还在群里的人，刚退群的悄悄略过。
            await connection.ExecuteAsync(
                """
                INSERT INTO message_mention (user_guid, conversation_id, seq)
                SELECT user_guid, conversation_id, $2 FROM conversation_member
                WHERE conversation_id = $1 AND left_at IS NULL AND user_guid = ANY ($3)
                """,
                [conversationId, seq, mentions],
                cancellationToken);
        }

        // 能发消息就是正看着这个群，前面的都算已读。
        var readFrom = await MarkReadAsync(connection, conversationId, user.UserGuid, seq, cancellationToken);
        var recipients = await ConversationAccess.GetActiveMembersAsync(connection, conversationId, cancellationToken);
        var message = await MessageStore.GetAsync(connection, user.UserGuid, conversationId, seq, cancellationToken);
        // 引用的那条有人看不到：私聊里对方已经从自己这边删掉了，或者打卡临时进群的人还没进群。给他们的那份另取，不带原文；
        // App 会把收到的存在手机上，带了原文，那条以后撤回也通知不到他们。
        var unseen = request.ReplyToSeq is { } quoted
            ? (await connection.QueryAsync(
                "SELECT user_guid FROM conversation_member WHERE conversation_id = $1 AND left_at IS NULL AND visible_after_seq >= $2",
                [conversationId, quoted], reader => reader.GetString(0), cancellationToken)).Intersect(recipients).ToList()
            : [];
        var withoutQuote = unseen.Count > 0
            ? await MessageStore.GetAsync(connection, unseen[0], conversationId, seq, cancellationToken)
            : null;
        await transaction.CommitAsync(cancellationToken);

        realtime.Publish(recipients.Except(unseen).ToList(), ChatEvents.Message, message with { ReadCount = null });
        if (withoutQuote != null)
        {
            realtime.Publish(unseen, ChatEvents.Message, withoutQuote);
        }

        PublishRead(access, recipients, readFrom, seq);
        push.Enqueue(conversationId, seq, user.UserGuid);
        return message;
    }

    public async Task<MarkReadResult> MarkReadAsync(
        ChatUser user, Guid conversationId, MarkReadRequest request, CancellationToken cancellationToken)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        var access = await ConversationAccess.LoadAsync(connection, conversationId, user, lockRow: false, cancellationToken);
        access.RequireMember();
        // 不能读到还没有的消息，否则后面来的新消息会直接变成已读。
        var seq = Math.Min(request.Seq, access.LastSeq);
        var readFrom = await MarkReadAsync(connection, conversationId, user.UserGuid, seq, cancellationToken);
        if (readFrom != null)
        {
            PublishRead(
                access, await ConversationAccess.GetActiveMembersAsync(connection, conversationId, cancellationToken), readFrom, seq);
        }

        return (await connection.QuerySingleAsync(
            $"""
            SELECT m.last_read_seq, {MessageStore.UnreadCount}
            FROM conversation_member m JOIN conversation c ON c.id = m.conversation_id
            WHERE m.conversation_id = $1 AND m.user_guid = $2
            """,
            [conversationId, user.UserGuid],
            reader => new MarkReadResult(reader.GetInt64(0), reader.GetInt64(1)),
            cancellationToken))!;
    }

    /// <summary>
    /// 从 <paramref name="since"/> 起撤回了哪些，以及每个会话现在从哪一条起看得到。只看自己所在的会话，总部也一样：
    /// 自己不在的群，App 不往手机上存。
    /// </summary>
    /// <param name="since">上次返回的 Cursor；第一次为空，只返回会话，不返回撤回。</param>
    public async Task<MessageChanges> GetChangesAsync(ChatUser user, DateTimeOffset? since, CancellationToken cancellationToken)
    {
        // 撤回时间是开始处理时取的，提交要晚一点。下次往前多看一段，刚好卡在中间的才不会漏；同一条收到两次没有影响。
        var cursor = timeProvider.GetUtcNow() - ChangesOverlap;
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        var rows = await connection.QueryAsync(
            """
            SELECT c.id, m.visible_after_seq, msg.seq, msg.recalled_at, msg.recalled_by, recaller.display_name
            FROM conversation_member m
            JOIN conversation c ON c.id = m.conversation_id AND c.dissolved_at IS NULL AND ($2 OR c.kind <> 'direct')
            LEFT JOIN message msg ON msg.conversation_id = c.id AND msg.recalled_at >= $3::timestamptz AND msg.seq > m.visible_after_seq
            LEFT JOIN chat_user recaller ON recaller.user_guid = msg.recalled_by
            WHERE m.user_guid = $1 AND m.left_at IS NULL
            ORDER BY c.id, msg.seq
            """,
            [user.UserGuid, user.DirectScope != null, since?.ToUniversalTime()],
            reader => (
                Id: reader.GetGuid(0),
                VisibleAfterSeq: reader.GetInt64(1),
                Recalled: reader.IsDBNull(2)
                    ? null
                    : new RecalledMessage(
                        reader.GetInt64(2), reader.GetFieldValue<DateTimeOffset>(3), new PersonDto(reader.GetString(4), reader.GetString(5)))),
            cancellationToken);
        return new MessageChanges(
            cursor,
            rows.GroupBy(row => (row.Id, row.VisibleAfterSeq))
                .Select(group => new ConversationChanges(
                    group.Key.Id, group.Key.VisibleAfterSeq, group.Select(row => row.Recalled).OfType<RecalledMessage>().ToList()))
                .ToList());
    }

    /// <summary>自己的 30 分钟内能撤回；能管这个群的人不限时间，也能撤回别人的。重复撤回算成功。</summary>
    public async Task<MessageDto> RecallAsync(ChatUser user, Guid messageId, CancellationToken cancellationToken)
    {
        var now = timeProvider.GetUtcNow();
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
        var conversationIds = await connection.QueryAsync(
            "SELECT conversation_id FROM message WHERE id = $1", [messageId], reader => reader.GetGuid(0), cancellationToken);
        if (conversationIds.Count == 0)
        {
            throw ChatException.MessageNotFound();
        }

        var access = await ConversationAccess.LoadAsync(connection, conversationIds[0], user, lockRow: true, cancellationToken);
        access.RequireMember();
        var message = (await MessageStore.QueryAsync(
            connection, user.UserGuid, "WHERE msg.id = $2", [messageId], cancellationToken)).Single();
        if (message.RecalledAt != null)
        {
            return message;
        }

        if (message.Sender == null)
        {
            throw ChatException.Invalid("这条消息不能撤回");
        }

        var isMine = message.Sender.UserGuid == user.UserGuid;
        if (!access.CanManage && (!isMine || now - message.CreatedAt > RecallWindow))
        {
            throw isMine
                ? ChatException.Conflict(ChatErrorCodes.RecallExpired, "超过 30 分钟，不能撤回了")
                : ChatException.Forbidden("不能撤回别人的消息");
        }

        await connection.ExecuteAsync(
            "UPDATE message SET body = NULL, payload = NULL, recalled_by = $2, recalled_at = $3 WHERE id = $1",
            [messageId, user.UserGuid, now],
            cancellationToken);
        // 撤回以后不再提示「有人 @我」。
        await connection.ExecuteAsync(
            "DELETE FROM message_mention WHERE conversation_id = $1 AND seq = $2",
            [message.ConversationId, message.Seq],
            cancellationToken);
        // 撤回的内容不能还挂在顶上：置顶在同一个事务里取消。
        var unpinned = await connection.ExecuteAsync(
            "DELETE FROM message_pin WHERE conversation_id = $1 AND seq = $2",
            [message.ConversationId, message.Seq],
            cancellationToken) > 0;
        if (!isMine)
        {
            await AuditLog.WriteAsync(
                connection, user.UserGuid, AuditLog.MessageRecalled, message.ConversationId, [message.Sender.UserGuid],
                new { message.Seq }, now, cancellationToken);
        }

        var recipients = await ConversationAccess.GetActiveMembersAsync(connection, message.ConversationId, cancellationToken);
        var recalled = await MessageStore.GetAsync(connection, user.UserGuid, message.ConversationId, message.Seq, cancellationToken);
        await transaction.CommitAsync(cancellationToken);

        // 内存里的译文跟着原文一起清掉。要在提交之后：提交前别人还取得到原文，又会翻出一份。
        translations.Forget(message.ConversationId, message.Seq);
        realtime.Publish(
            recipients,
            ChatEvents.MessageRecalled,
            new MessageRecalledEvent(message.ConversationId, message.Seq, messageId, recalled.RecalledBy!, recalled.RecalledAt!.Value));
        if (unpinned)
        {
            // 置顶栏在群资料里，让大家重取一次。
            realtime.Publish(recipients, ChatEvents.ConversationChanged, new ConversationEvent(message.ConversationId));
        }

        if (message.Kind is MessageKinds.Image or MessageKinds.Voice or MessageKinds.File)
        {
            await attachments.DeleteFilesOfAsync(message.ConversationId, message.Seq, cancellationToken);
        }

        return recalled;
    }

    private static (string? Body, string? Payload) ReadContent(SendMessageRequest request)
    {
        if ((request.Kind is MessageKinds.Image or MessageKinds.Voice or MessageKinds.File) != (request.AttachmentId != null))
        {
            throw ChatException.Invalid("消息类型不对，或者缺少内容");
        }

        switch (request.Kind)
        {
            case MessageKinds.Text:
                return (ChatInput.Required(request.Body, MaxBodyLength, "消息"), null);
            case MessageKinds.Image or MessageKinds.Voice or MessageKinds.File:
                return (null, null);
            case MessageKinds.Product when request.Product is { } product:
                return (null, JsonSerializer.Serialize(
                    new ProductCard(
                        ChatInput.Required(product.ProductCode, 100, "商品编码"),
                        ChatInput.Required(product.ItemNumber, 100, "货号"),
                        ChatInput.Required(product.Name, 300, "商品名称"),
                        ChatInput.Optional(product.StoreCode, 50, "分店")),
                    MessageStore.Json));
            case MessageKinds.Order when request.Order is { } order:
                return (null, JsonSerializer.Serialize(
                    new OrderCard(
                        ChatInput.Required(order.OrderGuid, 100, "订货单"), ChatInput.Required(order.OrderNo, 100, "订货单号")),
                    MessageStore.Json));
            default:
                throw ChatException.Invalid("消息类型不对，或者缺少内容");
        }
    }

    private static Task<SentMessage?> FindSentAsync(
        NpgsqlConnection connection, ChatUser user, string clientMessageId, CancellationToken cancellationToken) =>
        connection.QuerySingleAsync(
            "SELECT conversation_id, seq FROM message WHERE sender_guid = $1 AND client_message_id = $2",
            [user.UserGuid, clientMessageId],
            reader => new SentMessage(reader.GetGuid(0), reader.GetInt64(1)),
            cancellationToken);

    /// <summary>已读位置只往前走，不后退。返回原来读到哪里；没有变化时返回 null。</summary>
    private static async Task<long?> MarkReadAsync(
        NpgsqlConnection connection, Guid conversationId, string userGuid, long seq, CancellationToken cancellationToken)
    {
        var previous = await connection.QueryAsync(
            """
            UPDATE conversation_member m SET last_read_seq = $3
            FROM (SELECT last_read_seq FROM conversation_member
                  WHERE conversation_id = $1 AND user_guid = $2 AND left_at IS NULL FOR UPDATE) old
            WHERE m.conversation_id = $1 AND m.user_guid = $2 AND old.last_read_seq < $3
            RETURNING old.last_read_seq
            """,
            [conversationId, userGuid, seq],
            reader => reader.GetInt64(0),
            cancellationToken);
        return previous.Count == 0 ? null : previous[0];
    }

    /// <summary>公告群几百人，一条公告会引出几百次已读，互相广播没有意义，只同步给自己的其他手机。</summary>
    private void PublishRead(ConversationAccess access, IReadOnlyList<string> recipients, long? fromSeq, long toSeq)
    {
        if (fromSeq is { } from)
        {
            realtime.Publish(
                access.Kind == ConversationKinds.Announcement ? [access.User.UserGuid] : recipients,
                ChatEvents.Read,
                new ReadEvent(access.Id, access.User.UserGuid, from, toSeq));
        }
    }

    private static ChatException DuplicateClientMessage() =>
        ChatException.Conflict(ChatErrorCodes.DuplicateClientMessage, "这个消息编号已经用过了");

    private sealed record SentMessage(Guid ConversationId, long Seq);
}

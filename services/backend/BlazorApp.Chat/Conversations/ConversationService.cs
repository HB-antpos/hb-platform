using BlazorApp.Chat.Database;
using BlazorApp.Chat.Directory;
using BlazorApp.Chat.Messages;
using BlazorApp.Chat.Push;
using BlazorApp.Chat.Realtime;
using Npgsql;

namespace BlazorApp.Chat.Conversations;

/// <summary>群列表、群资料、建群和成员。</summary>
public sealed class ConversationService(
    NpgsqlDataSource dataSource, RealtimePublisher realtime, PushQueue push, TimeProvider timeProvider)
{
    public const int MaxNameLength = 50;
    public const int MaxMembers = 500;
    public const int MaxNoticeLength = 2000;

    /// <summary>一个群最多置顶几条。</summary>
    public const int MaxPins = 5;

    /// <summary>私聊和群混在一起按时间排。没说过话的、自己刚删掉的私聊不列：最后一条的序号要大于自己看得到的起点。</summary>
    /// <param name="all">总部列出全公司的群，包括自己不在的；那些群不带最后一条消息。别人的私聊不在里面，搜姓名也搜不出来。</param>
    public async Task<IReadOnlyList<ConversationSummary>> ListAsync(
        ChatUser user, string? keyword, bool all, CancellationToken cancellationToken)
    {
        if (all && !user.IsAdmin)
        {
            throw ChatException.Forbidden("只有总部能看所有群");
        }

        var text = ChatInput.Optional(keyword, 50, "搜索内容");
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        return await QuerySummariesAsync(
            connection,
            user,
            """
            WHERE c.dissolved_at IS NULL
              AND CASE WHEN c.kind = 'direct' THEN $4 AND m.user_guid IS NOT NULL AND c.last_seq > m.visible_after_seq
                       ELSE $3 OR m.user_guid IS NOT NULL END
              -- 私聊只按对方的名字搜：它的 name 列是占位的，按自己的名字搜会把所有私聊都搜出来。
              AND ($2::text IS NULL OR (c.kind <> 'direct' AND c.name ILIKE $2) OR (c.kind <> 'announcement' AND EXISTS (
                  SELECT 1 FROM conversation_member o JOIN chat_user ou ON ou.user_guid = o.user_guid
                  WHERE o.conversation_id = c.id AND o.left_at IS NULL AND ou.display_name ILIKE $2
                    AND (c.kind <> 'direct' OR o.user_guid <> $1))))
            """,
            [text == null ? null : DatabaseExtensions.ToLikePattern(text), all, user.DirectScope != null],
            cancellationToken);
    }

    public async Task<UnreadSummary> GetUnreadSummaryAsync(ChatUser user, CancellationToken cancellationToken)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        return (await connection.QuerySingleAsync(
            $"""
            SELECT coalesce(sum({MessageStore.UnreadCount}) FILTER (WHERE NOT m.notify_muted), 0)::bigint,
                   count(*) FILTER (WHERE EXISTS (
                       SELECT 1 FROM message_mention mm
                       WHERE mm.user_guid = m.user_guid AND mm.conversation_id = c.id AND mm.seq > m.last_read_seq))
            FROM conversation_member m JOIN conversation c ON c.id = m.conversation_id
            WHERE m.user_guid = $1 AND m.left_at IS NULL AND c.dissolved_at IS NULL AND ($2 OR c.kind <> 'direct')
            """,
            [user.UserGuid, user.DirectScope != null],
            reader => new UnreadSummary(reader.GetInt64(0), reader.GetInt64(1)),
            cancellationToken))!;
    }

    public async Task<ConversationDetail> GetAsync(ChatUser user, Guid conversationId, CancellationToken cancellationToken)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        return await GetDetailAsync(connection, user, conversationId, timeProvider.GetUtcNow(), cancellationToken);
    }

    /// <summary>建门店群或普通群，只有总部能建。建的人不会自动进群，要进就把自己也选上。</summary>
    public async Task<ConversationDetail> CreateAsync(
        ChatUser user, CreateConversationRequest request, CancellationToken cancellationToken)
    {
        if (!user.IsAdmin)
        {
            throw ChatException.Forbidden("只有管理员能建群");
        }

        if (request.Kind is not (ConversationKinds.Store or ConversationKinds.Group))
        {
            throw ChatException.Invalid("群类型不对");
        }

        var storeCode = request.Kind == ConversationKinds.Store ? ChatInput.Required(request.StoreCode, 50, "门店") : null;
        var name = ChatInput.Required(request.Name, MaxNameLength, "群名称");
        var userGuids = ChatInput.UserGuids(request.MemberGuids, MaxMembers);
        if (userGuids.Length == 0)
        {
            throw ChatException.Invalid("至少选一个人");
        }

        var now = timeProvider.GetUtcNow();
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
        await DirectoryStore.LockAsync(connection, cancellationToken);
        if (storeCode != null
            && (await connection.QueryAsync(
                "SELECT store_code FROM chat_store WHERE store_code = $1", [storeCode], reader => reader.GetString(0), cancellationToken)).Count == 0)
        {
            throw ChatException.Invalid("这家店不存在或已停用");
        }

        // 一家店只能有一个门店群，由唯一索引兜底；两个管理员同时建也只有一个成功。
        var created = await connection.QueryAsync(
            """
            INSERT INTO conversation (kind, store_code, name, created_by, created_at) VALUES ($1, $2::text, $3, $4, $5)
            ON CONFLICT (store_code) WHERE kind = 'store' AND dissolved_at IS NULL DO NOTHING
            RETURNING id
            """,
            [request.Kind, storeCode, name, user.UserGuid, now],
            reader => reader.GetGuid(0),
            cancellationToken);
        if (created.Count == 0)
        {
            throw ChatException.Conflict(ChatErrorCodes.StoreGroupExists, "这家店已经有门店群了");
        }

        var access = new ConversationAccess(user, created[0], request.Kind, storeCode, MutedAll: false, LastSeq: 0, IsMember: false);
        var added = await AddMembersAsync(connection, access, userGuids, now, cancellationToken);
        await MessageStore.AppendSystemAsync(connection, access.Id, "created", user, added, now, cancellationToken);
        await AuditLog.WriteAsync(
            connection, user.UserGuid, AuditLog.ConversationCreated, access.Id, [null], new { name, storeCode }, now, cancellationToken);
        var recipients = await ConversationAccess.GetActiveMembersAsync(connection, access.Id, cancellationToken);
        var detail = await GetDetailAsync(connection, user, access.Id, now, cancellationToken);
        await transaction.CommitAsync(cancellationToken);

        realtime.Publish(recipients, ChatEvents.ConversationChanged, new ConversationEvent(access.Id));
        return detail;
    }

    /// <summary>改群名（只有总部）、群图标、群公告、全员禁言。没有变化的项直接略过，不写系统消息。</summary>
    public async Task<ConversationDetail> UpdateAsync(
        ChatUser user, Guid conversationId, UpdateConversationRequest request, CancellationToken cancellationToken)
    {
        var name = request.Name == null ? null : ChatInput.Required(request.Name, MaxNameLength, "群名称");
        var notice = ChatInput.Optional(request.Notice, MaxNoticeLength, "群公告");
        var icon = request.Icon?.Validate();
        var now = timeProvider.GetUtcNow();
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
        var access = await ConversationAccess.LoadAsync(connection, conversationId, user, lockRow: true, cancellationToken);
        if (!access.CanManage)
        {
            throw ChatException.Forbidden("你不能管理这个群");
        }

        if (name != null && !user.IsAdmin)
        {
            throw ChatException.Forbidden("只有管理员能改群名");
        }

        if (access.Kind == ConversationKinds.Announcement && (name != null || request.MutedAll != null))
        {
            throw ChatException.Invalid("公司公告群不能改名和禁言");
        }

        if (icon != null && !access.CanSetIcon)
        {
            throw ChatException.Invalid("这个群不能换图标");
        }

        // 被禁言的人不能改群公告，不然可以把话写在公告里。全员禁言的开关、改群名不算「说话」，照常。
        if (request.Notice != null && access.IsMuted(now))
        {
            throw ChatException.Forbidden("你已被禁言，不能改群公告");
        }

        var messages = new List<MessageDto>();
        async Task ChangeAsync(string sql, object?[] args, string eventName, string action, object? detail, string? newName = null)
        {
            if (await connection.ExecuteAsync(sql, [conversationId, .. args], cancellationToken) > 0)
            {
                messages.Add(await MessageStore.AppendSystemAsync(
                    connection, conversationId, eventName, user, [], now, cancellationToken, newName));
                await AuditLog.WriteAsync(connection, user.UserGuid, action, conversationId, [null], detail, now, cancellationToken);
            }
        }

        if (name != null)
        {
            await ChangeAsync(
                "UPDATE conversation SET name = $2 WHERE id = $1 AND name <> $2", [name],
                "renamed", AuditLog.ConversationRenamed, new { name }, name);
        }

        if (request.MutedAll is { } mutedAll)
        {
            await ChangeAsync(
                "UPDATE conversation SET muted_all = $2 WHERE id = $1 AND muted_all <> $2", [mutedAll],
                mutedAll ? "muted_all_on" : "muted_all_off", AuditLog.MutedAllChanged, new { mutedAll });
        }

        // 换图标不在群里发提示：系统消息算未读，不值得让全群多一条。只通知在线的人重取。
        var iconChanged = icon != null && await connection.ExecuteAsync(
            """
            UPDATE conversation SET icon_text = $2::text, icon_symbol = $3::text, icon_color = $4::text
            WHERE id = $1 AND (icon_text, icon_symbol, icon_color) IS DISTINCT FROM ($2::text, $3::text, $4::text)
            """,
            [conversationId, icon.Text, icon.Symbol, icon.Color],
            cancellationToken) > 0;
        if (iconChanged)
        {
            await AuditLog.WriteAsync(
                connection, user.UserGuid, AuditLog.IconChanged, conversationId, [null], icon, now, cancellationToken);
        }

        long? noticeSeq = null;
        if (request.Notice != null)
        {
            var before = messages.Count;
            await ChangeAsync(
                """
                UPDATE conversation SET notice = $2::text, notice_updated_by = $3, notice_updated_at = $4
                WHERE id = $1 AND notice IS DISTINCT FROM $2::text
                """,
                [notice, user.UserGuid, now],
                notice == null ? "notice_cleared" : "notice_updated", AuditLog.NoticeUpdated, new { cleared = notice == null });
            noticeSeq = messages.Count > before && notice != null ? messages[^1].Seq : null;
        }

        var recipients = await ConversationAccess.GetActiveMembersAsync(connection, conversationId, cancellationToken);
        var detail = await GetDetailAsync(connection, user, conversationId, now, cancellationToken);
        await transaction.CommitAsync(cancellationToken);

        messages.ForEach(message => PublishChanged(recipients, message));
        if (iconChanged)
        {
            realtime.Publish(recipients, ChatEvents.ConversationChanged, new ConversationEvent(conversationId));
        }

        if (noticeSeq is { } seq)
        {
            push.Enqueue(conversationId, seq, user.UserGuid, isNotice: true);
        }

        return detail;
    }

    public async Task DissolveAsync(ChatUser user, Guid conversationId, CancellationToken cancellationToken)
    {
        var now = timeProvider.GetUtcNow();
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
        var access = await ConversationAccess.LoadAsync(connection, conversationId, user, lockRow: true, cancellationToken);
        if (!access.CanDissolve)
        {
            throw ChatException.Forbidden(
                access.Direct != null ? "私聊不能解散，可以删除自己这边的聊天"
                : user.IsAdmin ? "公司公告群不能解散"
                : "只有管理员能解散群");
        }

        var recipients = await ConversationAccess.GetActiveMembersAsync(connection, conversationId, cancellationToken);
        await connection.ExecuteAsync(
            "UPDATE conversation SET dissolved_by = $2, dissolved_at = $3 WHERE id = $1",
            [conversationId, user.UserGuid, now],
            cancellationToken);
        await AuditLog.WriteAsync(
            connection, user.UserGuid, AuditLog.ConversationDissolved, conversationId, [null], null, now, cancellationToken);
        await transaction.CommitAsync(cancellationToken);

        realtime.Publish(recipients, ChatEvents.ConversationRemoved, new ConversationEvent(conversationId));
    }

    public async Task<ConversationDetail> AddMembersAsync(
        ChatUser user, Guid conversationId, AddMembersRequest request, CancellationToken cancellationToken)
    {
        var userGuids = ChatInput.UserGuids(request.UserGuids, MaxMembers);
        if (userGuids.Length == 0)
        {
            throw ChatException.Invalid("至少选一个人");
        }

        var now = timeProvider.GetUtcNow();
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
        await DirectoryStore.LockAsync(connection, cancellationToken);
        var access = await ConversationAccess.LoadAsync(connection, conversationId, user, lockRow: true, cancellationToken);
        if (!access.CanAddMembers)
        {
            throw ChatException.Forbidden(access.Kind switch
            {
                ConversationKinds.Announcement => "公司公告群不用拉人",
                ConversationKinds.Direct => "私聊不能加人，要多人聊请总部建群",
                _ => "只有店长及以上能拉人",
            });
        }

        // 已经在群里的人直接略过：两个店长同时拉同一个人，后一个也算成功。
        var added = await AddMembersAsync(connection, access, userGuids, now, cancellationToken);
        MessageDto? message = null;
        if (added.Count > 0)
        {
            message = await MessageStore.AppendSystemAsync(
                connection, conversationId, "members_added", user, added, now, cancellationToken);
            await AuditLog.WriteAsync(
                connection, user.UserGuid, AuditLog.MemberAdded, conversationId,
                added.Select(person => (string?)person.UserGuid).ToList(), null, now, cancellationToken);
        }

        var recipients = await ConversationAccess.GetActiveMembersAsync(connection, conversationId, cancellationToken);
        var detail = await GetDetailAsync(connection, user, conversationId, now, cancellationToken);
        await transaction.CommitAsync(cancellationToken);

        PublishChanged(recipients, message);
        return detail;
    }

    public async Task<ConversationDetail> RemoveMemberAsync(
        ChatUser user, Guid conversationId, string targetGuid, CancellationToken cancellationToken)
    {
        var now = timeProvider.GetUtcNow();
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
        await DirectoryStore.LockAsync(connection, cancellationToken);
        var access = await ConversationAccess.LoadAsync(connection, conversationId, user, lockRow: true, cancellationToken);
        var target = (await FindPeopleAsync(connection, [targetGuid], cancellationToken)).SingleOrDefault();
        if (target == null || !access.CanRemove(target.UserGuid, target.IsAdmin, target.StoreCodes))
        {
            throw ChatException.Forbidden("你不能移走这个人");
        }

        var message = await LeaveAsync(
            connection, access, target, "member_removed", now, cancellationToken);
        if (message != null)
        {
            await AuditLog.WriteAsync(
                connection, user.UserGuid, AuditLog.MemberRemoved, conversationId, [target.UserGuid], null, now, cancellationToken);
        }

        var recipients = await ConversationAccess.GetActiveMembersAsync(connection, conversationId, cancellationToken);
        var detail = await GetDetailAsync(connection, user, conversationId, now, cancellationToken);
        await transaction.CommitAsync(cancellationToken);

        if (message != null)
        {
            PublishChanged(recipients, message);
            realtime.Publish([target.UserGuid], ChatEvents.ConversationRemoved, new ConversationEvent(conversationId));
        }

        return detail;
    }

    public async Task LeaveAsync(ChatUser user, Guid conversationId, CancellationToken cancellationToken)
    {
        var now = timeProvider.GetUtcNow();
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
        await DirectoryStore.LockAsync(connection, cancellationToken);
        var access = await ConversationAccess.LoadAsync(connection, conversationId, user, lockRow: true, cancellationToken);
        access.RequireMember();
        if (!access.CanLeave)
        {
            throw ChatException.Forbidden(access.Kind switch
            {
                ConversationKinds.Store => "门店群不能自己退出",
                ConversationKinds.Direct => "私聊不能退出，可以删除自己这边的聊天",
                _ => "公司公告群不能退出",
            });
        }

        var message = await LeaveAsync(
            connection, access, new Person(user.UserGuid, user.DisplayName, true, user.IsAdmin, []), "member_left", now, cancellationToken);
        var recipients = await ConversationAccess.GetActiveMembersAsync(connection, conversationId, cancellationToken);
        await transaction.CommitAsync(cancellationToken);

        PublishChanged(recipients, message);
        realtime.Publish([user.UserGuid], ChatEvents.ConversationRemoved, new ConversationEvent(conversationId));
    }

    /// <summary>
    /// 按人禁言，只管这一个群。已经禁言的再调一次就是改时长。群里不发提示：只通知被禁言的人和能管这个群的人。
    /// </summary>
    public async Task<ConversationDetail> MuteMemberAsync(
        ChatUser user, Guid conversationId, string targetGuid, MuteMemberRequest request, CancellationToken cancellationToken)
    {
        TimeSpan? duration = request.Duration switch
        {
            "10m" => TimeSpan.FromMinutes(10),
            "1h" => TimeSpan.FromHours(1),
            "24h" => TimeSpan.FromHours(24),
            "forever" => null,
            _ => throw ChatException.Invalid("禁言时长不对"),
        };
        var now = timeProvider.GetUtcNow();
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
        var access = await ConversationAccess.LoadAsync(connection, conversationId, user, lockRow: true, cancellationToken);
        var target = await FindMemberAsync(connection, conversationId, targetGuid, cancellationToken);
        if (target == null || !access.CanMute(target.UserGuid, target.IsAdmin, target.RoleLevel))
        {
            throw ChatException.Forbidden("你不能禁言这个人");
        }

        if (target.IsMuted(now) && !access.CanLiftMute(target.UserGuid, target.IsAdmin, target.RoleLevel, target.MutedByAdmin))
        {
            throw ChatException.Forbidden("这是总部设的禁言，只有总部能改");
        }

        DateTimeOffset? until = duration is { } length ? now + length : null;
        // 对讲只在门店群里有。
        var intercom = request.Intercom == true && access.Kind == ConversationKinds.Store;
        await connection.ExecuteAsync(
            """
            UPDATE conversation_member
            SET muted_at = $3, muted_until = $4::timestamptz, muted_by = $5, muted_by_admin = $6, muted_intercom = $7
            WHERE conversation_id = $1 AND user_guid = $2 AND left_at IS NULL
            """,
            [conversationId, target.UserGuid, now, until, user.UserGuid, user.IsAdmin, intercom],
            cancellationToken);
        await AuditLog.WriteAsync(
            connection, user.UserGuid, AuditLog.MemberMuted, conversationId, [target.UserGuid],
            new { duration = request.Duration, until, intercom }, now, cancellationToken);
        var recipients = await GetMuteWatchersAsync(connection, access, target.UserGuid, cancellationToken);
        var detail = await GetDetailAsync(connection, user, conversationId, now, cancellationToken);
        await transaction.CommitAsync(cancellationToken);

        realtime.Publish(recipients, ChatEvents.ConversationChanged, new ConversationEvent(conversationId));
        return detail;
    }

    /// <summary>解除禁言。本来就没被禁言（或者已经到期）也算成功，不留记录。</summary>
    public async Task<ConversationDetail> UnmuteMemberAsync(
        ChatUser user, Guid conversationId, string targetGuid, CancellationToken cancellationToken)
    {
        var now = timeProvider.GetUtcNow();
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
        var access = await ConversationAccess.LoadAsync(connection, conversationId, user, lockRow: true, cancellationToken);
        var target = await FindMemberAsync(connection, conversationId, targetGuid, cancellationToken);
        if (target == null || !access.CanMute(target.UserGuid, target.IsAdmin, target.RoleLevel))
        {
            throw ChatException.Forbidden("你不能解除这个人的禁言");
        }

        var wasMuted = target.IsMuted(now);
        if (wasMuted && !access.CanLiftMute(target.UserGuid, target.IsAdmin, target.RoleLevel, target.MutedByAdmin))
        {
            throw ChatException.Forbidden("这是总部设的禁言，只有总部能解除");
        }

        await connection.ExecuteAsync(
            """
            UPDATE conversation_member
            SET muted_at = NULL, muted_until = NULL, muted_by = NULL, muted_by_admin = false, muted_intercom = false
            WHERE conversation_id = $1 AND user_guid = $2 AND muted_at IS NOT NULL
            """,
            [conversationId, target.UserGuid],
            cancellationToken);
        if (wasMuted)
        {
            await AuditLog.WriteAsync(
                connection, user.UserGuid, AuditLog.MemberUnmuted, conversationId, [target.UserGuid], null, now, cancellationToken);
        }

        var recipients = await GetMuteWatchersAsync(connection, access, target.UserGuid, cancellationToken);
        var detail = await GetDetailAsync(connection, user, conversationId, now, cancellationToken);
        await transaction.CommitAsync(cancellationToken);

        if (wasMuted)
        {
            realtime.Publish(recipients, ChatEvents.ConversationChanged, new ConversationEvent(conversationId));
        }

        return detail;
    }

    /// <summary>
    /// 置顶一条消息。群里出一行提示，不推送。满了不自动挤掉旧的：悄悄少一条容易让人以为出了问题。
    /// 已经置顶的再置顶算成功，不重复出提示。
    /// </summary>
    public async Task<ConversationDetail> PinMessageAsync(
        ChatUser user, Guid conversationId, PinMessageRequest request, CancellationToken cancellationToken)
    {
        if (request.Seq is not { } seq)
        {
            throw ChatException.Invalid("缺少要置顶的消息");
        }

        var now = timeProvider.GetUtcNow();
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
        var access = await ConversationAccess.LoadAsync(connection, conversationId, user, lockRow: true, cancellationToken);
        RequireCanPin(access, now);

        // 语音在横条上看不出内容，不能置顶；群提示、打卡卡片、撤回了的也不行。临时进群的人置顶不了进群之前的消息。
        var kinds = await connection.QueryAsync(
            "SELECT kind FROM message WHERE conversation_id = $1 AND seq = $2 AND seq > $3 AND recalled_at IS NULL",
            [conversationId, seq, access.VisibleAfterSeq], reader => reader.GetString(0), cancellationToken);
        if (kinds.Count == 0)
        {
            throw ChatException.Invalid("这条消息不存在或已撤回");
        }

        if (kinds[0] is not (MessageKinds.Text or MessageKinds.Image or MessageKinds.File or MessageKinds.Product or MessageKinds.Order))
        {
            throw ChatException.Invalid(kinds[0] == MessageKinds.Voice ? "语音消息不能置顶" : "这条消息不能置顶");
        }

        MessageDto? message = null;
        var pinned = await connection.ExecuteAsync(
            """
            INSERT INTO message_pin (conversation_id, seq, pinned_by, pinned_at) VALUES ($1, $2, $3, $4)
            ON CONFLICT (conversation_id, seq) DO NOTHING
            """,
            [conversationId, seq, user.UserGuid, now],
            cancellationToken) > 0;
        if (pinned)
        {
            // 会话行已经占住，同一个群的置顶依次处理，数出来的条数不会被别人插队。
            var total = (await connection.QueryAsync(
                "SELECT count(*) FROM message_pin WHERE conversation_id = $1",
                [conversationId], reader => reader.GetInt64(0), cancellationToken)).Single();
            if (total > MaxPins)
            {
                throw ChatException.Conflict(ChatErrorCodes.PinLimit, $"最多置顶 {MaxPins} 条，先取消一条");
            }

            message = await MessageStore.AppendSystemAsync(
                connection, conversationId, "message_pinned", user, [], now, cancellationToken, targetSeq: seq);
            await AuditLog.WriteAsync(
                connection, user.UserGuid, AuditLog.MessagePinned, conversationId, [null], new { seq }, now, cancellationToken);
        }

        var recipients = await ConversationAccess.GetActiveMembersAsync(connection, conversationId, cancellationToken);
        var detail = await GetDetailAsync(connection, user, conversationId, now, cancellationToken);
        await transaction.CommitAsync(cancellationToken);

        PublishChanged(recipients, message);
        return detail;
    }

    /// <summary>取消置顶，不管当初是谁置顶的。群里不出提示。本来就没置顶也算成功。</summary>
    public async Task<ConversationDetail> UnpinMessageAsync(
        ChatUser user, Guid conversationId, long seq, CancellationToken cancellationToken)
    {
        var now = timeProvider.GetUtcNow();
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
        var access = await ConversationAccess.LoadAsync(connection, conversationId, user, lockRow: true, cancellationToken);
        RequireCanPin(access, now);

        var unpinned = await connection.ExecuteAsync(
            "DELETE FROM message_pin WHERE conversation_id = $1 AND seq = $2", [conversationId, seq], cancellationToken) > 0;
        if (unpinned)
        {
            await AuditLog.WriteAsync(
                connection, user.UserGuid, AuditLog.MessageUnpinned, conversationId, [null], new { seq }, now, cancellationToken);
        }

        var recipients = await ConversationAccess.GetActiveMembersAsync(connection, conversationId, cancellationToken);
        var detail = await GetDetailAsync(connection, user, conversationId, now, cancellationToken);
        await transaction.CommitAsync(cancellationToken);

        if (unpinned)
        {
            realtime.Publish(recipients, ChatEvents.ConversationChanged, new ConversationEvent(conversationId));
        }

        return detail;
    }

    /// <summary>我在这个群里的免打扰和置顶。</summary>
    public async Task UpdateMySettingsAsync(
        ChatUser user, Guid conversationId, UpdateMySettingsRequest request, CancellationToken cancellationToken)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        var access = await ConversationAccess.LoadAsync(connection, conversationId, user, lockRow: false, cancellationToken);
        access.RequireMember();
        await connection.ExecuteAsync(
            """
            UPDATE conversation_member
            SET notify_muted = coalesce($3::boolean, notify_muted), pinned = coalesce($4::boolean, pinned)
            WHERE conversation_id = $1 AND user_guid = $2 AND left_at IS NULL
            """,
            [conversationId, user.UserGuid, request.NotifyMuted, request.Pinned],
            cancellationToken);
        // 同一个人的其他手机也要跟着变。
        realtime.Publish([user.UserGuid], ChatEvents.ConversationChanged, new ConversationEvent(conversationId));
    }

    private void PublishChanged(IReadOnlyList<string> recipients, MessageDto? message)
    {
        if (message != null)
        {
            realtime.Publish(recipients, ChatEvents.ConversationChanged, new ConversationEvent(message.ConversationId));
            realtime.Publish(recipients, ChatEvents.Message, message);
        }
    }

    /// <summary>返回真正新进群的人，已经在群里的不算。</summary>
    private static async Task<IReadOnlyList<PersonDto>> AddMembersAsync(
        NpgsqlConnection connection,
        ConversationAccess access,
        string[] userGuids,
        DateTimeOffset now,
        CancellationToken cancellationToken)
    {
        var people = await FindPeopleAsync(connection, userGuids, cancellationToken);
        if (people.Count != userGuids.Length || people.Any(person => !person.IsActive))
        {
            throw ChatException.Invalid("选中的人里有人已经不能用群聊，请刷新后重选");
        }

        if (!access.User.IsAdmin && people.Any(person => !person.StoreCodes.Any(access.User.PrimaryStoreCodes.Contains)))
        {
            throw ChatException.Forbidden("只能拉自己管理的分店的人");
        }

        // 从最新一条开始算已读，不然一进群就有几百条未读。本店的人默认置顶自己的门店群。
        var added = await connection.QueryAsync(
            """
            INSERT INTO conversation_member (conversation_id, user_guid, joined_via, added_by, last_read_seq, pinned, joined_at)
            SELECT $1, u.user_guid, 'added', $3, $4,
                   EXISTS (SELECT 1 FROM chat_user_store s WHERE s.user_guid = u.user_guid AND s.store_code = $5::text), $6
            FROM chat_user u WHERE u.user_guid = ANY ($2)
            ON CONFLICT (conversation_id, user_guid) DO UPDATE
                SET left_at = NULL, joined_via = excluded.joined_via, added_by = excluded.added_by, visible_after_seq = 0,
                    -- 打卡临时进群的人被正式拉进来：已读位置和进群时间照旧，只是从此看得到全部消息、第二天不再退出。
                    last_read_seq = CASE WHEN conversation_member.left_at IS NULL
                                         THEN conversation_member.last_read_seq ELSE excluded.last_read_seq END,
                    joined_at = CASE WHEN conversation_member.left_at IS NULL
                                     THEN conversation_member.joined_at ELSE excluded.joined_at END
                WHERE conversation_member.left_at IS NOT NULL OR conversation_member.joined_via = 'shift'
            RETURNING user_guid
            """,
            [access.Id, userGuids, access.User.UserGuid, access.LastSeq, access.StoreCode, now],
            reader => reader.GetString(0),
            cancellationToken);
        var total = (await connection.QueryAsync(
            "SELECT count(*) FROM conversation_member WHERE conversation_id = $1 AND left_at IS NULL",
            [access.Id], reader => reader.GetInt64(0), cancellationToken)).Single();
        if (total > MaxMembers)
        {
            throw ChatException.Invalid($"一个群最多 {MaxMembers} 人");
        }

        return people.Where(person => added.Contains(person.UserGuid))
            .Select(person => new PersonDto(person.UserGuid, person.DisplayName))
            .ToList();
    }

    private static void RequireCanPin(ConversationAccess access, DateTimeOffset now)
    {
        if (!access.CanPin(now))
        {
            throw ChatException.Forbidden(access.CanManage ? "你已被禁言，不能置顶" : "你不能在这个群置顶");
        }
    }

    /// <summary>还在群里的某个人，带上判断能不能禁言他要用的几样东西。不在群里返回 null。</summary>
    private static Task<MuteTarget?> FindMemberAsync(
        NpgsqlConnection connection, Guid conversationId, string userGuid, CancellationToken cancellationToken) =>
        connection.QuerySingleAsync(
            """
            SELECT u.user_guid, u.is_admin, u.role_level, m.muted_at IS NOT NULL, m.muted_until, m.muted_by_admin
            FROM conversation_member m JOIN chat_user u ON u.user_guid = m.user_guid
            WHERE m.conversation_id = $1 AND m.user_guid = $2 AND m.left_at IS NULL
            """,
            [conversationId, userGuid],
            reader => new MuteTarget(
                reader.GetString(0), reader.GetBoolean(1), reader.GetInt32(2),
                reader.GetBoolean(3) ? new MemberMuteState(reader.GetNullable<DateTimeOffset>(4), false) : null, reader.GetBoolean(5)),
            cancellationToken);

    /// <summary>
    /// 谁被禁言只有本人和能管这个群的人知道，所以实时通知也只发给他们（外加操作的人自己的其他手机）：
    /// 别的成员连「群信息变了」都收不到。
    /// </summary>
    private static Task<List<string>> GetMuteWatchersAsync(
        NpgsqlConnection connection, ConversationAccess access, string targetGuid, CancellationToken cancellationToken) =>
        connection.QueryAsync(
            """
            SELECT m.user_guid FROM conversation_member m JOIN chat_user u ON u.user_guid = m.user_guid
            WHERE m.conversation_id = $1 AND m.left_at IS NULL AND u.is_enabled AND u.can_use
              AND (m.user_guid = $2 OR m.user_guid = $3 OR u.is_admin
                   OR ($4::text IS NOT NULL AND u.can_manage_store_group AND EXISTS (
                       SELECT 1 FROM chat_user_store s
                       WHERE s.user_guid = u.user_guid AND s.store_code = $4 AND s.is_primary)))
            """,
            [access.Id, targetGuid, access.User.UserGuid, access.StoreCode],
            reader => reader.GetString(0),
            cancellationToken);

    /// <summary>本来就不在群里时返回 null，不再写系统消息。</summary>
    private static async Task<MessageDto?> LeaveAsync(
        NpgsqlConnection connection,
        ConversationAccess access,
        Person target,
        string eventName,
        DateTimeOffset now,
        CancellationToken cancellationToken) =>
        await connection.ExecuteAsync(
            "UPDATE conversation_member SET left_at = $3 WHERE conversation_id = $1 AND user_guid = $2 AND left_at IS NULL",
            [access.Id, target.UserGuid, now],
            cancellationToken) == 0
            ? null
            : await MessageStore.AppendSystemAsync(
                connection, access.Id, eventName, access.User, [new PersonDto(target.UserGuid, target.DisplayName)], now, cancellationToken);

    /// <param name="now">判断禁言有没有到期用。</param>
    private static async Task<ConversationDetail> GetDetailAsync(
        NpgsqlConnection connection, ChatUser user, Guid conversationId, DateTimeOffset now, CancellationToken cancellationToken)
    {
        var access = await ConversationAccess.LoadAsync(connection, conversationId, user, lockRow: false, cancellationToken);
        var summary = (await QuerySummariesAsync(connection, user, "WHERE c.id = $2", [conversationId], cancellationToken)).Single();
        var notice = (await connection.QuerySingleAsync(
            "SELECT notice, notice_updated_at FROM conversation WHERE id = $1",
            [conversationId],
            reader => new { Text = reader.GetNullableString(0), UpdatedAt = reader.GetNullable<DateTimeOffset>(1) },
            cancellationToken))!;

        // 公告群里是全公司的人，名单只给总部看。
        List<ConversationMember> members = access.Kind == ConversationKinds.Announcement && !user.IsAdmin
            ? []
            : await connection.QueryAsync(
                """
                SELECT u.user_guid, u.display_name, u.is_admin, u.can_manage_store_group, u.can_manage_members, stores.codes, stores.primary_codes,
                       u.role_level, m.muted_at, m.muted_until, m.muted_intercom, m.muted_by_admin, m.muted_by, mb.display_name
                FROM conversation_member m
                JOIN chat_user u ON u.user_guid = m.user_guid
                LEFT JOIN chat_user mb ON mb.user_guid = m.muted_by
                CROSS JOIN LATERAL (
                    SELECT coalesce(array_agg(s.store_code), '{}') AS codes,
                           coalesce(array_agg(s.store_code) FILTER (WHERE s.is_primary), '{}') AS primary_codes
                    FROM chat_user_store s WHERE s.user_guid = u.user_guid) stores
                WHERE m.conversation_id = $1 AND m.left_at IS NULL
                ORDER BY u.display_name, u.user_guid
                """,
                [conversationId],
                reader =>
                {
                    var userGuid = reader.GetString(0);
                    var isAdmin = reader.GetBoolean(2);
                    var stores = reader.GetFieldValue<string[]>(5);
                    var isManager = access.StoreCode != null
                        ? reader.GetBoolean(3) && reader.GetFieldValue<string[]>(6).Contains(access.StoreCode)
                        : reader.GetBoolean(4);
                    var roleLevel = reader.GetInt32(7);
                    var mutedAt = reader.GetNullable<DateTimeOffset>(8);
                    var mutedUntil = reader.GetNullable<DateTimeOffset>(9);
                    // 谁被禁言只给能管这个群的人看；过了时间的不算。
                    var mute = access.CanManage && mutedAt is { } at && (mutedUntil == null || mutedUntil > now)
                        ? new MemberMute(
                            mutedUntil,
                            reader.GetBoolean(10),
                            new PersonDto(reader.GetString(12), reader.GetString(13)),
                            at,
                            access.CanLiftMute(userGuid, isAdmin, roleLevel, reader.GetBoolean(11)))
                        : null;
                    return new ConversationMember(
                        userGuid,
                        reader.GetString(1),
                        isManager,
                        NotInStore: access.StoreCode != null && !isAdmin && !stores.Contains(access.StoreCode),
                        access.CanRemove(userGuid, isAdmin, stores),
                        access.CanMute(userGuid, isAdmin, roleLevel),
                        mute);
                },
                cancellationToken);

        var pins = await GetPinsAsync(connection, access, cancellationToken);
        if (pins.Count > 0)
        {
            // 置顶里有消息内容：总部看自己不在的群，和翻消息一样留一条记录。
            await access.RecordAdminViewAsync(connection, now, cancellationToken);
        }

        return new ConversationDetail(
            summary,
            notice.Text,
            notice.UpdatedAt,
            members,
            new ConversationPermissions(
                access.CanSend(now), access.CanManage, access.CanAddMembers, access.CanLeave, access.CanDissolve, access.CanPin(now),
                access.CanSetIcon),
            access.IsMuted(now) ? new MyMute(access.Mute!.Until, access.Mute.Intercom) : null,
            pins,
            MaxPins,
            access.Direct is { } direct ? new DirectInfo(direct.Block, !direct.RefusedByMe, !direct.PeerIsManager) : null);
    }

    /// <summary>置顶的消息，新置顶的在前。打卡当天临时进群的人看不到进群之前的那些。</summary>
    private static async Task<IReadOnlyList<PinnedMessage>> GetPinsAsync(
        NpgsqlConnection connection, ConversationAccess access, CancellationToken cancellationToken)
    {
        var pins = await connection.QueryAsync(
            """
            SELECT p.seq, p.pinned_by, pu.display_name, p.pinned_at
            FROM message_pin p JOIN chat_user pu ON pu.user_guid = p.pinned_by
            WHERE p.conversation_id = $1 AND p.seq > $2
            ORDER BY p.pinned_at DESC, p.seq DESC
            """,
            [access.Id, access.VisibleAfterSeq],
            reader => new
            {
                Seq = reader.GetInt64(0),
                By = new PersonDto(reader.GetString(1), reader.GetString(2)),
                At = reader.GetFieldValue<DateTimeOffset>(3),
            },
            cancellationToken);
        if (pins.Count == 0)
        {
            return [];
        }

        var messages = (await MessageStore.QueryAsync(
                connection,
                access.User.UserGuid,
                "WHERE msg.conversation_id = $2 AND msg.seq = ANY ($3)",
                [access.Id, pins.Select(pin => pin.Seq).ToArray()],
                cancellationToken))
            .ToDictionary(message => message.Seq);
        return pins.Select(pin => new PinnedMessage(messages[pin.Seq], pin.By, pin.At)).ToList();
    }

    /// <param name="where">只能写死在代码里，值用 $2 起的参数传；$1 是看的人。</param>
    private static async Task<IReadOnlyList<ConversationSummary>> QuerySummariesAsync(
        NpgsqlConnection connection, ChatUser user, string where, object?[] args, CancellationToken cancellationToken)
    {
        var rows = await connection.QueryAsync(
            $"""
            SELECT c.id, c.kind, c.store_code, st.store_name, coalesce(peer.display_name, c.name), c.muted_all, m.user_guid IS NOT NULL,
                   c.last_seq, coalesce(m.last_read_seq, c.last_seq),
                   (SELECT min(mm.seq) FROM message_mention mm
                    WHERE mm.user_guid = m.user_guid AND mm.conversation_id = c.id AND mm.seq > m.last_read_seq),
                   coalesce(m.notify_muted, false), coalesce(m.pinned, false),
                   (SELECT count(*) FROM conversation_member o WHERE o.conversation_id = c.id AND o.left_at IS NULL),
                   CASE WHEN c.kind = 'group' THEN ARRAY(
                       SELECT ou.display_name FROM conversation_member o JOIN chat_user ou ON ou.user_guid = o.user_guid
                       WHERE o.conversation_id = c.id AND o.left_at IS NULL
                       ORDER BY o.joined_at, o.user_guid LIMIT 4) ELSE '{"{}"}' END,
                   coalesce((SELECT latest.created_at FROM message latest
                             WHERE latest.conversation_id = c.id AND latest.seq = c.last_seq), c.created_at),
                   coalesce({MessageStore.UnreadCount}, 0),
                   peer.user_guid, peer.is_admin, peer.can_manage_members, peer_stores.codes, peer_stores.names,
                   c.icon_text, c.icon_symbol, c.icon_color
            FROM conversation c
            LEFT JOIN conversation_member m ON m.conversation_id = c.id AND m.user_guid = $1 AND m.left_at IS NULL
            LEFT JOIN chat_store st ON st.store_code = c.store_code
            -- 私聊的对方，其他会话没有。
            LEFT JOIN chat_user peer ON peer.user_guid = CASE c.direct_user_a WHEN $1 THEN c.direct_user_b ELSE c.direct_user_a END
            {DirectPeople.StoresOf("peer", "peer_stores")}
            {where}
            """,
            [user.UserGuid, .. args],
            reader => new ConversationSummary(
                reader.GetGuid(0), reader.GetString(1), reader.GetNullableString(2), reader.GetNullableString(3), reader.GetString(4),
                reader.GetBoolean(5), reader.GetBoolean(6), reader.GetInt64(7), reader.GetInt64(8),
                reader.GetInt64(15), reader.GetNullable<long>(9), reader.GetBoolean(10), reader.GetBoolean(11),
                reader.GetInt64(12), reader.GetFieldValue<string[]>(13), reader.GetFieldValue<DateTimeOffset>(14), null,
                reader.IsDBNull(16)
                    ? null
                    : new DirectPeer(
                        reader.GetString(16), reader.GetString(4), reader.GetBoolean(17), reader.GetBoolean(17) || reader.GetBoolean(18),
                        DirectPeople.ReadStores(reader, 19)),
                // 换过的一定有颜色，数据库有约束。
                reader.IsDBNull(23)
                    ? null
                    : new ConversationIcon(reader.GetNullableString(21), reader.GetNullableString(22), reader.GetString(23))),
            cancellationToken);

        // 最后一条消息现查，不另存摘要：撤回以后这里也立刻看不到内容。总部看自己不在的群时不带消息内容。
        var lastMessages = (await MessageStore.QueryAsync(
                connection,
                user.UserGuid,
                """
                JOIN conversation c ON c.id = msg.conversation_id AND c.last_seq = msg.seq
                -- 打卡当天临时进群的人，列表里也不露出进群之前的最后一条。
                JOIN conversation_member me ON me.conversation_id = c.id AND me.user_guid = $1 AND me.left_at IS NULL
                                           AND msg.seq > me.visible_after_seq
                WHERE msg.conversation_id = ANY ($2)
                """,
                [rows.Where(row => row.IsMember).Select(row => row.Id).ToArray()],
                cancellationToken))
            .ToDictionary(message => message.ConversationId);
        return rows
            .Select(row => lastMessages.TryGetValue(row.Id, out var message)
                ? row with { LastMessage = message }
                : row)
            .OrderByDescending(row => row.Pinned)
            .ThenByDescending(row => row.LastActivityAt)
            .ToList();
    }

    private static Task<List<Person>> FindPeopleAsync(
        NpgsqlConnection connection, string[] userGuids, CancellationToken cancellationToken) =>
        connection.QueryAsync(
            """
            SELECT u.user_guid, u.display_name, u.is_enabled AND u.can_use, u.is_admin,
                   ARRAY(SELECT s.store_code FROM chat_user_store s WHERE s.user_guid = u.user_guid)
            FROM chat_user u WHERE u.user_guid = ANY ($1)
            ORDER BY u.display_name, u.user_guid
            """,
            [userGuids],
            reader => new Person(
                reader.GetString(0), reader.GetString(1), reader.GetBoolean(2), reader.GetBoolean(3), reader.GetFieldValue<string[]>(4)),
            cancellationToken);

    private sealed record Person(string UserGuid, string DisplayName, bool IsActive, bool IsAdmin, string[] StoreCodes);

    /// <param name="Mute">现有的禁言记录，可能已经过期。</param>
    private sealed record MuteTarget(string UserGuid, bool IsAdmin, int RoleLevel, MemberMuteState? Mute, bool MutedByAdmin)
    {
        public bool IsMuted(DateTimeOffset now) => Mute?.IsActive(now) == true;
    }
}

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

    /// <param name="all">总部列出全公司的群，包括自己不在的；那些群不带最后一条消息。</param>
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
            WHERE ($3 OR m.user_guid IS NOT NULL) AND c.dissolved_at IS NULL
              AND ($2::text IS NULL OR c.name ILIKE $2 OR (c.kind <> 'announcement' AND EXISTS (
                  SELECT 1 FROM conversation_member o JOIN chat_user ou ON ou.user_guid = o.user_guid
                  WHERE o.conversation_id = c.id AND o.left_at IS NULL AND ou.display_name ILIKE $2)))
            """,
            [text == null ? null : DatabaseExtensions.ToLikePattern(text), all],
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
            WHERE m.user_guid = $1 AND m.left_at IS NULL AND c.dissolved_at IS NULL
            """,
            [user.UserGuid],
            reader => new UnreadSummary(reader.GetInt64(0), reader.GetInt64(1)),
            cancellationToken))!;
    }

    public async Task<ConversationDetail> GetAsync(ChatUser user, Guid conversationId, CancellationToken cancellationToken)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        return await GetDetailAsync(connection, user, conversationId, cancellationToken);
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
        var detail = await GetDetailAsync(connection, user, access.Id, cancellationToken);
        await transaction.CommitAsync(cancellationToken);

        realtime.Publish(recipients, ChatEvents.ConversationChanged, new ConversationEvent(access.Id));
        return detail;
    }

    /// <summary>改群名（只有总部）、群公告、全员禁言。没有变化的项直接略过，不写系统消息。</summary>
    public async Task<ConversationDetail> UpdateAsync(
        ChatUser user, Guid conversationId, UpdateConversationRequest request, CancellationToken cancellationToken)
    {
        var name = request.Name == null ? null : ChatInput.Required(request.Name, MaxNameLength, "群名称");
        var notice = ChatInput.Optional(request.Notice, MaxNoticeLength, "群公告");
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
        var detail = await GetDetailAsync(connection, user, conversationId, cancellationToken);
        await transaction.CommitAsync(cancellationToken);

        messages.ForEach(message => PublishChanged(recipients, message));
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
            throw ChatException.Forbidden(user.IsAdmin ? "公司公告群不能解散" : "只有管理员能解散群");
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
            throw ChatException.Forbidden(
                access.Kind == ConversationKinds.Announcement ? "公司公告群不用拉人" : "只有店长及以上能拉人");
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
        var detail = await GetDetailAsync(connection, user, conversationId, cancellationToken);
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
        var detail = await GetDetailAsync(connection, user, conversationId, cancellationToken);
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
            throw ChatException.Forbidden(access.Kind == ConversationKinds.Store ? "门店群不能自己退出" : "公司公告群不能退出");
        }

        var message = await LeaveAsync(
            connection, access, new Person(user.UserGuid, user.DisplayName, true, user.IsAdmin, []), "member_left", now, cancellationToken);
        var recipients = await ConversationAccess.GetActiveMembersAsync(connection, conversationId, cancellationToken);
        await transaction.CommitAsync(cancellationToken);

        PublishChanged(recipients, message);
        realtime.Publish([user.UserGuid], ChatEvents.ConversationRemoved, new ConversationEvent(conversationId));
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
            throw ChatException.Forbidden("只能拉自己分店的人");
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

    private static async Task<ConversationDetail> GetDetailAsync(
        NpgsqlConnection connection, ChatUser user, Guid conversationId, CancellationToken cancellationToken)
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
                SELECT u.user_guid, u.display_name, u.is_admin, u.can_manage_store_group, u.can_manage_members, stores.codes, stores.primary_codes
                FROM conversation_member m
                JOIN chat_user u ON u.user_guid = m.user_guid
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
                    return new ConversationMember(
                        userGuid,
                        reader.GetString(1),
                        isManager,
                        NotInStore: access.StoreCode != null && !isAdmin && !stores.Contains(access.StoreCode),
                        access.CanRemove(userGuid, isAdmin, stores));
                },
                cancellationToken);

        return new ConversationDetail(
            summary,
            notice.Text,
            notice.UpdatedAt,
            members,
            new ConversationPermissions(access.CanSend, access.CanManage, access.CanAddMembers, access.CanLeave, access.CanDissolve));
    }

    /// <param name="where">只能写死在代码里，值用 $2 起的参数传；$1 是看的人。</param>
    private static async Task<IReadOnlyList<ConversationSummary>> QuerySummariesAsync(
        NpgsqlConnection connection, ChatUser user, string where, object?[] args, CancellationToken cancellationToken)
    {
        var rows = await connection.QueryAsync(
            $"""
            SELECT c.id, c.kind, c.store_code, st.store_name, c.name, c.muted_all, m.user_guid IS NOT NULL,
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
                   coalesce({MessageStore.UnreadCount}, 0)
            FROM conversation c
            LEFT JOIN conversation_member m ON m.conversation_id = c.id AND m.user_guid = $1 AND m.left_at IS NULL
            LEFT JOIN chat_store st ON st.store_code = c.store_code
            {where}
            """,
            [user.UserGuid, .. args],
            reader => new ConversationSummary(
                reader.GetGuid(0), reader.GetString(1), reader.GetNullableString(2), reader.GetNullableString(3), reader.GetString(4),
                reader.GetBoolean(5), reader.GetBoolean(6), reader.GetInt64(7), reader.GetInt64(8),
                reader.GetInt64(15), reader.GetNullable<long>(9), reader.GetBoolean(10), reader.GetBoolean(11),
                reader.GetInt64(12), reader.GetFieldValue<string[]>(13), reader.GetFieldValue<DateTimeOffset>(14), null),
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
}

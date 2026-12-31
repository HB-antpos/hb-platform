using BlazorApp.Chat.Database;
using BlazorApp.Chat.Directory;
using BlazorApp.Chat.Realtime;
using Npgsql;

namespace BlazorApp.Chat.Conversations;

/// <summary>
/// 两个人之间的私聊：能找谁、打开、删除自己这边、不接收对方的消息。
/// 发消息、图片、已读、撤回、免打扰都走群聊现有的接口，谁能看、能不能发由 <see cref="ConversationAccess"/> 判断。
/// </summary>
public sealed class DirectService(
    NpgsqlDataSource dataSource, ConversationService conversations, RealtimePublisher realtime, TimeProvider timeProvider)
{
    /// <summary>会话表的名称列必填，私聊固定写这个，不显示给任何人。</summary>
    private const string PlaceholderName = "direct";

    /// <summary>
    /// 我能找的人。店员：同店的和同群的；店长：自己管理的分店的和同群的；总部：所有人。公司公告群不算同群。
    /// 没开通群聊的也列出来并标明，免得以为是找不到。
    /// </summary>
    public async Task<IReadOnlyList<DirectPerson>> GetPeopleAsync(ChatUser user, CancellationToken cancellationToken)
    {
        RequireOpen(user);
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        return await QueryPeopleAsync(connection, user, null, cancellationToken);
    }

    /// <summary>现在能不能和这个人发起私聊。不看以前聊没聊过：调离以后旧对话还在，但不再算能找的人。</summary>
    public async Task<bool> CanReachAsync(ChatUser user, string targetGuid, CancellationToken cancellationToken)
    {
        RequireOpen(user);
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        return (await QueryPeopleAsync(connection, user, targetGuid, cancellationToken)).Count > 0;
    }

    /// <summary>
    /// 打开和某个人的私聊，没有就建一个。说过话的随时能打开，不管现在还是不是同店：对方停用了也看得到以前的内容。
    /// 建好时对方什么都不知道，发出第一条消息才出现在两个人的列表里。
    /// </summary>
    public async Task<ConversationDetail> OpenAsync(ChatUser user, OpenDirectRequest request, CancellationToken cancellationToken)
    {
        RequireOpen(user);
        var targetGuid = ChatInput.Required(request.UserGuid, 100, "账号编号");
        if (targetGuid == user.UserGuid)
        {
            throw ChatException.Invalid("不能和自己私聊");
        }

        // 和表上的约束一致：按字节比，小的在前。
        string[] pair = string.CompareOrdinal(user.UserGuid, targetGuid) < 0
            ? [user.UserGuid, targetGuid]
            : [targetGuid, user.UserGuid];
        Guid conversationId;
        await using (var connection = await dataSource.OpenConnectionAsync(cancellationToken))
        {
            var existing = await FindAsync(connection, pair, cancellationToken);
            if (existing is not { HasMessages: true })
            {
                var target = (await QueryPeopleAsync(connection, user, targetGuid, cancellationToken)).SingleOrDefault()
                    ?? throw ChatException.Forbidden(
                        user.IsStoreManager ? "只能找自己管理的分店或同群的人，找别的店请总部帮忙" : "只能找同店或同群的人，找别的店请总部帮忙");
                if (!target.CanMessage)
                {
                    throw ChatException.Forbidden(DirectState.Describe(DirectBlocks.PeerNoAccess));
                }
            }

            if (existing == null)
            {
                await connection.ExecuteAsync(
                    """
                    WITH created AS (
                        INSERT INTO conversation (kind, name, created_by, created_at, direct_user_a, direct_user_b)
                        VALUES ('direct', $1, $2, $3, $4, $5)
                        ON CONFLICT (direct_user_a, direct_user_b) WHERE kind = 'direct' DO NOTHING
                        RETURNING id)
                    INSERT INTO conversation_member (conversation_id, user_guid, joined_via, added_by, joined_at)
                    SELECT created.id, person, 'added', $2, $3 FROM created CROSS JOIN unnest(ARRAY[$4, $5]) AS person
                    """,
                    [PlaceholderName, user.UserGuid, timeProvider.GetUtcNow(), pair[0], pair[1]],
                    cancellationToken);
                // 两边同时点时只有一边建得出来，另一边到这里已经能查到。
                existing = await FindAsync(connection, pair, cancellationToken);
            }

            conversationId = existing!.Id;
        }

        return await conversations.GetAsync(user, conversationId, cancellationToken);
    }

    /// <summary>删除聊天，只删自己这边：从列表消失，以前的看不到了；对方再发来时重新出现，只有新的。</summary>
    public async Task DeleteHistoryAsync(ChatUser user, Guid conversationId, CancellationToken cancellationToken)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
        // 占住会话行：取到的最后序号和改的起点之间不会插进新消息。
        var access = await ConversationAccess.LoadAsync(connection, conversationId, user, lockRow: true, cancellationToken);
        RequireDirect(access);
        await connection.ExecuteAsync(
            """
            UPDATE conversation_member SET visible_after_seq = $3, last_read_seq = greatest(last_read_seq, $3), pinned = false
            WHERE conversation_id = $1 AND user_guid = $2
            """,
            [conversationId, user.UserGuid, access.LastSeq],
            cancellationToken);
        await transaction.CommitAsync(cancellationToken);

        // 只有自己的其他手机要跟着变，对方不知道。
        realtime.Publish([user.UserGuid], ChatEvents.ConversationRemoved, new ConversationEvent(conversationId));
    }

    /// <summary>接收或不接收对方的消息。只管私聊：两个人在群里照常看得到对方说话。</summary>
    public async Task<ConversationDetail> SetReceivingAsync(
        ChatUser user, Guid conversationId, SetReceivingRequest request, CancellationToken cancellationToken)
    {
        if (request.Receiving is not { } receiving)
        {
            throw ChatException.Invalid("缺少 receiving");
        }

        IReadOnlyList<string> recipients = [];
        await using (var connection = await dataSource.OpenConnectionAsync(cancellationToken))
        {
            await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
            var access = await ConversationAccess.LoadAsync(connection, conversationId, user, lockRow: true, cancellationToken);
            var direct = RequireDirect(access);
            if (!receiving && direct.PeerIsManager)
            {
                throw ChatException.Forbidden("不能关掉店长和总部的消息，可以开免打扰");
            }

            var changed = await connection.ExecuteAsync(
                """
                UPDATE conversation_member SET refused_at = $3::timestamptz
                WHERE conversation_id = $1 AND user_guid = $2 AND (refused_at IS NULL) <> ($3::timestamptz IS NULL)
                """,
                [conversationId, user.UserGuid, receiving ? null : timeProvider.GetUtcNow()],
                cancellationToken) > 0;
            if (changed)
            {
                recipients = await ConversationAccess.GetActiveMembersAsync(connection, conversationId, cancellationToken);
            }

            await transaction.CommitAsync(cancellationToken);
        }

        // 对方的输入栏要马上换掉，不能等他发了才知道发不出去。
        realtime.Publish(recipients, ChatEvents.ConversationChanged, new ConversationEvent(conversationId));
        return await conversations.GetAsync(user, conversationId, cancellationToken);
    }

    private static void RequireOpen(ChatUser user)
    {
        if (user.DirectScope == null)
        {
            throw ChatException.Forbidden("私聊还没有开放");
        }
    }

    private static DirectState RequireDirect(ConversationAccess access) =>
        access.Direct ?? throw ChatException.Invalid("只有私聊能这样做");

    private static Task<ExistingDirect?> FindAsync(
        NpgsqlConnection connection, string[] pair, CancellationToken cancellationToken) =>
        connection.QuerySingleAsync(
            "SELECT id, last_seq > 0 FROM conversation WHERE kind = 'direct' AND direct_user_a = $1 AND direct_user_b = $2",
            [pair[0], pair[1]],
            reader => new ExistingDirect(reader.GetGuid(0), reader.GetBoolean(1)),
            cancellationToken);

    /// <summary>选人页和「能不能打开」用同一条查询，列表上看得到的一定点得开。</summary>
    /// <param name="targetGuid">只看这一个人；空 = 全部。</param>
    private static Task<List<DirectPerson>> QueryPeopleAsync(
        NpgsqlConnection connection, ChatUser user, string? targetGuid, CancellationToken cancellationToken) =>
        connection.QueryAsync(
            $"""
            SELECT u.user_guid, u.display_name, u.is_admin, u.can_manage_members, u.can_use, stores.codes, stores.names
            FROM chat_user u
            {DirectPeople.StoresOf("u", "stores")}
            WHERE u.is_enabled AND u.user_guid <> $1 AND ($2::text IS NULL OR u.user_guid = $2)
              -- 只在几家店试用时，别的店的人连名字都不列。
              AND ($3::text[] IS NULL OR stores.codes && $3)
              -- $4 总部不限；$5 店员是自己的分店，店长是自己管理的分店。
              AND ($4 OR stores.codes && $5
                   OR (u.can_use AND EXISTS (
                       SELECT 1 FROM conversation_member mine
                       JOIN conversation c ON c.id = mine.conversation_id AND c.kind IN ('store', 'group') AND c.dissolved_at IS NULL
                       JOIN conversation_member theirs
                           ON theirs.conversation_id = c.id AND theirs.user_guid = u.user_guid AND theirs.left_at IS NULL
                       WHERE mine.user_guid = $1 AND mine.left_at IS NULL)))
            ORDER BY u.display_name, u.user_guid
            """,
            [
                user.UserGuid, targetGuid, user.DirectScope!.StoreCodes?.ToArray(), user.IsAdmin,
                (user.IsStoreManager ? user.PrimaryStoreCodes : user.StoreCodes).ToArray(),
            ],
            reader => new DirectPerson(
                reader.GetString(0), reader.GetString(1), reader.GetBoolean(2), reader.GetBoolean(2) || reader.GetBoolean(3),
                // 店长只拿得到自己管理的分店，这个人还在别的哪家店不告诉他。
                DirectPeople.ReadStores(reader, 5)
                    .Where(store => !user.IsStoreManager || user.PrimaryStoreCodes.Contains(store.StoreCode)).ToList(),
                reader.GetBoolean(4)),
            cancellationToken);

    private sealed record ExistingDirect(Guid Id, bool HasMessages);
}

/// <summary>名字旁边的分店：会话列表和选人页用同一种查法。</summary>
internal static class DirectPeople
{
    /// <summary>接在 FROM 后面，得到 codes 和 names 两列，主分店在前。没有店名的用代码。两个参数只能写死在代码里。</summary>
    public static string StoresOf(string user, string alias) =>
        $$"""
        CROSS JOIN LATERAL (
            SELECT coalesce(array_agg(link.store_code ORDER BY link.is_primary DESC, shop.store_name, link.store_code), '{}') AS codes,
                   coalesce(array_agg(coalesce(shop.store_name, link.store_code)
                                      ORDER BY link.is_primary DESC, shop.store_name, link.store_code), '{}') AS names
            FROM chat_user_store link LEFT JOIN chat_store shop ON shop.store_code = link.store_code
            WHERE link.user_guid = {{user}}.user_guid) {{alias}}
        """;

    /// <param name="ordinal">codes 那一列，names 紧跟在后面。</param>
    public static List<DirectStore> ReadStores(NpgsqlDataReader reader, int ordinal) =>
        reader.GetFieldValue<string[]>(ordinal)
            .Zip(reader.GetFieldValue<string[]>(ordinal + 1), (code, name) => new DirectStore(code, name))
            .ToList();
}

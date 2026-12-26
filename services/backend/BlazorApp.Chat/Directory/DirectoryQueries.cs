using BlazorApp.Chat.Database;
using Npgsql;

namespace BlazorApp.Chat.Directory;

/// <param name="StoreCodes">总部看到的是他的全部分店；店长看到的只有自己管理的那几家，按分店筛和「全选本店」要用。</param>
/// <param name="IsManager">店长及以上。</param>
/// <param name="InConversation">已经在指定的群里；没指定群时为 false。</param>
public sealed record DirectoryUser(
    string UserGuid, string DisplayName, IReadOnlyList<string> StoreCodes, bool IsManager, bool InConversation);

/// <param name="HasStoreGroup">已经建了门店群，不能再建。</param>
public sealed record DirectoryStoreItem(string StoreCode, string StoreName, bool HasStoreGroup);

/// <summary>建群、拉人时选人用。总部看得到全部，店长只看得到自己管理的分店的，普通员工不能用。</summary>
public sealed class DirectoryQueries(NpgsqlDataSource dataSource)
{
    public async Task<IReadOnlyList<DirectoryUser>> GetUsersAsync(
        ChatUser user, string? storeCode, string? keyword, Guid? conversationId, CancellationToken cancellationToken)
    {
        RequireManager(user);
        var text = ChatInput.Optional(keyword, 50, "搜索内容");
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        return await connection.QueryAsync(
            """
            SELECT u.user_guid, u.display_name, stores.codes, u.is_admin OR u.can_manage_members,
                   -- 私聊除外：拿一个私聊的编号来问，不能告诉他里面是哪两个人。
                   EXISTS (SELECT 1 FROM conversation_member m JOIN conversation c ON c.id = m.conversation_id AND c.kind <> 'direct'
                           WHERE m.conversation_id = $4::uuid AND m.user_guid = u.user_guid AND m.left_at IS NULL)
            FROM chat_user u
            CROSS JOIN LATERAL (SELECT ARRAY(SELECT s.store_code FROM chat_user_store s
                                             WHERE s.user_guid = u.user_guid
                                               -- 店长只拿得到自己管理的分店，这个人还在别的哪家店不告诉他。
                                               AND ($1::text[] IS NULL OR s.store_code = ANY ($1))
                                             ORDER BY s.store_code) AS codes) stores
            WHERE u.is_enabled AND u.can_use
              AND ($1::text[] IS NULL OR cardinality(stores.codes) > 0)
              AND ($2::text IS NULL OR $2 = ANY (stores.codes))
              AND ($3::text IS NULL OR u.display_name ILIKE $3)
            ORDER BY u.display_name, u.user_guid
            """,
            [
                user.IsAdmin ? null : user.PrimaryStoreCodes.ToArray(), ChatInput.Optional(storeCode, 50, "分店"),
                text == null ? null : DatabaseExtensions.ToLikePattern(text), conversationId,
            ],
            reader => new DirectoryUser(
                reader.GetString(0), reader.GetString(1), reader.GetFieldValue<string[]>(2), reader.GetBoolean(3), reader.GetBoolean(4)),
            cancellationToken);
    }

    public async Task<IReadOnlyList<DirectoryStoreItem>> GetStoresAsync(ChatUser user, CancellationToken cancellationToken)
    {
        RequireManager(user);
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        return await connection.QueryAsync(
            """
            SELECT s.store_code, s.store_name,
                   EXISTS (SELECT 1 FROM conversation c
                           WHERE c.kind = 'store' AND c.store_code = s.store_code AND c.dissolved_at IS NULL)
            FROM chat_store s
            WHERE $1::text[] IS NULL OR s.store_code = ANY ($1)
            ORDER BY s.store_name, s.store_code
            """,
            [user.IsAdmin ? null : user.PrimaryStoreCodes.ToArray()],
            reader => new DirectoryStoreItem(reader.GetString(0), reader.GetString(1), reader.GetBoolean(2)),
            cancellationToken);
    }

    public static void RequireManager(ChatUser user)
    {
        if (!user.IsAdmin && !user.CanManageMembers)
        {
            throw ChatException.Forbidden("只有店长及以上能选人");
        }
    }
}

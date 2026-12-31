using BlazorApp.Chat.Database;
using BlazorApp.Chat.MainApi;
using Npgsql;

namespace BlazorApp.Chat.Directory;

/// <summary>
/// 读写本地的人员目录。写入时顺带处理两件事：账号停用的人移出所有群；能用群聊的人自动在公司公告群里。
/// </summary>
public sealed class DirectoryStore(NpgsqlDataSource dataSource)
{
    public const string AnnouncementName = "公司公告";

    /// <summary>整份同步、单人刷新、拉人移人互相排队，避免以不同顺序改同一批行而死锁，也避免把刚停用的人拉进群。</summary>
    private const long DirectoryLockKey = 7_203_110_002;

    /// <summary>占住到当前事务结束。要同时锁会话时，先拿这把锁。</summary>
    internal static Task LockAsync(NpgsqlConnection connection, CancellationToken cancellationToken) =>
        connection.ExecuteAsync("SELECT pg_advisory_xact_lock($1)", [DirectoryLockKey], cancellationToken);

    public async Task<ChatUser?> FindUserAsync(string userGuid, CancellationToken cancellationToken)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        return await connection.QuerySingleAsync(
            """
            SELECT u.user_guid, u.display_name, u.is_enabled, u.can_use, u.can_manage_members, u.can_manage_store_group,
                   u.is_admin, u.synced_at,
                   ARRAY(SELECT store_code FROM chat_user_store s WHERE s.user_guid = u.user_guid ORDER BY store_code),
                   ARRAY(SELECT store_code FROM chat_user_store s WHERE s.user_guid = u.user_guid AND s.is_primary ORDER BY store_code),
                   u.role_level, u.can_call
            FROM chat_user u
            WHERE u.user_guid = $1
            """,
            [userGuid],
            reader => new ChatUser(
                reader.GetString(0), reader.GetString(1), reader.GetBoolean(2), reader.GetBoolean(3), reader.GetBoolean(4),
                reader.GetBoolean(5), reader.GetBoolean(6), reader.GetFieldValue<DateTimeOffset>(7),
                reader.GetFieldValue<string[]>(8), reader.GetFieldValue<string[]>(9), reader.GetInt32(10), reader.GetBoolean(11)),
            cancellationToken);
    }

    /// <summary>
    /// 用主后台的整份目录覆盖本地的。名单明显不对时抛异常、什么都不改：
    /// 停用会把人移出所有群，而且重新启用后不会自动回来，不能被一次接口故障触发。
    /// </summary>
    public async Task ReplaceAllAsync(MainApiDirectory directory, DateTimeOffset now, CancellationToken cancellationToken)
    {
        var userGuids = directory.Users.Select(user => user.UserGuid).ToArray();
        var stores = directory.Stores.DistinctBy(store => store.StoreCode).ToList();
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
        await LockAsync(connection, cancellationToken);

        var counts = await connection.QuerySingleAsync(
            """
            SELECT count(*), count(*) FILTER (WHERE NOT user_guid = ANY ($1))
            FROM chat_user WHERE is_enabled
            """,
            [userGuids],
            reader => new { Enabled = reader.GetInt64(0), Missing = reader.GetInt64(1) },
            cancellationToken);
        if (userGuids.Length == 0 || (counts!.Missing > 10 && counts.Missing * 2 > counts.Enabled))
        {
            throw new InvalidOperationException(
                $"主后台返回的名单不对：现有 {counts!.Enabled} 人启用，新名单 {userGuids.Length} 人，要停用 {counts.Missing} 人。这次不采用。");
        }

        await connection.ExecuteAsync(
            """
            INSERT INTO chat_store (store_code, store_name, synced_at)
            SELECT code, name, $3 FROM unnest($1::text[], $2::text[]) AS t (code, name)
            ON CONFLICT (store_code) DO UPDATE SET store_name = excluded.store_name, synced_at = excluded.synced_at
            """,
            [stores.Select(store => store.StoreCode).ToArray(), stores.Select(store => store.StoreName).ToArray(), now],
            cancellationToken);
        await connection.ExecuteAsync("DELETE FROM chat_store WHERE synced_at <> $1", [now], cancellationToken);

        await UpsertUsersAsync(connection, directory.Users, now, cancellationToken);
        await connection.ExecuteAsync(
            """
            UPDATE chat_user
            SET is_enabled = false, can_use = false, can_manage_members = false, can_manage_store_group = false,
                is_admin = false, can_call = false, synced_at = $2
            WHERE NOT user_guid = ANY ($1)
            """,
            [userGuids, now],
            cancellationToken);

        await connection.ExecuteAsync(
            """
            INSERT INTO conversation (kind, name) VALUES ('announcement', $1)
            ON CONFLICT (kind) WHERE kind = 'announcement' AND dissolved_at IS NULL DO NOTHING
            """,
            [AnnouncementName],
            cancellationToken);
        await ApplyMembershipAsync(connection, null, now, cancellationToken);
        await transaction.CommitAsync(cancellationToken);
    }

    /// <summary><paramref name="user"/> 为空表示这个账号已停用或不存在。本地没有的停用账号不新增。</summary>
    public async Task ReplaceUserAsync(
        string userGuid, MainApiUser? user, DateTimeOffset now, CancellationToken cancellationToken)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
        await LockAsync(connection, cancellationToken);
        if (user != null)
        {
            await UpsertUsersAsync(connection, [user], now, cancellationToken);
        }
        else
        {
            await connection.ExecuteAsync(
                """
                UPDATE chat_user
                SET is_enabled = false, can_use = false, can_manage_members = false, can_manage_store_group = false,
                    is_admin = false, can_call = false, synced_at = $2
                WHERE user_guid = $1
                """,
                [userGuid, now],
                cancellationToken);
        }

        await ApplyMembershipAsync(connection, user?.UserGuid ?? userGuid, now, cancellationToken);
        await transaction.CommitAsync(cancellationToken);
    }

    private static async Task UpsertUsersAsync(
        NpgsqlConnection connection, IReadOnlyList<MainApiUser> users, DateTimeOffset now, CancellationToken cancellationToken)
    {
        bool[] Has(string code) => users.Select(user => user.Permissions.Contains(code)).ToArray();
        var userGuids = users.Select(user => user.UserGuid).ToArray();
        await connection.ExecuteAsync(
            """
            INSERT INTO chat_user (
                user_guid, display_name, is_enabled, can_use, can_manage_members, can_manage_store_group, is_admin, role_level, can_call,
                synced_at)
            SELECT guid, name, true, can_use, manage_members, manage_store_group, admin, level, can_call, $9
            FROM unnest($1::text[], $2::text[], $3::boolean[], $4::boolean[], $5::boolean[], $6::boolean[], $7::integer[], $8::boolean[])
                AS t (guid, name, can_use, manage_members, manage_store_group, admin, level, can_call)
            ON CONFLICT (user_guid) DO UPDATE SET
                display_name = excluded.display_name, is_enabled = true, can_use = excluded.can_use,
                can_manage_members = excluded.can_manage_members, can_manage_store_group = excluded.can_manage_store_group,
                is_admin = excluded.is_admin, role_level = excluded.role_level, can_call = excluded.can_call,
                synced_at = excluded.synced_at
            """,
            [
                userGuids, users.Select(user => user.DisplayName).ToArray(), Has(ChatPermissionCodes.Use),
                Has(ChatPermissionCodes.ManageMembers), Has(ChatPermissionCodes.ManageStoreGroup), Has(ChatPermissionCodes.Admin),
                users.Select(user => user.Level).ToArray(), Has(ChatPermissionCodes.Call), now,
            ],
            cancellationToken);

        var stores = users
            .SelectMany(user => user.Stores.DistinctBy(store => store.StoreCode).Select(store => (user.UserGuid, Store: store)))
            .ToList();
        await connection.ExecuteAsync("DELETE FROM chat_user_store WHERE user_guid = ANY ($1)", [userGuids], cancellationToken);
        await connection.ExecuteAsync(
            """
            INSERT INTO chat_user_store (user_guid, store_code, is_primary)
            SELECT * FROM unnest($1::text[], $2::text[], $3::boolean[])
            """,
            [
                stores.Select(row => row.UserGuid).ToArray(), stores.Select(row => row.Store.StoreCode).ToArray(),
                stores.Select(row => row.Store.IsPrimary).ToArray(),
            ],
            cancellationToken);
    }

    /// <param name="userGuid">只处理这一个人；为空时处理全部。</param>
    private static async Task ApplyMembershipAsync(
        NpgsqlConnection connection, string? userGuid, DateTimeOffset now, CancellationToken cancellationToken)
    {
        // 账号停用：移出所有群。私聊不动：对方还要看得到以前的内容，账号再启用时也能接着聊，停用期间由发消息那一步拦住。
        // 只是收回「使用群聊」：退出公告群，其他群的位置留着，恢复权限后接着用。
        await connection.ExecuteAsync(
            """
            UPDATE conversation_member m SET left_at = $2
            FROM chat_user u, conversation c
            WHERE u.user_guid = m.user_guid AND c.id = m.conversation_id AND m.left_at IS NULL
              AND ($1::text IS NULL OR m.user_guid = $1)
              AND c.kind <> 'direct'
              AND (NOT u.is_enabled OR (c.kind = 'announcement' AND NOT u.can_use))
            """,
            [userGuid, now],
            cancellationToken);
        // 进公告群从最新一条开始算已读，不然新员工一进来就有几百条未读。
        await connection.ExecuteAsync(
            """
            INSERT INTO conversation_member (conversation_id, user_guid, joined_via, last_read_seq, pinned, joined_at)
            SELECT c.id, u.user_guid, 'auto', c.last_seq, true, $2
            FROM chat_user u CROSS JOIN conversation c
            WHERE c.kind = 'announcement' AND c.dissolved_at IS NULL AND u.is_enabled AND u.can_use
              AND ($1::text IS NULL OR u.user_guid = $1)
            ON CONFLICT (conversation_id, user_guid) DO UPDATE
                SET left_at = NULL, last_read_seq = excluded.last_read_seq, joined_at = excluded.joined_at
                WHERE conversation_member.left_at IS NOT NULL
            """,
            [userGuid, now],
            cancellationToken);
    }
}

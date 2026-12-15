using BlazorApp.Chat.Database;
using BlazorApp.Chat.Directory;
using Npgsql;

namespace BlazorApp.Chat.Conversations;

internal static class ConversationKinds
{
    public const string Store = "store";
    public const string Group = "group";
    public const string Announcement = "announcement";
}

/// <summary>某个人对某个群能做什么。群类型、权限和分店的规则都集中在这里。</summary>
/// <param name="VisibleAfterSeq">打卡当天临时进群的人只看得到这个序号之后的消息；其他人是 0。</param>
internal sealed record ConversationAccess(
    ChatUser User, Guid Id, string Kind, string? StoreCode, bool MutedAll, long LastSeq, bool IsMember, long VisibleAfterSeq = 0)
{
    /// <summary>发群公告、禁言、撤回别人的消息。普通群和公告群只有总部能管。</summary>
    public bool CanManage => User.CanManageStoreGroupOf(StoreCode);

    /// <summary>全员禁言时管理的人照样能发。</summary>
    public bool CanSend => IsMember && (CanManage || (Kind != ConversationKinds.Announcement && !MutedAll));

    public bool CanAddMembers => Kind != ConversationKinds.Announcement && (User.IsAdmin || (IsMember && User.CanManageMembers));

    public bool CanLeave => IsMember && Kind == ConversationKinds.Group;

    public bool CanDissolve => User.IsAdmin && Kind != ConversationKinds.Announcement;

    /// <summary>
    /// 总部能移走任何人。店长不能移走总部的人；在自己店的门店群里可以移走其他所有人（调走的人已经不属于本店，也要移得掉），
    /// 在别的群里只能移走自己分店的人。
    /// </summary>
    public bool CanRemove(string targetGuid, bool targetIsAdmin, IEnumerable<string> targetStoreCodes) =>
        CanAddMembers && targetGuid != User.UserGuid
        && (User.IsAdmin
            || (!targetIsAdmin
                && ((StoreCode != null && User.PrimaryStoreCodes.Contains(StoreCode))
                    || targetStoreCodes.Any(User.PrimaryStoreCodes.Contains))));

    /// <summary>群不存在、已解散，或者不是成员（总部除外）时一律报「不存在」。</summary>
    /// <param name="lockRow">要改这个群时占住会话行：同一个群的序号、成员和禁言状态依次处理。</param>
    public static async Task<ConversationAccess> LoadAsync(
        NpgsqlConnection connection, Guid conversationId, ChatUser user, bool lockRow, CancellationToken cancellationToken)
    {
        var access = await connection.QuerySingleAsync(
            $"""
            SELECT c.kind, c.store_code, c.muted_all, c.last_seq,
                   EXISTS (SELECT 1 FROM conversation_member m
                           WHERE m.conversation_id = c.id AND m.user_guid = $2 AND m.left_at IS NULL),
                   coalesce((SELECT m.visible_after_seq FROM conversation_member m
                             WHERE m.conversation_id = c.id AND m.user_guid = $2 AND m.left_at IS NULL), 0)
            FROM conversation c
            WHERE c.id = $1 AND c.dissolved_at IS NULL
            {(lockRow ? "FOR NO KEY UPDATE OF c" : "")}
            """,
            [conversationId, user.UserGuid],
            reader => new ConversationAccess(
                user, conversationId, reader.GetString(0), reader.GetNullableString(1), reader.GetBoolean(2),
                reader.GetInt64(3), reader.GetBoolean(4), reader.GetInt64(5)),
            cancellationToken);
        return access != null && (access.IsMember || user.IsAdmin) ? access : throw ChatException.ConversationNotFound();
    }

    /// <summary>
    /// 总部看自己不在的群里的消息，留一条记录。翻页、看图会连着来很多请求，同一个人同一个群 10 分钟只记一条。
    /// </summary>
    public Task RecordAdminViewAsync(NpgsqlConnection connection, DateTimeOffset now, CancellationToken cancellationToken) =>
        IsMember
            ? Task.CompletedTask
            : connection.ExecuteAsync(
                """
                INSERT INTO audit_log (occurred_at, actor_guid, action, conversation_id)
                SELECT $1, $2, $3, $4
                WHERE NOT EXISTS (SELECT 1 FROM audit_log
                                  WHERE conversation_id = $4 AND actor_guid = $2 AND action = $3 AND occurred_at > $5)
                """,
                [now, User.UserGuid, AuditLog.AdminViewed, Id, now - TimeSpan.FromMinutes(10)],
                cancellationToken);

    public void RequireCanSend()
    {
        RequireMember();
        if (!CanSend)
        {
            throw new ChatException(
                StatusCodes.Status403Forbidden,
                ChatErrorCodes.SendNotAllowed,
                Kind == ConversationKinds.Announcement ? "公司公告群只有总部能发" : "现在是全员禁言");
        }
    }

    public void RequireMember()
    {
        if (!IsMember)
        {
            throw ChatException.ConversationNotFound();
        }
    }

    /// <summary>现在还在群里、账号可用的人，实时事件只发给他们。</summary>
    public static Task<List<string>> GetActiveMembersAsync(
        NpgsqlConnection connection, Guid conversationId, CancellationToken cancellationToken) =>
        connection.QueryAsync(
            """
            SELECT m.user_guid FROM conversation_member m JOIN chat_user u ON u.user_guid = m.user_guid
            WHERE m.conversation_id = $1 AND m.left_at IS NULL AND u.is_enabled AND u.can_use
            """,
            [conversationId],
            reader => reader.GetString(0),
            cancellationToken);
}

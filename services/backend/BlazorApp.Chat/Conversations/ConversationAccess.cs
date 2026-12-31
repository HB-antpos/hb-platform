using BlazorApp.Chat.Database;
using BlazorApp.Chat.Directory;
using Npgsql;

namespace BlazorApp.Chat.Conversations;

internal static class ConversationKinds
{
    public const string Store = "store";
    public const string Group = "group";
    public const string Announcement = "announcement";

    /// <summary>两个人之间的私聊。</summary>
    public const string Direct = "direct";
}

/// <summary>这个人在这个群里被禁言的情况。到没到期要拿当前时间比，见 <see cref="ConversationAccess.IsMuted"/>。</summary>
/// <param name="Until">禁到什么时候；空 = 直到有人解除。</param>
/// <param name="Intercom">对讲也不能说。</param>
internal sealed record MemberMuteState(DateTimeOffset? Until, bool Intercom)
{
    public bool IsActive(DateTimeOffset now) => Until == null || Until > now;
}

/// <summary>某个人对某个群能做什么。群类型、权限和分店的规则都集中在这里。</summary>
/// <param name="VisibleAfterSeq">打卡当天临时进群的人只看得到这个序号之后的消息；其他人是 0。</param>
/// <param name="Mute">这个人自己被按人禁言的记录，可能已经过期；没被禁过是空。</param>
/// <param name="Direct">只有私聊才有：对方是谁、现在能不能发。</param>
internal sealed record ConversationAccess(
    ChatUser User, Guid Id, string Kind, string? StoreCode, bool MutedAll, long LastSeq, bool IsMember, long VisibleAfterSeq = 0,
    MemberMuteState? Mute = null, DirectState? Direct = null)
{
    /// <summary>
    /// 发群公告、禁言、撤回别人的消息。普通群和公告群只有总部能管。
    /// 私聊谁都不能管，总部也不行，不然其中一方能删掉对方说过的话。
    /// </summary>
    public bool CanManage => Direct == null && User.CanManageStoreGroupOf(StoreCode);

    /// <summary>自己现在是不是被按人禁言。到点自动恢复：只比时间，不用谁去清。</summary>
    public bool IsMuted(DateTimeOffset now) => Mute?.IsActive(now) == true;

    /// <summary>按人禁言最优先：被禁言的店长在全员禁言时也发不了。没被禁言时，全员禁言拦不住管理的人。</summary>
    public bool CanSend(DateTimeOffset now) =>
        IsMember && !IsMuted(now)
        && (Direct != null ? Direct.Block == null : CanManage || (Kind != ConversationKinds.Announcement && !MutedAll));

    /// <summary>置顶和取消置顶：能管这个群的人。被禁言期间不行，不然可以把话挂到顶上。</summary>
    public bool CanPin(DateTimeOffset now) => CanManage && !IsMuted(now);

    /// <summary>换群图标：能管这个群的人。公司公告的图标是固定的。</summary>
    public bool CanSetIcon => CanManage && Kind is ConversationKinds.Store or ConversationKinds.Group;

    /// <summary>
    /// 能不能禁言这个人：能管这个群，并且自己的角色等级比对方高（同级也不行，和主后台改账号的规则一致）。
    /// 店长不能禁言总部的人，不管等级数字怎么配。公告群只有总部能发，不做按人禁言。
    /// </summary>
    public bool CanMute(string targetGuid, bool targetIsAdmin, int targetRoleLevel) =>
        Kind != ConversationKinds.Announcement && CanManage && targetGuid != User.UserGuid
        && User.RoleLevel > targetRoleLevel && (User.IsAdmin || !targetIsAdmin);

    /// <summary>解除禁言、改时长：先得能禁言他；总部禁的只有总部能动。</summary>
    public bool CanLiftMute(string targetGuid, bool targetIsAdmin, int targetRoleLevel, bool mutedByAdmin) =>
        CanMute(targetGuid, targetIsAdmin, targetRoleLevel) && (User.IsAdmin || !mutedByAdmin);

    public bool CanAddMembers =>
        Kind is ConversationKinds.Store or ConversationKinds.Group && (User.IsAdmin || (IsMember && User.CanManageMembers));

    public bool CanLeave => IsMember && Kind == ConversationKinds.Group;

    public bool CanDissolve => User.IsAdmin && Kind is ConversationKinds.Store or ConversationKinds.Group;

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

    /// <summary>
    /// 群不存在、已解散，或者不是成员（总部除外）时一律报「不存在」。
    /// 私聊只有那两个人能进，总部也一样报「不存在」：App 里对员工写明了总部平时看不到。没开放私聊时谁都进不去。
    /// </summary>
    /// <param name="lockRow">要改这个群时占住会话行：同一个群的序号、成员和禁言状态依次处理。</param>
    public static async Task<ConversationAccess> LoadAsync(
        NpgsqlConnection connection, Guid conversationId, ChatUser user, bool lockRow, CancellationToken cancellationToken)
    {
        var access = await connection.QuerySingleAsync(
            $"""
            SELECT c.kind, c.store_code, c.muted_all, c.last_seq, m.user_guid IS NOT NULL, coalesce(m.visible_after_seq, 0),
                   m.muted_at IS NOT NULL, m.muted_until, coalesce(m.muted_intercom, false),
                   peer.user_guid, peer.is_enabled,
                   peer.can_use AND ($3::text[] IS NULL OR EXISTS (
                       SELECT 1 FROM chat_user_store s WHERE s.user_guid = peer.user_guid AND s.store_code = ANY ($3))),
                   peer.is_admin OR peer.can_manage_members, m.refused_at IS NOT NULL, theirs.refused_at IS NOT NULL
            FROM conversation c
            LEFT JOIN conversation_member m ON m.conversation_id = c.id AND m.user_guid = $2 AND m.left_at IS NULL
            -- 只有私聊才有「对方」。
            LEFT JOIN chat_user peer ON peer.user_guid = CASE c.direct_user_a WHEN $2 THEN c.direct_user_b ELSE c.direct_user_a END
            LEFT JOIN conversation_member theirs ON theirs.conversation_id = c.id AND theirs.user_guid = peer.user_guid
            WHERE c.id = $1 AND c.dissolved_at IS NULL
            {(lockRow ? "FOR NO KEY UPDATE OF c" : "")}
            """,
            [conversationId, user.UserGuid, user.DirectScope?.StoreCodes?.ToArray()],
            reader => new ConversationAccess(
                user, conversationId, reader.GetString(0), reader.GetNullableString(1), reader.GetBoolean(2),
                reader.GetInt64(3), reader.GetBoolean(4), reader.GetInt64(5),
                reader.GetBoolean(6) ? new MemberMuteState(reader.GetNullable<DateTimeOffset>(7), reader.GetBoolean(8)) : null,
                reader.GetString(0) != ConversationKinds.Direct
                    ? null
                    // 「不接收」挡不了店长和总部：关了以后对方升了店长，也马上不再算数。
                    : new DirectState(
                        reader.GetString(9), reader.GetBoolean(10), reader.GetBoolean(11), reader.GetBoolean(12),
                        RefusedByMe: reader.GetBoolean(13) && !reader.GetBoolean(12),
                        RefusedByPeer: reader.GetBoolean(14) && !user.IsManager)),
            cancellationToken);
        var visible = access is { Direct: not null }
            ? access.IsMember && user.DirectScope != null
            : access != null && (access.IsMember || user.IsAdmin);
        return visible ? access! : throw ChatException.ConversationNotFound();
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

    public void RequireCanSend(DateTimeOffset now)
    {
        RequireMember();
        if (!CanSend(now))
        {
            // 错误码不分是哪一种禁言：旧版 App 只认这一个，新版 App 收到后重取群资料就知道原因。
            throw new ChatException(
                StatusCodes.Status403Forbidden,
                ChatErrorCodes.SendNotAllowed,
                Direct?.Block is { } block ? DirectState.Describe(block)
                : IsMuted(now) ? "你已被禁言"
                : Kind == ConversationKinds.Announcement ? "公司公告群只有总部能发" : "现在是全员禁言");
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

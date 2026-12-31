using System.Text.Json;
using BlazorApp.Chat.Database;
using BlazorApp.Chat.Messages;
using Npgsql;

namespace BlazorApp.Chat;

/// <summary>管理操作记录，和操作本身写在同一个事务里。不写消息内容。</summary>
internal static class AuditLog
{
    public const string ConversationCreated = "conversation_created";
    public const string ConversationDissolved = "conversation_dissolved";
    public const string MemberAdded = "member_added";
    public const string MemberRemoved = "member_removed";
    public const string MessageRecalled = "message_recalled";
    public const string ConversationRenamed = "conversation_renamed";
    public const string IconChanged = "icon_changed";
    public const string NoticeUpdated = "notice_updated";
    public const string MutedAllChanged = "muted_all_changed";
    public const string MemberMuted = "member_muted";
    public const string MemberUnmuted = "member_unmuted";
    public const string MessagePinned = "message_pinned";
    public const string MessageUnpinned = "message_unpinned";

    /// <summary>总部查看了自己不在的群里的消息。</summary>
    public const string AdminViewed = "admin_viewed";

    /// <summary>有人在服务器上调取了两个人的私聊。</summary>
    public const string DirectExported = "direct_exported";

    public static Task WriteAsync(
        NpgsqlConnection connection,
        string actorGuid,
        string action,
        Guid conversationId,
        IReadOnlyList<string?> targetGuids,
        object? detail,
        DateTimeOffset now,
        CancellationToken cancellationToken) =>
        connection.ExecuteAsync(
            """
            INSERT INTO audit_log (occurred_at, actor_guid, action, conversation_id, target_guid, detail)
            SELECT $1, $2, $3, $4, target, $6::jsonb FROM unnest($5::text[]) AS target
            """,
            [now, actorGuid, action, conversationId, targetGuids.ToArray(), detail == null ? null : JsonSerializer.Serialize(detail, MessageStore.Json)],
            cancellationToken);
}

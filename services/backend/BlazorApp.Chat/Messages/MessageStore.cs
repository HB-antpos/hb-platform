using System.Text.Json;
using BlazorApp.Chat.Database;
using BlazorApp.Chat.Directory;
using Npgsql;

namespace BlazorApp.Chat.Messages;

/// <summary>消息表的读和写。只负责 SQL，权限由调用方判断。</summary>
internal static class MessageStore
{
    public static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    /// <summary>
    /// 这个人在这个群里有几条未读。查询里会话要叫 c、成员要叫 m。
    /// 打卡卡片也占序号（App 靠序号连不连得上判断有没有漏消息），但一天几十张，不能算未读，所以扣掉。
    /// </summary>
    public const string UnreadCount =
        """
        (c.last_seq - m.last_read_seq - (
            SELECT count(*) FROM message punch
            WHERE punch.conversation_id = c.id AND punch.seq > m.last_read_seq AND punch.kind = 'punch'))
        """;

    /// <param name="where">只能写死在代码里，值用 $2 起的参数传；$1 是看的人。</param>
    public static async Task<List<MessageDto>> QueryAsync(
        NpgsqlConnection connection, string viewerGuid, string where, object?[] args, CancellationToken cancellationToken) =>
        await connection.QueryAsync(
            $"""
            SELECT msg.id, msg.conversation_id, msg.seq, msg.kind, msg.sender_guid, sender.display_name,
                   msg.client_message_id, msg.body, msg.payload::text, msg.created_at,
                   msg.recalled_at, msg.recalled_by, recaller.display_name,
                   reply.seq, reply.kind, reply.sender_guid, reply_sender.display_name,
                   left(coalesce(reply.body, reply.payload ->> 'name'), 100), reply.recalled_at IS NOT NULL,
                   (SELECT json_agg(json_build_object('userGuid', person.user_guid, 'displayName', person.display_name)
                                    ORDER BY person.display_name)
                    FROM message_mention mention JOIN chat_user person ON person.user_guid = mention.user_guid
                    WHERE mention.conversation_id = msg.conversation_id AND mention.seq = msg.seq)::text,
                   -- 后来才进群的人不算已读了以前的消息。
                   CASE WHEN msg.sender_guid = $1 THEN (
                       SELECT count(*) FROM conversation_member reader
                       WHERE reader.conversation_id = msg.conversation_id AND reader.left_at IS NULL
                         AND reader.user_guid <> msg.sender_guid AND reader.last_read_seq >= msg.seq
                         AND reader.joined_at <= msg.created_at) END
            FROM message msg
            LEFT JOIN chat_user sender ON sender.user_guid = msg.sender_guid
            LEFT JOIN chat_user recaller ON recaller.user_guid = msg.recalled_by
            LEFT JOIN conversation_member viewer ON viewer.conversation_id = msg.conversation_id AND viewer.user_guid = $1
                                                AND viewer.left_at IS NULL
            -- 看的人看不到的那条（私聊里自己删掉的、打卡临时进群之前的），引用里也不带出原文。
            LEFT JOIN message reply ON reply.conversation_id = msg.conversation_id AND reply.seq = msg.reply_to_seq
                                   AND reply.seq > coalesce(viewer.visible_after_seq, 0)
            LEFT JOIN chat_user reply_sender ON reply_sender.user_guid = reply.sender_guid
            {where}
            """,
            [viewerGuid, .. args],
            Map,
            cancellationToken);

    public static async Task<MessageDto> GetAsync(
        NpgsqlConnection connection, string viewerGuid, Guid conversationId, long seq, CancellationToken cancellationToken) =>
        (await QueryAsync(
            connection, viewerGuid, "WHERE msg.conversation_id = $2 AND msg.seq = $3", [conversationId, seq], cancellationToken))
        .Single();

    /// <summary>写一条系统消息（谁把谁拉进了群、谁改了群名）。调用方必须已经占住会话行。</summary>
    /// <param name="name">改群名时的新名字。</param>
    /// <param name="targetSeq">置顶时被置顶那条消息的序号，App 点这行提示可以跳过去。其他事件不带这一项。</param>
    public static Task<MessageDto> AppendSystemAsync(
        NpgsqlConnection connection,
        Guid conversationId,
        string eventName,
        ChatUser actor,
        IReadOnlyList<PersonDto> targets,
        DateTimeOffset now,
        CancellationToken cancellationToken,
        string? name = null,
        long? targetSeq = null) =>
        // 名字存当时的：以后改名或停用，记录仍然看得懂。
        AppendSystemAsync(
            connection, conversationId, eventName, new PersonDto(actor.UserGuid, actor.DisplayName), targets, now, cancellationToken,
            name, targetSeq);

    /// <summary>同上。操作的人只有编号和名字：排班是在主后台改的，改的人不一定能用群聊。</summary>
    /// <param name="weekStart">排班提示说的是哪一周（周一）。其他事件不带这一项。</param>
    /// <param name="card">排班卡片上要显示的内容。旧版 App 不认识这一项，照旧显示成一行灰字。其他事件不带。</param>
    public static async Task<MessageDto> AppendSystemAsync(
        NpgsqlConnection connection,
        Guid conversationId,
        string eventName,
        PersonDto actor,
        IReadOnlyList<PersonDto> targets,
        DateTimeOffset now,
        CancellationToken cancellationToken,
        string? name = null,
        long? targetSeq = null,
        DateOnly? weekStart = null,
        object? card = null)
    {
        // 每种事件自己多带的那一项，没有就不写，原有事件的内容形状不变。
        var content = JsonSerializer.SerializeToNode(new { @event = eventName, actor, targets, name }, Json)!.AsObject();
        if (targetSeq is { } pinned)
        {
            content["seq"] = pinned;
        }

        if (weekStart is { } week)
        {
            content["weekStart"] = week.ToString("yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture);
        }

        if (card != null)
        {
            content["card"] = JsonSerializer.SerializeToNode(card, Json);
        }

        var payload = content.ToJsonString();
        var seq = await NextSeqAsync(connection, conversationId, cancellationToken);
        await connection.ExecuteAsync(
            "INSERT INTO message (conversation_id, seq, kind, payload, created_at) VALUES ($1, $2, 'system', $3::jsonb, $4)",
            [conversationId, seq, payload, now],
            cancellationToken);
        // 操作的人自己不算未读；他前面本来就有没读的，就不动，免得把那些也标成已读。打卡卡片不算没读的。
        await connection.ExecuteAsync(
            """
            UPDATE conversation_member m SET last_read_seq = $3
            WHERE m.conversation_id = $1 AND m.user_guid = $2 AND NOT EXISTS (
                SELECT 1 FROM message earlier
                WHERE earlier.conversation_id = $1 AND earlier.seq > m.last_read_seq AND earlier.seq < $3 AND earlier.kind <> 'punch')
            """,
            [conversationId, actor.UserGuid, seq],
            cancellationToken);
        return await GetAsync(connection, actor.UserGuid, conversationId, seq, cancellationToken);
    }

    /// <summary>取下一个序号。和写消息在同一个事务里：事务回滚时序号一起退回，所以不会有空号。</summary>
    public static async Task<long> NextSeqAsync(
        NpgsqlConnection connection, Guid conversationId, CancellationToken cancellationToken) =>
        (await connection.QueryAsync(
            "UPDATE conversation SET last_seq = last_seq + 1 WHERE id = $1 RETURNING last_seq",
            [conversationId],
            reader => reader.GetInt64(0),
            cancellationToken))
        .Single();

    private static MessageDto Map(NpgsqlDataReader reader) => new(
        reader.GetGuid(0),
        reader.GetGuid(1),
        reader.GetInt64(2),
        reader.GetString(3),
        Person(reader, 4),
        reader.GetNullableString(6),
        reader.GetNullableString(7),
        reader.GetNullableString(8) is { } payload ? JsonSerializer.Deserialize<JsonElement>(payload) : null,
        reader.IsDBNull(13)
            ? null
            : new ReplyDto(reader.GetInt64(13), reader.GetString(14), Person(reader, 15), reader.GetNullableString(17), reader.GetBoolean(18)),
        reader.GetNullableString(19) is { } mentions ? JsonSerializer.Deserialize<PersonDto[]>(mentions, Json)! : [],
        reader.GetFieldValue<DateTimeOffset>(9),
        reader.GetNullable<DateTimeOffset>(10),
        Person(reader, 11),
        reader.GetNullable<long>(20));

    private static PersonDto? Person(NpgsqlDataReader reader, int ordinal) =>
        reader.IsDBNull(ordinal) ? null : new PersonDto(reader.GetString(ordinal), reader.GetString(ordinal + 1));
}

using System.Globalization;
using System.Text.Json;
using BlazorApp.Chat.Attachments;
using BlazorApp.Chat.Conversations;
using BlazorApp.Chat.Database;
using BlazorApp.Chat.Messages;
using Microsoft.Extensions.Options;
using Npgsql;

namespace BlazorApp.Chat.Maintenance;

/// <summary>
/// 调取两个人的私聊，只能在群聊机器上用命令执行，App 和接口里都没有入口。用法见运维手册「私聊」一节。
/// App 里对员工写明了「每次都会留记录」，所以先写记录并提交，再读内容：导到一半失败，记录也在。
/// 一方删除聊天只影响他自己看到的，这里照样取得到；撤回的、过期清掉的库里没有，取不到。
/// </summary>
public sealed class DirectExport(NpgsqlDataSource dataSource, IChatObjectStore? store, TimeProvider timeProvider)
{
    public const string Switch = "--direct-export";

    private const string Usage =
        """
        用法：--direct-export --user-a=<账号编号或姓名> --user-b=<账号编号或姓名> --from=2026-12-01 --to=2026-12-16
                             --reason=<原因> --approved-by=<谁批准的> --operator=<谁操作的>
        日期按悉尼时间，两头都包含。内容写到标准输出，其余提示写到标准错误。
        """;

    private static readonly string[] Names = ["user-a", "user-b", "from", "to", "reason", "approved-by", "operator"];

    /// <returns>0 导出了；1 出错；2 参数不对，这时没有留记录，也没有读任何内容。</returns>
    public async Task<int> RunAsync(string[] args, TextWriter output, TextWriter errors, CancellationToken cancellationToken)
    {
        if (ReadArguments(args) is not { } values
            || !TryReadDate(values["from"], out var from) || !TryReadDate(values["to"], out var to) || from > to)
        {
            await errors.WriteLineAsync(Usage);
            return 2;
        }

        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        var first = await FindPersonAsync(connection, values["user-a"], errors, cancellationToken);
        var second = await FindPersonAsync(connection, values["user-b"], errors, cancellationToken);
        if (first == null || second == null)
        {
            return 2;
        }

        var conversations = await connection.QueryAsync(
            """
            SELECT id FROM conversation
            WHERE kind = 'direct' AND ((direct_user_a = $1 AND direct_user_b = $2) OR (direct_user_a = $2 AND direct_user_b = $1))
            """,
            [first.UserGuid, second.UserGuid], reader => reader.GetGuid(0), cancellationToken);
        if (conversations.Count == 0)
        {
            await errors.WriteLineAsync($"{first.Label} 和 {second.Label} 没有私聊。没有留记录。");
            return 2;
        }

        // 操作的人是在服务器上敲命令的，不一定有群聊账号，所以写他报的名字；前面加 server: 和账号编号区分开。
        var now = timeProvider.GetUtcNow();
        await AuditLog.WriteAsync(
            connection, $"server:{values["operator"]}", AuditLog.DirectExported, conversations[0], [first.UserGuid, second.UserGuid],
            new { reason = values["reason"], approvedBy = values["approved-by"], from = values["from"], to = values["to"] },
            now, cancellationToken);

        await output.WriteLineAsync($"私聊记录：{first.Label} 和 {second.Label}");
        await output.WriteLineAsync($"范围：{values["from"]} 到 {values["to"]}（悉尼时间，两头都包含）");
        await output.WriteLineAsync($"原因：{values["reason"]}　批准：{values["approved-by"]}　操作：{values["operator"]}");
        await output.WriteLineAsync("撤回的消息、超过 12 个月的文字、超过 90 天的图片、语音和文件已经不在库里，这里取不到。");
        await output.WriteLineAsync();

        var count = await WriteMessagesAsync(connection, conversations[0], from, to, output, cancellationToken);
        await errors.WriteLineAsync($"已留记录，导出 {count} 条。");
        return 0;
    }

    private async Task<int> WriteMessagesAsync(
        NpgsqlConnection connection, Guid conversationId, DateOnly from, DateOnly to, TextWriter output, CancellationToken cancellationToken)
    {
        // 时区换算交给数据库：它自带时区表，不靠镜像里装没装。
        var rows = await connection.QueryAsync(
            """
            SELECT to_char(msg.created_at AT TIME ZONE 'Australia/Sydney', 'YYYY-MM-DD HH24:MI:SS'), sender.display_name, msg.kind,
                   msg.body, msg.payload::text, msg.reply_to_seq, msg.seq,
                   to_char(msg.recalled_at AT TIME ZONE 'Australia/Sydney', 'YYYY-MM-DD HH24:MI:SS'),
                   file.object_key, file.file_deleted_at IS NOT NULL, file.file_name
            FROM message msg
            LEFT JOIN chat_user sender ON sender.user_guid = msg.sender_guid
            LEFT JOIN attachment file ON file.conversation_id = msg.conversation_id AND file.message_seq = msg.seq
            WHERE msg.conversation_id = $1
              AND msg.created_at >= $2::date::timestamp AT TIME ZONE 'Australia/Sydney'
              AND msg.created_at < ($3::date + 1)::timestamp AT TIME ZONE 'Australia/Sydney'
            ORDER BY msg.seq
            """,
            [conversationId, from, to],
            reader => new
            {
                At = reader.GetString(0),
                Sender = reader.GetNullableString(1) ?? "",
                Kind = reader.GetString(2),
                Body = reader.GetNullableString(3),
                Payload = reader.GetNullableString(4),
                ReplyTo = reader.GetNullable<long>(5),
                Seq = reader.GetInt64(6),
                RecalledAt = reader.GetNullableString(7),
                ObjectKey = reader.GetNullableString(8),
                FileDeleted = reader.GetBoolean(9),
                FileName = reader.GetNullableString(10),
            },
            cancellationToken);
        foreach (var row in rows)
        {
            var content = row.RecalledAt != null
                ? $"[{row.RecalledAt} 撤回，内容已清掉]"
                : row.Kind switch
                {
                    MessageKinds.Text => row.Body ?? "",
                    MessageKinds.Image => $"[图片] {DescribeFile(row.ObjectKey, row.FileDeleted)}",
                    MessageKinds.Voice => $"[语音] {DescribeFile(row.ObjectKey, row.FileDeleted)}",
                    MessageKinds.File => $"[文件] {row.FileName} {DescribeFile(row.ObjectKey, row.FileDeleted)}",
                    _ => $"[{row.Kind}] {row.Payload}",
                };
            var reply = row.ReplyTo == null ? "" : $"（回复第 {row.ReplyTo} 条）";
            // 多行的消息后面几行缩进，看得出是同一条，也冒充不了另一条记录的开头。
            await output.WriteLineAsync(
                $"{row.Seq}. [{row.At}] {row.Sender}{reply}：{content.ReplaceLineEndings($"{Environment.NewLine}        ")}");
        }

        return rows.Count;
    }

    private string DescribeFile(string? objectKey, bool deleted) =>
        deleted || objectKey == null
            ? "文件已过期删除"
            : store is { IsConfigured: true }
                ? $"{store.CreateDownloadUrl(objectKey, AttachmentService.DownloadValidFor)}（地址一小时内有效）"
                : $"对象存储没配置，文件：{objectKey}";

    /// <summary>按账号编号找；不是编号就按姓名找。同名的不猜，列出来让人挑。</summary>
    private static async Task<Person?> FindPersonAsync(
        NpgsqlConnection connection, string text, TextWriter errors, CancellationToken cancellationToken)
    {
        var people = await connection.QueryAsync(
            """
            SELECT u.user_guid, u.display_name, u.is_enabled,
                   ARRAY(SELECT coalesce(st.store_name, s.store_code) FROM chat_user_store s
                         LEFT JOIN chat_store st ON st.store_code = s.store_code WHERE s.user_guid = u.user_guid ORDER BY 1)
            FROM chat_user u WHERE u.user_guid = $1 OR lower(u.display_name) = lower($1)
            ORDER BY (u.user_guid = $1) DESC, u.user_guid
            """,
            [text],
            reader => new Person(
                reader.GetString(0), reader.GetString(1), reader.GetBoolean(2), reader.GetFieldValue<string[]>(3)),
            cancellationToken);
        if (people.Count == 1 || (people.Count > 1 && people[0].UserGuid == text))
        {
            return people[0];
        }

        await errors.WriteLineAsync(people.Count == 0 ? $"找不到「{text}」。" : $"有 {people.Count} 个人叫「{text}」，请改用账号编号：");
        foreach (var person in people)
        {
            await errors.WriteLineAsync($"  {person.UserGuid}  {person.Label}{(person.IsEnabled ? "" : "，已停用")}");
        }

        return null;
    }

    private static Dictionary<string, string>? ReadArguments(string[] args)
    {
        var values = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var name in Names)
        {
            var prefix = $"--{name}=";
            var value = args.FirstOrDefault(arg => arg.StartsWith(prefix, StringComparison.Ordinal))?[prefix.Length..].Trim();
            if (string.IsNullOrEmpty(value))
            {
                return null;
            }

            values[name] = value;
        }

        return values;
    }

    private static bool TryReadDate(string text, out DateOnly date) =>
        DateOnly.TryParseExact(text, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out date);

    private sealed record Person(string UserGuid, string DisplayName, bool IsEnabled, string[] StoreNames)
    {
        public string Label => StoreNames.Length == 0 ? DisplayName : $"{DisplayName}（{string.Join("、", StoreNames)}）";
    }
}

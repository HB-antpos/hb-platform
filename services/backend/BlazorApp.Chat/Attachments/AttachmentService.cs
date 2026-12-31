using System.Text.Json;
using System.Text.Json.Serialization;
using BlazorApp.Chat.Conversations;
using BlazorApp.Chat.Database;
using BlazorApp.Chat.Directory;
using BlazorApp.Chat.Messages;
using Npgsql;

namespace BlazorApp.Chat.Attachments;

/// <param name="Kind">image、voice 或 file。</param>
/// <param name="DurationMs">只有语音要传。</param>
/// <param name="Name">原来的文件名，只有文件要传。</param>
public sealed record PresignRequest(
    Guid ConversationId, string? Kind, string? ContentType, long SizeBytes, int? Width, int? Height, int? DurationMs,
    string? Name = null);

/// <param name="ContentType">上传时 Content-Type 必须和它一模一样。</param>
public sealed record PresignResult(Guid AttachmentId, string UploadUrl, string ContentType, DateTimeOffset ExpiresAt);

public sealed record AttachmentUrl(string Url, DateTimeOffset ExpiresAt);

/// <summary>图片、语音和文件：要上传地址 → App 直接传到对象存储 → 发消息时带上附件编号。</summary>
public sealed class AttachmentService(
    NpgsqlDataSource dataSource, IChatObjectStore store, TimeProvider timeProvider, ILogger<AttachmentService> logger)
{
    public const string ImageContentType = "image/jpeg";
    public const string VoiceContentType = "audio/mp4";

    /// <summary>
    /// 文件不管什么格式都按这一种存：不信 App 报的格式，桶里的网页之类也就不会被浏览器直接打开。
    /// App 下载后按文件名的扩展名认格式。
    /// </summary>
    public const string FileContentType = "application/octet-stream";

    public const long MaxImageBytes = 5 * 1024 * 1024;

    /// <summary>App 上传时要把整个文件读进内存，再大旧手机吃不消。App 从 GET /me 拿这个数，不在自己那边再写一份。</summary>
    public const long MaxFileBytes = 20 * 1024 * 1024;

    /// <summary>手机系统的文件名最长就是 255。</summary>
    public const int MaxFileNameLength = 255;

    /// <summary>1 分钟 AAC 约 250 KB，按最高码率也不到 1 MB。</summary>
    public const long MaxVoiceBytes = 2 * 1024 * 1024;

    /// <summary>上限 60 秒，多留 1 秒给录音结束时的误差。</summary>
    public const int MaxVoiceMs = 61_000;

    public static readonly TimeSpan UploadValidFor = TimeSpan.FromMinutes(15);
    public static readonly TimeSpan DownloadValidFor = TimeSpan.FromHours(1);

    /// <summary>要了上传地址以后，超过这么久还没发出去就不能再用，App 重新上传。比清理没发出去的文件（1 天）早得多，两边不会撞上。</summary>
    public static readonly TimeSpan SendWithin = TimeSpan.FromHours(2);

    /// <summary>能发多大的文件；没配置对象存储时是 0，App 里就没有「文件」。</summary>
    public long FileLimit => store.IsConfigured ? MaxFileBytes : 0;

    public async Task<PresignResult> PresignAsync(ChatUser user, PresignRequest request, CancellationToken cancellationToken)
    {
        Validate(request);
        RequireStore();
        var now = timeProvider.GetUtcNow();
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        var access = await ConversationAccess.LoadAsync(connection, request.ConversationId, user, lockRow: false, cancellationToken);
        access.RequireCanSend(now);

        var id = Guid.NewGuid();
        var isImage = request.Kind == MessageKinds.Image;
        var isFile = request.Kind == MessageKinds.File;
        var objectKey = $"chat/{request.ConversationId:N}/{id:N}.{(isImage ? "jpg" : isFile ? "bin" : "m4a")}";
        await connection.ExecuteAsync(
            """
            INSERT INTO attachment (id, conversation_id, uploaded_by, kind, object_key, content_type, size_bytes, width, height, duration_ms, created_at, file_name)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8::integer, $9::integer, $10::integer, $11, $12::text)
            """,
            [
                id, request.ConversationId, user.UserGuid, request.Kind, objectKey, request.ContentType, request.SizeBytes,
                isImage ? request.Width : null, isImage ? request.Height : null,
                request.Kind == MessageKinds.Voice ? request.DurationMs : null, now, isFile ? request.Name!.Trim() : null,
            ],
            cancellationToken);
        return new PresignResult(
            id, store.CreateUploadUrl(objectKey, request.ContentType!, UploadValidFor), request.ContentType!, now + UploadValidFor);
    }

    /// <summary>看图、听语音、打开文件用的地址，只给群里的人。总部看自己不在的群时留记录。</summary>
    public async Task<AttachmentUrl> GetUrlAsync(ChatUser user, Guid attachmentId, CancellationToken cancellationToken)
    {
        RequireStore();
        var now = timeProvider.GetUtcNow();
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        var row = await FindAsync(connection, attachmentId, cancellationToken);
        // 还没发出去的，只有上传的人自己看得到。
        if (row == null || (row.MessageSeq == null && row.UploadedBy != user.UserGuid))
        {
            throw NotFound();
        }

        var access = await ConversationAccess.LoadAsync(connection, row.ConversationId, user, lockRow: false, cancellationToken);
        // 打卡临时进群的人看不到进群之前的消息，那些消息里的图片、语音和文件也一样。
        if (row.MessageSeq is { } seq && seq <= access.VisibleAfterSeq)
        {
            throw NotFound();
        }

        if (row.IsGone)
        {
            throw new ChatException(StatusCodes.Status410Gone, ChatErrorCodes.AttachmentGone, "文件已撤回或已过期");
        }

        await access.RecordAdminViewAsync(connection, now, cancellationToken);
        return new AttachmentUrl(store.CreateDownloadUrl(row.ObjectKey, DownloadValidFor), now + DownloadValidFor);
    }

    /// <summary>
    /// 发消息前确认文件真的传上去了。要在开事务之前调：它会访问对象存储，不能占着会话行等网络。
    /// 已经发出去的附件直接放行，由后面的去重判断是不是重试。
    /// </summary>
    internal async Task EnsureUploadedAsync(ChatUser user, Guid conversationId, string kind, Guid attachmentId, CancellationToken cancellationToken)
    {
        RequireStore();
        AttachmentRow? row;
        await using (var connection = await dataSource.OpenConnectionAsync(cancellationToken))
        {
            row = await FindAsync(connection, attachmentId, cancellationToken);
        }

        if (row == null || row.UploadedBy != user.UserGuid || row.ConversationId != conversationId || row.Kind != kind)
        {
            throw NotFound();
        }

        if (row.MessageSeq != null)
        {
            return;
        }

        if (timeProvider.GetUtcNow() - row.CreatedAt > SendWithin)
        {
            throw ChatException.Invalid("文件已过期，请重新上传");
        }

        long? size;
        try
        {
            size = await store.GetSizeAsync(row.ObjectKey, cancellationToken);
        }
        catch (ObjectStoreException ex)
        {
            logger.LogError("确认上传结果时对象存储出错：{Reason}", ex.Message);
            throw StorageUnavailable();
        }

        if (size != row.SizeBytes)
        {
            throw ChatException.Invalid("文件没有传完整，请重新上传");
        }
    }

    /// <summary>把附件记到这条消息上，返回写进消息的附加数据。同一个附件只能发一次。</summary>
    internal static async Task<string> AttachAsync(
        NpgsqlConnection connection, Guid conversationId, Guid attachmentId, long seq, CancellationToken cancellationToken)
    {
        var payloads = await connection.QueryAsync(
            """
            UPDATE attachment SET message_seq = $3
            WHERE id = $1 AND conversation_id = $2 AND message_seq IS NULL AND file_deleted_at IS NULL
            RETURNING width, height, duration_ms, file_name, size_bytes
            """,
            [attachmentId, conversationId, seq],
            reader => JsonSerializer.Serialize(
                new AttachmentPayload(
                    attachmentId, reader.GetNullable<int>(0), reader.GetNullable<int>(1), reader.GetNullable<int>(2),
                    reader.GetNullableString(3), reader.IsDBNull(3) ? null : reader.GetInt64(4)),
                MessageStore.Json),
            cancellationToken);
        return payloads.Count == 1 ? payloads[0] : throw ChatException.Invalid("这个文件已经发过了，请重新上传");
    }

    /// <summary>撤回以后马上删文件。删不掉只记日志，清理任务会接着删。</summary>
    internal async Task DeleteFilesOfAsync(Guid conversationId, long seq, CancellationToken cancellationToken)
    {
        if (!store.IsConfigured)
        {
            return;
        }

        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        var due = await connection.QueryAsync(
            "SELECT id, object_key FROM attachment WHERE conversation_id = $1 AND message_seq = $2 AND file_deleted_at IS NULL",
            [conversationId, seq], ReadDue, cancellationToken);
        try
        {
            await DeleteFilesAsync(connection, due, cancellationToken);
        }
        catch (ObjectStoreException ex)
        {
            logger.LogWarning("撤回的文件暂时没删掉，由清理任务再试：{Reason}", ex.Message);
        }
    }

    /// <summary>先删文件再做标记：中途出错时标记还没写，下次会再删一遍，不会留下没人管的文件。</summary>
    private async Task DeleteFilesAsync(NpgsqlConnection connection, List<DueFile> files, CancellationToken cancellationToken)
    {
        foreach (var file in files)
        {
            await store.DeleteAsync(file.ObjectKey, cancellationToken);
            await connection.ExecuteAsync(
                "UPDATE attachment SET file_deleted_at = $2 WHERE id = $1", [file.Id, timeProvider.GetUtcNow()], cancellationToken);
        }
    }

    /// <summary>删掉该删的文件：已撤回的、传了但一天内没发出去的、超过保留期的。返回删了几个。</summary>
    /// <exception cref="ObjectStoreException">对象存储出错，剩下的留给下一轮。</exception>
    internal async Task<int> DeleteDueFilesAsync(TimeSpan retention, CancellationToken cancellationToken)
    {
        const int batchSize = 200;
        if (!store.IsConfigured)
        {
            return 0;
        }

        var now = timeProvider.GetUtcNow();
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        var deleted = 0;
        while (true)
        {
            var due = await connection.QueryAsync(
                $"""
                SELECT a.id, a.object_key
                FROM attachment a LEFT JOIN message m ON m.conversation_id = a.conversation_id AND m.seq = a.message_seq
                WHERE a.file_deleted_at IS NULL
                  AND (a.created_at < $1 OR m.recalled_at IS NOT NULL OR (a.message_seq IS NULL AND a.created_at < $2))
                ORDER BY a.created_at
                LIMIT {batchSize}
                """,
                [now - retention, now - TimeSpan.FromDays(1)], ReadDue, cancellationToken);
            await DeleteFilesAsync(connection, due, cancellationToken);
            deleted += due.Count;
            if (due.Count < batchSize)
            {
                return deleted;
            }
        }
    }

    private void RequireStore()
    {
        if (!store.IsConfigured)
        {
            throw StorageUnavailable();
        }
    }

    private static void Validate(PresignRequest request)
    {
        switch (request.Kind)
        {
            case MessageKinds.Image:
                if (request.ContentType != ImageContentType)
                {
                    throw ChatException.Invalid("图片只支持 JPEG");
                }

                if (request.SizeBytes is <= 0 or > MaxImageBytes)
                {
                    throw ChatException.Invalid("图片不能超过 5 MB");
                }

                if (request.Width is not (> 0 and <= 20_000) || request.Height is not (> 0 and <= 20_000))
                {
                    throw ChatException.Invalid("缺少图片宽高");
                }

                break;
            case MessageKinds.Voice:
                if (request.ContentType != VoiceContentType)
                {
                    throw ChatException.Invalid("语音格式不支持");
                }

                if (request.SizeBytes is <= 0 or > MaxVoiceBytes)
                {
                    throw ChatException.Invalid("语音文件太大");
                }

                if (request.DurationMs is not (>= 1000 and <= MaxVoiceMs))
                {
                    throw ChatException.Invalid("语音最短 1 秒，最长 1 分钟");
                }

                break;
            case MessageKinds.File:
                if (request.ContentType != FileContentType)
                {
                    throw ChatException.Invalid("文件格式不支持");
                }

                if (request.SizeBytes is <= 0 or > MaxFileBytes)
                {
                    throw ChatException.Invalid("文件不能超过 20 MB");
                }

                ChatInput.Required(request.Name, MaxFileNameLength, "文件名");
                break;
            default:
                throw ChatException.Invalid("只能上传图片、语音和文件");
        }
    }

    private static Task<AttachmentRow?> FindAsync(
        NpgsqlConnection connection, Guid attachmentId, CancellationToken cancellationToken) =>
        connection.QuerySingleAsync(
            """
            SELECT a.conversation_id, a.uploaded_by, a.kind, a.object_key, a.size_bytes, a.message_seq, a.created_at,
                   a.file_deleted_at IS NOT NULL OR m.recalled_at IS NOT NULL
            FROM attachment a LEFT JOIN message m ON m.conversation_id = a.conversation_id AND m.seq = a.message_seq
            WHERE a.id = $1
            """,
            [attachmentId],
            reader => new AttachmentRow(
                reader.GetGuid(0), reader.GetString(1), reader.GetString(2), reader.GetString(3), reader.GetInt64(4),
                reader.GetNullable<long>(5), reader.GetFieldValue<DateTimeOffset>(6), reader.GetBoolean(7)),
            cancellationToken);

    private static DueFile ReadDue(NpgsqlDataReader reader) => new(reader.GetGuid(0), reader.GetString(1));

    private static ChatException NotFound() =>
        new(StatusCodes.Status404NotFound, ChatErrorCodes.AttachmentNotFound, "文件不存在");

    private static ChatException StorageUnavailable() =>
        new(StatusCodes.Status503ServiceUnavailable, ChatErrorCodes.StorageUnavailable, "暂时不能收发图片、语音和文件，请稍后重试");

    private sealed record AttachmentRow(
        Guid ConversationId, string UploadedBy, string Kind, string ObjectKey, long SizeBytes, long? MessageSeq,
        DateTimeOffset CreatedAt, bool IsGone);

    /// <summary>后两项只有文件有，图片和语音不写，内容形状和原来一样。引用、推送靠 name 显示文件名，和商品卡片一样。</summary>
    private sealed record AttachmentPayload(
        Guid AttachmentId, int? Width, int? Height, int? DurationMs,
        [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Name,
        [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] long? SizeBytes);

    private sealed record DueFile(Guid Id, string ObjectKey);
}

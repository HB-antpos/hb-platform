using BlazorApp.Chat.Conversations;
using BlazorApp.Chat.Database;
using BlazorApp.Chat.MainApi;
using BlazorApp.Chat.Realtime;
using Npgsql;

namespace BlazorApp.Chat.Push;

/// <summary>
/// 决定一条消息推给谁，再请主后台发。一条一条处理，所以限频不会被并发绕过。
/// 主后台连不上（比如正在发版）时隔 10 秒再试，超过 2 分钟的就不推了：迟到的推送没有意义，打开 App 照样看得到。
/// </summary>
internal sealed class PushWorker(
    PushQueue queue,
    NpgsqlDataSource dataSource,
    IMainApiClient mainApi,
    OnlineUsers online,
    TimeProvider timeProvider,
    ILogger<PushWorker> logger) : BackgroundService
{
    /// <summary>主后台一次最多收这么多人。</summary>
    public const int MaxUsersPerCall = 500;

    /// <summary>同一个人、同一个群，这段时间内最多推一条。私聊不限：「在吗」推了，后面的正事也要推。</summary>
    public static readonly TimeSpan Throttle = TimeSpan.FromMinutes(2);

    public static readonly TimeSpan GiveUpAfter = TimeSpan.FromMinutes(2);
    private static readonly TimeSpan RetryDelay = TimeSpan.FromSeconds(10);

    /// <summary>手机一直不在线时，过了这么久就不用再送达。</summary>
    private static readonly TimeSpan DeliverWithin = TimeSpan.FromHours(12);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        try
        {
            await foreach (var job in queue.Reader.ReadAllAsync(stoppingToken))
            {
                while (!await TryPushAsync(job, stoppingToken))
                {
                    await Task.Delay(RetryDelay, timeProvider, stoppingToken);
                }
            }
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
        {
            // 正常停机。
        }
    }

    /// <summary>返回 false 表示过一会儿再试；推成功、不用推、放弃都返回 true。</summary>
    internal async Task<bool> TryPushAsync(PushJob job, CancellationToken cancellationToken)
    {
        if (timeProvider.GetUtcNow() - job.CreatedAt > GiveUpAfter)
        {
            logger.LogWarning("主后台一直连不上，这条推送不发了：群 {ConversationId} 第 {Seq} 条", job.ConversationId, job.Seq);
            return true;
        }

        try
        {
            await PushAsync(job, cancellationToken);
            return true;
        }
        catch (MainApiUnavailableException ex) when (ex.IsRejected)
        {
            // 请求本身不被接受，重试也没用。
            logger.LogError("主后台拒绝了推送：{Reason}", ex.Message);
            return true;
        }
        catch (MainApiUnavailableException ex)
        {
            logger.LogWarning("推送暂时发不出去，稍后再试：{Reason}", ex.Message);
            return false;
        }
        catch (Exception ex) when (!cancellationToken.IsCancellationRequested)
        {
            // 后台任务里的异常会让整个服务退出，所以全部接住：推送丢一条，聊天照常。
            logger.LogError(ex, "推送出错，跳过这一条");
            return true;
        }
    }

    /// <summary>
    /// 排班和未接来电的推送：正文现成，不跟着某条消息走，所以不看读没读过，也不占「2 分钟一条」的名额。
    /// 正在用 App 的人不推：群顶上那一行已经变了，来电界面他也看得到。
    /// </summary>
    private async Task PushCustomAsync(
        NpgsqlConnection connection, PushJob job, CustomPush custom, DateTimeOffset now, CancellationToken cancellationToken)
    {
        var title = await connection.QuerySingleAsync(
            "SELECT name FROM conversation WHERE id = $1 AND dissolved_at IS NULL",
            [job.ConversationId], reader => reader.GetString(0), cancellationToken);
        if (title == null)
        {
            return;
        }

        var targets = (await connection.QueryAsync(
                """
                SELECT m.user_guid
                FROM conversation_member m
                JOIN chat_user u ON u.user_guid = m.user_guid AND u.is_enabled AND u.can_use
                WHERE m.conversation_id = $1 AND m.left_at IS NULL AND m.user_guid <> $2
                  AND ($3::text[] IS NULL OR m.user_guid = ANY ($3)) AND ($4 OR NOT m.notify_muted)
                ORDER BY m.user_guid
                """,
                [job.ConversationId, job.ActorGuid, custom.OnlyUsers?.ToArray(), custom.IgnoreMuted],
                reader => reader.GetString(0),
                cancellationToken))
            .Where(userGuid => !job.Pushed.Contains(userGuid) && !online.Contains(userGuid))
            .ToList();
        var data = new Dictionary<string, string>(custom.Data ?? new Dictionary<string, string>())
        {
            ["conversationId"] = job.ConversationId.ToString(),
        };
        foreach (var chunk in targets.Chunk(MaxUsersPerCall))
        {
            await mainApi.SendPushAsync(
                new MainApiPush(
                    chunk,
                    custom.Title ?? title,
                    custom.Body,
                    data,
                    $"{custom.Key}:{chunk[0]}",
                    (now + DeliverWithin).UtcDateTime),
                cancellationToken);
            job.Pushed.UnionWith(chunk);
        }
    }

    private async Task PushAsync(PushJob job, CancellationToken cancellationToken)
    {
        var now = timeProvider.GetUtcNow();
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        if (job.Custom is { } custom)
        {
            await PushCustomAsync(connection, job, custom, now, cancellationToken);
            return;
        }

        var source = await connection.QuerySingleAsync(
            """
            SELECT c.name, c.kind, c.notice, msg.kind, msg.body, msg.payload::text, sender.display_name
            FROM conversation c
            JOIN message msg ON msg.conversation_id = c.id AND msg.seq = $2 AND msg.recalled_at IS NULL
            LEFT JOIN chat_user sender ON sender.user_guid = msg.sender_guid
            WHERE c.id = $1 AND c.dissolved_at IS NULL
            """,
            [job.ConversationId, job.Seq],
            reader => new
            {
                Title = reader.GetString(0),
                IsAnnouncement = reader.GetString(1) == ConversationKinds.Announcement,
                IsDirect = reader.GetString(1) == ConversationKinds.Direct,
                Notice = reader.GetNullableString(2),
                Kind = reader.GetString(3),
                Body = reader.GetNullableString(4),
                Payload = reader.GetNullableString(5),
                SenderName = reader.GetNullableString(6) ?? "",
            },
            cancellationToken);
        if (source == null || (job.IsNotice && source.Notice == null))
        {
            return;
        }

        // 群公告不管免打扰；群公告、公司公告、@我、私聊 不受 2 分钟一条的限制。已经读过的不推。
        var targets = (await connection.QueryAsync(
                """
                SELECT m.user_guid, mention.user_guid IS NOT NULL
                FROM conversation_member m
                JOIN chat_user u ON u.user_guid = m.user_guid AND u.is_enabled AND u.can_use
                LEFT JOIN message_mention mention
                    ON mention.user_guid = m.user_guid AND mention.conversation_id = m.conversation_id AND mention.seq = $2
                LEFT JOIN push_throttle t ON t.user_guid = m.user_guid AND t.conversation_id = m.conversation_id
                WHERE m.conversation_id = $1 AND m.left_at IS NULL AND m.user_guid <> $3 AND m.last_read_seq < $2
                  AND ($4 OR mention.user_guid IS NOT NULL
                       OR (NOT m.notify_muted AND ($5 OR t.last_pushed_at IS NULL OR t.last_pushed_at <= $6)))
                ORDER BY m.user_guid
                """,
                [
                    job.ConversationId, job.Seq, job.ActorGuid, job.IsNotice, source.IsAnnouncement || source.IsDirect, now - Throttle,
                ],
                reader => (UserGuid: reader.GetString(0), Mentioned: reader.GetBoolean(1)),
                cancellationToken))
            .Where(target => !job.Pushed.Contains(target.UserGuid) && !online.Contains(target.UserGuid))
            .ToList();

        foreach (var group in targets.GroupBy(target => target.Mentioned))
        {
            var body = job.IsNotice ? PushText.ForNotice(source.Notice!)
                : source.IsDirect ? PushText.ForDirect(source.Kind, source.Body, source.Payload)
                : PushText.ForMessage(source.SenderName, source.Kind, source.Body, source.Payload, group.Key);
            foreach (var chunk in group.Select(target => target.UserGuid).Chunk(MaxUsersPerCall))
            {
                // 去重编号按这一批的第一个人定：上次其实发成功了、只是没收到回应时，重试还是同一批人、同一个编号，不会推两遍。
                await mainApi.SendPushAsync(
                    new MainApiPush(
                        chunk,
                        // 私聊没有群名，标题就是发消息的人。
                        source.IsDirect ? source.SenderName : source.Title,
                        body,
                        new Dictionary<string, string> { ["conversationId"] = job.ConversationId.ToString() },
                        $"{job.ConversationId:N}:{job.Seq}:{chunk[0]}",
                        (now + DeliverWithin).UtcDateTime),
                    cancellationToken);
                job.Pushed.UnionWith(chunk);
                await connection.ExecuteAsync(
                    """
                    INSERT INTO push_throttle (user_guid, conversation_id, last_pushed_at)
                    SELECT user_guid, $2, $3 FROM unnest($1::text[]) AS t (user_guid)
                    ON CONFLICT (user_guid, conversation_id) DO UPDATE SET last_pushed_at = excluded.last_pushed_at
                    """,
                    [chunk, job.ConversationId, now],
                    cancellationToken);
            }
        }
    }
}

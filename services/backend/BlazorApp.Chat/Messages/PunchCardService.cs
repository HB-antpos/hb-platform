using System.Globalization;
using System.Text.Json;
using BlazorApp.Chat.Conversations;
using BlazorApp.Chat.Database;
using BlazorApp.Chat.Realtime;
using Npgsql;

namespace BlazorApp.Chat.Messages;

/// <summary>主后台发来的一张打卡卡片。时间都是门店当地的「HH:mm」。</summary>
/// <param name="Key">同一件事只收一张。</param>
/// <param name="Event">clock_in、clock_out、not_clocked_in、meal_started、meal_ended。</param>
/// <param name="Tone">打卡时间的颜色：on_time 绿、late 橘、very_late 红、neutral 灰；只有上下班才有。</param>
internal sealed record PunchCardRequest(
    string? Key,
    string? StoreCode,
    string? UserGuid,
    string? Name,
    string? Event,
    string? Tone,
    string? Time,
    string? EndTime,
    string? RosterStart,
    string? RosterEnd)
{
    public bool IsValid =>
        IsText(Key) && IsText(StoreCode) && IsText(UserGuid) && IsText(Name)
        && (RosterStart == null ? RosterEnd == null : IsClock(RosterStart) && IsClock(RosterEnd))
        && Event switch
        {
            "clock_in" or "clock_out" => Tone is "on_time" or "late" or "very_late" or "neutral" && IsClock(Time),
            "not_clocked_in" => RosterStart != null,
            "meal_started" => IsClock(Time),
            "meal_ended" => IsClock(Time) && IsClock(EndTime),
            _ => false,
        };

    private static bool IsText(string? value) => !string.IsNullOrWhiteSpace(value) && value.Length <= 200;

    private static bool IsClock(string? value) =>
        TimeOnly.TryParseExact(value, "HH:mm", CultureInfo.InvariantCulture, DateTimeStyles.None, out _);
}

/// <summary>把打卡卡片写进这家店的门店群。不推送、不算未读，也不动任何人的已读位置。</summary>
internal sealed class PunchCardService(NpgsqlDataSource dataSource, RealtimePublisher realtime, TimeProvider timeProvider)
{
    /// <summary>没有门店群就不发，重复的也不再发，两种都算处理完了，主后台不用重试。</summary>
    public async Task PostAsync(PunchCardRequest card, CancellationToken cancellationToken)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
        // 占住会话行再查重复：两次重发同时到，后一个等前一个写完才查，看得到。
        var groups = await connection.QueryAsync(
            "SELECT id FROM conversation WHERE kind = 'store' AND store_code = $1 AND dissolved_at IS NULL FOR UPDATE",
            [card.StoreCode!.Trim()], reader => reader.GetGuid(0), cancellationToken);
        if (groups.Count == 0
            || (await connection.QueryAsync(
                "SELECT 1 FROM message WHERE source_key = $1", [card.Key], reader => reader.GetInt32(0), cancellationToken)).Count > 0)
        {
            return;
        }

        var conversationId = groups[0];
        // 名字存当时的：以后改名或离职，以前的卡片仍然看得懂。
        var payload = JsonSerializer.Serialize(
            new
            {
                card.Event,
                Person = new PersonDto(card.UserGuid!, card.Name!.Trim()),
                card.Tone,
                card.Time,
                card.EndTime,
                card.RosterStart,
                card.RosterEnd,
            },
            MessageStore.Json);
        var seq = await MessageStore.NextSeqAsync(connection, conversationId, cancellationToken);
        await connection.ExecuteAsync(
            """
            INSERT INTO message (conversation_id, seq, kind, payload, source_key, created_at)
            VALUES ($1, $2, 'punch', $3::jsonb, $4, $5)
            """,
            [conversationId, seq, payload, card.Key, timeProvider.GetUtcNow()],
            cancellationToken);
        var recipients = await ConversationAccess.GetActiveMembersAsync(connection, conversationId, cancellationToken);
        var message = await MessageStore.GetAsync(connection, card.UserGuid!, conversationId, seq, cancellationToken);
        await transaction.CommitAsync(cancellationToken);

        realtime.Publish(recipients, ChatEvents.Message, message);
    }
}

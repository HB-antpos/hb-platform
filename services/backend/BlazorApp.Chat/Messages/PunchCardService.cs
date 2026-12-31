using System.Globalization;
using System.Text.Json;
using System.Text.Json.Serialization;
using BlazorApp.Chat.Conversations;
using BlazorApp.Chat.Database;
using BlazorApp.Chat.Realtime;
using Npgsql;

namespace BlazorApp.Chat.Messages;

/// <summary>主后台发来的一张打卡卡片。时间都是门店当地的「HH:mm」。</summary>
/// <param name="Key">同一件事只收一张。</param>
/// <param name="Event">clock_in、clock_out、not_clocked_in、meal_started、meal_ended。</param>
/// <param name="Tone">打卡时间的颜色：on_time 绿、late 橘、very_late 红、neutral 灰；只有上下班才有。</param>
/// <param name="Day">这个人当天的全部打卡，App 靠它把一天合成一张。旧版主后台不带，照收。</param>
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
    string? RosterEnd,
    PunchDay? Day = null)
{
    public bool IsValid =>
        IsText(Key) && IsText(StoreCode) && IsText(UserGuid) && IsText(Name)
        && (RosterStart == null ? RosterEnd == null : IsClock(RosterStart) && IsClock(RosterEnd))
        && (Day == null || Day is { IsValid: true, Shifts.Length: > 0 })
        && Event switch
        {
            "clock_in" or "clock_out" => Tone is "on_time" or "late" or "very_late" or "neutral" && IsClock(Time),
            "not_clocked_in" => RosterStart != null,
            "meal_started" => IsClock(Time),
            "meal_ended" => IsClock(Time) && IsClock(EndTime),
            _ => false,
        };

    internal static bool IsText(string? value) => !string.IsNullOrWhiteSpace(value) && value.Length <= 200;

    internal static bool IsClock(string? value) =>
        TimeOnly.TryParseExact(value, "HH:mm", CultureInfo.InvariantCulture, DateTimeStyles.None, out _);
}

/// <summary>改了排班以后，主后台重新算出来的当天内容，用来就地换掉已经发出去的那张卡片。</summary>
internal sealed record PunchDayRequest(string? StoreCode, PunchDay? Day)
{
    public bool IsValid => PunchCardRequest.IsText(StoreCode) && Day is { IsValid: true };
}

/// <summary>一个人在一家店一天的全部打卡。这里只检查格式，原样存进消息；怎么合并、怎么显示由 App 决定。</summary>
/// <param name="Key">同一天的几条消息编号相同，App 只显示最新的一条。</param>
/// <param name="Shifts">只有改排班时才可能是空的：「未打卡」报早了，或者那个班取消了，App 就不再显示这张卡。</param>
internal sealed record PunchDay(string? Key, string? WorkDate, int UtcOffsetMinutes, PunchShift[]? Shifts, PunchMeal[]? Meals)
{
    /// <summary>一天打不了这么多次卡，多出来的一定是发错了。</summary>
    internal const int MaxItems = 50;

    [JsonIgnore]
    public bool IsValid =>
        PunchCardRequest.IsText(Key)
        && DateOnly.TryParseExact(WorkDate, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out _)
        && Math.Abs(UtcOffsetMinutes) <= 14 * 60
        && Shifts is { Length: <= MaxItems } && Shifts.All(shift => shift is { IsValid: true })
        && Meals is { Length: <= MaxItems } && Meals.All(meal => meal is { IsValid: true });

    internal static bool IsClockOrEmpty(string? value) => value == null || PunchCardRequest.IsClock(value);
}

/// <summary>一个班；没有排班时排班时间为空，没来的班没有 Segments。</summary>
internal sealed record PunchShift(string? RosterStart, string? RosterEnd, PunchSegment[]? Segments)
{
    [JsonIgnore]
    public bool IsValid =>
        PunchDay.IsClockOrEmpty(RosterStart) && PunchDay.IsClockOrEmpty(RosterEnd) && (RosterStart == null) == (RosterEnd == null)
        && Segments is { Length: <= PunchDay.MaxItems } && Segments.All(segment => segment is { IsValid: true });
}

/// <summary>一次上班到下班，至少有一头。early 是没到点就下班，排班结束后 App 才变橘色。</summary>
internal sealed record PunchSegment(string? In, string? InTone, string? Out, string? OutTone)
{
    [JsonIgnore]
    public bool IsValid =>
        (In != null || Out != null)
        && (In == null ? InTone == null : PunchCardRequest.IsClock(In) && InTone is "on_time" or "late" or "very_late" or "neutral")
        && (Out == null ? OutTone == null : PunchCardRequest.IsClock(Out) && OutTone is "on_time" or "early" or "neutral");
}

internal sealed record PunchMeal(string? Start, string? End)
{
    [JsonIgnore]
    public bool IsValid => PunchCardRequest.IsClock(Start) && PunchDay.IsClockOrEmpty(End);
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
                card.Day,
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

    /// <summary>
    /// 排班改了：这个人当天最新的那张卡片就地换成新内容，序号和时间都不动，所以还在原来的位置。
    /// 没有卡片、内容没变都不用做什么。推出去的是同一个序号的整条消息，App 按序号换掉原来那条；断线的重连后会重新取。
    /// </summary>
    public async Task UpdateDayAsync(PunchDayRequest request, CancellationToken cancellationToken)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
        var groups = await connection.QueryAsync(
            "SELECT id FROM conversation WHERE kind = 'store' AND store_code = $1 AND dissolved_at IS NULL FOR UPDATE",
            [request.StoreCode!.Trim()], reader => reader.GetGuid(0), cancellationToken);
        if (groups.Count == 0)
        {
            return;
        }

        var conversationId = groups[0];
        // 卡片撤下时把去重用的编号让出来：「未打卡」是按排班编号的，改晚了的班到点还没来，要能再报一次。
        var updated = await connection.QueryAsync(
            """
            UPDATE message SET
                payload = jsonb_set(payload, '{day}', $3::jsonb),
                source_key = CASE WHEN $4 THEN source_key || ':withdrawn:' || seq ELSE source_key END
            WHERE conversation_id = $1 AND kind = 'punch' AND payload -> 'day' IS DISTINCT FROM $3::jsonb
              AND seq = (SELECT max(seq) FROM message
                         WHERE conversation_id = $1 AND kind = 'punch' AND payload -> 'day' ->> 'key' = $2)
            RETURNING seq
            """,
            [conversationId, request.Day!.Key, JsonSerializer.Serialize(request.Day, MessageStore.Json), request.Day.Shifts!.Length == 0],
            reader => reader.GetInt64(0),
            cancellationToken);
        if (updated.Count == 0)
        {
            return;
        }

        // 后来才进群的人看不到这一条，不能因为它变了就推给他们。
        var unseen = await connection.QueryAsync(
            "SELECT user_guid FROM conversation_member WHERE conversation_id = $1 AND left_at IS NULL AND visible_after_seq >= $2",
            [conversationId, updated[0]], reader => reader.GetString(0), cancellationToken);
        var recipients = (await ConversationAccess.GetActiveMembersAsync(connection, conversationId, cancellationToken)).Except(unseen).ToList();
        var message = await MessageStore.GetAsync(connection, string.Empty, conversationId, updated[0], cancellationToken);
        await transaction.CommitAsync(cancellationToken);

        realtime.Publish(recipients, ChatEvents.Message, message);
    }
}

using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using BlazorApp.Chat.Conversations;
using BlazorApp.Chat.Database;
using BlazorApp.Chat.Directory;
using BlazorApp.Chat.Messages;
using BlazorApp.Chat.Push;
using BlazorApp.Chat.Realtime;
using Npgsql;

namespace BlazorApp.Chat.Roster;

/// <summary>一个班。日期「yyyy-MM-dd」、时间「HH:mm」都是门店当地的，看的人在哪个时区都显示一样。</summary>
public sealed record RosterShift(string UserGuid, string DisplayName, string Date, string Start, string End);

/// <summary>主后台发来的一家店一周的排班：这一周现在的全部内容，不是「改了哪一格」。</summary>
/// <param name="WeekStart">这一周的周一。</param>
/// <param name="UtcOffsetMinutes">门店当地时间比 UTC 快多少分钟。</param>
/// <param name="Published">店长发布过这一周。</param>
/// <param name="Actor">刚改了排班的人；定时对账发来的没有。有人改的才在群里出提示、才推送。</param>
internal sealed record RosterPinRequest(
    string? StoreCode, string? WeekStart, int? UtcOffsetMinutes, bool? Published, IReadOnlyList<RosterShift>? Shifts, PersonDto? Actor)
{
    public const int MaxShifts = 2000;

    public bool IsValid =>
        IsText(StoreCode, 50)
        && RosterService.TryParseDate(WeekStart, out var weekStart) && weekStart.DayOfWeek == DayOfWeek.Monday
        && UtcOffsetMinutes is >= -14 * 60 and <= 14 * 60
        && Published != null
        && Shifts is { Count: <= MaxShifts }
        && Shifts.All(shift =>
            shift != null && IsText(shift.UserGuid, 100) && IsText(shift.DisplayName, 200)
            && RosterService.TryParseDate(shift.Date, out var date) && date >= weekStart && date <= weekStart.AddDays(6)
            && IsClock(shift.Start) && IsClock(shift.End))
        && (Actor == null || (IsText(Actor.UserGuid, 100) && IsText(Actor.DisplayName, 200)));

    private static bool IsText(string? value, int maxLength) => !string.IsNullOrWhiteSpace(value) && value.Length <= maxLength;

    private static bool IsClock(string? value) =>
        TimeOnly.TryParseExact(value, "HH:mm", CultureInfo.InvariantCulture, DateTimeStyles.None, out _);
}

/// <summary>门店群顶上排班那一行用的数据。</summary>
/// <param name="Today">门店当地的今天；没有可显示的排班时为空。</param>
/// <param name="Weeks">本周和下周里有数据的，按时间排。空 = 这个群不显示排班那一行。</param>
public sealed record RosterView(string? Today, IReadOnlyList<RosterWeek> Weeks);

/// <param name="Version">内容每变一次加一，App 靠它判断是不是看过了。</param>
/// <param name="ChangedBy">最后一次改的人；定时对账发现的变化没有。</param>
public sealed record RosterWeek(
    string WeekStart, bool Published, int Version, DateTimeOffset ChangedAt, PersonDto? ChangedBy, IReadOnlyList<RosterShift> Shifts);

/// <summary>发布、更新排班时群里那张卡片上的内容，存在那条系统消息的 card 里。旧版 App 不认识它，照旧显示一行灰字。</summary>
/// <param name="Published">这一周现在是不是发布着；班全删了就不是。</param>
/// <param name="Counts">周一到周日，每天几个人上班。</param>
/// <param name="Changes">和出这张卡片之前比，谁的哪天变了，按日期、姓名排。「发布」的卡片不列：整周都是新的。</param>
/// <param name="ChangeCount">一共变了几处，可能比 <paramref name="Changes"/> 多。</param>
internal sealed record RosterCard(bool Published, IReadOnlyList<int> Counts, IReadOnlyList<RosterCardChange> Changes, int ChangeCount)
{
    /// <summary>卡片上只显示前几处，后面的写「还有 N 处」；留这么多是为了 App 能先挑出看的人自己的。</summary>
    public const int MaxChanges = 100;
}

/// <summary>一个人某一天的班，改之前、改之后各是什么（「09:00–17:30」）。没有班是空。</summary>
internal sealed record RosterCardChange(PersonDto Person, string Date, IReadOnlyList<string> Before, IReadOnlyList<string> After);

/// <summary>
/// 门店群顶上的排班。不是消息：一家店一周一行，主后台发来整周内容，原地盖掉，所以不会越来越多，也不会留下过期的。
/// 有人发布、改了排班，另外在群里出一张卡片（一条系统消息），写清发布了哪一周、改了谁的哪天。
/// </summary>
internal sealed class RosterService(
    NpgsqlDataSource dataSource, RealtimePublisher realtime, PushQueue push, TimeProvider timeProvider)
{
    /// <summary>同一周在群里的卡片，这段时间内最多一张。店长连着改很多格时不刷屏：后面的改动就地并进同一张。</summary>
    public static readonly TimeSpan NoticeInterval = TimeSpan.FromMinutes(30);

    /// <summary>
    /// 主后台每 30 分钟把内容重发一遍。超过这么久没发来（主后台挂了、开关关了）就不再显示：宁可不显示，也不显示过期的。
    /// </summary>
    public static readonly TimeSpan StaleAfter = TimeSpan.FromHours(3);

    /// <summary>过去的排班留这么久就删。</summary>
    public static readonly TimeSpan Retention = TimeSpan.FromDays(56);

    private static readonly string[] DayNames = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

    public static bool TryParseDate(string? value, out DateOnly date) =>
        DateOnly.TryParseExact(value, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out date);

    /// <summary>
    /// 收下主后台发来的一周排班。内容和上次一样就只记一下「刚对过账」。
    /// 有人改的（带 <see cref="RosterPinRequest.Actor"/>）才在群里出卡片、才推送；定时对账发现的变化只更新内容。
    /// </summary>
    public async Task ApplyAsync(RosterPinRequest request, CancellationToken cancellationToken)
    {
        var now = timeProvider.GetUtcNow();
        var storeCode = request.StoreCode!.Trim();
        TryParseDate(request.WeekStart, out var weekStart);
        var published = request.Published!.Value;
        var shifts = request.Shifts!
            .Select(shift => shift with { DisplayName = shift.DisplayName.Trim() })
            .OrderBy(shift => shift.Date, StringComparer.Ordinal)
            .ThenBy(shift => shift.Start, StringComparer.Ordinal)
            .ThenBy(shift => shift.End, StringComparer.Ordinal)
            .ThenBy(shift => shift.UserGuid, StringComparer.Ordinal)
            .ToList();
        var content = JsonSerializer.Serialize(shifts, MessageStore.Json);
        var hash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes($"{published}|{content}")));

        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
        // 先占住门店群的会话行：要往群里写提示，和发消息排队；同一家店的两次同时到，也在这里排队。
        var groups = await connection.QueryAsync(
            "SELECT id FROM conversation WHERE kind = 'store' AND store_code = $1 AND dissolved_at IS NULL FOR UPDATE",
            [storeCode], reader => reader.GetGuid(0), cancellationToken);
        Guid? group = groups.Count > 0 ? groups[0] : null;
        var old = await connection.QuerySingleAsync(
            """
            SELECT published, shifts::text, content_hash, notified_at, announced_at, notice_seq, notice_base::text
            FROM store_roster WHERE store_code = $1 AND week_start = $2 FOR UPDATE
            """,
            [storeCode, weekStart],
            reader => new
            {
                Published = reader.GetBoolean(0),
                Shifts = JsonSerializer.Deserialize<List<RosterShift>>(reader.GetString(1), MessageStore.Json)!,
                Hash = reader.GetString(2),
                NotifiedAt = reader.GetNullable<DateTimeOffset>(3),
                AnnouncedAt = reader.GetNullable<DateTimeOffset>(4),
                NoticeSeq = reader.GetNullable<long>(5),
                NoticeBase = reader.GetNullableString(6),
            },
            cancellationToken);
        if (old?.Hash == hash)
        {
            await connection.ExecuteAsync(
                "UPDATE store_roster SET synced_at = $3, utc_offset_minutes = $4 WHERE store_code = $1 AND week_start = $2",
                [storeCode, weekStart, now, request.UtcOffsetMinutes!.Value],
                cancellationToken);
            await transaction.CommitAsync(cancellationToken);
            return;
        }

        // 谁的哪几天变了。只是同事改了名字不算排班变了：内容照样更新，但不出提示、不推送。
        var changes = Diff(old?.Shifts ?? [], shifts);
        var wasPublished = old?.Published == true;
        var actor = request.Actor;
        var notify = group != null && actor != null && (changes.Count > 0 || wasPublished != published);
        var firstPublish = published && !wasPublished;

        // line：新出的一张卡片。edited：30 分钟内接着改，就地改了内容的那一张。
        MessageDto? line = null;
        MessageDto? edited = null;
        var notifiedAt = old?.NotifiedAt;
        var noticeSeq = old?.NoticeSeq;
        var noticeBase = old?.NoticeBase;
        if (notify && (notifiedAt == null || notifiedAt <= now - NoticeInterval || noticeSeq == null || noticeBase == null))
        {
            // 「发布」的卡片不列改动；之后的修改才列。改之前的样子记下来，这张卡片后面的合并都和它比。
            var before = old?.Shifts ?? [];
            line = await MessageStore.AppendSystemAsync(
                connection, group!.Value, firstPublish ? "roster_published" : "roster_updated",
                new PersonDto(actor!.UserGuid, actor.DisplayName.Trim()), [], now, cancellationToken, weekStart: weekStart,
                card: BuildCard(!firstPublish, before, shifts, weekStart, published));
            notifiedAt = now;
            noticeSeq = line.Seq;
            noticeBase = JsonSerializer.Serialize(before, MessageStore.Json);
        }
        else if (notify)
        {
            edited = await MergeCardAsync(
                connection, group!.Value, noticeSeq!.Value,
                JsonSerializer.Deserialize<List<RosterShift>>(noticeBase!, MessageStore.Json)!, shifts, weekStart, published, cancellationToken);
        }

        // 某一周第一次发布，推给全群一次；之后的修改只推给班被改到的人。
        var announce = notify && firstPublish && old?.AnnouncedAt == null;
        await connection.ExecuteAsync(
            """
            INSERT INTO store_roster (
                store_code, week_start, published, shifts, content_hash, version, utc_offset_minutes,
                changed_at, changed_by, changed_by_name, notified_at, announced_at, synced_at, notice_seq, notice_base)
            VALUES ($1, $2, $3, $4::jsonb, $5, 1, $6, $7, $8, $9, $10::timestamptz, $11::timestamptz, $7, $12::bigint, $13::jsonb)
            ON CONFLICT (store_code, week_start) DO UPDATE SET
                published = excluded.published, shifts = excluded.shifts, content_hash = excluded.content_hash,
                version = store_roster.version + 1, utc_offset_minutes = excluded.utc_offset_minutes,
                changed_at = excluded.changed_at, changed_by = excluded.changed_by, changed_by_name = excluded.changed_by_name,
                notified_at = excluded.notified_at, announced_at = excluded.announced_at, synced_at = excluded.synced_at,
                notice_seq = excluded.notice_seq, notice_base = excluded.notice_base
            """,
            [
                storeCode, weekStart, published, content, hash, request.UtcOffsetMinutes!.Value, now,
                actor?.UserGuid, actor?.DisplayName.Trim(), notifiedAt, announce ? now : old?.AnnouncedAt, noticeSeq, noticeBase,
            ],
            cancellationToken);
        var recipients = group is { } id
            ? await ConversationAccess.GetActiveMembersAsync(connection, id, cancellationToken)
            : [];
        // 出卡片以后才进群的人看不到它，不能因为它改了就推给他们。
        var lateJoiners = edited == null
            ? []
            : await connection.QueryAsync(
                "SELECT user_guid FROM conversation_member WHERE conversation_id = $1 AND left_at IS NULL AND visible_after_seq >= $2",
                [edited.ConversationId, edited.Seq], reader => reader.GetString(0), cancellationToken);
        await transaction.CommitAsync(cancellationToken);

        if (group is not { } conversationId)
        {
            return;
        }

        if (line != null)
        {
            realtime.Publish(recipients, ChatEvents.Message, line);
        }

        if (edited != null)
        {
            // 同一个序号的整条消息再推一次，App 按序号换掉原来那条（和打卡卡片一样）；断线的重连后会重新取。
            realtime.Publish(recipients.Except(lateJoiners).ToList(), ChatEvents.Message, edited);
        }

        realtime.Publish(recipients, ChatEvents.RosterChanged, new ConversationEvent(conversationId));
        if (!notify)
        {
            return;
        }

        // 去重编号带上内容摘要：主后台没收到回应又发一遍时，这里已经是「内容没变」，走不到这一步；留着是多一层保险。
        var key = $"roster:{storeCode}:{weekStart:yyyyMMdd}:{hash[..16]}";
        if (announce)
        {
            push.EnqueueCustom(conversationId, actor!.UserGuid, $"{Range(weekStart)} 排班已发布", null, ignoreMuted: false, key);
        }
        else
        {
            // 也包括「把这一周的班全删了」（变成没发布）和「删光以后重新排、重新发布」（全群已经推过一次，不再推全群）：
            // 班被改到的人照样要知道。
            foreach (var (userGuid, days) in changes)
            {
                // 改到谁的班就告诉谁，不管他有没有开免打扰：这是他自己的上班时间。
                push.EnqueueCustom(conversationId, actor!.UserGuid, DescribeChange(days), [userGuid], ignoreMuted: true, key);
            }
        }
    }

    /// <summary>门店群顶上那一行的数据：本周和下周。不是门店群、还没发来过、或者太久没对账，都是空。</summary>
    public async Task<RosterView> GetAsync(ChatUser user, Guid conversationId, CancellationToken cancellationToken)
    {
        var now = timeProvider.GetUtcNow();
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        var access = await ConversationAccess.LoadAsync(connection, conversationId, user, lockRow: false, cancellationToken);
        if (access.Kind != ConversationKinds.Store || access.StoreCode == null)
        {
            return new RosterView(null, []);
        }

        var rows = await connection.QueryAsync(
            """
            SELECT week_start, published, version, changed_at, changed_by, changed_by_name, shifts::text, utc_offset_minutes
            FROM store_roster WHERE store_code = $1 AND synced_at > $2
            ORDER BY synced_at DESC, week_start
            """,
            [access.StoreCode, now - StaleAfter],
            reader => new
            {
                WeekStart = reader.GetFieldValue<DateOnly>(0),
                Offset = reader.GetInt32(7),
                Week = new RosterWeek(
                    reader.GetFieldValue<DateOnly>(0).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
                    reader.GetBoolean(1),
                    reader.GetInt32(2),
                    reader.GetFieldValue<DateTimeOffset>(3),
                    reader.IsDBNull(4) ? null : new PersonDto(reader.GetString(4), reader.GetNullableString(5) ?? ""),
                    JsonSerializer.Deserialize<List<RosterShift>>(reader.GetString(6), MessageStore.Json)!),
            },
            cancellationToken);
        if (rows.Count == 0)
        {
            return new RosterView(null, []);
        }

        // 「今天」「本周」按门店当地日期算，周一 00:00 切到新的一周。时差用最近一次对账带来的。
        var today = DateOnly.FromDateTime(now.ToOffset(TimeSpan.FromMinutes(rows[0].Offset)).DateTime);
        var thisWeek = today.AddDays(-(((int)today.DayOfWeek + 6) % 7));
        return new RosterView(
            today.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
            rows.Where(row => row.WeekStart == thisWeek || row.WeekStart == thisWeek.AddDays(7))
                .OrderBy(row => row.WeekStart)
                .Select(row => row.Week)
                .ToList());
    }

    public async Task<int> DeleteOldAsync(CancellationToken cancellationToken)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        return await connection.ExecuteAsync(
            "DELETE FROM store_roster WHERE week_start < $1",
            [DateOnly.FromDateTime((timeProvider.GetUtcNow() - Retention).UtcDateTime)],
            cancellationToken);
    }

    /// <summary>
    /// 30 分钟内接着改：不出新卡片，把上一张的内容换成「出卡片之前」和「现在」比出来的结果。
    /// 序号和时间都不动，所以卡片还在原来的位置，也不多算一条未读。内容没变、那条消息已经不在了，都返回 null。
    /// </summary>
    private static async Task<MessageDto?> MergeCardAsync(
        NpgsqlConnection connection,
        Guid conversationId,
        long seq,
        IReadOnlyList<RosterShift> before,
        IReadOnlyList<RosterShift> after,
        DateOnly weekStart,
        bool published,
        CancellationToken cancellationToken)
    {
        var events = await connection.QueryAsync(
            "SELECT payload ->> 'event' FROM message WHERE conversation_id = $1 AND seq = $2 AND kind = 'system'",
            [conversationId, seq], reader => reader.GetNullableString(0), cancellationToken);
        if (events.Count == 0)
        {
            return null;
        }

        // 卡片当初是「发布」还是「更新」不改：刚发布完接着调两格，它仍然是那张「已发布」，只是每天几人跟着变。
        var card = BuildCard(events[0] != "roster_published", before, after, weekStart, published);
        var updated = await connection.ExecuteAsync(
            """
            UPDATE message SET payload = jsonb_set(payload, '{card}', $3::jsonb)
            WHERE conversation_id = $1 AND seq = $2 AND payload -> 'card' IS DISTINCT FROM $3::jsonb
            """,
            [conversationId, seq, JsonSerializer.Serialize(card, MessageStore.Json)],
            cancellationToken);
        return updated == 0 ? null : await MessageStore.GetAsync(connection, string.Empty, conversationId, seq, cancellationToken);
    }

    /// <summary>卡片上的内容。<paramref name="listChanges"/> 为否时不列改动（「发布」的卡片）。</summary>
    internal static RosterCard BuildCard(
        bool listChanges, IReadOnlyList<RosterShift> before, IReadOnlyList<RosterShift> after, DateOnly weekStart, bool published)
    {
        var counts = Enumerable.Range(0, 7)
            .Select(day => weekStart.AddDays(day).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture))
            .Select(date => after.Where(shift => shift.Date == date).Select(shift => shift.UserGuid).Distinct(StringComparer.OrdinalIgnoreCase).Count())
            .ToList();
        if (!listChanges)
        {
            return new RosterCard(published, counts, [], 0);
        }

        // 名字用现在的；班被删光的人现在的内容里没有他，用之前的。
        var names = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var shift in before.Concat(after))
        {
            names[shift.UserGuid] = shift.DisplayName;
        }

        var changes = Diff(before, after)
            .SelectMany(person => person.Value.Select(day => new RosterCardChange(
                new PersonDto(person.Key, names[person.Key]),
                day.Date.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
                day.Before,
                day.After)))
            .OrderBy(change => change.Date, StringComparer.Ordinal)
            .ThenBy(change => change.Person.DisplayName, StringComparer.OrdinalIgnoreCase)
            .ThenBy(change => change.Person.UserGuid, StringComparer.Ordinal)
            .ToList();
        return new RosterCard(published, counts, changes.Take(RosterCard.MaxChanges).ToList(), changes.Count);
    }

    /// <summary>一个人某一天改之前、改之后的班（「09:00–17:30」）。</summary>
    internal sealed record DayChange(DateOnly Date, IReadOnlyList<string> Before, IReadOnlyList<string> After);

    /// <summary>新旧两份内容比一下：谁的哪几天不一样了。只比时间，不比名字。</summary>
    internal static Dictionary<string, List<DayChange>> Diff(IReadOnlyList<RosterShift> before, IReadOnlyList<RosterShift> after)
    {
        static ILookup<(string User, string Date), string> Index(IReadOnlyList<RosterShift> shifts) =>
            shifts.OrderBy(shift => shift.Start, StringComparer.Ordinal).ThenBy(shift => shift.End, StringComparer.Ordinal)
                .ToLookup(shift => (shift.UserGuid, shift.Date), shift => $"{shift.Start}–{shift.End}");

        var (was, now) = (Index(before), Index(after));
        var changes = new Dictionary<string, List<DayChange>>(StringComparer.Ordinal);
        foreach (var key in was.Select(group => group.Key).Union(now.Select(group => group.Key)).OrderBy(key => key.Date, StringComparer.Ordinal))
        {
            var (old, current) = (was[key].ToList(), now[key].ToList());
            if (old.SequenceEqual(current) || !TryParseDate(key.Date, out var date))
            {
                continue;
            }

            if (!changes.TryGetValue(key.User, out var days))
            {
                changes[key.User] = days = [];
            }

            days.Add(new DayChange(date, old, current));
        }

        return changes;
    }

    /// <summary>推给本人的那句话。只改了一天、一个班时说清楚改成了什么；改得多就只说哪几天。</summary>
    internal static string DescribeChange(IReadOnlyList<DayChange> days)
    {
        if (days is [{ Before.Count: <= 1, After.Count: <= 1 } only])
        {
            var day = $"{DayNames[(int)only.Date.DayOfWeek]}（{only.Date.Month}/{only.Date.Day}）";
            return (only.Before.Count, only.After.Count) switch
            {
                (0, 1) => $"你{day}排了班 {only.After[0]}",
                (1, 0) => $"你{day}的班取消了",
                _ => $"你{day}的班改成 {only.After[0]}",
            };
        }

        return $"你的排班有变化：{string.Join('、', days.Select(day => DayNames[(int)day.Date.DayOfWeek]))}";
    }

    private static string Range(DateOnly weekStart)
    {
        var end = weekStart.AddDays(6);
        return $"{weekStart.Month}/{weekStart.Day}–{end.Month}/{end.Day}";
    }
}

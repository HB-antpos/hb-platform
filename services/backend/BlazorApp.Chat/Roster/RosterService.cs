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

/// <summary>
/// 门店群顶上的排班。不是消息：一家店一周一行，主后台发来整周内容，原地盖掉，所以不会越来越多，也不会留下过期的。
/// </summary>
internal sealed class RosterService(
    NpgsqlDataSource dataSource, RealtimePublisher realtime, PushQueue push, TimeProvider timeProvider)
{
    /// <summary>同一周在群里的提示，这段时间内最多一行。店长连着改很多格时不刷屏。</summary>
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
    /// 有人改的（带 <see cref="RosterPinRequest.Actor"/>）才在群里出提示、才推送；定时对账发现的变化只更新内容。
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
            SELECT published, shifts::text, content_hash, notified_at, announced_at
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

        MessageDto? line = null;
        var notifiedAt = old?.NotifiedAt;
        if (notify && (notifiedAt == null || notifiedAt <= now - NoticeInterval))
        {
            line = await MessageStore.AppendSystemAsync(
                connection, group!.Value, firstPublish ? "roster_published" : "roster_updated",
                new PersonDto(actor!.UserGuid, actor.DisplayName.Trim()), [], now, cancellationToken, weekStart: weekStart);
            notifiedAt = now;
        }

        // 某一周第一次发布，推给全群一次；之后的修改只推给班被改到的人。
        var announce = notify && firstPublish && old?.AnnouncedAt == null;
        await connection.ExecuteAsync(
            """
            INSERT INTO store_roster (
                store_code, week_start, published, shifts, content_hash, version, utc_offset_minutes,
                changed_at, changed_by, changed_by_name, notified_at, announced_at, synced_at)
            VALUES ($1, $2, $3, $4::jsonb, $5, 1, $6, $7, $8, $9, $10::timestamptz, $11::timestamptz, $7)
            ON CONFLICT (store_code, week_start) DO UPDATE SET
                published = excluded.published, shifts = excluded.shifts, content_hash = excluded.content_hash,
                version = store_roster.version + 1, utc_offset_minutes = excluded.utc_offset_minutes,
                changed_at = excluded.changed_at, changed_by = excluded.changed_by, changed_by_name = excluded.changed_by_name,
                notified_at = excluded.notified_at, announced_at = excluded.announced_at, synced_at = excluded.synced_at
            """,
            [
                storeCode, weekStart, published, content, hash, request.UtcOffsetMinutes!.Value, now,
                actor?.UserGuid, actor?.DisplayName.Trim(), notifiedAt, announce ? now : old?.AnnouncedAt,
            ],
            cancellationToken);
        var recipients = group is { } id
            ? await ConversationAccess.GetActiveMembersAsync(connection, id, cancellationToken)
            : [];
        await transaction.CommitAsync(cancellationToken);

        if (group is not { } conversationId)
        {
            return;
        }

        if (line != null)
        {
            realtime.Publish(recipients, ChatEvents.Message, line);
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

using System.Collections.Concurrent;
using System.Globalization;

namespace Hbpos.Client.Wpf.Services;

/// <summary>
/// 门店当地时间与 UTC 的互换和显示（纯逻辑）。
/// 不用收银机自己的时区：昆士兰的店和悉尼夏令时差 1 小时，收银机时区设错时也要显示对的取货时间。
/// </summary>
public static class BalloonBookingTime
{
    private static readonly CultureInfo English = CultureInfo.InvariantCulture;
    private static readonly string[] ChineseWeekdays = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
    private static readonly ConcurrentDictionary<string, TimeZoneInfo> Zones = new(StringComparer.OrdinalIgnoreCase);

    public static bool IsSupportedTimeZone(string? timeZoneId) =>
        !string.IsNullOrWhiteSpace(timeZoneId) && TimeZoneInfo.TryFindSystemTimeZoneById(timeZoneId.Trim(), out _);

    /// <summary>认不出的时区按收银机自己的时区显示：不能因为一条坏数据让整个收银界面打不开。</summary>
    public static TimeZoneInfo Zone(string? timeZoneId) =>
        string.IsNullOrWhiteSpace(timeZoneId)
            ? TimeZoneInfo.Local
            : Zones.GetOrAdd(
                timeZoneId.Trim(),
                static id => TimeZoneInfo.TryFindSystemTimeZoneById(id, out var zone) ? zone : TimeZoneInfo.Local);

    public static DateTime ToStoreLocal(DateTimeOffset time, string? timeZoneId) =>
        TimeZoneInfo.ConvertTime(time, Zone(timeZoneId)).DateTime;

    /// <summary>当地时间换成 UTC；夏令时跳过的那一小时里没有这个时刻，返回 null。</summary>
    public static DateTimeOffset? FromStoreLocal(DateTime local, string? timeZoneId)
    {
        var zone = Zone(timeZoneId);
        var unspecified = DateTime.SpecifyKind(local, DateTimeKind.Unspecified);
        return zone.IsInvalidTime(unspecified)
            ? null
            : new DateTimeOffset(unspecified, zone.GetUtcOffset(unspecified)).ToUniversalTime();
    }

    public static DateOnly DateOf(DateTimeOffset time, string? timeZoneId) =>
        DateOnly.FromDateTime(ToStoreLocal(time, timeZoneId));

    /// <summary>门店当天从几点到几点（半开区间），用来找「今天」的订单。</summary>
    public static (DateTimeOffset From, DateTimeOffset To) StoreDay(DateTimeOffset now, string? timeZoneId)
    {
        var today = DateOf(now, timeZoneId);
        return (StartOf(today, timeZoneId), StartOf(today.AddDays(1), timeZoneId));
    }

    public static string WeekdayLabel(DateOnly date, bool chinese) =>
        chinese ? ChineseWeekdays[(int)date.DayOfWeek] : date.ToString("ddd", English);

    /// <summary>日期格上的「1月2日」/「2 Jan」。</summary>
    public static string MonthDayLabel(DateOnly date, bool chinese) =>
        chinese ? $"{date.Month}月{date.Day}日" : date.ToString("d MMM", English);

    /// <summary>3:30 PM。中英文界面同一种写法，和收银小票一致。</summary>
    public static string FormatClock(DateTimeOffset time, string? timeZoneId) =>
        ToStoreLocal(time, timeZoneId).ToString("h:mm tt", English);

    /// <summary>今天 / 明天 / 周六 1月2日。</summary>
    public static string FormatDay(DateTimeOffset time, DateTimeOffset now, string? timeZoneId, bool chinese)
    {
        var date = DateOf(time, timeZoneId);
        var today = DateOf(now, timeZoneId);
        if (date == today)
        {
            return chinese ? "今天" : "Today";
        }

        return date == today.AddDays(1)
            ? chinese ? "明天" : "Tomorrow"
            : $"{WeekdayLabel(date, chinese)} {MonthDayLabel(date, chinese)}";
    }

    /// <summary>今天 3:30 PM。</summary>
    public static string FormatDayClock(DateTimeOffset time, DateTimeOffset now, string? timeZoneId, bool chinese) =>
        $"{FormatDay(time, now, timeZoneId, chinese)} {FormatClock(time, timeZoneId)}";

    /// <summary>登记时间用：12月31日 10:44 AM / 31 Dec 10:44 AM。</summary>
    public static string FormatDateClock(DateTimeOffset time, string? timeZoneId, bool chinese) =>
        $"{MonthDayLabel(DateOf(time, timeZoneId), chinese)} {FormatClock(time, timeZoneId)}";

    /// <summary>打印用的英文日期：Sat 2 Jan 2027。</summary>
    public static string FormatSlipDate(DateTimeOffset time, string? timeZoneId) =>
        ToStoreLocal(time, timeZoneId).ToString("ddd d MMM yyyy", English);

    /// <summary>打印用的时间：31/12/2026 10:43 AM。</summary>
    public static string FormatSlipDateTime(DateTimeOffset time, string? timeZoneId) =>
        ToStoreLocal(time, timeZoneId).ToString("dd'/'MM'/'yyyy h:mm tt", English);

    /// <summary>相差多久：向上取整到分钟，「还有 1 小时」不会在 59 分 58 秒时变成 59 分钟。</summary>
    public static int MinutesUntil(DateTimeOffset target, DateTimeOffset now) =>
        (int)Math.Ceiling((target - now).TotalMinutes);

    /// <summary>3 小时 33 分 / 3 h 33 min；整小时不写分钟。<paramref name="minutes"/> 取绝对值。</summary>
    public static string FormatDuration(int minutes, bool chinese)
    {
        var total = Math.Abs(minutes);
        var days = total / 1440;
        var hours = total % 1440 / 60;
        var rest = total % 60;
        if (days > 0)
        {
            var dayText = chinese ? $"{days} 天" : $"{days} {(days == 1 ? "day" : "days")}";
            return hours > 0 ? $"{dayText} {hours} {(chinese ? "小时" : "h")}" : dayText;
        }

        if (hours == 0)
        {
            return chinese ? $"{rest} 分钟" : $"{rest} min";
        }

        var hourText = chinese ? $"{hours} 小时" : $"{hours} h";
        return rest == 0 ? hourText : $"{hourText} {rest} {(chinese ? "分" : "min")}";
    }

    // 夏令时在凌晨切换：万一当天 0 点正好被跳过，往后挪一小时就是这一天的开始。
    private static DateTimeOffset StartOf(DateOnly date, string? timeZoneId) =>
        FromStoreLocal(date.ToDateTime(TimeOnly.MinValue), timeZoneId) ??
        FromStoreLocal(date.ToDateTime(new TimeOnly(1, 0)), timeZoneId) ??
        new DateTimeOffset(date.ToDateTime(TimeOnly.MinValue), TimeSpan.Zero);
}

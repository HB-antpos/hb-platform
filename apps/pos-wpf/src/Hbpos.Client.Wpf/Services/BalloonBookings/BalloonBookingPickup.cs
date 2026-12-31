using Hbpos.Contracts.BalloonBookings;

namespace Hbpos.Client.Wpf.Services;

/// <summary>选到一半的取货时间：日期先有默认值，点和分选了才有。</summary>
public sealed record BalloonPickupSelection(DateOnly Date, int? Hour, int? Minute);

/// <summary>取货时间的可选范围和换日期、换钟点、±10 分的规则（纯逻辑，与大屏同一口径）。</summary>
public static class BalloonBookingPickup
{
    /// <summary>今天加后面 14 天。</summary>
    private const int DayCount = BalloonBookingContractConstants.MaximumLeadDays + 1;
    public const int AdjustMinutes = 10;

    /// <summary>服务端给填表时间放宽 5 分钟；本机留 1 分钟余量，免得点了确认又被退回来。</summary>
    private static readonly TimeSpan SubmitGrace =
        TimeSpan.FromMinutes(BalloonBookingContractConstants.LeadToleranceMinutes - 1);

    /// <summary>小时格从 7 AM 到 10 PM。系统里没有各店营业时间，所以不按营业时间限制。</summary>
    public static IReadOnlyList<int> Hours { get; } = Enumerable.Range(7, 16).ToList();

    /// <summary>分钟格每 5 分一格；其他分钟用「其他」直接输入。</summary>
    public static IReadOnlyList<int> Minutes { get; } = Enumerable.Range(0, 12).Select(index => index * 5).ToList();

    /// <summary>现在能选的最早、最晚时刻（都落在整分上）。</summary>
    public static (DateTimeOffset Earliest, DateTimeOffset Latest) Window(DateTimeOffset now)
    {
        var earliest = now.AddMinutes(BalloonBookingContractConstants.MinimumLeadMinutes);
        var latest = now.AddDays(BalloonBookingContractConstants.MaximumLeadDays);
        var floorEarliest = FloorToMinute(earliest);
        return (floorEarliest == earliest ? earliest : floorEarliest.AddMinutes(1), FloorToMinute(latest));
    }

    public static bool IsAllowed(DateTimeOffset pickupAt, DateTimeOffset now)
    {
        var (earliest, latest) = Window(now);
        return pickupAt >= earliest && pickupAt <= latest;
    }

    /// <summary>点「确认」时再核一次：选好以后填姓名电话又过了几分钟，仍然算数。</summary>
    public static bool IsSubmittable(DateTimeOffset pickupAt, DateTimeOffset now)
    {
        var (earliest, latest) = Window(now);
        return pickupAt >= earliest - SubmitGrace && pickupAt <= latest;
    }

    public static IReadOnlyList<DateOnly> Dates(DateTimeOffset now, string? timeZoneId)
    {
        var today = BalloonBookingTime.DateOf(now, timeZoneId);
        return Enumerable.Range(0, DayCount).Select(today.AddDays).ToList();
    }

    /// <summary>一开始停在今天；今天已经没有能选的钟点了（例如晚上 10 点半）就停在明天。</summary>
    public static BalloonPickupSelection Initial(DateTimeOffset now, string? timeZoneId)
    {
        var dates = Dates(now, timeZoneId);
        var first = dates.FirstOrDefault(date => IsDateEnabled(date, now, timeZoneId), dates[0]);
        return new BalloonPickupSelection(first, null, null);
    }

    public static BalloonPickupSelection SelectionOf(DateTimeOffset pickupAt, string? timeZoneId)
    {
        var local = BalloonBookingTime.ToStoreLocal(pickupAt, timeZoneId);
        return new BalloonPickupSelection(DateOnly.FromDateTime(local), local.Hour, local.Minute);
    }

    /// <summary>选全了才有时刻；夏令时跳过的钟点也没有。</summary>
    public static DateTimeOffset? ToTime(BalloonPickupSelection selection, string? timeZoneId) =>
        selection is { Hour: { } hour, Minute: { } minute }
            ? ToTime(selection.Date, hour, minute, timeZoneId)
            : null;

    public static bool IsMinuteEnabled(
        BalloonPickupSelection selection,
        int minute,
        DateTimeOffset now,
        string? timeZoneId) =>
        selection.Hour is { } hour &&
        ToTime(selection.Date, hour, minute, timeZoneId) is { } time &&
        IsAllowed(time, now);

    /// <summary>这个钟点里只要有一分钟能选就是亮的。</summary>
    public static bool IsHourEnabled(DateOnly date, int hour, DateTimeOffset now, string? timeZoneId)
    {
        if (ToTime(date, hour, 0, timeZoneId) is not { } start)
        {
            return false;
        }

        var (earliest, latest) = Window(now);
        return start <= latest && start.AddMinutes(59) >= earliest;
    }

    public static bool IsDateEnabled(DateOnly date, DateTimeOffset now, string? timeZoneId) =>
        Hours.Any(hour => IsHourEnabled(date, hour, now, timeZoneId));

    /// <summary>换日期：已经选好的钟点不变，在新的一天里不能选时才清掉重选。</summary>
    public static BalloonPickupSelection WithDate(
        BalloonPickupSelection selection,
        DateOnly date,
        DateTimeOffset now,
        string? timeZoneId)
    {
        if (selection.Hour is not { } hour)
        {
            return selection with { Date = date };
        }

        return IsHourEnabled(date, hour, now, timeZoneId)
            ? WithHour(selection with { Date = date }, hour, now, timeZoneId)
            : new BalloonPickupSelection(date, null, null);
    }

    /// <summary>换钟点：分钟能留就留；不能留或还没选，取 5 分一格里最早能选的，一格都不行才取最早能选的那一分钟。</summary>
    public static BalloonPickupSelection WithHour(
        BalloonPickupSelection selection,
        int hour,
        DateTimeOffset now,
        string? timeZoneId)
    {
        var next = selection with { Hour = hour };
        bool Enabled(int minute) => IsMinuteEnabled(next, minute, now, timeZoneId);
        if (selection.Minute is { } current && Enabled(current))
        {
            return next;
        }

        int? minute = null;
        foreach (var candidate in Minutes.Concat(Enumerable.Range(0, 60)))
        {
            if (Enabled(candidate))
            {
                minute = candidate;
                break;
            }
        }

        return next with { Minute = minute };
    }

    /// <summary>−10 分 / +10 分：可以跨小时、跨天；超出范围返回 null，按钮变灰。</summary>
    public static BalloonPickupSelection? Shift(
        BalloonPickupSelection selection,
        int minutes,
        DateTimeOffset now,
        string? timeZoneId)
    {
        if (ToTime(selection, timeZoneId) is not { } current)
        {
            return null;
        }

        var next = current.AddMinutes(minutes);
        return IsAllowed(next, now) ? SelectionOf(next, timeZoneId) : null;
    }

    private static DateTimeOffset? ToTime(DateOnly date, int hour, int minute, string? timeZoneId) =>
        BalloonBookingTime.FromStoreLocal(date.ToDateTime(new TimeOnly(hour, minute)), timeZoneId);

    private static DateTimeOffset FloorToMinute(DateTimeOffset time) =>
        time.AddTicks(-(time.UtcTicks % TimeSpan.TicksPerMinute));
}

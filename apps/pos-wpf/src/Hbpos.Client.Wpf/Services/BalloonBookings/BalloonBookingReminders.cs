using Hbpos.Contracts.BalloonBookings;

namespace Hbpos.Client.Wpf.Services;

/// <summary>一个预定要在哪些时刻提醒（纯逻辑，与大屏同一口径）。</summary>
public static class BalloonBookingReminders
{
    /// <summary>取货前 2 小时、1 小时、30 分钟各提醒一次。</summary>
    private static readonly TimeSpan[] Leads =
        [TimeSpan.FromMinutes(120), TimeSpan.FromMinutes(60), TimeSpan.FromMinutes(30)];

    /// <summary>离取货不到 35 分钟才登记的：改为提前 15 分钟提醒一次，否则刚打完单就会弹。</summary>
    private static readonly TimeSpan ShortNotice = TimeSpan.FromMinutes(35);
    private static readonly TimeSpan[] ShortNoticeLeads = [TimeSpan.FromMinutes(15)];

    public static IReadOnlyList<int> SnoozeMinutes { get; } = [5, 10, 15, 30];

    /// <summary>
    /// 要提醒的时刻，从早到晚。
    /// - 登记（或改时间）时已经错过的几次跳过；
    /// - 延后过的：延后到的那一刻算一次提醒，它之前的都跳过。
    /// </summary>
    public static IReadOnlyList<DateTimeOffset> Times(BalloonBookingDto booking)
    {
        if (booking.Status != BalloonBookingStatuses.Pending)
        {
            return [];
        }

        var planned = Times(booking.PickupAtUtc, booking.ScheduledAtUtc);
        return booking.SnoozedUntilUtc is { } snoozed
            ? [snoozed, .. planned.Where(time => time > snoozed)]
            : planned;
    }

    /// <summary>取货时间在 <paramref name="scheduledAt"/> 这一刻定下来时，会在哪些时刻提醒。</summary>
    public static IReadOnlyList<DateTimeOffset> Times(DateTimeOffset pickupAt, DateTimeOffset scheduledAt)
    {
        var leads = pickupAt - scheduledAt < ShortNotice ? ShortNoticeLeads : Leads;
        return leads.Select(lead => pickupAt - lead).Where(time => time > scheduledAt).ToList();
    }

    /// <summary>
    /// 已经到点的最近一次提醒；null = 还没到。没人处理就一直算到点。
    /// 收银机刚开机或刚联网时只补最近一次，不会连弹三个。
    /// </summary>
    public static DateTimeOffset? Current(BalloonBookingDto booking, DateTimeOffset now)
    {
        DateTimeOffset? current = null;
        foreach (var time in Times(booking))
        {
            if (time <= now)
            {
                current = time;
            }
        }

        return current;
    }

    /// <summary>
    /// 「延后」里的「下一次提醒」是几点：下一个还没到的提醒，没有了就是取货时间。
    /// 已经过了取货时间就没有下一次，返回 null。
    /// </summary>
    public static DateTimeOffset? Next(BalloonBookingDto booking, DateTimeOffset now)
    {
        foreach (var time in Times(booking))
        {
            if (time > now)
            {
                return time;
            }
        }

        return booking.PickupAtUtc > now ? booking.PickupAtUtc : null;
    }

    /// <summary>延后到这一刻行不行：取货前不能延过取货时间；过点后一次最多 30 分钟。与服务端同一口径。</summary>
    public static bool CanSnoozeUntil(BalloonBookingDto booking, DateTimeOffset until, DateTimeOffset now)
    {
        if (until <= now)
        {
            return false;
        }

        return now < booking.PickupAtUtc
            ? until <= booking.PickupAtUtc
            : until <= now.AddMinutes(BalloonBookingContractConstants.MaximumOverdueSnoozeMinutes);
    }
}

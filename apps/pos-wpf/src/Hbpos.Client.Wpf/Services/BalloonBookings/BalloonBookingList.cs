using Hbpos.Contracts.BalloonBookings;

namespace Hbpos.Client.Wpf.Services;

public enum BalloonBookingDayGroup
{
    Earlier,
    Today,
    Later
}

/// <summary>预定列表显示哪些、怎么分组（纯逻辑，与大屏同一口径）。</summary>
public static class BalloonBookingList
{
    /// <summary>电话至少输 3 位数字才拿去配，免得什么都匹配上；与服务端同一口径。</summary>
    private const int MinimumPhoneDigits = 3;

    /// <summary>
    /// 以服务器查到的为准，叠上本机更新的。
    /// - 本机还没传上去的操作、比查询结果更新的版本：用本机的，刚点完「已充好」不会又冒出来；
    /// - 断网（<paramref name="server"/> 为 null）：只有本机存着的。
    /// </summary>
    public static IReadOnlyList<BalloonBookingRecord> Merge(
        IReadOnlyList<BalloonBookingDto>? server,
        IReadOnlyList<BalloonBookingRecord> records,
        string status,
        string? keyword)
    {
        var merged = (server ?? []).ToDictionary(
            booking => booking.BookingGuid,
            booking => new BalloonBookingRecord(booking, BalloonBookingSyncState.Synced));
        foreach (var record in records)
        {
            var guid = record.Booking.BookingGuid;
            var localIsNewer = record.Sync != BalloonBookingSyncState.Synced ||
                (merged.TryGetValue(guid, out var fromServer)
                    ? record.Booking.Revision > fromServer.Booking.Revision
                    : server is null);
            if (!localIsNewer)
            {
                continue;
            }

            if (MatchesKeyword(record.Booking, keyword))
            {
                merged[guid] = record;
            }
            else
            {
                merged.Remove(guid);
            }
        }

        var visible = merged.Values.Where(record => record.Booking.Status == status);
        return (status == BalloonBookingStatuses.Pending
            ? visible.OrderBy(record => record.Booking.PickupAtUtc)
            : visible.OrderByDescending(record => record.Booking.PickupAtUtc)).ToList();
    }

    /// <summary>待充气的按「以前没处理的 / 今天 / 以后」分组；传入的已经按取货时间排好。</summary>
    public static IReadOnlyList<(BalloonBookingDayGroup Group, IReadOnlyList<BalloonBookingRecord> Records)> GroupByDay(
        IReadOnlyList<BalloonBookingRecord> records,
        DateTimeOffset now,
        string? timeZoneId)
    {
        var today = BalloonBookingTime.DateOf(now, timeZoneId);
        return records
            .GroupBy(record =>
            {
                var date = BalloonBookingTime.DateOf(record.Booking.PickupAtUtc, timeZoneId);
                return date == today
                    ? BalloonBookingDayGroup.Today
                    : date < today ? BalloonBookingDayGroup.Earlier : BalloonBookingDayGroup.Later;
            })
            .OrderBy(group => group.Key)
            .Select(group => (group.Key, (IReadOnlyList<BalloonBookingRecord>)group.ToList()))
            .ToList();
    }

    private static bool MatchesKeyword(BalloonBookingDto booking, string? value)
    {
        var keyword = value?.Trim() ?? string.Empty;
        if (keyword.Length == 0)
        {
            return true;
        }

        var digits = BalloonBookingForm.NormalizePhone(keyword);
        return booking.CustomerName.Contains(keyword, StringComparison.OrdinalIgnoreCase) ||
            booking.OrderNo.Contains(keyword, StringComparison.OrdinalIgnoreCase) ||
            (digits.Length >= MinimumPhoneDigits &&
             digits.All(char.IsAsciiDigit) &&
             booking.CustomerPhone.Contains(digits, StringComparison.Ordinal));
    }
}

using Hbpos.Api.Services;
using Hbpos.Contracts.BalloonBookings;

namespace Hbpos.Api.Tests;

/// <summary>
/// 内存里的预定仓储，按真实 SQL 的语义写：编号和「没取消的订单」唯一、更新比对 Revision、同一次点击只记一次。
/// 读取返回副本，服务改了手里的对象不会影响「库里」。
/// </summary>
internal sealed class FakeBalloonBookingRepository : IBalloonBookingRepository
{
    private readonly List<BalloonBookingRecord> rows = [];

    public List<(BalloonBookingRecord Booking, BalloonBookingEventWrite Write)> Events { get; } = [];
    public List<string> ProductCodes { get; } = [];
    public BalloonBookingSearchCriteria? LastSearch { get; private set; }
    public DateTime? LastPendingBefore { get; private set; }
    public Exception? PendingFailure { get; set; }

    /// <summary>在写入之前插一脚，用来造「读完到写入之间被别的收银机抢先」。</summary>
    public Action? BeforeWrite { get; set; }

    public BalloonBookingRecord Row(Guid bookingGuid) => rows.Single(row => row.BookingGuid == bookingGuid);

    public void Seed(BalloonBookingRecord row) => rows.Add(row);

    public Task<BalloonBookingRecord?> GetAsync(Guid bookingGuid, CancellationToken cancellationToken) =>
        Task.FromResult(Copy(rows.SingleOrDefault(row => row.BookingGuid == bookingGuid)));

    public Task<BalloonBookingRecord?> GetActiveByOrderAsync(string storeCode, Guid orderGuid, CancellationToken cancellationToken) =>
        Task.FromResult(Copy(Active(storeCode, orderGuid)));

    public Task<IReadOnlyList<BalloonBookingRecord>> GetPendingAsync(
        string storeCode,
        DateTime pickupBeforeUtc,
        CancellationToken cancellationToken)
    {
        if (PendingFailure is not null)
        {
            throw PendingFailure;
        }

        LastPendingBefore = pickupBeforeUtc;
        return Task.FromResult<IReadOnlyList<BalloonBookingRecord>>(rows
            .Where(row => row.StoreCode == storeCode
                          && row.Status == BalloonBookingStatuses.Pending
                          && row.PickupAtUtc < pickupBeforeUtc)
            .OrderBy(row => row.PickupAtUtc)
            .Select(row => Copy(row)!)
            .ToList());
    }

    public Task<IReadOnlyList<BalloonBookingRecord>> SearchAsync(
        BalloonBookingSearchCriteria criteria,
        CancellationToken cancellationToken)
    {
        LastSearch = criteria;
        return Task.FromResult<IReadOnlyList<BalloonBookingRecord>>(rows
            .Where(row => row.StoreCode == criteria.StoreCode)
            .Take(criteria.Take)
            .Select(row => Copy(row)!)
            .ToList());
    }

    public Task<bool> TryInsertAsync(BalloonBookingRecord booking, BalloonBookingEventWrite write, CancellationToken cancellationToken)
    {
        RunBeforeWrite();
        if (rows.Any(row => row.BookingGuid == booking.BookingGuid) || Active(booking.StoreCode, booking.OrderGuid) is not null)
        {
            return Task.FromResult(false);
        }

        rows.Add(booking with { });
        Events.Add((booking with { }, write));
        return Task.FromResult(true);
    }

    public Task<bool> TryUpdateAsync(
        BalloonBookingRecord booking,
        int expectedRevision,
        BalloonBookingEventWrite write,
        CancellationToken cancellationToken)
    {
        RunBeforeWrite();
        var index = rows.FindIndex(row => row.BookingGuid == booking.BookingGuid && row.Revision == expectedRevision);
        if (index < 0)
        {
            return Task.FromResult(false);
        }

        rows[index] = booking with { };
        Events.Add((booking with { }, write));
        return Task.FromResult(true);
    }

    public Task<bool> HasActionAsync(Guid bookingGuid, Guid actionGuid, CancellationToken cancellationToken) =>
        Task.FromResult(Events.Any(item => item.Booking.BookingGuid == bookingGuid && item.Write.ActionGuid == actionGuid));

    public async Task AppendEventAsync(BalloonBookingRecord booking, BalloonBookingEventWrite write, CancellationToken cancellationToken)
    {
        if (!await HasActionAsync(booking.BookingGuid, write.ActionGuid, cancellationToken))
        {
            Events.Add((booking, write));
        }
    }

    public Task<int> ClearPersonalDataAsync(DateTime pickupBeforeUtc, DateTime nowUtc, int take, CancellationToken cancellationToken) =>
        throw new NotSupportedException();

    public Task<IReadOnlyList<string>> GetInflationProductCodesAsync(CancellationToken cancellationToken) =>
        Task.FromResult<IReadOnlyList<string>>(ProductCodes.ToList());

    private BalloonBookingRecord? Active(string storeCode, Guid orderGuid) => rows.SingleOrDefault(row =>
        row.StoreCode == storeCode && row.OrderGuid == orderGuid && row.Status != BalloonBookingStatuses.Cancelled);

    private void RunBeforeWrite()
    {
        var action = BeforeWrite;
        BeforeWrite = null;
        action?.Invoke();
    }

    private static BalloonBookingRecord? Copy(BalloonBookingRecord? row) => row is null ? null : row with { };
}

internal sealed class BalloonBookingClock(DateTimeOffset now) : TimeProvider
{
    public DateTimeOffset Now { get; set; } = now;

    public override DateTimeOffset GetUtcNow() => Now;
}

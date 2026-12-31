using Hbpos.Contracts.BalloonBookings;

namespace Hbpos.Client.Wpf.Services;

/// <summary>一条预定和服务器的同步情况。</summary>
public enum BalloonBookingSyncState
{
    /// <summary>和服务器一致。</summary>
    Synced,

    /// <summary>有操作还没传上去。</summary>
    Pending,

    /// <summary>服务器不收，需要店员处理。</summary>
    Rejected
}

/// <summary>界面看到的一条预定。预定内容直接用接口契约，时间一律 UTC。</summary>
public sealed record BalloonBookingRecord(BalloonBookingDto Booking, BalloonBookingSyncState Sync);

public sealed record BalloonBookingCashier(string Id, string Name);

/// <summary>可以登记充气的一张已付款订单。</summary>
public sealed record BalloonBookingOrder(
    Guid OrderGuid,
    // 小票条码上的 8 位短单号。
    string OrderNo,
    DateTimeOffset SoldAt,
    decimal Total,
    IReadOnlyList<BalloonBookingItemDto> Items);

public static class BalloonBookingItems
{
    /// <summary>
    /// 要充气的商品和其他商品分开。
    /// 扫小票登记的订单可能一件都不在清单里（清单还没更新）：这时全部当作要充气的，不能写「要充 0 件」。
    /// </summary>
    public static (IReadOnlyList<BalloonBookingItemDto> Inflation, IReadOnlyList<BalloonBookingItemDto> Others) Split(
        IReadOnlyList<BalloonBookingItemDto> items,
        Func<string, bool> isInflationItem)
    {
        var inflation = items.Where(item => isInflationItem(item.ProductCode)).ToList();
        return inflation.Count == 0
            ? (items, [])
            : (inflation, items.Where(item => !isInflationItem(item.ProductCode)).ToList());
    }

    public static decimal Quantity(IEnumerable<BalloonBookingItemDto> items) => items.Sum(item => item.Quantity);

    /// <summary>数量：整数不带小数点，其余最多 3 位。</summary>
    public static string FormatQuantity(decimal quantity) =>
        quantity.ToString("0.###", System.Globalization.CultureInfo.InvariantCulture);
}

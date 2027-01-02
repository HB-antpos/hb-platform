using BlazorApp.Api.Features.Packing;
using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Features.StoreInventory.Stocktake;

/// <summary>「本店存放」的一只箱里，一个商品的那一行（同一只箱同一个商品只有一行）。</summary>
/// <param name="ChildQuantities">套装分到各子项的件数，只由 <see cref="PackSetChildren"/> 解读。</param>
internal sealed record StoredCartonItem(string ProductCode, int Quantity, string? ChildQuantities);

internal readonly record struct StoredQuantity(decimal Quantity, int CartonCount);

/// <summary>
/// 「本店存放」的箱里有什么（方案 3.5：存放的箱不用数，按打包记录自动算进实盘）。只读，只有这一处读打包表。
/// 本店存放 = 所属地点是本店、已封箱、没发出去，而且是本店自己封的：
/// 正在装的箱不算，货多半还在货架上；签收来的箱也不算，到店多半马上拆开上架，箱的记录却一直留着，算进去每盘一次就多加一遍。
/// 签收之后本店又重新封过的（封箱晚于签收）算：里面有什么是本店自己装的。
/// 套装装箱时分了子项的按子项算，没分的按整套算（每个子项各这么多），和调货流水同一个口径。
/// </summary>
internal sealed class StoreStockCartonReader(ISqlSugarClient db)
{
    public async Task<StoredCartons> LoadAsync(string storeCode, IReadOnlyCollection<string> productCodes)
    {
        var items = new List<StoredCartonItem>();
        foreach (var chunk in productCodes.Chunk(StoreInventoryReader.CodesPerQuery))
        {
            var codes = chunk.ToList();
            var rows = await db.Queryable<PackCartonItem>()
                .InnerJoin<PackCarton>((item, carton) => item.CartonGUID == carton.CartonGUID)
                .Where((item, carton) =>
                    carton.OwnerCode == storeCode
                    && carton.Status == PackCartonStatuses.Sealed
                    && (carton.ReceivedAtUtc == null || carton.SealedAtUtc > carton.ReceivedAtUtc)
                    && item.Quantity > 0
                    && codes.Contains(item.ProductCode))
                .Select((item, carton) => new { item.ProductCode, item.Quantity, item.ChildQuantities })
                .ToListAsync();
            items.AddRange(rows.Select(row => new StoredCartonItem(row.ProductCode, row.Quantity, row.ChildQuantities)));
        }
        return new StoredCartons(items);
    }

    /// <summary>整家店一共几箱、几件。</summary>
    public async Task<StoredQuantity> SummarizeAsync(string storeCode)
    {
        var cartons = await db.Queryable<PackCarton>()
            .Where(carton =>
                carton.OwnerCode == storeCode
                && carton.Status == PackCartonStatuses.Sealed
                && (carton.ReceivedAtUtc == null || carton.SealedAtUtc > carton.ReceivedAtUtc))
            .CountAsync();
        var quantity = await db.Queryable<PackCartonItem>()
            .InnerJoin<PackCarton>((item, carton) => item.CartonGUID == carton.CartonGUID)
            .Where((item, carton) =>
                carton.OwnerCode == storeCode
                && carton.Status == PackCartonStatuses.Sealed
                && (carton.ReceivedAtUtc == null || carton.SealedAtUtc > carton.ReceivedAtUtc))
            .SumAsync((item, carton) => item.Quantity);
        return new StoredQuantity(quantity, cartons);
    }
}

internal sealed class StoredCartons(IEnumerable<StoredCartonItem> items)
{
    private readonly ILookup<string, StoredCartonItem> _items = items.ToLookup(item => item.ProductCode, StringComparer.OrdinalIgnoreCase);

    /// <summary>这一格在箱里的件数，录数量时自动加进去。</summary>
    public StoredQuantity ForSlot(StockProduct product, string setCodeId) =>
        Sum(_items[product.ProductCode]
            .SelectMany(item => PackSetChildren.Spread(product.SlotCodes, item.Quantity, item.ChildQuantities))
            .Where(slot => string.Equals(slot.Key, setCodeId, StringComparison.OrdinalIgnoreCase))
            .Select(slot => slot.Value));

    /// <summary>整个商品在箱里的件数，照装箱时记的：套装的一整套算 1 件。只给人看，套装不拿它算库存。</summary>
    public StoredQuantity ForProduct(StockProduct product) => Sum(_items[product.ProductCode].Select(item => item.Quantity));

    /// <summary>每个数来自一只箱。</summary>
    private static StoredQuantity Sum(IEnumerable<int> quantities) =>
        quantities.Aggregate(default(StoredQuantity), (sum, quantity) => new(sum.Quantity + quantity, sum.CartonCount + 1));
}

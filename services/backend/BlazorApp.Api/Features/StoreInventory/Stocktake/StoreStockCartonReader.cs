using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Features.StoreInventory.Stocktake;

/// <param name="SetCodeId">套装是哪个子项；分不清的、不是套装的为空串。</param>
internal sealed record StoredCartonItem(string ProductCode, string SetCodeId, decimal Quantity, int CartonCount);

internal readonly record struct StoredQuantity(decimal Quantity, int CartonCount);

/// <summary>
/// 「本店存放」的箱里有什么（方案 3.5：存放的箱不用数，按打包记录自动算进实盘）。只读，只有这一处读打包表。
/// 本店存放 = 所属地点是本店、已封箱、没发出去；正在装的箱不算，货多半还在货架上。
/// 现在的箱内明细只记到主商品，套装分不出是哪个子项：<see cref="StoredCartonItem.SetCodeId"/> 一律是空串，由盘点人填。
/// 打包明细加了子项之后，只要在 <see cref="LoadAsync"/> 里把子项编号带出来，后面就会自动算进那个子项。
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
                    && item.Quantity > 0
                    && codes.Contains(item.ProductCode))
                .GroupBy((item, carton) => item.ProductCode)
                .Select((item, carton) => new
                {
                    item.ProductCode,
                    Quantity = SqlFunc.AggregateSum(item.Quantity),
                    CartonCount = SqlFunc.AggregateDistinctCount(item.CartonGUID),
                })
                .ToListAsync();
            items.AddRange(rows.Select(row => new StoredCartonItem(row.ProductCode, string.Empty, row.Quantity, row.CartonCount)));
        }
        return new StoredCartons(items);
    }

    /// <summary>整家店一共几箱、几件。</summary>
    public async Task<StoredQuantity> SummarizeAsync(string storeCode)
    {
        var cartons = await db.Queryable<PackCarton>()
            .Where(carton => carton.OwnerCode == storeCode && carton.Status == PackCartonStatuses.Sealed)
            .CountAsync();
        var quantity = await db.Queryable<PackCartonItem>()
            .InnerJoin<PackCarton>((item, carton) => item.CartonGUID == carton.CartonGUID)
            .Where((item, carton) => carton.OwnerCode == storeCode && carton.Status == PackCartonStatuses.Sealed)
            .SumAsync((item, carton) => item.Quantity);
        return new StoredQuantity(quantity, cartons);
    }
}

internal sealed class StoredCartons(IEnumerable<StoredCartonItem> items)
{
    private readonly ILookup<string, StoredCartonItem> _items = items.ToLookup(item => item.ProductCode, StringComparer.OrdinalIgnoreCase);

    /// <summary>这一格在箱里的件数，录数量时自动加进去。套装里分不清子项的不在内。</summary>
    public StoredQuantity ForSlot(StockProduct product, string setCodeId) =>
        Sum(_items[product.ProductCode].Where(item =>
            !product.IsSet || (item.SetCodeId.Length > 0 && string.Equals(item.SetCodeId, setCodeId, StringComparison.OrdinalIgnoreCase))));

    /// <summary>整个商品在箱里的件数；套装里包括分不清是哪个子项的。</summary>
    public StoredQuantity ForProduct(StockProduct product) => Sum(_items[product.ProductCode]);

    private static StoredQuantity Sum(IEnumerable<StoredCartonItem> items) =>
        items.Aggregate(default(StoredQuantity), (sum, item) => new(sum.Quantity + item.Quantity, sum.CartonCount + item.CartonCount));
}

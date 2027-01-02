using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Features.StoreInventory;

/// <summary>
/// 一格库存的进货价：判断盘点差异算不算「差得多」、自用损耗按金额统计时用。本店的价优先，本店没有的用主档的。
/// 只在服务端用；给人看金额之前要先看 <see cref="StoreInventoryOperator.CanSeeCost"/>。
/// </summary>
internal sealed class StockUnitCosts(ISqlSugarClient db)
{
    /// <returns>按 <see cref="StockSlotKey"/> 取；没录进货价（或录成 0）的不在里面。</returns>
    public async Task<Dictionary<string, decimal>> LoadAsync(string storeCode, IReadOnlyCollection<StockProduct> products)
    {
        var result = new Dictionary<string, decimal>(StockSlotKey.Comparer);
        foreach (var chunk in products.Chunk(StoreInventoryReader.CodesPerQuery))
        {
            var codes = chunk.Select(product => product.ProductCode).ToList();
            var masterCosts = (await db.Queryable<Product>()
                .Where(product => !product.IsDeleted && product.ProductCode != null && codes.Contains(product.ProductCode))
                .Select(product => new { product.ProductCode, product.PurchasePrice })
                .ToListAsync())
                .ToLookup(product => product.ProductCode!, product => product.PurchasePrice, StringComparer.OrdinalIgnoreCase);
            var storeCosts = (await db.Queryable<StoreRetailPrice>()
                .Where(price => price.StoreCode == storeCode && !price.IsDeleted && price.IsActive
                    && price.ProductCode != null && codes.Contains(price.ProductCode))
                .Select(price => new { price.ProductCode, price.PurchasePrice, price.UpdatedAt })
                .ToListAsync())
                .OrderByDescending(price => price.UpdatedAt)
                .ToLookup(price => price.ProductCode!, price => price.PurchasePrice, StringComparer.OrdinalIgnoreCase);
            var children = await LoadChildCostsAsync(storeCode, chunk.Where(product => product.IsSet).ToList());
            foreach (var product in chunk)
            {
                var whole = FirstPositive(storeCosts[product.ProductCode].Concat(masterCosts[product.ProductCode]));
                if (!product.IsSet)
                {
                    Add(product.ProductCode, string.Empty, whole);
                    continue;
                }
                foreach (var child in product.Children)
                {
                    // 子项自己没录进货价的，按整套的价平分。
                    Add(product.ProductCode, child.SetCodeId, FirstPositive(children[child.SetProductCode]) ?? whole / product.Children.Count);
                }
            }
        }
        return result;

        void Add(string productCode, string setCodeId, decimal? cost)
        {
            if (cost is { } value)
            {
                result[StockSlotKey.Of(productCode, setCodeId)] = Math.Round(value, 4, MidpointRounding.AwayFromZero);
            }
        }
    }

    /// <summary>套装子项的进货价，先本店、后主档；按子项的商品编码取。</summary>
    private async Task<ILookup<string, decimal?>> LoadChildCostsAsync(string storeCode, IReadOnlyCollection<StockProduct> sets)
    {
        if (sets.Count == 0)
        {
            return Array.Empty<string>().ToLookup(code => code, _ => (decimal?)null);
        }
        var codes = sets.Select(product => product.ProductCode).ToList();
        var storeCosts = await db.Queryable<StoreMultiCodeProduct>()
            .Where(price => price.StoreCode == storeCode && !price.IsDeleted && price.IsActive
                && price.MultiCodeProductCode != null
                && price.ProductCode != null && codes.Contains(price.ProductCode))
            .Select(price => new { Code = price.MultiCodeProductCode, Cost = price.PurchasePrice, price.UpdatedAt })
            .ToListAsync();
        var masterCosts = await db.Queryable<ProductSetCode>()
            .Where(code => !code.IsDeleted && code.IsActive && codes.Contains(code.ProductCode))
            .Select(code => new { Code = code.SetProductCode, Cost = code.SetPurchasePrice })
            .ToListAsync();
        return storeCosts
            .OrderByDescending(price => price.UpdatedAt)
            .Select(price => (Code: price.Code!, price.Cost))
            .Concat(masterCosts.Select(price => (price.Code, price.Cost)))
            .ToLookup(price => price.Code, price => price.Cost, StringComparer.OrdinalIgnoreCase);
    }

    private static decimal? FirstPositive(IEnumerable<decimal?> costs) => costs.FirstOrDefault(cost => cost > 0m);
}

using BlazorApp.Shared.Helper;
using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Features.StoreInventory.Reorder;

/// <summary>订货推荐要看的商品档案。</summary>
/// <param name="SupplierCode">本地供应商编码（Product.LocalSupplierCode）；没填的是空串。</param>
/// <param name="IsActive">主档在用。停用的不推荐。</param>
/// <param name="IsWarehouseProduct">仓库商品档案里有它。</param>
/// <param name="IsWarehouseListed">仓库在供货；下架、暂停供货的不推荐（订货购物车也加不进去）。</param>
/// <param name="ArchiveMinOrderQuantity">仓库档案里填的最小订货量。</param>
internal sealed record ReorderProduct(
    string ProductCode,
    string SupplierCode,
    bool IsActive,
    DateTime CreatedAt,
    bool IsOpenItem,
    decimal? PurchasePrice,
    decimal? RetailPrice,
    bool IsWarehouseProduct,
    bool IsWarehouseListed,
    int? ArchiveMinOrderQuantity
)
{
    /// <summary>
    /// 能不能出现在订货推荐和别店好卖里：主档在用、不是无码商品；仓库档案里有它的要仓库还在供货；
    /// 供应商写的是仓库、仓库档案里却没有它的订不了（订货购物车里找不到）。
    /// </summary>
    public bool IsOrderable =>
        IsActive
        && !IsOpenItem
        && (!IsWarehouseProduct || IsWarehouseListed)
        && (IsWarehouseProduct || !StoreReorderRules.IsWarehouse(SupplierCode));
}

/// <summary>一个商品在一家店的进货价和零售价。</summary>
internal sealed record ReorderPrice(decimal? PurchasePrice, decimal? RetailPrice);

/// <summary>订货推荐读商品档案的地方：供应商、是否在用、仓库是否在供货、价格、套装有几个子项。</summary>
internal sealed class StoreReorderProductReader(ISqlSugarClient db)
{
    /// <summary>主档里没有（或已删除）的商品编码不会出现在结果里。</summary>
    public async Task<Dictionary<string, ReorderProduct>> LoadAsync(IEnumerable<string?> productCodes)
    {
        var result = new Dictionary<string, ReorderProduct>(StringComparer.OrdinalIgnoreCase);
        foreach (var chunk in StoreInventoryReader.DistinctCodes(productCodes).Chunk(StoreInventoryReader.CodesPerQuery))
        {
            var codes = chunk.ToList();
            var products = await db.Queryable<Product>()
                .Where(product => !product.IsDeleted && product.ProductCode != null && codes.Contains(product.ProductCode))
                .Select(product => new
                {
                    product.ProductCode,
                    product.LocalSupplierCode,
                    product.IsActive,
                    product.CreatedAt,
                    product.ItemNumber,
                    product.Barcode,
                    product.ProductName,
                    product.PurchasePrice,
                    product.RetailPrice,
                })
                .ToListAsync();
            var warehouse = (await db.Queryable<WarehouseProduct>()
                .Where(item => !item.IsDeleted && codes.Contains(item.ProductCode))
                .Select(item => new { item.ProductCode, item.IsActive, item.MinOrderQuantity })
                .ToListAsync())
                .GroupBy(item => item.ProductCode.Trim(), StringComparer.OrdinalIgnoreCase)
                .ToDictionary(group => group.Key, group => group.First(), StringComparer.OrdinalIgnoreCase);

            foreach (var product in products)
            {
                var code = product.ProductCode!.Trim();
                var archive = warehouse.GetValueOrDefault(code);
                result[code] = new ReorderProduct(
                    code,
                    product.LocalSupplierCode?.Trim() ?? string.Empty,
                    product.IsActive,
                    product.CreatedAt,
                    StoreInventoryReader.IsOpenItem(product.Barcode)
                        || StoreInventoryReader.IsOpenItem(product.ItemNumber)
                        || StoreInventoryReader.IsOpenItem(product.ProductName),
                    product.PurchasePrice,
                    product.RetailPrice,
                    archive != null,
                    archive?.IsActive ?? false,
                    archive?.MinOrderQuantity);
            }
        }
        return result;
    }

    /// <summary>
    /// 套装有几个子项；不是套装的（含一品多码、只有 1 个子项的）不在结果里。
    /// 判断交给 <see cref="ProductSetStructure.ResolveChildren"/>，和库存、收银记销量是同一份。
    /// </summary>
    public async Task<Dictionary<string, int>> LoadSetChildCountsAsync(IReadOnlyCollection<string> productCodes)
    {
        var result = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        foreach (var chunk in StoreInventoryReader.DistinctCodes(productCodes).Chunk(StoreInventoryReader.CodesPerQuery))
        {
            var codes = chunk.ToList();
            var rows = await db.Queryable<ProductSetCode>()
                .InnerJoin<Product>((code, product) => code.ProductCode == product.ProductCode)
                .Where((code, product) => !code.IsDeleted && code.IsActive && !product.IsDeleted && codes.Contains(code.ProductCode))
                .Select((code, product) => new SetCodeRow
                {
                    ProductCode = code.ProductCode,
                    ProductType = product.ProductType,
                    SetType = code.SetType,
                    SetCodeId = code.SetCodeId,
                })
                .ToListAsync();
            foreach (var group in rows.GroupBy(row => row.ProductCode.Trim(), StringComparer.OrdinalIgnoreCase))
            {
                var children = ProductSetStructure.ResolveChildren(
                    group.First().ProductType, group, row => row.SetType, _ => null, row => row.SetCodeId);
                if (children.Count > 0)
                {
                    result[group.Key] = children.Count;
                }
            }
        }
        return result;
    }

    /// <summary>
    /// 这家店自己下架了的商品：分店价表里有它，但没有一行在用。店里决定不卖了的不再推荐，剩下的库存卖完为止。
    /// 价表里根本没有它的不算（从没进过这家店的商品，正是「别店好卖」要找的）。
    /// </summary>
    public async Task<HashSet<string>> LoadStoreDelistedAsync(string storeCode, IEnumerable<string?> productCodes)
    {
        var active = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var known = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var chunk in StoreInventoryReader.DistinctCodes(productCodes).Chunk(StoreInventoryReader.CodesPerQuery))
        {
            var codes = chunk.ToList();
            var rows = await db.Queryable<StoreRetailPrice>()
                .Where(price => price.StoreCode == storeCode && !price.IsDeleted
                    && price.ProductCode != null && codes.Contains(price.ProductCode))
                .Select(price => new { price.ProductCode, price.IsActive })
                .ToListAsync();
            foreach (var row in rows)
            {
                var code = row.ProductCode!.Trim();
                known.Add(code);
                if (row.IsActive)
                {
                    active.Add(code);
                }
            }
        }
        known.ExceptWith(active);
        return known;
    }

    /// <summary>
    /// 这家店价表里的进货价和零售价；价表里没有的回到主档。价表没有唯一约束，同一个商品有几行时用最近改过的那行。
    /// </summary>
    public async Task<Dictionary<string, ReorderPrice>> LoadPricesAsync(
        string storeCode, IReadOnlyDictionary<string, ReorderProduct> products)
    {
        var result = new Dictionary<string, ReorderPrice>(StringComparer.OrdinalIgnoreCase);
        var updatedAt = new Dictionary<string, DateTime>(StringComparer.OrdinalIgnoreCase);
        foreach (var chunk in products.Keys.Chunk(StoreInventoryReader.CodesPerQuery))
        {
            var codes = chunk.ToList();
            var rows = await db.Queryable<StoreRetailPrice>()
                .Where(price => price.StoreCode == storeCode && price.IsActive && !price.IsDeleted
                    && price.ProductCode != null && codes.Contains(price.ProductCode))
                .Select(price => new { price.ProductCode, price.PurchasePrice, price.StoreRetailPriceValue, price.UpdatedAt })
                .ToListAsync();
            foreach (var row in rows)
            {
                var code = row.ProductCode!.Trim();
                var changedAt = row.UpdatedAt ?? DateTime.MinValue;
                if (updatedAt.TryGetValue(code, out var known) && known >= changedAt)
                {
                    continue;
                }
                updatedAt[code] = changedAt;
                result[code] = new ReorderPrice(row.PurchasePrice, row.StoreRetailPriceValue);
            }
        }
        foreach (var product in products.Values)
        {
            var store = result.GetValueOrDefault(product.ProductCode);
            result[product.ProductCode] = new ReorderPrice(
                store?.PurchasePrice ?? product.PurchasePrice, store?.RetailPrice ?? product.RetailPrice);
        }
        return result;
    }
}

/// <summary>SqlSugar 的查询结果要落在有无参构造的类上。</summary>
public sealed class SetCodeRow
{
    public string ProductCode { get; set; } = string.Empty;
    public int? ProductType { get; set; }
    public int SetType { get; set; }
    public string SetCodeId { get; set; } = string.Empty;
}

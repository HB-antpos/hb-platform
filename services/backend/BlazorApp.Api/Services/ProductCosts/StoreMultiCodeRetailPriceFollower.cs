using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Services.ProductCosts;

/// <summary>
/// 一品多码（SetType=2）分店售价跟随本店主商品售价。
/// 收银扫多码条码时直接取分店多码行的价格，不会回头看主价；因此凡是新增多码、改多码价、改分店主价的入口，
/// 写完后都要调用这里，否则同一件商品扫主码和扫多码会卖出两个价。
/// 套装子项各自单独定价，绝不跟随：除 SetType=1 外，主商品是套装（ProductType=1）的也一律排除，
/// 因为历史上有套装子项被误标成 SetType=2，跟随会把小件价拉成整套价。
/// 只处理调用方传入的「分店 + 商品」，不提供「全部商品」入口；也不要放进成本重算服务，
/// 那里会被 HQ 全量 / 增量同步调用，等于未经确认批量改售价。
/// </summary>
internal static class StoreMultiCodeRetailPriceFollower
{
    private const int MultiCodeSetType = 2;
    private const int SetProductType = 1;
    private const int QueryBatchSize = 500;
    private const int UpdateBatchSize = 200;

    /// <summary>
    /// 按精确的「分店 + 商品」组跟随；<paramref name="childCodes"/> 不为空时只处理这些多码商品编码。
    /// 分店没有有效主价时保留原多码价，不写空值或 0。
    /// </summary>
    /// <returns>实际改写的分店多码行数。</returns>
    internal static async Task<int> FollowAsync(
        ISqlSugarClient db,
        IEnumerable<(string? StoreCode, string? ProductCode)> storeProducts,
        string? updatedBy,
        IEnumerable<string?>? childCodes = null
    )
    {
        var groups = storeProducts
            .Where(group =>
                !string.IsNullOrWhiteSpace(group.StoreCode)
                && !string.IsNullOrWhiteSpace(group.ProductCode)
            )
            .Select(group => (
                StoreCode: group.StoreCode!.Trim(),
                ProductCode: group.ProductCode!.Trim()
            ))
            .ToList();
        var groupKeys = groups
            .Select(group => BuildKey(group.StoreCode, group.ProductCode))
            .ToHashSet(StringComparer.OrdinalIgnoreCase);
        var childCodeSet = childCodes == null ? null : NormalizeCodes(childCodes);
        if (groupKeys.Count == 0 || childCodeSet is { Count: 0 })
        {
            return 0;
        }

        var storeCodes = NormalizeCodes(groups.Select(group => group.StoreCode)).ToList();
        var updatedRows = 0;
        foreach (
            var productBatch in NormalizeCodes(groups.Select(group => group.ProductCode))
                .Chunk(QueryBatchSize)
        )
        {
            updatedRows += await FollowBatchAsync(
                db,
                productBatch.ToList(),
                storeCodes,
                groupKeys,
                childCodeSet,
                updatedBy
            );
        }

        return updatedRows;
    }

    /// <summary>
    /// 商品 × 分店整组跟随；<paramref name="storeCodes"/> 为 null 表示这些商品的全部分店。
    /// </summary>
    /// <returns>实际改写的分店多码行数。</returns>
    internal static async Task<int> FollowProductsAsync(
        ISqlSugarClient db,
        IEnumerable<string?> productCodes,
        IEnumerable<string?>? storeCodes,
        string? updatedBy
    )
    {
        var storeCodeList = storeCodes == null ? null : NormalizeCodes(storeCodes).ToList();
        if (storeCodeList is { Count: 0 })
        {
            return 0;
        }

        var updatedRows = 0;
        foreach (var productBatch in NormalizeCodes(productCodes).Chunk(QueryBatchSize))
        {
            updatedRows += await FollowBatchAsync(
                db,
                productBatch.ToList(),
                storeCodeList,
                groupKeys: null,
                childCodes: null,
                updatedBy
            );
        }

        return updatedRows;
    }

    private static async Task<int> FollowBatchAsync(
        ISqlSugarClient db,
        List<string> productCodes,
        List<string>? storeCodes,
        HashSet<string>? groupKeys,
        HashSet<string>? childCodes,
        string? updatedBy
    )
    {
        var relations = await db.Queryable<ProductSetCode>()
            .Where(row => productCodes.Contains(row.ProductCode) && !row.IsDeleted)
            .Select(row => new { row.ProductCode, row.SetProductCode, row.SetType })
            .ToListAsync();
        // 同一子码同时存在套装与多码关系时归属不明，按单独定价处理，宁可不动。
        var multiCodeKeys = relations
            .Where(row => !string.IsNullOrWhiteSpace(row.SetProductCode))
            .GroupBy(
                row => BuildKey(row.ProductCode, row.SetProductCode),
                StringComparer.OrdinalIgnoreCase
            )
            .Where(group => group.All(row => row.SetType == MultiCodeSetType))
            .Select(group => group.Key)
            .ToHashSet(StringComparer.OrdinalIgnoreCase);
        if (multiCodeKeys.Count == 0)
        {
            return 0;
        }

        var setProductCodes = NormalizeCodes(
            await db.Queryable<Product>()
                .Where(row =>
                    row.ProductCode != null
                    && productCodes.Contains(row.ProductCode)
                    && row.ProductType == SetProductType
                )
                .Select(row => row.ProductCode)
                .ToListAsync()
        );

        var mainPriceQuery = db.Queryable<StoreRetailPrice>()
            .Where(row =>
                row.StoreCode != null
                && row.ProductCode != null
                && productCodes.Contains(row.ProductCode)
                && !row.IsDeleted
            );
        var multiCodeQuery = db.Queryable<StoreMultiCodeProduct>()
            .Where(row =>
                row.StoreCode != null
                && row.ProductCode != null
                && row.MultiCodeProductCode != null
                && productCodes.Contains(row.ProductCode)
                && !row.IsDeleted
            );
        if (storeCodes != null)
        {
            mainPriceQuery = mainPriceQuery.Where(row => storeCodes.Contains(row.StoreCode!));
            multiCodeQuery = multiCodeQuery.Where(row => storeCodes.Contains(row.StoreCode!));
        }

        // 同店同商品若有历史重复行，取启用且最近更新的一条，与收银端选主价的口径一致。
        var mainPrices = (await mainPriceQuery.ToListAsync())
            .GroupBy(
                row => BuildKey(row.StoreCode, row.ProductCode),
                StringComparer.OrdinalIgnoreCase
            )
            .ToDictionary(
                group => group.Key,
                group => group
                    .OrderByDescending(row => row.IsActive)
                    .ThenByDescending(row => row.UpdatedAt ?? row.CreatedAt)
                    .First()
                    .StoreRetailPriceValue,
                StringComparer.OrdinalIgnoreCase
            );

        var now = DateTime.UtcNow;
        var changedRows = new List<StoreMultiCodeProduct>();
        foreach (var row in await multiCodeQuery.ToListAsync())
        {
            var groupKey = BuildKey(row.StoreCode, row.ProductCode);
            if (
                setProductCodes.Contains(row.ProductCode!.Trim())
                || !multiCodeKeys.Contains(BuildKey(row.ProductCode, row.MultiCodeProductCode))
                || (groupKeys != null && !groupKeys.Contains(groupKey))
                || (childCodes != null && !childCodes.Contains(row.MultiCodeProductCode!.Trim()))
                || !mainPrices.TryGetValue(groupKey, out var mainPrice)
                || mainPrice is not > 0m
                || row.MultiCodeRetailPrice == mainPrice
            )
            {
                continue;
            }

            row.MultiCodeRetailPrice = mainPrice;
            row.UpdatedAt = now;
            row.UpdatedBy = updatedBy;
            changedRows.Add(row);
        }

        // 只写售价和审计列，成本、折扣、启用状态等仍归各自的入口负责。
        foreach (var chunk in changedRows.Chunk(UpdateBatchSize))
        {
            await db.Updateable(chunk.ToList())
                .UpdateColumns(row => new
                {
                    row.MultiCodeRetailPrice,
                    row.UpdatedAt,
                    row.UpdatedBy,
                })
                .ExecuteCommandAsync();
        }

        return changedRows.Count;
    }

    private static HashSet<string> NormalizeCodes(IEnumerable<string?> codes) =>
        codes
            .Where(code => !string.IsNullOrWhiteSpace(code))
            .Select(code => code!.Trim())
            .ToHashSet(StringComparer.OrdinalIgnoreCase);

    private static string BuildKey(string? left, string? right) =>
        $"{left?.Trim()}\u0001{right?.Trim()}";
}

using BlazorApp.Api.Utils;
using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Features.StoreInventory;

/// <summary>一个码认到的商品，以及是它的哪一格库存。</summary>
/// <param name="SetCodeId">套装子项编号；不是套装的为空串；扫到的是套装主码、要由人选子项的为 null。</param>
/// <param name="IsCaseCode">靠外箱箱码换算认出来的：数量仍按件数录。</param>
internal sealed record StockCodeMatch(StockProduct Product, string? SetCodeId, bool IsCaseCode = false);

/// <summary>
/// 扫到或手输的码 → 商品和库存格，盘点、自用损耗共用。顺序和扫码打包一致（PackingService.FindProductsByCodeAsync）：
/// 主档的条码 / 货号 / 商品编码 → 前导 0 的另一种写法 → 套装子项和多码的码 → 本店自己设的多码 → 外箱箱码。
/// 打包只要认出主商品，这里还要认出是套装的哪个子项，所以单独一份。
/// </summary>
internal sealed class StockCodeFinder(ISqlSugarClient db)
{
    private const int MaxMatches = 10;
    private readonly StoreInventoryReader _reader = new(db);

    /// <summary>认不出返回空；对应几个商品的都返回，由人选。无码商品也在里面，由调用方按 IsOpenItem 拒绝。</summary>
    public async Task<IReadOnlyList<StockCodeMatch>> FindAsync(string storeCode, string? scannedCode)
    {
        var code = scannedCode?.Trim();
        if (string.IsNullOrEmpty(code))
        {
            return [];
        }
        // iOS 相机会把 0 开头的 EAN-13 去成 12 位：原样没有结果才试另一种写法，生产里有两种写法分属两个商品的。
        var variant = BarcodeVariants.GetLeadingZeroVariant(code);
        string[] spellings = variant == null ? [code] : [code, variant];
        foreach (var find in new Func<string, Task<IReadOnlyList<StockCodeMatch>>>[]
        {
            FindMainCodeAsync, FindSubCodeAsync, spelling => FindStoreCodeAsync(storeCode, spelling),
        })
        {
            foreach (var spelling in spellings)
            {
                if (await find(spelling) is { Count: > 0 } matches)
                {
                    return matches;
                }
            }
        }
        // 箱码只比条码，不比货号，免得纯数字的货号误撞。
        foreach (var itemBarcode in BarcodeVariants.GetCaseCodeItemBarcodes(code))
        {
            var codes = await db.Queryable<Product>()
                .Where(product => !product.IsDeleted && product.Barcode == itemBarcode && product.ProductCode != null)
                .Take(MaxMatches)
                .Select(product => product.ProductCode)
                .ToListAsync();
            if (await ToMainMatchesAsync(codes) is { Count: > 0 } matches)
            {
                return matches.Select(match => match with { IsCaseCode = true }).ToList();
            }
        }
        return [];
    }

    /// <summary>主码。套装的主码分不出是哪个子项（它同时也是某个子项的码时也一样），由人选。</summary>
    private async Task<IReadOnlyList<StockCodeMatch>> FindMainCodeAsync(string code) =>
        await ToMainMatchesAsync(await db.Queryable<Product>()
            .Where(product => !product.IsDeleted && product.ProductCode != null
                && (product.Barcode == code || product.ItemNumber == code || product.ProductCode == code))
            .Take(MaxMatches)
            .Select(product => product.ProductCode)
            .ToListAsync());

    private async Task<IReadOnlyList<StockCodeMatch>> ToMainMatchesAsync(IReadOnlyCollection<string?> productCodes)
    {
        var products = await _reader.LoadProductsAsync(productCodes);
        return StoreInventoryReader.DistinctCodes(productCodes)
            .Select(code => products.GetValueOrDefault(code))
            .OfType<StockProduct>()
            .Select(product => new StockCodeMatch(product, product.IsSet ? null : string.Empty))
            .ToList();
    }

    /// <summary>套装子项的码认到那个子项；多码（不是套装的）哪个码都归到同一个库存。</summary>
    private async Task<IReadOnlyList<StockCodeMatch>> FindSubCodeAsync(string code)
    {
        var rows = await db.Queryable<ProductSetCode>()
            .Where(item => !item.IsDeleted && item.IsActive
                && (item.SetBarcode == code || item.SetItemNumber == code || item.SetProductCode == code))
            .Select(item => new { item.ProductCode, item.SetCodeId })
            .ToListAsync();
        return await ToSubMatchesAsync(rows.Select(row => (row.ProductCode, (string?)row.SetCodeId)).ToList(), child => child.SetCodeId);
    }

    /// <summary>分店的多码是各店自己设的：只认本店的。</summary>
    private async Task<IReadOnlyList<StockCodeMatch>> FindStoreCodeAsync(string storeCode, string code)
    {
        var rows = await db.Queryable<StoreMultiCodeProduct>()
            .Where(item => !item.IsDeleted && item.StoreCode == storeCode && item.ProductCode != null
                && (item.MultiBarcode == code || item.MultiCodeProductCode == code || item.StoreMultiCodeProductCode == code))
            .Select(item => new { item.ProductCode, item.MultiCodeProductCode })
            .ToListAsync();
        return await ToSubMatchesAsync(rows.Select(row => (row.ProductCode!, row.MultiCodeProductCode)).ToList(), child => child.SetProductCode);
    }

    private async Task<IReadOnlyList<StockCodeMatch>> ToSubMatchesAsync(
        IReadOnlyCollection<(string ProductCode, string? ChildKey)> rows, Func<StockProductChild, string> childKey)
    {
        if (rows.Count == 0)
        {
            return [];
        }
        var products = await _reader.LoadProductsAsync(rows.Select(row => row.ProductCode));
        return rows
            .GroupBy(row => row.ProductCode, StringComparer.OrdinalIgnoreCase)
            .Select(group => products.GetValueOrDefault(group.Key) is { } product
                ? new StockCodeMatch(product, FindSlot(product, group.Select(row => row.ChildKey).ToList()))
                : null)
            .OfType<StockCodeMatch>()
            .Take(MaxMatches)
            .ToList();

        string? FindSlot(StockProduct product, IReadOnlyCollection<string?> keys)
        {
            if (!product.IsSet)
            {
                return string.Empty;
            }
            var children = product.Children.Where(child => keys.Contains(childKey(child), StringComparer.OrdinalIgnoreCase)).ToList();
            // 两个子项录了同一个条码的，也得由人选。
            return children.Count == 1 ? children[0].SetCodeId : null;
        }
    }
}

/// <summary>「一个商品的一格库存」做字典的键，和重算时用的一致，不分大小写。</summary>
internal static class StockSlotKey
{
    public static readonly StringComparer Comparer = StringComparer.OrdinalIgnoreCase;

    public static string Of(string productCode, string setCodeId) => $"{productCode}\n{setCodeId}";
}

using BlazorApp.Api.Data;
using BlazorApp.Shared.Models;

namespace BlazorApp.Api.Features.ProductDescriptions;

/// <summary>
/// 查哪些商品是「拆开单卖的套装」：类型是套装，且有至少两个不同的子条码。
/// 这类商品的每个子条码在小票上都显示主商品名、收的却是单件价，所以英文名只能写单件。
/// 只看类型不够，下面两种标成套装的本地供应商商品实际是整包出售，件数要保留：
/// 只有一个子条码；或子条码和主条码同价（同款的不同花色，不是从整套里拆出来的一件）。
/// </summary>
public sealed class SeparatelySoldSetLookup : ISeparatelySoldSetLookup
{
    private const int SetProductType = 1;
    private const int MinChildBarcodes = 2;

    private readonly SqlSugarContext _context;

    public SeparatelySoldSetLookup(SqlSugarContext context)
    {
        _context = context;
    }

    public async Task<IReadOnlySet<string>> FindAsync(
        IReadOnlyCollection<string> productCodes,
        CancellationToken cancellationToken
    )
    {
        var codes = productCodes
            .Where(code => !string.IsNullOrWhiteSpace(code))
            .Select(code => code.Trim())
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToList();
        var found = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        if (codes.Count == 0)
        {
            return found;
        }

        // 国内商品：货柜里的新商品还没建到收银商品库，子条码只在这里。
        var domesticRows = await _context.Db
            .Queryable<DomesticProduct>()
            .InnerJoin<DomesticSetProduct>((product, child) => product.ProductCode == child.ProductCode)
            .Where((product, child) =>
                codes.Contains(product.ProductCode)
                && product.ProductType == SetProductType
                && !product.IsDeleted
                && !child.IsDeleted
            )
            .Select((product, child) => new ChildBarcodeRow
            {
                ProductCode = product.ProductCode,
                MainBarcode = product.Barcode,
                MainPrice = product.OEMPrice,
                ChildBarcode = child.SetBarcode,
                ChildPrice = child.OEMPrice,
            })
            .ToListAsync(cancellationToken);

        // 收银商品库：本地供应商的套装没有国内商品记录。
        var posRows = await _context.Db
            .Queryable<Product>()
            .InnerJoin<ProductSetCode>((product, child) => product.ProductCode == child.ProductCode)
            .Where((product, child) =>
                codes.Contains(product.ProductCode!)
                && product.ProductType == SetProductType
                && !product.IsDeleted
                && !child.IsDeleted
                && child.IsActive
            )
            .Select((product, child) => new ChildBarcodeRow
            {
                ProductCode = product.ProductCode!,
                MainBarcode = product.Barcode,
                MainPrice = product.RetailPrice,
                ChildBarcode = child.SetBarcode,
                ChildPrice = child.SetRetailPrice,
            })
            .ToListAsync(cancellationToken);

        AddSeparatelySold(found, domesticRows);
        AddSeparatelySold(found, posRows);
        return found;
    }

    /// <summary>主条码自己那一行不算子件；同一子条码重复登记只算一个。</summary>
    private static void AddSeparatelySold(HashSet<string> found, IEnumerable<ChildBarcodeRow> rows)
    {
        foreach (var group in rows.GroupBy(row => row.ProductCode, StringComparer.OrdinalIgnoreCase))
        {
            var childBarcodeCount = group
                .Where(row => !string.IsNullOrWhiteSpace(row.ChildBarcode))
                .Where(row => !string.Equals(row.ChildBarcode!.Trim(), row.MainBarcode?.Trim(), StringComparison.OrdinalIgnoreCase))
                // 起名时价格可能还没填，没有价格的子条码照算单件，只排除明确和主条码同价的。
                .Where(row => row.ChildPrice is not > 0m || row.ChildPrice != row.MainPrice)
                .Select(row => row.ChildBarcode!.Trim())
                .Distinct(StringComparer.OrdinalIgnoreCase)
                .Count();
            if (childBarcodeCount >= MinChildBarcodes)
            {
                found.Add(group.Key);
            }
        }
    }

    private sealed class ChildBarcodeRow
    {
        public string ProductCode { get; set; } = string.Empty;
        public string? MainBarcode { get; set; }
        public decimal? MainPrice { get; set; }
        public string? ChildBarcode { get; set; }
        public decimal? ChildPrice { get; set; }
    }
}

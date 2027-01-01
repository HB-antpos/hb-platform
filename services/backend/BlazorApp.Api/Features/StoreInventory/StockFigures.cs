using BlazorApp.Shared.Models;

namespace BlazorApp.Api.Features.StoreInventory;

/// <summary>
/// 一个商品的几行库存合成一组数字：套装是各子项合计，其余商品就是那一行本身。
/// 列表的筛选和排序、页面顶上的几个数、返回给页面的数字都从这里取，不会各算各的。
/// </summary>
internal sealed class StockFigures
{
    /// <summary>还能卖不到几天算「低库存」。</summary>
    public const decimal LowStockDays = 7m;

    /// <param name="rows">至少一行，都是在用的。</param>
    public StockFigures(IReadOnlyCollection<StoreStock> rows)
    {
        // 取值越大越不可信（实盘 1、入库累计 2、预测 3）：只要有一个子项是预测的，合计就只能当预测看。
        Source = rows.Max(row => row.Source);
        Confidence = Source == StoreStockSources.Predicted
            ? rows.Where(row => row.Source == StoreStockSources.Predicted).Min(row => row.PredictedConfidence)
            : null;
        Quantity = rows.Sum(row => row.Quantity);
        IsOversold = rows.Any(row => row.IsOversold);
        // 子项之间可能一正一负（卖出和退货都没分出），相加会抵成 0，按件数算。
        UnresolvedSalesQuantity = rows.Sum(row => Math.Abs(row.UnresolvedSalesQuantity));
        SalesToday = rows.Sum(row => row.SalesToday);
        Sales28Days = rows.Sum(row => row.Sales28Days);
        AverageDailySales = rows.Sum(row => row.AverageDailySales);
        DaysOfCover = StoreStockCalculator.CoverDays(Quantity, AverageDailySales);
        LastCountedAt = rows.Max(row => row.LastCountedAt);
        LastReceivedAt = rows.Max(row => row.LastReceivedAt);
        LastReceivedQuantity = LastReceivedAt is { } receivedAt
            ? rows.Where(row => row.LastReceivedAt?.Date == receivedAt.Date).Sum(row => row.LastReceivedQuantity)
            : null;
    }

    public int Source { get; }
    public int? Confidence { get; }
    public decimal Quantity { get; }
    public bool IsOversold { get; }
    public decimal UnresolvedSalesQuantity { get; }
    public decimal SalesToday { get; }
    public decimal Sales28Days { get; }
    public decimal AverageDailySales { get; }
    public decimal? DaysOfCover { get; }
    public DateTime? LastCountedAt { get; }
    public DateTime? LastReceivedAt { get; }
    public decimal? LastReceivedQuantity { get; }

    public bool IsLow => DaysOfCover < LowStockDays;

    /// <summary>「待核对」：卖超，或者有销量没分出子项。</summary>
    public bool NeedsAttention => IsOversold || UnresolvedSalesQuantity != 0m;

    public T ApplyTo<T>(T dto)
        where T : StockFiguresDto =>
        dto with
        {
            Source = StoreInventoryCodes.Source(Source),
            Confidence = StoreInventoryCodes.Confidence(Confidence),
            Quantity = Quantity,
            IsOversold = IsOversold,
            UnresolvedSalesQuantity = UnresolvedSalesQuantity,
            SalesToday = SalesToday,
            Sales28Days = Sales28Days,
            AverageDailySales = AverageDailySales,
            DaysOfCover = DaysOfCover,
            LastCountedAt = LastCountedAt,
            LastReceivedAt = LastReceivedAt,
            LastReceivedQuantity = LastReceivedQuantity,
        };

    /// <param name="rows">这个商品在这家店的库存行；没有库存数据时为空。</param>
    public static StockItemDto BuildItem(StockProduct product, IEnumerable<StoreStock> rows, string? supplierName)
    {
        // 商品刚在多码和套装之间改过、夜里还没重算时，旧格子的行还在，不能混进合计。
        var active = rows
            .Where(row => row.IsActive && product.SlotCodes.Contains(row.SetCodeId, StringComparer.OrdinalIgnoreCase))
            .ToList();
        var item = new StockItemDto
        {
            Source = StoreInventoryCodes.NoStock,
            ProductCode = product.ProductCode,
            ItemNumber = product.ItemNumber,
            Barcode = product.Barcode,
            ProductName = product.ProductName,
            ProductImage = product.ProductImage,
            SupplierCode = product.SupplierCode,
            SupplierName = supplierName,
            BarcodeCount = product.BarcodeCount,
        };
        if (active.Count > 0)
        {
            item = new StockFigures(active).ApplyTo(item);
        }
        if (!product.IsSet)
        {
            return item;
        }

        var byChild = active.ToDictionary(row => row.SetCodeId, StringComparer.OrdinalIgnoreCase);
        return item with
        {
            SetQuantity = ToSets(item.Quantity, product),
            LastReceivedQuantity = ToSets(item.LastReceivedQuantity, product),
            OutOfStockChildCount = active.Count(row => row.Quantity <= 0m),
            Children = product.Children
                .Select(child => BuildChild(child.SetCodeId, child.ItemNumber, child.Barcode, byChild.GetValueOrDefault(child.SetCodeId)))
                .ToList(),
        };
    }

    public static StockChildDto BuildChild(string setCodeId, string? itemNumber, string? barcode, StoreStock? row)
    {
        var child = new StockChildDto
        {
            Source = StoreInventoryCodes.NoStock,
            SetCodeId = setCodeId,
            ItemNumber = itemNumber,
            Barcode = barcode,
            IsActive = row?.IsActive ?? true,
        };
        // 子项自己的「没分出子项」件数保留正负号，和它的库存对得上。
        return row == null
            ? child
            : new StockFigures([row]).ApplyTo(child) with { UnresolvedSalesQuantity = row.UnresolvedSalesQuantity };
    }

    private static decimal? ToSets(decimal? pieces, StockProduct product) =>
        pieces.HasValue ? Math.Round(pieces.Value / product.Children.Count, 2, MidpointRounding.AwayFromZero) : null;
}

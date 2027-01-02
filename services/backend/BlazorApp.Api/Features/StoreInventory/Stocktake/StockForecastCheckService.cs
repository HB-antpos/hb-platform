using BlazorApp.Api.Data;
using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Features.StoreInventory.Stocktake;

/// <summary>预测校验（方案第 5 节）：拿盘点过的商品对比「盘之前预测的」和「实际盘到的」，看哪些供应商的预测可以信。</summary>
public interface IStockForecastCheckService
{
    Task<StoreInventoryResult<ForecastCheckDto>> GetAsync(StoreInventoryOperator op, ForecastCheckQuery query);
}

public sealed class ForecastCheckQuery
{
    public string? StoreCode { get; set; }

    /// <summary>看最近多少天的盘点，默认 90，最多 366。</summary>
    public int? Days { get; set; }
    public string? SupplierCode { get; set; }
}

public sealed record ForecastCheckDto
{
    public required string StoreCode { get; init; }

    /// <summary>从哪天起的盘点（分店当地日期，含当天）。</summary>
    public required DateOnly From { get; init; }

    /// <summary>参与对比的商品：期间盘过、盘之前有预测值的。一个商品（套装是一个子项）只取最近一次。</summary>
    public int ComparedCount { get; init; }

    /// <summary>误差 10% 以内 / 多估超过 10% / 少估超过 10% 的各几个。</summary>
    public int WithinCount { get; init; }
    public int OverCount { get; init; }
    public int UnderCount { get; init; }

    /// <summary>五档分布，从少估最多到多估最多。</summary>
    public IReadOnlyList<ForecastBandDto> Bands { get; init; } = [];

    /// <summary>盘过的商品多的在前。选了供应商时也列全部，方便换着看。</summary>
    public IReadOnlyList<ForecastSupplierDto> Suppliers { get; init; } = [];

    /// <summary>差得最多的商品，最多 50 个；选了供应商的只列那家的。</summary>
    public IReadOnlyList<ForecastItemDto> Items { get; init; } = [];
}

/// <param name="Band">under-30 少估 30% 以上 / under-10 少估 10%–30% / within 10% 以内 / over-10 多估 10%–30% / over-30 多估 30% 以上。</param>
public sealed record ForecastBandDto(string Band, int Count);

public sealed record ForecastSupplierDto
{
    /// <summary>没有供应商的为空。</summary>
    public string? SupplierCode { get; init; }
    public string? SupplierName { get; init; }
    public int ComparedCount { get; init; }
    public int WithinCount { get; init; }
    public int OverCount { get; init; }
    public int UnderCount { get; init; }

    /// <summary>平均偏差（%）=（预测合计 − 实盘合计）÷ 实盘合计，正数是多估；实盘合计是 0 的算不出，为空。</summary>
    public decimal? AverageDeviation { get; init; }

    /// <summary>trusted 可以信 / high 偏高，订货时留意 / low 偏低，进货可能没录全，先盘再订 / few 盘过的太少，看不出来。</summary>
    public required string Verdict { get; init; }
}

public sealed record ForecastItemDto
{
    public required string ProductCode { get; init; }
    public required string SetCodeId { get; init; }
    public string? ItemNumber { get; init; }
    public string? ChildItemNumber { get; init; }
    public string? Barcode { get; init; }
    public string? ProductName { get; init; }
    public string? ProductImage { get; init; }
    public string? SupplierCode { get; init; }
    public string? SupplierName { get; init; }
    public required string CountGuid { get; init; }
    public string? AreaName { get; init; }
    public required DateTime CountedAt { get; init; }
    public decimal PredictedQuantity { get; init; }
    public decimal CountedQuantity { get; init; }

    /// <summary>预测 − 实盘，正数是多估。</summary>
    public decimal Difference { get; init; }

    /// <summary>偏差（%）；实盘是 0、预测不是 0 的算不出，为空。</summary>
    public decimal? Deviation { get; init; }

    /// <summary>
    /// 可能的原因：unrecorded-receipt 有进货没录进系统（盘之前预测已经卖超）/ older-stock 还有半年以前进的货 / loss-or-use 有损耗或自用没登记。
    /// </summary>
    public string? LikelyReason { get; init; }
}

internal sealed class StockForecastCheckService(SqlSugarContext context, TimeProvider timeProvider) : IStockForecastCheckService
{
    private const int DefaultDays = 90;
    private const int MaxDays = 366;
    private const int MaxItems = 50;

    /// <summary>误差 10% 以内算准，超过 30% 算差得远。</summary>
    private const decimal Close = 0.1m;
    private const decimal Far = 0.3m;

    /// <summary>一家供应商至少盘过几个商品才下结论。</summary>
    private const int MinComparedForVerdict = 5;

    private static readonly string[] Bands = ["under-30", "under-10", "within", "over-10", "over-30"];

    private readonly ISqlSugarClient _db = context.Db;
    private readonly StoreInventoryReader _products = new(context.Db);

    public async Task<StoreInventoryResult<ForecastCheckDto>> GetAsync(StoreInventoryOperator op, ForecastCheckQuery query)
    {
        if (!op.CanManage)
        {
            return StoreInventoryResult<ForecastCheckDto>.Fail(403, StoreInventoryErrorCodes.NotAllowed, "当前账号不能看预测校验");
        }
        var (scope, error) = await StoreInventoryScope.ResolveAsync(_db, op, query.StoreCode, timeProvider.GetUtcNow());
        if (scope == null)
        {
            return StoreInventoryResult<ForecastCheckDto>.Fail(error!);
        }

        var from = scope.LocalNow.Date.AddDays(1 - Math.Clamp(query.Days ?? DefaultDays, 1, MaxDays));
        var lines = await LoadComparedAsync(scope.StoreCode, from);
        var products = await _products.LoadProductsAsync(lines.Select(line => line.ProductCode));
        var suppliers = await _products.LoadSupplierNamesAsync(products.Values.Select(product => product.SupplierCode));
        // 商品后来删了的不参与：说不出是哪家供应商的，也不用再信它的预测。
        var compared = lines
            .Where(line => products.ContainsKey(line.ProductCode))
            .Select(line => new Compared(line, products[line.ProductCode]))
            .ToList();
        var supplierCode = string.IsNullOrWhiteSpace(query.SupplierCode) ? null : query.SupplierCode.Trim();
        var selected = supplierCode == null
            ? compared
            : compared.Where(item => string.Equals(item.SupplierCode, supplierCode, StringComparison.OrdinalIgnoreCase)).ToList();
        var worst = selected
            .Where(item => item.Band != "within")
            .OrderByDescending(item => Math.Abs(item.Difference))
            .ThenBy(item => item.Product.ItemNumber ?? item.Product.ProductCode, StringComparer.OrdinalIgnoreCase)
            .Take(MaxItems)
            .ToList();
        var areaNames = await LoadAreaNamesAsync(worst.Select(item => item.Line.CountGuid).Distinct().ToList());
        return StoreInventoryResult<ForecastCheckDto>.Ok(new ForecastCheckDto
        {
            StoreCode = scope.StoreCode,
            From = DateOnly.FromDateTime(from),
            ComparedCount = selected.Count,
            WithinCount = selected.Count(item => item.IsWithin),
            OverCount = selected.Count(item => item.IsOver),
            UnderCount = selected.Count(item => item.IsUnder),
            Bands = Bands.Select(band => new ForecastBandDto(band, selected.Count(item => item.Band == band))).ToList(),
            Suppliers = compared
                .GroupBy(item => item.SupplierCode ?? string.Empty, StringComparer.OrdinalIgnoreCase)
                .Select(group => BuildSupplier(group.Key, suppliers.GetValueOrDefault(group.Key), group.ToList()))
                .OrderByDescending(supplier => supplier.ComparedCount)
                .ThenBy(supplier => supplier.SupplierCode, StringComparer.OrdinalIgnoreCase)
                .ToList(),
            Items = worst
                .Select(item => new ForecastItemDto
                {
                    ProductCode = item.Product.ProductCode,
                    SetCodeId = item.Line.SetCodeId,
                    ItemNumber = item.Product.ItemNumber,
                    ChildItemNumber = StocktakeReader.ChildItemNumber(item.Product, item.Line.SetCodeId),
                    Barcode = item.Product.Barcode,
                    ProductName = item.Product.ProductName,
                    ProductImage = item.Product.ProductImage,
                    SupplierCode = item.SupplierCode,
                    SupplierName = suppliers.GetValueOrDefault(item.SupplierCode ?? string.Empty),
                    CountGuid = item.Line.CountGuid,
                    AreaName = areaNames.GetValueOrDefault(item.Line.CountGuid),
                    CountedAt = item.Line.CountedAt,
                    PredictedQuantity = item.Predicted,
                    CountedQuantity = item.Counted,
                    Difference = item.Difference,
                    Deviation = ToPercent(item.Ratio),
                    LikelyReason = item.LikelyReason,
                })
                .ToList(),
        });
    }

    /// <summary>期间生效的盘点行里有预测值的，每一格只留最近一次：盘过一次之后预测还在旁边算着，盘几次就有几次对比，看最新的。</summary>
    private async Task<List<StoreStockCountLine>> LoadComparedAsync(string storeCode, DateTime from) =>
        (await _db.Queryable<StoreStockCountLine>()
            .Where(line =>
                line.StoreCode == storeCode && line.IsEffective && line.CountedAt >= from
                && line.PredictedQuantity != null && line.CountedQuantity != null)
            .Select(line => new StoreStockCountLine
            {
                LineGuid = line.LineGuid,
                CountGuid = line.CountGuid,
                ProductCode = line.ProductCode,
                SetCodeId = line.SetCodeId,
                CountedAt = line.CountedAt,
                CountedQuantity = line.CountedQuantity,
                PredictedQuantity = line.PredictedQuantity,
                IsPredictedOversold = line.IsPredictedOversold,
            })
            .ToListAsync())
            .GroupBy(line => StockSlotKey.Of(line.ProductCode, line.SetCodeId), StockSlotKey.Comparer)
            .Select(slot => slot.OrderByDescending(line => line.CountedAt).ThenByDescending(line => line.LineGuid, StringComparer.Ordinal).First())
            .ToList();

    private async Task<Dictionary<string, string?>> LoadAreaNamesAsync(List<string> countGuids) =>
        countGuids.Count == 0
            ? []
            : (await _db.Queryable<StoreStockCount>()
                .Where(count => countGuids.Contains(count.CountGuid))
                .Select(count => new { count.CountGuid, count.AreaName })
                .ToListAsync())
                .ToDictionary(count => count.CountGuid, count => count.AreaName, StringComparer.OrdinalIgnoreCase);

    private static ForecastSupplierDto BuildSupplier(string supplierCode, string? supplierName, IReadOnlyCollection<Compared> items)
    {
        var counted = items.Sum(item => item.Counted);
        var predicted = items.Sum(item => item.Predicted);
        var deviation = counted > 0m ? (predicted - counted) / counted : predicted == 0m ? 0m : (decimal?)null;
        return new ForecastSupplierDto
        {
            SupplierCode = supplierCode.Length == 0 ? null : supplierCode,
            SupplierName = supplierName,
            ComparedCount = items.Count,
            WithinCount = items.Count(item => item.IsWithin),
            OverCount = items.Count(item => item.IsOver),
            UnderCount = items.Count(item => item.IsUnder),
            AverageDeviation = ToPercent(deviation),
            Verdict = items.Count < MinComparedForVerdict
                ? "few"
                : deviation switch
                {
                    < -Close => "low",
                    > Close or null => "high",
                    _ => "trusted",
                },
        };
    }

    private static decimal? ToPercent(decimal? ratio) =>
        ratio is { } value ? Math.Round(value * 100m, 1, MidpointRounding.AwayFromZero) : null;

    private sealed class Compared(StoreStockCountLine line, StockProduct product)
    {
        public StoreStockCountLine Line => line;
        public StockProduct Product => product;
        public string? SupplierCode { get; } = string.IsNullOrWhiteSpace(product.SupplierCode) ? null : product.SupplierCode.Trim();
        public decimal Predicted => line.PredictedQuantity!.Value;
        public decimal Counted => line.CountedQuantity!.Value;
        public decimal Difference => Predicted - Counted;

        /// <summary>偏差比例；实盘是 0 的没有分母：预测也是 0 算一点不差，否则算不出。</summary>
        public decimal? Ratio => Counted > 0m ? Difference / Counted : Difference == 0m ? 0m : null;

        public string Band =>
            Ratio switch
            {
                null => "over-30",
                < -Far => "under-30",
                < -Close => "under-10",
                <= Close => "within",
                <= Far => "over-10",
                _ => "over-30",
            };

        public bool IsWithin => Band == "within";
        public bool IsOver => Band.StartsWith("over", StringComparison.Ordinal);
        public bool IsUnder => Band.StartsWith("under", StringComparison.Ordinal);

        public string? LikelyReason =>
            IsWithin ? null
            : IsOver ? "loss-or-use"
            : line.IsPredictedOversold ? "unrecorded-receipt" : "older-stock";
    }
}

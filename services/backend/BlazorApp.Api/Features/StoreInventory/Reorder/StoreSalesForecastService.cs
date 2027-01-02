using BlazorApp.Api.Data;
using BlazorApp.Api.Services.React;
using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Features.StoreInventory.Reorder;

/// <summary>
/// 预计日均销量（方案 3.9）：近 28 天日均 和「去年同期往后 28 天日均 × 今年同比」各占一半。
/// 订货推荐、别店好卖、仓库配货都从这里取，不绑定供应商，也不绑定每天 05:00 那一次运行。
/// </summary>
public interface IStoreSalesForecastService
{
    /// <summary>给一批分店和商品算预计日均销量。</summary>
    /// <param name="storeCodes">哪几家店；不要求启用了库存，只看销量统计。</param>
    /// <param name="productCodes">哪些商品；空 = 这几家店在这几段日期里卖过的全部商品。</param>
    /// <param name="today">按哪一天算：销量看到它的前一天为止。通常传分店当地的今天。</param>
    Task<StoreSalesForecasts> ForecastAsync(
        IReadOnlyCollection<string> storeCodes,
        IReadOnlyCollection<string>? productCodes,
        DateTime today,
        CancellationToken cancellationToken = default);
}

/// <summary>
/// 一批分店的预计日均销量。数量按订货单位：2 个及以上子项的套装是「套」（各子项合计 ÷ 子项个数），其余是件。
/// </summary>
public sealed class StoreSalesForecasts
{
    private static readonly IReadOnlyDictionary<string, SalesForecast> Empty =
        new Dictionary<string, SalesForecast>(StringComparer.OrdinalIgnoreCase);

    private readonly Dictionary<string, Dictionary<string, SalesForecast>> _byStore;

    internal StoreSalesForecasts(DateTime today, Dictionary<string, Dictionary<string, SalesForecast>> byStore)
    {
        Today = today.Date;
        _byStore = byStore;
    }

    /// <summary>按哪一天算的。</summary>
    public DateTime Today { get; }

    /// <summary>这家店这个商品的预计日均；近 28 天和去年同期都没卖过的返回 <see cref="SalesForecast.None"/>。</summary>
    public SalesForecast Get(string storeCode, string productCode) =>
        ForStore(storeCode).GetValueOrDefault(productCode?.Trim() ?? string.Empty) ?? SalesForecast.None;

    /// <summary>这家店有销量的商品（商品编码不分大小写）。</summary>
    public IReadOnlyDictionary<string, SalesForecast> ForStore(string storeCode) =>
        _byStore.GetValueOrDefault(storeCode?.Trim() ?? string.Empty) ?? Empty;
}

internal sealed class StoreSalesForecastService(SqlSugarContext context) : IStoreSalesForecastService
{
    private readonly ISqlSugarClient _db = context.Db;

    public async Task<StoreSalesForecasts> ForecastAsync(
        IReadOnlyCollection<string> storeCodes,
        IReadOnlyCollection<string>? productCodes,
        DateTime today,
        CancellationToken cancellationToken = default)
    {
        var stores = StoreInventoryReader.DistinctCodes(storeCodes);
        var products = productCodes == null ? null : StoreInventoryReader.DistinctCodes(productCodes);
        var result = new Dictionary<string, Dictionary<string, SalesForecast>>(StringComparer.OrdinalIgnoreCase);
        if (stores.Count == 0 || products is { Count: 0 })
        {
            return new StoreSalesForecasts(today, result);
        }

        var windows = new ForecastWindows(today);
        var sales = await LoadAsync(stores, products, windows, cancellationToken);
        var childCounts = await new StoreReorderProductReader(_db).LoadSetChildCountsAsync(
            products ?? (IReadOnlyCollection<string>)sales.Products.Select(row => row.ProductCode).ToList());

        var suppliersByStore = sales.Suppliers.ToLookup(row => row.StoreCode.Trim(), StringComparer.OrdinalIgnoreCase);
        var productsByStore = sales.Products.ToLookup(row => row.StoreCode.Trim(), StringComparer.OrdinalIgnoreCase);
        foreach (var storeCode in stores)
        {
            var days = suppliersByStore[storeCode].Select(row => row.Date.Date).ToHashSet();
            // 近 28 天除以 28；开业不到 28 天的店从有销量的第一天算起。
            var firstRecentDay = days.Where(windows.InRecent).DefaultIfEmpty(windows.RecentFrom).Min();
            var recentDays = Math.Max(1, (today.Date - firstRecentDay).Days);
            // 去年那两段只数有销量统计的日子：统计缺的那几天跳过，不当成没卖。
            var baseDays = days.Count(windows.InLastYearBase);
            var forwardDays = days.Count(windows.InLastYearForward);

            // 今年同比按「这家店 × 这个供应商」算：单个商品一年前后的销量太少，比出来的倍数不稳。
            var ratios = suppliersByStore[storeCode]
                .GroupBy(row => SupplierKey(row.SupplierCode), StringComparer.OrdinalIgnoreCase)
                .ToDictionary(
                    group => group.Key,
                    group => baseDays >= StoreReorderRules.MinLastYearDays
                        ? StoreReorderRules.YearOverYear(
                            group.Where(row => windows.InRecent(row.Date)).Sum(row => (decimal)row.Quantity) / recentDays,
                            group.Where(row => windows.InLastYearBase(row.Date)).Sum(row => (decimal)row.Quantity) / baseDays)
                        : null,
                    StringComparer.OrdinalIgnoreCase);

            var forecasts = new Dictionary<string, SalesForecast>(StringComparer.OrdinalIgnoreCase);
            foreach (var product in productsByStore[storeCode])
            {
                var productCode = product.ProductCode.Trim();
                // 套装的销量记在主商品上，是各子项合计的件数，折成套。
                var unit = Math.Max(1, childCounts.GetValueOrDefault(productCode));
                forecasts[productCode] = StoreReorderRules.Forecast(
                    (decimal)product.RecentQuantity / unit,
                    recentDays,
                    product.HasLastYear ? (decimal)product.LastYearForwardQuantity / unit : null,
                    forwardDays,
                    ratios.GetValueOrDefault(SupplierKey(product.SupplierCode)));
            }
            result[storeCode] = forecasts;
        }
        return new StoreSalesForecasts(today, result);
    }

    private static string SupplierKey(string? supplierCode) => supplierCode?.Trim() ?? string.Empty;

    /// <summary>
    /// 三段日期各读一遍销量统计。用快照读：统计重算到一半时，默认的读法会读到它写了一半的数。
    /// 供应商那一份不按商品筛：今年同比看的是这家店这个供应商的全部销量。
    /// </summary>
    private Task<ForecastSales> LoadAsync(
        List<string> stores, List<string>? products, ForecastWindows windows, CancellationToken cancellationToken) =>
        SqlServerSnapshotRead.ExecuteAsync(_db, async () =>
        {
            var previousToken = _db.Ado.CancellationToken;
            _db.Ado.CancellationToken = cancellationToken;
            try
            {
                var suppliers = new List<SupplierDailySalesRow>();
                suppliers.AddRange(await QuerySuppliers(stores, windows.RecentFrom, windows.RecentThrough).ToListAsync());
                suppliers.AddRange(await QuerySuppliers(stores, windows.LastYearBaseFrom, windows.LastYearForwardThrough).ToListAsync());

                var byProduct = new Dictionary<(string Store, string Product), ProductSalesRow>();
                foreach (var codes in Chunks(products))
                {
                    foreach (var row in await QueryProducts(stores, codes, windows.RecentFrom, windows.RecentThrough).ToListAsync())
                    {
                        Row(byProduct, row).RecentQuantity += row.Quantity;
                    }
                    foreach (var row in await QueryProducts(stores, codes, windows.LastYearBaseFrom, windows.LastYearBaseThrough).ToListAsync())
                    {
                        Row(byProduct, row).HasLastYear = true;
                    }
                    foreach (var row in await QueryProducts(stores, codes, windows.LastYearForwardFrom, windows.LastYearForwardThrough).ToListAsync())
                    {
                        var target = Row(byProduct, row);
                        target.HasLastYear = true;
                        target.LastYearForwardQuantity += row.Quantity;
                    }
                }
                return new ForecastSales(byProduct.Values.ToList(), suppliers);
            }
            finally
            {
                _db.Ado.CancellationToken = previousToken;
            }
        });

    private static ProductSalesRow Row(Dictionary<(string Store, string Product), ProductSalesRow> rows, ProductQuantityRow source)
    {
        var key = (source.StoreCode.Trim().ToUpperInvariant(), source.ProductCode.Trim().ToUpperInvariant());
        if (!rows.TryGetValue(key, out var row))
        {
            rows[key] = row = new ProductSalesRow
            {
                StoreCode = source.StoreCode,
                ProductCode = source.ProductCode,
                SupplierCode = source.SupplierCode,
            };
        }
        return row;
    }

    private ISugarQueryable<ProductQuantityRow> QueryProducts(List<string> stores, List<string>? codes, DateTime from, DateTime through) =>
        _db.Queryable<ProductStoreDailySalesStatistic>().With(SqlWith.Null)
            .InnerJoin<Product>((sale, product) => sale.ProductCode == product.ProductCode)
            .Where((sale, product) => stores.Contains(sale.BranchCode) && sale.Date >= from && sale.Date <= through)
            .WhereIF(codes != null, (sale, product) => codes!.Contains(sale.ProductCode))
            .GroupBy((sale, product) => new { sale.BranchCode, sale.ProductCode, product.LocalSupplierCode })
            .Select((sale, product) => new ProductQuantityRow
            {
                StoreCode = sale.BranchCode,
                ProductCode = sale.ProductCode,
                SupplierCode = product.LocalSupplierCode,
                Quantity = SqlFunc.AggregateSum(sale.TotalQuantity),
            });

    private ISugarQueryable<SupplierDailySalesRow> QuerySuppliers(List<string> stores, DateTime from, DateTime through) =>
        _db.Queryable<ProductStoreDailySalesStatistic>().With(SqlWith.Null)
            .InnerJoin<Product>((sale, product) => sale.ProductCode == product.ProductCode)
            .Where((sale, product) => stores.Contains(sale.BranchCode) && sale.Date >= from && sale.Date <= through)
            .GroupBy((sale, product) => new { sale.BranchCode, sale.Date, product.LocalSupplierCode })
            .Select((sale, product) => new SupplierDailySalesRow
            {
                StoreCode = sale.BranchCode,
                Date = sale.Date,
                SupplierCode = product.LocalSupplierCode,
                Quantity = SqlFunc.AggregateSum(sale.TotalQuantity),
            });

    private static IEnumerable<List<string>?> Chunks(List<string>? codes) =>
        codes?.Chunk(StoreInventoryReader.CodesPerQuery).Select(chunk => (List<string>?)chunk.ToList()) ?? new List<string>?[] { null };

    /// <param name="Suppliers">一家店一天一个供应商一行；哪天有销量统计也从它看。</param>
    private sealed record ForecastSales(List<ProductSalesRow> Products, List<SupplierDailySalesRow> Suppliers);

    private sealed class ProductSalesRow
    {
        public string StoreCode { get; init; } = string.Empty;
        public string ProductCode { get; init; } = string.Empty;
        public string? SupplierCode { get; init; }
        public int RecentQuantity { get; set; }
        public int LastYearForwardQuantity { get; set; }
        public bool HasLastYear { get; set; }
    }
}

/// <summary>预计日均看的三段日期，都是含头含尾的整天。</summary>
internal sealed class ForecastWindows(DateTime today)
{
    /// <summary>近 28 天：截至昨天。</summary>
    public DateTime RecentFrom { get; } = today.Date.AddDays(-StoreReorderRules.SalesWindowDays);
    public DateTime RecentThrough { get; } = today.Date.AddDays(-1);

    /// <summary>去年同期 28 天：和近 28 天星期几对齐的那一段，用来算今年同比。</summary>
    public DateTime LastYearBaseFrom { get; } = today.Date.AddDays(-StoreReorderRules.SalesWindowDays - StoreReorderRules.LastYearOffsetDays);
    public DateTime LastYearBaseThrough { get; } = today.Date.AddDays(-1 - StoreReorderRules.LastYearOffsetDays);

    /// <summary>去年同期往后 28 天：去年的今天起。</summary>
    public DateTime LastYearForwardFrom { get; } = today.Date.AddDays(-StoreReorderRules.LastYearOffsetDays);
    public DateTime LastYearForwardThrough { get; } = today.Date.AddDays(StoreReorderRules.SalesWindowDays - 1 - StoreReorderRules.LastYearOffsetDays);

    public bool InRecent(DateTime date) => date.Date >= RecentFrom && date.Date <= RecentThrough;

    public bool InLastYearBase(DateTime date) => date.Date >= LastYearBaseFrom && date.Date <= LastYearBaseThrough;

    public bool InLastYearForward(DateTime date) => date.Date >= LastYearForwardFrom && date.Date <= LastYearForwardThrough;
}

/// <summary>SqlSugar 的查询结果要落在有无参构造的类上。</summary>
public sealed class ProductQuantityRow
{
    public string StoreCode { get; set; } = string.Empty;
    public string ProductCode { get; set; } = string.Empty;
    public string? SupplierCode { get; set; }
    public int Quantity { get; set; }
}

public sealed class SupplierDailySalesRow
{
    public string StoreCode { get; set; } = string.Empty;
    public DateTime Date { get; set; }
    public string? SupplierCode { get; set; }
    public int Quantity { get; set; }
}

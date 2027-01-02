using BlazorApp.Api.Data;
using BlazorApp.Api.Services.React;
using BlazorApp.Shared.Models;
using BlazorApp.Shared.Models.HBweb;
using SqlSugar;

namespace BlazorApp.Api.Features.StoreInventory.Reorder;

/// <summary>一个「别店好卖、本店没有」的商品。数量按订货单位：套装是套，其余是件。</summary>
/// <param name="SellingStoreCount">近 28 天有几家别的店在卖。</param>
/// <param name="AverageStoreSales28Days">在卖的店近 28 天店均卖了多少。</param>
/// <param name="StoreScaleFactor">本店规模系数（0.5–1.5）：本店近 28 天总销量 ÷ 在卖的那些店的平均总销量。</param>
/// <param name="FirstOrderQuantity">首批建议量 = 店均日销 × 规模系数 × 覆盖天数，按最小订货量向上取整。</param>
/// <param name="IsNewProduct">建档不满一年：看不出是不是季节货，标出来照常推荐。</param>
/// <param name="LastYearForwardRatio">去年同期往后 28 天全公司日均 ÷ 近 28 天全公司日均；算不出为空。</param>
public sealed record ReorderOpportunity(
    string StoreCode,
    string ProductCode,
    string SupplierCode,
    int SellingStoreCount,
    decimal AverageStoreSales28Days,
    decimal AverageStoreDailySales,
    decimal StoreScaleFactor,
    int CoverDays,
    int MinOrderQuantity,
    int FirstOrderQuantity,
    bool IsNewProduct,
    decimal? LastYearForwardRatio
);

/// <summary>
/// 别店好卖、本店没有（方案 3.9、第 10 节第 13 条）。订货推荐每天用它列清单，仓库配货也可以直接查某家店的某几个商品。
/// 不绑定供应商，也不绑定每天 05:00 那一次运行。
/// </summary>
public interface IStoreReorderOpportunityFinder
{
    /// <summary>
    /// 查一家店「别店好卖、本店没有」的商品和首批建议量，同一个供应商里按店均销量从高到低。
    /// 不在结果里 = 别的店卖得不够多，或者本店已经有了（有库存数据、近半年卖过或进过、有已订未到），
    /// 或者不该推荐（主档停用、仓库下架、本店下架、过了节的节日货、季节货、本店点过「不要」、总部排除、不是本店进货的供应商）。
    /// </summary>
    /// <param name="storeCode">哪家店；不要求启用了库存。</param>
    /// <param name="productCodes">只看这几个商品；空 = 全部。</param>
    /// <param name="today">按哪一天算：销量看到它的前一天为止。通常传分店当地的今天。</param>
    Task<IReadOnlyList<ReorderOpportunity>> FindAsync(
        string storeCode,
        IReadOnlyCollection<string>? productCodes,
        DateTime today,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// 一批分店 × 一批商品一次查完（配货矩阵这类「一页商品、所有分店」的页面用）。
    /// 结果和逐家店调 <see cref="FindAsync"/> 一样（每条带着是哪家店），只是全公司的销量只读这几个商品的、整批只读一遍，
    /// 各店的事实也只查这几个商品。
    /// </summary>
    /// <param name="storeCodes">哪几家店；重复的只算一次。</param>
    /// <param name="productCodes">看哪几个商品；必须给，整店的清单请逐店调 <see cref="FindAsync"/>。</param>
    /// <param name="today">按哪一天算。各店时区不同的话传悉尼的今天即可：销量统计本来就是按悉尼的日子记的。</param>
    Task<IReadOnlyList<ReorderOpportunity>> FindManyAsync(
        IReadOnlyCollection<string> storeCodes,
        IReadOnlyCollection<string> productCodes,
        DateTime today,
        CancellationToken cancellationToken = default);
}

/// <summary>判断「本店没有」和「该不该推荐」要知道的这家店的事。</summary>
/// <param name="OwnedProducts">本店有的商品：有库存数据、近半年卖过或进过货、有已订未到。</param>
/// <param name="RecentSuppliers">本店近一年进过货的澳洲供应商。</param>
/// <param name="ExcludedProducts">本店点过「不要」还没到期的，和总部排除的。</param>
internal sealed record StoreReorderStoreFacts(
    string StoreCode,
    DateTime Today,
    IReadOnlySet<string> OwnedProducts,
    IReadOnlySet<string> RecentSuppliers,
    IReadOnlySet<string> ExcludedProducts
);

internal sealed class StoreReorderOpportunityFinder(SqlSugarContext context, IProductOrderInnerService inners)
    : IStoreReorderOpportunityFinder
{
    /// <summary>一个供应商最多留这么多个，页面先列前 30 个。</summary>
    internal const int MaxPerSupplier = 200;

    private readonly ISqlSugarClient _db = context.Db;
    private readonly StoreInventoryReader _reader = new(context.Db);
    private readonly StoreReorderProductReader _products = new(context.Db);
    private CompanySales? _companySales;

    public async Task<IReadOnlyList<ReorderOpportunity>> FindAsync(
        string storeCode,
        IReadOnlyCollection<string>? productCodes,
        DateTime today,
        CancellationToken cancellationToken = default)
    {
        // 只问几个商品时，全公司的销量和这家店的事实都只查这几个：不为了几个商品把全公司 28 天的销量整读一遍。
        var wanted = productCodes == null ? null : StoreInventoryReader.DistinctCodes(productCodes);
        if (wanted is { Count: 0 })
        {
            return [];
        }
        var company = await LoadCompanySalesAsync(today, wanted, cancellationToken);
        return await FindForStoreAsync(storeCode.Trim(), wanted, today, company, cancellationToken);
    }

    public async Task<IReadOnlyList<ReorderOpportunity>> FindManyAsync(
        IReadOnlyCollection<string> storeCodes,
        IReadOnlyCollection<string> productCodes,
        DateTime today,
        CancellationToken cancellationToken = default)
    {
        var result = new List<ReorderOpportunity>();
        var wanted = StoreInventoryReader.DistinctCodes(productCodes);
        if (wanted.Count == 0)
        {
            return result;
        }
        // 全公司的数整批只读一遍；各店的事实逐店查，和单店调用走同一条路，规则只有一份。
        var company = await LoadCompanySalesAsync(today, wanted, cancellationToken);
        foreach (var storeCode in StoreInventoryReader.DistinctCodes(storeCodes))
        {
            cancellationToken.ThrowIfCancellationRequested();
            result.AddRange(await FindForStoreAsync(storeCode, wanted, today, company, cancellationToken));
        }
        return result;
    }

    /// <summary>把全公司近 28 天的销量（整店重算用的那一份）先读进来。读不出来会抛出来，调用方决定这一轮还做不做。</summary>
    public Task WarmUpAsync(DateTime today, CancellationToken cancellationToken) => LoadCompanySalesAsync(today, null, cancellationToken);

    private async Task<IReadOnlyList<ReorderOpportunity>> FindForStoreAsync(
        string code, IReadOnlyCollection<string>? wanted, DateTime today, CompanySales company, CancellationToken cancellationToken)
    {
        var documents = await _reader.LoadDocumentsAsync(code);
        var stocked = new List<string>();
        foreach (var codes in CodeChunks(wanted))
        {
            stocked.AddRange(await _db.Queryable<StoreStock>()
                .Where(stock => stock.StoreCode == code && stock.IsActive)
                .WhereIF(codes != null, stock => codes!.Contains(stock.ProductCode))
                .Select(stock => stock.ProductCode)
                .Distinct()
                .ToListAsync());
        }
        // 没有库存启用日可用时，已完成的单据都算在「近半年进过货」里，这里只看还没完成的订单和「已下单」。
        var onOrder = await new StoreReorderOnOrderReader(_db).LoadAsync(
            code, today, null, documents, new Dictionary<string, StockProduct>(), wanted);
        var facts = await LoadFactsAsync(code, today, documents, stocked.Concat(onOrder.Keys), wanted);
        return await FindAsync(facts, await new StoreReorderSettingsReader(_db).LoadAsync(code), wanted, company, cancellationToken);
    }

    /// <param name="knownProducts">已经知道本店有的商品（有库存数据的、有已订未到的），调用方手上有就不用再查。</param>
    /// <param name="productCodes">只看这几个商品；空 = 整店。</param>
    public async Task<StoreReorderStoreFacts> LoadFactsAsync(
        string storeCode,
        DateTime today,
        IReadOnlyCollection<StockDocument> documents,
        IEnumerable<string> knownProducts,
        IReadOnlyCollection<string>? productCodes = null)
    {
        var halfYearAgo = StoreReorderRules.HalfYearAgo(today);
        var oneYearAgo = StoreReorderRules.OneYearAgo(today);
        var yesterday = today.Date.AddDays(-1);
        var owned = new HashSet<string>(knownProducts, StringComparer.OrdinalIgnoreCase);

        var recentDocuments = documents.Where(document => document.DocumentDate >= halfYearAgo || document.EffectiveDate >= halfYearAgo);
        owned.UnionWith((await _reader.LoadLinesAsync(recentDocuments, productCodes))
            .Where(line => line.ProductCode != null && line.Quantity > 0)
            .Select(line => line.ProductCode!));
        foreach (var codes in CodeChunks(productCodes))
        {
            owned.UnionWith(await SqlServerSnapshotRead.ExecuteAsync(_db, () =>
                _db.Queryable<ProductStoreDailySalesStatistic>().With(SqlWith.Null)
                    .Where(sale => sale.BranchCode == storeCode && sale.Date >= halfYearAgo && sale.Date <= yesterday)
                    .WhereIF(codes != null, sale => codes!.Contains(sale.ProductCode))
                    .GroupBy(sale => sale.ProductCode)
                    .Having(sale => SqlFunc.AggregateSum(sale.TotalQuantity) > 0)
                    .Select(sale => sale.ProductCode)
                    .ToListAsync()));
        }

        var suppliers = documents
            .Where(document => document.MovementType == StoreStockMovementTypes.SupplierInvoice
                && document.DocumentDate >= oneYearAgo
                && !string.IsNullOrWhiteSpace(document.SupplierCode))
            .Select(document => document.SupplierCode!.Trim())
            .ToHashSet(StringComparer.OrdinalIgnoreCase);

        return new StoreReorderStoreFacts(storeCode, today.Date, owned, suppliers, await LoadExcludedAsync(storeCode, today));
    }

    /// <summary>这家店现在不推荐的商品：本店点过「不要」还没到期的，和总部排除的。</summary>
    public async Task<IReadOnlySet<string>> LoadExcludedAsync(string storeCode, DateTime today)
    {
        var day = today.Date;
        return (await _db.Queryable<StoreReorderDismissal>()
            .Where(row => row.IsActive && (row.StoreCode == storeCode || row.StoreCode == "")
                && (row.ExpiresDate == null || row.ExpiresDate >= day))
            .Select(row => row.ProductCode)
            .ToListAsync())
            .ToHashSet(StringComparer.OrdinalIgnoreCase);
    }

    /// <summary>整店的清单（每天重算用）：全公司的销量读整份，一轮任务里只读一遍。</summary>
    public async Task<IReadOnlyList<ReorderOpportunity>> FindAsync(
        StoreReorderStoreFacts facts,
        StoreReorderSettings settings,
        IReadOnlyCollection<string>? productCodes,
        CancellationToken cancellationToken) =>
        await FindAsync(facts, settings, productCodes, await LoadCompanySalesAsync(facts.Today, null, cancellationToken), cancellationToken);

    private async Task<IReadOnlyList<ReorderOpportunity>> FindAsync(
        StoreReorderStoreFacts facts,
        StoreReorderSettings settings,
        IReadOnlyCollection<string>? productCodes,
        CompanySales company,
        CancellationToken cancellationToken)
    {
        var thresholds = settings.Thresholds;
        var wanted = productCodes == null ? null : StoreInventoryReader.DistinctCodes(productCodes).ToHashSet(StringComparer.OrdinalIgnoreCase);

        // 先用内存里的数筛：别的店卖得够多，本店没有，也没被排除。剩下的才去查档案。
        var selling = new Dictionary<string, List<StoreQuantity>>(StringComparer.OrdinalIgnoreCase);
        foreach (var (productCode, stores) in company.ByProduct)
        {
            if ((wanted != null && !wanted.Contains(productCode))
                || facts.OwnedProducts.Contains(productCode)
                || facts.ExcludedProducts.Contains(productCode))
            {
                continue;
            }
            var sellers = stores
                .Where(store => store.Quantity > 0 && !string.Equals(store.StoreCode, facts.StoreCode, StringComparison.OrdinalIgnoreCase))
                .ToList();
            if (sellers.Count >= thresholds.MinStores && (decimal)sellers.Average(store => store.Quantity) >= thresholds.MinAverageSales)
            {
                selling[productCode] = sellers;
            }
        }
        if (selling.Count == 0)
        {
            return [];
        }

        var products = await _products.LoadAsync(selling.Keys);
        var delisted = await _products.LoadStoreDelistedAsync(facts.StoreCode, selling.Keys);
        var candidates = products.Values
            .Where(product => product.IsOrderable && IsSupplierInScope(product, facts) && !delisted.Contains(product.ProductCode))
            .ToList();
        var pastHoliday = await LoadHolidayStatesAsync(candidates.Select(product => product.ProductCode), facts.Today);
        var childCounts = await _products.LoadSetChildCountsAsync(candidates.Select(product => product.ProductCode).ToList());
        var innerQuantities = await inners.GetEffectiveAsync(candidates.Select(product => product.ProductCode).ToList(), cancellationToken);
        var storeTotal = company.StoreTotals.GetValueOrDefault(facts.StoreCode);

        var result = new List<ReorderOpportunity>();
        foreach (var product in candidates)
        {
            var isNew = product.CreatedAt > StoreReorderRules.OneYearAgo(facts.Today);
            var holiday = pastHoliday.GetValueOrDefault(product.ProductCode);
            if (holiday == HolidayState.Past)
            {
                continue;
            }
            var ratio = company.LastYearForwardDays >= StoreReorderRules.MinLastYearDays
                ? StoreReorderRules.LastYearForwardRatio(
                    (decimal)company.ByProduct[product.ProductCode].Sum(store => store.Quantity) / StoreReorderRules.SalesWindowDays,
                    (decimal)company.LastYearForward.GetValueOrDefault(product.ProductCode) / company.LastYearForwardDays)
                : null;
            // 清单上写着正当季的不再猜；建档不满一年的看不出季节，照常推荐。
            if (holiday != HolidayState.InSeason && !isNew && StoreReorderRules.IsSeasonal(ratio))
            {
                continue;
            }

            var sellers = selling[product.ProductCode];
            // 套装的销量是各子项合计的件数，折成套。
            var unit = Math.Max(1, childCounts.GetValueOrDefault(product.ProductCode));
            // 店均先化到两位小数再往下算：存下来的就是这个数，以后当场重算（总部改了最小订货量）用它才和今天算的一样。
            var averageSales = Math.Round((decimal)sellers.Average(store => store.Quantity) / unit, 2, MidpointRounding.AwayFromZero);
            var averageDaily = averageSales / StoreReorderRules.SalesWindowDays;
            var scale = StoreReorderRules.StoreScale(
                storeTotal, sellers.Average(store => company.StoreTotals.GetValueOrDefault(store.StoreCode)));
            var coverDays = settings.For(product.SupplierCode).CoverDays;
            var inner = innerQuantities.GetValueOrDefault(product.ProductCode, 1);
            result.Add(new ReorderOpportunity(
                facts.StoreCode,
                product.ProductCode,
                product.SupplierCode,
                sellers.Count,
                averageSales,
                Math.Round(averageDaily, 4, MidpointRounding.AwayFromZero),
                scale,
                coverDays,
                inner,
                StoreReorderRules.FirstOrder(averageSales, scale, coverDays, inner),
                isNew,
                ratio));
        }
        return result
            .GroupBy(item => item.SupplierCode, StringComparer.OrdinalIgnoreCase)
            .SelectMany(group => group
                .OrderByDescending(item => item.AverageStoreSales28Days)
                .ThenBy(item => item.ProductCode, StringComparer.OrdinalIgnoreCase)
                .Take(MaxPerSupplier))
            .ToList();
    }

    /// <summary>商品清单按每次查询的上限切块；没给清单（整店）时只有一块「不限」。</summary>
    private static IEnumerable<List<string>?> CodeChunks(IReadOnlyCollection<string>? productCodes) =>
        productCodes == null
            ? [null]
            : productCodes.Chunk(StoreInventoryReader.CodesPerQuery).Select(chunk => (List<string>?)chunk.ToList());

    /// <summary>只推仓库商品，和本店近一年进过货的供应商：没打过交道的供应商，店里订不了。</summary>
    private static bool IsSupplierInScope(ReorderProduct product, StoreReorderStoreFacts facts) =>
        StoreReorderRules.IsWarehouse(product.SupplierCode)
        || (product.SupplierCode.Length > 0 && facts.RecentSuppliers.Contains(product.SupplierCode));

    private enum HolidayState
    {
        NotListed = 0,
        InSeason = 1,
        Past = 2,
    }

    /// <summary>节日商品清单里的商品现在是正当季还是过了节；清单上只标了「自定义」「Diaries」的没有固定节期，当没标。</summary>
    private async Task<Dictionary<string, HolidayState>> LoadHolidayStatesAsync(IEnumerable<string> productCodes, DateTime today)
    {
        var result = new Dictionary<string, HolidayState>(StringComparer.OrdinalIgnoreCase);
        foreach (var chunk in StoreInventoryReader.DistinctCodes(productCodes).Chunk(StoreInventoryReader.CodesPerQuery))
        {
            var codes = chunk.ToList();
            var rows = await _db.Queryable<HolidayProduct>()
                .Where(row => !row.IsDeleted && codes.Contains(row.ProductCode))
                .Select(row => new { row.ProductCode, row.HolidayType })
                .ToListAsync();
            foreach (var group in rows.GroupBy(row => row.ProductCode.Trim(), StringComparer.OrdinalIgnoreCase))
            {
                var seasons = group.Select(row => row.HolidayType).Distinct().Where(StoreReorderRules.HasFixedSeason).ToList();
                if (seasons.Count == 0)
                {
                    continue;
                }
                // 同时挂在两个节日下面的，只要有一个正当季就还能卖。
                result[group.Key] = seasons.Any(type => !StoreReorderRules.IsPastHoliday(type, today))
                    ? HolidayState.InSeason
                    : HolidayState.Past;
            }
        }
        return result;
    }

    /// <summary>
    /// 全公司近 28 天各店各商品的销量，和去年同期往后 28 天各商品的销量。
    /// 不给商品清单 = 整份（几十万行），一次请求（一轮任务）里只读一遍、留在这个实例里；
    /// 给了清单只读这几个商品的，各店的总销量另外按分店汇总一次，不留（整份的已经在手上就直接用它）。
    /// </summary>
    private async Task<CompanySales> LoadCompanySalesAsync(
        DateTime today, IReadOnlyCollection<string>? productCodes, CancellationToken cancellationToken)
    {
        if (_companySales is { } cached && cached.Today == today.Date)
        {
            return cached;
        }
        var windows = new ForecastWindows(today);
        var activeStores = (await _db.Queryable<Store>()
            .Where(store => store.IsActive && !store.IsDeleted)
            .Select(store => store.StoreCode)
            .ToListAsync())
            .Where(code => !string.IsNullOrWhiteSpace(code))
            .Select(code => code.Trim())
            .ToHashSet(StringComparer.OrdinalIgnoreCase);

        var loaded = await SqlServerSnapshotRead.ExecuteAsync(_db, async () =>
        {
            var previousToken = _db.Ado.CancellationToken;
            _db.Ado.CancellationToken = cancellationToken;
            try
            {
                var recent = new List<ProductQuantityRow>();
                var lastYear = new List<ProductQuantityRow>();
                foreach (var codes in CodeChunks(productCodes))
                {
                    recent.AddRange(await _db.Queryable<ProductStoreDailySalesStatistic>().With(SqlWith.Null)
                        .Where(sale => sale.Date >= windows.RecentFrom && sale.Date <= windows.RecentThrough)
                        .WhereIF(codes != null, sale => codes!.Contains(sale.ProductCode))
                        .GroupBy(sale => new { sale.BranchCode, sale.ProductCode })
                        .Select(sale => new ProductQuantityRow
                        {
                            StoreCode = sale.BranchCode,
                            ProductCode = sale.ProductCode,
                            Quantity = SqlFunc.AggregateSum(sale.TotalQuantity),
                        })
                        .ToListAsync());
                    lastYear.AddRange(await _db.Queryable<ProductStoreDailySalesStatistic>().With(SqlWith.Null)
                        .Where(sale => sale.Date >= windows.LastYearForwardFrom && sale.Date <= windows.LastYearForwardThrough)
                        .WhereIF(codes != null, sale => codes!.Contains(sale.ProductCode))
                        .GroupBy(sale => sale.ProductCode)
                        .Select(sale => new ProductQuantityRow
                        {
                            ProductCode = sale.ProductCode,
                            Quantity = SqlFunc.AggregateSum(sale.TotalQuantity),
                        })
                        .ToListAsync());
                }
                // 只读了几个商品时，各店的总销量（算规模系数用）不能从上面的行里加，另外按分店汇总一次。
                var totals = productCodes == null
                    ? null
                    : await _db.Queryable<ProductStoreDailySalesStatistic>().With(SqlWith.Null)
                        .Where(sale => sale.Date >= windows.RecentFrom && sale.Date <= windows.RecentThrough)
                        .GroupBy(sale => sale.BranchCode)
                        .Select(sale => new ProductQuantityRow
                        {
                            StoreCode = sale.BranchCode,
                            Quantity = SqlFunc.AggregateSum(sale.TotalQuantity),
                        })
                        .ToListAsync();
                var lastYearDays = await _db.Queryable<ProductStoreDailySalesStatistic>().With(SqlWith.Null)
                    .Where(sale => sale.Date >= windows.LastYearForwardFrom && sale.Date <= windows.LastYearForwardThrough)
                    .GroupBy(sale => sale.Date)
                    .Select(sale => sale.Date)
                    .ToListAsync();
                return (recent, lastYear, totals, lastYearDays.Count);
            }
            finally
            {
                _db.Ado.CancellationToken = previousToken;
            }
        });

        var byProduct = new Dictionary<string, List<StoreQuantity>>(StringComparer.OrdinalIgnoreCase);
        var storeTotals = new Dictionary<string, decimal>(StringComparer.OrdinalIgnoreCase);
        foreach (var row in loaded.recent)
        {
            var storeCode = row.StoreCode.Trim();
            // 已经关掉的店不算「别的店」。
            if (!activeStores.Contains(storeCode))
            {
                continue;
            }
            var productCode = row.ProductCode.Trim();
            if (!byProduct.TryGetValue(productCode, out var stores))
            {
                byProduct[productCode] = stores = [];
            }
            stores.Add(new StoreQuantity(storeCode, row.Quantity));
            if (loaded.totals == null)
            {
                storeTotals[storeCode] = storeTotals.GetValueOrDefault(storeCode) + row.Quantity;
            }
        }
        foreach (var row in loaded.totals ?? [])
        {
            var storeCode = row.StoreCode.Trim();
            if (activeStores.Contains(storeCode))
            {
                storeTotals[storeCode] = storeTotals.GetValueOrDefault(storeCode) + row.Quantity;
            }
        }
        var lastYearForward = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        foreach (var row in loaded.lastYear)
        {
            var productCode = row.ProductCode.Trim();
            lastYearForward[productCode] = lastYearForward.GetValueOrDefault(productCode) + row.Quantity;
        }
        var sales = new CompanySales(today.Date, byProduct, storeTotals, lastYearForward, loaded.Count);
        if (productCodes == null)
        {
            _companySales = sales;
        }
        return sales;
    }

    private sealed record StoreQuantity(string StoreCode, int Quantity);

    /// <param name="LastYearForwardDays">去年那 28 天里全公司有几天有销量统计；太少就不判断季节货。</param>
    private sealed record CompanySales(
        DateTime Today,
        Dictionary<string, List<StoreQuantity>> ByProduct,
        Dictionary<string, decimal> StoreTotals,
        Dictionary<string, int> LastYearForward,
        int LastYearForwardDays);
}

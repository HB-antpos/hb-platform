using BlazorApp.Api.Data;
using BlazorApp.Api.Features.StoreInventory;
using BlazorApp.Api.Features.StoreInventory.Reorder;
using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Features.StoreAllocation;

public interface IStoreAllocationSuggestionService
{
    /// <summary>一批仓库商品在各店的建议配货量、已订未到和「别店好卖」。</summary>
    Task<StoreAllocationResult<StoreAllocationSuggestionsDto>> GetSuggestionsAsync(
        StoreAllocationSuggestionRequest? request, CancellationToken cancellationToken = default);
}

/// <summary>
/// 配货矩阵每一格的建议配货量（方案 3.10）。和矩阵分开取：矩阵只读库存，很快；这里要读销量、各店的单据和全公司的数，
/// 慢一些，算不出来也不该连累矩阵。页面先把库存显示出来，建议量随后补上，补不上就由总部手填。
///
/// 数字全部来自订货推荐（第 3 批）的入口，这里不另算一套：同样的库存、销量和单据，两个页面算出来的是同一个数。
/// 两边不是同一时刻算的：分店那一页是每天重算时存下来的，这里是打开页面时现算的。白天库存随销量在变、
/// 总部刚生成的配货单这里马上扣掉，同一格可以差出一个最小订货量，这不算对不上。
/// - 有库存数据的格子：建议配货量 = 预计日均 × 覆盖天数 − 当前库存 − 已订未到，按最小订货量向上取整；
/// - 没有库存数据、别的店好卖的格子：标「别店好卖」，给首批建议量。该不该推荐由订货推荐那边判断：
///   主档上的供应商不是仓库的仓库商品，要这家店近一年从那个供应商进过货才标，别的店不标，由总部手填；
/// - 覆盖天数用仓库在订货设置里的参数（订货周期 + 到货天数 + 安全天数），分店单独设过的用分店的。
///
/// 不给建议量的：没启用库存的店、库存还没算出来的店、新店；主档停用、无码、仓库已下架的商品；这家店自己下架了的商品。
/// 只读，不写任何东西。分店点过「已下单」的货到了之后，那一笔要等每天的重算才结掉，在那之前这里还把它算在路上，
/// 会少配一点（只有主档供应商不是仓库的仓库商品会这样：仓库的货不能点「已下单」）。
///
/// 一次请求要逐店读单据，启用库存的店越多越慢；销量预测里「店 × 供应商」的同比不按商品筛，翻一页就重读一遍。
/// 启用的店多起来之前要量一下这个接口的耗时。
/// </summary>
internal sealed class StoreAllocationSuggestionService(
    SqlSugarContext context,
    IStoreAllocationGate gate,
    IStoreSalesForecastService forecasts,
    IProductOrderInnerService inners,
    IStoreReorderOpportunityFinder finder
) : IStoreAllocationSuggestionService
{
    /// <summary>一次最多算多少个商品：和矩阵一页的上限一样。</summary>
    internal const int MaxProducts = StoreAllocationMatrixService.MaxPageSize;

    private readonly ISqlSugarClient _db = context.Db;
    private readonly StoreInventoryReader _reader = new(context.Db);
    private readonly StoreReorderProductReader _products = new(context.Db);
    private readonly StoreReorderSettingsReader _settings = new(context.Db);
    private readonly StoreReorderOnOrderReader _onOrder = new(context.Db);

    public async Task<StoreAllocationResult<StoreAllocationSuggestionsDto>> GetSuggestionsAsync(
        StoreAllocationSuggestionRequest? request, CancellationToken cancellationToken = default)
    {
        if (!await gate.IsAvailableAsync())
        {
            return StoreAllocationResult<StoreAllocationSuggestionsDto>.Fail(
                409, StoreAllocationErrorCodes.NotAvailable, "还没有分店启用库存，仓库配货暂时不能用");
        }
        var requested = StoreInventoryReader.DistinctCodes(request?.ProductCodes ?? []);
        if (requested.Count > MaxProducts)
        {
            return StoreAllocationResult<StoreAllocationSuggestionsDto>.Fail(
                400, StoreAllocationErrorCodes.InvalidRequest, $"一次最多算 {MaxProducts} 个商品的建议配货量");
        }

        // 算得出建议量的店：启用了库存、已经算过、不是新店。没启用和还在算的没有库存可依据；新店没有销量，由总部手填。
        var stores = (await StoreAllocationMatrixService.LoadStoresAsync(_db))
            .Where(store => store.StockEnabled && store.StockDate != null && !store.IsNewStore)
            .ToList();
        // 算得出建议量的商品：得是仓库商品，其余和订货推荐同一个判断（主档在用、不是无码商品、仓库还在供货）。
        var archive = await _products.LoadAsync(requested);
        var codes = requested
            .Where(code => archive.TryGetValue(code, out var product) && product.IsWarehouseProduct && product.IsOrderable)
            .ToList();
        if (stores.Count == 0 || codes.Count == 0)
        {
            return StoreAllocationResult<StoreAllocationSuggestionsDto>.Ok(new StoreAllocationSuggestionsDto([], [], []));
        }

        var products = await _reader.LoadProductsAsync(codes);
        var innerByCode = await inners.GetEffectiveAsync(codes, cancellationToken);
        var storeCodes = stores.Select(store => store.StoreCode).ToList();
        var enabledDates = (await _db.Queryable<StoreStockSetting>()
            .Where(setting => setting.IsEnabled && storeCodes.Contains(setting.StoreCode))
            .Select(setting => new { setting.StoreCode, setting.EnabledDate })
            .ToListAsync())
            .ToDictionary(setting => setting.StoreCode, setting => setting.EnabledDate.Date, StringComparer.OrdinalIgnoreCase);

        // 第一遍：每家店的覆盖天数、已订未到、本店下架，和这一组店的销量预测。
        // 库存算到哪一天，建议量就按哪一天算：销量看到它的前一天，和订货推荐每天重算用的是同一个日子。
        // 正常情况各店是同一天，只有一组。
        var groups = new List<DayGroup>();
        foreach (var sameDay in stores.GroupBy(store => store.StockDate!.Value))
        {
            var today = sameDay.Key.ToDateTime(TimeOnly.MinValue);
            var forecast = await forecasts.ForecastAsync(
                sameDay.Select(store => store.StoreCode).ToList(), codes, today, cancellationToken);
            var plans = new List<StorePlan>();
            foreach (var store in sameDay)
            {
                // 页面翻走了（请求被掐掉）就停：一家店要读好几组单据，不替没人看的页面读完。
                cancellationToken.ThrowIfCancellationRequested();
                var storeCode = store.StoreCode;
                // 覆盖天数用仓库的：配的是仓库的货，不看商品主档上写的是哪个供应商。
                var days = (await _settings.LoadAsync(storeCode)).For(StoreReorderRules.WarehouseSupplierCode);
                // 已订未到里包括还没发出的配货单：刚生成过配货单的格子，建议量会跟着少，不会配两遍。
                var onOrder = await _onOrder.LoadAsync(
                    storeCode,
                    today,
                    enabledDates.TryGetValue(storeCode, out var enabledDate) ? enabledDate : null,
                    await _reader.LoadDocumentsAsync(storeCode),
                    products,
                    codes);
                plans.Add(new StorePlan(storeCode, days, onOrder, await _products.LoadStoreDelistedAsync(storeCode, codes)));
            }
            groups.Add(new DayGroup(today, forecast, plans));
        }

        // 库存排在各店的单据之后读，和订货推荐重算时同一个次序。读单据和读库存之间有店入了库：
        // 先读单据的话这批货顶多算重一次（已订未到里有它，库存里也有它），少配一点，重新取一次就对了；
        // 反过来先读库存，这批货两头都没算上，建议量会多出一整批，照着配就是重复发货。
        // 和矩阵读的是同一个查询，只是比矩阵晚读一步：格子上的库存和这里用的，隔着这一两秒。
        var stocks = (await StoreAllocationMatrixService.LoadStocksAsync(_db, stores, codes))
            .GroupBy(stock => stock.StoreCode, StringComparer.OrdinalIgnoreCase)
            .ToDictionary(
                group => group.Key,
                group => group.ToLookup(stock => stock.ProductCode, StringComparer.OrdinalIgnoreCase),
                StringComparer.OrdinalIgnoreCase);

        // 第二遍：逐格算。
        var parameters = new List<StoreAllocationSuggestionStoreDto>(stores.Count);
        var suggestions = new List<StoreAllocationSuggestionDto>();
        foreach (var group in groups)
        {
            var noStock = new List<NoStockCell>();
            foreach (var plan in group.Stores)
            {
                var storeCode = plan.StoreCode;
                var days = plan.Days;
                parameters.Add(new StoreAllocationSuggestionStoreDto(storeCode, days.OrderCycleDays, days.LeadTimeDays, days.SafetyDays));
                var rows = stocks.GetValueOrDefault(storeCode);
                foreach (var code in codes)
                {
                    // 这家店自己下架了的不再补货；主档里刚被删掉的查不到，跳过。
                    if (plan.Delisted.Contains(code) || !products.TryGetValue(code, out var product))
                    {
                        continue;
                    }
                    var pending = (plan.OnOrder.GetValueOrDefault(code) ?? OnOrder.None).Quantity;
                    // 当前库存和矩阵的格子同一个算法：套装是各子项合计折成套。
                    var figures = StockFigures.BuildItem(product, rows?[code] ?? [], null);
                    if (figures.Source == StoreInventoryCodes.NoStock)
                    {
                        // 没有库存数据不给建议量；是不是「别店好卖」等这一组店都看完一起查。
                        noStock.Add(new NoStockCell(storeCode, code, days.CoverDays, pending));
                        continue;
                    }

                    var sales = group.Forecast.Get(storeCode, code);
                    var decision = StoreReorderRules.Decide(
                        (product.IsSet ? figures.SetQuantity : figures.Quantity) ?? 0m,
                        sales.ForecastDaily,
                        days.CoverDays,
                        days.LeadSafetyDays,
                        pending,
                        innerByCode.GetValueOrDefault(code, 1));
                    var quantity = decision?.SuggestedQuantity ?? 0;
                    // 不用配、也没有在路上的货：这一格没什么可说的，不返回。
                    if (quantity > 0 || pending > 0)
                    {
                        suggestions.Add(new StoreAllocationSuggestionDto
                        {
                            ProductCode = code,
                            StoreCode = storeCode,
                            Quantity = quantity,
                            ForecastDailySales = sales.ForecastDaily,
                            OnOrderQuantity = pending > 0 ? pending : null,
                        });
                    }
                }
            }
            suggestions.AddRange(await FindFirstOrdersAsync(noStock, group.Today, cancellationToken));
        }

        return StoreAllocationResult<StoreAllocationSuggestionsDto>.Ok(new StoreAllocationSuggestionsDto(
            parameters,
            codes.Select(code => new StoreAllocationSuggestionProductDto(code, innerByCode.GetValueOrDefault(code, 1))).ToList(),
            suggestions));
    }

    /// <summary>
    /// 没有库存数据的格子：别的店好卖的标出来、给首批建议量；只是已经订了还没到的，把在路上的数量带上。
    /// 「本店没有」「别的店好卖」「该不该推荐」都由订货推荐那边判断，这里只取结果。
    /// </summary>
    private async Task<List<StoreAllocationSuggestionDto>> FindFirstOrdersAsync(
        IReadOnlyList<NoStockCell> cells, DateTime today, CancellationToken cancellationToken)
    {
        var result = new List<StoreAllocationSuggestionDto>();
        if (cells.Count == 0)
        {
            return result;
        }
        var found = (await finder.FindManyAsync(
                StoreInventoryReader.DistinctCodes(cells.Select(cell => cell.StoreCode)),
                StoreInventoryReader.DistinctCodes(cells.Select(cell => cell.ProductCode)),
                today,
                cancellationToken))
            .GroupBy(item => CellKey(item.StoreCode, item.ProductCode))
            .ToDictionary(group => group.Key, group => group.First());
        foreach (var cell in cells)
        {
            if (found.TryGetValue(CellKey(cell.StoreCode, cell.ProductCode), out var opportunity))
            {
                result.Add(new StoreAllocationSuggestionDto
                {
                    ProductCode = cell.ProductCode,
                    StoreCode = cell.StoreCode,
                    // 按仓库的覆盖天数重算一遍：商品主档上写的供应商不是仓库时，订货推荐那边的首批量是按那个供应商的天数算的。
                    Quantity = StoreReorderRules.FirstOrder(
                        opportunity.AverageStoreSales28Days, opportunity.StoreScaleFactor, cell.CoverDays, opportunity.MinOrderQuantity),
                    SellsElsewhere = true,
                    SellingStoreCount = opportunity.SellingStoreCount,
                    AverageStoreSales28Days = opportunity.AverageStoreSales28Days,
                });
            }
            else if (cell.OnOrderQuantity > 0)
            {
                result.Add(new StoreAllocationSuggestionDto
                {
                    ProductCode = cell.ProductCode,
                    StoreCode = cell.StoreCode,
                    OnOrderQuantity = cell.OnOrderQuantity,
                });
            }
        }
        return result;
    }

    /// <summary>分店编码和商品编码都不分大小写。</summary>
    private static string CellKey(string storeCode, string productCode) =>
        $"{storeCode.Trim().ToUpperInvariant()}\u001f{productCode.Trim().ToUpperInvariant()}";

    /// <summary>库存算到同一天的一组店：这一天、这组店的销量预测、每家店读好的东西。</summary>
    private sealed record DayGroup(DateTime Today, StoreSalesForecasts Forecast, IReadOnlyList<StorePlan> Stores);

    /// <summary>一家店算建议量要用的：仓库的覆盖天数、已订未到、这家店自己下架的商品。</summary>
    private sealed record StorePlan(
        string StoreCode, ReorderParameters Days, IReadOnlyDictionary<string, OnOrder> OnOrder, IReadOnlySet<string> Delisted);

    /// <summary>一个没有库存数据的格子。</summary>
    /// <param name="StoreCode">哪家店。</param>
    /// <param name="ProductCode">哪个商品。</param>
    /// <param name="CoverDays">这家店按仓库的参数算出来的覆盖天数。</param>
    /// <param name="OnOrderQuantity">已经订了、还没到店的数量。</param>
    private sealed record NoStockCell(string StoreCode, string ProductCode, int CoverDays, decimal OnOrderQuantity);
}

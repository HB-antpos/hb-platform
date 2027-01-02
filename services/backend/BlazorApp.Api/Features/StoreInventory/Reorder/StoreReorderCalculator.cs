using System.Diagnostics;
using BlazorApp.Api.Data;
using BlazorApp.Shared.Models;
using SqlSugar;

namespace BlazorApp.Api.Features.StoreInventory.Reorder;

internal enum StoreReorderRunOutcome
{
    Calculated,

    /// <summary>这家店没启用库存，或者库存还没算出来。</summary>
    NotReady,

    /// <summary>别处正在算这家店，这一次让开。</summary>
    Busy,
}

internal sealed record StoreReorderRunResult(StoreReorderRunOutcome Outcome, int SuggestionCount = 0, int OpportunityCount = 0);

/// <summary>
/// 算一家店的订货推荐和别店好卖（方案 3.9）。每天开门前由 StoreReorderWorker 逐店调用，页面上点「刷新」也走这里。
/// 分两段：先在事务外把销量、档案、全公司的数读好算好（慢的都在这里），
/// 再拿着这家店的锁结算「已下单」、算已订未到、把整店的结果换掉。中途失败不会留下半截结果。
/// </summary>
internal sealed class StoreReorderCalculator(
    SqlSugarContext context,
    IStoreSalesForecastService forecasts,
    IProductOrderInnerService inners,
    StoreReorderOpportunityFinder finder,
    TimeProvider timeProvider,
    ILogger<StoreReorderCalculator> logger
)
{
    private const int RowsPerWrite = 200;

    private readonly ISqlSugarClient _db = context.Db;
    private readonly StoreInventoryReader _reader = new(context.Db);
    private readonly StoreReorderProductReader _products = new(context.Db);
    private readonly StoreReorderOnOrderReader _onOrder = new(context.Db);

    /// <param name="trigger">见 <see cref="StoreReorderRunTriggers"/>。</param>
    public async Task<StoreReorderRunResult> RunAsync(string storeCode, int trigger, string? triggeredByName, CancellationToken cancellationToken)
    {
        if (await _db.Queryable<StoreStockSetting>().FirstAsync(item => item.StoreCode == storeCode) is not { IsEnabled: true, StockDate: { } stockDate } setting)
        {
            return new StoreReorderRunResult(StoreReorderRunOutcome.NotReady);
        }
        // 库存算到哪一天，订货就按哪一天算：销量看到它的前一天，和库存用的是同一批数。
        var runDate = stockDate.Date;
        var startedAt = timeProvider.GetUtcNow().UtcDateTime;
        var elapsed = Stopwatch.StartNew();
        try
        {
            var plan = await PrepareAsync(setting, runDate, cancellationToken);
            var result = await ApplyAsync(plan, trigger, triggeredByName, startedAt, elapsed);
            logger.LogInformation(
                "订货推荐已重算: Store={StoreCode}, Date={RunDate:yyyy-MM-dd}, Outcome={Outcome}, Suggestions={Suggestions}, Opportunities={Opportunities}, ElapsedMs={ElapsedMs}",
                setting.StoreCode, runDate, result.Outcome, result.SuggestionCount, result.OpportunityCount, elapsed.ElapsedMilliseconds);
            return result;
        }
        catch (Exception exception) when (!cancellationToken.IsCancellationRequested)
        {
            // 记下失败和次数：任务当天最多再试几次，页面上也看得到上次是什么时候、为什么没算出来。
            await SaveRunAsync(
                setting.StoreCode, runDate, StoreReorderRunStatuses.Failed, trigger, triggeredByName, startedAt, elapsed, 0, 0, exception.Message);
            throw;
        }
    }

    private async Task<Plan> PrepareAsync(StoreStockSetting setting, DateTime runDate, CancellationToken cancellationToken)
    {
        var storeCode = setting.StoreCode;
        var settings = await new StoreReorderSettingsReader(_db).LoadAsync(storeCode);
        var stocks = (await _reader.LoadStocksAsync(storeCode)).Where(row => row.IsActive).ToList();
        var documents = await _reader.LoadDocumentsAsync(storeCode);
        var forecast = (await forecasts.ForecastAsync([storeCode], null, runDate, cancellationToken)).ForStore(storeCode);

        // 要看的商品：有库存数据的，加上近 28 天在卖、却没有库存数据的（只提示先盘点，不给建议量）。
        var candidates = StoreInventoryReader.DistinctCodes(
            stocks.Select(row => row.ProductCode).Concat(forecast.Where(item => item.Value.RecentQuantity > 0).Select(item => item.Key)));
        var stockProducts = await _reader.LoadProductsAsync(candidates);
        var products = await _products.LoadAsync(candidates);
        var delisted = await _products.LoadStoreDelistedAsync(storeCode, candidates);

        var onOrder = await _onOrder.LoadAsync(storeCode, runDate, setting.EnabledDate.Date, documents, stockProducts);
        var facts = await finder.LoadFactsAsync(storeCode, runDate, documents, stocks.Select(row => row.ProductCode).Concat(onOrder.Keys));
        var opportunities = await finder.FindAsync(facts, settings, null, cancellationToken);
        // 别店好卖的商品本店没有，档案要另外取，价格和订货建议的一起查。
        foreach (var (code, product) in await _products.LoadAsync(opportunities.Select(item => item.ProductCode)))
        {
            products[code] = product;
        }

        return new Plan(
            setting,
            runDate,
            settings,
            documents,
            stockProducts,
            products,
            await _products.LoadPricesAsync(storeCode, products),
            await inners.GetEffectiveAsync(candidates, cancellationToken),
            delisted,
            stocks.ToLookup(row => row.ProductCode, StringComparer.OrdinalIgnoreCase),
            forecast,
            opportunities);
    }

    private async Task<StoreReorderRunResult> ApplyAsync(Plan plan, int trigger, string? triggeredByName, DateTime startedAt, Stopwatch elapsed)
    {
        var storeCode = plan.Setting.StoreCode;
        await _db.Ado.BeginTranAsync();
        try
        {
            if (!await StoreReorderLock.TryAcquireAsync(_db, storeCode))
            {
                await _db.Ado.RollbackTranAsync();
                return new StoreReorderRunResult(StoreReorderRunOutcome.Busy);
            }
            var now = timeProvider.GetUtcNow().UtcDateTime;
            // 先把到货的、过期的「已下单」结掉，再算已订未到：拿着锁算，这时点的「已下单」不会丢。
            await new StoreReorderPlacedOrderSettler(_db).SettleAsync(storeCode, plan.RunDate, now);
            var onOrder = await _onOrder.LoadAsync(
                storeCode, plan.RunDate, plan.Setting.EnabledDate.Date, plan.Documents, plan.StockProducts);

            var suggestions = BuildSuggestions(plan, onOrder, now);
            var opportunities = await BuildOpportunitiesAsync(plan, onOrder, now);
            await _db.Deleteable<StoreReorderSuggestion>().Where(row => row.StoreCode == storeCode).ExecuteCommandAsync();
            foreach (var chunk in suggestions.Chunk(RowsPerWrite))
            {
                await _db.Insertable(chunk.ToList()).ExecuteCommandAsync();
            }
            await _db.Deleteable<StoreReorderOpportunity>().Where(row => row.StoreCode == storeCode).ExecuteCommandAsync();
            foreach (var chunk in opportunities.Chunk(RowsPerWrite))
            {
                await _db.Insertable(chunk.ToList()).ExecuteCommandAsync();
            }
            await SaveRunAsync(
                storeCode, plan.RunDate, StoreReorderRunStatuses.Succeeded, trigger, triggeredByName, startedAt, elapsed,
                suggestions.Count, opportunities.Count, null);
            await _db.Ado.CommitTranAsync();
            return new StoreReorderRunResult(StoreReorderRunOutcome.Calculated, suggestions.Count, opportunities.Count);
        }
        catch
        {
            await _db.Ado.RollbackTranAsync();
            throw;
        }
    }

    private static List<StoreReorderSuggestion> BuildSuggestions(Plan plan, IReadOnlyDictionary<string, OnOrder> onOrder, DateTime now)
    {
        var rows = new List<StoreReorderSuggestion>();
        foreach (var (code, stockProduct) in plan.StockProducts)
        {
            // 主档停用、仓库下架的订不了；没填供应商的不知道找谁订；本店自己下架了的不再补货。
            if (!plan.Products.TryGetValue(code, out var product)
                || !product.IsOrderable
                || product.SupplierCode.Length == 0
                || plan.StoreDelisted.Contains(code))
            {
                continue;
            }
            // 当前库存和来源只从库存的读取入口拿：套装是各子项合计折成套，来源取子项里最不可信的那种。
            var stock = StockFigures.BuildItem(stockProduct, plan.Stocks[code], null);
            var hasStock = stock.Source != StoreInventoryCodes.NoStock;
            var forecast = plan.Forecasts.GetValueOrDefault(code) ?? SalesForecast.None;
            if (!hasStock && forecast.RecentQuantity <= 0)
            {
                continue;
            }
            var parameters = plan.Settings.For(product.SupplierCode);
            var pending = onOrder.GetValueOrDefault(code) ?? OnOrder.None;
            var inner = plan.Inners.GetValueOrDefault(code, 1);
            decimal? stockQuantity = hasStock ? (stockProduct.IsSet ? stock.SetQuantity : stock.Quantity) ?? 0m : null;
            if (StoreReorderRules.Decide(
                    stockQuantity, forecast.ForecastDaily, parameters.CoverDays, parameters.LeadSafetyDays, pending.Quantity, inner)
                is not { } decision)
            {
                continue;
            }
            var price = plan.Prices.GetValueOrDefault(code);
            rows.Add(new StoreReorderSuggestion
            {
                StoreCode = plan.Setting.StoreCode,
                ProductCode = code,
                SupplierCode = product.SupplierCode,
                RunDate = plan.RunDate,
                Status = decision.Status,
                StockQuantity = Round2(stockQuantity),
                StockSource = StoreInventoryCodes.SourceValue(stock.Source) ?? 0,
                StockConfidence = StoreReorderCodes.ConfidenceValue(stock.Confidence),
                LastCountedAt = stock.LastCountedAt,
                ChildCount = stockProduct.Children.Count,
                OutOfStockChildCount = stock.OutOfStockChildCount,
                Sales28Days = Round2(forecast.RecentQuantity),
                LastYearSales28Days = Round2(forecast.LastYearQuantity),
                RecentDailySales = forecast.RecentDaily,
                LastYearDailySales = forecast.LastYearDaily,
                YearOverYearRatio = forecast.YearOverYear,
                ForecastDailySales = forecast.ForecastDaily,
                CoverDays = parameters.CoverDays,
                LeadSafetyDays = parameters.LeadSafetyDays,
                DaysOfCover = decision.DaysOfCover,
                OnOrderQuantity = pending.Quantity,
                OnOrderDate = pending.Quantity > 0 ? pending.Since : null,
                TargetQuantity = decision.TargetQuantity,
                MinOrderQuantity = inner,
                SuggestedQuantity = decision.SuggestedQuantity,
                PurchasePrice = price?.PurchasePrice,
                RetailPrice = price?.RetailPrice,
                CreatedAtUtc = now,
            });
        }
        return rows;
    }

    /// <summary>昨天点过「加入订货」、今天还在清单上的，保留加入的数量；在等货的（点了已下单、加进了订单）不再列。</summary>
    private async Task<List<StoreReorderOpportunity>> BuildOpportunitiesAsync(Plan plan, IReadOnlyDictionary<string, OnOrder> onOrder, DateTime now)
    {
        var storeCode = plan.Setting.StoreCode;
        var added = StoreReorderOpportunityStatuses.Added;
        var kept = (await _db.Queryable<StoreReorderOpportunity>()
            .Where(row => row.StoreCode == storeCode && row.Status == added)
            .ToListAsync())
            .ToDictionary(row => row.ProductCode, StringComparer.OrdinalIgnoreCase);
        var rows = new List<StoreReorderOpportunity>();
        foreach (var group in plan.Opportunities
            .Where(item => !onOrder.ContainsKey(item.ProductCode))
            .GroupBy(item => item.SupplierCode, StringComparer.OrdinalIgnoreCase))
        {
            var rank = 0;
            foreach (var item in group)
            {
                var previous = kept.GetValueOrDefault(item.ProductCode);
                var price = plan.Prices.GetValueOrDefault(item.ProductCode);
                rows.Add(new StoreReorderOpportunity
                {
                    StoreCode = storeCode,
                    ProductCode = item.ProductCode,
                    SupplierCode = item.SupplierCode,
                    RunDate = plan.RunDate,
                    Status = previous == null ? StoreReorderOpportunityStatuses.Recommended : added,
                    SellingStoreCount = item.SellingStoreCount,
                    AverageStoreSales28Days = item.AverageStoreSales28Days,
                    AverageStoreDailySales = item.AverageStoreDailySales,
                    StoreScaleFactor = item.StoreScaleFactor,
                    CoverDays = item.CoverDays,
                    MinOrderQuantity = item.MinOrderQuantity,
                    FirstOrderQuantity = item.FirstOrderQuantity,
                    AddedQuantity = previous?.AddedQuantity,
                    IsNewProduct = item.IsNewProduct,
                    LastYearForwardRatio = item.LastYearForwardRatio,
                    PurchasePrice = price?.PurchasePrice,
                    RetailPrice = price?.RetailPrice,
                    Rank = ++rank,
                    CreatedAtUtc = previous?.CreatedAtUtc ?? now,
                    UpdatedAtUtc = now,
                });
            }
        }
        return rows;
    }

    /// <summary>
    /// 标了「已下单」或取消之后，当场把这几个商品的已订未到和状态改过来，不用等明天重算。
    /// 库存、预计日均都用重算时存下的数，只有已订未到是现查的。要在拿着这家店的锁的事务里调。
    /// </summary>
    public async Task RefreshOnOrderAsync(StoreStockSetting setting, DateTime today, IReadOnlyCollection<string> productCodes)
    {
        var storeCode = setting.StoreCode;
        var codes = StoreInventoryReader.DistinctCodes(productCodes);
        if (codes.Count == 0)
        {
            return;
        }
        var onOrder = await _onOrder.LoadAsync(
            storeCode, today, setting.EnabledDate.Date,
            await _reader.LoadDocumentsAsync(storeCode), await _reader.LoadProductsAsync(codes), codes);
        var rows = await _db.Queryable<StoreReorderSuggestion>()
            .Where(row => row.StoreCode == storeCode && codes.Contains(row.ProductCode))
            .ToListAsync();
        foreach (var row in rows)
        {
            var pending = onOrder.GetValueOrDefault(row.ProductCode) ?? OnOrder.None;
            var decision = StoreReorderRules.Decide(
                row.Status == StoreReorderStatuses.NoStockData ? null : row.StockQuantity ?? 0m,
                row.ForecastDailySales, row.CoverDays, row.LeadSafetyDays, pending.Quantity, row.MinOrderQuantity);
            row.OnOrderQuantity = pending.Quantity;
            row.OnOrderDate = pending.Quantity > 0 ? pending.Since : null;
            // 这一行本来就是缺货才列出来的，重算不会变成「库存够」；万一是，就当已订够了留着，明天整店重算再清。
            row.Status = decision?.Status ?? StoreReorderStatuses.Ordered;
            row.SuggestedQuantity = decision?.SuggestedQuantity ?? 0;
            await _db.Updateable(row)
                .UpdateColumns(item => new { item.OnOrderQuantity, item.OnOrderDate, item.Status, item.SuggestedQuantity })
                .ExecuteCommandAsync();
        }
        // 在等货的商品已经算「本店有」，别店好卖里不再列。
        var ordered = codes.Where(onOrder.ContainsKey).ToList();
        if (ordered.Count > 0)
        {
            await _db.Deleteable<StoreReorderOpportunity>()
                .Where(row => row.StoreCode == storeCode && ordered.Contains(row.ProductCode))
                .ExecuteCommandAsync();
        }
    }

    private Task SaveRunAsync(
        string storeCode, DateTime runDate, int status, int trigger, string? triggeredByName,
        DateTime startedAt, Stopwatch elapsed, int suggestions, int opportunities, string? error) =>
        StoreReorderRunLog.SaveAsync(_db, new StoreReorderRun
        {
            StoreCode = storeCode,
            RunDate = runDate,
            Status = status,
            Trigger = trigger,
            StartedAtUtc = startedAt,
            CompletedAtUtc = timeProvider.GetUtcNow().UtcDateTime,
            DurationMs = (int)Math.Min(int.MaxValue, elapsed.ElapsedMilliseconds),
            SuggestionCount = suggestions,
            OpportunityCount = opportunities,
            ErrorMessage = error,
            TriggeredByName = triggeredByName,
        });

    private static decimal Round2(decimal value) => Math.Round(value, 2, MidpointRounding.AwayFromZero);

    private static decimal? Round2(decimal? value) => value.HasValue ? Round2(value.Value) : null;

    private sealed record Plan(
        StoreStockSetting Setting,
        DateTime RunDate,
        StoreReorderSettings Settings,
        List<StockDocument> Documents,
        Dictionary<string, StockProduct> StockProducts,
        Dictionary<string, ReorderProduct> Products,
        Dictionary<string, ReorderPrice> Prices,
        IReadOnlyDictionary<string, int> Inners,
        IReadOnlySet<string> StoreDelisted,
        ILookup<string, StoreStock> Stocks,
        IReadOnlyDictionary<string, SalesForecast> Forecasts,
        IReadOnlyList<ReorderOpportunity> Opportunities);
}

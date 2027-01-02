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
/// 第一段可能要几十秒，这期间店里照常入库、下单、点「不要」，所以拿到锁之后把会和这些操作撞上的几样重新读一遍
/// （库存设置、单据清单、库存、排除清单），不拿第一段的旧数往回写。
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

    /// <summary>写失败记录时等锁等多久：等不到就不记了，不为了一条记录陪着别处的重算等。</summary>
    private const int FailureLockTimeoutMs = 2_000;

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
            var plan = await PrepareAsync(setting, cancellationToken);
            var result = await ApplyAsync(plan, trigger, triggeredByName, startedAt, elapsed);
            logger.LogInformation(
                "订货推荐已重算: Store={StoreCode}, Date={RunDate:yyyy-MM-dd}, Outcome={Outcome}, Suggestions={Suggestions}, Opportunities={Opportunities}, ElapsedMs={ElapsedMs}",
                setting.StoreCode, runDate, result.Outcome, result.SuggestionCount, result.OpportunityCount, elapsed.ElapsedMilliseconds);
            return result;
        }
        catch (Exception exception) when (!cancellationToken.IsCancellationRequested)
        {
            await SaveFailureAsync(setting.StoreCode, runDate, trigger, triggeredByName, startedAt, elapsed, exception.Message);
            throw;
        }
    }

    /// <summary>
    /// 记下失败和次数：任务隔一阵再试、当天最多试几次，页面上也看得到上次是什么时候没算出来。
    /// 和成功的那条一样拿着这家店的锁写：两处同时算同一家店时，失败的一方不会盖掉另一方刚写的成功，也不会两边抢着插同一行。
    /// 拿不到锁（别处正在算这家店）就不记了，它算完会写自己的结果。记不上不能盖掉原来的报错。
    /// </summary>
    private async Task SaveFailureAsync(
        string storeCode, DateTime runDate, int trigger, string? triggeredByName, DateTime startedAt, Stopwatch elapsed, string error)
    {
        try
        {
            await _db.Ado.BeginTranAsync();
            try
            {
                if (await StoreReorderLock.TryAcquireAsync(_db, storeCode, FailureLockTimeoutMs))
                {
                    await SaveRunAsync(
                        storeCode, runDate, StoreReorderRunStatuses.Failed, trigger, triggeredByName, startedAt, elapsed, 0, 0, error);
                }
                await _db.Ado.CommitTranAsync();
            }
            catch
            {
                await _db.Ado.RollbackTranAsync();
                throw;
            }
        }
        catch (Exception saveError)
        {
            logger.LogError(saveError, "订货推荐的失败记录没写上: Store={StoreCode}, Date={RunDate:yyyy-MM-dd}", storeCode, runDate);
        }
    }

    /// <summary>第一段：不拿锁、不开事务，把慢的都读好算好。</summary>
    internal async Task<Plan> PrepareAsync(StoreStockSetting setting, CancellationToken cancellationToken)
    {
        var storeCode = setting.StoreCode;
        var runDate = setting.StockDate!.Value.Date;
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
            stockProducts,
            products,
            await _products.LoadPricesAsync(storeCode, products),
            await inners.GetEffectiveAsync(candidates, cancellationToken),
            delisted,
            forecast,
            opportunities);
    }

    /// <summary>第二段：拿着这家店的锁，把整店的结果换成新的一版。</summary>
    internal async Task<StoreReorderRunResult> ApplyAsync(
        Plan plan, int trigger, string? triggeredByName, DateTime startedAt, Stopwatch elapsed)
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
            // 第一段读数的这段时间里，总部关了这家店的库存、改了启用日（库存要整店重算）或者库存已经算到了另一天：
            // 手上这一版是按旧库存算的，不能写进去、更不能记成「今天算过了」。等库存算好，下一轮再来。
            var setting = await _db.Queryable<StoreStockSetting>().FirstAsync(item => item.StoreCode == storeCode);
            if (setting is not { IsEnabled: true }
                || setting.StockDate?.Date != plan.RunDate
                || setting.EnabledDate != plan.Setting.EnabledDate)
            {
                await _db.Ado.RollbackTranAsync();
                return new StoreReorderRunResult(StoreReorderRunOutcome.NotReady);
            }
            var now = timeProvider.GetUtcNow().UtcDateTime;
            // 先把到货的、过期的「已下单」结掉，再算已订未到：拿着锁算，这时点的「已下单」不会丢。
            await new StoreReorderPlacedOrderSettler(_db).SettleAsync(storeCode, plan.RunDate, now);
            // 单据清单要现读：第一段之后才完成的仓库订单已经不在「配货中」里，旧清单里又还没有它，
            // 用旧清单的话这张单两头都找不到，整张单的数量会从已订未到里消失，建议量就多出这么多。
            var documents = await _reader.LoadDocumentsAsync(storeCode);
            var onOrder = await _onOrder.LoadAsync(storeCode, plan.RunDate, setting.EnabledDate.Date, documents, plan.StockProducts);
            // 库存也现读：第一段读数的时候入了库的货，单据已经不算在路上了，库存还用入库前读的话两头都没算它，
            // 建议量会多出这一批，照着订就是重复订货。排在单据之后读：这中间再有人入库，顶多这批货算重一次（少订一点，
            // 下次重算就对了），不会两头落空。
            var stocks = GroupStocks((await _reader.LoadStocksAsync(storeCode)).Where(row => row.IsActive));

            var suggestions = BuildSuggestions(plan, stocks, onOrder, now);
            var opportunities = await BuildOpportunitiesAsync(plan, stocks, onOrder, now);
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

    private static Dictionary<string, List<StoreStock>> GroupStocks(IEnumerable<StoreStock> stocks) =>
        stocks
            .GroupBy(row => row.ProductCode, StringComparer.OrdinalIgnoreCase)
            .ToDictionary(group => group.Key, group => group.ToList(), StringComparer.OrdinalIgnoreCase);

    private static List<StoreReorderSuggestion> BuildSuggestions(
        Plan plan, IReadOnlyDictionary<string, List<StoreStock>> stocks, IReadOnlyDictionary<string, OnOrder> onOrder, DateTime now)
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
            var stock = StockFigures.BuildItem(stockProduct, stocks.GetValueOrDefault(code) ?? [], null);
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
    private async Task<List<StoreReorderOpportunity>> BuildOpportunitiesAsync(
        Plan plan, IReadOnlyDictionary<string, List<StoreStock>> stocks, IReadOnlyDictionary<string, OnOrder> onOrder, DateTime now)
    {
        var storeCode = plan.Setting.StoreCode;
        var added = StoreReorderOpportunityStatuses.Added;
        var kept = (await _db.Queryable<StoreReorderOpportunity>()
            .Where(row => row.StoreCode == storeCode && row.Status == added)
            .ToListAsync())
            .ToDictionary(row => row.ProductCode, StringComparer.OrdinalIgnoreCase);
        // 排除清单现读：第一段读数的时候店里点的「不要」、总部排除的，不能被这一版又写回清单上。
        // 这期间本店刚进了货的（有了库存数据）也不再算「本店没有」。
        var excluded = await finder.LoadExcludedAsync(storeCode, plan.RunDate);
        var rows = new List<StoreReorderOpportunity>();
        foreach (var group in plan.Opportunities
            .Where(item => !onOrder.ContainsKey(item.ProductCode) && !stocks.ContainsKey(item.ProductCode) && !excluded.Contains(item.ProductCode))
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

    /// <summary>第一段读好算好的东西。库存、已订未到、排除清单不在里面：这几样第二段拿着锁现读。</summary>
    internal sealed record Plan(
        StoreStockSetting Setting,
        DateTime RunDate,
        StoreReorderSettings Settings,
        Dictionary<string, StockProduct> StockProducts,
        Dictionary<string, ReorderProduct> Products,
        Dictionary<string, ReorderPrice> Prices,
        IReadOnlyDictionary<string, int> Inners,
        IReadOnlySet<string> StoreDelisted,
        IReadOnlyDictionary<string, SalesForecast> Forecasts,
        IReadOnlyList<ReorderOpportunity> Opportunities);
}

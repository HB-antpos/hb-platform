using BlazorApp.Api.Features.StoreInventory;
using BlazorApp.Api.Features.StoreInventory.Reorder;
using BlazorApp.Shared.Models;
using BlazorApp.Shared.Models.HBweb;
using Xunit;
using static BlazorApp.Api.Tests.StoreInventoryTestDatabase;
using static BlazorApp.Api.Tests.StoreReorderTestDatabase;

namespace BlazorApp.Api.Tests;

/// <summary>整店重算订货推荐（方案 3.9）：建议量、四种状态、预计日均、已订未到、「已下单」的到货和失效。</summary>
public sealed class StoreReorderCalculationTests : IDisposable
{
    private readonly StoreReorderTestDatabase _db = new();

    private StoreInventoryTestDatabase Data => _db.Data;

    public void Dispose() => _db.Dispose();

    private async Task<ReorderItemDto> ItemAsync(string productCode, StoreReorderOperator? op = null) =>
        Assert.Single(
            Success(await _db.Queries.GetItemsAsync(op ?? Manager(), new ReorderItemQuery { StoreCode = StoreCode, All = true })).Items,
            item => item.ProductCode == productCode);

    private Task<StoreInventoryResult<ReorderPlacedOrderDto>> PlaceAsync(string productCode, decimal quantity, string supplierCode = Supplier) =>
        _db.Commands.PlaceOrderAsync(Manager(), new PlaceReorderRequest
        {
            StoreCode = StoreCode,
            SupplierCode = supplierCode,
            Lines = [new PlaceReorderLine { ProductCode = productCode, Quantity = quantity }],
        });

    // ---- 建议量和状态 ----

    [Fact]
    public async Task 重算_库存4日均1点5覆盖28天最小订货量12_建议48_该订了()
    {
        Data.Enable();
        Data.AddProduct("P1", supplierCode: Supplier);
        _db.SetStock("P1", 4m);
        _db.AddRecentSales("P1", 42);
        _db.SetInner("P1", 12);
        _db.AddStorePrice("P1", purchasePrice: 2.5m, retailPrice: 6m);

        var result = await _db.RunAsync();

        Assert.Equal((StoreReorderRunOutcome.Calculated, 1, 0), (result.Outcome, result.SuggestionCount, result.OpportunityCount));
        var row = _db.Suggestion("P1")!;
        Assert.Equal(StoreReorderStatuses.Due, row.Status);
        Assert.Equal(4m, row.StockQuantity);
        Assert.Equal(
            (1.5m, 28, 14, 42m, 12, 48, Supplier, Today),
            (row.ForecastDailySales, row.CoverDays, row.LeadSafetyDays, row.TargetQuantity, row.MinOrderQuantity, row.SuggestedQuantity, row.SupplierCode, row.RunDate));
        Assert.Equal(2.67m, row.DaysOfCover);
        Assert.Equal((42m, 0m, StoreStockSources.Counted), (row.Sales28Days, row.OnOrderQuantity, row.StockSource));
        Assert.Null(row.LastYearSales28Days);

        // 每次重算留一行记录：任务靠它知道今天算过了，页面靠它显示什么时候更新的。
        var run = Data.Db.Queryable<StoreReorderRun>().Single(item => item.StoreCode == StoreCode);
        Assert.Equal(
            (StoreReorderRunStatuses.Succeeded, StoreReorderRunTriggers.Scheduled, 1, 1, Today),
            (run.Status, run.Trigger, run.AttemptCount, run.SuggestionCount, run.RunDate));

        var overview = Success(await _db.Queries.GetOverviewAsync(Manager(), StoreCode));
        Assert.Equal(DateOnly.FromDateTime(Today), overview.RunDate);
        Assert.Equal((DateOnly.FromDateTime(Today), 1), (overview.Today, overview.DueCount));
        var supplier = Assert.Single(overview.Suppliers);
        Assert.Equal((Supplier, "Aussie Supplier", false, 48, 28), (supplier.SupplierCode, supplier.SupplierName, supplier.IsWarehouse, supplier.DueQuantity, supplier.CoverDays));
        Assert.Equal(120m, supplier.DueAmount);
        var item = await ItemAsync("P1");
        Assert.Equal(("due", "counted", 48), (item.Status, item.StockSource, item.SuggestedQuantity));
        Assert.Equal(2.5m, item.PurchasePrice);
        Assert.Equal(120m, item.SuggestedAmount);
        Assert.Equal(6m, item.RetailPrice);
    }

    [Fact]
    public async Task 重算_库存够的不列_撑得到的可以等_预测库存照常算_无库存数据的不给建议量()
    {
        Data.Enable();
        foreach (var code in new[] { "ENOUGH", "WAIT", "PREDICTED", "NOSTOCK", "IDLE" })
        {
            Data.AddProduct(code, supplierCode: Supplier);
        }
        _db.SetStock("ENOUGH", 60m);
        _db.AddRecentSales("ENOUGH", 42);
        _db.SetStock("WAIT", 30m);
        _db.AddRecentSales("WAIT", 42);
        _db.SetStock("PREDICTED", 4m, source: StoreStockSources.Predicted);
        _db.AddRecentSales("PREDICTED", 42);
        // 在卖，但这家店没有它的库存数据。
        _db.AddRecentSales("NOSTOCK", 42);
        // 有库存，近 28 天没卖。
        _db.SetStock("IDLE", 5m);

        var result = await _db.RunAsync();

        Assert.Equal(3, result.SuggestionCount);
        Assert.Null(_db.Suggestion("ENOUGH"));
        Assert.Null(_db.Suggestion("IDLE"));

        var wait = _db.Suggestion("WAIT")!;
        Assert.Equal((StoreReorderStatuses.CanWait, 12), (wait.Status, wait.SuggestedQuantity));
        Assert.Equal(20m, wait.DaysOfCover);

        var predicted = _db.Suggestion("PREDICTED")!;
        Assert.Equal((StoreReorderStatuses.Due, 38, StoreStockSources.Predicted), (predicted.Status, predicted.SuggestedQuantity, predicted.StockSource));
        Assert.Equal(StoreStockConfidences.Credible, predicted.StockConfidence);

        // 无库存数据：不给建议量，单列出来提示先盘点。
        var noStock = _db.Suggestion("NOSTOCK")!;
        Assert.Equal((StoreReorderStatuses.NoStockData, 0, 42m), (noStock.Status, noStock.SuggestedQuantity, noStock.TargetQuantity));
        Assert.Null(noStock.StockQuantity);
        Assert.Null(noStock.DaysOfCover);
        var item = await ItemAsync("NOSTOCK");
        Assert.Equal(("no-stock", "none", 0), (item.Status, item.StockSource, item.SuggestedQuantity));
        Assert.Null(item.StockQuantity);

        var overview = Success(await _db.Queries.GetOverviewAsync(Manager(), StoreCode));
        Assert.Equal((1, 1, 0, 1), (overview.DueCount, overview.CanWaitCount, overview.OrderedCount, overview.NoStockDataCount));
        // 复制订货清单、加进购物车只要有建议量的。
        var orderable = Success(await _db.Queries.GetItemsAsync(Manager(), new ReorderItemQuery { StoreCode = StoreCode, OrderableOnly = true, All = true }));
        Assert.Equal(["PREDICTED", "WAIT"], orderable.Items.Select(row => row.ProductCode));
    }

    [Fact]
    public async Task 重算_套装按整套合计_标出没货的子项()
    {
        Data.Enable();
        Data.AddProduct("SET", productType: 1, supplierCode: Supplier);
        var children = Data.AddSetChildren("SET", 1, "c1", "c2", "c3");
        _db.SetStock("SET", 6m, children[0]);
        _db.SetStock("SET", 6m, children[1]);
        _db.SetStock("SET", 0m, children[2]);
        // 销量记在主商品上，是各子项合计的件数：126 件 = 42 套。
        _db.AddRecentSales("SET", 126);
        _db.SetInner("SET", 12);

        await _db.RunAsync();

        var row = _db.Suggestion("SET")!;
        // 库存 12 件折合 4 套，每套日均 1.5 → 目标 42 套，缺 38 套，按 12 套取整。
        Assert.Equal(4m, row.StockQuantity);
        Assert.Equal((42m, 1.5m, 42m, 48, 3, 1), (row.Sales28Days, row.ForecastDailySales, row.TargetQuantity, row.SuggestedQuantity, row.ChildCount, row.OutOfStockChildCount));
        Assert.Equal(StoreReorderStatuses.Due, row.Status);
    }

    [Fact]
    public async Task 重算_订不了的商品不出现()
    {
        Data.Enable();
        // 主档停用。
        Data.AddProduct("OFF", supplierCode: Supplier);
        Data.Db.Updateable<Product>().SetColumns(product => product.IsActive == false).Where(product => product.ProductCode == "OFF").ExecuteCommand();
        // 仓库下架；供应商写的是仓库、仓库档案里却没有。
        Data.AddProduct("WDOWN");
        _db.AddWarehouseProduct("WDOWN", isActive: false);
        Data.AddProduct("WGONE");
        // 本店自己下架了。
        Data.AddProduct("DELISTED", supplierCode: Supplier);
        _db.AddStorePrice("DELISTED", 2m, isActive: false);
        // 没填供应商；无码商品。
        Data.AddProduct("NOSUP", supplierCode: null);
        Data.AddProduct("OPEN", barcode: "OPEN ITEM", supplierCode: Supplier);
        // 仓库在供货的照常推荐，最小订货量用仓库档案里的。
        Data.AddProduct("WOK");
        _db.AddWarehouseProduct("WOK", minOrderQuantity: 6);
        foreach (var code in new[] { "OFF", "WDOWN", "WGONE", "DELISTED", "NOSUP", "OPEN", "WOK" })
        {
            _db.SetStock(code, 0m);
            _db.AddRecentSales(code, 42);
        }

        var result = await _db.RunAsync();

        Assert.Equal(1, result.SuggestionCount);
        var row = _db.Suggestion("WOK")!;
        Assert.Equal((Warehouse, 6, 42, StoreReorderStatuses.Due), (row.SupplierCode, row.MinOrderQuantity, row.SuggestedQuantity, row.Status));
        var supplier = Assert.Single(Success(await _db.Queries.GetOverviewAsync(Manager(), StoreCode)).Suppliers);
        Assert.True(supplier.IsWarehouse);
    }

    [Fact]
    public async Task 重算_库存没启用或还没算出来_不算()
    {
        Data.AddProduct("P1", supplierCode: Supplier);
        _db.AddRecentSales("P1", 42);

        Assert.Equal(StoreReorderRunOutcome.NotReady, (await _db.RunAsync()).Outcome);

        // 刚启用，整店库存还没算。
        Data.Enable(calculated: false);
        Assert.Equal(StoreReorderRunOutcome.NotReady, (await _db.RunAsync()).Outcome);
        Assert.Equal(0, Data.Db.Queryable<StoreReorderRun>().Count());
        var refreshed = await _db.Commands.RefreshAsync(Manager(), StoreCode, CancellationToken.None);
        Assert.Equal((409, StoreReorderErrorCodes.StockNotReady), (refreshed.StatusCode, refreshed.ErrorCode));
    }

    [Fact]
    public async Task 重算_整店换成新的一版_昨天的行不留()
    {
        Data.Enable();
        Data.AddProduct("P1", supplierCode: Supplier);
        Data.AddProduct("P2", supplierCode: Supplier);
        _db.SetStock("P1", 4m);
        _db.SetStock("P2", 4m);
        _db.AddSales("P1", Today.AddDays(-40), Today.AddDays(10), OneAndAHalf);
        // P2 只在 28 天前那一天卖过，明天就出了近 28 天。
        _db.AddRecentSales("P2", 42);

        await _db.RunAsync();
        Assert.NotNull(_db.Suggestion("P2"));

        _db.GoTo(Today.AddDays(1));
        var result = await _db.RunAsync();

        Assert.Equal(1, result.SuggestionCount);
        Assert.Null(_db.Suggestion("P2"));
        Assert.Equal(Today.AddDays(1), _db.Suggestion("P1")!.RunDate);
        // 一天一行记录。
        Assert.Equal(2, Data.Db.Queryable<StoreReorderRun>().Count(run => run.StoreCode == StoreCode));

        // 页面上点「重新计算」：同一天再算一次，记在同一行上。
        _db.Wait();
        var overview = Success(await _db.Commands.RefreshAsync(Manager(), StoreCode, CancellationToken.None));
        Assert.Equal(1, overview.DueCount);
        var tomorrow = Today.AddDays(1);
        var run = Data.Db.Queryable<StoreReorderRun>().Single(item => item.StoreCode == StoreCode && item.RunDate == tomorrow);
        Assert.Equal((2, StoreReorderRunTriggers.Manual, "Lily"), (run.AttemptCount, run.Trigger, run.TriggeredByName));
    }

    [Fact]
    public async Task 重新计算_刚算过的两分钟内不再算_同一家店已有一次在算时不开第二次_销量全量刷新在跑时让开()
    {
        Data.Enable();
        Data.AddProduct("P1", supplierCode: Supplier);
        _db.SetStock("P1", 4m);
        _db.AddRecentSales("P1", 42);
        int Attempts() => Data.Db.Queryable<StoreReorderRun>().Where(run => run.StoreCode == StoreCode).ToList().Sum(run => run.AttemptCount);
        Task<StoreInventoryResult<ReorderOverviewDto>> RefreshAsync() =>
            _db.Commands.RefreshAsync(Staff(), StoreCode, CancellationToken.None);

        // 每次都要读一遍全公司近 28 天的销量：刚算过（任务跑的也算）就不再算，告诉他等几分钟。
        await _db.RunAsync();
        var tooSoon = await RefreshAsync();
        Assert.Equal((409, StoreReorderErrorCodes.JustRefreshed), (tooSoon.StatusCode, tooSoon.ErrorCode));
        Assert.Contains("2 分钟", tooSoon.Message);
        _db.Wait(1);
        Assert.Contains("1 分钟", (await RefreshAsync()).Message);
        Assert.Equal(1, Attempts());

        // 过了两分钟可以再点。
        _db.Wait(1);
        Success(await RefreshAsync());
        Assert.Equal(2, Attempts());

        // 同一家店已经有一次在算（另一个人刚点的，还没算完）：不开第二次。
        _db.Wait();
        Assert.True(_db.RefreshGate.TryEnter(StoreCode));
        var busy = await RefreshAsync();
        Assert.Equal((409, StoreInventoryErrorCodes.Busy), (busy.StatusCode, busy.ErrorCode));
        // 别的店不受影响；那一次算完之后又可以点了。
        Assert.True(_db.RefreshGate.TryEnter(OtherStoreCode));
        _db.RefreshGate.Exit(StoreCode);
        Success(await RefreshAsync());
        Assert.Equal(3, Attempts());

        // 每晚的销量全量刷新在跑：销量正在变，不算，也不占着闸。
        _db.Wait();
        Data.Db.Insertable(new ScheduledTaskLog
        {
            TaskType = TaskType.FullRefreshPreviousDay,
            Status = BlazorApp.Shared.Models.HBweb.TaskStatus.Running,
            StartedAt = Data.Clock.Now.UtcDateTime.AddMinutes(-10),
        }).ExecuteCommand();
        var refreshing = await RefreshAsync();
        Assert.Equal((409, StoreReorderErrorCodes.SalesRefreshing), (refreshing.StatusCode, refreshing.ErrorCode));
        Assert.Equal(3, Attempts());
        Data.Db.Deleteable<ScheduledTaskLog>().Where(log => log.TaskType == TaskType.FullRefreshPreviousDay).ExecuteCommand();
        Success(await RefreshAsync());
        Assert.Equal(4, Attempts());
    }

    // ---- 预计日均 ----

    [Fact]
    public async Task 预计日均_近28天和去年同期乘同比各占一半_同比按这家店这个供应商算()
    {
        Data.AddProduct("P1", supplierCode: Supplier);
        Data.AddProduct("P2", supplierCode: Supplier);
        Data.AddProduct("OTHER", supplierCode: "300");
        var windows = new ForecastWindows(Today);
        // 近 28 天：P1 每天 1.5、P2 每天 1 → 这个供应商日均 2.5。
        _db.AddSales("P1", windows.RecentFrom, windows.RecentThrough, OneAndAHalf);
        _db.AddSales("P2", windows.RecentFrom, windows.RecentThrough, _ => 1);
        // 去年同期 28 天：只有 P1 在卖，每天 3 → 同比 2.5 ÷ 3 = 0.8333。
        _db.AddSales("P1", windows.LastYearBaseFrom, windows.LastYearBaseThrough, _ => 3);
        // 去年同期往后 28 天：P1 每天 4、P2 每天 2。
        _db.AddSales("P1", windows.LastYearForwardFrom, windows.LastYearForwardThrough, _ => 4);
        _db.AddSales("P2", windows.LastYearForwardFrom, windows.LastYearForwardThrough, _ => 2);
        // 别的供应商翻了十倍，不影响这个供应商的同比。
        _db.AddSales("OTHER", windows.RecentFrom, windows.RecentThrough, _ => 10);
        _db.AddSales("OTHER", windows.LastYearBaseFrom, windows.LastYearBaseThrough, _ => 1);

        var forecasts = await _db.Forecasts.ForecastAsync([StoreCode], null, Today);

        var p1 = forecasts.Get(StoreCode, "P1");
        Assert.Equal(new SalesForecast(42m, 1.5m, 112m, 4m, 0.8333m, 2.4166m), p1);
        // 预计日均 = (1.5 + 4 × 0.8333) ÷ 2 = 2.4166。
        // P2 去年同期那 28 天没卖，同比照样用供应商的。
        var p2 = forecasts.Get(StoreCode, "P2");
        Assert.Equal(new SalesForecast(28m, 1m, 56m, 2m, 0.8333m, 1.3333m), p2);
        // 同比最多 2 倍；去年同期往后没卖过的，去年那一半是 0。
        var other = forecasts.Get(StoreCode, "OTHER");
        Assert.Equal(new SalesForecast(280m, 10m, 0m, 0m, 2m, 5m), other);

        // 只问一个商品，数是一样的；没卖过的商品是 0。
        var single = await _db.Forecasts.ForecastAsync([StoreCode], ["P1", "NEVER"], Today);
        Assert.Equal(p1, single.Get(StoreCode, "P1"));
        Assert.Equal(SalesForecast.None, single.Get(StoreCode, "NEVER"));
        Assert.Equal(SalesForecast.None, single.Get(OtherStoreCode, "P1"));
    }

    [Fact]
    public async Task 预计日均_没有去年的数_只用近28天()
    {
        Data.AddProduct("P1", supplierCode: Supplier);
        _db.AddRecentSales("P1", 42);

        var forecast = (await _db.Forecasts.ForecastAsync([StoreCode], ["P1"], Today)).Get(StoreCode, "P1");

        Assert.Equal((1.5m, 1.5m), (forecast.RecentDaily, forecast.ForecastDaily));
        Assert.Null(forecast.LastYearQuantity);
        Assert.Null(forecast.YearOverYear);
    }

    [Fact]
    public async Task 预计日均_销量统计缺的那段日子跳过_不当成0()
    {
        Data.AddProduct("P1", supplierCode: Supplier);
        var windows = new ForecastWindows(Today);
        _db.AddSales("P1", windows.RecentFrom, windows.RecentThrough, OneAndAHalf);
        _db.AddSales("P1", windows.LastYearBaseFrom, windows.LastYearBaseThrough, _ => 3);
        // 去年同期往后 28 天里，后 14 天没有销量统计（统计缺口），前 14 天每天卖 3。
        _db.AddSales("P1", windows.LastYearForwardFrom, windows.LastYearForwardFrom.AddDays(13), _ => 3);

        var forecast = (await _db.Forecasts.ForecastAsync([StoreCode], null, Today)).Get(StoreCode, "P1");

        // 去年日均是 42 ÷ 14 = 3，不是 42 ÷ 28 = 1.5。
        Assert.Equal(new SalesForecast(42m, 1.5m, 42m, 3m, 0.5m, 1.5m), forecast);
    }

    [Fact]
    public async Task 预计日均_去年那段大半没有销量统计_当没有去年数据()
    {
        Data.AddProduct("P1", supplierCode: Supplier);
        Data.AddProduct("P2", supplierCode: Supplier);
        var windows = new ForecastWindows(Today);
        _db.AddSales("P1", windows.RecentFrom, windows.RecentThrough, OneAndAHalf);
        _db.AddSales("P1", windows.LastYearBaseFrom, windows.LastYearBaseThrough, _ => 3);
        // 往后 28 天只有 13 天有统计：不够用，不拿它去压低预计日均。
        _db.AddSales("P1", windows.LastYearForwardFrom, windows.LastYearForwardFrom.AddDays(12), _ => 1);

        var forecast = (await _db.Forecasts.ForecastAsync([StoreCode], null, Today)).Get(StoreCode, "P1");

        Assert.Equal(1.5m, forecast.ForecastDaily);
        Assert.Null(forecast.LastYearQuantity);
        Assert.Null(forecast.YearOverYear);

        // 算同比的那 28 天大半没有统计也一样：另一家店去年同期只有 13 天有数。
        _db.AddSales("P2", windows.RecentFrom, windows.RecentThrough, OneAndAHalf, OtherStoreCode);
        _db.AddSales("P2", windows.LastYearBaseFrom, windows.LastYearBaseFrom.AddDays(12), _ => 9, OtherStoreCode);
        _db.AddSales("P2", windows.LastYearForwardFrom, windows.LastYearForwardThrough, _ => 9, OtherStoreCode);

        var other = (await _db.Forecasts.ForecastAsync([OtherStoreCode], null, Today)).Get(OtherStoreCode, "P2");

        Assert.Equal(1.5m, other.ForecastDaily);
        Assert.Null(other.YearOverYear);
    }

    [Fact]
    public async Task 预计日均_开业不满28天的店_从有销量的第一天算起()
    {
        Data.AddProduct("P1", supplierCode: Supplier);
        // 7 天前才开始有销量，一共卖了 21 件。
        _db.AddSales("P1", Today.AddDays(-7), Today.AddDays(-1), _ => 3);

        var forecast = (await _db.Forecasts.ForecastAsync([StoreCode], null, Today)).Get(StoreCode, "P1");

        Assert.Equal((21m, 3m), (forecast.RecentQuantity, forecast.ForecastDaily));
    }

    // ---- 已订未到 ----

    [Fact]
    public async Task 已订未到_仓库订单自动算_草稿和没人管的旧订单不算()
    {
        Data.Enable();
        Data.AddProduct("W1");
        _db.AddWarehouseProduct("W1", minOrderQuantity: 12);
        _db.SetStock("W1", 4m);
        _db.AddRecentSales("W1", 42);
        // 已提交：订了 24。
        Data.AddOrder(Today, [("W1", 24m, null)], flowStatus: 1);
        // 配货中，仓库主动配的货：订货数量是 0，按已经配上的 12 算。
        Data.AddOrder(Today.AddDays(-2), [("W1", 0m, 12m)], flowStatus: 3);
        // 草稿不算；61 天前提交、一直没发的不算。
        Data.AddOrder(Today, [("W1", 100m, null)], flowStatus: 0);
        Data.AddOrder(Today.AddDays(-60), [("W1", 100m, null)], flowStatus: 1);

        await _db.RunAsync();

        var row = _db.Suggestion("W1")!;
        // 缺 38，路上有 36，还差 2 → 按 12 取整。
        Assert.Equal((36m, 12, StoreReorderStatuses.Due), (row.OnOrderQuantity, row.SuggestedQuantity, row.Status));
        Assert.Equal(Today.AddDays(-3), row.OnOrderDate);
        Assert.Equal(DateOnly.FromDateTime(Today.AddDays(-3)), (await ItemAsync("W1")).OnOrderDate);
    }

    [Fact]
    public async Task 已订未到_已完成还没入库的仓库订单按实发数_入库了的不算()
    {
        Data.Enable();
        Data.AddProduct("W1");
        _db.AddWarehouseProduct("W1");
        _db.SetStock("W1", 4m);
        _db.AddRecentSales("W1", 42);
        // 订了 24、实发 18，货在路上还没点入库。
        Data.AddOrder(Today.AddDays(-1), [("W1", 24m, 18m)]);
        // 已经入库的订单、启用库存之前的订单都不算在路上。
        Data.AddOrder(Today.AddDays(-3), [("W1", 24m, 24m)], inboundStatus: InboundStatuses.Received);
        Data.AddOrder(new DateTime(2026, 12, 1), [("W1", 24m, 24m)]);

        await _db.RunAsync();

        var row = _db.Suggestion("W1")!;
        Assert.Equal((18m, 20, StoreReorderStatuses.Due), (row.OnOrderQuantity, row.SuggestedQuantity, row.Status));
    }

    [Fact]
    public async Task 已订未到_路上的货补够了_已订够了不给建议量()
    {
        Data.Enable();
        Data.AddProduct("W1");
        _db.AddWarehouseProduct("W1");
        _db.SetStock("W1", 4m);
        _db.AddRecentSales("W1", 42);
        Data.AddOrder(Today, [("W1", 48m, null)], flowStatus: 1);

        await _db.RunAsync();

        var row = _db.Suggestion("W1")!;
        Assert.Equal((StoreReorderStatuses.Ordered, 0, 48m), (row.Status, row.SuggestedQuantity, row.OnOrderQuantity));
        Assert.Equal(1, Success(await _db.Queries.GetOverviewAsync(Manager(), StoreCode)).OrderedCount);
    }

    // ---- 澳洲供应商：已下单 ----

    [Fact]
    public async Task 已下单_当场不再催_第二天不重复推荐_进货单入库后已订未到清零()
    {
        // 新店模式：库存 = 入库的 − 启用之后卖的。P1 启用之前卖过，之后没再卖，库存就是入库的数。
        Data.Enable(new DateTime(2026, 12, 28), isNewStore: true);
        Data.AddProduct("P1", supplierCode: Supplier);
        _db.SetInner("P1", 12);
        _db.AddSales("P1", new DateTime(2026, 12, 6), new DateTime(2026, 12, 26), _ => 2);
        // 另一个已经停用的商品天天在卖，只为让这家店每天都有销量统计（近 28 天才按 28 天算）。
        Data.AddProduct("DAILY", supplierCode: Supplier);
        Data.Db.Updateable<Product>().SetColumns(product => product.IsActive == false).Where(product => product.ProductCode == "DAILY").ExecuteCommand();
        _db.AddSales("DAILY", new DateTime(2026, 11, 25), new DateTime(2027, 1, 10), _ => 1);
        var first = Data.AddInvoice(new DateTime(2026, 12, 29), [("P1", 4m)]);
        Success(await Data.ReceiveAsync("invoice", first));
        Assert.Equal(4m, Data.Stock("P1")!.Quantity);

        await _db.RunAsync();
        Assert.Equal((StoreReorderStatuses.Due, 48), (_db.Suggestion("P1")!.Status, _db.Suggestion("P1")!.SuggestedQuantity));

        // 点「已下单」：这 48 件从今天起算已订未到，页面上当场不再催。
        var placed = Success(await PlaceAsync("P1", 48m));
        Assert.Equal(("open", 1, 48m, DateOnly.FromDateTime(Today), DateOnly.FromDateTime(Today.AddDays(30)), "Lily"),
            (placed.Status, placed.LineCount, placed.TotalQuantity, placed.PlacedDate, placed.ExpiresDate, placed.CreatedByName));
        var row = _db.Suggestion("P1")!;
        Assert.Equal((StoreReorderStatuses.Ordered, 0, 48m), (row.Status, row.SuggestedQuantity, row.OnOrderQuantity));
        Assert.Equal(Today, row.OnOrderDate);

        // 第二天重算：不重复推荐。
        _db.GoTo(Today.AddDays(1));
        await _db.RunAsync();
        row = _db.Suggestion("P1")!;
        Assert.Equal((StoreReorderStatuses.Ordered, 0, 48m), (row.Status, row.SuggestedQuantity, row.OnOrderQuantity));

        // 货到了，进货单录了还没点入库：和「已下单」说的是同一批货，不算两次。
        var arrival = Data.AddInvoice(Today.AddDays(1), [("P1", 48m)]);
        await _db.RunAsync();
        Assert.Equal(48m, _db.Suggestion("P1")!.OnOrderQuantity);

        // 入库之后：「已下单」自动冲掉，已订未到清零；库存够了，不再列出来。
        Success(await Data.ReceiveAsync("invoice", arrival));
        Assert.Equal(52m, Data.Stock("P1")!.Quantity);
        _db.GoTo(Today.AddDays(2));
        await _db.RunAsync();

        Assert.Null(_db.Suggestion("P1"));
        var order = Data.Db.Queryable<StoreReorderPlacedOrder>().Single();
        Assert.Equal(StoreReorderPlacedOrderStatuses.Arrived, order.Status);
        Assert.NotNull(order.ClosedAtUtc);
        var line = Data.Db.Queryable<StoreReorderPlacedOrderLine>().Single();
        Assert.Equal((48m, false), (line.ArrivedQuantity, line.IsOpen));
        var listed = Assert.Single(Success(await _db.Queries.GetPlacedOrdersAsync(Manager(), StoreCode, Supplier)));
        Assert.Equal(("arrived", 48m), (listed.Status, Assert.Single(listed.Lines).ArrivedQuantity));
    }

    [Fact]
    public async Task 已下单_下单之前的进货单入库不冲它_入库撤销后重新等货()
    {
        Data.Enable(new DateTime(2026, 12, 28), isNewStore: true);
        Data.AddProduct("P1", supplierCode: Supplier);
        _db.AddSales("P1", new DateTime(2026, 12, 6), new DateTime(2026, 12, 26), _ => 2);
        Data.AddProduct("DAILY", supplierCode: Supplier);
        Data.Db.Updateable<Product>().SetColumns(product => product.IsActive == false).Where(product => product.ProductCode == "DAILY").ExecuteCommand();
        _db.AddSales("DAILY", new DateTime(2026, 11, 25), new DateTime(2027, 1, 10), _ => 1);
        // 下单之前就录好的旧进货单，下单之后才补点入库：不是这次订的货。
        var old = Data.AddInvoice(new DateTime(2026, 12, 30), [("P1", 6m)]);
        await _db.RunAsync();
        Success(await PlaceAsync("P1", 36m));

        Success(await Data.ReceiveAsync("invoice", old));
        _db.GoTo(Today.AddDays(1));
        await _db.RunAsync();

        Assert.Equal(StoreReorderPlacedOrderStatuses.Open, Data.Db.Queryable<StoreReorderPlacedOrder>().Single().Status);
        Assert.Equal(36m, _db.Suggestion("P1")!.OnOrderQuantity);

        // 这次订的货到了 12 件（没到齐）：也算到了，剩下的缺口按实际库存重新推荐。
        var arrival = Data.AddInvoice(Today.AddDays(1), [("P1", 12m)]);
        Success(await Data.ReceiveAsync("invoice", arrival));
        _db.GoTo(Today.AddDays(2));
        await _db.RunAsync();

        Assert.Equal(StoreReorderPlacedOrderStatuses.Arrived, Data.Db.Queryable<StoreReorderPlacedOrder>().Single().Status);
        var row = _db.Suggestion("P1")!;
        // 库存 18，目标 42，缺 24，路上没有了。
        Assert.Equal((18m, 0m, 24), (row.StockQuantity!.Value, row.OnOrderQuantity, row.SuggestedQuantity));

        // 入库点错了、撤销：这笔「已下单」重新打开，继续等货。
        Success(await Data.Receipts.UndoAsync(Operator(), "invoice", arrival, new UndoReceiptRequest { Reason = "wrong-document" }));
        _db.GoTo(Today.AddDays(3));
        await _db.RunAsync();

        var reopened = Data.Db.Queryable<StoreReorderPlacedOrder>().Single();
        Assert.Equal(StoreReorderPlacedOrderStatuses.Open, reopened.Status);
        Assert.Null(reopened.ClosedAtUtc);
        Assert.True(Data.Db.Queryable<StoreReorderPlacedOrderLine>().Single().IsOpen);
        Assert.Equal(36m, _db.Suggestion("P1")!.OnOrderQuantity);
    }

    [Fact]
    public async Task 已下单_30天没到货自动失效_重新推荐()
    {
        Data.Enable();
        Data.AddProduct("P1", supplierCode: Supplier);
        _db.SetStock("P1", 4m);
        _db.SetInner("P1", 12);
        _db.AddSales("P1", Today.AddDays(-40), Today.AddDays(40), OneAndAHalf);
        await _db.RunAsync();
        Success(await PlaceAsync("P1", 48m));

        // 第 30 天还在等。
        _db.GoTo(Today.AddDays(30));
        await _db.RunAsync();
        Assert.Equal((StoreReorderStatuses.Ordered, 48m), (_db.Suggestion("P1")!.Status, _db.Suggestion("P1")!.OnOrderQuantity));

        // 过了 30 天没到货：自动失效，不再算已订未到，重新推荐。
        _db.GoTo(Today.AddDays(31));
        await _db.RunAsync();

        var row = _db.Suggestion("P1")!;
        Assert.Equal((StoreReorderStatuses.Due, 48, 0m), (row.Status, row.SuggestedQuantity, row.OnOrderQuantity));
        Assert.Null(row.OnOrderDate);
        Assert.Equal(StoreReorderPlacedOrderStatuses.Expired, Data.Db.Queryable<StoreReorderPlacedOrder>().Single().Status);
        Assert.False(Data.Db.Queryable<StoreReorderPlacedOrderLine>().Single().IsOpen);
        Assert.Equal("expired", Assert.Single(Success(await _db.Queries.GetPlacedOrdersAsync(Manager(), StoreCode, null))).Status);
    }

    [Fact]
    public async Task 已下单_同一个商品先后下了两单_到一批货只冲早下的那一单()
    {
        Data.Enable(new DateTime(2026, 12, 28), isNewStore: true);
        Data.AddProduct("P1", supplierCode: Supplier);
        _db.AddSales("P1", new DateTime(2026, 12, 6), new DateTime(2026, 12, 26), _ => 2);
        Data.AddProduct("DAILY", supplierCode: Supplier);
        Data.Db.Updateable<Product>().SetColumns(product => product.IsActive == false).Where(product => product.ProductCode == "DAILY").ExecuteCommand();
        _db.AddSales("DAILY", new DateTime(2026, 11, 25), new DateTime(2027, 3, 10), _ => 1);
        await _db.RunAsync();
        var early = Success(await PlaceAsync("P1", 12m)).PlacedOrderGuid;
        _db.GoTo(Today.AddDays(2));
        var late = Success(await PlaceAsync("P1", 12m)).PlacedOrderGuid;

        // 到了 12 件：冲掉早下的那一单，后下的那一单还在等。
        var arrival = Data.AddInvoice(Today.AddDays(2), [("P1", 12m)]);
        Success(await Data.ReceiveAsync("invoice", arrival));
        _db.GoTo(Today.AddDays(3));
        await _db.RunAsync();

        Assert.Equal(StoreReorderPlacedOrderStatuses.Arrived, Status(early));
        Assert.Equal(StoreReorderPlacedOrderStatuses.Open, Status(late));

        // 早下的那一单过了 30 天之后，它冲掉的那批货也不能再给后下的那一单冲一遍：后下的那一单到期照常失效。
        _db.GoTo(Today.AddDays(31));
        await _db.RunAsync();
        Assert.Equal(StoreReorderPlacedOrderStatuses.Open, Status(late));
        _db.GoTo(Today.AddDays(33));
        await _db.RunAsync();
        Assert.Equal(StoreReorderPlacedOrderStatuses.Expired, Status(late));

        int Status(string guid) => Data.Db.Queryable<StoreReorderPlacedOrder>().Single(order => order.PlacedOrderGuid == guid).Status;
    }

    /// <summary>
    /// 新店模式的一家店（库存 = 入库的 − 启用之后卖的）：P1 按 12 个订，近 28 天日均 1.5（启用之后没再卖），已经入库了 4 件。
    /// 目标库存 42，缺 38，该订 48。
    /// </summary>
    private async Task SeedNewStoreAsync()
    {
        Data.Enable(new DateTime(2026, 12, 28), isNewStore: true);
        Data.AddProduct("P1", supplierCode: Supplier);
        _db.SetInner("P1", 12);
        _db.AddSales("P1", new DateTime(2026, 12, 6), new DateTime(2026, 12, 26), _ => 2);
        // 另一个已经停用的商品天天在卖，只为让这家店每天都有销量统计（近 28 天才按 28 天算）。
        Data.AddProduct("DAILY", supplierCode: Supplier);
        Data.Db.Updateable<Product>().SetColumns(product => product.IsActive == false).Where(product => product.ProductCode == "DAILY").ExecuteCommand();
        _db.AddSales("DAILY", new DateTime(2026, 11, 25), new DateTime(2027, 1, 10), _ => 1);
        Success(await Data.ReceiveAsync("invoice", Data.AddInvoice(new DateTime(2026, 12, 29), [("P1", 4m)])));
        Assert.Equal(4m, Data.Stock("P1")!.Quantity);
    }

    private async Task ReceiveAsync(DateTime documentDate, decimal quantity) =>
        Success(await Data.ReceiveAsync("invoice", Data.AddInvoice(documentDate, [("P1", quantity)])));

    private (int Status, decimal Arrived) Placed(string guid) =>
        (Data.Db.Queryable<StoreReorderPlacedOrder>().Single(order => order.PlacedOrderGuid == guid).Status,
            Data.Db.Queryable<StoreReorderPlacedOrderLine>().Single(line => line.PlacedOrderGuid == guid).ArrivedQuantity);

    [Fact]
    public async Task 已下单_只到了一部分之后又订了一单_后到的货冲后下的那一单()
    {
        await SeedNewStoreAsync();
        await _db.RunAsync();
        // 订了 48，只到了 12：到了一部分也算到了，这一单不再等货，缺口按实际库存重新推荐。
        var first = Success(await PlaceAsync("P1", 48m)).PlacedOrderGuid;
        _db.GoTo(Today.AddDays(1));
        await ReceiveAsync(Today.AddDays(1), 12m);
        _db.GoTo(Today.AddDays(2));
        await _db.RunAsync();
        Assert.Equal((StoreReorderPlacedOrderStatuses.Arrived, 12m), Placed(first));
        var row = _db.Suggestion("P1")!;
        Assert.Equal((StoreReorderStatuses.Due, 36, 0m), (row.Status, row.SuggestedQuantity, row.OnOrderQuantity));

        // 照着推荐又订了 36，过两天 36 件到了。
        var second = Success(await PlaceAsync("P1", 36m)).PlacedOrderGuid;
        _db.GoTo(Today.AddDays(4));
        await ReceiveAsync(Today.AddDays(4), 36m);
        _db.GoTo(Today.AddDays(5));
        await _db.RunAsync();

        // 这 36 件冲的是后下的那一单，不是去补头一单没到齐的那 36 件：
        // 不然后下的那一单永远冲不掉，要挂满 30 天，这个商品一直显示「已订够了」。
        Assert.Equal((StoreReorderPlacedOrderStatuses.Arrived, 36m), Placed(second));
        Assert.Equal((StoreReorderPlacedOrderStatuses.Arrived, 12m), Placed(first));
        Assert.Equal(52m, Data.Stock("P1")!.Quantity);
        Assert.Null(_db.Suggestion("P1"));
    }

    [Fact]
    public async Task 已下单_同一天到的几张进货单当一批货_接着冲同一单_过后再到的才轮到下一单()
    {
        await SeedNewStoreAsync();
        await _db.RunAsync();
        var first = Success(await PlaceAsync("P1", 48m)).PlacedOrderGuid;
        _db.GoTo(Today.AddDays(1));
        var second = Success(await PlaceAsync("P1", 24m)).PlacedOrderGuid;

        // 同一天分两张进货单到了 12 + 12：都是头一单的货，后下的那一单还在等。
        _db.GoTo(Today.AddDays(2));
        await ReceiveAsync(Today.AddDays(2), 12m);
        await ReceiveAsync(Today.AddDays(2), 12m);
        _db.GoTo(Today.AddDays(3));
        await _db.RunAsync();
        Assert.Equal((StoreReorderPlacedOrderStatuses.Arrived, 24m), Placed(first));
        Assert.Equal((StoreReorderPlacedOrderStatuses.Open, 0m), Placed(second));

        // 过两天又到 24：头一单已经算到了，这批是后下的那一单的。
        _db.GoTo(Today.AddDays(4));
        await ReceiveAsync(Today.AddDays(4), 24m);
        _db.GoTo(Today.AddDays(5));
        await _db.RunAsync();
        Assert.Equal((StoreReorderPlacedOrderStatuses.Arrived, 24m), Placed(first));
        Assert.Equal((StoreReorderPlacedOrderStatuses.Arrived, 24m), Placed(second));
    }

    [Fact]
    public async Task 已下单_当天早上已经入库的货不冲下午才下的单_下单之后才入库的算到了()
    {
        await SeedNewStoreAsync();
        await _db.RunAsync();
        // 早上到了一批货，入库了；下午照着推荐订了下一批（上一批没标过「已下单」，刚上线时都是这样）。
        await ReceiveAsync(Today, 12m);
        _db.Wait(120);
        var order = Success(await PlaceAsync("P1", 36m)).PlacedOrderGuid;

        _db.GoTo(Today.AddDays(1));
        await _db.RunAsync();

        // 早上那批不是这一单订的：这一单还在等。被它冲掉的话，第二天又会催着把同一批货再订一遍。
        Assert.Equal((StoreReorderPlacedOrderStatuses.Open, 0m), Placed(order));
        var row = _db.Suggestion("P1")!;
        Assert.Equal((StoreReorderStatuses.Ordered, 0, 36m), (row.Status, row.SuggestedQuantity, row.OnOrderQuantity));

        // 供应商的进货单写的是下单那天的日期，下单之后才入库：是这一单的货。只算这 36 件，早上那 12 件不算。
        await ReceiveAsync(Today, 36m);
        _db.GoTo(Today.AddDays(2));
        await _db.RunAsync();
        Assert.Equal((StoreReorderPlacedOrderStatuses.Arrived, 36m), Placed(order));
        Assert.Null(_db.Suggestion("P1"));
    }

    [Fact]
    public async Task 已下单_连点两下或者网络重发_只记一笔()
    {
        Data.Enable();
        Data.AddProduct("P1", supplierCode: Supplier);
        _db.SetStock("P1", 4m);
        _db.SetInner("P1", 12);
        _db.AddRecentSales("P1", 42);
        await _db.RunAsync();

        var first = Success(await PlaceAsync("P1", 48m));
        _db.Wait(1);
        var again = Success(await PlaceAsync("P1", 48m));

        // 同一个人刚给这家供应商标过一模一样的一笔：还给他的是头一笔，已订未到只算一份。
        Assert.Equal(first.PlacedOrderGuid, again.PlacedOrderGuid);
        Assert.Equal(1, Data.Db.Queryable<StoreReorderPlacedOrder>().Count());
        Assert.Equal(1, Data.Db.Queryable<StoreReorderPlacedOrderLine>().Count());
        Assert.Equal(48m, _db.Suggestion("P1")!.OnOrderQuantity);

        // 数量不一样的、别人标的、隔了两分钟以上的，都是新的一笔。
        Success(await PlaceAsync("P1", 24m));
        Success(await _db.Commands.PlaceOrderAsync(HeadOffice, new PlaceReorderRequest
        {
            StoreCode = StoreCode,
            SupplierCode = Supplier,
            Lines = [new PlaceReorderLine { ProductCode = "P1", Quantity = 48m }],
        }));
        _db.Wait(2);
        Success(await PlaceAsync("P1", 48m));
        Assert.Equal(4, Data.Db.Queryable<StoreReorderPlacedOrder>().Count());
        Assert.Equal(168m, _db.Suggestion("P1")!.OnOrderQuantity);
    }

    // ---- 重算读数的那段时间里，店里和总部的操作不会被旧数盖掉 ----

    [Fact]
    public async Task 重算读数的时候有人点了入库_这批货不会既不算在路上又没进库存()
    {
        await SeedNewStoreAsync();
        // 订的 48 件到了，进货单录了还没点入库：算已订未到。
        var arrival = Data.AddInvoice(Today, [("P1", 48m)]);
        await _db.RunAsync();
        Assert.Equal((StoreReorderStatuses.Ordered, 48m), (_db.Suggestion("P1")!.Status, _db.Suggestion("P1")!.OnOrderQuantity));

        // 重算读完库存（4 件）之后、写入之前，同事点了入库：库存变成 52，这批货不再算在路上。
        var result = await _db.RunWithAsync(async () => Success(await Data.ReceiveAsync("invoice", arrival)));

        // 按入库之后的库存算，够卖了，不列。拿读数时的 4 件来算的话，会催着再订 48 件。
        Assert.Equal(StoreReorderRunOutcome.Calculated, result.Outcome);
        Assert.Equal(52m, Data.Stock("P1")!.Quantity);
        Assert.Null(_db.Suggestion("P1"));
    }

    [Fact]
    public async Task 重算读数的时候才录进来就点了入库的进货单_库存按入库之后的算()
    {
        await SeedNewStoreAsync();

        // 读数的时候还没有这张单（它从头到尾没算过在路上）；写入之前同事录了单、点了入库，库存从 4 变成 16。
        await _db.RunWithAsync(() => ReceiveAsync(Today, 12m));

        // 目标 42，缺 26，按 12 取整订 36。按读数时的 4 件算的话是 48，多订一箱。
        var row = _db.Suggestion("P1")!;
        Assert.Equal(16m, row.StockQuantity);
        Assert.Equal((36, StoreReorderStatuses.Due), (row.SuggestedQuantity, row.Status));
    }

    [Fact]
    public async Task 重算读数的时候仓库订单配完了_这张单不会从已订未到里消失()
    {
        Data.Enable();
        Data.AddProduct("W1");
        _db.AddWarehouseProduct("W1");
        _db.SetStock("W1", 4m);
        _db.AddRecentSales("W1", 42);
        var order = Data.AddOrder(Today, [("W1", 48m, null)], flowStatus: 1);

        // 读数的时候订单还在配货；写入之前仓库配完发出了（已完成、还没入库，按实发的 48 件算）。
        await _db.RunWithAsync(() =>
        {
            Data.Db.Updateable<WareHouseOrder>().SetColumns(row => row.FlowStatus == 2).Where(row => row.OrderGUID == order).ExecuteCommand();
            Data.Db.Updateable<WareHouseOrderDetails>().SetColumns(row => row.AllocQuantity == 48m).Where(row => row.OrderGUID == order).ExecuteCommand();
            return Task.CompletedTask;
        });

        // 它已经不在「配货中」里，读数时的单据清单里又还没有它：单据清单不现读的话，这 48 件两头都找不到。
        var row = _db.Suggestion("W1")!;
        Assert.Equal((StoreReorderStatuses.Ordered, 0, 48m), (row.Status, row.SuggestedQuantity, row.OnOrderQuantity));
    }

    [Fact]
    public async Task 重算读数的时候库存设置变了_这一版不写进去_也不记成今天算过()
    {
        var setting = Data.Enable();
        Data.AddProduct("P1", supplierCode: Supplier);
        _db.SetStock("P1", 4m);
        _db.AddSales("P1", Today.AddDays(-40), Today.AddDays(10), OneAndAHalf);
        var enabledDate = setting.EnabledDate.AddDays(-1);
        var tomorrow = Today.AddDays(1);

        // 总部改了启用日（库存要整店重算）；库存已经算到了另一天；总部把这家店的库存关了。
        var changed = await _db.RunWithAsync(() => Change(row => row.EnabledDate == enabledDate));
        var moved = await _db.RunWithAsync(() => Change(row => row.StockDate == tomorrow));
        var closed = await _db.RunWithAsync(() => Change(row => row.IsEnabled == false));

        Assert.All(new[] { changed, moved, closed }, result => Assert.Equal(StoreReorderRunOutcome.NotReady, result.Outcome));
        Assert.Equal(0, Data.Db.Queryable<StoreReorderSuggestion>().Count());
        Assert.Equal(0, Data.Db.Queryable<StoreReorderRun>().Count());

        Task Change(System.Linq.Expressions.Expression<Func<StoreStockSetting, bool>> column)
        {
            Data.Db.Updateable<StoreStockSetting>().SetColumns(column).Where(row => row.StoreCode == StoreCode).ExecuteCommand();
            return Task.CompletedTask;
        }
    }

    [Fact]
    public async Task 已下单_取消后重新推荐_已经结掉的不能再取消()
    {
        Data.Enable();
        Data.AddProduct("P1", supplierCode: Supplier);
        _db.SetStock("P1", 4m);
        _db.SetInner("P1", 12);
        _db.AddRecentSales("P1", 42);
        await _db.RunAsync();
        var placed = Success(await PlaceAsync("P1", 48m));

        var cancelled = Success(await _db.Commands.CancelPlacedOrderAsync(Manager(), placed.PlacedOrderGuid));

        Assert.Equal("cancelled", cancelled.Status);
        var row = _db.Suggestion("P1")!;
        Assert.Equal((StoreReorderStatuses.Due, 48, 0m), (row.Status, row.SuggestedQuantity, row.OnOrderQuantity));
        var again = await _db.Commands.CancelPlacedOrderAsync(Manager(), placed.PlacedOrderGuid);
        Assert.Equal((409, StoreReorderErrorCodes.OrderClosed), (again.StatusCode, again.ErrorCode));
        var missing = await _db.Commands.CancelPlacedOrderAsync(Manager(), "no-such-order");
        Assert.Equal((404, StoreReorderErrorCodes.OrderNotFound), (missing.StatusCode, missing.ErrorCode));
    }

    [Fact]
    public async Task 已下单_仓库商品不用标_填错的被拒绝()
    {
        Data.Enable();
        Data.AddProduct("P1", supplierCode: Supplier);

        // 仓库商品走订货购物车，订单会自动算进已订未到。
        var warehouse = await PlaceAsync("P1", 12m, Warehouse);
        Assert.Equal((400, StoreReorderErrorCodes.WarehouseSupplier), (warehouse.StatusCode, warehouse.ErrorCode));

        Assert.Equal(400, (await PlaceAsync("P1", 0m)).StatusCode);
        Assert.Equal(400, (await PlaceAsync("P1", 1.234m)).StatusCode);
        Assert.Equal(400, (await PlaceAsync("P1", 12m, "no-such-supplier")).StatusCode);
        var unknown = await PlaceAsync("NO-SUCH", 12m);
        Assert.Equal((404, StoreInventoryErrorCodes.ProductNotFound), (unknown.StatusCode, unknown.ErrorCode));
        // 行里夹着空的、行数太多、同一个商品拆成几行合起来超过单行上限：都按填错拒绝，不报 500。
        Assert.Equal(400, (await PlaceLinesAsync([null!])).StatusCode);
        Assert.Equal(400, (await PlaceLinesAsync([])).StatusCode);
        Assert.Equal(400, (await PlaceLinesAsync(Enumerable.Repeat(new PlaceReorderLine { ProductCode = "P1", Quantity = 1m }, 2001).ToList())).StatusCode);
        Assert.Equal(400, (await PlaceLinesAsync(
        [
            new PlaceReorderLine { ProductCode = "P1", Quantity = 60_000m },
            new PlaceReorderLine { ProductCode = "p1", Quantity = 60_000m },
        ])).StatusCode);
        Assert.Equal(0, Data.Db.Queryable<StoreReorderPlacedOrder>().Count());

        Task<StoreInventoryResult<ReorderPlacedOrderDto>> PlaceLinesAsync(List<PlaceReorderLine> lines) =>
            _db.Commands.PlaceOrderAsync(Manager(), new PlaceReorderRequest { StoreCode = StoreCode, SupplierCode = Supplier, Lines = lines });

        // 别的店的不能替它标；没启用库存的店标不了。
        var other = await _db.Commands.PlaceOrderAsync(Manager(), new PlaceReorderRequest
        {
            StoreCode = OtherStoreCode,
            SupplierCode = Supplier,
            Lines = [new PlaceReorderLine { ProductCode = "P1", Quantity = 12m }],
        });
        Assert.Equal((403, StoreInventoryErrorCodes.StoreNotAllowed), (other.StatusCode, other.ErrorCode));
        var disabled = await _db.Commands.PlaceOrderAsync(Manager(OtherStoreCode), new PlaceReorderRequest
        {
            StoreCode = OtherStoreCode,
            SupplierCode = Supplier,
            Lines = [new PlaceReorderLine { ProductCode = "P1", Quantity = 12m }],
        });
        Assert.Equal((409, StoreInventoryErrorCodes.NotEnabled), (disabled.StatusCode, disabled.ErrorCode));
    }

    [Fact]
    public async Task 页码大得离谱_返回空的一页_不溢出也不报错()
    {
        Data.Enable();
        Data.AddProduct("P1", supplierCode: Supplier);
        _db.SetStock("P1", 4m);
        _db.AddRecentSales("P1", 42);
        _db.SetInner("P1", 12);
        await _db.RunAsync();

        var items = Success(await _db.Queries.GetItemsAsync(
            Manager(), new ReorderItemQuery { StoreCode = StoreCode, Page = int.MaxValue, PageSize = 500 }));
        Assert.Equal((0, 1, 100_000, 500), (items.Items.Count, items.Total, items.Page, items.PageSize));
        var mismatches = Success(await _db.Queries.GetInnerMismatchesAsync(HeadOffice, null, int.MaxValue, int.MaxValue));
        Assert.Equal((0, 100_000, 500), (mismatches.Items.Count, mismatches.Page, mismatches.PageSize));
    }

    // ---- 供应商参数 ----

    [Fact]
    public async Task 供应商参数_默认14加7加7_总部可改_可按分店覆盖_下次重算生效()
    {
        Data.Enable();
        Data.AddProduct("P1", supplierCode: Supplier);
        _db.SetStock("P1", 4m);
        _db.AddRecentSales("P1", 42);

        // 只有总部能改。
        var denied = await _db.Commands.SaveSettingAsync(Manager(), new SaveReorderSettingRequest { SupplierCode = Supplier, OrderCycleDays = 7 });
        Assert.Equal((403, StoreInventoryErrorCodes.NotAllowed), (denied.StatusCode, denied.ErrorCode));

        // 供应商的默认：订货周期 7 天、到货 3 天，安全天数没填（仍是 7），整单起订 500。
        var saved = Success(await _db.Commands.SaveSettingAsync(HeadOffice, new SaveReorderSettingRequest
        {
            SupplierCode = Supplier, OrderCycleDays = 7, LeadTimeDays = 3, MinOrderAmount = 500m,
        }));
        Assert.Equal(new ReorderParameterDto(7, 3, 7, 500m), saved.Effective);
        Assert.Null(saved.StoreOverride);

        await _db.RunAsync();
        var row = _db.Suggestion("P1")!;
        // 覆盖 17 天：目标 25.5，缺 21.5 → 22；库存撑不到「到货 + 安全」10 天。
        Assert.Equal((17, 10, 25.5m, 22, StoreReorderStatuses.Due), (row.CoverDays, row.LeadSafetyDays, row.TargetQuantity, row.SuggestedQuantity, row.Status));

        // 这家店单独设：订货周期 28 天，其余跟供应商的默认。
        var overridden = Success(await _db.Commands.SaveSettingAsync(HeadOffice, new SaveReorderSettingRequest
        {
            SupplierCode = Supplier, StoreCode = StoreCode, OrderCycleDays = 28,
        }));
        Assert.Equal((new ReorderParameterDto(28, 3, 7, 500m), new ReorderParameterDto(28, null, null, null)), (overridden.Effective, overridden.StoreOverride));
        // 改了要等下次重算。
        Assert.Equal(17, _db.Suggestion("P1")!.CoverDays);

        await _db.RunAsync();
        Assert.Equal((38, 53), (_db.Suggestion("P1")!.CoverDays, _db.Suggestion("P1")!.SuggestedQuantity));
        var supplier = Assert.Single(Success(await _db.Queries.GetOverviewAsync(Manager(), StoreCode)).Suppliers);
        Assert.Equal((28, 3, 7, 38, true), (supplier.OrderCycleDays, supplier.LeadTimeDays, supplier.SafetyDays, supplier.CoverDays, supplier.HasStoreOverride));
        Assert.Equal(500m, supplier.MinOrderAmount);
        // 供应商的默认没有跟着变。
        var current = Success(await _db.Queries.GetSettingAsync(HeadOffice, StoreCode, Supplier));
        Assert.Equal(new ReorderParameterDto(7, 3, null, 500m), current.SupplierDefault);

        // 四项都清空 = 不再单独设。
        var cleared = Success(await _db.Commands.SaveSettingAsync(HeadOffice, new SaveReorderSettingRequest { SupplierCode = Supplier, StoreCode = StoreCode }));
        Assert.Null(cleared.StoreOverride);
        Assert.Equal(new ReorderParameterDto(7, 3, 7, 500m), cleared.Effective);

        var invalid = await _db.Commands.SaveSettingAsync(HeadOffice, new SaveReorderSettingRequest { SupplierCode = Supplier, OrderCycleDays = 0 });
        Assert.Equal(400, invalid.StatusCode);
    }

    // ---- 店员看不到进货价 ----

    [Fact]
    public async Task 店员在班_看不到进货价和按进货价算的金额()
    {
        Data.Enable();
        Data.AddProduct("P1", supplierCode: Supplier);
        _db.SetStock("P1", 4m);
        _db.SetInner("P1", 12);
        _db.AddRecentSales("P1", 42);
        _db.AddStorePrice("P1", purchasePrice: 2.5m, retailPrice: 6m);
        Success(await _db.Commands.SaveSettingAsync(HeadOffice, new SaveReorderSettingRequest { SupplierCode = Supplier, MinOrderAmount = 500m }));
        await _db.RunAsync();

        var item = await ItemAsync("P1", Staff());
        Assert.Equal(48, item.SuggestedQuantity);
        Assert.Equal(6m, item.RetailPrice);
        Assert.Null(item.PurchasePrice);
        Assert.Null(item.SuggestedAmount);

        var overview = Success(await _db.Queries.GetOverviewAsync(Staff(), StoreCode));
        Assert.False(overview.CanSeeCost);
        var supplier = Assert.Single(overview.Suppliers);
        Assert.Equal(48, supplier.DueQuantity);
        Assert.Null(supplier.DueAmount);
        Assert.Null(supplier.SuggestedAmount);
        Assert.Null(supplier.MinOrderAmount);

        var setting = Success(await _db.Queries.GetSettingAsync(Staff(), StoreCode, Supplier));
        Assert.Null(setting.Effective.MinOrderAmount);
        Assert.Null(setting.SupplierDefault.MinOrderAmount);
        Assert.Equal(500m, Success(await _db.Queries.GetSettingAsync(Manager(), StoreCode, Supplier)).Effective.MinOrderAmount);
    }

    [Fact]
    public async Task 店员在班_每个查询的结果里都没有进货价和金额()
    {
        // 不逐个字段点名：以后给结果加了新的进货价或金额字段，忘了对店员隐藏，这条用例会拦住。
        Data.Enable();
        Data.AddProduct("P1", supplierCode: Supplier);
        _db.SetStock("P1", 4m);
        _db.AddRecentSales("P1", 42);
        _db.AddStorePrice("P1", purchasePrice: 2.5m, retailPrice: 6m);
        // 别店好卖的一个商品，也有进货价。
        Data.AddProduct("X1", supplierCode: Supplier);
        _db.AddStorePrice("X1", purchasePrice: 3.5m, retailPrice: 8m);
        _db.AddSellingStores("X1");
        Data.AddInvoice(Today.AddDays(-200), [("OLD", 1m)]);
        Success(await _db.Commands.SaveSettingAsync(HeadOffice, new SaveReorderSettingRequest { SupplierCode = Supplier, MinOrderAmount = 500m }));
        await _db.RunAsync();
        Success(await PlaceAsync("P1", 48m));

        async Task<string[]> CostFieldsAsync(StoreReorderOperator op) =>
        [
            .. CostFields("总览", Success(await _db.Queries.GetOverviewAsync(op, StoreCode))),
            .. CostFields("明细", Success(await _db.Queries.GetItemsAsync(op, new ReorderItemQuery { StoreCode = StoreCode, All = true }))),
            .. CostFields("别店好卖", Success(await _db.Queries.GetOpportunitiesAsync(op, StoreCode, Supplier, null))),
            .. CostFields("已下单", Success(await _db.Queries.GetPlacedOrdersAsync(op, StoreCode, Supplier))),
            .. CostFields("参数", Success(await _db.Queries.GetSettingAsync(op, StoreCode, Supplier))),
        ];

        Assert.Empty(await CostFieldsAsync(Staff()));
        // 店长看得到：证明上面不是因为这些字段本来就没有值。
        var manager = await CostFieldsAsync(Manager());
        Assert.Contains(manager, field => field.StartsWith("明细", StringComparison.Ordinal));
        Assert.Contains(manager, field => field.StartsWith("总览", StringComparison.Ordinal));
        Assert.Contains(manager, field => field.StartsWith("别店好卖", StringComparison.Ordinal));
        Assert.Contains(manager, field => field.StartsWith("参数", StringComparison.Ordinal));
    }

    /// <summary>结果里有值的进货价、金额字段（名字带 Purchase、Amount、Cost 的；「能不能看进货价」那个开关不算）。</summary>
    private static List<string> CostFields(string label, object value)
    {
        var found = new List<string>();
        Walk(System.Text.Json.JsonSerializer.SerializeToElement(value), label);
        return found;

        void Walk(System.Text.Json.JsonElement element, string path)
        {
            if (element.ValueKind == System.Text.Json.JsonValueKind.Array)
            {
                foreach (var child in element.EnumerateArray())
                {
                    Walk(child, path);
                }
            }
            else if (element.ValueKind == System.Text.Json.JsonValueKind.Object)
            {
                foreach (var property in element.EnumerateObject())
                {
                    var isCost = new[] { "Purchase", "Amount", "Cost" }.Any(word => property.Name.Contains(word, StringComparison.OrdinalIgnoreCase))
                        && !property.Name.Equals(nameof(ReorderOverviewDto.CanSeeCost), StringComparison.OrdinalIgnoreCase);
                    if (isCost && property.Value.ValueKind != System.Text.Json.JsonValueKind.Null)
                    {
                        found.Add($"{path}.{property.Name}");
                    }
                    Walk(property.Value, $"{path}.{property.Name}");
                }
            }
        }
    }
}

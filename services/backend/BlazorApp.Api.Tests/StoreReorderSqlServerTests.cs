using System.Diagnostics;
using BlazorApp.Api.Features.StoreInventory;
using BlazorApp.Api.Features.StoreInventory.Reorder;
using BlazorApp.Api.Services.Background;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using BlazorApp.Shared.Models.HBweb;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Xunit;
using static BlazorApp.Api.Tests.StoreInventoryTestDatabase;
using static BlazorApp.Api.Tests.StoreReorderTestDatabase;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 订货推荐在真实 SQL Server 上的回归：八张表是迁移脚本建的，每条查询和写入都真跑一遍。
/// 只管 SQLite 测不出来的：SQL 翻译（联表分组、HAVING、带 NOLOCK 的联表）、date 列、联合主键的更新、
/// 不分大小写的商品编码，和几个人同时操作时那把分店锁。口径本身在 SQLite 的测试里。
/// </summary>
[Trait("Category", "SQL")]
public sealed class StoreReorderSqlServerTests : IDisposable
{
    private readonly StoreReorderTestDatabase _db =
        new(Environment.GetEnvironmentVariable(StoreInventorySqlServerFactAttribute.ConnectionEnvironmentVariable));

    private StoreInventoryTestDatabase Data => _db.Data;

    public void Dispose() => _db.Dispose();

    private static ReorderOpportunityRequest Request(string productCode, int? quantity = null, string? reason = null) =>
        new() { StoreCode = StoreCode, ProductCode = productCode, Quantity = quantity, Reason = reason };

    /// <summary>
    /// 一家新店模式的分店（库存 = 入库的 − 启用之后卖的），几种商品各一个：
    /// P1 澳洲供应商，库存 4、日均 1.5、去年同期也在卖、历史上按 12 个订过两次；
    /// W1 仓库商品，库存 2、日均 1、路上有一张提交了的仓库订单 6 个；
    /// W2 仓库商品，订的都是 6 个、档案里填的是 12；
    /// SET 三个子项的套装，一个子项没货；
    /// X1、D1、H1 本店没有、别的 8 家店都在卖（X1 去年同期也在卖，D1 是新品，H1 是过了节的圣诞商品）。
    /// </summary>
    private async Task SeedStoreAsync()
    {
        Data.Enable(new DateTime(2026, 12, 28), isNewStore: true);
        _db.Db.Insertable(new HBLocalSupplier { Guid = "supplier-113", LocalSupplierCode = "113", Name = "Other Supplier" }).ExecuteCommand();

        Data.AddProduct("P1", supplierCode: Supplier);
        _db.AddStorePrice("P1", purchasePrice: 2.5m, retailPrice: 6m);
        _db.AddSales("P1", new DateTime(2026, 12, 6), new DateTime(2026, 12, 26), _ => 2);
        _db.AddSales("P1", new DateTime(2025, 11, 20), new DateTime(2026, 2, 10), _ => 2);
        // 另一个供应商的停用商品天天在卖，只为让这家店每天都有销量统计（近 28 天才按 28 天算）。
        Data.AddProduct("DAILY", supplierCode: "113");
        Data.Db.Updateable<Product>().SetColumns(product => product.IsActive == false).Where(product => product.ProductCode == "DAILY").ExecuteCommand();
        _db.AddSales("DAILY", new DateTime(2026, 11, 25), new DateTime(2027, 1, 10), _ => 1);
        Data.AddInvoice(new DateTime(2026, 6, 1), [("P1", 12m)]);
        Data.AddInvoice(new DateTime(2026, 6, 2), [("P1", 12m)]);
        var first = Data.AddInvoice(new DateTime(2026, 12, 29), [("P1", 4m)]);
        Success(await Data.ReceiveAsync("invoice", first));
        Assert.Equal(4m, Data.Stock("P1")!.Quantity);

        Data.AddProduct("W1", supplierCode: Warehouse);
        _db.AddWarehouseProduct("W1", minOrderQuantity: 6);
        _db.SetStock("W1", 2m);
        _db.AddRecentSales("W1", 28);
        Data.AddOrder(Today.AddDays(-1), [("W1", 6m, null)], flowStatus: 1);

        Data.AddProduct("W2", supplierCode: Warehouse);
        _db.AddWarehouseProduct("W2", minOrderQuantity: 12);
        Data.AddOrder(new DateTime(2026, 6, 1), [("W2", 6m, 6m)]);
        Data.AddOrder(new DateTime(2026, 6, 8), [("W2", 6m, 6m)]);

        Data.AddProduct("SET", productType: 1, supplierCode: Warehouse);
        _db.AddWarehouseProduct("SET");
        var children = Data.AddSetChildren("SET", 1, "c1", "c2", "c3");
        _db.SetStock("SET", 6m, children[0]);
        _db.SetStock("SET", 6m, children[1]);
        _db.SetStock("SET", 0m, children[2]);
        _db.AddRecentSales("SET", 126);

        foreach (var code in new[] { "X1", "D1", "H1" })
        {
            Data.AddProduct(code, supplierCode: Supplier);
        }
        _db.AddStorePrice("X1", purchasePrice: 2m, retailPrice: 5m);
        _db.AddHoliday("H1", HolidayType.Christmas);
        var stores = _db.AddSellingStores("X1");
        _db.AddSellingStores("D1");
        _db.AddSellingStores("H1");
        // X1 去年这个时候各店也在卖：建档满一年的商品要靠它证明不是季节货。D1 是三个多月前才建的新品。
        foreach (var code in stores)
        {
            _db.AddSales("X1", Today.AddDays(-364), Today.AddDays(-337), OneAndAHalf, code);
        }
        var created = Today.AddDays(-100);
        Data.Db.Updateable<Product>().SetColumns(product => product.CreatedAt == created).Where(product => product.ProductCode == "D1").ExecuteCommand();
    }

    [StoreInventorySqlServerFact]
    public async Task 从重算到已下单再到到货_每个查询和操作在真库上都跑得通()
    {
        await SeedStoreAsync();

        // ---- 全公司的最小订货量 ----
        Assert.Equal(new ProductOrderInnerRecalculation(3, 3, 0), await _db.Inners.RecalculateAsync(CancellationToken.None));
        Assert.Equal(new ProductOrderInnerRecalculation(3, 0, 0), await _db.Inners.RecalculateAsync(CancellationToken.None));
        // 商品编码不分大小写；没有记录的仓库商品用档案值，其余当 1。
        var codes = new[] { "p1", "W1", "W2", "SET", "X1", "NO-SUCH" };
        var effective = await _db.Inners.GetEffectiveAsync(codes);
        Assert.Equal([12, 6, 6, 1, 1, 1], codes.Select(code => effective[code]));

        // ---- 预计日均：近 28 天 1.5；去年同期往后 28 天每天 2 件、今年同比 42 ÷ 56 = 0.75，合起来还是 1.5 ----
        var forecasts = await _db.Forecasts.ForecastAsync([StoreCode], ["P1", "W1"], Today);
        Assert.Equal(new SalesForecast(42m, 1.5m, 56m, 2m, 0.75m, 1.5m), forecasts.Get(StoreCode, "p1"));
        Assert.Equal(1m, forecasts.Get(StoreCode, "W1").ForecastDaily);
        Assert.Equal(1.5m, (await _db.Forecasts.ForecastAsync([StoreCode], null, Today)).Get(StoreCode, "SET").ForecastDaily);

        // ---- 整店重算 ----
        var run = await _db.RunAsync();
        Assert.Equal((StoreReorderRunOutcome.Calculated, 3, 2), (run.Outcome, run.SuggestionCount, run.OpportunityCount));
        var p1 = _db.Suggestion("P1")!;
        Assert.Equal(
            (StoreReorderStatuses.Due, 12, 48, 1.5m, 42m, Today),
            (p1.Status, p1.MinOrderQuantity, p1.SuggestedQuantity, p1.ForecastDailySales, p1.TargetQuantity, p1.RunDate));
        Assert.Equal(4m, p1.StockQuantity);
        Assert.Equal(0.75m, p1.YearOverYearRatio);
        Assert.Equal(2.5m, p1.PurchasePrice);
        var w1 = _db.Suggestion("W1")!;
        Assert.Equal((StoreReorderStatuses.Due, 6, 24, 6m), (w1.Status, w1.MinOrderQuantity, w1.SuggestedQuantity, w1.OnOrderQuantity));
        Assert.Equal(Today.AddDays(-2), w1.OnOrderDate);
        var set = _db.Suggestion("SET")!;
        Assert.Equal((38, 3, 1, 42m), (set.SuggestedQuantity, set.ChildCount, set.OutOfStockChildCount, set.TargetQuantity));
        Assert.Equal(4m, set.StockQuantity);

        var x1 = _db.Opportunity("X1")!;
        Assert.Equal(
            (8, 42m, 1.5m, 1.5m, 63, false, Supplier),
            (x1.SellingStoreCount, x1.AverageStoreSales28Days, x1.AverageStoreDailySales, x1.StoreScaleFactor, x1.FirstOrderQuantity, x1.IsNewProduct, x1.SupplierCode));
        Assert.Equal(1m, x1.LastYearForwardRatio);
        Assert.True(_db.Opportunity("D1")!.IsNewProduct);
        Assert.Null(_db.Opportunity("H1"));
        var found = Assert.Single(await _db.Finder.FindAsync(StoreCode, ["x1", "H1"], Today));
        Assert.Equal(("X1", 63), (found.ProductCode, found.FirstOrderQuantity));
        // 一批分店 × 一批商品：各店的事实只查这几个商品，真库上也跑得通，和逐店查的一样（P1 本店有，不在里面）。
        // 另一家是在卖 X1 的店：它自己有，不推荐。
        var many = await _db.Finder.FindManyAsync([StoreCode, _db.AddStores(1)[0]], ["X1", "H1", "P1", "NO-SUCH"], Today);
        Assert.Equal(found, Assert.Single(many));

        // ---- 查询 ----
        var overview = Success(await _db.Queries.GetOverviewAsync(Manager(), StoreCode));
        Assert.Equal(
            (3, 0, 0, 0, 2, DateOnly.FromDateTime(Today)),
            (overview.DueCount, overview.CanWaitCount, overview.OrderedCount, overview.NoStockDataCount, overview.OpportunityCount, overview.Today));
        Assert.Equal(DateOnly.FromDateTime(Today), overview.RunDate);
        var aussie = overview.Suppliers.Single(supplier => supplier.SupplierCode == Supplier);
        Assert.Equal(("Aussie Supplier", false, 1, 48, 2), (aussie.SupplierName, aussie.IsWarehouse, aussie.DueCount, aussie.DueQuantity, aussie.OpportunityCount));
        Assert.Equal(120m, aussie.DueAmount);
        Assert.True(overview.Suppliers.Single(supplier => supplier.SupplierCode == Warehouse).IsWarehouse);
        Assert.True((await _db.Queries.GetStoresAsync(HeadOffice)).Stores.Single(store => store.StoreCode == StoreCode).IsEnabled);

        async Task<string[]> ItemsAsync(ReorderItemQuery query)
        {
            query.StoreCode = StoreCode;
            return Success(await _db.Queries.GetItemsAsync(Manager(), query)).Items.Select(item => item.ProductCode).ToArray();
        }
        // 最紧的在前：W1 只够 2 天，P1 和 SET 都是 2.67 天。
        Assert.Equal(["W1", "P1", "SET"], await ItemsAsync(new() { All = true }));
        Assert.Equal(["P1"], await ItemsAsync(new() { SupplierCode = Supplier, Status = "due", Keyword = "商品 P1" }));
        Assert.Equal(["SET"], await ItemsAsync(new() { Keyword = "9set" }));
        Assert.Equal(["P1"], await ItemsAsync(new() { Page = 2, PageSize = 1 }));
        Assert.Equal(["W1", "P1", "SET"], await ItemsAsync(new() { OrderableOnly = true, All = true }));
        Assert.Empty(await ItemsAsync(new() { Status = "ordered" }));

        // ---- 别店好卖：加入订货、拿出来、点「不要」、总部排除 ----
        var list = Success(await _db.Queries.GetOpportunitiesAsync(Manager(), StoreCode, Supplier, 1));
        Assert.Equal((2, "D1"), (list.Total, Assert.Single(list.Items).ProductCode));
        var added = Success(await _db.Commands.AddOpportunityAsync(Manager(), Request("x1", 24)));
        Assert.Equal("added", added.Status);
        Assert.Equal(24, added.AddedQuantity);
        // 只列 1 个的时候，加进去的排在后面也要带上。
        Assert.Equal(
            ["D1", "X1"],
            Success(await _db.Queries.GetOpportunitiesAsync(Manager(), StoreCode, Supplier, 1)).Items.Select(item => item.ProductCode));
        Assert.Equal("recommended", Success(await _db.Commands.RemoveOpportunityAsync(Manager(), Request("X1"))).Status);

        var dismissed = Success(await _db.Commands.DismissOpportunityAsync(Manager(), Request("d1", reason: "卖不动")));
        Assert.Equal(DateOnly.FromDateTime(Today.AddDays(90)), dismissed.ExpiresDate);
        Assert.Null(_db.Opportunity("D1"));
        Assert.Equal(dismissed.ExclusionGuid, Assert.Single(Success(await _db.Queries.GetExclusionsAsync(Manager(), StoreCode))).ExclusionGuid);
        Assert.True(Success(await _db.Commands.RevokeExclusionAsync(Manager(), dismissed.ExclusionGuid)));
        Assert.Empty(Success(await _db.Queries.GetExclusionsAsync(Manager(), StoreCode)));
        var excluded = Success(await _db.Commands.AddExclusionAsync(HeadOffice, new AddReorderExclusionRequest { ProductCode = "D1", Reason = "总部不进" }));
        Assert.Null(excluded.ExpiresDate);
        Assert.Equal("D1", Assert.Single(Success(await _db.Queries.GetExclusionsAsync(HeadOffice, null))).ProductCode);

        // ---- 订货参数和门槛 ----
        Success(await _db.Commands.SaveSettingAsync(HeadOffice, new SaveReorderSettingRequest { SupplierCode = Supplier, OrderCycleDays = 21, MinOrderAmount = 500m }));
        Success(await _db.Commands.SaveSettingAsync(HeadOffice, new SaveReorderSettingRequest { SupplierCode = Supplier, OrderCycleDays = 21, MinOrderAmount = 600m }));
        var setting = Success(await _db.Commands.SaveSettingAsync(
            HeadOffice, new SaveReorderSettingRequest { SupplierCode = Supplier, StoreCode = StoreCode, SafetyDays = 10 }));
        Assert.Equal(new ReorderParameterDto(21, null, null, 600m), setting.SupplierDefault);
        Assert.Equal(new ReorderParameterDto(null, null, 10, null), setting.StoreOverride);
        Assert.Equal(new ReorderParameterDto(21, 7, 10, 600m), setting.Effective);
        Assert.Equal(setting, Success(await _db.Queries.GetSettingAsync(Manager(), StoreCode, Supplier)));
        Success(await _db.Commands.SaveThresholdsAsync(HeadOffice, new SaveReorderThresholdsRequest { MinStores = 8, MinAverageSales = 14m, DismissDays = 60 }));
        Assert.Equal(
            new ReorderThresholdsDto(7, 13.5m, 45),
            Success(await _db.Commands.SaveThresholdsAsync(HeadOffice, new SaveReorderThresholdsRequest { MinStores = 7, MinAverageSales = 13.5m, DismissDays = 45 })));
        Assert.Equal(new ReorderThresholdsDto(7, 13.5m, 45), await _db.Queries.GetThresholdsAsync());

        // ---- 最小订货量：来源、和档案不一样的、总部手工改 ----
        var inner = Success(await _db.Queries.GetInnerAsync(HeadOffice, "p1", CancellationToken.None));
        Assert.Equal(("P1", 12, "invoice", 3, 2), (inner.ProductCode, inner.EffectiveQuantity, inner.Source, inner.OrderLineCount, inner.MatchedLineCount));
        Assert.Equal([new ReorderInnerHistoryDto(12, 2, "invoice"), new ReorderInnerHistoryDto(4, 1, "invoice")], inner.History);
        var mismatches = Success(await _db.Queries.GetInnerMismatchesAsync(HeadOffice, "w2", 1, 20));
        var mismatch = Assert.Single(mismatches.Items);
        Assert.Equal(("W2", 6, 1), (mismatch.ProductCode, mismatch.EffectiveQuantity, mismatches.Total));
        Assert.Equal(6, mismatch.HistoryQuantity);
        Assert.Equal(12, mismatch.ArchiveQuantity);
        // 改成 10：这家店已经算好的建议量当场按 10 取整；夜里重算不改回去。
        var saved = Success(await _db.Commands.SaveInnerAsync(HeadOffice, new SaveReorderInnerRequest { ProductCode = "p1", Quantity = 10 }, CancellationToken.None));
        Assert.Equal((10, "Amy"), (saved.EffectiveQuantity, saved.ManualByName));
        Assert.Equal(10, saved.ManualQuantity);
        Assert.Equal((10, 40), (_db.Suggestion("P1")!.MinOrderQuantity, _db.Suggestion("P1")!.SuggestedQuantity));
        await _db.Inners.RecalculateAsync(CancellationToken.None);
        Assert.Equal(10, (await _db.Inners.GetEffectiveAsync(["P1"]))["P1"]);
        Success(await _db.Commands.SaveInnerAsync(HeadOffice, new SaveReorderInnerRequest { ProductCode = "P1", Quantity = null }, CancellationToken.None));
        Assert.Equal((12, 48), (_db.Suggestion("P1")!.MinOrderQuantity, _db.Suggestion("P1")!.SuggestedQuantity));

        // ---- 手工「重新计算」：和任务算的记在同一行；参数改过了，这次按新的覆盖天数算 ----
        _db.Wait();
        var refreshed = Success(await _db.Commands.RefreshAsync(Manager(), StoreCode, CancellationToken.None));
        Assert.Equal(3, refreshed.DueCount);
        var runRow = Data.Db.Queryable<StoreReorderRun>().Single(row => row.StoreCode == StoreCode);
        Assert.Equal(
            (StoreReorderRunStatuses.Succeeded, StoreReorderRunTriggers.Manual, 2, "Lily", Today),
            (runRow.Status, runRow.Trigger, runRow.AttemptCount, runRow.TriggeredByName, runRow.RunDate));
        // 订货周期 21 + 到货 7 + 安全 10 = 38 天：目标 57，缺 53，按 12 取整。
        Assert.Equal((38, 17, 60), (_db.Suggestion("P1")!.CoverDays, _db.Suggestion("P1")!.LeadSafetyDays, _db.Suggestion("P1")!.SuggestedQuantity));
        // 总部排除的 D1 不再出现，门槛降了也还是它们几个。
        Assert.Null(_db.Opportunity("D1"));
        Assert.NotNull(_db.Opportunity("X1"));

        // ---- 已下单：当场不再催；取消；到货入库后自动冲掉 ----
        async Task<ReorderPlacedOrderDto> PlaceAsync(decimal quantity) =>
            Success(await _db.Commands.PlaceOrderAsync(Manager(), new PlaceReorderRequest
            {
                StoreCode = StoreCode,
                SupplierCode = Supplier,
                Note = "电话下的单",
                Lines = [new PlaceReorderLine { ProductCode = "p1", Quantity = quantity }],
            }));
        var cancelled = await PlaceAsync(12m);
        Assert.Equal(12m, _db.Suggestion("P1")!.OnOrderQuantity);
        Assert.Equal("cancelled", Success(await _db.Commands.CancelPlacedOrderAsync(Manager(), cancelled.PlacedOrderGuid)).Status);
        Assert.Equal((0m, 60), (_db.Suggestion("P1")!.OnOrderQuantity, _db.Suggestion("P1")!.SuggestedQuantity));
        var placed = await PlaceAsync(60m);
        Assert.Equal(("open", "P1", 60m), (placed.Status, Assert.Single(placed.Lines).ProductCode, placed.TotalQuantity));
        var ordered = _db.Suggestion("P1")!;
        Assert.Equal((StoreReorderStatuses.Ordered, 0, 60m), (ordered.Status, ordered.SuggestedQuantity, ordered.OnOrderQuantity));
        Assert.Equal(Today, ordered.OnOrderDate);
        Assert.Equal(["P1"], await ItemsAsync(new() { Status = "ordered" }));
        Assert.Equal(
            ["cancelled", "open"],
            Success(await _db.Queries.GetPlacedOrdersAsync(Manager(), StoreCode, Supplier)).Select(order => order.Status).Order());

        // 第二天货到了，点了入库；第三天重算：这一单自动结成「已到货」，库存够了，不再列出来。
        _db.GoTo(Today.AddDays(1));
        var arrival = Data.AddInvoice(Today.AddDays(1), [("P1", 60m)]);
        Success(await Data.ReceiveAsync("invoice", arrival));
        _db.GoTo(Today.AddDays(2));
        await _db.RunAsync();

        Assert.Null(_db.Suggestion("P1"));
        var arrived = StoreReorderPlacedOrderStatuses.Arrived;
        var settled = Data.Db.Queryable<StoreReorderPlacedOrder>().Single(order => order.Status == arrived);
        Assert.Equal(placed.PlacedOrderGuid, settled.PlacedOrderGuid);
        Assert.NotNull(settled.ClosedAtUtc);
        var line = Data.Db.Queryable<StoreReorderPlacedOrderLine>().Single(row => row.PlacedOrderGuid == placed.PlacedOrderGuid);
        Assert.Equal((60m, false), (line.ArrivedQuantity, line.IsOpen));
        Assert.Equal(2, Data.Db.Queryable<StoreReorderRun>().Count(row => row.StoreCode == StoreCode));
    }

    [StoreInventorySqlServerFact]
    public async Task 建档清单_真库上也整张不算_夜里算的和点开看来源的一样()
    {
        // 建档清单：10 行，每行 1 个；头一行的商品编码大小写和商品档案不一样，照样认得出是同一个商品。
        var listed = Enumerable.Range(1, 10).Select(index => $"C{index}").ToList();
        // 同样 10 行，但有一行订了 2 个：不是建档清单。
        var mixed = Enumerable.Range(1, 10).Select(index => $"M{index}").ToList();
        // 仓库订单用同一个判法：10 行都订 1 个的整张不算；10 行里有一行订了 2 个的照常算。
        var sampled = Enumerable.Range(1, 10).Select(index => $"W{index}").ToList();
        var ordered = Enumerable.Range(1, 10).Select(index => $"V{index}").ToList();
        foreach (var code in listed.Concat(mixed).Concat(sampled).Concat(ordered))
        {
            Data.AddProduct(code, supplierCode: Supplier);
        }
        var old = new DateTime(2026, 6, 1);
        Data.AddInvoice(old, listed.Select((code, index) => ((string?)(index == 0 ? "c1" : code), 1m)));
        Data.AddInvoice(old, mixed.Select((code, index) => ((string?)code, index == 9 ? 2m : 1m)));
        Data.AddInvoice(old, [("C1", 12m)]);
        Data.AddInvoice(old, [("M1", 12m)]);
        Data.AddOrder(old, sampled.Select((code, index) => (index == 0 ? "w1" : code, 1m, (decimal?)null)));
        Data.AddOrder(old, ordered.Select((code, index) => (code, index == 9 ? 2m : 1m, (decimal?)null)));
        Data.AddOrder(old, [("W1", 12m, null)]);
        Data.AddOrder(old, [("V1", 12m, null)]);

        // 有订货记录的是 C1、M1–M10、W1、V1–V10；两张整张不算的单上其余的商品没有。
        Assert.Equal(new ProductOrderInnerRecalculation(22, 22, 0), await _db.Inners.RecalculateAsync(CancellationToken.None));
        var codes = new[] { "C1", "C2", "M1", "M10", "W1", "W2", "V1", "V10" };
        var effective = await _db.Inners.GetEffectiveAsync(codes);
        Assert.Equal([12, 1, 1, 2, 12, 1, 1, 2], codes.Select(code => effective[code]));
        Assert.Null(await _db.Inners.FindAsync("C2"));
        Assert.Null(await _db.Inners.FindAsync("W2"));

        // 点开看来源走的是只查一个商品的那条路：先找这个商品按 1 个出现过的单，再判断是不是建档清单。商品编码不分大小写。
        Assert.Equal(
            [new InnerQuantityCount(12, 1, ProductOrderInnerSources.SupplierInvoice)],
            await _db.Inners.LoadHistoryAsync("c1", CancellationToken.None));
        Assert.Equal(
            [
                new InnerQuantityCount(1, 1, ProductOrderInnerSources.SupplierInvoice),
                new InnerQuantityCount(12, 1, ProductOrderInnerSources.SupplierInvoice),
            ],
            await _db.Inners.LoadHistoryAsync("M1", CancellationToken.None));
        Assert.Equal(
            [new InnerQuantityCount(12, 1, ProductOrderInnerSources.WarehouseOrder)],
            await _db.Inners.LoadHistoryAsync("w1", CancellationToken.None));
        Assert.Equal(
            [
                new InnerQuantityCount(1, 1, ProductOrderInnerSources.WarehouseOrder),
                new InnerQuantityCount(12, 1, ProductOrderInnerSources.WarehouseOrder),
            ],
            await _db.Inners.LoadHistoryAsync("V1", CancellationToken.None));
    }

    [StoreInventorySqlServerFact]
    public async Task 定时任务_真库上跑一轮_先算最小订货量再逐店重算_同一天不重复_全量刷新在跑时让开()
    {
        await SeedStoreAsync();
        await using var provider = new ServiceCollection()
            .AddLogging()
            .AddSingleton<TimeProvider>(Data.Clock)
            .AddSingleton(Data.Context)
            .AddSingleton(Data.PosmContext)
            .AddSingleton(Options.Create(new ScheduledTaskOptions { Enabled = true }))
            .AddScoped<ScheduledTaskRuntimeControlService>()
            .AddScoped<ScheduledTaskLeaseService>()
            .AddScoped<StoreInventoryRefresher>()
            .AddScoped<IStoreSalesForecastService, StoreSalesForecastService>()
            .AddScoped<ProductOrderInnerService>()
            .AddScoped<IProductOrderInnerService>(services => services.GetRequiredService<ProductOrderInnerService>())
            .AddScoped<StoreReorderOpportunityFinder>()
            .AddScoped<StoreReorderCalculator>()
            .AddScoped<StoreReorderSchedule>()
            .BuildServiceProvider();
        var worker = new StoreReorderWorker(provider.GetRequiredService<IServiceScopeFactory>(), Data.Clock, NullLogger<StoreReorderWorker>.Instance);

        // 销量全量刷新在跑：整轮让开，不抢租约。
        Data.Db.Insertable(new ScheduledTaskLog
        {
            TaskType = TaskType.FullRefreshPreviousDay,
            Status = BlazorApp.Shared.Models.HBweb.TaskStatus.Running,
            StartedAt = Data.Clock.Now.UtcDateTime.AddHours(-1),
        }).ExecuteCommand();
        await worker.RunOnceAsync(CancellationToken.None);
        Assert.Equal(0, Data.Db.Queryable<StoreReorderRun>().Count());
        Assert.Equal(0, Data.Db.Queryable<ScheduledTaskLease>().Count());

        Data.Db.Updateable<ScheduledTaskLog>()
            .SetColumns(row => row.Status == BlazorApp.Shared.Models.HBweb.TaskStatus.Success)
            .Where(row => row.TaskType == TaskType.FullRefreshPreviousDay)
            .ExecuteCommand();
        await worker.RunOnceAsync(CancellationToken.None);
        await worker.RunOnceAsync(CancellationToken.None);

        Assert.Equal((12, 48), (_db.Suggestion("P1")!.MinOrderQuantity, _db.Suggestion("P1")!.SuggestedQuantity));
        Assert.NotNull(_db.Opportunity("X1"));
        var runs = Data.Db.Queryable<StoreReorderRun>().ToList().OrderBy(run => run.StoreCode, StringComparer.Ordinal).ToList();
        Assert.Equal(
            [("", StoreReorderRunStatuses.Succeeded, 1, Today), (StoreCode, StoreReorderRunStatuses.Succeeded, 1, Today)],
            runs.Select(run => (run.StoreCode, run.Status, run.AttemptCount, run.RunDate)));
        Assert.All(runs, run => Assert.Equal(StoreReorderRunTriggers.Scheduled, run.Trigger));
        Assert.NotEqual(ScheduledTaskLeaseStatus.Running, Data.Db.Queryable<ScheduledTaskLease>().Single().Status);
    }

    [StoreInventorySqlServerFact]
    public async Task 重算正在换清单的时候_页面读到的是完整的上一版_不等它也不读到半截()
    {
        await SeedStoreAsync();
        await _db.Inners.RecalculateAsync(CancellationToken.None);
        await _db.RunAsync();

        async Task<(string[] Items, int Total, int Due, int Opportunities, string[] Elsewhere)> ReadAsync()
        {
            var page = Success(await _db.Queries.GetItemsAsync(Manager(), new ReorderItemQuery { StoreCode = StoreCode, All = true }));
            var overview = Success(await _db.Queries.GetOverviewAsync(Manager(), StoreCode));
            var elsewhere = Success(await _db.Queries.GetOpportunitiesAsync(Manager(), StoreCode, Supplier, null));
            return (
                page.Items.Select(item => item.ProductCode).ToArray(), page.Total, overview.DueCount, overview.OpportunityCount,
                elsewhere.Items.Select(item => item.ProductCode).ToArray());
        }

        var before = await ReadAsync();
        Assert.Equal((3, 3, 3), (before.Items.Length, before.Total, before.Due));
        Assert.NotEmpty(before.Elsewhere);

        // 另一条连接好比一次正在进行的重算：事务里已经把这家店的两张清单删了，新的一版还没写完、没提交。
        var recalculating = Data.NewContext().Db;
        await recalculating.Ado.BeginTranAsync();
        try
        {
            await recalculating.Deleteable<StoreReorderSuggestion>().Where(row => row.StoreCode == StoreCode).ExecuteCommandAsync();
            await recalculating.Deleteable<StoreReorderOpportunity>().Where(row => row.StoreCode == StoreCode).ExecuteCommandAsync();

            // 页面这时候来读，拿到的是上一版完整的清单：
            // 带 NOLOCK 读会读到删了一半的（清单是空的、个数对不上）；按已提交读要等那把锁，一直等到超时。
            var during = await ReadAsync();
            Assert.Equal(before.Items, during.Items);
            Assert.Equal(before.Elsewhere, during.Elsewhere);
            Assert.Equal((before.Total, before.Due, before.Opportunities), (during.Total, during.Due, during.Opportunities));
        }
        finally
        {
            await recalculating.Ado.RollbackTranAsync();
        }

        // 读完之后这条连接不留在快照隔离级别上（留着的话后面的普通写入会报 3960）。
        Assert.Equal(2, Data.Db.Ado.GetInt("SELECT transaction_isolation_level FROM sys.dm_exec_sessions WHERE session_id = @@SPID"));
    }

    [StoreInventorySqlServerFact]
    public async Task 几个人同时重新计算和标已下单_一个一个来_不写出两版_不丢已订未到()
    {
        await SeedStoreAsync();
        await _db.Inners.RecalculateAsync(CancellationToken.None);

        // 四个人在同一个进程里同时点「重新计算」：只算一遍，另外三个被告知正在算（或刚算过），不各读一遍全公司销量。
        var refreshes = await AtOnceAsync(Enumerable.Repeat<Func<StoreReorderCommandService, Task<string?>>>(
            async commands => (await commands.RefreshAsync(Manager(), StoreCode, CancellationToken.None)).ErrorCode, 4).ToArray());
        Assert.Single(refreshes, code => code == null);
        Assert.All(
            refreshes.Where(code => code != null),
            code => Assert.Contains(code, new[] { StoreInventoryErrorCodes.Busy, StoreReorderErrorCodes.JustRefreshed }));
        Assert.Equal(3, Data.Db.Queryable<StoreReorderSuggestion>().Count());
        Assert.Equal(2, Data.Db.Queryable<StoreReorderOpportunity>().Count());
        Assert.Equal(
            (StoreReorderRunStatuses.Succeeded, 1),
            Data.Db.Queryable<StoreReorderRun>().Where(row => row.StoreCode == StoreCode).ToList().Select(row => (row.Status, row.AttemptCount)).Single());

        // 四个实例各算各的（各有各的闸，好比多实例，或者任务和人撞在一起）：数据库里的分店锁让它们一个一个写，不写出两版。
        _db.Wait();
        var elsewhere = await AtOnceAsync(Enumerable.Repeat<Func<StoreReorderCommandService, Task<string?>>>(
            async commands => (await commands.RefreshAsync(Manager(), StoreCode, CancellationToken.None)).ErrorCode, 4).ToArray(),
            sharedGate: false);
        Assert.All(elsewhere, code => Assert.Contains(code, new[] { null, StoreReorderErrorCodes.JustRefreshed }));
        Assert.Contains(null, elsewhere);
        Assert.Equal(3, Data.Db.Queryable<StoreReorderSuggestion>().Count());
        Assert.Equal(2, Data.Db.Queryable<StoreReorderOpportunity>().Count());

        // 一个人标「已下单」，同时两个实例在重算：不管谁先谁后，这 48 件都算进了已订未到。
        _db.Wait();
        var mixed = await AtOnceAsync<string?>(
        [
            async commands => (await commands.PlaceOrderAsync(Manager(), new PlaceReorderRequest
            {
                StoreCode = StoreCode,
                SupplierCode = Supplier,
                Lines = [new PlaceReorderLine { ProductCode = "P1", Quantity = 48m }],
            })).ErrorCode,
            async commands => (await commands.RefreshAsync(Manager(), StoreCode, CancellationToken.None)).ErrorCode,
            async commands => (await commands.RefreshAsync(Manager(), StoreCode, CancellationToken.None)).ErrorCode,
        ],
            sharedGate: false);
        Assert.Null(mixed[0]);
        Assert.Contains(null, mixed.Skip(1));
        var row = _db.Suggestion("P1")!;
        Assert.Equal((StoreReorderStatuses.Ordered, 0, 48m), (row.Status, row.SuggestedQuantity, row.OnOrderQuantity));
        Assert.Equal(1, Data.Db.Queryable<StoreReorderPlacedOrder>().Count());
    }

    [StoreInventorySqlServerFact]
    public async Task 分店提交仓库订单后当场刷新_另开事务拿分店锁_整店重算正在写时等它写完()
    {
        await SeedStoreAsync();
        await _db.Inners.RecalculateAsync(CancellationToken.None);
        await _db.RunAsync();
        var before = _db.Suggestion("SET")!;
        Assert.Equal((StoreReorderStatuses.Due, 24, 6m), (_db.Suggestion("W1")!.Status, _db.Suggestion("W1")!.SuggestedQuantity, _db.Suggestion("W1")!.OnOrderQuantity));
        Assert.Equal((StoreReorderStatuses.Due, 38, 0m), (before.Status, before.SuggestedQuantity, before.OnOrderQuantity));

        // 分店提交了一张仓库订单：W1 24 个（行上的编码是小写）、套装 12 套。
        // 和生产里一个顺序：在一条连接的事务里把购物车翻成已提交，事务提交之后在同一条连接上刷新。
        var order = Data.AddOrder(Today, [("w1", 24m, null), ("SET", 12m, null)], flowStatus: 0);
        var submitting = Data.NewContext().Db;
        await submitting.Ado.BeginTranAsync();
        await submitting.Updateable<WareHouseOrder>().SetColumns(item => item.FlowStatus == 1).Where(item => item.OrderGUID == order).ExecuteCommandAsync();
        await submitting.Ado.CommitTranAsync();
        // 这时另一条连接正拿着这家店的订货锁（整店重算正在换清单）。
        var holder = Data.NewContext().Db;
        await holder.Ado.BeginTranAsync();
        Assert.True(await StoreReorderLock.TryAcquireAsync(holder, StoreCode));
        var listener = new StoreReorderOrderSubmittedListener(submitting, Data.Clock, NullLogger.Instance);
        var refresh = Task.Run(() => listener.OrderSubmittedAsync(StoreCode, order));
        await Task.Delay(500);
        // 等着它写完，不抢着写，也不放弃。
        Assert.False(refresh.IsCompleted);
        Assert.Equal(6m, _db.Suggestion("W1")!.OnOrderQuantity);
        await holder.Ado.CommitTranAsync();
        await refresh;
        Assert.False(submitting.Ado.IsAnyTran());

        // W1：缺 26，路上 6 + 24 = 30，订够了；最早的那张单是前天下的。
        var w1 = _db.Suggestion("W1")!;
        Assert.Equal((StoreReorderStatuses.Ordered, 0, 30m), (w1.Status, w1.SuggestedQuantity, w1.OnOrderQuantity));
        Assert.Equal(Today.AddDays(-2), w1.OnOrderDate);
        // 套装：缺 38、路上 12，还差 26。库存是现读的，和整店重算读出来的一样：整套 4、三个子项里一个没货。
        var set = _db.Suggestion("SET")!;
        Assert.Equal((StoreReorderStatuses.Due, 26, 12m), (set.Status, set.SuggestedQuantity, set.OnOrderQuantity));
        Assert.Equal(
            (before.StockQuantity, before.StockSource, before.StockConfidence, before.ChildCount, before.OutOfStockChildCount, before.DaysOfCover),
            (set.StockQuantity, set.StockSource, set.StockConfidence, set.ChildCount, set.OutOfStockChildCount, set.DaysOfCover));
        Assert.Equal((4m, 3, 1), (set.StockQuantity, set.ChildCount, set.OutOfStockChildCount));
        // 不在这张单上的原样。
        Assert.Equal((StoreReorderStatuses.Due, 48, 0m), (_db.Suggestion("P1")!.Status, _db.Suggestion("P1")!.SuggestedQuantity, _db.Suggestion("P1")!.OnOrderQuantity));
        Assert.Equal(3, Data.Db.Queryable<StoreReorderSuggestion>().Count());
    }

    [StoreInventorySqlServerFact]
    public async Task 分店提交仓库订单后当场刷新_等不到锁或超过时限就收手_不留事务_之后照常能刷()
    {
        await SeedStoreAsync();
        await _db.Inners.RecalculateAsync(CancellationToken.None);
        await _db.RunAsync();
        // 分店刚提交了一张仓库订单：W1 24 个。
        var order = Data.AddOrder(Today, [("W1", 24m, null)], flowStatus: 1);
        var submitting = Data.NewContext().Db;
        var log = new ReorderTestLogger();
        (int Status, int Suggested, decimal OnOrder) W1()
        {
            var row = _db.Suggestion("W1")!;
            return (row.Status, row.SuggestedQuantity, row.OnOrderQuantity);
        }

        // 整店重算一直拿着这家店的订货锁：等了一会儿没等到，不刷了。
        var holder = Data.NewContext().Db;
        await holder.Ado.BeginTranAsync();
        Assert.True(await StoreReorderLock.TryAcquireAsync(holder, StoreCode));
        await new StoreReorderOrderSubmittedListener(submitting, Data.Clock, log, lockWaitMs: 200).OrderSubmittedAsync(StoreCode, order);
        await holder.Ado.RollbackTranAsync();

        Assert.False(submitting.Ado.IsAnyTran());
        Assert.Null(submitting.Ado.CancellationToken);
        var gaveUp = Assert.Single(log.Entries);
        Assert.Equal((LogLevel.Warning, null), (gaveUp.Level, gaveUp.Exception));
        Assert.Equal((StoreReorderStatuses.Due, 24, 6m), W1());

        // 这一行正被别的事务改着、一直不提交：刷新卡在这一行上，到了时限就收手，
        // 提交订单的响应不跟着一直等下去（不设时限的话要等到命令超时）。
        var blocker = Data.NewContext().Db;
        await blocker.Ado.BeginTranAsync();
        await blocker.Updateable<StoreReorderSuggestion>()
            .SetColumns(row => row.SuggestedQuantity == 99)
            .Where(row => row.StoreCode == StoreCode && row.ProductCode == "W1")
            .ExecuteCommandAsync();
        var waited = Stopwatch.StartNew();
        await new StoreReorderOrderSubmittedListener(submitting, Data.Clock, log, TimeSpan.FromSeconds(1)).OrderSubmittedAsync(StoreCode, order);
        waited.Stop();
        await blocker.Ado.RollbackTranAsync();

        Assert.InRange(waited.Elapsed, TimeSpan.FromMilliseconds(900), TimeSpan.FromSeconds(10));
        Assert.False(submitting.Ado.IsAnyTran());
        Assert.Null(submitting.Ado.CancellationToken);
        Assert.Equal(2, log.Entries.Count);
        Assert.Equal(LogLevel.Warning, log.Entries[1].Level);
        Assert.NotNull(log.Entries[1].Exception);
        Assert.Equal((StoreReorderStatuses.Due, 24, 6m), W1());

        // 这条连接没被弄坏：没人挡着了，再来一次照常刷新。缺 26，路上 6 + 24 = 30，订够了。
        await new StoreReorderOrderSubmittedListener(submitting, Data.Clock, log).OrderSubmittedAsync(StoreCode, order);

        // 没有新的警告；这次刷上了，多的一条是「已刷新」（前两次没刷上，都没有这一条）：改了 W1 一行。
        Assert.Equal(2, log.Warnings.Count);
        Assert.Equal(3, log.Entries.Count);
        Assert.Equal(LogLevel.Information, log.Entries[2].Level);
        Assert.Contains("Changed=1, ElapsedMs=", log.Entries[2].Message, StringComparison.Ordinal);
        Assert.Equal((StoreReorderStatuses.Ordered, 0, 30m), W1());
    }

    /// <summary>几个人同时点：各用各的连接，一起出发。</summary>
    /// <param name="sharedGate">true = 同一个进程里的几个请求（共用一把手工重算的闸）；false = 各在各的实例上。</param>
    private Task<T[]> AtOnceAsync<T>(Func<StoreReorderCommandService, Task<T>>[] actions, bool sharedGate = true)
    {
        var start = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var tasks = actions.Select(action => Task.Run(async () =>
        {
            var commands = NewCommands(sharedGate ? _db.RefreshGate : new StoreReorderRefreshGate());
            await start.Task;
            return await action(commands);
        })).ToArray();
        start.SetResult();
        return Task.WhenAll(tasks);
    }

    /// <summary>另开一条连接的一整套服务，好比另一个人的请求。</summary>
    private StoreReorderCommandService NewCommands(StoreReorderRefreshGate gate)
    {
        var context = Data.NewContext();
        var inners = new ProductOrderInnerService(context, Data.Clock);
        var calculator = new StoreReorderCalculator(
            context, new StoreSalesForecastService(context), inners, new StoreReorderOpportunityFinder(context, inners),
            Data.Clock, NullLogger<StoreReorderCalculator>.Instance);
        var refresher = new StoreInventoryRefresher(context, Data.PosmContext, Data.Clock, NullLogger<StoreInventoryRefresher>.Instance);
        return new StoreReorderCommandService(
            context, new StoreReorderQueryService(context, inners, Data.Clock), calculator, inners, refresher, gate, Data.Clock);
    }
}

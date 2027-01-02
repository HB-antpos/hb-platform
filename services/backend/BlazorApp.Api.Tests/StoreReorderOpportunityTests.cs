using BlazorApp.Api.Features.StoreInventory;
using BlazorApp.Api.Features.StoreInventory.Reorder;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using Xunit;
using static BlazorApp.Api.Tests.StoreInventoryTestDatabase;
using static BlazorApp.Api.Tests.StoreReorderTestDatabase;

namespace BlazorApp.Api.Tests;

/// <summary>别店好卖、本店没有（方案 3.9、第 10 节第 13 条）：谁算好卖、谁算本店没有、哪些不该推、首批订多少。</summary>
public sealed class StoreReorderOpportunityTests : IDisposable
{
    private const int Recommended = StoreReorderOpportunityStatuses.Recommended;

    private readonly StoreReorderTestDatabase _db = new();

    private StoreInventoryTestDatabase Data => _db.Data;

    public void Dispose() => _db.Dispose();

    /// <summary>本店近一年从这个澳洲供应商进过货（别的商品）：它的商品才会推荐给本店。</summary>
    private void AddSupplierHistory(string supplierCode = Supplier) =>
        Data.AddInvoice(Today.AddDays(-200), [("OLD", 5m)], supplierCode: supplierCode);

    /// <summary>别的几家店近 28 天各卖了这个商品 perStore 件。</summary>
    private void SoldElsewhere(string productCode, int perStore = 42, int stores = 8, DateTime? today = null)
    {
        foreach (var code in _db.AddStores(stores))
        {
            _db.AddRecentSales(productCode, perStore, code, today);
        }
    }

    private void SetCreatedAt(string productCode, DateTime createdAt) =>
        Data.Db.Updateable<Product>().SetColumns(product => product.CreatedAt == createdAt).Where(product => product.ProductCode == productCode).ExecuteCommand();

    private async Task<List<string>> RecommendedAsync()
    {
        await _db.RunAsync();
        return Data.Db.Queryable<StoreReorderOpportunity>()
            .Where(row => row.StoreCode == StoreCode)
            .ToList()
            .Select(row => row.ProductCode)
            .Order(StringComparer.Ordinal)
            .ToList();
    }

    private static ReorderOpportunityRequest Request(string productCode, int? quantity = null, string? reason = null) =>
        new() { StoreCode = StoreCode, ProductCode = productCode, Quantity = quantity, Reason = reason };

    // ---- 首批建议量 ----

    [Fact]
    public async Task 别店好卖_店均日销1点5规模系数1点2覆盖28天最小订货量12_首批60()
    {
        Data.Enable();
        Data.AddProduct("X1", supplierCode: Supplier);
        _db.SetInner("X1", 12);
        _db.AddStorePrice("X1", purchasePrice: 2m, retailPrice: 5m);
        AddSupplierHistory();
        // 8 家别的店每天卖 1.5 件；它们近 28 天各卖 100 件，本店卖 120 件。
        _db.AddSellingStores("X1");

        var result = await _db.RunAsync();

        Assert.Equal((0, 1), (result.SuggestionCount, result.OpportunityCount));
        var row = _db.Opportunity("X1")!;
        // 1.5 × 1.2 × 28 = 50.4，按 12 向上取整。
        Assert.Equal(
            (8, 42m, 1.5m, 1.2m, 28, 12, 60, Supplier, Recommended, 1, false),
            (row.SellingStoreCount, row.AverageStoreSales28Days, row.AverageStoreDailySales, row.StoreScaleFactor, row.CoverDays,
                row.MinOrderQuantity, row.FirstOrderQuantity, row.SupplierCode, row.Status, row.Rank, row.IsNewProduct));
        Assert.Null(row.LastYearForwardRatio);

        var list = Success(await _db.Queries.GetOpportunitiesAsync(Manager(), StoreCode, Supplier, null));
        var item = Assert.Single(list.Items);
        Assert.Equal(("X1", "recommended", 60, 1), (item.ProductCode, item.Status, item.FirstOrderQuantity, list.Total));
        Assert.Equal(2m, item.PurchasePrice);
        Assert.Equal(120m, item.FirstOrderAmount);
        Assert.Equal(5m, item.RetailPrice);
        var overview = Success(await _db.Queries.GetOverviewAsync(Manager(), StoreCode));
        Assert.Equal((1, 1), (overview.OpportunityCount, Assert.Single(overview.Suppliers).OpportunityCount));

        // 店员在班看得到清单，看不到进货价和金额。
        var staff = Assert.Single(Success(await _db.Queries.GetOpportunitiesAsync(Staff(), StoreCode, Supplier, null)).Items);
        Assert.Equal(60, staff.FirstOrderQuantity);
        Assert.Null(staff.PurchasePrice);
        Assert.Null(staff.FirstOrderAmount);
    }

    [Fact]
    public async Task 别店好卖_直接查某家店某几个商品_不用等每天那一次重算()
    {
        // 这家店没启用库存也能查：只看销量、单据和档案。
        Data.AddProduct("X1", supplierCode: Supplier);
        _db.SetInner("X1", 12);
        AddSupplierHistory();
        _db.AddSellingStores("X1");

        var found = Assert.Single(await _db.Finder.FindAsync(StoreCode, null, Today));

        Assert.Equal(("X1", StoreCode, Supplier, 8, 1.5m, 1.2m, 12, 60), (found.ProductCode, found.StoreCode, found.SupplierCode, found.SellingStoreCount, found.AverageStoreDailySales, found.StoreScaleFactor, found.MinOrderQuantity, found.FirstOrderQuantity));
        // 只问几个商品时全公司的销量只读这几个的，结果和整店查出来的那一条一模一样。
        Assert.Equal(found, Assert.Single(await _db.Finder.FindAsync(StoreCode, ["X1", "NO-SUCH"], Today)));
        Assert.Empty(await _db.Finder.FindAsync(StoreCode, [], Today));
        Assert.Empty(await _db.Finder.FindAsync(StoreCode, ["NO-SUCH"], Today));
        // 另一家店没从这个供应商进过货，不推荐给它。
        Assert.Empty(await _db.Finder.FindAsync(OtherStoreCode, ["X1"], Today));
        Assert.Equal(0, Data.Db.Queryable<StoreReorderOpportunity>().Count());
    }

    [Fact]
    public async Task 重算读数的时候店里点了不要或者总部排除了_不会被这一版写回清单()
    {
        Data.Enable();
        foreach (var code in new[] { "X1", "X2", "X3" })
        {
            Data.AddProduct(code, supplierCode: Supplier);
            _db.AddSellingStores(code);
        }
        AddSupplierHistory();
        Assert.Equal(["X1", "X2", "X3"], await RecommendedAsync());

        // 重算读完数（三个都在清单上）之后、写入之前：店员对 X1 点了「不要」，总部排除了 X2。
        await _db.RunWithAsync(async () =>
        {
            Success(await _db.Commands.DismissOpportunityAsync(Staff(), Request("X1")));
            Success(await _db.Commands.AddExclusionAsync(HeadOffice, new AddReorderExclusionRequest { ProductCode = "X2" }));
        });

        Assert.Equal(["X3"], Data.Db.Queryable<StoreReorderOpportunity>().ToList().Select(row => row.ProductCode));

        // 这期间本店刚进了 X3 的货（有了库存数据）：它不再是「本店没有」。
        await _db.RunWithAsync(() =>
        {
            _db.SetStock("X3", 6m);
            return Task.CompletedTask;
        });
        Assert.Equal(0, Data.Db.Queryable<StoreReorderOpportunity>().Count());
    }

    [Fact]
    public async Task 撤销排除_同一个商品万一有两条生效的_一起撤()
    {
        Data.AddProduct("X1", supplierCode: Supplier);
        // 总部排除不拿分店锁：两个人同时排除同一个商品，会各留一条生效的。
        foreach (var guid in new[] { "d1", "d2" })
        {
            Data.Db.Insertable(new StoreReorderDismissal
            {
                DismissalGuid = guid,
                StoreCode = string.Empty,
                ProductCode = "X1",
                IsActive = true,
                CreatedByName = "Amy",
                CreatedAtUtc = Data.Clock.GetUtcNow().UtcDateTime,
            }).ExecuteCommand();
        }

        Assert.True(Success(await _db.Commands.RevokeExclusionAsync(HeadOffice, "d1")));

        // 只撤点到的那一条的话，另一条还在悄悄生效，这个商品照样不推荐。
        Assert.All(Data.Db.Queryable<StoreReorderDismissal>().ToList(), row => Assert.Equal((false, "Amy"), (row.IsActive, row.RevokedByName)));
    }

    [Fact]
    public async Task 别店好卖_一批分店乘一批商品一次查完_和逐家店查的一样_每条带着是哪家店()
    {
        // 配货矩阵的用法：一页商品、所有分店。X1 是澳洲供应商的货，只有从它进过货的本店会被推荐；X2 是仓库商品，两家店都推荐。
        Data.AddProduct("X1", supplierCode: Supplier);
        Data.AddProduct("X2");
        _db.AddWarehouseProduct("X2");
        AddSupplierHistory();
        _db.AddSellingStores("X1");
        _db.AddSellingStores("X2");
        // 只问几个商品时全公司销量按这几个编码去查：大小写由数据库的排序规则管（真库不分大小写，那边的测试用小写查过）。
        string[] asked = ["X1", "X2", "NO-SUCH"];

        var found = await _db.Finder.FindManyAsync([StoreCode, OtherStoreCode, StoreCode], asked, Today);

        // 重复传的店只算一次；先按传进来的分店顺序，一家店里面和单店查的顺序一样。
        Assert.Equal([StoreCode, StoreCode, OtherStoreCode], found.Select(item => item.StoreCode));
        Assert.Equal(
            [(StoreCode, "X1"), (StoreCode, "X2"), (OtherStoreCode, "X2")],
            found.Select(item => (item.StoreCode, item.ProductCode)).Order().ToList());
        Assert.Equal(
            (await _db.Finder.FindAsync(StoreCode, asked, Today)).Concat(await _db.Finder.FindAsync(OtherStoreCode, asked, Today)).ToList(),
            found);
        // 只问几个商品和整店查出来的是同一批数。
        Assert.Equal(
            (await _db.Finder.FindAsync(OtherStoreCode, null, Today)).Where(item => item.ProductCode == "X2").ToList(),
            found.Where(item => item.StoreCode == OtherStoreCode).ToList());
        Assert.Empty(await _db.Finder.FindManyAsync([StoreCode, OtherStoreCode], [], Today));
        Assert.Empty(await _db.Finder.FindManyAsync([], asked, Today));
        // 只是查，不落库。
        Assert.Equal(0, Data.Db.Queryable<StoreReorderOpportunity>().Count());
    }

    [Fact]
    public async Task 别店好卖_套装按套算()
    {
        Data.Enable();
        Data.AddProduct("SET", productType: 1, supplierCode: Supplier);
        Data.AddSetChildren("SET", 1, "c1", "c2", "c3");
        AddSupplierHistory();
        // 每家店近 28 天卖了 126 件（各子项合计）= 42 套。
        SoldElsewhere("SET", 126);

        await _db.RunAsync();

        var row = _db.Opportunity("SET")!;
        Assert.Equal((42m, 1.5m), (row.AverageStoreSales28Days, row.AverageStoreDailySales));
        // 本店近 28 天没有销量：规模系数压到下限 0.5 → 1.5 × 0.5 × 28 = 21 套。
        Assert.Equal((0.5m, 21), (row.StoreScaleFactor, row.FirstOrderQuantity));
    }

    // ---- 谁算好卖 ----

    [Fact]
    public async Task 别店好卖_至少8家店在卖_店均14件以上_总部可改门槛()
    {
        Data.Enable();
        foreach (var code in new[] { "SEVEN", "LOW", "OK" })
        {
            Data.AddProduct(code, supplierCode: Supplier);
        }
        AddSupplierHistory();
        // 只有 7 家店在卖；8 家店在卖但店均只有 13 件；8 家店、店均正好 14 件。
        SoldElsewhere("SEVEN", stores: 7);
        SoldElsewhere("LOW", perStore: 13);
        SoldElsewhere("OK", perStore: 14);
        // 7 家在营业的店在卖，第 8 家是已经停业的店：停业的店不算。
        Data.AddProduct("CLOSED", supplierCode: Supplier);
        SoldElsewhere("CLOSED", stores: 7);
        Data.AddStore("2999", "Closed");
        Data.Db.Updateable<Store>().SetColumns(store => store.IsActive == false).Where(store => store.StoreCode == "2999").ExecuteCommand();
        _db.AddRecentSales("CLOSED", 500, "2999");

        Assert.Equal(["OK"], await RecommendedAsync());
        Assert.Equal(new ReorderThresholdsDto(8, 14m, 90), await _db.Queries.GetThresholdsAsync());

        // 只有总部能改门槛。
        var denied = await _db.Commands.SaveThresholdsAsync(Manager(), new SaveReorderThresholdsRequest { MinStores = 7, MinAverageSales = 13m, DismissDays = 30 });
        Assert.Equal((403, StoreInventoryErrorCodes.NotAllowed), (denied.StatusCode, denied.ErrorCode));
        var saved = Success(await _db.Commands.SaveThresholdsAsync(HeadOffice, new SaveReorderThresholdsRequest { MinStores = 7, MinAverageSales = 13m, DismissDays = 30 }));
        Assert.Equal(new ReorderThresholdsDto(7, 13m, 30), saved);
        // 改了要等下次重算。
        Assert.Equal(["CLOSED", "LOW", "OK", "SEVEN"], await RecommendedAsync());
        // 同一个供应商里按店均销量从高到低。
        var list = Success(await _db.Queries.GetOpportunitiesAsync(Manager(), StoreCode, Supplier, null));
        Assert.Equal(["CLOSED", "SEVEN", "OK", "LOW"], list.Items.Select(item => item.ProductCode));
        Assert.Equal(400, (await _db.Commands.SaveThresholdsAsync(HeadOffice, new SaveReorderThresholdsRequest { MinStores = 0, MinAverageSales = 13m, DismissDays = 30 })).StatusCode);
    }

    // ---- 谁算本店没有 ----

    [Fact]
    public async Task 本店没有_有库存数据_近半年卖过或进过_有已订未到的都不算()
    {
        Data.Enable();
        foreach (var code in new[] { "HASSTOCK", "SOLD", "BOUGHT", "LONGAGO" })
        {
            Data.AddProduct(code, supplierCode: Supplier);
            SoldElsewhere(code);
        }
        Data.AddProduct("ONORDER");
        _db.AddWarehouseProduct("ONORDER");
        SoldElsewhere("ONORDER");
        AddSupplierHistory();
        // 有库存数据（哪怕是 0）。
        _db.SetStock("HASSTOCK", 0m);
        // 三个月前本店卖过一件。
        Data.AddDailySales("SOLD", Today.AddDays(-90), 1);
        // 两个月前进过货（进货单录了，入没入库都算）。
        Data.AddInvoice(Today.AddDays(-60), [("BOUGHT", 6m)]);
        // 仓库订单已经提交，货还没到。
        Data.AddOrder(Today, [("ONORDER", 12m, null)], flowStatus: 1);
        // 七个多月前卖过、进过：过了半年，算本店没有。
        Data.AddDailySales("LONGAGO", Today.AddDays(-220), 3);
        Data.AddInvoice(Today.AddDays(-220), [("LONGAGO", 6m)]);

        Assert.Equal(["LONGAGO"], await RecommendedAsync());
        // 只问这几个商品时（配货矩阵的用法），「本店有没有」只按这几个商品查，结论一样。
        string[] asked = ["HASSTOCK", "SOLD", "BOUGHT", "ONORDER", "LONGAGO"];
        Assert.Equal(["LONGAGO"], (await _db.Finder.FindAsync(StoreCode, asked, Today)).Select(item => item.ProductCode));
        Assert.Equal(["LONGAGO"], (await _db.Finder.FindManyAsync([StoreCode], asked, Today)).Select(item => item.ProductCode));
        Assert.All(asked.Except(["LONGAGO"]), code => Assert.Empty(_db.Finder.FindAsync(StoreCode, [code], Today).GetAwaiter().GetResult()));
    }

    [Fact]
    public async Task 本店入库后第二天消失_本店卖出后也消失()
    {
        Data.Enable();
        Data.AddProduct("X1", supplierCode: Supplier);
        Data.AddProduct("Y1", supplierCode: Supplier);
        AddSupplierHistory();
        foreach (var code in _db.AddStores(8))
        {
            _db.AddSales("X1", Today.AddDays(-28), Today.AddDays(5), OneAndAHalf, code);
            _db.AddSales("Y1", Today.AddDays(-28), Today.AddDays(5), OneAndAHalf, code);
        }
        Assert.Equal(["X1", "Y1"], await RecommendedAsync());

        // 今天：X1 到货入库，Y1 卖出去一件（别的店调来的货）。
        var invoice = Data.AddInvoice(Today, [("X1", 60m)]);
        Success(await Data.ReceiveAsync("invoice", invoice));
        Data.AddDailySales("Y1", Today, 1);

        _db.GoTo(Today.AddDays(1));
        Assert.Empty(await RecommendedAsync());
        Assert.NotNull(Data.Stock("X1"));
    }

    [Fact]
    public async Task 标了已下单的_当场从别店好卖里拿掉_等货期间不再列()
    {
        Data.Enable();
        Data.AddProduct("X1", supplierCode: Supplier);
        AddSupplierHistory();
        foreach (var code in _db.AddStores(8))
        {
            _db.AddSales("X1", Today.AddDays(-28), Today.AddDays(40), OneAndAHalf, code);
        }
        Assert.Equal(["X1"], await RecommendedAsync());

        Success(await _db.Commands.PlaceOrderAsync(Manager(), new PlaceReorderRequest
        {
            StoreCode = StoreCode,
            SupplierCode = Supplier,
            Lines = [new PlaceReorderLine { ProductCode = "X1", Quantity = 24m }],
        }));

        Assert.Null(_db.Opportunity("X1"));
        _db.GoTo(Today.AddDays(1));
        Assert.Empty(await RecommendedAsync());
        // 别的功能直接来查也一样：第 30 天还挡着，第 31 天就不挡了，不用等每日重算把这一单标成「已失效」。
        Assert.Empty(await _db.Finder.FindAsync(StoreCode, ["X1"], Today.AddDays(30)));
        Assert.Single(await _db.Finder.FindAsync(StoreCode, ["X1"], Today.AddDays(31)));
        // 30 天没到货、订货记录失效的那一天，重算出来就重新出现（不多等一天）。
        _db.GoTo(Today.AddDays(31));
        Assert.Equal(["X1"], await RecommendedAsync());
        var expired = StoreReorderPlacedOrderStatuses.Expired;
        Assert.Equal(1, Data.Db.Queryable<StoreReorderPlacedOrder>().Count(order => order.Status == expired));
    }

    // ---- 不该推荐的 ----

    [Fact]
    public async Task 不该推荐的不出现_主档停用_仓库下架_本店下架_过了节的节日商品_不是本店进货的供应商()
    {
        Data.Enable();
        AddSupplierHistory();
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
        // 圣诞商品，今天是 1 月 1 日，过了节；复活节商品还没到节期。
        Data.AddProduct("XMAS", supplierCode: Supplier);
        _db.AddHoliday("XMAS", HolidayType.Christmas);
        Data.AddProduct("EASTER", supplierCode: Supplier);
        _db.AddHoliday("EASTER", HolidayType.Easter);
        // 本店没从这个澳洲供应商进过货；没填供应商；无码商品。
        Data.AddProduct("FOREIGN", supplierCode: "555");
        Data.AddProduct("NOSUP", supplierCode: null);
        Data.AddProduct("OPEN", itemNumber: "Open Item", supplierCode: Supplier);
        // 照常推荐的：仓库在供货的商品（不要求本店进过）、清单上只标了「自定义」的、本店价表里在用的。
        Data.AddProduct("WOK");
        _db.AddWarehouseProduct("WOK", minOrderQuantity: 6);
        Data.AddProduct("CUSTOM", supplierCode: Supplier);
        _db.AddHoliday("CUSTOM", HolidayType.Custom);
        Data.AddProduct("PRICED", supplierCode: Supplier);
        _db.AddStorePrice("PRICED", 2m);
        foreach (var code in new[] { "OFF", "WDOWN", "WGONE", "DELISTED", "XMAS", "EASTER", "FOREIGN", "NOSUP", "OPEN", "WOK", "CUSTOM", "PRICED" })
        {
            SoldElsewhere(code);
        }
        // 主档里没有的编码卖得再好也不推荐。
        SoldElsewhere("GHOST");

        Assert.Equal(["CUSTOM", "PRICED", "WOK"], await RecommendedAsync());
        Assert.Equal((Warehouse, 6), (_db.Opportunity("WOK")!.SupplierCode, _db.Opportunity("WOK")!.MinOrderQuantity));

        // 到了 3 月 15 日，复活节商品正当季，可以推荐了：清单上写着正当季的，去年同期没卖过也不当成季节货。
        var easter = new DateTime(2027, 3, 15);
        SoldElsewhere("EASTER", today: easter);
        SoldElsewhere("XMAS", today: easter);
        var lastYear = new ForecastWindows(easter);
        _db.AddSales("WOK", lastYear.LastYearForwardFrom, lastYear.LastYearForwardThrough, _ => 1, "2001");
        var inSeason = Assert.Single(await _db.Finder.FindAsync(StoreCode, ["EASTER", "XMAS"], easter));
        Assert.Equal(("EASTER", 0m), (inSeason.ProductCode, inSeason.LastYearForwardRatio!.Value));
    }

    [Fact]
    public async Task 季节货_建档满一年_去年同期往后28天全公司销量不到近28天三成_不推荐_新品照常推()
    {
        Data.Enable();
        AddSupplierHistory();
        var windows = new ForecastWindows(Today);
        foreach (var code in new[] { "SEASONAL", "STEADY", "NEW", "LISTED" })
        {
            Data.AddProduct(code, supplierCode: Supplier);
            SetCreatedAt(code, new DateTime(2025, 6, 1));
            // 近 28 天：8 家店各卖 42 件，全公司 336 件。
            SoldElsewhere(code);
        }
        // 去年同期往后 28 天（全公司）：SEASONAL 只卖了 28 件（不到一成）；STEADY 卖了 336 件；NEW、LISTED 没卖。
        _db.AddSales("SEASONAL", windows.LastYearForwardFrom, windows.LastYearForwardThrough, _ => 1, "2001");
        _db.AddSales("STEADY", windows.LastYearForwardFrom, windows.LastYearForwardThrough, _ => 12, "2001");
        // NEW 建档不满一年：看不出季节，标「新品」照常推。
        SetCreatedAt("NEW", new DateTime(2026, 6, 1));
        // LISTED 在节日清单上只标了「自定义」：没有固定节期，当没标，照样按去年同期的销量判断 → 季节货。
        _db.AddHoliday("LISTED", HolidayType.Custom);

        Assert.Equal(["NEW", "STEADY"], await RecommendedAsync());

        var steady = _db.Opportunity("STEADY")!;
        Assert.False(steady.IsNewProduct);
        Assert.Equal(1m, steady.LastYearForwardRatio);
        var fresh = _db.Opportunity("NEW")!;
        Assert.True(fresh.IsNewProduct);
        Assert.Equal(0m, fresh.LastYearForwardRatio);
    }

    [Fact]
    public async Task 季节货_去年那段大半没有销量统计_不判断()
    {
        Data.Enable();
        AddSupplierHistory();
        var windows = new ForecastWindows(Today);
        Data.AddProduct("X1", supplierCode: Supplier);
        SetCreatedAt("X1", new DateTime(2025, 6, 1));
        SoldElsewhere("X1");
        // 去年同期往后 28 天里全公司只有 13 天有销量统计（统计缺口）：不能据此说它去年不卖。
        Data.AddProduct("OTHER", supplierCode: "300");
        _db.AddSales("OTHER", windows.LastYearForwardFrom, windows.LastYearForwardFrom.AddDays(12), _ => 5, "2001");

        Assert.Equal(["X1"], await RecommendedAsync());
        Assert.Null(_db.Opportunity("X1")!.LastYearForwardRatio);
    }

    // ---- 不要 / 排除 ----

    [Fact]
    public async Task 点不要_90天内不出现_到期后重新出现_再点是续期()
    {
        Data.Enable();
        Data.AddProduct("X1", supplierCode: Supplier);
        _db.SetInner("X1", 12);
        AddSupplierHistory();
        _db.AddSellingStores("X1", through: Today.AddDays(100));
        Assert.Equal(["X1"], await RecommendedAsync());

        // 店员在班也能点「不要」。
        var dismissed = Success(await _db.Commands.DismissOpportunityAsync(Staff(), Request("X1", reason: "本店卖不动")));

        Assert.Equal((StoreCode, "X1", "本店卖不动", "Lily"), (dismissed.StoreCode, dismissed.ProductCode, dismissed.Reason, dismissed.CreatedByName));
        Assert.Equal(DateOnly.FromDateTime(Today.AddDays(90)), dismissed.ExpiresDate);
        // 当场从清单上拿掉。
        Assert.Null(_db.Opportunity("X1"));
        Assert.Empty(await RecommendedAsync());
        Assert.Equal("X1", Assert.Single(Success(await _db.Queries.GetExclusionsAsync(Manager(), StoreCode))).ProductCode);
        // 别的店不受影响：每家店的「不要」只管自己。
        Assert.Empty(await _db.Finder.FindAsync(StoreCode, ["X1"], Today));
        Data.AddInvoice(Today.AddDays(-200), [("OLD", 5m)], storeCode: OtherStoreCode);
        Assert.Single(await _db.Finder.FindAsync(OtherStoreCode, ["X1"], Today));

        // 第 90 天还不出现，第 91 天重新出现，首批建议量还是 60。
        _db.GoTo(Today.AddDays(90));
        Assert.Empty(await RecommendedAsync());
        _db.GoTo(Today.AddDays(91));
        Assert.Equal(["X1"], await RecommendedAsync());
        Assert.Equal(60, _db.Opportunity("X1")!.FirstOrderQuantity);
        Assert.Empty(Success(await _db.Queries.GetExclusionsAsync(Manager(), StoreCode)));

        // 再点一次是续期：还是那一条记录，从今天起再算 90 天。
        var again = Success(await _db.Commands.DismissOpportunityAsync(Manager(), Request("X1")));
        Assert.Equal(dismissed.ExclusionGuid, again.ExclusionGuid);
        Assert.Equal(DateOnly.FromDateTime(Today.AddDays(181)), again.ExpiresDate);
        Assert.Equal("本店卖不动", again.Reason);
        Assert.Equal(1, Data.Db.Queryable<StoreReorderDismissal>().Count());
        Assert.Empty(await RecommendedAsync());

        // 点错了可以撤：下次重算重新出现。别的店的人撤不了。
        var foreign = await _db.Commands.RevokeExclusionAsync(Manager(OtherStoreCode), again.ExclusionGuid);
        Assert.Equal((403, StoreInventoryErrorCodes.StoreNotAllowed), (foreign.StatusCode, foreign.ErrorCode));
        // 这家店的库存关掉之后，订货推荐什么都不能动，撤销也一样；重新打开后才能撤。
        Data.Db.Updateable<StoreStockSetting>().SetColumns(row => row.IsEnabled == false).Where(row => row.StoreCode == StoreCode).ExecuteCommand();
        var closed = await _db.Commands.RevokeExclusionAsync(Manager(), again.ExclusionGuid);
        Assert.Equal((409, StoreInventoryErrorCodes.NotEnabled), (closed.StatusCode, closed.ErrorCode));
        Assert.True(Data.Db.Queryable<StoreReorderDismissal>().Single().IsActive);
        Data.Db.Updateable<StoreStockSetting>().SetColumns(row => row.IsEnabled == true).Where(row => row.StoreCode == StoreCode).ExecuteCommand();
        Assert.True(Success(await _db.Commands.RevokeExclusionAsync(Manager(), again.ExclusionGuid)));
        Assert.Equal(["X1"], await RecommendedAsync());
        Assert.Equal((404, StoreReorderErrorCodes.ExclusionNotFound), await RevokeMissingAsync());

        async Task<(int, string?)> RevokeMissingAsync()
        {
            var missing = await _db.Commands.RevokeExclusionAsync(Manager(), "no-such");
            return (missing.StatusCode, missing.ErrorCode);
        }
    }

    [Fact]
    public async Task 总部排除_所有分店都不再推荐_只有总部能撤()
    {
        Data.Enable();
        Data.Enable(storeCode: OtherStoreCode);
        Data.AddProduct("W1");
        _db.AddWarehouseProduct("W1");
        SoldElsewhere("W1");
        await _db.RunAsync();
        await _db.RunAsync(OtherStoreCode);
        Assert.NotNull(_db.Opportunity("W1"));
        Assert.NotNull(_db.Opportunity("W1", OtherStoreCode));

        var denied = await _db.Commands.AddExclusionAsync(Manager(), new AddReorderExclusionRequest { ProductCode = "W1" });
        Assert.Equal((403, StoreInventoryErrorCodes.NotAllowed), (denied.StatusCode, denied.ErrorCode));
        var excluded = Success(await _db.Commands.AddExclusionAsync(HeadOffice, new AddReorderExclusionRequest { ProductCode = " W1 ", Reason = "不再进这个货" }));

        // 没有到期日，对所有分店生效；各店已经列出来的当场拿掉。
        Assert.Equal(("W1", "不再进这个货"), (excluded.ProductCode, excluded.Reason));
        Assert.Null(excluded.StoreCode);
        Assert.Null(excluded.ExpiresDate);
        Assert.Equal(0, Data.Db.Queryable<StoreReorderOpportunity>().Count());
        await _db.RunAsync();
        await _db.RunAsync(OtherStoreCode);
        Assert.Equal(0, Data.Db.Queryable<StoreReorderOpportunity>().Count());
        _db.GoTo(Today.AddDays(400));
        Assert.Empty(await _db.Finder.FindAsync(StoreCode, ["W1"], Today));

        // 总部的排除清单只有总部能看、能撤。
        Assert.Equal("W1", Assert.Single(Success(await _db.Queries.GetExclusionsAsync(HeadOffice, null))).ProductCode);
        Assert.Equal(403, (await _db.Queries.GetExclusionsAsync(Manager(), null)).StatusCode);
        Assert.Empty(Success(await _db.Queries.GetExclusionsAsync(Manager(), StoreCode)));
        Assert.Equal(403, (await _db.Commands.RevokeExclusionAsync(Manager(), excluded.ExclusionGuid)).StatusCode);
        Assert.True(Success(await _db.Commands.RevokeExclusionAsync(HeadOffice, excluded.ExclusionGuid)));
        Assert.Single(await _db.Finder.FindAsync(StoreCode, ["W1"], Today));
        Assert.Equal(404, (await _db.Commands.AddExclusionAsync(HeadOffice, new AddReorderExclusionRequest { ProductCode = "NO-SUCH" })).StatusCode);
    }

    // ---- 加入订货 ----

    [Fact]
    public async Task 加入订货_默认首批建议量_可改数量_重算后还在清单上的保留_拿出来回到推荐()
    {
        Data.Enable();
        Data.AddProduct("X1", supplierCode: Supplier);
        _db.SetInner("X1", 12);
        AddSupplierHistory();
        _db.AddSellingStores("X1");
        await _db.RunAsync();

        var added = Success(await _db.Commands.AddOpportunityAsync(Manager(), Request("X1")));
        Assert.Equal("added", added.Status);
        Assert.Equal(60, added.AddedQuantity);
        added = Success(await _db.Commands.AddOpportunityAsync(Staff(), Request("X1", quantity: 72)));
        Assert.Equal(72, added.AddedQuantity);
        Assert.Null(added.PurchasePrice);

        // 重算之后还在清单上的，加入的数量留着。
        await _db.RunAsync();
        var row = _db.Opportunity("X1")!;
        Assert.Equal(StoreReorderOpportunityStatuses.Added, row.Status);
        Assert.Equal(72, row.AddedQuantity);

        var removed = Success(await _db.Commands.RemoveOpportunityAsync(Manager(), Request("X1")));
        Assert.Equal("recommended", removed.Status);
        Assert.Null(removed.AddedQuantity);

        Assert.Equal(400, (await _db.Commands.AddOpportunityAsync(Manager(), Request("X1", quantity: 0))).StatusCode);
        var gone = await _db.Commands.AddOpportunityAsync(Manager(), Request("NO-SUCH"));
        Assert.Equal((404, StoreReorderErrorCodes.OpportunityNotFound), (gone.StatusCode, gone.ErrorCode));
    }

    [Fact]
    public async Task 一个供应商先列30个_按店均销量从高到低_已加入订货的一定带上()
    {
        Data.Enable();
        AddSupplierHistory();
        var stores = _db.AddStores(8);
        Data.Db.Ado.BeginTran();
        foreach (var number in Enumerable.Range(1, 35))
        {
            var code = $"X{number:00}";
            Data.AddProduct(code, supplierCode: Supplier);
            // 编号越大卖得越好。
            foreach (var store in stores)
            {
                _db.AddRecentSales(code, 14 + number, store);
            }
        }
        Data.Db.Ado.CommitTran();

        var result = await _db.RunAsync();
        Assert.Equal(35, result.OpportunityCount);

        var list = Success(await _db.Queries.GetOpportunitiesAsync(Manager(), StoreCode, Supplier, null));
        Assert.Equal((30, 35), (list.Items.Count, list.Total));
        Assert.Equal(("X35", "X06"), (list.Items[0].ProductCode, list.Items[^1].ProductCode));
        Assert.Equal(1, _db.Opportunity("X35")!.Rank);
        Assert.Equal(35, _db.Opportunity("X01")!.Rank);

        // 排在 30 名以外的加进了订货：清单上一定带着它，不然看不到、也撤不回来。
        Success(await _db.Commands.AddOpportunityAsync(Manager(), Request("X01")));
        list = Success(await _db.Queries.GetOpportunitiesAsync(Manager(), StoreCode, Supplier, null));
        Assert.Equal((31, "X01"), (list.Items.Count, list.Items[^1].ProductCode));
        Assert.Equal(35, Success(await _db.Queries.GetOpportunitiesAsync(Manager(), StoreCode, Supplier, 200)).Items.Count);
        Assert.Equal(400, (await _db.Queries.GetOpportunitiesAsync(Manager(), StoreCode, null, null)).StatusCode);
    }
}

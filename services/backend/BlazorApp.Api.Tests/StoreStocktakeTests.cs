using System.Text.Json;
using BlazorApp.Api.Features.StoreInventory;
using BlazorApp.Api.Features.StoreInventory.Stocktake;
using BlazorApp.Shared.Models;
using Xunit;
using static BlazorApp.Api.Tests.StoreInventoryTestDatabase;
using static BlazorApp.Api.Tests.StoreStocktakeScenario;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 盘点从开始到提交、作废（方案 3.5、第 9 节）：真实的服务、真实的定时刷新，照员工 App 的步骤走。
/// 1013 启用日 2026-12-15；2026-12-28 是周一。
/// </summary>
public sealed class StoreStocktakeTests : IDisposable
{
    private readonly StoreInventoryTestDatabase _data = new();
    private readonly StoreStocktakeScenario _shop;

    public StoreStocktakeTests()
    {
        _data.AddScheduledTaskTables();
        _shop = new StoreStocktakeScenario(_data);
        _data.Enable(calculated: false);
    }

    public void Dispose() => _data.Dispose();

    private static DateTime At(int month, int day, int hour = 0, int minute = 0) => new(month >= 7 ? 2026 : 2027, month, day, hour, minute, 0);

    private decimal Quantity(string productCode, string setCodeId = "") => _data.Stock(productCode, setCodeId)!.Quantity;

    // ---- 不停业怎么算 ----

    [Fact]
    public async Task 两点半盘到货架10箱里24_实盘34_两点四十卖2件后是32_两点二十卖的1件不再扣()
    {
        _data.AddProduct("P1", itemNumber: "KI102233");
        _data.AddInvoice(At(11, 20), [("P1", 60m)]);
        _data.AddDailySales("P1", At(12, 10), 21);
        _shop.AddStoredCarton([("P1", 12)]);
        _shop.AddStoredCarton([("P1", 12)]);
        // 别的箱不算：还在装的、在路上的、别的店的。
        _shop.AddStoredCarton([("P1", 7)], PackCartonStatuses.Packing);
        _shop.AddStoredCarton([("P1", 7)], PackCartonStatuses.InTransit);
        _shop.AddStoredCarton([("P1", 7)], ownerCode: OtherStoreCode);
        _shop.Sell("P1", At(1, 1, 14, 20), 1);
        await _shop.MoveToAsync(At(1, 1, 14, 32));
        Assert.Equal(38m, Quantity("P1")); // 60 − 21 − 1，预测

        var area = await _shop.AddAreaAsync("过道 3");
        var count = await _shop.StartAsync(area);
        var found = (await _shop.Counts.LookupAsync(Manager, count, "9P1")).Data!;
        Assert.Equal(("found", "", 2, 24m), (found.Status, found.SetCodeId, found.Product!.StoredCartonCount, found.Product.StoredQuantity));
        var sold = (await _shop.Counts.GetSalesTodayAsync(Manager, StoreCode, "P1", "")).Data!;
        Assert.Equal((1m, At(1, 1, 14, 20)), (sold.Quantity, sold.LastSoldAt!.Value));
        var line = Assert.Single((await _shop.SaveAsync(count, Add("9P1", 10))).Results).Line!;
        Assert.Equal((10m, 24m, 2, At(1, 1, 14, 32)), (line.ShelfQuantity, line.BoxQuantity, line.BoxCount, line.CountedAt));
        Assert.Equal(38m, Quantity("P1")); // 没提交之前库存不动。

        var review = Assert.Single((await _shop.ReviewAsync(count)).Lines).Result!;
        Assert.Equal((34m, 38m, "predicted", -4m, true, 1m), (
            review.CountedQuantity, review.SystemQuantity!.Value, review.SystemSource, review.Difference!.Value, review.IsLarge, review.SoldBefore));
        var submitted = await _shop.SubmitAsync(count);
        Assert.Equal(("submitted", 1, 1, 4m, 0), (
            submitted.Status, submitted.LineCount, submitted.Totals!.ShortCount, submitted.Totals.ShortQuantity, submitted.Totals.OverCount));
        var stock = _data.Stock("P1")!;
        Assert.Equal((StoreStockSources.Counted, 34m, At(1, 1, 14, 32)), (stock.Source, stock.Quantity, stock.LastCountedAt!.Value));

        // 盘完又卖了 2 件，下一轮半小时刷新。
        _shop.Sell("P1", At(1, 1, 14, 40), 2);
        await _shop.MoveToAsync(At(1, 1, 15));
        stock = _data.Stock("P1")!;
        Assert.Equal((32m, 3m, 36m), (stock.Quantity, stock.SalesToday, stock.PredictedQuantity!.Value));

        // 「怎么算出来的」和流水。
        var detail = (await _shop.Stocks.GetDetailAsync(Manager, StoreCode, "P1")).Data!;
        var steps = Assert.Single(detail.Explanations).Steps;
        Assert.Equal([("count", 34m), ("sales", 32m)], steps.Select(step => (step.Kind, step.Balance)));
        var info = steps[0].Count!;
        Assert.Equal(("过道 3", "Lily", 10m, 24m, 34m, 1m, 38m), (
            info.AreaName, info.CountedByName, info.ShelfQuantity, info.BoxQuantity, info.CountedQuantity, info.SoldBefore, info.PredictedQuantity!.Value));
        Assert.Equal((count, At(1, 1, 14, 32)), (info.CountGuid, info.CountedAt));
        Assert.Null(steps[1].Count);
        var movements = (await _shop.Stocks.GetMovementsAsync(
            Manager, new StockMovementQuery { StoreCode = StoreCode, ProductCode = "P1" })).Data!.Items;
        // 当天的销售合计在最上面，下面是盘点，再下面是更早的销售和启用前的进货单。
        Assert.Equal(["sale", "count"], movements.Take(2).Select(item => item.Kind));
        Assert.Equal((-4m, "过道 3", count, At(1, 1, 14, 32), "Lily"), (
            movements[1].Quantity, movements[1].DocumentNo, movements[1].DocumentGuid, movements[1].At, movements[1].OperatorName));

        // 第二天整店重算，还是以实盘为准；夜里再卖的照常减。
        _shop.Sell("P1", At(1, 1, 16), 1);
        await _shop.MoveToAsync(At(1, 2, 7));
        Assert.Equal((31m, 0m), (Quantity("P1"), _data.Stock("P1")!.SalesToday));
    }

    [Fact]
    public async Task 周一过道3盘到5件_周三过道7盘到8件_其间卖2件_库存11()
    {
        _data.AddProduct("P1");
        _data.AddInvoice(At(12, 1), [("P1", 20m)]);
        await _shop.MoveToAsync(At(12, 28, 10));
        var aisle3 = await _shop.AddAreaAsync("过道 3");
        var aisle7 = await _shop.AddAreaAsync("过道 7");
        await _shop.CountAsync(aisle3, ("9P1", 5m));
        Assert.Equal(5m, Quantity("P1"));

        _shop.Sell("P1", At(12, 28, 15), 1);
        _shop.Sell("P1", At(12, 29, 11), 1);
        await _shop.MoveToAsync(At(12, 30, 11));
        Assert.Equal(3m, Quantity("P1"));
        var count = await _shop.StartAsync(aisle7);
        await _shop.SaveAsync(count, Add("9P1", 8));
        var line = Assert.Single((await _shop.ReviewAsync(count)).Lines).Result!;
        Assert.Equal((11m, 3m, 3m, "counted", At(12, 28, 10)), (
            line.CountedQuantity, line.OtherAreaQuantity, line.SystemQuantity!.Value, line.SystemSource, line.SystemCountedAt!.Value));
        var other = Assert.Single(line.OtherAreas);
        Assert.Equal(("过道 3", At(12, 28, 10), 5m, 2m, 3m), (
            other.AreaName, other.CountedAt, other.CountedQuantity, other.SoldQuantity, other.Remaining));
        await _shop.SubmitAsync(count);

        Assert.Equal(11m, Quantity("P1"));
        // 第二天整店重算一遍，数不变。
        await _shop.MoveToAsync(At(12, 31, 7));
        Assert.Equal(11m, Quantity("P1"));
        // 提交之后再看那张单，和核对时一样。
        var saved = Assert.Single((await _shop.Counts.GetAsync(Manager, count)).Data!.Lines).Result!;
        Assert.Equal((11m, 3m, "过道 3"), (saved.CountedQuantity, saved.OtherAreaQuantity, Assert.Single(saved.OtherAreas).AreaName));
    }

    [Fact]
    public async Task 断网的收银机晚传上来的小票_自动重新切开盘点前后()
    {
        _data.AddProduct("P1");
        await _shop.MoveToAsync(At(1, 1, 14));
        await _shop.CountAsync(await _shop.AddAreaAsync("过道 3"), ("9P1", 10m));
        Assert.Equal(10m, Quantity("P1"));

        // 第二天才传上来：昨天 13:00 卖 4 件（盘点前）、15:00 卖 1 件（盘点后）。
        _shop.Sell("P1", At(1, 1, 13), 4);
        _shop.Sell("P1", At(1, 1, 15), 1);
        await _shop.MoveToAsync(At(1, 2, 7));

        Assert.Equal(9m, Quantity("P1"));
    }

    [Theory]
    // 春天拨快：2026-10-04 悉尼 2 点直接跳到 3 点，当天只有 23 小时。3:20 盘点：1:50、3:10 卖的在前，3:40 卖的在后。
    [InlineData("2026-10-03T16:20:00Z", "2026-10-04T03:20:00", "01:50", "03:10", "03:40", 9)]
    // 秋天拨慢：2027-04-04 悉尼 3 点回到 2 点，当天 25 小时。回拨之后（2 点到 3 点走第二遍）的 2:30 盘点。
    [InlineData("2027-04-03T16:30:00Z", "2027-04-04T02:30:00", "01:50", "02:10", "03:10", 9)]
    // 回拨之前的 2:30（第一遍）：钟面一样，结果也一样；分不出是哪一遍，误差最多是这一小时卖的。
    [InlineData("2027-04-03T15:30:00Z", "2027-04-04T02:30:00", "01:50", "02:10", "03:10", 9)]
    public async Task 夏令时切换那天_盘点时刻按分店的钟算_前后照样切得开(
        string countedUtc, string countedLocal, string soldBefore1, string soldBefore2, string soldAfter, decimal expected)
    {
        var counted = DateTimeOffset.Parse(countedUtc, System.Globalization.CultureInfo.InvariantCulture);
        var local = DateTime.Parse(countedLocal, System.Globalization.CultureInfo.InvariantCulture);
        _data.Db.Updateable<StoreStockSetting>()
            .SetColumns(row => row.EnabledDate == new DateTime(2026, 9, 1)).Where(row => row.StoreCode == StoreCode).ExecuteCommand();
        _data.AddProduct("P1");
        foreach (var time in new[] { soldBefore1, soldBefore2, soldAfter })
        {
            _shop.Sell("P1", local.Date + TimeSpan.Parse(time, System.Globalization.CultureInfo.InvariantCulture), 1);
        }
        _data.Clock.Now = counted;
        await _shop.RefreshAsync();
        var count = await _shop.CountAsync(await _shop.AddAreaAsync("过道 3"), ("9P1", 10m));

        var line = _shop.Line(count, "P1");
        Assert.Equal((local, 2m, 1m), (line.CountedAt, line.SalesBeforeOnDay, line.SalesAfterOnDay));
        Assert.Equal(expected, Quantity("P1"));
    }

    [Fact]
    public async Task 昆士兰的店没有夏令时_同一时刻两家店的钟不一样_各按各的切()
    {
        _data.AddStore("2005", "Bondi");
        _data.Db.Updateable<Store>()
            .SetColumns(store => store.TimeZoneId == "Australia/Brisbane").Where(store => store.StoreCode == StoreCode).ExecuteCommand();
        _data.AddProduct("P1");
        _shop.Sell("P1", At(1, 1, 13, 40), 1);
        // UTC 03:30 = 布里斯班 13:30，悉尼 14:30。13:40 卖的那件在布里斯班的店里是盘点之后卖的。
        await _shop.RefreshAsync();
        var count = await _shop.CountAsync(await _shop.AddAreaAsync("过道 3"), ("9P1", 10m));

        Assert.Equal((At(1, 1, 13, 30), 0m, 1m), (
            _shop.Line(count, "P1").CountedAt, _shop.Line(count, "P1").SalesBeforeOnDay, _shop.Line(count, "P1").SalesAfterOnDay));
        Assert.Equal(9m, Quantity("P1"));
    }

    // ---- 上次盘到、这次没盘到 ----

    [Fact]
    public async Task 上次盘到这次没盘到_没选全不能提交_保持不变的不动_选记0的才清零()
    {
        _data.AddProduct("P1");
        _data.AddProduct("P2");
        _data.AddProduct("P3");
        await _shop.MoveToAsync(At(12, 28, 10));
        var area = await _shop.AddAreaAsync("过道 3");
        await _shop.CountAsync(area, ("9P1", 5m), ("9P2", 6m), ("9P3", 7m));
        _shop.Sell("P3", At(12, 29, 10), 2);
        await _shop.MoveToAsync(At(12, 30, 10));

        var opened = (await _shop.Counts.StartAsync(Manager, new StartStocktakeRequest { StoreCode = StoreCode, AreaGuid = area })).Data!;
        Assert.Equal(["P1", "P2", "P3"], opened.Expected.Select(item => item.Product.ProductCode));
        var count = opened.Count.CountGuid;
        await _shop.SaveAsync(count, Add("9P1", 4));
        var review = await _shop.ReviewAsync(count);
        Assert.Equal([("P2", 6m, At(12, 28, 10)), ("P3", 7m, At(12, 28, 10))],
            review.Missing.Select(item => (item.ProductCode, item.LastQuantity, item.LastCountedAt)));

        StocktakeMissingChoice Choose(string productCode, string? action) => new() { ProductCode = productCode, SetCodeId = "", Action = action };
        foreach (var choices in new List<StocktakeMissingChoice>?[] { null, [Choose("P2", "zero")], [Choose("P2", "zero"), Choose("P3", "clear")] })
        {
            var refused = await _shop.Submits.SubmitAsync(Manager, count, new SubmitStocktakeRequest { Version = review.Version, Missing = choices });
            Assert.Equal((400, StoreInventoryErrorCodes.CountMissingUndecided), (refused.StatusCode, refused.ErrorCode));
        }
        Assert.Equal((5m, 6m, 5m), (Quantity("P1"), Quantity("P2"), Quantity("P3")));

        var submitted = await _shop.Submits.SubmitAsync(Manager, count, new SubmitStocktakeRequest
        {
            Version = review.Version, Missing = [Choose("P2", "zero"), Choose("P3", "keep")],
        });
        Assert.True(submitted.Success, submitted.Message);
        Assert.Equal((4m, 0m, 5m), (Quantity("P1"), Quantity("P2"), Quantity("P3")));
        Assert.Equal((At(12, 30, 10), At(12, 28, 10)), (_data.Stock("P2")!.LastCountedAt!.Value, _data.Stock("P3")!.LastCountedAt!.Value));
        var zeroLine = (await _shop.Counts.GetAsync(Manager, count)).Data!.Lines.Single(line => line.ProductCode == "P2");
        Assert.True(zeroLine.IsZeroFill);
        Assert.Equal((2, 0m), (submitted.Data!.LineCount, zeroLine.Result!.CountedQuantity));

        // 下次再进这个区域：记 0 的不再列，保持不变的还列着。
        await _shop.MoveToAsync(At(12, 31, 10));
        var next = (await _shop.Counts.StartAsync(Manager, new StartStocktakeRequest { StoreCode = StoreCode, AreaGuid = area })).Data!;
        Assert.Equal(["P1", "P3"], next.Expected.Select(item => item.Product.ProductCode));
    }

    [Fact]
    public async Task 记0的商品箱里还有货的_箱里的照样算进去()
    {
        _data.AddProduct("P1");
        await _shop.MoveToAsync(At(12, 28, 10));
        var area = await _shop.AddAreaAsync("过道 3");
        await _shop.CountAsync(area, ("9P1", 5m));
        _shop.AddStoredCarton([("P1", 24)]);
        await _shop.MoveToAsync(At(12, 30, 10));
        // 扫错了又删掉的行，选「记 0」时接着用，一张单里一个商品只有一行。
        var count = await _shop.StartAsync(area);
        await _shop.SaveAsync(count, Add("9P1", 3), Add("9P1", 0, mode: StoreStockCountEntryModes.Remove));
        Assert.Equal(0, (await _shop.Counts.GetAsync(Manager, count)).Data!.Count.LineCount);

        await _shop.SubmitAsync(count, "P1");

        Assert.Equal(24m, Quantity("P1"));
        var line = Assert.Single(_data.Db.Queryable<StoreStockCountLine>().Where(row => row.CountGuid == count).ToList());
        Assert.Equal((0m, 24m, true, false), (line.ShelfQuantity, line.BoxQuantity, line.IsZeroFill, line.IsRemoved));
    }

    // ---- 录数量 ----

    [Fact]
    public async Task 同一条录入到了几遍只算一次_补传乱序到也一样()
    {
        _data.AddProduct("P1");
        await _shop.MoveToAsync(At(1, 1, 14));
        var count = await _shop.StartAsync(await _shop.AddAreaAsync("过道 3"));
        await _shop.MoveToAsync(At(1, 1, 14, 30));

        var first = Add("9P1", 10);
        Assert.Equal("saved", Assert.Single((await _shop.SaveAsync(count, first)).Results).Status);
        Assert.Equal("duplicate", Assert.Single((await _shop.SaveAsync(count, first)).Results).Status);
        // 一次请求里就重了的也只算一次。
        var twice = Add("9P1", 2);
        Assert.Equal(["saved", "duplicate"], (await _shop.SaveAsync(count, twice, twice)).Results.Select(result => result.Status));
        Assert.Equal(12m, _shop.Line(count, "P1").ShelfQuantity);

        // 断网攒下的三条倒着到：10 分钟前 +3，8 分钟前重数为 7，5 分钟前 +1 → 8；之后的 10 + 2 照加。
        foreach (var entry in new[]
        {
            Add("9P1", 1, secondsAgo: 300), Add("9P1", 7, mode: StoreStockCountEntryModes.Set, secondsAgo: 480), Add("9P1", 3, secondsAgo: 600),
        })
        {
            await _shop.SaveAsync(count, entry);
        }
        var line = _shop.Line(count, "P1");
        Assert.Equal((20m, At(1, 1, 14, 30)), (line.ShelfQuantity, line.CountedAt));

        // 手机报的时间再早，也不会早于开始盘点：排在最前面的「重数」被后面的取代，数不变。
        await _shop.SaveAsync(count, Add("9P1", 5, mode: StoreStockCountEntryModes.Set, secondsAgo: 86_400));
        Assert.Equal(20m, _shop.Line(count, "P1").ShelfQuantity);
        Assert.Equal(At(1, 1, 14), StoreInventoryTime.ToLocal(
            StocktakeEntryLog.Parse(_shop.Line(count, "P1").EntriesJson).Min(entry => entry.AtUtc), TimeZoneInfo.FindSystemTimeZoneById("Australia/Sydney")));
    }

    [Fact]
    public async Task 同一台手机录的按序号排先后_手机的钟中途对准过_后录的先到_都不会反()
    {
        _data.AddProduct("P1");
        await _shop.MoveToAsync(At(1, 1, 14));
        var count = await _shop.StartAsync(await _shop.AddAreaAsync("过道 3"));
        async Task<(decimal, DateTime)> SaveAtAsync(int minute, StocktakeEntryRequest entry)
        {
            _shop.SetClock(At(1, 1, 14, minute));
            Assert.Equal("saved", Assert.Single((await _shop.SaveAsync(count, entry)).Results).Status);
            var line = _shop.Line(count, "P1");
            return (line.ShelfQuantity, line.CountedAt);
        }

        Assert.Equal((10m, At(1, 1, 14, 30)), await SaveAtAsync(30, From("emma", 1, Add("9P1", 10))));
        // 断网时重数成 8；补传之前手机慢了的钟往前对准，「多少秒之前」多出 10 分钟，倒推出来比录 10 还早。
        Assert.Equal((8m, At(1, 1, 14, 30)), await SaveAtAsync(32, From("emma", 2, Add("9P1", 8, mode: StoreStockCountEntryModes.Set, secondsAgo: 660))));
        // 第 4 条先到，第 3 条在路上耽搁了才到：说的时刻再晚，也还是排在第 4 条前面。
        Assert.Equal((5m, At(1, 1, 14, 40)), await SaveAtAsync(40, From("emma", 4, Add("9P1", 5, mode: StoreStockCountEntryModes.Set))));
        Assert.Equal((5m, At(1, 1, 14, 40)), await SaveAtAsync(41, From("emma", 3, Add("9P1", 7))));

        // 别的手机的序号和它不相干，没说是哪份草稿的也没得比，都照旧按时刻：14:35 的重数排在 14:40 的前面，后面的接着来。
        Assert.Equal((5m, At(1, 1, 14, 40)), await SaveAtAsync(42, From("jack", 9, Add("9P1", 20, mode: StoreStockCountEntryModes.Set, secondsAgo: 420))));
        Assert.Equal((7m, At(1, 1, 14, 43)), await SaveAtAsync(43, From(null, 9, Add("9P1", 2))));
        Assert.Equal((6m, At(1, 1, 14, 44)), await SaveAtAsync(44, From(null, 1, Add("9P1", 6, mode: StoreStockCountEntryModes.Set))));
    }

    [Fact]
    public async Task 多码扫两个码各录10件和8件_实盘18()
    {
        _data.AddProduct("MULTI", barcode: "main", productType: 2);
        _data.AddSetChildren("MULTI", 2, "red", "blue");
        _data.Db.Insertable(new StoreMultiCodeProduct
        {
            UUID = "smc", StoreCode = StoreCode, ProductCode = "MULTI", MultiCodeProductCode = "X1", MultiBarcode = "local", IsActive = true,
        }).ExecuteCommand();
        await _shop.MoveToAsync(At(1, 1, 14));
        var count = await _shop.StartAsync(await _shop.AddAreaAsync("过道 3"));

        await _shop.SaveAsync(count, Add("red", 10));
        await _shop.SaveAsync(count, Add("blue", 8));
        Assert.Equal(18m, _shop.Line(count, "MULTI").ShelfQuantity);
        await _shop.SubmitAsync(count);
        Assert.Equal(18m, Quantity("MULTI"));

        // 手机断网时用的认码名单：主码、每个多码、本店自己设的码都在里面。
        var product = (await _shop.Counts.LookupAsync(Manager, await _shop.StartAsync(null), "local")).Data!.Product!;
        Assert.Superset(new HashSet<string> { "main", "red", "blue", "local" }, product.Codes.ToHashSet());
        Assert.Empty(product.Children);
    }

    [Fact]
    public async Task 套装扫主码让人选子项_扫子项的码直接是那个_各自算库存()
    {
        _data.AddProduct("SET", barcode: "main", productType: 1);
        var children = _data.AddSetChildren("SET", 1, "small", "big");
        _shop.AddStoredCarton([("SET", 6)]);
        await _shop.MoveToAsync(At(1, 1, 14));
        var count = await _shop.StartAsync(await _shop.AddAreaAsync("过道 3"));

        var main = (await _shop.Counts.LookupAsync(Manager, count, "main")).Data!;
        Assert.Equal(("choose-child", null), (main.Status, main.SetCodeId));
        Assert.Equal(children, main.Product!.Children.Select(child => child.SetCodeId));
        // 箱里装的是 6 整套：每个子项都有 6 件。
        Assert.Equal((6m, 6m, 6m), (main.Product.StoredQuantity, main.Product.Children[0].StoredQuantity, main.Product.Children[1].StoredQuantity));
        Assert.Equal((children[1], "found"), ((await _shop.Counts.LookupAsync(Manager, count, "big")).Data!.SetCodeId, "found"));

        // 断网时只记下了主码的：不存，让人选；选好了用同一个编号再传。
        var unsure = Add("main", 4);
        var result = Assert.Single((await _shop.SaveAsync(count, unsure)).Results);
        Assert.Equal(("choose-child", 2), (result.Status, result.Product!.Children.Count));
        var chosen = Add(null, 4, productCode: "SET", setCodeId: children[0], box: 2, entryId: unsure.EntryId);
        Assert.Equal("saved", Assert.Single((await _shop.SaveAsync(count, chosen, Add("big", 9))).Results.Take(1)).Status);
        await _shop.SubmitAsync(count);

        // 小的箱里改填了 2 件，以人填的为准；大的没填，箱里的 6 件自动加上。
        Assert.Equal((6m, 15m), (Quantity("SET", children[0]), Quantity("SET", children[1])));
        var line = (await _shop.Counts.GetAsync(Manager, count)).Data!.Lines.Single(item => item.SetCodeId == children[0]);
        Assert.Equal((4m, 2m, 1, children[0]), (line.ShelfQuantity, line.BoxQuantity, line.BoxCount, line.ChildItemNumber));

        // 之后卖了小的 1 件、大的 2 件，各扣各的。
        _data.AddTicket(At(1, 1, 14, 30), ("SET", "small", null, 4m, 1), ("SET", "big", null, 4m, 2));
        await _shop.MoveToAsync(At(1, 1, 15));
        Assert.Equal((5m, 13m), (Quantity("SET", children[0]), Quantity("SET", children[1])));
    }

    [Fact]
    public async Task 套装的箱_分了子项的只算那个子项_没分的按整套每个子项都算_停用的子项不算()
    {
        _data.AddProduct("SET", barcode: "main", productType: 1);
        var children = _data.AddSetChildren("SET", 1, "small", "big", "gone");
        _shop.AddStoredCarton([("SET", 6)]);
        // 5 件里 3 件是单独的小号，其余 2 件是整套。
        _shop.AddStoredCarton([("SET", 5)], childQuantities: $"{{\"{children[0]}\":3}}");
        _shop.AddStoredCarton([("SET", 4)], childQuantities: $"{{\"{children[1]}\":4}}");
        // 装的是后来停用了的子项。
        _shop.AddStoredCarton([("SET", 7)], childQuantities: $"{{\"{children[2]}\":7}}");
        var gone = children[2];
        _data.Db.Updateable<ProductSetCode>().SetColumns(row => row.IsActive == false).Where(row => row.SetCodeId == gone).ExecuteCommand();
        // 分到各子项的件数比这一行的合计还多，对不上：整行按整套算。
        _shop.AddStoredCarton([("SET", 1)], childQuantities: $"{{\"{children[0]}\":9}}");
        await _shop.MoveToAsync(At(1, 1, 14));
        var count = await _shop.StartAsync(await _shop.AddAreaAsync("过道 3"));

        var product = (await _shop.Counts.LookupAsync(Manager, count, "main")).Data!.Product!;
        Assert.Equal((5, 23m), (product.StoredCartonCount, product.StoredQuantity));
        Assert.Equal(
            [(children[0], 3, 12m), (children[1], 4, 13m)],
            product.Children.Select(child => (child.SetCodeId, child.StoredCartonCount, child.StoredQuantity)));

        await _shop.SaveAsync(count, Add("small", 1), Add("big", 1));
        var line = _shop.Line(count, "SET", children[1]);
        Assert.Equal((1m, 13m, 4), (line.ShelfQuantity, line.BoxQuantity, line.BoxCount));
        await _shop.SubmitAsync(count);
        Assert.Equal((13m, 14m), (Quantity("SET", children[0]), Quantity("SET", children[1])));
    }

    [Fact]
    public async Task 认不出的_无码商品_数量不对的_各说各的_不影响同一批里其余的()
    {
        _data.AddProduct("P1");
        _data.AddProduct("OPEN", itemNumber: "OpenItem");
        _data.AddProduct("A1", barcode: "dup");
        _data.AddProduct("A2", barcode: "dup");
        await _shop.MoveToAsync(At(1, 1, 14));
        var count = await _shop.StartAsync(await _shop.AddAreaAsync("过道 3"));

        var results = (await _shop.SaveAsync(
            count, Add("???", 1), Add("OPEN", 1), Add("dup", 1), Add("9P1", -1), Add("9P1", 1.234m), Add("9P1", 3, mode: "minus"), Add("9P1", 3)))
            .Results;

        Assert.Equal(
            ["not-found", "not-tracked", "choose-product", "invalid", "invalid", "invalid", "saved"], results.Select(result => result.Status));
        Assert.Equal(["A1", "A2"], results[2].Candidates.Select(product => product.ProductCode).Order());
        Assert.Equal(3m, _shop.Line(count, "P1").ShelfQuantity);
        // 整批不收的：空的、没编号的、编号太长的、草稿编号空着的、超过 100 条的。
        foreach (var entries in new List<StocktakeEntryRequest>[]
        {
            [], [Add("9P1", 1, entryId: " ")], [From(new string('d', 51), 1, Add("9P1", 1))], [From("", 1, Add("9P1", 1))],
            [.. Enumerable.Range(0, 101).Select(_ => Add("9P1", 1))],
        })
        {
            Assert.Equal(400, (await _shop.Counts.SaveEntriesAsync(Manager, count, new SaveStocktakeEntriesRequest { Entries = entries })).StatusCode);
        }
    }

    [Fact]
    public async Task 录数量时一律不给系统里的数_核对才给_店员看不到金额()
    {
        _data.AddProduct("P1");
        _data.Db.Updateable<Product>().SetColumns(row => row.PurchasePrice == 2.5m).Where(row => row.ProductCode == "P1").ExecuteCommand();
        _data.AddInvoice(At(12, 1), [("P1", 20m)]);
        await _shop.MoveToAsync(At(1, 1, 14));
        var area = await _shop.AddAreaAsync("过道 3");
        var count = await _shop.StartAsync(area, Staff);
        // 只差 1 件：不算差得多，也看得到差异；店员拿不到金额。
        var saved = await _shop.Counts.SaveEntriesAsync(Staff, count, new SaveStocktakeEntriesRequest { Entries = [Add("9P1", 19)] });

        foreach (var blind in new object?[]
        {
            saved.Data, (await _shop.Counts.GetAsync(Staff, count)).Data, (await _shop.Counts.GetAsync(HeadOffice, count)).Data,
            (await _shop.Counts.LookupAsync(Staff, count, "9P1")).Data,
            (await _shop.Counts.StartAsync(Staff, new StartStocktakeRequest { StoreCode = StoreCode, AreaGuid = area })).Data,
            (await _shop.Areas.GetOverviewAsync(Staff, StoreCode)).Data,
        })
        {
            var json = JsonSerializer.Serialize(blind, new JsonSerializerOptions(JsonSerializerDefaults.Web)
            {
                DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull,
            });
            foreach (var word in new[] { "systemQuantity", "difference", "predictedQuantity", "countedQuantity", "unitCost" })
            {
                Assert.DoesNotContain(word, json, StringComparison.OrdinalIgnoreCase);
            }
        }

        var staffLine = Assert.Single((await _shop.ReviewAsync(count, Staff)).Lines).Result!;
        Assert.Equal((-1m, false), (staffLine.Difference!.Value, staffLine.IsLarge));
        Assert.Null(staffLine.DifferenceAmount);
        Assert.Equal(-2.5m, Assert.Single((await _shop.ReviewAsync(count)).Lines).Result!.DifferenceAmount);
    }

    // ---- 提交和作废 ----

    [Fact]
    public async Task 提交两次只算一次_核对之后有人补录要重新核对_提交之后晚到的不会记进去()
    {
        _data.AddProduct("P1");
        await _shop.MoveToAsync(At(1, 1, 14));
        var area = await _shop.AddAreaAsync("过道 3");
        var count = await _shop.StartAsync(area);
        Assert.Equal(StoreInventoryErrorCodes.CountEmpty, (await _shop.Submits.SubmitAsync(
            Manager, count, new SubmitStocktakeRequest { Version = (await _shop.ReviewAsync(count)).Version })).ErrorCode);
        var kept = Add("9P1", 10);
        await _shop.SaveAsync(count, kept);
        var stale = (await _shop.ReviewAsync(count)).Version;
        // 两次核对之间只是又卖了几件：不算单子变了。
        _shop.Sell("P1", At(1, 1, 14), 1);
        Assert.Equal(stale, (await _shop.ReviewAsync(count)).Version);

        await _shop.SaveAsync(count, Add("9P1", 2));
        var changed = await _shop.Submits.SubmitAsync(Manager, count, new SubmitStocktakeRequest { Version = stale });
        Assert.Equal((409, StoreInventoryErrorCodes.CountChanged), (changed.StatusCode, changed.ErrorCode));

        var first = await _shop.SubmitAsync(count);
        var again = await _shop.Submits.SubmitAsync(Manager, count, new SubmitStocktakeRequest { Version = "whatever" });
        Assert.Equal(first, again.Data);
        Assert.Single(_data.Movements(count));
        Assert.Equal(12m, Quantity("P1"));

        // 同事的手机断网，单子提交之后才补传：新的录入不记、说清楚；早就存过的还是「存过了」。
        Assert.Equal(["duplicate", "closed"], (await _shop.SaveAsync(count, kept, Add("9P1", 5))).Results.Select(result => result.Status));
        Assert.Equal(12m, Quantity("P1"));
        Assert.Equal(StoreInventoryErrorCodes.CountNotOpen, (await _shop.Submits.ReviewAsync(Manager, count)).ErrorCode);
    }

    [Fact]
    public async Task 核对之后录上又删掉的_要重新核对_记0接着用那一行()
    {
        _data.AddProduct("P1");
        _data.AddProduct("P2");
        await _shop.MoveToAsync(At(1, 1, 14));
        var area = await _shop.AddAreaAsync("过道 3");
        await _shop.CountAsync(area, ("9P1", 5), ("9P2", 3));
        await _shop.MoveToAsync(At(1, 2, 14));
        var count = await _shop.StartAsync(area);
        await _shop.SaveAsync(count, Add("9P2", 3));
        var review = await _shop.ReviewAsync(count);
        Assert.Equal("P1", Assert.Single(review.Missing).ProductCode);

        // 同事的手机上扫了 P1 又删掉：单子看起来和核对时一样，可是 P1 已经占了一行。
        await _shop.SaveAsync(count, Add("9P1", 1));
        await _shop.SaveAsync(count, Add(null, 0, "P1", mode: "remove"));
        var stale = await _shop.Submits.SubmitAsync(Manager, count, new SubmitStocktakeRequest
        {
            Version = review.Version,
            Missing = [new StocktakeMissingChoice { ProductCode = "P1", SetCodeId = "", Action = "zero" }],
        });
        Assert.Equal((409, StoreInventoryErrorCodes.CountChanged), (stale.StatusCode, stale.ErrorCode));

        await _shop.SubmitAsync(count, "P1");
        var line = _shop.Line(count, "P1");
        Assert.True(line is { IsZeroFill: true, IsRemoved: false, IsEffective: true, ShelfQuantity: 0m });
        Assert.Equal(0m, Quantity("P1"));
    }

    [Fact]
    public async Task 作废提交过的_库存恢复_流水补反向的_区域退回上一次_再作废一次结果一样()
    {
        _data.AddProduct("P1");
        _data.AddProduct("NEW");
        _data.AddInvoice(At(12, 1), [("P1", 20m)]);
        await _shop.MoveToAsync(At(12, 28, 10));
        var area = await _shop.AddAreaAsync("过道 3");
        await _shop.CountAsync(area, ("9P1", 18m));
        await _shop.MoveToAsync(At(12, 30, 10));
        var wrong = await _shop.CountAsync(area, ("9P1", 2m), ("9NEW", 7m));
        Assert.Equal((2m, 7m), (Quantity("P1"), Quantity("NEW")));

        var voided = await _shop.Submits.VoidAsync(Manager, wrong, new VoidStocktakeRequest { Status = "submitted", Reason = "数错区域" });
        Assert.True(voided.Success, voided.Message);
        Assert.Equal(("voided", "数错区域", "Lily"), (voided.Data!.Status, voided.Data.VoidReason, voided.Data.VoidedByName));
        Assert.Equal(18m, Quantity("P1"));
        Assert.Null(_data.Stock("NEW")); // 原来没有库存数据的，又回到没有。
        var movements = _data.Db.Queryable<StoreStockMovement>()
            .Where(row => row.SourceGuid == wrong).OrderBy(row => row.ProductCode).OrderBy(row => row.IsReversal).ToList();
        Assert.Equal([("NEW", 7m, true), ("NEW", -7m, false), ("P1", -16m, true), ("P1", 16m, false)],
            movements.Select(row => (row.ProductCode, row.Quantity, row.IsReversed)));
        Assert.Equal(At(12, 28, 10), Assert.Single((await _shop.Areas.GetOverviewAsync(Manager, StoreCode)).Data!.Areas).LastCountedAt);

        Assert.Equal(voided.Data, (await _shop.Submits.VoidAsync(Manager, wrong, new VoidStocktakeRequest { Status = "submitted" })).Data);
        Assert.Equal(4, _data.Movements(wrong).Count);
        // 第二天整店重算，作废的单不会又回来。
        await _shop.MoveToAsync(At(12, 31, 7));
        Assert.Equal(18m, Quantity("P1"));
    }

    [Fact]
    public async Task 作废进行中的_同事刚提交的不会被当成没提交的丢掉()
    {
        _data.AddProduct("P1");
        await _shop.MoveToAsync(At(1, 1, 14));
        var area = await _shop.AddAreaAsync("过道 3");
        var count = await _shop.StartAsync(area);
        await _shop.SaveAsync(count, Add("9P1", 10));
        await _shop.SubmitAsync(count);

        var stale = await _shop.Submits.VoidAsync(Manager, count, new VoidStocktakeRequest { Status = "in-progress" });
        Assert.Equal((409, StoreInventoryErrorCodes.CountChanged), (stale.StatusCode, stale.ErrorCode));
        Assert.Equal(10m, Quantity("P1"));

        // 真没提交的：直接丢掉，库存、流水都不动，区域可以重新开始。
        var second = await _shop.StartAsync(area);
        Assert.NotEqual(count, second);
        await _shop.SaveAsync(second, Add("9P1", 1));
        Assert.True((await _shop.Submits.VoidAsync(Manager, second, new VoidStocktakeRequest { Status = "in-progress" })).Success);
        Assert.Equal(10m, Quantity("P1"));
        Assert.Empty(_data.Movements(second));
        Assert.Equal(StoreInventoryErrorCodes.CountNotOpen, (await _shop.Submits.SubmitAsync(Manager, second, new())).ErrorCode);
        Assert.NotEqual(second, await _shop.StartAsync(area));
    }

    [Fact]
    public async Task 盘点中途改成套装_不再是套装_删掉的商品_标出来_从单子里删掉才能提交()
    {
        _data.AddProduct("P1");
        _data.AddProduct("TO-SET", productType: 1);
        _data.AddSetChildren("TO-SET", 1, "c1");
        _data.AddProduct("FROM-SET", productType: 1);
        var children = _data.AddSetChildren("FROM-SET", 1, "d1", "d2");
        _data.AddProduct("GONE");
        await _shop.MoveToAsync(At(1, 1, 14));
        var count = await _shop.StartAsync(await _shop.AddAreaAsync("过道 3"));
        await _shop.SaveAsync(count, Add("9P1", 3), Add("9TO-SET", 4), Add("d2", 5), Add("9GONE", 6));
        // 一个加了第 2 个子项，从一格库存变成两格；一个只剩 1 个子项，从两格变成一格；一个整个删掉。
        _data.AddSetChildren("TO-SET", 1, "c2");
        _data.Db.Updateable<ProductSetCode>().SetColumns(row => row.IsDeleted == true).Where(row => row.SetCodeId == children[0]).ExecuteCommand();
        _data.Db.Updateable<Product>().SetColumns(row => row.IsDeleted == true).Where(row => row.ProductCode == "GONE").ExecuteCommand();

        var review = await _shop.ReviewAsync(count);
        Assert.Equal(["FROM-SET", "GONE", "TO-SET"], review.Lines.Where(line => line.IsInvalid).Select(line => line.ProductCode).Order());
        Assert.Equal((4, 1), (review.Lines.Count, review.Totals.NoDataCount));
        var refused = await _shop.Submits.SubmitAsync(Manager, count, new SubmitStocktakeRequest { Version = review.Version });
        Assert.Equal((409, StoreInventoryErrorCodes.CountLineInvalid), (refused.StatusCode, refused.ErrorCode));
        Assert.Null(_data.Stock("P1"));

        // 照行上存的编号删：按商品现在的样子已经认不到那几格了。
        var removed = await _shop.SaveAsync(count, review.Lines.Where(line => line.IsInvalid)
            .Select(line => Add(null, 0, line.ProductCode, line.SetCodeId, mode: StoreStockCountEntryModes.Remove)).ToArray());
        Assert.Equal(["saved", "saved", "saved"], removed.Results.Select(result => result.Status));
        Assert.Equal(1, removed.Count.LineCount);
        await _shop.SubmitAsync(count);
        Assert.Equal(3m, Quantity("P1"));
        Assert.Equal(["P1"], _data.Db.Queryable<StoreStock>().Where(stock => stock.IsActive).ToList().Select(stock => stock.ProductCode));
    }

    [Fact]
    public async Task 差得多的门槛_默认3件或20元_按店能改()
    {
        _data.AddProduct("CHEAP");
        _data.AddProduct("DEAR");
        _data.Db.Updateable<Product>().SetColumns(row => row.PurchasePrice == 12m).Where(row => row.ProductCode == "DEAR").ExecuteCommand();
        _data.AddInvoice(At(12, 1), [("CHEAP", 10m), ("DEAR", 10m)]);
        await _shop.MoveToAsync(At(1, 1, 14));
        var count = await _shop.StartAsync(await _shop.AddAreaAsync("过道 3"));
        await _shop.SaveAsync(count, Add("9CHEAP", 8), Add("9DEAR", 8));

        // 都差 2 件：便宜的不算，贵的差 $24 算。差得多的排前面。
        Assert.Equal([("DEAR", true), ("CHEAP", false)], (await _shop.ReviewAsync(count)).Lines.Select(line => (line.ProductCode, line.Result!.IsLarge)));

        var request = new SaveStocktakeThresholdsRequest { StoreCode = StoreCode, LargeQuantity = 2, LargeAmount = 50 };
        Assert.Equal(403, (await _shop.Areas.SaveThresholdsAsync(Manager, request)).StatusCode);
        Assert.Equal(400, (await _shop.Areas.SaveThresholdsAsync(HeadOffice, new() { StoreCode = StoreCode, LargeQuantity = 0 })).StatusCode);
        Assert.Equal(new StocktakeThresholdsDto(StoreCode, 2, 50, false), (await _shop.Areas.SaveThresholdsAsync(HeadOffice, request)).Data);
        Assert.Equal(2, (await _shop.ReviewAsync(count)).Totals.LargeCount);
        // 改回默认；设置表上别的列都没动。
        Assert.Equal(new StocktakeThresholdsDto(StoreCode, 3, 20, true),
            (await _shop.Areas.SaveThresholdsAsync(HeadOffice, new() { StoreCode = StoreCode })).Data);
        Assert.Equal(7, _data.Db.Queryable<StoreStockSetting>().First(row => row.StoreCode == StoreCode).AutoReceiveInvoiceDays);
    }

    [Fact]
    public async Task 整店还没算完_可以先盘_算完才能核对和提交()
    {
        _data.AddProduct("P1");
        _shop.SetClock(At(1, 1, 14));
        var count = await _shop.StartAsync(await _shop.AddAreaAsync("过道 3"));
        await _shop.SaveAsync(count, Add("9P1", 10));

        var review = await _shop.Submits.ReviewAsync(Manager, count);
        Assert.Equal((409, StoreInventoryErrorCodes.NotReady), (review.StatusCode, review.ErrorCode));
        Assert.Equal(StoreInventoryErrorCodes.NotReady, (await _shop.Submits.SubmitAsync(Manager, count, new())).ErrorCode);

        await _shop.MoveToAsync(At(1, 1, 14, 10));
        await _shop.SubmitAsync(count);
        Assert.Equal(10m, Quantity("P1"));
    }

    // ---- 单品盘点、待认领 ----

    [Fact]
    public async Task 单品盘点_全店就以这次为准_各人用各人的单()
    {
        _data.AddProduct("P1");
        await _shop.MoveToAsync(At(12, 28, 10));
        await _shop.CountAsync(await _shop.AddAreaAsync("过道 3"), ("9P1", 5m));
        await _shop.MoveToAsync(At(12, 30, 10));

        var mine = await _shop.StartAsync(null);
        Assert.Equal(mine, await _shop.StartAsync(null));
        Assert.NotEqual(mine, await _shop.StartAsync(null, Staff));
        await _shop.SaveAsync(mine, Add("9P1", 7));
        var review = await _shop.ReviewAsync(mine);
        Assert.Empty(review.Missing); // 单品盘点不问「上次盘到、这次没盘到」。
        Assert.Equal((7m, 0m), (review.Lines[0].Result!.CountedQuantity, review.Lines[0].Result!.OtherAreaQuantity));
        Assert.Equal(mine, (await _shop.Areas.GetOverviewAsync(Manager, StoreCode)).Data!.OpenProductCount!.CountGuid);
        var submitted = await _shop.SubmitAsync(mine);

        Assert.Equal((7m, null), (Quantity("P1"), submitted.AreaName));
        // 过道 3 上次的数已经不作数，下次进去不再列。
        var area = (await _shop.Areas.GetOverviewAsync(Manager, StoreCode)).Data!.Areas.Single().AreaGuid;
        Assert.Empty((await _shop.Counts.GetAsync(Manager, await _shop.StartAsync(area))).Data!.Expected);
    }

    [Fact]
    public async Task 不认识的码拍照记成待认领_重复提交只记一条_认领不改库存()
    {
        _data.AddProduct("P1");
        _data.AddProduct("SET", productType: 1);
        var children = _data.AddSetChildren("SET", 1, "c1", "c2");
        await _shop.MoveToAsync(At(1, 1, 14));
        var count = await _shop.StartAsync(await _shop.AddAreaAsync("过道 3"));
        var photo = StoreStockPhotoKeys.Create(StoreCode, At(1, 1));
        var request = new CreateStocktakeUnclaimedRequest { EntryId = "u1", Code = "mystery", Quantity = 3, PhotoKey = photo, Note = "货架最下层" };
        var created = (await _shop.Counts.AddUnclaimedAsync(Staff, count, request)).Data!;
        Assert.Equal(created, (await _shop.Counts.AddUnclaimedAsync(Staff, count, request)).Data);
        Assert.Equal(("pending", "过道 3", 3m, $"https://photos.test/{photo}", "Sam"), (
            created.Status, created.AreaName, created.Quantity!.Value, created.PhotoUrl, created.CreatedByName));
        // 别的店的照片编号、没填码的不收。
        foreach (var invalid in new CreateStocktakeUnclaimedRequest[]
        {
            new() { EntryId = "u2", Code = "x", PhotoKey = StoreStockPhotoKeys.Create(OtherStoreCode, At(1, 1)) },
            new() { EntryId = "u2", Code = "x", PhotoKey = photo.Replace(".jpg", new string('x', 200) + ".jpg") },
            new() { EntryId = "u2", Code = " " }, new() { Code = "x" },
        })
        {
            Assert.Equal(400, (await _shop.Counts.AddUnclaimedAsync(Staff, count, invalid)).StatusCode);
        }

        // 不影响提交；提交之后才补传的也收。
        await _shop.SaveAsync(count, Add("9P1", 1));
        Assert.Equal(1, (await _shop.ReviewAsync(count)).PendingUnclaimedCount);
        await _shop.SubmitAsync(count);
        Assert.True((await _shop.Counts.AddUnclaimedAsync(Staff, count, new() { EntryId = "u3", Code = "late" })).Success);

        var page = (await _shop.Queries.GetUnclaimedAsync(Manager, new StocktakeUnclaimedQuery { StoreCode = StoreCode, Status = "pending" })).Data!;
        Assert.Equal(["late", "mystery"], page.Items.Select(item => item.Code).Order());
        // 套装要选到子项；总部也能认领。
        Task<StoreInventoryResult<StocktakeUnclaimedDto>> ResolveAsync(ResolveStocktakeUnclaimedRequest body) =>
            _shop.Queries.ResolveUnclaimedAsync(HeadOffice, created.UnclaimedGuid, body);
        Assert.Equal(400, (await ResolveAsync(new() { Action = "claim", ProductCode = "SET" })).StatusCode);
        Assert.Equal(400, (await ResolveAsync(new() { Action = "claim", ProductCode = "???" })).StatusCode);
        var claimed = (await ResolveAsync(new() { Action = "claim", ProductCode = "SET", SetCodeId = children[1] })).Data!;
        Assert.Equal(("claimed", children[1], "Amy"), (claimed.Status, claimed.ClaimedItemNumber, claimed.ResolvedByName));
        Assert.Null(_data.Stock("SET", children[1]));
        Assert.Equal("dismissed", (await ResolveAsync(new() { Action = "dismiss" })).Data!.Status);
        Assert.Equal(1, (await _shop.Areas.GetOverviewAsync(Manager, StoreCode)).Data!.PendingUnclaimedCount);
    }

    // ---- 区域 ----

    [Fact]
    public async Task 区域_增删改排序_盘过的只停用不删_两个人进同一个区域接着同一张单()
    {
        _data.AddProduct("P1");
        await _shop.MoveToAsync(At(12, 10, 10));
        var a = await _shop.AddAreaAsync("过道 1");
        var b = await _shop.AddAreaAsync("过道 2");
        var c = await _shop.AddAreaAsync("后仓散货");
        var duplicate = await _shop.Areas.CreateAsync(Manager, new() { StoreCode = StoreCode, Name = " 过道 1 " });
        Assert.Equal((409, StoreInventoryErrorCodes.AreaNameExists), (duplicate.StatusCode, duplicate.ErrorCode));
        Assert.Equal(400, (await _shop.Areas.CreateAsync(Manager, new() { StoreCode = StoreCode, Name = " " })).StatusCode);
        Assert.Equal("过道 2B", (await _shop.Areas.UpdateAsync(Manager, b, new() { Name = "过道 2B" })).Data!.Name);
        Assert.Equal([c, a, b], (await _shop.Areas.SortAsync(Manager, new() { StoreCode = StoreCode, AreaGuids = [c, a] })).Data!.Select(area => area.AreaGuid));

        await _shop.CountAsync(a, ("9P1", 5m));
        var open = await _shop.StartAsync(b);
        Assert.Equal(open, await _shop.StartAsync(b, Staff));
        await _shop.MoveToAsync(At(1, 1, 10));
        var overview = (await _shop.Areas.GetOverviewAsync(Manager, StoreCode)).Data!;
        Assert.Equal((3, 0, 1, 2), (overview.AreaCount, overview.CountedAreaCountThisMonth, overview.OverdueAreaCount, overview.NeverCountedAreaCount));
        var counted = overview.Areas.Single(area => area.AreaGuid == a);
        Assert.Equal((22, 1, At(12, 10, 10)), (counted.DaysSinceCounted!.Value, counted.LastLineCount!.Value, counted.LastCountedAt!.Value));
        var ongoing = overview.Areas.Single(area => area.AreaGuid == b).OpenCount!;
        Assert.Equal((open, "Lily", 0), (ongoing.CountGuid, ongoing.CounterName, ongoing.LineCount));

        // 有没提交的单：不能删、不能停用。没盘过的真删，盘过的改成停用。
        Assert.Equal(StoreInventoryErrorCodes.AreaInUse, (await _shop.Areas.RemoveAsync(Manager, b)).ErrorCode);
        Assert.Equal(StoreInventoryErrorCodes.AreaInUse, (await _shop.Areas.UpdateAsync(Manager, b, new() { IsActive = false })).ErrorCode);
        Assert.True((await _shop.Areas.RemoveAsync(Manager, c)).Data!.Deleted);
        Assert.False((await _shop.Areas.RemoveAsync(Manager, a)).Data!.Deleted);
        Assert.Equal([(b, true), (a, false)], (await _shop.Areas.GetOverviewAsync(Manager, StoreCode)).Data!.Areas.Select(area => (area.AreaGuid, area.IsActive)));
        Assert.Equal(StoreInventoryErrorCodes.AreaNotFound, (await _shop.Counts.StartAsync(Manager, new() { StoreCode = StoreCode, AreaGuid = a })).ErrorCode);
        Assert.Equal(5m, Quantity("P1")); // 停用不改库存。
    }

    [Fact]
    public async Task 区域停用之后再盘别处_不带上它上次的数_重新启用要看停用期间盘没盘过()
    {
        _data.AddProduct("P1");
        await _shop.MoveToAsync(At(12, 20, 10));
        var old = await _shop.AddAreaAsync("过道 3");
        var other = await _shop.AddAreaAsync("过道 7");
        await _shop.CountAsync(old, ("9P1", 5m));

        // 停用又马上启用：当成没停用过，再盘别处照样带上它的 5 件。
        await _shop.MoveToAsync(At(12, 21, 10));
        await _shop.Areas.UpdateAsync(Manager, old, new() { IsActive = false });
        await _shop.Areas.UpdateAsync(Manager, old, new() { IsActive = true });
        await _shop.MoveToAsync(At(12, 22, 10));
        await _shop.CountAsync(other, ("9P1", 8m));
        Assert.Equal(13m, Quantity("P1"));

        // 停用之后盘别处：不再带上它。停用本身不改库存。
        await _shop.MoveToAsync(At(12, 23, 10));
        await _shop.Areas.UpdateAsync(Manager, old, new() { IsActive = false });
        await _shop.MoveToAsync(At(12, 24, 7));
        Assert.Equal(13m, Quantity("P1"));
        await _shop.CountAsync(other, ("9P1", 9m));
        Assert.Equal(9m, Quantity("P1"));

        // 停用期间盘过别处再启用，旧的 5 件不会回来；之后又停用一次，也不会因为停用时刻变了而回来。
        await _shop.MoveToAsync(At(12, 25, 10));
        await _shop.Areas.UpdateAsync(Manager, old, new() { IsActive = true });
        await _shop.MoveToAsync(At(12, 26, 7));
        Assert.Equal(9m, Quantity("P1"));
        await _shop.Areas.UpdateAsync(Manager, old, new() { IsActive = false });
        await _shop.MoveToAsync(At(12, 27, 7));
        Assert.Equal(9m, Quantity("P1"));
    }

    /// <summary>一个人点「停用」的同时另一个人点「开始盘点」，两边的检查都没看到对方，就会留下这样一张单。</summary>
    [Fact]
    public async Task 停用区域上留下的没提交的单_提交时拦住_重新启用就能提交_也能作废()
    {
        _data.AddProduct("P1");
        await _shop.MoveToAsync(At(1, 1, 14));
        var area = await _shop.AddAreaAsync("过道 3");
        var count = await _shop.StartAsync(area);
        await _shop.SaveAsync(count, Add("9P1", 5));
        var version = (await _shop.ReviewAsync(count)).Version;
        _data.Db.Updateable<StoreStockArea>().SetColumns(row => row.IsActive == false).Where(row => row.AreaGuid == area).ExecuteCommand();

        var blocked = await _shop.Submits.SubmitAsync(Manager, count, new() { Version = version });
        Assert.Equal((409, StoreInventoryErrorCodes.AreaNotFound), (blocked.StatusCode, blocked.ErrorCode));
        Assert.Null(_data.Stock("P1"));

        Assert.True((await _shop.Areas.UpdateAsync(Manager, area, new() { IsActive = true })).Success);
        await _shop.SubmitAsync(count);
        Assert.Equal(5m, Quantity("P1"));

        var other = await _shop.StartAsync(area);
        _data.Db.Updateable<StoreStockArea>().SetColumns(row => row.IsActive == false).Where(row => row.AreaGuid == area).ExecuteCommand();
        Assert.Equal("voided", (await _shop.Submits.VoidAsync(Manager, other, new())).Data!.Status);
    }

    // ---- 谁能做什么；没启用的店 ----

    [Fact]
    public async Task 没有盘点权限的只能看_仓库经理能建区域不能替分店盘()
    {
        await _shop.MoveToAsync(At(1, 1, 14));
        var viewer = StoreInventoryTestDatabase.Operator();
        var area = (await _shop.Areas.CreateAsync(HeadOffice, new() { StoreCode = StoreCode, Name = "过道 1" })).Data!.AreaGuid;
        var count = await _shop.StartAsync(area);

        foreach (var op in new[] { viewer, HeadOffice })
        {
            Assert.True((await _shop.Areas.GetOverviewAsync(op, StoreCode)).Success);
            Assert.True((await _shop.Counts.GetAsync(op, count)).Success);
            Assert.Equal(403, (await _shop.Counts.StartAsync(op, new() { StoreCode = StoreCode })).StatusCode);
            Assert.Equal(403, (await _shop.Counts.SaveEntriesAsync(op, count, new() { Entries = [Add("x", 1)] })).StatusCode);
            Assert.Equal(403, (await _shop.Submits.ReviewAsync(op, count)).StatusCode);
            Assert.Equal(403, (await _shop.Submits.SubmitAsync(op, count, new())).StatusCode);
            Assert.Equal(403, (await _shop.Submits.VoidAsync(op, count, new())).StatusCode);
        }
        Assert.Equal(403, (await _shop.Areas.CreateAsync(viewer, new() { StoreCode = StoreCode, Name = "过道 2" })).StatusCode);

        // 别的店的人：看不到这张单，也不说它存在。
        var outsider = StoreStocktakeScenario.Operator("u-bob", "Bob", OtherStoreCode);
        Assert.Equal(StoreInventoryErrorCodes.CountNotFound, (await _shop.Counts.GetAsync(outsider, count)).ErrorCode);
        Assert.Equal(StoreInventoryErrorCodes.CountNotFound, (await _shop.Counts.GetAsync(Manager, "nope")).ErrorCode);
        Assert.Equal(StoreInventoryErrorCodes.AreaNotFound, (await _shop.Areas.UpdateAsync(outsider, area, new() { Name = "x" })).ErrorCode);
    }

    [Fact]
    public async Task 没启用库存的店_盘点和登记的接口全部409_一行都不写()
    {
        _data.AddProduct("P1");
        var op = StoreStocktakeScenario.Operator("u-bob", "Bob", OtherStoreCode);
        // 关掉库存之前留下的区域和盘点单，关掉之后同样不给看、不给动。
        _data.Db.Insertable(new StoreStockArea { AreaGuid = "a", StoreCode = OtherStoreCode, Name = "过道 1", IsActive = true }).ExecuteCommand();
        _data.Db.Insertable(new StoreStockCount
        {
            CountGuid = "c", StoreCode = OtherStoreCode, AreaGuid = "a", Status = StoreStockCountStatuses.InProgress, CounterName = "Bob",
        }).ExecuteCommand();
        _data.Db.Insertable(new StoreStockAdjustment
        {
            AdjustmentGuid = "d", StoreCode = OtherStoreCode, MovementType = StoreStockMovementTypes.WriteOff, ProductCode = "P1", MovementGuid = "m",
        }).ExecuteCommand();

        var refused = new List<(int StatusCode, string? ErrorCode)>();
        void Record<T>(StoreInventoryResult<T> result) => refused.Add((result.StatusCode, result.ErrorCode));
        Record(await _shop.Areas.GetOverviewAsync(op, OtherStoreCode));
        Record(await _shop.Areas.CreateAsync(op, new() { StoreCode = OtherStoreCode, Name = "过道 2" }));
        Record(await _shop.Areas.UpdateAsync(op, "a", new() { Name = "x" }));
        Record(await _shop.Areas.RemoveAsync(op, "a"));
        Record(await _shop.Areas.SortAsync(op, new() { StoreCode = OtherStoreCode, AreaGuids = ["a"] }));
        Record(await _shop.Areas.GetThresholdsAsync(op, OtherStoreCode));
        Record(await _shop.Areas.SaveThresholdsAsync(HeadOffice, new() { StoreCode = OtherStoreCode, LargeQuantity = 5 }));
        Record(await _shop.Counts.StartAsync(op, new() { StoreCode = OtherStoreCode, AreaGuid = "a" }));
        Record(await _shop.Counts.GetAsync(op, "c"));
        Record(await _shop.Counts.LookupAsync(op, "c", "9P1"));
        Record(await _shop.Counts.GetSalesTodayAsync(op, OtherStoreCode, "P1", ""));
        Record(await _shop.Counts.SaveEntriesAsync(op, "c", new() { Entries = [Add("9P1", 1)] }));
        Record(await _shop.Counts.AddUnclaimedAsync(op, "c", new() { EntryId = "e", Code = "x" }));
        Record(await _shop.Submits.ReviewAsync(op, "c"));
        Record(await _shop.Submits.SubmitAsync(op, "c", new()));
        Record(await _shop.Submits.VoidAsync(op, "c", new()));
        Record(await _shop.Queries.GetCountsAsync(op, new() { StoreCode = OtherStoreCode }));
        Record(await _shop.Queries.GetUnclaimedAsync(op, new() { StoreCode = OtherStoreCode }));
        Record(await _shop.ForecastCheck.GetAsync(HeadOffice, new() { StoreCode = OtherStoreCode }));
        Record(await _shop.Adjustments.LookupAsync(op, OtherStoreCode, "9P1", null));
        Record(await _shop.Adjustments.CreateAsync(op, new()
        {
            StoreCode = OtherStoreCode, RequestId = "r", Kind = "write-off", ProductCode = "P1", Reason = "damaged", Items = [new() { Quantity = 1 }],
        }));
        Record(await _shop.Adjustments.UndoAsync(op, "d"));
        Record(await _shop.Adjustments.GetPageAsync(op, new() { StoreCode = OtherStoreCode }));
        Record(await _shop.Adjustments.GetSummaryAsync(op, new() { StoreCode = OtherStoreCode }));
        Record(await _shop.PhotoUploads.UploadAsync(op, OtherStoreCode, [1, 2, 3], CancellationToken.None));

        Assert.All(refused, item => Assert.Equal((409, StoreInventoryErrorCodes.NotEnabled), item));
        Assert.Empty(_data.Db.Queryable<StoreStock>().ToList());
        Assert.Empty(_data.Db.Queryable<StoreStockMovement>().ToList());
        Assert.Empty(_data.Db.Queryable<StoreStockCountLine>().ToList());
        Assert.Single(_data.Db.Queryable<StoreStockArea>().ToList());
        // 不选店的统计里也没有它。
        Assert.Empty((await _shop.Adjustments.GetSummaryAsync(op, new())).Data!.Rows);
    }

    [Fact]
    public async Task 盘点单列表_按店按区域按状态按日期_进行中的只给商品数()
    {
        _data.AddProduct("P1");
        await _shop.MoveToAsync(At(12, 28, 10));
        var a = await _shop.AddAreaAsync("过道 1");
        var b = await _shop.AddAreaAsync("过道 2");
        var first = await _shop.CountAsync(a, ("9P1", 5m));
        await _shop.MoveToAsync(At(12, 30, 10));
        var second = await _shop.CountAsync(b, ("9P1", 2m));
        await _shop.MoveToAsync(At(1, 1, 10));
        var open = await _shop.StartAsync(a);
        await _shop.SaveAsync(open, Add("9P1", 1));

        async Task<string[]> ListAsync(StocktakeCountQuery query)
        {
            query.StoreCode = StoreCode;
            return (await _shop.Queries.GetCountsAsync(Manager, query)).Data!.Items.Select(item => item.CountGuid).ToArray();
        }
        Assert.Equal([open, second, first], await ListAsync(new()));
        Assert.Equal([open, first], await ListAsync(new() { AreaGuid = a }));
        Assert.Equal([second, first], await ListAsync(new() { Status = "submitted" }));
        Assert.Equal([second], await ListAsync(new() { From = new DateOnly(2026, 12, 29), To = new DateOnly(2026, 12, 31) }));
        Assert.Equal([second], await ListAsync(new() { Page = 2, PageSize = 1 }));
        Assert.Equal(400, (await _shop.Queries.GetCountsAsync(Manager, new() { StoreCode = StoreCode, Status = "done" })).StatusCode);
        var items = (await _shop.Queries.GetCountsAsync(Manager, new() { StoreCode = StoreCode })).Data!.Items;
        Assert.Equal((1, null), (items[0].LineCount, items[0].Totals));
        Assert.Equal((1, 2m), (items[1].Totals!.OverCount, items[1].Totals!.OverQuantity));
    }
}

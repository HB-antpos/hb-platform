using BlazorApp.Api.Features.StoreInventory;
using BlazorApp.Api.Features.StoreInventory.Stocktake;
using BlazorApp.Shared.Models;
using Xunit;
using static BlazorApp.Api.Tests.StoreInventoryTestDatabase;
using static BlazorApp.Api.Tests.StoreStocktakeScenario;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 盘过之后，更早的事情又变了：改单重新入库、货退回去了才撤销、调货撤回、晚盘的先提交、作废更早的一张。
/// 实盘数是那一刻的事实，这些都不能让它多算或少算一遍；存下来的差异、合计、流水也要跟着对。
/// 1013 启用日 2026-12-15；启用前的进货单只参与预测，不用入库。
/// </summary>
public sealed class StoreStocktakeAfterwardsTests : IDisposable
{
    private readonly StoreInventoryTestDatabase _data = new();
    private readonly StoreStocktakeScenario _shop;

    public StoreStocktakeAfterwardsTests()
    {
        _data.AddScheduledTaskTables();
        _shop = new StoreStocktakeScenario(_data);
        _data.Enable(calculated: false);
    }

    public void Dispose() => _data.Dispose();

    private static DateTime At(int month, int day, int hour = 0, int minute = 0) => new(month >= 7 ? 2026 : 2027, month, day, hour, minute, 0);

    private decimal Quantity(string productCode, string setCodeId = "") => _data.Stock(productCode, setCodeId)!.Quantity;

    private async Task ReceiveAsync(string type, string guid)
    {
        var received = await _data.ReceiveAsync(type, guid);
        Assert.True(received.Success, received.Message);
    }

    private async Task UndoAsync(string type, string guid, string reason)
    {
        var undone = await _data.Receipts.UndoAsync(StoreInventoryTestDatabase.Operator(), type, guid, new UndoReceiptRequest { Reason = reason });
        Assert.True(undone.Success, undone.Message);
    }

    private void FillInboundDate(string invoice, DateTime date) =>
        _data.Db.Updateable<StoreLocalSupplierInvoice>()
            .SetColumns(row => row.InboundDate == date).Where(row => row.InvoiceGUID == invoice).ExecuteCommand();

    /// <summary>几个商品启用前就各有几件，都没盘过。</summary>
    private void AddProductsWithStock(decimal quantity, params string[] productCodes)
    {
        foreach (var productCode in productCodes)
        {
            _data.AddProduct(productCode);
        }
        _data.AddInvoice(At(11, 20), productCodes.Select(productCode => ((string?)productCode, quantity)));
    }

    // ---- 撤销入库、重新入库 ----

    [Fact]
    public async Task 数量录错_撤销改好再入_照原来那一刻算_中间盘过的不会把这批货再加一遍()
    {
        AddProductsWithStock(14, "P1", "P2");
        _data.AddProduct("NEW");
        // 实到 20 件，单子录成 24。
        var invoice = _data.AddInvoice(At(12, 27), [("P1", 24m), ("P2", 24m)]);
        await _shop.MoveToAsync(At(12, 28, 10));
        await ReceiveAsync("invoice", invoice);
        Assert.Equal((38m, 38m), (Quantity("P1"), Quantity("P2")));
        await _shop.MoveToAsync(At(12, 29, 10));
        await _shop.CountAsync(await _shop.AddAreaAsync("过道 3"), ("9P1", 34m));

        // 撤销只是把记录改对：盘过的实盘数本来就是对的，不动；没盘过的减回去。
        await _shop.MoveToAsync(At(12, 30, 10));
        await UndoAsync("invoice", invoice, "wrong-quantity");
        Assert.Equal((34m, 14m), (Quantity("P1"), Quantity("P2")));
        _data.Db.Updateable<StoreLocalSupplierInvoiceDetails>()
            .SetColumns(row => row.Quantity == 20m).Where(row => row.InvoiceGUID == invoice).ExecuteCommand();
        _data.AddInvoiceLine(invoice, "NEW", 5); // 改单时补的一行，货也是那天一起到的。
        await ReceiveAsync("invoice", invoice);

        Assert.Equal((34m, 34m, 5m), (Quantity("P1"), Quantity("P2"), Quantity("NEW")));
        var active = _data.Movements(invoice).Where(row => !row.IsReversal && !row.IsReversed).ToList();
        Assert.Equal(3, active.Count);
        Assert.All(active, row => Assert.Equal(At(12, 28, 10), row.EffectiveAt));
        Assert.Equal(At(12, 28), _data.Invoice(invoice).InboundDate);
        await _shop.MoveToAsync(At(12, 31, 7));
        Assert.Equal((34m, 34m, 5m), (Quantity("P1"), Quantity("P2"), Quantity("NEW")));

        // 撤销之后人另外填了入库日期的，以填的为准。
        await UndoAsync("invoice", invoice, "wrong-quantity");
        FillInboundDate(invoice, At(12, 30));
        await ReceiveAsync("invoice", invoice);
        Assert.Equal((54m, 34m, 5m), (Quantity("P1"), Quantity("P2"), Quantity("NEW")));
    }

    [Theory]
    [InlineData(12, 30, 1, 5)] // 没人动过，预填的那天还没到
    [InlineData(1, 6, 1, 5)] // 没人动过，预填的那天已经过了
    [InlineData(12, 30, 1, 8)] // 又改成另一个以后的日期：货早就到了，那不是到货的日子
    [InlineData(12, 30, 12, 28)] // 改成货真到的那天
    public async Task 入库日期预填的是以后某天_货提前到了_撤销改好再入_也照原来那一刻算(int redoMonth, int redoDay, int month, int day)
    {
        AddProductsWithStock(14, "P1");
        var invoice = _data.AddInvoice(At(12, 27), [("P1", 24m)], inboundDate: At(1, 5));
        await _shop.MoveToAsync(At(12, 28, 10));
        await ReceiveAsync("invoice", invoice);
        await _shop.MoveToAsync(At(12, 29, 10));
        await _shop.CountAsync(await _shop.AddAreaAsync("过道 3"), ("9P1", 38m));

        // 撤销把入库日期还原成预填的那一天：和入库那一刻对不上，但不是人另填的。
        await _shop.MoveToAsync(At(redoMonth, redoDay, 10));
        await UndoAsync("invoice", invoice, "wrong-quantity");
        Assert.Equal(At(1, 5), _data.Invoice(invoice).InboundDate);
        FillInboundDate(invoice, At(month, day));
        await ReceiveAsync("invoice", invoice);
        Assert.Equal(38m, Quantity("P1"));
        Assert.Equal(At(12, 28, 10), _data.Movements(invoice).Single(row => !row.IsReversal && !row.IsReversed).EffectiveAt);
        Assert.Equal(At(12, 28), _data.Invoice(invoice).InboundDate);

        // 人另外填了一个到货的日子，还是以填的为准。
        await _shop.MoveToAsync(At(redoMonth, redoDay, 11));
        await UndoAsync("invoice", invoice, "wrong-quantity");
        FillInboundDate(invoice, At(12, 30));
        await ReceiveAsync("invoice", invoice);
        Assert.Equal(62m, Quantity("P1"));
    }

    [Fact]
    public async Task 点错单撤销的_货后来真到了_从再点的那一刻算()
    {
        AddProductsWithStock(14, "P1");
        var invoice = _data.AddInvoice(At(12, 27), [("P1", 24m)]);
        await _shop.MoveToAsync(At(12, 28, 10));
        await ReceiveAsync("invoice", invoice);
        await _shop.MoveToAsync(At(12, 29, 10));
        await _shop.CountAsync(await _shop.AddAreaAsync("过道 3"), ("9P1", 14m));
        _shop.SetClock(At(12, 29, 11));
        await UndoAsync("invoice", invoice, "wrong-document");
        Assert.Equal(14m, Quantity("P1"));

        await _shop.MoveToAsync(At(12, 31, 10));
        await ReceiveAsync("invoice", invoice);
        Assert.Equal(38m, Quantity("P1"));
        Assert.Equal(At(12, 31), _data.Invoice(invoice).InboundDate);
    }

    [Fact]
    public async Task 分几次签收的订单_撤销改好再入_每一行照自己原来到的那一刻()
    {
        AddProductsWithStock(10, "P1", "P2");
        var order = _data.AddOrder(At(12, 27), [("P1", 24m, 24m), ("P2", 24m, 24m)]);
        await _shop.MoveToAsync(At(12, 28, 10));
        await ReceiveAsync("order", order);
        // 好比 P2 那箱第二天下午才签收。
        var later = At(12, 29, 15);
        _data.Db.Updateable<StoreStockMovement>()
            .SetColumns(row => row.EffectiveAt == later).Where(row => row.SourceGuid == order && row.ProductCode == "P2").ExecuteCommand();
        await _shop.MoveToAsync(At(12, 29, 10));
        await _shop.CountAsync(await _shop.AddAreaAsync("过道 3"), ("9P1", 30m), ("9P2", 10m));

        await _shop.MoveToAsync(At(12, 30, 10));
        await UndoAsync("order", order, "wrong-quantity");
        _data.Db.Updateable<WareHouseOrderDetails>().SetColumns(row => row.AllocQuantity == 20m).Where(row => row.OrderGUID == order).ExecuteCommand();
        await ReceiveAsync("order", order);

        // P1 盘之前就到了，不再加；P2 盘之后才到，加上。
        Assert.Equal((30m, 30m), (Quantity("P1"), Quantity("P2")));
    }

    [Fact]
    public async Task 货退回去了才撤销入库_盘过的在退的那一刻减掉_没盘过的当没到过()
    {
        AddProductsWithStock(10, "盘前到", "盘后到", "退完再盘", "没盘过");
        string[] products = ["盘前到", "盘后到", "退完再盘", "没盘过"];
        var area = await _shop.AddAreaAsync("过道 3");
        await _shop.MoveToAsync(At(12, 27, 10));
        await _shop.CountAsync(area, ("9盘后到", 10m));
        var invoice = _data.AddInvoice(At(12, 27), products.Select(product => ((string?)product, 24m)));
        await _shop.MoveToAsync(At(12, 28, 10));
        await ReceiveAsync("invoice", invoice);
        await _shop.MoveToAsync(At(12, 29, 10));
        await _shop.CountAsync(area, ("9盘前到", 34m));
        Assert.All(products, product => Assert.Equal(34m, Quantity(product)));

        await _shop.MoveToAsync(At(12, 30, 10));
        await UndoAsync("invoice", invoice, "goods-returned");
        Assert.All(products, product => Assert.Equal(10m, Quantity(product)));
        // 「怎么算出来的」看得到是什么时候走的；旁边的预测照旧当没到过。
        var steps = Assert.Single((await _shop.Stocks.GetDetailAsync(Manager, StoreCode, "盘前到")).Data!.Explanations).Steps;
        Assert.Equal([("count", 34m), ("out", 10m)], steps.Select(step => (step.Kind, step.Balance)));
        Assert.Equal(10m, _data.Stock("盘前到")!.PredictedQuantity);

        // 下次盘点，系统里的数也是减过的。
        await _shop.MoveToAsync(At(12, 31, 10));
        var count = await _shop.CountAsync(area, ("9盘前到", 10m), ("9盘后到", 10m), ("9退完再盘", 10m));
        Assert.All(products.Take(3), product => Assert.Equal(0m, _shop.Line(count, product).Difference));
        Assert.All(products, product => Assert.Equal(10m, Quantity(product)));

        // 后来又送来了，从再点的那一刻算。
        _shop.SetClock(At(12, 31, 15));
        await ReceiveAsync("invoice", invoice);
        Assert.All(products, product => Assert.Equal(34m, Quantity(product)));
        await _shop.MoveToAsync(At(1, 1, 7));
        Assert.All(products, product => Assert.Equal(34m, Quantity(product)));
    }

    [Fact]
    public async Task 调货撤回_盘过的在撤回的那一刻加减_没盘过的当没调过()
    {
        AddProductsWithStock(44, "OUT", "OUT2");
        AddProductsWithStock(24, "IN", "IN2");
        StoreStockMovement Transfer(string productCode, int type, decimal quantity) => new()
        {
            MovementGuid = $"{productCode}-transfer",
            BatchGuid = "transfer",
            StoreCode = StoreCode,
            ProductCode = productCode,
            MovementType = type,
            Quantity = quantity,
            OccurredAtUtc = At(12, 28, 10),
            EffectiveAt = At(12, 28, 10),
            SourceGuid = "carton-1",
            Method = StoreStockReceiveMethods.Manual,
        };
        List<StoreStockMovement> transfers =
        [
            Transfer("OUT", StoreStockMovementTypes.TransferOut, -10), Transfer("OUT2", StoreStockMovementTypes.TransferOut, -10),
            Transfer("IN", StoreStockMovementTypes.TransferIn, 10), Transfer("IN2", StoreStockMovementTypes.TransferIn, 10),
        ];
        await StoreStockMovementWriter.InsertAsync(_data.Db, transfers);
        await _shop.MoveToAsync(At(12, 29, 10));
        // 发出去的 10 件数不到，签收进来的 10 件数得到。
        await _shop.CountAsync(await _shop.AddAreaAsync("过道 3"), ("9OUT", 34m), ("9IN", 34m));
        Assert.Equal((34m, 34m, 34m, 34m), (Quantity("OUT"), Quantity("OUT2"), Quantity("IN"), Quantity("IN2")));

        await StoreStockMovementWriter.ReverseAsync(
            _data.Db, transfers, "transfer-undone", null, Manager, At(12, 29, 23), At(12, 30, 10));
        await _shop.MoveToAsync(At(12, 31, 7));
        Assert.Equal((44m, 44m, 24m, 24m), (Quantity("OUT"), Quantity("OUT2"), Quantity("IN"), Quantity("IN2")));
    }

    [Fact]
    public async Task 入库日期填的就是今天_按点的那一刻算_当天先盘后到的货加得进去()
    {
        AddProductsWithStock(5, "P1");
        await _shop.MoveToAsync(At(12, 30, 10));
        await _shop.CountAsync(await _shop.AddAreaAsync("过道 3"), ("9P1", 5m));
        var today = _data.AddInvoice(At(12, 29), [("P1", 24m)], inboundDate: At(12, 30));
        var yesterday = _data.AddInvoice(At(12, 29), [("P1", 7m)], inboundDate: At(12, 29));
        _shop.SetClock(At(12, 30, 14));

        await ReceiveAsync("invoice", today);
        Assert.Equal(29m, Quantity("P1"));
        Assert.Equal(At(12, 30), _data.Invoice(today).InboundDate);
        // 填的是昨天：盘点时已经在货架上，不再加。
        await ReceiveAsync("invoice", yesterday);
        Assert.Equal(29m, Quantity("P1"));
    }

    // ---- 晚盘的先提交、作废更早的一张 ----

    [Fact]
    public async Task 两个人同时盘两个过道_晚盘的先提交_两张单的差异合计流水都对_作废早的那张也跟着改()
    {
        AddProductsWithStock(12, "P1", "P2");
        await _shop.MoveToAsync(At(12, 30, 10, 5));
        var (aisle3, aisle7) = (await _shop.AddAreaAsync("过道 3"), await _shop.AddAreaAsync("过道 7"));
        var early = await _shop.StartAsync(aisle3);
        await _shop.SaveAsync(early, Add("9P1", 8));
        _shop.SetClock(At(12, 30, 10, 20));
        var late = await _shop.StartAsync(aisle7);
        await _shop.SaveAsync(late, Add("9P1", 4), Add("9P2", 12));
        await _shop.SubmitAsync(late);
        // 先提交的这张还不知道过道 3 也有：看起来少了 8 件。
        void AssertLateAlone()
        {
            var line = _shop.Line(late, "P1");
            Assert.Equal((4m, 12m, -8m, true, (decimal?)0m, null), (
                line.CountedQuantity!.Value, line.SystemQuantity!.Value, line.Difference!.Value, line.IsLarge, line.OtherAreaQuantity, line.OtherAreaDetail));
            Assert.Equal((4m, -8m), (Quantity("P1"), MovementOf(late, "P1")));
        }
        AssertLateAlone();

        // 早盘的后提交：核对时看到的是 10:05 那一刻的情形，不受后面那次影响。
        _shop.SetClock(At(12, 30, 10, 30));
        var review = Assert.Single((await _shop.ReviewAsync(early)).Lines).Result!;
        Assert.Equal((8m, 12m, "predicted", -4m), (review.CountedQuantity, review.SystemQuantity!.Value, review.SystemSource, review.Difference!.Value));
        var submitted = await _shop.SubmitAsync(early);
        Assert.Equal((1, 4m, 0), (submitted.Totals!.ShortCount, submitted.Totals.ShortQuantity, submitted.Totals.OverCount));

        // 后面那张跟着改：加上过道 3 的 8 件是 12，当时系统里已经是 8。两张加起来正好没差。
        var changed = (await _shop.Counts.GetAsync(Manager, late)).Data!;
        var result = changed.Lines.Single(line => line.ProductCode == "P1").Result!;
        Assert.Equal((12m, 8m, 8m, "counted", At(12, 30, 10, 5), 4m, 12m), (
            result.CountedQuantity, result.OtherAreaQuantity, result.SystemQuantity!.Value, result.SystemSource, result.SystemCountedAt!.Value,
            result.Difference!.Value, result.PredictedQuantity!.Value));
        Assert.Equal("过道 3", Assert.Single(result.OtherAreas).AreaName);
        Assert.Equal((2, 1, 1, 4m, 0, 1), (
            changed.Count.LineCount, changed.Count.Totals!.MatchedCount, changed.Count.Totals.OverCount, changed.Count.Totals.OverQuantity,
            changed.Count.Totals.ShortCount, changed.Count.Totals.LargeCount));
        Assert.Equal((12m, -4m, 4m, 0m), (Quantity("P1"), MovementOf(early, "P1"), MovementOf(late, "P1"), MovementOf(late, "P2")));
        // 预测校验拿的是改过的实盘数：预测 12、实盘 12。
        var check = (await _shop.ForecastCheck.GetAsync(HeadOffice, new() { StoreCode = StoreCode })).Data!;
        Assert.Equal((2, 2), (check.ComparedCount, check.WithinCount));

        // 作废早的那张：后面那张回到它自己单独盘的样子。
        var voided = await _shop.Submits.VoidAsync(Manager, early, new VoidStocktakeRequest { Status = "submitted" });
        Assert.True(voided.Success, voided.Message);
        AssertLateAlone();
        var alone = (await _shop.Counts.GetAsync(Manager, late)).Data!.Count;
        Assert.Equal((1, 8m, 0), (alone.Totals!.ShortCount, alone.Totals.ShortQuantity, alone.Totals.OverCount));
        // 只差一件、别的行没动过的时刻不会被改。
        await _shop.MoveToAsync(At(12, 31, 7));
        AssertLateAlone();
    }

    [Fact]
    public async Task 隔两天再盘两个过道_晚盘的先提交_早盘的那张照它那一刻还作数的区域算()
    {
        AddProductsWithStock(15, "P1");
        await _shop.MoveToAsync(At(12, 28, 10));
        var (aisle3, aisle7) = (await _shop.AddAreaAsync("过道 3"), await _shop.AddAreaAsync("过道 7"));
        await _shop.CountAsync(aisle7, ("9P1", 5m));
        _shop.SetClock(At(12, 28, 11));
        await _shop.CountAsync(aisle3, ("9P1", 10m));
        Assert.Equal(15m, Quantity("P1"));
        _shop.Sell("P1", At(12, 29, 12), 6);

        await _shop.MoveToAsync(At(12, 30, 10));
        var early = await _shop.StartAsync(aisle3);
        await _shop.SaveAsync(early, Add("9P1", 8));
        _shop.SetClock(At(12, 30, 14));
        var late = await _shop.CountAsync(aisle7, ("9P1", 4m));
        _shop.SetClock(At(12, 30, 15));
        var review = Assert.Single((await _shop.ReviewAsync(early)).Lines).Result!;
        // 10 点那一刻：系统 15 − 6 = 9；过道 7 周一那 5 件先卖光了，只剩过道 3 的 8 件。
        Assert.Equal((8m, 0m, 9m, -1m), (
            review.CountedQuantity, review.OtherAreaQuantity, review.SystemQuantity!.Value, review.Difference!.Value));
        Assert.Equal(("过道 7", 5m, 5m), (review.OtherAreas.Single().AreaName, review.OtherAreas.Single().CountedQuantity, review.OtherAreas.Single().SoldQuantity));
        await _shop.SubmitAsync(early);

        Assert.Equal(12m, Quantity("P1"));
        Assert.Equal((9m, -1m), (_shop.Line(early, "P1").SystemQuantity!.Value, _shop.Line(early, "P1").Difference!.Value));
        Assert.Equal((8m, 4m), (_shop.Line(late, "P1").SystemQuantity!.Value, _shop.Line(late, "P1").Difference!.Value));
    }

    // ---- 盘点当天的退货、套装记 0 ----

    [Fact]
    public async Task 盘点当天有退货_盘点之后退的加回来_之前退的不管()
    {
        AddProductsWithStock(20, "P1");
        _shop.Sell("P1", At(12, 30, 9), 3);
        _shop.Sell("P1", At(12, 30, 9, 30), -1);
        await _shop.MoveToAsync(At(12, 30, 10));
        await _shop.CountAsync(await _shop.AddAreaAsync("过道 3"), ("9P1", 12m));
        _shop.Sell("P1", At(12, 30, 11), -2);
        await _shop.MoveToAsync(At(12, 30, 11, 30));
        Assert.Equal(14m, Quantity("P1"));
        _shop.Sell("P1", At(12, 30, 12), 1);
        await _shop.MoveToAsync(At(12, 31, 7));
        Assert.Equal(13m, Quantity("P1"));
    }

    [Fact]
    public async Task 套装记0_货架上是0_箱里的按子项照样算进去()
    {
        _data.AddProduct("SET", barcode: "main", productType: 1);
        var children = _data.AddSetChildren("SET", 1, "small", "big");
        _shop.AddStoredCarton([("SET", 6)], childQuantities: $"{{\"{children[0]}\":2}}");
        await _shop.MoveToAsync(At(12, 28, 10));
        var area = await _shop.AddAreaAsync("过道 3");
        await _shop.CountAsync(area, ("small", 4m), ("big", 9m));
        await _shop.MoveToAsync(At(12, 30, 10));
        var count = await _shop.StartAsync(area);
        await _shop.SaveAsync(count, Add("big", 7));
        await _shop.SubmitAsync(count, "SET");

        // 6 件里 2 件是单独的小号、4 件是整套：小号 6 件，大号 4 件。
        Assert.Equal((6m, 11m), (Quantity("SET", children[0]), Quantity("SET", children[1])));
        var line = _shop.Line(count, "SET", children[0]);
        Assert.Equal((0m, 6m, 1, true), (line.ShelfQuantity, line.BoxQuantity, line.BoxCount, line.IsZeroFill));
    }

    private decimal MovementOf(string countGuid, string productCode) =>
        _data.Movements(countGuid).Single(row => row.ProductCode == productCode && !row.IsReversal).Quantity;
}

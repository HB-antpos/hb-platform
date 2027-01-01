using System.Globalization;
using BlazorApp.Api.Features.Packing;
using BlazorApp.Api.Features.StoreInventory;
using BlazorApp.Shared.Models;
using Xunit;
using static BlazorApp.Api.Tests.StoreInventoryTestDatabase;

namespace BlazorApp.Api.Tests;

/// <summary>入库、撤销入库、签收自动入库、超期自动入库：流水、单据状态、库存三处一起对。</summary>
public sealed class StoreInventoryReceiptTests : IDisposable
{
    private readonly StoreInventoryTestDatabase _data = new();

    public void Dispose() => _data.Dispose();

    private static DateTime Day(int month, int day) => new(month >= 7 ? 2026 : 2027, month, day);

    private Task<StoreInventoryResult<ReceiptOutcomeDto>> ReceiveAsync(string type, string guid, params ReceiveLineRequest[] lines) =>
        _data.ReceiveAsync(type, guid, lines);

    private Task<StoreInventoryResult<ReceiptOutcomeDto>> UndoAsync(string type, string guid, string reason = "wrong-quantity") =>
        _data.Receipts.UndoAsync(Operator(), type, guid, new UndoReceiptRequest { Reason = reason });

    private static T Success<T>(StoreInventoryResult<T> result)
    {
        Assert.True(result.Success, $"{result.ErrorCode} {result.Message}");
        return result.Data!;
    }

    // ---- 新店模式：从 0 累加 ----

    [Fact]
    public async Task 新店_40行订单入库_每个商品加上实发数_撤销后减回去并留下正反两条流水()
    {
        _data.Enable(Day(12, 20), isNewStore: true);
        var products = Enumerable.Range(1, 40).Select(number => _data.AddProduct($"P{number:000}")).ToList();
        // 实发数和订货数不一样时按实发数；没有实发数的按订货数。
        var order = _data.AddOrder(Day(12, 30), products.Select((code, index) =>
            (code, 24m, index == 0 ? null : (decimal?)(index + 1))));

        var received = Success(await ReceiveAsync("order", order));

        Assert.Equal(("received", 40, 24m + Enumerable.Range(2, 39).Sum()), (received.Status, received.LineCount, received.Quantity));
        Assert.Equal(24m, _data.Stock("P001")!.Quantity);
        Assert.Equal(40m, _data.Stock("P040")!.Quantity);
        Assert.Equal(StoreStockSources.Accumulated, _data.Stock("P040")!.Source);
        Assert.Equal(InboundStatuses.Received, _data.Order(order).InboundStatus);

        // 再点一次不会重复加。
        Assert.Equal(StoreInventoryErrorCodes.DocumentAlreadyReceived, (await ReceiveAsync("order", order)).ErrorCode);
        Assert.Equal(40m, _data.Stock("P040")!.Quantity);

        var undone = Success(await UndoAsync("order", order, "wrong-document"));

        Assert.Equal(("pending", 40, -received.Quantity), (undone.Status, undone.LineCount, undone.Quantity));
        Assert.Equal(0m, _data.Stock("P040")!.Quantity);
        Assert.Equal(InboundStatuses.NotReceived, _data.Order(order).InboundStatus);
        var movements = _data.Movements(order).Where(movement => movement.ProductCode == "P040").ToList();
        var original = Assert.Single(movements, movement => !movement.IsReversal);
        var reversal = Assert.Single(movements, movement => movement.IsReversal);
        Assert.True(original.IsReversed);
        Assert.Equal((-40m, original.MovementGuid, "wrong-document"), (reversal.Quantity, reversal.ReversesMovementGuid, reversal.Reason));

        // 改好之后还能再入一次。
        Success(await ReceiveAsync("order", order));
        Assert.Equal(40m, _data.Stock("P040")!.Quantity);
    }

    [Fact]
    public async Task 新店_进货单和订单都从零累加_卖超显示负数不归零()
    {
        _data.Enable(Day(12, 20), isNewStore: true);
        _data.AddProduct("P1");
        _data.AddDailySales("P1", Day(12, 28), 5);
        var invoice = _data.AddInvoice(Day(12, 29), [("P1", 3m)]);

        Success(await ReceiveAsync("invoice", invoice));

        var stock = _data.Stock("P1")!;
        Assert.Equal((-2m, true), (stock.Quantity, stock.IsOversold));
    }

    // ---- 套装、多码、只有一个子项 ----

    [Fact]
    public async Task 套装_3个子项入库12套_每个子项各加12_主商品不记()
    {
        _data.Enable(Day(12, 20), isNewStore: true);
        _data.AddProduct("SET", productType: 1);
        var children = _data.AddSetChildren("SET", 1, "c1", "c2", "c3");
        var order = _data.AddOrder(Day(12, 30), [("SET", 12m, 12m)]);

        var received = Success(await ReceiveAsync("order", order));

        Assert.Equal((1, 36m), (received.LineCount, received.Quantity));
        Assert.All(children, child => Assert.Equal(12m, _data.Stock("SET", child)!.Quantity));
        Assert.Null(_data.Stock("SET"));
    }

    [Fact]
    public async Task 套装_进货单行写的是某个子项的码_只加那个子项()
    {
        _data.Enable(Day(12, 20), isNewStore: true);
        _data.AddProduct("SET", productType: 1);
        var children = _data.AddSetChildren("SET", 1, "c1", "c2", "c3");
        var invoice = _data.AddInvoice(Day(12, 30), []);
        _data.AddInvoiceLine(invoice, "SET", 5m, barcode: "c2");

        Success(await ReceiveAsync("invoice", invoice));

        Assert.Null(_data.Stock("SET", children[0]));
        Assert.Equal(5m, _data.Stock("SET", children[1])!.Quantity);
        Assert.Null(_data.Stock("SET", children[2]));
    }

    [Fact]
    public async Task 套装_核对实收可以逐个子项改()
    {
        _data.Enable(Day(12, 20), isNewStore: true);
        _data.AddProduct("SET", productType: 1);
        var children = _data.AddSetChildren("SET", 1, "c1", "c2");
        var invoice = _data.AddInvoice(Day(12, 30), [("SET", 12m)]);
        var line = Assert.Single(_data.InvoiceLines(invoice)).DetailGUID;

        Success(await ReceiveAsync("invoice", invoice, new ReceiveLineRequest
        {
            LineGuid = line,
            Children = [new ReceiveChildRequest { SetCodeId = children[1], Quantity = 11m }],
        }));

        Assert.Equal(12m, _data.Stock("SET", children[0])!.Quantity);
        Assert.Equal(11m, _data.Stock("SET", children[1])!.Quantity);
    }

    [Fact]
    public async Task 多码商品和只有一个子项的套装_都只有主商品一个库存()
    {
        _data.Enable(Day(12, 20), isNewStore: true);
        _data.AddProduct("MULTI", productType: 2);
        _data.AddSetChildren("MULTI", 2, "m1", "m2", "m3");
        _data.AddProduct("ONE", productType: 1);
        _data.AddSetChildren("ONE", 1, "o1");
        var invoice = _data.AddInvoice(Day(12, 30), []);
        _data.AddInvoiceLine(invoice, "MULTI", 6m, barcode: "m1");
        _data.AddInvoiceLine(invoice, "MULTI", 4m, barcode: "m3");
        _data.AddInvoiceLine(invoice, "ONE", 7m, barcode: "o1");

        Success(await ReceiveAsync("invoice", invoice));

        Assert.Equal(10m, _data.Stock("MULTI")!.Quantity);
        Assert.Equal(7m, _data.Stock("ONE")!.Quantity);
        Assert.Equal(2, _data.Db.Queryable<StoreStock>().Count());
    }

    // ---- 核对实收、没匹配的行 ----

    [Fact]
    public async Task 逐行改实收_改成0的记一笔0_以后不会再补()
    {
        _data.Enable(Day(12, 20), isNewStore: true);
        _data.AddProduct("P1");
        _data.AddProduct("P2");
        var invoice = _data.AddInvoice(Day(12, 30), [("P1", 10m), ("P2", 10m), (null, 3m)]);
        var lines = _data.InvoiceLines(invoice).ToDictionary(line => line.ProductCode ?? "", line => line.DetailGUID);

        var first = Success(await ReceiveAsync(
            "invoice", invoice,
            new ReceiveLineRequest { LineGuid = lines["P1"], Quantity = 8m },
            new ReceiveLineRequest { LineGuid = lines["P2"], Quantity = 0m }));

        Assert.Equal(("partial", 1), (first.Status, first.UnmatchedCount));
        Assert.Equal(8m, _data.Stock("P1")!.Quantity);
        Assert.Equal(0m, _data.Stock("P2")!.Quantity);
        var movement = Assert.Single(_data.Movements(invoice), row => row.ProductCode == "P1");
        Assert.Equal((8m, 10m), (movement.Quantity, movement.DocumentQuantity));
    }

    [Theory]
    [InlineData(-1)]
    [InlineData(1.005)]
    public async Task 实收数量不对_整张单都不入库(double quantity)
    {
        _data.Enable(Day(12, 20), isNewStore: true);
        _data.AddProduct("P1");
        var invoice = _data.AddInvoice(Day(12, 30), [("P1", 10m)]);

        var result = await ReceiveAsync("invoice", invoice, new ReceiveLineRequest
        {
            LineGuid = _data.InvoiceLines(invoice)[0].DetailGUID,
            Quantity = (decimal)quantity,
        });

        Assert.Equal(StoreInventoryErrorCodes.InvalidRequest, result.ErrorCode);
        Assert.Empty(_data.Movements(invoice));
        Assert.Equal(InboundStatuses.NotReceived, _data.Invoice(invoice).InboundStatus);
    }

    [Fact]
    public async Task 没匹配到商品的行不入库_匹配好之后再点一次只补那一行()
    {
        _data.Enable(Day(12, 20), isNewStore: true);
        _data.AddProduct("P1");
        _data.AddProduct("P2");
        var invoice = _data.AddInvoice(Day(12, 28), [("P1", 10m), (null, 6m)]);

        var first = Success(await ReceiveAsync("invoice", invoice));
        Assert.Equal(("partial", 1, 1), (first.Status, first.LineCount, first.UnmatchedCount));
        Assert.Equal(Today, _data.Invoice(invoice).InboundDate);
        // 还没匹配好就再点：没有东西可以入库。
        Assert.Equal(StoreInventoryErrorCodes.NothingToReceive, (await ReceiveAsync("invoice", invoice)).ErrorCode);

        _data.Db.Updateable<StoreLocalSupplierInvoiceDetails>()
            .SetColumns(line => line.ProductCode == "P2")
            .Where(line => line.InvoiceGUID == invoice && line.ProductCode == null)
            .ExecuteCommand();
        _data.Clock.Now = _data.Clock.Now.AddDays(3);
        var second = Success(await ReceiveAsync("invoice", invoice));

        Assert.Equal(("received", 1, 6m), (second.Status, second.LineCount, second.Quantity));
        Assert.Equal(10m, _data.Stock("P1")!.Quantity);
        Assert.Equal(6m, _data.Stock("P2")!.Quantity);
        // 货是一起到的：入库日期、起算时间都跟第一次。
        Assert.Equal(Today, _data.Invoice(invoice).InboundDate);
        Assert.Single(_data.Movements(invoice).Select(movement => movement.EffectiveAt).Distinct());

        // 一次撤销把两批都撤掉，入库日期还原成入库前的空。
        Assert.Equal(-16m, Success(await UndoAsync("invoice", invoice)).Quantity);
        Assert.Null(_data.Invoice(invoice).InboundDate);
    }

    // ---- 核对之后单据变了 ----

    [Theory]
    [InlineData("改了数量")]
    [InlineData("换了商品")]
    [InlineData("加了一行")]
    [InlineData("删了一行")]
    [InlineData("没匹配的行匹配好了")]
    [InlineData("套装多了一个子项")]
    public async Task 核对之后进货单变了_一行都不入_再核对一遍才能入(string change)
    {
        _data.Enable(Day(12, 20), isNewStore: true);
        _data.AddProduct("P1");
        _data.AddProduct("P2");
        _data.AddProduct("SET", productType: 1);
        _data.AddSetChildren("SET", 1, "c1", "c2");
        var invoice = _data.AddInvoice(Day(12, 30), [("P1", 10m), ("SET", 6m), (null, 3m)]);
        var review = await _data.ReviewAsync("invoice", invoice);

        switch (change)
        {
            case "改了数量": EditLine("P1", line => line.Quantity = 12m); break;
            case "换了商品": EditLine("P1", line => line.ProductCode = "P2"); break;
            case "加了一行": _data.AddInvoiceLine(invoice, "P2", 4m); break;
            case "删了一行": EditLine("P1", line => line.IsDeleted = true); break;
            case "没匹配的行匹配好了": EditLine(null, line => line.ProductCode = "P2"); break;
            case "套装多了一个子项": _data.AddSetChildren("SET", 1, "c3"); break;
        }

        var result = await _data.Receipts.ReceiveAsync(Operator(), "invoice", invoice, review);
        Assert.Equal((409, StoreInventoryErrorCodes.DocumentChanged), (result.StatusCode, result.ErrorCode));
        Assert.Empty(_data.Movements(invoice));
        Assert.Equal(InboundStatuses.NotReceived, _data.Invoice(invoice).InboundStatus);

        Success(await ReceiveAsync("invoice", invoice));

        void EditLine(string? productCode, Action<StoreLocalSupplierInvoiceDetails> edit)
        {
            var line = _data.InvoiceLines(invoice).Single(line => line.ProductCode == productCode);
            edit(line);
            _data.Db.Updateable(line).ExecuteCommand();
        }
    }

    [Fact]
    public async Task 核对的时候同事签收了一箱_不会把签收过的再加一遍()
    {
        _data.Enable(Day(12, 20), isNewStore: true);
        _data.AddProduct("P1");
        _data.AddProduct("P2");
        var order = _data.AddOrder(Day(12, 30), [("P1", 10m, 10m), ("P2", 5m, 5m)]);
        var carton = _data.AddCartonInTransit(order, [("P1", 6)]);
        _data.AddCartonInTransit(order, [("P1", 4), ("P2", 5)]);
        var line = _data.Db.Queryable<WareHouseOrderDetails>().First(row => row.OrderGUID == order && row.ProductCode == "P1").DetailGUID;
        // 页面上 P1 是 10 件，数出来 9 件；还没点，同事扫了第一箱，已经自动加了 6 件。
        var review = await _data.ReviewAsync("order", order, new ReceiveLineRequest { LineGuid = line, Quantity = 9m });
        await SignAsync(carton, Today.AddHours(14));
        await _data.Receipts.ReceiveSignedAsync([order], "u-tom", "Tom");

        var result = await _data.Receipts.ReceiveAsync(Operator(), "order", order, review);

        Assert.Equal(StoreInventoryErrorCodes.DocumentChanged, result.ErrorCode);
        Assert.Equal(6m, _data.Stock("P1")!.Quantity);
        // 再打开时 P1 只剩 4 件要入，数出来 3 件。
        Success(await ReceiveAsync("order", order, new ReceiveLineRequest { LineGuid = line, Quantity = 3m }));
        Assert.Equal((9m, 5m), (_data.Stock("P1")!.Quantity, _data.Stock("P2")!.Quantity));
    }

    [Fact]
    public async Task 核对之后只改了价和备注_照常能入_没带版本的不能入()
    {
        _data.Enable(Day(12, 20), isNewStore: true);
        _data.AddProduct("P1");
        var invoice = _data.AddInvoice(Day(12, 30), [("P1", 10m)]);
        var review = await _data.ReviewAsync("invoice", invoice);
        _data.Db.Updateable<StoreLocalSupplierInvoiceDetails>()
            .SetColumns(line => line.PurchasePrice == 3m).Where(line => line.InvoiceGUID == invoice).ExecuteCommand();
        _data.Db.Updateable<StoreLocalSupplierInvoice>()
            .SetColumns(row => row.Remarks == "已核价").Where(row => row.InvoiceGUID == invoice).ExecuteCommand();

        var unseen = await _data.Receipts.ReceiveAsync(Operator(), "invoice", invoice, new ReceiveRequest());
        Assert.Equal(StoreInventoryErrorCodes.DocumentChanged, unseen.ErrorCode);
        Assert.Equal(10m, Success(await _data.Receipts.ReceiveAsync(Operator(), "invoice", invoice, review)).Quantity);
    }

    [Fact]
    public async Task 进货单先填了入库日期_从那天起算_入库和撤销都保留这个日期()
    {
        _data.Enable(Day(12, 20));
        _data.AddProduct("P1");
        // 12-28 到货，29 日卖了 4 件，今天才点入库。
        _data.AddDailySales("P1", Day(12, 29), 4);
        var invoice = _data.AddInvoice(Day(12, 27), [("P1", 10m)], inboundDate: Day(12, 28));

        Success(await ReceiveAsync("invoice", invoice));

        Assert.Equal(6m, _data.Stock("P1")!.Quantity);
        Assert.Equal(Day(12, 28), _data.Invoice(invoice).InboundDate);
        Success(await UndoAsync("invoice", invoice));
        Assert.Equal(Day(12, 28), _data.Invoice(invoice).InboundDate);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("2026-12-28")]
    public async Task 整张单都不用入库_无码商品和数量0_直接标已入库_入库日期从头到尾不动(string? inboundDate)
    {
        _data.Enable(Day(12, 20), isNewStore: true);
        _data.AddProduct("OPEN", itemNumber: "OPEN ITEM", barcode: "OPENITEM");
        _data.AddProduct("P1");
        DateTime? filled = inboundDate == null ? null : DateTime.Parse(inboundDate, CultureInfo.InvariantCulture);
        var invoice = _data.AddInvoice(Day(12, 27), [("OPEN", 1m), ("P1", 0m)], inboundDate: filled);

        var result = Success(await ReceiveAsync("invoice", invoice));

        Assert.Equal(("received", 0, 0m), (result.Status, result.LineCount, result.Quantity));
        Assert.Empty(_data.Movements(invoice));
        Assert.Equal(filled, _data.Invoice(invoice).InboundDate);
        // 原来的日期只记在流水上，这种单没有流水：撤销时不能把人填过的日期清掉。
        Success(await UndoAsync("invoice", invoice));
        Assert.Equal((InboundStatuses.NotReceived, filled), (_data.Invoice(invoice).InboundStatus, _data.Invoice(invoice).InboundDate));
    }

    [Fact]
    public async Task 进货单数量录到三四位小数_按两位入库_不会整张报错()
    {
        _data.Enable(Day(12, 20), isNewStore: true);
        _data.AddProduct("P1");
        var invoice = _data.AddInvoice(Day(12, 30), [("P1", 2.3456m)]);

        var result = Success(await ReceiveAsync("invoice", invoice));

        Assert.Equal(("received", 2.35m), (result.Status, result.Quantity));
        Assert.Equal(2.35m, _data.Stock("P1")!.Quantity);
    }

    // ---- 不能入库的情况 ----

    [Fact]
    public async Task 没启用_别店的单_启用日之前_没完成的订单_只能看的账号_都不能入库()
    {
        _data.AddProduct("P1");
        var invoice = _data.AddInvoice(Day(12, 30), [("P1", 10m)]);
        Assert.Equal(StoreInventoryErrorCodes.NotEnabled, (await ReceiveAsync("invoice", invoice)).ErrorCode);

        _data.Enable(Day(12, 20));
        var foreign = _data.AddInvoice(Day(12, 30), [("P1", 10m)], storeCode: OtherStoreCode);
        var early = _data.AddInvoice(Day(12, 19), [("P1", 10m)]);
        var draft = _data.AddOrder(Day(12, 30), [("P1", 10m, null)], flowStatus: 1);

        Assert.Equal((404, StoreInventoryErrorCodes.DocumentNotFound), Code(await ReceiveAsync("invoice", foreign)));
        Assert.Equal((409, StoreInventoryErrorCodes.DocumentBeforeEnabled), Code(await ReceiveAsync("invoice", early)));
        Assert.Equal((409, StoreInventoryErrorCodes.OrderNotCompleted), Code(await ReceiveAsync("order", draft)));
        Assert.Equal((400, StoreInventoryErrorCodes.InvalidRequest), Code(await ReceiveAsync("transfer", invoice)));
        Assert.Equal((403, StoreInventoryErrorCodes.NotAllowed), Code(
            await _data.Receipts.ReceiveAsync(Operator(canReceive: false), "invoice", invoice, await _data.ReviewAsync("invoice", invoice))));
        Assert.Equal((409, StoreInventoryErrorCodes.DocumentNotReceived), Code(await UndoAsync("invoice", invoice)));
        Assert.Equal((400, StoreInventoryErrorCodes.InvalidRequest), Code(await UndoAsync("invoice", invoice, "because")));
        // 这个原因是系统替人撤的时候写的，人不能选。
        Assert.Equal((400, StoreInventoryErrorCodes.InvalidRequest), Code(await UndoAsync("invoice", invoice, StoreStockUndoReasons.DocumentRemoved)));
        Assert.Empty(_data.Db.Queryable<StoreStockMovement>().ToList());

        static (int, string?) Code(StoreInventoryResult<ReceiptOutcomeDto> result) => (result.StatusCode, result.ErrorCode);
    }

    [Fact]
    public async Task 刚启用还没算过整店_入库只记流水_不先写出半截库存()
    {
        var setting = _data.Enable(Day(12, 20), calculated: false);
        _data.AddProduct("P1");
        var invoice = _data.AddInvoice(Day(12, 30), [("P1", 10m)]);

        Success(await ReceiveAsync("invoice", invoice));

        Assert.Null(_data.Stock("P1"));
        await _data.RecalculateAsync(setting);
        Assert.Equal(10m, _data.Stock("P1")!.Quantity);
    }

    // ---- 仓库订单签收自动入库 ----

    [Fact]
    public async Task 按订单签收_分两次到_先部分入库_箱都签完补到实发数_退货行一起减()
    {
        _data.Enable(Day(12, 20), isNewStore: true);
        _data.AddProduct("P1");
        _data.AddProduct("P2");
        _data.AddProduct("LOOSE");
        _data.AddProduct("BACK");
        // LOOSE 没进箱；BACK 是退货行。
        var order = _data.AddOrder(Day(12, 30), [("P1", 10m, 10m), ("P2", 5m, 5m), ("LOOSE", 2m, 2m), ("BACK", 0m, -3m)]);
        var firstCarton = _data.AddCartonInTransit(order, [("P1", 6)]);
        var secondCarton = _data.AddCartonInTransit(order, [("P1", 4), ("P2", 5)]);
        var packing = _data.Packing(_data.Receipts);

        Assert.True((await packing.ReceiveCartonAsync(Receiver, firstCarton, new PackingReceiveCartonRequestDto())).Success);

        Assert.Equal(6m, _data.Stock("P1")!.Quantity);
        Assert.Null(_data.Stock("P2"));
        Assert.Equal(InboundStatuses.Partial, _data.Order(order).InboundStatus);
        var signed = Assert.Single(_data.Movements(order));
        Assert.Equal((StoreStockReceiveMethods.OnSign, "Lily"), (signed.Method, signed.OperatorName));

        Assert.True((await packing.ReceiveOrderAsync(Receiver, order, 1)).Success);

        Assert.Equal(10m, _data.Stock("P1")!.Quantity);
        Assert.Equal(5m, _data.Stock("P2")!.Quantity);
        Assert.Equal(2m, _data.Stock("LOOSE")!.Quantity);
        Assert.Equal(-3m, _data.Stock("BACK")!.Quantity);
        Assert.Equal(InboundStatuses.Received, _data.Order(order).InboundStatus);
        Assert.NotNull(secondCarton);

        // 撤销把两批一起撤掉。
        Success(await UndoAsync("order", order));
        Assert.Equal(0m, _data.Stock("P1")!.Quantity);
        Assert.Equal(0m, _data.Stock("BACK")!.Quantity);
        // 撤销过的单不再自动入库。
        Assert.Equal(0, await _data.Receipts.AutoReceiveAsync(StoreCode, CancellationToken.None));
        Assert.Equal(InboundStatuses.NotReceived, _data.Order(order).InboundStatus);
    }

    [Fact]
    public async Task 签收一部分之后人点入库_改过的实收为准_后面再签收不补差额()
    {
        _data.Enable(Day(12, 20), isNewStore: true);
        _data.AddProduct("P1");
        var order = _data.AddOrder(Day(12, 30), [("P1", 10m, 10m)]);
        var first = _data.AddCartonInTransit(order, [("P1", 6)]);
        var second = _data.AddCartonInTransit(order, [("P1", 4)]);
        var packing = _data.Packing(_data.Receipts);
        await packing.ReceiveCartonAsync(Receiver, first, new PackingReceiveCartonRequestDto());
        var line = _data.Db.Queryable<WareHouseOrderDetails>().First(row => row.OrderGUID == order).DetailGUID;

        // 剩下 4 件，人数出来只有 3 件。
        var manual = Success(await ReceiveAsync("order", order, new ReceiveLineRequest { LineGuid = line, Quantity = 3m }));
        Assert.Equal(("received", 3m), (manual.Status, manual.Quantity));

        Assert.True((await packing.ReceiveCartonAsync(Receiver, second, new PackingReceiveCartonRequestDto())).Success);
        Assert.Equal(9m, _data.Stock("P1")!.Quantity);
    }

    [Fact]
    public async Task 签收时订单还没完成_完成之后由每小时的任务补入库()
    {
        _data.Enable(Day(12, 20), isNewStore: true);
        _data.AddProduct("P1");
        var order = _data.AddOrder(Day(12, 30), [("P1", 10m, null)], flowStatus: 3);
        var carton = _data.AddCartonInTransit(order, [("P1", 10)]);
        var packing = _data.Packing(_data.Receipts);

        Assert.True((await packing.ReceiveCartonAsync(Receiver, carton, new PackingReceiveCartonRequestDto())).Success);
        Assert.Empty(_data.Movements(order));
        Assert.Equal(0, await _data.Receipts.AutoReceiveAsync(StoreCode, CancellationToken.None));

        _data.Db.Updateable<WareHouseOrder>().SetColumns(row => row.FlowStatus == 2).Where(row => row.OrderGUID == order).ExecuteCommand();
        Assert.Equal(1, await _data.Receipts.AutoReceiveAsync(StoreCode, CancellationToken.None));
        Assert.Equal(10m, _data.Stock("P1")!.Quantity);
        Assert.Equal(0, await _data.Receipts.AutoReceiveAsync(StoreCode, CancellationToken.None));
    }

    [Fact]
    public async Task 签收后隔了两天订单才完成_补入库从签收那一刻起算_中间卖掉的减得对()
    {
        _data.Enable(Day(12, 20));
        _data.AddProduct("P1");
        var order = _data.AddOrder(Day(12, 29), [("P1", 10m, 10m)], flowStatus: 3);
        var carton = _data.AddCartonInTransit(order, [("P1", 10)]);
        // 原来没货；12-30 上午签收 10 件，31 号卖了 4 件，今天仓库才把订单标成完成。
        await SignAsync(carton, Day(12, 30).AddHours(10));
        _data.AddDailySales("P1", Day(12, 31), 4);
        _data.Db.Updateable<WareHouseOrder>().SetColumns(row => row.FlowStatus == 2).Where(row => row.OrderGUID == order).ExecuteCommand();

        Assert.Equal(1, await _data.Receipts.AutoReceiveAsync(StoreCode, CancellationToken.None));

        Assert.Equal(Day(12, 30).AddHours(10), Assert.Single(_data.Movements(order)).EffectiveAt);
        // 从补的那一刻起算的话，卖 4 件时还没货、归零了，会变成 10。
        Assert.Equal(6m, _data.Stock("P1")!.Quantity);
    }

    [Fact]
    public async Task 分批签收_每批从自己那箱签收时起算_启用日之前签收的算在启用日()
    {
        _data.Enable(Day(12, 20), isNewStore: true);
        _data.AddProduct("P1");
        var order = _data.AddOrder(Day(12, 21), [("P1", 12m, 12m)]);
        var first = _data.AddCartonInTransit(order, [("P1", 6)]);
        var second = _data.AddCartonInTransit(order, [("P1", 4)]);
        var lost = _data.AddCartonInTransit(order, [("P1", 2)]);

        // 新店从启用日 0 件起算，再早的都不看：启用前一天签收的要算在启用日，不然这 6 件就丢了。
        await SignAsync(first, Day(12, 19).AddHours(9));
        Assert.Equal(1, await AutoReceiveAsync(Day(12, 22)));
        await SignAsync(second, Day(12, 23).AddHours(15));
        Assert.Equal(1, await AutoReceiveAsync(Day(12, 24)));
        // 最后一箱没到，作废了，余数补齐：货早就到了，跟最后签收的那箱走。
        _data.Db.Updateable<PackCarton>().SetColumns(row => row.Status == PackCartonStatuses.Voided).Where(row => row.CartonGUID == lost).ExecuteCommand();
        Assert.Equal(1, await AutoReceiveAsync(Day(12, 26)));

        Assert.Equal(
            [(6m, Day(12, 20)), (4m, Day(12, 23).AddHours(15)), (2m, Day(12, 23).AddHours(15))],
            _data.Movements(order).OrderBy(movement => movement.OccurredAtUtc).Select(movement => (movement.Quantity, movement.EffectiveAt)));
        Assert.Equal(12m, _data.Stock("P1")!.Quantity);

        async Task<int> AutoReceiveAsync(DateTime localDate)
        {
            _data.Clock.Now = new DateTimeOffset(localDate.AddHours(8), TimeSpan.FromHours(11));
            return await _data.Receipts.AutoReceiveAsync(StoreCode, CancellationToken.None);
        }
    }

    [Fact]
    public async Task 签收过的旧箱退回总仓又装了这张订单_还没发出来不算签收()
    {
        _data.Enable(Day(12, 20), isNewStore: true);
        _data.AddProduct("P1");
        var order = _data.AddOrder(Day(12, 30), [("P1", 10m, 10m)]);
        var reused = _data.AddCartonInTransit(order, [("P1", 10)]);
        // 上个月签收过它；退回总仓重新开箱时，签收时间不会清掉。
        _data.Db.Updateable<PackCarton>().SetColumns(row => row.ReceivedAtUtc == Day(12, 1)).Where(row => row.CartonGUID == reused).ExecuteCommand();

        Assert.Equal(0, await _data.Receipts.AutoReceiveAsync(StoreCode, CancellationToken.None));
        Assert.Empty(_data.Movements(order));

        Assert.True((await _data.Packing(_data.Receipts).ReceiveCartonAsync(Receiver, reused, new PackingReceiveCartonRequestDto())).Success);
        Assert.Equal(10m, _data.Stock("P1")!.Quantity);
    }

    private static readonly PackingOperator Receiver = new("u-lily", "Lily", false, false, [new PackingOwner(StoreCode, "Orion", false)]);

    /// <summary>在分店当地的某个时刻签收一箱，当时没有顺带入库（订单没完成、或者入库那步没成功）；之后时钟回到 1-1 14:30。</summary>
    private async Task SignAsync(string cartonGuid, DateTime localTime)
    {
        var now = _data.Clock.Now;
        _data.Clock.Now = new DateTimeOffset(localTime, TimeSpan.FromHours(11));
        Assert.True((await _data.Packing(null).ReceiveCartonAsync(Receiver, cartonGuid, new PackingReceiveCartonRequestDto())).Success);
        _data.Clock.Now = now;
    }

    [Fact]
    public async Task 分店没启用库存_签收照常_不写流水也不改单据()
    {
        _data.AddProduct("P1");
        var order = _data.AddOrder(Day(12, 30), [("P1", 10m, 10m)]);
        var carton = _data.AddCartonInTransit(order, [("P1", 10)]);

        var result = await _data.Packing(_data.Receipts).ReceiveCartonAsync(Receiver, carton, new PackingReceiveCartonRequestDto());

        Assert.True(result.Success);
        Assert.Null(_data.Order(order).InboundStatus);
        Assert.Empty(_data.Db.Queryable<StoreStockMovement>().ToList());
        Assert.Empty(_data.Db.Queryable<StoreStock>().ToList());
    }

    // ---- 进货单超过 7 天没点 ----

    [Fact]
    public async Task 进货单满7天没点_自动入库标自动_按单据日期起算_补录的旧单从录入那天数()
    {
        _data.Enable(Day(12, 15));
        _data.AddProduct("P1");
        _data.AddProduct("P2");
        _data.AddProduct("P3");
        var overdue = _data.AddInvoice(Day(12, 25), [("P1", 10m)]);
        var waiting = _data.AddInvoice(Day(12, 26), [("P2", 10m)]);
        var enteredLate = _data.AddInvoice(Day(12, 16), [("P3", 10m)], createdAt: Day(12, 31));

        Assert.Equal(1, await _data.Receipts.AutoReceiveAsync(StoreCode, CancellationToken.None));

        var movement = Assert.Single(_data.Movements(overdue));
        Assert.Equal((StoreStockReceiveMethods.Overdue, null, "", Day(12, 25)), (movement.Method, movement.OperatorUserGuid, movement.OperatorName, movement.EffectiveAt));
        Assert.Equal(Day(12, 25), _data.Invoice(overdue).InboundDate);
        Assert.Equal(10m, _data.Stock("P1")!.Quantity);
        Assert.Empty(_data.Movements(waiting));
        Assert.Empty(_data.Movements(enteredLate));

        // 人撤掉之后，下一个整点不会又被加回来。
        Success(await UndoAsync("invoice", overdue));
        Assert.Equal(0, await _data.Receipts.AutoReceiveAsync(StoreCode, CancellationToken.None));
        Assert.Equal(InboundStatuses.NotReceived, _data.Invoice(overdue).InboundStatus);
    }

    [Fact]
    public async Task 自动入库_部分入库的单_后来匹配好的行也会补上_关了开关就不动()
    {
        _data.Enable(Day(12, 15), autoReceiveInvoiceDays: 7);
        _data.AddProduct("P1");
        _data.AddProduct("P2");
        var invoice = _data.AddInvoice(Day(12, 20), [("P1", 10m), (null, 6m)]);
        Assert.Equal(1, await _data.Receipts.AutoReceiveAsync(StoreCode, CancellationToken.None));
        Assert.Equal(InboundStatuses.Partial, _data.Invoice(invoice).InboundStatus);
        Assert.Equal(0, await _data.Receipts.AutoReceiveAsync(StoreCode, CancellationToken.None));

        _data.Db.Updateable<StoreLocalSupplierInvoiceDetails>()
            .SetColumns(line => line.ProductCode == "P2")
            .Where(line => line.InvoiceGUID == invoice && line.ProductCode == null)
            .ExecuteCommand();
        _data.Db.Updateable<StoreStockSetting>().SetColumns(row => row.AutoReceiveInvoiceDays == null).Where(row => row.StoreCode == StoreCode).ExecuteCommand();
        Assert.Equal(0, await _data.Receipts.AutoReceiveAsync(StoreCode, CancellationToken.None));

        _data.Db.Updateable<StoreStockSetting>().SetColumns(row => row.AutoReceiveInvoiceDays == 7).Where(row => row.StoreCode == StoreCode).ExecuteCommand();
        Assert.Equal(1, await _data.Receipts.AutoReceiveAsync(StoreCode, CancellationToken.None));
        Assert.Equal(InboundStatuses.Received, _data.Invoice(invoice).InboundStatus);
        Assert.Equal(6m, _data.Stock("P2")!.Quantity);
    }
}

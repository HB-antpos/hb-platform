using BlazorApp.Api.Features.StoreInventory;
using BlazorApp.Shared.Models;
using BlazorApp.Shared.Models.POSM;
using Xunit;
using static BlazorApp.Api.Tests.StoreInventoryTestDatabase;

namespace BlazorApp.Api.Tests;

/// <summary>库存的读接口：列表、顶上几个数、商品库存页、流水、小票、按商品批量取。</summary>
public sealed class StoreInventoryStockServiceTests : IDisposable
{
    private readonly StoreInventoryTestDatabase _data = new();

    private StoreInventoryStockService Service => new(_data.Context, _data.PosmContext, _data.Clock);

    public void Dispose() => _data.Dispose();

    private static DateTime Day(int month, int day) => new(month >= 7 ? 2026 : 2027, month, day);

    // ---- 列表 ----

    [Fact]
    public async Task 列表_默认按还能卖几天从少到多_算不出的排最后_筛选和分页()
    {
        await SeedListAsync();

        Assert.Equal(["OVER", "LOW", "COUNT", "HIGH", "IDLE"], await CodesAsync(new()));
        // 倒过来排时，算不出的还是在最后。
        Assert.Equal(["HIGH", "COUNT", "LOW", "OVER", "IDLE"], await CodesAsync(new() { Descending = true }));
        Assert.Equal(["HIGH", "COUNT", "IDLE", "LOW", "OVER"], await CodesAsync(new() { Sort = "quantity", Descending = true }));
        Assert.Equal(["COUNT", "OVER", "HIGH", "LOW", "IDLE"], await CodesAsync(new() { Sort = "sales", Descending = true }));

        Assert.Equal(["OVER", "LOW"], await CodesAsync(new() { Status = "low" }));
        Assert.Equal(["OVER"], await CodesAsync(new() { Status = "out" }));
        Assert.Equal(["OVER"], await CodesAsync(new() { Status = "attention" }));
        Assert.Equal(["COUNT"], await CodesAsync(new() { Source = "counted" }));
        Assert.Equal(["OVER", "LOW", "HIGH", "IDLE"], await CodesAsync(new() { Source = "Predicted" }));
        Assert.Equal(["COUNT"], await CodesAsync(new() { SupplierCode = "112" }));
        Assert.Equal(["HIGH"], await CodesAsync(new() { Keyword = " high " }));

        var page = await ListAsync(new() { Page = 2, PageSize = 2 });
        Assert.Equal((5, 2, 2), (page.Total, page.Page, page.PageSize));
        Assert.Equal(["COUNT", "HIGH"], page.Items.Select(item => item.ProductCode));
        // 越界的页码收回来，不报错。
        Assert.Equal((1, 20), (await ListAsync(new() { Page = 0, PageSize = 0 })) is var first ? (first.Page, first.PageSize) : default);
    }

    [Fact]
    public async Task 列表_一行的数字_预测带可信度_供应商名称_卖超归零()
    {
        await SeedListAsync();

        var items = (await ListAsync(new())).Items.ToDictionary(item => item.ProductCode);

        var low = items["LOW"];
        Assert.Equal(("predicted", "reference", 2m, 2m), (low.Source, low.Confidence, low.Quantity!.Value, low.DaysOfCover!.Value));
        Assert.Equal((28m, 1m), (low.Sales28Days, low.AverageDailySales));
        Assert.Equal((Day(12, 1), 30m), (low.LastReceivedAt!.Value, low.LastReceivedQuantity!.Value));
        Assert.Equal(("200", "Hot Bargain Warehouse"), (low.SupplierCode, low.SupplierName));
        Assert.Empty(low.Children);
        Assert.Null(low.SetQuantity);
        Assert.Equal((0m, true, 0m), (items["OVER"].Quantity!.Value, items["OVER"].IsOversold, items["OVER"].DaysOfCover!.Value));
        Assert.Null(items["IDLE"].DaysOfCover);
        Assert.Equal(("counted", null), (items["COUNT"].Source, items["COUNT"].Confidence));
    }

    [Fact]
    public async Task 列表_在售但没有库存数据_卖得多的在前_无码商品不列_带状态筛选就是空()
    {
        await SeedListAsync();

        var page = await ListAsync(new() { Source = "none" });
        Assert.Equal(["NEW2", "NEW1"], page.Items.Select(item => item.ProductCode));
        Assert.Equal(2, page.Total);
        var item = page.Items[0];
        Assert.Equal(("none", null, 9m), (item.Source, item.Quantity, item.Sales28Days));
        Assert.Equal(0.3214m, item.AverageDailySales);

        var second = await ListAsync(new() { Source = "none", Page = 2, PageSize = 1 });
        Assert.Equal((2, "NEW1"), (second.Total, Assert.Single(second.Items).ProductCode));
        Assert.Equal(["NEW1"], await CodesAsync(new() { Source = "none", Keyword = "9NEW1" }));
        Assert.Empty(await CodesAsync(new() { Source = "none", SupplierCode = "112" }));
        Assert.Empty(await CodesAsync(new() { Source = "none", Status = "low" }));
    }

    [Theory]
    [InlineData("bad", null, null)]
    [InlineData(null, "bad", null)]
    [InlineData(null, null, "bad")]
    public async Task 列表_不认识的筛选条件报错_不悄悄当成全部(string? source, string? status, string? sort)
    {
        _data.Enable();

        var result = await Service.GetStocksAsync(Operator(), new() { StoreCode = StoreCode, Source = source, Status = status, Sort = sort });

        Assert.Equal((400, StoreInventoryErrorCodes.InvalidRequest), (result.StatusCode, result.ErrorCode));
    }

    // ---- 套装 ----

    [Fact]
    public async Task 套装_一行合计可展开_搜子项的码找得到_停用的子项只在商品页出现()
    {
        var setting = _data.Enable();
        _data.AddProduct("SET", itemNumber: "KI1", barcode: "main", productType: 1);
        var children = _data.AddSetChildren("SET", 1, "c1", "c2", "c3");
        _data.AddInvoice(Day(12, 1), [("SET", 12m)]);
        _data.AddTicket(Day(12, 20).AddHours(10), ("SET", "c1", null, 4m, 12), ("SET", "c2", null, 4m, 2));
        await RebuildAsync(setting);

        foreach (var keyword in new[] { "c2", "KI1", "main", $"{children[2]}" })
        {
            Assert.Equal(["SET"], await CodesAsync(new() { Keyword = keyword }));
        }
        var item = Assert.Single((await ListAsync(new())).Items);
        // 进 12 套 = 每个子项 12 件；c1 卖光，c2 剩 10，c3 没卖。
        Assert.Equal((22m, 7.33m, 1), (item.Quantity!.Value, item.SetQuantity!.Value, item.OutOfStockChildCount));
        Assert.Equal(12m, item.LastReceivedQuantity);
        Assert.Equal([0m, 10m, 12m], item.Children.Select(child => child.Quantity!.Value));
        Assert.Equal(["c1", "c2", "c3"], item.Children.Select(child => child.Barcode));
        Assert.Equal(1, item.BarcodeCount);

        var retired = children[2];
        _data.Db.Updateable<ProductSetCode>().SetColumns(row => row.IsActive == false).Where(row => row.SetCodeId == retired).ExecuteCommand();
        await _data.RecalculateAsync(setting);

        item = Assert.Single((await ListAsync(new())).Items);
        Assert.Equal((10m, 2), (item.Quantity!.Value, item.Children.Count));
        var detail = await DetailAsync("SET");
        Assert.Equal(10m, detail.Item.Quantity);
        var last = detail.Item.Children[^1];
        Assert.Equal((retired, "c3", false, 12m), (last.SetCodeId, last.Barcode, last.IsActive, last.Quantity!.Value));
    }

    [Fact]
    public async Task 套装_子项没录货号_系统编号不显示也不参加搜索_都改看条码()
    {
        var setting = _data.Enable();
        foreach (var code in new[] { "SET", "SOLD" })
        {
            _data.AddProduct(code, productType: 1);
            var children = _data.AddSetChildren(code, 1, $"{code}-c2", $"{code}-c1", $"{code}-c3");
            // 系统编号的先后和条码反着来：列出来要按条码排。
            _data.SetSystemItemNumber(children[0], "00112233445566778899aabbccddeeff");
            _data.SetSystemItemNumber(children[1], "11112233445566778899aabbccddeeff");
            _data.SetSystemItemNumber(children[2], "22112233445566778899aabbccddeeff");
        }
        _data.AddInvoice(Day(12, 1), [("SET", 12m)]);
        _data.AddTicket(Day(12, 28).AddHours(10), ("SET", "SET-c1", null, 4m, 2));
        // SOLD 卖过、没进过货，在「无库存数据」那一份里。
        _data.AddDailySales("SOLD", Day(12, 20), 5);
        await RebuildAsync(setting);

        foreach (var source in new[] { null, "none" })
        {
            Assert.Empty(await CodesAsync(new() { Source = source, Keyword = "778899" }));
        }
        Assert.Equal(["SET"], await CodesAsync(new() { Keyword = "SET-c1" }));
        Assert.Equal(["SOLD"], await CodesAsync(new() { Source = "none", Keyword = "SOLD-c1" }));

        var item = Assert.Single((await ListAsync(new())).Items);
        Assert.Equal(
            [(null, "SET-c1", 10m), (null, "SET-c2", 12m), (null, "SET-c3", 12m)],
            item.Children.Select(child => (child.ItemNumber, child.Barcode, child.Quantity!.Value)));
        // 小票上只有一栏写卖的是哪个子项，给条码。
        var tickets = await Service.GetTicketsAsync(Operator(), new() { StoreCode = StoreCode, ProductCode = "SET", Date = new(2026, 12, 28) });
        Assert.Equal(("child", "SET-c1"), (Assert.Single(tickets.Data!).Kind, tickets.Data![0].ItemNumber));

        _data.Db.Updateable<ProductSetCode>().SetColumns(row => row.IsActive == false).Where(row => row.SetBarcode == "SET-c3").ExecuteCommand();
        await _data.RecalculateAsync(setting);
        var retired = (await DetailAsync("SET")).Item.Children[^1];
        Assert.Equal((null, "SET-c3", false), (retired.ItemNumber, retired.Barcode, retired.IsActive));
    }

    [Fact]
    public async Task 多码和只有1个子项的套装_只有主商品一行_写明几个码共用()
    {
        var setting = _data.Enable();
        _data.AddProduct("MULTI", barcode: "m0", productType: 2);
        _data.AddSetChildren("MULTI", 2, "m1", "m2");
        _data.AddProduct("ONE", barcode: "o0", productType: 1);
        _data.AddSetChildren("ONE", 1, "o1");
        _data.AddInvoice(Day(12, 1), [("MULTI", 24m), ("ONE", 12m)]);
        _data.AddDailySales("MULTI", Day(12, 20), 4);
        await RebuildAsync(setting);

        var items = (await ListAsync(new())).Items.ToDictionary(item => item.ProductCode);

        Assert.Equal((20m, 3, 0), (items["MULTI"].Quantity!.Value, items["MULTI"].BarcodeCount, items["MULTI"].Children.Count));
        Assert.Equal((12m, 2, 0), (items["ONE"].Quantity!.Value, items["ONE"].BarcodeCount, items["ONE"].Children.Count));
        Assert.Equal(["MULTI"], await CodesAsync(new() { Keyword = "m2" }));
    }

    // ---- 分店范围、没启用、没算完 ----

    [Fact]
    public async Task 没启用的店报没启用_给别的页面用的批量接口不算错_别的店不给看()
    {
        _data.AddProduct("P1");
        StockQueryRequest request = new() { StoreCode = StoreCode, ProductCodes = ["P1"] };

        var list = await Service.GetStocksAsync(Operator(), new() { StoreCode = StoreCode });
        Assert.Equal((409, StoreInventoryErrorCodes.NotEnabled), (list.StatusCode, list.ErrorCode));
        var query = (await Service.QueryAsync(Operator(), request)).Data!;
        Assert.False(query.Enabled);
        Assert.Empty(query.Items);

        // 1020 启用了，但这个账号只管 1013。
        _data.Enable(storeCode: OtherStoreCode);
        foreach (var (status, code) in new[]
        {
            Error(await Service.GetStocksAsync(Operator(), new() { StoreCode = OtherStoreCode })),
            Error(await Service.GetSummaryAsync(Operator(), OtherStoreCode)),
            Error(await Service.GetDetailAsync(Operator(), OtherStoreCode, "P1")),
            Error(await Service.GetMovementsAsync(Operator(), new() { StoreCode = OtherStoreCode, ProductCode = "P1" })),
            Error(await Service.GetTicketsAsync(Operator(), new() { StoreCode = OtherStoreCode, ProductCode = "P1", Date = new(2027, 1, 1) })),
            Error(await Service.QueryAsync(Operator(), new() { StoreCode = OtherStoreCode, ProductCodes = ["P1"] })),
        })
        {
            Assert.Equal((403, StoreInventoryErrorCodes.StoreNotAllowed), (status, code));
        }
    }

    [Fact]
    public async Task 刚启用还没算完_什么数都不给_不拿旧数出来()
    {
        var setting = _data.Enable();
        _data.AddProduct("P1");
        _data.AddInvoice(Day(12, 1), [("P1", 10m)]);
        await _data.RecalculateAsync(setting);
        // 改了启用日：库里还有旧行，但「算到哪天」被清掉了。
        _data.Db.Updateable<StoreStockSetting>().SetColumns(row => row.StockDate == null).Where(row => row.StoreCode == StoreCode).ExecuteCommand();

        var page = await ListAsync(new());
        Assert.Null(page.StockDate);
        Assert.Empty(page.Items);
        Assert.Equal(0, (await Service.GetSummaryAsync(Operator(), StoreCode)).Data!.ProductCount);
        var query = (await Service.QueryAsync(Operator(), new() { StoreCode = StoreCode, ProductCodes = ["P1"] })).Data!;
        Assert.True(query.Enabled);
        Assert.Null(query.StockDate);
        Assert.Empty(query.Items);
        var detail = await DetailAsync("P1");
        Assert.Equal(("none", null), (detail.Item.Source, detail.Item.Quantity));
        Assert.Empty(detail.Explanations);
    }

    [Fact]
    public async Task 批量_按请求的顺序返回_没有库存数据的也返回_主档没有的和无码商品不返回()
    {
        await SeedListAsync();

        var result = (await Service.QueryAsync(Operator(), new() { StoreCode = StoreCode, ProductCodes = ["HIGH", "NEW1", "missing", "OPEN", " LOW ", "HIGH"] })).Data!;

        Assert.True(result.Enabled);
        Assert.Equal(["HIGH", "NEW1", "LOW"], result.Items.Select(item => item.ProductCode));
        Assert.Equal(["predicted", "none", "predicted"], result.Items.Select(item => item.Source));
        var tooMany = await Service.QueryAsync(
            Operator(), new() { StoreCode = StoreCode, ProductCodes = Enumerable.Range(0, 501).Select(index => $"P{index}").ToList() });
        Assert.Equal(400, tooMany.StatusCode);
    }

    // ---- 顶上几个数 ----

    [Fact]
    public async Task 汇总_各来源几个_低库存里预测几个_待核对几个_供应商下拉()
    {
        await SeedListAsync();

        var summary = (await Service.GetSummaryAsync(Operator(), StoreCode)).Data!;

        Assert.Equal((5, 1, 0, 4), (summary.ProductCount, summary.CountedCount, summary.AccumulatedCount, summary.PredictedCount));
        Assert.Equal((2, 2, 1), (summary.LowStockCount, summary.LowStockPredictedCount, summary.AttentionCount));
        Assert.Equal(2, summary.UntrackedCount);
        Assert.Equal(new DateOnly(2027, 1, 1), summary.StockDate);
        Assert.Equal(
            [new StockSupplierDto("200", "Hot Bargain Warehouse", 4), new StockSupplierDto("112", "Art Wrap", 1)],
            summary.Suppliers);
    }

    // ---- 商品库存页 ----

    [Fact]
    public async Task 商品页_怎么算出来的_每一步都有_和当前库存对得上()
    {
        var setting = _data.Enable(Day(12, 31));
        _data.AddProduct("P1");
        _data.AddInvoice(Day(12, 2), [("P1", 24m)]);
        _data.AddInvoice(Day(12, 20), [("P1", 24m)]);
        _data.AddDailySales("P1", Day(12, 10), 20);
        _data.AddDailySales("P1", Day(12, 25), 12);
        await _data.RecalculateAsync(setting);

        var detail = await DetailAsync("P1");

        Assert.Equal(("predicted", "credible", 16m), (detail.Item.Source, detail.Item.Confidence, detail.Item.Quantity!.Value));
        Assert.Equal(("1013", "Orion", new DateOnly(2026, 12, 31)), (detail.StoreCode, detail.StoreName, detail.EnabledDate));
        var steps = Assert.Single(detail.Explanations).Steps;
        Assert.Equal(["receipt", "sales", "receipt", "sales"], steps.Select(step => step.Kind));
        Assert.Equal([24m, 4m, 28m, 16m], steps.Select(step => step.Balance));
        Assert.Equal((new DateOnly(2026, 12, 2), new DateOnly(2026, 12, 20)), (steps[0].Date, steps[2].Date));

        var missing = await Service.GetDetailAsync(Operator(), StoreCode, "nope");
        Assert.Equal((404, StoreInventoryErrorCodes.ProductNotFound), (missing.StatusCode, missing.ErrorCode));
    }

    // ---- 流水 ----

    [Fact]
    public async Task 流水_入库_撤销_销售_启用前的单据都在_新的在前_销售排在当天最上面()
    {
        var setting = _data.Enable();
        AddSuppliers();
        _data.AddProduct("P1");
        _data.AddInvoice(Day(12, 1), [("P1", 24m)]);
        // 同一张单里 P1 分两行写，流水合成一行。
        var invoice = _data.AddInvoice(Day(12, 26), [("P1", 20m), ("P1", 4m)]);
        _data.AddDailySales("P1", Day(12, 29), 3);
        _data.AddDailySales("P1", Day(12, 30), 2);
        AtSydney(12, 28, 9, 52);
        await _data.ReceiveAsync("invoice", invoice);
        AtSydney(12, 28, 11, 6);
        await _data.Receipts.UndoAsync(Operator(), "invoice", invoice, new UndoReceiptRequest { Reason = "wrong-document", Note = "点错了" });
        AtSydney(12, 30, 10, 0);
        await _data.ReceiveAsync("invoice", invoice);
        AtSydney(1, 1, 14, 30);
        await _data.RecalculateAsync(setting);

        var page = (await Service.GetMovementsAsync(Operator(), new() { StoreCode = StoreCode, ProductCode = "P1" })).Data!;

        Assert.Equal(
            [
                ("sale", Day(12, 30), -2m),
                ("invoice", Day(12, 30).AddHours(10), 24m),
                ("sale", Day(12, 29), -3m),
                ("invoice", Day(12, 28).AddHours(11).AddMinutes(6), -24m),
                ("invoice", Day(12, 28).AddHours(9).AddMinutes(52), 24m),
                ("invoice", Day(12, 1), 24m),
            ],
            page.Items.Select(item => (item.Kind, item.At, item.Quantity)));
        var (received, undone, original, before) = (page.Items[1], page.Items[3], page.Items[4], page.Items[5]);
        Assert.Equal(
            (_data.Invoice(invoice).InvoiceNo, "Art Wrap", "manual", "Lily"),
            (received.DocumentNo, received.SupplierName, received.Method, received.OperatorName));
        Assert.Equal((false, false, null), (received.IsReversal, received.IsReversed, received.EffectiveDate));
        Assert.Equal((true, "wrong-document", "点错了"), (undone.IsReversal, undone.Reason, undone.Note));
        Assert.True(original.IsReversed);
        Assert.Equal((true, "invoice", null), (before.IsBeforeEnabled, before.DocumentType, before.OperatorName));

        var second = (await Service.GetMovementsAsync(Operator(), new() { StoreCode = StoreCode, ProductCode = "P1", Page = 2, PageSize = 4 })).Data!;
        Assert.Equal((6, 2), (second.Total, second.Items.Count));
    }

    [Fact]
    public async Task 流水_超期自动入库写明从单据日期起算_单据删掉后不给编号()
    {
        var setting = _data.Enable();
        _data.AddProduct("P1");
        var invoice = _data.AddInvoice(Day(12, 20), [("P1", 24m)]);
        await _data.Receipts.AutoReceiveAsync(StoreCode, CancellationToken.None);
        await _data.RecalculateAsync(setting);

        StockMovementDto Movement() =>
            Service.GetMovementsAsync(Operator(), new() { StoreCode = StoreCode, ProductCode = "P1" }).Result.Data!.Items.Single();

        Assert.Equal(("overdue", new DateOnly(2026, 12, 20), invoice), (Movement().Method, Movement().EffectiveDate!.Value, Movement().DocumentGuid));
        // 自动入库没有操作人：不返回，由页面按自己的语言写「系统」。
        Assert.Null(Movement().OperatorName);
        _data.Db.Updateable<StoreLocalSupplierInvoice>().SetColumns(row => row.IsDeleted == true).Where(row => row.InvoiceGUID == invoice).ExecuteCommand();
        Assert.Equal((null, _data.Invoice(invoice).InvoiceNo), (Movement().DocumentGuid, Movement().DocumentNo));
    }

    [Fact]
    public async Task 套装的流水和小票_可以只看一个子项_没分出子项的单独一行()
    {
        var setting = _data.Enable(Day(12, 20));
        _data.AddProduct("SET", itemNumber: "KI1", barcode: "main", productType: 1, retailPrice: 10m);
        var children = _data.AddSetChildren("SET", 1, "c1", "shared", "shared");
        _data.AddInvoice(Day(12, 1), [("SET", 12m)]);
        var soldAt = Day(12, 28).AddHours(10);
        var child = _data.AddTicket(soldAt, ("SET", "c1", null, 4m, 2));
        var whole = _data.AddTicket(soldAt.AddHours(1), ("SET", "main", null, 10m, 1));
        var unresolved = _data.AddTicket(soldAt.AddHours(2), ("SET", "shared", null, 4m, 1));
        await RebuildAsync(setting);

        async Task<List<(string, decimal)>> MovementsAsync(string? setCodeId) =>
            (await Service.GetMovementsAsync(Operator(), new() { StoreCode = StoreCode, ProductCode = "SET", SetCodeId = setCodeId }))
                .Data!.Items.Select(item => (item.Kind, item.Quantity)).ToList();

        // 整个商品：c1 卖 2、整套卖 1（3 个子项各 1）= 5 件；另有 1 件没分出来。12 套进货 = 36 件。
        Assert.Equal([("sale", -5m), ("unresolved-sale", -1m), ("invoice", 36m)], await MovementsAsync(null));
        // c1 和那件没分出来的没关系。
        Assert.Equal([("sale", -3m), ("invoice", 12m)], await MovementsAsync(children[0]));
        Assert.Equal([("sale", -1m), ("unresolved-sale", -1m), ("invoice", 12m)], await MovementsAsync(children[1]));

        async Task<List<StockTicketDto>> TicketsAsync(string? setCodeId) =>
            (await Service.GetTicketsAsync(
                Operator(), new() { StoreCode = StoreCode, ProductCode = "SET", SetCodeId = setCodeId, Date = new(2026, 12, 28) })).Data!.ToList();

        var tickets = await TicketsAsync(null);
        Assert.Equal([(unresolved, "unresolved"), (whole, "whole"), (child, "child")], tickets.Select(ticket => (ticket.OrderGuid, ticket.Kind!)));
        Assert.Equal((children[0], children[0], "c1", 2m, soldAt), (tickets[2].SetCodeId, tickets[2].ItemNumber, tickets[2].Barcode, tickets[2].Quantity, tickets[2].SoldAt));
        Assert.Equal([whole, child], (await TicketsAsync(children[0])).Select(ticket => ticket.OrderGuid));
        Assert.Equal([unresolved, whole], (await TicketsAsync(children[2])).Select(ticket => ticket.OrderGuid));

        var noDate = await Service.GetTicketsAsync(Operator(), new() { StoreCode = StoreCode, ProductCode = "SET" });
        Assert.Equal(400, noDate.StatusCode);
    }

    // ---- 造数据 ----

    /// <summary>近 28 天：OVER 每天 2 件、LOW 和 HIGH 每天 1 件、IDLE 没卖过；COUNT 是盘过的；NEW1、NEW2 卖过但没进货记录。</summary>
    private async Task SeedListAsync()
    {
        var setting = _data.Enable();
        AddSuppliers();
        foreach (var code in new[] { "OVER", "LOW", "HIGH", "IDLE", "NEW1", "NEW2" })
        {
            _data.AddProduct(code);
        }
        _data.AddProduct("COUNT", supplierCode: "112");
        _data.AddProduct("OPEN", barcode: "OPENITEM");
        _data.AddInvoice(Day(12, 1), [("OVER", 10m), ("LOW", 30m), ("HIGH", 300m), ("IDLE", 5m)]);
        _data.AddDailySales("OVER", Day(12, 10), 56);
        _data.AddDailySales("LOW", Day(12, 10), 28);
        _data.AddDailySales("HIGH", Day(12, 10), 28);
        _data.AddDailySales("NEW1", Day(12, 20), 5);
        _data.AddDailySales("NEW2", Day(12, 21), 9);
        _data.AddDailySales("OPEN", Day(12, 21), 99);
        await _data.RecalculateAsync(setting);
        // 盘点是第 2 批的功能，这里直接放一行盘过的。
        _data.Db.Insertable(new StoreStock
        {
            StoreCode = StoreCode,
            ProductCode = "COUNT",
            Source = StoreStockSources.Counted,
            BaselineQuantity = 50m,
            Quantity = 50m,
            LastCountedAt = Day(12, 30),
            Sales28Days = 140m,
            AverageDailySales = 5m,
            DaysOfCover = 10m,
            IsActive = true,
            CreatedAtUtc = _data.Clock.Now.UtcDateTime,
            UpdatedAtUtc = _data.Clock.Now.UtcDateTime,
        }).ExecuteCommand();
        _data.Db.Updateable<StoreStockSetting>().SetColumns(row => row.UntrackedProductCount == 2).Where(row => row.StoreCode == StoreCode).ExecuteCommand();
    }

    private void AddSuppliers() =>
        _data.Db.Insertable(new List<HBLocalSupplier>
        {
            new() { Guid = "s-200", LocalSupplierCode = "200", Name = "Hot Bargain Warehouse" },
            new() { Guid = "s-112", LocalSupplierCode = "112", Name = "Art Wrap" },
        }).ExecuteCommand();

    private async Task RebuildAsync(StoreStockSetting setting)
    {
        await new StoreInventorySetSales(_data.Db, _data.Posm).RebuildAsync(StoreCode, Day(11, 1), Today, CancellationToken.None);
        await _data.RecalculateAsync(setting);
    }

    /// <summary>把时钟拨到悉尼当地某一刻（夏令时 UTC+11）。</summary>
    private void AtSydney(int month, int day, int hour, int minute) =>
        _data.Clock.Now = new DateTimeOffset(Day(month, day).AddHours(hour).AddMinutes(minute), TimeSpan.FromHours(11));

    private async Task<StockPageDto> ListAsync(StockListQuery query)
    {
        query.StoreCode = StoreCode;
        var result = await Service.GetStocksAsync(Operator(), query);
        Assert.True(result.Success, result.Message);
        return result.Data!;
    }

    private async Task<IEnumerable<string>> CodesAsync(StockListQuery query) =>
        (await ListAsync(query)).Items.Select(item => item.ProductCode);

    private async Task<StockDetailDto> DetailAsync(string productCode) =>
        (await Service.GetDetailAsync(Operator(), StoreCode, productCode)).Data!;

    private static (int, string?) Error<T>(StoreInventoryResult<T> result) => (result.StatusCode, result.ErrorCode);
}

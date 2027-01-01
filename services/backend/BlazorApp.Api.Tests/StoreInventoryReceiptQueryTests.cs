using BlazorApp.Api.Features.StoreInventory;
using BlazorApp.Shared.Models;
using Xunit;
using static BlazorApp.Api.Tests.StoreInventoryTestDatabase;

namespace BlazorApp.Api.Tests;

/// <summary>入库单据的读接口：列表、顶上几个数、核对实收、批量取状态。</summary>
public sealed class StoreInventoryReceiptQueryTests : IDisposable
{
    private readonly StoreInventoryTestDatabase _data = new();

    private StoreInventoryReceiptQueryService Service => new(_data.Context, _data.Clock);

    public void Dispose() => _data.Dispose();

    private static DateTime Day(int month, int day) => new(month >= 7 ? 2026 : 2027, month, day);

    // ---- 列表 ----

    [Fact]
    public async Task 列表_启用日之前的不列_旧系统写过部分入库的老订单算待入库_新的在前()
    {
        var docs = Seed();

        var page = await ListAsync(new());

        Assert.Equal([docs.Order, docs.Invoice, docs.Legacy], page.Items.Select(item => item.DocumentGuid));
        Assert.All(page.Items, item => Assert.Equal("pending", item.Status));
        var invoice = page.Items[1];
        Assert.Equal(("invoice", "INV001", "112", "Art Wrap"), (invoice.DocumentType, invoice.DocumentNo, invoice.SupplierCode, invoice.SupplierName));
        Assert.Equal((new DateOnly(2026, 12, 28), 4, 26m, 1), (invoice.DocumentDate, invoice.LineCount, invoice.Quantity, invoice.UnmatchedCount));
        Assert.Equal((null, true, false), (invoice.CartonCount, invoice.CanReceive, invoice.CanUndo));
        var order = page.Items[0];
        // 作废的箱、印了标还没启用的空箱不算；一共 2 箱，签收了 1 箱。
        Assert.Equal(("order", null, 2, 1), (order.DocumentType, order.SupplierName, order.CartonCount!.Value, order.SignedCartonCount!.Value));
        Assert.Null(page.Items[2].CartonCount);
    }

    [Fact]
    public async Task 列表_筛选和分页()
    {
        var docs = Seed();
        await _data.ReceiveAsync("order", docs.Order);

        async Task<IEnumerable<string>> GuidsAsync(ReceiptListQuery query) => (await ListAsync(query)).Items.Select(item => item.DocumentGuid);

        Assert.Equal([docs.Invoice], await GuidsAsync(new() { DocumentType = "invoice" }));
        Assert.Equal([docs.Order], await GuidsAsync(new() { Status = "received" }));
        Assert.Equal([docs.Invoice, docs.Legacy], await GuidsAsync(new() { Status = "pending" }));
        Assert.Equal([docs.Invoice], await GuidsAsync(new() { Keyword = "art wrap" }));
        Assert.Equal([docs.Invoice], await GuidsAsync(new() { Keyword = "inv001" }));
        Assert.Equal([docs.Invoice], await GuidsAsync(new() { From = new(2026, 12, 28), To = new(2026, 12, 28) }));
        var page = await ListAsync(new() { Page = 2, PageSize = 2 });
        Assert.Equal((3, docs.Legacy), (page.Total, Assert.Single(page.Items).DocumentGuid));

        foreach (var query in new ReceiptListQuery[] { new() { DocumentType = "bad" }, new() { Status = "bad" } })
        {
            query.StoreCode = StoreCode;
            Assert.Equal(400, (await Service.GetDocumentsAsync(Operator(), query)).StatusCode);
        }
    }

    [Fact]
    public async Task 列表_还没入完的_今天入的_和汇总同一个口径()
    {
        var docs = Seed();
        _data.AddProduct("P9");
        var mistaken = _data.AddInvoice(Day(12, 29), [("P9", 5m)]);
        // 订单全入、进货单有 1 行没匹配（部分入库）、另一张入了又撤销。
        await _data.ReceiveAsync("order", docs.Order);
        await _data.ReceiveAsync("invoice", docs.Invoice);
        await _data.ReceiveAsync("invoice", mistaken);
        await _data.Receipts.UndoAsync(Operator(), "invoice", mistaken, new UndoReceiptRequest { Reason = "wrong-document" });

        async Task<IEnumerable<string>> GuidsAsync(ReceiptListQuery query) => (await ListAsync(query)).Items.Select(item => item.DocumentGuid);

        Assert.Equal([mistaken, docs.Invoice, docs.Legacy], await GuidsAsync(new() { Status = "open" }));
        Assert.Equal([docs.Order, docs.Invoice], await GuidsAsync(new() { ReceivedToday = true }));
        Assert.Equal([docs.Invoice], await GuidsAsync(new() { ReceivedToday = true, Status = "open" }));
        var summary = (await Service.GetSummaryAsync(Operator(), StoreCode)).Data!;
        Assert.Equal(2, summary.ReceivedTodayInvoiceCount + summary.ReceivedTodayOrderCount);
        Assert.Equal(3, summary.PendingInvoiceCount + summary.PendingOrderCount + summary.PartialCount);

        // 到了悉尼第二天，「今天入的」就空了；还没入完的不变。
        _data.Clock.Now = new DateTimeOffset(2027, 1, 1, 13, 0, 0, TimeSpan.Zero);
        Assert.Empty(await GuidsAsync(new() { ReceivedToday = true }));
        Assert.Equal(3, (await ListAsync(new() { Status = "open" })).Total);
    }

    [Fact]
    public async Task 列表_入库后写明谁几点入的_撤销后写明为什么_重新入库就不再提()
    {
        var docs = Seed();

        async Task<ReceiptDocumentDto> InvoiceAsync(bool canReceive = true) =>
            Assert.Single((await Service.GetDocumentsAsync(
                Operator(canReceive: canReceive), new() { StoreCode = StoreCode, DocumentType = "invoice" })).Data!.Items);

        await _data.ReceiveAsync("invoice", docs.Invoice);
        var received = await InvoiceAsync();
        // 1 行没匹配到商品，所以是部分入库；还能再点，也能撤销。
        Assert.Equal(("partial", 1, 24m, 1), (received.Status, received.ReceivedLineCount, received.ReceivedQuantity, received.UnmatchedCount));
        Assert.Equal((Today.AddHours(14).AddMinutes(30), "manual", "Lily"), (received.ReceivedAt!.Value, received.Method, received.OperatorName));
        Assert.Equal((true, true, null), (received.CanReceive, received.CanUndo, received.UndoneAt));
        // 只能看的账号（仓库经理看别的店）两个按钮都没有。
        Assert.Equal((false, false), (await InvoiceAsync(canReceive: false)) is var viewer ? (viewer.CanReceive, viewer.CanUndo) : default);

        _data.Clock.Now = _data.Clock.Now.AddMinutes(10);
        await _data.Receipts.UndoAsync(Operator(), "invoice", docs.Invoice, new UndoReceiptRequest { Reason = "wrong-quantity" });
        var undone = await InvoiceAsync();
        Assert.Equal(("pending", 0, 0m), (undone.Status, undone.ReceivedLineCount, undone.ReceivedQuantity));
        Assert.Equal((Today.AddHours(14).AddMinutes(40), "wrong-quantity"), (undone.UndoneAt!.Value, undone.UndoReason));
        Assert.Equal((null, null, true, false), (undone.ReceivedAt, undone.OperatorName, undone.CanReceive, undone.CanUndo));

        await _data.ReceiveAsync("invoice", docs.Invoice);
        Assert.Null((await InvoiceAsync()).UndoneAt);
    }

    [Fact]
    public async Task 列表和批量状态_自动入库的没有操作人_不返回姓名()
    {
        var docs = Seed();
        _data.Clock.Now = _data.Clock.Now.AddDays(7);
        // 超期没点的进货单，和签过一箱的仓库订单。
        Assert.Equal(2, await _data.Receipts.AutoReceiveAsync(StoreCode, CancellationToken.None));

        var listed = (await ListAsync(new())).Items.Where(item => item.ReceivedAt != null).ToDictionary(item => item.DocumentGuid);
        Assert.Equal(("overdue", null), (listed[docs.Invoice].Method, listed[docs.Invoice].OperatorName));
        Assert.Equal(("on-sign", null), (listed[docs.Order].Method, listed[docs.Order].OperatorName));
        var status = Assert.Single((await Service.GetStatusesAsync(
            Operator(), new ReceiptStatusesRequest { DocumentType = "invoice", DocumentGuids = [docs.Invoice] })).Data!);
        Assert.Equal(("overdue", null), (status.Method, status.OperatorName));
    }

    [Fact]
    public async Task 列表_启用日后来往后改了_入过库的单据还在()
    {
        var docs = Seed();
        await _data.ReceiveAsync("invoice", docs.Invoice);

        _data.Db.Updateable<StoreStockSetting>().SetColumns(row => row.EnabledDate == Today).Where(row => row.StoreCode == StoreCode).ExecuteCommand();

        Assert.Equal([docs.Invoice], (await ListAsync(new())).Items.Select(item => item.DocumentGuid));
    }

    // ---- 顶上几个数 ----

    [Fact]
    public async Task 汇总_待入库分两种_部分入库_今天入库_近30天撤销按原因分()
    {
        var docs = Seed();
        _data.AddProduct("P9");
        var mistaken = _data.AddInvoice(Day(12, 29), [("P9", 5m)]);
        await _data.ReceiveAsync("invoice", docs.Invoice);
        await _data.ReceiveAsync("order", docs.Order);
        await _data.ReceiveAsync("invoice", mistaken);
        await _data.Receipts.UndoAsync(Operator(), "invoice", mistaken, new UndoReceiptRequest { Reason = "wrong-document" });

        var summary = (await Service.GetSummaryAsync(Operator(), StoreCode)).Data!;

        Assert.Equal((1, 1, 1), (summary.PendingInvoiceCount, summary.PendingOrderCount, summary.PartialCount));
        // 今天入了又撤销的那 5 件不算。
        Assert.Equal((34m, 1, 1), (summary.ReceivedTodayQuantity, summary.ReceivedTodayInvoiceCount, summary.ReceivedTodayOrderCount));
        Assert.Equal((1, 1), (summary.UndoneLast30DaysCount, summary.UndoneLast30DaysByReason["wrong-document"]));

        // 到了悉尼第二天，「今天入库」归零；撤销还在 30 天内。
        _data.Clock.Now = new DateTimeOffset(2027, 1, 1, 13, 0, 0, TimeSpan.Zero);
        summary = (await Service.GetSummaryAsync(Operator(), StoreCode)).Data!;
        Assert.Equal((0m, 1), (summary.ReceivedTodayQuantity, summary.UndoneLast30DaysCount));
        _data.Clock.Now = _data.Clock.Now.AddDays(30);
        Assert.Equal(0, (await Service.GetSummaryAsync(Operator(), StoreCode)).Data!.UndoneLast30DaysCount);
    }

    // ---- 核对实收 ----

    [Fact]
    public async Task 核对实收_要处理的在前_没匹配的按单据写的显示_套装能逐个子项改()
    {
        _data.Enable();
        _data.AddProduct("P1", itemNumber: "B-2");
        _data.AddProduct("SET", itemNumber: "A-1", barcode: "main", productType: 1);
        var children = _data.AddSetChildren("SET", 1, "c1", "c2");
        _data.AddProduct("OPEN", barcode: "OPENITEM");
        var invoice = _data.AddInvoice(Day(12, 28), [("P1", 24m), (null, 2m), ("P1", 0m), ("OPEN", 1m)]);
        var setLine = _data.AddInvoiceLine(invoice, "SET", 6m, barcode: "main");
        var childLine = _data.AddInvoiceLine(invoice, "SET", 3m, barcode: "c2");

        var detail = (await Service.GetDetailAsync(Operator(), "invoice", invoice)).Data!;

        Assert.Equal((StoreCode, "pending", 6), (detail.StoreCode, detail.Document.Status, detail.Document.LineCount));
        Assert.Equal(["ready", "ready", "ready", "unmatched", "ignored", "ignored"], detail.Lines.Select(line => line.State));
        var set = detail.Lines.Single(line => line.LineGuid == setLine);
        Assert.Equal((6m, 6m, 0m), (set.DocumentQuantity, set.RemainingQuantity, set.ReceivedQuantity));
        Assert.Equal([(children[0], "c1", 6m), (children[1], "c2", 6m)], set.Children.Select(child => (child.SetCodeId, child.Barcode!, child.RemainingQuantity)));
        // 单据行写的是子项码：只进那一个子项。
        Assert.Equal([children[1]], detail.Lines.Single(line => line.LineGuid == childLine).Children.Select(child => child.SetCodeId));
        var unmatched = detail.Lines.Single(line => line.State == "unmatched");
        Assert.Equal((null, "没匹配到的行", "unknown", 0m), (unmatched.ProductCode, unmatched.ProductName, unmatched.Barcode, unmatched.RemainingQuantity));

        // c1 实收 5、c2 实收 6；入完再看，剩余都是 0。
        await _data.ReceiveAsync("invoice", invoice,
            new ReceiveLineRequest { LineGuid = setLine, Children = [new ReceiveChildRequest { SetCodeId = children[0], Quantity = 5m }] });
        detail = (await Service.GetDetailAsync(Operator(), "invoice", invoice)).Data!;
        Assert.Equal(["unmatched", "received", "received", "received", "ignored", "ignored"], detail.Lines.Select(line => line.State));
        set = detail.Lines.Single(line => line.LineGuid == setLine);
        Assert.Equal((5.5m, 0m), (set.ReceivedQuantity, set.RemainingQuantity));
        Assert.Equal([(5m, 0m), (6m, 0m)], set.Children.Select(child => (child.ReceivedQuantity, child.RemainingQuantity)));
        // 24 + 5 + 6 + 3
        Assert.Equal((3, 38m), (detail.Document.ReceivedLineCount, detail.Document.ReceivedQuantity));
    }

    [Fact]
    public async Task 核对实收_仓库订单签收了一部分_剩下的还能入()
    {
        _data.Enable();
        _data.AddProduct("P1");
        _data.AddProduct("P2");
        var order = _data.AddOrder(Day(12, 29), [("P1", 10m, 10m), ("P2", 5m, 5m)]);
        var carton = _data.AddCartonInTransit(order, [("P1", 4)]);
        _data.AddCartonInTransit(order, [("P1", 6), ("P2", 5)]);
        Sign(carton);
        await _data.Receipts.ReceiveSignedAsync([order], "u-lily", "Lily");

        var detail = (await Service.GetDetailAsync(Operator(), "order", order)).Data!;

        Assert.Equal(("partial", "on-sign", 2, 1), (detail.Document.Status, detail.Document.Method, detail.Document.CartonCount!.Value, detail.Document.SignedCartonCount!.Value));
        Assert.Equal(
            [("P1", "ready", 4m, 6m), ("P2", "ready", 0m, 5m)],
            detail.Lines.Select(line => (line.ItemNumber!, line.State, line.ReceivedQuantity, line.RemainingQuantity)));
    }

    [Fact]
    public async Task 核对实收_启用日之前的说明不用入_别的店和不存在的回同一句()
    {
        var docs = Seed();
        var other = _data.AddInvoice(Day(12, 28), [("P1", 1m)], storeCode: OtherStoreCode);
        _data.Enable(storeCode: OtherStoreCode);

        var before = await Service.GetDetailAsync(Operator(), "invoice", docs.BeforeEnabled);
        Assert.Equal((409, StoreInventoryErrorCodes.DocumentBeforeEnabled), (before.StatusCode, before.ErrorCode));
        var foreign = await Service.GetDetailAsync(Operator(), "invoice", other);
        var missing = await Service.GetDetailAsync(Operator(), "invoice", "nope");
        Assert.Equal((404, missing.Message), (foreign.StatusCode, foreign.Message));
        Assert.Equal(400, (await Service.GetDetailAsync(Operator(), "bad", docs.Invoice)).StatusCode);
    }

    // ---- 批量取状态（现有的进货单列表、仓库订单列表用） ----

    [Fact]
    public async Task 批量状态_没启用的店_没完成的订单不返回_启用日之前的标明()
    {
        var docs = Seed();
        var otherStore = _data.AddInvoice(Day(12, 28), [("P1", 1m)], storeCode: OtherStoreCode);
        var unfinished = _data.AddOrder(Day(12, 29), [("P1", 5m, null)], flowStatus: 1);
        await _data.ReceiveAsync("invoice", docs.Invoice);
        // 两家店都归这个账号管，但 1020 没启用库存。
        var both = new StoreInventoryOperator(
            "u-lily", "Lily", CanManage: false,
            [new StoreInventoryStore(StoreCode, "Orion", true), new StoreInventoryStore(OtherStoreCode, "Inala", true)]);

        async Task<Dictionary<string, ReceiptStatusDto>> StatusesAsync(string type, params string[] guids) =>
            (await Service.GetStatusesAsync(both, new ReceiptStatusesRequest { DocumentType = type, DocumentGuids = [.. guids] }))
                .Data!.ToDictionary(item => item.DocumentGuid);

        var invoices = await StatusesAsync("invoice", docs.Invoice, docs.BeforeEnabled, otherStore, "nope");
        Assert.Equal(new HashSet<string> { docs.BeforeEnabled, docs.Invoice }, invoices.Keys.ToHashSet());
        Assert.Equal(("partial", "manual", "Lily", true, true), Facts(invoices[docs.Invoice]));
        Assert.Equal(("before-enabled", null, null, false, false), Facts(invoices[docs.BeforeEnabled]));
        var orders = await StatusesAsync("order", docs.Order, docs.Legacy, unfinished);
        Assert.Equal(new HashSet<string> { docs.Legacy, docs.Order }, orders.Keys.ToHashSet());
        Assert.Equal("pending", orders[docs.Legacy].Status);

        Assert.Equal(400, (await Service.GetStatusesAsync(both, new ReceiptStatusesRequest { DocumentType = "bad" })).StatusCode);
        var tooMany = Enumerable.Range(0, 501).Select(index => $"g{index}").ToList();
        Assert.Equal(400, (await Service.GetStatusesAsync(both, new ReceiptStatusesRequest { DocumentType = "invoice", DocumentGuids = tooMany })).StatusCode);

        static (string, string?, string?, bool, bool) Facts(ReceiptStatusDto item) =>
            (item.Status, item.Method, item.OperatorName, item.CanReceive, item.CanUndo);
    }

    // ---- 造数据 ----

    private sealed record Documents(string Invoice, string Order, string Legacy, string BeforeEnabled);

    /// <summary>启用日 12-15。进货单 4 行（1 行没匹配、1 行数量 0、1 行无码商品），仓库订单 2 箱签收了 1 箱。</summary>
    private Documents Seed()
    {
        _data.Enable();
        _data.Db.Insertable(new HBLocalSupplier { Guid = "s-112", LocalSupplierCode = "112", Name = "Art Wrap" }).ExecuteCommand();
        _data.AddProduct("P1");
        _data.AddProduct("P2");
        _data.AddProduct("OPEN", barcode: "OPENITEM");
        var invoice = _data.AddInvoice(Day(12, 28), [("P1", 24m), (null, 2m), ("P2", 0m), ("OPEN", 0m)]);
        var order = _data.AddOrder(Day(12, 29), [("P1", 10m, 10m)]);
        Sign(_data.AddCartonInTransit(order, [("P1", 4)]));
        // 另一箱是以前签收过、退回总仓又装了这张订单的旧箱：签收时间还在，但货还没到。
        var reused = _data.AddCartonInTransit(order, [("P1", 6)]);
        _data.Db.Updateable<PackCarton>().SetColumns(row => row.ReceivedAtUtc == Day(11, 1)).Where(row => row.CartonGUID == reused).ExecuteCommand();
        var voided = _data.AddCartonInTransit(order, []);
        _data.Db.Updateable<PackCarton>().SetColumns(row => row.Status == PackCartonStatuses.Voided).Where(row => row.CartonGUID == voided).ExecuteCommand();
        var blank = _data.AddCartonInTransit(order, []);
        _data.Db.Updateable<PackCarton>().SetColumns(row => row.BatchGUID == "batch-1").Where(row => row.CartonGUID == blank).ExecuteCommand();
        // 旧的 HQ 同步给老订单写过 InboundStatus = 1。
        var legacy = _data.AddOrder(Day(12, 20), [("P2", 3m, 3m)], inboundStatus: 1);
        var before = _data.AddInvoice(Day(12, 10), [("P1", 7m)]);
        return new Documents(invoice, order, legacy, before);
    }

    private void Sign(string cartonGuid)
    {
        var at = _data.Clock.Now.UtcDateTime;
        _data.Db.Updateable<PackCarton>()
            .SetColumns(row => row.ReceivedAtUtc == at)
            .SetColumns(row => row.OwnerCode == StoreCode)
            .Where(row => row.CartonGUID == cartonGuid)
            .ExecuteCommand();
    }

    private async Task<ReceiptDocumentPageDto> ListAsync(ReceiptListQuery query)
    {
        query.StoreCode = StoreCode;
        var result = await Service.GetDocumentsAsync(Operator(), query);
        Assert.True(result.Success, result.Message);
        return result.Data!;
    }
}

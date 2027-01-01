using System.Reflection;
using System.Runtime.CompilerServices;
using AutoMapper;
using BlazorApp.Api.Data;
using BlazorApp.Api.Features.StoreInventory;
using BlazorApp.Api.Features.StoreOrders.Lifecycle.Infrastructure;
using BlazorApp.Api.Interfaces;
using BlazorApp.Api.Interfaces.React;
using BlazorApp.Api.Services.React;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using BlazorApp.Shared.Models.HBweb;
using Microsoft.Extensions.Logging.Abstractions;
using Moq;
using SqlSugar;
using Xunit;
using static BlazorApp.Api.Tests.StoreInventoryTestDatabase;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 已入库的单据，撤销入库之前不能改商品和数量、删行、整单替换、改分店、删除，也不能把订单退回。
/// 走真实的进货单服务和订单服务，不单测护栏本身；没启用库存的分店每一条都要照常能改。
/// </summary>
public sealed class StoreInventoryReceiptGuardTests : IDisposable
{
    private const string UndoFirst = StoreInventoryErrorCodes.UndoReceiptFirst;
    private readonly StoreInventoryTestDatabase _data = new();

    public void Dispose() => _data.Dispose();

    private static DateTime Day(int month, int day) => new(month >= 7 ? 2026 : 2027, month, day);

    // ---- 进货单 ----

    [Fact]
    public async Task 已入库的进货单_改数量_换商品_删行_整单替换_改分店_改入库日期_删除_都要先撤销()
    {
        _data.Enable(Day(12, 20), isNewStore: true);
        _data.AddProduct("P1");
        _data.AddProduct("P2");
        var invoice = _data.AddInvoice(Day(12, 28), [("P1", 10m)]);
        var line = Assert.Single(_data.InvoiceLines(invoice)).DetailGUID;
        await ReceiveAsync("invoice", invoice);
        var service = InvoiceService();

        var attempts = new Dictionary<string, string?>
        {
            ["改数量"] = (await service.BatchUpsertDetailsAsync(invoice, [new() { DetailGUID = line, Quantity = 12m }], "tester")).ErrorCode,
            ["换商品"] = (await service.BatchUpsertDetailsAsync(invoice, [new() { DetailGUID = line, ProductCode = "P2" }], "tester")).ErrorCode,
            ["删行"] = (await service.DeleteDetailsAsync(invoice, [line], "tester")).ErrorCode,
            ["整单替换"] = (await service.PasteDetailsAsync(Paste(invoice, "replace"), "tester")).ErrorCode,
            ["改分店"] = (await service.UpdateAsync(invoice, new UpdateInvoiceRequest { StoreCode = OtherStoreCode })).ErrorCode,
            ["改入库日期"] = (await service.UpdateAsync(invoice, new UpdateInvoiceRequest { InboundDate = Day(12, 29) })).ErrorCode,
            ["直接改入库状态"] = (await service.UpdateAsync(invoice, new UpdateInvoiceRequest { InboundStatus = 0 })).ErrorCode,
            ["删除"] = (await service.DeleteAsync(invoice, "tester")).ErrorCode,
        };

        Assert.All(attempts, attempt => Assert.True(attempt.Value == UndoFirst, $"{attempt.Key}：{attempt.Value}"));
        var unchanged = Assert.Single(_data.InvoiceLines(invoice));
        Assert.Equal(("P1", 10m), (unchanged.ProductCode, unchanged.Quantity));
        Assert.Equal((StoreCode, false, InboundStatuses.Received), (_data.Invoice(invoice).StoreCode, _data.Invoice(invoice).IsDeleted, _data.Invoice(invoice).InboundStatus));

        // 撤销之后照常能改。
        await UndoAsync("invoice", invoice);
        AssertSuccess(await service.BatchUpsertDetailsAsync(invoice, [new() { DetailGUID = line, Quantity = 12m }], "tester"));
        await ReceiveAsync("invoice", invoice);
        Assert.Equal(12m, _data.Stock("P1")!.Quantity);
        await UndoAsync("invoice", invoice);
        AssertSuccess(await service.DeleteAsync(invoice, "tester"));
    }

    [Fact]
    public async Task 已入库的进货单_改价_改备注_入库日期原样提交_都不拦()
    {
        _data.Enable(Day(12, 20), isNewStore: true);
        _data.AddProduct("P1");
        var invoice = _data.AddInvoice(Day(12, 28), [("P1", 10m)]);
        var line = Assert.Single(_data.InvoiceLines(invoice)).DetailGUID;
        await ReceiveAsync("invoice", invoice);
        var service = InvoiceService();

        // 页面保存一行时会把没改过的数量、商品一起带上来。
        AssertSuccess(await service.BatchUpsertDetailsAsync(
            invoice, [new() { DetailGUID = line, ProductCode = "P1", Quantity = 10m, PurchasePrice = 3m }], "tester"));
        AssertSuccess(await service.BatchUpdateDetailsAsync(
            invoice,
            new BatchUpdateInvoiceDetailsRequest
            {
                Items = [new() { DetailGUID = line }],
                EditFields = new UpdateToStorePricesFields { UpdateRetailPrice = true, RetailPrice = 8m },
            },
            "tester"));
        AssertSuccess(await service.UpdateAsync(invoice, new UpdateInvoiceRequest
        {
            StoreCode = StoreCode,
            InboundDate = _data.Invoice(invoice).InboundDate,
            Remarks = "补一句备注",
        }));

        Assert.Equal(3m, Assert.Single(_data.InvoiceLines(invoice)).PurchasePrice);
        Assert.Equal(InboundStatuses.Received, _data.Invoice(invoice).InboundStatus);
    }

    [Fact]
    public async Task 已入库的进货单又加了行_退回部分入库_再点一次只补新加的行()
    {
        _data.Enable(Day(12, 20), isNewStore: true);
        _data.AddProduct("P1");
        _data.AddProduct("P2");
        var invoice = _data.AddInvoice(Day(12, 28), [("P1", 10m)]);
        await ReceiveAsync("invoice", invoice);
        var service = InvoiceService();

        AssertSuccess(await service.BatchUpsertDetailsAsync(
            invoice, [new() { ProductCode = "P2", ItemNumber = "P2", Barcode = "9P2", ProductName = "补录", Quantity = 4m, PurchasePrice = 1m }], "tester"));
        Assert.Equal(InboundStatuses.Partial, _data.Invoice(invoice).InboundStatus);

        var second = await ReceiveAsync("invoice", invoice);
        Assert.Equal(("received", 1, 4m), (second.Status, second.LineCount, second.Quantity));
        Assert.Equal(10m, _data.Stock("P1")!.Quantity);
        Assert.Equal(4m, _data.Stock("P2")!.Quantity);

        // 粘贴追加也一样；没匹配到商品的行，入库后仍是部分入库。
        AssertSuccess(await service.PasteDetailsAsync(Paste(invoice, "append"), "tester"));
        Assert.Equal(InboundStatuses.Partial, _data.Invoice(invoice).InboundStatus);
    }

    [Fact]
    public async Task 部分入库的进货单_没入库的行随便改删_已入库的行仍然拦()
    {
        _data.Enable(Day(12, 20), isNewStore: true);
        _data.AddProduct("P1");
        _data.AddProduct("P2");
        var invoice = _data.AddInvoice(Day(12, 28), [("P1", 10m), (null, 6m), (null, 1m)]);
        await ReceiveAsync("invoice", invoice);
        var received = _data.InvoiceLines(invoice).Single(line => line.ProductCode == "P1").DetailGUID;
        var unmatched = _data.InvoiceLines(invoice).Where(line => line.ProductCode == null).Select(line => line.DetailGUID).ToList();
        var service = InvoiceService();

        AssertSuccess(await service.BatchUpsertDetailsAsync(
            invoice, [new() { DetailGUID = unmatched[0], ProductCode = "P2", Quantity = 5m }], "tester"));
        AssertSuccess(await service.DeleteDetailsAsync(invoice, [unmatched[1]], "tester"));
        Assert.Equal(UndoFirst, (await service.DeleteDetailsAsync(invoice, [received], "tester")).ErrorCode);
        Assert.Equal(UndoFirst, (await service.BatchUpsertDetailsAsync(
            invoice, [new() { DetailGUID = received, Quantity = 1m }], "tester")).ErrorCode);

        var second = await ReceiveAsync("invoice", invoice);
        Assert.Equal(("received", 5m), (second.Status, second.Quantity));
    }

    [Fact]
    public async Task 没启用库存的分店_入库状态是什么都照常能改能删()
    {
        _data.AddProduct("P1");
        var invoice = _data.AddInvoice(Day(12, 28), [("P1", 10m)]);
        var line = Assert.Single(_data.InvoiceLines(invoice)).DetailGUID;
        var service = InvoiceService();

        AssertSuccess(await service.UpdateAsync(invoice, new UpdateInvoiceRequest { InboundStatus = 2, InboundDate = Day(12, 29) }));
        AssertSuccess(await service.BatchUpsertDetailsAsync(invoice, [new() { DetailGUID = line, Quantity = 12m }], "tester"));
        AssertSuccess(await service.PasteDetailsAsync(Paste(invoice, "replace"), "tester"));
        AssertSuccess(await service.UpdateAsync(invoice, new UpdateInvoiceRequest { InboundStatus = 0, InboundDate = Day(12, 30) }));
        AssertSuccess(await service.DeleteAsync(invoice, "tester"));

        Assert.True(_data.Invoice(invoice).IsDeleted);
        Assert.Empty(_data.Db.Queryable<StoreStockMovement>().ToList());
    }

    [Fact]
    public async Task 关掉分店开关之后_入过库的单据照旧能改()
    {
        _data.Enable(Day(12, 20), isNewStore: true);
        _data.AddProduct("P1");
        var invoice = _data.AddInvoice(Day(12, 28), [("P1", 10m)]);
        await ReceiveAsync("invoice", invoice);
        _data.Db.Updateable<StoreStockSetting>().SetColumns(row => row.IsEnabled == false).Where(row => row.StoreCode == StoreCode).ExecuteCommand();

        AssertSuccess(await InvoiceService().DeleteAsync(invoice, "tester"));
    }

    [Fact]
    public async Task 入库和撤销不改单据的更新时间_按更新时间筛的列表不受影响()
    {
        _data.Enable(Day(12, 20), isNewStore: true);
        _data.AddProduct("P1");
        var invoice = _data.AddInvoice(Day(12, 28), [("P1", 10m)]);
        var order = _data.AddOrder(Day(12, 28), [("P1", 10m, null)]);

        foreach (var (type, guid) in new[] { ("invoice", invoice), ("order", order) })
        {
            await ReceiveAsync(type, guid);
            await UndoAsync(type, guid);
        }

        Assert.Equal(Day(12, 28), _data.Invoice(invoice).UpdatedAt);
        Assert.Equal(Day(12, 28), _data.Order(order).UpdatedAt);
    }

    // ---- 仓库订单 ----

    [Fact]
    public async Task 已入库的订单_单张退回_批量退回_删除都要先撤销_撤销后照常()
    {
        _data.Enable(Day(12, 20), isNewStore: true);
        _data.AddProduct("P1");
        var order = _data.AddOrder(Day(12, 28), [("P1", 10m, 10m)]);
        var other = _data.AddOrder(Day(12, 28), [("P1", 5m, 5m)]);
        await ReceiveAsync("order", order);
        var service = _data.Orders();

        Assert.Equal(UndoFirst, (await service.UpdateOrderStatusAsync(order, 1)).ErrorCode);
        Assert.Equal(UndoFirst, (await service.BatchUpdateOrderStatusAsync([other, order], 1)).ErrorCode);
        var deleted = await service.DeleteOrderAsync(order);
        Assert.False(deleted.Success);
        Assert.Contains("先撤销入库", deleted.Message);
        Assert.Equal((2, false), (_data.Order(order).FlowStatus, _data.Order(order).IsDeleted));
        Assert.Equal(2, _data.Order(other).FlowStatus);

        await UndoAsync("order", order);
        AssertSuccess(await service.BatchUpdateOrderStatusAsync([other, order], 1));
        AssertSuccess(await service.DeleteOrderAsync(order));
        Assert.True(_data.Order(order).IsDeleted);
    }

    [Fact]
    public async Task 刚查过还没入库_分店正好在这时点了入库_订单就退不回去()
    {
        _data.Enable(Day(12, 20), isNewStore: true);
        _data.AddProduct("P1");
        var order = _data.AddOrder(Day(12, 28), [("P1", 10m, 10m)]);
        var store = new StoreInventoryReceiptService(_data.NewContext(), _data.Clock, NullLogger<StoreInventoryReceiptService>.Instance);
        var review = await _data.ReviewAsync("order", order);
        var received = false;
        _data.Db.Aop.OnLogExecuting = (sql, _) =>
        {
            if (!received && IsOrderHeaderUpdate(sql))
            {
                received = Task.Run(() => store.ReceiveAsync(Operator(), "order", order, review)).GetAwaiter().GetResult().Success;
            }
        };

        var result = await _data.Orders().UpdateOrderStatusAsync(order, 1);

        Assert.True(received);
        Assert.Equal("ORDER_STATUS_CONFLICT", result.ErrorCode);
        Assert.Equal((2, InboundStatuses.Received), (_data.Order(order).FlowStatus, _data.Order(order).InboundStatus));
        Assert.Equal(10m, _data.Stock("P1")!.Quantity);
    }

    [Fact]
    public async Task 批量改状态_查过之后有一张被入库了_只有那一张不改()
    {
        _data.Enable(Day(12, 20), isNewStore: true);
        _data.AddProduct("P1");
        var untouched = _data.AddOrder(Day(12, 28), [("P1", 5m, 5m)]);
        // 空和 0 都是「没入库」。
        var zero = _data.AddOrder(Day(12, 28), [("P1", 5m, 5m)], inboundStatus: InboundStatuses.NotReceived);
        var received = _data.AddOrder(Day(12, 28), [("P1", 10m, 10m)]);
        await ReceiveAsync("order", received);

        // 更新行数比要改的少，处理器会整批回滚（BatchUpdateOrderStatusHandler）。
        var affected = await new SqlSugarStoreOrderLifecyclePersistence(_data.Context)
            .CompareExchangeStatusGroupAsync([untouched, zero, received], 2, null, 1, Today, "tester");

        Assert.Equal(2, affected);
        Assert.Equal((1, 1, 2), (_data.Order(untouched).FlowStatus, _data.Order(zero).FlowStatus, _data.Order(received).FlowStatus));
    }

    [Fact]
    public async Task 旧系统同步来的入库状态1_没有流水_不当成已入库()
    {
        _data.Enable(Day(12, 20));
        _data.AddProduct("P1");
        var legacy = _data.AddOrder(Day(8, 1), [("P1", 10m, 10m)], inboundStatus: 1);

        AssertSuccess(await _data.Orders().UpdateOrderStatusAsync(legacy, 1));
        AssertSuccess(await _data.Orders().DeleteOrderAsync(legacy));
    }

    [Fact]
    public async Task 没启用库存的分店_订单照常退回和删除()
    {
        _data.AddProduct("P1");
        var order = _data.AddOrder(Day(12, 28), [("P1", 10m, 10m)], inboundStatus: 2);

        AssertSuccess(await _data.Orders().UpdateOrderStatusAsync(order, 1));
        AssertSuccess(await _data.Orders().DeleteOrderAsync(order));
    }

    private async Task<ReceiptOutcomeDto> ReceiveAsync(string type, string guid)
    {
        var result = await _data.ReceiveAsync(type, guid);
        Assert.True(result.Success, $"{result.ErrorCode} {result.Message}");
        return result.Data!;
    }

    private async Task UndoAsync(string type, string guid)
    {
        var result = await _data.Receipts.UndoAsync(Operator(), type, guid, new UndoReceiptRequest { Reason = "wrong-quantity" });
        Assert.True(result.Success, $"{result.ErrorCode} {result.Message}");
    }

    private static void AssertSuccess<T>(ApiResponse<T> response) => Assert.True(response.Success, $"{response.ErrorCode} {response.Message}");

    private static PasteDetailsRequest Paste(string invoiceGuid, string mode) => new()
    {
        InvoiceGuid = invoiceGuid,
        Mode = mode,
        Items = { new PastedDetailItemDto { ItemNumber = "NEW", Barcode = "9300000000001", Quantity = 3, PurchasePrice = 4m } },
    };

    private LocalSupplierInvoicesReactService InvoiceService()
    {
        var autoPricing = new Mock<IAutoPricingService>();
        autoPricing.Setup(service => service.GetAllActiveStrategiesAsync()).ReturnsAsync(new List<PricingStrategy>());
        var hq = (HqSqlSugarContext)RuntimeHelpers.GetUninitializedObject(typeof(HqSqlSugarContext));
        typeof(HqSqlSugarContext).GetField("_db", BindingFlags.Instance | BindingFlags.NonPublic)!.SetValue(hq, Mock.Of<ISqlSugarClient>());
        return new LocalSupplierInvoicesReactService(
            _data.Context,
            hq,
            Mock.Of<IMapper>(),
            NullLogger<LocalSupplierInvoicesReactService>.Instance,
            autoPricing.Object,
            WarehouseProductChangeHistoryTestDouble.CreateNoop());
    }
}

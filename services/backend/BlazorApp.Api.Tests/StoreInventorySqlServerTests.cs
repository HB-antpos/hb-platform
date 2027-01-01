using BlazorApp.Api.Data;
using BlazorApp.Api.Features.StoreInventory;
using BlazorApp.Shared.Models;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;
using static BlazorApp.Api.Tests.StoreInventoryTestDatabase;

namespace BlazorApp.Api.Tests;

public sealed class StoreInventorySqlServerFactAttribute : FactAttribute
{
    public const string ConnectionEnvironmentVariable = "HB_TEST_SQLSERVER_CONNECTION";

    public StoreInventorySqlServerFactAttribute()
    {
        if (string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable(ConnectionEnvironmentVariable)))
        {
            Skip = $"未配置 {ConnectionEnvironmentVariable}，跳过分店库存的真实 SQL Server 集成测试。";
        }
    }
}

public sealed class StoreInventorySqlServerTheoryAttribute : TheoryAttribute
{
    public StoreInventorySqlServerTheoryAttribute() => Skip = new StoreInventorySqlServerFactAttribute().Skip;
}

/// <summary>
/// 分店库存在真实 SQL Server 上的回归，只管 SQLite 测不出来的：SQL 翻译、几个人同时点、两家店同时入库、和销量统计抢锁。
/// 连接设置照生产的来：事务外的查询自动带 NOLOCK，事务里按隔离级别持锁，主库没开读已提交快照。
/// </summary>
[Trait("Category", "SQL")]
public sealed class StoreInventorySqlServerTests : IDisposable
{
    private readonly StoreInventoryTestDatabase _data =
        new(Environment.GetEnvironmentVariable(StoreInventorySqlServerFactAttribute.ConnectionEnvironmentVariable));

    public void Dispose() => _data.Dispose();

    private static DateTime Day(int month, int day) => new(month >= 7 ? 2026 : 2027, month, day);

    private StoreInventoryRefresher Refresher =>
        new(_data.Context, _data.PosmContext, _data.Clock, NullLogger<StoreInventoryRefresher>.Instance);

    private StoreInventoryReceiptService NewReceipts() =>
        new(_data.NewContext(), _data.Clock, NullLogger<StoreInventoryReceiptService>.Instance);

    /// <summary>几个人同时点：各用各的连接，一起出发。</summary>
    private Task<T[]> AtOnceAsync<T>(params Func<StoreInventoryReceiptService, Task<T>>[] actions)
    {
        var start = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var tasks = actions.Select(action => Task.Run(async () =>
        {
            var receipts = NewReceipts();
            await start.Task;
            return await action(receipts);
        })).ToArray();
        start.SetResult();
        return Task.WhenAll(tasks);
    }

    [StoreInventorySqlServerFact]
    public async Task 从启用到入库再到撤销_每个接口在真库上都跑得通()
    {
        _data.AddScheduledTaskTables();
        _data.Db.Insertable(new HBLocalSupplier { Guid = "supplier-112", LocalSupplierCode = "112", Name = "Brazco" }).ExecuteCommand();
        _data.AddProduct("P1", supplierCode: "112");
        _data.AddProduct("NEW", supplierCode: "112");
        _data.AddProduct("SET", barcode: "main", productType: 1, retailPrice: 12m);
        var children = _data.AddSetChildren("SET", 1, "c1", "c2", "c3");
        _data.AddInvoice(Day(12, 2), [("P1", 24m), ("SET", 6m)]);
        _data.AddDailySales("P1", Day(12, 10), 20);
        _data.AddDailySales("NEW", Day(12, 10), 3);
        _data.AddTicket(Day(12, 10).AddHours(10), ("SET", "c1", null, 4m, 2));
        var invoice = _data.AddInvoice(Day(12, 20), [("P1", 24m), ("SET", 1m), (null, 5m)]);
        var order = _data.AddOrder(Day(12, 22), [("P1", 6m, 6m)]);
        var op = new StoreInventoryOperator("u-amy", "Amy", CanManage: true, [new StoreInventoryStore(StoreCode, "Orion", CanReceive: true)]);

        var settings = new StoreInventorySettingsService(_data.Context, _data.Clock);
        var saved = await settings.SaveAsync(op, StoreCode, new SaveStoreInventorySettingRequest
        {
            IsEnabled = true, EnabledDate = new DateOnly(2026, 12, 15), AutoReceiveInvoiceDays = 7,
        });
        Assert.True(saved.Success, saved.Message);
        Assert.False(await Refresher.IsSalesFullRefreshRunningAsync());
        Assert.Equal([StoreCode], await Refresher.GetEnabledStoreCodesAsync());
        Assert.Equal(StoreInventoryRefreshOutcome.Recalculated, await Refresher.RefreshAsync(StoreCode, CancellationToken.None));
        Assert.Equal(new DateOnly(2027, 1, 1), Assert.Single((await settings.GetStoresAsync(op)).Stores).StockDate);

        var stocks = new StoreInventoryStockService(_data.Context, _data.PosmContext, _data.Clock);
        async Task<string[]> ListAsync(StockListQuery query)
        {
            query.StoreCode = StoreCode;
            var page = await stocks.GetStocksAsync(op, query);
            Assert.True(page.Success, page.Message);
            return page.Data!.Items.Select(item => FormattableString.Invariant($"{item.ProductCode}={item.Quantity:0.##}")).ToArray();
        }
        Assert.Equal(["P1=4", "SET=16"], await ListAsync(new() { Sort = "quantity" }));
        Assert.Equal(["SET=16"], await ListAsync(new() { Keyword = "c2" }));
        Assert.Equal(["P1=4"], await ListAsync(new() { SupplierCode = "112", Source = "predicted", Status = "low" }));
        Assert.Equal(["NEW="], await ListAsync(new() { Source = "none", Keyword = "NEW", SupplierCode = "112" }));
        var summary = (await stocks.GetSummaryAsync(op, StoreCode)).Data!;
        Assert.Equal((2, 2, 1, "Brazco"), (summary.ProductCount, summary.PredictedCount, summary.UntrackedCount,
            summary.Suppliers.Single(supplier => supplier.SupplierCode == "112").SupplierName));

        var documents = new StoreInventoryReceiptQueryService(_data.Context, _data.Clock);
        var pending = (await documents.GetDocumentsAsync(op, new ReceiptListQuery { StoreCode = StoreCode, Status = "pending", Keyword = "INV" })).Data!;
        Assert.Equal(invoice, Assert.Single(pending.Items).DocumentGuid);
        Assert.Equal(3, (await documents.GetDetailAsync(op, "invoice", invoice)).Data!.Lines.Count);

        var received = await NewReceipts().ReceiveAsync(op, "invoice", invoice, await _data.ReviewAsync("invoice", invoice));
        Assert.Equal(("partial", 2, 1), (received.Data!.Status, received.Data.LineCount, received.Data.UnmatchedCount));
        Assert.True((await NewReceipts().ReceiveAsync(op, "order", order, await _data.ReviewAsync("order", order))).Success);
        Assert.Equal(34m, _data.Stock("P1")!.Quantity);
        Assert.Equal([5m, 7m, 7m], children.Select(child => _data.Stock("SET", child)!.Quantity));

        var receiptSummary = (await documents.GetSummaryAsync(op, StoreCode)).Data!;
        Assert.Equal((0, 0, 1), (receiptSummary.PendingInvoiceCount, receiptSummary.PendingOrderCount, receiptSummary.PartialCount));
        Assert.Equal("partial", Assert.Single((await documents.GetStatusesAsync(
            op, new ReceiptStatusesRequest { DocumentType = "invoice", DocumentGuids = [invoice] })).Data!).Status);

        var undone = await NewReceipts().UndoAsync(op, "invoice", invoice, new UndoReceiptRequest { Reason = StoreStockUndoReasons.WrongQuantity });
        Assert.True(undone.Success, undone.Message);
        Assert.Equal(10m, _data.Stock("P1")!.Quantity);
        Assert.Equal([4m, 6m, 6m], children.Select(child => _data.Stock("SET", child)!.Quantity));

        var detail = (await stocks.GetDetailAsync(op, StoreCode, "P1")).Data!;
        Assert.Equal(["receipt", "sales", "receipt"], Assert.Single(detail.Explanations).Steps.Select(step => step.Kind));
        var movements = (await stocks.GetMovementsAsync(op, new StockMovementQuery { StoreCode = StoreCode, ProductCode = "P1" })).Data!;
        Assert.Equal(5, movements.Total);
        var ticket = Assert.Single((await stocks.GetTicketsAsync(op, new StockTicketQuery
        {
            StoreCode = StoreCode, ProductCode = "SET", SetCodeId = children[0], Date = new DateOnly(2026, 12, 10),
        })).Data!);
        Assert.Equal(("child", 2m), (ticket.Kind, ticket.Quantity));
        Assert.Equal(2, (await stocks.QueryAsync(op, new StockQueryRequest { StoreCode = StoreCode, ProductCodes = ["P1", "SET"] })).Data!.Items.Count);
    }

    [StoreInventorySqlServerFact]
    public async Task 几个人同时点同一张单_只入一次_同时撤销也只撤一次()
    {
        _data.Enable();
        _data.AddProduct("P1");
        _data.AddInvoice(Day(12, 1), [("P1", 10m)]);
        for (var round = 0; round < 5; round++)
        {
            foreach (var (type, guid) in new[]
            {
                ("invoice", _data.AddInvoice(Day(12, 20), [("P1", 6m)])),
                ("order", _data.AddOrder(Day(12, 20), [("P1", 6m, 6m)])),
            })
            {
                var review = await _data.ReviewAsync(type, guid);
                var received = await AtOnceAsync(Enumerable.Repeat<Func<StoreInventoryReceiptService, Task<StoreInventoryResult<ReceiptOutcomeDto>>>>(
                    receipts => receipts.ReceiveAsync(Operator(), type, guid, review), 4).ToArray());
                Assert.Single(received, result => result.Success);
                Assert.All(received.Where(result => !result.Success),
                    result => Assert.Equal(StoreInventoryErrorCodes.DocumentAlreadyReceived, result.ErrorCode));
                Assert.Equal(16m, _data.Stock("P1")!.Quantity);

                var undone = await AtOnceAsync(Enumerable.Repeat<Func<StoreInventoryReceiptService, Task<StoreInventoryResult<ReceiptOutcomeDto>>>>(
                    receipts => receipts.UndoAsync(Operator(), type, guid, new UndoReceiptRequest { Reason = StoreStockUndoReasons.WrongDocument }), 4).ToArray());
                Assert.Single(undone, result => result.Success);
                Assert.Equal(10m, _data.Stock("P1")!.Quantity);
            }
        }
    }

    /// <summary>入库要零点几秒，最后才改订单表头；仓库正好在这中间退回，读到的还是「没入库」。</summary>
    [StoreInventorySqlServerTheory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task 分店入库还没提交_仓库退回这张订单_要等它提交_然后退不回去(bool batch)
    {
        _data.Enable(Day(12, 20), isNewStore: true);
        _data.AddProduct("P1");
        var order = _data.AddOrder(Day(12, 28), [("P1", 10m, 10m)]);
        var other = _data.AddOrder(Day(12, 28), [("P1", 5m, 5m)]);
        var warehouse = _data.NewContext();
        var store = _data.NewContext();
        var review = await _data.ReviewAsync("order", order);
        using var returnReachedUpdate = new ManualResetEventSlim();
        Task<string?>? returning = null;
        warehouse.Db.Aop.OnLogExecuting = (sql, _) =>
        {
            if (IsOrderHeaderUpdate(sql))
            {
                returnReachedUpdate.Set();
            }
        };
        store.Db.Aop.OnLogExecuting = (sql, _) =>
        {
            if (returning != null || !IsOrderHeaderUpdate(sql))
            {
                return;
            }
            // 流水、库存都写好了，只差最后改表头：仓库这时点了退回，走到更新那一步就在等我们的锁。
            returning = Task.Run(async () => batch
                ? (await _data.Orders(warehouse).BatchUpdateOrderStatusAsync([other, order], 1)).ErrorCode
                : (await _data.Orders(warehouse).UpdateOrderStatusAsync(order, 1)).ErrorCode);
            Assert.True(returnReachedUpdate.Wait(TimeSpan.FromSeconds(10)));
            Thread.Sleep(200);
            Assert.False(returning.IsCompleted);
        };

        var received = await new StoreInventoryReceiptService(store, _data.Clock, NullLogger<StoreInventoryReceiptService>.Instance)
            .ReceiveAsync(Operator(), "order", order, review);

        Assert.True(received.Success, received.Message);
        Assert.Equal("ORDER_STATUS_CONFLICT", await returning!.WaitAsync(TimeSpan.FromSeconds(10)));
        Assert.Equal((2, 2), (_data.Order(order).FlowStatus, _data.Order(other).FlowStatus));
        Assert.Equal(10m, _data.Stock("P1")!.Quantity);
    }

    [StoreInventorySqlServerFact]
    public async Task 手动点入库和每小时的自动入库撞上_只入一次()
    {
        _data.Enable();
        _data.AddProduct("P1");
        for (var round = 1; round <= 5; round++)
        {
            // 12-20 的单到 1-1 已经超过 7 天，自动入库也会去入它。
            var invoice = _data.AddInvoice(Day(12, 20), [("P1", 6m)]);
            var review = await _data.ReviewAsync("invoice", invoice);
            await AtOnceAsync(
                async receipts => (await receipts.ReceiveAsync(Operator(), "invoice", invoice, review)).Success ? 1 : 0,
                receipts => receipts.AutoReceiveAsync(StoreCode, CancellationToken.None));

            Assert.Single(_data.Movements(invoice));
            Assert.Equal(InboundStatuses.Received, _data.Invoice(invoice).InboundStatus);
            Assert.Equal(6m * round, _data.Stock("P1")!.Quantity);
        }
    }

    [StoreInventorySqlServerFact]
    public async Task 两家店同时入库和撤销同样的商品_互不等死()
    {
        _data.Enable();
        _data.Enable(storeCode: OtherStoreCode);
        var codes = Enumerable.Range(1, 40).Select(index => _data.AddProduct($"P{index:000}")).ToList();
        string[] stores = [StoreCode, OtherStoreCode];
        foreach (var store in stores)
        {
            _data.AddInvoice(Day(12, 1), codes.Select(code => ((string?)code, 10m)), store);
        }
        for (var round = 0; round < 6; round++)
        {
            var documents = new List<(string Store, string Guid, ReceiveRequest Review)>();
            foreach (var store in stores)
            {
                var guid = _data.AddInvoice(Day(12, 20), codes.Select(code => ((string?)code, 2m)), store);
                documents.Add((store, guid, await _data.ReviewAsync("invoice", guid)));
            }
            var received = await AtOnceAsync(documents
                .Select(document => (Func<StoreInventoryReceiptService, Task<StoreInventoryResult<ReceiptOutcomeDto>>>)(receipts =>
                    receipts.ReceiveAsync(Operator(document.Store), "invoice", document.Guid, document.Review)))
                .ToArray());
            Assert.All(received, result => Assert.True(result.Success, result.Message));
            var undone = await AtOnceAsync(documents
                .Select(document => (Func<StoreInventoryReceiptService, Task<StoreInventoryResult<ReceiptOutcomeDto>>>)(receipts =>
                    receipts.UndoAsync(Operator(document.Store), "invoice", document.Guid, new UndoReceiptRequest { Reason = StoreStockUndoReasons.WrongDocument })))
                .ToArray());
            Assert.All(undone, result => Assert.True(result.Success, result.Message));
        }
        Assert.All(stores, store => Assert.Equal(10m, _data.Stock("P001", storeCode: store)!.Quantity));
    }

    [StoreInventorySqlServerFact]
    public async Task 整店重算时有人点入库_这一笔不会丢()
    {
        _data.AddScheduledTaskTables();
        var codes = Enumerable.Range(1, 200).Select(index => _data.AddProduct($"P{index:000}")).ToList();
        _data.AddInvoice(Day(12, 1), codes.Select(code => ((string?)code, 10m)));
        _data.Enable(calculated: false);
        Assert.Equal(StoreInventoryRefreshOutcome.Recalculated, await Refresher.RefreshAsync(StoreCode, CancellationToken.None));
        for (var round = 1; round <= 4; round++)
        {
            // 把日期拨回昨天，下一次就会整店重算。
            _data.Db.Updateable<StoreStockSetting>().SetColumns(row => row.StockDate == Day(12, 31)).Where(row => row.StoreCode == StoreCode).ExecuteCommand();
            var invoice = _data.AddInvoice(Day(12, 20), [("P001", 6m)]);
            var review = await _data.ReviewAsync("invoice", invoice);
            var refresher = new StoreInventoryRefresher(
                _data.NewContext(), _data.PosmContext, _data.Clock, NullLogger<StoreInventoryRefresher>.Instance);
            var refresh = Task.Run(() => refresher.RefreshAsync(StoreCode, CancellationToken.None));
            var received = await NewReceipts().ReceiveAsync(Operator(), "invoice", invoice, review);

            Assert.True(received.Success, received.Message);
            Assert.Equal(StoreInventoryRefreshOutcome.Recalculated, await refresh);
            Assert.Equal(10m + 6m * round, _data.Stock("P001")!.Quantity);
            Assert.Equal(10m, _data.Stock("P200")!.Quantity);
        }
    }

    /// <summary>当天的销量统计每半小时把当天的行整个重写一遍，要跑一两分钟；这期间店里点入库不能跟着等。</summary>
    [StoreInventorySqlServerFact]
    public async Task 销量统计正在重写当天_点入库不用等_也不会把写了一半的时间当真()
    {
        _data.AddScheduledTaskTables();
        _data.Enable();
        _data.AddProduct("P1");
        _data.AddInvoice(Day(12, 1), [("P1", 10m)]);
        _data.AddDailySales("P1", Today, 3);
        var synced = new DateTime(2027, 1, 1, 3, 0, 0);
        _data.Db.Insertable(new SalesStatisticRefreshState
        {
            StatisticType = SalesStatisticType.ProductStoreDaily, Date = Today, Status = SalesStatisticRefreshStatus.Fresh, LastAggregatedAtUtc = synced,
        }).ExecuteCommand();
        await _data.RecalculateAsync(_data.Db.Queryable<StoreStockSetting>().First(row => row.StoreCode == StoreCode));
        _data.Db.Updateable<StoreStockSetting>().SetColumns(row => row.SalesSyncedAtUtc == synced).Where(row => row.StoreCode == StoreCode).ExecuteCommand();
        var invoice = _data.AddInvoice(Day(12, 20), [("P1", 6m)]);

        var review = await _data.ReviewAsync("invoice", invoice);

        // 统计那边：当天的行删光、写回新数、状态也改了，就是还没提交。
        var statistics = _data.NewContext().Db;
        await statistics.Ado.BeginTranAsync();
        await statistics.Deleteable<ProductStoreDailySalesStatistic>().Where(row => row.Date == Today).ExecuteCommandAsync();
        await statistics.Insertable(new ProductStoreDailySalesStatistic
        {
            Date = Today, BranchCode = StoreCode, SupplierCode = "200", ProductCode = "P1", TotalQuantity = 5,
        }).ExecuteCommandAsync();
        var later = synced.AddMinutes(30);
        await statistics.Updateable<SalesStatisticRefreshState>()
            .SetColumns(row => row.LastAggregatedAtUtc == later)
            .Where(row => row.Date == Today)
            .ExecuteCommandAsync();

        var received = await NewReceipts().ReceiveAsync(Operator(), "invoice", invoice, review).WaitAsync(TimeSpan.FromSeconds(10));
        Assert.True(received.Success, received.Message);
        Assert.Equal(13m, _data.Stock("P1")!.Quantity);
        Assert.Equal(StoreInventoryRefreshOutcome.Skipped,
            await Refresher.RefreshAsync(StoreCode, CancellationToken.None).WaitAsync(TimeSpan.FromSeconds(10)));

        // 提交之后，下一轮把新卖的减掉。
        await statistics.Ado.CommitTranAsync();
        Assert.Equal(StoreInventoryRefreshOutcome.SalesApplied, await Refresher.RefreshAsync(StoreCode, CancellationToken.None));
        Assert.Equal(11m, _data.Stock("P1")!.Quantity);
    }
}

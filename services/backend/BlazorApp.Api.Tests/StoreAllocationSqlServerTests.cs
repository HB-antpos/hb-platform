using System.Diagnostics;
using System.Security.Claims;
using BlazorApp.Api.Data;
using BlazorApp.Api.Data.SchemaMigrations;
using BlazorApp.Api.Features.Packing;
using BlazorApp.Api.Features.StoreAllocation;
using BlazorApp.Api.Features.StoreInventory;
using BlazorApp.Api.Features.StoreInventory.Reorder;
using BlazorApp.Api.Features.StoreOrders.Common;
using BlazorApp.Api.Features.StoreOrders.Orders.Infrastructure;
using BlazorApp.Api.Interfaces.React;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using BlazorApp.Shared.Models.HBweb;
using Microsoft.Data.SqlClient;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;
using static BlazorApp.Api.Tests.StoreInventoryTestDatabase;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 分店库存第 4 批在真实 SQL Server 上的回归，只管 SQLite 测不出来的：迁移本身、SQL 翻译、
/// 两个一样的「生成配货单」请求同时到、调货流水和整店重算在真库的锁下面能不能走通。
/// 连接设置照生产的来：事务外的查询自动带 NOLOCK，主库没开读已提交快照。
/// </summary>
[Trait("Category", "SQL")]
public sealed class StoreAllocationSqlServerTests : IDisposable
{
    private const string Orion = StoreCode;
    private const string Inala = OtherStoreCode;

    private static readonly StoreAllocationActor Hana = new("u-hana", "Hana Mori", "hana");
    private static readonly PackingOperator Morgan = new("u-morgan", "Morgan", true, false, [new PackingOwner(Orion, "Orion", false)]);
    private static readonly PackingOperator Iris = new("u-iris", "Iris", true, false, [new PackingOwner(Inala, "Inala", false)]);

    private readonly StoreInventoryTestDatabase _data =
        new(Environment.GetEnvironmentVariable(StoreInventorySqlServerFactAttribute.ConnectionEnvironmentVariable));

    public StoreAllocationSqlServerTests()
    {
        _data.Db.CodeFirst.InitTables(typeof(Container), typeof(ContainerDetail), typeof(WarehouseCategory), typeof(DomesticProduct));
        // 夹具按实体建出来的仓库订单、箱明细已经带着新列：迁移要认得出来、原样跳过，门禁也要通过——
        // 全新库就是这个样子（WareHouseOrder 在启动时的自动建表清单里）。
        _data.Db.Ado.ExecuteCommand(StoreAllocationSchema.ApplySql);
        _data.Db.Ado.ExecuteCommand(StoreAllocationSchema.VerifySql);
    }

    public void Dispose() => _data.Dispose();

    [StoreInventorySqlServerFact]
    public async Task 迁移_给在用的两张表加可空列_老数据不动_可重复执行_取消过的授权不加回_识别漂移()
    {
        var db = _data.Db;
        async Task<int> ErrorAsync(string sql) =>
            Assert.IsType<SqlException>((await Assert.ThrowsAnyAsync<Exception>(() => db.Ado.ExecuteCommandAsync(sql))).GetBaseException()).Number;

        // 回到生产上迁移之前的样子：没有这两列、没有这两张表，表里留着一张老订单和一行老的箱明细。
        _data.AddProduct("P1");
        var oldOrder = _data.AddOrder(Day(12, 22), [("P1", 6m, (decimal?)6m)]);
        var at = new DateTime(2027, 1, 1, 3, 30, 0);
        await db.Insertable(new PackCartonItem
        {
            CartonGUID = "carton-old", ProductCode = "P1", Quantity = 4, UpdatedAtUtc = at, UpdatedByName = "Lily",
        }).ExecuteCommandAsync();
        await db.Ado.ExecuteCommandAsync("""
            DROP TABLE dbo.StoreAllocationBatchOrder;
            DROP TABLE dbo.StoreAllocationBatch;
            ALTER TABLE dbo.WareHouseOrder DROP COLUMN SourceType;
            ALTER TABLE dbo.PackCartonItem DROP COLUMN ChildQuantities;
            """);
        Assert.Equal(53390, await ErrorAsync(StoreAllocationSchema.VerifySql));

        // 权限表不存在时也能跑。
        await db.Ado.ExecuteCommandAsync(StoreAllocationSchema.ApplySql);
        await db.Ado.ExecuteCommandAsync(StoreAllocationSchema.VerifySql);
        Assert.Null((await db.Queryable<WareHouseOrder>().SingleAsync(order => order.OrderGUID == oldOrder)).SourceType);
        var oldItem = await db.Queryable<PackCartonItem>().SingleAsync(item => item.CartonGUID == "carton-old");
        Assert.Equal((4, null, "Lily"), (oldItem.Quantity, oldItem.ChildQuantities, oldItem.UpdatedByName));

        // 权限表补建以后，门禁要拦住缺码；再跑一遍迁移把码写进去，只授给仓库经理。
        db.CodeFirst.InitTables<SysPermission, SysRolePermission, Role>();
        Assert.Equal(53394, await ErrorAsync(StoreAllocationSchema.VerifySql));
        foreach (var name in new[] { "StoreManager", "WarehouseManager", "WarehouseStaff", "Admin" })
        {
            await db.Insertable(new Role { RoleGUID = name, RoleName = name, IsActive = true }).ExecuteCommandAsync();
        }
        await db.Ado.ExecuteCommandAsync(StoreAllocationSchema.ApplySql);
        async Task<string[]> GrantsAsync() =>
            (await db.Queryable<SysRolePermission>().Where(grant => grant.PermissionCode == "Warehouse.StoreAllocation").ToListAsync())
                .Select(grant => $"{grant.RoleGuid}:{grant.IsDeleted}")
                .ToArray();
        Assert.Equal(["WarehouseManager:False"], await GrantsAsync());

        // 新列、新表都真写一遍。
        await db.Updateable<WareHouseOrder>().SetColumns(order => order.SourceType == WareHouseOrderSources.HqAllocation)
            .Where(order => order.OrderGUID == oldOrder).ExecuteCommandAsync();
        await db.Updateable<PackCartonItem>().SetColumns(item => item.ChildQuantities == "{\"P1-01\":3}")
            .Where(item => item.CartonGUID == "carton-old").ExecuteCommandAsync();
        StoreAllocationBatch Batch(string guid, string requestId) => new()
        {
            BatchGuid = guid, ClientRequestId = requestId, RequestHash = new string('A', 64), StoreCount = 1, LineCount = 2,
            TotalQuantity = 18.5m, CreatedByUserGuid = "u-hana", CreatedByName = "Hana Mori", CreatedAtUtc = at,
        };
        await db.Insertable(Batch("batch-1", "request-1")).ExecuteCommandAsync();
        await db.Insertable(new StoreAllocationBatchOrder
        {
            BatchGuid = "batch-1", StoreCode = Orion, OrderGUID = oldOrder, OrderNo = "2027-0001", LineCount = 2, Quantity = 18.5m,
        }).ExecuteCommandAsync();
        // 管理员取消了仓库经理的授权。
        await db.Ado.ExecuteCommandAsync("UPDATE dbo.HBwebSysRolePermissions SET IsDeleted = 1 WHERE PermissionCode = N'Warehouse.StoreAllocation';");

        await db.Ado.ExecuteCommandAsync(StoreAllocationSchema.ApplySql);
        await db.Ado.ExecuteCommandAsync(StoreAllocationSchema.ApplySql);
        await db.Ado.ExecuteCommandAsync(StoreAllocationSchema.VerifySql);

        // 重跑不丢数据，取消过的授权不会加回来，权限码只有一份。
        Assert.Equal(WareHouseOrderSources.HqAllocation, (await db.Queryable<WareHouseOrder>().SingleAsync(order => order.OrderGUID == oldOrder)).SourceType);
        Assert.Equal("{\"P1-01\":3}", (await db.Queryable<PackCartonItem>().SingleAsync(item => item.CartonGUID == "carton-old")).ChildQuantities);
        var batch = await db.Queryable<StoreAllocationBatch>().SingleAsync();
        Assert.Equal(("request-1", 18.5m, at), (batch.ClientRequestId, batch.TotalQuantity, batch.CreatedAtUtc));
        Assert.Equal((oldOrder, 18.5m), ((await db.Queryable<StoreAllocationBatchOrder>().SingleAsync()).OrderGUID, batch.TotalQuantity));
        Assert.Equal(["WarehouseManager:True"], await GrantsAsync());
        Assert.Equal(1, await db.Queryable<SysPermission>().Where(permission => permission.Code == "Warehouse.StoreAllocation").CountAsync());

        // 同一个防重复提交号的第二批写不进去；同一批同一家店的第二张订单也写不进去。
        async Task<int> InsertErrorAsync<T>(T row) where T : class, new() =>
            Assert.IsType<SqlException>((await Assert.ThrowsAnyAsync<Exception>(() => db.Insertable(row).ExecuteCommandAsync())).GetBaseException()).Number;
        Assert.Equal(2601, await InsertErrorAsync(Batch("batch-2", "request-1")));
        Assert.Equal(2627, await InsertErrorAsync(new StoreAllocationBatchOrder
        {
            BatchGuid = "batch-1", StoreCode = Orion, OrderGUID = "order-x", LineCount = 1, Quantity = 1m,
        }));

        foreach (var (drift, error) in new[]
        {
            ("DROP INDEX UX_StoreAllocationBatch_ClientRequestId ON dbo.StoreAllocationBatch;", 53393),
            ("DROP INDEX IX_StoreAllocationBatchOrder_Order ON dbo.StoreAllocationBatchOrder;", 53393),
        })
        {
            await db.Ado.ExecuteCommandAsync(drift);
            Assert.Equal(error, await ErrorAsync(StoreAllocationSchema.VerifySql));
            await db.Ado.ExecuteCommandAsync(StoreAllocationSchema.ApplySql);
            await db.Ado.ExecuteCommandAsync(StoreAllocationSchema.VerifySql);
        }
        // 列被人改了类型或长度：迁移不去动它，门禁拦住，只能显式修。
        await db.Ado.ExecuteCommandAsync("ALTER TABLE dbo.PackCartonItem ALTER COLUMN ChildQuantities nvarchar(100) NULL;");
        Assert.Equal(53391, await ErrorAsync(StoreAllocationSchema.VerifySql));
        await db.Ado.ExecuteCommandAsync(StoreAllocationSchema.ApplySql);
        Assert.Equal(53391, await ErrorAsync(StoreAllocationSchema.VerifySql));
        await db.Ado.ExecuteCommandAsync("ALTER TABLE dbo.PackCartonItem ALTER COLUMN ChildQuantities nvarchar(4000) NULL;");
        await db.Ado.ExecuteCommandAsync("ALTER TABLE dbo.WareHouseOrder ALTER COLUMN SourceType bigint NULL;");
        Assert.Equal(53391, await ErrorAsync(StoreAllocationSchema.VerifySql));
        await db.Ado.ExecuteCommandAsync("ALTER TABLE dbo.WareHouseOrder ALTER COLUMN SourceType int NULL;");
        await db.Ado.ExecuteCommandAsync(StoreAllocationSchema.VerifySql);
        await db.Ado.ExecuteCommandAsync("ALTER TABLE dbo.StoreAllocationBatchOrder DROP CONSTRAINT PK_StoreAllocationBatchOrder;");
        Assert.Equal(53392, await ErrorAsync(StoreAllocationSchema.VerifySql));
    }

    [StoreInventorySqlServerFact]
    public async Task 矩阵_选项_展开_配货记录_订单列表的来源_每条查询在真库上都跑得通()
    {
        _data.Enable(storeCode: Orion);
        _data.Enable(storeCode: Inala, isNewStore: true);
        _data.AddStore("2001", "Kotara");
        AddCategory("cat-home", "Home", null, 2);
        AddCategory("cat-kitchen", "Kitchen", "cat-home", 1);
        AddCategory("cat-toys", "Toys", null, 1);
        AddWarehouseProduct("A", category: "cat-kitchen");
        AddWarehouseProduct("B", category: "cat-home");
        AddWarehouseProduct("C", category: "cat-toys");
        AddWarehouseProduct("D", category: "cat-kitchen", active: false);
        AddWarehouseProduct("SET", category: "cat-toys", productType: 1);
        var children = _data.AddSetChildren("SET", 1, "77001", "77002", "77003");
        AddStock(Orion, "A", 30m, 2m);
        AddStock(Inala, "A", 5m, 0m, StoreStockSources.Accumulated);
        AddStock(Orion, "SET", 6m, 0.5m, setCodeId: children[0]);
        AddStock(Orion, "SET", 0m, 0.5m, setCodeId: children[1]);
        AddStock(Orion, "SET", 3m, 0.5m, StoreStockSources.Predicted, children[2]);
        AddContainer("C-OLD", "OLDU1", Day(11, 1), null, ("A", 100m));
        AddContainer("C-NEW", "NEWU2", Day(12, 20), null, ("A", 30m), ("A", 10m), ("B", 60m));
        AddContainer("C-NEXT", "NEXTU3", null, Day(1, 10), ("A", 500m), ("C", 80m));
        AddContainer("C-CANCEL", "CANU4", Day(12, 30), null, ("A", 999m), ("D", 1m));
        _data.Db.Updateable<Container>().SetColumns(row => row.Status == 7).Where(row => row.ContainerCode == "C-CANCEL").ExecuteCommand();
        var matrix = new StoreAllocationMatrixService(_data.Context, Gate(_data.Context), new ConfigurationBuilder().Build(), _data.Clock);
        async Task<List<string>> CodesAsync(StoreAllocationMatrixQuery query) =>
            Ok(await matrix.GetMatrixAsync(query)).Items.Select(item => item.ProductCode).ToList();

        var options = Ok(await matrix.GetOptionsAsync());
        Assert.Equal([Orion, Inala, "2001"], options.Stores.Select(store => store.StoreCode));
        Assert.Equal(["cat-kitchen", "cat-toys", "cat-home"], options.Categories.Select(category => category.CategoryGuid));
        Assert.Equal(
            [
                new StoreAllocationContainerDto("C-NEXT", "NEXTU3", new DateOnly(2027, 1, 10), false, 2),
                new StoreAllocationContainerDto("C-NEW", "NEWU2", new DateOnly(2026, 12, 20), true, 2),
                new StoreAllocationContainerDto("C-OLD", "OLDU1", new DateOnly(2026, 11, 1), true, 1),
            ],
            options.Containers);

        var all = Ok(await matrix.GetMatrixAsync(new StoreAllocationMatrixQuery()));
        Assert.Equal(4, all.Total);
        Assert.Equal(["A", "B", "C", "SET"], all.Items.Select(item => item.ProductCode));
        var a = all.Items[0];
        Assert.Equal(new StoreAllocationArrivalDto("NEWU2", new DateOnly(2026, 12, 20), true, 40m), a.Arrival);
        Assert.Equal(
            [(Orion, "counted", 30m, (decimal?)15m), (Inala, "accumulated", 5m, null)],
            a.Cells.Select(cell => (cell.StoreCode, cell.Source, cell.Quantity, cell.DaysOfCover)));
        var set = Assert.Single(all.Items[3].Cells);
        Assert.Equal(("predicted", 3m, 6m, 1), (set.Source, set.Quantity, set.DaysOfCover, set.OutOfStockChildCount));
        Assert.Equal(new StoreAllocationArrivalDto("NEXTU3", new DateOnly(2027, 1, 10), false, 80m), all.Items[2].Arrival);

        Assert.Equal(["A", "B", "C", "D", "SET"], await CodesAsync(new StoreAllocationMatrixQuery { IncludePaused = true }));
        Assert.Equal(["A", "B"], await CodesAsync(new StoreAllocationMatrixQuery { CategoryGuid = "cat-home" }));
        Assert.Equal(["SET"], await CodesAsync(new StoreAllocationMatrixQuery { Keyword = "77002" }));
        Assert.Equal(["SET"], await CodesAsync(new StoreAllocationMatrixQuery { Keyword = "SET-01" }));
        Assert.Equal(["B"], await CodesAsync(new StoreAllocationMatrixQuery { Keyword = "9B" }));
        Assert.Equal(["A", "B"], await CodesAsync(new StoreAllocationMatrixQuery { ArrivedWithinDays = 30 }));
        Assert.Equal(["A"], await CodesAsync(new StoreAllocationMatrixQuery { ArrivedWithinDays = 30, CategoryGuid = "cat-kitchen", Keyword = "商品" }));
        Assert.Empty(await CodesAsync(new StoreAllocationMatrixQuery { ArrivedWithinDays = 5 }));
        Assert.Equal(["A", "C"], await CodesAsync(new StoreAllocationMatrixQuery { ContainerCode = "C-NEXT" }));
        Assert.Empty(await CodesAsync(new StoreAllocationMatrixQuery { ContainerCode = "C-CANCEL" }));
        var page = Ok(await matrix.GetMatrixAsync(new StoreAllocationMatrixQuery { Page = 2, PageSize = 3 }));
        Assert.Equal(4, page.Total);
        Assert.Equal(["SET"], page.Items.Select(item => item.ProductCode));

        var expanded = Ok(await matrix.GetChildrenAsync("SET"));
        Assert.Equal(children, expanded.Children.Select(child => child.SetCodeId));
        Assert.Equal([new StoreAllocationChildCellDto(Orion, "predicted", 3m, 6m, 0.5m)], expanded.Children[2].Cells);

        // 生成、重复提交、配货记录、订单列表里的来源。
        var orders = Orders(_data.Context, new SequentialOrderNumbers());
        var requestId = Guid.NewGuid().ToString();
        var created = Ok(await orders.CreateOrdersAsync(Hana, Request(requestId, (Orion, "A", 6m), (Inala, "A", 3m), (Orion, "SET", 2m))));
        Assert.Equal((false, 2, 3, 11m), (created.Duplicate, created.StoreCount, created.LineCount, created.TotalQuantity));
        var again = Ok(await orders.CreateOrdersAsync(Hana, Request(requestId, (Orion, "SET", 2m), (Inala, "A", 3m), (Orion, "A", 6m))));
        Assert.Equal((true, created.BatchGuid), (again.Duplicate, again.BatchGuid));
        Assert.Equal(created.Orders, again.Orders);
        var reused = await orders.CreateOrdersAsync(Hana, Request(requestId, (Orion, "A", 7m)));
        Assert.Equal((409, StoreAllocationErrorCodes.RequestIdReused), (reused.StatusCode, reused.ErrorCode));
        Assert.Equal(2, await _data.Db.Queryable<WareHouseOrder>().CountAsync());
        var batches = Ok(await orders.GetBatchesAsync(1, 20));
        Assert.Equal((1, created.BatchGuid), (batches.Total, Assert.Single(batches.Items).BatchGuid));
        Assert.Equal(created.Orders, batches.Items[0].Orders);

        var plain = _data.AddOrder(Day(12, 30), [("A", 4m, (decimal?)null)], flowStatus: 1);
        var list = new StoreOrderListQueryStore(_data.Context, new EveryStore(), new NobodySignedIn());
        foreach (var sortBy in new[] { null, "totalQuantity" })
        {
            var listed = await list.GetAsync(new StoreOrderListFilterDto { PageNumber = 1, PageSize = 20, SortBy = sortBy });
            Assert.Equal(
                [null, WareHouseOrderSources.HqAllocation, WareHouseOrderSources.HqAllocation],
                listed.Items.Select(item => item.SourceType).Order());
            Assert.Null(listed.Items.Single(item => item.OrderGUID == plain).SourceType);
        }
    }

    [StoreInventorySqlServerFact]
    public async Task 建议配货量_销量预测_已订未到_别店好卖_在真库上都走得通_数字和SQLite上一样()
    {
        // 订货推荐（第 3 批）的表用它自己的迁移脚本建：单开一个库，和上面的迁移测试互不相干。
        using var reorder = new StoreReorderTestDatabase(
            Environment.GetEnvironmentVariable(StoreInventorySqlServerFactAttribute.ConnectionEnvironmentVariable));
        var data = reorder.Data;
        data.Enable(storeCode: Orion);
        data.Enable(storeCode: Inala);
        // Inala 单独设了仓库的天数：14 + 2 + 5 = 21 天；Orion 用默认的 28 天。
        await reorder.Db.Insertable(new LocalSupplierReorderSetting
        {
            SupplierCode = StoreReorderTestDatabase.Warehouse,
            StoreCode = Inala,
            OrderCycleDays = 14,
            LeadTimeDays = 2,
            SafetyDays = 5,
            UpdatedAtUtc = data.Clock.GetUtcNow().UtcDateTime,
        }).ExecuteCommandAsync();
        foreach (var code in new[] { "W1", "FULL", "X1" })
        {
            data.AddProduct(code);
            reorder.AddWarehouseProduct(code, 12);
        }
        foreach (var storeCode in new[] { Orion, Inala })
        {
            reorder.SetStock("W1", 4m, storeCode: storeCode);
            reorder.AddRecentSales("W1", 42, storeCode);
        }
        // Orion 已经有一张没发出的仓库订单，够补了。
        reorder.SetStock("FULL", 4m, storeCode: Orion);
        reorder.AddRecentSales("FULL", 42, Orion);
        data.AddOrder(Today, [("FULL", 48m, null)], flowStatus: 1, storeCode: Orion);
        // X1 两家店都没有，别的 8 家店好卖。
        reorder.AddSellingStores("X1");

        var service = new StoreAllocationSuggestionService(
            data.Context,
            new StoreAllocationGate(data.Context, NullLogger<StoreAllocationGate>.Instance),
            reorder.Forecasts,
            reorder.Inners,
            reorder.Finder);
        var result = await service.GetSuggestionsAsync(new StoreAllocationSuggestionRequest { ProductCodes = ["W1", "FULL", "X1"] });

        Assert.True(result.Success, $"{result.ErrorCode} {result.Message}");
        Assert.Equal(
            [(Orion, 28), (Inala, 21)],
            result.Data!.Stores.OrderBy(store => store.StoreCode, StringComparer.Ordinal).Select(store => (store.StoreCode, store.CoverDays)));
        Assert.Equal(["W1", "FULL", "X1"], result.Data.Products.Select(product => product.ProductCode));
        Assert.All(result.Data.Products, product => Assert.Equal(12, product.MinOrderQuantity));
        var cells = result.Data.Suggestions.ToDictionary(cell => (cell.ProductCode, cell.StoreCode));
        // 日均 1.5：Orion 目标 42、缺 38 → 48；Inala 目标 31.5、缺 27.5 → 36。
        Assert.Equal((48, 1.5m), (cells[("W1", Orion)].Quantity, cells[("W1", Orion)].ForecastDailySales));
        Assert.Equal(36, cells[("W1", Inala)].Quantity);
        // 路上的 48 补够了：不再建议配，只带在路上的数量。
        Assert.Equal((0, 48m), (cells[("FULL", Orion)].Quantity, cells[("FULL", Orion)].OnOrderQuantity));
        Assert.True(cells[("X1", Orion)].SellsElsewhere);
        Assert.True(cells[("X1", Inala)].SellsElsewhere);
        Assert.Equal(5, cells.Count);
        // 首批量按各店的覆盖天数：和订货推荐那边用同一个公式算出来的数对得上。
        foreach (var storeCode in new[] { Orion, Inala })
        {
            var opportunity = Assert.Single(await reorder.Finder.FindAsync(storeCode, ["X1"], Today));
            var coverDays = storeCode == Orion ? 28 : 21;
            Assert.Equal(
                StoreReorderRules.FirstOrder(opportunity.AverageStoreSales28Days, opportunity.StoreScaleFactor, coverDays, opportunity.MinOrderQuantity),
                cells[("X1", storeCode)].Quantity);
            Assert.True(cells[("X1", storeCode)].Quantity > 0);
        }
    }

    [StoreInventorySqlServerFact]
    public async Task 一样的请求正写到一半时再来一个_后到的不读没提交的批次_等先到的提交后拿回完整的同一批()
    {
        _data.Enable(storeCode: Orion);
        AddWarehouseProduct("P1");
        var request = Request(Guid.NewGuid().ToString(), (Orion, "P1", 6m), (Inala, "P1", 3m));
        var paused = new PausingOrderNumbers();
        var first = Orders(_data.NewContext(), paused);
        var second = Orders(_data.NewContext(), new SequentialOrderNumbers());

        // 先到的请求插了批次行，停在取第一个订单号上：事务开着，一张订单都还没写。
        var firstTask = Task.Run(() => first.CreateOrdersAsync(Hana, request));
        await paused.Reached.WaitAsync(TimeSpan.FromSeconds(30));

        // 后到的请求这时来查「这个号生成过没有」：不能读到那条没提交的批次行然后带着 0 张订单回去说「已经生成过了」。
        // 它查不到，往下去插批次行，在提交号的唯一索引上等着。
        var secondTask = Task.Run(() => second.CreateOrdersAsync(Hana, request));
        Assert.NotSame(secondTask, await Task.WhenAny(secondTask, Task.Delay(TimeSpan.FromSeconds(2))));

        paused.Release();
        var created = Ok(await firstTask.WaitAsync(TimeSpan.FromSeconds(30)));
        var replayed = Ok(await secondTask.WaitAsync(TimeSpan.FromSeconds(30)));

        Assert.Equal((false, true), (created.Duplicate, replayed.Duplicate));
        Assert.Equal(created.BatchGuid, replayed.BatchGuid);
        Assert.Equal(2, replayed.Orders.Count);
        Assert.Equal(created.Orders, replayed.Orders);
        Assert.Equal(1, await _data.Db.Queryable<StoreAllocationBatch>().CountAsync());
        Assert.Equal(2, await _data.Db.Queryable<WareHouseOrder>().CountAsync());
        Assert.Equal(2, await _data.Db.Queryable<WareHouseOrderDetails>().CountAsync());
    }

    [StoreInventorySqlServerFact]
    public async Task 同一个提交号的六个请求一起到_只生成一批_每个请求拿回的都是这一批()
    {
        _data.Enable(storeCode: Orion);
        AddWarehouseProduct("P1");
        AddWarehouseProduct("P2");
        var request = Request(Guid.NewGuid().ToString(), (Orion, "P1", 6m), (Orion, "P2", 4m), (Inala, "P1", 3m));
        var numbers = new SequentialOrderNumbers();
        var start = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var tasks = Enumerable.Range(0, 6).Select(_ => Task.Run(async () =>
        {
            var service = Orders(_data.NewContext(), numbers);
            await start.Task;
            return await service.CreateOrdersAsync(Hana, request);
        })).ToArray();
        start.SetResult();

        var results = (await Task.WhenAll(tasks).WaitAsync(TimeSpan.FromSeconds(60))).Select(Ok).ToList();

        Assert.Single(results, result => !result.Duplicate);
        Assert.Single(results.Select(result => result.BatchGuid).Distinct());
        Assert.All(results, result => Assert.Equal(results[0].Orders, result.Orders));
        Assert.Equal(1, await _data.Db.Queryable<StoreAllocationBatch>().CountAsync());
        Assert.Equal(2, await _data.Db.Queryable<StoreAllocationBatchOrder>().CountAsync());
        Assert.Equal(2, await _data.Db.Queryable<WareHouseOrder>().CountAsync());
        Assert.Equal(3, await _data.Db.Queryable<WareHouseOrderDetails>().CountAsync());
    }

    [StoreInventorySqlServerFact]
    public async Task 调货_发出签收和两种撤销_套装按子项_流水和整店重算在真库上都走得通()
    {
        _data.Enable(Day(12, 20), isNewStore: true, storeCode: Orion);
        _data.Enable(Day(12, 20), isNewStore: true, storeCode: Inala);
        _data.AddProduct("P1");
        _data.AddProduct("SET", productType: 1);
        var children = _data.AddSetChildren("SET", 1, "c1", "c2", "c3");
        // 照页面的做法先给 Orion 入一张仓库订单：P1 20 件，套装每个子项各 4。
        var order = _data.AddOrder(Day(12, 30), [("P1", 20m, (decimal?)20m), ("SET", 4m, (decimal?)4m)]);
        var stocked = await _data.ReceiveAsync("order", order);
        Assert.True(stocked.Success, $"{stocked.ErrorCode} {stocked.Message}");
        var packing = Packing();
        decimal?[] Quantities(string storeCode) =>
            [_data.Stock("P1", storeCode: storeCode)?.Quantity, .. children.Select(child => _data.Stock("SET", child, storeCode)?.Quantity)];

        // 装箱：P1 5 件；套装按整套 1 套（每个子项各 1 件），再扫第一个子项的码加 2 件。
        var carton = Ok(await packing.CreateCartonAsync(Morgan, new PackingCreateCartonRequestDto
        {
            DestinationType = PackDestinationTypes.Store,
            DestinationCode = Inala,
        }));
        Ok(await packing.ScanIntoCartonAsync(Morgan, carton.CartonGuid, new PackingScanRequestDto { Code = "P1", Quantity = 5 }));
        Ok(await packing.ScanIntoCartonAsync(Morgan, carton.CartonGuid, new PackingScanRequestDto { Code = "SET", Quantity = 1 }));
        Ok(await packing.ScanIntoCartonAsync(Morgan, carton.CartonGuid, new PackingScanRequestDto { Code = "c1", Quantity = 2 }));
        Ok(await packing.SealCartonAsync(Morgan, carton.CartonGuid, new PackingSealRequestDto()));
        Assert.Equal([20m, 4m, 4m, 4m], Quantities(Orion));

        Tick();
        Assert.True(Ok(await packing.DispatchCartonAsync(Morgan, carton.CartonGuid)).CanUndoDispatch);
        Assert.Equal([15m, 1m, 3m, 3m], Quantities(Orion));
        Assert.Equal([null, null, null, null], Quantities(Inala));

        Tick();
        Assert.True(Ok(await packing.ReceiveCartonAsync(Iris, carton.CartonGuid, new PackingReceiveCartonRequestDto())).CanUndoReceive);
        Assert.Equal([15m, 1m, 3m, 3m], Quantities(Orion));
        Assert.Equal([5m, 3m, 1m, 1m], Quantities(Inala));

        Tick();
        Ok(await packing.UndoReceiveCartonAsync(Iris, carton.CartonGuid));
        Assert.Equal([0m, 0m, 0m, 0m], Quantities(Inala));
        Assert.Equal([15m, 1m, 3m, 3m], Quantities(Orion));

        Tick();
        Ok(await packing.UndoDispatchCartonAsync(Morgan, carton.CartonGuid));
        Assert.Equal([20m, 4m, 4m, 4m], Quantities(Orion));

        // 流水不删：两家店各有正反两批，每批 4 行（P1 加三个子项）。
        var movements = _data.Movements(carton.CartonGuid);
        Assert.Equal(16, movements.Count);
        Assert.Equal(
            [
                (Orion, StoreStockMovementTypes.TransferOut, false, -10m),
                (Orion, StoreStockMovementTypes.TransferOut, true, 10m),
                (Inala, StoreStockMovementTypes.TransferIn, false, 10m),
                (Inala, StoreStockMovementTypes.TransferIn, true, -10m),
            ],
            movements
                .GroupBy(movement => (movement.StoreCode, movement.MovementType, movement.IsReversal))
                .Select(group => (group.Key.StoreCode, group.Key.MovementType, group.Key.IsReversal, group.Sum(movement => movement.Quantity)))
                .Order());
    }

    [StoreInventorySqlServerFact]
    public async Task 订单箱_没入库不能发出_撤销签收还原上一程的签收_重算拿不到分店锁时不报错也不久等_在真库上都走得通()
    {
        _data.Enable(Day(12, 20), isNewStore: true, storeCode: Orion);
        _data.Enable(Day(12, 20), isNewStore: true, storeCode: Inala);
        // Orion 关掉「签收自动入库」：签收之后订单等人去点。
        _data.Db.Updateable<StoreStockSetting>()
            .SetColumns(row => row.AutoReceiveOnSign == false)
            .Where(row => row.StoreCode == Orion)
            .ExecuteCommand();
        _data.AddProduct("P1");
        var order = _data.AddOrder(Day(12, 30), [("P1", 10m, (decimal?)10m)]);
        var carton = _data.AddCartonInTransit(order, [("P1", 10)]);
        var dispatchedAt = _data.Clock.Now.UtcDateTime;
        _data.Db.Updateable<PackCarton>().SetColumns(row => row.DispatchedAtUtc == dispatchedAt).Where(row => row.CartonGUID == carton).ExecuteCommand();
        var packing = Packing();
        PackCarton Carton() => _data.Db.Queryable<PackCarton>().First(row => row.CartonGUID == carton);
        decimal? Quantity(string storeCode) => _data.Stock("P1", storeCode: storeCode)?.Quantity;

        Tick();
        Ok(await packing.ReceiveCartonAsync(Morgan, carton, new PackingReceiveCartonRequestDto()));
        var firstReceipt = Carton().ReceivedAtUtc;
        Assert.NotNull(firstReceipt);
        Assert.Empty(_data.Movements(order));

        // 订单还没入库就发出：在打包事务里锁住订单表头再判断，拦下来。
        Ok(await packing.UpdateCartonHeaderAsync(Morgan, carton, new PackingCartonHeaderRequestDto
        {
            DestinationType = PackDestinationTypes.Store,
            DestinationCode = Inala,
            OrderGuid = order,
        }));
        Tick();
        var blocked = await packing.DispatchCartonAsync(Morgan, carton);
        Assert.Equal((409, PackingErrorCodes.OrderNotReceivedInStock), (blocked.StatusCode, blocked.ErrorCode));
        Assert.Equal(PackCartonStatuses.Sealed, Carton().Status);

        var stocked = await _data.ReceiveAsync("order", order);
        Assert.True(stocked.Success, $"{stocked.ErrorCode} {stocked.Message}");
        Tick();
        Ok(await packing.DispatchCartonAsync(Morgan, carton));
        Tick();
        Ok(await packing.ReceiveCartonAsync(Iris, carton, new PackingReceiveCartonRequestDto()));
        Assert.Equal((0m, 10m), (Quantity(Orion), Quantity(Inala)));
        // 调货流水的来源行记着这一程箱关联的订单。
        Assert.All(_data.Movements(carton), movement => Assert.Equal(order, movement.SourceLineGuid));

        // 撤销签收：箱还给 Orion，签收人和签收时间还原成 Orion 自己那一次的。
        Tick();
        Ok(await packing.UndoReceiveCartonAsync(Iris, carton));
        var row = Carton();
        Assert.Equal(
            (PackCartonStatuses.InTransit, Orion, firstReceipt, "Morgan"),
            (row.Status, row.OwnerCode, row.ReceivedAtUtc, row.ReceivedByName));
        Assert.Equal((0m, 0m), (Quantity(Orion), Quantity(Inala)));

        // 另一条连接拿着 Orion 的库存锁不放（整店重算时就是这样）：撤销发出照常成功，只是库存表先不跟。
        var busy = _data.NewContext();
        await busy.Db.Ado.BeginTranAsync();
        try
        {
            Assert.True(await StoreInventoryLock.TryAcquireAsync(busy.Db, Orion));
            Tick();
            var watch = Stopwatch.StartNew();
            Ok(await packing.UndoDispatchCartonAsync(Morgan, carton));
            watch.Stop();
            // 等锁只等 2 秒，不是分店库存锁默认的 10 秒。
            Assert.InRange(watch.Elapsed, TimeSpan.FromSeconds(1.5), TimeSpan.FromSeconds(8));
            Assert.Equal((PackCartonStatuses.Sealed, Orion, firstReceipt), (Carton().Status, Carton().OwnerCode, Carton().ReceivedAtUtc));
            Assert.Equal(0m, Quantity(Orion));
        }
        finally
        {
            await busy.Db.Ado.RollbackTranAsync();
        }

        // 流水已经冲掉，下一次重算就补上。
        var setting = _data.Db.Queryable<StoreStockSetting>().First(item => item.StoreCode == Orion);
        await _data.RecalculateAsync(setting);
        Assert.Equal(10m, Quantity(Orion));
    }

    // ---- 夹具 ----

    private static DateTime Day(int month, int day) => new(month >= 7 ? 2026 : 2027, month, day);

    private PackingService Packing() =>
        new(
            _data.Context,
            new ConfigurationBuilder()
                .AddInMemoryCollection(new Dictionary<string, string?> { ["Packing:WarehouseName"] = "HB TEST WAREHOUSE" })
                .Build(),
            NullLogger<PackingService>.Instance,
            _data.Clock,
            _data.Receipts,
            new PackingTransferStock(_data.Context, NullLogger<PackingTransferStock>.Instance, _data.Clock));

    private void Tick() => _data.Clock.Now = _data.Clock.Now.AddMinutes(1);

    private static StoreAllocationGate Gate(SqlSugarContext context) => new(context, NullLogger<StoreAllocationGate>.Instance);

    private StoreAllocationOrderService Orders(SqlSugarContext context, IOrderNumberGenerator orderNumbers) =>
        new(context, Gate(context), orderNumbers, _data.Clock, NullLogger<StoreAllocationOrderService>.Instance);

    private static T Ok<T>(StoreAllocationResult<T> result)
    {
        Assert.True(result.Success, $"{result.ErrorCode} {result.Message}");
        return result.Data!;
    }

    private static T Ok<T>(PackingResult<T> result)
    {
        Assert.True(result.Success, $"{result.ErrorCode} {result.Message}");
        return result.Data!;
    }

    private static CreateStoreAllocationRequest Request(
        string clientRequestId, params (string StoreCode, string ProductCode, decimal Quantity)[] lines) =>
        new()
        {
            ClientRequestId = clientRequestId,
            Lines = lines
                .Select(line => new StoreAllocationLineRequest { StoreCode = line.StoreCode, ProductCode = line.ProductCode, Quantity = line.Quantity })
                .ToList(),
        };

    private void AddWarehouseProduct(string productCode, string? category = null, bool active = true, int productType = 0)
    {
        _data.AddProduct(productCode, productType: productType);
        if (category != null)
        {
            _data.Db.Updateable<Product>()
                .SetColumns(row => row.WarehouseCategoryGUID == category)
                .Where(row => row.ProductCode == productCode)
                .ExecuteCommand();
        }
        _data.Db.Insertable(new WarehouseProduct
        {
            ProductCode = productCode, OEMPrice = 5m, ImportPrice = 2m, MinOrderQuantity = 6, IsActive = active,
        }).ExecuteCommand();
    }

    private void AddCategory(string guid, string name, string? parent, int sort) =>
        _data.Db.Insertable(new WarehouseCategory
        {
            CategoryGUID = guid, CategoryName = name, ParentGUID = parent, SortOrder = sort, IsActive = true,
        }).ExecuteCommand();

    private void AddStock(
        string storeCode, string productCode, decimal quantity, decimal dailySales, int source = StoreStockSources.Counted, string setCodeId = "") =>
        _data.Db.Insertable(new StoreStock
        {
            StoreCode = storeCode,
            ProductCode = productCode,
            SetCodeId = setCodeId,
            Source = source,
            Quantity = quantity,
            Sales28Days = dailySales * 28m,
            AverageDailySales = dailySales,
            DaysOfCover = StoreStockCalculator.CoverDays(quantity, dailySales),
            IsActive = true,
            CreatedAtUtc = _data.Clock.GetUtcNow().UtcDateTime,
            UpdatedAtUtc = _data.Clock.GetUtcNow().UtcDateTime,
        }).ExecuteCommand();

    private void AddContainer(
        string code, string number, DateTime? actual, DateTime? estimated, params (string ProductCode, decimal Quantity)[] lines)
    {
        _data.Db.Insertable(new Container
        {
            ContainerCode = code, ContainerNumber = number, ActualArrivalDate = actual, EstimatedArrivalDate = estimated, Status = actual == null ? 1 : 2,
        }).ExecuteCommand();
        foreach (var (productCode, quantity) in lines)
        {
            _data.Db.Insertable(new ContainerDetail { ContainerCode = code, ProductCode = productCode, LoadingQuantity = quantity }).ExecuteCommand();
        }
    }

    /// <summary>订单号一个接一个地给，几个请求一起要也不重复。</summary>
    private sealed class SequentialOrderNumbers : IOrderNumberGenerator
    {
        private int _next;

        public Task<string> GetNextOrderNoAsync() => Task.FromResult($"2027-{Interlocked.Increment(ref _next):0000}");
    }

    /// <summary>第一次取订单号时停住，等测试放行：用来把一个请求卡在事务中间。</summary>
    private sealed class PausingOrderNumbers : IOrderNumberGenerator
    {
        private readonly TaskCompletionSource _reached = new(TaskCreationOptions.RunContinuationsAsynchronously);
        private readonly TaskCompletionSource _release = new(TaskCreationOptions.RunContinuationsAsynchronously);
        private int _next;

        public Task Reached => _reached.Task;

        public void Release() => _release.TrySetResult();

        public async Task<string> GetNextOrderNoAsync()
        {
            _reached.TrySetResult();
            await _release.Task;
            return $"2027-A{Interlocked.Increment(ref _next):000}";
        }
    }

    private sealed class EveryStore : IStoreOrderAccessScope
    {
        public Task<IReadOnlyList<string>?> GetAccessibleStoreCodesAsync() => Task.FromResult<IReadOnlyList<string>?>(null);
    }

    private sealed class NobodySignedIn : IStoreOrderActorContext
    {
        public ClaimsPrincipal? User => null;

        public string ActorName => "System";

        public bool HasRole(string role) => false;
    }
}

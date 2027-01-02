using System.Data.Common;
using System.Diagnostics;
using System.Text.RegularExpressions;
using BlazorApp.Api.Data.SchemaMigrations;
using BlazorApp.Api.Features.StoreAllocation;
using BlazorApp.Api.Features.StoreInventory.Reorder;
using BlazorApp.Api.Interfaces.React;
using BlazorApp.Shared.Models;
using BlazorApp.Shared.Models.HBweb;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using SqlSugar;
using Xunit;
using static BlazorApp.Api.Tests.StoreInventoryTestDatabase;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 总部生成配货单之后的订货推荐刷新，在真实 SQL Server 上的三件事（SQLite 测不出来）：
/// - 刷新确实排在生成的事务提交之后：刷新在等别人的锁时，别的连接已经读得到这批配货单。
/// - 时限是整批一个数：被别的事务挡住时，几家店加起来只等一个时限，不是每家各等一个。
/// - 刷新到一半连接断了：不往外抛，不在这条连接上留下死掉的事务，后面的店和之后的语句照常。
/// 口径在 <see cref="StoreReorderAllocationSubmittedTests"/>。
/// </summary>
[Trait("Category", "SQL")]
public sealed class StoreReorderAllocationSubmittedSqlServerTests : IDisposable
{
    private const string Orion = StoreCode;
    private const string Inala = OtherStoreCode;

    private static readonly StoreAllocationActor Hana = new("u-hana", "Hana Mori", "hana");

    private static readonly (int Status, int Suggested, decimal OnOrder) Untouched = (StoreReorderStatuses.Due, 48, 0m);

    private readonly StoreReorderTestDatabase _db =
        new(Environment.GetEnvironmentVariable(StoreInventorySqlServerFactAttribute.ConnectionEnvironmentVariable));

    public StoreReorderAllocationSubmittedSqlServerTests()
    {
        // 配货的两张表和仓库订单上的来源列用它自己的迁移脚本建。
        Data.Db.Ado.ExecuteCommand(StoreAllocationSchema.ApplySql);
        Data.Db.Ado.ExecuteCommand(StoreAllocationSchema.VerifySql);
    }

    private StoreInventoryTestDatabase Data => _db.Data;

    public void Dispose() => _db.Dispose();

    /// <summary>一个仓库商品，和它在这几家店里的库存、销量：库存 4、近 28 天卖了 42、按 12 个订，该订 48。</summary>
    private void AddWarehouseItem(string productCode, params string[] storeCodes)
    {
        Data.AddProduct(productCode);
        _db.AddWarehouseProduct(productCode, minOrderQuantity: 12);
        foreach (var storeCode in storeCodes)
        {
            _db.SetStock(productCode, 4m, storeCode: storeCode);
            _db.AddRecentSales(productCode, 42, storeCode);
        }
    }

    private (int Status, int Suggested, decimal OnOrder) Row(string productCode, string storeCode)
    {
        var row = _db.Suggestion(productCode, storeCode)!;
        return (row.Status, row.SuggestedQuantity, row.OnOrderQuantity);
    }

    [StoreInventorySqlServerFact]
    public async Task 生成配货单_真库上事务提交之后才刷新_整店重算正在写这家店时等它写完()
    {
        Data.Enable(storeCode: Orion);
        Data.Enable(storeCode: Inala);
        AddWarehouseItem("W1", Orion, Inala);
        await _db.RunAsync(Orion);
        await _db.RunAsync(Inala);
        // 和生产里一样：一个请求一条连接，生成和刷新都在这条连接上。
        var context = Data.NewContext();
        var service = new StoreAllocationOrderService(
            context,
            new StoreAllocationGate(context, NullLogger<StoreAllocationGate>.Instance),
            new SequentialOrderNumbers(),
            Data.Clock,
            NullLogger<StoreAllocationOrderService>.Instance);
        // 另一条连接正拿着 Orion 的订货锁（整店重算正在换清单）。
        var holder = Data.NewContext().Db;
        await holder.Ado.BeginTranAsync();
        Assert.True(await StoreReorderLock.TryAcquireAsync(holder, Orion));

        var creating = Task.Run(() => service.CreateOrdersAsync(Hana, new CreateStoreAllocationRequest
        {
            ClientRequestId = Guid.NewGuid().ToString(),
            Lines =
            [
                new StoreAllocationLineRequest { StoreCode = Orion, ProductCode = "W1", Quantity = 48m },
                new StoreAllocationLineRequest { StoreCode = Inala, ProductCode = "W1", Quantity = 24m },
            ],
        }));

        // 第三条连接只读已经提交的数据（带锁读，读不到没提交的行）：两张配货单已经在了，
        // 而生成的请求还没返回——它的事务早提交了，现在是在事务之外等 Orion 的锁。
        var reader = Data.NewContext().Db;
        reader.Ado.CommandTimeOut = 5;
        var committed = 0;
        for (var attempt = 0; attempt < 50 && committed < 2; attempt++)
        {
            await Task.Delay(100);
            committed = await reader.Ado.GetIntAsync(
                "SELECT COUNT(*) FROM WareHouseOrder WITH (READCOMMITTEDLOCK) WHERE SourceType = @source AND FlowStatus = 1",
                new SugarParameter("@source", WareHouseOrderSources.HqAllocation));
        }
        Assert.Equal(2, committed);
        await Task.Delay(300);
        Assert.False(creating.IsCompleted);
        Assert.Equal((Untouched, Untouched), (Row("W1", Orion), Row("W1", Inala)));

        await holder.Ado.CommitTranAsync();
        var result = await creating.WaitAsync(TimeSpan.FromSeconds(30));

        Assert.True(result.Success, $"{result.ErrorCode} {result.Message}");
        Assert.Equal((false, 2), (result.Data!.Duplicate, result.Data.Orders.Count));
        Assert.False(context.Db.Ado.IsAnyTran());
        Assert.Null(context.Db.Ado.CancellationToken);
        // Orion 配够了；Inala 缺 38、路上 24，还差 14 → 按 12 取整是 24。
        Assert.Equal((StoreReorderStatuses.Ordered, 0, 48m), Row("W1", Orion));
        Assert.Equal((StoreReorderStatuses.Due, 24, 24m), Row("W1", Inala));
    }

    [StoreInventorySqlServerFact]
    public async Task 整批刷新_真库上时限是整批一个数_到点收手_不留事务_之后照常能刷()
    {
        var third = _db.AddStores(1)[0];
        var stores = new[] { Orion, Inala, third };
        foreach (var store in stores)
        {
            Data.Enable(storeCode: store);
        }
        AddWarehouseItem("W1", stores);
        foreach (var store in stores)
        {
            await _db.RunAsync(store);
        }
        // 三家店各有一张刚生成的配货单：W1 24 个。
        var orders = stores
            .Select(store => ((string?)store, (string?)Data.AddOrder(Today, [("W1", 24m, null)], store, flowStatus: 1)))
            .ToList();
        var submitting = Data.NewContext().Db;
        var log = new ReorderTestLogger();

        // 三家店清单上的这一行都正被别的事务改着、一直不提交：每家店的刷新都会卡在自己那一行上。
        var blocker = Data.NewContext().Db;
        await blocker.Ado.BeginTranAsync();
        await blocker.Updateable<StoreReorderSuggestion>()
            .SetColumns(row => row.SuggestedQuantity == 99)
            .Where(row => row.ProductCode == "W1")
            .ExecuteCommandAsync();
        var waited = Stopwatch.StartNew();
        await new StoreReorderOrderSubmittedListener(submitting, Data.Clock, log, TimeSpan.FromSeconds(2)).OrdersSubmittedAsync(orders);
        waited.Stop();
        await blocker.Ado.RollbackTranAsync();

        // 整批只等了一个时限（2 秒）。每家店各等一个的话是 6 秒以上。
        Assert.InRange(waited.Elapsed, TimeSpan.FromMilliseconds(1900), TimeSpan.FromSeconds(5));
        Assert.False(submitting.Ado.IsAnyTran());
        Assert.Null(submitting.Ado.CancellationToken);
        // 第一家卡到时限，记一条带异常的警告；后两家没开始，合记一条。
        Assert.Equal(2, log.Warnings.Count);
        Assert.Equal((LogLevel.Warning, true), (log.Entries[0].Level, log.Entries[0].Exception != null));
        Assert.Equal((LogLevel.Warning, null), (log.Entries[1].Level, log.Entries[1].Exception));
        Assert.Contains("Left=2", log.Entries[1].Message, StringComparison.Ordinal);
        // 最后是「刷新结束」那一条：三张单一张没刷成；记下的用时就是整批等的那一个时限，和外面量到的对得上。
        Assert.Equal(3, log.Entries.Count);
        Assert.Equal(LogLevel.Information, log.Entries[2].Level);
        var timedOut = Regex.Match(log.Entries[2].Message, @"^配货单生成后订货推荐刷新结束: Orders=3, Refreshed=0, Changed=0, ElapsedMs=(\d+)$");
        Assert.True(timedOut.Success, log.Entries[2].Message);
        Assert.InRange(long.Parse(timedOut.Groups[1].Value), 1900, waited.ElapsedMilliseconds);
        Assert.All(stores, store => Assert.Equal(Untouched, Row("W1", store)));

        // 这条连接没被弄坏：没人挡着了，再来一次三家都刷到。缺 38、路上 24，还差 14 → 按 12 取整是 24。
        await new StoreReorderOrderSubmittedListener(submitting, Data.Clock, log).OrdersSubmittedAsync(orders);

        // 没有新的警告；多的一条是这一次的「刷新结束」：三张单都刷成了，各改了一行。
        Assert.Equal(2, log.Warnings.Count);
        Assert.Equal(4, log.Entries.Count);
        Assert.Contains("Orders=3, Refreshed=3, Changed=3, ElapsedMs=", log.Entries[3].Message, StringComparison.Ordinal);
        Assert.All(stores, store => Assert.Equal((StoreReorderStatuses.Due, 24, 24m), Row("W1", store)));
    }

    [StoreInventorySqlServerFact]
    public async Task 整批刷新_真库上中途连接被数据库掐断_不往外抛_不留事务_后面的店和这条连接照常()
    {
        Data.Enable(storeCode: Orion);
        Data.Enable(storeCode: Inala);
        AddWarehouseItem("W1", Orion, Inala);
        await _db.RunAsync(Orion);
        await _db.RunAsync(Inala);
        // 两家店各有一张刚生成的配货单：W1 24 个。
        var orders = new[] { Orion, Inala }
            .Select(store => ((string?)store, (string?)Data.AddOrder(Today, [("W1", 24m, null)], store, flowStatus: 1)))
            .ToList();
        var submitting = Data.NewContext().Db;
        var log = new ReorderTestLogger();
        // Orion 清单上的这一行正被别的事务改着：Orion 的刷新会卡在它上面。
        var blocker = Data.NewContext().Db;
        await blocker.Ado.BeginTranAsync();
        await blocker.Updateable<StoreReorderSuggestion>()
            .SetColumns(row => row.SuggestedQuantity == 99)
            .Where(row => row.StoreCode == Orion && row.ProductCode == "W1")
            .ExecuteCommandAsync();

        var refreshing = Task.Run(() =>
            new StoreReorderOrderSubmittedListener(submitting, Data.Clock, log, TimeSpan.FromSeconds(30)).OrdersSubmittedAsync(orders));
        // 找到卡住的那个会话（就是刷新用的连接），让数据库把它掐断：相当于刷新到一半，到数据库的连接断了。
        var admin = Data.NewContext().Db;
        var session = 0;
        for (var attempt = 0; attempt < 100 && session == 0; attempt++)
        {
            await Task.Delay(100);
            session = await admin.Ado.GetIntAsync(
                "SELECT ISNULL((SELECT TOP 1 session_id FROM sys.dm_exec_requests WHERE blocking_session_id <> 0 AND database_id = DB_ID()), 0)");
        }
        Assert.NotEqual(0, session);
        await admin.Ado.ExecuteCommandAsync($"KILL {session}");
        await blocker.Ado.RollbackTranAsync();

        // 不往外抛：调用它的「生成配货单」照常把已经取好的结果返回。
        await refreshing.WaitAsync(TimeSpan.FromSeconds(20));

        // 断掉的那家店只记一条带数据库异常的警告；死掉的事务和限时令牌都没留在这条连接上。
        var entry = Assert.Single(log.Warnings);
        Assert.Equal(LogLevel.Warning, entry.Level);
        Assert.IsAssignableFrom<DbException>(entry.Exception);
        Assert.Contains(Orion, entry.Message, StringComparison.Ordinal);
        // 「刷新结束」那一条：两张单都轮到了，刷成的只有 Inala 那一张。
        Assert.Equal(2, log.Entries.Count);
        Assert.Equal(LogLevel.Information, log.Entries[1].Level);
        Assert.Contains("Orders=2, Refreshed=1, Changed=1, ElapsedMs=", log.Entries[1].Message, StringComparison.Ordinal);
        Assert.False(submitting.Ado.IsAnyTran());
        Assert.Null(submitting.Ado.CancellationToken);
        // Orion 没刷上，留着清晨的数；排在它后面的 Inala 照常刷到：缺 38、路上 24，还差 14 → 按 12 取整是 24。
        Assert.Equal(Untouched, Row("W1", Orion));
        Assert.Equal((StoreReorderStatuses.Due, 24, 24m), Row("W1", Inala));

        // 这条连接之后照常能用（返回结果之前还要在它上面查权限）：再来一次，Orion 也刷到了。
        Assert.Equal(2, await submitting.Queryable<StoreStockSetting>().CountAsync(setting => setting.IsEnabled));
        await new StoreReorderOrderSubmittedListener(submitting, Data.Clock, log).OrdersSubmittedAsync(orders);

        // 没有新的警告。这一次两张单都刷成了，改的只有 Orion 那一行：Inala 上一次已经刷到，这次没有变化。
        Assert.Single(log.Warnings);
        Assert.Contains("Orders=2, Refreshed=2, Changed=1, ElapsedMs=", log.Entries[^1].Message, StringComparison.Ordinal);
        Assert.Equal((StoreReorderStatuses.Due, 24, 24m), Row("W1", Orion));
    }

    /// <summary>订单号一个接一个地给，不重复。</summary>
    private sealed class SequentialOrderNumbers : IOrderNumberGenerator
    {
        private int _next;

        public Task<string> GetNextOrderNoAsync() => Task.FromResult($"2027-{Interlocked.Increment(ref _next):0000}");
    }
}

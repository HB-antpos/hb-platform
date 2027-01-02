using BlazorApp.Api.Features.StoreAllocation;
using BlazorApp.Api.Features.StoreInventory.Reorder;
using BlazorApp.Api.Interfaces.React;
using BlazorApp.Shared.Models;
using BlazorApp.Shared.Models.HBweb;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;
using static BlazorApp.Api.Tests.StoreInventoryTestDatabase;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 总部在「仓库配货」里生成配货单之后，订货推荐当场刷新（方案 3.9、3.10，第 10 节 2027-01-02 第 4 条）：
/// 配货单一生成就是已提交的仓库订单，这几家店清单上的这批商品马上算已订未到，分店当天不会照着推荐把总部已经配的货再订一遍。
/// 这一步排在生成之后：事务已经提交、要返回的结果已经取好，它出什么事都不改生成的结果。
/// 刷新本身的口径在 <see cref="StoreReorderOrderSubmittedTests"/>；这里测的是配货这条路怎么接上、一次几家店怎么刷。
/// 每家店的商品都是：库存 4、近 28 天卖了 42（日均 1.5）、按 12 个订。目标库存 42，缺 38，该订 48。
/// </summary>
public sealed class StoreReorderAllocationSubmittedTests : IDisposable
{
    private const string Orion = StoreCode;
    private const string Inala = OtherStoreCode;

    private static readonly StoreAllocationActor Hana = new("u-hana", "Hana Mori", "hana");

    private static readonly (int Status, int Suggested, decimal OnOrder) Untouched = (StoreReorderStatuses.Due, 48, 0m);

    private readonly StoreReorderTestDatabase _db = new();
    private readonly ReorderTestLogger _log = new();
    private readonly SequentialOrderNumbers _orderNumbers = new();

    public StoreReorderAllocationSubmittedTests()
    {
        Data.Db.CodeFirst.InitTables(typeof(StoreAllocationBatch), typeof(StoreAllocationBatchOrder));
        // 迁移里有这条唯一索引，按实体建表不带；补上才测得到「两个一样的请求同时到」。
        Data.Db.Ado.ExecuteCommand(
            "CREATE UNIQUE INDEX UX_StoreAllocationBatch_ClientRequestId ON StoreAllocationBatch (ClientRequestId)");
    }

    private StoreInventoryTestDatabase Data => _db.Data;

    public void Dispose() => _db.Dispose();

    /// <summary>和生产里一样搭出来的配货服务：刷新是它自己在生成之后调的。</summary>
    private StoreAllocationOrderService Orders() =>
        new(
            Data.Context,
            new StoreAllocationGate(Data.Context, NullLogger<StoreAllocationGate>.Instance),
            _orderNumbers,
            Data.Clock,
            new AllocationLogger(_log));

    private StoreReorderOrderSubmittedListener Listener() => new(Data.Db, Data.Clock, _log);

    private static CreateStoreAllocationRequest Request(
        string? requestId, params (string StoreCode, string ProductCode, decimal Quantity)[] lines) =>
        new()
        {
            ClientRequestId = requestId ?? Guid.NewGuid().ToString(),
            Lines = lines
                .Select(line => new StoreAllocationLineRequest { StoreCode = line.StoreCode, ProductCode = line.ProductCode, Quantity = line.Quantity })
                .ToList(),
        };

    private static StoreAllocationBatchDto Ok(StoreAllocationResult<StoreAllocationBatchDto> result)
    {
        Assert.True(result.Success, $"{result.ErrorCode} {result.Message}");
        return result.Data!;
    }

    /// <summary>一个仓库商品，和它在这几家店里的库存、销量。</summary>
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

    private (int Status, int Suggested, decimal OnOrder) Row(string productCode, string storeCode = Orion)
    {
        var row = _db.Suggestion(productCode, storeCode)!;
        return (row.Status, row.SuggestedQuantity, row.OnOrderQuantity);
    }

    private List<(LogLevel Level, string Message, Exception? Exception)> Warnings() => _log.Warnings;

    /// <summary>
    /// 一批刷新结束时记的那一条（Information）：这一批里启用了库存的店的配货单有几张、刷成几张、清单上改了几行、用了多久。
    /// 上线后从它看这一步让「生成配货单」多等了多久。配货服务自己的「生成配货单」那一条不算在里面。
    /// </summary>
    private List<string> Summaries() =>
        _log.Entries
            .Where(entry => entry.Level == LogLevel.Information && entry.Message.StartsWith("配货单生成后订货推荐刷新结束: ", StringComparison.Ordinal))
            .Select(entry => entry.Message)
            .ToList();

    private static bool IsBatchOrderInsert(string sql) =>
        sql.Contains("INSERT", StringComparison.OrdinalIgnoreCase) && sql.Contains(nameof(StoreAllocationBatchOrder), StringComparison.Ordinal);

    private static bool IsRead(string sql) => sql.TrimStart().StartsWith("SELECT", StringComparison.OrdinalIgnoreCase);

    // ---- 接上了 ----

    [Fact]
    public async Task 总部生成配货单后_启用库存的店当场算进已订未到_配够的不再催_没启用的店原样()
    {
        Data.Enable(storeCode: Orion);
        Data.Enable(storeCode: Inala);
        AddWarehouseItem("W1", Orion, Inala);
        AddWarehouseItem("W2", Orion);
        AddWarehouseItem("W3", Orion);
        await _db.RunAsync(Orion);
        await _db.RunAsync(Inala);
        // Inala 后来关掉了库存；之前算出来的行还留在表里。
        Data.Db.Updateable<StoreStockSetting>().SetColumns(setting => setting.IsEnabled == false).Where(setting => setting.StoreCode == Inala).ExecuteCommand();
        Assert.All(new[] { "W1", "W2", "W3" }, code => Assert.Equal(Untouched, Row(code)));

        // 总部给两家店配货：Orion 的 W1 配够了 48，W2 只配了 24，W3 没配；Inala 配了 W1。
        var batch = Ok(await Orders().CreateOrdersAsync(Hana, Request(null, (Orion, "W1", 48m), (Orion, "W2", 24m), (Inala, "W1", 48m))));

        Assert.Equal((false, 2, 3), (batch.Duplicate, batch.Orders.Count, batch.LineCount));
        Assert.Equal(2, Data.Db.Queryable<WareHouseOrder>().Count(order => order.SourceType == WareHouseOrderSources.HqAllocation));
        // Orion：W1 路上的货补够了；W2 缺 38、路上 24，还差 14 → 按 12 取整是 24；W3 不在配货单上，原样。
        Assert.Equal((StoreReorderStatuses.Ordered, 0, 48m), Row("W1"));
        Assert.Equal((StoreReorderStatuses.Due, 24, 24m), Row("W2"));
        Assert.Equal(Untouched, Row("W3"));
        // Inala 没启用库存：配货单照样生成，清单上的行一个没动。
        Assert.Equal(Untouched, Row("W1", Inala));
        Assert.Empty(Warnings());
        // 刷新结束记一条：这一批里启用了库存的只有 Orion 那一张单，刷成了，清单上改了 W1、W2 两行，用了多久。
        // Inala 没启用，不算在里面。
        Assert.Matches(@"^配货单生成后订货推荐刷新结束: Orders=1, Refreshed=1, Changed=2, ElapsedMs=\d+$", Assert.Single(Summaries()));
        // 刷新用的事务和限时令牌都不留在这条连接上。
        Assert.False(Data.Db.Ado.IsAnyTran());
        Assert.Null(Data.Db.Ado.CancellationToken);

        // 当天又配了一次：两张配货单加起来算。
        Ok(await Orders().CreateOrdersAsync(Hana, Request(null, (Orion, "W2", 24m))));

        Assert.Equal((StoreReorderStatuses.Ordered, 0, 48m), Row("W2"));
        // 每生成一批记一条：这一批只改了 W2 一行。
        Assert.Equal(2, Summaries().Count);
        Assert.Contains("Orders=1, Refreshed=1, Changed=1, ElapsedMs=", Summaries()[1], StringComparison.Ordinal);
    }

    [Fact]
    public async Task 刷新排在生成配货单的事务提交之后_另开事务做_生成的事务里一条刷新的语句都没有()
    {
        Data.Enable(storeCode: Orion);
        AddWarehouseItem("W1", Orion);
        await _db.RunAsync(Orion);
        var statements = new List<(string Sql, bool InTransaction)>();
        Data.Db.Aop.OnLogExecuting = (sql, _) => statements.Add((sql, Data.Db.Ado.IsAnyTran()));

        Ok(await Orders().CreateOrdersAsync(Hana, Request(null, (Orion, "W1", 48m))));

        Data.Db.Aop.OnLogExecuting = (_, _) => { };
        // 生成配货单的最后一条写入在它自己的事务里。
        var insertedAt = statements.FindLastIndex(statement => IsBatchOrderInsert(statement.Sql));
        Assert.True(insertedAt >= 0 && statements[insertedAt].InTransaction);
        // 之后第一次读库存开关就是刷新的第一条语句：这时已经不在事务里了——生成的事务提交了。
        var switchAt = statements.FindIndex(insertedAt, statement => statement.Sql.Contains(nameof(StoreStockSetting), StringComparison.Ordinal));
        Assert.True(switchAt > insertedAt);
        Assert.False(statements[switchAt].InTransaction);
        // 两者之间只有取返回值的查询，也都在事务之外：返回值是在刷新之前取好的。
        Assert.All(statements.Skip(insertedAt + 1).Take(switchAt - insertedAt - 1), statement =>
        {
            Assert.True(IsRead(statement.Sql), statement.Sql);
            Assert.False(statement.InTransaction);
        });
        // 订货推荐的表在生成的事务里没碰过；刷新的写入在它另开的事务里。
        Assert.DoesNotContain(statements.Take(switchAt), statement => statement.Sql.Contains("StoreReorder", StringComparison.Ordinal));
        var writtenAt = statements.FindIndex(switchAt, statement =>
            statement.Sql.TrimStart().StartsWith("UPDATE", StringComparison.OrdinalIgnoreCase)
            && statement.Sql.Contains(nameof(StoreReorderSuggestion), StringComparison.Ordinal));
        Assert.True(writtenAt > switchAt && statements[writtenAt].InTransaction);
        Assert.False(Data.Db.Ado.IsAnyTran());
        Assert.Equal((StoreReorderStatuses.Ordered, 0, 48m), Row("W1"));
    }

    // ---- 刷新出什么事都不改生成的结果 ----

    [Theory]
    // 读库存开关就失败了。
    [InlineData("switch-read")]
    // 刷新到一半 SQL 出错（这里是少了一张表）。
    [InlineData("sql-error")]
    // 刷新到一半被取消。
    [InlineData("cancelled")]
    // 刷新到一半命令超时。
    [InlineData("timeout")]
    public async Task 刷新出了错_生成的结果一样返回_只记警告_重复提交照样拿回第一次那一批(string failure)
    {
        Data.Enable(storeCode: Orion);
        Data.Enable(storeCode: Inala);
        AddWarehouseItem("W1", Orion, Inala);
        await _db.RunAsync(Orion);
        await _db.RunAsync(Inala);
        if (failure == "sql-error")
        {
            Data.Db.Ado.ExecuteCommand("DROP TABLE StoreReorderPlacedOrder");
        }
        var request = Request(Guid.NewGuid().ToString(), (Orion, "W1", 48m), (Inala, "W1", 24m));
        var generated = false;
        Data.Db.Aop.OnLogExecuting = (sql, _) =>
        {
            if (IsBatchOrderInsert(sql))
            {
                generated = true;
                return;
            }
            // 配货单写完之后才开始出错：出错的都是刷新的语句。
            if (!generated)
            {
                return;
            }
            switch (failure)
            {
                case "switch-read" when sql.Contains(nameof(StoreStockSetting), StringComparison.Ordinal):
                    throw new InvalidOperationException("读库存开关失败");
                case "cancelled" when sql.Contains(nameof(StoreReorderPlacedOrder), StringComparison.Ordinal):
                    throw new OperationCanceledException("刷新被取消");
                case "timeout" when sql.Contains(nameof(StoreReorderSuggestion), StringComparison.Ordinal):
                    throw new TimeoutException("命令超时");
            }
        };

        var batch = Ok(await Orders().CreateOrdersAsync(Hana, request));

        Data.Db.Aop.OnLogExecuting = (_, _) => { };
        // 返回给页面的和没出错时一样：新生成的一批，两家店各一张。
        Assert.Equal((false, 2, 2, 72m), (batch.Duplicate, batch.StoreCount, batch.LineCount, batch.TotalQuantity));
        Assert.Equal([Orion, Inala], batch.Orders.Select(order => order.StoreCode));
        Assert.Equal([48m, 24m], batch.Orders.Select(order => order.Quantity));
        Assert.Equal(
            batch.Orders.Select(order => order.OrderGuid).Order(),
            Data.Db.Queryable<WareHouseOrder>()
                .Where(order => order.SourceType == WareHouseOrderSources.HqAllocation && order.FlowStatus == 1)
                .Select(order => order.OrderGUID)
                .ToList()
                .Order());
        Assert.Equal((1, 2), (Data.Db.Queryable<StoreAllocationBatch>().Count(), Data.Db.Queryable<StoreAllocationBatchOrder>().Count()));
        // 只记警告：读开关失败记一条；逐店刷新失败每家店一条。事务和限时令牌都没留在连接上。
        var warnings = Warnings();
        Assert.Equal(failure == "switch-read" ? 1 : 2, warnings.Count);
        Assert.All(warnings, entry => Assert.Equal((LogLevel.Warning, true), (entry.Level, entry.Exception != null)));
        // 「刷新结束」那一条：读开关就失败的还没开始逐店刷，不记；逐店失败的照记，两张单一张都不算刷成。
        if (failure == "switch-read")
        {
            Assert.Empty(Summaries());
        }
        else
        {
            Assert.Contains("Orders=2, Refreshed=0, Changed=0, ElapsedMs=", Assert.Single(Summaries()), StringComparison.Ordinal);
        }
        Assert.False(Data.Db.Ado.IsAnyTran());
        Assert.Null(Data.Db.Ado.CancellationToken);
        // 没刷新上的留着清晨的数，等下次整店重算。
        Assert.Equal((Untouched, Untouched), (Row("W1"), Row("W1", Inala)));

        // 防重复提交的语义不变：同一个提交号再来一次，拿回的就是第一次那一批，不建第二遍。
        var again = Ok(await Orders().CreateOrdersAsync(Hana, request));

        Assert.True(again.Duplicate);
        Assert.Equal((batch.BatchGuid, batch.StoreCount, batch.LineCount, batch.TotalQuantity), (again.BatchGuid, again.StoreCount, again.LineCount, again.TotalQuantity));
        Assert.Equal(batch.Orders, again.Orders);
        Assert.Equal((1, 2, 2), (
            Data.Db.Queryable<StoreAllocationBatch>().Count(),
            Data.Db.Queryable<StoreAllocationBatchOrder>().Count(),
            Data.Db.Queryable<WareHouseOrder>().Count(order => order.SourceType == WareHouseOrderSources.HqAllocation)));
    }

    [Fact]
    public async Task 一家店刷新出错_接着刷下一家_下一家照样受时限管()
    {
        Data.Enable(storeCode: Orion);
        Data.Enable(storeCode: Inala);
        AddWarehouseItem("W1", Orion, Inala);
        await _db.RunAsync(Orion);
        await _db.RunAsync(Inala);
        var generated = false;
        var failed = false;
        var underTimeLimit = new List<bool>();
        Data.Db.Aop.OnLogExecuting = (sql, _) =>
        {
            if (IsBatchOrderInsert(sql))
            {
                generated = true;
                return;
            }
            if (!generated || !sql.Contains("StoreReorder", StringComparison.Ordinal))
            {
                return;
            }
            // 按店号先轮到 Orion：它刷新的第一条语句就出错。
            if (!failed)
            {
                failed = true;
                throw new InvalidOperationException("这家店刷新失败");
            }
            // 之后都是 Inala 的语句。上一家出错回滚时把连接上的限时令牌摘掉了，轮到这家要重新挂上。
            underTimeLimit.Add(Data.Db.Ado.CancellationToken is { CanBeCanceled: true });
        };

        Ok(await Orders().CreateOrdersAsync(Hana, Request(null, (Orion, "W1", 48m), (Inala, "W1", 24m))));

        Data.Db.Aop.OnLogExecuting = (_, _) => { };
        Assert.Equal(Untouched, Row("W1"));
        Assert.Equal((StoreReorderStatuses.Due, 24, 24m), Row("W1", Inala));
        var warning = Assert.Single(Warnings());
        Assert.NotNull(warning.Exception);
        Assert.Contains(Orion, warning.Message, StringComparison.Ordinal);
        // 「刷新结束」那一条：两张单都轮到了，刷成的只有 Inala 那一张，改了一行。
        Assert.Contains("Orders=2, Refreshed=1, Changed=1, ElapsedMs=", Assert.Single(Summaries()), StringComparison.Ordinal);
        Assert.NotEmpty(underTimeLimit);
        Assert.All(underTimeLimit, Assert.True);
        Assert.False(Data.Db.Ado.IsAnyTran());
        Assert.Null(Data.Db.Ado.CancellationToken);
    }

    // ---- 不该动的时候不动 ----

    [Fact]
    public async Task 这一批配给的店都没启用库存_生成之后只多读一条库存开关_什么都不写()
    {
        // Orion 启用着，仓库配货的入口才开；这一批配给的是另外两家，都没启用（一家关掉了，一家从没开过）。
        Data.Enable(storeCode: Orion);
        Data.Enable(storeCode: Inala);
        var never = _db.AddStores(1)[0];
        AddWarehouseItem("W1", Orion, Inala);
        await _db.RunAsync(Orion);
        await _db.RunAsync(Inala);
        Data.Db.Updateable<StoreStockSetting>().SetColumns(setting => setting.IsEnabled == false).Where(setting => setting.StoreCode == Inala).ExecuteCommand();
        var statements = new List<string>();
        Data.Db.Aop.OnLogExecuting = (sql, _) => statements.Add(sql);

        var batch = Ok(await Orders().CreateOrdersAsync(Hana, Request(null, (Inala, "W1", 48m), (never, "W1", 12m))));

        Data.Db.Aop.OnLogExecuting = (_, _) => { };
        Assert.Equal(2, batch.Orders.Count);
        var after = statements.Skip(statements.FindLastIndex(IsBatchOrderInsert) + 1).ToList();
        // 配货单写完之后只有读：没开事务、没拿锁、没写任何东西。
        Assert.All(after, sql => Assert.True(IsRead(sql), sql));
        // 读库存开关只有一条（两家店一起读），读完就结束了。
        var switchRead = Assert.Single(after, sql => sql.Contains(nameof(StoreStockSetting), StringComparison.Ordinal));
        Assert.Same(switchRead, after[^1]);
        // 订货推荐的表、库存的表、订单明细都没碰。
        Assert.DoesNotContain(after, sql =>
            sql.Contains("StoreReorder", StringComparison.Ordinal)
            || sql.Contains(nameof(WareHouseOrderDetails), StringComparison.Ordinal)
            || sql.Replace(nameof(StoreStockSetting), string.Empty, StringComparison.Ordinal).Contains(nameof(StoreStock), StringComparison.Ordinal));
        Assert.Equal((Untouched, Untouched), (Row("W1"), Row("W1", Inala)));
        Assert.Empty(Warnings());
        // 日志也没多记：没有一家要刷的，「刷新结束」那一条不记，和订货推荐有关的一条都没有。
        Assert.DoesNotContain(_log.Entries, entry => entry.Message.Contains("订货推荐", StringComparison.Ordinal));
    }

    [Fact]
    public async Task 一批里有的店启用了有的没启用_没启用的店读完开关之后再没被读写过()
    {
        Data.Enable(storeCode: Orion);
        Data.Enable(storeCode: Inala, calculated: false);
        var never = _db.AddStores(1)[0];
        AddWarehouseItem("W1", Orion);
        await _db.RunAsync(Orion);
        var statements = new List<(string Sql, object?[] Values)>();
        Data.Db.Aop.OnLogExecuting = (sql, parameters) =>
            statements.Add((sql, (parameters ?? []).Select(parameter => parameter.Value).ToArray()));

        var batch = Ok(await Orders().CreateOrdersAsync(Hana, Request(null, (Orion, "W1", 48m), (Inala, "W1", 48m), (never, "W1", 12m))));

        Data.Db.Aop.OnLogExecuting = (_, _) => { };
        var insertedAt = statements.FindLastIndex(statement => IsBatchOrderInsert(statement.Sql));
        var switchAt = statements.FindIndex(insertedAt, statement => statement.Sql.Contains(nameof(StoreStockSetting), StringComparison.Ordinal));
        Assert.True(switchAt > insertedAt);
        // 读开关之后的语句都是 Orion 的刷新。Inala（启用了但库存还没算出来）和从没启用的那家店，
        // 店号和它们那张配货单的单号都没有再出现在任何一条语句里：既不在参数里，也不在拼进语句的清单里。
        // 单号也要看：读订单明细是按单号读的，语句里不带店号。
        var refresh = statements.Skip(switchAt + 1).ToList();
        bool Mentions((string Sql, object?[] Values) statement, string text) =>
            statement.Sql.Contains($"'{text}'", StringComparison.Ordinal)
            || statement.Values.Any(value => value is string parameter && parameter.Trim() == text);
        foreach (var order in batch.Orders.Where(order => order.StoreCode != Orion))
        {
            Assert.DoesNotContain(refresh, statement => Mentions(statement, order.StoreCode) || Mentions(statement, order.OrderGuid));
        }
        // 对照：Orion 的店号和单号是看得到的，上面「没出现」不是因为这样找找不到。
        var orion = batch.Orders.Single(order => order.StoreCode == Orion);
        Assert.Equal(2, batch.Orders.Count(order => order.StoreCode != Orion));
        Assert.Contains(refresh, statement => Mentions(statement, Orion));
        Assert.Contains(refresh, statement => Mentions(statement, orion.OrderGuid));
        Assert.Equal((StoreReorderStatuses.Ordered, 0, 48m), Row("W1"));
        Assert.Empty(Warnings());
        // 「刷新结束」那一条只数启用了库存、库存也算出来了的店：三张单里只有 Orion 那一张。
        Assert.Contains("Orders=1, Refreshed=1, Changed=1, ElapsedMs=", Assert.Single(Summaries()), StringComparison.Ordinal);
    }

    [Fact]
    public async Task 重复提交拿回第一次那一批_两条重放的路都不再刷新()
    {
        Data.Enable(storeCode: Orion);
        AddWarehouseItem("W1", Orion);
        await _db.RunAsync(Orion);
        var request = Request(Guid.NewGuid().ToString(), (Orion, "W1", 48m));
        var first = Ok(await Orders().CreateOrdersAsync(Hana, request));
        Assert.Equal((StoreReorderStatuses.Ordered, 0, 48m), Row("W1"));
        var statements = new List<string>();
        Data.Db.Aop.OnLogExecuting = (sql, _) => statements.Add(sql);

        // 第一条路：一进来就查到这个提交号生成过。重放是只读的：查分店、查商品之前就返回，更不会去刷新。
        var again = Ok(await Orders().CreateOrdersAsync(Hana, request));

        Assert.True(again.Duplicate);
        Assert.Equal(first.Orders, again.Orders);
        Assert.NotEmpty(statements);
        Assert.All(statements, sql => Assert.True(IsRead(sql), sql));
        Assert.DoesNotContain(statements, sql => sql.Contains("StoreReorder", StringComparison.Ordinal));
        // 库存开关只在开头判断配货入口开没开时读过一次。
        Assert.Single(statements, sql => sql.Contains(nameof(StoreStockSetting), StringComparison.Ordinal));

        // 第二条路：两个一样的请求都查过「还没生成」，后到的在写入时撞上唯一键，回滚后拿回先到的那一批。
        statements.Clear();
        var submission = new StoreAllocationSubmission(
            request.ClientRequestId!,
            Data.Db.Queryable<StoreAllocationBatch>().Single().RequestHash,
            null,
            [new StoreAllocationSubmissionStore(Orion, [new StoreAllocationSubmissionLine("W1", 48m, 0m, 0m)])]);
        var late = Ok(await Orders().InsertAsync(Hana, submission));

        Data.Db.Aop.OnLogExecuting = (_, _) => { };
        Assert.True(late.Duplicate);
        Assert.Equal(first.BatchGuid, late.BatchGuid);
        Assert.DoesNotContain(statements, sql =>
            sql.Contains("StoreReorder", StringComparison.Ordinal) || sql.Contains(nameof(StoreStockSetting), StringComparison.Ordinal));
        Assert.Equal(1, Data.Db.Queryable<WareHouseOrder>().Count(order => order.SourceType == WareHouseOrderSources.HqAllocation));
        Assert.Equal((StoreReorderStatuses.Ordered, 0, 48m), Row("W1"));
        Assert.Empty(Warnings());
        // 「刷新结束」只有第一次生成时的那一条：两条重放的路都没再记。
        Assert.Single(Summaries());
    }

    // ---- 整批入口自己 ----

    [Fact]
    public void 整批的总时限是一个数_比单张订单的长_又留在反向代理等响应的时间之内()
    {
        // 「生成配货单」的响应在等这一步：反向代理默认等 60 秒，前面还有生成本身要花的时间，所以整批最多 20 秒。
        Assert.InRange(
            StoreReorderOrderSubmittedListener.DefaultBatchTimeLimit,
            StoreReorderOrderSubmittedListener.DefaultTimeLimit,
            TimeSpan.FromSeconds(20));
    }

    [Fact]
    public async Task 整批入口_没有单可刷_一条语句都不发()
    {
        Data.Enable(storeCode: Orion);
        var statements = new List<string>();
        Data.Db.Aop.OnLogExecuting = (sql, _) => statements.Add(sql);

        await Listener().OrdersSubmittedAsync(null);
        await Listener().OrdersSubmittedAsync([]);
        await Listener().OrdersSubmittedAsync([(null, "order-1"), (Orion, " "), (" ", null)]);

        Data.Db.Aop.OnLogExecuting = (_, _) => { };
        Assert.Empty(statements);
        Assert.Empty(_log.Entries);
        Assert.Null(Data.Db.Ado.CancellationToken);
    }

    [Fact]
    public async Task 整批入口_被叫到的时候还在别人的事务里_一家都不刷_也不在里面另开事务()
    {
        Data.Enable(storeCode: Orion);
        Data.Enable(storeCode: Inala);
        AddWarehouseItem("W1", Orion, Inala);
        await _db.RunAsync(Orion);
        await _db.RunAsync(Inala);
        var orders = new[] { Orion, Inala }
            .Select(storeCode => ((string?)storeCode, (string?)Data.AddOrder(Today, [("W1", 48m, null)], storeCode, flowStatus: 1)))
            .ToList();

        Data.Db.Ado.BeginTran();
        await Listener().OrdersSubmittedAsync(orders);

        // 外面那个事务原样留着，由开它的人决定提交还是回滚。
        Assert.True(Data.Db.Ado.IsAnyTran());
        Data.Db.Ado.RollbackTran();
        var entry = Assert.Single(_log.Entries);
        Assert.Equal((LogLevel.Warning, null), (entry.Level, entry.Exception));
        Assert.Equal((Untouched, Untouched), (Row("W1"), Row("W1", Inala)));
    }

    [Theory]
    // 整批入口和单张订单入口走的是同一段。两种都不该再刷：库存被关了；库存要重新算（启用日改了，库存日期清空）。
    [InlineData(true, "off")]
    [InlineData(true, "not-calculated")]
    [InlineData(false, "off")]
    [InlineData(false, "not-calculated")]
    public async Task 读完开关到拿到锁之间这家店的库存被关了或要重新算_拿着锁重读一遍_这家店到此为止(bool batch, string change)
    {
        Data.Enable(storeCode: Orion);
        Data.Enable(storeCode: Inala);
        AddWarehouseItem("W1", Orion, Inala);
        await _db.RunAsync(Orion);
        await _db.RunAsync(Inala);
        var orionOrder = Data.AddOrder(Today, [("W1", 24m, null)], Orion, flowStatus: 1);
        var inalaOrder = Data.AddOrder(Today, [("W1", 24m, null)], Inala, flowStatus: 1);
        // Orion 的开关已经读过、正要读它这张单的明细（还没拿锁）的时候，总部从另一个请求改了它的库存设置。
        var headOffice = Data.NewContext().Db;
        var afterChange = new List<string>();
        var changed = false;
        Data.Db.Aop.OnLogExecuting = (sql, _) =>
        {
            if (changed)
            {
                afterChange.Add(sql);
                return;
            }
            if (!sql.Contains(nameof(WareHouseOrderDetails), StringComparison.Ordinal))
            {
                return;
            }
            changed = true;
            var setting = headOffice.Queryable<StoreStockSetting>().First(item => item.StoreCode == Orion);
            if (change == "off")
            {
                setting.IsEnabled = false;
            }
            else
            {
                setting.StockDate = null;
            }
            headOffice.Updateable(setting).UpdateColumns(item => new { item.IsEnabled, item.StockDate }).ExecuteCommand();
        };

        if (batch)
        {
            await Listener().OrdersSubmittedAsync([(Orion, orionOrder), (Inala, inalaOrder)]);
        }
        else
        {
            await Listener().OrderSubmittedAsync(Orion, orionOrder);
        }

        Data.Db.Aop.OnLogExecuting = (_, _) => { };
        Assert.True(changed);
        // 改了之后 Orion 只多了一条语句：拿到锁后重读它的开关。发现不该刷，事务回滚，到此为止。
        // 整批里下一家店从读它那张单的明细开始。
        var reread = Assert.Single(afterChange.TakeWhile(sql => !sql.Contains(nameof(WareHouseOrderDetails), StringComparison.Ordinal)));
        Assert.True(IsRead(reread));
        Assert.Contains(nameof(StoreStockSetting), reread, StringComparison.Ordinal);
        Assert.Equal(Untouched, Row("W1"));
        // 不是出错：不记警告，连接上不留事务和限时令牌。
        Assert.Empty(Warnings());
        if (batch)
        {
            // 整批的「刷新结束」里，Orion 那一张轮到了但不算刷成；刷成的是后面的 Inala。
            Assert.Contains("Orders=2, Refreshed=1, Changed=1, ElapsedMs=", Assert.Single(Summaries()), StringComparison.Ordinal);
        }
        else
        {
            // 单张订单没刷：「已刷新」那一条也不记。
            Assert.Empty(_log.Entries);
        }
        Assert.False(Data.Db.Ado.IsAnyTran());
        Assert.Null(Data.Db.Ado.CancellationToken);
        // 整批里排在后面的 Inala 照常刷到：缺 38、路上 24，还差 14 → 按 12 取整是 24。
        Assert.Equal(batch ? (StoreReorderStatuses.Due, 24, 24m) : Untouched, Row("W1", Inala));
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task 读完开关到拿到锁之间库存又往后算了一天_按拿到锁时的那一天算已订未到(bool batch)
    {
        Data.Enable(storeCode: Orion);
        AddWarehouseItem("W1", Orion);
        await _db.RunAsync(Orion);
        // 一张整 60 天前的旧单（12 个）：按清晨的库存日期还算在路上，再往后一天就超过 60 天、不算了。
        Data.AddOrder(Today.AddDays(1 - StoreReorderRules.PendingDocumentMaxAgeDays), [("W1", 12m, null)], Orion, flowStatus: 1);
        // 刚生成的这张单（12 个）哪一天都算。
        var order = Data.AddOrder(Today, [("W1", 12m, null)], Orion, flowStatus: 1);
        var headOffice = Data.NewContext().Db;
        var changed = false;
        Data.Db.Aop.OnLogExecuting = (sql, _) =>
        {
            if (changed || !sql.Contains(nameof(WareHouseOrderDetails), StringComparison.Ordinal))
            {
                return;
            }
            // 开关读过之后、拿锁之前，这家店的库存又往后算了一天。
            changed = true;
            var setting = headOffice.Queryable<StoreStockSetting>().First(item => item.StoreCode == Orion);
            setting.StockDate = Today.AddDays(1);
            headOffice.Updateable(setting).UpdateColumns(item => new { item.StockDate }).ExecuteCommand();
        };

        if (batch)
        {
            await Listener().OrdersSubmittedAsync([(Orion, order)]);
        }
        else
        {
            await Listener().OrderSubmittedAsync(Orion, order);
        }

        Data.Db.Aop.OnLogExecuting = (_, _) => { };
        Assert.True(changed);
        Assert.Empty(Warnings());
        // 按新的一天：旧单不算了，路上只有刚生成的 12 个；缺 38，还差 26 → 按 12 取整是 36。
        // （按读开关时的那一天算的话，两张单都算：路上 24、建议 24。）
        Assert.Equal((StoreReorderStatuses.Due, 36, 12m), Row("W1"));
    }

    [Fact]
    public async Task 整批入口_连接上挂着已取消的请求令牌_照样逐店刷新_做完把令牌原样换回去()
    {
        Data.Enable(storeCode: Orion);
        Data.Enable(storeCode: Inala);
        AddWarehouseItem("W1", Orion, Inala);
        await _db.RunAsync(Orion);
        await _db.RunAsync(Inala);
        // 店号前后带空格、同一家店有两张单，都照常认。
        var orders = new List<(string?, string?)>
        {
            ($" {Orion} ", Data.AddOrder(Today, [("W1", 24m, null)], Orion, flowStatus: 1)),
            (Inala, Data.AddOrder(Today, [("W1", 48m, null)], Inala, flowStatus: 1)),
            (Orion, Data.AddOrder(Today, [("W1", 24m, null)], Orion, flowStatus: 1)),
        };
        // 配货单生成成功了，响应还没回去，总部那边的页面断开了：请求的令牌已经取消，挂在这条连接上。
        using var requestAborted = new CancellationTokenSource();
        Data.Db.Ado.CancellationToken = requestAborted.Token;
        await requestAborted.CancelAsync();

        await Listener().OrdersSubmittedAsync(orders);

        // 刷新不跟着请求取消；请求的令牌做完原样换回去。
        Assert.Equal(requestAborted.Token, Data.Db.Ado.CancellationToken);
        Data.Db.Ado.RemoveCancellationToken();
        Assert.Empty(Warnings());
        Assert.Equal((StoreReorderStatuses.Ordered, 0, 48m), Row("W1"));
        Assert.Equal((StoreReorderStatuses.Ordered, 0, 48m), Row("W1", Inala));
        // 「刷新结束」那一条：三张单都刷成了（同一家店的两张算两张）。改动的行数只数真写了的：
        // Orion 的第一张刷的时候两张单都已经在了，那一行一步到位；轮到它的第二张时没有变化，不写也不算。
        Assert.Contains("Orders=3, Refreshed=3, Changed=2, ElapsedMs=", Assert.Single(Summaries()), StringComparison.Ordinal);
    }

    /// <summary>订单号一个接一个地给，不重复。</summary>
    private sealed class SequentialOrderNumbers : IOrderNumberGenerator
    {
        private int _next;

        public Task<string> GetNextOrderNoAsync() => Task.FromResult($"2027-{++_next:0000}");
    }

    /// <summary>配货服务要的是带类型的日志：记到同一个清单里，测试看它记了几条警告。</summary>
    private sealed class AllocationLogger(ReorderTestLogger inner) : ILogger<StoreAllocationOrderService>
    {
        public IDisposable? BeginScope<TState>(TState state)
            where TState : notnull => inner.BeginScope(state);

        public bool IsEnabled(LogLevel logLevel) => inner.IsEnabled(logLevel);

        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter) =>
            inner.Log(logLevel, eventId, state, exception, formatter);
    }
}

using System.Diagnostics;
using BlazorApp.Shared.Helper;
using BlazorApp.Shared.Models.POSM;
using Hbpos.Api.Services;
using Hbpos.Contracts.Orders;
using static Hbpos.Api.Tests.OrderSetSaleTestDatabase;

namespace Hbpos.Api.Tests;

/// <summary>收银端查小票：套装的行带上卖的是哪个子项。</summary>
public sealed class OrderSetSaleHistoryTests
{
    [Fact]
    public async Task 列没加好_和以前一样_不碰新列()
    {
        using var database = CreateDatabase(withColumns: false);
        var order = Order(Sale("SET-A", "BAR-A2", 10m));
        await database.SaveAsync(order);
        var statements = new List<string>();
        database.Client.Aop.OnLogExecuting = (sql, _) => statements.Add(sql);

        var details = await GetDetailsAsync(database, order, new StubOrderSetSaleColumns());

        var line = Assert.Single(details.Lines);
        Assert.Equal("SET-A", line.ProductCode);
        Assert.Equal((null, null, null, null), Mark(line));
        Assert.DoesNotContain(statements, sql => sql.Contains("SetSaleKind", StringComparison.Ordinal));
    }

    [Fact]
    public async Task 列加好了_子项带货号_整套带几个子项_别的行没有()
    {
        using var database = CreateDatabase();
        var order = Order(
            Sale("SET-A", "BAR-A2", 10m), Sale("SET-A", "MAIN-A", 30m), Sale("SET-B", "MAIN-B", 5m), Sale("PLAIN", "BAR", 1m));
        await database.SaveAsync(order);
        await database.RecordAsync(order);

        var details = await GetDetailsAsync(database, order, new StubOrderSetSaleColumns(ready: true));

        Assert.Equal(4, details.Lines.Count);
        var marks = details.Lines.ToDictionary(line => line.LookupCode, Mark);
        Assert.Equal((1, "A-2", "KI-A-2", null), marks["BAR-A2"]);
        Assert.Equal((2, null, null, 3), marks["MAIN-A"]);
        Assert.Equal((3, null, null, null), marks["MAIN-B"]);
        Assert.Equal((null, null, null, null), marks["BAR"]);
        // 原来的字段一个不少。
        var child = details.Lines.Single(line => line.LookupCode == "BAR-A2");
        Assert.Equal((10m, 10m, 1m, "Name"), (child.UnitPrice, child.ActualAmount, child.Quantity, child.DisplayName));
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task 套装档案读不出来或太慢_小票照样查得到(bool hang)
    {
        using var database = CreateDatabase();
        var order = Order(Sale("SET-A", "MAIN-A", 30m));
        await database.SaveAsync(order);
        await database.RecordAsync(order);
        var stopwatch = Stopwatch.StartNew();

        var details = await GetDetailsAsync(database, order, new StubOrderSetSaleColumns(ready: true), new BrokenProductSetCatalog(hang))
            .WaitAsync(TimeSpan.FromSeconds(10));

        Assert.Equal((ProductSetSaleKinds.WholeSet, null, null, null), Mark(Assert.Single(details.Lines)));
        // 收银端只等 2 秒。
        Assert.True(stopwatch.Elapsed < TimeSpan.FromSeconds(2), $"用了 {stopwatch.Elapsed}");
    }

    [Fact]
    public async Task 一次查很多张小票_一家店的套装档案只取一次()
    {
        using var database = CreateDatabase();
        var orders = Enumerable.Range(0, 6).Select(_ => Order(Sale("SET-A", "MAIN-A", 30m))).Append(Order(Sale("PLAIN", "BAR", 1m))).ToList();
        foreach (var order in orders)
        {
            await database.SaveAsync(order);
            await database.RecordAsync(order);
        }

        var reads = 0;
        var catalog = new StubProductSetCatalog(_ =>
        {
            reads++;
            return Sets;
        });
        var details = await CreateRepository(database, new StubOrderSetSaleColumns(ready: true), catalog)
            .GetDetailsByOrderGuidsAsync(orders.Select(order => order.OrderGuid).ToList(), CancellationToken.None);

        Assert.Equal(7, details.Count);
        Assert.Equal(6, details.Values.SelectMany(order => order.Lines).Count(line => line.SetChildCount == 3));
        Assert.Equal(1, reads);
    }

    [Fact]
    public async Task 没有整套卖的_不去取套装档案()
    {
        using var database = CreateDatabase();
        var order = Order(Sale("SET-A", "BAR-A2", 10m), Sale("PLAIN", "BAR", 1m));
        await database.SaveAsync(order);
        await database.RecordAsync(order);

        var details = await GetDetailsAsync(
            database, order, new StubOrderSetSaleColumns(ready: true), new StubProductSetCatalog(_ => throw new InvalidOperationException("不该用到")));

        Assert.Equal(2, details.Lines.Count);
    }

    private static OrderSetSaleTestDatabase CreateDatabase(bool withColumns = true)
    {
        var database = new OrderSetSaleTestDatabase(withColumns);
        database.Client.CodeFirst.InitTables<PaymentDetail, BankTransaction>();
        return database;
    }

    private static async Task<OrderHistoryDetailsDto> GetDetailsAsync(
        OrderSetSaleTestDatabase database, OrderSyncRequest order, IOrderSetSaleColumns columns, IProductSetCatalog? catalog = null)
    {
        return (await CreateRepository(database, columns, catalog ?? new StubProductSetCatalog(Sets))
            .GetDetailsAsync(order.OrderGuid, CancellationToken.None))!;
    }

    private static SqlSugarOrderHistoryRepository CreateRepository(
        OrderSetSaleTestDatabase database, IOrderSetSaleColumns columns, IProductSetCatalog catalog) =>
        new(database.Context, new StubStoreTimeZoneResolver(), setSaleColumns: columns, productSetCatalog: catalog);

    private static (int?, string?, string?, int?) Mark(OrderHistoryLineDto line) =>
        (line.SetSaleKind, line.SetCodeId, line.SetItemNumber, line.SetChildCount);

    private sealed class BrokenProductSetCatalog(bool hang) : IProductSetCatalog
    {
        public async Task<IReadOnlyDictionary<string, ProductSetDefinition>> GetAsync(string storeCode, CancellationToken cancellationToken)
        {
            if (hang)
            {
                await Task.Delay(Timeout.Infinite, cancellationToken);
            }

            throw new InvalidOperationException("db down");
        }

        public Task<IReadOnlyDictionary<string, ProductSetDefinition>> ReloadAsync(string storeCode, CancellationToken cancellationToken) =>
            GetAsync(storeCode, cancellationToken);
    }
}

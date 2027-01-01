using BlazorApp.Shared.Models.POSM;
using Hbpos.Api.Services;
using Hbpos.Contracts.Orders;
using static Hbpos.Api.Tests.OrderSetSaleTestDatabase;

namespace Hbpos.Api.Tests;

/// <summary>历史小票回填套装子项：分批、可重跑、不带 --apply 不写库。</summary>
public sealed class OrderSetSaleBackfillTests : IDisposable
{
    private static readonly OrderSetSaleBackfillOptions December = new(
        new DateTime(2026, 12, 1), new DateTime(2026, 12, 31), StoreCode, BatchDays: 7, TimeSpan.Zero, Apply: true);

    private readonly OrderSetSaleTestDatabase database = new();
    private readonly StringWriter output = new();

    public void Dispose() => database.Dispose();

    [Fact]
    public async Task 一家店一个月的小票_回填结果和按扫的码人工对的一致()
    {
        // 人工对的办法：看扫的是哪个码。子项的码就是那个子项；主码收 30 是整套。
        var expected = new Dictionary<OrderLineSyncDto, string>();
        var scans = new[] { ("BAR-A1", 8m, "1 A-1 KI-A-1"), ("BAR-A2", 10m, "1 A-2 KI-A-2"), ("BAR-A3", 10m, "1 A-3 KI-A-3"), ("MAIN-A", 30m, "2") };
        var orders = new List<(OrderSyncRequest Order, OrderLineSyncDto Line, string Mark)>();
        for (var hour = 0; hour < 31 * 24; hour += 5)
        {
            var (code, price, mark) = scans[hour % scans.Length];
            var line = Sale("SET-A", code, price);
            var order = Order(new DateTimeOffset(2026, 12, 1, 0, 0, 0, TimeSpan.Zero).AddHours(hour), line, Sale("PLAIN", "BAR", 1m));
            await database.SaveAsync(order);
            expected[line] = mark;
            orders.Add((order, line, mark));
        }

        var returns = new Dictionary<OrderLineSyncDto, string>();
        foreach (var (order, line, mark) in orders.Where((_, index) => index % 10 == 0))
        {
            // 退货都按原小票，扫的码故意写成别的。
            var returned = Return("SET-A", "BAR-A1", line.UnitPrice, (order, line));
            await database.SaveAsync(Order(order.SoldAt.AddHours(1), returned));
            returns[returned] = mark;
        }

        var counts = await RunAsync(December);

        Assert.All(expected, item => Assert.Equal(item.Value, database.SaleMark(item.Key)));
        Assert.All(returns, item => Assert.Equal(item.Value, database.ReturnMark(item.Key)));
        Assert.Equal(expected.Count + returns.Count, counts.Written);
        Assert.Equal(expected.Values.Concat(returns.Values).Count(mark => mark == "2"), counts.WholeSets);
        Assert.Equal(0, counts.Unresolved);
        // 31 天按 7 天一批是 5 批，加一行店合计。
        Assert.Equal(6, output.ToString().Split(Environment.NewLine).Count(line => line.StartsWith("S01 ", StringComparison.Ordinal)));
    }

    [Fact]
    public async Task 先预览不写库_再执行_重跑一行都不再写()
    {
        var line = Sale("SET-A", "BAR-A2", 10m);
        await database.SaveAsync(Order(DateTimeOffset.Parse("2026-12-10T03:00:00Z"), line, Sale("SET-B", "MAIN-B", 5m)));

        var preview = await RunAsync(December with { Apply = false });
        Assert.Equal(new OrderSetSaleBackfillCounts(1, 0, 1, 0), preview);
        Assert.Equal(string.Empty, database.SaleMark(line));

        Assert.Equal(new OrderSetSaleBackfillCounts(1, 0, 1, 2), await RunAsync(December));
        Assert.Equal("1 A-2 KI-A-2", database.SaleMark(line));
        Assert.Equal(new OrderSetSaleBackfillCounts(0, 0, 0, 0), await RunAsync(December));
    }

    [Fact]
    public async Task 含首尾两天_范围外和别的店不动_不写分店就是全部()
    {
        var first = Sale("SET-A", "BAR-A2", 10m);
        var last = Sale("SET-A", "BAR-A2", 10m);
        var before = Sale("SET-A", "BAR-A2", 10m);
        var after = Sale("SET-A", "BAR-A2", 10m);
        var otherStore = Sale("SET-A", "BAR-A2", 10m);
        await database.SaveAsync(Order(DateTimeOffset.Parse("2026-12-01T00:00:00Z"), first));
        await database.SaveAsync(Order(DateTimeOffset.Parse("2026-12-31T23:59:59Z"), last));
        await database.SaveAsync(Order(DateTimeOffset.Parse("2026-11-30T23:59:59Z"), before));
        await database.SaveAsync(Order(DateTimeOffset.Parse("2027-01-01T00:00:00Z"), after));
        await database.SaveAsync(Order(DateTimeOffset.Parse("2026-12-15T00:00:00Z"), otherStore) with { StoreCode = "S02" });

        await RunAsync(December);
        Assert.NotEqual(string.Empty, database.SaleMark(first));
        Assert.NotEqual(string.Empty, database.SaleMark(last));
        Assert.All(new[] { before, after, otherStore }, line => Assert.Equal(string.Empty, database.SaleMark(line)));

        await RunAsync(December with { StoreCode = null });
        Assert.NotEqual(string.Empty, database.SaleMark(otherStore));
        Assert.All(new[] { before, after }, line => Assert.Equal(string.Empty, database.SaleMark(line)));
    }

    [Fact]
    public void 参数_读得出范围和默认值()
    {
        Assert.Equal(
            new OrderSetSaleCommand(new OrderSetSaleBackfillOptions(
                new DateTime(2026, 7, 1), new DateTime(2026, 12, 31), null, 7, TimeSpan.FromMilliseconds(200), Apply: false)),
            OrderSetSaleCommand.Parse(["--set-sales=backfill", "--from=2026-07-01", "--to=2026-12-31"]));
        Assert.Equal(
            new OrderSetSaleCommand(new OrderSetSaleBackfillOptions(
                new DateTime(2026, 7, 1), new DateTime(2026, 7, 1), "S01", 1, TimeSpan.Zero, Apply: true)),
            OrderSetSaleCommand.Parse(
                ["--set-sales=backfill", "--from=2026-07-01", "--to=2026-07-01", "--store=S01", "--batch-days=1", "--pause-ms=0", "--apply"]));
        Assert.Equal(new OrderSetSaleCommand((OrderSetSaleBackfillOptions?)null), OrderSetSaleCommand.Parse(["--set-sales=columns"]));
        Assert.False(OrderSetSaleCommand.IsRequested(["--urls=http://+:5003", "--environment=Production"]));
    }

    [Theory]
    [InlineData("--set-sales")]
    [InlineData("--set-sales=colums")]
    [InlineData("--set-sales=columns --apply")]
    [InlineData("--set-sales=backfill")]
    [InlineData("--set-sales=backfill --from=2026-07-01")]
    [InlineData("--set-sales=backfill --from=01/07/2026 --to=2026-12-31")]
    [InlineData("--set-sales=backfill --from=2026-12-31 --to=2026-07-01")]
    [InlineData("--set-sales=backfill --from=2026-07-01 --to=2026-12-31 --store=")]
    [InlineData("--set-sales=backfill --from=2026-07-01 --to=2026-12-31 --batch-days=0")]
    [InlineData("--set-sales=backfill --from=2026-07-01 --to=2026-12-31 --batch-days=366")]
    [InlineData("--set-sales=backfill --from=2026-07-01 --to=2026-12-31 --apply=false")]
    [InlineData("--set-sales=backfill --from=2026-07-01 --to=2026-12-31 --stores=S01")]
    [InlineData("--set-sales=backfill --from=2026-07-01 --from=2026-08-01 --to=2026-12-31")]
    public async Task 参数写错_报错退出_不会照跑(string commandLine)
    {
        var args = commandLine.Split(' ');

        Assert.True(OrderSetSaleCommand.IsRequested(args));
        Assert.Throws<ArgumentException>(() => OrderSetSaleCommand.Parse(args));
        Assert.Equal(2, await OrderSetSaleCommand.ExecuteAsync(args));
    }

    private Task<OrderSetSaleBackfillCounts> RunAsync(OrderSetSaleBackfillOptions options) =>
        new OrderSetSaleBackfill(database.Context, new OrderSetSaleStore(database.Context), new StubProductSetCatalog(Sets))
            .RunAsync(options, output);
}

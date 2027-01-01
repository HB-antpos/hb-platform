using BlazorApp.Api.Data;
using BlazorApp.Api.Features.StoreInventory;
using BlazorApp.Shared.Helper;
using BlazorApp.Shared.Models;
using BlazorApp.Shared.Models.POSM;
using Xunit;
using static BlazorApp.Api.Tests.StoreInventoryTestDatabase;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 套装子项销量优先用收单时记在小票行上的子项；没记过的、收银库还没加列的，照旧按扫的码认。
/// 同一组用例在 SQLite 和真实 SQL Server 上各跑一遍。
/// </summary>
public abstract class StoreInventoryRecordedSetSaleScenarios : IDisposable
{
    private protected StoreInventoryRecordedSetSaleScenarios(string? sqlServer) => _data = new StoreInventoryTestDatabase(sqlServer);

    private readonly StoreInventoryTestDatabase _data;

    public void Dispose() => _data.Dispose();

    private static DateTime Day(int month, int day) => new(month >= 7 ? 2026 : 2027, month, day);

    protected async Task 记过的以记的为准_没记过的按码认Async()
    {
        _data.AddSetSaleColumns();
        var children = AddSet();
        // 扫的是 c1，收单时记的是 02（比如新版收银端带了编号）：以记的为准。
        _data.MarkSetSale(Sell(Day(12, 10), "c1", 4m), "c1", ProductSetSaleKinds.Child, children[1]);
        // 卖的时候整套 9 元，后来涨到 10 元：按现在的价格认不出是整套卖的，记过就不受影响。
        _data.MarkSetSale(Sell(Day(12, 11), "main", 4m), "main", ProductSetSaleKinds.WholeSet);
        // 卖的时候两个子项共用一个码，后来改开了：现在看着分得出，当时到底是哪个还是不知道。
        _data.MarkSetSale(Sell(Day(12, 12), "c3", 4m), "c3", ProductSetSaleKinds.Unresolved);
        // 记的子项已经不在这个套装里：按扫的码重新认。
        _data.MarkSetSale(Sell(Day(12, 13), "c2", 4m), "c2", ProductSetSaleKinds.Child, "SET-99");
        // 没记过的（POS 接口升级之前的小票）：按扫的码认。
        Sell(Day(12, 14), "c3", 4m);

        Assert.Equal(
            [
                $"12-10 {children[1]} 1",
                $"12-11 {children[0]} 1", $"12-11 {children[1]} 1", $"12-11 {children[2]} 1",
                $"12-12 ? 1 [{string.Join(",", children)}]",
                $"12-13 {children[1]} 1",
                $"12-14 {children[2]} 1",
            ],
            await RebuildAsync());
    }

    protected async Task 退货跟着自己记的_自己没记过的跟着原小票Async()
    {
        _data.AddSetSaleColumns();
        var children = AddSet();
        var sold = Sell(Day(12, 10), "c1", 4m);
        _data.MarkSetSale(sold, "c1", ProductSetSaleKinds.Child, children[1]);
        // 退货行没记过：跟着原小票那一行，退的是 02，不是扫码看着像的 01。
        Refund(Day(12, 11), "return-1", sold);
        // 退货行自己记过：以它为准。
        Refund(Day(12, 12), "return-2", sold);
        _data.Posm.Updateable<SalesReturnRecordSetSale>()
            .SetColumns(row => row.SetSaleKind == (byte)ProductSetSaleKinds.Child)
            .SetColumns(row => row.SetCodeId == children[2])
            .Where(row => row.ReturnDetailGuid == "return-2")
            .ExecuteCommand();
        // 没有原小票、也没记过：只有退款单价可看，三个子项同价，分不出。
        Refund(Day(12, 13), "return-3", null);

        Assert.Equal(
            [
                $"12-10 {children[1]} 1",
                $"12-11 {children[1]} -1",
                $"12-12 {children[2]} -1",
                $"12-13 ? -1 [{string.Join(",", children)}]",
            ],
            await RebuildAsync());
    }

    protected async Task 旧收银又卖又退的单_同一件退货只减一次Async()
    {
        var children = AddSet();
        var sold = Sell(Day(12, 10), "c1", 4m);
        // 旧收银：退的那件在明细里是负数行，退货表里又记一行，行号和明细不一样。
        var exchange = _data.AddTicket(Day(12, 11).AddHours(10), ("SET", "c2", null, 4m, 1), ("SET", "c1", null, 4m, -1));
        Refund(exchange, "return-1", sold);
        // 明细里没有负数行的退货：还是看退货表。
        Refund(_data.AddTicket(Day(12, 12).AddHours(10), ("SET", "c2", null, 4m, 1)), "return-2", sold);

        Assert.Equal(
            [
                $"12-10 {children[0]} 1",
                $"12-11 {children[0]} -1", $"12-11 {children[1]} 1",
                $"12-12 {children[0]} -1", $"12-12 {children[1]} 1",
            ],
            await RebuildAsync());
    }

    protected async Task 收银库还没加列_照旧按码认_不报错Async()
    {
        var children = AddSet();
        var sold = Sell(Day(12, 10), "c1", 4m);
        Sell(Day(12, 11), "main", 10m);
        Refund(Day(12, 12), "return-1", sold);

        Assert.False(PosmSetSaleColumns.Exist(_data.Posm));
        Assert.Equal(
            [
                $"12-10 {children[0]} 1",
                $"12-11 {children[0]} 1", $"12-11 {children[1]} 1", $"12-11 {children[2]} 1",
                $"12-12 {children[0]} -1",
            ],
            await RebuildAsync());
    }

    private IReadOnlyList<string> AddSet()
    {
        _data.AddProduct("SET", itemNumber: "KI1", barcode: "main", productType: 1, retailPrice: 10m);
        return _data.AddSetChildren("SET", 1, "c1", "c2", "c3");
    }

    private string Sell(DateTime date, string barcode, decimal price) =>
        _data.AddTicket(date.AddHours(10), ("SET", barcode, null, price, 1));

    private void Refund(DateTime date, string returnGuid, string? soldTicket) =>
        Refund(_data.AddTicket(date.AddHours(10)), returnGuid, soldTicket);

    private void Refund(string returnTicket, string returnGuid, string? soldTicket)
    {
        var original = soldTicket == null
            ? null
            : _data.Posm.Queryable<SalesOrderDetail>().First(row => row.OrderGuid == soldTicket);
        _data.Posm.Insertable(new SalesReturnRecord
        {
            ReturnDetailGuid = returnGuid,
            ReturnOrderGuid = returnTicket,
            OriginalOrderGuid = soldTicket ?? string.Empty,
            OriginalOrderDetailGuid = original?.OrderDetailGuid ?? string.Empty,
            ProductCode = "SET",
            ReturnQuantity = 1m,
            ReturnAmount = 4m,
        }).ExecuteCommand();
    }

    /// <summary>重建 12 月的子项销量，写成「日期 子项 数量 [候选]」，没分出子项的写 ?。</summary>
    private async Task<List<string>> RebuildAsync()
    {
        await new StoreInventorySetSales(_data.Db, _data.Posm).RebuildAsync(StoreCode, Day(12, 1), Day(12, 31), CancellationToken.None);
        return _data.Db.Queryable<StoreStockSetChildDailySales>().ToList()
            .OrderBy(row => row.SalesDate).ThenBy(row => row.SetCodeId, StringComparer.Ordinal)
            .Select(row => FormattableString.Invariant(
                $"{row.SalesDate:MM-dd} {(row.SetCodeId.Length == 0 ? "?" : row.SetCodeId)} {row.Quantity:0.##}{Candidates(row)}"))
            .ToList();

        static string Candidates(StoreStockSetChildDailySales row) =>
            row.SetCodeId.Length > 0
                ? string.Empty
                : $" [{string.Join(",", SetSaleCandidates.Parse(row.CandidatesJson).SelectMany(group => group.SetCodeIds))}]";
    }
}

public sealed class StoreInventoryRecordedSetSaleTests() : StoreInventoryRecordedSetSaleScenarios(null)
{
    [Fact]
    public Task 记过的以记的为准_没记过的按码认() => 记过的以记的为准_没记过的按码认Async();

    [Fact]
    public Task 退货跟着自己记的_自己没记过的跟着原小票() => 退货跟着自己记的_自己没记过的跟着原小票Async();

    [Fact]
    public Task 旧收银又卖又退的单_同一件退货只减一次() => 旧收银又卖又退的单_同一件退货只减一次Async();

    [Fact]
    public Task 收银库还没加列_照旧按码认_不报错() => 收银库还没加列_照旧按码认_不报错Async();
}

[Trait("Category", "SQL")]
public sealed class StoreInventoryRecordedSetSaleSqlServerTests()
    : StoreInventoryRecordedSetSaleScenarios(Environment.GetEnvironmentVariable(StoreInventorySqlServerFactAttribute.ConnectionEnvironmentVariable))
{
    [StoreInventorySqlServerFact]
    public Task 记过的以记的为准_没记过的按码认() => 记过的以记的为准_没记过的按码认Async();

    [StoreInventorySqlServerFact]
    public Task 退货跟着自己记的_自己没记过的跟着原小票() => 退货跟着自己记的_自己没记过的跟着原小票Async();

    [StoreInventorySqlServerFact]
    public Task 旧收银又卖又退的单_同一件退货只减一次() => 旧收银又卖又退的单_同一件退货只减一次Async();

    [StoreInventorySqlServerFact]
    public Task 收银库还没加列_照旧按码认_不报错() => 收银库还没加列_照旧按码认_不报错Async();
}

using BlazorApp.Shared.Helper;
using BlazorApp.Shared.Models;
using Hbpos.Api.Services;
using Microsoft.Extensions.Logging.Abstractions;

namespace Hbpos.Api.Tests;

/// <summary>内存里的套装目录：从主库怎么取、什么时候重读、读不到时怎么办。</summary>
public sealed class ProductSetCatalogTests
{
    private static readonly DateTimeOffset Start = new(2027, 1, 1, 3, 0, 0, TimeSpan.Zero);

    [Fact]
    public async Task 取法_本店价优先_依次退到档案价和整套价()
    {
        await using var database = new SpecialProductsSqliteDatabase();
        var db = database.Client;
        await SpecialProductsLiveTestData.AddProductAsync(db, "SET", "MAIN", "KI-SET", 30m, 1);
        await SpecialProductsLiveTestData.AddStorePriceAsync(db, "S01", "SET", 28m, 5, special: false);
        await SpecialProductsLiveTestData.AddStorePriceAsync(db, "S01", "SET", 29m, 9, special: false);
        await SpecialProductsLiveTestData.AddStorePriceAsync(db, "S01", "SET", 1m, 20, special: false, isActive: false);
        await SpecialProductsLiveTestData.AddSetCodeAsync(db, "SET", "C1", "BAR-1", 10m, 1);
        await SpecialProductsLiveTestData.AddSetCodeAsync(db, "SET", "C2", "BAR-2", 10m, 1);
        await SpecialProductsLiveTestData.AddSetCodeAsync(db, "SET", "C3", "BAR-3", null, 1);
        await SpecialProductsLiveTestData.AddSetCodeAsync(db, "SET", "C4", "BAR-4", 10m, 1, isActive: false);
        // 本店把 C2 卖 12（最新一行）；最新的那行没价格时不算数。
        await SpecialProductsLiveTestData.AddMultiCodeAsync(db, "S01", "SET", "C2", "BAR-2", 11m, 3);
        await SpecialProductsLiveTestData.AddMultiCodeAsync(db, "S01", "SET", "C2", "BAR-2", 12m, 6);
        await SpecialProductsLiveTestData.AddMultiCodeAsync(db, "S01", "SET", "C2", "BAR-2", null, 8);
        await SpecialProductsLiveTestData.AddMultiCodeAsync(db, "S02", "SET", "C1", "BAR-1", 99m, 6);
        // C3 没录货号，档案里存的是一串系统编号：用条码顶上。
        await db.Updateable<ProductSetCode>()
            .SetColumns(row => row.SetItemNumber == "FF112233445566778899AABBCCDDEEFF")
            .Where(row => row.SetProductCode == "C3")
            .ExecuteCommandAsync();
        var catalog = database.CreateProductSetCatalog();

        var set = Assert.Single(await catalog.GetAsync("S01", CancellationToken.None)).Value;
        var otherStore = Assert.Single(await catalog.GetAsync("S02", CancellationToken.None)).Value;

        Assert.Equal(("SET", "KI-SET", "MAIN", 29m), (set.ProductCode, set.ItemNumber, set.Barcode, set.RetailPrice));
        Assert.Equal(
            [("C1-ITEM", "BAR-1", 10m), ("C2-ITEM", "BAR-2", 12m), ("BAR-3", "BAR-3", 29m)],
            set.Children.Select(child => (child.ItemNumber!, child.Barcode!, child.RetailPrice)));
        // 引用号：套装档案的子项编码，加上本店这个子项的每一行多码价。
        Assert.Equal(4, set.Children[1].ReferenceCodes!.Count);
        Assert.Equal(30m, otherStore.RetailPrice);
        Assert.Equal([99m, 10m, 30m], otherStore.Children.Select(child => child.RetailPrice));
    }

    [Fact]
    public async Task 只有一个子项_一品多码_已删除的商品_都不是套装()
    {
        await using var database = new SpecialProductsSqliteDatabase();
        var db = database.Client;
        foreach (var (product, type, deleted) in new[] { ("ONE", 1, false), ("MULTI", 2, false), ("GONE", 1, true), ("REAL", 1, false) })
        {
            await SpecialProductsLiveTestData.AddProductAsync(db, product, $"{product}-BAR", $"{product}-ITEM", 9m, 1, isDeleted: deleted);
            await db.Updateable<Product>().SetColumns(row => row.ProductType == type).Where(row => row.ProductCode == product).ExecuteCommandAsync();
            await SpecialProductsLiveTestData.AddSetCodeAsync(db, product, $"{product}-1", $"{product}-B1", 3m, 1);
            if (product != "ONE")
            {
                await SpecialProductsLiveTestData.AddSetCodeAsync(db, product, $"{product}-2", $"{product}-B2", 3m, 1);
            }
        }

        // 商品标成套装、子项却全被录成「多码」的，仍然是套装（生产上有十几个）。
        await db.Updateable<ProductSetCode>().SetColumns(row => row.SetType == 2).Where(row => row.ProductCode == "REAL").ExecuteCommandAsync();

        var sets = await database.CreateProductSetCatalog().GetAsync("S01", CancellationToken.None);

        Assert.Equal("REAL", Assert.Single(sets).Key);
    }

    [Fact]
    public async Task 同一家店并发来问_只读一次_某个人不等了不影响别人()
    {
        var gate = new TaskCompletionSource<IReadOnlyDictionary<string, ProductSetDefinition>>();
        var reads = 0;
        var catalog = new ProductSetCatalog(_ =>
        {
            Interlocked.Increment(ref reads);
            return gate.Task;
        });
        using var impatient = new CancellationTokenSource();

        var abandoned = catalog.GetAsync("S01", impatient.Token);
        var waiting = Enumerable.Range(0, 10).Select(_ => catalog.GetAsync(" s01 ", CancellationToken.None)).ToList();
        await impatient.CancelAsync();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => abandoned);
        gate.SetResult(OrderSetSaleTestDatabase.Sets);

        Assert.All(await Task.WhenAll(waiting), sets => Assert.Same(OrderSetSaleTestDatabase.Sets, sets));
        Assert.Equal(1, reads);
    }

    [Fact]
    public async Task 过了有效期_先给旧的不让人等_后台换成新的()
    {
        var clock = new ManualClock(Start);
        var fresh = new Dictionary<string, ProductSetDefinition>();
        var secondRead = new TaskCompletionSource<IReadOnlyDictionary<string, ProductSetDefinition>>();
        var reads = 0;
        var catalog = new ProductSetCatalog(
            _ => Interlocked.Increment(ref reads) == 1 ? Task.FromResult(OrderSetSaleTestDatabase.Sets) : secondRead.Task,
            timeProvider: clock);

        await catalog.GetAsync("S01", CancellationToken.None);
        clock.Now += ProductSetCatalog.Lifetime - TimeSpan.FromSeconds(1);
        await catalog.GetAsync("S01", CancellationToken.None);
        Assert.Equal(1, reads);

        clock.Now += TimeSpan.FromSeconds(1);
        // 新的还没读回来：马上拿到旧的。
        Assert.Same(OrderSetSaleTestDatabase.Sets, await catalog.GetAsync("S01", CancellationToken.None).WaitAsync(TimeSpan.FromSeconds(5)));
        secondRead.SetResult(fresh);
        Assert.Same(fresh, await catalog.ReloadAsync("S01", CancellationToken.None));
        Assert.Same(fresh, await catalog.GetAsync("S01", CancellationToken.None));
    }

    [Fact]
    public async Task 读不到_有旧的就沿用_一分钟后再试_从来没读成功过才报错()
    {
        var clock = new ManualClock(Start);
        var fail = true;
        var reads = 0;
        var catalog = new ProductSetCatalog(
            _ =>
            {
                reads++;
                return fail
                    ? Task.FromException<IReadOnlyDictionary<string, ProductSetDefinition>>(new InvalidOperationException("db down"))
                    : Task.FromResult(OrderSetSaleTestDatabase.Sets);
            },
            NullLogger<ProductSetCatalog>.Instance,
            clock);

        await Assert.ThrowsAsync<InvalidOperationException>(() => catalog.GetAsync("S01", CancellationToken.None));
        // 第一次失败不留后遗症：下一次照样去读。
        fail = false;
        Assert.Same(OrderSetSaleTestDatabase.Sets, await catalog.GetAsync("S01", CancellationToken.None));
        fail = true;
        Assert.Same(OrderSetSaleTestDatabase.Sets, await catalog.ReloadAsync("S01", CancellationToken.None));
        Assert.Equal(3, reads);

        clock.Now += ProductSetCatalog.RetryDelay - TimeSpan.FromSeconds(1);
        await catalog.GetAsync("S01", CancellationToken.None);
        Assert.Equal(3, reads);
        clock.Now += TimeSpan.FromSeconds(1);
        Assert.Same(OrderSetSaleTestDatabase.Sets, await catalog.GetAsync("S01", CancellationToken.None));
        await catalog.ReloadAsync("S01", CancellationToken.None);
        Assert.InRange(reads, 4, 5);
    }

    private sealed class ManualClock(DateTimeOffset now) : TimeProvider
    {
        public DateTimeOffset Now { get; set; } = now;

        public override DateTimeOffset GetUtcNow() => Now;
    }
}

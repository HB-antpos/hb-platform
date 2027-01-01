using System.Diagnostics;
using System.Text.Json;
using BlazorApp.Shared.Helper;
using BlazorApp.Shared.Models;
using Hbpos.Api.Services;
using Hbpos.Contracts.Catalog;
using static Hbpos.Api.Tests.OrderSetSaleTestDatabase;

namespace Hbpos.Api.Tests;

/// <summary>POS 目录给套装的售卖码标上卖的是哪个子项（方案 3.11）。</summary>
public sealed class CatalogProductSetTests
{
    private static readonly DateTimeOffset Older = new(2026, 12, 1, 0, 0, 0, TimeSpan.Zero);
    private static readonly DateTimeOffset Newer = new(2026, 12, 2, 0, 0, 0, TimeSpan.Zero);

    [Theory]
    [InlineData("BAR-A2", "A-2 KI-A-2")]   // 子项的码
    [InlineData("MAIN-A", "整套 3")]        // 主码收整套价
    [InlineData("KI-A", "整套 3")]          // 主货号也一样
    [InlineData("CLR-A", "整套 3")]         // 主商品的清货码
    [InlineData("SHARED", "")]              // 三个子项共用的条码，胜出的那行 6 元有两个子项都是这个价：不标
    [InlineData("MAIN-B", "")]              // 同价花色的主码：不标
    [InlineData("CLR-B", "")]               // 同价花色的清货码：卖的是一件，分不出哪件，也不标
    [InlineData("BAR-B2", "B-2 KI-B-2")]    // 同价花色扫子项的码
    [InlineData("MAIN-D", "D-1 KI-D-1")]    // 主码同时是子项的码：目录胜出的是子项
    [InlineData("PLAIN-BAR", "")]
    public void 每个售卖码标的是什么(string lookupCode, string expected)
    {
        var item = Assert.Single(new PriceIndexBuilder().Build("S01", CreateInput(Sets)), row => row.LookupCode == lookupCode);

        Assert.Equal(expected, Mark(item));
    }

    [Fact]
    public void 一码多品的候选也标_主码和子项撞码时两条各标各的()
    {
        var conflicts = new PriceIndexBuilder().BuildWithCodeConflicts("S01", CreateInput(Sets)).CodeConflicts;

        Assert.Equal(
            [(3m, "D-1 KI-D-1"), (12m, "整套 2")],
            conflicts.Where(row => row.LookupCode == "MAIN-D").Select(row => (row.RetailPrice, Mark(row))));
    }

    [Fact]
    public void 标记不影响取价和胜负_去掉标记就和以前一模一样()
    {
        var builder = new PriceIndexBuilder();

        var before = builder.BuildWithCodeConflicts("S01", CreateInput(null));
        var after = builder.BuildWithCodeConflicts("S01", CreateInput(Sets));

        Assert.All(before.Items, item => Assert.Equal(string.Empty, Mark(item)));
        Assert.Equal(before.Items, after.Items.Select(WithoutMark));
        Assert.Equal(before.CodeConflicts, after.CodeConflicts.Select(WithoutMark));
    }

    [Fact]
    public void 不是套装的行_行哈希和下载内容都和以前一样()
    {
        var plain = new SellableItemDto(
            "S01", "P01", null, "Plain item", "ABC123", null, "ABC123", 1.5m, PriceSourceKind.ProductBase, "product", 1m, Older);
        var item = CatalogSellableIndex.ToLookupItem(plain);

        // 按升级前的字段顺序另外算出来的：变了的话，每台收银机都会以为全部商品改过，整份重下。
        Assert.Equal("565B54E8260E1130A6407AA27800931B0A1614570D20B1DB2633DD4484C7EC3D", item.RowVersion);
        Assert.DoesNotContain("\"set", JsonSerializer.Serialize(item, JsonSerializerOptions.Web), StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("\"set", JsonSerializer.Serialize(plain, JsonSerializerOptions.Web), StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public void 套装的行_标记变了行哈希就变_收银端才知道要更新()
    {
        var plain = new SellableItemDto(
            "S01", "P01", null, "Set", "ABC123", null, "ABC123", 1.5m, PriceSourceKind.ProductSetCode, "set", 1m, Older);
        var variants = new[]
        {
            plain,
            plain with { SetCodeId = "A-1", SetItemNumber = "KI-1" },
            plain with { SetCodeId = "A-1", SetItemNumber = "KI-2" },
            plain with { SetCodeId = "A-2", SetItemNumber = "KI-1" },
            plain with { SetCodeId = "A-1" },
            plain with { SetChildCount = 2 },
            plain with { SetChildCount = 3 },
        };

        Assert.Equal(variants.Length, variants.Select(item => CatalogSellableIndex.ToLookupItem(item).RowVersion).Distinct().Count());
        var json = JsonSerializer.Serialize(CatalogSellableIndex.ToLookupItem(variants[1]), JsonSerializerOptions.Web);
        Assert.Contains("\"setCodeId\":\"A-1\",\"setItemNumber\":\"KI-1\"", json);
        Assert.DoesNotContain("setChildCount", json);
    }

    [Fact]
    public async Task 整店目录_扫码直查_特殊商品_码冲突_四处标的一样()
    {
        await using var database = await SeedAsync();
        var service = database.CreateService(productSetCatalog: database.CreateProductSetCatalog());

        var artifact = await service.BuildCatalogArtifactAsync("S01", CancellationToken.None);
        var full = artifact!.CatalogIndex.Items.ToDictionary(item => item.LookupCodeNormalized);
        Assert.Equal("整套 2", Mark(full["SET-BAR"]));
        Assert.Equal("整套 2", Mark(full["SET-ITEM"]));
        Assert.Equal("C2-ITEM", full["CHILD-2"].SetItemNumber);
        Assert.Equal(string.Empty, Mark(full["PLAIN-BAR"]));
        Assert.All(full, row => Assert.Equal(row.Value.RowVersion, CatalogSellableIndex.ToLookupItem(ToSellable(row.Value)).RowVersion));

        foreach (var (code, item) in full)
        {
            var direct = await service.LookupSellableItemAsync("S01", code, null, CancellationToken.None);
            // CatalogLookupItemDto 是 record：价格、标记、行哈希逐项比。
            Assert.Equal(item, direct!.Item);
        }

        var special = await CatalogSpecialProductsLiveAssertions.AssertLivePagesMatchArtifactAsync(service, "S01", 500);
        Assert.Equal("整套 2", Mark(Assert.Single(Assert.Single(special).Items)));
        var conflicts = await service.GetCodeConflictsAsync("S01", CancellationToken.None);
        Assert.Equal(["C1-ITEM", null], conflicts!.Items.Select(item => item.SetItemNumber));
    }

    [Fact]
    public async Task 直查时顺便补建分店价_结果照样带标记()
    {
        await using var database = await SeedAsync(withStorePrice: false);
        var service = database.CreateService(productSetCatalog: database.CreateProductSetCatalog());

        var response = await service.LookupSellableItemAsync("S01", "SET-BAR", null, CancellationToken.None);

        Assert.Equal(PriceSourceKind.StoreRetailPrice, response!.Item!.PriceSource);
        Assert.Equal("整套 2", Mark(response.Item));
    }

    [Fact]
    public async Task 套装档案读不出来_查价和特殊商品照常_整店目录等下次再建()
    {
        await using var database = await SeedAsync();
        var broken = true;
        var catalog = new ProductSetCatalog(_ => broken
            ? Task.FromException<IReadOnlyDictionary<string, ProductSetDefinition>>(new InvalidOperationException("db down"))
            : Task.FromResult<IReadOnlyDictionary<string, ProductSetDefinition>>(new Dictionary<string, ProductSetDefinition>()));
        var service = database.CreateService(productSetCatalog: catalog);

        var direct = await service.LookupSellableItemAsync("S01", "CHILD-2", null, CancellationToken.None);
        var special = await service.GetSpecialProductsPageAsync("S01", null, 500, CancellationToken.None);

        Assert.Equal(4m, direct!.Item!.RetailPrice);
        Assert.Equal(string.Empty, Mark(direct.Item));
        Assert.Equal("SET", Assert.Single(special!.Items).ProductCode);
        // 这一次带标记、下一次不带的话，收银机会以为上万行变了：宁可这次不建，收银机接着用手上那份。
        await Assert.ThrowsAsync<InvalidOperationException>(() => service.BuildCatalogArtifactAsync("S01", CancellationToken.None));
        broken = false;
        Assert.NotNull(await service.BuildCatalogArtifactAsync("S01", CancellationToken.None));
    }

    [Fact]
    public async Task 套装档案读得太慢_查价和特殊商品不等它_读完之后再查就带标记()
    {
        await using var database = await SeedAsync();
        var gate = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var reads = 0;
        var catalog = new ProductSetCatalog(async storeCode =>
        {
            reads++;
            await gate.Task;
            return await database.CreateProductSetCatalog().GetAsync(storeCode, CancellationToken.None);
        });
        var service = database.CreateService(productSetCatalog: catalog);
        var stopwatch = Stopwatch.StartNew();

        var direct = await service.LookupSellableItemAsync("S01", "CHILD-2", null, CancellationToken.None).WaitAsync(TimeSpan.FromSeconds(10));
        var special = await service.GetSpecialProductsPageAsync("S01", null, 500, CancellationToken.None).WaitAsync(TimeSpan.FromSeconds(10));

        Assert.Equal((4m, string.Empty), (direct!.Item!.RetailPrice, Mark(direct.Item)));
        Assert.Equal("SET", Assert.Single(special!.Items).ProductCode);
        // 收银端查一次价只等 2 秒。
        Assert.True(stopwatch.Elapsed < TimeSpan.FromSeconds(3), $"两次一共用了 {stopwatch.Elapsed}");

        gate.SetResult();
        await catalog.GetAsync("S01", CancellationToken.None);
        direct = await service.LookupSellableItemAsync("S01", "CHILD-2", null, CancellationToken.None);
        Assert.NotEqual(string.Empty, Mark(direct!.Item!));
        // 没等到的那次读取没有白费，后面直接用它的结果。
        Assert.Equal(1, reads);
    }

    /// <summary>一个特殊商品是套装（两个子项 3 / 4 元），1 号子项的条码又是另一个商品的主条码。</summary>
    private static async Task<SpecialProductsSqliteDatabase> SeedAsync(bool withStorePrice = true)
    {
        var database = new SpecialProductsSqliteDatabase();
        var db = database.Client;
        await SpecialProductsLiveTestData.AddStoreAsync(db, "S01");
        await SpecialProductsLiveTestData.AddProductAsync(db, "SET", "SET-BAR", "SET-ITEM", 9m, 1);
        await SpecialProductsLiveTestData.AddProductAsync(db, "PLAIN", "PLAIN-BAR", "PLAIN-ITEM", 2m, 1);
        await SpecialProductsLiveTestData.AddProductAsync(db, "RIVAL", "CHILD-1", "RIVAL-ITEM", 5m, 1);
        foreach (var product in withStorePrice ? new[] { "SET", "PLAIN", "RIVAL" } : ["PLAIN", "RIVAL"])
        {
            await SpecialProductsLiveTestData.AddStorePriceAsync(db, "S01", product, product == "SET" ? 8m : 2m, 5, special: product == "SET");
        }

        await SpecialProductsLiveTestData.AddSetCodeAsync(db, "SET", "C1", "CHILD-1", 3m, 1);
        await SpecialProductsLiveTestData.AddSetCodeAsync(db, "SET", "C2", "CHILD-2", 3m, 1);
        await SpecialProductsLiveTestData.AddMultiCodeAsync(db, "S01", "SET", "C2", "CHILD-2", 4m, 6);
        return database;
    }

    private static PriceIndexInput CreateInput(IReadOnlyDictionary<string, ProductSetDefinition>? sets) => new(
        null,
        [
            .. Sets.Values.Select(set => new ProductPriceRecord(set.ProductCode, set.ProductCode, set.ItemNumber, set.Barcode, set.RetailPrice, Older)),
            new ProductPriceRecord("PLAIN", "Plain", "PLAIN-ITEM", "PLAIN-BAR", 1m, Older),
        ],
        [],
        [],
        [new StoreClearancePriceRecord("SET-A", "CLR-A", 5m, Older), new StoreClearancePriceRecord("SET-B", "CLR-B", 1m, Older)],
        [
            .. Sets.Values.SelectMany(set => set.Children.Select(child => new ProductSetCodeRecord(
                set.ProductCode, child.SetCodeId, child.Barcode, child.RetailPrice, child.SetCodeId == "C-2" ? Newer : Older, child.SetCodeId))),
        ],
        sets);

    private static string Mark(SellableItemDto item) => Mark(item.SetCodeId, item.SetItemNumber, item.SetChildCount);

    private static string Mark(CatalogLookupItemDto item) => Mark(item.SetCodeId, item.SetItemNumber, item.SetChildCount);

    private static string Mark(string? setCodeId, string? itemNumber, int? childCount)
    {
        // 子项和整套不会同时有。
        Assert.False(setCodeId is not null && childCount is not null);
        return childCount is null ? $"{setCodeId} {itemNumber}".Trim() : $"整套 {childCount}";
    }

    private static SellableItemDto WithoutMark(SellableItemDto item) =>
        item with { SetCodeId = null, SetItemNumber = null, SetChildCount = null };

    private static SellableItemDto ToSellable(CatalogLookupItemDto item) =>
        new(
            item.StoreCode, item.ProductCode, item.ReferenceCode, item.DisplayName, item.LookupCode, item.ItemNumber, item.Barcode,
            item.RetailPrice, item.PriceSource, item.PriceSourceLabel, item.QuantityFactor, item.UpdatedAt, item.ProductImage,
            item.DiscountRate, item.IsSpecialProduct)
        {
            SetCodeId = item.SetCodeId,
            SetItemNumber = item.SetItemNumber,
            SetChildCount = item.SetChildCount,
        };
}

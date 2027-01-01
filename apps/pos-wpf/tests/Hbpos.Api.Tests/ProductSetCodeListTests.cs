using System.Text.Json;
using BlazorApp.Shared.Helper;
using Hbpos.Api.Services;
using Hbpos.Contracts.Catalog;
using static Hbpos.Api.Tests.OrderSetSaleTestDatabase;

namespace Hbpos.Api.Tests;

/// <summary>给收银端的套装码清单：哪个码卖的是套装里的哪个子项（方案 3.11）。</summary>
public sealed class ProductSetCodeListTests
{
    private static readonly DateTimeOffset Older = new(2026, 12, 1, 0, 0, 0, TimeSpan.Zero);
    private static readonly DateTimeOffset Newer = new(2026, 12, 2, 0, 0, 0, TimeSpan.Zero);

    [Fact]
    public void 清单里列什么()
    {
        var items = ProductSetCodeList.Create("S01", Sets, null).Items;

        Assert.Equal(
            [
                "BAR-A1 SET-A = A-1 KI-A-1",
                "BAR-A2 SET-A = A-2 KI-A-2",
                "BAR-A3 SET-A = A-3 KI-A-3",
                // 同价花色：扫子项的码认得出；扫主码、主货号分不出是哪件，不列。
                "BAR-B1 SET-B = B-1 KI-B-1",
                "BAR-B2 SET-B = B-2 KI-B-2",
                "BAR-D2 SET-D = D-2 KI-D-2",
                "KI-A SET-A = 整套 3",
                "KI-C SET-C = 整套 3",
                "KI-D SET-D = 整套 2",
                "MAIN-A SET-A = 整套 3",
                "MAIN-C SET-C = 整套 3",
                // 主码同时是 D-1 的码、价格不同：引用号是 D-1 的按子项卖，别的是整套。
                "MAIN-D SET-D = 整套 2",
                "MAIN-D SET-D [D-1] = D-1 KI-D-1",
                "MAIN-D SET-D [REF-D-1] = D-1 KI-D-1",
                // 三个子项共用一个条码：4 元的只有 C-1；6 元的有两个，分不出，也要列出来挡住别的。
                "SHARED SET-C [C-1] = C-1 KI-C-1",
                "SHARED SET-C [C-2] = ",
                "SHARED SET-C [C-3] = ",
                "SHARED SET-C [REF-C-1] = C-1 KI-C-1",
                "SHARED SET-C [REF-C-2] = ",
                "SHARED SET-C [REF-C-3] = ",
            ],
            items.Select(item =>
                $"{item.LookupCode} {item.ProductCode}{(item.ReferenceCode is null ? "" : $" [{item.ReferenceCode}]")} = {Mark(item)}"));
    }

    [Fact]
    public void 按清单认出来的_和服务端收单后认的一样()
    {
        var output = new PriceIndexBuilder().BuildWithCodeConflicts("S01", CreateInput());
        var items = ProductSetCodeList.Create("S01", Sets, null).Items;

        AssertSameAsServer(items, Sets, output.Items.Concat(output.CodeConflicts).Where(row => !row.LookupCode.StartsWith("CLR-")), expectedMarked: 14);
        // 清货码不在清单里：收银端不显示，收单后服务端自己认。
        Assert.All(output.Items.Where(row => row.LookupCode.StartsWith("CLR-")), row => Assert.Equal(string.Empty, Resolve(items, row)));
    }

    [Fact]
    public async Task 真的从库里读_目录行的引用号和清单对得上()
    {
        // 整套 8 元。1 号子项的条码又是主条码，卖 3 元；3、4 号子项共用一个条码，4 号本店另外定了 5 元（目录行的引用号换成本店那一行的）。
        await using var database = new SpecialProductsSqliteDatabase();
        var db = database.Client;
        await SpecialProductsLiveTestData.AddStoreAsync(db, "S01");
        await SpecialProductsLiveTestData.AddProductAsync(db, "SET", "SET-BAR", "SET-ITEM", 9m, 1);
        await SpecialProductsLiveTestData.AddStorePriceAsync(db, "S01", "SET", 8m, 5, special: false);
        await SpecialProductsLiveTestData.AddSetCodeAsync(db, "SET", "C1", "SET-BAR", 3m, 1);
        await SpecialProductsLiveTestData.AddSetCodeAsync(db, "SET", "C2", "CHILD-2", 3m, 1);
        await SpecialProductsLiveTestData.AddSetCodeAsync(db, "SET", "C3", "SHARED", 3m, 1);
        await SpecialProductsLiveTestData.AddSetCodeAsync(db, "SET", "C4", "SHARED", 3m, 1);
        await SpecialProductsLiveTestData.AddMultiCodeAsync(db, "S01", "SET", "C4", null, 5m, 6);
        await SpecialProductsLiveTestData.AddProductAsync(db, "PLAIN", "PLAIN-BAR", "PLAIN-ITEM", 2m, 1);
        var service = database.CreateService();
        var sets = await database.CreateProductSetCatalog().GetAsync("S01", CancellationToken.None);

        var items = ProductSetCodeList.Create("S01", sets, null).Items;
        var catalog = (await service.BuildCatalogArtifactAsync("S01", CancellationToken.None))!.CatalogIndex.Items;
        var conflicts = (await service.GetCodeConflictsAsync("S01", CancellationToken.None))!.Items;

        AssertSameAsServer(items, sets, catalog.Concat(conflicts).Select(ToSellable), expectedMarked: 6);
        Assert.Equal(
            [(3m, "C1-ITEM"), (8m, "4")],
            conflicts.Where(row => row.LookupCode == "SET-BAR").Select(row => (row.RetailPrice, LastPart(row))));
        Assert.Equal("C4-ITEM", LastPart(Assert.Single(catalog, row => row.LookupCode == "SHARED")));

        string LastPart(CatalogLookupItemDto row) => Resolve(items, ToSellable(row)).Split(' ')[^1];
    }

    [Fact]
    public void 版本只看认出来的结果_没变就不重发()
    {
        var first = ProductSetCodeList.Create("S01", Sets, null);
        // 整套涨价、子项涨价，每个码卖的还是原来那样。
        var repriced = Sets.Values.ToDictionary(
            set => set.ProductCode,
            set => set.ProductCode == "SET-A"
                ? set with { RetailPrice = 33m, Children = [.. set.Children.Select(child => child with { RetailPrice = child.RetailPrice + 1m })] }
                : set);
        var renamed = Sets.Values.ToDictionary(
            set => set.ProductCode,
            set => set.ProductCode == "SET-A"
                ? set with { Children = [set.Children[0] with { ItemNumber = "KI-NEW" }, .. set.Children.Skip(1)] }
                : set);

        var same = ProductSetCodeList.Create("S01", repriced, first.Version);
        var changed = ProductSetCodeList.Create("S01", renamed, first.Version);

        Assert.True(first.Changed);
        Assert.Equal((first.Version, false, 0), (same.Version, same.Changed, same.Items.Count));
        Assert.NotEqual(first.Version, changed.Version);
        Assert.True(changed.Changed);
        Assert.Contains(changed.Items, item => item.SetItemNumber == "KI-NEW");
    }

    [Fact]
    public void 没有的项不写进JSON_收银端读得回来()
    {
        var response = ProductSetCodeList.Create("S01", Sets, null);

        var json = JsonSerializer.Serialize(response, JsonSerializerOptions.Web);
        var restored = JsonSerializer.Deserialize<CatalogSetCodesResponse>(json, JsonSerializerOptions.Web)!;

        Assert.Contains("{\"lookupCode\":\"BAR-A1\",\"productCode\":\"SET-A\",\"setCodeId\":\"A-1\",\"setItemNumber\":\"KI-A-1\"}", json);
        Assert.Contains("{\"lookupCode\":\"MAIN-A\",\"productCode\":\"SET-A\",\"setChildCount\":3}", json);
        Assert.Equal(response.Items, restored.Items);
        Assert.Equal((response.Version, true), (restored.Version, restored.Changed));
    }

    /// <summary>三种收银端都按这个办法认：先找引用号一样的那条，没有再用不带引用号的那条。</summary>
    private static string Resolve(IReadOnlyList<CatalogSetCodeDto> items, SellableItemDto row)
    {
        var found = items
            .Where(item => Same(item.LookupCode, row.LookupCode) && Same(item.ProductCode, row.ProductCode))
            .ToList();
        var match = found.SingleOrDefault(item => item.ReferenceCode is not null && Same(item.ReferenceCode, row.ReferenceCode))
            ?? found.SingleOrDefault(item => item.ReferenceCode is null);
        return match is null ? string.Empty : Mark(match);
    }

    private static void AssertSameAsServer(
        IReadOnlyList<CatalogSetCodeDto> items,
        IReadOnlyDictionary<string, ProductSetDefinition> sets,
        IEnumerable<SellableItemDto> rows,
        int expectedMarked)
    {
        var marked = 0;
        foreach (var row in rows)
        {
            var expected = string.Empty;
            if (sets.TryGetValue(row.ProductCode, out var set))
            {
                var match = ProductSetSaleClassifier.Classify(
                    set, new ProductSetSaleLine(null, row.ReferenceCode, row.LookupCode, row.RetailPrice));
                expected = match.Kind switch
                {
                    ProductSetSaleKinds.Child => $"{match.Child!.SetCodeId} {match.Child.ItemNumber}",
                    ProductSetSaleKinds.WholeSet => $"整套 {set.Children.Count}",
                    _ => string.Empty,
                };
            }

            Assert.Equal((row.LookupCode, row.RetailPrice, expected), (row.LookupCode, row.RetailPrice, Resolve(items, row)));
            marked += expected.Length > 0 ? 1 : 0;
        }

        Assert.Equal(expectedMarked, marked);
    }

    private static string Mark(CatalogSetCodeDto item)
    {
        // 子项和整套不会同时有。
        Assert.False(item.SetCodeId is not null && item.SetChildCount is not null);
        return item.SetChildCount is { } count ? $"整套 {count}" : $"{item.SetCodeId} {item.SetItemNumber}".Trim();
    }

    private static bool Same(string? left, string? right) => string.Equals(left, right, StringComparison.OrdinalIgnoreCase);

    private static PriceIndexInput CreateInput() => new(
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
        ]);

    private static SellableItemDto ToSellable(CatalogLookupItemDto item) => new(
        item.StoreCode, item.ProductCode, item.ReferenceCode, item.DisplayName, item.LookupCode, item.ItemNumber, item.Barcode,
        item.RetailPrice, item.PriceSource, item.PriceSourceLabel, item.QuantityFactor, item.UpdatedAt, item.ProductImage,
        item.DiscountRate, item.IsSpecialProduct);
}

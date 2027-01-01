using Hbpos.Client.Wpf.Services;
using Hbpos.Contracts.Catalog;

namespace Hbpos.Client.Tests;

public sealed class ProductSetCodeDirectoryTests
{
    [Fact]
    public void Find_prefers_the_same_reference_code_then_falls_back_to_the_entry_without_one()
    {
        // 主条码 100 同时是红色的条码：带引用号 RED 的目录行卖的是红色，主条码那一行卖的是整套。
        var directory = new ProductSetCodeDirectory();
        directory.Replace(List(
            "v1",
            new CatalogSetCodeDto("100", "P-SET", SetChildCount: 3),
            new CatalogSetCodeDto("100", "P-SET", ReferenceCode: "RED", SetCodeId: "set-red", SetItemNumber: "S-RED")));

        Assert.Equal("set-red", directory.Find("1042", "100", "P-SET", "RED")?.SetCodeId);
        Assert.Equal(3, directory.Find("1042", "100", "P-SET", null)?.SetChildCount);
        // 引用号对不上任何一条（例如本店零售价那一行的编号）：按不带引用号的认。
        Assert.Equal(3, directory.Find("1042", "100", "P-SET", "STORE-PRICE-1")?.SetChildCount);
    }

    [Fact]
    public void Find_trusts_a_repriced_line_only_when_the_code_belongs_to_one_set_item()
    {
        var directory = new ProductSetCodeDirectory();
        directory.Replace(List(
            "v1",
            new CatalogSetCodeDto("100", "P-SET", SetChildCount: 3),
            new CatalogSetCodeDto("100", "P-SET", ReferenceCode: "RED", SetCodeId: "set-red", SetItemNumber: "S-RED"),
            new CatalogSetCodeDto("200", "P-SET", SetCodeId: "set-blue", SetItemNumber: "S-BLUE")));

        // 扫主条码取到的是红色的价，改成整套价就是卖整套：不能还说是红色。
        Assert.Null(directory.Find("1042", "100", "P-SET", "RED", isManualPrice: true));
        Assert.Null(directory.Find("1042", "100", "P-SET", null, isManualPrice: true));
        Assert.Equal("set-blue", directory.Find("1042", "200", "P-SET", "BLUE", isManualPrice: true)?.SetCodeId);
    }

    [Fact]
    public void Find_ignores_case_and_surrounding_spaces()
    {
        var directory = new ProductSetCodeDirectory();
        directory.Replace(List("v1", new CatalogSetCodeDto("ab-1", "p-set", SetCodeId: "set-a", SetItemNumber: "S-A")));

        Assert.Equal("S-A", directory.Find(" 1042 ", " AB-1 ", "P-SET", "  ")?.SetItemNumber);
    }

    [Fact]
    public void Find_returns_nothing_for_other_products_other_stores_missing_values_or_before_the_first_list()
    {
        var directory = new ProductSetCodeDirectory();
        Assert.Null(directory.Find("1042", "100", "P-SET", null));
        Assert.Null(directory.Find(null, null, null, null));

        directory.Replace(List("v1", new CatalogSetCodeDto("100", "P-SET", SetChildCount: 3)));

        Assert.Null(directory.Find("1042", "101", "P-SET", null));
        Assert.Null(directory.Find("1042", "100", "P-OTHER", null));
        Assert.Null(directory.Find("1013", "100", "P-SET", null));
        Assert.Null(directory.Find(null, "100", "P-SET", null));
        Assert.Null(directory.Find("1042", null, null, null));
    }

    [Fact]
    public void Replace_notifies_only_when_the_list_really_changes()
    {
        var directory = new ProductSetCodeDirectory();
        var notified = new List<string?>();
        directory.PropertyChanged += (_, args) => notified.Add(args.PropertyName);

        directory.Replace(null);
        Assert.Empty(notified);

        directory.Replace(List("v1", new CatalogSetCodeDto("100", "P-SET", SetChildCount: 3)));
        var firstRevision = directory.Revision;
        directory.Replace(List("v1", new CatalogSetCodeDto("100", "P-SET", SetChildCount: 3)));
        Assert.Equal(firstRevision, directory.Revision);

        directory.Replace(List("v2", new CatalogSetCodeDto("100", "P-SET", SetChildCount: 4)));
        Assert.NotEqual(firstRevision, directory.Revision);
        Assert.Equal(4, directory.Find("1042", "100", "P-SET", null)?.SetChildCount);

        directory.Replace(null);
        Assert.Null(directory.Find("1042", "100", "P-SET", null));
        Assert.Equal(
            [nameof(ProductSetCodeDirectory.Revision), nameof(ProductSetCodeDirectory.Revision), nameof(ProductSetCodeDirectory.Revision)],
            notified);
    }

    [Fact]
    public void Replace_switches_to_another_store_even_when_both_lists_have_the_same_version()
    {
        // 版本是内容的摘要：两家店内容一样，版本就一样。
        var directory = new ProductSetCodeDirectory();
        directory.Replace(List("v1", new CatalogSetCodeDto("100", "P-SET", SetChildCount: 3)));

        directory.Replace(List("v1", new CatalogSetCodeDto("100", "P-SET", SetChildCount: 3)) with { StoreCode = "1013" });

        Assert.Equal(3, directory.Find("1013", "100", "P-SET", null)?.SetChildCount);
        Assert.Null(directory.Find("1042", "100", "P-SET", null));
    }

    private static CatalogSetCodesResponse List(string version, params CatalogSetCodeDto[] items) =>
        new("1042", version, Changed: true, items);
}

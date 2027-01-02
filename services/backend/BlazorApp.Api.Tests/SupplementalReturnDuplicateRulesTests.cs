using BlazorApp.Api.Services;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 补充退货排重规则：退货记录所在小票的明细里，同一个商品已有负数行，就不再按退货表补减。
/// 这里只测规则本身；接到商品日统计和批量货号销量上的效果分别在各自的测试里。
/// </summary>
public sealed class SupplementalReturnDuplicateRulesTests
{
    private sealed record Detail(string? OrderGuid, string? ProductCode, decimal? Quantity);

    private static HashSet<(string OrderGuid, string ProductCode)> Keys(params Detail[] details) =>
        SupplementalReturnDuplicateRules.BuildNegativeDetailKeys(
            details,
            detail => detail.OrderGuid,
            detail => detail.ProductCode,
            detail => detail.Quantity);

    [Fact]
    public void 同一张单同一个商品的明细已有负数行_退货记录算重复()
    {
        var keys = Keys(new Detail("ORDER-1", "P1", 2m), new Detail("ORDER-1", "P2", -1m));

        Assert.True(SupplementalReturnDuplicateRules.IsRecordedAsNegativeDetail(keys, "ORDER-1", "P2"));
    }

    [Fact]
    public void 只按同单同商品判断_同单别的商品和别的单都不算重复()
    {
        var keys = Keys(new Detail("ORDER-1", "P1", 2m), new Detail("ORDER-1", "P2", -1m));

        // 同一张单上别的商品：它的退货可能只记在退货表里，仍要补减。
        Assert.False(SupplementalReturnDuplicateRules.IsRecordedAsNegativeDetail(keys, "ORDER-1", "P1"));
        Assert.False(SupplementalReturnDuplicateRules.IsRecordedAsNegativeDetail(keys, "ORDER-1", "P3"));
        // 别的小票退同一个商品：各算各的。
        Assert.False(SupplementalReturnDuplicateRules.IsRecordedAsNegativeDetail(keys, "ORDER-2", "P2"));
    }

    [Fact]
    public void 小票号和商品编码不区分大小写和首尾空格()
    {
        var keys = Keys(new Detail(" order-1 ", " p2 ", -1m));

        Assert.True(SupplementalReturnDuplicateRules.IsRecordedAsNegativeDetail(keys, "ORDER-1", "P2"));
        Assert.True(SupplementalReturnDuplicateRules.IsRecordedAsNegativeDetail(keys, "Order-1 ", " p2"));
    }

    [Fact]
    public void 数量为空或不是负数的明细不是退货行()
    {
        var keys = Keys(
            new Detail("ORDER-1", "P1", 1m),
            new Detail("ORDER-1", "P2", 0m),
            new Detail("ORDER-1", "P3", null));

        Assert.Empty(keys);
        Assert.False(SupplementalReturnDuplicateRules.IsRecordedAsNegativeDetail(keys, "ORDER-1", "P1"));
    }

    [Fact]
    public void 小票号或商品编码为空时不判为重复()
    {
        var keys = Keys(
            new Detail("ORDER-1", "", -1m),
            new Detail("ORDER-1", null, -1m),
            new Detail(" ", "P1", -1m),
            new Detail(null, "P1", -1m),
            new Detail("ORDER-1", "P9", -1m));

        // 只有小票号和商品编码都有值的负数行才进入集合。
        Assert.Equal(("ORDER-1", "P9"), Assert.Single(keys));
        Assert.False(SupplementalReturnDuplicateRules.IsRecordedAsNegativeDetail(keys, "ORDER-1", ""));
        Assert.False(SupplementalReturnDuplicateRules.IsRecordedAsNegativeDetail(keys, "ORDER-1", null));
        Assert.False(SupplementalReturnDuplicateRules.IsRecordedAsNegativeDetail(keys, null, "P1"));
        Assert.False(SupplementalReturnDuplicateRules.IsRecordedAsNegativeDetail(keys, "", "P9"));
    }

    [Fact]
    public void 不做排重时传入的空集合不会排掉任何退货记录()
    {
        Assert.Empty(SupplementalReturnDuplicateRules.None);
        Assert.False(SupplementalReturnDuplicateRules.IsRecordedAsNegativeDetail(
            SupplementalReturnDuplicateRules.None, "ORDER-1", "P1"));
    }
}

using Hbpos.Contracts.Catalog;

namespace Hbpos.Client.Wpf.Services;

/// <summary>
/// 同一个查询码下认定「是不是同一个候选」：商品编码 + 价格行编号都一致，
/// 且不是同商品的「主条码 vs 套装码」那一对。远程核价回写购物车、待选卡片都用这一个口径，
/// 认不出来就保持原价，绝不把另一个商品的价格套上去。
/// </summary>
internal static class SellableCandidateIdentity
{
    public static SellableItemDto? Find(
        IEnumerable<SellableItemDto> candidates,
        string? productCode,
        string? referenceCode,
        SellableCandidateCategory category)
    {
        return candidates.FirstOrDefault(candidate =>
            Matches(candidate.ProductCode, productCode) &&
            Matches(candidate.ReferenceCode, referenceCode) &&
            !SellableCandidateCategories.IsMainSetPair(SellableCandidateCategories.Of(candidate), category));
    }

    /// <summary>
    /// 在候选里找回 <paramref name="item"/> 的同一条（价格可以不同）。查询码也必须一致：
    /// 同一商品的主条码行与货号行共用一个价格行编号，只看商品和编号会认错行。
    /// </summary>
    public static SellableItemDto? Find(IEnumerable<SellableItemDto> candidates, SellableItemDto item)
    {
        return Find(
            candidates.Where(candidate => Matches(candidate.LookupCode, item.LookupCode)),
            item.ProductCode,
            item.ReferenceCode,
            SellableCandidateCategories.Of(item));
    }

    private static bool Matches(string? left, string? right)
    {
        return string.Equals(Normalize(left), Normalize(right), StringComparison.Ordinal);
    }

    private static string Normalize(string? value)
    {
        return (value ?? string.Empty).Trim().ToUpperInvariant();
    }
}

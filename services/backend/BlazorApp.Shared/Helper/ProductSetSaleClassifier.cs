using System;
using System.Collections.Generic;
using System.Linq;

namespace BlazorApp.Shared.Helper
{
    /// <summary>小票行上的「套装标记」，也是收银库里存的值；不是套装的行存 NULL。</summary>
    public static class ProductSetSaleKinds
    {
        /// <summary>卖的是一个子项。</summary>
        public const int Child = 1;

        /// <summary>卖的是整套，每个子项各 1 件。</summary>
        public const int WholeSet = 2;

        /// <summary>卖的是一件，但分不出是哪个子项（同价花色扫了主码、几个子项共用一个条码）。</summary>
        public const int Unresolved = 3;
    }

    /// <summary>套装的一个子项，价格已经是「这家店卖它的原价」。</summary>
    /// <param name="ReferenceCodes">小票行引用号可能指向这个子项的编号：套装档案行主键、本店多码价行主键。</param>
    public sealed record ProductSetChild(
        string SetCodeId,
        string? ItemNumber,
        string? Barcode,
        decimal RetailPrice,
        IReadOnlyCollection<string>? ReferenceCodes = null
    );

    /// <summary>一个套装（2 个及以上子项）。只有 1 个子项的、一品多码的都不是套装，不要传进来。</summary>
    /// <param name="RetailPrice">这家店的整套价。</param>
    public sealed record ProductSetDefinition(
        string ProductCode,
        string? ItemNumber,
        string? Barcode,
        decimal RetailPrice,
        IReadOnlyList<ProductSetChild> Children
    );

    /// <summary>要认子项的一行小票。</summary>
    /// <param name="SetCodeId">新版收银端上传的子项编号；旧版没有。</param>
    /// <param name="ReferenceCode">小票行的引用号。</param>
    /// <param name="LookupCode">扫的码，或手工输的货号。</param>
    /// <param name="UnitPrice">原价（没减折扣）。</param>
    public readonly record struct ProductSetSaleLine(
        string? SetCodeId,
        string? ReferenceCode,
        string? LookupCode,
        decimal UnitPrice
    );

    /// <param name="Kind">见 <see cref="ProductSetSaleKinds"/>。</param>
    /// <param name="Child">Kind 是「子项」时才有。</param>
    /// <param name="Candidates">Kind 是「没分出子项」时，可能是哪几个子项。</param>
    public sealed record ProductSetSaleMatch(
        int Kind,
        ProductSetChild? Child,
        IReadOnlyList<ProductSetChild> Candidates
    );

    /// <summary>
    /// 认出一行套装销售卖的是哪个子项（方案 docs/plans/2026-12-31-store-inventory.md 3.11）。
    /// POS 接口收单、历史回填、库存按子项汇总销量共用这一份规则，三处才不会各算各的。
    /// 纯计算，不查库、不抛业务异常；收单路径上认不出只影响标记，不影响订单落库。
    /// </summary>
    public static class ProductSetSaleClassifier
    {
        public static ProductSetSaleMatch Classify(ProductSetDefinition set, ProductSetSaleLine line)
        {
            // 1. 收银端带了子项编号的以它为准。编号不属于这个套装（档案改过）就当没带，往下按码认。
            if (HasText(line.SetCodeId))
            {
                var claimed = set.Children.FirstOrDefault(child => SameCode(child.SetCodeId, line.SetCodeId));
                if (claimed is not null)
                {
                    return ToChild(claimed);
                }
            }

            // 2. 再看引用号，对不上才看扫的码。条码后来改过的旧小票，靠引用号还认得回来。
            var matched = MatchByReference(set, line.ReferenceCode);
            if (matched.Count == 0 && HasText(line.LookupCode))
            {
                matched = set.Children
                    .Where(child => SameCode(child.Barcode, line.LookupCode) || SameCode(child.ItemNumber, line.LookupCode))
                    .ToList();
            }

            if (matched.Count > 0)
            {
                // 这个码同时也是主码、收的又是整套价：整套卖的。子项价和整套价一样时分不出，按子项记，和收银取价的先后一致。
                if (IsMainCode(set, line.LookupCode)
                    && SamePrice(set.RetailPrice, line.UnitPrice)
                    && !matched.Any(child => SamePrice(child.RetailPrice, line.UnitPrice)))
                {
                    return WholeSet;
                }
                return matched.Count == 1 ? ToChild(matched[0]) : NarrowByPrice(matched, line.UnitPrice);
            }

            // 3. 一个都对不上（扫的是主码，或手工输的主货号）：收的是单件的价就是卖一件，否则是整套。
            var samePriced = set.Children.Where(child => SamePrice(child.RetailPrice, line.UnitPrice)).ToList();
            if (samePriced.Count == 0)
            {
                // 整套价和子项价一样的（同价花色），扫主码本来就只卖一件；收银员改过价、或者卖的时候还是旧价，也还是一件。
                samePriced = set.Children.Where(child => SamePrice(child.RetailPrice, set.RetailPrice)).ToList();
            }
            return samePriced.Count switch
            {
                0 => WholeSet,
                1 => ToChild(samePriced[0]),
                _ => Unresolved(samePriced),
            };
        }

        private static readonly ProductSetSaleMatch WholeSet = new(ProductSetSaleKinds.WholeSet, null, []);

        private static ProductSetSaleMatch ToChild(ProductSetChild child) => new(ProductSetSaleKinds.Child, child, []);

        private static ProductSetSaleMatch Unresolved(IReadOnlyList<ProductSetChild> candidates) =>
            new(ProductSetSaleKinds.Unresolved, null, candidates);

        /// <summary>几个子项共用一个条码：按原价再筛一次，只剩一个就记它。</summary>
        private static ProductSetSaleMatch NarrowByPrice(List<ProductSetChild> matched, decimal unitPrice)
        {
            var samePriced = matched.Where(child => SamePrice(child.RetailPrice, unitPrice)).ToList();
            return samePriced.Count switch
            {
                0 => Unresolved(matched),
                1 => ToChild(samePriced[0]),
                _ => Unresolved(samePriced),
            };
        }

        private static List<ProductSetChild> MatchByReference(ProductSetDefinition set, string? referenceCode)
        {
            if (!HasText(referenceCode))
            {
                return [];
            }
            var child = set.Children.FirstOrDefault(item =>
                SameCode(item.SetCodeId, referenceCode)
                || item.ReferenceCodes?.Any(code => SameCode(code, referenceCode)) == true);
            if (child is null)
            {
                return [];
            }
            // POS 目录里一个码只下发一行：几个子项共用一个条码时，引用号指向的只是决胜出来的那个，不能当真。
            return HasText(child.Barcode)
                ? set.Children.Where(item => SameCode(item.Barcode, child.Barcode)).ToList()
                : [child];
        }

        private static bool IsMainCode(ProductSetDefinition set, string? code) =>
            HasText(code) && (SameCode(set.Barcode, code) || SameCode(set.ItemNumber, code));

        // 没有价格（0）的不拿来比：两边都是 0 不代表是同一件东西。
        private static bool SamePrice(decimal expected, decimal actual) => expected > 0m && expected == actual;

        private static bool SameCode(string? left, string? right) =>
            HasText(left) && HasText(right) && string.Equals(left!.Trim(), right!.Trim(), StringComparison.OrdinalIgnoreCase);

        private static bool HasText(string? value) => !string.IsNullOrWhiteSpace(value);
    }
}

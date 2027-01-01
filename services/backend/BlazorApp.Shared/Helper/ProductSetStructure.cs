using System;
using System.Collections.Generic;
using System.Linq;

namespace BlazorApp.Shared.Helper
{
    /// <summary>
    /// 一个商品是不是套装、有哪些子项（方案 docs/plans/2026-12-31-store-inventory.md 3.1）。
    /// 2 个及以上子项的套装才按子项管库存、按子项记销售；一品多码、只有 1 个子项的套装都当普通商品。
    /// 库存、POS 接口收单、历史回填共用这一份判断：各判各的话，同一张小票会在一处算子项、在另一处算整套。
    /// </summary>
    public static class ProductSetStructure
    {
        /// <summary>Product.ProductType：套装。</summary>
        public const int SetProductType = 1;

        /// <summary>Product.ProductType：一品多码。</summary>
        public const int MultiCodeProductType = 2;

        /// <summary>ProductSetCode.SetType：套装子项（2 是多码）。</summary>
        public const int ChildSetType = 1;

        /// <summary>几个子项起才按子项管。</summary>
        public const int MinChildren = 2;

        /// <summary>没录货号的子项，货号一栏存的是这么长的系统编号；真货号没有这么长的。</summary>
        public const int SystemItemNumberLength = 32;

        /// <summary>子项货号。没录的（空着，或者存的是系统编号）返回 null，给人看的地方改用条码。</summary>
        public static string? ReadableItemNumber(string? itemNumber)
        {
            var text = itemNumber?.Trim();
            return string.IsNullOrEmpty(text) || text.Length == SystemItemNumberLength ? null : text;
        }

        /// <summary>
        /// 返回套装的子项，按子项货号排好（同样的数据每次顺序一样）；不是套装返回空。
        /// 档案里两个字段都有录错的，所以一起看：
        /// 商品标成「一品多码」的，就算码上写着套装子项也不拆；
        /// 商品标成「套装」、但码全被录成多码的（每个码是不同的东西、价格各不相同），仍按套装拆。
        /// </summary>
        /// <param name="codes">这个商品现在有效的全部码（ProductSetCode，停用和已删除的不要传进来）。</param>
        public static IReadOnlyList<T> ResolveChildren<T>(
            int? productType,
            IEnumerable<T> codes,
            Func<T, int> setType,
            Func<T, string?> itemNumber,
            Func<T, string> setCodeId
        )
        {
            if (productType == MultiCodeProductType)
            {
                return Array.Empty<T>();
            }

            var all = codes as IReadOnlyCollection<T> ?? codes.ToList();
            var children = all.Where(code => setType(code) == ChildSetType).ToList();
            if (children.Count < MinChildren && productType == SetProductType)
            {
                children = all.ToList();
            }

            return children.Count < MinChildren
                ? Array.Empty<T>()
                : children
                    .OrderBy(code => itemNumber(code) ?? string.Empty, StringComparer.OrdinalIgnoreCase)
                    .ThenBy(setCodeId, StringComparer.OrdinalIgnoreCase)
                    .ToList();
        }
    }
}

using BlazorApp.Api.Interfaces.React;
using BlazorApp.Api.Services.React;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;

namespace BlazorApp.Api.Services
{
    /// <summary>
    /// 商品管理「同步到分店」的规划规则（纯函数）。
    /// 执行（写库）和预览（只读）共用这里的判断，任务形态再复用任务引擎的 <see cref="StorePriceUpdateTaskService.Evaluate"/>，
    /// 保证「预览说 6 家待换标签，提交后就是 6 家」。
    /// </summary>
    internal static class ProductStoreSyncPlanner
    {
        /// <summary>一个商品要同步出去的主档值。零售价已按任务口径取「仓库零售价优先，其次商品主档」。</summary>
        internal sealed record SourceValues(
            string ProductCode,
            string? SupplierCode,
            decimal? PurchasePrice,
            decimal? RetailPrice,
            bool IsAutoPricing,
            bool IsSpecialProduct,
            decimal? SuggestedDiscountRate
        );

        /// <summary>某店某商品这次怎么写。</summary>
        internal sealed class RowPlan
        {
            /// <summary>分店原来没有这个商品：照旧新建完整记录，不发任务。</summary>
            public bool IsNew { get; init; }

            /// <summary>分店标了特殊商品且选择跳过：整条记录不动。</summary>
            public bool SkippedSpecial { get; init; }

            public bool WritePurchase { get; init; }
            public decimal? PurchasePrice { get; init; }
            public bool WriteRetail { get; init; }
            public decimal? RetailPrice { get; init; }
            public bool WriteDiscount { get; init; }
            public decimal? DiscountRate { get; init; }
            public bool WriteAutoPricing { get; init; }
            public bool IsAutoPricing { get; init; }
            public bool WriteSpecial { get; init; }
            public bool IsSpecialProduct { get; init; }

            /// <summary>覆盖前的旧零售价 / 折扣（货架标签上的价格）。</summary>
            public decimal? OldRetailPrice { get; init; }
            public decimal? OldDiscountRate { get; init; }

            /// <summary>零售价或折扣真的被改了（直接改价时这些组合才新建「待换标签」）。</summary>
            public bool RetailOrDiscountChanged { get; init; }

            /// <summary>写入的值和原值有任何不同（预览区分「已更新」和「没变化」）。</summary>
            public bool ValueChanged { get; init; }

            public bool HasWrites => WritePurchase || WriteRetail || WriteDiscount || WriteAutoPricing || WriteSpecial;
        }

        /// <summary>价格类字段的「空值」：null 或 0 都算没填（只补空值时才会写）。</summary>
        internal static bool IsEmptyPrice(decimal? value) => !value.HasValue || value.Value == 0m;

        internal static bool AffectsPriceTasks(SyncProductsToStoresRequest request) =>
            request.SyncRetailPrice || request.SyncDiscountRate;

        internal static RowPlan Plan(
            SyncProductsToStoresRequest request,
            SourceValues source,
            StoreRetailPrice? existing
        )
        {
            if (existing == null)
            {
                // 分店没有记录：两种模式都照旧新建，只带勾选的字段（与原有行为一致），不发任务。
                return new RowPlan
                {
                    IsNew = true,
                    WritePurchase = request.SyncPurchasePrice,
                    PurchasePrice = request.SyncPurchasePrice ? source.PurchasePrice : null,
                    WriteRetail = request.SyncRetailPrice,
                    RetailPrice = request.SyncRetailPrice ? source.RetailPrice : null,
                    WriteDiscount = request.SyncDiscountRate && source.SuggestedDiscountRate.HasValue,
                    DiscountRate = request.SyncDiscountRate ? source.SuggestedDiscountRate : null,
                    WriteAutoPricing = request.SyncIsAutoPricing,
                    IsAutoPricing = request.SyncIsAutoPricing && source.IsAutoPricing,
                    WriteSpecial = request.SyncIsSpecialProduct,
                    IsSpecialProduct = request.SyncIsSpecialProduct && source.IsSpecialProduct,
                    ValueChanged = true,
                };
            }

            if (request.SkipSpecialProducts && existing.IsSpecialProduct)
            {
                return new RowPlan
                {
                    SkippedSpecial = true,
                    OldRetailPrice = existing.StoreRetailPriceValue,
                    OldDiscountRate = existing.DiscountRate,
                };
            }

            var isDirect = request.Mode != ProductStoreSyncModes.NotifyStores;
            var onlyFillEmpty = isDirect && request.OnlyFillEmpty;

            // 主档没有值时不写，避免把分店已有的价格清空。
            var writePurchase =
                request.SyncPurchasePrice
                && source.PurchasePrice.HasValue
                && !(onlyFillEmpty && !IsEmptyPrice(existing.PurchasePrice));
            // 通知分店改价：零售价 / 折扣一律不写，由店员在价格任务里确认后改。
            var writeRetail =
                isDirect
                && request.SyncRetailPrice
                && source.RetailPrice.HasValue
                && !(onlyFillEmpty && !IsEmptyPrice(existing.StoreRetailPriceValue));
            // 折扣取建议折扣；商品没设建议折扣就跳过。
            var writeDiscount =
                isDirect
                && request.SyncDiscountRate
                && source.SuggestedDiscountRate.HasValue
                && !(onlyFillEmpty && existing.DiscountRate.HasValue);
            var writeAutoPricing = request.SyncIsAutoPricing;
            var writeSpecial = request.SyncIsSpecialProduct;

            var retailChanged =
                writeRetail
                && StorePriceUpdateTaskService.Money(existing.StoreRetailPriceValue)
                    != StorePriceUpdateTaskService.Money(source.RetailPrice);
            var discountChanged =
                writeDiscount
                && StorePriceUpdateTaskService.Rate(existing.DiscountRate)
                    != StorePriceUpdateTaskService.Rate(source.SuggestedDiscountRate);
            var purchaseChanged =
                writePurchase
                && StorePriceUpdateTaskService.Money(existing.PurchasePrice)
                    != StorePriceUpdateTaskService.Money(source.PurchasePrice);
            var autoPricingChanged = writeAutoPricing && existing.IsAutoPricing != source.IsAutoPricing;
            var specialChanged = writeSpecial && existing.IsSpecialProduct != source.IsSpecialProduct;

            return new RowPlan
            {
                WritePurchase = writePurchase,
                PurchasePrice = writePurchase ? source.PurchasePrice : existing.PurchasePrice,
                WriteRetail = writeRetail,
                RetailPrice = writeRetail ? source.RetailPrice : existing.StoreRetailPriceValue,
                WriteDiscount = writeDiscount,
                DiscountRate = writeDiscount ? source.SuggestedDiscountRate : existing.DiscountRate,
                WriteAutoPricing = writeAutoPricing,
                IsAutoPricing = writeAutoPricing ? source.IsAutoPricing : existing.IsAutoPricing,
                WriteSpecial = writeSpecial,
                IsSpecialProduct = writeSpecial ? source.IsSpecialProduct : existing.IsSpecialProduct,
                OldRetailPrice = existing.StoreRetailPriceValue,
                OldDiscountRate = existing.DiscountRate,
                RetailOrDiscountChanged = retailChanged || discountChanged,
                ValueChanged = retailChanged || discountChanged || purchaseChanged || autoPricingChanged || specialChanged,
            };
        }

        /// <summary>
        /// 套装多码子项零售价是否改写：只有直接改价才写；父商品按特殊商品跳过时不写；只补空值时分店已有值不写。
        /// </summary>
        internal static bool ShouldWriteMultiCodeRetail(
            SyncProductsToStoresRequest request,
            decimal? existingMultiCodeRetail,
            decimal? sourceSetRetail,
            bool parentSkipped
        ) =>
            request.SyncRetailPrice
            && request.Mode != ProductStoreSyncModes.NotifyStores
            && !parentSkipped
            && sourceSetRetail.HasValue
            && !(request.OnlyFillEmpty && !IsEmptyPrice(existingMultiCodeRetail));

        /// <summary>
        /// 这个组合是否允许新建任务（执行时传给任务引擎的白名单，预览用同一判断）：
        /// 直接改价 → 只有零售价 / 折扣真的被改了的；通知分店改价 → 分店已有记录、没被跳过的；关掉任务开关 → 都不建。
        /// </summary>
        internal static bool CanCreatePriceTask(SyncProductsToStoresRequest request, RowPlan plan)
        {
            if (!request.CreatePriceTasks || plan.IsNew || plan.SkippedSpecial)
            {
                return false;
            }

            return request.Mode == ProductStoreSyncModes.NotifyStores || plan.RetailOrDiscountChanged;
        }

        /// <summary>
        /// 预览：按任务引擎的规则推导这个组合提交后的结果。
        /// pendingTasksAvailable=false 表示任务表不可用，只区分新建 / 更新 / 不变。
        /// </summary>
        internal static string Classify(
            SyncProductsToStoresRequest request,
            RowPlan plan,
            StorePriceTarget? target,
            StorePendingPriceTask? pending,
            bool pendingTasksAvailable
        )
        {
            if (plan.IsNew)
            {
                return ProductStoreSyncPreviewOutcomes.Created;
            }
            if (plan.SkippedSpecial)
            {
                return ProductStoreSyncPreviewOutcomes.SkippedSpecial;
            }
            if (!AffectsPriceTasks(request) || !pendingTasksAvailable || target == null)
            {
                return plan.ValueChanged
                    ? ProductStoreSyncPreviewOutcomes.Updated
                    : ProductStoreSyncPreviewOutcomes.Unchanged;
            }

            if (plan.IsSpecialProduct)
            {
                // 包括特殊商品时：价格照写，但引擎不给特殊商品建任务，已有任务会取消。
                if (pending != null)
                {
                    return ProductStoreSyncPreviewOutcomes.TaskClosed;
                }
                return StorePriceUpdateTaskService.Evaluate(
                    plan.RetailPrice, plan.DiscountRate, plan.IsAutoPricing,
                    target.RetailPrice, target.DiscountRate,
                    plan.RetailPrice, plan.DiscountRate
                ).NeedsPrice
                    ? ProductStoreSyncPreviewOutcomes.SpecialNoTask
                    : ProductStoreSyncPreviewOutcomes.Unchanged;
            }

            // 货架基准与引擎一致：已有任务用任务里的；本次覆盖了就用覆盖前的旧值；否则就是分店现值。
            decimal? shelfRetail;
            decimal? shelfDiscount;
            if (pending != null)
            {
                shelfRetail = pending.ShelfRetailPrice;
                shelfDiscount = pending.ShelfDiscountRate;
            }
            else if (plan.RetailOrDiscountChanged)
            {
                shelfRetail = plan.OldRetailPrice;
                shelfDiscount = plan.OldDiscountRate;
            }
            else
            {
                shelfRetail = plan.RetailPrice;
                shelfDiscount = plan.DiscountRate;
            }

            var evaluation = StorePriceUpdateTaskService.Evaluate(
                plan.RetailPrice, plan.DiscountRate, plan.IsAutoPricing,
                target.RetailPrice, target.DiscountRate,
                shelfRetail, shelfDiscount
            );
            var hasDifference = evaluation.NeedsPrice || evaluation.LabelStale;

            if (pending != null)
            {
                if (!hasDifference)
                {
                    return ProductStoreSyncPreviewOutcomes.TaskClosed;
                }
                return evaluation.NeedsPrice
                    ? ProductStoreSyncPreviewOutcomes.PriceUpdate
                    : ProductStoreSyncPreviewOutcomes.LabelOnly;
            }

            if (!hasDifference)
            {
                return ProductStoreSyncPreviewOutcomes.Unchanged;
            }
            if (!CanCreatePriceTask(request, plan))
            {
                return ProductStoreSyncPreviewOutcomes.NotNotified;
            }
            return evaluation.NeedsPrice
                ? ProductStoreSyncPreviewOutcomes.PriceUpdate
                : ProductStoreSyncPreviewOutcomes.LabelOnly;
        }
    }
}

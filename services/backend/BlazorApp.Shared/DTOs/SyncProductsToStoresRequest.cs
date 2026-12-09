using System.ComponentModel.DataAnnotations;

namespace BlazorApp.Shared.DTOs
{
    /// <summary>
    /// 商品管理「同步到分店」的两种模式。
    /// </summary>
    public static class ProductStoreSyncModes
    {
        /// <summary>直接改价：分店价立即改成主档价，价格变了的分店收到「待换标签」。</summary>
        public const string DirectUpdate = "DirectUpdate";

        /// <summary>通知分店改价：分店零售价 / 折扣不写，价格不同的分店收到「需改价」，店员确认后改价换签。</summary>
        public const string NotifyStores = "NotifyStores";

        public static string Normalize(string? mode) =>
            string.Equals(mode?.Trim(), NotifyStores, StringComparison.OrdinalIgnoreCase)
                ? NotifyStores
                : DirectUpdate;
    }

    public class SyncProductsToStoresRequest
    {
        [Required(ErrorMessage = "商品编码列表不能为空")]
        public List<string> ProductCodes { get; set; } = new();

        [Required(ErrorMessage = "目标分店编码列表不能为空")]
        public List<string> StoreCodes { get; set; } = new();

        /// <summary>
        /// 前端兼容字段选择列表；当传入该列表时，只同步这里勾选的字段。
        /// </summary>
        public List<string> Fields { get; set; } = new();

        public bool SyncPurchasePrice { get; set; } = true;

        public bool SyncRetailPrice { get; set; } = true;

        public bool SyncIsAutoPricing { get; set; } = true;

        public bool SyncIsSpecialProduct { get; set; } = true;

        /// <summary>
        /// 同步折扣：取主档「建议折扣」（ProductSuggestedDiscount），商品没设建议折扣就跳过、不清空分店折扣。
        /// 默认 false：旧调用方不传时保持原来「不同步折扣」的行为。
        /// </summary>
        public bool SyncDiscountRate { get; set; }

        /// <summary>同步模式，见 <see cref="ProductStoreSyncModes"/>；不传 / 未知值按直接改价处理（兼容旧调用）。</summary>
        public string Mode { get; set; } = ProductStoreSyncModes.DirectUpdate;

        /// <summary>只补空值：仅直接改价模式有效，分店已有值的字段不改。</summary>
        public bool OnlyFillEmpty { get; set; }

        /// <summary>跳过分店标记为「特殊商品」的记录（分店自己定的价），整条记录都不动。默认跳过，弹窗可勾选「包括特殊商品」。</summary>
        public bool SkipSpecialProducts { get; set; } = true;

        /// <summary>是否为价格变化的分店创建「待换标签 / 需改价」任务。关掉后只刷新已有任务、不新建。</summary>
        public bool CreatePriceTasks { get; set; } = true;

        /// <summary>
        /// 操作人（写入分店价格的 UpdatedBy 和价格任务的发起人）。
        /// 由控制器按当前登录账号覆盖写入，客户端传什么都不作数。
        /// </summary>
        public string? RequestedBy { get; set; }

        /// <summary>
        /// 价格任务的来源引用（写入任务的 InitiatorReference，便于从任务追溯到这次同步）。
        /// 由后台 job 填写为 job id；控制器会清掉客户端传入的值。
        /// </summary>
        public string? PriceTaskReference { get; set; }

        /// <summary>
        /// 兼容前端只传 fields 的场景，避免 bool 默认值把未勾选字段一并同步。
        /// </summary>
        public SyncProductsToStoresRequest NormalizeFieldSelection()
        {
            Mode = ProductStoreSyncModes.Normalize(Mode);
            // 「只补空值」是直接改价的子选项；通知模式下进货价 / 自动定价照常覆盖写入，零售价 / 折扣不写。
            if (Mode == ProductStoreSyncModes.NotifyStores)
            {
                OnlyFillEmpty = false;
            }

            if (Fields == null || Fields.Count == 0)
            {
                return this;
            }

            var selectedFields = Fields
                .Where(field => !string.IsNullOrWhiteSpace(field))
                .Select(field => field.Trim())
                .ToHashSet(StringComparer.OrdinalIgnoreCase);

            SyncPurchasePrice = selectedFields.Contains("purchasePrice");
            SyncRetailPrice = selectedFields.Contains("retailPrice");
            SyncIsAutoPricing = selectedFields.Contains("isAutoPricing");
            SyncIsSpecialProduct = selectedFields.Contains("isSpecialProduct");
            SyncDiscountRate = selectedFields.Contains("discountRate");
            return this;
        }
    }
}

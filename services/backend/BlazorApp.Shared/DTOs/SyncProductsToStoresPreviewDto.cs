namespace BlazorApp.Shared.DTOs
{
    /// <summary>同步预览里每个「分店 × 商品」组合的结果。</summary>
    public static class ProductStoreSyncPreviewOutcomes
    {
        /// <summary>待换标签（新增或已有任务转为待换标签）。</summary>
        public const string LabelOnly = "LabelOnly";

        /// <summary>需改价（新增或已有任务仍需改价）。</summary>
        public const string PriceUpdate = "PriceUpdate";

        /// <summary>零售价 / 折扣没有差异，不发任务。</summary>
        public const string Unchanged = "Unchanged";

        /// <summary>只同步了进货价 / 自动定价等不影响标签的字段，值有变化。</summary>
        public const string Updated = "Updated";

        /// <summary>分店没有这个商品：新建记录，不发任务。</summary>
        public const string Created = "Created";

        /// <summary>分店标了特殊商品，按选项整条跳过。</summary>
        public const string SkippedSpecial = "SkippedSpecial";

        /// <summary>包括特殊商品时：价格照写，但特殊商品不发任务。</summary>
        public const string SpecialNoTask = "SpecialNoTask";

        /// <summary>和总部价仍有差异，但按本次选项不新建任务（关了任务开关 / 只补空值没改到）。</summary>
        public const string NotNotified = "NotNotified";

        /// <summary>已有未完成任务会因价格一致而自动结束。</summary>
        public const string TaskClosed = "TaskClosed";
    }

    public sealed class SyncProductsToStoresPreviewDto
    {
        public string Mode { get; set; } = ProductStoreSyncModes.DirectUpdate;

        public int TotalProducts { get; set; }

        public int TotalStores { get; set; }

        /// <summary>分店 × 商品组合总数（行数）。</summary>
        public int TotalRows { get; set; }

        public int LabelOnlyCount { get; set; }

        public int PriceUpdateCount { get; set; }

        public int UnchangedCount { get; set; }

        public int UpdatedCount { get; set; }

        public int CreatedCount { get; set; }

        public int SkippedSpecialCount { get; set; }

        public int SpecialNoTaskCount { get; set; }

        public int NotNotifiedCount { get; set; }

        public int TaskClosedCount { get; set; }

        /// <summary>直接改价时收银价会立即变化的分店数（提示条用）。</summary>
        public int RetailChangedStoreCount { get; set; }

        /// <summary>任务表是否可用；不可用时预览只区分新建 / 更新 / 不变。</summary>
        public bool PriceTasksAvailable { get; set; }

        /// <summary>行数超过上限时只返回前 N 行（变化的排在前面），计数仍按全部计算。</summary>
        public bool RowsTruncated { get; set; }

        public List<SyncProductsToStoresPreviewRowDto> Rows { get; set; } = new();

        /// <summary>选中商品的主档值（弹窗「同步内容」右侧显示）。</summary>
        public List<SyncProductsToStoresPreviewProductDto> Products { get; set; } = new();

        /// <summary>全部启用分店里，各店已有记录的选中商品数（不在字典里 = 0），用于「只选已有该商品的分店」和「无记录」标记。</summary>
        public Dictionary<string, int> StoreRecordCounts { get; set; } = new(StringComparer.OrdinalIgnoreCase);
    }

    public sealed class SyncProductsToStoresPreviewRowDto
    {
        public string StoreCode { get; set; } = string.Empty;

        public string? StoreName { get; set; }

        public string ProductCode { get; set; } = string.Empty;

        public string? ItemNumber { get; set; }

        public string? ProductName { get; set; }

        public bool HasRecord { get; set; }

        public decimal? RetailPriceBefore { get; set; }

        public decimal? RetailPriceAfter { get; set; }

        public decimal? PurchasePriceBefore { get; set; }

        public decimal? PurchasePriceAfter { get; set; }

        public decimal? DiscountRateBefore { get; set; }

        public decimal? DiscountRateAfter { get; set; }

        public bool? IsAutoPricingBefore { get; set; }

        public bool? IsAutoPricingAfter { get; set; }

        /// <summary>见 <see cref="ProductStoreSyncPreviewOutcomes"/>。</summary>
        public string Outcome { get; set; } = ProductStoreSyncPreviewOutcomes.Unchanged;

        /// <summary>已有未完成任务的形态（PriceUpdate / LabelOnly），用于提示「原需改价转为待换标签」。</summary>
        public string? ExistingTaskKind { get; set; }
    }

    public sealed class SyncProductsToStoresPreviewProductDto
    {
        public string ProductCode { get; set; } = string.Empty;

        public string? ItemNumber { get; set; }

        public string? ProductName { get; set; }

        public decimal? PurchasePrice { get; set; }

        /// <summary>要同步的零售价：仓库零售价优先，其次商品主档（与价格任务同一口径）。</summary>
        public decimal? RetailPrice { get; set; }

        /// <summary>商品管理里的零售价；与 RetailPrice 不同时前端提示「按仓库零售价同步」。</summary>
        public decimal? ProductRetailPrice { get; set; }

        public bool IsAutoPricing { get; set; }

        /// <summary>建议折扣；null = 未设置，同步折扣时跳过。</summary>
        public decimal? SuggestedDiscountRate { get; set; }
    }
}

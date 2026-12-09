namespace BlazorApp.Shared.DTOs
{
    public class SyncProductsToStoresResult
    {
        public int TotalProducts { get; set; }

        public int TotalStores { get; set; }

        public int StoreMultiCodeProductCreatedCount { get; set; }

        public int StoreMultiCodeProductUpdatedCount { get; set; }

        public int StoreRetailPriceCreatedCount { get; set; }

        public int StoreRetailPriceUpdatedCount { get; set; }

        public int CreatedCount { get; set; }

        public int UpdatedCount { get; set; }

        public int FailedCount { get; set; }

        public List<string> Errors { get; set; } = new();

        /// <summary>本次同步模式（DirectUpdate / NotifyStores）。</summary>
        public string Mode { get; set; } = ProductStoreSyncModes.DirectUpdate;

        /// <summary>分店标了「特殊商品」而按规则整条跳过的分店商品记录数。</summary>
        public int SkippedSpecialCount { get; set; }

        /// <summary>同步失败的分店（整店回滚），前端「只重试失败的分店」用。</summary>
        public List<string> FailedStoreCodes { get; set; } = new();

        /// <summary>价格任务统计；没同步零售价 / 折扣、任务服务不可用或评估失败时为 null。</summary>
        public SyncProductsToStoresPriceTaskSummary? PriceTasks { get; set; }

        /// <summary>价格已改但生成价格任务失败时的说明（价格不回滚；定时对账只刷新已有任务、不会补建）。</summary>
        public string? PriceTaskError { get; set; }
    }

    /// <summary>
    /// 同步后价格任务（待换标签 / 需改价）的生成情况。只统计本次选中且同步成功的分店。
    /// </summary>
    public sealed class SyncProductsToStoresPriceTaskSummary
    {
        /// <summary>新增「待换标签」（价格已改，更换标签）。</summary>
        public int LabelOnlyCreated { get; set; }

        /// <summary>新增「需改价」。</summary>
        public int PriceUpdateCreated { get; set; }

        /// <summary>已有未完成任务被刷新（仍未完成）。</summary>
        public int Refreshed { get; set; }

        /// <summary>其中原「需改价」转为「待换标签」的数量（已计入 Refreshed）。</summary>
        public int ConvertedToLabelOnly { get; set; }

        /// <summary>已有未完成任务因价格已一致等原因自动结束（完成或取消）。</summary>
        public int Closed { get; set; }

        /// <summary>评估过、价格没有差异，所以没发任务的分店商品数。</summary>
        public int Unchanged { get; set; }

        /// <summary>有差异但按本次选项不新建任务（关闭了任务开关、只补空值没改到）的分店商品数。</summary>
        public int NotNotified { get; set; }

        /// <summary>有「待换标签」的分店（新增或刷新后仍待换）。</summary>
        public List<string> LabelOnlyStoreCodes { get; set; } = new();

        /// <summary>有「需改价」的分店。</summary>
        public List<string> PriceUpdateStoreCodes { get; set; } = new();
    }
}

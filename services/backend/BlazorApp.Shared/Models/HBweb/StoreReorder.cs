using SqlSugar;

namespace BlazorApp.Shared.Models;

/// <summary>
/// 分店库存第 3 批：供应商订货推荐（迁移 20270102.002-store-reorder，方案 docs/plans/2026-12-31-store-inventory.md 3.9）。
/// 一行 = 一家店的一个要留意的商品：该订了、可以等、已订够了、无库存数据。库存够卖的商品没有行。
/// 这张表是算出来的结果，每天开门前整店换一遍（只留最新一版），事实在库存、销量和单据里。
/// 数量一律按订货单位：套装是「套」（各子项合计 ÷ 子项个数），其余是件。
/// 表由版本号迁移创建，实体不进 SqlSugarContext 的自动建表清单。
/// </summary>
[SugarTable("StoreReorderSuggestion")]
public sealed class StoreReorderSuggestion
{
    [SugarColumn(IsPrimaryKey = true, IsNullable = false, Length = 50)]
    public string StoreCode { get; set; } = string.Empty;

    [SugarColumn(IsPrimaryKey = true, IsNullable = false, Length = 50)]
    public string ProductCode { get; set; } = string.Empty;

    /// <summary>本地供应商编码（Product.LocalSupplierCode）；仓库商品是 200。</summary>
    [SugarColumn(IsNullable = false, Length = 50)]
    public string SupplierCode { get; set; } = string.Empty;

    /// <summary>哪一天算的（分店当地日期）。</summary>
    [SugarColumn(IsNullable = false, ColumnDataType = "date")]
    public DateTime RunDate { get; set; }

    /// <summary>见 <see cref="StoreReorderStatuses"/>。</summary>
    [SugarColumn(IsNullable = false)]
    public int Status { get; set; }

    /// <summary>当前库存；无库存数据时为空。</summary>
    [SugarColumn(IsNullable = true, ColumnDataType = "decimal(18,2)")]
    public decimal? StockQuantity { get; set; }

    /// <summary>库存来源，见 <see cref="StoreStockSources"/>；0 = 无库存数据。</summary>
    [SugarColumn(IsNullable = false)]
    public int StockSource { get; set; }

    /// <summary>预测的可信度，见 <see cref="StoreStockConfidences"/>。</summary>
    [SugarColumn(IsNullable = true)]
    public int? StockConfidence { get; set; }

    /// <summary>上次盘点时刻（分店当地时间）。</summary>
    [SugarColumn(IsNullable = true, ColumnDataType = "datetime2")]
    public DateTime? LastCountedAt { get; set; }

    /// <summary>套装的子项个数；不是套装为 0。</summary>
    [SugarColumn(IsNullable = false)]
    public int ChildCount { get; set; }

    /// <summary>套装里已经没货的子项个数：整套合计还够，但这几个花色要留意。</summary>
    [SugarColumn(IsNullable = false)]
    public int OutOfStockChildCount { get; set; }

    /// <summary>截至昨天的 28 个整天的销量。</summary>
    [SugarColumn(IsNullable = false, ColumnDataType = "decimal(18,2)")]
    public decimal Sales28Days { get; set; }

    /// <summary>去年同期往后 28 天的销量；没有去年的数时为空（不是 0）。</summary>
    [SugarColumn(IsNullable = true, ColumnDataType = "decimal(18,2)")]
    public decimal? LastYearSales28Days { get; set; }

    [SugarColumn(IsNullable = false, ColumnDataType = "decimal(18,4)")]
    public decimal RecentDailySales { get; set; }

    [SugarColumn(IsNullable = true, ColumnDataType = "decimal(18,4)")]
    public decimal? LastYearDailySales { get; set; }

    /// <summary>今年同比：这家店这个供应商近 28 天销量 ÷ 去年同期 28 天销量，限制在 0.5–2。</summary>
    [SugarColumn(IsNullable = true, ColumnDataType = "decimal(18,4)")]
    public decimal? YearOverYearRatio { get; set; }

    /// <summary>预计日均销量。</summary>
    [SugarColumn(IsNullable = false, ColumnDataType = "decimal(18,4)")]
    public decimal ForecastDailySales { get; set; }

    /// <summary>覆盖天数 = 订货周期 + 到货天数 + 安全天数。</summary>
    [SugarColumn(IsNullable = false)]
    public int CoverDays { get; set; }

    /// <summary>到货天数 + 安全天数：库存撑不到这么多天就是「该订了」。</summary>
    [SugarColumn(IsNullable = false)]
    public int LeadSafetyDays { get; set; }

    /// <summary>还能卖几天；预计日均为 0 或无库存数据时为空。</summary>
    [SugarColumn(IsNullable = true, ColumnDataType = "decimal(18,2)")]
    public decimal? DaysOfCover { get; set; }

    /// <summary>已订未到：已提交没到的仓库订单、录了单没入库的进货单、「已下单」记录。</summary>
    [SugarColumn(IsNullable = false, ColumnDataType = "decimal(18,2)")]
    public decimal OnOrderQuantity { get; set; }

    /// <summary>最近一次下单的日期。</summary>
    [SugarColumn(IsNullable = true, ColumnDataType = "date")]
    public DateTime? OnOrderDate { get; set; }

    /// <summary>目标库存 = 预计日均 × 覆盖天数。</summary>
    [SugarColumn(IsNullable = false, ColumnDataType = "decimal(18,2)")]
    public decimal TargetQuantity { get; set; }

    /// <summary>算的时候用的最小订货量。</summary>
    [SugarColumn(IsNullable = false)]
    public int MinOrderQuantity { get; set; }

    /// <summary>建议订货量，已按最小订货量向上取整；不用订或无库存数据时为 0。</summary>
    [SugarColumn(IsNullable = false)]
    public int SuggestedQuantity { get; set; }

    /// <summary>算的时候这家店的进货价，只用来估金额；在班店员看不到。</summary>
    [SugarColumn(IsNullable = true, ColumnDataType = "decimal(18,4)")]
    public decimal? PurchasePrice { get; set; }

    [SugarColumn(IsNullable = true, ColumnDataType = "decimal(18,2)")]
    public decimal? RetailPrice { get; set; }

    [SugarColumn(IsNullable = false, ColumnDataType = "datetime2")]
    public DateTime CreatedAtUtc { get; set; }
}

/// <summary>
/// 一家店一天的重算结果。只在算完（或失败）时写，不记「进行中」：换容器打断了就等于没算过，下一轮重来，不会留半截状态。
/// StoreCode 为空串的那一行 = 全公司的最小订货量那天算过了。
/// </summary>
[SugarTable("StoreReorderRun")]
public sealed class StoreReorderRun
{
    [SugarColumn(IsPrimaryKey = true, IsNullable = false, Length = 50)]
    public string StoreCode { get; set; } = string.Empty;

    [SugarColumn(IsPrimaryKey = true, IsNullable = false, ColumnDataType = "date")]
    public DateTime RunDate { get; set; }

    /// <summary>见 <see cref="StoreReorderRunStatuses"/>。</summary>
    [SugarColumn(IsNullable = false)]
    public int Status { get; set; }

    /// <summary>见 <see cref="StoreReorderRunTriggers"/>。</summary>
    [SugarColumn(IsNullable = false)]
    public int Trigger { get; set; }

    /// <summary>这一天试了几次；连着失败到上限就不再试，等第二天。</summary>
    [SugarColumn(IsNullable = false)]
    public int AttemptCount { get; set; }

    [SugarColumn(IsNullable = false, ColumnDataType = "datetime2")]
    public DateTime StartedAtUtc { get; set; }

    [SugarColumn(IsNullable = false, ColumnDataType = "datetime2")]
    public DateTime CompletedAtUtc { get; set; }

    [SugarColumn(IsNullable = false)]
    public int DurationMs { get; set; }

    [SugarColumn(IsNullable = false)]
    public int SuggestionCount { get; set; }

    [SugarColumn(IsNullable = false)]
    public int OpportunityCount { get; set; }

    [SugarColumn(IsNullable = true, Length = 1000)]
    public string? ErrorMessage { get; set; }

    /// <summary>手工刷新是谁点的；定时跑的为空。</summary>
    [SugarColumn(IsNullable = true, Length = 100)]
    public string? TriggeredByName { get; set; }
}

/// <summary>
/// 澳洲供应商在系统里没有订货单，分店在推荐表里点「已下单」时存一份，用来算已订未到。
/// 对应的进货单入库后自动冲掉，30 天没到货自动失效。
/// </summary>
[SugarTable("StoreReorderPlacedOrder")]
public sealed class StoreReorderPlacedOrder
{
    [SugarColumn(IsPrimaryKey = true, IsNullable = false, Length = 50)]
    public string PlacedOrderGuid { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false, Length = 50)]
    public string StoreCode { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false, Length = 50)]
    public string SupplierCode { get; set; } = string.Empty;

    /// <summary>下单日期（分店当地日期）。单据日期不早于它的进货单才算是这一单的货。</summary>
    [SugarColumn(IsNullable = false, ColumnDataType = "date")]
    public DateTime PlacedDate { get; set; }

    /// <summary>过了这一天还没到货就失效。</summary>
    [SugarColumn(IsNullable = false, ColumnDataType = "date")]
    public DateTime ExpiresDate { get; set; }

    /// <summary>见 <see cref="StoreReorderPlacedOrderStatuses"/>。</summary>
    [SugarColumn(IsNullable = false)]
    public int Status { get; set; }

    [SugarColumn(IsNullable = false)]
    public int LineCount { get; set; }

    [SugarColumn(IsNullable = false, ColumnDataType = "decimal(18,2)")]
    public decimal TotalQuantity { get; set; }

    [SugarColumn(IsNullable = true, Length = 300)]
    public string? Note { get; set; }

    [SugarColumn(IsNullable = true, Length = 50)]
    public string? CreatedByUserGuid { get; set; }

    [SugarColumn(IsNullable = false, Length = 100)]
    public string CreatedByName { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false, ColumnDataType = "datetime2")]
    public DateTime CreatedAtUtc { get; set; }

    /// <summary>到货、失效或撤销的时刻。</summary>
    [SugarColumn(IsNullable = true, ColumnDataType = "datetime2")]
    public DateTime? ClosedAtUtc { get; set; }
}

[SugarTable("StoreReorderPlacedOrderLine")]
public sealed class StoreReorderPlacedOrderLine
{
    [SugarColumn(IsPrimaryKey = true, IsNullable = false, Length = 50)]
    public string LineGuid { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false, Length = 50)]
    public string PlacedOrderGuid { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false, Length = 50)]
    public string StoreCode { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false, Length = 50)]
    public string ProductCode { get; set; } = string.Empty;

    /// <summary>订了多少（订货单位）。</summary>
    [SugarColumn(IsNullable = false, ColumnDataType = "decimal(18,2)")]
    public decimal Quantity { get; set; }

    /// <summary>下单之后入库了多少；大于 0 这一行就算到货了，不再计入已订未到。</summary>
    [SugarColumn(IsNullable = false, ColumnDataType = "decimal(18,2)")]
    public decimal ArrivedQuantity { get; set; }

    /// <summary>还在等到货。</summary>
    [SugarColumn(IsNullable = false)]
    public bool IsOpen { get; set; }
}

/// <summary>
/// 一个供应商的订货参数；空着的列 = 用上一级的值（这家店 → 这个供应商 → 默认 14 / 7 / 7）。
/// StoreCode 为空串 = 这个供应商对所有分店的默认；SupplierCode 和 StoreCode 都是空串的那一行放「别店好卖」的门槛。
/// </summary>
[SugarTable("LocalSupplierReorderSetting")]
public sealed class LocalSupplierReorderSetting
{
    [SugarColumn(IsPrimaryKey = true, IsNullable = false, Length = 50)]
    public string SupplierCode { get; set; } = string.Empty;

    [SugarColumn(IsPrimaryKey = true, IsNullable = false, Length = 50)]
    public string StoreCode { get; set; } = string.Empty;

    /// <summary>订货周期：多少天订一次。</summary>
    [SugarColumn(IsNullable = true)]
    public int? OrderCycleDays { get; set; }

    /// <summary>到货天数：下单到货到店要几天。</summary>
    [SugarColumn(IsNullable = true)]
    public int? LeadTimeDays { get; set; }

    [SugarColumn(IsNullable = true)]
    public int? SafetyDays { get; set; }

    /// <summary>整单起订金额；和商品的最小订货量不是一回事。</summary>
    [SugarColumn(IsNullable = true, ColumnDataType = "decimal(18,2)")]
    public decimal? MinOrderAmount { get; set; }

    /// <summary>别店好卖：近 28 天至少几家店在卖。</summary>
    [SugarColumn(IsNullable = true)]
    public int? OpportunityMinStores { get; set; }

    /// <summary>别店好卖：在卖的店平均每店至少卖几件。</summary>
    [SugarColumn(IsNullable = true, ColumnDataType = "decimal(18,2)")]
    public decimal? OpportunityMinAverageSales { get; set; }

    /// <summary>分店点「不要」后多少天内不再推荐。</summary>
    [SugarColumn(IsNullable = true)]
    public int? OpportunityDismissDays { get; set; }

    [SugarColumn(IsNullable = true, Length = 100)]
    public string? UpdatedByName { get; set; }

    [SugarColumn(IsNullable = false, ColumnDataType = "datetime2")]
    public DateTime UpdatedAtUtc { get; set; }
}

/// <summary>
/// 某天一家店的一个「别的店好卖、本店没有」的商品，和订货推荐一起每天整店换一遍。
/// 「已加入订货」的在商品仍然符合条件时保留到下一天，不会过一夜就丢。
/// </summary>
[SugarTable("StoreReorderOpportunity")]
public sealed class StoreReorderOpportunity
{
    [SugarColumn(IsPrimaryKey = true, IsNullable = false, Length = 50)]
    public string StoreCode { get; set; } = string.Empty;

    [SugarColumn(IsPrimaryKey = true, IsNullable = false, Length = 50)]
    public string ProductCode { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false, Length = 50)]
    public string SupplierCode { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false, ColumnDataType = "date")]
    public DateTime RunDate { get; set; }

    /// <summary>见 <see cref="StoreReorderOpportunityStatuses"/>。</summary>
    [SugarColumn(IsNullable = false)]
    public int Status { get; set; }

    /// <summary>近 28 天几家店在卖。</summary>
    [SugarColumn(IsNullable = false)]
    public int SellingStoreCount { get; set; }

    /// <summary>在卖的店平均每店近 28 天卖了多少件。</summary>
    [SugarColumn(IsNullable = false, ColumnDataType = "decimal(18,2)")]
    public decimal AverageStoreSales28Days { get; set; }

    /// <summary>在卖的店的店均日销（订货单位）。</summary>
    [SugarColumn(IsNullable = false, ColumnDataType = "decimal(18,4)")]
    public decimal AverageStoreDailySales { get; set; }

    /// <summary>本店规模系数 = 本店近 28 天总销量 ÷ 在卖的那些店的平均总销量，限制在 0.5–1.5。</summary>
    [SugarColumn(IsNullable = false, ColumnDataType = "decimal(18,4)")]
    public decimal StoreScaleFactor { get; set; }

    [SugarColumn(IsNullable = false)]
    public int CoverDays { get; set; }

    [SugarColumn(IsNullable = false)]
    public int MinOrderQuantity { get; set; }

    /// <summary>首批建议量 = 店均日销 × 本店规模系数 × 覆盖天数，按最小订货量向上取整。</summary>
    [SugarColumn(IsNullable = false)]
    public int FirstOrderQuantity { get; set; }

    /// <summary>点「加入订货」时定的数量。</summary>
    [SugarColumn(IsNullable = true)]
    public int? AddedQuantity { get; set; }

    /// <summary>建档不满一年，判断不了是不是季节货，照常推荐并标「新品」。</summary>
    [SugarColumn(IsNullable = false)]
    public bool IsNewProduct { get; set; }

    /// <summary>去年同期往后 28 天全公司日均 ÷ 近 28 天全公司日均；判断不了时为空。</summary>
    [SugarColumn(IsNullable = true, ColumnDataType = "decimal(18,4)")]
    public decimal? LastYearForwardRatio { get; set; }

    [SugarColumn(IsNullable = true, ColumnDataType = "decimal(18,4)")]
    public decimal? PurchasePrice { get; set; }

    [SugarColumn(IsNullable = true, ColumnDataType = "decimal(18,2)")]
    public decimal? RetailPrice { get; set; }

    /// <summary>在这个供应商里按店均销量从高到低排第几（从 1 起）。</summary>
    [SugarColumn(IsNullable = false)]
    public int Rank { get; set; }

    [SugarColumn(IsNullable = false, ColumnDataType = "datetime2")]
    public DateTime CreatedAtUtc { get; set; }

    [SugarColumn(IsNullable = false, ColumnDataType = "datetime2")]
    public DateTime UpdatedAtUtc { get; set; }
}

/// <summary>
/// 一条「不要」（分店点的，到期后可以再推荐）或总部的排除（StoreCode 为空串 = 全部分店，没有到期日）。
/// 只增不删：取消时把 IsActive 关掉。
/// </summary>
[SugarTable("StoreReorderDismissal")]
public sealed class StoreReorderDismissal
{
    [SugarColumn(IsPrimaryKey = true, IsNullable = false, Length = 50)]
    public string DismissalGuid { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false, Length = 50)]
    public string StoreCode { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false, Length = 50)]
    public string ProductCode { get; set; } = string.Empty;

    [SugarColumn(IsNullable = true, Length = 200)]
    public string? Reason { get; set; }

    /// <summary>这一天之后可以再推荐；空 = 一直有效。</summary>
    [SugarColumn(IsNullable = true, ColumnDataType = "date")]
    public DateTime? ExpiresDate { get; set; }

    [SugarColumn(IsNullable = false)]
    public bool IsActive { get; set; } = true;

    [SugarColumn(IsNullable = true, Length = 50)]
    public string? CreatedByUserGuid { get; set; }

    [SugarColumn(IsNullable = false, Length = 100)]
    public string CreatedByName { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false, ColumnDataType = "datetime2")]
    public DateTime CreatedAtUtc { get; set; }

    [SugarColumn(IsNullable = true, Length = 100)]
    public string? RevokedByName { get; set; }

    [SugarColumn(IsNullable = true, ColumnDataType = "datetime2")]
    public DateTime? RevokedAtUtc { get; set; }
}

/// <summary>
/// 一个商品的最小订货量（inner）：全公司一行，所有分店共用。每晚按澳洲进货单和仓库订单的历史数量重算，
/// 总部手工改过的（ManualQuantity 不为空）不会被重算盖掉。套装的单位是套。没有行的商品：仓库商品用档案里的值，其余当 1。
/// </summary>
[SugarTable("ProductOrderInner")]
public sealed class ProductOrderInner
{
    [SugarColumn(IsPrimaryKey = true, IsNullable = false, Length = 50)]
    public string ProductCode { get; set; } = string.Empty;

    /// <summary>历史上订过的最小数量（零散的数量不算）；没有订货记录时为空。</summary>
    [SugarColumn(IsNullable = true)]
    public int? HistoryQuantity { get; set; }

    /// <summary>这个值是从哪来的，见 <see cref="ProductOrderInnerSources"/>。</summary>
    [SugarColumn(IsNullable = false)]
    public int Source { get; set; }

    /// <summary>参与计算的订货行数（两种单据合计）。</summary>
    [SugarColumn(IsNullable = false)]
    public int OrderLineCount { get; set; }

    /// <summary>这个数量在历史里出现过几次。</summary>
    [SugarColumn(IsNullable = false)]
    public int MatchedLineCount { get; set; }

    [SugarColumn(IsNullable = false)]
    public int InvoiceLineCount { get; set; }

    [SugarColumn(IsNullable = false)]
    public int WarehouseOrderLineCount { get; set; }

    /// <summary>仓库商品档案里的最小订货量（WarehouseProduct.MinOrderQuantity）。只拿来对比，不改档案。</summary>
    [SugarColumn(IsNullable = true)]
    public int? ArchiveQuantity { get; set; }

    /// <summary>总部手工改的值；空 = 没改过。</summary>
    [SugarColumn(IsNullable = true)]
    public int? ManualQuantity { get; set; }

    [SugarColumn(IsNullable = true, Length = 100)]
    public string? ManualByName { get; set; }

    [SugarColumn(IsNullable = true, ColumnDataType = "datetime2")]
    public DateTime? ManualAtUtc { get; set; }

    /// <summary>生效的值 = 手工改的 → 历史最小 → 仓库档案 → 1。</summary>
    [SugarColumn(IsNullable = false)]
    public int EffectiveQuantity { get; set; }

    [SugarColumn(IsNullable = false, ColumnDataType = "datetime2")]
    public DateTime UpdatedAtUtc { get; set; }
}

public static class StoreReorderStatuses
{
    /// <summary>该订了：建议量大于 0，而且当前库存撑不到「到货天数 + 安全天数」。</summary>
    public const int Due = 1;

    /// <summary>可以等：建议量大于 0，但库存还撑得到。</summary>
    public const int CanWait = 2;

    /// <summary>已订够了：已订未到的货够补到目标库存。</summary>
    public const int Ordered = 3;

    /// <summary>无库存数据：不给建议量，提示先盘点。</summary>
    public const int NoStockData = 4;
}

public static class StoreReorderRunStatuses
{
    public const int Succeeded = 2;
    public const int Failed = 3;
}

public static class StoreReorderRunTriggers
{
    public const int Scheduled = 1;
    public const int Manual = 2;
}

public static class StoreReorderPlacedOrderStatuses
{
    /// <summary>等到货。</summary>
    public const int Open = 1;

    /// <summary>每一行都到货了。</summary>
    public const int Arrived = 2;

    /// <summary>30 天没到货，自动失效。</summary>
    public const int Expired = 3;

    /// <summary>点错了，撤销。</summary>
    public const int Cancelled = 4;
}

public static class StoreReorderOpportunityStatuses
{
    public const int Recommended = 1;
    public const int Added = 2;
}

public static class ProductOrderInnerSources
{
    /// <summary>没有订货记录。</summary>
    public const int None = 0;

    /// <summary>澳洲供应商进货单。</summary>
    public const int SupplierInvoice = 1;

    /// <summary>仓库订单。</summary>
    public const int WarehouseOrder = 2;

    /// <summary>没有订货记录的仓库商品，用档案里的值。</summary>
    public const int WarehouseArchive = 3;
}

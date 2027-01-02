using SqlSugar;

namespace BlazorApp.Shared.Models;

/// <summary>
/// 分店库存（迁移 20270101.002-store-inventory，方案 docs/plans/2026-12-31-store-inventory.md）。
/// 一行 = 一家店的一个商品；2 个及以上子项的套装一行 = 一个子项，主商品自己没有行。
/// 和分店零售价表分开：只有「有库存数据」的商品才有行，没有行就是「无库存数据」。
/// 这张表是算出来的结果：事实只在流水（StoreStockMovement）、单据和销量里，整店重算一遍就能重建。
/// 表由版本号迁移创建，实体不进 SqlSugarContext 的自动建表清单。
/// </summary>
[SugarTable("StoreStock")]
public sealed class StoreStock
{
    [SugarColumn(IsPrimaryKey = true, IsNullable = false, Length = 50)]
    public string StoreCode { get; set; } = string.Empty;

    [SugarColumn(IsPrimaryKey = true, IsNullable = false, Length = 50)]
    public string ProductCode { get; set; } = string.Empty;

    /// <summary>套装子项编号（ProductSetCode.SetCodeId）；不是套装时存空串，不存 NULL，唯一键才管得住。</summary>
    [SugarColumn(IsPrimaryKey = true, IsNullable = false, Length = 50)]
    public string SetCodeId { get; set; } = string.Empty;

    /// <summary>见 <see cref="StoreStockSources"/>。</summary>
    [SugarColumn(IsNullable = false)]
    public int Source { get; set; }

    /// <summary>起点数量：盘点数；新店模式为 0；预测为 0。</summary>
    [SugarColumn(IsNullable = false, ColumnDataType = "decimal(18,2)")]
    public decimal BaselineQuantity { get; set; }

    /// <summary>起点时刻（分店当地时间）；预测行为半年内第一次进货那天。</summary>
    [SugarColumn(IsNullable = true, ColumnDataType = "datetime2")]
    public DateTime? BaselineAt { get; set; }

    /// <summary>起点之后的出入库合计（带正负）。</summary>
    [SugarColumn(IsNullable = false, ColumnDataType = "decimal(18,2)")]
    public decimal MovementQuantity { get; set; }

    /// <summary>起点之后的销量合计，含今天。</summary>
    [SugarColumn(IsNullable = false, ColumnDataType = "decimal(18,2)")]
    public decimal SalesQuantity { get; set; }

    /// <summary>
    /// 今天开门前的结余（已含今天的入库，没减今天的销量，也没归零）。
    /// 白天每半小时只用「它 − 今天销量」更新当前库存，不用重读半年销量。
    /// </summary>
    [SugarColumn(IsNullable = false, ColumnDataType = "decimal(18,2)")]
    public decimal OpeningQuantity { get; set; }

    [SugarColumn(IsNullable = false, ColumnDataType = "decimal(18,2)")]
    public decimal SalesToday { get; set; }

    /// <summary>当前库存。实数可以为负；预测不低于 0。</summary>
    [SugarColumn(IsNullable = false, ColumnDataType = "decimal(18,2)")]
    public decimal Quantity { get; set; }

    /// <summary>照预测口径算出的数；没盘过的商品等于当前库存，盘过的只用来对比。</summary>
    [SugarColumn(IsNullable = true, ColumnDataType = "decimal(18,2)")]
    public decimal? PredictedQuantity { get; set; }

    /// <summary>见 <see cref="StoreStockConfidences"/>；不是预测时为空。</summary>
    [SugarColumn(IsNullable = true)]
    public int? PredictedConfidence { get; set; }

    /// <summary>卖超：实数小于 0，或预测算出来小于 0（显示成 0）。</summary>
    [SugarColumn(IsNullable = false)]
    public bool IsOversold { get; set; }

    /// <summary>其中多少件销量是「没分出子项」、按规则先扣在这个子项上的；不为 0 就要列进「待核对」。</summary>
    [SugarColumn(IsNullable = false, ColumnDataType = "decimal(18,2)")]
    public decimal UnresolvedSalesQuantity { get; set; }

    /// <summary>上次盘点时刻（分店当地时间）；第 2 批盘点才会写。</summary>
    [SugarColumn(IsNullable = true, ColumnDataType = "datetime2")]
    public DateTime? LastCountedAt { get; set; }

    /// <summary>最近一次进货（入库的取生效时间，启用日之前的取单据日期）。</summary>
    [SugarColumn(IsNullable = true, ColumnDataType = "datetime2")]
    public DateTime? LastReceivedAt { get; set; }

    [SugarColumn(IsNullable = true, ColumnDataType = "decimal(18,2)")]
    public decimal? LastReceivedQuantity { get; set; }

    /// <summary>截至昨天的 28 个整天的销量。</summary>
    [SugarColumn(IsNullable = false, ColumnDataType = "decimal(18,2)")]
    public decimal Sales28Days { get; set; }

    [SugarColumn(IsNullable = false, ColumnDataType = "decimal(18,4)")]
    public decimal AverageDailySales { get; set; }

    /// <summary>还能卖几天；近 28 天没有销量时为空，库存不大于 0 时为 0。</summary>
    [SugarColumn(IsNullable = true, ColumnDataType = "decimal(18,2)")]
    public decimal? DaysOfCover { get; set; }

    /// <summary>子项停用、或多码和套装互相转换之后，旧行留着但不再更新。</summary>
    [SugarColumn(IsNullable = false)]
    public bool IsActive { get; set; } = true;

    [SugarColumn(IsNullable = false, ColumnDataType = "datetime2")]
    public DateTime CreatedAtUtc { get; set; }

    [SugarColumn(IsNullable = false, ColumnDataType = "datetime2")]
    public DateTime UpdatedAtUtc { get; set; }
}

/// <summary>
/// 一笔库存变动。只增不删：撤销是另外插一条反向的，并把原来那条标成「已撤销」。
/// 销售不进这张表（看流水时从销量统计里并进来），避免两份数据对不上。
/// </summary>
[SugarTable("StoreStockMovement")]
public sealed class StoreStockMovement
{
    [SugarColumn(IsPrimaryKey = true, IsNullable = false, Length = 50)]
    public string MovementGuid { get; set; } = string.Empty;

    /// <summary>一次点击（或一次自动入库）产生的全部行共用一个批次号。</summary>
    [SugarColumn(IsNullable = false, Length = 50)]
    public string BatchGuid { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false, Length = 50)]
    public string StoreCode { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false, Length = 50)]
    public string ProductCode { get; set; } = string.Empty;

    /// <summary>不是套装时存空串，与 <see cref="StoreStock.SetCodeId"/> 一致。</summary>
    [SugarColumn(IsNullable = false, Length = 50)]
    public string SetCodeId { get; set; } = string.Empty;

    /// <summary>见 <see cref="StoreStockMovementTypes"/>。</summary>
    [SugarColumn(IsNullable = false)]
    public int MovementType { get; set; }

    /// <summary>带正负的库存变动数量。0 也会记：表示这一行处理过、实收是 0，补入库时不再加。</summary>
    [SugarColumn(IsNullable = false, ColumnDataType = "decimal(18,2)")]
    public decimal Quantity { get; set; }

    /// <summary>单据上的数量；和 Quantity 不同说明收货人改过实收。</summary>
    [SugarColumn(IsNullable = true, ColumnDataType = "decimal(18,2)")]
    public decimal? DocumentQuantity { get; set; }

    /// <summary>操作时刻（UTC）。</summary>
    [SugarColumn(IsNullable = false, ColumnDataType = "datetime2")]
    public DateTime OccurredAtUtc { get; set; }

    /// <summary>
    /// 从哪一刻起算（分店当地时间）。手动入库 = 点的那一刻；超过天数没点、系统补的 = 单据日期：
    /// 货其实早就到了，按补的那天算会把这几天的销量误当成「卖超」归零。
    /// </summary>
    [SugarColumn(IsNullable = false, ColumnDataType = "datetime2")]
    public DateTime EffectiveAt { get; set; }

    /// <summary>来源单据主键：进货单 InvoiceGUID / 仓库订单 OrderGUID。</summary>
    [SugarColumn(IsNullable = true, Length = 255)]
    public string? SourceGuid { get; set; }

    /// <summary>来源单据行主键。</summary>
    [SugarColumn(IsNullable = true, Length = 255)]
    public string? SourceLineGuid { get; set; }

    /// <summary>单据号快照。</summary>
    [SugarColumn(IsNullable = true, Length = 100)]
    public string? SourceNo { get; set; }

    /// <summary>见 <see cref="StoreStockReceiveMethods"/>。</summary>
    [SugarColumn(IsNullable = false)]
    public int Method { get; set; }

    /// <summary>
    /// 反向记录是撤销原因，见 <see cref="StoreStockUndoReasons"/>；自用、损耗、其它出入库是登记的原因，见 <see cref="StoreStockAdjustReasons"/>；
    /// 其余为空。
    /// </summary>
    [SugarColumn(IsNullable = true, Length = 50)]
    public string? Reason { get; set; }

    [SugarColumn(IsNullable = true, Length = 300)]
    public string? Note { get; set; }

    [SugarColumn(IsNullable = true, Length = 50)]
    public string? OperatorUserGuid { get; set; }

    /// <summary>操作时的姓名；超期没点、由系统自动入库的是空串。</summary>
    [SugarColumn(IsNullable = false, Length = 100)]
    public string OperatorName { get; set; } = string.Empty;

    /// <summary>这条本身是撤销产生的反向记录。</summary>
    [SugarColumn(IsNullable = false)]
    public bool IsReversal { get; set; }

    [SugarColumn(IsNullable = true, Length = 50)]
    public string? ReversesMovementGuid { get; set; }

    /// <summary>
    /// 这条已经被撤销。算库存时「反向记录」和「已撤销的」都不看，等于从没发生过；只有一种例外：
    /// 盘过之后货又真的走了（货退回去了、调货撤回），要从实盘数里减掉。
    /// </summary>
    [SugarColumn(IsNullable = false)]
    public bool IsReversed { get; set; }

    [SugarColumn(IsNullable = true, ColumnDataType = "datetime2")]
    public DateTime? ReversedAtUtc { get; set; }

    /// <summary>进货单入库前原来的「入库日期」；撤销时还原成它。</summary>
    [SugarColumn(IsNullable = true, ColumnDataType = "datetime2")]
    public DateTime? PriorInboundDate { get; set; }
}

/// <summary>一家店的库存设置；没有这一行或 IsEnabled=false = 没开库存，所有页面和接口与原来完全一样。</summary>
[SugarTable("StoreStockSetting")]
public sealed class StoreStockSetting
{
    [SugarColumn(IsPrimaryKey = true, IsNullable = false, Length = 50)]
    public string StoreCode { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false)]
    public bool IsEnabled { get; set; }

    /// <summary>启用日（分店当地日期）。之前的单据不补做入库，只按单据日期参与预测；之后的单据入库了才算数。</summary>
    [SugarColumn(IsNullable = false, ColumnDataType = "date")]
    public DateTime EnabledDate { get; set; }

    /// <summary>新店模式：从启用日 0 件开始累加，不做预测。</summary>
    [SugarColumn(IsNullable = false)]
    public bool IsNewStoreMode { get; set; }

    /// <summary>仓库订单签收时自动入库。</summary>
    [SugarColumn(IsNullable = false)]
    public bool AutoReceiveOnSign { get; set; } = true;

    /// <summary>供应商进货单超过几天没点就自动入库；空 = 不自动。</summary>
    [SugarColumn(IsNullable = true)]
    public int? AutoReceiveInvoiceDays { get; set; }

    /// <summary>
    /// 这家店的库存现在算到哪一天（分店当地日期）。全店以它为「今天」：
    /// 过了零点、夜里的重算还没跑完之前，整店仍按前一天算，不会一半行是昨天、一半行是今天。
    /// </summary>
    [SugarColumn(IsNullable = true, ColumnDataType = "date")]
    public DateTime? StockDate { get; set; }

    /// <summary>今天的销量统计算到哪一刻（UTC）；页面上的「截至 14:30」。</summary>
    [SugarColumn(IsNullable = true, ColumnDataType = "datetime2")]
    public DateTime? SalesSyncedAtUtc { get; set; }

    [SugarColumn(IsNullable = true, ColumnDataType = "datetime2")]
    public DateTime? LastRecalculatedAtUtc { get; set; }

    /// <summary>半年内卖过、但没有库存数据的商品数；整店重算时一起数好，首页不用每次现查。</summary>
    [SugarColumn(IsNullable = false)]
    public int UntrackedProductCount { get; set; }

    /// <summary>套装子项日销量已经从收银小票汇总到多早；空 = 还没建过。</summary>
    [SugarColumn(IsNullable = true, ColumnDataType = "date")]
    public DateTime? SetSalesBuiltFrom { get; set; }

    [SugarColumn(IsNullable = false, ColumnDataType = "datetime2")]
    public DateTime CreatedAtUtc { get; set; }

    [SugarColumn(IsNullable = false, ColumnDataType = "datetime2")]
    public DateTime UpdatedAtUtc { get; set; }

    [SugarColumn(IsNullable = true, Length = 100)]
    public string? UpdatedByName { get; set; }
}

/// <summary>
/// 一家店一个套装子项一天的销量，从收银小票明细汇总（每日销量统计只到主商品，分不出子项）。
/// 整套卖的已经展开成每个子项各 1 件；分不出子项的另记一行，SetCodeId 为空串，候选子项在 CandidatesJson。
/// </summary>
[SugarTable("StoreStockSetChildDailySales")]
public sealed class StoreStockSetChildDailySales
{
    [SugarColumn(IsPrimaryKey = true, IsNullable = false, Length = 50)]
    public string StoreCode { get; set; } = string.Empty;

    [SugarColumn(IsPrimaryKey = true, IsNullable = false, ColumnDataType = "date")]
    public DateTime SalesDate { get; set; }

    [SugarColumn(IsPrimaryKey = true, IsNullable = false, Length = 50)]
    public string ProductCode { get; set; } = string.Empty;

    /// <summary>空串 = 「没分出子项」的那一行。</summary>
    [SugarColumn(IsPrimaryKey = true, IsNullable = false, Length = 50)]
    public string SetCodeId { get; set; } = string.Empty;

    /// <summary>净销量，退货为负。</summary>
    [SugarColumn(IsNullable = false, ColumnDataType = "decimal(18,2)")]
    public decimal Quantity { get; set; }

    /// <summary>「没分出子项」那一行的候选：[{"c":["子项编号",…],"q":数量}]，同样的候选合并成一条。</summary>
    [SugarColumn(IsNullable = true, ColumnDataType = StaticConfig.CodeFirst_BigString)]
    public string? CandidatesJson { get; set; }
}

public static class StoreStockSources
{
    /// <summary>盘点过，以盘点数为起点（第 2 批）。</summary>
    public const int Counted = 1;

    /// <summary>新店模式：从 0 开始按入库累计。</summary>
    public const int Accumulated = 2;

    /// <summary>预测：老分店没盘过的商品，按半年内的进货和销量滚算。界面上数字前一律带「≈」。</summary>
    public const int Predicted = 3;
}

public static class StoreStockConfidences
{
    /// <summary>半年内只有 1 次进货：「参考」。</summary>
    public const int Reference = 1;

    /// <summary>半年内有 2 次及以上进货：「较可信」。</summary>
    public const int Credible = 2;
}

public static class StoreStockMovementTypes
{
    /// <summary>供应商进货单入库。</summary>
    public const int SupplierInvoice = 1;

    /// <summary>仓库订单入库；订单里的退货行数量为负。</summary>
    public const int WarehouseOrder = 2;

    // 下面几种由后面的批次写入，先把取值定下来，免得各批各编一套。
    public const int TransferIn = 3;
    public const int TransferOut = 4;
    public const int OtherIn = 5;
    public const int OtherOut = 6;
    public const int StoreUse = 7;
    public const int WriteOff = 8;
    public const int CountAdjustment = 9;
}

public static class StoreStockReceiveMethods
{
    /// <summary>人在 App 或后台点的。</summary>
    public const int Manual = 1;

    /// <summary>仓库订单签收时自动入库。</summary>
    public const int OnSign = 2;

    /// <summary>超过天数没点，系统自动入库。</summary>
    public const int Overdue = 3;
}

/// <summary>撤销入库的原因；前端按代码显示文案。</summary>
public static class StoreStockUndoReasons
{
    public const string WrongDocument = "wrong-document";
    public const string WrongQuantity = "wrong-quantity";
    public const string GoodsReturned = "goods-returned";
    public const string Other = "other";

    /// <summary>库存关着的时候单据删除、退回或换了分店，重新打开时系统替它撤的。</summary>
    public const string DocumentRemoved = "document-removed";

    /// <summary>点「撤销入库」时能选的。</summary>
    public static readonly IReadOnlyList<string> Selectable = [WrongDocument, WrongQuantity, GoodsReturned, Other];
}

/// <summary>进货单、仓库订单上「入库状态」字段的取值（字段早就有，这次才开始写）。</summary>
public static class InboundStatuses
{
    public const int NotReceived = 0;
    public const int Partial = 1;
    public const int Received = 2;
}

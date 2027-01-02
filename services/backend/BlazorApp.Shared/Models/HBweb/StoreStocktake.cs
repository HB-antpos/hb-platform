using SqlSugar;

namespace BlazorApp.Shared.Models;

/// <summary>
/// 分店库存第 2 批（迁移 20270102.001-store-stocktake，方案 docs/plans/2026-12-31-store-inventory.md 3.5、3.7）：
/// 盘点区域、盘点单、盘点行、待认领的码，以及自用 / 损耗 / 其它出入库的登记。
/// 表由版本号迁移创建，实体不进 SqlSugarContext 的自动建表清单。
/// </summary>
[SugarTable("StoreStockArea")]
public sealed class StoreStockArea
{
    [SugarColumn(IsPrimaryKey = true, IsNullable = false, Length = 50)]
    public string AreaGuid { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false, Length = 50)]
    public string StoreCode { get; set; } = string.Empty;

    /// <summary>过道 1、排队区、后仓散货……一家店里不重名（停用的也占着名字，重新启用就行）。</summary>
    [SugarColumn(IsNullable = false, Length = 50)]
    public string Name { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false)]
    public int SortOrder { get; set; }

    [SugarColumn(IsNullable = false)]
    public bool IsActive { get; set; }

    /// <summary>
    /// 最近一次什么时候停用的（分店当地时间）；没停用过的为空。停用对库存的影响记在它的盘点行上，
    /// 见 <see cref="StoreStockCountLine.AreaClosedAt"/>；这里留着，重新启用时判断停用期间盘过别处没有。
    /// </summary>
    [SugarColumn(IsNullable = true, ColumnDataType = "datetime2")]
    public DateTime? DeactivatedAt { get; set; }

    /// <summary>上次提交盘点的时间（分店当地时间）；作废那张单之后退回再上一次的。</summary>
    [SugarColumn(IsNullable = true, ColumnDataType = "datetime2")]
    public DateTime? LastCountedAt { get; set; }

    [SugarColumn(IsNullable = true, Length = 50)]
    public string? LastCountGuid { get; set; }

    [SugarColumn(IsNullable = false, ColumnDataType = "datetime2")]
    public DateTime CreatedAtUtc { get; set; }

    [SugarColumn(IsNullable = false, ColumnDataType = "datetime2")]
    public DateTime UpdatedAtUtc { get; set; }

    [SugarColumn(IsNullable = true, Length = 100)]
    public string? UpdatedByName { get; set; }
}

/// <summary>盘点单：一个区域的一次盘点；AreaGuid 为空 = 单品盘点（不分区域，扫一个改一个）。</summary>
[SugarTable("StoreStockCount")]
public sealed class StoreStockCount
{
    [SugarColumn(IsPrimaryKey = true, IsNullable = false, Length = 50)]
    public string CountGuid { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false, Length = 50)]
    public string StoreCode { get; set; } = string.Empty;

    [SugarColumn(IsNullable = true, Length = 50)]
    public string? AreaGuid { get; set; }

    /// <summary>开始盘点时的区域名；区域后来改名，旧盘点单上还是当时的名字。</summary>
    [SugarColumn(IsNullable = true, Length = 50)]
    public string? AreaName { get; set; }

    /// <summary>见 <see cref="StoreStockCountStatuses"/>。</summary>
    [SugarColumn(IsNullable = false)]
    public int Status { get; set; }

    [SugarColumn(IsNullable = false, ColumnDataType = "datetime2")]
    public DateTime StartedAtUtc { get; set; }

    /// <summary>开始时间（分店当地时间）。</summary>
    [SugarColumn(IsNullable = false, ColumnDataType = "datetime2")]
    public DateTime StartedAt { get; set; }

    [SugarColumn(IsNullable = true, Length = 50)]
    public string? CounterUserGuid { get; set; }

    /// <summary>盘点人：开始这张单的人。</summary>
    [SugarColumn(IsNullable = false, Length = 100)]
    public string CounterName { get; set; } = string.Empty;

    [SugarColumn(IsNullable = true, ColumnDataType = "datetime2")]
    public DateTime? SubmittedAtUtc { get; set; }

    /// <summary>提交时间（分店当地时间）。</summary>
    [SugarColumn(IsNullable = true, ColumnDataType = "datetime2")]
    public DateTime? SubmittedAt { get; set; }

    [SugarColumn(IsNullable = true, Length = 100)]
    public string? SubmittedByName { get; set; }

    [SugarColumn(IsNullable = true, ColumnDataType = "datetime2")]
    public DateTime? VoidedAtUtc { get; set; }

    [SugarColumn(IsNullable = true, Length = 100)]
    public string? VoidedByName { get; set; }

    [SugarColumn(IsNullable = true, Length = 200)]
    public string? VoidReason { get; set; }

    /// <summary>盘了几个商品（套装一个子项算一个）。进行中时跟着录入变，提交后定下来。</summary>
    [SugarColumn(IsNullable = false)]
    public int LineCount { get; set; }

    // ---- 下面几项提交时才算出来 ----

    /// <summary>实盘和系统一致的个数。</summary>
    [SugarColumn(IsNullable = false)]
    public int MatchedCount { get; set; }

    [SugarColumn(IsNullable = false)]
    public int OverCount { get; set; }

    /// <summary>盘盈合计多了几件。</summary>
    [SugarColumn(IsNullable = false, ColumnDataType = "decimal(18,2)")]
    public decimal OverQuantity { get; set; }

    [SugarColumn(IsNullable = false)]
    public int ShortCount { get; set; }

    /// <summary>盘亏合计少了几件（正数）。</summary>
    [SugarColumn(IsNullable = false, ColumnDataType = "decimal(18,2)")]
    public decimal ShortQuantity { get; set; }

    /// <summary>盘点之前系统里没有库存数据的个数：没有可比的数，不算盘盈也不算盘亏。</summary>
    [SugarColumn(IsNullable = false)]
    public int NoDataCount { get; set; }

    /// <summary>差得多的个数（门槛见 <see cref="StoreStockCountDefaults"/>，可以按店改）。</summary>
    [SugarColumn(IsNullable = false)]
    public int LargeCount { get; set; }

    [SugarColumn(IsNullable = false, ColumnDataType = "datetime2")]
    public DateTime UpdatedAtUtc { get; set; }
}

/// <summary>
/// 盘点单里的一个商品（套装是一个子项）。货架数量、箱内数量、盘点时刻是盘点人录下的事实；
/// 其它区域结余、实盘库存、当时系统库存、当时预测值、差异在提交时算出来记下。
/// 库存表不直接读「实盘库存」这一列：重算时按各区域生效的盘点行重新推，作废一张单、补传晚到的小票之后都能自己对上。
/// </summary>
[SugarTable("StoreStockCountLine")]
public sealed class StoreStockCountLine
{
    [SugarColumn(IsPrimaryKey = true, IsNullable = false, Length = 50)]
    public string LineGuid { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false, Length = 50)]
    public string CountGuid { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false, Length = 50)]
    public string StoreCode { get; set; } = string.Empty;

    /// <summary>和盘点单上的一样，重算时不用再连盘点单；空 = 单品盘点。</summary>
    [SugarColumn(IsNullable = true, Length = 50)]
    public string? AreaGuid { get; set; }

    [SugarColumn(IsNullable = false, Length = 50)]
    public string ProductCode { get; set; } = string.Empty;

    /// <summary>套装子项编号；不是套装时存空串（多码商品扫哪个码都记在这一行）。</summary>
    [SugarColumn(IsNullable = false, Length = 50)]
    public string SetCodeId { get; set; } = string.Empty;

    /// <summary>货架上的数量；同一张单里分几次扫的累加在这里。</summary>
    [SugarColumn(IsNullable = false, ColumnDataType = "decimal(18,2)")]
    public decimal ShelfQuantity { get; set; }

    /// <summary>
    /// 「本店存放」的箱里的数量，录这一行时从打包记录自动取；人填过的以人填的为准。
    /// </summary>
    [SugarColumn(IsNullable = false, ColumnDataType = "decimal(18,2)")]
    public decimal BoxQuantity { get; set; }

    /// <summary>这个商品（套装是这个子项）在几只「本店存放」的箱里。</summary>
    [SugarColumn(IsNullable = false)]
    public int BoxCount { get; set; }

    /// <summary>盘点时刻（分店当地时间）：这一刻之前卖掉的不管，之后卖掉的按小票时间扣。同一行扫了几次的取最后一次。</summary>
    [SugarColumn(IsNullable = false, ColumnDataType = "datetime2")]
    public DateTime CountedAt { get; set; }

    [SugarColumn(IsNullable = false, ColumnDataType = "datetime2")]
    public DateTime CountedAtUtc { get; set; }

    [SugarColumn(IsNullable = false, Length = 100)]
    public string CountedByName { get; set; } = string.Empty;

    /// <summary>提交时选了「没货了，记 0」补出来的行：上次在这个区域盘到、这次没盘到。</summary>
    [SugarColumn(IsNullable = false)]
    public bool IsZeroFill { get; set; }

    /// <summary>盘点单已提交、没作废：只有这样的行参与库存计算。</summary>
    [SugarColumn(IsNullable = false)]
    public bool IsEffective { get; set; }

    /// <summary>
    /// 盘这一行之后，它的区域第一次停用是什么时候（分店当地时间）；没停用过为空。停用之后再盘别的区域，
    /// 不再把这一行当成「其它区域」加进去；停用之前盘过的照旧。重算会把历史重走一遍，所以每一行各记各的时刻：
    /// 只看区域现在停没停用，会把以前的库存一起改掉。停用期间没盘过别处就重新启用的，清掉它，当成没停用过。
    /// </summary>
    [SugarColumn(IsNullable = true, ColumnDataType = "datetime2")]
    public DateTime? AreaClosedAt { get; set; }

    /// <summary>盘点当天、盘点时刻之前卖出的件数（按小票时间）。最近几天的每晚重读一遍，晚传上来的小票也算得进去。</summary>
    [SugarColumn(IsNullable = false, ColumnDataType = "decimal(18,2)")]
    public decimal SalesBeforeOnDay { get; set; }

    /// <summary>盘点当天、盘点时刻之后卖出的件数（按小票时间）。</summary>
    [SugarColumn(IsNullable = false, ColumnDataType = "decimal(18,2)")]
    public decimal SalesAfterOnDay { get; set; }

    // ---- 下面几项提交时才算出来 ----

    /// <summary>其它区域上次盘的数量减掉其后的销量，最少到 0。</summary>
    [SugarColumn(IsNullable = true, ColumnDataType = "decimal(18,2)")]
    public decimal? OtherAreaQuantity { get; set; }

    /// <summary>其它区域结余是怎么来的（JSON）：哪个区域、哪天盘到几件、之后卖了几件。</summary>
    [SugarColumn(IsNullable = true, Length = 2000)]
    public string? OtherAreaDetail { get; set; }

    /// <summary>实盘库存 = 货架数量 + 箱内数量 + 其它区域结余。</summary>
    [SugarColumn(IsNullable = true, ColumnDataType = "decimal(18,2)")]
    public decimal? CountedQuantity { get; set; }

    /// <summary>盘点那一刻系统里的库存；当时没有库存数据的为空。</summary>
    [SugarColumn(IsNullable = true, ColumnDataType = "decimal(18,2)")]
    public decimal? SystemQuantity { get; set; }

    /// <summary>当时系统里的数是哪来的，见 <see cref="StoreStockSources"/>。</summary>
    [SugarColumn(IsNullable = true)]
    public int? SystemSource { get; set; }

    /// <summary>当时系统里的数是实盘的话，是哪一次盘的（分店当地时间）。</summary>
    [SugarColumn(IsNullable = true, ColumnDataType = "datetime2")]
    public DateTime? SystemCountedAt { get; set; }

    /// <summary>盘点那一刻照预测口径算出的数；新店模式、半年内没有进货的为空。预测校验用。</summary>
    [SugarColumn(IsNullable = true, ColumnDataType = "decimal(18,2)")]
    public decimal? PredictedQuantity { get; set; }

    [SugarColumn(IsNullable = true)]
    public int? PredictedConfidence { get; set; }

    /// <summary>盘点那一刻预测已经卖超（卖的比记录到的进货多，预测显示 0）：多半是有进货没录进系统。预测校验用。</summary>
    [SugarColumn(IsNullable = false)]
    public bool IsPredictedOversold { get; set; }

    /// <summary>实盘库存 − 当时系统库存；当时没有库存数据的为空。</summary>
    [SugarColumn(IsNullable = true, ColumnDataType = "decimal(18,2)")]
    public decimal? Difference { get; set; }

    /// <summary>差得多：件数或按进货价的金额过了门槛。</summary>
    [SugarColumn(IsNullable = false)]
    public bool IsLarge { get; set; }

    /// <summary>提交时的进货价，只用来判断「差得多」和后台统计，不给在班店员看。</summary>
    [SugarColumn(IsNullable = true, ColumnDataType = "decimal(18,4)")]
    public decimal? UnitCost { get; set; }

    /// <summary>
    /// 这一行的每一次录入（JSON，<see cref="StoreStockCountEntry"/> 的数组）。货架数量和盘点时刻由它们按先后重放得出：
    /// 断网补传晚到、乱序到、同一次录入到了两遍，结果都一样。
    /// SQL Server 列类型由迁移定为 nvarchar(max)，实体不写 ColumnDataType（SQLite 测试库不认 max）。
    /// </summary>
    [SugarColumn(IsNullable = true)]
    public string? EntriesJson { get; set; }

    /// <summary>盘点人删掉的行（扫错了）：留着录入记录才认得出晚到的重复提交，不算进这张单。</summary>
    [SugarColumn(IsNullable = false)]
    public bool IsRemoved { get; set; }

    [SugarColumn(IsNullable = false, ColumnDataType = "datetime2")]
    public DateTime CreatedAtUtc { get; set; }

    [SugarColumn(IsNullable = false, ColumnDataType = "datetime2")]
    public DateTime UpdatedAtUtc { get; set; }
}

/// <summary>盘点行的一次录入。</summary>
/// <param name="Id">客户端每次录入生成一个；同一个编号只认第一次。</param>
/// <param name="Mode">见 <see cref="StoreStockCountEntryModes"/>。</param>
/// <param name="AtUtc">什么时候录的：客户端只报「多少秒之前」，由服务器的钟倒推，手机时间不准也没关系。和序号的先后对不上时，以序号为准挪过。</param>
/// <param name="DraftId">在哪台手机的哪份草稿里录的；没报的为空。</param>
/// <param name="Sequence">在那份草稿里的先后：越录越大，不一定连着。</param>
public sealed record StoreStockCountEntry(
    string Id, string Mode, decimal Quantity, decimal? BoxQuantity, DateTime AtUtc, string? ByName, string? DraftId = null, int Sequence = 0);

public static class StoreStockCountEntryModes
{
    /// <summary>再扫到几件，加上去。</summary>
    public const string Add = "add";

    /// <summary>重数了，以这次为准。</summary>
    public const string Set = "set";

    /// <summary>扫错了，这一行不要。</summary>
    public const string Remove = "remove";
}

/// <summary>盘点时扫到系统不认识的码：拍照记下来，不打断盘点，之后在后台认领或忽略。不改库存。</summary>
[SugarTable("StoreStockCountUnclaimed")]
public sealed class StoreStockCountUnclaimed
{
    [SugarColumn(IsPrimaryKey = true, IsNullable = false, Length = 50)]
    public string UnclaimedGuid { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false, Length = 50)]
    public string CountGuid { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false, Length = 50)]
    public string StoreCode { get; set; } = string.Empty;

    /// <summary>扫到或手输的码。</summary>
    [SugarColumn(IsNullable = false, Length = 100)]
    public string Code { get; set; } = string.Empty;

    [SugarColumn(IsNullable = true, ColumnDataType = "decimal(18,2)")]
    public decimal? Quantity { get; set; }

    [SugarColumn(IsNullable = true, Length = 300)]
    public string? PhotoKey { get; set; }

    [SugarColumn(IsNullable = true, Length = 300)]
    public string? Note { get; set; }

    /// <summary>见 <see cref="StoreStockUnclaimedStatuses"/>。</summary>
    [SugarColumn(IsNullable = false)]
    public int Status { get; set; }

    [SugarColumn(IsNullable = true, Length = 50)]
    public string? ClaimedProductCode { get; set; }

    [SugarColumn(IsNullable = true, Length = 50)]
    public string? ClaimedSetCodeId { get; set; }

    [SugarColumn(IsNullable = true, ColumnDataType = "datetime2")]
    public DateTime? ResolvedAtUtc { get; set; }

    [SugarColumn(IsNullable = true, Length = 100)]
    public string? ResolvedByName { get; set; }

    /// <summary>客户端生成的录入编号：同一次录入重复提交只记一条。</summary>
    [SugarColumn(IsNullable = false, Length = 50)]
    public string EntryId { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false, ColumnDataType = "datetime2")]
    public DateTime CreatedAtUtc { get; set; }

    [SugarColumn(IsNullable = false, Length = 100)]
    public string CreatedByName { get; set; } = string.Empty;
}

/// <summary>
/// 自用、损耗、其它入库、其它出库的一次登记（方案 3.6、3.7）。库存的加减记在流水里（MovementGuid 那一条），
/// 这里多记原因、照片和当时的进货价；撤销不删记录，流水里多一条反向的。
/// </summary>
[SugarTable("StoreStockAdjustment")]
public sealed class StoreStockAdjustment
{
    [SugarColumn(IsPrimaryKey = true, IsNullable = false, Length = 50)]
    public string AdjustmentGuid { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false, Length = 50)]
    public string StoreCode { get; set; } = string.Empty;

    /// <summary>流水类型：其它入库、其它出库、自用、损耗（<see cref="StoreStockMovementTypes"/>）。</summary>
    [SugarColumn(IsNullable = false)]
    public int MovementType { get; set; }

    [SugarColumn(IsNullable = false, Length = 50)]
    public string ProductCode { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false, Length = 50)]
    public string SetCodeId { get; set; } = string.Empty;

    /// <summary>登记的件数，正数；库存是加还是减看类型。</summary>
    [SugarColumn(IsNullable = false, ColumnDataType = "decimal(18,2)")]
    public decimal Quantity { get; set; }

    /// <summary>见 <see cref="StoreStockAdjustReasons"/>。</summary>
    [SugarColumn(IsNullable = false, Length = 50)]
    public string Reason { get; set; } = string.Empty;

    [SugarColumn(IsNullable = true, Length = 300)]
    public string? Note { get; set; }

    /// <summary>照片的对象键，换行分隔，最多 3 张。</summary>
    [SugarColumn(IsNullable = true, Length = 1000)]
    public string? PhotoKeys { get; set; }

    /// <summary>登记时的进货价：后台按金额统计用，不给在班店员看。</summary>
    [SugarColumn(IsNullable = true, ColumnDataType = "decimal(18,4)")]
    public decimal? UnitCost { get; set; }

    [SugarColumn(IsNullable = false, ColumnDataType = "datetime2")]
    public DateTime OccurredAtUtc { get; set; }

    /// <summary>登记时间（分店当地时间）。</summary>
    [SugarColumn(IsNullable = false, ColumnDataType = "datetime2")]
    public DateTime EffectiveAt { get; set; }

    [SugarColumn(IsNullable = true, Length = 50)]
    public string? OperatorUserGuid { get; set; }

    [SugarColumn(IsNullable = false, Length = 100)]
    public string OperatorName { get; set; } = string.Empty;

    /// <summary>客户端生成的请求编号：同一次登记重复提交（断网重试、连点）只记一次。套装一次登记几个子项，共用一个编号、一个子项一行。</summary>
    [SugarColumn(IsNullable = false, Length = 50)]
    public string RequestId { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false, Length = 50)]
    public string MovementGuid { get; set; } = string.Empty;

    [SugarColumn(IsNullable = false)]
    public bool IsReversed { get; set; }

    [SugarColumn(IsNullable = true, ColumnDataType = "datetime2")]
    public DateTime? ReversedAtUtc { get; set; }

    [SugarColumn(IsNullable = true, Length = 100)]
    public string? ReversedByName { get; set; }
}

/// <summary>
/// 盘点「差得多」的门槛，按店存在库存设置表（StoreStockSetting）的两个可空列里，空 = 用默认值（<see cref="StoreStockCountDefaults"/>）。
/// 单独一个实体只映射这两列：第 1 批的设置实体不用改，读设置的老路径也不会带上新列。
/// 不要拿它建表：CodeFirst 会把实体里没有的列删掉。
/// </summary>
[SugarTable("StoreStockSetting")]
public sealed class StoreStockCountThreshold
{
    [SugarColumn(IsPrimaryKey = true, IsNullable = false, Length = 50)]
    public string StoreCode { get; set; } = string.Empty;

    /// <summary>差几件及以上算「差得多」；空 = 3 件。</summary>
    [SugarColumn(IsNullable = true, ColumnDataType = "decimal(18,2)")]
    public decimal? CountLargeQuantity { get; set; }

    /// <summary>按进货价差多少钱及以上算「差得多」；空 = $20。</summary>
    [SugarColumn(IsNullable = true, ColumnDataType = "decimal(18,2)")]
    public decimal? CountLargeAmount { get; set; }
}

public static class StoreStockCountStatuses
{
    public const int InProgress = 1;
    public const int Submitted = 2;
    public const int Voided = 3;
}

public static class StoreStockUnclaimedStatuses
{
    public const int Pending = 1;

    /// <summary>已经对上商品。只是记下是哪个商品，不改库存；要改数再盘一次那个商品。</summary>
    public const int Claimed = 2;

    /// <summary>看过了，不用处理。</summary>
    public const int Dismissed = 3;
}

/// <summary>盘点「差得多」的默认门槛（方案 3.5）；按店改的值存在 StoreStockSetting 上。</summary>
public static class StoreStockCountDefaults
{
    /// <summary>差 3 件及以上。</summary>
    public const decimal LargeQuantity = 3m;

    /// <summary>或按进货价差 $20 及以上。</summary>
    public const decimal LargeAmount = 20m;
}

/// <summary>自用、损耗、其它出入库的原因；接口和库里都存这些英文代码，页面按代码显示文案。</summary>
public static class StoreStockAdjustReasons
{
    public const string Cleaning = "cleaning";
    public const string Display = "display";
    public const string Office = "office";
    public const string Damaged = "damaged";
    public const string Expired = "expired";
    public const string Stolen = "stolen";
    public const string Gift = "gift";
    public const string NoDocument = "no-document";
    public const string ReturnToSupplier = "return-to-supplier";
    public const string Other = "other";

    /// <summary>每种登记能选哪些原因。</summary>
    public static IReadOnlyList<string> For(int movementType) =>
        movementType switch
        {
            StoreStockMovementTypes.StoreUse => [Cleaning, Display, Office, Other],
            StoreStockMovementTypes.WriteOff => [Damaged, Expired, Stolen, Other],
            StoreStockMovementTypes.OtherIn => [Gift, NoDocument, Other],
            StoreStockMovementTypes.OtherOut => [ReturnToSupplier, Other],
            _ => [],
        };
}

using BlazorApp.Api.Features.StoreInventory.Stocktake;

namespace BlazorApp.Api.Features.StoreInventory;

// 库存接口的返回结构。日期和时间都是分店当地的；一律不带进货价和按进货价算的金额（店员在班时也能看这些接口）。

/// <summary>一个商品、或套装一个子项的库存数字。</summary>
public abstract record StockFiguresDto
{
    /// <summary>counted 实盘 / accumulated 入库累计 / predicted 预测 / none 无库存数据。套装取子项里最不可信的那种。</summary>
    public required string Source { get; init; }

    /// <summary>预测才有：credible 较可信（半年内进货 2 次及以上）/ reference 参考（只有 1 次）。</summary>
    public string? Confidence { get; init; }

    /// <summary>当前库存；没有库存数据为空。</summary>
    public decimal? Quantity { get; init; }

    /// <summary>卖超：实数小于 0，或预测算出来小于 0（显示成 0）。</summary>
    public bool IsOversold { get; init; }

    /// <summary>其中几件销量没分出是哪个子项、按规则先扣的；不为 0 要核对。</summary>
    public decimal UnresolvedSalesQuantity { get; init; }
    public decimal SalesToday { get; init; }
    public decimal Sales28Days { get; init; }
    public decimal AverageDailySales { get; init; }

    /// <summary>还能卖几天；近 28 天没卖过的算不出，为空。</summary>
    public decimal? DaysOfCover { get; init; }
    public DateTime? LastCountedAt { get; init; }
    public DateTime? LastReceivedAt { get; init; }

    /// <summary>最近一次进货几件；套装那一行是几套。</summary>
    public decimal? LastReceivedQuantity { get; init; }
}

/// <summary>一个商品；套装是各子项合计，子项在 Children。</summary>
public sealed record StockItemDto : StockFiguresDto
{
    public required string ProductCode { get; init; }
    public string? ItemNumber { get; init; }
    public string? Barcode { get; init; }
    public string? ProductName { get; init; }
    public string? ProductImage { get; init; }
    public string? SupplierCode { get; init; }
    public string? SupplierName { get; init; }

    /// <summary>几个条码共用这一个库存（一品多码）；只有一个码的、套装都是 1。</summary>
    public int BarcodeCount { get; init; }

    /// <summary>套装折合几套 = 各子项合计 ÷ 子项个数；不是套装为空。</summary>
    public decimal? SetQuantity { get; init; }

    /// <summary>套装里几个子项没货了。</summary>
    public int OutOfStockChildCount { get; init; }

    /// <summary>2 个及以上子项的套装才有。</summary>
    public IReadOnlyList<StockChildDto> Children { get; init; } = [];
}

public sealed record StockChildDto : StockFiguresDto
{
    public required string SetCodeId { get; init; }
    public string? ItemNumber { get; init; }
    public string? Barcode { get; init; }

    /// <summary>false = 子项已停用，数字停在停用那天，不算进合计。</summary>
    public bool IsActive { get; init; } = true;
}

public sealed class StockListQuery
{
    public string? StoreCode { get; set; }
    public string? SupplierCode { get; set; }

    /// <summary>counted / accumulated / predicted / none；不传 = 全部有库存数据的。</summary>
    public string? Source { get; set; }

    /// <summary>low 还能卖不到 7 天 / attention 卖超、待核对 / out 没货；不传 = 全部。</summary>
    public string? Status { get; set; }

    /// <summary>货号、条码、名称；套装子项和多码的码也认。</summary>
    public string? Keyword { get; set; }

    /// <summary>cover 还能卖几天（默认）/ quantity 当前库存 / sales 近 28 天销量 / received 最近入库。</summary>
    public string? Sort { get; set; }
    public bool Descending { get; set; }
    public int Page { get; set; } = 1;
    public int PageSize { get; set; } = 20;
}

/// <param name="StockDate">库存算到哪一天；空 = 刚启用，还没算完。</param>
/// <param name="SalesSyncedAt">销量截至什么时候，页面写「截至 14:30」。</param>
public sealed record StockPageDto(
    string StoreCode,
    DateOnly? StockDate,
    DateTime? SalesSyncedAt,
    IReadOnlyList<StockItemDto> Items,
    int Total,
    int Page,
    int PageSize
);

/// <summary>库存页顶上的几个数，和供应商下拉。</summary>
public sealed record StockSummaryDto
{
    public required string StoreCode { get; init; }
    public DateOnly? StockDate { get; init; }
    public DateTime? SalesSyncedAt { get; init; }

    /// <summary>有库存数据的商品（套装算一个）。</summary>
    public int ProductCount { get; init; }
    public int CountedCount { get; init; }
    public int AccumulatedCount { get; init; }
    public int PredictedCount { get; init; }

    /// <summary>还能卖不到 7 天的，以及其中预测的有几个。</summary>
    public int LowStockCount { get; init; }
    public int LowStockPredictedCount { get; init; }

    /// <summary>卖超，或者有销量没分出子项，要核对。</summary>
    public int AttentionCount { get; init; }

    /// <summary>半年内卖过、但没有库存数据的商品（没有进货记录，也没盘过）。</summary>
    public int UntrackedCount { get; init; }
    public IReadOnlyList<StockSupplierDto> Suppliers { get; init; } = [];
}

public sealed record StockSupplierDto(string SupplierCode, string? SupplierName, int ProductCount);

/// <summary>商品库存页：当前库存、怎么算出来的、有哪些码。</summary>
public sealed record StockDetailDto
{
    public required string StoreCode { get; init; }
    public required string StoreName { get; init; }
    public DateOnly? StockDate { get; init; }
    public DateTime? SalesSyncedAt { get; init; }

    /// <summary>启用日之前的单据只参与预测。</summary>
    public required DateOnly EnabledDate { get; init; }
    public bool IsNewStoreMode { get; init; }
    public required StockItemDto Item { get; init; }

    /// <summary>「怎么算出来的」，一格库存一份：套装每个子项一份，其余商品只有一份（SetCodeId 空串）。</summary>
    public IReadOnlyList<StockExplanationDto> Explanations { get; init; } = [];
}

public sealed record StockExplanationDto(string SetCodeId, IReadOnlyList<StockStepDto> Steps);

/// <param name="Kind">start 新店从 0 开始 / count 盘点，从这一刻起以实盘数为准 / receipt 进货 / sales 卖出 / out 返仓等其它减少。</param>
/// <param name="Through">卖出那一步覆盖到哪天。</param>
/// <param name="Balance">这一步之后的结余，归零之前的数，可能为负。</param>
/// <param name="ResetToZero">这一段卖超了，从 0 接着往后算。</param>
public sealed record StockStepDto(string Kind, DateOnly Date, DateOnly? Through, decimal Quantity, decimal Balance, bool ResetToZero)
{
    /// <summary>盘点那一步才有：实盘数怎么加出来的。</summary>
    public StockCountInfoDto? Count { get; init; }
}

public sealed class StockQueryRequest
{
    public string? StoreCode { get; set; }
    public List<string>? ProductCodes { get; set; }
}

/// <summary>商品查询、订货前台、进货单销量分析按商品取库存。Enabled=false = 这家店没启用库存，页面什么都不显示。</summary>
public sealed record StockQueryResultDto(
    string StoreCode,
    bool Enabled,
    DateOnly? StockDate,
    DateTime? SalesSyncedAt,
    IReadOnlyList<StockItemDto> Items
);

/// <summary>
/// 流水的一行。销售不在流水表里，是从每日销量并进来的，一天一行；启用日之前的单据也列出来，说明预测用了哪几次进货。
/// 套装不指定子项时按整次操作合计，指定子项时只看那个子项。
/// </summary>
public sealed record StockMovementDto
{
    public required string Id { get; init; }

    /// <summary>
    /// invoice 进货单入库 / order 仓库订单入库 / sale 销售 / unresolved-sale 没分出子项的销售 /
    /// count 盘点 / store-use 自用 / write-off 损耗 / other-in、other-out 其它入库、出库；后面的批次会有 transfer-in、transfer-out。
    /// </summary>
    public required string Kind { get; init; }

    /// <summary>操作的时刻；销售和启用前的单据只有日期，时间是 0 点。</summary>
    public required DateTime At { get; init; }

    /// <summary>从哪天起算；和 At 不是同一天的（超期自动入库按单据日期）才有。</summary>
    public DateOnly? EffectiveDate { get; init; }
    public required decimal Quantity { get; init; }
    public string? DocumentType { get; init; }
    public string? DocumentGuid { get; init; }
    public string? DocumentNo { get; init; }
    public string? SupplierName { get; init; }

    /// <summary>manual / on-sign / overdue。</summary>
    public string? Method { get; init; }
    public string? OperatorName { get; init; }

    /// <summary>撤销产生的反向记录，以及为什么撤销。</summary>
    public bool IsReversal { get; init; }
    public string? Reason { get; init; }
    public string? Note { get; init; }

    /// <summary>这条已经被撤销。</summary>
    public bool IsReversed { get; init; }

    /// <summary>启用日之前的单据：没有入库，只参与预测。</summary>
    public bool IsBeforeEnabled { get; init; }
}

public sealed class StockMovementQuery
{
    public string? StoreCode { get; set; }
    public string? ProductCode { get; set; }

    /// <summary>只看套装的某一个子项；不传 = 整个商品。</summary>
    public string? SetCodeId { get; set; }
    public int Page { get; set; } = 1;
    public int PageSize { get; set; } = 20;
}

public sealed record StockMovementPageDto(IReadOnlyList<StockMovementDto> Items, int Total, int Page, int PageSize);

public sealed class StockTicketQuery
{
    public string? StoreCode { get; set; }
    public string? ProductCode { get; set; }
    public string? SetCodeId { get; set; }

    /// <summary>分店当地的哪一天。</summary>
    public DateOnly? Date { get; set; }
}

/// <summary>某天卖这个商品的小票，一行小票一条；退货数量为负。</summary>
/// <param name="Kind">child 卖的是 SetCodeId 那个子项 / whole 整套 / unresolved 没分出子项；不是套装为空。</param>
public sealed record StockTicketDto(
    string OrderGuid,
    DateTime SoldAt,
    decimal Quantity,
    string? Barcode,
    string? Kind,
    string? SetCodeId,
    string? ItemNumber
);

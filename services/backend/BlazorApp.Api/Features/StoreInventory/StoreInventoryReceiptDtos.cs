namespace BlazorApp.Api.Features.StoreInventory;

public sealed class ReceiveRequest
{
    /// <summary>核对时看到的是哪一版，原样带回明细里的 Version。和现在的对不上（包括没带）就不入库，让人再核对一遍。</summary>
    public string? Version { get; set; }

    /// <summary>改过实收的行；不传、或没列出来的行按单据数量入库。</summary>
    public List<ReceiveLineRequest>? Lines { get; set; }
}

public sealed class UndoReceiptRequest
{
    /// <summary>见 StoreStockUndoReasons。</summary>
    public string? Reason { get; set; }
    public string? Note { get; set; }
}

/// <summary>
/// 一次入库或撤销的结果。LineCount、Quantity 是这次动了几行、库存一共变了多少件（撤销为负；套装按子项件数算）；
/// UnmatchedCount 是还有几行没匹配到商品。
/// </summary>
public sealed record ReceiptOutcomeDto(
    string DocumentType,
    string DocumentGuid,
    string Status,
    int LineCount,
    decimal Quantity,
    int UnmatchedCount
);

/// <summary>入库单据列表的一行。日期和时间都是分店当地的。</summary>
public sealed record ReceiptDocumentDto
{
    /// <summary>invoice = 供应商进货单，order = 仓库订单。</summary>
    public required string DocumentType { get; init; }
    public required string DocumentGuid { get; init; }
    public string? DocumentNo { get; init; }
    public string? SupplierCode { get; init; }
    public string? SupplierName { get; init; }
    public required DateOnly DocumentDate { get; init; }

    /// <summary>pending 待入库 / partial 部分入库 / received 已入库。</summary>
    public required string Status { get; init; }
    public int LineCount { get; init; }
    public decimal Quantity { get; init; }

    /// <summary>还有几行没匹配到商品。</summary>
    public int UnmatchedCount { get; init; }

    /// <summary>已经入了几行、库存一共加了多少件（套装按子项件数算）；撤销就是把这些减回去。</summary>
    public int ReceivedLineCount { get; init; }
    public decimal ReceivedQuantity { get; init; }

    /// <summary>仓库订单装了几箱、签收了几箱；没装箱的为空。</summary>
    public int? CartonCount { get; init; }
    public int? SignedCartonCount { get; init; }

    /// <summary>最近一次入库的时间、方式（manual / on-sign / overdue）和操作人。</summary>
    public DateTime? ReceivedAt { get; init; }
    public string? Method { get; init; }
    public string? OperatorName { get; init; }

    /// <summary>入过库又撤销、现在还没重新入库的：什么时候、为什么撤销。</summary>
    public DateTime? UndoneAt { get; init; }
    public string? UndoReason { get; init; }
    public bool CanReceive { get; init; }
    public bool CanUndo { get; init; }
}

public sealed class ReceiptListQuery
{
    public string? StoreCode { get; set; }

    /// <summary>invoice / order；不传 = 全部。</summary>
    public string? DocumentType { get; set; }

    /// <summary>pending / partial / received；open = 还没入完的（pending 加 partial）；不传 = 全部。</summary>
    public string? Status { get; set; }

    /// <summary>只要今天（分店当地）入过库、没有撤销的，和汇总里的「今天入库」同一个口径。</summary>
    public bool ReceivedToday { get; set; }

    /// <summary>单据日期范围，含两头；不传 = 不限。</summary>
    public DateOnly? From { get; set; }
    public DateOnly? To { get; set; }

    /// <summary>单据号、供应商。</summary>
    public string? Keyword { get; set; }
    public int Page { get; set; } = 1;
    public int PageSize { get; set; } = 20;
}

public sealed record ReceiptDocumentPageDto(IReadOnlyList<ReceiptDocumentDto> Items, int Total, int Page, int PageSize);

/// <summary>入库单据页顶上的几个数。</summary>
public sealed record ReceiptSummaryDto(
    int PendingInvoiceCount,
    int PendingOrderCount,
    int PartialCount,
    decimal ReceivedTodayQuantity,
    int ReceivedTodayInvoiceCount,
    int ReceivedTodayOrderCount,
    int UndoneLast30DaysCount,
    IReadOnlyDictionary<string, int> UndoneLast30DaysByReason
);

/// <summary>「核对实收」页面。Version 点入库时要原样带回来，见 <see cref="ReceiveRequest.Version"/>。</summary>
public sealed record ReceiptDetailDto(ReceiptDocumentDto Document, string StoreCode, string Version, IReadOnlyList<ReceiptLineDto> Lines);

public sealed record ReceiptLineDto
{
    public required string LineGuid { get; init; }

    /// <summary>ready 待入库 / received 已入库 / unmatched 没匹配到商品 / ignored 不用入库（数量 0、无码商品）。</summary>
    public required string State { get; init; }
    public string? ProductCode { get; init; }
    public string? ItemNumber { get; init; }
    public string? Barcode { get; init; }
    public string? ProductName { get; init; }
    public string? ProductImage { get; init; }
    public decimal DocumentQuantity { get; init; }

    /// <summary>已经入过多少；套装看 Children。</summary>
    public decimal ReceivedQuantity { get; init; }

    /// <summary>不改实收、直接点入库时会加多少。</summary>
    public decimal RemainingQuantity { get; init; }

    /// <summary>套装展开的子项；单据行写的是某个子项的码时只有那一个。不是套装为空。</summary>
    public IReadOnlyList<ReceiptLineChildDto> Children { get; init; } = [];
}

public sealed record ReceiptLineChildDto(
    string SetCodeId,
    string? ItemNumber,
    string? Barcode,
    decimal DocumentQuantity,
    decimal ReceivedQuantity,
    decimal RemainingQuantity
);

public sealed class ReceiptStatusesRequest
{
    /// <summary>invoice 或 order。</summary>
    public string? DocumentType { get; set; }
    public List<string>? DocumentGuids { get; set; }
}

/// <summary>
/// 现有的进货单列表、仓库订单列表按页取入库状态。没启用库存的分店、没完成的订单不在结果里，页面照旧什么都不显示。
/// </summary>
public sealed record ReceiptStatusDto
{
    public required string DocumentGuid { get; init; }

    /// <summary>pending / partial / received；before-enabled = 启用日之前的单据，只参与预测，不能入库。</summary>
    public required string Status { get; init; }
    public DateTime? ReceivedAt { get; init; }
    public string? Method { get; init; }
    public string? OperatorName { get; init; }
    public bool CanReceive { get; init; }
    public bool CanUndo { get; init; }
}

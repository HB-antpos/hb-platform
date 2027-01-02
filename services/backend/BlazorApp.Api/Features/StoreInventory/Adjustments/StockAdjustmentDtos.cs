namespace BlazorApp.Api.Features.StoreInventory.Adjustments;

// 自用、损耗、其它入库、其它出库（方案 3.6、3.7）的请求和返回结构。时间是分店当地的。
// 按进货价算的金额（Amount）只给能看进货价的人，靠打卡放行的店员拿不到。

/// <summary>扫到或选中一个商品：登记之前先看它现在有几件。</summary>
public sealed record AdjustmentLookupDto
{
    /// <summary>found / choose-child 套装，要选登记哪个子项 / choose-product 一个码对应几个商品 / not-found 不认识 / not-tracked 无码商品，不管库存。</summary>
    public required string Status { get; init; }

    /// <summary>商品和它现在的库存；没有库存数据的也能登记，只进统计，不改库存。</summary>
    public StockItemDto? Product { get; init; }

    /// <summary>扫到的是套装的哪个子项；不是套装是空串。</summary>
    public string? SetCodeId { get; init; }
    public bool IsCaseCode { get; init; }
    public IReadOnlyList<StockItemDto> Candidates { get; init; } = [];
}

public sealed class CreateAdjustmentRequest
{
    public string? StoreCode { get; set; }

    /// <summary>客户端每次登记生成一个：连点、断网重试，同一个编号只记一次。</summary>
    public string? RequestId { get; set; }

    /// <summary>store-use 自用 / write-off 损耗 / other-in 其它入库 / other-out 其它出库。</summary>
    public string? Kind { get; set; }
    public string? ProductCode { get; set; }

    /// <summary>不是套装的只有一条；套装一个子项一条，没动的子项不用写。</summary>
    public List<AdjustmentItemRequest>? Items { get; set; }

    /// <summary>自用 cleaning/display/office/other；损耗 damaged/expired/stolen/other；其它入库 gift/no-document/other；其它出库 return-to-supplier/other。</summary>
    public string? Reason { get; set; }
    public string? Note { get; set; }

    /// <summary>先传照片拿到的编号，最多 3 张。</summary>
    public List<string>? PhotoKeys { get; set; }
}

public sealed class AdjustmentItemRequest
{
    public string? SetCodeId { get; set; }

    /// <summary>几件，填正数；是加还是减看登记的类型。</summary>
    public decimal Quantity { get; set; }
}

/// <param name="Stock">登记（或撤销）之后这个商品的库存。</param>
public sealed record AdjustmentResultDto(IReadOnlyList<AdjustmentDto> Adjustments, StockItemDto? Stock);

public sealed record AdjustmentDto
{
    public required string AdjustmentGuid { get; init; }
    public required string StoreCode { get; init; }
    public required string Kind { get; init; }
    public required string ProductCode { get; init; }
    public required string SetCodeId { get; init; }
    public string? ItemNumber { get; init; }
    public string? ChildItemNumber { get; init; }
    public string? Barcode { get; init; }
    public string? ProductName { get; init; }
    public string? ProductImage { get; init; }
    public decimal Quantity { get; init; }
    public required string Reason { get; init; }
    public string? Note { get; init; }
    public IReadOnlyList<string> PhotoUrls { get; init; } = [];

    /// <summary>按登记时的进货价算的金额；没录进货价、或没有权限看的为空。</summary>
    public decimal? Amount { get; init; }
    public required DateTime OccurredAt { get; init; }
    public string? OperatorName { get; init; }
    public bool IsReversed { get; init; }
    public DateTime? ReversedAt { get; init; }
    public string? ReversedByName { get; init; }
}

public sealed class AdjustmentQuery
{
    public string? StoreCode { get; set; }

    /// <summary>可以给几个，逗号分开；不传 = 全部。</summary>
    public string? Kinds { get; set; }
    public string? Reason { get; set; }

    /// <summary>登记日期（分店当地）。</summary>
    public DateOnly? From { get; set; }
    public DateOnly? To { get; set; }

    /// <summary>货号、条码、名称。</summary>
    public string? Keyword { get; set; }
    public int Page { get; set; } = 1;
    public int PageSize { get; set; } = 20;
}

public sealed record AdjustmentPageDto(IReadOnlyList<AdjustmentDto> Items, int Total, int Page, int PageSize);

public sealed class AdjustmentSummaryQuery
{
    /// <summary>不传 = 能看的全部已启用库存的店。</summary>
    public string? StoreCode { get; set; }

    /// <summary>不传 = 这个月 1 号到今天。</summary>
    public DateOnly? From { get; set; }
    public DateOnly? To { get; set; }
}

/// <summary>按分店、类型、原因统计，撤销了的不算。一行一种，页面自己按店或按原因合起来。</summary>
public sealed record AdjustmentSummaryDto(DateOnly From, DateOnly To, IReadOnlyList<AdjustmentSummaryRowDto> Rows);

public sealed record AdjustmentSummaryRowDto
{
    public required string StoreCode { get; init; }
    public required string StoreName { get; init; }
    public required string Kind { get; init; }
    public required string Reason { get; init; }

    /// <summary>几笔、共几件。</summary>
    public int Count { get; init; }
    public decimal Quantity { get; init; }

    /// <summary>按登记时的进货价合计；没有权限看的为空。</summary>
    public decimal? Amount { get; init; }

    /// <summary>其中几笔没录进货价，没算进金额。</summary>
    public int MissingCostCount { get; init; }
}

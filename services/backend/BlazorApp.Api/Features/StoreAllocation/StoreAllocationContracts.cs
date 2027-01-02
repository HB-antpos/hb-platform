using System.Text.Json.Serialization;
using BlazorApp.Shared.Helper;

namespace BlazorApp.Api.Features.StoreAllocation;

// 仓库配货（分店库存第 4 批，方案 3.10）的接口结构。日期都是不带时区的日历日期或本地时间，页面原样显示。

/// <summary>仓库配货接口的统一结果：失败时带 HTTP 状态码和错误码，控制器原样映射（与打包、分店库存接口同一套写法）。</summary>
public sealed class StoreAllocationResult<T>
{
    public bool Success { get; private init; }
    public int StatusCode { get; private init; } = 200;
    public string? ErrorCode { get; private init; }
    public string? Message { get; private init; }
    public T? Data { get; private init; }

    public static StoreAllocationResult<T> Ok(T data) => new() { Success = true, Data = data };

    public static StoreAllocationResult<T> Fail(int statusCode, string errorCode, string message) =>
        new() { StatusCode = statusCode, ErrorCode = errorCode, Message = message };
}

public static class StoreAllocationErrorCodes
{
    public const string InvalidRequest = "INVALID_REQUEST";

    /// <summary>还没有一家分店启用库存：这一页没有数据可看，入口不显示，接口也不开。</summary>
    public const string NotAvailable = "ALLOCATION_NOT_AVAILABLE";
    public const string ProductNotFound = "PRODUCT_NOT_FOUND";
    public const string StoreNotFound = "STORE_NOT_FOUND";

    /// <summary>同一个提交号已经用来生成过另一批内容不一样的配货单。</summary>
    public const string RequestIdReused = "ALLOCATION_REQUEST_REUSED";
}

/// <summary>
/// 当前操作人。权限在控制器上按 Warehouse.StoreAllocation 管，这里只记是谁。
/// Name 是给人看的名字（配货记录里显示）；LoginName 是登录名，写进订单的创建人、修改人，和别的仓库订单同一个口径。
/// </summary>
public sealed record StoreAllocationActor(string? UserGuid, string Name, string LoginName);

/// <summary>
/// 矩阵的一列：一家在营业的分店。
/// StockEnabled：这家店启用了库存没有，没启用的整列都是「无库存数据」，只能手填。
/// IsNewStore：新店模式（库存从 0 累加），不给建议量，由总部手填。
/// StockDate：库存算到哪一天；启用了但还没算完为空。
/// </summary>
public sealed record StoreAllocationStoreDto(
    string StoreCode,
    string StoreName,
    bool StockEnabled,
    bool IsNewStore,
    DateOnly? StockDate
);

/// <summary>仓库商品类别，平铺返回，页面自己拼成树。Name 是英文名，ChineseName 没填为空。</summary>
public sealed record StoreAllocationCategoryDto(string CategoryGuid, string Name, string? ChineseName, string? ParentGuid);

/// <summary>
/// 一个货柜。总仓库存没人维护，货柜的到仓日期和数量只作参考。
/// ArrivalDate：实际到仓日期，还没到的是预计日期。Arrived：true = 已经填了实际到仓日期。
/// ContainerNumber：没有「查看完整货柜编号」权限的账号只拿到后 4 位（控制器挂了 MaskContainerNumbers）。
/// </summary>
public sealed record StoreAllocationContainerDto(
    string ContainerCode,
    [property: JsonConverter(typeof(ContainerNumberJsonConverter))] string? ContainerNumber,
    DateOnly ArrivalDate,
    bool Arrived,
    int ProductCount
);

/// <summary>页面打开时要的：有哪些分店、类别、货柜可选。</summary>
public sealed record StoreAllocationOptionsDto(
    IReadOnlyList<StoreAllocationStoreDto> Stores,
    IReadOnlyList<StoreAllocationCategoryDto> Categories,
    IReadOnlyList<StoreAllocationContainerDto> Containers,
    DateOnly Today
);

public sealed class StoreAllocationMatrixQuery
{
    /// <summary>仓库商品类别；选上级类别时连下级一起看。</summary>
    public string? CategoryGuid { get; set; }

    /// <summary>只看这个货柜里的商品。和 ArrivedWithinDays 同时传时以它为准。</summary>
    public string? ContainerCode { get; set; }

    /// <summary>只看近多少天到仓的货柜里的商品；不传 = 不按货柜筛，列出全部仓库商品。</summary>
    public int? ArrivedWithinDays { get; set; }

    /// <summary>货号、条码、名称；套装子项的码也认。</summary>
    public string? Keyword { get; set; }

    /// <summary>true = 仓库已下架（暂停供货）的也列出来：仓库可以把剩下的货配给分店。</summary>
    public bool IncludePaused { get; set; }
    public int Page { get; set; } = 1;
    public int PageSize { get; set; } = 50;
}

/// <summary>某个商品最近一次到仓的货柜。Quantity 是货柜明细上的装柜数量，同一个货柜里有几行的取合计。</summary>
public sealed record StoreAllocationArrivalDto(
    [property: JsonConverter(typeof(ContainerNumberJsonConverter))] string? ContainerNumber,
    DateOnly Date,
    bool Arrived,
    decimal Quantity
);

/// <summary>
/// 矩阵的一格：一个商品在一家店的库存。没有库存数据的格子不返回。
/// 建议配货量不在这里：它要读销量和各店的单据，慢得多，页面拿到矩阵之后另外取（见 <see cref="StoreAllocationSuggestionsDto"/>）。
/// </summary>
public sealed record StoreAllocationCellDto
{
    public required string StoreCode { get; init; }

    /// <summary>counted 实盘 / accumulated 入库累计 / predicted 预测。套装取子项里最不可信的那种。</summary>
    public required string Source { get; init; }

    /// <summary>当前库存；套装是折合的套数（各子项合计 ÷ 子项个数）。</summary>
    public decimal Quantity { get; init; }

    /// <summary>还能卖几天；近 28 天没卖过的算不出，为空。</summary>
    public decimal? DaysOfCover { get; init; }

    /// <summary>近 28 天日均销量；套装是每套日均。</summary>
    public decimal AverageDailySales { get; init; }

    /// <summary>卖超，数字要核对。</summary>
    public bool? IsOversold { get; init; }

    /// <summary>套装里几个子项没货了；不是套装、或者都有货时为空。</summary>
    public int? OutOfStockChildCount { get; init; }
}

/// <summary>矩阵的一行：一个仓库商品。</summary>
public sealed record StoreAllocationItemDto
{
    public required string ProductCode { get; init; }
    public string? ItemNumber { get; init; }
    public string? Barcode { get; init; }
    public string? ProductName { get; init; }
    public string? ProductImage { get; init; }

    /// <summary>2 个及以上子项的套装：数量按套填，库存按套显示，可以展开看每个子项。</summary>
    public bool? IsSet { get; init; }
    public int? ChildCount { get; init; }

    /// <summary>仓库已下架（暂停供货）。</summary>
    public bool? IsPaused { get; init; }

    /// <summary>仓库商品档案里的最小订货量；没填为空。</summary>
    public int? MinOrderQuantity { get; init; }
    public StoreAllocationArrivalDto? Arrival { get; init; }
    public IReadOnlyList<StoreAllocationCellDto> Cells { get; init; } = [];
}

public sealed record StoreAllocationMatrixDto(
    IReadOnlyList<StoreAllocationStoreDto> Stores,
    IReadOnlyList<StoreAllocationItemDto> Items,
    int Total,
    int Page,
    int PageSize
);

public sealed class StoreAllocationSuggestionRequest
{
    /// <summary>要算建议配货量的商品：矩阵当前这一页的商品编码，最多 100 个。</summary>
    public List<string>? ProductCodes { get; set; }
}

/// <summary>
/// 一家店算建议配货量用的天数：仓库在订货设置里的参数，分店单独设过的用分店的。
/// 覆盖天数 = 三个相加，和订货推荐同一个算法。只有算得出建议量的店才有（启用了库存、已经算过、不是新店）。
/// </summary>
public sealed record StoreAllocationSuggestionStoreDto(string StoreCode, int OrderCycleDays, int LeadTimeDays, int SafetyDays)
{
    public int CoverDays => OrderCycleDays + LeadTimeDays + SafetyDays;
}

/// <summary>一个商品生效的最小订货量（总部手工定的 → 历史订货里最常见的 → 仓库档案里的 → 1），建议量按它向上取整。</summary>
public sealed record StoreAllocationSuggestionProductDto(string ProductCode, int MinOrderQuantity);

/// <summary>一格的建议：建议配货量、已经订了还没到的数量、是不是「别店好卖」。没什么可说的格子不返回。</summary>
public sealed record StoreAllocationSuggestionDto
{
    public required string ProductCode { get; init; }
    public required string StoreCode { get; init; }

    /// <summary>
    /// 建议配货量，已按最小订货量向上取整；套装按套。0 = 不用配（库存加上已订未到的够卖，或者只是告诉页面有货在路上）。
    /// 有库存数据的格子 = 预计日均 × 覆盖天数 − 当前库存 − 已订未到；「别店好卖」的格子是首批建议量。
    /// </summary>
    public int Quantity { get; init; }

    /// <summary>预计日均销量（近 28 天和去年同期各占一半）；「别店好卖」的格子这家店没卖过，为空。</summary>
    public decimal? ForecastDailySales { get; init; }

    /// <summary>已订未到：还没发出的仓库订单（含之前生成的配货单）和已发出还没入库的；没有为空。</summary>
    public decimal? OnOrderQuantity { get; init; }

    /// <summary>这家店没有这个商品、别的店好卖（方案 3.9）：Quantity 是首批建议量。</summary>
    public bool? SellsElsewhere { get; init; }

    /// <summary>「别店好卖」时：近 28 天几家店在卖，和在卖的店店均卖多少。</summary>
    public int? SellingStoreCount { get; init; }
    public decimal? AverageStoreSales28Days { get; init; }
}

/// <summary>矩阵一页商品的建议配货量。Stores、Products 里没有的店和商品 = 不给建议量，由总部手填。</summary>
public sealed record StoreAllocationSuggestionsDto(
    IReadOnlyList<StoreAllocationSuggestionStoreDto> Stores,
    IReadOnlyList<StoreAllocationSuggestionProductDto> Products,
    IReadOnlyList<StoreAllocationSuggestionDto> Suggestions
);

/// <summary>套装一个子项在一家店的库存。</summary>
public sealed record StoreAllocationChildCellDto(
    string StoreCode,
    string Source,
    decimal Quantity,
    decimal? DaysOfCover,
    decimal AverageDailySales
);

public sealed record StoreAllocationChildDto(
    string SetCodeId,
    string? ItemNumber,
    string? Barcode,
    IReadOnlyList<StoreAllocationChildCellDto> Cells
);

/// <summary>展开一行套装：各店每个子项还剩多少。</summary>
public sealed record StoreAllocationChildrenDto(string ProductCode, IReadOnlyList<StoreAllocationChildDto> Children);

public sealed class StoreAllocationLineRequest
{
    public string? ProductCode { get; set; }
    public string? StoreCode { get; set; }

    /// <summary>配货数量，正整数；套装按套。</summary>
    public decimal Quantity { get; set; }
}

public sealed class CreateStoreAllocationRequest
{
    /// <summary>防重复提交号：页面每准备一次提交生成一个，重试和连点都带同一个。</summary>
    public string? ClientRequestId { get; set; }

    /// <summary>写进每张配货单的备注（选填，最多 500 字）。</summary>
    public string? Remarks { get; set; }
    public List<StoreAllocationLineRequest>? Lines { get; set; }
}

/// <summary>一批配货里的一张订单。</summary>
public sealed record StoreAllocationOrderDto(
    string StoreCode,
    string? StoreName,
    string OrderGuid,
    string? OrderNo,
    int LineCount,
    decimal Quantity
);

/// <summary>
/// 一次「生成配货单」的结果。
/// Duplicate：true = 这个提交号之前已经生成过，返回的是那一次的订单，这次什么都没建。
/// </summary>
public sealed record StoreAllocationBatchDto(
    string BatchGuid,
    bool Duplicate,
    int StoreCount,
    int LineCount,
    decimal TotalQuantity,
    string CreatedByName,
    DateTime CreatedAtUtc,
    IReadOnlyList<StoreAllocationOrderDto> Orders
);

public sealed record StoreAllocationBatchPageDto(
    IReadOnlyList<StoreAllocationBatchDto> Items,
    int Total,
    int Page,
    int PageSize
);

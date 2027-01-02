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

/// <summary>矩阵的一格：一个商品在一家店的库存。没有库存数据的格子不返回。</summary>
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

    /// <summary>
    /// 建议配货量。留给第 3 批的订货公式（覆盖天数用仓库的配送周期，按最小订货量向上取整）；
    /// 接上之前一律为空，由总部手填。新店和无库存数据的格子永远没有建议量。
    /// </summary>
    public decimal? SuggestedQuantity { get; init; }

    /// <summary>这家店没有这个商品、别的店好卖（方案 3.9），建议配首批。同样留给第 3 批。</summary>
    public bool? SellsElsewhere { get; init; }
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

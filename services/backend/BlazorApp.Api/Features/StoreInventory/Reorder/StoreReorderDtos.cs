using BlazorApp.Shared.Models;

namespace BlazorApp.Api.Features.StoreInventory.Reorder;

// 订货推荐接口的请求和返回。日期和时间都是分店当地的；数量按订货单位（套装是套）。
// 进货价和按进货价算的金额只在 CanSeeCost 时返回：打卡上班的店员也能调这些接口，他们拿到的是空。

/// <summary>当前操作人：分店范围沿用库存的那一份，另加「能不能看进货价」。</summary>
/// <param name="CanSeeCost">正式持有订货推荐权限的人（店长、订货账号、总部）能看；靠打卡上班放行的店员不能。</param>
public sealed record StoreReorderOperator(StoreInventoryOperator Inventory, bool CanSeeCost)
{
    public string Name => Inventory.Name;

    public string UserGuid => Inventory.UserGuid;

    /// <summary>能不能改订货参数、门槛、排除和最小订货量（Inventory.Manage）。</summary>
    public bool CanManage => Inventory.CanManage;
}

/// <summary>接口里的取值都用英文代码（库里存 int），前端按代码显示文案。</summary>
internal static class StoreReorderCodes
{
    public const string Due = "due";
    public const string CanWait = "wait";
    public const string Ordered = "ordered";
    public const string NoStockData = "no-stock";

    public static string Status(int status) =>
        status switch
        {
            StoreReorderStatuses.Due => Due,
            StoreReorderStatuses.CanWait => CanWait,
            StoreReorderStatuses.Ordered => Ordered,
            _ => NoStockData,
        };

    public static int? StatusValue(string? status) =>
        status?.Trim().ToLowerInvariant() switch
        {
            Due => StoreReorderStatuses.Due,
            CanWait => StoreReorderStatuses.CanWait,
            Ordered => StoreReorderStatuses.Ordered,
            NoStockData => StoreReorderStatuses.NoStockData,
            _ => null,
        };

    public static int? ConfidenceValue(string? confidence) =>
        confidence switch
        {
            "credible" => StoreStockConfidences.Credible,
            "reference" => StoreStockConfidences.Reference,
            _ => null,
        };

    public static string OpportunityStatus(int status) =>
        status == StoreReorderOpportunityStatuses.Added ? "added" : "recommended";

    public static string PlacedOrderStatus(int status) =>
        status switch
        {
            StoreReorderPlacedOrderStatuses.Arrived => "arrived",
            StoreReorderPlacedOrderStatuses.Expired => "expired",
            StoreReorderPlacedOrderStatuses.Cancelled => "cancelled",
            _ => "open",
        };

    public static string InnerSource(int source) =>
        source switch
        {
            ProductOrderInnerSources.SupplierInvoice => "invoice",
            ProductOrderInnerSources.WarehouseOrder => "order",
            ProductOrderInnerSources.WarehouseArchive => "archive",
            _ => "none",
        };
}

public static class StoreReorderErrorCodes
{
    /// <summary>库存还没算出来（刚启用），订货推荐要等它。</summary>
    public const string StockNotReady = "REORDER_STOCK_NOT_READY";

    /// <summary>销量全量刷新正在跑，这会儿不重算。</summary>
    public const string SalesRefreshing = "REORDER_SALES_REFRESHING";

    /// <summary>这家店刚重算过，过几分钟才能再点「重新计算」。页面收到后重新取一次总览即可。</summary>
    public const string JustRefreshed = "REORDER_JUST_REFRESHED";

    /// <summary>仓库商品走订货购物车，订单会自动算进已订未到，不用标「已下单」。</summary>
    public const string WarehouseSupplier = "REORDER_WAREHOUSE_SUPPLIER";
    public const string OrderNotFound = "REORDER_ORDER_NOT_FOUND";
    public const string OrderClosed = "REORDER_ORDER_CLOSED";
    public const string OpportunityNotFound = "REORDER_OPPORTUNITY_NOT_FOUND";
    public const string ExclusionNotFound = "REORDER_EXCLUSION_NOT_FOUND";
}

/// <summary>重算没成功的大类。报错原文可能带表名、键值，只留在重算记录和日志里，不给页面。</summary>
public static class StoreReorderFailureKinds
{
    /// <summary>查询超时：多半是数据库正忙，过一会儿会自动再试。</summary>
    public const string Timeout = "timeout";

    /// <summary>别的错误，要看服务器日志。</summary>
    public const string Other = "error";

    public static string Classify(string? message) =>
        message != null
        && (message.Contains("timeout", StringComparison.OrdinalIgnoreCase)
            || message.Contains("timed out", StringComparison.OrdinalIgnoreCase)
            || message.Contains("超时", StringComparison.Ordinal))
            ? Timeout
            : Other;
}

// ---- 分店和总览 ----

public sealed record ReorderStoreDto(string StoreCode, string StoreName, bool IsEnabled);

/// <param name="Stores">当前账号能看的分店；没启用库存的也在里面（IsEnabled = false），页面上不能选。</param>
public sealed record ReorderStoresDto(bool CanManage, bool CanSeeCost, IReadOnlyList<ReorderStoreDto> Stores);

public sealed class ReorderStoreRequest
{
    public string? StoreCode { get; set; }
}

public sealed record ReorderOverviewDto
{
    public required string StoreCode { get; init; }
    public required string StoreName { get; init; }

    /// <summary>这一版是按哪一天算的；空 = 这家店还没算过。</summary>
    public DateOnly? RunDate { get; init; }

    /// <summary>什么时候算完的。</summary>
    public DateTime? CalculatedAt { get; init; }

    /// <summary>这家店当地的今天。RunDate 比它早 = 今天的还没算出来，看到的是之前那一版。</summary>
    public required DateOnly Today { get; init; }

    /// <summary>最近一次重算没成功时的大类（见 <see cref="StoreReorderFailureKinds"/>）；只给能改参数的人看，成功了为空。</summary>
    public string? LastError { get; init; }

    /// <summary>那次没成功的重算是什么时候（分店当地时间）。</summary>
    public DateTime? LastFailedAt { get; init; }
    public bool CanSeeCost { get; init; }
    public bool CanManage { get; init; }
    public int DueCount { get; init; }
    public int CanWaitCount { get; init; }
    public int OrderedCount { get; init; }
    public int NoStockDataCount { get; init; }
    public int OpportunityCount { get; init; }
    public IReadOnlyList<ReorderSupplierDto> Suppliers { get; init; } = [];
}

public sealed record ReorderSupplierDto
{
    public required string SupplierCode { get; init; }
    public string? SupplierName { get; init; }

    /// <summary>仓库（中国货）：走订货购物车，不用标「已下单」。</summary>
    public bool IsWarehouse { get; init; }
    public int DueCount { get; init; }
    public int CanWaitCount { get; init; }
    public int OrderedCount { get; init; }
    public int NoStockDataCount { get; init; }

    /// <summary>别店好卖、本店没有的商品有几个。</summary>
    public int OpportunityCount { get; init; }

    /// <summary>「该订了」的建议订货量合计，和约多少钱。</summary>
    public int DueQuantity { get; init; }
    public decimal? DueAmount { get; init; }

    /// <summary>「该订了」加「可以等」的建议订货量合计，和约多少钱。</summary>
    public int SuggestedQuantity { get; init; }
    public decimal? SuggestedAmount { get; init; }

    /// <summary>最紧的那个商品还能卖几天。</summary>
    public decimal? MinDaysOfCover { get; init; }

    /// <summary>上次进货是哪天（进货单的单据日期 / 仓库订单的出库日期）。</summary>
    public DateOnly? LastReceivedDate { get; init; }

    /// <summary>还在等到货的「已下单」有几笔，最近一笔是哪天下的。</summary>
    public int OpenPlacedOrderCount { get; init; }
    public DateOnly? OpenPlacedOrderDate { get; init; }
    public int OrderCycleDays { get; init; }
    public int LeadTimeDays { get; init; }
    public int SafetyDays { get; init; }
    public int CoverDays { get; init; }

    /// <summary>整单起订金额。</summary>
    public decimal? MinOrderAmount { get; init; }

    /// <summary>这家店单独设过这个供应商的参数。</summary>
    public bool HasStoreOverride { get; init; }
}

// ---- 推荐明细 ----

public sealed class ReorderItemQuery
{
    public string? StoreCode { get; set; }
    public string? SupplierCode { get; set; }

    /// <summary>due 该订了 / wait 可以等 / ordered 已订够了 / no-stock 无库存数据；不传 = 全部。</summary>
    public string? Status { get; set; }

    /// <summary>货号、条码、名称。</summary>
    public string? Keyword { get; set; }

    /// <summary>true = 只要有建议订货量的（该订了、可以等），复制订货清单、加进购物车用。</summary>
    public bool OrderableOnly { get; set; }

    /// <summary>true = 不分页，整张表一次给（导出、复制订货清单、加进购物车用）。</summary>
    public bool All { get; set; }
    public int Page { get; set; } = 1;
    public int PageSize { get; set; } = 50;
}

public sealed record ReorderItemDto
{
    public required string ProductCode { get; init; }
    public string? ItemNumber { get; init; }
    public string? Barcode { get; init; }
    public string? ProductName { get; init; }
    public string? ProductImage { get; init; }
    public required string SupplierCode { get; init; }

    /// <summary>due / wait / ordered / no-stock。</summary>
    public required string Status { get; init; }

    /// <summary>当前库存；无库存数据为空。套装是折合的套数。</summary>
    public decimal? StockQuantity { get; init; }

    /// <summary>counted 实盘 / accumulated 入库累计 / predicted 预测 / none 无库存数据。</summary>
    public required string StockSource { get; init; }
    public string? StockConfidence { get; init; }
    public DateTime? LastCountedAt { get; init; }

    /// <summary>套装有几个子项；不是套装为 0。</summary>
    public int ChildCount { get; init; }

    /// <summary>套装里几个子项没货了。</summary>
    public int OutOfStockChildCount { get; init; }
    public decimal Sales28Days { get; init; }

    /// <summary>去年同期往后 28 天的销量；没有去年的数为空。</summary>
    public decimal? LastYearSales28Days { get; init; }
    public decimal RecentDailySales { get; init; }
    public decimal? LastYearDailySales { get; init; }

    /// <summary>今年同比（0.5–2）。</summary>
    public decimal? YearOverYearRatio { get; init; }
    public decimal ForecastDailySales { get; init; }
    public int CoverDays { get; init; }

    /// <summary>还能卖几天。</summary>
    public decimal? DaysOfCover { get; init; }
    public decimal OnOrderQuantity { get; init; }
    public DateOnly? OnOrderDate { get; init; }
    public decimal TargetQuantity { get; init; }
    public int MinOrderQuantity { get; init; }
    public int SuggestedQuantity { get; init; }
    public decimal? PurchasePrice { get; init; }

    /// <summary>建议订货量 × 进货价。</summary>
    public decimal? SuggestedAmount { get; init; }
    public decimal? RetailPrice { get; init; }
}

/// <param name="SupplierCode">空 = 没按供应商筛（整店导出）。</param>
public sealed record ReorderItemPageDto(
    string StoreCode,
    string? SupplierCode,
    string? SupplierName,
    IReadOnlyList<ReorderItemDto> Items,
    int Total,
    int Page,
    int PageSize
);

// ---- 别店好卖 ----

public sealed record ReorderOpportunityDto
{
    public required string ProductCode { get; init; }
    public string? ItemNumber { get; init; }
    public string? Barcode { get; init; }
    public string? ProductName { get; init; }
    public string? ProductImage { get; init; }
    public required string SupplierCode { get; init; }

    /// <summary>recommended 推荐 / added 已加入订货。</summary>
    public required string Status { get; init; }
    public int SellingStoreCount { get; init; }
    public decimal AverageStoreSales28Days { get; init; }
    public decimal AverageStoreDailySales { get; init; }
    public decimal StoreScaleFactor { get; init; }
    public int CoverDays { get; init; }
    public int MinOrderQuantity { get; init; }
    public int FirstOrderQuantity { get; init; }

    /// <summary>加入订货时定的数量。</summary>
    public int? AddedQuantity { get; init; }

    /// <summary>建档不满一年。</summary>
    public bool IsNewProduct { get; init; }

    /// <summary>去年同期往后 28 天全公司的销量是近 28 天的几成（0.86 = 86%）；没有去年的数为空。</summary>
    public decimal? LastYearForwardRatio { get; init; }
    public decimal? PurchasePrice { get; init; }
    public decimal? FirstOrderAmount { get; init; }
    public decimal? RetailPrice { get; init; }
}

/// <param name="Total">这个供应商一共有几个；Items 先给前面的。</param>
public sealed record ReorderOpportunityListDto(string StoreCode, string SupplierCode, IReadOnlyList<ReorderOpportunityDto> Items, int Total);

public sealed class ReorderOpportunityRequest
{
    public string? StoreCode { get; set; }
    public string? ProductCode { get; set; }

    /// <summary>加入订货的数量；不传 = 首批建议量。</summary>
    public int? Quantity { get; set; }

    /// <summary>点「不要」的原因，可以不填。</summary>
    public string? Reason { get; set; }
}

// ---- 已下单 ----

public sealed class PlaceReorderRequest
{
    public string? StoreCode { get; set; }
    public string? SupplierCode { get; set; }
    public string? Note { get; set; }
    public List<PlaceReorderLine> Lines { get; set; } = [];
}

public sealed class PlaceReorderLine
{
    public string? ProductCode { get; set; }
    public decimal Quantity { get; set; }
}

public sealed record ReorderPlacedOrderDto
{
    public required string PlacedOrderGuid { get; init; }
    public required string SupplierCode { get; init; }
    public string? SupplierName { get; init; }
    public DateOnly PlacedDate { get; init; }

    /// <summary>到这天还没到货就自动失效，不再算已订未到。</summary>
    public DateOnly ExpiresDate { get; init; }

    /// <summary>open 等到货 / arrived 已到货 / expired 30 天没到，已失效 / cancelled 已取消。</summary>
    public required string Status { get; init; }
    public int LineCount { get; init; }
    public decimal TotalQuantity { get; init; }
    public string? Note { get; init; }
    public required string CreatedByName { get; init; }
    public DateTime CreatedAt { get; init; }
    public IReadOnlyList<ReorderPlacedOrderLineDto> Lines { get; init; } = [];
}

public sealed record ReorderPlacedOrderLineDto(
    string ProductCode,
    string? ItemNumber,
    string? Barcode,
    string? ProductName,
    decimal Quantity,
    decimal ArrivedQuantity,
    bool IsOpen
);

// ---- 订货参数（总部） ----

public sealed record ReorderParameterDto(int? OrderCycleDays, int? LeadTimeDays, int? SafetyDays, decimal? MinOrderAmount);

/// <param name="SupplierDefault">这个供应商的默认；没设过的项为空。</param>
/// <param name="StoreOverride">这家店单独设的；没设过的项为空（用供应商的默认）。</param>
/// <param name="Effective">实际生效的。</param>
public sealed record ReorderSettingDto(
    string SupplierCode,
    string? SupplierName,
    string? StoreCode,
    ReorderParameterDto SupplierDefault,
    ReorderParameterDto? StoreOverride,
    ReorderParameterDto Effective
);

public sealed class SaveReorderSettingRequest
{
    public string? SupplierCode { get; set; }

    /// <summary>空 = 改这个供应商的默认；给了分店 = 只改这家店。</summary>
    public string? StoreCode { get; set; }

    // 空 = 不单独设，用上一级的。
    public int? OrderCycleDays { get; set; }
    public int? LeadTimeDays { get; set; }
    public int? SafetyDays { get; set; }
    public decimal? MinOrderAmount { get; set; }
}

public sealed record ReorderThresholdsDto(int MinStores, decimal MinAverageSales, int DismissDays);

public sealed class SaveReorderThresholdsRequest
{
    public int MinStores { get; set; }
    public decimal MinAverageSales { get; set; }
    public int DismissDays { get; set; }
}

// ---- 不要 / 排除 ----

public sealed record ReorderExclusionDto
{
    public required string ExclusionGuid { get; init; }

    /// <summary>空 = 总部排除（全部分店）。</summary>
    public string? StoreCode { get; init; }
    public required string ProductCode { get; init; }
    public string? ItemNumber { get; init; }
    public string? Barcode { get; init; }
    public string? ProductName { get; init; }
    public string? Reason { get; init; }

    /// <summary>到这天为止不再推荐；空 = 一直。</summary>
    public DateOnly? ExpiresDate { get; init; }
    public required string CreatedByName { get; init; }
    public DateTime CreatedAt { get; init; }
}

public sealed class AddReorderExclusionRequest
{
    public string? ProductCode { get; set; }
    public string? Reason { get; set; }
}

// ---- 最小订货量（总部） ----

/// <param name="Source">invoice 进货单 / order 仓库订单。</param>
public sealed record ReorderInnerHistoryDto(int Quantity, int Count, string Source);

public sealed record ReorderInnerDto
{
    public required string ProductCode { get; init; }
    public string? ItemNumber { get; init; }
    public string? Barcode { get; init; }
    public string? ProductName { get; init; }

    /// <summary>生效的最小订货量。</summary>
    public int EffectiveQuantity { get; init; }

    /// <summary>从历史订货里推出来的；没有订货记录为空。</summary>
    public int? HistoryQuantity { get; init; }

    /// <summary>invoice 进货单 / order 仓库订单 / archive 仓库档案 / none。</summary>
    public required string Source { get; init; }

    /// <summary>算进来的订货行一共几行，其中几行是这个数量。</summary>
    public int OrderLineCount { get; init; }
    public int MatchedLineCount { get; init; }

    /// <summary>仓库档案里填的。</summary>
    public int? ArchiveQuantity { get; init; }

    /// <summary>总部手工改的；夜里重算不会改回去。</summary>
    public int? ManualQuantity { get; init; }
    public string? ManualByName { get; init; }
    public DateTime? ManualAt { get; init; }

    /// <summary>每个数量订过几次，次数多的在前。</summary>
    public IReadOnlyList<ReorderInnerHistoryDto> History { get; init; } = [];
}

public sealed class SaveReorderInnerRequest
{
    public string? ProductCode { get; set; }

    /// <summary>空 = 取消手工值，回到算出来的。</summary>
    public int? Quantity { get; set; }
}

public sealed record ReorderInnerMismatchPageDto(IReadOnlyList<ReorderInnerDto> Items, int Total, int Page, int PageSize);

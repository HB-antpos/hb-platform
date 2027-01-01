using System.Text.Json.Serialization;

namespace Hbpos.Contracts.Catalog;

public enum PriceSourceKind
{
    ProductBase = 0,
    StoreRetailPrice = 1,
    ProductSetCode = 2,
    StoreMultiCodeProduct = 3,
    StoreClearancePrice = 4
}

public sealed record StoreDto(
    string StoreCode,
    string StoreName,
    bool IsActive);

public sealed record SellableItemDto(
    string StoreCode,
    string ProductCode,
    string? ReferenceCode,
    string DisplayName,
    string LookupCode,
    string? ItemNumber,
    string? Barcode,
    decimal RetailPrice,
    PriceSourceKind PriceSource,
    string PriceSourceLabel,
    decimal QuantityFactor,
    DateTimeOffset? UpdatedAt,
    string? ProductImage = null,
    decimal? DiscountRate = null,
    bool IsSpecialProduct = false)
{
    /// <summary>
    /// 这个码卖的是套装里的哪个子项；套装 = 2 个及以上子项的商品。收银端显示在商品名下面，上传订单时原样带回。
    /// 不是套装、卖的是整套、或分不出是哪个子项（几个子项共用一个条码、同价花色扫主码）时都没有值。
    /// 这三项不进分页摘要，没有值也不写进 JSON：旧收银端照旧核对得上，没有套装的行下载内容和以前一样。
    /// </summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? SetCodeId { get; init; }

    /// <summary>上面那个子项的货号。</summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? SetItemNumber { get; init; }

    /// <summary>这个码卖的是整套时才有：一套有几个子项，各 1 件。</summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public int? SetChildCount { get; init; }
}

public sealed record SellableItemsResponse(
    string StoreCode,
    DateTimeOffset GeneratedAt,
    IReadOnlyList<SellableItemDto> Items);

/// <summary>
/// Local sync key: StoreCode + LookupCodeNormalized.
/// LookupCode is the actual sale/search code: barcode, item number, multi code, set code, or clearance code.
/// Suggested backend index only: StoreCode + LookupCodeNormalized, no automatic DDL.
/// </summary>
public sealed record CatalogLookupItemDto(
    string StoreCode,
    string ProductCode,
    string? ReferenceCode,
    string DisplayName,
    string LookupCode,
    string LookupCodeNormalized,
    string? ItemNumber,
    string? Barcode,
    decimal RetailPrice,
    PriceSourceKind PriceSource,
    string PriceSourceLabel,
    decimal QuantityFactor,
    DateTimeOffset? UpdatedAt,
    string? RowVersion,
    string? ProductImage = null,
    decimal? DiscountRate = null,
    bool IsSpecialProduct = false)
{
    /// <inheritdoc cref="SellableItemDto.SetCodeId" />
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? SetCodeId { get; init; }

    /// <inheritdoc cref="SellableItemDto.SetItemNumber" />
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? SetItemNumber { get; init; }

    /// <inheritdoc cref="SellableItemDto.SetChildCount" />
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public int? SetChildCount { get; init; }
}

public sealed record CatalogLocalLookupVersionDto(
    string StoreCode,
    string LookupCode,
    string LookupCodeNormalized,
    DateTimeOffset? UpdatedAt,
    string? RowVersion);

public sealed record CatalogCompareRequest(
    string StoreCode,
    IReadOnlyList<CatalogLocalLookupVersionDto> LocalLookups);

/// <summary>
/// Exact delete tombstone for StoreCode + LookupCode/LookupCodeNormalized; never implies store/table clearing.
/// </summary>
public sealed record DeletedLookupDto(
    string StoreCode,
    string LookupCode,
    string LookupCodeNormalized,
    DateTimeOffset? DeletedAt);

public sealed record CatalogCompareResponse(
    string StoreCode,
    DateTimeOffset GeneratedAt,
    IReadOnlyList<CatalogLookupItemDto> UpsertedLookups,
    IReadOnlyList<DeletedLookupDto> DeletedLookups,
    string? NextCursor,
    bool HasMore);

public sealed record CatalogSyncPageResponse(
    string StoreCode,
    DateTimeOffset GeneratedAt,
    string? Cursor,
    IReadOnlyList<CatalogLookupItemDto> Items,
    IReadOnlyList<DeletedLookupDto> DeletedLookups,
    string? NextCursor,
    bool HasMore,
    int TotalCount,
    string CatalogVersion = "",
    string PageChecksum = "",
    string? DownloadLeaseId = null);

/// <summary>
/// 同一门店目录的同步决策：首次、本地快照过期时全量；版本相同无需目录下载；
/// 仅在基准版本仍可读取时才允许使用增量。
/// </summary>
public static class CatalogSyncModes
{
    public const string NoChange = "noChange";
    public const string Delta = "delta";
    public const string Full = "full";
}

public sealed record CatalogSyncPlanResponse(
    string StoreCode,
    DateTimeOffset GeneratedAt,
    string Mode,
    string? BaseCatalogVersion,
    string TargetCatalogVersion,
    int TargetTotal,
    string? DownloadLeaseId = null,
    int? DeltaOperationCount = null);

/// <summary>
/// 一个不可变基准版本到目标版本的增量页。Items 是 upsert，DeletedLookups 是精确删除；
/// 两类操作按 LookupCodeNormalized 合并排序并共同受 cursor/checksum 保护。
/// </summary>
public sealed record CatalogDeltaPageResponse(
    string StoreCode,
    DateTimeOffset GeneratedAt,
    string BaseCatalogVersion,
    string TargetCatalogVersion,
    string? Cursor,
    IReadOnlyList<CatalogLookupItemDto> Items,
    IReadOnlyList<DeletedLookupDto> DeletedLookups,
    string? NextCursor,
    bool HasMore,
    int TargetTotal,
    string PageChecksum,
    string? DownloadLeaseId = null);

public sealed record CatalogPromotionProductDto(
    string ProductCode,
    int UnitWeight);

public sealed record CatalogPromotionRuleDto(
    string PromotionId,
    string Name,
    bool IsExclusive,
    int Priority,
    int ApplyQuantity,
    decimal FixedPrice,
    int? MaxApplicationsPerOrder,
    DateTimeOffset EffectiveStart,
    DateTimeOffset EffectiveEnd,
    DateTimeOffset? UpdatedAt,
    IReadOnlyList<CatalogPromotionProductDto> Products);

public sealed record CatalogPromotionsResponse(
    string StoreCode,
    DateTimeOffset GeneratedAt,
    IReadOnlyList<CatalogPromotionRuleDto> Promotions);

/// <summary>
/// 单码实时查询结果。Item 是目录决胜出的那一条；
/// Candidates 只在这个码有多个可选候选（落到不同商品，或同商品主条码 / 套装码不同价）时才有值，口径与 code-conflicts 相同，
/// 首条即 Item。收银端据此给收银员实际选中的那个商品刷新价格，不能拿 Item 顶替。
/// </summary>
public sealed record CatalogLookupResponse(
    string StoreCode,
    string LookupCode,
    string LookupCodeNormalized,
    bool Found,
    CatalogLookupItemDto? Item,
    IReadOnlyList<CatalogLookupItemDto>? Candidates = null);

public sealed record CatalogSpecialProductMarkRequest(
    string StoreCode,
    string ProductCode,
    bool IsSpecialProduct);

public sealed record CatalogSpecialProductMarkResponse(
    string StoreCode,
    string ProductCode,
    bool IsSpecialProduct,
    DateTimeOffset GeneratedAt,
    IReadOnlyList<CatalogLookupItemDto> Items);

/// <summary>
/// 修改特殊商品的门店零售价（仅在线、仅限已是特殊商品的商品）。
/// RetailPrice 为新的主码零售价，必须大于 0 且最多两位小数。
/// </summary>
public sealed record CatalogSpecialProductPriceRequest(
    string StoreCode,
    string ProductCode,
    decimal RetailPrice);

/// <summary>
/// 改价结果：Items 是该商品改价后的全部查码项（含多码、套码、清货码），客户端据此整体覆盖本地目录。
/// </summary>
public sealed record CatalogSpecialProductPriceResponse(
    string StoreCode,
    string ProductCode,
    decimal RetailPrice,
    DateTimeOffset GeneratedAt,
    IReadOnlyList<CatalogLookupItemDto> Items);

public sealed record CatalogSpecialProductsPageResponse(
    string StoreCode,
    DateTimeOffset GeneratedAt,
    string? Cursor,
    IReadOnlyList<CatalogLookupItemDto> Items,
    string? NextCursor,
    bool HasMore,
    int TotalCount);

/// <summary>
/// 同一查询码对应多个不同商品时的全部候选：每个商品一条，按目录决胜顺序排列，首条即目录中的胜出项。
/// Available=false 表示服务端当前目录尚未算出冲突（例如刚从旧快照恢复），客户端应保留本地已有数据。
/// </summary>
public sealed record CatalogCodeConflictsResponse(
    string StoreCode,
    DateTimeOffset GeneratedAt,
    bool Available,
    IReadOnlyList<CatalogLookupItemDto> Items);

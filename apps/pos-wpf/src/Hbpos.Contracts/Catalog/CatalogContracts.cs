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
    bool IsSpecialProduct = false);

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
    bool IsSpecialProduct = false);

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

/// <summary>
/// 套装（2 个及以上子项的商品）的一个售卖码卖的是什么：哪个子项（SetCodeId、SetItemNumber），或者整套（SetChildCount，每个子项各 1 件）。
/// 三项都没有 = 分不出是哪个子项，收银端不显示。档案里没录货号的子项，SetItemNumber 是它的条码。
/// ReferenceCode 平时没有，按「码 + 商品编码」认就行。只有同一个码、同一个商品有两种卖法时才有（主条码同时是某个子项的条码、两边价格又不同）：
/// 先找引用号和目录行一样的那条，没有再用不带引用号的那条。
/// </summary>
public sealed record CatalogSetCodeDto(
    string LookupCode,
    string ProductCode,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? ReferenceCode = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? SetCodeId = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? SetItemNumber = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] int? SetChildCount = null);

/// <summary>
/// 一家店的套装码清单，整份下发。只给收银端显示子项货号、上传订单时带上子项编号用，和商品目录、取价没有关系。
/// Changed=false 表示和收银端手上那份（请求里的 knownVersion）一样，Items 为空，收银端留着原来的。
/// </summary>
public sealed record CatalogSetCodesResponse(
    string StoreCode,
    string Version,
    bool Changed,
    IReadOnlyList<CatalogSetCodeDto> Items);

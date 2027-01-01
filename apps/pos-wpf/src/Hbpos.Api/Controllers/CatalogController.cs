using System.Diagnostics;
using System.Security.Claims;
using Hbpos.Api.Auth;
using Hbpos.Api.Services;
using Hbpos.Contracts.Catalog;
using Hbpos.Contracts.Common;
using Hbpos.Contracts.Devices;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace Hbpos.Api.Controllers;

[ApiController]
[Route("api/v1/catalog")]
[Authorize]
public sealed class CatalogController(ICatalogService catalogService) : ControllerBase
{
    private const int MaxPageSize = 5000;

    [AllowAnonymous]
    [HttpGet("stores")]
    public async Task<ActionResult<ApiResult<IReadOnlyList<StoreDto>>>> GetStores(
        CancellationToken cancellationToken)
    {
        var stores = await catalogService.GetStoresAsync(cancellationToken);
        return Ok(ApiResult<IReadOnlyList<StoreDto>>.Ok(stores));
    }

    [HttpGet("sellable-items")]
    public async Task<ActionResult<ApiResult<SellableItemsResponse>>> GetSellableItems(
        [FromQuery] string storeCode,
        [FromQuery] DateTimeOffset? since,
        CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(storeCode))
        {
            return BadRequest(ApiResult<SellableItemsResponse>.Fail("STORE_CODE_REQUIRED", "storeCode 不能为空"));
        }

        if (!this.IsDeviceScopeAllowed(storeCode))
        {
            return DeviceAuthorizationExtensions.DeviceScopeForbidden<SellableItemsResponse>("Device is not authorized for this store.");
        }

        SellableItemsResponse? response;
        try
        {
            response = await catalogService.GetSellableItemsAsync(storeCode, since, cancellationToken);
        }
        catch (CatalogCapacityBusyException)
        {
            return StatusCode(StatusCodes.Status503ServiceUnavailable,
                ApiResult<SellableItemsResponse>.Fail("CATALOG_CAPACITY_BUSY", "catalog download capacity is busy"));
        }
        return response is null
            ? NotFound(ApiResult<SellableItemsResponse>.Fail("STORE_NOT_FOUND", "门店不存在或已停用"))
            : Ok(ApiResult<SellableItemsResponse>.Ok(response));
    }

    [HttpGet("sellable-items/page")]
    public async Task<ActionResult<ApiResult<CatalogSyncPageResponse>>> GetSellableItemsPage(
        [FromQuery] string storeCode,
        [FromQuery] DateTimeOffset? since,
        [FromQuery] string? cursor,
        [FromQuery] int pageSize = 500,
        CancellationToken cancellationToken = default,
        [FromQuery] string? catalogVersion = null,
        [FromQuery] int checksumVersion = 1,
        [FromQuery] string? downloadLeaseId = null)
    {
        if (string.IsNullOrWhiteSpace(storeCode))
        {
            return BadRequest(ApiResult<CatalogSyncPageResponse>.Fail("STORE_CODE_REQUIRED", "storeCode is required"));
        }

        if (pageSize <= 0 || pageSize > MaxPageSize)
        {
            return BadRequest(ApiResult<CatalogSyncPageResponse>.Fail("PAGE_SIZE_INVALID", $"pageSize must be between 1 and {MaxPageSize}"));
        }

        if (checksumVersion is not 1 and not 2)
        {
            return BadRequest(ApiResult<CatalogSyncPageResponse>.Fail(
                "CATALOG_CHECKSUM_VERSION_UNSUPPORTED",
                "checksumVersion must be 1 or 2"));
        }

        if (checksumVersion == 2 &&
            !string.IsNullOrWhiteSpace(cursor) &&
            string.IsNullOrWhiteSpace(catalogVersion))
        {
            return BadRequest(ApiResult<CatalogSyncPageResponse>.Fail(
                "CATALOG_VERSION_REQUIRED",
                "catalogVersion is required for checksum v2 continuation pages"));
        }

        if (!this.IsDeviceScopeAllowed(storeCode))
        {
            return DeviceAuthorizationExtensions.DeviceScopeForbidden<CatalogSyncPageResponse>("Device is not authorized for this store.");
        }

        var stopwatch = Stopwatch.StartNew();
        Log($"page request store={storeCode} continuation={!string.IsNullOrWhiteSpace(cursor)} pinned={!string.IsNullOrWhiteSpace(catalogVersion)} pageSize={pageSize} checksumVersion={checksumVersion}");
        CatalogSyncPageResponse? response;
        try
        {
            response = await catalogService.GetSellableItemsPageWithLeaseAsync(
                storeCode,
                since,
                cursor,
                pageSize,
                cancellationToken,
                catalogVersion,
                checksumVersion,
                downloadLeaseId);
        }
        catch (CatalogSnapshotExpiredException)
        {
            stopwatch.Stop();
            Log($"page response store={storeCode} status=409 reason=snapshot-expired elapsedMs={stopwatch.ElapsedMilliseconds}");
            return Conflict(ApiResult<CatalogSyncPageResponse>.Fail(
                "CATALOG_SNAPSHOT_EXPIRED",
                "catalog snapshot expired; restart the download"));
        }
        catch (CatalogCapacityBusyException)
        {
            return StatusCode(StatusCodes.Status503ServiceUnavailable,
                ApiResult<CatalogSyncPageResponse>.Fail("CATALOG_CAPACITY_BUSY", "catalog download capacity is busy"));
        }
        catch (CatalogSnapshotIsolationUnavailableException)
        {
            return StatusCode(StatusCodes.Status503ServiceUnavailable,
                ApiResult<CatalogSyncPageResponse>.Fail(
                    "CATALOG_SNAPSHOT_ISOLATION_UNAVAILABLE",
                    "catalog snapshot isolation is unavailable"));
        }

        stopwatch.Stop();
        Log(response is null
            ? $"page response store={storeCode} status=404 elapsedMs={stopwatch.ElapsedMilliseconds}"
            : $"page response store={response.StoreCode} status=200 items={response.Items.Count} deletedLookups={response.DeletedLookups.Count} hasMore={response.HasMore} continuation={response.NextCursor is not null} elapsedMs={stopwatch.ElapsedMilliseconds}");

        return response is null
            ? NotFound(ApiResult<CatalogSyncPageResponse>.Fail("STORE_NOT_FOUND", "store was not found or inactive"))
            : Ok(ApiResult<CatalogSyncPageResponse>.Ok(response));
    }

    [HttpGet("sync-plan")]
    public async Task<ActionResult<ApiResult<CatalogSyncPlanResponse>>> GetCatalogSyncPlan(
        [FromQuery] string storeCode,
        [FromQuery] string? baseCatalogVersion,
        CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(storeCode))
        {
            return BadRequest(ApiResult<CatalogSyncPlanResponse>.Fail("STORE_CODE_REQUIRED", "storeCode is required"));
        }

        if (!this.IsDeviceScopeAllowed(storeCode))
        {
            return DeviceAuthorizationExtensions.DeviceScopeForbidden<CatalogSyncPlanResponse>("Device is not authorized for this store.");
        }

        CatalogSyncPlanResponse? response;
        try
        {
            response = await catalogService.GetCatalogSyncPlanWithLeaseAsync(
                storeCode,
                baseCatalogVersion,
                cancellationToken);
        }
        catch (CatalogCapacityBusyException)
        {
            return StatusCode(StatusCodes.Status503ServiceUnavailable,
                ApiResult<CatalogSyncPlanResponse>.Fail("CATALOG_CAPACITY_BUSY", "catalog download capacity is busy"));
        }
        catch (CatalogSnapshotIsolationUnavailableException)
        {
            return StatusCode(StatusCodes.Status503ServiceUnavailable,
                ApiResult<CatalogSyncPlanResponse>.Fail(
                    "CATALOG_SNAPSHOT_ISOLATION_UNAVAILABLE",
                    "catalog snapshot isolation is unavailable"));
        }
        return response is null
            ? NotFound(ApiResult<CatalogSyncPlanResponse>.Fail("STORE_NOT_FOUND", "store was not found or inactive"))
            : Ok(ApiResult<CatalogSyncPlanResponse>.Ok(response));
    }

    [HttpGet("delta/page")]
    public async Task<ActionResult<ApiResult<CatalogDeltaPageResponse>>> GetCatalogDeltaPage(
        [FromQuery] string storeCode,
        [FromQuery] string baseCatalogVersion,
        [FromQuery] string targetCatalogVersion,
        [FromQuery] string? cursor,
        [FromQuery] int pageSize = 500,
        CancellationToken cancellationToken = default,
        [FromQuery] string? downloadLeaseId = null)
    {
        if (string.IsNullOrWhiteSpace(storeCode))
        {
            return BadRequest(ApiResult<CatalogDeltaPageResponse>.Fail("STORE_CODE_REQUIRED", "storeCode is required"));
        }

        if (string.IsNullOrWhiteSpace(baseCatalogVersion) || string.IsNullOrWhiteSpace(targetCatalogVersion))
        {
            return BadRequest(ApiResult<CatalogDeltaPageResponse>.Fail(
                "CATALOG_VERSION_REQUIRED",
                "baseCatalogVersion and targetCatalogVersion are required"));
        }

        if (pageSize <= 0 || pageSize > MaxPageSize)
        {
            return BadRequest(ApiResult<CatalogDeltaPageResponse>.Fail("PAGE_SIZE_INVALID", $"pageSize must be between 1 and {MaxPageSize}"));
        }

        if (!this.IsDeviceScopeAllowed(storeCode))
        {
            return DeviceAuthorizationExtensions.DeviceScopeForbidden<CatalogDeltaPageResponse>("Device is not authorized for this store.");
        }

        try
        {
            var response = await catalogService.GetCatalogDeltaPageWithLeaseAsync(
                storeCode,
                baseCatalogVersion,
                targetCatalogVersion,
                cursor,
                pageSize,
                cancellationToken,
                downloadLeaseId);
            return Ok(ApiResult<CatalogDeltaPageResponse>.Ok(response));
        }
        catch (CatalogSnapshotExpiredException)
        {
            // 基准或目标快照任一过期都无法保证 delete 完整性，客户端必须回退全量。
            return Conflict(ApiResult<CatalogDeltaPageResponse>.Fail(
                "CATALOG_SNAPSHOT_EXPIRED",
                "catalog snapshot expired; restart with a full download"));
        }
        catch (CatalogCapacityBusyException)
        {
            return StatusCode(StatusCodes.Status503ServiceUnavailable,
                ApiResult<CatalogDeltaPageResponse>.Fail("CATALOG_CAPACITY_BUSY", "catalog download capacity is busy"));
        }
    }

    [HttpPost("sellable-items/compare")]
    public async Task<ActionResult<ApiResult<CatalogCompareResponse>>> CompareSellableItems(
        [FromBody] CatalogCompareRequest? request,
        CancellationToken cancellationToken)
    {
        if (request is null)
        {
            return BadRequest(ApiResult<CatalogCompareResponse>.Fail("COMPARE_REQUEST_REQUIRED", "request body is required"));
        }

        if (string.IsNullOrWhiteSpace(request.StoreCode))
        {
            return BadRequest(ApiResult<CatalogCompareResponse>.Fail("STORE_CODE_REQUIRED", "storeCode is required"));
        }

        if (!this.IsDeviceScopeAllowed(request.StoreCode))
        {
            return DeviceAuthorizationExtensions.DeviceScopeForbidden<CatalogCompareResponse>("Device is not authorized for this store.");
        }

        var stopwatch = Stopwatch.StartNew();
        Log($"compare request store={request.StoreCode} localLookups={request.LocalLookups.Count}");
        CatalogCompareResponse? response;
        try
        {
            response = await catalogService.CompareSellableItemsAsync(request, cancellationToken);
        }
        catch (CatalogCapacityBusyException)
        {
            return StatusCode(StatusCodes.Status503ServiceUnavailable,
                ApiResult<CatalogCompareResponse>.Fail("CATALOG_CAPACITY_BUSY", "catalog download capacity is busy"));
        }
        stopwatch.Stop();
        Log(response is null
            ? $"compare response store={request.StoreCode} status=404 elapsedMs={stopwatch.ElapsedMilliseconds}"
            : $"compare response store={response.StoreCode} status=200 upsertedLookups={response.UpsertedLookups.Count} deletedLookups={response.DeletedLookups.Count} hasMore={response.HasMore} elapsedMs={stopwatch.ElapsedMilliseconds}");
        return response is null
            ? NotFound(ApiResult<CatalogCompareResponse>.Fail("STORE_NOT_FOUND", "store was not found or inactive"))
            : Ok(ApiResult<CatalogCompareResponse>.Ok(response));
    }

    [HttpGet("promotions")]
    public async Task<ActionResult<ApiResult<CatalogPromotionsResponse>>> GetPromotionRules(
        [FromQuery] string storeCode,
        CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(storeCode))
        {
            return BadRequest(ApiResult<CatalogPromotionsResponse>.Fail("STORE_CODE_REQUIRED", "storeCode is required"));
        }

        if (!this.IsDeviceScopeAllowed(storeCode))
        {
            return DeviceAuthorizationExtensions.DeviceScopeForbidden<CatalogPromotionsResponse>("Device is not authorized for this store.");
        }

        var stopwatch = Stopwatch.StartNew();
        Log($"promotions request store={storeCode}");
        var response = await catalogService.GetPromotionRulesAsync(storeCode, cancellationToken);
        stopwatch.Stop();
        Log(response is null
            ? $"promotions response store={storeCode} status=404 elapsedMs={stopwatch.ElapsedMilliseconds}"
            : $"promotions response store={response.StoreCode} status=200 rules={response.Promotions.Count} elapsedMs={stopwatch.ElapsedMilliseconds}");

        return response is null
            ? NotFound(ApiResult<CatalogPromotionsResponse>.Fail("STORE_NOT_FOUND", "store was not found or inactive"))
            : Ok(ApiResult<CatalogPromotionsResponse>.Ok(response));
    }

    [HttpGet("sellable-items/lookup")]
    public async Task<ActionResult<ApiResult<CatalogLookupResponse>>> LookupSellableItem(
        [FromQuery] string storeCode,
        [FromQuery] string? lookupCode,
        [FromQuery] string? lookupCodeNormalized,
        CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(storeCode))
        {
            return BadRequest(ApiResult<CatalogLookupResponse>.Fail("STORE_CODE_REQUIRED", "storeCode is required"));
        }

        if (string.IsNullOrWhiteSpace(lookupCode) && string.IsNullOrWhiteSpace(lookupCodeNormalized))
        {
            return BadRequest(ApiResult<CatalogLookupResponse>.Fail("LOOKUP_CODE_REQUIRED", "lookupCode or lookupCodeNormalized is required"));
        }

        if (!this.IsDeviceScopeAllowed(storeCode))
        {
            return DeviceAuthorizationExtensions.DeviceScopeForbidden<CatalogLookupResponse>("Device is not authorized for this store.");
        }

        var stopwatch = Stopwatch.StartNew();
        Log($"lookup request store={storeCode} lookupCode={lookupCode ?? "<null>"} lookupCodeNormalized={lookupCodeNormalized ?? "<null>"}");
        var response = await catalogService.LookupSellableItemAsync(
            storeCode,
            lookupCode,
            lookupCodeNormalized,
            cancellationToken);
        stopwatch.Stop();
        Log(response is null
            ? $"lookup response store={storeCode} status=404 elapsedMs={stopwatch.ElapsedMilliseconds}"
            : $"lookup response store={response.StoreCode} status=200 found={response.Found} elapsedMs={stopwatch.ElapsedMilliseconds}");

        return response is null
            ? NotFound(ApiResult<CatalogLookupResponse>.Fail("STORE_NOT_FOUND", "store was not found or inactive"))
            : Ok(ApiResult<CatalogLookupResponse>.Ok(response));
    }

    /// <summary>
    /// 返回同一查询码对应多个不同商品的全部候选，供新版收银端扫码时弹窗选择；目录分页与扫码回查口径不变。
    /// includeSameProductCandidates=true 时再带上"同一商品的主条码 / 套装码撞码且价格不同"的另一条候选；
    /// 不带参数（旧版收银端）保持原口径，因为旧版本地冲突表认不了同商品两条。
    /// </summary>
    [HttpGet("sellable-items/code-conflicts")]
    public async Task<ActionResult<ApiResult<CatalogCodeConflictsResponse>>> GetCodeConflicts(
        [FromQuery] string storeCode,
        CancellationToken cancellationToken,
        [FromQuery] bool includeSameProductCandidates = false)
    {
        if (string.IsNullOrWhiteSpace(storeCode))
        {
            return BadRequest(ApiResult<CatalogCodeConflictsResponse>.Fail("STORE_CODE_REQUIRED", "storeCode is required"));
        }

        if (!this.IsDeviceScopeAllowed(storeCode))
        {
            return DeviceAuthorizationExtensions.DeviceScopeForbidden<CatalogCodeConflictsResponse>("Device is not authorized for this store.");
        }

        var stopwatch = Stopwatch.StartNew();
        Log($"code conflicts request store={storeCode}");
        CatalogCodeConflictsResponse? response;
        try
        {
            response = await catalogService.GetCodeConflictsAsync(storeCode, cancellationToken);
        }
        catch (CatalogCapacityBusyException)
        {
            return StatusCode(StatusCodes.Status503ServiceUnavailable,
                ApiResult<CatalogCodeConflictsResponse>.Fail("CATALOG_CAPACITY_BUSY", "catalog download capacity is busy"));
        }
        stopwatch.Stop();
        Log(response is null
            ? $"code conflicts response store={storeCode} status=404 elapsedMs={stopwatch.ElapsedMilliseconds}"
            : $"code conflicts response store={response.StoreCode} status=200 available={response.Available} items={response.Items.Count} elapsedMs={stopwatch.ElapsedMilliseconds}");

        if (response is null)
        {
            return NotFound(ApiResult<CatalogCodeConflictsResponse>.Fail("STORE_NOT_FOUND", "store was not found or inactive"));
        }

        return Ok(ApiResult<CatalogCodeConflictsResponse>.Ok(
            includeSameProductCandidates ? response : CodeConflictResponseCompat.ToLegacyView(response)));
    }

    /// <summary>
    /// 这家店的套装码清单：哪个码卖的是套装里的哪个子项，哪个码卖的是整套。收银端存一份在本机，只用来显示子项货号
    /// 和上传订单时带上子项编号；拉不到就用上次那份，不影响收银。
    /// 谁来问：Windows 每次同步商品目录时顺带问；大屏和手持的目录只在人手动下载时才刷新，所以它们自己每 30 分钟问一次。
    /// knownVersion 是收银端手上那份的版本，没变就不重发。
    /// </summary>
    [HttpGet("sellable-items/set-codes")]
    public async Task<ActionResult<ApiResult<CatalogSetCodesResponse>>> GetSetCodes(
        [FromQuery] string storeCode,
        [FromServices] IProductSetCatalog productSetCatalog,
        CancellationToken cancellationToken,
        [FromQuery] string? knownVersion = null)
    {
        if (string.IsNullOrWhiteSpace(storeCode))
        {
            return BadRequest(ApiResult<CatalogSetCodesResponse>.Fail("STORE_CODE_REQUIRED", "storeCode is required"));
        }

        if (!this.IsDeviceScopeAllowed(storeCode))
        {
            return DeviceAuthorizationExtensions.DeviceScopeForbidden<CatalogSetCodesResponse>("Device is not authorized for this store.");
        }

        var stopwatch = Stopwatch.StartNew();
        var normalizedStoreCode = storeCode.Trim();
        var sets = await productSetCatalog.GetAsync(normalizedStoreCode, cancellationToken);
        var response = ProductSetCodeList.Create(normalizedStoreCode, sets, knownVersion);
        Log($"set codes response store={normalizedStoreCode} changed={response.Changed} sets={sets.Count} items={response.Items.Count} elapsedMs={stopwatch.ElapsedMilliseconds}");
        return Ok(ApiResult<CatalogSetCodesResponse>.Ok(response));
    }

    [Authorize(Policy = CashierAuthorizationPolicies.SpecialProductsView)]
    [HttpGet("special-products/page")]
    public async Task<ActionResult<ApiResult<CatalogSpecialProductsPageResponse>>> GetSpecialProductsPage(
        [FromQuery] string storeCode,
        [FromQuery] string? cursor,
        [FromQuery] int pageSize = 500,
        CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrWhiteSpace(storeCode))
        {
            return BadRequest(ApiResult<CatalogSpecialProductsPageResponse>.Fail("STORE_CODE_REQUIRED", "storeCode is required"));
        }

        if (pageSize <= 0 || pageSize > MaxPageSize)
        {
            return BadRequest(ApiResult<CatalogSpecialProductsPageResponse>.Fail("PAGE_SIZE_INVALID", $"pageSize must be between 1 and {MaxPageSize}"));
        }

        if (!this.IsDeviceScopeAllowed(storeCode))
        {
            return DeviceAuthorizationExtensions.DeviceScopeForbidden<CatalogSpecialProductsPageResponse>("Device is not authorized for this store.");
        }

        var stopwatch = Stopwatch.StartNew();
        Log($"special products page request store={storeCode} cursor={cursor ?? "<start>"} pageSize={pageSize}");
        CatalogSpecialProductsPageResponse? response;
        try
        {
            response = await catalogService.GetSpecialProductsPageAsync(
                storeCode,
                cursor,
                pageSize,
                cancellationToken);
        }
        catch (CatalogCapacityBusyException)
        {
            return StatusCode(StatusCodes.Status503ServiceUnavailable,
                ApiResult<CatalogSpecialProductsPageResponse>.Fail("CATALOG_CAPACITY_BUSY", "catalog download capacity is busy"));
        }
        stopwatch.Stop();
        Log(response is null
            ? $"special products page response store={storeCode} status=404 elapsedMs={stopwatch.ElapsedMilliseconds}"
            : $"special products page response store={response.StoreCode} status=200 items={response.Items.Count} hasMore={response.HasMore} next={response.NextCursor ?? "<end>"} elapsedMs={stopwatch.ElapsedMilliseconds}");

        return response is null
            ? NotFound(ApiResult<CatalogSpecialProductsPageResponse>.Fail("STORE_NOT_FOUND", "store was not found or inactive"))
            : Ok(ApiResult<CatalogSpecialProductsPageResponse>.Ok(response));
    }

    [Authorize(Policy = CashierAuthorizationPolicies.SpecialProductsManage)]
    [HttpPost("special-products/mark")]
    public async Task<ActionResult<ApiResult<CatalogSpecialProductMarkResponse>>> MarkSpecialProduct(
        [FromBody] CatalogSpecialProductMarkRequest? request,
        CancellationToken cancellationToken)
    {
        if (request is null)
        {
            return BadRequest(ApiResult<CatalogSpecialProductMarkResponse>.Fail("MARK_REQUEST_REQUIRED", "request body is required"));
        }

        if (string.IsNullOrWhiteSpace(request.StoreCode))
        {
            return BadRequest(ApiResult<CatalogSpecialProductMarkResponse>.Fail("STORE_CODE_REQUIRED", "storeCode is required"));
        }

        if (string.IsNullOrWhiteSpace(request.ProductCode))
        {
            return BadRequest(ApiResult<CatalogSpecialProductMarkResponse>.Fail("PRODUCT_CODE_REQUIRED", "productCode is required"));
        }

        if (!this.IsDeviceScopeAllowed(request.StoreCode))
        {
            return DeviceAuthorizationExtensions.DeviceScopeForbidden<CatalogSpecialProductMarkResponse>("Device is not authorized for this store.");
        }

        var updatedBy = User.FindFirstValue(DeviceAuthConstants.DeviceCodeClaim)
            ?? User.Identity?.Name
            ?? "pos-device";
        var stopwatch = Stopwatch.StartNew();
        Log($"special product mark request store={request.StoreCode} product={request.ProductCode} isSpecialProduct={request.IsSpecialProduct}");
        var response = await catalogService.MarkSpecialProductAsync(request, updatedBy, cancellationToken);
        stopwatch.Stop();
        Log(response.Success && response.Response is not null
            ? $"special product mark response store={response.Response.StoreCode} product={response.Response.ProductCode} status=200 isSpecialProduct={response.Response.IsSpecialProduct} items={response.Response.Items.Count} elapsedMs={stopwatch.ElapsedMilliseconds}"
            : $"special product mark response store={request.StoreCode} product={request.ProductCode} status=failed errorCode={response.ErrorCode ?? "<null>"} elapsedMs={stopwatch.ElapsedMilliseconds}");
        if (response.Success && response.Response is not null)
        {
            return Ok(ApiResult<CatalogSpecialProductMarkResponse>.Ok(response.Response));
        }

        var failed = ApiResult<CatalogSpecialProductMarkResponse>.Fail(
            response.ErrorCode ?? "SPECIAL_PRODUCT_MARK_FAILED",
            response.Message ?? "failed to update special product");
        return response.ErrorCode is "STORE_NOT_FOUND" or "PRODUCT_NOT_FOUND"
            ? NotFound(failed)
            : BadRequest(failed);
    }

    /// <summary>修改特殊商品的门店零售价；仅限已是特殊商品的商品，由 WPF 在线调用。</summary>
    [Authorize(Policy = CashierAuthorizationPolicies.SpecialProductsManage)]
    [HttpPost("special-products/price")]
    public async Task<ActionResult<ApiResult<CatalogSpecialProductPriceResponse>>> UpdateSpecialProductPrice(
        [FromBody] CatalogSpecialProductPriceRequest? request,
        CancellationToken cancellationToken)
    {
        if (request is null)
        {
            return BadRequest(ApiResult<CatalogSpecialProductPriceResponse>.Fail("PRICE_REQUEST_REQUIRED", "request body is required"));
        }

        if (string.IsNullOrWhiteSpace(request.StoreCode))
        {
            return BadRequest(ApiResult<CatalogSpecialProductPriceResponse>.Fail("STORE_CODE_REQUIRED", "storeCode is required"));
        }

        if (string.IsNullOrWhiteSpace(request.ProductCode))
        {
            return BadRequest(ApiResult<CatalogSpecialProductPriceResponse>.Fail("PRODUCT_CODE_REQUIRED", "productCode is required"));
        }

        if (!this.IsDeviceScopeAllowed(request.StoreCode))
        {
            return DeviceAuthorizationExtensions.DeviceScopeForbidden<CatalogSpecialProductPriceResponse>("Device is not authorized for this store.");
        }

        var updatedBy = User.FindFirstValue(DeviceAuthConstants.DeviceCodeClaim)
            ?? User.Identity?.Name
            ?? "pos-device";
        var stopwatch = Stopwatch.StartNew();
        Log($"special product price request store={request.StoreCode} product={request.ProductCode} newPrice={request.RetailPrice} actor={updatedBy}");
        var response = await catalogService.UpdateSpecialProductPriceAsync(request, updatedBy, cancellationToken);
        stopwatch.Stop();
        Log(response.Success && response.Response is not null
            ? $"special product price response store={response.Response.StoreCode} product={response.Response.ProductCode} status=200 newPrice={response.Response.RetailPrice} items={response.Response.Items.Count} elapsedMs={stopwatch.ElapsedMilliseconds}"
            : $"special product price response store={request.StoreCode} product={request.ProductCode} status=failed errorCode={response.ErrorCode ?? "<null>"} elapsedMs={stopwatch.ElapsedMilliseconds}");
        if (response.Success && response.Response is not null)
        {
            return Ok(ApiResult<CatalogSpecialProductPriceResponse>.Ok(response.Response));
        }

        var failed = ApiResult<CatalogSpecialProductPriceResponse>.Fail(
            response.ErrorCode ?? "SPECIAL_PRODUCT_PRICE_FAILED",
            response.Message ?? "failed to update special product price");
        return response.ErrorCode is "STORE_NOT_FOUND" or "PRODUCT_NOT_FOUND"
            ? NotFound(failed)
            : BadRequest(failed);
    }

    /// <summary>
    /// 分店级特殊商品分类快照（全部分类 + 当前仍是特殊商品的归属）。实时读库，不走目录缓存。
    /// 没建任何分类的分店返回空列表，客户端据此不显示分类栏。
    /// </summary>
    [Authorize(Policy = CashierAuthorizationPolicies.SpecialProductsView)]
    [HttpGet("special-products/categories")]
    public async Task<ActionResult<ApiResult<CatalogSpecialProductCategoriesResponse>>> GetSpecialProductCategories(
        [FromQuery] string storeCode,
        [FromServices] ISpecialProductCategoryService categoryService,
        CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(storeCode))
        {
            return BadRequest(ApiResult<CatalogSpecialProductCategoriesResponse>.Fail("STORE_CODE_REQUIRED", "storeCode is required"));
        }

        if (!this.IsDeviceScopeAllowed(storeCode))
        {
            return DeviceAuthorizationExtensions.DeviceScopeForbidden<CatalogSpecialProductCategoriesResponse>("Device is not authorized for this store.");
        }

        var response = await categoryService.GetSnapshotAsync(storeCode, cancellationToken);
        return response is null
            ? NotFound(ApiResult<CatalogSpecialProductCategoriesResponse>.Fail("STORE_NOT_FOUND", "store was not found or inactive"))
            : Ok(ApiResult<CatalogSpecialProductCategoriesResponse>.Ok(response));
    }

    /// <summary>把一个特殊商品移到某分类（追加到末尾）或移出分类（CategoryId 为空）；返回最新全量快照。</summary>
    [Authorize(Policy = CashierAuthorizationPolicies.SpecialProductsManage)]
    [HttpPost("special-products/categories/assign")]
    public async Task<ActionResult<ApiResult<CatalogSpecialProductCategoriesResponse>>> AssignSpecialProductCategory(
        [FromBody] CatalogSpecialProductCategoryAssignRequest? request,
        [FromServices] ISpecialProductCategoryService categoryService,
        CancellationToken cancellationToken)
    {
        if (request is null)
        {
            return BadRequest(ApiResult<CatalogSpecialProductCategoriesResponse>.Fail("ASSIGN_REQUEST_REQUIRED", "request body is required"));
        }

        if (string.IsNullOrWhiteSpace(request.StoreCode))
        {
            return BadRequest(ApiResult<CatalogSpecialProductCategoriesResponse>.Fail("STORE_CODE_REQUIRED", "storeCode is required"));
        }

        if (string.IsNullOrWhiteSpace(request.ProductCode))
        {
            return BadRequest(ApiResult<CatalogSpecialProductCategoriesResponse>.Fail("PRODUCT_CODE_REQUIRED", "productCode is required"));
        }

        if (!this.IsDeviceScopeAllowed(request.StoreCode))
        {
            return DeviceAuthorizationExtensions.DeviceScopeForbidden<CatalogSpecialProductCategoriesResponse>("Device is not authorized for this store.");
        }

        var updatedBy = User.FindFirstValue(DeviceAuthConstants.DeviceCodeClaim)
            ?? User.Identity?.Name
            ?? "pos-device";
        Log($"special product category assign request store={request.StoreCode} product={request.ProductCode} category={request.CategoryId ?? "<none>"} actor={updatedBy}");
        var result = await categoryService.AssignAsync(request, updatedBy, cancellationToken);
        return ToCategoryActionResult(result);
    }

    /// <summary>重排某分类内的商品顺序；商品列表必须恰好是该分类当前全部特殊商品的排列，否则 409。</summary>
    [Authorize(Policy = CashierAuthorizationPolicies.SpecialProductsManage)]
    [HttpPost("special-products/categories/order")]
    public async Task<ActionResult<ApiResult<CatalogSpecialProductCategoriesResponse>>> OrderSpecialProductCategory(
        [FromBody] CatalogSpecialProductCategoryOrderRequest? request,
        [FromServices] ISpecialProductCategoryService categoryService,
        CancellationToken cancellationToken)
    {
        if (request is null)
        {
            return BadRequest(ApiResult<CatalogSpecialProductCategoriesResponse>.Fail("ORDER_REQUEST_REQUIRED", "request body is required"));
        }

        if (string.IsNullOrWhiteSpace(request.StoreCode))
        {
            return BadRequest(ApiResult<CatalogSpecialProductCategoriesResponse>.Fail("STORE_CODE_REQUIRED", "storeCode is required"));
        }

        if (string.IsNullOrWhiteSpace(request.CategoryId))
        {
            return BadRequest(ApiResult<CatalogSpecialProductCategoriesResponse>.Fail("CATEGORY_ID_REQUIRED", "categoryId is required"));
        }

        if (request.ProductCodes is null)
        {
            return BadRequest(ApiResult<CatalogSpecialProductCategoriesResponse>.Fail("PRODUCT_CODES_REQUIRED", "productCodes is required"));
        }

        if (!this.IsDeviceScopeAllowed(request.StoreCode))
        {
            return DeviceAuthorizationExtensions.DeviceScopeForbidden<CatalogSpecialProductCategoriesResponse>("Device is not authorized for this store.");
        }

        var updatedBy = User.FindFirstValue(DeviceAuthConstants.DeviceCodeClaim)
            ?? User.Identity?.Name
            ?? "pos-device";
        Log($"special product category order request store={request.StoreCode} category={request.CategoryId} items={request.ProductCodes.Count} actor={updatedBy}");
        var result = await categoryService.ReorderAsync(request, updatedBy, cancellationToken);
        return ToCategoryActionResult(result);
    }

    /// <summary>分类写操作的错误码到 HTTP 状态的映射：不存在 404、顺序冲突 409、其余业务拒绝 400。</summary>
    private ActionResult<ApiResult<CatalogSpecialProductCategoriesResponse>> ToCategoryActionResult(
        SpecialProductCategoryServiceResult result)
    {
        if (result.Success && result.Response is not null)
        {
            return Ok(ApiResult<CatalogSpecialProductCategoriesResponse>.Ok(result.Response));
        }

        var failed = ApiResult<CatalogSpecialProductCategoriesResponse>.Fail(
            result.ErrorCode ?? "SPECIAL_PRODUCT_CATEGORY_FAILED",
            result.Message ?? "failed to update special product category");
        return result.ErrorCode switch
        {
            SpecialProductCategoryErrorCodes.StoreNotFound or SpecialProductCategoryErrorCodes.CategoryNotFound
                => NotFound(failed),
            SpecialProductCategoryErrorCodes.OrderConflict or SpecialProductCategoryErrorCodes.AssignConflict
                => Conflict(failed),
            _ => BadRequest(failed)
        };
    }

    private static void Log(string message)
    {
        Console.WriteLine($"[HBPOS][Api][Catalog] {DateTimeOffset.Now:O} {message}");
    }
}

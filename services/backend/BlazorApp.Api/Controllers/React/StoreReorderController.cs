using BlazorApp.Api.Features.StoreInventory;
using BlazorApp.Api.Features.StoreInventory.Reorder;
using BlazorApp.Shared.Constants;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace BlazorApp.Api.Controllers.React;

/// <summary>
/// 供应商订货推荐（网页后台和员工 App 共用）：各供应商该订什么、订多少，别店好卖、本店没有的商品，
/// 标「已下单」，以及总部用的订货参数、门槛、排除和最小订货量。
/// 能看哪些店由 IStoreReorderAccessService 按账号算出；没启用库存的分店一律返回「还没有启用库存」。
/// 打卡上班的店员也能调：他们拿到的结果里没有进货价和按进货价算的金额。
/// 仓库商品加进订货购物车走现有的购物车接口，这里不重复做。
/// </summary>
[ApiController]
[Route("api/react/v1/store-inventory/reorder")]
[Authorize(Policy = Permissions.Inventory.Reorder)]
public sealed class StoreReorderController(
    IStoreReorderAccessService accessService,
    IStoreReorderQueryService queries,
    IStoreReorderCommandService commands,
    ILogger<StoreReorderController> logger
) : ControllerBase
{
    // ---- 分店和推荐 ----

    /// <summary>当前账号能看哪几家店的订货推荐、各店启用了库存没有。</summary>
    [HttpGet("stores")]
    public Task<IActionResult> GetStores() =>
        RunAsync(nameof(GetStores), async op => StoreInventoryResult<ReorderStoresDto>.Ok(await queries.GetStoresAsync(op)));

    /// <summary>一家店的总览：什么时候算的、各供应商该订几个。</summary>
    [HttpGet("overview")]
    public Task<IActionResult> GetOverview([FromQuery] string? storeCode) =>
        RunAsync(nameof(GetOverview), op => queries.GetOverviewAsync(op, storeCode));

    [HttpGet("items")]
    public Task<IActionResult> GetItems([FromQuery] ReorderItemQuery query) =>
        RunAsync(nameof(GetItems), op => queries.GetItemsAsync(op, query));

    /// <summary>
    /// 现在就把这家店重算一遍。不跟着这次请求取消：算得久时网关会先断开（页面提示「还在算，过一两分钟再回来看」），
    /// 这时要接着算完；跟着取消的话，算得比网关超时还久的分店永远算不出来。
    /// 同一家店同时只算一遍、刚算过不重算，由 RefreshAsync 里的闸管着，不会因此叠着算。
    /// </summary>
    [HttpPost("refresh")]
    public Task<IActionResult> Refresh([FromBody] ReorderStoreRequest request) =>
        RunAsync(
            nameof(Refresh), op => commands.RefreshAsync(op, request.StoreCode, CancellationToken.None), stopsWithRequest: false);

    // ---- 别店好卖、本店没有 ----

    [HttpGet("opportunities")]
    public Task<IActionResult> GetOpportunities([FromQuery] string? storeCode, [FromQuery] string? supplierCode, [FromQuery] int? limit) =>
        RunAsync(nameof(GetOpportunities), op => queries.GetOpportunitiesAsync(op, storeCode, supplierCode, limit));

    [HttpPost("opportunities/add")]
    public Task<IActionResult> AddOpportunity([FromBody] ReorderOpportunityRequest request) =>
        RunAsync(nameof(AddOpportunity), op => commands.AddOpportunityAsync(op, request));

    [HttpPost("opportunities/remove")]
    public Task<IActionResult> RemoveOpportunity([FromBody] ReorderOpportunityRequest request) =>
        RunAsync(nameof(RemoveOpportunity), op => commands.RemoveOpportunityAsync(op, request));

    /// <summary>本店点「不要」。</summary>
    [HttpPost("opportunities/dismiss")]
    public Task<IActionResult> DismissOpportunity([FromBody] ReorderOpportunityRequest request) =>
        RunAsync(nameof(DismissOpportunity), op => commands.DismissOpportunityAsync(op, request));

    // ---- 已下单（澳洲供应商） ----

    [HttpGet("placed-orders")]
    public Task<IActionResult> GetPlacedOrders([FromQuery] string? storeCode, [FromQuery] string? supplierCode) =>
        RunAsync(nameof(GetPlacedOrders), op => queries.GetPlacedOrdersAsync(op, storeCode, supplierCode));

    [HttpPost("placed-orders")]
    public Task<IActionResult> PlaceOrder([FromBody] PlaceReorderRequest request) =>
        RunAsync(nameof(PlaceOrder), op => commands.PlaceOrderAsync(op, request));

    [HttpPost("placed-orders/{placedOrderGuid}/cancel")]
    public Task<IActionResult> CancelPlacedOrder(string placedOrderGuid) =>
        RunAsync(nameof(CancelPlacedOrder), op => commands.CancelPlacedOrderAsync(op, placedOrderGuid));

    // ---- 订货参数和门槛 ----

    [HttpGet("settings")]
    public Task<IActionResult> GetSetting([FromQuery] string? storeCode, [FromQuery] string? supplierCode) =>
        RunAsync(nameof(GetSetting), op => queries.GetSettingAsync(op, storeCode, supplierCode));

    [HttpPut("settings")]
    [Authorize(Policy = Permissions.Inventory.Manage)]
    public Task<IActionResult> SaveSetting([FromBody] SaveReorderSettingRequest request) =>
        RunAsync(nameof(SaveSetting), op => commands.SaveSettingAsync(op, request));

    [HttpGet("opportunity-thresholds")]
    public Task<IActionResult> GetThresholds() =>
        RunAsync(nameof(GetThresholds), async _ => StoreInventoryResult<ReorderThresholdsDto>.Ok(await queries.GetThresholdsAsync()));

    [HttpPut("opportunity-thresholds")]
    [Authorize(Policy = Permissions.Inventory.Manage)]
    public Task<IActionResult> SaveThresholds([FromBody] SaveReorderThresholdsRequest request) =>
        RunAsync(nameof(SaveThresholds), op => commands.SaveThresholdsAsync(op, request));

    // ---- 不要 / 排除 ----

    /// <summary>不传分店 = 总部排除的（要能改参数）；传了分店 = 这家店点过「不要」还没到期的。</summary>
    [HttpGet("exclusions")]
    public Task<IActionResult> GetExclusions([FromQuery] string? storeCode) =>
        RunAsync(nameof(GetExclusions), op => queries.GetExclusionsAsync(op, storeCode));

    /// <summary>总部排除一个商品：所有分店都不再推荐。</summary>
    [HttpPost("exclusions")]
    [Authorize(Policy = Permissions.Inventory.Manage)]
    public Task<IActionResult> AddExclusion([FromBody] AddReorderExclusionRequest request) =>
        RunAsync(nameof(AddExclusion), op => commands.AddExclusionAsync(op, request));

    [HttpPost("exclusions/{exclusionGuid}/revoke")]
    public Task<IActionResult> RevokeExclusion(string exclusionGuid) =>
        RunAsync(nameof(RevokeExclusion), op => commands.RevokeExclusionAsync(op, exclusionGuid));

    // ---- 最小订货量（总部） ----

    /// <summary>一个商品的最小订货量是怎么来的。商品编码走查询参数：编码里可能有斜杠。</summary>
    [HttpGet("inner")]
    [Authorize(Policy = Permissions.Inventory.Manage)]
    public Task<IActionResult> GetInner([FromQuery] string? productCode, CancellationToken cancellationToken) =>
        RunAsync(nameof(GetInner), op => queries.GetInnerAsync(op, productCode, cancellationToken));

    [HttpPut("inner")]
    [Authorize(Policy = Permissions.Inventory.Manage)]
    public Task<IActionResult> SaveInner([FromBody] SaveReorderInnerRequest request, CancellationToken cancellationToken) =>
        RunAsync(nameof(SaveInner), op => commands.SaveInnerAsync(op, request, cancellationToken));

    /// <summary>历史上订的最小数量和仓库档案里填的不一样的商品。</summary>
    [HttpGet("inner/mismatches")]
    [Authorize(Policy = Permissions.Inventory.Manage)]
    public Task<IActionResult> GetInnerMismatches([FromQuery] string? keyword, [FromQuery] int page = 1, [FromQuery] int pageSize = 50) =>
        RunAsync(nameof(GetInnerMismatches), op => queries.GetInnerMismatchesAsync(op, keyword, page, pageSize));

    // stopsWithRequest：这个操作会不会跟着请求一起取消。不会的（重新计算），客户端走了之后出的错照样要进错误日志。
    private async Task<IActionResult> RunAsync<T>(
        string operation, Func<StoreReorderOperator, Task<StoreInventoryResult<T>>> action, bool stopsWithRequest = true)
    {
        try
        {
            var access = await accessService.ResolveAsync(User);
            if (!access.Success)
            {
                return Failure(access);
            }
            var result = await action(access.Data!);
            return result.Success ? Ok(new { success = true, data = result.Data }) : Failure(result);
        }
        catch (Exception) when (stopsWithRequest && HttpContext.RequestAborted.IsCancellationRequested)
        {
            // 客户端自己走了（查到一半关了页面），查询跟着取消：不是服务器出错，不进错误日志。
            return new EmptyResult();
        }
        catch (Exception exception)
        {
            logger.LogError(exception, "订货推荐接口失败: {Operation}", operation);
            return StatusCode(500, new { success = false, message = "服务器内部错误" });
        }
    }

    private ObjectResult Failure<T>(StoreInventoryResult<T> result) =>
        StatusCode(result.StatusCode, new { success = false, errorCode = result.ErrorCode, message = result.Message });
}

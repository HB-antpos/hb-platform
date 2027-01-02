using System.Security.Claims;
using BlazorApp.Api.Features.StoreAllocation;
using BlazorApp.Api.Filters;
using BlazorApp.Api.Utils;
using BlazorApp.Shared.Constants;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace BlazorApp.Api.Controllers.React;

/// <summary>
/// 仓库配货（分店库存第 4 批，方案 3.10）：总部看仓库商品在各店的库存和可卖天数，填数量后给每家店生成一张配货单。
/// 只给有 Warehouse.StoreAllocation 的账号（仓库经理；管理员自动拥有），只在网页后台用。
/// 没有放在 api/react/v1/store-inventory 下面：那一组接口打卡上班的店员也能调，这一组只给总部。
/// 还没有一家分店启用库存时，所有接口都返回 409 ALLOCATION_NOT_AVAILABLE。
/// 返回里的货柜编号按「查看完整货柜编号」权限遮罩（MaskContainerNumbers）：有配货权限不等于能看完整编号。
/// </summary>
[ApiController]
[Route("api/react/v1/store-allocation")]
[Authorize(Policy = Permissions.Warehouse.StoreAllocation)]
[MaskContainerNumbers]
public sealed class StoreAllocationController(
    IStoreAllocationMatrixService matrixService,
    IStoreAllocationSuggestionService suggestionService,
    IStoreAllocationOrderService orderService,
    ILogger<StoreAllocationController> logger
) : ControllerBase
{
    /// <summary>页面打开时要的：分店（矩阵的列）、仓库类别、可选的货柜。</summary>
    [HttpGet("options")]
    public Task<IActionResult> GetOptions() => RunAsync(nameof(GetOptions), matrixService.GetOptionsAsync);

    /// <summary>一页仓库商品和它们在各店的库存。没有库存数据的格子不返回。</summary>
    [HttpGet("matrix")]
    public Task<IActionResult> GetMatrix([FromQuery] StoreAllocationMatrixQuery query) =>
        RunAsync(nameof(GetMatrix), () => matrixService.GetMatrixAsync(query));

    /// <summary>展开一行套装：各店每个子项还剩多少。商品编码走查询参数：编码里可能有斜杠。</summary>
    [HttpGet("matrix/children")]
    public Task<IActionResult> GetChildren([FromQuery] string? productCode) =>
        RunAsync(nameof(GetChildren), () => matrixService.GetChildrenAsync(productCode));

    /// <summary>
    /// 矩阵这一页商品的建议配货量、已订未到和「别店好卖」。和矩阵分开取：这一步要读销量和各店的单据，慢一些，
    /// 页面先把库存显示出来，建议量随后补上；这里出错不影响矩阵，总部照样可以手填。
    /// 用 POST 只是因为一页最多 100 个商品编码放不进网址；只读，不写任何东西。
    /// </summary>
    [HttpPost("matrix/suggestions")]
    public Task<IActionResult> GetSuggestions([FromBody] StoreAllocationSuggestionRequest? request) =>
        RunAsync(nameof(GetSuggestions), () => suggestionService.GetSuggestionsAsync(request, HttpContext.RequestAborted));

    /// <summary>生成配货单：每家店一张已提交的仓库订单。clientRequestId 是防重复提交号，同一个号只生成一批。</summary>
    [HttpPost("orders")]
    public Task<IActionResult> CreateOrders([FromBody] CreateStoreAllocationRequest? request) =>
        RunAsync(nameof(CreateOrders), () => orderService.CreateOrdersAsync(ResolveActor(), request));

    /// <summary>最近生成过的配货单。</summary>
    [HttpGet("batches")]
    public Task<IActionResult> GetBatches([FromQuery] int page = 1, [FromQuery] int pageSize = 20) =>
        RunAsync(nameof(GetBatches), () => orderService.GetBatchesAsync(page, pageSize));

    private StoreAllocationActor ResolveActor()
    {
        var userGuid = User.FindFirst("userId")?.Value
            ?? User.FindFirst(ClaimTypes.NameIdentifier)?.Value
            ?? User.FindFirst("userGuid")?.Value
            ?? User.FindFirst("sub")?.Value;
        userGuid = string.IsNullOrWhiteSpace(userGuid) ? null : userGuid.Trim();
        // 订单上的创建人、修改人沿用仓库订单现有的口径（登录名）；配货记录里显示姓名。
        var loginName = string.IsNullOrWhiteSpace(User.Identity?.Name) ? "System" : User.Identity!.Name!.Trim();
        var name = User.FindFirst("fullName")?.Value;
        if (string.IsNullOrWhiteSpace(name))
        {
            name = loginName;
        }
        return new StoreAllocationActor(userGuid, name.Trim(), loginName);
    }

    private async Task<IActionResult> RunAsync<T>(string operation, Func<Task<StoreAllocationResult<T>>> action)
    {
        try
        {
            var result = await action();
            return result.Success
                ? Ok(new { success = true, data = result.Data })
                : StatusCode(result.StatusCode, new { success = false, errorCode = result.ErrorCode, message = result.Message });
        }
        catch (Exception exception) when (ClientAbortDetector.IsClientAbort(exception, HttpContext.RequestAborted))
        {
            // 页面翻页、换筛选条件时会掐掉还没回来的建议量请求：客户端自己走了，不是服务器出错，不进错误日志。
            return StatusCode(499);
        }
        catch (Exception exception)
        {
            logger.LogError(exception, "仓库配货接口失败: {Operation}", operation);
            return StatusCode(500, new { success = false, message = "服务器内部错误" });
        }
    }
}

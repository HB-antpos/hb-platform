using BlazorApp.Api.Features.StoreInventory;
using BlazorApp.Api.Features.StoreInventory.Adjustments;
using BlazorApp.Shared.Constants;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace BlazorApp.Api.Controllers.React;

/// <summary>
/// 分店库存 · 自用、损耗、其它入库、其它出库的登记、撤销、列表和统计，以及登记和盘点待认领用的照片（网页后台和员工 App 共用）。
/// 登记和撤销要 Inventory.Adjust；金额只给能看进货价的人，在班店员拿不到。
/// </summary>
[ApiController]
[Route("api/react/v1/store-inventory")]
[Authorize(Policy = Permissions.Inventory.View)]
public sealed class StoreStockAdjustmentController(
    IStoreInventoryAccessService accessService,
    IStockAdjustmentService adjustmentService,
    IStoreStockPhotoService photoService,
    ILogger<StoreStockAdjustmentController> logger
) : ControllerBase
{
    [HttpGet("adjustments")]
    public Task<IActionResult> GetAdjustments([FromQuery] AdjustmentQuery query) =>
        RunAsync(nameof(GetAdjustments), op => adjustmentService.GetPageAsync(op, query));

    /// <summary>按分店、类型、原因统计件数和金额。</summary>
    [HttpGet("adjustments/summary")]
    public Task<IActionResult> GetAdjustmentSummary([FromQuery] AdjustmentSummaryQuery query) =>
        RunAsync(nameof(GetAdjustmentSummary), op => adjustmentService.GetSummaryAsync(op, query));

    /// <summary>登记之前认商品、看现在有几件。</summary>
    [HttpGet("adjustments/lookup")]
    public Task<IActionResult> LookupProduct([FromQuery] string? storeCode, [FromQuery] string? code, [FromQuery] string? productCode) =>
        RunAsync(nameof(LookupProduct), op => adjustmentService.LookupAsync(op, storeCode, code, productCode));

    [HttpPost("adjustments")]
    [Authorize(Policy = Permissions.Inventory.Adjust)]
    public Task<IActionResult> CreateAdjustment([FromBody] CreateAdjustmentRequest request) =>
        RunAsync(nameof(CreateAdjustment), op => adjustmentService.CreateAsync(op, request));

    [HttpPost("adjustments/{adjustmentGuid}/undo")]
    [Authorize(Policy = Permissions.Inventory.Adjust)]
    public Task<IActionResult> UndoAdjustment(string adjustmentGuid) =>
        RunAsync(nameof(UndoAdjustment), op => adjustmentService.UndoAsync(op, adjustmentGuid));

    /// <summary>传一张照片（正文就是图片，JPEG、PNG 或 WebP），拿到编号再随登记或待认领一起提交。能盘点或能登记的人才能传。</summary>
    [HttpPost("photos")]
    [RequestSizeLimit(StoreStockPhotoService.MaxUploadBytes)]
    public async Task<IActionResult> UploadPhoto([FromQuery] string? storeCode, CancellationToken cancellationToken)
    {
        using var buffer = new MemoryStream();
        await Request.Body.CopyToAsync(buffer, cancellationToken);
        return await RunAsync(
            nameof(UploadPhoto), op => photoService.UploadAsync(op, storeCode, buffer.ToArray(), cancellationToken));
    }

    private Task<IActionResult> RunAsync<T>(string operation, Func<StoreInventoryOperator, Task<StoreInventoryResult<T>>> action) =>
        StoreInventoryActionRunner.RunAsync(this, accessService, logger, operation, action);
}

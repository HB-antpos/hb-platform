using BlazorApp.Api.Features.StoreInventory;
using BlazorApp.Shared.Constants;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace BlazorApp.Api.Controllers.React;

/// <summary>
/// 分店库存：库存查询、进货单和仓库订单的入库与撤销、各店的库存设置（网页后台和员工 App 共用）。
/// 能看哪些店、能在哪些店入库由 IStoreInventoryAccessService 按账号算出，服务层只认「当前操作人」里的分店。
/// 所有接口都不返回进货价和按进货价算的金额：打卡上班的店员也能调。
/// </summary>
[ApiController]
[Route("api/react/v1/store-inventory")]
[Authorize(Policy = Permissions.Inventory.View)]
public sealed class StoreInventoryController(
    IStoreInventoryAccessService accessService,
    IStoreInventoryStockService stockService,
    IStoreInventoryReceiptQueryService receiptQueryService,
    IStoreInventoryReceiptService receiptService,
    IStoreInventorySettingsService settingsService,
    ILogger<StoreInventoryController> logger
) : ControllerBase
{
    // ---- 设置 ----

    /// <summary>当前账号能碰哪几家店、各店启用了库存没有。别的页面要不要去取库存，也先看它。</summary>
    [HttpGet("settings/stores")]
    public Task<IActionResult> GetStores() =>
        RunAsync(nameof(GetStores), async op => StoreInventoryResult<StoreInventoryStoresDto>.Ok(await settingsService.GetStoresAsync(op)));

    [HttpPut("settings/{storeCode}")]
    [Authorize(Policy = Permissions.Inventory.Manage)]
    public Task<IActionResult> SaveSetting(string storeCode, [FromBody] SaveStoreInventorySettingRequest request) =>
        RunAsync(nameof(SaveSetting), op => settingsService.SaveAsync(op, storeCode, request));

    // ---- 库存 ----

    [HttpGet("stocks")]
    public Task<IActionResult> GetStocks([FromQuery] StockListQuery query) =>
        RunAsync(nameof(GetStocks), op => stockService.GetStocksAsync(op, query));

    [HttpGet("stocks/summary")]
    public Task<IActionResult> GetStockSummary([FromQuery] string? storeCode) =>
        RunAsync(nameof(GetStockSummary), op => stockService.GetSummaryAsync(op, storeCode));

    /// <summary>一个商品的库存和「怎么算出来的」。商品编码走查询参数：编码里可能有斜杠。</summary>
    [HttpGet("stocks/detail")]
    public Task<IActionResult> GetStockDetail([FromQuery] string? storeCode, [FromQuery] string? productCode) =>
        RunAsync(nameof(GetStockDetail), op => stockService.GetDetailAsync(op, storeCode, productCode));

    [HttpGet("stocks/movements")]
    public Task<IActionResult> GetStockMovements([FromQuery] StockMovementQuery query) =>
        RunAsync(nameof(GetStockMovements), op => stockService.GetMovementsAsync(op, query));

    /// <summary>某一天卖这个商品的小票。</summary>
    [HttpGet("stocks/tickets")]
    public Task<IActionResult> GetStockTickets([FromQuery] StockTicketQuery query) =>
        RunAsync(nameof(GetStockTickets), op => stockService.GetTicketsAsync(op, query));

    /// <summary>按商品批量取库存，给商品查询、订货前台、进货单销量分析用。没启用库存的店返回 enabled=false。</summary>
    [HttpPost("stocks/query")]
    public Task<IActionResult> QueryStocks([FromBody] StockQueryRequest request) =>
        RunAsync(nameof(QueryStocks), op => stockService.QueryAsync(op, request));

    // ---- 入库单据 ----

    [HttpGet("receipts")]
    public Task<IActionResult> GetReceipts([FromQuery] ReceiptListQuery query) =>
        RunAsync(nameof(GetReceipts), op => receiptQueryService.GetDocumentsAsync(op, query));

    [HttpGet("receipts/summary")]
    public Task<IActionResult> GetReceiptSummary([FromQuery] string? storeCode) =>
        RunAsync(nameof(GetReceiptSummary), op => receiptQueryService.GetSummaryAsync(op, storeCode));

    /// <summary>现有的进货单列表、仓库订单列表按页取入库状态；没启用库存的分店的单据不返回。</summary>
    [HttpPost("receipts/statuses")]
    public Task<IActionResult> GetReceiptStatuses([FromBody] ReceiptStatusesRequest request) =>
        RunAsync(nameof(GetReceiptStatuses), op => receiptQueryService.GetStatusesAsync(op, request));

    /// <summary>一张单据的明细：单据上多少、入过多少、还能入多少。documentType：invoice 进货单 / order 仓库订单。</summary>
    [HttpGet("receipts/{documentType}/{documentGuid}")]
    public Task<IActionResult> GetReceipt(string documentType, string documentGuid) =>
        RunAsync(nameof(GetReceipt), op => receiptQueryService.GetDetailAsync(op, documentType, documentGuid));

    /// <summary>入库。version 原样带回明细里的那个；不传 lines = 按单据数量全部入库，改过实收的行传实收数量。</summary>
    [HttpPost("receipts/{documentType}/{documentGuid}/receive")]
    [Authorize(Policy = Permissions.Inventory.Receive)]
    public Task<IActionResult> Receive(string documentType, string documentGuid, [FromBody] ReceiveRequest? request) =>
        RunAsync(nameof(Receive), op => receiptService.ReceiveAsync(op, documentType, documentGuid, request ?? new ReceiveRequest()));

    /// <summary>撤销入库：库存按原数减回去，流水里留一条反向的；单据回到「待入库」，改好之后可以再入。</summary>
    [HttpPost("receipts/{documentType}/{documentGuid}/undo")]
    [Authorize(Policy = Permissions.Inventory.Receive)]
    public Task<IActionResult> Undo(string documentType, string documentGuid, [FromBody] UndoReceiptRequest request) =>
        RunAsync(nameof(Undo), op => receiptService.UndoAsync(op, documentType, documentGuid, request));

    private async Task<IActionResult> RunAsync<T>(
        string operation, Func<StoreInventoryOperator, Task<StoreInventoryResult<T>>> action)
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
        catch (Exception exception)
        {
            logger.LogError(exception, "分店库存接口失败: {Operation}", operation);
            return StatusCode(500, new { success = false, message = "服务器内部错误" });
        }
    }

    private ObjectResult Failure<T>(StoreInventoryResult<T> result) =>
        StatusCode(result.StatusCode, new { success = false, errorCode = result.ErrorCode, message = result.Message });
}

using BlazorApp.Api.Features.Packing;
using BlazorApp.Shared.Models;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace BlazorApp.Api.Controllers.React;

/// <summary>
/// 扫码打包：分店和总仓共用。装箱、封箱、组托盘、指定去向、店间调货发出与扫码签收、商品位置查询。
/// 只接受登录账号（要记操作人）。能操作哪些分店 / 总仓由 IPackingAccessService 按账号算出，
/// 服务层只认「当前操作人」里的地点，不会跨店读写。
/// </summary>
[ApiController]
[Route("api/react/v1/packing")]
[Authorize]
public sealed class PackingController(
    IPackingService packingService,
    IPackingAccessService accessService,
    ILogger<PackingController> logger
) : ControllerBase
{
    /// <summary>
    /// 当前账号能操作的地点（分店 / 总仓），界面据此显示分店切换。
    /// side：store = 只要分店（「分店打包」入口）、warehouse = 只要总仓（「仓库打包」入口）；
    /// 不传时返回全部地点（兼容还没拆入口的旧版手机）。IsManager 按返回的这些地点计算；
    /// 能不能重新开箱 / 开托按地点给（owners[].canReopen），界面据此决定显不显示按钮。
    /// </summary>
    [HttpGet("scope")]
    public Task<IActionResult> GetScope([FromQuery] string? side = null) =>
        RunAsync(nameof(GetScope), op =>
        {
            var owners = PackingScopeSides.Filter(op.Owners, side);
            return Task.FromResult(PackingResult<PackingScopeDto>.Ok(new PackingScopeDto
            {
                IsManager = owners.Any(owner => op.IsManagerOf(owner.Code)),
                IsAdmin = op.IsAdmin,
                Owners = owners.Select(owner => new PackingOwnerDto
                {
                    Code = owner.Code,
                    Name = owner.Name,
                    IsWarehouse = owner.IsWarehouse,
                    CanReopen = op.CanReopenAt(owner.Code),
                }).ToList(),
            }));
        });

    // ---- 箱 ----

    /// <summary>
    /// 箱列表；filter：all / packing / stored / outgoing / blank，mine=true 只看自己建的。
    /// 未启用的空箱标只在 filter=blank 里出现（计数在 blankCount），其它筛选与装箱中计数都不含它们。
    /// take 不传取最近更新的 200 只，最多 1000；totalCount 是符合条件的总数。
    /// </summary>
    [HttpGet("cartons")]
    public Task<IActionResult> ListCartons(
        [FromQuery] string? ownerCode,
        [FromQuery] string? filter,
        [FromQuery] string? keyword,
        [FromQuery] bool mine = false,
        [FromQuery] int? take = null
    ) =>
        RunAsync(nameof(ListCartons), op => packingService.ListCartonsAsync(op, ownerCode, filter, keyword, mine, take));

    [HttpPost("cartons")]
    public Task<IActionResult> CreateCarton([FromBody] PackingCreateCartonRequestDto request) =>
        RunAsync(nameof(CreateCarton), op => packingService.CreateCartonAsync(op, request ?? new PackingCreateCartonRequestDto()));

    // ---- 空箱标（批量预打印） ----

    /// <summary>批量创建 1–100 张空箱标（箱号连续、不带订货单）；同一个 clientRequestId 重放返回已有批次（duplicate=true）。</summary>
    [HttpPost("cartons/batch")]
    public Task<IActionResult> CreateCartonBatch([FromBody] PackingCreateBatchRequestDto? request) =>
        RunAsync(nameof(CreateCartonBatch), op => packingService.CreateCartonBatchAsync(op, request ?? new PackingCreateBatchRequestDto()));

    /// <summary>批次列表（按创建时间倒序，limit 默认 20、最大 50）。</summary>
    [HttpGet("batches")]
    public Task<IActionResult> ListBatches([FromQuery] string? ownerCode, [FromQuery] int? limit) =>
        RunAsync(nameof(ListBatches), op => packingService.ListBatchesAsync(op, ownerCode, limit));

    [HttpGet("batches/{batchGuid}")]
    public Task<IActionResult> GetBatch(string batchGuid) =>
        RunAsync(nameof(GetBatch), op => packingService.GetBatchAsync(op, batchGuid.Trim()));

    /// <summary>客户端打印标签后回报：这些箱的打印次数 +1，范围外 / 已作废的箱放进 skipped。</summary>
    [HttpPost("cartons/labels-printed")]
    public Task<IActionResult> MarkLabelsPrinted([FromBody] PackingCartonGuidsRequestDto? request) =>
        RunAsync(nameof(MarkLabelsPrinted), op => packingService.MarkLabelsPrintedAsync(op, request?.CartonGuids));

    /// <summary>只作废「未启用的空箱标」（没商品、没启用、装箱中）；其它箱放进 skipped（NOT_FOUND / NOT_BLANK）。</summary>
    [HttpPost("cartons/void-blank")]
    public Task<IActionResult> VoidBlankCartons([FromBody] PackingCartonGuidsRequestDto? request) =>
        RunAsync(nameof(VoidBlankCartons), op => packingService.VoidBlankCartonsAsync(op, request?.CartonGuids));

    /// <summary>启用空箱标（客户端扫到空箱标时调）；幂等，普通箱直接返回详情。</summary>
    [HttpPost("cartons/{cartonGuid}/activate")]
    public Task<IActionResult> ActivateCarton(string cartonGuid) =>
        RunAsync(nameof(ActivateCarton), op => packingService.ActivateCartonAsync(op, cartonGuid.Trim()));

    [HttpGet("cartons/{cartonGuid}")]
    public Task<IActionResult> GetCarton(string cartonGuid) =>
        RunAsync(nameof(GetCarton), op => packingService.GetCartonAsync(op, cartonGuid.Trim()));

    /// <summary>扫商品进箱；一码多品时返回 409 CODE_AMBIGUOUS 和候选商品，界面选定后带 productCode 重新提交。</summary>
    [HttpPost("cartons/{cartonGuid}/scan")]
    public Task<IActionResult> ScanIntoCarton(string cartonGuid, [FromBody] PackingScanRequestDto request) =>
        RunAsync(nameof(ScanIntoCarton), op => packingService.ScanIntoCartonAsync(op, cartonGuid.Trim(), request ?? new PackingScanRequestDto()));

    /// <summary>
    /// 只查不装：认出扫到的商品，带回它在这只箱里已有多少件。一码多品同样返回 409 CODE_AMBIGUOUS 和候选商品，
    /// 界面选定后带 productCode 重新查。
    /// </summary>
    [HttpGet("cartons/{cartonGuid}/lookup")]
    public Task<IActionResult> LookupForCarton(string cartonGuid, [FromQuery] string? code, [FromQuery] string? productCode) =>
        RunAsync(nameof(LookupForCarton), op => packingService.LookupForCartonAsync(op, cartonGuid.Trim(), code, productCode));

    /// <summary>清空箱内全部商品；箱号、去向、备注保留，箱仍在装箱中。本来就是空箱时什么都不改。</summary>
    [HttpDelete("cartons/{cartonGuid}/items")]
    public Task<IActionResult> ClearCartonItems(string cartonGuid) =>
        RunAsync(nameof(ClearCartonItems), op => packingService.ClearCartonItemsAsync(op, cartonGuid.Trim()));

    /// <summary>直接设置某商品在箱里的总数量；0 表示移除。</summary>
    [HttpPut("cartons/{cartonGuid}/items/{productCode}")]
    public Task<IActionResult> SetCartonItemQuantity(string cartonGuid, string productCode, [FromBody] PackingSetQuantityRequestDto request) =>
        RunAsync(nameof(SetCartonItemQuantity), op =>
            packingService.SetCartonItemQuantityAsync(op, cartonGuid.Trim(), productCode, request?.Quantity ?? 0, request?.SetCodeId));

    [HttpPut("cartons/{cartonGuid}/header")]
    public Task<IActionResult> UpdateCartonHeader(string cartonGuid, [FromBody] PackingCartonHeaderRequestDto request) =>
        RunAsync(nameof(UpdateCartonHeader), op =>
            packingService.UpdateCartonHeaderAsync(op, cartonGuid.Trim(), request ?? new PackingCartonHeaderRequestDto()));

    /// <summary>只改箱备注（封箱后也能改，发出后不能）；传空表示删掉备注。</summary>
    [HttpPut("cartons/{cartonGuid}/remark")]
    public Task<IActionResult> SetCartonRemark(string cartonGuid, [FromBody] PackingRemarkRequestDto? request) =>
        RunAsync(nameof(SetCartonRemark), op => packingService.SetCartonRemarkAsync(op, cartonGuid.Trim(), request?.Remark));

    [HttpPost("cartons/{cartonGuid}/seal")]
    public Task<IActionResult> SealCarton(string cartonGuid, [FromBody] PackingSealRequestDto? request) =>
        RunAsync(nameof(SealCarton), op => packingService.SealCartonAsync(op, cartonGuid.Trim(), request ?? new PackingSealRequestDto()));

    /// <summary>重新开箱：箱号不变，原标签继续有效；分店要店长或有「分店重新开箱」权限，总仓要仓库经理。</summary>
    [HttpPost("cartons/{cartonGuid}/reopen")]
    public Task<IActionResult> ReopenCarton(string cartonGuid) =>
        RunAsync(nameof(ReopenCarton), op => packingService.ReopenCartonAsync(op, cartonGuid.Trim()));

    /// <summary>复制箱：照这只已封箱的箱建 1–20 只一样的新箱，直接已封箱；能打包的人都能用，重放不会重复建。</summary>
    [HttpPost("cartons/{cartonGuid}/copy")]
    public Task<IActionResult> CopyCarton(string cartonGuid, [FromBody] PackingCopyCartonRequestDto? request) =>
        RunAsync(nameof(CopyCarton), op => packingService.CopyCartonAsync(op, cartonGuid.Trim(), request ?? new PackingCopyCartonRequestDto()));

    [HttpPost("cartons/{cartonGuid}/void")]
    public Task<IActionResult> VoidCarton(string cartonGuid) =>
        RunAsync(nameof(VoidCarton), op => packingService.VoidCartonAsync(op, cartonGuid.Trim()));

    [HttpPut("cartons/{cartonGuid}/location")]
    public Task<IActionResult> SetCartonLocation(string cartonGuid, [FromBody] PackingLocationRequestDto? request) =>
        RunAsync(nameof(SetCartonLocation), op => packingService.SetCartonLocationAsync(op, cartonGuid.Trim(), request?.LocationCode));

    /// <summary>发出散箱：去向必须是其他分店或总仓，发出后由对方扫码签收。</summary>
    [HttpPost("cartons/{cartonGuid}/dispatch")]
    public Task<IActionResult> DispatchCarton(string cartonGuid) =>
        RunAsync(nameof(DispatchCarton), op => packingService.DispatchCartonAsync(op, cartonGuid.Trim()));

    /// <summary>签收一只箱（散箱，或托盘上「只签收这一箱」）。</summary>
    [HttpPost("cartons/{cartonGuid}/receive")]
    public Task<IActionResult> ReceiveCarton(string cartonGuid, [FromBody] PackingReceiveCartonRequestDto? request) =>
        RunAsync(nameof(ReceiveCarton), op =>
            packingService.ReceiveCartonAsync(op, cartonGuid.Trim(), request ?? new PackingReceiveCartonRequestDto()));

    /// <summary>撤销发出（散箱）：箱回到已封箱，发出方的库存补回来。只有发出方是开了库存的分店时可用。</summary>
    [HttpPost("cartons/{cartonGuid}/undo-dispatch")]
    public Task<IActionResult> UndoDispatchCarton(string cartonGuid) =>
        RunAsync(nameof(UndoDispatchCarton), op => packingService.UndoDispatchCartonAsync(op, cartonGuid.Trim()));

    /// <summary>撤销签收：箱回到在路上、还给发出方，接收方的库存减回去。只有接收方是开了库存的分店时可用。</summary>
    [HttpPost("cartons/{cartonGuid}/undo-receive")]
    public Task<IActionResult> UndoReceiveCarton(string cartonGuid) =>
        RunAsync(nameof(UndoReceiveCarton), op => packingService.UndoReceiveCartonAsync(op, cartonGuid.Trim()));

    [HttpGet("cartons/{cartonGuid}/events")]
    public Task<IActionResult> ListCartonEvents(string cartonGuid) =>
        RunAsync(nameof(ListCartonEvents), op => packingService.ListEventsAsync(op, PackTargetTypes.Carton, cartonGuid.Trim()));

    // ---- 托盘 ----

    /// <summary>托盘列表；filter：all / building / stored / outgoing。</summary>
    [HttpGet("pallets")]
    public Task<IActionResult> ListPallets([FromQuery] string? ownerCode, [FromQuery] string? filter, [FromQuery] string? keyword) =>
        RunAsync(nameof(ListPallets), op => packingService.ListPalletsAsync(op, ownerCode, filter, keyword));

    [HttpPost("pallets")]
    public Task<IActionResult> CreatePallet([FromBody] PackingCreatePalletRequestDto? request) =>
        RunAsync(nameof(CreatePallet), op => packingService.CreatePalletAsync(op, request ?? new PackingCreatePalletRequestDto()));

    [HttpGet("pallets/{palletGuid}")]
    public Task<IActionResult> GetPallet(string palletGuid) =>
        RunAsync(nameof(GetPallet), op => packingService.GetPalletAsync(op, palletGuid.Trim()));

    /// <summary>扫箱标签把箱放上托盘；去向不一致、箱未封、箱在别的托盘上时返回 409 并带回那只箱。</summary>
    [HttpPost("pallets/{palletGuid}/cartons")]
    public Task<IActionResult> AddCartonToPallet(string palletGuid, [FromBody] PackingAddCartonRequestDto request) =>
        RunAsync(nameof(AddCartonToPallet), op =>
            packingService.AddCartonToPalletAsync(op, palletGuid.Trim(), request ?? new PackingAddCartonRequestDto()));

    [HttpDelete("pallets/{palletGuid}/cartons/{cartonGuid}")]
    public Task<IActionResult> RemoveCartonFromPallet(string palletGuid, string cartonGuid) =>
        RunAsync(nameof(RemoveCartonFromPallet), op => packingService.RemoveCartonFromPalletAsync(op, palletGuid.Trim(), cartonGuid.Trim()));

    [HttpPut("pallets/{palletGuid}/header")]
    public Task<IActionResult> UpdatePalletHeader(string palletGuid, [FromBody] PackingPalletHeaderRequestDto request) =>
        RunAsync(nameof(UpdatePalletHeader), op =>
            packingService.UpdatePalletHeaderAsync(op, palletGuid.Trim(), request ?? new PackingPalletHeaderRequestDto()));

    /// <summary>只改托盘备注（封托后也能改，发出后不能）；传空表示删掉备注。</summary>
    [HttpPut("pallets/{palletGuid}/remark")]
    public Task<IActionResult> SetPalletRemark(string palletGuid, [FromBody] PackingRemarkRequestDto? request) =>
        RunAsync(nameof(SetPalletRemark), op => packingService.SetPalletRemarkAsync(op, palletGuid.Trim(), request?.Remark));

    [HttpPost("pallets/{palletGuid}/seal")]
    public Task<IActionResult> SealPallet(string palletGuid, [FromBody] PackingSealRequestDto? request) =>
        RunAsync(nameof(SealPallet), op => packingService.SealPalletAsync(op, palletGuid.Trim(), request ?? new PackingSealRequestDto()));

    /// <summary>重新开托：托盘号不变；谁能开和重新开箱一样。</summary>
    [HttpPost("pallets/{palletGuid}/reopen")]
    public Task<IActionResult> ReopenPallet(string palletGuid) =>
        RunAsync(nameof(ReopenPallet), op => packingService.ReopenPalletAsync(op, palletGuid.Trim()));

    [HttpPost("pallets/{palletGuid}/void")]
    public Task<IActionResult> VoidPallet(string palletGuid) =>
        RunAsync(nameof(VoidPallet), op => packingService.VoidPalletAsync(op, palletGuid.Trim()));

    [HttpPut("pallets/{palletGuid}/location")]
    public Task<IActionResult> SetPalletLocation(string palletGuid, [FromBody] PackingLocationRequestDto? request) =>
        RunAsync(nameof(SetPalletLocation), op => packingService.SetPalletLocationAsync(op, palletGuid.Trim(), request?.LocationCode));

    /// <summary>发出整个托盘：托盘上的箱一起变成在路上，由对方扫码签收。</summary>
    [HttpPost("pallets/{palletGuid}/dispatch")]
    public Task<IActionResult> DispatchPallet(string palletGuid) =>
        RunAsync(nameof(DispatchPallet), op => packingService.DispatchPalletAsync(op, palletGuid.Trim()));

    /// <summary>
    /// 签收托盘：整托签收必须带实到箱数（和系统记录不一致返回 409 COUNT_MISMATCH）；
    /// 带 cartonGuids 表示只签收这几只箱（逐箱核对）。
    /// </summary>
    [HttpPost("pallets/{palletGuid}/receive")]
    public Task<IActionResult> ReceivePallet(string palletGuid, [FromBody] PackingReceivePalletRequestDto request) =>
        RunAsync(nameof(ReceivePallet), op =>
            packingService.ReceivePalletAsync(op, palletGuid.Trim(), request ?? new PackingReceivePalletRequestDto()));

    /// <summary>撤销整托的发出：托盘和托盘上的箱回到已封，发出方的库存补回来。已经有箱被签收时不能撤销。</summary>
    [HttpPost("pallets/{palletGuid}/undo-dispatch")]
    public Task<IActionResult> UndoDispatchPallet(string palletGuid) =>
        RunAsync(nameof(UndoDispatchPallet), op => packingService.UndoDispatchPalletAsync(op, palletGuid.Trim()));

    /// <summary>撤销整托的签收：托盘和托盘上的箱回到在路上，接收方的库存减回去。</summary>
    [HttpPost("pallets/{palletGuid}/undo-receive")]
    public Task<IActionResult> UndoReceivePallet(string palletGuid) =>
        RunAsync(nameof(UndoReceivePallet), op => packingService.UndoReceivePalletAsync(op, palletGuid.Trim()));

    [HttpGet("pallets/{palletGuid}/events")]
    public Task<IActionResult> ListPalletEvents(string palletGuid) =>
        RunAsync(nameof(ListPalletEvents), op => packingService.ListEventsAsync(op, PackTargetTypes.Pallet, palletGuid.Trim()));

    // ---- 签收 ----

    /// <summary>待签收（发给本地点、还没签完）和最近签收的托盘 / 散箱。</summary>
    [HttpGet("incoming")]
    public Task<IActionResult> ListIncoming([FromQuery] string? ownerCode) =>
        RunAsync(nameof(ListIncoming), op => packingService.ListIncomingAsync(op, ownerCode));

    /// <summary>扫托盘标签或箱标签找到要签收的东西；托盘标签丢了时扫托盘上任意一只箱的标签，同样返回整个托盘。</summary>
    [HttpGet("receive/lookup")]
    public Task<IActionResult> LookupForReceive([FromQuery] string? code) =>
        RunAsync(nameof(LookupForReceive), op => packingService.LookupForReceiveAsync(op, code));

    /// <summary>
    /// 按订单签收（二期）：该订单发给本店的箱（含托盘上的）、签收进度与按商品的订货 / 配货 / 已发对照。
    /// orderRef 可以是 OrderGUID 或订单号（订单条码 HBSO: 后面是订单号）；订货单的分店不在账号的地点范围内时按 404 处理。
    /// </summary>
    [HttpGet("receive/orders/{orderRef}")]
    public Task<IActionResult> GetOrderReceive(string orderRef) =>
        RunAsync(nameof(GetOrderReceive), op => packingService.GetOrderReceiveAsync(op, orderRef.Trim()));

    /// <summary>
    /// 按订单一次签收：必须带实到箱数，和系统记录里「该订单发给本店、还在路上」的箱数不一致返回 409 COUNT_MISMATCH，什么都不签。
    /// 不回写订货单任何字段。
    /// </summary>
    [HttpPost("receive/orders/{orderRef}")]
    public Task<IActionResult> ReceiveOrder(string orderRef, [FromBody] PackingReceiveOrderRequestDto? request) =>
        RunAsync(nameof(ReceiveOrder), op => packingService.ReceiveOrderAsync(op, orderRef.Trim(), request?.ExpectedCartonCount));

    // ---- 扫码识别、位置查询、主数据 ----

    /// <summary>识别扫到的是箱号（BX…）还是托盘号（PL…）；都不是时返回 404，客户端按商品码处理。</summary>
    [HttpGet("resolve")]
    public Task<IActionResult> Resolve([FromQuery] string? code) =>
        RunAsync(nameof(Resolve), op => packingService.ResolveCodeAsync(op, code));

    /// <summary>
    /// 商品位置查询：这个商品在哪些箱 / 托盘 / 位置，各有多少。allStores 只有店长 / 管理员可用。
    /// code 可以是条码、外箱箱码、货号；对应多个商品时带回 candidates，选定后把 productCode 一起传来再查。
    /// </summary>
    [HttpGet("locate")]
    public Task<IActionResult> Locate(
        [FromQuery] string? ownerCode,
        [FromQuery] string? code,
        [FromQuery] bool allStores = false,
        [FromQuery] string? productCode = null
    ) =>
        RunAsync(nameof(Locate), op => packingService.LocateProductAsync(op, ownerCode, code, allStores, productCode));

    [HttpGet("carriers")]
    public Task<IActionResult> ListCarriers([FromQuery] bool includeInactive = false) =>
        RunAsync(nameof(ListCarriers), _ => packingService.ListCarriersAsync(includeInactive));

    [HttpPost("carriers")]
    public Task<IActionResult> CreateCarrier([FromBody] PackingCarrierSaveRequestDto request) =>
        RunAsync(nameof(CreateCarrier), op => packingService.SaveCarrierAsync(op, null, request ?? new PackingCarrierSaveRequestDto()));

    [HttpPut("carriers/{carrierGuid}")]
    public Task<IActionResult> UpdateCarrier(string carrierGuid, [FromBody] PackingCarrierSaveRequestDto request) =>
        RunAsync(nameof(UpdateCarrier), op => packingService.SaveCarrierAsync(op, carrierGuid.Trim(), request ?? new PackingCarrierSaveRequestDto()));

    /// <summary>分店存放位置（总仓返回现有货位）。</summary>
    [HttpGet("locations")]
    public Task<IActionResult> ListLocations([FromQuery] string? ownerCode, [FromQuery] bool includeInactive = false) =>
        RunAsync(nameof(ListLocations), op => packingService.ListLocationsAsync(op, ownerCode, includeInactive));

    [HttpPost("locations")]
    public Task<IActionResult> CreateLocation([FromBody] PackingLocationSaveRequestDto request) =>
        RunAsync(nameof(CreateLocation), op => packingService.SaveLocationAsync(op, null, request ?? new PackingLocationSaveRequestDto()));

    [HttpPut("locations/{locationGuid}")]
    public Task<IActionResult> UpdateLocation(string locationGuid, [FromBody] PackingLocationSaveRequestDto request) =>
        RunAsync(nameof(UpdateLocation), op => packingService.SaveLocationAsync(op, locationGuid.Trim(), request ?? new PackingLocationSaveRequestDto()));

    /// <summary>选「其他分店 / 总仓」时的候选地点：启用的分店（不含发出地点自己）加总仓；店员没有查看分店权限，用这个接口。</summary>
    [HttpGet("destinations")]
    public Task<IActionResult> ListDestinations([FromQuery] string? ownerCode) =>
        RunAsync(nameof(ListDestinations), op => packingService.ListDestinationsAsync(op, ownerCode));

    /// <summary>总仓装箱时选择关联订货单（二期边拣边装用）：只列已提交和配货中的订货单。</summary>
    [HttpGet("orders")]
    public Task<IActionResult> SearchOrders([FromQuery] string? keyword) =>
        RunAsync(nameof(SearchOrders), op => packingService.SearchOrdersAsync(op, keyword));

    private async Task<IActionResult> RunAsync<T>(string operation, Func<PackingOperator, Task<PackingResult<T>>> action)
    {
        try
        {
            var access = await accessService.ResolveAsync(User);
            if (access.Operator == null)
            {
                return StatusCode(access.StatusCode, new { success = false, errorCode = access.ErrorCode, message = access.Message });
            }

            var result = await action(access.Operator);
            if (result.Success)
            {
                return Ok(new { success = true, data = result.Data });
            }

            return StatusCode(
                result.StatusCode,
                new
                {
                    success = false,
                    errorCode = result.ErrorCode,
                    message = result.Message,
                    data = result.Data,
                }
            );
        }
        catch (Exception exception)
        {
            logger.LogError(exception, "扫码打包接口失败: {Operation}", operation);
            return StatusCode(500, new { success = false, message = "服务器内部错误" });
        }
    }
}

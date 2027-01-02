using BlazorApp.Api.Features.StoreInventory;
using BlazorApp.Api.Features.StoreInventory.Stocktake;
using BlazorApp.Shared.Constants;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace BlazorApp.Api.Controllers.React;

/// <summary>
/// 分店库存 · 盘点和预测校验（网页后台和员工 App 共用）。录数量要 Inventory.Count；预测校验、改门槛要 Inventory.Manage。
/// 改盘点区域是「能盘点的人，或管理分店库存的人」，两个权限有一个就行，在服务里判断。
/// 录数量的接口都不返回系统里的库存，差异到「核对」才给。
/// </summary>
[ApiController]
[Route("api/react/v1/store-inventory")]
[Authorize(Policy = Permissions.Inventory.View)]
public sealed class StoreStocktakeController(
    IStoreInventoryAccessService accessService,
    IStocktakeAreaService areaService,
    IStocktakeCountService countService,
    IStocktakeSubmitService submitService,
    IStocktakeQueryService queryService,
    IStockForecastCheckService forecastCheckService,
    ILogger<StoreStocktakeController> logger
) : ControllerBase
{
    // ---- 首页和区域 ----

    /// <summary>区域列表，和页面顶上的几个数。</summary>
    [HttpGet("stocktake/overview")]
    public Task<IActionResult> GetOverview([FromQuery] string? storeCode) =>
        RunAsync(nameof(GetOverview), op => areaService.GetOverviewAsync(op, storeCode));

    [HttpPost("stocktake/areas")]
    public Task<IActionResult> CreateArea([FromBody] SaveStocktakeAreaRequest request) =>
        RunAsync(nameof(CreateArea), op => areaService.CreateAsync(op, request));

    /// <summary>改名、停用、重新启用。</summary>
    [HttpPut("stocktake/areas/{areaGuid}")]
    public Task<IActionResult> UpdateArea(string areaGuid, [FromBody] SaveStocktakeAreaRequest request) =>
        RunAsync(nameof(UpdateArea), op => areaService.UpdateAsync(op, areaGuid, request));

    /// <summary>没盘过的删掉；盘过的改成停用。</summary>
    [HttpDelete("stocktake/areas/{areaGuid}")]
    public Task<IActionResult> RemoveArea(string areaGuid) =>
        RunAsync(nameof(RemoveArea), op => areaService.RemoveAsync(op, areaGuid));

    [HttpPost("stocktake/areas/sort")]
    public Task<IActionResult> SortAreas([FromBody] SortStocktakeAreasRequest request) =>
        RunAsync(nameof(SortAreas), op => areaService.SortAsync(op, request));

    // ---- 盘点单 ----

    [HttpGet("stocktake/counts")]
    public Task<IActionResult> GetCounts([FromQuery] StocktakeCountQuery query) =>
        RunAsync(nameof(GetCounts), op => queryService.GetCountsAsync(op, query));

    /// <summary>开始盘一个区域，已经有没提交的就接着盘；不带区域 = 单品盘点。</summary>
    [HttpPost("stocktake/counts")]
    [Authorize(Policy = Permissions.Inventory.Count)]
    public Task<IActionResult> StartCount([FromBody] StartStocktakeRequest request) =>
        RunAsync(nameof(StartCount), op => countService.StartAsync(op, request));

    [HttpGet("stocktake/counts/{countGuid}")]
    public Task<IActionResult> GetCount(string countGuid) =>
        RunAsync(nameof(GetCount), op => countService.GetAsync(op, countGuid));

    /// <summary>扫到的码是什么商品。</summary>
    [HttpGet("stocktake/counts/{countGuid}/lookup")]
    [Authorize(Policy = Permissions.Inventory.Count)]
    public Task<IActionResult> Lookup(string countGuid, [FromQuery] string? code) =>
        RunAsync(nameof(Lookup), op => countService.LookupAsync(op, countGuid, code));

    /// <summary>录数量，一次一条或断网攒下的一批；同一个录入编号只记一次。</summary>
    [HttpPost("stocktake/counts/{countGuid}/entries")]
    [Authorize(Policy = Permissions.Inventory.Count)]
    public Task<IActionResult> SaveEntries(string countGuid, [FromBody] SaveStocktakeEntriesRequest request) =>
        RunAsync(nameof(SaveEntries), op => countService.SaveEntriesAsync(op, countGuid, request));

    /// <summary>提交前核对：差多少，哪些上次盘到、这次没盘到。</summary>
    [HttpGet("stocktake/counts/{countGuid}/review")]
    [Authorize(Policy = Permissions.Inventory.Count)]
    public Task<IActionResult> Review(string countGuid) =>
        RunAsync(nameof(Review), op => submitService.ReviewAsync(op, countGuid));

    [HttpPost("stocktake/counts/{countGuid}/submit")]
    [Authorize(Policy = Permissions.Inventory.Count)]
    public Task<IActionResult> SubmitCount(string countGuid, [FromBody] SubmitStocktakeRequest request) =>
        RunAsync(nameof(SubmitCount), op => submitService.SubmitAsync(op, countGuid, request));

    [HttpPost("stocktake/counts/{countGuid}/void")]
    [Authorize(Policy = Permissions.Inventory.Count)]
    public Task<IActionResult> VoidCount(string countGuid, [FromBody] VoidStocktakeRequest? request) =>
        RunAsync(nameof(VoidCount), op => submitService.VoidAsync(op, countGuid, request ?? new VoidStocktakeRequest()));

    /// <summary>这一格今天卖过几件。</summary>
    [HttpGet("stocktake/sales-today")]
    public Task<IActionResult> GetSalesToday([FromQuery] string? storeCode, [FromQuery] string? productCode, [FromQuery] string? setCodeId) =>
        RunAsync(nameof(GetSalesToday), op => countService.GetSalesTodayAsync(op, storeCode, productCode, setCodeId));

    // ---- 待认领的码 ----

    [HttpPost("stocktake/counts/{countGuid}/unclaimed")]
    [Authorize(Policy = Permissions.Inventory.Count)]
    public Task<IActionResult> AddUnclaimed(string countGuid, [FromBody] CreateStocktakeUnclaimedRequest request) =>
        RunAsync(nameof(AddUnclaimed), op => countService.AddUnclaimedAsync(op, countGuid, request));

    [HttpGet("stocktake/unclaimed")]
    public Task<IActionResult> GetUnclaimed([FromQuery] StocktakeUnclaimedQuery query) =>
        RunAsync(nameof(GetUnclaimed), op => queryService.GetUnclaimedAsync(op, query));

    /// <summary>认领到一个商品，或标成不用处理。</summary>
    [HttpPost("stocktake/unclaimed/{unclaimedGuid}/resolve")]
    public Task<IActionResult> ResolveUnclaimed(string unclaimedGuid, [FromBody] ResolveStocktakeUnclaimedRequest request) =>
        RunAsync(nameof(ResolveUnclaimed), op => queryService.ResolveUnclaimedAsync(op, unclaimedGuid, request));

    // ---- 「差得多」的门槛、预测校验 ----

    [HttpGet("stocktake/thresholds")]
    public Task<IActionResult> GetThresholds([FromQuery] string? storeCode) =>
        RunAsync(nameof(GetThresholds), op => areaService.GetThresholdsAsync(op, storeCode));

    [HttpPut("stocktake/thresholds")]
    [Authorize(Policy = Permissions.Inventory.Manage)]
    public Task<IActionResult> SaveThresholds([FromBody] SaveStocktakeThresholdsRequest request) =>
        RunAsync(nameof(SaveThresholds), op => areaService.SaveThresholdsAsync(op, request));

    [HttpGet("forecast-check")]
    [Authorize(Policy = Permissions.Inventory.Manage)]
    public Task<IActionResult> GetForecastCheck([FromQuery] ForecastCheckQuery query) =>
        RunAsync(nameof(GetForecastCheck), op => forecastCheckService.GetAsync(op, query));

    private Task<IActionResult> RunAsync<T>(string operation, Func<StoreInventoryOperator, Task<StoreInventoryResult<T>>> action) =>
        StoreInventoryActionRunner.RunAsync(this, accessService, logger, operation, action);
}

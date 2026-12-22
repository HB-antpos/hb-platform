using BlazorApp.Api.Services;
using BlazorApp.Api.Services.StoreLocations;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.DTOs;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace BlazorApp.Api.Controllers.React
{
    /// <summary>
    /// 分店位置维护。与「编辑分店」分开保存：那边是整行覆盖写，旧页面没带坐标时会把坐标清掉。
    /// 复用 Stores.View / Stores.Edit，不新增权限码。
    /// </summary>
    [ApiController]
    [Route("api/stores/locations")]
    [Authorize]
    public class StoreLocationsController : ControllerBase
    {
        private readonly IStoreLocationService _service;
        private readonly ICurrentUserService _currentUserService;

        public StoreLocationsController(IStoreLocationService service, ICurrentUserService currentUserService)
        {
            _service = service;
            _currentUserService = currentUserService;
        }

        [HttpGet]
        [Authorize(Policy = Permissions.Stores.View)]
        public async Task<IActionResult> GetAll() => Ok(await _service.GetAllAsync());

        [HttpPut("{storeGuid}")]
        [Authorize(Policy = Permissions.Stores.Edit)]
        public async Task<IActionResult> Set(string storeGuid, [FromBody] SetStoreLocationDto request) =>
            ToActionResult(await _service.SetAsync(storeGuid, request, _currentUserService.GetCurrentUsername()));

        [HttpDelete("{storeGuid}")]
        [Authorize(Policy = Permissions.Stores.Edit)]
        public async Task<IActionResult> Clear(string storeGuid) =>
            ToActionResult(await _service.ClearAsync(storeGuid));

        private IActionResult ToActionResult<T>(ApiResponse<T> result) =>
            result.Success ? Ok(result)
            : result.ErrorCode == "STORE_NOT_FOUND" ? NotFound(result)
            : BadRequest(result);
    }
}

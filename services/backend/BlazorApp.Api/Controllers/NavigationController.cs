using System.Security.Claims;
using BlazorApp.Api.Features.StoreAllocation;
using BlazorApp.Api.Features.StoreInventory;
using BlazorApp.Api.Features.TemporaryAccess;
using BlazorApp.Api.Services;
using BlazorApp.Api.Interfaces;
using BlazorApp.Shared.DTOs;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace BlazorApp.Api.Controllers
{
    [ApiController]
    [Route("api/[controller]")]
    [Authorize]
    public class NavigationController : ControllerBase
    {
        private readonly INavigationService _navigationService;
        private readonly IDeviceRegistrationService _deviceRegistrationService;
        private readonly ITemporaryAccessService _temporaryAccessService;
        private readonly IStoreInventoryMenuGate _storeInventoryMenuGate;
        private readonly IStoreAllocationGate? _storeAllocationGate;
        private readonly ILogger<NavigationController> _logger;

        public NavigationController(
            INavigationService navigationService,
            IDeviceRegistrationService deviceRegistrationService,
            ITemporaryAccessService temporaryAccessService,
            IStoreInventoryMenuGate storeInventoryMenuGate,
            ILogger<NavigationController> logger,
            // 放在最后、带默认值：容器里登记了就会注入；已有的测试按原来的 5 个参数构造也不用改。
            IStoreAllocationGate? storeAllocationGate = null
        )
        {
            _navigationService = navigationService;
            _deviceRegistrationService = deviceRegistrationService;
            _temporaryAccessService = temporaryAccessService;
            _storeInventoryMenuGate = storeInventoryMenuGate;
            _storeAllocationGate = storeAllocationGate;
            _logger = logger;
        }

        /// <summary>
        /// 获取当前用户可见的导航菜单树
        /// </summary>
        [HttpGet("menu")]
        public async Task<IActionResult> GetMenu()
        {
            var menu = _navigationService.BuildMenu(User);
            menu = await _storeInventoryMenuGate.FilterWebMenuAsync(User, menu);
            // 仓库配货跟着分店库存的开关走：一家店都没启用时不出现。
            return Ok(_storeAllocationGate == null ? menu : await _storeAllocationGate.FilterWebMenuAsync(menu));
        }

        /// <summary>
        /// 获取 Expo app 当前账号或设备可见的底部导航
        /// </summary>
        /// <param name="temporaryAccess">
        /// 新版 App 传 true 才会拿到店长临时授权的页面和在班店员的「库存管理」。旧版 App 不认识「临时」，
        /// 会把可编辑、带进货价的扫码查询页直接显示给店员，所以不传就保持原来的菜单。
        /// </param>
        [HttpGet("app-menu")]
        [AllowAnonymous]
        public async Task<IActionResult> GetAppMenu([FromQuery] bool temporaryAccess = false)
        {
            if (User.Identity?.IsAuthenticated == true)
            {
                var menu = _navigationService.BuildAppMenu(User);
                if (temporaryAccess)
                {
                    menu = await AppendTemporaryPagesAsync(menu);
                }
                return Ok(await _storeInventoryMenuGate.ApplyAppMenuAsync(User, menu, temporaryAccess));
            }

            var hardwareId = Request.Headers["X-Device-Id"].FirstOrDefault();
            var authCode = Request.Headers["X-Auth-Code"].FirstOrDefault();

            if (string.IsNullOrWhiteSpace(hardwareId) || string.IsNullOrWhiteSpace(authCode))
            {
                return Unauthorized(new { success = false, message = "缺少设备授权信息" });
            }

            var isValid = await _deviceRegistrationService.ValidateDeviceAuthCodeAsync(
                hardwareId,
                authCode
            );

            if (!isValid)
            {
                return Unauthorized(new { success = false, message = "设备未授权" });
            }

            var device = await _deviceRegistrationService.GetDeviceByHardwareIdAsync(hardwareId);
            return Ok(_navigationService.BuildDeviceAppMenu(device?.设备类型));
        }

        private async Task<List<AppNavigationMenuDto>> AppendTemporaryPagesAsync(List<AppNavigationMenuDto> menu)
        {
            var userGuid = User.FindFirst("userId")?.Value ?? User.FindFirst(ClaimTypes.NameIdentifier)?.Value;
            if (string.IsNullOrWhiteSpace(userGuid))
            {
                return menu;
            }

            try
            {
                var routeNames = (await _temporaryAccessService.GetItemsAsync(userGuid))
                    .Where(item => item.Status == TemporaryAccessStatuses.Active)
                    .Select(item => item.RouteName)
                    .ToList();
                return routeNames.Count == 0 ? menu : _navigationService.MergeTemporaryAppMenu(menu, routeNames);
            }
            catch (Exception ex)
            {
                // 临时权限查不到不能影响正式菜单，否则所有人都打不开 App 首页。
                _logger.LogError(ex, "查询临时权限失败，只返回正式菜单: User={UserGuid}", userGuid);
                return menu;
            }
        }
    }
}

using BlazorApp.Api.Interfaces;
using BlazorApp.Api.Services;
using BlazorApp.Api.Services.PosSettings;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.DTOs;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace BlazorApp.Api.Controllers.React;

/// <summary>
/// 充气商品清单（后台「收银端设置」页的「充气商品」页签），全部门店共用一份。
/// 沿用收银端设置的两个权限码做门禁；「只有管理员能改」在服务里判断，和全局层设置一致。
/// 移除用 POST + 请求体：商品编码可能含斜杠等字符，不放进路径。
/// </summary>
[ApiController]
[Route("api/react/v1/pos-settings/balloon-items")]
[Authorize]
public sealed class PosBalloonItemsController : ControllerBase
{
    private readonly IPosBalloonItemService _service;
    private readonly ICurrentUserService _currentUserService;
    private readonly ICurrentUserManageableStoreScopeService _scopeService;

    public PosBalloonItemsController(
        IPosBalloonItemService service,
        ICurrentUserService currentUserService,
        ICurrentUserManageableStoreScopeService scopeService)
    {
        _service = service;
        _currentUserService = currentUserService;
        _scopeService = scopeService;
    }

    [HttpGet]
    [Authorize(Policy = Permissions.PosSettings.View)]
    public async Task<IActionResult> List(CancellationToken cancellationToken) =>
        ToActionResult(await _service.ListAsync(cancellationToken));

    [HttpPost("lookup")]
    [Authorize(Policy = Permissions.PosSettings.Manage)]
    public async Task<IActionResult> Lookup(
        [FromBody] PosBalloonItemLookupRequest request,
        CancellationToken cancellationToken) =>
        ToActionResult(await _service.LookupAsync(await ResolveActorAsync(), request, cancellationToken));

    [HttpPost]
    [Authorize(Policy = Permissions.PosSettings.Manage)]
    public async Task<IActionResult> Add(
        [FromBody] AddPosBalloonItemsRequest request,
        CancellationToken cancellationToken) =>
        ToActionResult(await _service.AddAsync(await ResolveActorAsync(), request, cancellationToken));

    [HttpPost("remove")]
    [Authorize(Policy = Permissions.PosSettings.Manage)]
    public async Task<IActionResult> Remove(
        [FromBody] RemovePosBalloonItemRequest request,
        CancellationToken cancellationToken) =>
        ToActionResult(await _service.RemoveAsync(await ResolveActorAsync(), request, cancellationToken));

    private async Task<PosSettingsActor> ResolveActorAsync()
    {
        // 与收银端设置同一口径判断管理员（PosSettingsController.ResolveActorAsync）。
        var scope = await _scopeService.GetAssignedStoreScopeAsync();
        return new PosSettingsActor(
            _currentUserService.GetCurrentUsername(),
            scope.IsAllowed && scope.IsAdmin,
            scope.IsAllowed ? scope.StoreCodes : Array.Empty<string>());
    }

    private IActionResult ToActionResult<T>(ApiResponse<T> result) =>
        result.Success ? Ok(result) : StatusCode(PosSettingsController.MapStatusCode(result.ErrorCode), result);
}

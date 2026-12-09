using BlazorApp.Api.Interfaces;
using BlazorApp.Api.Services;
using BlazorApp.Api.Services.PosMessages;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.DTOs;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace BlazorApp.Api.Controllers.React;

/// <summary>
/// 收银屏消息（员工 App）：总部 / 店长给门店收银设备（Windows 收银、安卓平板、iPad）发文字和最多 3 张图片，
/// 看每台设备的回执，撤回。手持机不在范围内。
/// 权限码只做门禁（PosMessages.View 读、PosMessages.Send 发送 / 上传 / 撤回）；分店范围在服务里统一处理：
/// 管理员不限分店，其余账号只能操作自己关联的分店，越权返回 403。
/// 新权限码不写入角色模板，上线后由管理员在角色管理里显式授予。
/// </summary>
[ApiController]
[Route("api/react/v1/pos-messages")]
[Authorize]
public sealed class PosMessagesController : ControllerBase
{
    private readonly IPosMessageService _service;
    private readonly ICurrentUserService _currentUserService;
    private readonly ICurrentUserManageableStoreScopeService _scopeService;
    private readonly IAuthorizationService _authorizationService;

    public PosMessagesController(
        IPosMessageService service,
        ICurrentUserService currentUserService,
        ICurrentUserManageableStoreScopeService scopeService,
        IAuthorizationService authorizationService)
    {
        _service = service;
        _currentUserService = currentUserService;
        _scopeService = scopeService;
        _authorizationService = authorizationService;
    }

    /// <summary>当前账号可以发消息的分店。</summary>
    [HttpGet("stores")]
    [Authorize(Policy = Permissions.PosMessages.View)]
    public async Task<IActionResult> ListStores(CancellationToken cancellationToken) =>
        ToActionResult(await _service.ListStoresAsync(await ResolveActorAsync(), cancellationToken));

    /// <summary>一家分店的收银设备：在线、最后心跳、当前收银员、版本、是否支持本功能。</summary>
    [HttpGet("devices")]
    [Authorize(Policy = Permissions.PosMessages.View)]
    public async Task<IActionResult> ListDevices([FromQuery] string? storeCode, CancellationToken cancellationToken) =>
        ToActionResult(await _service.ListDevicesAsync(await ResolveActorAsync(), storeCode, cancellationToken));

    /// <summary>申请一张图片的私有直传地址（15 分钟内 PUT 上去，2 小时内随消息发出）。</summary>
    [HttpPost("upload-signature")]
    [Authorize(Policy = Permissions.PosMessages.Send)]
    public async Task<IActionResult> CreateUploadSignature(
        [FromBody] PosMessageUploadSignatureRequest? request,
        CancellationToken cancellationToken) =>
        ToActionResult(await _service.CreateUploadSignatureAsync(await ResolveActorAsync(), request, cancellationToken));

    /// <summary>发送。同一个 clientRequestId 重复提交返回同一条消息。</summary>
    [HttpPost("")]
    [Authorize(Policy = Permissions.PosMessages.Send)]
    public async Task<IActionResult> Send(
        [FromBody] SendPosMessageRequest? request,
        CancellationToken cancellationToken) =>
        ToActionResult(await _service.SendAsync(await ResolveActorAsync(), request, cancellationToken));

    /// <summary>列表，新的在前。status = active 只含显示中的；ended 含已确认完成 / 已过期 / 已撤回；不传则全部。</summary>
    [HttpGet("")]
    [Authorize(Policy = Permissions.PosMessages.View)]
    public async Task<IActionResult> List(
        [FromQuery] string? status,
        [FromQuery] string? storeCode,
        [FromQuery] int page,
        [FromQuery] int pageSize,
        CancellationToken cancellationToken) =>
        ToActionResult(
            await _service.ListAsync(await ResolveActorAsync(), status, storeCode, page, pageSize, cancellationToken));

    /// <summary>详情 + 每台设备的回执。</summary>
    [HttpGet("{id}")]
    [Authorize(Policy = Permissions.PosMessages.View)]
    public async Task<IActionResult> Get(string id, CancellationToken cancellationToken) =>
        ToActionResult(await _service.GetAsync(await ResolveActorAsync(), id, cancellationToken));

    /// <summary>撤回（幂等），返回详情。</summary>
    [HttpPost("{id}/revoke")]
    [Authorize(Policy = Permissions.PosMessages.Send)]
    public async Task<IActionResult> Revoke(string id, CancellationToken cancellationToken) =>
        ToActionResult(await _service.RevokeAsync(await ResolveActorAsync(), id, cancellationToken));

    private async Task<PosMessageActor> ResolveActorAsync()
    {
        // 与收银端设置、现金页同一口径：管理员不限分店，店长取全部关联分店（含非主分店）。
        var scope = await _scopeService.GetAssignedStoreScopeAsync();
        var userName = _currentUserService.GetCurrentUsername();
        // 详情里的「能不能撤回」要看发送权限；这里按与接口策略相同的口径判一次（含角色授权与超级管理员）。
        var canSend = (await _authorizationService.AuthorizeAsync(User, null, Permissions.PosMessages.Send)).Succeeded;
        return new PosMessageActor(
            _currentUserService.GetCurrentUserGuid(),
            userName,
            // 收银屏卡片上展示的发送人：优先用姓名，没有再用登录名。
            User.FindFirst("fullName")?.Value ?? userName,
            scope.IsAllowed && scope.IsAdmin,
            scope.IsAllowed ? scope.StoreCodes : Array.Empty<string>(),
            canSend);
    }

    private IActionResult ToActionResult<T>(ApiResponse<T> result) =>
        result.Success ? Ok(result) : StatusCode(MapStatusCode(result.ErrorCode), result);

    internal static int MapStatusCode(string? errorCode) =>
        errorCode switch
        {
            PosMessageErrorCodes.Forbidden => StatusCodes.Status403Forbidden,
            PosMessageErrorCodes.NotFound => StatusCodes.Status404NotFound,
            _ => StatusCodes.Status400BadRequest,
        };
}

using System.Security.Claims;
using Hbpos.Api.Services;
using Hbpos.Contracts.BalloonBookings;
using Hbpos.Contracts.Common;
using Hbpos.Contracts.Devices;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace Hbpos.Api.Controllers;

/// <summary>
/// 气球充气预定。授权：只要求设备认证，**不要求**收银员票据——弹窗在登录页也会出现，
/// 断网时登记和处理的也由后台补传，那时可能没人登录。收银员是快照字段，
/// 「取消」「改取货时间」必须带上，权限在收银端操作时校验（与现金存取一致）。
/// 门店和设备编号只取认证声明，不接受客户端指定。
/// </summary>
[ApiController]
[Route("api/v1/stores/current/balloon-bookings")]
[Authorize]
public sealed class BalloonBookingsController(IBalloonBookingService service) : ControllerBase
{
    private const int CreateRequestLimit = 128 * 1024;
    private const int ActionRequestLimit = 8 * 1024;

    [HttpPost]
    [RequestSizeLimit(CreateRequestLimit)]
    public Task<ActionResult<ApiResult<BalloonBookingDto>>> Create(
        [FromBody] BalloonBookingCreateRequest request,
        CancellationToken cancellationToken) =>
        RunAsync(scope => service.CreateAsync(scope, request, cancellationToken));

    /// <summary>列表和搜索。关键字可能是姓名或电话，所以放在请求体里，不放网址。</summary>
    [HttpPost("search")]
    [RequestSizeLimit(ActionRequestLimit)]
    public async Task<ActionResult<ApiResult<BalloonBookingListDto>>> Search(
        [FromBody] BalloonBookingSearchRequest request,
        CancellationToken cancellationToken)
    {
        return ResolveScope() is { } scope
            ? Ok(ApiResult<BalloonBookingListDto>.Ok(await service.SearchAsync(scope, request, cancellationToken)))
            : ScopeMissing<BalloonBookingListDto>();
    }

    [HttpPost("{id:guid}/complete")]
    [RequestSizeLimit(ActionRequestLimit)]
    public Task<ActionResult<ApiResult<BalloonBookingDto>>> Complete(
        [FromRoute] Guid id,
        [FromBody] BalloonBookingActionRequest request,
        CancellationToken cancellationToken) =>
        RunAsync(scope => service.CompleteAsync(scope, id, request, cancellationToken));

    [HttpPost("{id:guid}/reopen")]
    [RequestSizeLimit(ActionRequestLimit)]
    public Task<ActionResult<ApiResult<BalloonBookingDto>>> Reopen(
        [FromRoute] Guid id,
        [FromBody] BalloonBookingActionRequest request,
        CancellationToken cancellationToken) =>
        RunAsync(scope => service.ReopenAsync(scope, id, request, cancellationToken));

    [HttpPost("{id:guid}/snooze")]
    [RequestSizeLimit(ActionRequestLimit)]
    public Task<ActionResult<ApiResult<BalloonBookingDto>>> Snooze(
        [FromRoute] Guid id,
        [FromBody] BalloonBookingSnoozeRequest request,
        CancellationToken cancellationToken) =>
        RunAsync(scope => service.SnoozeAsync(scope, id, request, cancellationToken));

    [HttpPost("{id:guid}/reschedule")]
    [RequestSizeLimit(ActionRequestLimit)]
    public Task<ActionResult<ApiResult<BalloonBookingDto>>> Reschedule(
        [FromRoute] Guid id,
        [FromBody] BalloonBookingRescheduleRequest request,
        CancellationToken cancellationToken) =>
        RunAsync(scope => service.RescheduleAsync(scope, id, request, cancellationToken));

    [HttpPost("{id:guid}/cancel")]
    [RequestSizeLimit(ActionRequestLimit)]
    public Task<ActionResult<ApiResult<BalloonBookingDto>>> Cancel(
        [FromRoute] Guid id,
        [FromBody] BalloonBookingCancelRequest request,
        CancellationToken cancellationToken) =>
        RunAsync(scope => service.CancelAsync(scope, id, request, cancellationToken));

    [HttpPost("{id:guid}/reprint")]
    [RequestSizeLimit(ActionRequestLimit)]
    public Task<ActionResult<ApiResult<BalloonBookingDto>>> Reprint(
        [FromRoute] Guid id,
        [FromBody] BalloonBookingReprintRequest request,
        CancellationToken cancellationToken) =>
        RunAsync(scope => service.RecordReprintAsync(scope, id, request, cancellationToken));

    /// <summary>充气商品清单：全部门店共用一份，收银机带上次的指纹来问有没有变；顺带告诉它本店时区。</summary>
    [HttpGet("inflation-items")]
    public async Task<ActionResult<ApiResult<BalloonInflationItemSyncDto>>> InflationItems(
        [FromQuery] string? knownHash,
        CancellationToken cancellationToken)
    {
        return ResolveScope() is { } scope
            ? Ok(ApiResult<BalloonInflationItemSyncDto>.Ok(
                await service.GetInflationItemsAsync(scope.StoreCode, knownHash, cancellationToken)))
            : ScopeMissing<BalloonInflationItemSyncDto>();
    }

    private async Task<ActionResult<ApiResult<BalloonBookingDto>>> RunAsync(
        Func<BalloonBookingScope, Task<BalloonBookingResult>> action)
    {
        if (ResolveScope() is not { } scope)
        {
            return ScopeMissing<BalloonBookingDto>();
        }

        var result = await action(scope);
        if (result.Success)
        {
            return Ok(ApiResult<BalloonBookingDto>.Ok(result.Booking!));
        }

        // 冲突时把最新的那条一起带回去，收银机直接更新画面，不用再查。
        var body = new ApiResult<BalloonBookingDto>(false, result.Booking, result.ErrorCode, result.Message);
        return result.ErrorCode switch
        {
            BalloonBookingErrorCodes.NotFound => NotFound(body),
            BalloonBookingErrorCodes.Conflict or BalloonBookingErrorCodes.OrderAlreadyBooked => Conflict(body),
            _ => BadRequest(body)
        };
    }

    private BalloonBookingScope? ResolveScope()
    {
        var storeCode = User.FindFirstValue(DeviceAuthConstants.StoreCodeClaim)?.Trim();
        var deviceCode = User.FindFirstValue(DeviceAuthConstants.DeviceCodeClaim)?.Trim();
        return string.IsNullOrEmpty(storeCode) || string.IsNullOrEmpty(deviceCode)
            ? null
            : new BalloonBookingScope(storeCode, deviceCode);
    }

    private UnauthorizedObjectResult ScopeMissing<T>() =>
        Unauthorized(ApiResult<T>.Fail("DEVICE_SCOPE_CLAIM_MISSING", "门店或设备认证声明缺失"));
}

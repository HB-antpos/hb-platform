using System.Security.Claims;
using Hbpos.Api.Services;
using Hbpos.Contracts.Common;
using Hbpos.Contracts.Devices;
using Hbpos.Contracts.ScreenMessages;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace Hbpos.Api.Controllers;

/// <summary>
/// 收银屏消息：收银设备每 15–30 秒拉取总部 / 店长发给它的消息，收银员按住确认后回执。
/// 授权：只要求设备认证，**不要求**收银员票据（收银员登录页也要能看到消息并确认）。
/// 门店、设备编号、设备系统只取认证声明，不接受客户端指定。
/// </summary>
[ApiController]
[Route("api/v1/stores/current/screen-messages")]
[Authorize]
public sealed class ScreenMessagesController(IScreenMessageService service) : ControllerBase
{
    [HttpGet("pending")]
    public async Task<ActionResult<ApiResult<PosScreenMessageSyncDto>>> Pending(
        [FromQuery] string? knownHash,
        CancellationToken cancellationToken,
        // 收银端声明自己支持的消息种类和附带内容（如气球预定），逗号分隔；旧版不带。
        [FromQuery] string? caps = null)
    {
        var storeCode = User.FindFirstValue(DeviceAuthConstants.StoreCodeClaim);
        var deviceCode = User.FindFirstValue(DeviceAuthConstants.DeviceCodeClaim);
        if (string.IsNullOrWhiteSpace(storeCode) || string.IsNullOrWhiteSpace(deviceCode))
        {
            return Unauthorized(ApiResult<PosScreenMessageSyncDto>.Fail(
                "DEVICE_SCOPE_CLAIM_MISSING",
                "门店或设备认证声明缺失"));
        }

        var capabilities = caps?.Split(',', StringSplitOptions.TrimEntries) ?? [];
        var sync = await service.GetPendingAsync(
            storeCode,
            deviceCode,
            User.FindFirstValue(DeviceAuthConstants.DeviceSystemClaim),
            knownHash,
            cancellationToken,
            supportsFaceHit: capabilities.Contains(PosScreenMessageKinds.FaceHit),
            supportsBalloonBooking: capabilities.Contains(PosScreenMessageCapabilities.BalloonBooking));
        return Ok(ApiResult<PosScreenMessageSyncDto>.Ok(sync));
    }

    [HttpPost("{id}/ack")]
    [RequestSizeLimit(8 * 1024)]
    public async Task<ActionResult<ApiResult<PosScreenMessageAckResultDto>>> Ack(
        [FromRoute] string id,
        [FromBody] PosScreenMessageAckRequest request,
        CancellationToken cancellationToken)
    {
        var storeCode = User.FindFirstValue(DeviceAuthConstants.StoreCodeClaim);
        var deviceCode = User.FindFirstValue(DeviceAuthConstants.DeviceCodeClaim);
        if (string.IsNullOrWhiteSpace(storeCode) || string.IsNullOrWhiteSpace(deviceCode))
        {
            return Unauthorized(ApiResult<PosScreenMessageAckResultDto>.Fail(
                "DEVICE_SCOPE_CLAIM_MISSING",
                "门店或设备认证声明缺失"));
        }

        var result = await service.AckAsync(
            storeCode,
            deviceCode,
            User.FindFirstValue(DeviceAuthConstants.DeviceSystemClaim),
            id,
            request,
            cancellationToken);

        // 找不到、不是发给本机、已撤回、已过期都是 404：收银端收到后直接把卡片撤掉。
        return result.Result is not null
            ? Ok(ApiResult<PosScreenMessageAckResultDto>.Ok(result.Result))
            : NotFound(ApiResult<PosScreenMessageAckResultDto>.Fail(
                result.ErrorCode ?? ScreenMessageService.NotFoundCode,
                result.Message ?? "消息不存在、已撤回或已过期"));
    }
}

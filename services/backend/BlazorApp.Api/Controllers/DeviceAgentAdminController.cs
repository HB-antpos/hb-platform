using BlazorApp.Api.Services.DeviceAgent;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.DTOs;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace BlazorApp.Api.Controllers;

/// <summary>
/// 总部管理端：看受管平板、生成开通码、读写策略、吊销设备、改门店、重置锁屏密码、生成锁机应答码。
/// 权限沿用「设备注册」那一对（看 / 管）；只有「重置锁屏密码」单独一个权限码——它能让一台平板不设防，不该跟着「管」一起发出去。
/// </summary>
[ApiController]
[Route("api/device-agent/admin")]
[Authorize]
public sealed class DeviceAgentAdminController(IDeviceAgentService service) : ControllerBase
{
    [HttpGet("devices")]
    [Authorize(Policy = Permissions.DeviceRegistration.View)]
    public async Task<IActionResult> ListDevices() => Ok(await service.ListDevicesAsync());

    [HttpPost("enrollment-tokens")]
    [Authorize(Policy = Permissions.DeviceRegistration.Manage)]
    public async Task<IActionResult> CreateEnrollmentToken([FromBody] DeviceAgentCreateEnrollmentTokenRequest request)
    {
        // 响应里有开通码明文，只出现这一次。
        Response.Headers.CacheControl = "no-store";
        return ToResult(await service.CreateEnrollmentTokenAsync(request, OperatorName));
    }

    [HttpGet("policy")]
    [Authorize(Policy = Permissions.DeviceRegistration.View)]
    public async Task<IActionResult> GetPolicy() => Ok(await service.GetPolicyAsync());

    [HttpPut("policy")]
    [Authorize(Policy = Permissions.DeviceRegistration.Manage)]
    public async Task<IActionResult> PutPolicy([FromBody] DeviceAgentSavePolicyRequest request) =>
        ToResult(await service.SavePolicyAsync(request, OperatorName));

    [HttpPost("devices/{deviceId}/revoke")]
    [Authorize(Policy = Permissions.DeviceRegistration.Manage)]
    public async Task<IActionResult> RevokeDevice(string deviceId) =>
        ToResult(await service.RevokeDeviceAsync(deviceId, OperatorName));

    [HttpPost("devices/{deviceId}/reset-lock-password")]
    [Authorize(Policy = Permissions.DeviceRegistration.DeviceAgent.ResetLockPassword)]
    public async Task<IActionResult> ResetLockPassword(string deviceId) =>
        ToResult(await service.RequestLockPasswordResetAsync(deviceId, OperatorName));

    [HttpPost("devices/{deviceId}/store")]
    [Authorize(Policy = Permissions.DeviceRegistration.Manage)]
    public async Task<IActionResult> ChangeDeviceStore(string deviceId, [FromBody] DeviceAgentChangeStoreRequest request) =>
        ToResult(await service.ChangeDeviceStoreAsync(deviceId, request, OperatorName));

    /// <summary>锁机应答码：店里离线时凭它进维护模式或解除锁机。已吊销的平板也能生成。</summary>
    [HttpPost("devices/{deviceId}/kiosk-unlock-code")]
    [Authorize(Policy = Permissions.DeviceRegistration.Manage)]
    public async Task<IActionResult> CreateKioskUnlockCode(
        string deviceId,
        [FromBody] DeviceAgentKioskUnlockCodeRequest request)
    {
        // 响应里是能解开一台平板的应答码，任何一层都不许缓存。
        Response.Headers.CacheControl = "no-store";
        return ToResult(await service.CreateKioskUnlockCodeAsync(deviceId, request, OperatorName));
    }

    /// <summary>查找设备：位置历史（最新在前）。坐标属于敏感数据，单独的权限码，且不许缓存。</summary>
    [HttpGet("devices/{deviceId}/locations")]
    [Authorize(Policy = Permissions.DeviceRegistration.DeviceAgent.ViewLocation)]
    public async Task<IActionResult> GetLocations(string deviceId, [FromQuery] int? days)
    {
        Response.Headers.CacheControl = "no-store";
        return ToResult(await service.GetLocationHistoryAsync(deviceId, days));
    }

    /// <summary>
    /// 电池与发热：曲线样本（1 / 7 天）、每日汇总、告警历史。电量温度不算敏感数据，沿用「看设备」权限；
    /// days 只认 1 / 7 / 30，其余按 1 天。
    /// </summary>
    [HttpGet("devices/{deviceId}/battery")]
    [Authorize(Policy = Permissions.DeviceRegistration.View)]
    public async Task<IActionResult> GetBattery(string deviceId, [FromQuery] int? days) =>
        ToResult(await service.GetBatteryHistoryAsync(deviceId, days));

    /// <summary>查找设备：让平板立即取一次位置并回报。</summary>
    [HttpPost("devices/{deviceId}/locate")]
    [Authorize(Policy = Permissions.DeviceRegistration.DeviceAgent.FindDevice)]
    public async Task<IActionResult> Locate(string deviceId) =>
        ToResult(await service.RequestFindDeviceCommandAsync(deviceId, DeviceAgentCommandTypes.Locate, OperatorName));

    /// <summary>查找设备：让平板以闹钟音量响铃 60 秒（无视静音与勿扰）。</summary>
    [HttpPost("devices/{deviceId}/ring")]
    [Authorize(Policy = Permissions.DeviceRegistration.DeviceAgent.FindDevice)]
    public async Task<IActionResult> Ring(string deviceId) =>
        ToResult(await service.RequestFindDeviceCommandAsync(deviceId, DeviceAgentCommandTypes.Ring, OperatorName));

    /// <summary>查找设备：停止响铃；还没送达的响铃指令一并作废。</summary>
    [HttpPost("devices/{deviceId}/stop-ring")]
    [Authorize(Policy = Permissions.DeviceRegistration.DeviceAgent.FindDevice)]
    public async Task<IActionResult> StopRing(string deviceId) =>
        ToResult(await service.RequestFindDeviceCommandAsync(deviceId, DeviceAgentCommandTypes.StopRing, OperatorName));

    private string OperatorName => User.Identity?.Name ?? "System";

    private IActionResult ToResult<T>(ApiResponse<T> response)
    {
        if (response.Success)
        {
            return Ok(response);
        }

        return response.ErrorCode switch
        {
            // 乐观锁没对上：让前端刷新后重试，与各 App 更新策略的保存一致。
            DeviceAgentErrorCodes.PolicyVersionRequired or DeviceAgentErrorCodes.PolicyVersionConflict => Conflict(response),
            // 设备现在的状态不允许这个操作：让前端刷新列表后再看。
            DeviceAgentErrorCodes.DeviceRevoked
                or DeviceAgentErrorCodes.LockResetUnavailable
                or DeviceAgentErrorCodes.FindDeviceUnavailable
                or DeviceAgentErrorCodes.CommandPending => Conflict(response),
            DeviceAgentErrorCodes.DeviceNotFound or DeviceAgentErrorCodes.StoreNotFound => NotFound(response),
            DeviceAgentErrorCodes.PolicySaveFailed => StatusCode(StatusCodes.Status500InternalServerError, response),
            _ => BadRequest(response),
        };
    }
}

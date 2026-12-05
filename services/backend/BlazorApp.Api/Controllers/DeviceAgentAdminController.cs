using BlazorApp.Api.Services.DeviceAgent;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.DTOs;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace BlazorApp.Api.Controllers;

/// <summary>
/// 总部管理端：看受管平板、生成开通码、读写策略、吊销设备、改门店、重置锁屏密码。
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
                or DeviceAgentErrorCodes.CommandPending => Conflict(response),
            DeviceAgentErrorCodes.DeviceNotFound or DeviceAgentErrorCodes.StoreNotFound => NotFound(response),
            DeviceAgentErrorCodes.PolicySaveFailed => StatusCode(StatusCodes.Status500InternalServerError, response),
            _ => BadRequest(response),
        };
    }
}

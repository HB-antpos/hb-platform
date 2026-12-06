using BlazorApp.Api.Services;
using BlazorApp.Api.Services.DeviceAgent;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.DTOs;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace BlazorApp.Api.Controllers;

/// <summary>
/// 总部管理端：看受管平板、生成开通码、读写策略、吊销设备、改门店、重置锁屏密码、生成锁机应答码。
/// 权限沿用「设备注册」那一对（看 / 管）；「重置锁屏密码」、查找设备（看位置 / 定位响铃）、远程拍照（拍 / 看照片）各有单独的权限码，
/// 不该跟着「管」一起发出去。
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

    /// <summary>
    /// 单台平板的锁机设置：跟随策略 / 强制锁机 / 强制不锁。权限与生成应答码相同（Manage）——两者都能决定一台平板锁不锁。
    /// 返回改完之后的设备（含「总部要求锁不锁、来源」）。
    /// </summary>
    [HttpPut("devices/{deviceId}/kiosk-override")]
    [Authorize(Policy = Permissions.DeviceRegistration.Manage)]
    public async Task<IActionResult> SetKioskOverride(
        string deviceId,
        [FromBody] DeviceAgentSetKioskOverrideRequest request) =>
        ToResult(await service.SetKioskOverrideAsync(deviceId, request, OperatorName));

    /// <summary>这台平板锁机设置的修改记录（谁、什么时候、从什么改成什么），新的在前。</summary>
    [HttpGet("devices/{deviceId}/kiosk-override/history")]
    [Authorize(Policy = Permissions.DeviceRegistration.View)]
    public async Task<IActionResult> GetKioskOverrideHistory(string deviceId) =>
        ToResult(await service.GetKioskOverrideHistoryAsync(deviceId));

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

    // ---------------------------------------------------------------- 查找设备 · 远程拍照（第 1 期）
    // 两个权限码都不授任何角色（方案拍板第 4 条）；照片属于个人信息，相关响应一律不许缓存，每次看 / 下载 / 保全 / 删除都写审计。

    /// <summary>拍照前查一下：能不能拍、24 小时内还剩几次、有没有一条在等、平板像不像在门店（只给结论不给坐标）。</summary>
    [HttpGet("devices/{deviceId}/photo-precheck")]
    [Authorize(Policy = Permissions.DeviceRegistration.DeviceAgent.TakePhoto)]
    public async Task<IActionResult> GetPhotoPrecheck(string deviceId)
    {
        Response.Headers.CacheControl = "no-store";
        return ToResult(await service.GetPhotoPrecheckAsync(deviceId));
    }

    /// <summary>远程拍照：前后摄各拍一张。理由必填、勾选知情，每台每 24 小时最多 3 次。</summary>
    [HttpPost("devices/{deviceId}/photo")]
    [Authorize(Policy = Permissions.DeviceRegistration.DeviceAgent.TakePhoto)]
    public async Task<IActionResult> TakePhoto(string deviceId, [FromBody] DeviceAgentPhotoRequest request) =>
        ToResult(await service.RequestPhotoCommandAsync(deviceId, request, OperatorName, ClientIp));

    /// <summary>一台平板最近几天的拍照指令与照片元数据（days 1–90，默认 30）。</summary>
    [HttpGet("devices/{deviceId}/photos")]
    [Authorize(Policy = Permissions.DeviceRegistration.DeviceAgent.ViewPhoto)]
    public async Task<IActionResult> GetPhotos(string deviceId, [FromQuery] int? days)
    {
        Response.Headers.CacheControl = "no-store";
        return ToResult(await service.GetPhotoListAsync(deviceId, days));
    }

    /// <summary>取一张照片的字节（主后台从私有存储读出原样回给浏览器 / App）；download=1 时作为附件下载。</summary>
    [HttpGet("photos/{photoId}")]
    [Authorize(Policy = Permissions.DeviceRegistration.DeviceAgent.ViewPhoto)]
    public async Task<IActionResult> GetPhoto(string photoId, [FromQuery] int? download)
    {
        Response.Headers.CacheControl = "no-store";
        var asAttachment = download == 1;
        var result = await service.GetPhotoContentAsync(
            photoId,
            asAttachment,
            OperatorName,
            ClientIp,
            HttpContext.RequestAborted);
        if (!result.Success)
        {
            return ToResult(result);
        }

        return asAttachment
            ? File(result.Data!.Bytes, "image/jpeg", result.Data.FileName)
            : File(result.Data!.Bytes, "image/jpeg");
    }

    /// <summary>保全：这张照片不再自动删（交警方等用途）。</summary>
    [HttpPost("photos/{photoId}/hold")]
    [Authorize(Policy = Permissions.DeviceRegistration.DeviceAgent.ViewPhoto)]
    public async Task<IActionResult> HoldPhoto(string photoId, [FromBody] DeviceAgentPhotoActionRequest request)
    {
        Response.Headers.CacheControl = "no-store";
        return ToResult(await service.SetPhotoHoldAsync(photoId, hold: true, request, OperatorName, ClientIp));
    }

    /// <summary>取消保全：恢复为收到后 30 天自动删（已经过了 30 天的，下一次每日清理就删）。</summary>
    [HttpPost("photos/{photoId}/unhold")]
    [Authorize(Policy = Permissions.DeviceRegistration.DeviceAgent.ViewPhoto)]
    public async Task<IActionResult> UnholdPhoto(string photoId, [FromBody] DeviceAgentPhotoActionRequest request)
    {
        Response.Headers.CacheControl = "no-store";
        return ToResult(await service.SetPhotoHoldAsync(photoId, hold: false, request, OperatorName, ClientIp));
    }

    /// <summary>拍照审计明细（第 2 期）：days 1–366，默认 30；可按门店 / 平板 / 事件类型 / 操作人 / 指令号筛，服务端分页。</summary>
    [HttpGet("photo-events")]
    [Authorize(Policy = Permissions.DeviceRegistration.DeviceAgent.ViewPhoto)]
    public async Task<IActionResult> GetPhotoEvents([FromQuery] DeviceAgentPhotoEventQuery query)
    {
        Response.Headers.CacheControl = "no-store";
        return ToResult(await service.GetPhotoEventsAsync(query));
    }

    /// <summary>手动删除一张照片（保全中的要先取消保全）。元数据与审计保留。</summary>
    [HttpPost("photos/{photoId}/delete")]
    [Authorize(Policy = Permissions.DeviceRegistration.DeviceAgent.ViewPhoto)]
    public async Task<IActionResult> DeletePhoto(string photoId, [FromBody] DeviceAgentPhotoActionRequest request)
    {
        Response.Headers.CacheControl = "no-store";
        return ToResult(await service.DeletePhotoAsync(photoId, request, OperatorName, ClientIp, HttpContext.RequestAborted));
    }

    private string OperatorName => User.Identity?.Name ?? "System";

    /// <summary>操作人的来源 IP，记进照片审计流水；经反向代理时取可信转发头。</summary>
    private string? ClientIp
    {
        get
        {
            var ip = HttpContext.RequestServices?.GetService<IClientIpResolver>()?.Resolve(HttpContext)
                ?? HttpContext.Connection.RemoteIpAddress?.ToString();
            return string.IsNullOrWhiteSpace(ip) || ip == "unknown" ? null : ip;
        }
    }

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
                or DeviceAgentErrorCodes.CommandPending
                or DeviceAgentErrorCodes.PhotoUnavailable
                or DeviceAgentErrorCodes.PhotoQuotaExceeded
                or DeviceAgentErrorCodes.PhotoHeld => Conflict(response),
            DeviceAgentErrorCodes.DeviceNotFound
                or DeviceAgentErrorCodes.StoreNotFound
                or DeviceAgentErrorCodes.PhotoNotFound => NotFound(response),
            // 没配照片存储、或存取失败：照约定下指令时回 409，取图 / 删除时回 503。
            DeviceAgentErrorCodes.PhotoStorageUnavailable when response is ApiResponse<DeviceAgentDeviceDto> => Conflict(response),
            DeviceAgentErrorCodes.PhotoStorageUnavailable => StatusCode(StatusCodes.Status503ServiceUnavailable, response),
            DeviceAgentErrorCodes.PolicySaveFailed or DeviceAgentErrorCodes.KioskOverrideSaveFailed =>
                StatusCode(StatusCodes.Status500InternalServerError, response),
            _ => BadRequest(response),
        };
    }
}

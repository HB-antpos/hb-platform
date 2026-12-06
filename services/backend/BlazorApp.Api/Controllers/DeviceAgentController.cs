using System.Text.Json;
using BlazorApp.Api.Models;
using BlazorApp.Api.Services;
using BlazorApp.Api.Services.DeviceAgent;
using BlazorApp.Shared.DTOs;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;

namespace BlazorApp.Api.Controllers;

/// <summary>
/// 门店安卓平板上的「设备管家」调用的接口。管家不是登录用户：登记凭一次性开通码，
/// 其余接口凭登记时发下去的本机凭据（两个请求头），所以整个控制器对登录态匿名、在动作里自己认证。
/// 管家把任何非 2xx 都当失败处理并沿用上一份策略，状态码只是给排查看的。
/// </summary>
[ApiController]
[Route("api/device-agent")]
[AllowAnonymous]
public sealed class DeviceAgentController(
    IDeviceAgentService service,
    IClientIpResolver? clientIpResolver = null) : ControllerBase
{
    public const string DeviceIdHeader = "X-Device-Agent-Id";
    public const string DeviceKeyHeader = "X-Device-Agent-Key";
    private const string ApkContentType = "application/vnd.android.package-archive";

    [HttpPost("enroll")]
    [RequestSizeLimit(32 * 1024)]
    [EnableRateLimiting(DeviceAgentRateLimits.EnrollPolicy)]
    public async Task<IActionResult> Enroll([FromBody] DeviceAgentEnrollRequest request)
    {
        // 响应里有本机凭据明文，任何一层都不许缓存。
        Response.Headers.CacheControl = "no-store";
        var result = await service.EnrollAsync(request);
        return result.Success ? Ok(result) : BadRequest(result);
    }

    [HttpGet("policy")]
    public async Task<IActionResult> GetPolicy()
    {
        Response.Headers.CacheControl = "no-store";
        if (await AuthenticateAsync() is not { } device)
        {
            return DeviceUnauthorized();
        }

        var result = await service.GetDevicePolicyAsync(device);
        if (result.Success)
        {
            return Ok(result);
        }

        return result.ErrorCode == DeviceAgentErrorCodes.PolicyNotConfigured
            ? NotFound(result)
            : StatusCode(StatusCodes.Status503ServiceUnavailable, result);
    }

    [HttpPost("heartbeat")]
    [RequestSizeLimit(32 * 1024)]
    public async Task<IActionResult> Heartbeat([FromBody] JsonElement heartbeat)
    {
        Response.Headers.CacheControl = "no-store";
        if (await AuthenticateAsync() is not { } device)
        {
            return DeviceUnauthorized();
        }

        var result = await service.RecordHeartbeatAsync(device, heartbeat, ResolveClientIp());
        return result.Success ? Ok(result) : BadRequest(result);
    }

    /// <summary>
    /// 唤醒通道（长轮询）：有比 after 更新的待执行指令就立即返回，否则最多挂 25 秒。
    /// 只回「有没有新指令」，指令本身仍走 policy 下发、结果仍走心跳回报，通道断了也不影响 15 分钟一轮的同步。
    /// </summary>
    [HttpGet("commands/wait")]
    public async Task<IActionResult> WaitForCommands([FromQuery] long? after)
    {
        Response.Headers.CacheControl = "no-store";
        if (await AuthenticateAsync() is not { } device)
        {
            return DeviceUnauthorized();
        }

        var result = await service.WaitForCommandsAsync(device, Math.Max(0, after ?? 0), HttpContext.RequestAborted);
        return Ok(result);
    }

    /// <summary>策略里没给下载地址的安装包（公司版 RustDesk）从这里下，支持断点续传；RustDesk 试点门店下到的是试点包。</summary>
    [HttpGet("artifacts/{packageName}")]
    public async Task<IActionResult> DownloadArtifact(string packageName)
    {
        Response.Headers.CacheControl = "no-store";
        if (await AuthenticateAsync() is not { } device)
        {
            return DeviceUnauthorized();
        }

        var result = await service.GetDeviceArtifactAsync(device, packageName);
        if (!result.Success)
        {
            return NotFound(result);
        }

        return PhysicalFile(result.Data!.Path, ApkContentType, result.Data.FileName, enableRangeProcessing: true);
    }

    /// <summary>
    /// 开机向导扫码开通时，系统从这里下载管家。向导手里没有任何凭据，所以这一个地址不认证。
    /// 不认证并不放松安全：安装包本身不含任何密钥，二维码里带着签名证书的校验值，系统装之前会核对，
    /// 被换过的包装不上；平板登记仍然要凭一次性开通码。
    /// </summary>
    [HttpGet(DeviceAgentProvisioning.AnonymousDownloadRoute)]
    public IActionResult DownloadProvisioningAgent()
    {
        // 地址固定而文件会随管家发版更换，任何一层都不许缓存旧包。
        Response.Headers.CacheControl = "no-store";
        var result = service.GetArtifact(DeviceAgentPackages.Agent);
        if (!result.Success)
        {
            return NotFound(result);
        }

        return PhysicalFile(result.Data!.Path, ApkContentType, result.Data.FileName, enableRangeProcessing: true);
    }

    private Task<DeviceAgentDevice?> AuthenticateAsync() =>
        service.AuthenticateAsync(
            Request.Headers[DeviceIdHeader].ToString(),
            Request.Headers[DeviceKeyHeader].ToString());

    /// <summary>平板所在网络的公网 IP（经反向代理时取可信转发头），随位置一起记录；取不到时为 null。</summary>
    private string? ResolveClientIp()
    {
        var ip = clientIpResolver?.Resolve(HttpContext) ?? HttpContext.Connection.RemoteIpAddress?.ToString();
        return string.IsNullOrWhiteSpace(ip) || ip == "unknown" ? null : ip;
    }

    private UnauthorizedObjectResult DeviceUnauthorized() =>
        Unauthorized(ApiResponse<object>.Error("设备凭据无效或已被吊销", DeviceAgentErrorCodes.Unauthorized));
}

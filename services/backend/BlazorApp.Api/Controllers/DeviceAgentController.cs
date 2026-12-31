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

        var result = await service.GetDevicePolicyAsync(device, ResolveClientIp());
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
    /// 唤醒通道（长轮询）：有比 after 更新的待执行指令，或丢失案件与平板手里的（lostRev）不一致就立即返回，否则最多挂 25 秒。
    /// 只回「有没有新指令、要不要马上同步」，指令与丢失模式本身仍走 policy 下发、结果仍走心跳回报，
    /// 通道断了也不影响 15 分钟一轮的同步。
    /// </summary>
    [HttpGet("commands/wait")]
    public async Task<IActionResult> WaitForCommands([FromQuery] long? after, [FromQuery] string? lostRev = null)
    {
        Response.Headers.CacheControl = "no-store";
        if (await AuthenticateAsync() is not { } device)
        {
            return DeviceUnauthorized();
        }

        var result = await service.WaitForCommandsAsync(
            device,
            Math.Max(0, after ?? 0),
            lostRev,
            ResolveClientIp(),
            HttpContext.RequestAborted);
        return Ok(result);
    }

    /// <summary>
    /// 丢失模式：平板批量上传丢失期间的位置（一次最多 100 条，断网时攒下的也从这里补传）。
    /// 平板见 4xx（401 / 408 / 429 除外）会丢掉这一批，所以只有正文本身不对才回 400；案件对不上照样回 200 让它停。
    /// </summary>
    [HttpPost("lost-mode/locations")]
    [RequestSizeLimit(DeviceAgentLostValues.MaxLocationBodyBytes)]
    [EnableRateLimiting(DeviceAgentRateLimits.LostLocationPolicy)]
    public async Task<IActionResult> UploadLostLocations([FromBody] JsonElement body)
    {
        Response.Headers.CacheControl = "no-store";
        if (await AuthenticateAsync() is not { } device)
        {
            return DeviceUnauthorized();
        }

        var result = await service.RecordLostLocationsAsync(device, body, ResolveClientIp());
        return result.Success ? Ok(result) : BadRequest(result);
    }

    /// <summary>
    /// 远程拍照：平板上传一张照片（正文是 JPEG 原始字节，每张单独一个请求，≤600 KB）。
    /// 永久拒收回 4xx（管家删掉本机这张、不再重试）；存储失败回 503、限流回 429（管家下一轮重试）。
    /// </summary>
    [HttpPut("photos/{commandId:long}/{lens}")]
    [RequestSizeLimit(DeviceAgentPhotoValues.MaxUploadBytes)]
    [EnableRateLimiting(DeviceAgentRateLimits.PhotoUploadPolicy)]
    public async Task<IActionResult> UploadPhoto(long commandId, string lens)
    {
        Response.Headers.CacheControl = "no-store";
        if (await AuthenticateAsync() is not { } device)
        {
            return DeviceUnauthorized();
        }

        if (!string.Equals(Request.ContentType?.Split(';')[0].Trim(), "image/jpeg", StringComparison.OrdinalIgnoreCase))
        {
            return StatusCode(
                StatusCodes.Status415UnsupportedMediaType,
                ApiResponse<object>.Error("只收 image/jpeg", DeviceAgentErrorCodes.PhotoUploadRejected));
        }

        var bytes = await ReadBodyAsync(DeviceAgentPhotoValues.MaxUploadBytes, HttpContext.RequestAborted);
        if (bytes is null)
        {
            return StatusCode(
                StatusCodes.Status413PayloadTooLarge,
                ApiResponse<object>.Error("照片超过 600 KB", DeviceAgentErrorCodes.PhotoUploadRejected));
        }

        var result = await service.RecordPhotoUploadAsync(
            device,
            commandId,
            lens,
            bytes,
            Request.Headers["X-Photo-Captured-At-Ms"].ToString(),
            Request.Headers["X-Photo-Dark"].ToString(),
            HttpContext.RequestAborted);
        if (result.Success)
        {
            return Ok(result);
        }

        return result.ErrorCode == DeviceAgentErrorCodes.PhotoStorageUnavailable
            ? StatusCode(StatusCodes.Status503ServiceUnavailable, result)
            : BadRequest(result);
    }

    /// <summary>读请求正文，最多 maxBytes 字节；超过返回 null（不把超大的正文整个读进内存）。</summary>
    private async Task<byte[]?> ReadBodyAsync(int maxBytes, CancellationToken cancellationToken)
    {
        if (Request.ContentLength is { } declared && declared > maxBytes)
        {
            return null;
        }

        using var buffer = new MemoryStream();
        var chunk = new byte[16 * 1024];
        try
        {
            int read;
            while ((read = await Request.Body.ReadAsync(chunk, cancellationToken)) > 0)
            {
                if (buffer.Length + read > maxBytes)
                {
                    return null;
                }

                buffer.Write(chunk, 0, read);
            }
        }
        catch (BadHttpRequestException error) when (error.StatusCode == StatusCodes.Status413PayloadTooLarge)
        {
            // Kestrel 按 RequestSizeLimit 截断时抛这个。
            return null;
        }

        return buffer.ToArray();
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

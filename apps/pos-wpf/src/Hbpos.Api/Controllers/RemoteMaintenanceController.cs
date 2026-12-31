using System.Security.Claims;
using Hbpos.Api.Auth;
using Hbpos.Api.Services;
using Hbpos.Contracts.Devices;
using Hbpos.Contracts.RemoteMaintenance;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace Hbpos.Api.Controllers;

[ApiController]
[Route("api/remote-maintenance")]
[Authorize(Policy = CashierAuthorizationPolicies.RemoteMaintenance)]
public sealed class RemoteMaintenanceController(
    IRemoteMaintenanceGateway gateway,
    IAppUpdateDeviceIdentityValidator identityValidator) : ControllerBase
{
    [HttpPost("prepare")]
    [RequestSizeLimit(16_384)]
    public async Task<IActionResult> Prepare([FromBody] RemoteMaintenancePrepareRequest request, CancellationToken cancellationToken)
    {
        if (request.OperationId == Guid.Empty || string.IsNullOrWhiteSpace(request.ComputerName))
            return BadRequest(new { code = "REMOTE_MAINTENANCE_INVALID_REQUEST", message = "operationId 和 computerName 必须提供" });
        var hardwareId = await GetCurrentHardwareIdAsync(DeviceSystems.Windows, cancellationToken);
        if (string.IsNullOrWhiteSpace(hardwareId)) return Unauthorized(new { code = "DEVICE_AUTH_INVALID", message = "设备授权信息无效或已过期" });
        var result = await gateway.PrepareAsync(hardwareId, request, cancellationToken);
        if (!result.Success) return StatusCode(MapStatus(result.StatusCode, result.Code), new { code = result.Code, message = result.Message });
        var data = result.Data!;
        var manifest = data.ArtifactManifest with
        {
            Rustdesk = data.ArtifactManifest.Rustdesk with { DownloadUrl = "api/remote-maintenance/artifacts/rustdesk" },
            StatusAgent = data.ArtifactManifest.StatusAgent with { DownloadUrl = "api/remote-maintenance/artifacts/status-agent" }
        };
        return Ok(data with { ArtifactManifest = manifest });
    }

    [HttpPost("commit")]
    [RequestSizeLimit(16_384)]
    public async Task<IActionResult> Commit([FromBody] RemoteMaintenanceCommitRequest request, CancellationToken cancellationToken)
    {
        if (request.OperationId == Guid.Empty || string.IsNullOrWhiteSpace(request.RustdeskId) || string.IsNullOrWhiteSpace(request.ClientVersion) || string.IsNullOrWhiteSpace(request.Password))
            return BadRequest(new { code = "REMOTE_MAINTENANCE_INVALID_REQUEST", message = "commit 参数不完整" });
        var hardwareId = await GetCurrentHardwareIdAsync(DeviceSystems.Windows, cancellationToken);
        if (string.IsNullOrWhiteSpace(hardwareId)) return Unauthorized(new { code = "DEVICE_AUTH_INVALID", message = "设备授权信息无效或已过期" });
        var result = await gateway.CommitAsync(hardwareId, request, cancellationToken);
        if (!result.Success) return StatusCode(MapStatus(result.StatusCode, result.Code), new { code = result.Code, message = result.Message });
        return Ok(result.Data);
    }

    /// <summary>
    /// 安卓平板 POS 拉取 RustDesk 服务器配置与 APK 信息；中心只认 AndroidTablet 设备。
    /// 下载地址改写成相对本 POS API 的路径，平板经本地接口分段下载。
    /// </summary>
    [HttpGet("android-client")]
    [ProducesResponseType(typeof(RemoteMaintenanceAndroidClientResponse), StatusCodes.Status200OK)]
    public async Task<IActionResult> AndroidClient(CancellationToken cancellationToken)
    {
        var hardwareId = await GetCurrentHardwareIdAsync(DeviceSystems.AndroidTablet, cancellationToken);
        if (string.IsNullOrWhiteSpace(hardwareId)) return Unauthorized(new { code = "DEVICE_AUTH_INVALID", message = "设备授权信息无效或已过期" });
        var result = await gateway.GetAndroidClientAsync(hardwareId, cancellationToken);
        if (!result.Success) return StatusCode(MapStatus(result.StatusCode, result.Code), new { code = result.Code, message = result.Message });
        var data = result.Data!;
        Response.Headers.CacheControl = "no-store";
        return Ok(data with { Artifact = data.Artifact with { DownloadUrl = "api/remote-maintenance/artifacts/" + RemoteMaintenanceGateway.AndroidRustdeskArtifactKind } });
    }

    /// <summary>安卓平板 POS 登记公司版 RustDesk 的 ID 与固定密码；登记后进公司地址簿。</summary>
    [HttpPost("android-register")]
    [RequestSizeLimit(16_384)]
    [ProducesResponseType(typeof(RemoteMaintenanceCommitResponse), StatusCodes.Status200OK)]
    public async Task<IActionResult> AndroidRegister([FromBody] RemoteMaintenanceAndroidRegisterRequest request, CancellationToken cancellationToken)
    {
        if (request.OperationId == Guid.Empty || string.IsNullOrWhiteSpace(request.RustdeskId)
            || string.IsNullOrWhiteSpace(request.ClientVersion) || string.IsNullOrWhiteSpace(request.Password))
            return BadRequest(new { code = "REMOTE_MAINTENANCE_INVALID_REQUEST", message = "登记参数不完整" });
        var hardwareId = await GetCurrentHardwareIdAsync(DeviceSystems.AndroidTablet, cancellationToken);
        if (string.IsNullOrWhiteSpace(hardwareId)) return Unauthorized(new { code = "DEVICE_AUTH_INVALID", message = "设备授权信息无效或已过期" });
        var result = await gateway.RegisterAndroidAsync(hardwareId, request, cancellationToken);
        if (!result.Success) return AndroidFailure(result.StatusCode, result.Code, result.Message);
        // 响应里有 monitor token，不能被缓存。
        Response.Headers.CacheControl = "no-store";
        return Ok(result.Data);
    }

    /// <summary>安卓平板 POS 上报 RustDesk 状态，供中心远程维护列表显示在线与服务状态。</summary>
    [HttpPost("android-heartbeat")]
    [RequestSizeLimit(4_096)]
    [ProducesResponseType(StatusCodes.Status204NoContent)]
    public async Task<IActionResult> AndroidHeartbeat([FromBody] RemoteMaintenanceAndroidHeartbeatRequest request, CancellationToken cancellationToken)
    {
        if (request.DeviceId == Guid.Empty || string.IsNullOrWhiteSpace(request.MonitorToken) || request.MonitorToken.Length > 512
            || request.Sequence <= 0 || string.IsNullOrWhiteSpace(request.ServiceStatus))
            return BadRequest(new { code = "REMOTE_MAINTENANCE_INVALID_REQUEST", message = "心跳参数不完整" });
        // 只接受已授权设备的请求；token 与设备的对应关系由中心核对。
        var hardwareId = await GetCurrentHardwareIdAsync(DeviceSystems.AndroidTablet, cancellationToken);
        if (string.IsNullOrWhiteSpace(hardwareId)) return Unauthorized(new { code = "DEVICE_AUTH_INVALID", message = "设备授权信息无效或已过期" });
        var result = await gateway.SendAndroidHeartbeatAsync(request, cancellationToken);
        if (!result.Success) return AndroidFailure(result.StatusCode, result.Code, result.Message);
        return NoContent();
    }

    /// <summary>
    /// 安卓登记 / 心跳的失败响应：附带 errorCode（收银 App 传输层只读它），
    /// 并且绝不把中心的 401 原样返回——App 会把 401 当成收银员会话失效而登出。
    /// </summary>
    private ObjectResult AndroidFailure(int statusCode, string? code, string? message)
    {
        var status = MapStatus(statusCode, code);
        if (status == StatusCodes.Status401Unauthorized) status = StatusCodes.Status409Conflict;
        return StatusCode(status, new { code, errorCode = code, message });
    }

    [HttpGet("artifacts/{kind}")]
    public async Task<IActionResult> Artifact(string kind, CancellationToken cancellationToken)
    {
        var hardwareId = await GetCurrentHardwareIdAsync(kind == RemoteMaintenanceGateway.AndroidRustdeskArtifactKind ? DeviceSystems.AndroidTablet : DeviceSystems.Windows, cancellationToken);
        if (string.IsNullOrWhiteSpace(hardwareId)) return Unauthorized(new { code = "DEVICE_AUTH_INVALID", message = "设备授权信息无效或已过期" });
        // 安卓 APK 走支持 Range 的透传路径；rustdesk / status-agent 维持原来的整包下载。
        if (kind == RemoteMaintenanceGateway.AndroidRustdeskArtifactKind)
            return await AndroidArtifactAsync(hardwareId, cancellationToken);
        var result = await gateway.DownloadArtifactAsync(hardwareId, kind, cancellationToken);
        if (!result.Success) return StatusCode(MapStatus(result.StatusCode, result.Code), new { code = result.Code, message = result.Message });
        Response.Headers.CacheControl = "no-store";
        return File(result.Data!, "application/octet-stream");
    }

    private async Task<IActionResult> AndroidArtifactAsync(string hardwareId, CancellationToken cancellationToken)
    {
        var range = Request.Headers.Range.ToString();
        var ifRange = Request.Headers.IfRange.ToString();
        var result = await gateway.DownloadAndroidArtifactAsync(
            hardwareId,
            string.IsNullOrWhiteSpace(range) ? null : range,
            string.IsNullOrWhiteSpace(ifRange) ? null : ifRange,
            cancellationToken);
        if (!result.Success) return StatusCode(MapStatus(result.StatusCode, result.Code), new { code = result.Code, message = result.Message });
        var download = result.Data!;
        await using (download.Content)
        {
            // 状态码与分段相关响应头按中心原样透传，平板按 206 + Content-Range 拼接、按 416 重新开始。
            Response.StatusCode = download.StatusCode;
            Response.Headers.CacheControl = "no-store";
            if (!string.IsNullOrWhiteSpace(download.ContentRange)) Response.Headers.ContentRange = download.ContentRange;
            if (!string.IsNullOrWhiteSpace(download.AcceptRanges)) Response.Headers.AcceptRanges = download.AcceptRanges;
            if (!string.IsNullOrWhiteSpace(download.ETag)) Response.Headers.ETag = download.ETag;
            if (download.LastModified is { } lastModified) Response.Headers.LastModified = lastModified.ToString("R");
            if (download.StatusCode != StatusCodes.Status416RangeNotSatisfiable) Response.ContentType = ApkContentType;
            if (download.ContentLength is { } length) Response.ContentLength = length;
            await download.Content.CopyToAsync(Response.Body, cancellationToken);
        }
        return new EmptyResult();
    }

    private const string ApkContentType = "application/vnd.android.package-archive";

    // 中心返回 401（内部密钥不对等）是服务端配置问题，按 503 返回，避免客户端把收银员登出。
    private static int MapStatus(int statusCode, string? code) => statusCode == StatusCodes.Status401Unauthorized
        && code == "REMOTE_MAINTENANCE_INTERNAL_AUTH_REQUIRED"
        ? StatusCodes.Status503ServiceUnavailable
        : statusCode > 0 ? statusCode : code switch
    {
        "REMOTE_MAINTENANCE_DISABLED" or "REMOTE_MAINTENANCE_NOT_READY" or "REMOTE_MAINTENANCE_ANDROID_NOT_READY"
            or "REMOTE_MAINTENANCE_ANDROID_REGISTRATION_DISABLED" => 503,
        "REMOTE_MAINTENANCE_PASSWORD_MISMATCH" or "REMOTE_MAINTENANCE_OPERATION_INVALID" => 409,
        _ => 400
    };

    // deviceSystem：本接口允许的设备系统（安卓接口只认安卓平板收银，其余只认 Windows 收银机）。
    private async Task<string?> GetCurrentHardwareIdAsync(string deviceSystem, CancellationToken cancellationToken)
    {
        var hardwareId = User.FindFirstValue(DeviceAuthConstants.HardwareIdClaim)?.Trim();
        var authorization = Request.Headers.Authorization.ToString();
        if (string.IsNullOrWhiteSpace(hardwareId)
            || !authorization.StartsWith(DeviceAuthConstants.BearerPrefix, StringComparison.OrdinalIgnoreCase))
            return null;
        var authorizationCode = authorization[DeviceAuthConstants.BearerPrefix.Length..].Trim();
        if (string.IsNullOrWhiteSpace(authorizationCode)) return null;
        var validated = await identityValidator.ValidateAsync(
            hardwareId,
            authorizationCode,
            User.FindFirstValue(DeviceAuthConstants.StoreCodeClaim) ?? string.Empty,
            User.FindFirstValue(DeviceAuthConstants.DeviceCodeClaim) ?? string.Empty,
            deviceSystem,
            cancellationToken);
        return validated?.HardwareId;
    }
}

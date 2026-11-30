using BlazorApp.Api.Interfaces;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.DTOs;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace BlazorApp.Api.Controllers;

[ApiController]
[Route("api/pos-ipad/ota-rollout")]
[Authorize]
public sealed class PosIpadOtaRolloutController(IPosIpadOtaPolicyService service)
    : ControllerBase
{
    [HttpGet]
    [Authorize(Policy = Permissions.System.ViewAppDownloads)]
    public async Task<IActionResult> Get([FromQuery] string? platform = null)
    {
        // 每个平台（ios = iPad 缺省 / android = 安卓平板）各有一条全局基线。
        return Ok(await service.GetRolloutAsync(platform));
    }

    [HttpPut]
    [Authorize(Policy = Permissions.System.ManageAppDownloads)]
    public async Task<IActionResult> Put(
        [FromBody] PosIpadOtaRolloutRequest request,
        [FromQuery] string? platform = null
    )
    {
        var response = await service.SetRolloutAsync(
            request,
            User.Identity?.Name ?? "System",
            platform
        );
        return response.ErrorCode
            is AppUpdatePolicyErrorCodes.VersionRequired
                or AppUpdatePolicyErrorCodes.VersionConflict
            ? Conflict(response)
            : Ok(response);
    }
}

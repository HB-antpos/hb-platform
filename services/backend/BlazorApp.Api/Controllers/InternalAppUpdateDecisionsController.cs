using BlazorApp.Api.Authentication;
using BlazorApp.Api.Interfaces;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.DTOs;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace BlazorApp.Api.Controllers;

[ApiController]
[Route("api/internal/app-update-decisions/pos-ipad")]
[Authorize(
    AuthenticationSchemes = ServiceApiTokenAuthenticationDefaults.AuthenticationScheme,
    Policy = ServiceApiScopes.ReadAppUpdateDecisions
)]
public sealed class InternalAppUpdateDecisionsController(
    INativeAppUpdatePolicyService nativeService,
    IPosIpadOtaPolicyService otaService
) : ControllerBase
{
    [HttpPost("native")]
    public async Task<IActionResult> Native([FromBody] PosIpadNativeDecisionRequest request)
    {
        var decision = await nativeService.GetPosIpadNativeDecisionAsync(request);
        return Ok(ApiResponse<NativeAppUpdateDecisionDto>.OK(decision));
    }

    [HttpPost("ota")]
    public async Task<IActionResult> Ota([FromBody] PosIpadOtaDecisionRequest request)
    {
        var decision = await otaService.GetDecisionAsync(request);
        return Ok(ApiResponse<PosIpadOtaDecisionDto>.OK(decision));
    }

    // 安卓平板单独一个入口：iPad 的 ota 接口请求 / 响应合同一个字段都不动；
    // 旧主 API 没有这个路由时 POS API 拿到 404 → 回 503，App 落到「未检查」照常收银，不会误拿 iPad 决策。
    [HttpPost("android-ota")]
    public async Task<IActionResult> AndroidOta([FromBody] PosIpadOtaDecisionRequest request)
    {
        var decision = await otaService.GetAndroidDecisionAsync(request);
        return Ok(ApiResponse<PosIpadAndroidOtaDecisionDto>.OK(decision));
    }
}

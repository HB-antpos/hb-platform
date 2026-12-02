using BlazorApp.Api.Interfaces;
using BlazorApp.Shared.DTOs;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace BlazorApp.Api.Controllers;

/// <summary>
/// 安卓 Pad POS 原生最低构建号的匿名判定入口。平板在登录 / 设备认证前就要调用，所以不能要求登录；
/// 语义与 Mobile 安卓（api/app-updates/mobile-android）相同。
/// </summary>
[ApiController]
[Route("api/app-updates/pos-ipad-android")]
public sealed class PosIpadAndroidAppUpdatesController(
    IPosIpadAndroidNativeUpdatePolicyService service
) : ControllerBase
{
    [HttpGet]
    [AllowAnonymous]
    public async Task<IActionResult> Check([FromQuery] string? build)
    {
        // build 缺失或非法时服务返回 none（fail-open），这里不做 400 拦截。
        var decision = await service.GetDecisionAsync(build);
        return Ok(ApiResponse<MobileAndroidNativeUpdateDecisionDto>.OK(decision));
    }
}

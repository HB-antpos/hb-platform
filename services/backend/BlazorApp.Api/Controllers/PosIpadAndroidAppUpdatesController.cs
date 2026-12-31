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
    public async Task<IActionResult> Check(
        [FromQuery] string? build,
        // 灰度身份（均可选）：门店编号、系统设备编号（hbpos_device_code）、硬件识别码（hbpos_hardware_id）的 SHA-256。
        // 硬件识别码绝不能以原文出现在 URL 里（查询串会进访问日志，且它能换出设备授权码）。
        // 旧版平板不传，只会命中全量策略；缺失或对不上时服务一律按 none 处理。
        [FromQuery] string? storeCode = null,
        [FromQuery] string? deviceCode = null,
        [FromQuery] string? hardwareIdSha256 = null
    )
    {
        // build 缺失或非法时服务返回 none（fail-open），这里不做 400 拦截。
        var decision = await service.GetDecisionAsync(
            build,
            new AndroidApkDecisionIdentity(storeCode, deviceCode, hardwareIdSha256)
        );
        return Ok(ApiResponse<MobileAndroidNativeUpdateDecisionDto>.OK(decision));
    }
}

using BlazorApp.Api.Features.FaceMatch;
using BlazorApp.Api.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;

namespace BlazorApp.Api.Controllers;

/// <summary>
/// 收银端读取比对提醒里的两张照片。收银端没有主后台的登录凭据，凭的是 256 位随机令牌：30 分钟失效，
/// 判断或撤回后立即失效，每次读取都写审计。任何原因读不到都是同一个空 404，不泄露失效原因。
/// </summary>
[ApiController]
[Route(FaceHitAlerts.PhotoRoute)]
[AllowAnonymous]
public sealed class PublicPosMessagePhotoController(
    FaceHitAlerts alerts, ILogger<PublicPosMessagePhotoController> logger) : ControllerBase
{
    [HttpGet("{imageId}/{token}")]
    [EnableRateLimiting(PosMessagePhotoRateLimits.PolicyName)]
    public async Task<IActionResult> Get(string imageId, string token, CancellationToken cancellationToken)
    {
        Response.Headers.CacheControl = "no-store";
        Response.Headers.Pragma = "no-cache";
        Response.Headers["Referrer-Policy"] = "no-referrer";
        Response.Headers["X-Content-Type-Options"] = "nosniff";
        try
        {
            var photo = await alerts.ReadPosPhotoAsync(imageId, token, cancellationToken);
            return photo == null ? NotFound() : File(photo.Bytes, photo.ContentType);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            // 日志不带地址：令牌就是凭据。
            logger.LogError(ex, "POS message photo read failed: Image={ImageId}", Guid.TryParse(imageId, out var id) ? id : Guid.Empty);
            return StatusCode(503);
        }
    }
}

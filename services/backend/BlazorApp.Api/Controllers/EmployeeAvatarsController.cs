using BlazorApp.Api.Features.EmployeeAvatars;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.DTOs;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace BlazorApp.Api.Controllers;

/// <summary>
/// 员工真实头像。本人的几个接口登录就能用，不要求「维护员工个人信息」权限：没有那个权限的店员也必须交得了照片。
/// 照片直接放在请求正文里（image/jpeg），检查不过不保存。
/// </summary>
[ApiController]
[Route("api/employee-avatars")]
[Authorize]
public sealed class EmployeeAvatarsController(EmployeeAvatarService service) : ControllerBase
{
    [HttpGet("me")]
    public async Task<IActionResult> GetMine(CancellationToken cancellationToken) => Map(await service.GetMineAsync(cancellationToken));

    [HttpPost("me/check")]
    [RequestSizeLimit(EmployeeAvatarService.MaximumUploadBytes)]
    public async Task<IActionResult> Check(CancellationToken cancellationToken) =>
        Map(await service.CheckAsync(await ReadBodyAsync(cancellationToken), cancellationToken));

    [HttpPost("me/submissions")]
    [RequestSizeLimit(EmployeeAvatarService.MaximumUploadBytes)]
    public async Task<IActionResult> Submit([FromQuery] bool forceReview, CancellationToken cancellationToken) =>
        Map(await service.SubmitAsync(await ReadBodyAsync(cancellationToken), forceReview, cancellationToken));

    [HttpDelete("me/pending")]
    public async Task<IActionResult> Withdraw(CancellationToken cancellationToken) =>
        Map(await service.RemoveMineAsync(current: false, cancellationToken));

    [HttpDelete("me/current")]
    public async Task<IActionResult> Remove(CancellationToken cancellationToken) =>
        Map(await service.RemoveMineAsync(current: true, cancellationToken));

    [HttpPost("thumbnails")]
    public async Task<IActionResult> GetThumbnails([FromBody] EmployeeAvatarThumbnailsRequest request, CancellationToken cancellationToken) =>
        Map(await service.GetThumbnailsAsync(request, cancellationToken));

    [HttpGet("users/{userGuid}/photo")]
    public async Task<IActionResult> GetPhoto(string userGuid, CancellationToken cancellationToken) =>
        Map(await service.GetPhotoAsync(userGuid, cancellationToken));

    [HttpGet("reviews/summary")]
    [Authorize(Policy = Permissions.EmployeeProfiles.ReviewAvatarManagedStore)]
    public async Task<IActionResult> GetReviewSummary(CancellationToken cancellationToken) =>
        Map(await service.GetReviewSummaryAsync(cancellationToken));

    [HttpGet("reviews/pending")]
    [Authorize(Policy = Permissions.EmployeeProfiles.ReviewAvatarManagedStore)]
    public async Task<IActionResult> GetPending(CancellationToken cancellationToken) => Map(await service.GetPendingAsync(cancellationToken));

    [HttpGet("reviews/missing")]
    [Authorize(Policy = Permissions.EmployeeProfiles.ReviewAvatarManagedStore)]
    public async Task<IActionResult> GetMissing(CancellationToken cancellationToken) => Map(await service.GetMissingAsync(cancellationToken));

    [HttpGet("reviews/{id}")]
    [Authorize(Policy = Permissions.EmployeeProfiles.ReviewAvatarManagedStore)]
    public async Task<IActionResult> GetReview(string id, CancellationToken cancellationToken) =>
        Map(await service.GetReviewAsync(id, cancellationToken));

    [HttpPost("reviews/{id}/approve")]
    [Authorize(Policy = Permissions.EmployeeProfiles.ReviewAvatarManagedStore)]
    public async Task<IActionResult> Approve(string id) => Map(await service.ApproveAsync(id));

    [HttpPost("reviews/{id}/reject")]
    [Authorize(Policy = Permissions.EmployeeProfiles.ReviewAvatarManagedStore)]
    public async Task<IActionResult> Reject(string id, [FromBody] EmployeeAvatarRejectRequest request) =>
        Map(await service.RejectAsync(id, request));

    private async Task<byte[]> ReadBodyAsync(CancellationToken cancellationToken)
    {
        using var buffer = new MemoryStream();
        await Request.Body.CopyToAsync(buffer, cancellationToken);
        return buffer.ToArray();
    }

    private IActionResult Map<T>(ApiResponse<T> result) => result.ErrorCode switch
    {
        EmployeeAvatarService.ForbiddenCode or EmployeeAvatarService.NotOpenCode => StatusCode(StatusCodes.Status403Forbidden, result),
        EmployeeAvatarService.NotFoundCode => NotFound(result),
        EmployeeAvatarService.ConflictCode => Conflict(result),
        EmployeeAvatarService.StorageCode => StatusCode(StatusCodes.Status503ServiceUnavailable, result),
        EmployeeAvatarService.InvalidImageCode or EmployeeAvatarService.CheckFailedCode or EmployeeAvatarService.InvalidReasonCode =>
            BadRequest(result),
        _ => Ok(result),
    };
}

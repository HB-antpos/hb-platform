using System.Security.Claims;
using BlazorApp.Api.Features.Mail;
using BlazorApp.Api.Interfaces;
using BlazorApp.Api.Services;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.DTOs;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace BlazorApp.Api.Controllers.React;

/// <summary>
/// 员工 App 邮件 + 网页后台「分店邮箱」。
/// 门禁：Mail.StoreUse（分店邮箱）、Mail.PersonalUse（个人工作邮箱）、Mail.Manage（后台接入与发信记录，看不到邮件内容）。
/// 具体能不能碰某个邮箱由 <see cref="IMailService"/> 按归属再判一次；新权限码不写入任何角色，上线后由管理员显式授予。
/// 分店范围用「可管理分店」口径：店长只含主分店，管理员不限。
/// </summary>
[ApiController]
[Route("api/react/v1/mail")]
[Authorize]
public sealed class MailController : ControllerBase
{
    private readonly IMailService _service;
    private readonly IMailTranslationService _translation;
    private readonly ICurrentUserService _currentUserService;
    private readonly ICurrentUserManageableStoreScopeService _scopeService;
    private readonly IAuthorizationService _authorizationService;

    public MailController(
        IMailService service,
        IMailTranslationService translation,
        ICurrentUserService currentUserService,
        ICurrentUserManageableStoreScopeService scopeService,
        IAuthorizationService authorizationService)
    {
        _service = service;
        _translation = translation;
        _currentUserService = currentUserService;
        _scopeService = scopeService;
        _authorizationService = authorizationService;
    }

    // ───────────── 网页后台 ─────────────

    [HttpGet("admin/store-accounts")]
    [Authorize(Policy = Permissions.Mail.Manage)]
    public async Task<IActionResult> ListStoreAccounts(CancellationToken ct) =>
        ToActionResult(await _service.ListStoreAccountsAsync(ct));

    /// <summary>接入或更换分店邮箱（先试登录，密码不对不保存）；密码只进不出。</summary>
    [HttpPut("admin/store-accounts")]
    [Authorize(Policy = Permissions.Mail.Manage)]
    public async Task<IActionResult> UpsertStoreAccount([FromBody] StoreMailAccountRequest? request, CancellationToken ct) =>
        ToActionResult(await _service.UpsertStoreAccountAsync(await ResolveActorAsync(), request, ct));

    [HttpPost("admin/store-accounts/{id}/disable")]
    [Authorize(Policy = Permissions.Mail.Manage)]
    public async Task<IActionResult> Disable(string id, CancellationToken ct) =>
        ToActionResult(await _service.SetStoreAccountDisabledAsync(await ResolveActorAsync(), id, true, ct));

    [HttpPost("admin/store-accounts/{id}/enable")]
    [Authorize(Policy = Permissions.Mail.Manage)]
    public async Task<IActionResult> Enable(string id, CancellationToken ct) =>
        ToActionResult(await _service.SetStoreAccountDisabledAsync(await ResolveActorAsync(), id, false, ct));

    [HttpGet("admin/send-jobs")]
    [Authorize(Policy = Permissions.Mail.Manage)]
    public async Task<IActionResult> ListSendJobs(
        [FromQuery] string? accountId, [FromQuery] int page, [FromQuery] int pageSize, CancellationToken ct) =>
        ToActionResult(await _service.ListSendJobsAsync(accountId, page, pageSize, ct));

    // ───────────── 员工 App ─────────────

    /// <summary>我能用的邮箱：自己接入的个人邮箱（可以有多个）+ 范围内的分店邮箱。</summary>
    [HttpGet("accounts")]
    public async Task<IActionResult> ListAccounts(CancellationToken ct)
    {
        var actor = await ResolveActorAsync();
        if (!actor.CanUseStore && !actor.CanUsePersonal) return Forbid();
        return ToActionResult(await _service.ListMyAccountsAsync(actor, ct));
    }

    /// <summary>接入一个个人邮箱，或给自己已接入的邮箱更新密码（按地址判断）。</summary>
    [HttpPut("accounts/personal")]
    [Authorize(Policy = Permissions.Mail.PersonalUse)]
    public async Task<IActionResult> ConnectPersonal([FromBody] ConnectMailAccountRequest? request, CancellationToken ct) =>
        ToActionResult(await _service.ConnectPersonalAsync(await ResolveActorAsync(), request, ct));

    [HttpDelete("accounts/personal/{accountId}")]
    [Authorize(Policy = Permissions.Mail.PersonalUse)]
    public async Task<IActionResult> DisconnectPersonal(string accountId, CancellationToken ct) =>
        ToActionResult(await _service.DisconnectPersonalAsync(await ResolveActorAsync(), accountId, ct));

    [HttpPut("accounts/{accountId}/preference")]
    public async Task<IActionResult> UpdatePreference(string accountId, [FromBody] MailPreferenceRequest? request, CancellationToken ct) =>
        ToActionResult(await _service.UpdatePreferenceAsync(await ResolveActorAsync(), accountId, request, ct));

    [HttpGet("accounts/{accountId}/folders")]
    public async Task<IActionResult> ListFolders(string accountId, [FromQuery] bool custom, CancellationToken ct) =>
        ToActionResult(await _service.ListFoldersAsync(await ResolveActorAsync(), accountId, custom, ct));

    [HttpGet("accounts/{accountId}/messages")]
    public async Task<IActionResult> List(
        string accountId,
        [FromQuery] string? folder,
        [FromQuery] string? search,
        [FromQuery] bool unreadOnly,
        [FromQuery] string? filter,
        [FromQuery] int offset,
        [FromQuery] int limit,
        CancellationToken ct) =>
        // filter：all / unread / read / flagged / attachments；旧版 App 只传 unreadOnly。
        ToActionResult(await _service.ListAsync(
            await ResolveActorAsync(), accountId, folder, search, MailListFilters.Normalize(filter, unreadOnly), offset, limit, ct));

    /// <summary>读一封信（同时标已读）。</summary>
    [HttpGet("accounts/{accountId}/messages/{uid}")]
    public async Task<IActionResult> Get(string accountId, string uid, [FromQuery] string? folder, CancellationToken ct) =>
        ToActionResult(await _service.GetAsync(await ResolveActorAsync(), accountId, folder, uid, ct));

    [HttpGet("accounts/{accountId}/messages/{uid}/attachments/{index:int}")]
    public async Task<IActionResult> GetAttachment(
        string accountId, string uid, int index, [FromQuery] string? folder, CancellationToken ct)
    {
        var result = await _service.GetAttachmentAsync(await ResolveActorAsync(), accountId, folder, uid, index, ct);
        if (!result.Success || result.Data is null) return ToActionResult(result);
        // 附件一律当下载处理且禁止嗅探类型，防止 html / svg 附件在 App 的 WebView 里被当页面执行。
        Response.Headers["X-Content-Type-Options"] = "nosniff";
        return File(result.Data.Bytes, result.Data.ContentType, result.Data.FileName);
    }

    [HttpPost("accounts/{accountId}/messages/{uid}/read")]
    public async Task<IActionResult> SetRead(string accountId, string uid, [FromQuery] string? folder, [FromQuery] bool read = true, CancellationToken ct = default) =>
        ToActionResult(await _service.SetReadAsync(await ResolveActorAsync(), accountId, folder, uid, read, ct));

    /// <summary>同一个文件夹里的几封信一起标已读 / 未读（列表里多选后用）。</summary>
    [HttpPost("accounts/{accountId}/messages/read")]
    public async Task<IActionResult> SetReadMany(string accountId, [FromBody] MailBulkReadRequest? request, CancellationToken ct) =>
        ToActionResult(await _service.SetReadManyAsync(await ResolveActorAsync(), accountId, request, ct));

    /// <summary>移到「已删除」（可恢复），不永久删除。</summary>
    [HttpPost("accounts/{accountId}/messages/{uid}/trash")]
    public async Task<IActionResult> Trash(string accountId, string uid, [FromQuery] string? folder, CancellationToken ct) =>
        ToActionResult(await _service.MoveToTrashAsync(await ResolveActorAsync(), accountId, folder, uid, ct));

    /// <summary>翻译一封信里的一段。正文由 App 传：信已经显示在手机上，不用为了翻译再登录一次邮件服务器。</summary>
    [HttpPost("accounts/{accountId}/translation")]
    public async Task<IActionResult> Translate(string accountId, [FromBody] MailTranslationRequest? request, CancellationToken ct) =>
        ToActionResult(await _translation.TranslateAsync(await ResolveActorAsync(), accountId, request, ct));

    /// <summary>把要说的中文写成一封完整的英文信，称呼、语气和落款按要回的那封信来配。</summary>
    [HttpPost("accounts/{accountId}/draft-translation")]
    public async Task<IActionResult> TranslateDraft(string accountId, [FromBody] MailDraftTranslationRequest? request, CancellationToken ct) =>
        ToActionResult(await _translation.TranslateDraftAsync(await ResolveActorAsync(), accountId, request, ct));

    /// <summary>发信（附件 base64 内联，合计上限见配置，默认 20 MB）。同一个 clientRequestId 重复提交只发一封。</summary>
    [HttpPost("send")]
    [RequestSizeLimit(40_000_000)]
    public async Task<IActionResult> Send([FromBody] SendMailRequest? request, CancellationToken ct)
    {
        var actor = await ResolveActorAsync();
        if (!actor.CanUseStore && !actor.CanUsePersonal) return Forbid();
        return ToActionResult(await _service.SendAsync(actor, request, ct));
    }

    private async Task<MailActor> ResolveActorAsync()
    {
        // 「可管理分店」口径：店长只含主分店，管理员不限。
        var scope = await _scopeService.GetScopeAsync();
        var userName = _currentUserService.GetCurrentUsername();
        var canStore = (await _authorizationService.AuthorizeAsync(User, null, Permissions.Mail.StoreUse)).Succeeded;
        var canPersonal = (await _authorizationService.AuthorizeAsync(User, null, Permissions.Mail.PersonalUse)).Succeeded;
        return new MailActor(
            _currentUserService.GetCurrentUserGuid(),
            userName,
            User.FindFirst("fullName")?.Value ?? userName,
            scope.IsAllowed && scope.IsAdmin,
            scope.IsAllowed ? scope.StoreCodes : Array.Empty<string>(),
            canStore,
            canPersonal,
            User.Claims.Any(claim => claim.Type == ClaimTypes.Role && Permissions.IsSuperAdminRole(claim.Value)));
    }

    private IActionResult ToActionResult<T>(ApiResponse<T> result) =>
        result.Success ? Ok(result) : StatusCode(MapStatusCode(result.ErrorCode), result);

    internal static int MapStatusCode(string? errorCode) =>
        errorCode switch
        {
            MailErrorCodes.Forbidden or MailErrorCodes.TranslateNotAllowed => StatusCodes.Status403Forbidden,
            MailErrorCodes.NotFound => StatusCodes.Status404NotFound,
            MailErrorCodes.Conflict or MailErrorCodes.AuthFailed => StatusCodes.Status409Conflict,
            MailErrorCodes.RateLimited or MailErrorCodes.TranslateLimit => StatusCodes.Status429TooManyRequests,
            MailErrorCodes.Unavailable or MailErrorCodes.TranslateFailed => StatusCodes.Status502BadGateway,
            MailErrorCodes.Disabled => StatusCodes.Status503ServiceUnavailable,
            _ => StatusCodes.Status400BadRequest,
        };
}

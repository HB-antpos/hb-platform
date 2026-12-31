using System.Globalization;
using System.Security.Claims;
using BlazorApp.Api.Features.FaceMatch;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.DTOs;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace BlazorApp.Api.Controllers.React;

/// <summary>
/// 门店人脸比对服务管理端（Web 后台 /system/face-match，设计 13.4、14.5）。
/// 权限互相独立：FaceMatch.Manage（员工同意 / 登记 / 审计）、FaceMatch.Settings.Manage（门店档案）、StoreTraffic.View（客流统计）、
/// FaceMatch.Unwelcome.Manage / Approve / Review（名单提交 / 批准 / 复核）、Hits.View / Notify（只读看命中 / 收命中通知）。
/// Admin 角色靠角色放行。
/// 所有响应都带 no-store；图片只经服务端转发字节（Content-Type 只会是 image/jpeg 或 image/png，nosniff）。
/// 业务错误统一转成 ApiResponse（errorCode 是 Web 文案映射的契约），消息固定，不含图片、对象键、密钥。
/// </summary>
[ApiController]
[Route("api/react/v1/face-match")]
[Authorize]
[FaceCameraNoStore]
public sealed class FaceMatchController(
    IFaceStoreProfileService profileService,
    IFaceStaffService staffService,
    IFaceTrafficService trafficService,
    IFaceUnwelcomeService unwelcomeService,
    IFaceCaptureResultService resultService,
    IFaceHitResultService hitService,
    IFaceThumbnailService thumbnailService,
    IAuthorizationService authorizationService) : ControllerBase
{
    private const int MaxFormFiles = 6;

    /// <summary>
    /// 已下线的旧客流权限码（2026-11-30 被 StoreTraffic.View 取代，迁移 20261130_SplitFacePermissions.sql 停用）。
    /// 不再是 Permissions 常量（种子与常量必须一一对应），只在 <see cref="CanViewTrafficAsync"/> 里过渡期兼容，下个版本删除。
    /// </summary>
    internal const string RetiredTrafficPermission = "FaceMatch.Traffic.View";

    // ---------- 配置 ----------

    /// <summary>功能开关与当前账号的权限标志；持有任一人脸比对相关权限（含分店客流）即可读取。</summary>
    [HttpGet("config")]
    public async Task<IActionResult> Config(CancellationToken cancellationToken)
    {
        var flags = await ResolveFlagsAsync();
        // HitsView 已涵盖 Images.View / Hits.View / Review / Notify。
        if (!flags.Manage && !flags.SettingsManage && !flags.TrafficView && !flags.UnwelcomeManage && !flags.UnwelcomeApprove
            && !flags.HitsView)
        {
            return Forbidden();
        }

        return await RunAsync(() => profileService.GetConfigAsync(flags, cancellationToken));
    }

    // ---------- 门店档案（FaceMatch.Settings.Manage：2026-11-30 从 FaceMatch.Manage 拆出） ----------

    [HttpGet("profiles")]
    [Authorize(Policy = Permissions.FaceMatch.Settings.Manage)]
    public Task<IActionResult> ListProfiles(CancellationToken cancellationToken) =>
        RunAsync(() => profileService.ListAsync(cancellationToken));

    [HttpGet("profiles/{storeCode}")]
    [Authorize(Policy = Permissions.FaceMatch.Settings.Manage)]
    public Task<IActionResult> GetProfile(string storeCode, CancellationToken cancellationToken) =>
        RunAsync(() => profileService.GetAsync(storeCode, cancellationToken));

    /// <summary>只算闸门、不保存：表单实时提示「哪些项仍阻塞保存」和「哪些合规记录还没补（警告，不阻塞）」。</summary>
    [HttpPost("profiles/{storeCode}/check")]
    [Authorize(Policy = Permissions.FaceMatch.Settings.Manage)]
    public Task<IActionResult> CheckProfile(
        string storeCode, [FromBody] FaceStoreProfileUpdateRequest? request, CancellationToken cancellationToken) =>
        RunAsync(() => profileService.CheckAsync(storeCode, request ?? new(), cancellationToken));

    [HttpPut("profiles/{storeCode}")]
    [Authorize(Policy = Permissions.FaceMatch.Settings.Manage)]
    public Task<IActionResult> UpdateProfile(
        string storeCode, [FromBody] FaceStoreProfileUpdateRequest? request, CancellationToken cancellationToken) =>
        RunAsync(() => profileService.UpdateAsync(storeCode, request ?? new(), ResolveActor(), cancellationToken));

    // ---------- 员工同意与登记 ----------

    [HttpGet("staff")]
    [Authorize(Policy = Permissions.FaceMatch.Manage)]
    public Task<IActionResult> ListStaff(
        [FromQuery] string? storeCode, [FromQuery] string? keyword, CancellationToken cancellationToken) =>
        RunAsync(() => staffService.ListStaffAsync(storeCode ?? string.Empty, keyword, cancellationToken));

    [HttpGet("consents")]
    [Authorize(Policy = Permissions.FaceMatch.Manage)]
    public Task<IActionResult> ListConsents(
        [FromQuery] string? userGuid, [FromQuery] bool includeWithdrawn, CancellationToken cancellationToken) =>
        RunAsync(() => staffService.ListConsentsAsync(userGuid, includeWithdrawn, cancellationToken));

    /// <summary>multipart/form-data：userGuid、consentVersion、signedAtUtc、method、nswNoticeDate，文件字段 scan。</summary>
    [HttpPost("consents")]
    [Authorize(Policy = Permissions.FaceMatch.Manage)]
    [RequestSizeLimit(16 * 1024 * 1024)]
    public Task<IActionResult> CreateConsent(CancellationToken cancellationToken) =>
        RunAsync(async () =>
        {
            var form = await ReadFormAsync(cancellationToken);
            var scans = await ReadFilesAsync(form, "scan", FaceMatchRules.MaxConsentScanBytes, cancellationToken);
            var request = new FaceConsentCreateRequest
            {
                UserGuid = Field(form, "userGuid"),
                ConsentVersion = Field(form, "consentVersion"),
                SignedAtUtc = ParseUtc(Field(form, "signedAtUtc"), "signedAtUtc"),
                Method = Field(form, "method"),
                NswNoticeDate = Field(form, "nswNoticeDate"),
            };
            return await staffService.CreateConsentAsync(request, scans.FirstOrDefault(), ResolveActor(), cancellationToken);
        });

    [HttpPost("consents/{consentId}/withdraw")]
    [Authorize(Policy = Permissions.FaceMatch.Manage)]
    public Task<IActionResult> WithdrawConsent(
        string consentId, [FromBody] FaceConsentWithdrawRequest? request, CancellationToken cancellationToken) =>
        RunAsync(() => staffService.WithdrawConsentAsync(consentId, request ?? new(), ResolveActor(), cancellationToken));

    [HttpGet("enrollments")]
    [Authorize(Policy = Permissions.FaceMatch.Manage)]
    public Task<IActionResult> ListEnrollments(
        [FromQuery] string? userGuid, [FromQuery] bool activeOnly, CancellationToken cancellationToken) =>
        RunAsync(() => staffService.ListEnrollmentsAsync(userGuid, activeOnly, cancellationToken));

    /// <summary>multipart/form-data：userGuid、consentId，文件字段 photos（3–5 张）。</summary>
    [HttpPost("enrollments")]
    [Authorize(Policy = Permissions.FaceMatch.Manage)]
    [RequestSizeLimit(28 * 1024 * 1024)]
    public Task<IActionResult> CreateEnrollment(CancellationToken cancellationToken) =>
        RunAsync(async () =>
        {
            var form = await ReadFormAsync(cancellationToken);
            var photos = await ReadFilesAsync(form, "photos", FaceMatchRules.MaxImageBytes, cancellationToken);
            var request = new FaceEnrollmentCreateRequest
            {
                UserGuid = Field(form, "userGuid"),
                ConsentId = Field(form, "consentId"),
            };
            return await staffService.CreateEnrollmentAsync(request, photos, ResolveActor(), cancellationToken);
        });

    /// <summary>
    /// JSON：userGuid、consentId（该员工已有登记时可省略）、captureId、imageId。服务端读出这条抓拍的人脸小图建登记或追加，
    /// 图片字节不经客户端往返；需要 FaceMatch.Manage 与 FaceCapture.Images.View。
    /// </summary>
    [HttpPost("enrollments/from-capture")]
    [Authorize(Policy = Permissions.FaceMatch.Manage)]
    public Task<IActionResult> CreateEnrollmentFromCapture(
        [FromBody] FaceCaptureEnrollmentRequest? request, CancellationToken cancellationToken) =>
        RunAsync(async () =>
        {
            var body = request ?? new();
            var canViewImages = await HasAsync(Permissions.FaceCapture.Images.View);
            var image = await resultService.GetFaceImageAsync(
                body.CaptureId ?? string.Empty, body.ImageId ?? string.Empty, ResolveActor(), canViewImages, cancellationToken);
            var face = new FaceMatchUpload("capture.jpg", image.ContentType, image.Bytes);
            return await staffService.EnrollFromCaptureAsync(body, face, ResolveActor(), cancellationToken);
        });

    [HttpPost("enrollments/{enrollmentId}/withdraw")]
    [Authorize(Policy = Permissions.FaceMatch.Manage)]
    public Task<IActionResult> WithdrawEnrollment(
        string enrollmentId, [FromBody] FaceEnrollmentWithdrawRequest? request, CancellationToken cancellationToken) =>
        RunAsync(() => staffService.WithdrawEnrollmentAsync(enrollmentId, request ?? new(), ResolveActor(), cancellationToken));

    // ---------- 客流统计与审计 ----------

    /// <summary>客流统计（只有计数）：StoreTraffic.View；过渡期也接受已下线的旧码（见 <see cref="CanViewTrafficAsync"/>）。</summary>
    [HttpGet("traffic")]
    public async Task<IActionResult> Traffic(
        [FromQuery] string? store, [FromQuery] string? from, [FromQuery] string? to, CancellationToken cancellationToken)
    {
        if (!await CanViewTrafficAsync())
        {
            return Forbidden();
        }

        return await RunAsync(() => trafficService.GetTrafficAsync(store ?? string.Empty, from, to, ResolveActor(), cancellationToken));
    }

    /// <summary>
    /// 移动端客流统计总览：period = day / week / month，anchor 缺省为门店本地今天；一次返回当期与对照期。
    /// compare = lastWeek 时 day 与上周同一天对照，缺省与前一天对照。
    /// 营业额与客单数只给有营业额报表权限（Reports.ProductMovement.View，登录时由 Reports.View 展开）的人；没有就不查不返回。
    /// </summary>
    [HttpGet("traffic/overview")]
    public async Task<IActionResult> TrafficOverview(
        [FromQuery] string? store, [FromQuery] string? period, [FromQuery] string? anchor, [FromQuery] string? compare, CancellationToken cancellationToken)
    {
        if (!await CanViewTrafficAsync())
        {
            return Forbidden();
        }

        var includeSales = await HasAsync(Permissions.Reports.ProductMovementView);
        return await RunAsync(() => trafficService.GetOverviewAsync(
            store ?? string.Empty, period, anchor, ResolveActor(), compare, includeSales, cancellationToken));
    }

    [HttpGet("audit")]
    [Authorize(Policy = Permissions.FaceMatch.Manage)]
    public Task<IActionResult> Audit(
        [FromQuery] string? store,
        [FromQuery] string? action,
        [FromQuery] DateTime? from,
        [FromQuery] DateTime? to,
        [FromQuery] int page = 1,
        [FromQuery] int pageSize = 20,
        CancellationToken cancellationToken = default) =>
        RunAsync(() => trafficService.ListAuditAsync(store, action, from, to, page, pageSize, cancellationToken));

    // ---------- 不受欢迎人员名单：条目 ----------

    /// <summary>条目列表：Manage 或 Approve 任一即可；canApprove 按当前账号的 Approve 权限计算。</summary>
    [HttpGet("unwelcome/entries")]
    public async Task<IActionResult> ListEntries(
        [FromQuery] string? status,
        [FromQuery] string? storeCode,
        [FromQuery] int page = 1,
        [FromQuery] int pageSize = 20,
        CancellationToken cancellationToken = default)
    {
        var flags = await ResolveFlagsAsync();
        if (!flags.UnwelcomeManage && !flags.UnwelcomeApprove)
        {
            return Forbidden();
        }

        return await RunAsync(() => unwelcomeService.ListEntriesAsync(
            status, storeCode, page, pageSize, ResolveActor(), flags.UnwelcomeApprove, cancellationToken));
    }

    /// <summary>
    /// multipart/form-data：incidentCategory、categoryNote、evidenceRef、storeScope（逗号分隔）、expiresAtUtc，文件字段 photos。
    /// 可选 sourceCaptureId + sourceImageId：服务端把这条抓拍的人脸小图复制为第 1 张参考照片（另需 FaceCapture.Images.View，
    /// 总张数仍是 1–5，此时 photos 可以为空）。图片字节不经客户端往返。
    /// </summary>
    [HttpPost("unwelcome/entries")]
    [Authorize(Policy = Permissions.FaceMatch.Unwelcome.Manage)]
    [RequestSizeLimit(28 * 1024 * 1024)]
    public Task<IActionResult> CreateEntry(CancellationToken cancellationToken) =>
        RunAsync(async () =>
        {
            var form = await ReadFormAsync(cancellationToken);
            var photos = await ReadFilesAsync(form, "photos", FaceMatchRules.MaxImageBytes, cancellationToken);
            var request = new FaceUnwelcomeEntryCreateRequest
            {
                IncidentCategory = ParseInt(Field(form, "incidentCategory"), "incidentCategory"),
                CategoryNote = Field(form, "categoryNote"),
                EvidenceRef = Field(form, "evidenceRef"),
                StoreScope = (Field(form, "storeScope") ?? string.Empty)
                    .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries),
                ExpiresAtUtc = ParseUtc(Field(form, "expiresAtUtc"), "expiresAtUtc"),
            };
            var sourceCaptureId = Field(form, "sourceCaptureId");
            var sourceImageId = Field(form, "sourceImageId");
            if (sourceCaptureId != null || sourceImageId != null)
            {
                var canViewImages = await HasAsync(Permissions.FaceCapture.Images.View);
                var image = await resultService.GetFaceImageAsync(
                    sourceCaptureId ?? string.Empty, sourceImageId ?? string.Empty, ResolveActor(), canViewImages, cancellationToken);
                photos = [new FaceMatchUpload("capture.jpg", image.ContentType, image.Bytes), .. photos];
                request = request with { FromCapture = true };
            }

            return await unwelcomeService.CreateEntryAsync(request, photos, ResolveActor(), cancellationToken);
        });

    [HttpPost("unwelcome/entries/{entryId}/approve")]
    [Authorize(Policy = Permissions.FaceMatch.Unwelcome.Approve)]
    public Task<IActionResult> ApproveEntry(string entryId, CancellationToken cancellationToken) =>
        RunAsync(() => unwelcomeService.ApproveEntryAsync(entryId, ResolveActor(), cancellationToken));

    [HttpPost("unwelcome/entries/{entryId}/withdraw")]
    [Authorize(Policy = Permissions.FaceMatch.Unwelcome.Manage)]
    public Task<IActionResult> WithdrawEntry(
        string entryId, [FromBody] FaceUnwelcomeWithdrawRequest? request, CancellationToken cancellationToken) =>
        RunAsync(() => unwelcomeService.WithdrawEntryAsync(entryId, request ?? new(), ResolveActor(), cancellationToken));

    [HttpPost("unwelcome/entries/{entryId}/dispute-note")]
    [Authorize(Policy = Permissions.FaceMatch.Unwelcome.Manage)]
    public Task<IActionResult> SetDisputeNote(
        string entryId, [FromBody] FaceUnwelcomeDisputeRequest? request, CancellationToken cancellationToken) =>
        RunAsync(() => unwelcomeService.SetDisputeNoteAsync(entryId, request ?? new(), ResolveActor(), cancellationToken));

    /// <summary>
    /// 续期：生效中的条目延长到期日；已到期但仍在宽限期内（条目的 renewableUntilUtc 有值）的条目重新入名单并恢复生效。
    /// 续期等同于重新批准保留这个人的生物识别信息，所以要 Approve 权限；请求体 { expiresAtUtc }。
    /// </summary>
    [HttpPost("unwelcome/entries/{entryId}/renew")]
    [Authorize(Policy = Permissions.FaceMatch.Unwelcome.Approve)]
    public Task<IActionResult> RenewEntry(
        string entryId, [FromBody] FaceUnwelcomeRenewRequest? request, CancellationToken cancellationToken) =>
        RunAsync(() => unwelcomeService.RenewEntryAsync(entryId, request ?? new(), ResolveActor(), cancellationToken));

    /// <summary>
    /// 条目列表的缩略图批量接口：1–30 个条目编号，每个条目返回第 1 张参考照片的缩略图（最长边 128 像素的 JPEG，base64）。
    /// 权限与条目列表 / 「查看照片」一致（Unwelcome.Manage 或 Approve 任一，动作内判定）；单项失败不影响整批；
    /// <b>一次请求恰好一条审计</b>（unwelcome.entry.thumbnails.view，不逐张记、不含编号）。响应带 no-store；请求体很小，限制 16KB。
    /// 单独成一个接口而不是并进 results/thumbnails：那边的权限是抓拍 / 命中查看，和名单管理不是同一批人。
    /// </summary>
    [HttpPost("unwelcome/entries/thumbnails")]
    [RequestSizeLimit(16 * 1024)]
    public async Task<IActionResult> EntryThumbnails(
        [FromBody] FaceUnwelcomeEntryThumbnailRequest? request, CancellationToken cancellationToken)
    {
        var flags = await ResolveFlagsAsync();
        if (!flags.UnwelcomeManage && !flags.UnwelcomeApprove)
        {
            return Forbidden();
        }

        return await RunAsync(() => unwelcomeService.GetEntryThumbnailsAsync(
            request ?? new FaceUnwelcomeEntryThumbnailRequest(), ResolveActor(), cancellationToken));
    }

    /// <summary>
    /// 名单条目参考照片（条目列表「查看照片」，index 从 0 起，张数见条目的 photoCount）：
    /// 权限与条目列表一致（Unwelcome.Manage 或 Approve 任一，动作内判定）；待批准 / 已生效 / 到期后仍在宽限期内的条目可看。
    /// 规则同其它看图接口——服务端转发字节、不缓存、不嗅探、每次查看都写审计。
    /// </summary>
    [HttpGet("unwelcome/entries/{entryId}/photos/{index:int}")]
    public async Task<IActionResult> EntryPhoto(string entryId, int index, CancellationToken cancellationToken)
    {
        var flags = await ResolveFlagsAsync();
        if (!flags.UnwelcomeManage && !flags.UnwelcomeApprove)
        {
            return Forbidden();
        }

        return await RunImageAsync(() => unwelcomeService.GetEntryPhotoAsync(entryId, index, ResolveActor(), cancellationToken));
    }

    // ---------- 复核任务 ----------

    [HttpGet("unwelcome/tasks")]
    [Authorize(Policy = Permissions.FaceMatch.Unwelcome.Review)]
    public Task<IActionResult> ListTasks(
        [FromQuery] string? status,
        [FromQuery] string? storeCode,
        [FromQuery] int page = 1,
        [FromQuery] int pageSize = 20,
        CancellationToken cancellationToken = default) =>
        RunAsync(() => unwelcomeService.ListTasksAsync(status, storeCode, page, pageSize, ResolveActor(), cancellationToken));

    [HttpPost("unwelcome/tasks/{taskId}/review")]
    [Authorize(Policy = Permissions.FaceMatch.Unwelcome.Review)]
    public Task<IActionResult> ReviewTask(
        string taskId, [FromBody] FaceUnwelcomeReviewRequest? request, CancellationToken cancellationToken) =>
        RunAsync(() => unwelcomeService.ReviewTaskAsync(taskId, request ?? new(), ResolveActor(), cancellationToken));

    /// <summary>
    /// 命中抓拍图（服务端转发字节）。对象键只来自数据库，客户端只传任务编号；仅 Review 权限；
    /// 响应只有图片字节：不缓存、不嗅探、不带 ETag 与任何 COS 响应头。每次查看（含被拒绝）都写持久审计。
    /// </summary>
    [HttpGet("unwelcome/tasks/{taskId}/image")]
    [Authorize(Policy = Permissions.FaceMatch.Unwelcome.Review)]
    public Task<IActionResult> TaskImage(string taskId, CancellationToken cancellationToken) =>
        RunImageAsync(() => unwelcomeService.GetTaskImageAsync(taskId, ResolveActor(), cancellationToken));

    /// <summary>条目参考照片（并排对比用），规则同命中抓拍图；index 从 0 起。</summary>
    [HttpGet("unwelcome/tasks/{taskId}/reference/{index:int}")]
    [Authorize(Policy = Permissions.FaceMatch.Unwelcome.Review)]
    public Task<IActionResult> ReferencePhoto(string taskId, int index, CancellationToken cancellationToken) =>
        RunImageAsync(() => unwelcomeService.GetReferencePhotoAsync(taskId, index, ResolveActor(), cancellationToken));

    // ---------- 抓拍与比对结果 ----------

    /// <summary>
    /// 抓拍与比对结果列表（Capture 模式留存的抓拍 + 评估分数 + 名单命中与通知发送情况）。
    /// 需要 FaceCapture.Images.View（结果里的照片是生物识别信息）；非管理员只看自己关联门店。
    /// </summary>
    [HttpGet("results")]
    [Authorize(Policy = Permissions.FaceCapture.Images.View)]
    public Task<IActionResult> ListResults(
        [FromQuery] string? storeCode,
        [FromQuery] string? cameraId,
        [FromQuery] string? decision,
        [FromQuery] bool hitOnly,
        [FromQuery] DateTime? fromUtc,
        [FromQuery] DateTime? toUtc,
        [FromQuery] int page = 1,
        [FromQuery] int pageSize = 20,
        CancellationToken cancellationToken = default) =>
        RunAsync(() => resultService.ListAsync(
            new FaceCaptureResultQuery
            {
                StoreCode = storeCode,
                CameraId = cameraId,
                Decision = decision,
                HitOnly = hitOnly,
                FromUtc = fromUtc,
                ToUtc = toUtc,
                Page = page,
                PageSize = pageSize,
            },
            ResolveActor(),
            canViewImages: true,
            cancellationToken));

    /// <summary>抓拍图片（服务端转发字节）：先校验门店范围，再走与摄像机管理页同一套受保护读取，每次查看都有审计。</summary>
    [HttpGet("results/{captureId}/images/{imageId}")]
    public async Task<IActionResult> ResultImage(string captureId, string imageId, CancellationToken cancellationToken)
    {
        // 权限在动作内判定（不用 [Authorize]），无权限的尝试同样进入审计与统一错误信封。
        var canView = await HasAsync(Permissions.FaceCapture.Images.View);
        return await RunImageAsync(() => resultService.GetImageAsync(captureId, imageId, ResolveActor(), canView, cancellationToken));
    }

    // ---------- 命中流（「人脸比对」合并入口的「命中」页签） ----------
    // 以命中任务为主表：Match 模式不留存抓拍、但命中通知照发，所以不能依赖上面的抓拍流，否则会「红色写 3、点进去是空的」。
    // 权限：Permissions.FaceMatch.Unwelcome.HitViewPermissions 任一（Images.View / Hits.View / Review / Notify），在动作内判定；
    // 只读看命中的人不必拿到「看所有顾客抓拍」的 Images.View。门店范围仍由服务层按 FaceMatchScope 收口。

    /// <summary>
    /// 命中流列表（门店范围同抓拍流）。hitStatus：all（默认）/ unread / pending / autoConfirmed / confirmed / dismissed，
    /// 其它值 400；unread 只看<b>当前登录人</b>自己的命中通知。canReview 按 FaceMatch.Unwelcome.Review 单独判定。
    /// </summary>
    [HttpGet("results/hits")]
    public async Task<IActionResult> ListHits(
        [FromQuery] string? storeCode,
        [FromQuery] string? hitStatus,
        [FromQuery] DateTime? fromUtc,
        [FromQuery] DateTime? toUtc,
        [FromQuery] int page = 1,
        [FromQuery] int pageSize = 20,
        CancellationToken cancellationToken = default)
    {
        if (!await HasAnyAsync(Permissions.FaceMatch.Unwelcome.HitViewPermissions))
        {
            return Forbidden();
        }

        var canReview = await HasAsync(Permissions.FaceMatch.Unwelcome.Review);
        return await RunAsync(() => hitService.ListAsync(
            new FaceHitResultQuery
            {
                StoreCode = storeCode,
                HitStatus = hitStatus,
                FromUtc = fromUtc,
                ToUtc = toUtc,
                Page = page,
                PageSize = pageSize,
            },
            ResolveActor(),
            canReview,
            cancellationToken));
    }

    /// <summary>命中流各状态的数量（total / unread / pending / autoConfirmed / confirmed / dismissed），门店与时间条件同列表。</summary>
    [HttpGet("results/hits/summary")]
    public async Task<IActionResult> HitSummary(
        [FromQuery] string? storeCode,
        [FromQuery] DateTime? fromUtc,
        [FromQuery] DateTime? toUtc,
        CancellationToken cancellationToken = default)
    {
        if (!await HasAnyAsync(Permissions.FaceMatch.Unwelcome.HitViewPermissions))
        {
            return Forbidden();
        }

        return await RunAsync(() => hitService.GetSummaryAsync(
            new FaceHitResultQuery { StoreCode = storeCode, FromUtc = fromUtc, ToUtc = toUtc },
            ResolveActor(),
            cancellationToken));
    }

    /// <summary>
    /// 把当前登录人那条命中通知标为已读（幂等，只改本人的未读行），返回命中通知类型的剩余未读数。
    /// 权限在动作内判定：命中流的查看权限任一即可（命中通知发给持有 Notify 的人，Notify 隐含查看）；都没有返回 403。
    /// </summary>
    [HttpPost("results/hits/{taskId}/read")]
    public async Task<IActionResult> MarkHitRead(string taskId, CancellationToken cancellationToken)
    {
        if (!await HasAnyAsync(Permissions.FaceMatch.Unwelcome.HitViewPermissions))
        {
            return Forbidden();
        }

        return await RunAsync(() => hitService.MarkReadAsync(taskId, ResolveActor(), cancellationToken));
    }

    /// <summary>
    /// 单条命中的详情补充（Web 抓拍详情抽屉 / App 命中详情用）：名单目标图张数 + 命中通知的收件人展示名与已读状态。
    /// 权限同命中流，门店范围同命中流；任务编号格式不对 / 不存在 / 不在门店范围统一 404。
    /// 不读图、不写审计（只有姓名与已读状态，没有生物识别信息）；响应不含 UserGUID、用户名、邮箱。
    /// 目标图本身走 <see cref="HitReferencePhoto"/>（或复核页的参考照片接口），每次查看写审计，本接口只告诉前端有几张。
    /// </summary>
    [HttpGet("results/hits/{taskId}/detail")]
    public async Task<IActionResult> HitDetail(string taskId, CancellationToken cancellationToken)
    {
        if (!await HasAnyAsync(Permissions.FaceMatch.Unwelcome.HitViewPermissions))
        {
            return Forbidden();
        }

        return await RunAsync(() => hitService.GetDetailAsync(taskId, ResolveActor(), cancellationToken));
    }

    /// <summary>
    /// 命中图原图（服务端转发字节）：权限同命中流，复用复核页同一套读取（门店范围校验、对象键只来自数据库、
    /// 类型与大小校验、<see cref="FaceMatchAuditActions.TaskViewCapture"/> 每次读取写持久审计，被拒绝的尝试同样记）；图已删除返回同一个「已删除」错误。
    /// 无权限在动作内判定后直接 403（不进服务层，因而不写看图审计，与原来 [Authorize] 拦截时一致）。
    /// </summary>
    [HttpGet("results/hits/{taskId}/image")]
    public async Task<IActionResult> HitImage(string taskId, CancellationToken cancellationToken)
    {
        if (!await HasAnyAsync(Permissions.FaceMatch.Unwelcome.HitViewPermissions))
        {
            return Forbidden();
        }

        return await RunImageAsync(() => unwelcomeService.GetTaskImageAsync(taskId, ResolveActor(), cancellationToken));
    }

    /// <summary>
    /// 命中详情里的名单参考照片原图（index 从 0 起，张数见 detail 的 targetPhotoCount）。
    /// 权限 <see cref="Permissions.FaceMatch.Unwelcome.ReferenceViewPermissions"/> 任一（Hits.View / Review / Notify）：
    /// 只读看命中的店员需要对照名单照片才认得出人；只有 Images.View 的人原本就看不到名单照片，保持现状。
    /// 复用复核页同一套读取：门店范围校验、条目须仍有效、对象键只来自数据库、<see cref="FaceMatchAuditActions.TaskViewReference"/> 每次写审计。
    /// </summary>
    [HttpGet("results/hits/{taskId}/reference/{index:int}")]
    public async Task<IActionResult> HitReferencePhoto(string taskId, int index, CancellationToken cancellationToken)
    {
        if (!await HasAnyAsync(Permissions.FaceMatch.Unwelcome.ReferenceViewPermissions))
        {
            return Forbidden();
        }

        return await RunImageAsync(() => unwelcomeService.GetReferencePhotoAsync(taskId, index, ResolveActor(), cancellationToken));
    }

    /// <summary>
    /// 缩略图批量接口：1–30 项，最长边 128 像素的 JPEG（base64）；单项失败不影响整批；<b>一次请求恰好一条审计</b>（capture.thumbnails.view，不逐张记、不含编号）。
    /// 响应带 no-store（控制器级过滤器）；请求体很小，限制 16KB。
    /// 权限：持 FaceCapture.Images.View 可请求 capture / hit 两种；只有命中查看权限（Hits.View / Review / Notify）的人只能请求 hit，
    /// 请求里出现 capture 项整批 403（抓拍缩略图是所有经过镜头的人，不在他们的授权范围内）。
    /// </summary>
    [HttpPost("results/thumbnails")]
    [RequestSizeLimit(16 * 1024)]
    public async Task<IActionResult> Thumbnails([FromBody] FaceThumbnailRequest? request, CancellationToken cancellationToken)
    {
        if (!await HasAsync(Permissions.FaceCapture.Images.View))
        {
            var onlyHits = request?.Items?.All(item =>
                string.Equals(item?.Kind?.Trim(), FaceThumbnailKinds.Hit, StringComparison.Ordinal)) ?? true;
            if (!onlyHits || !await HasAnyAsync(Permissions.FaceMatch.Unwelcome.HitViewPermissions))
            {
                return Forbidden();
            }
        }

        return await RunAsync(() => thumbnailService.GetThumbnailsAsync(request ?? new FaceThumbnailRequest(), ResolveActor(), cancellationToken));
    }

    /// <summary>误报统计（只有计数与驳回率，没有照片）：Manage / Approve / Review 任一即可。</summary>
    [HttpGet("unwelcome/stats")]
    public async Task<IActionResult> Stats(CancellationToken cancellationToken)
    {
        var flags = await ResolveFlagsAsync();
        if (!flags.UnwelcomeManage && !flags.UnwelcomeApprove && !flags.UnwelcomeReview)
        {
            return Forbidden();
        }

        return await RunAsync(() => unwelcomeService.GetStatsAsync(ResolveActor(), cancellationToken));
    }

    // ---------- 辅助 ----------

    private async Task<FaceMatchPermissionFlagsDto> ResolveFlagsAsync() => new()
    {
        Manage = await HasAsync(Permissions.FaceMatch.Manage),
        SettingsManage = await HasAsync(Permissions.FaceMatch.Settings.Manage),
        TrafficView = await CanViewTrafficAsync(),
        UnwelcomeManage = await HasAsync(Permissions.FaceMatch.Unwelcome.Manage),
        UnwelcomeApprove = await HasAsync(Permissions.FaceMatch.Unwelcome.Approve),
        UnwelcomeReview = await HasAsync(Permissions.FaceMatch.Unwelcome.Review),
        ResultsView = await HasAsync(Permissions.FaceCapture.Images.View),
        HitsView = await HasAnyAsync(Permissions.FaceMatch.Unwelcome.HitViewPermissions),
        HitsNotify = await HasAsync(Permissions.FaceMatch.Unwelcome.Notify),
        ReferenceView = await HasAnyAsync(Permissions.FaceMatch.Unwelcome.ReferenceViewPermissions),
    };

    /// <summary>
    /// 客流统计：新码 StoreTraffic.View；过渡期同时接受已下线的 FaceMatch.Traffic.View
    /// （迁移已停用该码、生产无人持有，留着只为防止迁移前后的旧会话 / 直授残留突然失去入口，下个版本可删）。
    /// </summary>
    private async Task<bool> CanViewTrafficAsync() =>
        await HasAsync(Permissions.StoreTraffic.View) || await HasAsync(RetiredTrafficPermission);

    private async Task<bool> HasAnyAsync(IEnumerable<string> permissions)
    {
        foreach (var permission in permissions)
        {
            if (await HasAsync(permission))
            {
                return true;
            }
        }

        return false;
    }

    private async Task<bool> HasAsync(string permission) =>
        (await authorizationService.AuthorizeAsync(User, null, permission)).Succeeded;

    private IActionResult Forbidden() =>
        StatusCode(403, ApiResponse<object>.Error("没有权限访问人脸比对。", "FACE_MATCH_FORBIDDEN"));

    private FaceMatchActor ResolveActor() => new(
        User.FindFirst("userId")?.Value ?? User.FindFirst(ClaimTypes.NameIdentifier)?.Value ?? "unknown",
        User.Identity?.Name ?? "unknown",
        IsAdmin: User.Claims.Any(claim =>
            claim.Type == ClaimTypes.Role
            && Permissions.SuperAdminRoleNames.Any(role => claim.Value.Equals(role, StringComparison.OrdinalIgnoreCase))));

    private async Task<IActionResult> RunAsync<T>(Func<Task<T>> operation)
    {
        try
        {
            return Ok(ApiResponse<T>.OK(await operation()));
        }
        catch (FaceMatchException ex)
        {
            // 业务错误消息由服务层固定构造，不含图片、对象键、密钥。
            return StatusCode(ex.StatusCode, ApiResponse<T>.Error(ex.Message, ex.Code, ex.Details));
        }
    }

    private async Task<IActionResult> RunImageAsync(Func<Task<FaceMatchImageContent>> operation)
    {
        try
        {
            var content = await operation();
            Response.Headers.CacheControl = "no-store";
            Response.Headers.Pragma = "no-cache";
            Response.Headers["X-Content-Type-Options"] = "nosniff";
            Response.Headers.ContentDisposition = "inline";
            return File(content.Bytes, content.ContentType);
        }
        catch (FaceMatchException ex)
        {
            // 错误体是统一信封（JSON），消息固定，不含桶名、密钥、签名、对象键或地址。
            return StatusCode(ex.StatusCode, ApiResponse<object>.Error(ex.Message, ex.Code, ex.Details));
        }
    }

    private async Task<IFormCollection> ReadFormAsync(CancellationToken cancellationToken)
    {
        if (!Request.HasFormContentType)
        {
            throw new FaceMatchException(400, "FACE_MATCH_FIELD_INVALID", "请求必须是 multipart/form-data。");
        }

        try
        {
            return await Request.ReadFormAsync(cancellationToken);
        }
        catch (InvalidDataException)
        {
            throw new FaceMatchException(400, "FACE_MATCH_FIELD_INVALID", "上传内容格式不正确或超过大小限制。");
        }
    }

    private static string? Field(IFormCollection form, string name) =>
        form.TryGetValue(name, out var value) ? value.ToString() : null;

    /// <summary>读取同名文件字段；声明大小超限直接拒绝（不读入内存）。</summary>
    private static async Task<IReadOnlyList<FaceMatchUpload>> ReadFilesAsync(
        IFormCollection form, string name, int maxBytes, CancellationToken cancellationToken)
    {
        var files = form.Files.GetFiles(name);
        if (files.Count > MaxFormFiles)
        {
            throw new FaceMatchException(400, "FACE_MATCH_FIELD_INVALID", "上传的文件过多。", new { field = name });
        }

        var result = new List<FaceMatchUpload>();
        foreach (var file in files)
        {
            if (file.Length > maxBytes)
            {
                throw new FaceMatchException(400, "FACE_MATCH_FIELD_INVALID", "文件过大。", new { field = name });
            }

            await using var stream = file.OpenReadStream();
            using var buffer = new MemoryStream((int)Math.Min(file.Length, maxBytes));
            await stream.CopyToAsync(buffer, cancellationToken);
            result.Add(new FaceMatchUpload(file.FileName, file.ContentType, buffer.ToArray()));
        }

        return result;
    }

    private static DateTime? ParseUtc(string? value, string field)
    {
        if (string.IsNullOrWhiteSpace(value))
        {
            return null;
        }

        if (!DateTime.TryParse(
                value.Trim(), CultureInfo.InvariantCulture,
                DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out var parsed))
        {
            throw new FaceMatchException(400, "FACE_MATCH_FIELD_INVALID", $"{field} 不是有效的时间。", new { field });
        }

        return DateTime.SpecifyKind(parsed, DateTimeKind.Utc);
    }

    private static int? ParseInt(string? value, string field)
    {
        if (string.IsNullOrWhiteSpace(value))
        {
            return null;
        }

        return int.TryParse(value.Trim(), NumberStyles.None, CultureInfo.InvariantCulture, out var parsed)
            ? parsed
            : throw new FaceMatchException(400, "FACE_MATCH_FIELD_INVALID", $"{field} 不是有效的数字。", new { field });
    }
}

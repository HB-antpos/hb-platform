using System.Reflection;
using System.Security.Claims;
using BlazorApp.Api.Controllers.React;
using BlazorApp.Api.Features.FaceMatch;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.DTOs;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Moq;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 人脸比对控制器：每个动作对应的权限策略（元数据）、任一权限类动作的内联判定、响应头、业务错误映射、
/// multipart 解析与大小限制、操作人解析。服务层用 Moq 替身，不连数据库。
/// </summary>
public sealed class FaceMatchControllerTests
{
    private readonly Mock<IFaceStoreProfileService> _profiles = new(MockBehavior.Strict);
    private readonly Mock<IFaceStaffService> _staff = new(MockBehavior.Strict);
    private readonly Mock<IFaceTrafficService> _traffic = new(MockBehavior.Strict);
    private readonly Mock<IFaceUnwelcomeService> _unwelcome = new(MockBehavior.Strict);
    private readonly Mock<IFaceCaptureResultService> _results = new(MockBehavior.Strict);
    private readonly Mock<IFaceHitResultService> _hits = new(MockBehavior.Strict);
    private readonly Mock<IFaceThumbnailService> _thumbnails = new(MockBehavior.Strict);
    private readonly Mock<IAuthorizationService> _authorization = new();

    private static readonly string[] AllCodes =
    [
        Permissions.FaceMatch.Manage, Permissions.FaceMatch.Settings.Manage, Permissions.StoreTraffic.View,
        Permissions.FaceMatch.Unwelcome.Manage, Permissions.FaceMatch.Unwelcome.Approve, Permissions.FaceMatch.Unwelcome.Review,
        Permissions.FaceMatch.Unwelcome.Hits.View, Permissions.FaceMatch.Unwelcome.Notify,
    ];

    // ---------- 元数据 ----------

    [Fact]
    public void 控制器要求登录_路由固定_响应带no_store()
    {
        var type = typeof(FaceMatchController);

        Assert.Equal("api/react/v1/face-match", type.GetCustomAttribute<RouteAttribute>()!.Template);
        Assert.NotNull(type.GetCustomAttribute<AuthorizeAttribute>());
        Assert.NotNull(type.GetCustomAttribute<FaceCameraNoStoreAttribute>());
        Assert.NotNull(type.GetCustomAttribute<ApiControllerAttribute>());
    }

    public static IEnumerable<object[]> ActionPolicies() =>
    [
        [nameof(FaceMatchController.ListProfiles), Permissions.FaceMatch.Settings.Manage],
        [nameof(FaceMatchController.GetProfile), Permissions.FaceMatch.Settings.Manage],
        [nameof(FaceMatchController.CheckProfile), Permissions.FaceMatch.Settings.Manage],
        [nameof(FaceMatchController.UpdateProfile), Permissions.FaceMatch.Settings.Manage],
        [nameof(FaceMatchController.ListStaff), Permissions.FaceMatch.Manage],
        [nameof(FaceMatchController.ListConsents), Permissions.FaceMatch.Manage],
        [nameof(FaceMatchController.CreateConsent), Permissions.FaceMatch.Manage],
        [nameof(FaceMatchController.WithdrawConsent), Permissions.FaceMatch.Manage],
        [nameof(FaceMatchController.ListEnrollments), Permissions.FaceMatch.Manage],
        [nameof(FaceMatchController.CreateEnrollment), Permissions.FaceMatch.Manage],
        [nameof(FaceMatchController.CreateEnrollmentFromCapture), Permissions.FaceMatch.Manage],
        [nameof(FaceMatchController.WithdrawEnrollment), Permissions.FaceMatch.Manage],
        [nameof(FaceMatchController.Audit), Permissions.FaceMatch.Manage],
        [nameof(FaceMatchController.CreateEntry), Permissions.FaceMatch.Unwelcome.Manage],
        [nameof(FaceMatchController.WithdrawEntry), Permissions.FaceMatch.Unwelcome.Manage],
        [nameof(FaceMatchController.SetDisputeNote), Permissions.FaceMatch.Unwelcome.Manage],
        [nameof(FaceMatchController.ApproveEntry), Permissions.FaceMatch.Unwelcome.Approve],
        // 续期等同于重新批准保留这个人的生物识别信息：只认 Approve，名单管理权限不够。
        [nameof(FaceMatchController.RenewEntry), Permissions.FaceMatch.Unwelcome.Approve],
        [nameof(FaceMatchController.ListTasks), Permissions.FaceMatch.Unwelcome.Review],
        [nameof(FaceMatchController.ReviewTask), Permissions.FaceMatch.Unwelcome.Review],
        [nameof(FaceMatchController.TaskImage), Permissions.FaceMatch.Unwelcome.Review],
        [nameof(FaceMatchController.ReferencePhoto), Permissions.FaceMatch.Unwelcome.Review],
        [nameof(FaceMatchController.ListResults), Permissions.FaceCapture.Images.View],
    ];

    [Theory]
    [MemberData(nameof(ActionPolicies))]
    public void 每个动作只认对应的单一权限码(string action, string policy)
    {
        var method = typeof(FaceMatchController).GetMethod(action)!;

        var attribute = Assert.Single(method.GetCustomAttributes<AuthorizeAttribute>());
        Assert.Equal(policy, attribute.Policy);
    }

    [Fact]
    public void 任一权限类动作不挂单一策略_由动作内按权限判定_且每个公开动作都在清单里()
    {
        var anyOf = new[]
        {
            nameof(FaceMatchController.Config), nameof(FaceMatchController.ListEntries), nameof(FaceMatchController.Stats),
            // 条目照片：与条目列表相同，Unwelcome.Manage / Approve 任一。
            nameof(FaceMatchController.EntryPhoto), nameof(FaceMatchController.EntryThumbnails),
            nameof(FaceMatchController.ResultImage), nameof(FaceMatchController.MarkHitRead),
            // 客流：新码或已下线旧码任一；命中流：HitViewPermissions 任一；参考照片：ReferenceViewPermissions 任一；缩略图按种类判定。
            nameof(FaceMatchController.Traffic), nameof(FaceMatchController.TrafficOverview),
            nameof(FaceMatchController.ListHits), nameof(FaceMatchController.HitSummary), nameof(FaceMatchController.HitDetail),
            nameof(FaceMatchController.HitImage), nameof(FaceMatchController.HitReferencePhoto), nameof(FaceMatchController.Thumbnails),
        };
        foreach (var name in anyOf)
        {
            Assert.Empty(typeof(FaceMatchController).GetMethod(name)!.GetCustomAttributes<AuthorizeAttribute>());
        }

        var listed = ActionPolicies().Select(row => (string)row[0]).Concat(anyOf).ToHashSet();
        var actions = typeof(FaceMatchController).GetMethods(BindingFlags.Public | BindingFlags.Instance | BindingFlags.DeclaredOnly)
            .Select(m => m.Name)
            .ToHashSet();
        Assert.Subset(listed, actions);   // 新增动作必须登记权限并更新本清单
        Assert.Equal(listed.Count, actions.Count);
    }

    [Fact]
    public void 权限码互相独立且与设计一致()
    {
        Assert.Equal(
            [
                "FaceMatch.Manage", "FaceMatch.Settings.Manage", "StoreTraffic.View",
                "FaceMatch.Unwelcome.Manage", "FaceMatch.Unwelcome.Approve", "FaceMatch.Unwelcome.Review",
                "FaceMatch.Unwelcome.Hits.View", "FaceMatch.Unwelcome.Notify",
            ],
            AllCodes);
        Assert.Equal(AllCodes.Length, AllCodes.Distinct().Count());
        Assert.Equal(
            [Permissions.FaceCapture.Images.View, "FaceMatch.Unwelcome.Hits.View", "FaceMatch.Unwelcome.Review", "FaceMatch.Unwelcome.Notify"],
            Permissions.FaceMatch.Unwelcome.HitViewPermissions);
        // 只看抓拍的 Images.View 不能看名单参考照片（保持拆分前的口径）。
        Assert.DoesNotContain(Permissions.FaceCapture.Images.View, Permissions.FaceMatch.Unwelcome.ReferenceViewPermissions);
    }

    // ---------- 任一权限判定 ----------

    [Fact]
    public async Task 配置接口_五个权限一个都没有返回403_有一个就返回权限标志()
    {
        var none = CreateController();
        var forbidden = await none.Config(default);
        Assert.Equal(403, Assert.IsType<ObjectResult>(forbidden).StatusCode);
        Assert.Equal("FACE_MATCH_FORBIDDEN", ErrorCode(forbidden));

        FaceMatchPermissionFlagsDto? received = null;
        _profiles.Setup(p => p.GetConfigAsync(It.IsAny<FaceMatchPermissionFlagsDto>(), It.IsAny<CancellationToken>()))
            .Callback<FaceMatchPermissionFlagsDto, CancellationToken>((flags, _) => received = flags)
            .ReturnsAsync(new FaceMatchConfigDto { Enabled = true });
        var reviewer = CreateController(Permissions.FaceMatch.Unwelcome.Review);

        var ok = await reviewer.Config(default);

        Assert.Equal(200, Assert.IsType<OkObjectResult>(ok).StatusCode);
        // 复核隐含查看命中与名单参考照片，但不收通知。
        Assert.Equal(new FaceMatchPermissionFlagsDto { UnwelcomeReview = true, HitsView = true, ReferenceView = true }, received);
    }

    [Theory]
    [InlineData(new string[0], false, false)]
    [InlineData(new[] { Permissions.FaceMatch.Unwelcome.Review }, false, false)]
    [InlineData(new[] { Permissions.FaceMatch.Unwelcome.Manage }, true, false)]
    [InlineData(new[] { Permissions.FaceMatch.Unwelcome.Approve }, true, true)]
    [InlineData(new[] { Permissions.FaceMatch.Unwelcome.Manage, Permissions.FaceMatch.Unwelcome.Approve }, true, true)]
    public async Task 条目列表_Manage或Approve任一可进_canApprove跟随Approve权限(string[] granted, bool allowed, bool canApprove)
    {
        bool? receivedCanApprove = null;
        _unwelcome.Setup(u => u.ListEntriesAsync(null, null, 1, 20, It.IsAny<FaceMatchActor>(), It.IsAny<bool>(), It.IsAny<CancellationToken>()))
            .Callback<string?, string?, int, int, FaceMatchActor, bool, CancellationToken>((_, _, _, _, _, approve, _) => receivedCanApprove = approve)
            .ReturnsAsync(new FaceMatchPageDto<FaceUnwelcomeEntryDto>());

        var result = await CreateController(granted).ListEntries(null, null, 1, 20, default);

        Assert.Equal(allowed ? 200 : 403, StatusOf(result));
        Assert.Equal(allowed ? canApprove : null, receivedCanApprove);
    }

    [Theory]
    [InlineData(new string[0], false)]
    [InlineData(new[] { Permissions.StoreTraffic.View }, false)]
    [InlineData(new[] { Permissions.FaceMatch.Manage }, false)]
    [InlineData(new[] { Permissions.FaceMatch.Unwelcome.Review }, true)]
    [InlineData(new[] { Permissions.FaceMatch.Unwelcome.Approve }, true)]
    [InlineData(new[] { Permissions.FaceMatch.Unwelcome.Manage }, true)]
    public async Task 误报统计_Manage_Approve_Review任一名单权限可看_档案和客流权限不能看(string[] granted, bool allowed)
    {
        _unwelcome.Setup(u => u.GetStatsAsync(It.IsAny<FaceMatchActor>(), It.IsAny<CancellationToken>())).ReturnsAsync(new FaceUnwelcomeStatsDto());

        var result = await CreateController(granted).Stats(default);

        Assert.Equal(allowed ? 200 : 403, StatusOf(result));
    }

    // ---------- 错误映射与响应头 ----------

    [Fact]
    public async Task 业务错误转成对应状态码与错误码_闸门缺项通过details返回()
    {
        // 仍阻塞的是结构性前提（如 Capture 缺 allowedSubjects）；Match 的合规记录缺口是 Warnings，不会触发 409。
        var report = new FaceGateReportDto
        {
            CanSave = false,
            HasWarnings = true,
            Facets =
            [
                new FaceGateFacetDto { Facet = "capture", Requested = true, Missing = ["allowedSubjects"] },
                new FaceGateFacetDto { Facet = "match", Requested = true, Warnings = ["piaReference"] },
            ],
        };
        _profiles.Setup(p => p.UpdateAsync("1013", It.IsAny<FaceStoreProfileUpdateRequest>(), It.IsAny<FaceMatchActor>(), It.IsAny<CancellationToken>()))
            .ThrowsAsync(new FaceMatchException(409, "FACE_MATCH_GATE_NOT_MET", "启用前置条件不满足。", report));

        var result = await CreateController().UpdateProfile("1013", null, default);

        var objectResult = Assert.IsType<ObjectResult>(result);
        Assert.Equal(409, objectResult.StatusCode);
        var envelope = Assert.IsType<ApiResponse<FaceStoreProfileDto>>(objectResult.Value);
        Assert.False(envelope.Success);
        Assert.Equal("FACE_MATCH_GATE_NOT_MET", envelope.ErrorCode);
        Assert.Same(report, envelope.Details);
    }

    [Fact]
    public async Task 命中图接口_只返回图片字节_带no_store_nosniff_inline_错误是JSON信封不带图片头()
    {
        _unwelcome.Setup(u => u.GetTaskImageAsync("t1", It.IsAny<FaceMatchActor>(), It.IsAny<CancellationToken>()))
            .ReturnsAsync(new FaceMatchImageContent(FaceImageTestData.Jpeg, "image/jpeg"));
        _unwelcome.Setup(u => u.GetTaskImageAsync("gone", It.IsAny<FaceMatchActor>(), It.IsAny<CancellationToken>()))
            .ThrowsAsync(new FaceMatchException(404, "FACE_MATCH_IMAGE_GONE", "图片不存在或已被清理。"));
        var controller = CreateController();

        var ok = await controller.TaskImage("t1", default);
        var file = Assert.IsType<FileContentResult>(ok);
        Assert.Equal("image/jpeg", file.ContentType);
        Assert.Equal(FaceImageTestData.Jpeg, file.FileContents);
        var headers = controller.Response.Headers;
        Assert.Equal("no-store", headers.CacheControl.ToString());
        Assert.Equal("no-cache", headers.Pragma.ToString());
        Assert.Equal("nosniff", headers["X-Content-Type-Options"].ToString());
        Assert.Equal("inline", headers.ContentDisposition.ToString());

        var gone = CreateController();
        var error = await gone.TaskImage("gone", default);
        Assert.Equal(404, StatusOf(error));
        Assert.Equal("FACE_MATCH_IMAGE_GONE", ErrorCode(error));
        Assert.False(gone.Response.Headers.ContainsKey("X-Content-Type-Options"));
    }

    [Fact]
    public async Task 参考照片接口_透传任务编号与下标()
    {
        _unwelcome.Setup(u => u.GetReferencePhotoAsync("t1", 2, It.IsAny<FaceMatchActor>(), It.IsAny<CancellationToken>()))
            .ReturnsAsync(new FaceMatchImageContent(FaceImageTestData.Png, "image/png"));

        var result = await CreateController().ReferencePhoto("t1", 2, default);

        Assert.Equal("image/png", Assert.IsType<FileContentResult>(result).ContentType);
    }

    [Theory]
    [InlineData(new string[0], false)]
    [InlineData(new[] { Permissions.FaceMatch.Unwelcome.Manage }, true)]
    [InlineData(new[] { Permissions.FaceMatch.Unwelcome.Approve }, true)]
    [InlineData(new[] { Permissions.FaceMatch.Unwelcome.Review }, false)]      // 复核人走复核任务的参考照片接口，不看名单条目
    [InlineData(new[] { Permissions.FaceMatch.Unwelcome.Hits.View }, false)]
    [InlineData(new[] { Permissions.FaceMatch.Unwelcome.Notify }, false)]
    [InlineData(new[] { Permissions.FaceCapture.Images.View }, false)]
    [InlineData(new[] { Permissions.FaceMatch.Manage }, false)]
    public async Task 条目照片_名单管理或批准任一可看_路由固定_否则403且不进服务层(string[] granted, bool allowed)
    {
        var method = typeof(FaceMatchController).GetMethod(nameof(FaceMatchController.EntryPhoto))!;
        Assert.Equal("unwelcome/entries/{entryId}/photos/{index:int}", Assert.Single(method.GetCustomAttributes<HttpGetAttribute>()).Template);

        var calls = 0;
        _unwelcome.Setup(u => u.GetEntryPhotoAsync("e1", 1, It.IsAny<FaceMatchActor>(), It.IsAny<CancellationToken>()))
            .Callback(() => calls++).ReturnsAsync(new FaceMatchImageContent(FaceImageTestData.Png, "image/png"));
        var controller = CreateController(granted);

        var result = await controller.EntryPhoto("e1", 1, default);

        if (allowed)
        {
            Assert.Equal("image/png", Assert.IsType<FileContentResult>(result).ContentType);
            Assert.Equal("no-store", controller.Response.Headers.CacheControl.ToString());
            Assert.Equal("nosniff", controller.Response.Headers["X-Content-Type-Options"].ToString());
        }
        else
        {
            Assert.Equal(403, StatusOf(result));
            Assert.Equal("FACE_MATCH_FORBIDDEN", ErrorCode(result));
        }

        Assert.Equal(allowed ? 1 : 0, calls);
    }

    [Theory]
    [InlineData(new string[0], false)]
    [InlineData(new[] { Permissions.FaceMatch.Unwelcome.Manage }, true)]
    [InlineData(new[] { Permissions.FaceMatch.Unwelcome.Approve }, true)]
    [InlineData(new[] { Permissions.FaceMatch.Unwelcome.Review }, false)]
    [InlineData(new[] { Permissions.FaceMatch.Unwelcome.Hits.View }, false)]
    [InlineData(new[] { Permissions.FaceCapture.Images.View }, false)]         // 能看抓拍缩略图不等于能看名单参考照片
    [InlineData(new[] { Permissions.FaceMatch.Manage }, false)]
    public async Task 条目缩略图_名单管理或批准任一可看_路由固定_请求体限16KB_否则403且不进服务层(string[] granted, bool allowed)
    {
        var method = typeof(FaceMatchController).GetMethod(nameof(FaceMatchController.EntryThumbnails))!;
        Assert.Equal("unwelcome/entries/thumbnails", Assert.Single(method.GetCustomAttributes<HttpPostAttribute>()).Template);
        Assert.NotNull(method.GetCustomAttribute<RequestSizeLimitAttribute>());

        var calls = 0;
        FaceUnwelcomeEntryThumbnailRequest? received = null;
        _unwelcome.Setup(u => u.GetEntryThumbnailsAsync(It.IsAny<FaceUnwelcomeEntryThumbnailRequest>(), It.IsAny<FaceMatchActor>(), It.IsAny<CancellationToken>()))
            .Callback<FaceUnwelcomeEntryThumbnailRequest, FaceMatchActor, CancellationToken>((request, _, _) =>
            {
                calls++;
                received = request;
            })
            .ReturnsAsync(new FaceThumbnailResponse());
        var controller = CreateController(granted);
        var body = new FaceUnwelcomeEntryThumbnailRequest { EntryIds = ["e1", "e2"] };

        var result = await controller.EntryThumbnails(body, default);

        Assert.Equal(allowed ? 200 : 403, StatusOf(result));
        Assert.Equal(allowed ? 1 : 0, calls);
        if (allowed)
        {
            Assert.Same(body, received);
            // 请求体缺失时交给服务层按「0 项」报 400，而不是在控制器里空引用。
            await controller.EntryThumbnails(null, default);
            Assert.NotNull(received);
            Assert.Null(received!.EntryIds);
        }
        else
        {
            Assert.Equal("FACE_MATCH_FORBIDDEN", ErrorCode(result));
        }
    }

    [Fact]
    public async Task 续期_路由固定_透传条目编号与新到期日_请求体缺失按空请求交给服务层校验()
    {
        var method = typeof(FaceMatchController).GetMethod(nameof(FaceMatchController.RenewEntry))!;
        Assert.Equal("unwelcome/entries/{entryId}/renew", Assert.Single(method.GetCustomAttributes<HttpPostAttribute>()).Template);

        var expires = new DateTime(2027, 6, 1, 0, 0, 0, DateTimeKind.Utc);
        var received = new List<FaceUnwelcomeRenewRequest>();
        _unwelcome.Setup(u => u.RenewEntryAsync("e1", It.IsAny<FaceUnwelcomeRenewRequest>(), It.IsAny<FaceMatchActor>(), It.IsAny<CancellationToken>()))
            .Callback<string, FaceUnwelcomeRenewRequest, FaceMatchActor, CancellationToken>((_, request, _, _) => received.Add(request))
            .ReturnsAsync(new FaceUnwelcomeEntryDto { EntryId = "e1", CanRenew = true });
        var controller = CreateController(Permissions.FaceMatch.Unwelcome.Approve);

        var ok = await controller.RenewEntry("e1", new FaceUnwelcomeRenewRequest { ExpiresAtUtc = expires }, default);
        await controller.RenewEntry("e1", null, default);

        Assert.Equal(200, StatusOf(ok));
        Assert.Equal([expires, null], received.Select(r => r.ExpiresAtUtc));

        // 业务错误按状态码与错误码原样返回（页面据此提示「刚到期，请稍后再续期」）。
        _unwelcome.Setup(u => u.RenewEntryAsync("busy", It.IsAny<FaceUnwelcomeRenewRequest>(), It.IsAny<FaceMatchActor>(), It.IsAny<CancellationToken>()))
            .ThrowsAsync(new FaceMatchException(409, "FACE_MATCH_ENTRY_CLEANUP_IN_PROGRESS", "条目刚到期，系统正在停用它，请几分钟后再续期。"));
        var busy = await controller.RenewEntry("busy", new FaceUnwelcomeRenewRequest { ExpiresAtUtc = expires }, default);
        Assert.Equal(409, StatusOf(busy));
        Assert.Equal("FACE_MATCH_ENTRY_CLEANUP_IN_PROGRESS", ErrorCode(busy));
    }

    [Fact]
    public async Task 配置接口_只有看图权限也能进_并带出ResultsView标志()
    {
        FaceMatchPermissionFlagsDto? received = null;
        _profiles.Setup(p => p.GetConfigAsync(It.IsAny<FaceMatchPermissionFlagsDto>(), It.IsAny<CancellationToken>()))
            .Callback<FaceMatchPermissionFlagsDto, CancellationToken>((flags, _) => received = flags)
            .ReturnsAsync(new FaceMatchConfigDto { Enabled = true });

        var ok = await CreateController(Permissions.FaceCapture.Images.View).Config(default);

        Assert.Equal(200, Assert.IsType<OkObjectResult>(ok).StatusCode);
        Assert.Equal(new FaceMatchPermissionFlagsDto { ResultsView = true, HitsView = true }, received);
    }

    [Fact]
    public async Task 抓拍结果列表_把查询条件与操作人透传给服务_并声明可看图()
    {
        FaceCaptureResultQuery? query = null;
        FaceMatchActor? actor = null;
        bool? canViewImages = null;
        _results.Setup(r => r.ListAsync(It.IsAny<FaceCaptureResultQuery>(), It.IsAny<FaceMatchActor>(), It.IsAny<bool>(), It.IsAny<CancellationToken>()))
            .Callback<FaceCaptureResultQuery, FaceMatchActor, bool, CancellationToken>((q, a, v, _) => { query = q; actor = a; canViewImages = v; })
            .ReturnsAsync(new FaceMatchPageDto<FaceCaptureResultDto>());
        var from = new DateTime(2026, 10, 14, 0, 0, 0, DateTimeKind.Utc);

        var result = await CreateController(Permissions.FaceCapture.Images.View)
            .ListResults("1042", "cam-1", "newVisitor", true, from, null, 2, 30, default);

        Assert.Equal(200, Assert.IsType<OkObjectResult>(result).StatusCode);
        Assert.Equal(new FaceCaptureResultQuery
        {
            StoreCode = "1042", CameraId = "cam-1", Decision = "newVisitor", HitOnly = true, FromUtc = from, Page = 2, PageSize = 30,
        }, query);
        Assert.Equal("u-1", actor!.Id);
        Assert.True(canViewImages);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task 抓拍图片接口_看图权限由动作内判定后传给服务_响应只含图片字节(bool granted)
    {
        bool? received = null;
        _results.Setup(r => r.GetImageAsync("c1", "i1", It.IsAny<FaceMatchActor>(), It.IsAny<bool>(), It.IsAny<CancellationToken>()))
            .Callback<string, string, FaceMatchActor, bool, CancellationToken>((_, _, _, v, _) => received = v)
            .ReturnsAsync(new FaceMatchImageContent(FaceImageTestData.Jpeg, "image/jpeg"));
        var controller = granted ? CreateController(Permissions.FaceCapture.Images.View) : CreateController();

        var result = await controller.ResultImage("c1", "i1", default);

        Assert.Equal(granted, received);
        Assert.Equal("image/jpeg", Assert.IsType<FileContentResult>(result).ContentType);
        Assert.Equal("no-store", controller.Response.Headers.CacheControl.ToString());
        Assert.Equal("nosniff", controller.Response.Headers["X-Content-Type-Options"].ToString());
    }

    // ---------- 命中流与缩略图（人脸比对合并入口） ----------

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task 命中流列表_把查询条件与操作人透传_canReview只看Review权限_看图权限不顶替(bool hasReview)
    {
        FaceHitResultQuery? query = null;
        FaceMatchActor? actor = null;
        bool? canReview = null;
        _hits.Setup(h => h.ListAsync(It.IsAny<FaceHitResultQuery>(), It.IsAny<FaceMatchActor>(), It.IsAny<bool>(), It.IsAny<CancellationToken>()))
            .Callback<FaceHitResultQuery, FaceMatchActor, bool, CancellationToken>((q, a, r, _) => { query = q; actor = a; canReview = r; })
            .ReturnsAsync(new FaceMatchPageDto<FaceHitResultDto>());
        var from = new DateTime(2026, 10, 14, 0, 0, 0, DateTimeKind.Utc);
        var granted = hasReview
            ? new[] { Permissions.FaceCapture.Images.View, Permissions.FaceMatch.Unwelcome.Review }
            : new[] { Permissions.FaceCapture.Images.View };

        var result = await CreateController(granted).ListHits("1042", "unread", from, null, 2, 30, default);

        Assert.Equal(200, Assert.IsType<OkObjectResult>(result).StatusCode);
        Assert.Equal(new FaceHitResultQuery { StoreCode = "1042", HitStatus = "unread", FromUtc = from, Page = 2, PageSize = 30 }, query);
        Assert.Equal("u-1", actor!.Id);
        Assert.Equal(hasReview, canReview);
    }

    [Fact]
    public async Task 命中流列表_状态取值不对的业务错误转成400_错误码是字段无效()
    {
        _hits.Setup(h => h.ListAsync(It.IsAny<FaceHitResultQuery>(), It.IsAny<FaceMatchActor>(), It.IsAny<bool>(), It.IsAny<CancellationToken>()))
            .ThrowsAsync(FaceMatchErrors.Invalid("hitStatus", "命中状态取值不正确。"));

        var result = await CreateController(Permissions.FaceCapture.Images.View).ListHits(null, "nonsense", null, null, 1, 20, default);

        Assert.Equal(400, StatusOf(result));
        Assert.Equal("FACE_MATCH_FIELD_INVALID", ErrorCode(result));
    }

    [Fact]
    public async Task 命中流汇总_透传门店与时间条件()
    {
        FaceHitResultQuery? query = null;
        _hits.Setup(h => h.GetSummaryAsync(It.IsAny<FaceHitResultQuery>(), It.IsAny<FaceMatchActor>(), It.IsAny<CancellationToken>()))
            .Callback<FaceHitResultQuery, FaceMatchActor, CancellationToken>((q, _, _) => query = q)
            .ReturnsAsync(new FaceHitSummaryDto { Total = 5, Unread = 3 });
        var from = new DateTime(2026, 10, 14, 0, 0, 0, DateTimeKind.Utc);
        var to = from.AddDays(1);

        var result = await CreateController(Permissions.FaceCapture.Images.View).HitSummary("1042", from, to, default);

        var envelope = Assert.IsType<ApiResponse<FaceHitSummaryDto>>(Assert.IsType<OkObjectResult>(result).Value);
        Assert.Equal(3, envelope.Data!.Unread);
        Assert.Equal(new FaceHitResultQuery { StoreCode = "1042", FromUtc = from, ToUtc = to }, query);
    }

    [Theory]
    [InlineData(new string[0], false)]
    [InlineData(new[] { Permissions.FaceMatch.Unwelcome.Manage }, false)]      // 名单管理不等于能看命中通知
    [InlineData(new[] { Permissions.StoreTraffic.View }, false)]
    [InlineData(new[] { Permissions.FaceMatch.Settings.Manage }, false)]
    [InlineData(new[] { Permissions.FaceCapture.Images.View }, true)]
    [InlineData(new[] { Permissions.FaceMatch.Unwelcome.Review }, true)]
    [InlineData(new[] { Permissions.FaceMatch.Unwelcome.Hits.View }, true)]
    [InlineData(new[] { Permissions.FaceMatch.Unwelcome.Notify }, true)]       // 命中通知只发给持有 Notify 的人，他们不一定有其它权限
    [InlineData(new[] { Permissions.FaceCapture.Images.View, Permissions.FaceMatch.Unwelcome.Review }, true)]
    public async Task 命中通知标已读_命中查看权限任一即可_都没有返回403(string[] granted, bool allowed)
    {
        FaceMatchActor? actor = null;
        _hits.Setup(h => h.MarkReadAsync("t1", It.IsAny<FaceMatchActor>(), It.IsAny<CancellationToken>()))
            .Callback<string, FaceMatchActor, CancellationToken>((_, a, _) => actor = a)
            .ReturnsAsync(new FaceHitReadResultDto { UnreadCount = 2 });

        var result = await CreateController(granted).MarkHitRead("t1", default);

        Assert.Equal(allowed ? 200 : 403, StatusOf(result));
        if (allowed)
        {
            Assert.Equal(2, Assert.IsType<ApiResponse<FaceHitReadResultDto>>(Assert.IsType<OkObjectResult>(result).Value).Data!.UnreadCount);
            Assert.Equal("u-1", actor!.Id);
        }
        else
        {
            Assert.Equal("FACE_MATCH_FORBIDDEN", ErrorCode(result));
            Assert.Null(actor);                                                  // 没有权限时根本不进服务层
        }
    }

    [Fact]
    public async Task 命中通知标已读_任务不存在或越权的404原样映射()
    {
        _hits.Setup(h => h.MarkReadAsync("nope", It.IsAny<FaceMatchActor>(), It.IsAny<CancellationToken>()))
            .ThrowsAsync(FaceMatchErrors.NotFound("任务"));

        var result = await CreateController(Permissions.FaceCapture.Images.View).MarkHitRead("nope", default);

        Assert.Equal(404, StatusOf(result));
        Assert.Equal("FACE_MATCH_NOT_FOUND", ErrorCode(result));
    }

    [Fact]
    public void 命中详情与参考照片_路由固定_只有GET_权限在动作内判定()
    {
        var detail = typeof(FaceMatchController).GetMethod(nameof(FaceMatchController.HitDetail))!;
        Assert.Equal("results/hits/{taskId}/detail", Assert.Single(detail.GetCustomAttributes<HttpGetAttribute>()).Template);
        Assert.Empty(detail.GetCustomAttributes<HttpPostAttribute>());
        Assert.Empty(detail.GetCustomAttributes<AuthorizeAttribute>());

        var reference = typeof(FaceMatchController).GetMethod(nameof(FaceMatchController.HitReferencePhoto))!;
        Assert.Equal("results/hits/{taskId}/reference/{index:int}", Assert.Single(reference.GetCustomAttributes<HttpGetAttribute>()).Template);
        Assert.Empty(reference.GetCustomAttributes<AuthorizeAttribute>());
    }

    [Theory]
    [InlineData(new string[0], false)]
    [InlineData(new[] { Permissions.FaceMatch.Unwelcome.Manage }, false)]
    [InlineData(new[] { Permissions.FaceMatch.Unwelcome.Approve }, false)]
    [InlineData(new[] { Permissions.FaceMatch.Settings.Manage }, false)]
    [InlineData(new[] { Permissions.StoreTraffic.View }, false)]
    [InlineData(new[] { Permissions.FaceCapture.Images.View }, true)]
    [InlineData(new[] { Permissions.FaceMatch.Unwelcome.Hits.View }, true)]
    [InlineData(new[] { Permissions.FaceMatch.Unwelcome.Review }, true)]
    [InlineData(new[] { Permissions.FaceMatch.Unwelcome.Notify }, true)]
    public async Task 命中流列表汇总详情命中图_查看命中权限任一可进_否则403且不进服务层(string[] granted, bool allowed)
    {
        var calls = 0;
        _hits.Setup(h => h.ListAsync(It.IsAny<FaceHitResultQuery>(), It.IsAny<FaceMatchActor>(), It.IsAny<bool>(), It.IsAny<CancellationToken>()))
            .Callback(() => calls++).ReturnsAsync(new FaceMatchPageDto<FaceHitResultDto>());
        _hits.Setup(h => h.GetSummaryAsync(It.IsAny<FaceHitResultQuery>(), It.IsAny<FaceMatchActor>(), It.IsAny<CancellationToken>()))
            .Callback(() => calls++).ReturnsAsync(new FaceHitSummaryDto());
        _hits.Setup(h => h.GetDetailAsync("t1", It.IsAny<FaceMatchActor>(), It.IsAny<CancellationToken>()))
            .Callback(() => calls++).ReturnsAsync(new FaceHitDetailDto { TaskId = "t1" });
        _unwelcome.Setup(u => u.GetTaskImageAsync("t1", It.IsAny<FaceMatchActor>(), It.IsAny<CancellationToken>()))
            .Callback(() => calls++).ReturnsAsync(new FaceMatchImageContent(FaceImageTestData.Jpeg, "image/jpeg"));

        var results = new[]
        {
            await CreateController(granted).ListHits(null, null, null, null, 1, 20, default),
            await CreateController(granted).HitSummary(null, null, null, default),
            await CreateController(granted).HitDetail("t1", default),
            await CreateController(granted).HitImage("t1", default),
        };

        foreach (var result in results)
        {
            if (allowed)
            {
                Assert.NotEqual(403, StatusOf(result));
            }
            else
            {
                Assert.Equal(403, StatusOf(result));
                Assert.Equal("FACE_MATCH_FORBIDDEN", ErrorCode(result));
            }
        }

        Assert.Equal(allowed ? 4 : 0, calls);
    }

    [Theory]
    [InlineData(new string[0], false)]
    [InlineData(new[] { Permissions.FaceCapture.Images.View }, false)]          // 只看抓拍的人看不到名单照片（保持原口径）
    [InlineData(new[] { Permissions.FaceMatch.Unwelcome.Manage }, false)]
    [InlineData(new[] { Permissions.FaceMatch.Unwelcome.Hits.View }, true)]
    [InlineData(new[] { Permissions.FaceMatch.Unwelcome.Review }, true)]
    [InlineData(new[] { Permissions.FaceMatch.Unwelcome.Notify }, true)]
    public async Task 命中参考照片_查看命中复核通知任一可看_复用复核页读取与审计(string[] granted, bool allowed)
    {
        var calls = 0;
        _unwelcome.Setup(u => u.GetReferencePhotoAsync("t1", 1, It.IsAny<FaceMatchActor>(), It.IsAny<CancellationToken>()))
            .Callback(() => calls++).ReturnsAsync(new FaceMatchImageContent(FaceImageTestData.Png, "image/png"));
        var controller = CreateController(granted);

        var result = await controller.HitReferencePhoto("t1", 1, default);

        if (allowed)
        {
            Assert.Equal("image/png", Assert.IsType<FileContentResult>(result).ContentType);
            Assert.Equal("no-store", controller.Response.Headers.CacheControl.ToString());
            Assert.Equal("nosniff", controller.Response.Headers["X-Content-Type-Options"].ToString());
        }
        else
        {
            Assert.Equal(403, StatusOf(result));
            Assert.Equal("FACE_MATCH_FORBIDDEN", ErrorCode(result));
        }

        Assert.Equal(allowed ? 1 : 0, calls);
    }

    [Fact]
    public async Task 命中详情_把任务编号与操作人透传给服务_响应是统一信封()
    {
        string? taskId = null;
        FaceMatchActor? actor = null;
        _hits.Setup(h => h.GetDetailAsync(It.IsAny<string>(), It.IsAny<FaceMatchActor>(), It.IsAny<CancellationToken>()))
            .Callback<string, FaceMatchActor, CancellationToken>((t, a, _) => { taskId = t; actor = a; })
            .ReturnsAsync(new FaceHitDetailDto
            {
                TaskId = "t1",
                TargetPhotoCount = 2,
                Recipients = [new FaceHitRecipientDto { DisplayName = "Alice", Read = false }],
            });

        var result = await CreateController(Permissions.FaceCapture.Images.View).HitDetail("t1", default);

        var envelope = Assert.IsType<ApiResponse<FaceHitDetailDto>>(Assert.IsType<OkObjectResult>(result).Value);
        Assert.Equal(2, envelope.Data!.TargetPhotoCount);
        Assert.Equal("Alice", Assert.Single(envelope.Data.Recipients).DisplayName);
        Assert.Equal("t1", taskId);
        Assert.Equal("u-1", actor!.Id);
    }

    [Fact]
    public async Task 命中详情_任务不存在或越权的404原样映射_错误码与标已读一致()
    {
        _hits.Setup(h => h.GetDetailAsync("nope", It.IsAny<FaceMatchActor>(), It.IsAny<CancellationToken>()))
            .ThrowsAsync(FaceMatchErrors.NotFound("任务"));

        var result = await CreateController(Permissions.FaceCapture.Images.View).HitDetail("nope", default);

        Assert.Equal(404, StatusOf(result));
        Assert.Equal("FACE_MATCH_NOT_FOUND", ErrorCode(result));
    }

    [Fact]
    public async Task 命中图原图_复用复核页同一套读取与审计_只返回字节_已删除是404信封()
    {
        _unwelcome.Setup(u => u.GetTaskImageAsync("t1", It.IsAny<FaceMatchActor>(), It.IsAny<CancellationToken>()))
            .ReturnsAsync(new FaceMatchImageContent(FaceImageTestData.Jpeg, "image/jpeg"));
        _unwelcome.Setup(u => u.GetTaskImageAsync("gone", It.IsAny<FaceMatchActor>(), It.IsAny<CancellationToken>()))
            .ThrowsAsync(new FaceMatchException(404, "FACE_MATCH_IMAGE_GONE", "图片不存在或已被清理。"));
        var controller = CreateController(Permissions.FaceCapture.Images.View);

        var ok = await controller.HitImage("t1", default);

        Assert.Equal("image/jpeg", Assert.IsType<FileContentResult>(ok).ContentType);
        Assert.Equal("no-store", controller.Response.Headers.CacheControl.ToString());
        Assert.Equal("nosniff", controller.Response.Headers["X-Content-Type-Options"].ToString());
        var gone = await CreateController(Permissions.FaceCapture.Images.View).HitImage("gone", default);
        Assert.Equal(404, StatusOf(gone));
        Assert.Equal("FACE_MATCH_IMAGE_GONE", ErrorCode(gone));
    }

    [Fact]
    public async Task 缩略图批量接口_请求体透传给服务_没有请求体按空请求处理_请求体大小受限()
    {
        FaceThumbnailRequest? received = null;
        _thumbnails.Setup(t => t.GetThumbnailsAsync(It.IsAny<FaceThumbnailRequest>(), It.IsAny<FaceMatchActor>(), It.IsAny<CancellationToken>()))
            .Callback<FaceThumbnailRequest, FaceMatchActor, CancellationToken>((r, _, _) => received = r)
            .ReturnsAsync(new FaceThumbnailResponse { Items = [new FaceThumbnailItemDto { Kind = "hit", Id = "t1", Status = "none" }] });
        var request = new FaceThumbnailRequest { Items = [new FaceThumbnailRequestItem { Kind = "hit", Id = "t1" }] };

        var ok = await CreateController(Permissions.FaceCapture.Images.View).Thumbnails(request, default);
        Assert.Equal(200, StatusOf(ok));
        Assert.Same(request, received);

        await CreateController(Permissions.FaceCapture.Images.View).Thumbnails(null, default);
        Assert.Null(received!.Items);                                            // 空请求交给服务层按 400 处理

        var limit = typeof(FaceMatchController).GetMethod(nameof(FaceMatchController.Thumbnails))!.GetCustomAttribute<RequestSizeLimitAttribute>();
        Assert.NotNull(limit);
    }

    [Theory]
    [InlineData(new[] { Permissions.FaceCapture.Images.View }, "capture", true)]
    [InlineData(new[] { Permissions.FaceCapture.Images.View }, "hit", true)]
    [InlineData(new[] { Permissions.FaceMatch.Unwelcome.Hits.View }, "hit", true)]
    [InlineData(new[] { Permissions.FaceMatch.Unwelcome.Notify }, "hit", true)]
    [InlineData(new[] { Permissions.FaceMatch.Unwelcome.Hits.View }, "capture", false)]   // 只看命中的人不能取抓拍缩略图
    [InlineData(new[] { Permissions.FaceMatch.Unwelcome.Review }, "capture", false)]
    [InlineData(new[] { Permissions.FaceMatch.Unwelcome.Manage }, "hit", false)]
    [InlineData(new string[0], "hit", false)]
    public async Task 缩略图批量接口_看抓拍权限可取两种_只看命中只能取hit(string[] granted, string kind, bool allowed)
    {
        var calls = 0;
        _thumbnails.Setup(t => t.GetThumbnailsAsync(It.IsAny<FaceThumbnailRequest>(), It.IsAny<FaceMatchActor>(), It.IsAny<CancellationToken>()))
            .Callback(() => calls++).ReturnsAsync(new FaceThumbnailResponse());
        var request = new FaceThumbnailRequest
        {
            Items = [new FaceThumbnailRequestItem { Kind = "hit", Id = "t0" }, new FaceThumbnailRequestItem { Kind = kind, Id = "x1" }],
        };

        var result = await CreateController(granted).Thumbnails(request, default);

        Assert.Equal(allowed ? 200 : 403, StatusOf(result));
        Assert.Equal(allowed ? 1 : 0, calls);
    }

    [Theory]
    [InlineData(new string[0], false)]
    [InlineData(new[] { Permissions.StoreTraffic.View }, true)]
    [InlineData(new[] { FaceMatchController.RetiredTrafficPermission }, true)]            // 已下线旧码过渡期仍放行
    [InlineData(new[] { Permissions.FaceMatch.Manage }, false)]
    [InlineData(new[] { Permissions.FaceCapture.Images.View }, false)]
    public async Task 客流接口_新码或过渡期旧码任一可看_其它人脸权限不能看(string[] granted, bool allowed)
    {
        var calls = 0;
        _traffic.Setup(t => t.GetTrafficAsync("1013", null, null, It.IsAny<FaceMatchActor>(), It.IsAny<CancellationToken>()))
            .Callback(() => calls++).ReturnsAsync(new FaceTrafficDto());
        _traffic.Setup(t => t.GetOverviewAsync("1013", "day", null, It.IsAny<FaceMatchActor>(), "lastWeek", false, It.IsAny<CancellationToken>()))
            .Callback(() => calls++).ReturnsAsync(new FaceTrafficOverviewDto());

        var traffic = await CreateController(granted).Traffic("1013", null, null, default);
        var overview = await CreateController(granted).TrafficOverview("1013", "day", null, "lastWeek", default);

        Assert.Equal(allowed ? 200 : 403, StatusOf(traffic));
        Assert.Equal(allowed ? 200 : 403, StatusOf(overview));
        Assert.Equal(allowed ? 2 : 0, calls);
    }

    [Theory]
    [InlineData(new[] { Permissions.StoreTraffic.View }, 200, false)]
    [InlineData(new[] { Permissions.StoreTraffic.View, Permissions.Reports.ProductMovementView }, 200, true)]
    [InlineData(new[] { Permissions.Reports.ProductMovementView }, 403, null)]   // 只有营业额权限进不了客流页
    public async Task 客流总览_有营业额报表权限才带营业额(string[] granted, int status, bool? includeSales)
    {
        var received = new List<bool>();
        _traffic.Setup(t => t.GetOverviewAsync("1013", "day", null, It.IsAny<FaceMatchActor>(), "lastWeek", It.IsAny<bool>(), It.IsAny<CancellationToken>()))
            .Callback<string, string?, string?, FaceMatchActor, string?, bool, CancellationToken>((_, _, _, _, _, sales, _) => received.Add(sales))
            .ReturnsAsync(new FaceTrafficOverviewDto());

        var result = await CreateController(granted).TrafficOverview("1013", "day", null, "lastWeek", default);

        Assert.Equal(status, StatusOf(result));
        Assert.Equal(includeSales is null ? Array.Empty<bool>() : new[] { includeSales.Value }, received);
    }

    [Fact]
    public async Task 配置接口_只有分店客流或设置或通知权限也能进_并带出对应标志()
    {
        var received = new List<FaceMatchPermissionFlagsDto>();
        _profiles.Setup(p => p.GetConfigAsync(It.IsAny<FaceMatchPermissionFlagsDto>(), It.IsAny<CancellationToken>()))
            .Callback<FaceMatchPermissionFlagsDto, CancellationToken>((flags, _) => received.Add(flags))
            .ReturnsAsync(new FaceMatchConfigDto { Enabled = true });

        Assert.Equal(200, StatusOf(await CreateController(Permissions.StoreTraffic.View).Config(default)));
        Assert.Equal(200, StatusOf(await CreateController(Permissions.FaceMatch.Settings.Manage).Config(default)));
        Assert.Equal(200, StatusOf(await CreateController(Permissions.FaceMatch.Unwelcome.Notify).Config(default)));
        Assert.Equal(200, StatusOf(await CreateController(Permissions.FaceMatch.Unwelcome.Hits.View).Config(default)));

        Assert.Equal(new FaceMatchPermissionFlagsDto { TrafficView = true }, received[0]);
        Assert.Equal(new FaceMatchPermissionFlagsDto { SettingsManage = true }, received[1]);
        Assert.Equal(new FaceMatchPermissionFlagsDto { HitsNotify = true, HitsView = true, ReferenceView = true }, received[2]);
        Assert.Equal(new FaceMatchPermissionFlagsDto { HitsView = true, ReferenceView = true }, received[3]);
    }

    [Fact]
    public async Task 缩略图批量接口_条数不对的业务错误转成400()
    {
        _thumbnails.Setup(t => t.GetThumbnailsAsync(It.IsAny<FaceThumbnailRequest>(), It.IsAny<FaceMatchActor>(), It.IsAny<CancellationToken>()))
            .ThrowsAsync(FaceMatchErrors.Invalid("items", "一次请求需要 1 到 30 项。"));

        var result = await CreateController(Permissions.FaceCapture.Images.View).Thumbnails(new FaceThumbnailRequest(), default);

        Assert.Equal(400, StatusOf(result));
        Assert.Equal("FACE_MATCH_FIELD_INVALID", ErrorCode(result));
    }

    // ---------- 操作人 ----------

    [Fact]
    public async Task 操作人_管理员角色标记IsAdmin_账号取userId声明_普通账号不是管理员()
    {
        FaceMatchActor? actor = null;
        _unwelcome.Setup(u => u.ApproveEntryAsync("e1", It.IsAny<FaceMatchActor>(), It.IsAny<CancellationToken>()))
            .Callback<string, FaceMatchActor, CancellationToken>((_, a, _) => actor = a)
            .ReturnsAsync(new FaceUnwelcomeEntryDto());

        await CreateController(roles: ["管理员"], userId: "u-77").ApproveEntry("e1", default);
        Assert.Equal(new FaceMatchActor("u-77", "tester", IsAdmin: true), actor);

        await CreateController(roles: ["StoreManager"], userId: "u-78").ApproveEntry("e1", default);
        Assert.Equal(new FaceMatchActor("u-78", "tester", IsAdmin: false), actor);

        await CreateController(userId: null).ApproveEntry("e1", default);
        Assert.Equal("unknown", actor!.Id);
    }

    // ---------- multipart ----------

    [Fact]
    public async Task 登记接口_解析表单字段与多个文件_交给服务层()
    {
        FaceEnrollmentCreateRequest? request = null;
        IReadOnlyList<FaceMatchUpload>? photos = null;
        _staff.Setup(s => s.CreateEnrollmentAsync(It.IsAny<FaceEnrollmentCreateRequest>(), It.IsAny<IReadOnlyList<FaceMatchUpload>>(), It.IsAny<FaceMatchActor>(), It.IsAny<CancellationToken>()))
            .Callback<FaceEnrollmentCreateRequest, IReadOnlyList<FaceMatchUpload>, FaceMatchActor, CancellationToken>((r, p, _, _) => { request = r; photos = p; })
            .ReturnsAsync(new FaceEnrollmentDto { EnrollmentId = "en1" });
        var controller = CreateController();
        SetForm(controller, new() { ["userGuid"] = "u-1", ["consentId"] = "c-1" },
            Files(("photos", "a.jpg", FaceImageTestData.Jpeg), ("photos", "b.png", FaceImageTestData.Png), ("photos", "c.jpg", FaceImageTestData.Jpeg)));

        var result = await controller.CreateEnrollment(default);

        Assert.Equal(200, StatusOf(result));
        Assert.Equal("u-1", request!.UserGuid);
        Assert.Equal("c-1", request.ConsentId);
        Assert.Equal(3, photos!.Count);
        Assert.Equal(FaceImageTestData.Png, photos[1].Bytes);
    }

    [Fact]
    public async Task 同意接口_解析时间与单个扫描件()
    {
        FaceConsentCreateRequest? request = null;
        FaceMatchUpload? scan = null;
        _staff.Setup(s => s.CreateConsentAsync(It.IsAny<FaceConsentCreateRequest>(), It.IsAny<FaceMatchUpload?>(), It.IsAny<FaceMatchActor>(), It.IsAny<CancellationToken>()))
            .Callback<FaceConsentCreateRequest, FaceMatchUpload?, FaceMatchActor, CancellationToken>((r, s, _, _) => { request = r; scan = s; })
            .ReturnsAsync(new FaceConsentDto { ConsentId = "c1" });
        var controller = CreateController();
        SetForm(controller,
            new() { ["userGuid"] = "u-1", ["consentVersion"] = "v1.0", ["signedAtUtc"] = "2026-10-13T01:02:03Z", ["method"] = "paper", ["nswNoticeDate"] = "2026-09-01" },
            Files(("scan", "scan.jpg", FaceImageTestData.Jpeg)));

        await controller.CreateConsent(default);

        Assert.Equal(new DateTime(2026, 10, 13, 1, 2, 3, DateTimeKind.Utc), request!.SignedAtUtc);
        Assert.Equal(DateTimeKind.Utc, request.SignedAtUtc!.Value.Kind);
        Assert.Equal("2026-09-01", request.NswNoticeDate);
        Assert.Equal(FaceImageTestData.Jpeg, scan!.Bytes);
    }

    [Fact]
    public async Task 名单提交接口_门店范围按逗号拆分_类别与到期时间解析()
    {
        FaceUnwelcomeEntryCreateRequest? request = null;
        _unwelcome.Setup(u => u.CreateEntryAsync(It.IsAny<FaceUnwelcomeEntryCreateRequest>(), It.IsAny<IReadOnlyList<FaceMatchUpload>>(), It.IsAny<FaceMatchActor>(), It.IsAny<CancellationToken>()))
            .Callback<FaceUnwelcomeEntryCreateRequest, IReadOnlyList<FaceMatchUpload>, FaceMatchActor, CancellationToken>((r, _, _, _) => request = r)
            .ReturnsAsync(new FaceUnwelcomeEntryDto());
        var controller = CreateController();
        SetForm(controller,
            new() { ["incidentCategory"] = "2", ["evidenceRef"] = "E-1", ["storeScope"] = "1013, 2001 ,", ["expiresAtUtc"] = "2027-01-01T00:00:00Z" },
            Files(("photos", "a.jpg", FaceImageTestData.Jpeg)));

        await controller.CreateEntry(default);

        Assert.Equal(2, request!.IncidentCategory);
        Assert.Equal(["1013", "2001"], request.StoreScope);
        Assert.Equal(new DateTime(2027, 1, 1, 0, 0, 0, DateTimeKind.Utc), request.ExpiresAtUtc);
    }

    [Fact]
    public async Task 名单提交接口_带抓拍来源_服务端人脸图排在第一张并标记来源()
    {
        FaceUnwelcomeEntryCreateRequest? request = null;
        IReadOnlyList<FaceMatchUpload>? photos = null;
        var captured = new byte[] { 0xFF, 0xD8, 0xFF, 0x01 };
        _unwelcome.Setup(u => u.CreateEntryAsync(It.IsAny<FaceUnwelcomeEntryCreateRequest>(), It.IsAny<IReadOnlyList<FaceMatchUpload>>(), It.IsAny<FaceMatchActor>(), It.IsAny<CancellationToken>()))
            .Callback<FaceUnwelcomeEntryCreateRequest, IReadOnlyList<FaceMatchUpload>, FaceMatchActor, CancellationToken>((r, p, _, _) => (request, photos) = (r, p))
            .ReturnsAsync(new FaceUnwelcomeEntryDto());
        _results.Setup(s => s.GetFaceImageAsync("cap1", "img1", It.IsAny<FaceMatchActor>(), It.IsAny<bool>(), It.IsAny<CancellationToken>()))
            .ReturnsAsync(new FaceMatchImageContent(captured, "image/jpeg"));
        var controller = CreateController();
        SetForm(controller,
            new() { ["incidentCategory"] = "2", ["evidenceRef"] = "E-1", ["storeScope"] = "1013", ["expiresAtUtc"] = "2027-01-01T00:00:00Z", ["sourceCaptureId"] = "cap1", ["sourceImageId"] = "img1" },
            Files(("photos", "a.jpg", FaceImageTestData.Jpeg)));

        await controller.CreateEntry(default);

        Assert.True(request!.FromCapture);
        Assert.Equal(2, photos!.Count);
        Assert.Equal(captured, photos[0].Bytes);
        Assert.Equal(FaceImageTestData.Jpeg, photos[1].Bytes);
    }

    [Fact]
    public async Task 名单提交接口_抓拍图取不到_整个提交失败_不建条目()
    {
        _results.Setup(s => s.GetFaceImageAsync(It.IsAny<string>(), It.IsAny<string>(), It.IsAny<FaceMatchActor>(), It.IsAny<bool>(), It.IsAny<CancellationToken>()))
            .ThrowsAsync(new FaceMatchException(403, "FACE_IMAGE_FORBIDDEN", "没有权限查看人脸抓拍图片。"));
        var controller = CreateController();
        SetForm(controller,
            new() { ["incidentCategory"] = "2", ["evidenceRef"] = "E-1", ["storeScope"] = "1013", ["expiresAtUtc"] = "2027-01-01T00:00:00Z", ["sourceCaptureId"] = "cap1" },
            Files(("photos", "a.jpg", FaceImageTestData.Jpeg)));

        Assert.Equal(403, StatusOf(await controller.CreateEntry(default)));
        _unwelcome.VerifyNoOtherCalls();
    }

    [Fact]
    public async Task 上传校验_非multipart_文件过多_文件过大_数字或时间非法_都是400()
    {
        var notForm = CreateController();
        Assert.Equal(400, StatusOf(await notForm.CreateEnrollment(default)));

        var many = CreateController();
        SetForm(many, new(), Files(Enumerable.Range(0, 7).Select(i => ("photos", $"{i}.jpg", FaceImageTestData.Jpeg)).ToArray()));
        Assert.Equal(400, StatusOf(await many.CreateEnrollment(default)));

        var big = CreateController();
        SetForm(big, new(), Files(("photos", "big.jpg", new byte[FaceMatchRules.MaxImageBytes + 1])));
        Assert.Equal(400, StatusOf(await big.CreateEnrollment(default)));

        var badNumber = CreateController();
        SetForm(badNumber, new() { ["incidentCategory"] = "abc" }, Files());
        Assert.Equal(400, StatusOf(await badNumber.CreateEntry(default)));

        var badTime = CreateController();
        SetForm(badTime, new() { ["signedAtUtc"] = "yesterday-ish" }, Files());
        Assert.Equal(400, StatusOf(await badTime.CreateConsent(default)));
    }

    [Fact]
    public void 上传类动作限制请求体大小()
    {
        foreach (var name in new[] { nameof(FaceMatchController.CreateConsent), nameof(FaceMatchController.CreateEnrollment), nameof(FaceMatchController.CreateEntry) })
        {
            var limit = typeof(FaceMatchController).GetMethod(name)!.GetCustomAttribute<RequestSizeLimitAttribute>();
            Assert.NotNull(limit);
        }
    }

    // ---------- 辅助 ----------

    private FaceMatchController CreateController(params string[] granted) => CreateController(granted, roles: [], userId: "u-1");

    private FaceMatchController CreateController(string[]? granted = null, string[]? roles = null, string? userId = "u-1")
    {
        var grantedSet = (granted ?? []).ToHashSet();
        _authorization.Setup(a => a.AuthorizeAsync(It.IsAny<ClaimsPrincipal>(), It.IsAny<object?>(), It.IsAny<string>()))
            .ReturnsAsync((ClaimsPrincipal _, object? _, string policy) =>
                grantedSet.Contains(policy) ? AuthorizationResult.Success() : AuthorizationResult.Failed());

        var claims = new List<Claim> { new(ClaimTypes.Name, "tester") };
        if (userId != null) claims.Add(new Claim("userId", userId));
        claims.AddRange((roles ?? []).Select(role => new Claim(ClaimTypes.Role, role)));
        var controller = new FaceMatchController(
            _profiles.Object, _staff.Object, _traffic.Object, _unwelcome.Object, _results.Object, _hits.Object, _thumbnails.Object, _authorization.Object)
        {
            ControllerContext = new ControllerContext
            {
                HttpContext = new DefaultHttpContext { User = new ClaimsPrincipal(new ClaimsIdentity(claims, "test")) },
            },
        };
        return controller;
    }

    private static void SetForm(FaceMatchController controller, Dictionary<string, string> fields, FormFileCollection files)
    {
        var request = controller.ControllerContext.HttpContext.Request;
        request.ContentType = "multipart/form-data; boundary=test-boundary";
        request.Form = new FormCollection(fields.ToDictionary(p => p.Key, p => new Microsoft.Extensions.Primitives.StringValues(p.Value)), files);
    }

    private static FormFileCollection Files(params (string Field, string Name, byte[] Bytes)[] items)
    {
        var files = new FormFileCollection();
        foreach (var (field, name, bytes) in items)
        {
            files.Add(new FormFile(new MemoryStream(bytes), 0, bytes.Length, field, name)
            {
                Headers = new HeaderDictionary(),
                ContentType = "application/octet-stream",
            });
        }

        return files;
    }

    private static int StatusOf(IActionResult result) => result switch
    {
        ObjectResult objectResult => objectResult.StatusCode ?? 200,
        _ => 200,
    };

    private static string? ErrorCode(IActionResult result) =>
        Assert.IsType<ObjectResult>(result).Value switch
        {
            ApiResponse<object> envelope => envelope.ErrorCode,
            { } other => (string?)other.GetType().GetProperty("ErrorCode")!.GetValue(other),
            _ => null,
        };
}

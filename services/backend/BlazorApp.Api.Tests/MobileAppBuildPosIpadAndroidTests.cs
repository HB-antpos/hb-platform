using System.Text.Json;
using BlazorApp.Api.Controllers;
using BlazorApp.Api.Services;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models.HBweb;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using SqlSugar;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 安卓平板大屏收银（EAS 项目 hb-pos-ipad → AppKey pos-ipad）：只放开安卓 APK 的登记、列表与下载，
/// OTA 登记、OTA 发布事实等其它链路必须保持放开前的拒绝行为。
/// </summary>
public sealed class MobileAppBuildPosIpadAndroidTests : IDisposable
{
    private const string PosIpadProject = "hb-pos-ipad";
    private const string OtaGroup = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    private const string OtaUpdateId = "33333333-3333-4333-8333-333333333333";
    private readonly string dbPath;
    private readonly ISqlSugarClient db;

    public MobileAppBuildPosIpadAndroidTests()
    {
        dbPath = Path.Combine(Path.GetTempPath(), $"mobile-app-pos-ipad-{Guid.NewGuid():N}.db");
        db = new SqlSugarClient(
            new ConnectionConfig
            {
                ConnectionString = $"DataSource={dbPath}",
                DbType = DbType.Sqlite,
                IsAutoCloseConnection = true,
                InitKeyType = InitKeyType.Attribute,
            }
        );
        db.CodeFirst.InitTables<MobileAppBuild, MobileAppOtaUpdate>();
    }

    [Theory]
    [InlineData("pos-ipad")]
    [InlineData(" POS-IPAD ")]
    [InlineData("Pos-Ipad")]
    public void MobileAppKeys_认PosIpad并规范大小写与空白(string raw)
    {
        Assert.True(MobileAppKeys.TryNormalize(raw, out var normalized));
        Assert.Equal(MobileAppKeys.PosIpad, normalized);
        Assert.True(MobileAppKeys.TryNormalizeOrLegacyMobile(raw, out var legacy));
        Assert.Equal(MobileAppKeys.PosIpad, legacy);
    }

    [Theory]
    [InlineData("pos-ipad-android")]
    [InlineData("ipad")]
    [InlineData("hb-pos-ipad")]
    public void MobileAppKeys_相似但非受控的键仍拒绝(string raw)
    {
        Assert.False(MobileAppKeys.TryNormalize(raw, out var normalized));
        Assert.Equal(string.Empty, normalized);
    }

    [Fact]
    public async Task Webhook_安卓平板项目登记Preview与Production安卓构建()
    {
        var service = CreateService();

        var production = await service.HandleEasWebhookAsync(
            CreateBuildPayload("ipad-android-prod", PosIpadProject, "2026-11-30T01:00:00Z")
        );
        var preview = await service.HandleEasWebhookAsync(
            CreateBuildPayload(
                "ipad-android-preview",
                PosIpadProject,
                "2026-11-30T02:00:00Z",
                profile: "preview"
            )
        );

        Assert.Equal("saved", production.Data!.Action);
        Assert.Equal("saved", preview.Data!.Action);
        var rows = await db.Queryable<MobileAppBuild>().OrderBy(x => x.EasBuildId).ToListAsync();
        Assert.Equal(2, rows.Count);
        Assert.All(rows, row =>
        {
            Assert.Equal(MobileAppKeys.PosIpad, row.AppKey);
            Assert.Equal(PosIpadProject, row.ProjectName);
            Assert.Equal("android", row.Platform);
            // 新构建进入 COS 镜像队列，与 Mobile / 手持 POS 一致。
            Assert.Equal(MobileAppBuildService.CosMirrorStatusPending, row.CosMirrorStatus);
        });
        Assert.Equal(["preview", "production"], rows.Select(row => row.BuildProfile).Order());
    }

    [Theory]
    [InlineData("ios", "production", "platform_not_android")]
    [InlineData("ios", "preview", "platform_not_android")]
    [InlineData("android", "android-internal", "profile_not_accepted")]
    [InlineData("android", "production-zeller", "profile_not_accepted")]
    [InlineData("android", "development", "profile_not_accepted")]
    public async Task Webhook_安卓平板项目忽略iOS构建与白名单外profile且不写库(
        string platform,
        string profile,
        string expectedReason
    )
    {
        // 测试配置的 AcceptedProfiles 含 android-internal，用来证明 pos-ipad 自身的 profile 白名单生效。
        var service = CreateService();

        var result = await service.HandleEasWebhookAsync(
            CreateBuildPayload(
                "ipad-ignored",
                PosIpadProject,
                "2026-11-30T03:00:00Z",
                profile: profile,
                platform: platform
            )
        );

        Assert.Equal("ignored", result.Data!.Action);
        Assert.Equal(expectedReason, result.Data.Reason);
        Assert.Equal(0, await db.Queryable<MobileAppBuild>().CountAsync());
    }

    [Fact]
    public async Task 登录后列表与最新构建_按PosIpad隔离不串Mobile与手持()
    {
        var service = CreateService();
        await SeedThreeAppsAsync(service);
        var controller = CreateController(service);

        var ipadLatest = Assert.IsType<OkObjectResult>(
            await controller.Latest(appKey: " POS-IPAD ", profile: "production")
        );
        var ipadHistory = await service.GetHistoryAsync(
            new MobileAppBuildQueryDto
            {
                AppKey = MobileAppKeys.PosIpad,
                Profile = "production",
                PageSize = 20,
            }
        );
        var mobileLatest = await service.GetLatestAsync(MobileAppKeys.Mobile, "production");
        var handheldLatest = await service.GetLatestAsync(MobileAppKeys.PosHandheld, "production");

        var ipadBuild = Assert.IsType<ApiResponse<MobileAppBuildDto?>>(ipadLatest.Value).Data!;
        Assert.Equal("ipad-build", ipadBuild.EasBuildId);
        Assert.Equal(MobileAppKeys.PosIpad, ipadBuild.AppKey);
        Assert.Equal(["ipad-build"], ipadHistory.Data!.Items!.Select(item => item.EasBuildId));
        Assert.Equal("mobile-build", mobileLatest.Data!.EasBuildId);
        Assert.Equal("handheld-build", handheldLatest.Data!.EasBuildId);
    }

    [Fact]
    public async Task 匿名入口_安卓平板返回本分区构建且不能跨应用读取()
    {
        var service = CreateService();
        await SeedThreeAppsAsync(service);
        // 已完成 COS 镜像的构建优先给 COS 地址。
        var ipadRow = await db.Queryable<MobileAppBuild>()
            .SingleAsync(x => x.AppKey == MobileAppKeys.PosIpad && x.EasBuildId == "ipad-build");
        ipadRow.CosArtifactUrl = "https://downloads.example/pos-ipad/ipad-build.apk";
        ipadRow.CosMirrorStatus = MobileAppBuildService.CosMirrorStatusSucceeded;
        ipadRow.ArtifactSha256 = new string('a', 64);
        ipadRow.ArtifactSize = 2048;
        await db.Updateable(ipadRow).ExecuteCommandAsync();
        var controller = CreateController(service);

        var latest = Assert.IsType<OkObjectResult>(await controller.PosIpadAndroidLatest("production"));
        var latestDownload = await controller.PosIpadAndroidLatestDownload(" PRODUCTION ");
        var buildDownload = await controller.PosIpadAndroidBuildDownload("ipad-build", "production");
        var crossedMobile = await controller.PosIpadAndroidBuildDownload("mobile-build", "production");
        var crossedHandheld = await controller.PosIpadAndroidBuildDownload(
            "handheld-build",
            "production"
        );
        var handheldReadsIpad = await controller.PosHandheldAndroidBuildDownload(
            "ipad-build",
            "production"
        );

        var dto = Assert.IsType<ApiResponse<MobileAppBuildPublicDto?>>(latest.Value).Data!;
        Assert.Equal("ipad-build", dto.EasBuildId);
        Assert.Equal("https://downloads.example/pos-ipad/ipad-build.apk", dto.ArtifactUrl);
        Assert.Equal(new string('a', 64), dto.ArtifactSha256);
        Assert.Equal(2048, dto.ArtifactSize);
        Assert.Equal(
            "https://downloads.example/pos-ipad/ipad-build.apk",
            Assert.IsType<RedirectResult>(latestDownload).Url
        );
        Assert.Equal(
            "https://downloads.example/pos-ipad/ipad-build.apk",
            Assert.IsType<RedirectResult>(buildDownload).Url
        );
        Assert.IsType<NotFoundObjectResult>(crossedMobile);
        Assert.IsType<NotFoundObjectResult>(crossedHandheld);
        Assert.IsType<NotFoundObjectResult>(handheldReadsIpad);
    }

    [Fact]
    public async Task 匿名入口_安卓平板Preview可用且AndroidInternal返回空或404()
    {
        var service = CreateService();
        await service.HandleEasWebhookAsync(
            CreateBuildPayload(
                "ipad-preview",
                PosIpadProject,
                "2026-11-30T01:00:00Z",
                profile: "preview"
            )
        );
        await service.HandleEasWebhookAsync(
            CreateBuildPayload("ipad-internal", PosIpadProject, "2026-11-30T02:00:00Z")
        );
        // Webhook 不收 android-internal；这里直接把一行改成 android-internal，证明匿名入口自身也不开放。
        var internalRow = await db.Queryable<MobileAppBuild>()
            .SingleAsync(x => x.AppKey == MobileAppKeys.PosIpad && x.EasBuildId == "ipad-internal");
        internalRow.BuildProfile = "android-internal";
        await db.Updateable(internalRow).ExecuteCommandAsync();
        var controller = CreateController(service);

        var previewLatest = Assert.IsType<OkObjectResult>(
            await controller.PosIpadAndroidLatest(" Preview ")
        );
        var previewDownload = await controller.PosIpadAndroidBuildDownload("ipad-preview", "preview");
        var internalLatest = Assert.IsType<OkObjectResult>(
            await controller.PosIpadAndroidLatest("android-internal")
        );
        var internalLatestDownload = await controller.PosIpadAndroidLatestDownload(
            " ANDROID-INTERNAL "
        );
        var internalBuildDownload = await controller.PosIpadAndroidBuildDownload(
            "ipad-internal",
            "android-internal"
        );
        var emptyProduction = await controller.PosIpadAndroidLatestDownload("production");
        var blankBuildId = await controller.PosIpadAndroidBuildDownload(" ", "production");

        Assert.Equal(
            "ipad-preview",
            Assert.IsType<ApiResponse<MobileAppBuildPublicDto?>>(previewLatest.Value).Data!.EasBuildId
        );
        Assert.Equal(
            "https://expo.dev/artifacts/eas/ipad-preview.apk",
            Assert.IsType<RedirectResult>(previewDownload).Url
        );
        var internalResponse = Assert.IsType<ApiResponse<MobileAppBuildPublicDto?>>(
            internalLatest.Value
        );
        Assert.True(internalResponse.Success);
        Assert.Null(internalResponse.Data);
        Assert.IsType<NotFoundObjectResult>(internalLatestDownload);
        Assert.IsType<NotFoundObjectResult>(internalBuildDownload);
        // production 唯一一行已被改成 android-internal，最新 production 下载应为 404。
        Assert.IsType<NotFoundObjectResult>(emptyProduction);
        Assert.IsType<NotFoundObjectResult>(blankBuildId);
    }

    [Fact]
    public async Task 旧OTA登记_安卓平板项目即便有映射也按未映射拒绝且不写库()
    {
        var service = CreateService();

        var result = await service.UpsertOtaUpdateAsync(
            new MobileAppOtaUpdateUpsertDto
            {
                ProjectName = PosIpadProject,
                UpdateGroupId = OtaGroup,
                UpdateId = OtaUpdateId,
                Channel = "production",
                Branch = "production",
                Platform = "ios",
                RuntimeVersion = "1.0.15",
                BootstrapLegacyFixedChannel = true,
            }
        );

        Assert.False(result.Success);
        Assert.Equal("PROJECT_NOT_ALLOWED", result.ErrorCode);
        Assert.Equal(0, await db.Queryable<MobileAppOtaUpdate>().CountAsync());
    }

    [Fact]
    public async Task 旧OTA列表_PosIpad查询恒为空()
    {
        var service = CreateService();
        // 即使表里出现 pos-ipad 行（理论上不会写入），旧 OTA 列表也不对 pos-ipad 开放。
        await db.Insertable(
                new MobileAppOtaUpdate
                {
                    Id = Guid.NewGuid(),
                    AppKey = MobileAppKeys.PosIpad,
                    ProjectName = PosIpadProject,
                    UpdateGroupId = OtaGroup,
                    UpdateId = OtaUpdateId,
                    Channel = "production",
                    Platform = "android",
                    RuntimeVersion = "1.0.15",
                    PublishedAt = new DateTime(2026, 11, 30, 0, 0, 0, DateTimeKind.Utc),
                }
            )
            .ExecuteCommandAsync();

        var byAppKey = await service.GetOtaUpdatesAsync(
            new MobileAppOtaUpdateQueryDto { AppKey = MobileAppKeys.PosIpad, Channel = "production" }
        );
        var byProject = await service.GetOtaUpdatesAsync(
            new MobileAppOtaUpdateQueryDto
            {
                AppKey = MobileAppKeys.PosIpad,
                ProjectName = PosIpadProject,
                Channel = "production",
            }
        );

        Assert.True(byAppKey.Success);
        Assert.Empty(byAppKey.Data!.Items!);
        Assert.Equal(0, byAppKey.Data.Total);
        Assert.Empty(byProject.Data!.Items!);
    }

    [Theory]
    [InlineData("production", "android")]
    [InlineData("production", "ios")]
    [InlineData("preview", "android")]
    public async Task Ota发布事实_PosIpadLane仍被拒绝(string environment, string platform)
    {
        var options = CreateOptions();
        var service = new AppOtaReleaseService(
            db,
            Options.Create(options),
            NullLogger<AppOtaReleaseService>.Instance
        );

        Assert.False(
            AppOtaReleaseService.TryNormalizeLane(
                MobileAppKeys.PosIpad,
                environment,
                platform,
                out _,
                out _,
                out _
            )
        );
        var list = await service.ListAsync(
            new AppOtaReleaseQuery
            {
                AppKey = MobileAppKeys.PosIpad,
                Environment = environment,
                Platform = platform,
            }
        );
        var preflight = await service.PreflightAsync(
            new AppOtaReleasePreflightRequest
            {
                AppKey = MobileAppKeys.PosIpad,
                Environment = environment,
                Platform = platform,
                ProjectName = PosIpadProject,
                ClientChannel = "pos-ipad-production",
                ReleaseChannel = $"pos-ipad-production-{platform}-release-1",
                EasBranch = $"pos-ipad-production-{platform}-release-1",
                RuntimeVersion = "1.0.15",
            }
        );

        Assert.False(list.Success);
        Assert.Equal(AppOtaReleaseErrorCodes.IdentityInvalid, list.ErrorCode);
        Assert.False(preflight.Success);
        Assert.Equal(AppOtaReleaseErrorCodes.IdentityInvalid, preflight.ErrorCode);
    }

    [Fact]
    public void 部署配置_生产Compose与示例配置都把HbPosIpad映射到PosIpad()
    {
        var backendRoot = Path.Combine(FindRepoRoot(), "services", "backend");
        var compose = File.ReadAllText(Path.Combine(backendRoot, "docker-compose.yml"));
        using var example = JsonDocument.Parse(
            File.ReadAllText(
                Path.Combine(backendRoot, "BlazorApp.Api", "appsettings.EasWebhook.example.json")
            )
        );
        var section = example.RootElement.GetProperty("EasWebhook");

        Assert.Contains("EasWebhook__ProjectAppKeys__hb-pos-ipad=pos-ipad", compose);
        Assert.Equal(
            MobileAppKeys.PosIpad,
            section.GetProperty("ProjectAppKeys").GetProperty(PosIpadProject).GetString()
        );
        Assert.True(
            Guid.TryParse(
                section.GetProperty("ProjectIds").GetProperty(PosIpadProject).GetString(),
                out _
            )
        );
    }

    public void Dispose()
    {
        db.Dispose();
        if (File.Exists(dbPath))
        {
            SqliteTempFileCleanup.DeleteIfExists(dbPath);
        }
    }

    private async Task SeedThreeAppsAsync(MobileAppBuildService service)
    {
        await service.HandleEasWebhookAsync(
            CreateBuildPayload("mobile-build", "hb-mobile", "2026-11-30T01:00:00Z")
        );
        await service.HandleEasWebhookAsync(
            CreateBuildPayload("handheld-build", "hb-pos-handheld", "2026-11-30T02:00:00Z")
        );
        await service.HandleEasWebhookAsync(
            CreateBuildPayload("ipad-build", PosIpadProject, "2026-11-30T03:00:00Z")
        );
        Assert.Equal(3, await db.Queryable<MobileAppBuild>().CountAsync());
    }

    private static EasWebhookOptions CreateOptions() =>
        new()
        {
            Secret = "test-secret",
            AllowedAccountName = "hotbargain",
            AllowedProjectName = "hb-mobile",
            ProjectAppKeys = new Dictionary<string, string>
            {
                ["hb-mobile"] = MobileAppKeys.Mobile,
                ["hb-pos-handheld"] = MobileAppKeys.PosHandheld,
                [PosIpadProject] = MobileAppKeys.PosIpad,
            },
            AllowLegacyOtaBootstrapRegistration = true,
            AcceptedProfiles = ["preview", "production", "android-internal"],
        };

    private MobileAppBuildService CreateService() =>
        new(db, Options.Create(CreateOptions()), NullLogger<MobileAppBuildService>.Instance);

    private static MobileAppBuildsController CreateController(MobileAppBuildService service) =>
        new(service, Options.Create(CreateOptions()), NullLogger<MobileAppBuildsController>.Instance);

    private static string CreateBuildPayload(
        string buildId,
        string projectName,
        string completedAt,
        string profile = "production",
        string platform = "android"
    ) =>
        $$"""
        {
          "id": "{{buildId}}",
          "accountName": "hotbargain",
          "projectName": "{{projectName}}",
          "platform": "{{platform}}",
          "status": "finished",
          "buildProfile": "{{profile}}",
          "runtimeVersion": "1.0.15",
          "appVersion": "1.0.15",
          "appBuildVersion": "15",
          "artifacts": { "buildUrl": "https://expo.dev/artifacts/eas/{{buildId}}.apk" },
          "createdAt": "2026-11-30T00:00:00Z",
          "completedAt": "{{completedAt}}",
          "expirationDate": "2099-11-30T00:00:00Z"
        }
        """;

    private static string FindRepoRoot()
    {
        var directory = new DirectoryInfo(AppContext.BaseDirectory);
        while (directory != null)
        {
            if (Directory.Exists(Path.Combine(directory.FullName, "services", "backend")))
            {
                return directory.FullName;
            }

            directory = directory.Parent;
        }

        throw new DirectoryNotFoundException("未找到仓库根目录");
    }
}

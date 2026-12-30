using BlazorApp.Api.Controllers;
using BlazorApp.Api.Interfaces;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.DTOs;
using Microsoft.AspNetCore.Mvc;
using Moq;
using Xunit;

namespace BlazorApp.Api.Tests;

public sealed class MobileAppInstallLinksControllerTests
{
    private static (Mock<IMobileAppBuildService> Builds, Mock<IIosAppStoreReleaseService> Ios) CreateMocks(
        List<IosAppStoreReleaseDto> releases,
        MobileAppBuildDto? latestAndroid
    )
    {
        var builds = new Mock<IMobileAppBuildService>();
        builds
            .Setup(x => x.GetLatestAsync(MobileAppKeys.Mobile, "production"))
            .ReturnsAsync(ApiResponse<MobileAppBuildDto?>.OK(latestAndroid));
        // 默认没有安卓平板构建；需要时由用例覆盖。
        builds
            .Setup(x => x.GetLatestAsync(MobileAppKeys.PosIpad, "production"))
            .ReturnsAsync(ApiResponse<MobileAppBuildDto?>.OK(null));
        var ios = new Mock<IIosAppStoreReleaseService>();
        ios
            .Setup(x => x.GetAsync(It.Is<IosAppStoreReleaseQuery>(q =>
                q.App == AppUpdateApps.MobileIos && q.Storefront == "au")))
            .ReturnsAsync(ApiResponse<List<IosAppStoreReleaseDto>>.OK(releases));
        return (builds, ios);
    }

    private static Mock<IWpfAppReleaseService> CreateWpfMock(ApiResponse<WpfAppReleaseDto?>? result = null)
    {
        var wpf = new Mock<IWpfAppReleaseService>();
        wpf
            .Setup(x => x.GetPolicyTargetReleaseAsync("production"))
            .ReturnsAsync(result ?? ApiResponse<WpfAppReleaseDto?>.OK(null));
        return wpf;
    }

    private static MobileAppInstallLinksController CreateController(
        Mock<IMobileAppBuildService> builds,
        Mock<IIosAppStoreReleaseService> ios,
        Mock<IWpfAppReleaseService>? wpf = null
    ) => new(builds.Object, ios.Object, (wpf ?? CreateWpfMock()).Object);

    private static MobileAppInstallLinksDto ReadData(IActionResult response)
    {
        var ok = Assert.IsType<OkObjectResult>(response);
        var body = Assert.IsType<ApiResponse<MobileAppInstallLinksDto>>(ok.Value);
        Assert.True(body.Success);
        return Assert.IsType<MobileAppInstallLinksDto>(body.Data);
    }

    [Fact]
    public async Task Get_ReturnsLatestIosReleaseAndProductionAndroidBuildPreferringCosMirror()
    {
        var (builds, ios) = CreateMocks(
            [
                new() { Version = "1.0.5", BuildNumber = "48", AppStoreUrl = "https://apps.apple.com/au/app/id1", AppleVerifiedAtUtc = new DateTime(2026, 9, 1) },
                new() { Version = "1.0.6", BuildNumber = "50", AppStoreUrl = "https://apps.apple.com/au/app/id1", AppleVerifiedAtUtc = new DateTime(2026, 9, 22) },
            ],
            new MobileAppBuildDto
            {
                EasBuildId = "build-1",
                AppVersion = "1.0.6",
                AppBuildVersion = "51",
                ArtifactUrl = "https://expo.dev/artifacts/eas/a.apk",
                CosArtifactUrl = "https://cos.example.com/a.apk",
                ArtifactSize = 1024,
                CompletedAt = new DateTime(2026, 9, 23),
            }
        );

        var data = ReadData(await CreateController(builds, ios).Get());

        Assert.NotNull(data.Ios);
        Assert.Equal("1.0.6", data.Ios!.Version);
        Assert.Equal("50", data.Ios.BuildNumber);
        Assert.NotNull(data.Android);
        Assert.Equal("build-1", data.Android!.EasBuildId);
        Assert.Equal("https://cos.example.com/a.apk", data.Android.DownloadUrl);
        Assert.Equal(1024, data.Android.ArtifactSize);
    }

    [Fact]
    public async Task Get_FallsBackToEasArtifactAndReturnsNullIosWhenNothingRegistered()
    {
        var (builds, ios) = CreateMocks(
            [],
            new MobileAppBuildDto { EasBuildId = "build-2", ArtifactUrl = "https://expo.dev/artifacts/eas/b.apk" }
        );

        var data = ReadData(await CreateController(builds, ios).Get());

        Assert.Null(data.Ios);
        Assert.Equal("https://expo.dev/artifacts/eas/b.apk", data.Android!.DownloadUrl);
    }

    [Fact]
    public async Task Get_ReturnsNullAndroidWhenNoDownloadableBuild()
    {
        var (builds, ios) = CreateMocks([], null);

        var data = ReadData(await CreateController(builds, ios).Get());

        Assert.Null(data.Android);
        Assert.Null(data.Ios);
    }

    [Fact]
    public async Task Get_ReturnsAndroidTabletBuildAndWpfPolicyTargetRelease()
    {
        var (builds, ios) = CreateMocks([], null);
        builds
            .Setup(x => x.GetLatestAsync(MobileAppKeys.PosIpad, "production"))
            .ReturnsAsync(ApiResponse<MobileAppBuildDto?>.OK(new MobileAppBuildDto
            {
                EasBuildId = "tablet-4",
                AppVersion = "0.2.0",
                AppBuildVersion = "4",
                ArtifactUrl = "https://expo.dev/artifacts/eas/tablet.apk",
                CosArtifactUrl = "https://cos.example.com/tablet.apk",
                ArtifactSize = 185657189,
            }));
        var wpf = CreateWpfMock(ApiResponse<WpfAppReleaseDto?>.OK(new WpfAppReleaseDto
        {
            Version = "1.0.116",
            DownloadUrl = "https://cos.example.com/wpf-releases/production/1.0.116/setup.exe",
            FileSize = 64_000_000,
            PublishedAt = new DateTime(2026, 11, 30, 10, 0, 0, DateTimeKind.Utc),
        }));

        var data = ReadData(await CreateController(builds, ios, wpf).Get());

        Assert.Null(data.Android);
        Assert.Equal("tablet-4", data.AndroidTablet!.EasBuildId);
        Assert.Equal("https://cos.example.com/tablet.apk", data.AndroidTablet.DownloadUrl);
        Assert.Equal(185657189, data.AndroidTablet.ArtifactSize);
        Assert.Equal("1.0.116", data.Wpf!.Version);
        Assert.Equal("https://cos.example.com/wpf-releases/production/1.0.116/setup.exe", data.Wpf.DownloadUrl);
        Assert.Equal(64_000_000, data.Wpf.FileSize);
    }

    [Fact]
    public async Task Get_KeepsEmployeeAppLinksWhenRegisterLookupsFail()
    {
        var (builds, ios) = CreateMocks(
            [],
            new MobileAppBuildDto { EasBuildId = "build-3", ArtifactUrl = "https://expo.dev/artifacts/eas/c.apk" }
        );
        builds
            .Setup(x => x.GetLatestAsync(MobileAppKeys.PosIpad, "production"))
            .ReturnsAsync(ApiResponse<MobileAppBuildDto?>.Error("db down", "DB_ERROR"));
        var wpf = CreateWpfMock(ApiResponse<WpfAppReleaseDto?>.Error("db down", "DB_ERROR"));

        var data = ReadData(await CreateController(builds, ios, wpf).Get());

        // 收银端入口查询失败只降级为「暂无」，员工 App 的链接照常返回。
        Assert.Equal("build-3", data.Android!.EasBuildId);
        Assert.Null(data.AndroidTablet);
        Assert.Null(data.Wpf);
    }
}

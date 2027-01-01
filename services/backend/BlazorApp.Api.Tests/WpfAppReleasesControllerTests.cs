using BlazorApp.Api.Controllers;
using BlazorApp.Api.Interfaces;
using BlazorApp.Shared.DTOs;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.FileProviders;
using Microsoft.Extensions.Hosting;
using Xunit;

namespace BlazorApp.Api.Tests;

public sealed class WpfAppReleasesControllerTests
{
    private const string AppUpdateKeyHeaderName = "X-HBPOS-App-Update-Key";

    [Fact]
    public async Task Check_returns_unauthorized_when_configured_key_is_missing()
    {
        var service = new CapturingWpfAppReleaseService();
        var controller = CreateController(service, "terminal-secret");

        var result = await controller.Check("production", "1.0.0");

        var unauthorized = Assert.IsType<UnauthorizedObjectResult>(result);
        var payload = Assert.IsType<ApiResponse<WpfUpdateCheckResponse>>(unauthorized.Value);
        Assert.False(payload.Success);
        Assert.Equal("APP_UPDATE_CHECK_UNAUTHORIZED", payload.Code);
        Assert.False(service.CheckCalled);
    }

    [Fact]
    public async Task Check_allows_request_with_matching_configured_key()
    {
        var service = new CapturingWpfAppReleaseService();
        var controller = CreateController(service, "terminal-secret");
        controller.HttpContext.Request.Headers[AppUpdateKeyHeaderName] = " terminal-secret ";

        var result = await controller.Check("preview", "1.0.0");

        var ok = Assert.IsType<OkObjectResult>(result);
        var payload = Assert.IsType<ApiResponse<WpfUpdateCheckResponse>>(ok.Value);
        Assert.True(payload.Success);
        Assert.True(service.CheckCalled);
        Assert.Equal("preview", service.Channel);
        Assert.Equal("1.0.0", service.CurrentVersion);
    }

    [Fact]
    public async Task Check_uses_first_non_blank_key_and_returns_unauthorized_when_header_missing()
    {
        var service = new CapturingWpfAppReleaseService();
        var controller = CreateController(
            service,
            wpfAppUpdateCheckApiKey: " ",
            appUpdateCheckApiKey: "fallback-secret"
        );

        var result = await controller.Check("production", "1.0.0");

        var unauthorized = Assert.IsType<UnauthorizedObjectResult>(result);
        var payload = Assert.IsType<ApiResponse<WpfUpdateCheckResponse>>(unauthorized.Value);
        Assert.False(payload.Success);
        Assert.Equal("APP_UPDATE_CHECK_UNAUTHORIZED", payload.Code);
        Assert.False(service.CheckCalled);
    }

    [Fact]
    public async Task Check_uses_first_non_blank_key_and_allows_matching_fallback_header()
    {
        var service = new CapturingWpfAppReleaseService();
        var controller = CreateController(
            service,
            wpfAppUpdateCheckApiKey: " ",
            appUpdateCheckApiKey: "fallback-secret"
        );
        controller.HttpContext.Request.Headers[AppUpdateKeyHeaderName] = " fallback-secret ";

        var result = await controller.Check("preview", "1.0.0");

        var ok = Assert.IsType<OkObjectResult>(result);
        var payload = Assert.IsType<ApiResponse<WpfUpdateCheckResponse>>(ok.Value);
        Assert.True(payload.Success);
        Assert.True(service.CheckCalled);
        Assert.Equal("preview", service.Channel);
        Assert.Equal("1.0.0", service.CurrentVersion);
    }

    [Fact]
    public async Task Check_returns_unauthorized_when_no_key_is_configured_outside_development()
    {
        var service = new CapturingWpfAppReleaseService();
        var controller = CreateController(service);

        var result = await controller.Check("production", "1.0.0");

        var unauthorized = Assert.IsType<UnauthorizedObjectResult>(result);
        var payload = Assert.IsType<ApiResponse<WpfUpdateCheckResponse>>(unauthorized.Value);
        Assert.False(payload.Success);
        Assert.Equal("APP_UPDATE_CHECK_UNAUTHORIZED", payload.Code);
        Assert.False(service.CheckCalled);
    }

    [Fact]
    public async Task Check_allows_request_without_key_in_development()
    {
        var service = new CapturingWpfAppReleaseService();
        var controller = CreateController(service, environmentName: Environments.Development);

        var result = await controller.Check("preview", "1.0.0");

        var ok = Assert.IsType<OkObjectResult>(result);
        var payload = Assert.IsType<ApiResponse<WpfUpdateCheckResponse>>(ok.Value);
        Assert.True(payload.Success);
        Assert.True(service.CheckCalled);
        Assert.Equal("preview", service.Channel);
        Assert.Equal("1.0.0", service.CurrentVersion);
    }

    [Fact]
    public async Task Check_共享密钥通过后将设备头交给严格定向检查服务()
    {
        var service = new CapturingWpfAppReleaseService();
        var targetingService = new CapturingTargetingService();
        var controller = CreateController(service, "terminal-secret", targetingService: targetingService);
        controller.HttpContext.Request.Headers[AppUpdateKeyHeaderName] = "terminal-secret";
        controller.HttpContext.Request.Headers["X-Device-Id"] = "hardware-1";
        controller.HttpContext.Request.Headers["X-Auth-Code"] = "auth-1";

        var result = await controller.Check("production", "1.0.0");

        Assert.IsType<OkObjectResult>(result);
        Assert.True(targetingService.CheckCalled);
        Assert.Equal("hardware-1", targetingService.DeviceId);
        Assert.Equal("auth-1", targetingService.AuthCode);
        Assert.False(service.CheckCalled);
    }

    [Fact]
    public async Task SetPolicy_路由渠道覆盖请求体且仅接受生产或预览渠道()
    {
        var service = new CapturingWpfAppReleaseService();
        var targetingService = new CapturingTargetingService();
        var controller = CreateController(service, targetingService: targetingService);
        var request = new WpfUpdatePolicyRequest
        {
            Channel = "preview",
            TargetVersion = "1.2.0",
            MinimumSupportedVersion = "1.0.0",
        };

        var saved = await controller.SetPolicy("production", request);
        var rejected = await controller.SetPolicy("staging", request);

        Assert.IsType<OkObjectResult>(saved);
        Assert.True(targetingService.SetPolicyCalled);
        Assert.Equal("production", targetingService.PolicyChannel);
        var badRequest = Assert.IsType<BadRequestObjectResult>(rejected);
        var payload = Assert.IsType<ApiResponse<WpfUpdatePolicyDto>>(badRequest.Value);
        Assert.False(payload.Success);
        Assert.Equal("WPF_POLICY_CHANNEL_INVALID", payload.Code);
    }

    [Fact]
    public async Task 推送规则接口_渠道只认路由里的生产或预览_查看和修改分别要对应权限()
    {
        var targetingService = new CapturingTargetingService();
        var controller = CreateController(new CapturingWpfAppReleaseService(), targetingService: targetingService);
        var request = new WpfUpdateRuleRequest { Name = "试点" };
        var ruleId = Guid.NewGuid();

        Assert.IsType<OkObjectResult>(await controller.GetRules(" Production "));
        Assert.IsType<OkObjectResult>(await controller.CreateRule("preview", request));
        Assert.IsType<OkObjectResult>(await controller.UpdateRule("production", ruleId, request));
        Assert.IsType<OkObjectResult>(await controller.DeleteRule("production", ruleId, downgradeConfirmed: true));
        Assert.IsType<OkObjectResult>(
            await controller.PreviewRuleImpact("production", new WpfUpdateRuleImpactRequest()));
        Assert.Equal(
            new[]
            {
                "list:production",
                "save:preview:create",
                "save:production:update",
                "delete:production:True",
                "preview:production",
            },
            targetingService.RuleCalls.ToArray());

        targetingService.RuleCalls.Clear();
        var rejected = new[]
        {
            await controller.GetRules("staging"),
            await controller.CreateRule("staging", request),
            await controller.UpdateRule("staging", ruleId, request),
            await controller.DeleteRule("staging", ruleId),
            await controller.PreviewRuleImpact("staging", new WpfUpdateRuleImpactRequest()),
        };
        Assert.All(rejected, result => Assert.IsType<BadRequestObjectResult>(result));
        Assert.Empty(targetingService.RuleCalls);

        // 只读列表用查看权限，其余（含会带出各机器版本的预览）都要管理权限。
        static string? PolicyOf(string method) => typeof(WpfAppReleasesController)
            .GetMethod(method)!
            .GetCustomAttributes(typeof(Microsoft.AspNetCore.Authorization.AuthorizeAttribute), false)
            .Cast<Microsoft.AspNetCore.Authorization.AuthorizeAttribute>()
            .Single()
            .Policy;
        Assert.Equal(BlazorApp.Shared.Constants.Permissions.System.ViewAppDownloads, PolicyOf(nameof(WpfAppReleasesController.GetRules)));
        foreach (var method in new[]
        {
            nameof(WpfAppReleasesController.CreateRule),
            nameof(WpfAppReleasesController.UpdateRule),
            nameof(WpfAppReleasesController.DeleteRule),
            nameof(WpfAppReleasesController.PreviewRuleImpact),
        })
        {
            Assert.Equal(BlazorApp.Shared.Constants.Permissions.System.ManageAppDownloads, PolicyOf(method));
        }
    }

    [Theory]
    [InlineData("https://cos.example.com/wpf-releases/production/1.0.116/setup.exe")]
    [InlineData("  https://cos.example.com/wpf-releases/production/1.0.116/setup.exe  ")]
    public async Task LatestDownload_redirects_to_production_policy_target_installer(string downloadUrl)
    {
        var service = new CapturingWpfAppReleaseService
        {
            PolicyTargetResult = ApiResponse<WpfAppReleaseDto?>.OK(new WpfAppReleaseDto
            {
                Version = "1.0.116",
                DownloadUrl = downloadUrl,
            }),
        };
        var controller = CreateController(service, "terminal-secret");

        var result = await controller.LatestDownload();

        // 匿名入口不需要更新检查密钥，且只查 production 渠道。
        var redirect = Assert.IsType<RedirectResult>(result);
        Assert.Equal("https://cos.example.com/wpf-releases/production/1.0.116/setup.exe", redirect.Url);
        Assert.Equal("production", service.PolicyTargetChannel);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("javascript:alert(1)")]
    [InlineData("/relative/setup.exe")]
    public async Task LatestDownload_returns_not_found_without_absolute_http_installer(string? downloadUrl)
    {
        var service = new CapturingWpfAppReleaseService
        {
            PolicyTargetResult = ApiResponse<WpfAppReleaseDto?>.OK(downloadUrl == null
                ? null
                : new WpfAppReleaseDto { Version = "1.0.116", DownloadUrl = downloadUrl }),
        };
        var controller = CreateController(service);

        var result = await controller.LatestDownload();

        var notFound = Assert.IsType<NotFoundObjectResult>(result);
        var payload = Assert.IsType<ApiResponse<object>>(notFound.Value);
        Assert.Equal("WPF_INSTALLER_NOT_FOUND", payload.Code);
    }

    [Fact]
    public async Task LatestDownload_returns_bad_request_when_lookup_fails()
    {
        var service = new CapturingWpfAppReleaseService
        {
            PolicyTargetResult = ApiResponse<WpfAppReleaseDto?>.Error("db down", "DB_ERROR"),
        };
        var controller = CreateController(service);

        var result = await controller.LatestDownload();

        var badRequest = Assert.IsType<BadRequestObjectResult>(result);
        var payload = Assert.IsType<ApiResponse<object>>(badRequest.Value);
        Assert.Equal("DB_ERROR", payload.Code);
    }

    private static WpfAppReleasesController CreateController(
        IWpfAppReleaseService service,
        string? wpfAppUpdateCheckApiKey = null,
        string? appUpdateCheckApiKey = null,
        string? environmentName = "Production",
        IWpfAppReleaseTargetingService? targetingService = null)
    {
        var configuration = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["WpfAppUpdate:CheckApiKey"] = wpfAppUpdateCheckApiKey,
                ["AppUpdate:CheckApiKey"] = appUpdateCheckApiKey,
            })
            .Build();
        return new WpfAppReleasesController(
            service,
            configuration,
            new TestHostEnvironment { EnvironmentName = environmentName ?? Environments.Production },
            targetingService ?? new DelegatingTargetingService(service)
        )
        {
            ControllerContext = new ControllerContext
            {
                HttpContext = new DefaultHttpContext()
            }
        };
    }

    private sealed class TestHostEnvironment : IHostEnvironment
    {
        public string EnvironmentName { get; set; } = Environments.Production;

        public string ApplicationName { get; set; } = "BlazorApp.Api.Tests";

        public string ContentRootPath { get; set; } = AppContext.BaseDirectory;

        public IFileProvider ContentRootFileProvider { get; set; } = new NullFileProvider();
    }

    private sealed class CapturingWpfAppReleaseService : IWpfAppReleaseService
    {
        public bool CheckCalled { get; private set; }

        public string? Channel { get; private set; }

        public string? CurrentVersion { get; private set; }

        public Task<ApiResponse<WpfUpdateCheckResponse>> CheckUpdateAsync(
            string? channel,
            string? currentVersion)
        {
            CheckCalled = true;
            Channel = channel;
            CurrentVersion = currentVersion;
            return Task.FromResult(ApiResponse<WpfUpdateCheckResponse>.OK(new WpfUpdateCheckResponse
            {
                CurrentVersion = currentVersion ?? string.Empty
            }));
        }

        public Task<ApiResponse<PagedResult<WpfAppReleaseDto>>> GetReleasesAsync(
            WpfAppReleaseQuery query) =>
            throw new NotImplementedException();

        public Task<ApiResponse<WpfAppReleaseDto>> CreateReleaseAsync(
            WpfAppReleaseCreateRequest request,
            string currentUser) =>
            throw new NotImplementedException();

        public Task<ApiResponse<WpfAppReleaseDto>> UpdateReleaseAsync(
            Guid id,
            WpfAppReleaseUpdateRequest request,
            string currentUser) =>
            throw new NotImplementedException();

        public Task<ApiResponse<WpfUpdatePolicyDto>> SetPolicyAsync(
            WpfUpdatePolicyRequest request,
            string currentUser) =>
            throw new NotImplementedException();

        public Task<ApiResponse<WpfAppReleaseUploadInitResponse>> CreateUploadInitAsync(
            WpfAppReleaseUploadInitRequest request,
            CancellationToken cancellationToken = default) =>
            throw new NotImplementedException();

        public ApiResponse<WpfAppReleaseDto?> PolicyTargetResult { get; init; } =
            ApiResponse<WpfAppReleaseDto?>.OK(null);

        public string? PolicyTargetChannel { get; private set; }

        public Task<ApiResponse<WpfAppReleaseDto?>> GetPolicyTargetReleaseAsync(string? channel)
        {
            PolicyTargetChannel = channel;
            return Task.FromResult(PolicyTargetResult);
        }
    }

    private sealed class CapturingTargetingService : IWpfAppReleaseTargetingService
    {
        public bool CheckCalled { get; private set; }
        public bool SetPolicyCalled { get; private set; }
        public string? DeviceId { get; private set; }
        public string? AuthCode { get; private set; }
        public string? PolicyChannel { get; private set; }

        public Task<ApiResponse<WpfUpdatePolicyDto>> SetPolicyAsync(
            WpfUpdatePolicyRequest request,
            string currentUser)
        {
            SetPolicyCalled = true;
            PolicyChannel = request.Channel;
            return Task.FromResult(ApiResponse<WpfUpdatePolicyDto>.OK(new WpfUpdatePolicyDto
            {
                Channel = request.Channel ?? string.Empty,
            }));
        }

        public Task<ApiResponse<WpfUpdateCheckResponse>> CheckUpdateAsync(
            string? channel,
            string? currentVersion,
            string? deviceId,
            string? authCode)
        {
            CheckCalled = true;
            DeviceId = deviceId;
            AuthCode = authCode;
            return Task.FromResult(ApiResponse<WpfUpdateCheckResponse>.OK(new WpfUpdateCheckResponse
            {
                CurrentVersion = currentVersion ?? string.Empty,
            }));
        }

        public Task<ApiResponse<WpfUpdateTargetStoreOptionsResponse>> GetStoreOptionsAsync() =>
            throw new NotImplementedException();

        public Task<ApiResponse<PagedResult<WpfUpdateTargetDeviceOptionDto>>> GetDeviceOptionsAsync(
            int page,
            int pageSize,
            string? keyword) =>
            throw new NotImplementedException();

        public List<string> RuleCalls { get; } = new();

        public Task<ApiResponse<WpfUpdateRuleListResponse>> GetRulesAsync(string? channel)
        {
            RuleCalls.Add($"list:{channel}");
            return Task.FromResult(ApiResponse<WpfUpdateRuleListResponse>.OK(new WpfUpdateRuleListResponse()));
        }

        public Task<ApiResponse<WpfUpdateRuleDto>> SaveRuleAsync(
            string? channel,
            Guid? ruleId,
            WpfUpdateRuleRequest request,
            string currentUser)
        {
            RuleCalls.Add($"save:{channel}:{(ruleId.HasValue ? "update" : "create")}");
            return Task.FromResult(ApiResponse<WpfUpdateRuleDto>.OK(new WpfUpdateRuleDto()));
        }

        public Task<ApiResponse<bool>> DeleteRuleAsync(
            string? channel,
            Guid ruleId,
            bool downgradeConfirmed,
            string currentUser)
        {
            RuleCalls.Add($"delete:{channel}:{downgradeConfirmed}");
            return Task.FromResult(ApiResponse<bool>.OK(true));
        }

        public Task<ApiResponse<WpfUpdateRuleImpactDto>> PreviewRuleImpactAsync(
            string? channel,
            WpfUpdateRuleImpactRequest request)
        {
            RuleCalls.Add($"preview:{channel}");
            return Task.FromResult(ApiResponse<WpfUpdateRuleImpactDto>.OK(new WpfUpdateRuleImpactDto()));
        }
    }

    private sealed class DelegatingTargetingService(IWpfAppReleaseService service)
        : IWpfAppReleaseTargetingService
    {
        public Task<ApiResponse<WpfUpdatePolicyDto>> SetPolicyAsync(
            WpfUpdatePolicyRequest request,
            string currentUser) =>
            service.SetPolicyAsync(request, currentUser);

        public Task<ApiResponse<WpfUpdateCheckResponse>> CheckUpdateAsync(
            string? channel,
            string? currentVersion,
            string? deviceId,
            string? authCode) =>
            service.CheckUpdateAsync(channel, currentVersion);

        public Task<ApiResponse<WpfUpdateTargetStoreOptionsResponse>> GetStoreOptionsAsync() =>
            throw new NotImplementedException();

        public Task<ApiResponse<PagedResult<WpfUpdateTargetDeviceOptionDto>>> GetDeviceOptionsAsync(
            int page,
            int pageSize,
            string? keyword) =>
            throw new NotImplementedException();

        public Task<ApiResponse<WpfUpdateRuleListResponse>> GetRulesAsync(string? channel) =>
            throw new NotImplementedException();

        public Task<ApiResponse<WpfUpdateRuleDto>> SaveRuleAsync(
            string? channel,
            Guid? ruleId,
            WpfUpdateRuleRequest request,
            string currentUser) =>
            throw new NotImplementedException();

        public Task<ApiResponse<bool>> DeleteRuleAsync(
            string? channel,
            Guid ruleId,
            bool downgradeConfirmed,
            string currentUser) =>
            throw new NotImplementedException();

        public Task<ApiResponse<WpfUpdateRuleImpactDto>> PreviewRuleImpactAsync(
            string? channel,
            WpfUpdateRuleImpactRequest request) =>
            throw new NotImplementedException();
    }
}

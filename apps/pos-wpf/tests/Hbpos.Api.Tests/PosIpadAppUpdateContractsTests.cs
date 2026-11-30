using Hbpos.Api.Controllers;
using Hbpos.Api.Services;
using Hbpos.Contracts.AppUpdates;
using Hbpos.Contracts.Common;
using Hbpos.Contracts.Devices;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Options;
using System.Security.Claims;
using System.Text.Json;

namespace Hbpos.Api.Tests;

public sealed class PosIpadAppUpdateContractsTests
{
    [Fact]
    public void Response_keeps_the_unlisted_app_update_fields_separate_from_wpf_release_contract()
    {
        var response = new PosIpadAppUpdateResponse(
            Enabled: true,
            MinimumSupportedVersion: "1.0.0",
            LatestVersion: "1.0.1",
            ForceUpdate: false,
            AppStoreUrl: "https://apps.apple.com/unlisted/example",
            ReleaseMessage: "Preview rollout");

        Assert.True(response.Enabled);
        Assert.Equal("1.0.1", response.LatestVersion);
        Assert.False(response.ForceUpdate);
    }

    [Fact]
    public void Response_json_keeps_the_exact_six_field_contract()
    {
        var response = new PosIpadAppUpdateResponse(
            Enabled: true,
            MinimumSupportedVersion: "1.5.0.42",
            LatestVersion: "1.5.0.88",
            ForceUpdate: true,
            AppStoreUrl: "https://apps.apple.com/au/app/example/id123",
            ReleaseMessage: "同版本构建升级");

        using var document = JsonDocument.Parse(
            JsonSerializer.Serialize(
                response,
                new JsonSerializerOptions(JsonSerializerDefaults.Web)));
        var fields = document.RootElement
            .EnumerateObject()
            .Select(property => property.Name)
            .Order(StringComparer.Ordinal)
            .ToArray();

        Assert.Equal(
            new[]
            {
                "appStoreUrl",
                "enabled",
                "forceUpdate",
                "latestVersion",
                "minimumSupportedVersion",
                "releaseMessage"
            },
            fields);
    }

    [Fact]
    public void Controller_uses_the_separate_authenticated_ipad_update_route()
    {
        var route = typeof(PosIpadAppUpdateController)
            .GetCustomAttributes(typeof(RouteAttribute), inherit: false)
            .Cast<RouteAttribute>()
            .Single();
        var authorize = typeof(PosIpadAppUpdateController)
            .GetCustomAttributes(typeof(AuthorizeAttribute), inherit: false)
            .Cast<AuthorizeAttribute>()
            .Single();

        Assert.Equal("api/v1/app-updates/pos-ipad", route.Template);
        Assert.Equal("HbposDevice", authorize.AuthenticationSchemes);
    }

    [Fact]
    public async Task Missing_transaction_permission_claim_defaults_to_allowed()
    {
        var controller = CreateAuthenticatedController(DeviceSystems.IpadOs);

        var response = GetResponse(await controller.Check(
            "1.0.0",
            "1",
            "1.0.0",
            CancellationToken.None));

        Assert.True(response.Enabled);
    }

    [Fact]
    public async Task Disabled_transaction_permission_is_returned_in_the_existing_enabled_field()
    {
        var controller = CreateAuthenticatedController(
            DeviceSystems.IpadOs,
            allowTransactions: false);

        var response = GetResponse(await controller.Check(
            "1.0.0",
            "1",
            "1.0.0",
            CancellationToken.None));

        Assert.False(response.Enabled);
    }

    [Fact]
    public async Task Central_native_decision_preserves_disabled_transaction_permission()
    {
        var controller = AuthenticateController(
            new PosIpadAppUpdateController(
                Options.Create(new PosIpadOptions()),
                Options.Create(new AppUpdateOptions { CentralPolicyEnabled = true }),
                new StubUpdateDecisionGateway()),
            DeviceSystems.IpadOs,
            allowTransactions: false);

        var response = GetResponse(await controller.Check(
            "1.0.0",
            "1",
            "1.0.0",
            CancellationToken.None));

        Assert.False(response.Enabled);
    }

    [Fact]
    public void Missing_configuration_uses_safe_first_testflight_defaults()
    {
        var controller = CreateController(new PosIpadOptions());

        var response = GetResponse(controller.Check("0.2.0", "2", "0.2.0"));

        Assert.Equal("0.0.0", response.MinimumSupportedVersion);
        Assert.Equal("0.2.0", response.LatestVersion);
        Assert.False(response.ForceUpdate);
    }

    [Fact]
    public void Controller_forces_update_when_marketing_version_and_build_are_below_minimum()
    {
        var controller = CreateController(new PosIpadOptions
        {
            MinimumSupportedVersion = "1.5.0.42",
            LatestVersion = "1.6.0"
        });

        var response = GetResponse(controller.Check("1.5.0", "41", "1.5.0"));

        Assert.True(response.ForceUpdate);
    }

    [Fact]
    public void Controller_uses_runtime_version_when_marketing_version_is_missing()
    {
        var controller = CreateController(new PosIpadOptions
        {
            MinimumSupportedVersion = "1.5.0",
            LatestVersion = "1.6.0"
        });

        var response = GetResponse(controller.Check(null, null, "1.4.9"));

        Assert.True(response.ForceUpdate);
    }

    [Fact]
    public void Configured_force_update_stops_for_clients_already_at_latest_version()
    {
        var controller = CreateController(new PosIpadOptions
        {
            MinimumSupportedVersion = "1.5.0",
            LatestVersion = "1.6.0",
            ForceUpdate = true
        });

        var response = GetResponse(controller.Check("1.6.0", "77", "1.6.0"));

        Assert.False(response.ForceUpdate);
    }

    [Fact]
    public void Missing_or_invalid_client_version_fails_closed_when_minimum_is_configured()
    {
        var controller = CreateController(new PosIpadOptions
        {
            MinimumSupportedVersion = "1.5.0"
        });

        var response = GetResponse(controller.Check("invalid", "invalid", "invalid"));

        Assert.True(response.ForceUpdate);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task AndroidTablet_native_check_returns_neutral_result_without_querying_ipad_policy(
        bool allowTransactions)
    {
        var gateway = new CountingNativeGateway();
        var controller = AuthenticateController(
            new PosIpadAppUpdateController(
                Options.Create(new PosIpadOptions
                {
                    MinimumSupportedVersion = "9.9.9",
                    LatestVersion = "9.9.9",
                    AppStoreUrl = "https://apps.apple.com/app/id1",
                    ReleaseMessage = "iPad only"
                }),
                Options.Create(new AppUpdateOptions { CentralPolicyEnabled = true }),
                gateway),
            DeviceSystems.AndroidTablet,
            allowTransactions);

        var response = GetResponse(await controller.Check(
            "0.0.1",
            "1",
            "0.0.1",
            CancellationToken.None));

        // 安卓平板不能套用 iPad App Store 策略：不查中央网关，也不带出 iPad 配置的版本 / 商店地址。
        Assert.Equal(0, gateway.NativeCalls);
        Assert.Equal(allowTransactions, response.Enabled);
        Assert.Null(response.MinimumSupportedVersion);
        Assert.Null(response.LatestVersion);
        Assert.False(response.ForceUpdate);
        Assert.Null(response.AppStoreUrl);
        Assert.Null(response.ReleaseMessage);
    }

    [Theory]
    [InlineData(DeviceSystems.AndroidTablet)]
    [InlineData("androidtablet")]
    public async Task AndroidTablet_is_forbidden_from_ipad_ota_endpoint(string deviceSystem)
    {
        var gateway = new CapturingOtaGateway();
        var controller = AuthenticateController(
            new PosIpadAppUpdateController(
                Options.Create(new PosIpadOptions()),
                Options.Create(new AppUpdateOptions()),
                gateway),
            deviceSystem);

        var otaResult = await controller.CheckOta(
            "1.0.0",
            null,
            null,
            CancellationToken.None);

        // 回归：安卓平板有了自己的 android-ota 路由后，iPad 的 ota 路由仍然拒绝它，也不会顺带查安卓决策。
        Assert.IsType<ForbidResult>(otaResult.Result);
        Assert.Null(gateway.LastOtaRequest);
        Assert.Null(gateway.LastAndroidOtaRequest);
    }

    [Fact]
    public async Task Noncanonical_android_tablet_claim_is_forbidden_from_native_check()
    {
        var controller = CreateAuthenticatedController("androidtablet");

        var nativeResult = await controller.Check(
            "1.0.0",
            "1",
            "1.0.0",
            CancellationToken.None);

        Assert.IsType<ForbidResult>(nativeResult.Result);
    }

    [Theory]
    [InlineData(DeviceSystems.Ios)]
    [InlineData(DeviceSystems.Android)]
    [InlineData(DeviceSystems.Windows)]
    [InlineData("ipados")]
    [InlineData(null)]
    public async Task Non_iPadOS_device_scope_is_forbidden_from_both_update_endpoints(
        string? deviceSystem)
    {
        var controller = CreateAuthenticatedController(deviceSystem);

        var nativeResult = await controller.Check(
            "1.0.0",
            "1",
            "1.0.0",
            CancellationToken.None);
        var otaResult = await controller.CheckOta(
            "1.0.0",
            null,
            null,
            CancellationToken.None);

        Assert.IsType<ForbidResult>(nativeResult.Result);
        Assert.IsType<ForbidResult>(otaResult.Result);
    }

    [Fact]
    public async Task Ota_check_forwards_device_identity_claims_to_central_decision()
    {
        var gateway = new CapturingOtaGateway();
        var controller = new PosIpadAppUpdateController(
            Options.Create(new PosIpadOptions()),
            Options.Create(new AppUpdateOptions()),
            gateway);
        var claims = new List<Claim>
        {
            new(DeviceAuthConstants.StoreCodeClaim, " STORE-1 "),
            new(DeviceAuthConstants.DeviceSystemClaim, DeviceSystems.IpadOs),
            new(DeviceAuthConstants.DeviceCodeClaim, "IPAD-0001"),
            new(DeviceAuthConstants.HardwareIdClaim, "hw-abc")
        };
        controller.ControllerContext = new ControllerContext
        {
            HttpContext = new DefaultHttpContext
            {
                User = new ClaimsPrincipal(new ClaimsIdentity(claims, DeviceAuthConstants.Scheme))
            }
        };

        await controller.CheckOta("1.0.0", "update-1", "group-1", CancellationToken.None);

        // 中心按「设备 → 分店 → 基线」决策，必须拿到认证 claim 里的设备身份（客户端自报的值不可信）。
        var request = Assert.IsType<PosIpadOtaUpdateDecisionRequest>(gateway.LastOtaRequest);
        Assert.Equal("STORE-1", request.StoreCode);
        Assert.Equal("IPAD-0001", request.DeviceCode);
        Assert.Equal("hw-abc", request.HardwareId);
        Assert.Equal("update-1", request.CurrentUpdateId);
    }

    [Fact]
    public void Ipad_ota_response_json_keeps_the_exact_seven_field_ios_contract()
    {
        // 回归锁：加安卓 OTA 不能改动 iPad OTA 合同的任何字段。
        var fields = SerializeFieldNames(new PosIpadOtaUpdateResponse(
            State: "optional",
            PolicyVersion: "4",
            Channel: "pos-ipad-release-1",
            RuntimeVersion: "1.0.15",
            IosUpdateId: "8fb126b2-0b64-4833-8dd8-5237d313d51c",
            UpdateGroupId: "28a93806-6fd0-4ad5-931d-97c63648d50a",
            ReleaseMessage: null));

        Assert.Equal(
            new[]
            {
                "channel",
                "iosUpdateId",
                "policyVersion",
                "releaseMessage",
                "runtimeVersion",
                "state",
                "updateGroupId"
            },
            fields);
    }

    [Fact]
    public void Android_ota_response_json_keeps_the_exact_seven_field_android_contract()
    {
        var fields = SerializeFieldNames(new PosIpadAndroidOtaUpdateResponse(
            State: "optional",
            PolicyVersion: "4",
            Channel: "pos-ipad-release-android-1",
            RuntimeVersion: "1.0.14",
            AndroidUpdateId: "8fb126b2-0b64-4833-8dd8-5237d313d51c",
            UpdateGroupId: "28a93806-6fd0-4ad5-931d-97c63648d50a",
            ReleaseMessage: null));

        // 与 iPad 合同字段互斥：只有 androidUpdateId，绝不带 iosUpdateId。
        Assert.Equal(
            new[]
            {
                "androidUpdateId",
                "channel",
                "policyVersion",
                "releaseMessage",
                "runtimeVersion",
                "state",
                "updateGroupId"
            },
            fields);
    }

    [Fact]
    public void Android_ota_uses_a_separate_route_and_ipad_ota_route_is_unchanged()
    {
        var otaRoute = typeof(PosIpadAppUpdateController)
            .GetMethod(nameof(PosIpadAppUpdateController.CheckOta))!
            .GetCustomAttributes(typeof(HttpGetAttribute), inherit: false)
            .Cast<HttpGetAttribute>()
            .Single();
        var androidRoute = typeof(PosIpadAppUpdateController)
            .GetMethod(nameof(PosIpadAppUpdateController.CheckAndroidOta))!
            .GetCustomAttributes(typeof(HttpGetAttribute), inherit: false)
            .Cast<HttpGetAttribute>()
            .Single();

        Assert.Equal("ota", otaRoute.Template);
        Assert.Equal("android-ota", androidRoute.Template);
    }

    [Fact]
    public async Task AndroidTablet_android_ota_forwards_claims_and_query_verbatim_to_gateway()
    {
        var decision = new PosIpadAndroidOtaUpdateResponse(
            State: "required",
            PolicyVersion: "9",
            Channel: "pos-ipad-release-android-20261130-1",
            RuntimeVersion: "1.0.14",
            AndroidUpdateId: "8fb126b2-0b64-4833-8dd8-5237d313d51c",
            UpdateGroupId: "28a93806-6fd0-4ad5-931d-97c63648d50a",
            ReleaseMessage: "安卓平板灰度");
        var gateway = new CapturingOtaGateway { AndroidOtaDecision = decision };
        var controller = new PosIpadAppUpdateController(
            Options.Create(new PosIpadOptions()),
            Options.Create(new AppUpdateOptions()),
            gateway);
        var claims = new List<Claim>
        {
            new(DeviceAuthConstants.StoreCodeClaim, " 1042 "),
            new(DeviceAuthConstants.DeviceSystemClaim, DeviceSystems.AndroidTablet),
            new(DeviceAuthConstants.DeviceCodeClaim, " TAB-0007 "),
            new(DeviceAuthConstants.HardwareIdClaim, "hw-android-1")
        };
        controller.ControllerContext = new ControllerContext
        {
            HttpContext = new DefaultHttpContext
            {
                User = new ClaimsPrincipal(new ClaimsIdentity(claims, DeviceAuthConstants.Scheme))
            }
        };

        var result = await controller.CheckAndroidOta(
            "1.0.14",
            "update-1",
            "group-1",
            CancellationToken.None);

        // 分店 / 设备身份来自认证 claim，三个查询参数原样转给中心；且绝不走 iPad 的 ota 决策。
        var request = Assert.IsType<PosIpadOtaUpdateDecisionRequest>(gateway.LastAndroidOtaRequest);
        Assert.Equal("1042", request.StoreCode);
        Assert.Equal("TAB-0007", request.DeviceCode);
        Assert.Equal("hw-android-1", request.HardwareId);
        Assert.Equal("1.0.14", request.RuntimeVersion);
        Assert.Equal("update-1", request.CurrentUpdateId);
        Assert.Equal("group-1", request.CurrentUpdateGroupId);
        Assert.Null(gateway.LastOtaRequest);

        var ok = Assert.IsType<OkObjectResult>(result.Result);
        var envelope = Assert.IsType<ApiResult<PosIpadAndroidOtaUpdateResponse>>(ok.Value);
        Assert.True(envelope.Success);
        Assert.Same(decision, envelope.Data);
    }

    [Theory]
    [InlineData(DeviceSystems.IpadOs)]
    [InlineData(DeviceSystems.Ios)]
    [InlineData(DeviceSystems.Android)]
    [InlineData(DeviceSystems.Windows)]
    [InlineData("androidtablet")]
    [InlineData(null)]
    public async Task Non_AndroidTablet_device_scope_is_forbidden_from_android_ota_endpoint(
        string? deviceSystem)
    {
        var gateway = new CapturingOtaGateway();
        var controller = AuthenticateController(
            new PosIpadAppUpdateController(
                Options.Create(new PosIpadOptions()),
                Options.Create(new AppUpdateOptions()),
                gateway),
            deviceSystem);

        var result = await controller.CheckAndroidOta(
            "1.0.14",
            null,
            null,
            CancellationToken.None);

        Assert.IsType<ForbidResult>(result.Result);
        Assert.Null(gateway.LastAndroidOtaRequest);
        Assert.Null(gateway.LastOtaRequest);
    }

    [Fact]
    public async Task Android_ota_without_store_scope_returns_401_before_device_check()
    {
        var gateway = new CapturingOtaGateway();
        var controller = new PosIpadAppUpdateController(
            Options.Create(new PosIpadOptions()),
            Options.Create(new AppUpdateOptions()),
            gateway);
        controller.ControllerContext = new ControllerContext
        {
            HttpContext = new DefaultHttpContext
            {
                User = new ClaimsPrincipal(new ClaimsIdentity(
                    [
                        new Claim(DeviceAuthConstants.StoreCodeClaim, "   "),
                        new Claim(
                            DeviceAuthConstants.DeviceSystemClaim,
                            DeviceSystems.AndroidTablet)
                    ],
                    DeviceAuthConstants.Scheme))
            }
        };

        var result = await controller.CheckAndroidOta(
            "1.0.14",
            null,
            null,
            CancellationToken.None);

        var unauthorized = Assert.IsType<UnauthorizedObjectResult>(result.Result);
        var envelope = Assert.IsType<ApiResult<PosIpadAndroidOtaUpdateResponse>>(
            unauthorized.Value);
        Assert.False(envelope.Success);
        Assert.Equal("DEVICE_STORE_SCOPE_REQUIRED", envelope.ErrorCode);
        Assert.Null(gateway.LastAndroidOtaRequest);
    }

    [Fact]
    public async Task Android_ota_returns_503_when_central_decision_is_unavailable()
    {
        var gateway = new CapturingOtaGateway();
        var controller = AuthenticateController(
            new PosIpadAppUpdateController(
                Options.Create(new PosIpadOptions()),
                Options.Create(new AppUpdateOptions()),
                gateway),
            DeviceSystems.AndroidTablet);

        var result = await controller.CheckAndroidOta(
            "1.0.14",
            null,
            null,
            CancellationToken.None);

        // 网关返回 null（中心不可用 / 响应不合规）时不能伪造 none，必须 503。
        Assert.NotNull(gateway.LastAndroidOtaRequest);
        AssertAndroidOtaUnavailable(result);
    }

    [Fact]
    public async Task Android_ota_returns_503_when_controller_has_no_central_gateway()
    {
        var controller = CreateAuthenticatedController(DeviceSystems.AndroidTablet);

        var result = await controller.CheckAndroidOta(
            "1.0.14",
            null,
            null,
            CancellationToken.None);

        AssertAndroidOtaUnavailable(result);
    }

    private static void AssertAndroidOtaUnavailable(
        ActionResult<ApiResult<PosIpadAndroidOtaUpdateResponse>> result)
    {
        var unavailable = Assert.IsType<ObjectResult>(result.Result);
        Assert.Equal(StatusCodes.Status503ServiceUnavailable, unavailable.StatusCode);
        var envelope = Assert.IsType<ApiResult<PosIpadAndroidOtaUpdateResponse>>(
            unavailable.Value);
        Assert.False(envelope.Success);
        Assert.Equal("ANDROID_TABLET_OTA_DECISION_UNAVAILABLE", envelope.ErrorCode);
        Assert.Null(envelope.Data);
    }

    private static string[] SerializeFieldNames<T>(T value)
    {
        using var document = JsonDocument.Parse(
            JsonSerializer.Serialize(
                value,
                new JsonSerializerOptions(JsonSerializerDefaults.Web)));
        return document.RootElement
            .EnumerateObject()
            .Select(property => property.Name)
            .Order(StringComparer.Ordinal)
            .ToArray();
    }

    private sealed class CapturingOtaGateway : IPosIpadUpdateDecisionGateway
    {
        public PosIpadOtaUpdateDecisionRequest? LastOtaRequest { get; private set; }

        public PosIpadOtaUpdateDecisionRequest? LastAndroidOtaRequest { get; private set; }

        public PosIpadAndroidOtaUpdateResponse? AndroidOtaDecision { get; init; }

        public Task<PosIpadNativeUpdateDecision?> GetNativeDecisionAsync(
            PosIpadNativeUpdateDecisionRequest request,
            CancellationToken cancellationToken) =>
            Task.FromResult<PosIpadNativeUpdateDecision?>(null);

        public Task<PosIpadOtaUpdateResponse?> GetOtaDecisionAsync(
            PosIpadOtaUpdateDecisionRequest request,
            CancellationToken cancellationToken)
        {
            LastOtaRequest = request;
            return Task.FromResult<PosIpadOtaUpdateResponse?>(null);
        }

        public Task<PosIpadAndroidOtaUpdateResponse?> GetAndroidOtaDecisionAsync(
            PosIpadOtaUpdateDecisionRequest request,
            CancellationToken cancellationToken)
        {
            LastAndroidOtaRequest = request;
            return Task.FromResult(AndroidOtaDecision);
        }
    }

    private sealed class CountingNativeGateway : IPosIpadUpdateDecisionGateway
    {
        public int NativeCalls { get; private set; }

        public Task<PosIpadNativeUpdateDecision?> GetNativeDecisionAsync(
            PosIpadNativeUpdateDecisionRequest request,
            CancellationToken cancellationToken)
        {
            NativeCalls++;
            return Task.FromResult<PosIpadNativeUpdateDecision?>(new(
                State: "required",
                PolicyVersion: "policy-1",
                MinimumSupportedVersion: "9.9.9",
                LatestVersion: "9.9.9",
                AppStoreUrl: "https://apps.apple.com/app/id1",
                ReleaseMessage: "iPad only"));
        }

        public Task<PosIpadOtaUpdateResponse?> GetOtaDecisionAsync(
            PosIpadOtaUpdateDecisionRequest request,
            CancellationToken cancellationToken) =>
            Task.FromResult<PosIpadOtaUpdateResponse?>(null);

        public Task<PosIpadAndroidOtaUpdateResponse?> GetAndroidOtaDecisionAsync(
            PosIpadOtaUpdateDecisionRequest request,
            CancellationToken cancellationToken) =>
            Task.FromResult<PosIpadAndroidOtaUpdateResponse?>(null);
    }

    private static PosIpadAppUpdateController CreateController(PosIpadOptions configuration)
        => new(Options.Create(configuration));

    private static PosIpadAppUpdateController CreateAuthenticatedController(
        string? deviceSystem,
        bool? allowTransactions = null)
        => AuthenticateController(
            CreateController(new PosIpadOptions()),
            deviceSystem,
            allowTransactions);

    private static PosIpadAppUpdateController AuthenticateController(
        PosIpadAppUpdateController controller,
        string? deviceSystem,
        bool? allowTransactions = null)
    {
        var claims = new List<Claim>
        {
            new(DeviceAuthConstants.StoreCodeClaim, "STORE-1")
        };
        if (deviceSystem is not null)
        {
            claims.Add(new Claim(DeviceAuthConstants.DeviceSystemClaim, deviceSystem));
        }
        if (allowTransactions.HasValue)
        {
            claims.Add(new Claim(
                DeviceAuthConstants.AllowTransactionsClaim,
                allowTransactions.Value.ToString()));
        }

        controller.ControllerContext = new ControllerContext
        {
            HttpContext = new DefaultHttpContext
            {
                User = new ClaimsPrincipal(new ClaimsIdentity(
                    claims,
                    DeviceAuthConstants.Scheme))
            }
        };
        return controller;
    }

    private sealed class StubUpdateDecisionGateway : IPosIpadUpdateDecisionGateway
    {
        public Task<PosIpadNativeUpdateDecision?> GetNativeDecisionAsync(
            PosIpadNativeUpdateDecisionRequest request,
            CancellationToken cancellationToken)
        {
            return Task.FromResult<PosIpadNativeUpdateDecision?>(new(
                State: "none",
                PolicyVersion: "policy-1",
                MinimumSupportedVersion: null,
                LatestVersion: null,
                AppStoreUrl: null,
                ReleaseMessage: null));
        }

        public Task<PosIpadOtaUpdateResponse?> GetOtaDecisionAsync(
            PosIpadOtaUpdateDecisionRequest request,
            CancellationToken cancellationToken)
        {
            return Task.FromResult<PosIpadOtaUpdateResponse?>(null);
        }

        public Task<PosIpadAndroidOtaUpdateResponse?> GetAndroidOtaDecisionAsync(
            PosIpadOtaUpdateDecisionRequest request,
            CancellationToken cancellationToken)
        {
            return Task.FromResult<PosIpadAndroidOtaUpdateResponse?>(null);
        }
    }

    private static PosIpadAppUpdateResponse GetResponse(
        ActionResult<ApiResult<PosIpadAppUpdateResponse>> actionResult)
    {
        var ok = Assert.IsType<OkObjectResult>(actionResult.Result);
        var envelope = Assert.IsType<ApiResult<PosIpadAppUpdateResponse>>(ok.Value);
        return Assert.IsType<PosIpadAppUpdateResponse>(envelope.Data);
    }
}

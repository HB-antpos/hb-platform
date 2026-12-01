using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Security.Claims;
using System.Text.Encodings.Web;
using Hbpos.Api;
using Hbpos.Api.Auth;
using Hbpos.Api.Services;
using Hbpos.Contracts.Cashiers;
using Hbpos.Contracts.Devices;
using Hbpos.Contracts.RemoteMaintenance;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;

namespace Hbpos.Api.Tests;

public sealed class RemoteMaintenanceAuthorizationHttpTests
{
    [Fact]
    public async Task 未认证设备访问远程维护返回401()
    {
        await using var factory = new RemoteMaintenanceApiFactory();
        using var client = factory.CreateClient();

        using var response = await client.PostAsJsonAsync(
            "/api/remote-maintenance/prepare",
            new RemoteMaintenancePrepareRequest(Guid.NewGuid(), "POS-01"));

        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
    }

    [Theory]
    [InlineData("Audit")]
    [InlineData("Enforce")]
    public async Task 已认证设备但没有cashier_ticket返回403(string mode)
    {
        await using var factory = new RemoteMaintenanceApiFactory(ticket: null, mode: mode);
        using var client = factory.CreateClient();
        AddDeviceAuthentication(client);

        using var response = await client.PostAsJsonAsync(
            "/api/remote-maintenance/prepare",
            new RemoteMaintenancePrepareRequest(Guid.NewGuid(), "POS-01"));

        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
    }

    [Fact]
    public async Task 有效cashier_ticket无需设备设置权限且重新核对当前授权码()
    {
        await using var factory = new RemoteMaintenanceApiFactory(
            new CashierAuthorizationTicket(
                "cashier-1", "user-1", "S01", "POS-01", DateTimeOffset.UtcNow.AddMinutes(5), "HW-001"));
        using var client = factory.CreateClient();
        AddDeviceAuthentication(client);
        client.DefaultRequestHeaders.Add(CashierAuthorizationConstants.HeaderName, "cashier");

        using var response = await client.PostAsJsonAsync(
            "/api/remote-maintenance/prepare",
            new RemoteMaintenancePrepareRequest(Guid.NewGuid(), "POS-01"));

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var payload = await response.Content.ReadFromJsonAsync<RemoteMaintenancePrepareResponse>();
        Assert.Equal("api/remote-maintenance/artifacts/rustdesk", payload?.ArtifactManifest.Rustdesk.DownloadUrl);
    }

    [Fact]
    public async Task 安卓客户端信息未认证返回401且不调用中心()
    {
        await using var factory = new RemoteMaintenanceApiFactory();
        using var client = factory.CreateClient();

        using var response = await client.GetAsync("/api/remote-maintenance/android-client");

        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
        Assert.Equal(0, factory.Gateway.Calls);
    }

    [Fact]
    public async Task 安卓客户端信息直接返回且下载地址改写为本地相对路径()
    {
        await using var factory = CreateAuthorizedFactory();
        using var client = CreateAuthorizedClient(factory);

        using var response = await client.GetAsync("/api/remote-maintenance/android-client");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("HW-001", factory.Gateway.LastHardwareId);
        using var json = System.Text.Json.JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        var root = json.RootElement;
        // 不包信封，字段为 camelCase，平板端按此解析。
        Assert.Equal(["idServer", "relayServer", "publicKey", "artifact"], root.EnumerateObject().Select(x => x.Name).ToArray());
        var artifact = root.GetProperty("artifact");
        Assert.Equal(
            ["version", "versionCode", "versionName", "fileName", "sha256", "sizeBytes", "packageName", "signingCertificateSha256", "downloadUrl"],
            artifact.EnumerateObject().Select(x => x.Name).ToArray());
        Assert.Equal("api/remote-maintenance/artifacts/rustdesk-android", artifact.GetProperty("downloadUrl").GetString());
        Assert.Equal(1004009, artifact.GetProperty("versionCode").GetInt64());
        Assert.Equal("com.hbweb.rustdesk", artifact.GetProperty("packageName").GetString());
    }

    [Fact]
    public async Task 安卓包未就绪时返回503与错误码()
    {
        await using var factory = CreateAuthorizedFactory();
        factory.Gateway.AndroidClientResult = RemoteMaintenanceGatewayResult<RemoteMaintenanceAndroidClientResponse>.Fail(
            "REMOTE_MAINTENANCE_ANDROID_NOT_READY", "远程维护中心拒绝请求", 503);
        using var client = CreateAuthorizedClient(factory);

        using var response = await client.GetAsync("/api/remote-maintenance/android-client");

        Assert.Equal(HttpStatusCode.ServiceUnavailable, response.StatusCode);
        Assert.Contains("REMOTE_MAINTENANCE_ANDROID_NOT_READY", await response.Content.ReadAsStringAsync(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task 安卓心跳令牌失效返回409与errorCode_不返回401()
    {
        await using var factory = CreateAuthorizedFactory();
        factory.Gateway.HeartbeatResult = RemoteMaintenanceGatewayResult<bool>.Fail(
            "REMOTE_MAINTENANCE_TOKEN_INVALID", "远程维护中心拒绝心跳", 401);
        using var client = CreateAuthorizedClient(factory);

        using var response = await client.PostAsJsonAsync(
            "/api/remote-maintenance/android-heartbeat",
            new RemoteMaintenanceAndroidHeartbeatRequest(Guid.NewGuid(), "stale", 1, "1.4.9+6705", "running"));

        // 收银 App 把 401 当会话失效而登出收银员，所以中心的 401 必须改写。
        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        using var json = System.Text.Json.JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        Assert.Equal("REMOTE_MAINTENANCE_TOKEN_INVALID", json.RootElement.GetProperty("errorCode").GetString());
    }

    [Fact]
    public async Task 中心内部密钥不对时安卓接口返回503而不是401()
    {
        await using var factory = CreateAuthorizedFactory();
        factory.Gateway.AndroidClientResult = RemoteMaintenanceGatewayResult<RemoteMaintenanceAndroidClientResponse>.Fail(
            "REMOTE_MAINTENANCE_INTERNAL_AUTH_REQUIRED", "远程维护中心拒绝请求", 401);
        using var client = CreateAuthorizedClient(factory);

        using var response = await client.GetAsync("/api/remote-maintenance/android-client");

        Assert.Equal(HttpStatusCode.ServiceUnavailable, response.StatusCode);
    }

    [Fact]
    public async Task 安卓包分段下载透传Range与206响应头()
    {
        await using var factory = CreateAuthorizedFactory();
        var partial = new byte[] { 9, 8, 7, 6 };
        factory.Gateway.AndroidDownload = () => new RemoteMaintenanceArtifactDownload(
            new MemoryStream(partial), 206, partial.Length, "bytes 4194304-4194307/9000000", "bytes", "\"apk-v1\"",
            new DateTimeOffset(2026, 11, 29, 1, 2, 3, TimeSpan.Zero));
        using var client = CreateAuthorizedClient(factory);
        using var request = new HttpRequestMessage(HttpMethod.Get, "/api/remote-maintenance/artifacts/rustdesk-android");
        request.Headers.TryAddWithoutValidation("Range", "bytes=4194304-8388607");
        request.Headers.TryAddWithoutValidation("If-Range", "\"apk-v1\"");

        using var response = await client.SendAsync(request);

        Assert.Equal(HttpStatusCode.PartialContent, response.StatusCode);
        Assert.Equal("bytes=4194304-8388607", factory.Gateway.LastRange);
        Assert.Equal("\"apk-v1\"", factory.Gateway.LastIfRange);
        Assert.Equal("bytes 4194304-4194307/9000000", response.Content.Headers.ContentRange?.ToString());
        Assert.Equal(partial.Length, response.Content.Headers.ContentLength);
        Assert.Equal("application/vnd.android.package-archive", response.Content.Headers.ContentType?.MediaType);
        Assert.Contains("bytes", response.Headers.AcceptRanges);
        Assert.Equal("\"apk-v1\"", response.Headers.ETag?.ToString());
        Assert.True(response.Headers.CacheControl?.NoStore);
        Assert.Equal(partial, await response.Content.ReadAsByteArrayAsync());
    }

    [Fact]
    public async Task 安卓包范围越界按416原样返回()
    {
        await using var factory = CreateAuthorizedFactory();
        factory.Gateway.AndroidDownload = () => new RemoteMaintenanceArtifactDownload(
            new MemoryStream([]), 416, 0, "bytes */9000000", null, null, null);
        using var client = CreateAuthorizedClient(factory);
        using var request = new HttpRequestMessage(HttpMethod.Get, "/api/remote-maintenance/artifacts/rustdesk-android");
        request.Headers.TryAddWithoutValidation("Range", "bytes=9999999-");

        using var response = await client.SendAsync(request);

        Assert.Equal(HttpStatusCode.RequestedRangeNotSatisfiable, response.StatusCode);
        Assert.Equal("bytes */9000000", response.Content.Headers.ContentRange?.ToString());
    }

    [Fact]
    public async Task 安卓包下载被中心拒绝时按原状态码返回()
    {
        await using var factory = CreateAuthorizedFactory();
        factory.Gateway.AndroidDownload = null;
        using var client = CreateAuthorizedClient(factory);

        using var response = await client.GetAsync("/api/remote-maintenance/artifacts/rustdesk-android");

        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
        Assert.Contains("REMOTE_MAINTENANCE_DEVICE_DISABLED", await response.Content.ReadAsStringAsync(), StringComparison.Ordinal);
    }

    // 设备身份走真实校验器（只替换查库）：它按设备系统放行，用假校验器会漏掉“安卓平板被判为无效设备”。
    private static RemoteMaintenanceApiFactory CreateAuthorizedFactory(string deviceSystem = DeviceSystems.AndroidTablet) => new(
        new CashierAuthorizationTicket("cashier-1", "user-1", "S01", "POS-01", DateTimeOffset.UtcNow.AddMinutes(5), "HW-001"),
        deviceSystem: deviceSystem);

    [Theory]
    [InlineData("GET", "/api/remote-maintenance/android-client")]
    [InlineData("GET", "/api/remote-maintenance/artifacts/rustdesk-android")]
    [InlineData("POST", "/api/remote-maintenance/android-register")]
    [InlineData("POST", "/api/remote-maintenance/android-heartbeat")]
    public async Task Windows收银机调用安卓接口返回401且不调用中心(string method, string url)
    {
        await using var factory = CreateAuthorizedFactory(DeviceSystems.Windows);
        using var client = CreateAuthorizedClient(factory);
        using var request = new HttpRequestMessage(new HttpMethod(method), url);
        if (method == "POST")
        {
            request.Content = url.EndsWith("register", StringComparison.Ordinal)
                ? JsonContent.Create(new RemoteMaintenanceAndroidRegisterRequest(Guid.NewGuid(), "123456789", "1.4.9+6705", new string('a', 48), "SM-X820"))
                : JsonContent.Create(new RemoteMaintenanceAndroidHeartbeatRequest(Guid.NewGuid(), "token", 1, "1.4.9+6705", "running"));
        }

        using var response = await client.SendAsync(request);

        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
        Assert.Equal(0, factory.Gateway.Calls);
    }

    [Fact]
    public async Task 安卓平板调用Windows远程维护接口返回401()
    {
        await using var factory = CreateAuthorizedFactory();
        using var client = CreateAuthorizedClient(factory);

        using var response = await client.PostAsJsonAsync(
            "/api/remote-maintenance/prepare", new RemoteMaintenancePrepareRequest(Guid.NewGuid(), "POS-01"));

        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
        Assert.Equal(0, factory.Gateway.Calls);
    }

    private static HttpClient CreateAuthorizedClient(RemoteMaintenanceApiFactory factory)
    {
        var client = factory.CreateClient();
        AddDeviceAuthentication(client);
        client.DefaultRequestHeaders.Add(CashierAuthorizationConstants.HeaderName, "cashier");
        return client;
    }

    private static void AddDeviceAuthentication(HttpClient client) =>
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", "device");

    [Theory]
    [InlineData("HW-OLD", "device", HttpStatusCode.Forbidden)]
    [InlineData("HW-001", "old-device", HttpStatusCode.Unauthorized)]
    public async Task 旧硬件票据或旧设备授权码无法调用登记(string hardware, string authorization, HttpStatusCode expected)
    {
        await using var factory = new RemoteMaintenanceApiFactory(new CashierAuthorizationTicket(
            "cashier-1", "user-1", "S01", "POS-01", DateTimeOffset.UtcNow.AddMinutes(5), hardware), "Audit");
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", authorization);
        client.DefaultRequestHeaders.Add(CashierAuthorizationConstants.HeaderName, "cashier");
        using var response = await client.PostAsJsonAsync("/api/remote-maintenance/prepare", new RemoteMaintenancePrepareRequest(Guid.NewGuid(), "POS-01"));
        Assert.Equal(expected, response.StatusCode);
        Assert.Equal(0, factory.Gateway.Calls);
    }

    private sealed class RemoteMaintenanceApiFactory(
        CashierAuthorizationTicket? ticket = null, string mode = "Enforce", string deviceSystem = DeviceSystems.Windows)
        : WebApplicationFactory<Program>
    {
        public TestGateway Gateway { get; } = new();
        protected override void ConfigureWebHost(IWebHostBuilder builder)
        {
            builder.UseEnvironment("Production");
            builder.ConfigureAppConfiguration((_, configuration) => configuration.AddInMemoryCollection(
                new Dictionary<string, string?> { ["CashierAuthorization:Mode"] = mode }));
            builder.ConfigureServices(services =>
            {
                services.PostConfigure<AuthenticationOptions>(options =>
                {
                    options.DefaultAuthenticateScheme = TestAuthHandler.Scheme;
                    options.DefaultChallengeScheme = TestAuthHandler.Scheme;
                    options.DefaultScheme = TestAuthHandler.Scheme;
                });
                services.AddAuthentication().AddScheme<AuthenticationSchemeOptions, TestAuthHandler>(TestAuthHandler.Scheme, _ => { });
                services.RemoveAll<ICashierAuthorizationTicketService>();
                services.AddSingleton<ICashierAuthorizationTicketService>(new TestTicketService(ticket));
                services.RemoveAll<ICashierService>();
                services.AddSingleton<ICashierService>(new NoOpCashierService());
                services.RemoveAll<IPosIpadAppReviewAuthorizationBoundary>();
                services.AddSingleton<IPosIpadAppReviewAuthorizationBoundary>(new NonReviewBoundary());
                services.RemoveAll<IAppUpdateDeviceIdentityValidator>();
                services.AddSingleton<IAppUpdateDeviceIdentityValidator>(new AppUpdateDeviceIdentityValidator(
                    (hardwareId, _) => Task.FromResult<AppUpdateDeviceRegistrationSnapshot?>(
                        hardwareId == "HW-001" ? new("HW-001", "device", 1, "POS", deviceSystem, "S01", "POS-01") : null)));
                services.RemoveAll<IRemoteMaintenanceGateway>();
                services.AddSingleton<IRemoteMaintenanceGateway>(Gateway);
                var noOp = new NoOpSchemaInitializer();
                services.RemoveAll<IStoreSchemaInitializer>();
                services.AddSingleton<IStoreSchemaInitializer>(noOp);
                services.RemoveAll<IAttendanceQrKeySchemaInitializer>();
                services.AddSingleton<IAttendanceQrKeySchemaInitializer>(noOp);
                services.RemoveAll<IAdvertisementSchemaInitializer>();
                services.AddSingleton<IAdvertisementSchemaInitializer>(noOp);
                services.RemoveAll<ILinklyCloudCredentialSchemaInitializer>();
                services.AddSingleton<ILinklyCloudCredentialSchemaInitializer>(noOp);
                services.RemoveAll<ISquareTokenSchemaInitializer>();
                services.AddSingleton<ISquareTokenSchemaInitializer>(noOp);
            });
        }
    }

    private sealed class TestAuthHandler(
        IOptionsMonitor<AuthenticationSchemeOptions> options,
        ILoggerFactory logger,
        UrlEncoder encoder) : AuthenticationHandler<AuthenticationSchemeOptions>(options, logger, encoder)
    {
        public new const string Scheme = "RemoteMaintenanceHttpTest";

        protected override Task<AuthenticateResult> HandleAuthenticateAsync()
        {
            if (!Request.Headers.Authorization.ToString().StartsWith("Bearer ", StringComparison.Ordinal))
                return Task.FromResult(AuthenticateResult.NoResult());
            var identity = new ClaimsIdentity(
                [
                    new Claim(DeviceAuthConstants.DeviceCodeClaim, "POS-01"),
                    new Claim(DeviceAuthConstants.StoreCodeClaim, "S01"),
                    new Claim(DeviceAuthConstants.HardwareIdClaim, "HW-001")
                ], Scheme);
            return Task.FromResult(AuthenticateResult.Success(new AuthenticationTicket(new ClaimsPrincipal(identity), Scheme)));
        }
    }

    private sealed class TestTicketService(CashierAuthorizationTicket? ticket) : ICashierAuthorizationTicketService
    {
        public (string Token, DateTimeOffset ExpiresAtUtc) Issue(string cashierId, string userGuid, string storeCode, string deviceCode) => throw new NotSupportedException();
        public CashierAuthorizationTicket? Validate(string? token) => token == "cashier" ? ticket : null;
    }

    private sealed class TestGateway : IRemoteMaintenanceGateway
    {
        public int Calls { get; private set; }
        public Task<RemoteMaintenanceGatewayResult<RemoteMaintenancePrepareResponse>> PrepareAsync(string hardwareId, RemoteMaintenancePrepareRequest request, CancellationToken cancellationToken)
        {
            Calls++;
            return Task.FromResult(RemoteMaintenanceGatewayResult<RemoteMaintenancePrepareResponse>.Ok(new(
                request.OperationId, Guid.NewGuid(), new("hotbargain.vip:21116", "hotbargain.vip:21117", "public"),
                new("hotbargain.vip:21116", "hotbargain.vip:21117", "public",
                    new("1", "rustdesk.exe", "/admin", "sha", 1), new("1", "agent.exe", "/admin", "sha", 1)))));
        }
        public Task<RemoteMaintenanceGatewayResult<RemoteMaintenanceCommitResponse>> CommitAsync(string hardwareId, RemoteMaintenanceCommitRequest request, CancellationToken cancellationToken) => throw new NotSupportedException();
        public Task<RemoteMaintenanceGatewayResult<Stream>> DownloadArtifactAsync(string hardwareId, string kind, CancellationToken cancellationToken) => throw new NotSupportedException();

        public string? LastHardwareId { get; private set; }
        public string? LastRange { get; private set; }
        public string? LastIfRange { get; private set; }
        public RemoteMaintenanceGatewayResult<RemoteMaintenanceAndroidClientResponse> AndroidClientResult { get; set; } =
            RemoteMaintenanceGatewayResult<RemoteMaintenanceAndroidClientResponse>.Ok(new(
                "hotbargain.vip:21116", "hotbargain.vip:21117", "public",
                new("1.4.9-hb1", 1004009, "1.4.9", "rustdesk-android.apk", new string('a', 64), 9000000,
                    "com.hbweb.rustdesk", new string('B', 64), "/api/remote-maintenance/artifacts/rustdesk-android")));
        /// <summary>为 null 时模拟中心拒绝（403 设备不符）。</summary>
        public Func<RemoteMaintenanceArtifactDownload>? AndroidDownload { get; set; }

        public Task<RemoteMaintenanceGatewayResult<RemoteMaintenanceAndroidClientResponse>> GetAndroidClientAsync(string hardwareId, CancellationToken cancellationToken)
        {
            Calls++;
            LastHardwareId = hardwareId;
            return Task.FromResult(AndroidClientResult);
        }

        public Task<RemoteMaintenanceGatewayResult<RemoteMaintenanceArtifactDownload>> DownloadAndroidArtifactAsync(string hardwareId, string? range, string? ifRange, CancellationToken cancellationToken)
        {
            Calls++;
            LastHardwareId = hardwareId;
            LastRange = range;
            LastIfRange = ifRange;
            return Task.FromResult(AndroidDownload is null
                ? RemoteMaintenanceGatewayResult<RemoteMaintenanceArtifactDownload>.Fail("REMOTE_MAINTENANCE_DEVICE_DISABLED", "远程维护文件下载失败", 403)
                : RemoteMaintenanceGatewayResult<RemoteMaintenanceArtifactDownload>.Ok(AndroidDownload()));
        }

        public Task<RemoteMaintenanceGatewayResult<RemoteMaintenanceCommitResponse>> RegisterAndroidAsync(string hardwareId, RemoteMaintenanceAndroidRegisterRequest request, CancellationToken cancellationToken)
        {
            Calls++;
            LastHardwareId = hardwareId;
            return Task.FromResult(RemoteMaintenanceGatewayResult<RemoteMaintenanceCommitResponse>.Ok(
                new(Guid.NewGuid(), "monitor-token", "https://center.example.test/heartbeat")));
        }

        public RemoteMaintenanceGatewayResult<bool> HeartbeatResult { get; set; } = RemoteMaintenanceGatewayResult<bool>.Ok(true);

        public Task<RemoteMaintenanceGatewayResult<bool>> SendAndroidHeartbeatAsync(RemoteMaintenanceAndroidHeartbeatRequest request, CancellationToken cancellationToken)
        {
            Calls++;
            return Task.FromResult(HeartbeatResult);
        }
    }

    private sealed class NonReviewBoundary : IPosIpadAppReviewAuthorizationBoundary
    {
        public Task<bool> IsReviewDeviceAsync(string storeCode, string deviceCode, string hardwareId, CancellationToken cancellationToken) => Task.FromResult(false);
        public Task<bool> IsActiveEmployeeCashierAsync(string cashierId, string userGuid, CancellationToken cancellationToken) => Task.FromResult(true);
    }

    private sealed class NoOpSchemaInitializer :
        IStoreSchemaInitializer,
        IAttendanceQrKeySchemaInitializer,
        IAdvertisementSchemaInitializer,
        ILinklyCloudCredentialSchemaInitializer,
        ISquareTokenSchemaInitializer
    {
        public Task InitializeAsync(CancellationToken cancellationToken = default) => Task.CompletedTask;
    }

    private sealed class NoOpCashierService : ICashierService
    {
        public Task<CashierSessionDto?> BarcodeLoginAsync(CashierBarcodeLoginRequest request, CancellationToken cancellationToken) => Task.FromResult<CashierSessionDto?>(null);
        public Task<bool> HasAnyPermissionAsync(string userGuid, string storeCode, IReadOnlyCollection<string> permissionCodes, CancellationToken cancellationToken) => Task.FromResult(false);
        public Task<CashierSessionDto?> RefreshSessionAsync(CashierAuthorizationTicket ticket, CancellationToken cancellationToken) => Task.FromResult<CashierSessionDto?>(null);
    }
}

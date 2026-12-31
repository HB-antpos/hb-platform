using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Security.Claims;
using System.Text.Encodings.Web;
using Hbpos.Api.Services;
using Hbpos.Contracts.BalloonBookings;
using Hbpos.Contracts.Common;
using Hbpos.Contracts.Devices;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;

namespace Hbpos.Api.Tests;

/// <summary>
/// 走真实授权管线和 JSON 序列化：没有设备认证是 401；只有设备认证、没有收银员票据也能登记和处理
/// （弹窗在登录页也会出现，断网时的操作由后台补传）；冲突是 409 并带上最新的那条。
/// </summary>
public sealed class BalloonBookingAuthorizationHttpTests
{
    private const string BaseUrl = "/api/v1/stores/current/balloon-bookings";

    [Fact]
    public async Task 没有设备认证一律401()
    {
        await using var factory = new Factory();
        using var client = factory.CreateClient();

        using var create = await client.PostAsJsonAsync(BaseUrl, Request());
        using var search = await client.PostAsJsonAsync($"{BaseUrl}/search", new BalloonBookingSearchRequest());
        using var items = await client.GetAsync($"{BaseUrl}/inflation-items");

        Assert.All(new[] { create, search, items }, response => Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode));
    }

    [Fact]
    public async Task 只有设备认证就能登记和处理_门店取自认证_冲突409带最新状态()
    {
        await using var factory = new Factory();
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Test");
        var request = Request();

        using var created = await client.PostAsJsonAsync(BaseUrl, request);
        Assert.Equal(HttpStatusCode.OK, created.StatusCode);
        Assert.Equal("S01", factory.Repository.Row(request.BookingGuid).StoreCode);

        var action = $"{BaseUrl}/{request.BookingGuid}/complete";
        using var completed = await client.PostAsJsonAsync(action, new BalloonBookingActionRequest(Guid.NewGuid(), 1));
        Assert.Equal(HttpStatusCode.OK, completed.StatusCode);

        using var late = await client.PostAsJsonAsync(action, new BalloonBookingActionRequest(Guid.NewGuid(), 1));
        Assert.Equal(HttpStatusCode.Conflict, late.StatusCode);
        var body = (await late.Content.ReadFromJsonAsync<ApiResult<BalloonBookingDto>>())!;
        Assert.Equal(BalloonBookingErrorCodes.Conflict, body.ErrorCode);
        Assert.Equal((BalloonBookingStatuses.Completed, 2), (body.Data!.Status, body.Data.Revision));

        using var missing = await client.PostAsJsonAsync(
            $"{BaseUrl}/{Guid.NewGuid()}/complete", new BalloonBookingActionRequest(Guid.NewGuid(), 1));
        Assert.Equal(HttpStatusCode.NotFound, missing.StatusCode);

        using var invalid = await client.PostAsJsonAsync(BaseUrl, Request() with { CustomerPhone = "123" });
        Assert.Equal(HttpStatusCode.BadRequest, invalid.StatusCode);
    }

    private static BalloonBookingCreateRequest Request()
    {
        var now = DateTimeOffset.UtcNow;
        return new BalloonBookingCreateRequest(
            Guid.NewGuid(), Guid.NewGuid(), "S01-1", now.AddHours(3), "Amy", "0412345678", null,
            [new BalloonBookingItemDto("P1", "L301", "Balloon", 1)], 9.99m, now, "C1", "Leo");
    }

    private sealed class Factory : WebApplicationFactory<Program>
    {
        public FakeBalloonBookingRepository Repository { get; } = new();

        protected override void ConfigureWebHost(IWebHostBuilder builder)
        {
            builder.UseEnvironment("Production");
            builder.ConfigureAppConfiguration((_, configuration) => configuration.AddInMemoryCollection(
                new Dictionary<string, string?> { ["CashierAuthorization:Mode"] = "Enforce" }));
            builder.ConfigureServices(services =>
            {
                services.PostConfigure<AuthenticationOptions>(options =>
                {
                    options.DefaultAuthenticateScheme = TestAuthHandler.SchemeName;
                    options.DefaultChallengeScheme = TestAuthHandler.SchemeName;
                    options.DefaultScheme = TestAuthHandler.SchemeName;
                });
                services.AddAuthentication()
                    .AddScheme<AuthenticationSchemeOptions, TestAuthHandler>(TestAuthHandler.SchemeName, _ => { });
                services.RemoveAll<IBalloonBookingRepository>();
                services.AddSingleton<IBalloonBookingRepository>(Repository);
                services.RemoveAll<IStoreTimeZoneResolver>();
                services.AddSingleton<IStoreTimeZoneResolver>(new StubStoreTimeZoneResolver());

                // 启动期的各类表结构初始化都换成空实现，测试宿主不连数据库。
                var schemaInitializer = new NoOpLinklySchemaInitializer();
                services.RemoveAll<IStoreSchemaInitializer>();
                services.AddSingleton<IStoreSchemaInitializer>(schemaInitializer);
                services.RemoveAll<IAttendanceQrKeySchemaInitializer>();
                services.AddSingleton<IAttendanceQrKeySchemaInitializer>(schemaInitializer);
                services.RemoveAll<IDeviceRuntimeStatusSchemaInitializer>();
                services.AddSingleton<IDeviceRuntimeStatusSchemaInitializer>(schemaInitializer);
                services.RemoveAll<IAdvertisementSchemaInitializer>();
                services.AddSingleton<IAdvertisementSchemaInitializer>(schemaInitializer);
                services.RemoveAll<ILinklyCloudCredentialSchemaInitializer>();
                services.AddSingleton<ILinklyCloudCredentialSchemaInitializer>(schemaInitializer);
                services.RemoveAll<ILinklyCloudBackendAsyncSchemaInitializer>();
                services.AddSingleton<ILinklyCloudBackendAsyncSchemaInitializer>(schemaInitializer);
                services.RemoveAll<ISquareTokenSchemaInitializer>();
                services.AddSingleton<ISquareTokenSchemaInitializer>(schemaInitializer);
            });
        }
    }

    private sealed class TestAuthHandler(
        IOptionsMonitor<AuthenticationSchemeOptions> options,
        ILoggerFactory logger,
        UrlEncoder encoder) : AuthenticationHandler<AuthenticationSchemeOptions>(options, logger, encoder)
    {
        public const string SchemeName = "BalloonBookingHttpTestAuth";

        protected override Task<AuthenticateResult> HandleAuthenticateAsync()
        {
            if (!string.Equals(Request.Headers.Authorization.ToString(), "Test", StringComparison.Ordinal))
            {
                return Task.FromResult(AuthenticateResult.NoResult());
            }

            var identity = new ClaimsIdentity(
                [new Claim(DeviceAuthConstants.DeviceCodeClaim, "POS-07"), new Claim(DeviceAuthConstants.StoreCodeClaim, "S01")],
                SchemeName);
            return Task.FromResult(AuthenticateResult.Success(
                new AuthenticationTicket(new ClaimsPrincipal(identity), SchemeName)));
        }
    }
}

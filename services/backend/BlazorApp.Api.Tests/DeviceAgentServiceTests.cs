using System.Reflection;
using System.Text.Json;
using BlazorApp.Api.Controllers;
using BlazorApp.Api.Models;
using BlazorApp.Api.Services;
using BlazorApp.Api.Services.DeviceAgent;
using BlazorApp.Api.Services.MobileDeviceActivation;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using BlazorApp.Shared.Models.HBweb;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using SqlSugar;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 安卓平板「设备管家」服务端：开通码一次性、本机凭据认证、策略校验与下发、心跳、吊销，
/// 以及下发给管家的 JSON 字段名（管家的解析器按名字取，改名等于改接口）。
/// </summary>
public sealed partial class DeviceAgentServiceTests : IDisposable
{
    private const string StoreCode = "1042";
    private static readonly string RustdeskSha = new('b', 64);
    private static readonly string AgentSha = new('d', 64);

    private readonly string _dbPath = Path.Combine(Path.GetTempPath(), $"device-agent-{Guid.NewGuid():N}.db");
    private readonly ISqlSugarClient _db;
    private readonly MutableTimeProvider _time = new(new DateTimeOffset(2026, 12, 5, 2, 0, 0, TimeSpan.Zero));
    private readonly FakeRustdeskArtifacts _rustdesk = new();
    private readonly FakeAgentArtifacts _agent = new();

    public DeviceAgentServiceTests()
    {
        _db = new SqlSugarClient(
            new ConnectionConfig
            {
                ConnectionString = $"DataSource={_dbPath}",
                DbType = DbType.Sqlite,
                IsAutoCloseConnection = true,
                InitKeyType = InitKeyType.Attribute,
            }
        );
        _db.CodeFirst.InitTables(
            typeof(DeviceAgentDevice),
            typeof(DeviceAgentEnrollmentToken),
            typeof(DeviceAgentPolicy),
            typeof(MobileAppBuild),
            typeof(Store)
        );
        // 指令表的编号是自增列。SQLite 只允许 INTEGER 主键自增，自动建表会建成 bigint 而报错，所以这张表手写建表语句；
        // 生产库的真表由迁移脚本建，那一份在 SQL Server 集成测试里验。
        _db.Ado.ExecuteCommand("""
            CREATE TABLE DeviceAgentCommand (
                CommandId INTEGER PRIMARY KEY AUTOINCREMENT, DeviceRowId TEXT NOT NULL, DeviceId TEXT NOT NULL,
                StoreCode TEXT NOT NULL, CommandType TEXT NOT NULL, Status TEXT NOT NULL, RequestedBy TEXT NOT NULL,
                RequestedAtUtc DATETIME NOT NULL, ExpiresAtUtc DATETIME NOT NULL, DeliveredAtUtc DATETIME NULL,
                FinishedAtUtc DATETIME NULL, ResultDetail TEXT NULL, CreatedAt DATETIME NOT NULL, CreatedBy TEXT NULL,
                UpdatedAt DATETIME NULL, UpdatedBy TEXT NULL, IsDeleted INTEGER NOT NULL DEFAULT 0)
            """);
        // 位置表的编号同样是自增列，同样手写建表。
        _db.Ado.ExecuteCommand("""
            CREATE TABLE DeviceAgentLocation (
                Id INTEGER PRIMARY KEY AUTOINCREMENT, DeviceRowId TEXT NOT NULL, DeviceId TEXT NOT NULL,
                StoreCode TEXT NOT NULL, Reason TEXT NOT NULL, CapturedAtUtc DATETIME NULL, ReceivedAtUtc DATETIME NOT NULL,
                Latitude REAL NULL, Longitude REAL NULL, AccuracyMeters REAL NULL, Provider TEXT NULL,
                IsStale INTEGER NOT NULL DEFAULT 0, WifiSsid TEXT NULL, WifiBssid TEXT NULL, ClientIp TEXT NULL,
                BatteryPercent INTEGER NULL, Charging INTEGER NULL, ErrorCode TEXT NULL, LostCaseId INTEGER NULL,
                CreatedAt DATETIME NOT NULL, CreatedBy TEXT NULL, UpdatedAt DATETIME NULL, UpdatedBy TEXT NULL,
                IsDeleted INTEGER NOT NULL DEFAULT 0)
            """);
        // 设备列表、取策略、心跳、每日清理都会读丢失案件表。
        DeviceAgentLostModeTestTables.Create(_db);
        _db.Insertable(new Store { StoreCode = StoreCode, StoreName = "Test Store" }).ExecuteCommand();
        _db.Insertable(new Store { StoreCode = "1012", StoreName = "Other Store" }).ExecuteCommand();
    }

    public void Dispose()
    {
        _db.Dispose();
        SqliteTempFileCleanup.DeleteIfExists(_dbPath);
    }

    // ------------------------------------------------------------ 开通码与登记

    [Fact]
    public async Task 生成开通码_明文只返回一次_库里只存哈希_门店不存在或时长越界被拒()
    {
        var service = CreateService();
        var created = await service.CreateEnrollmentTokenAsync(
            new DeviceAgentCreateEnrollmentTokenRequest { StoreCode = " 1042 ", Note = "  前台 1 号  " },
            "admin");

        Assert.True(created.Success, created.Message);
        // 5 位一组，去歧义字符（没有 0/1/I/O），方便在平板上手敲。
        Assert.Matches("^[2-9A-HJ-NP-Z]{5}(-[2-9A-HJ-NP-Z]{5}){3}$", created.Data!.Token);
        Assert.Equal(StoreCode, created.Data.StoreCode);
        Assert.Equal(_time.GetUtcNow().UtcDateTime.AddHours(24), created.Data.ExpiresAtUtc);
        Assert.Equal(DateTimeKind.Utc, created.Data.ExpiresAtUtc.Kind);

        var row = await _db.Queryable<DeviceAgentEnrollmentToken>().SingleAsync();
        var plain = created.Data.Token.Replace("-", string.Empty);
        Assert.Equal(MobileDeviceCredentialCodec.HashCredentialToHex(plain), row.TokenHash);
        Assert.DoesNotContain(plain, JsonSerializer.Serialize(row), StringComparison.Ordinal);
        Assert.Equal("前台 1 号", row.Note);
        Assert.Equal("admin", row.CreatedBy);
        Assert.Null(row.UsedAtUtc);

        var missingStore = await service.CreateEnrollmentTokenAsync(
            new DeviceAgentCreateEnrollmentTokenRequest { StoreCode = "9999" },
            "admin");
        Assert.Equal(DeviceAgentErrorCodes.StoreNotFound, missingStore.ErrorCode);
        foreach (var minutes in new[] { 4, 7 * 24 * 60 + 1 })
        {
            var outOfRange = await service.CreateEnrollmentTokenAsync(
                new DeviceAgentCreateEnrollmentTokenRequest { StoreCode = StoreCode, ValidMinutes = minutes },
                "admin");
            Assert.Equal(DeviceAgentErrorCodes.InvalidRequest, outOfRange.ErrorCode);
        }

        Assert.Equal(1, await _db.Queryable<DeviceAgentEnrollmentToken>().CountAsync());
    }

    [Fact]
    public async Task 生成开通码_放了管家安装包才带扫码开通内容_字段名与管家和系统约定一致()
    {
        var service = CreateService();
        // 默认没放管家安装包：没有包可下，扫了也开通不了，所以不给二维码内容。
        var withoutArtifact = await service.CreateEnrollmentTokenAsync(
            new DeviceAgentCreateEnrollmentTokenRequest { StoreCode = StoreCode },
            "admin");
        Assert.True(withoutArtifact.Success, withoutArtifact.Message);
        Assert.Null(withoutArtifact.Data!.ProvisioningQrPayload);

        _agent.Artifact = FakeAgentArtifacts.Ready;
        var created = await service.CreateEnrollmentTokenAsync(
            new DeviceAgentCreateEnrollmentTokenRequest { StoreCode = StoreCode },
            "admin");
        Assert.True(created.Success, created.Message);
        var payload = created.Data!.ProvisioningQrPayload;
        Assert.NotNull(payload);
        // 二维码由别的程序解析：斜杠不能被转义成 / 之类的写法（虽然合法，但白白把码变密）。
        Assert.Contains("https://hotbargain.vip/api/device-agent/provisioning/agent.apk", payload, StringComparison.Ordinal);

        using var document = JsonDocument.Parse(payload!);
        var root = document.RootElement;
        // 这五个键是安卓开机向导认的名字，一个字都不能改；多一个少一个都要回头在真机上重新验。
        Assert.Equal(
            new[]
            {
                "android.app.extra.PROVISIONING_ADMIN_EXTRAS_BUNDLE",
                "android.app.extra.PROVISIONING_DEVICE_ADMIN_COMPONENT_NAME",
                "android.app.extra.PROVISIONING_DEVICE_ADMIN_PACKAGE_DOWNLOAD_LOCATION",
                "android.app.extra.PROVISIONING_DEVICE_ADMIN_SIGNATURE_CHECKSUM",
                "android.app.extra.PROVISIONING_LEAVE_ALL_SYSTEM_APPS_ENABLED",
            },
            root.EnumerateObject().Select(property => property.Name).Order(StringComparer.Ordinal));
        Assert.Equal(
            "com.hbweb.deviceagent/.AdminReceiver",
            root.GetProperty("android.app.extra.PROVISIONING_DEVICE_ADMIN_COMPONENT_NAME").GetString());
        Assert.Equal(
            DeviceAgentProvisioning.AnonymousDownloadUrl,
            root.GetProperty("android.app.extra.PROVISIONING_DEVICE_ADMIN_PACKAGE_DOWNLOAD_LOCATION").GetString());
        Assert.Equal(
            "dli7M-JjvLhuZ7G2yqCVrKHerKMDoOmhT030B7a8xmQ",
            root.GetProperty("android.app.extra.PROVISIONING_DEVICE_ADMIN_SIGNATURE_CHECKSUM").GetString());
        // 必须是布尔值而不是字符串：留着系统自带应用，否则开通后连相机、文件管理都没有。
        Assert.Equal(
            JsonValueKind.True,
            root.GetProperty("android.app.extra.PROVISIONING_LEAVE_ALL_SYSTEM_APPS_ENABLED").ValueKind);

        // 附加参数的两个键名是管家（EnrollmentParams）按名字取的。
        var extras = root.GetProperty("android.app.extra.PROVISIONING_ADMIN_EXTRAS_BUNDLE");
        Assert.Equal(
            new[] { "enrollToken", "storeCode" },
            extras.EnumerateObject().Select(property => property.Name).Order(StringComparer.Ordinal));
        Assert.Equal(created.Data.Token.Replace("-", string.Empty), extras.GetProperty("enrollToken").GetString());
        Assert.Equal(StoreCode, extras.GetProperty("storeCode").GetString());

        // 二维码里的开通码就是这一个：平板拿它登记能成功。
        var enrolled = await service.EnrollAsync(new DeviceAgentEnrollRequest
        {
            Token = extras.GetProperty("enrollToken").GetString(),
            Device = Json("""{"manufacturer":"LENOVO","model":"TB373FU","serialNumber":"HA2ABCDE","sdkInt":36}"""),
        });
        Assert.True(enrolled.Success, enrolled.Message);
    }

    [Fact]
    public void 扫码开通_签名校验值由正式证书指纹换算_且与出包核对脚本里的指纹是同一个()
    {
        // 校验值 = 证书 SHA-256 的 URL 安全 Base64（去掉填充）。算错一位，开机向导下完包就报「无法设置设备」。
        Assert.Equal("dli7M-JjvLhuZ7G2yqCVrKHerKMDoOmhT030B7a8xmQ", DeviceAgentProvisioning.SignatureChecksum);
        Assert.Equal(43, DeviceAgentProvisioning.SignatureChecksum.Length);
        Assert.DoesNotContain('=', DeviceAgentProvisioning.SignatureChecksum);

        // 出包核对脚本拦的是同一张证书：两处指纹必须一致，否则脚本放行的包扫码装不上。
        var script = File.ReadAllText(
            Path.Combine(FindRepoRoot(), "apps/device-agent-android/scripts/release-apk-info.sh"));
        Assert.Contains(
            $"EXPECTED_CERT_SHA256=\"{DeviceAgentProvisioning.ReleaseCertificateSha256}\"",
            script,
            StringComparison.Ordinal);
    }

    [Fact]
    public async Task 登记_成功发凭据且库里只存哈希_同一个开通码第二次被拒()
    {
        var service = CreateService();
        var token = await CreateTokenAsync(service);

        // 手敲时可能是小写、带空格或连字符，都应认。
        var enrolled = await service.EnrollAsync(new DeviceAgentEnrollRequest
        {
            Token = $"  {token.ToLowerInvariant().Replace('-', ' ')} ",
            StoreCode = StoreCode,
            Device = Json("""
                {"agentVersionCode":3,"agentVersionName":"0.1.0","isDeviceOwner":true,"appliedPolicyVersion":null,
                 "androidRelease":"16","sdkInt":36,"securityPatch":"2026-11-01","manufacturer":"LENOVO",
                 "model":"TB375FC","serialNumber":"HA1ABCDE","apps":[],"policyProblems":[],"sentAtMs":1}
                """),
        });

        Assert.True(enrolled.Success, enrolled.Message);
        Assert.Matches("^[0-9a-f]{32}$", enrolled.Data!.DeviceId);
        Assert.Equal(43, enrolled.Data.DeviceKey.Length);
        Assert.Equal(StoreCode, enrolled.Data.StoreCode);

        var device = await _db.Queryable<DeviceAgentDevice>().SingleAsync();
        Assert.Equal(enrolled.Data.DeviceId, device.DeviceId);
        Assert.Equal(MobileDeviceCredentialCodec.HashCredentialToHex(enrolled.Data.DeviceKey), device.KeyHash);
        Assert.DoesNotContain(enrolled.Data.DeviceKey, JsonSerializer.Serialize(device), StringComparison.Ordinal);
        Assert.Equal("LENOVO", device.Manufacturer);
        Assert.Equal("TB375FC", device.Model);
        Assert.Equal("HA1ABCDE", device.SerialNumber);
        Assert.Equal("16", device.AndroidRelease);
        Assert.Equal(36, device.SdkInt);
        Assert.Equal(3L, device.AgentVersionCode);
        Assert.Equal("0.1.0", device.AgentVersionName);
        Assert.True(device.IsDeviceOwner);
        Assert.Null(device.AppliedPolicyVersion);
        // 登记请求里的现状不算心跳。
        Assert.Null(device.LastHeartbeatAtUtc);

        var tokenRow = await _db.Queryable<DeviceAgentEnrollmentToken>().SingleAsync();
        Assert.NotNull(tokenRow.UsedAtUtc);
        Assert.Equal(device.DeviceId, tokenRow.UsedByDeviceId);
        Assert.Equal(tokenRow.Id, device.EnrollmentTokenId);

        var again = await service.EnrollAsync(new DeviceAgentEnrollRequest { Token = token });
        Assert.False(again.Success);
        Assert.Equal(DeviceAgentErrorCodes.EnrollTokenUsed, again.ErrorCode);
        Assert.Equal(1, await _db.Queryable<DeviceAgentDevice>().CountAsync());
    }

    [Fact]
    public async Task 登记_开通码错误_过期_门店不符都被拒_不带门店号时按开通码的门店()
    {
        var service = CreateService();

        foreach (var bad in new string?[] { null, "", "ABCDE", "ABCDE-ABCDE-ABCDE-ABCD0", new string('A', 20) })
        {
            var invalid = await service.EnrollAsync(new DeviceAgentEnrollRequest { Token = bad });
            Assert.Equal(DeviceAgentErrorCodes.EnrollTokenInvalid, invalid.ErrorCode);
        }

        Assert.Equal(DeviceAgentErrorCodes.EnrollTokenInvalid, (await service.EnrollAsync(null)).ErrorCode);

        var token = await CreateTokenAsync(service);
        var wrongStore = await service.EnrollAsync(new DeviceAgentEnrollRequest { Token = token, StoreCode = "1012" });
        Assert.Equal(DeviceAgentErrorCodes.EnrollStoreMismatch, wrongStore.ErrorCode);
        // 门店不符不消耗开通码。
        Assert.Null((await _db.Queryable<DeviceAgentEnrollmentToken>().SingleAsync()).UsedAtUtc);

        _time.Advance(TimeSpan.FromHours(24));
        var expired = await service.EnrollAsync(new DeviceAgentEnrollRequest { Token = token });
        Assert.Equal(DeviceAgentErrorCodes.EnrollTokenExpired, expired.ErrorCode);
        Assert.Equal(0, await _db.Queryable<DeviceAgentDevice>().CountAsync());

        var fresh = await CreateTokenAsync(service);
        var withoutStore = await service.EnrollAsync(new DeviceAgentEnrollRequest { Token = fresh });
        Assert.True(withoutStore.Success, withoutStore.Message);
        Assert.Equal(StoreCode, withoutStore.Data!.StoreCode);
    }

    // ------------------------------------------------------------ 认证与吊销

    [Fact]
    public async Task 认证_只认正确的本机凭据_吊销后立即失效且吊销可重复调用()
    {
        var service = CreateService();
        var enrolled = await EnrollAsync(service);

        Assert.NotNull(await service.AuthenticateAsync(enrolled.DeviceId, enrolled.DeviceKey));
        Assert.Null(await service.AuthenticateAsync(enrolled.DeviceId, enrolled.DeviceKey + "x"));
        Assert.Null(await service.AuthenticateAsync(enrolled.DeviceId, null));
        Assert.Null(await service.AuthenticateAsync(new string('0', 32), enrolled.DeviceKey));
        Assert.Null(await service.AuthenticateAsync("not-a-device-id", enrolled.DeviceKey));
        Assert.Null(await service.AuthenticateAsync(null, null));

        var revoked = await service.RevokeDeviceAsync(enrolled.DeviceId, "admin");
        Assert.True(revoked.Success, revoked.Message);
        Assert.Equal(_time.GetUtcNow().UtcDateTime, revoked.Data!.RevokedAtUtc);
        Assert.Equal("admin", revoked.Data.RevokedBy);
        Assert.Null(await service.AuthenticateAsync(enrolled.DeviceId, enrolled.DeviceKey));

        // 再吊销一次不改时间和操作人。
        _time.Advance(TimeSpan.FromMinutes(5));
        var again = await service.RevokeDeviceAsync(enrolled.DeviceId, "someone-else");
        Assert.Equal(revoked.Data.RevokedAtUtc, again.Data!.RevokedAtUtc);
        Assert.Equal("admin", again.Data.RevokedBy);

        Assert.Equal(
            DeviceAgentErrorCodes.DeviceNotFound,
            (await service.RevokeDeviceAsync(new string('0', 32), "admin")).ErrorCode);
    }

    // ------------------------------------------------------------ 改门店

    [Fact]
    public async Task 改门店_只改归属不动凭据_下一次取策略按新门店算_之后到的心跳不会把门店改回去()
    {
        await SeedCashierBuildAsync(20, new string('a', 64));
        await SeedCashierBuildAsync(21, new string('c', 64));
        var service = CreateService();
        var saved = await service.SavePolicyAsync(
            new DeviceAgentSavePolicyRequest
            {
                ExpectedPolicyVersion = 0,
                Document = new DeviceAgentPolicyDocument
                {
                    // 1012 是收银 App 的试点门店：按门店算出来的版本不同，正好看出归属有没有生效。
                    Cashier = new DeviceAgentCashierPolicy
                    {
                        Enabled = true,
                        TargetVersionCode = 20,
                        PilotVersionCode = 21,
                        PilotStoreCodes = ["1012"],
                    },
                },
            },
            "admin");
        Assert.True(saved.Success, saved.Message);

        var enrolled = await EnrollAsync(service);
        // 平板认证时读到的这一行还是旧门店；后面拿它写心跳，模拟「改门店之前就在路上的那次心跳」。
        var staleDevice = await service.AuthenticateAsync(enrolled.DeviceId, enrolled.DeviceKey);
        Assert.NotNull(staleDevice);
        Assert.Equal(20, CashierVersion(await service.GetDevicePolicyAsync(staleDevice!)));
        var beforeChange = (await service.GetDevicePolicyAsync(staleDevice!)).Data!;
        Assert.Equal(StoreCode, beforeChange.StoreCode);
        Assert.Equal("Test Store", beforeChange.StoreName);

        var changed = await service.ChangeDeviceStoreAsync(
            enrolled.DeviceId.ToUpperInvariant(),
            new DeviceAgentChangeStoreRequest { StoreCode = " 1012 " },
            "admin");
        Assert.True(changed.Success, changed.Message);
        Assert.Equal("1012", changed.Data!.StoreCode);

        // 凭据不变：平板照常认证，策略按新门店算（试点版 21）。
        var fresh = await service.AuthenticateAsync(enrolled.DeviceId, enrolled.DeviceKey);
        Assert.NotNull(fresh);
        Assert.Equal("1012", fresh!.StoreCode);
        Assert.Equal(21, CashierVersion(await service.GetDevicePolicyAsync(fresh)));
        // 策略里带着新门店号和名称，平板照它更新屏幕上显示的门店；改门店不升策略版本。
        var afterChange = (await service.GetDevicePolicyAsync(fresh)).Data!;
        Assert.Equal("1012", afterChange.StoreCode);
        Assert.Equal("Other Store", afterChange.StoreName);
        Assert.Equal(beforeChange.PolicyVersion, afterChange.PolicyVersion);
        // 门店被删后策略照常下发，只是不带名称（管家只显示门店号）。
        await _db.Updateable<Store>().SetColumns(item => item.IsDeleted == true).Where(item => item.StoreCode == "1012").ExecuteCommandAsync();
        var storeGone = (await service.GetDevicePolicyAsync(fresh)).Data!;
        Assert.Equal("1012", storeGone.StoreCode);
        Assert.Null(storeGone.StoreName);
        await _db.Updateable<Store>().SetColumns(item => item.IsDeleted == false).Where(item => item.StoreCode == "1012").ExecuteCommandAsync();

        // 心跳只写它带来的列：拿着旧门店那一行写心跳，门店仍是新的。
        Assert.True((await service.RecordHeartbeatAsync(staleDevice!, Json("{\"agentVersionCode\":2}"))).Success);
        var row = await _db.Queryable<DeviceAgentDevice>().SingleAsync(item => item.DeviceId == enrolled.DeviceId);
        Assert.Equal("1012", row.StoreCode);
        Assert.Equal(2, row.AgentVersionCode);

        // 改到它现在就在的门店：什么都不做，照样成功。
        var same = await service.ChangeDeviceStoreAsync(
            enrolled.DeviceId,
            new DeviceAgentChangeStoreRequest { StoreCode = "1012" },
            "admin");
        Assert.True(same.Success, same.Message);
        Assert.Equal("1012", same.Data!.StoreCode);
        Assert.Single((await service.ListDevicesAsync()).Data!, item => item.StoreCode == "1012");
    }

    [Fact]
    public async Task 改门店_设备或门店不存在_没选门店_已吊销_都被拒且不改库()
    {
        var service = CreateService();
        var enrolled = await EnrollAsync(service);
        var toOtherStore = new DeviceAgentChangeStoreRequest { StoreCode = "1012" };

        Assert.Equal(
            DeviceAgentErrorCodes.DeviceNotFound,
            (await service.ChangeDeviceStoreAsync(new string('0', 32), toOtherStore, "admin")).ErrorCode);
        Assert.Equal(
            DeviceAgentErrorCodes.DeviceNotFound,
            (await service.ChangeDeviceStoreAsync("not-a-device", toOtherStore, "admin")).ErrorCode);
        Assert.Equal(
            DeviceAgentErrorCodes.InvalidRequest,
            (await service.ChangeDeviceStoreAsync(enrolled.DeviceId, new DeviceAgentChangeStoreRequest { StoreCode = "  " }, "admin")).ErrorCode);
        Assert.Equal(
            DeviceAgentErrorCodes.InvalidRequest,
            (await service.ChangeDeviceStoreAsync(enrolled.DeviceId, null, "admin")).ErrorCode);
        Assert.Equal(
            DeviceAgentErrorCodes.StoreNotFound,
            (await service.ChangeDeviceStoreAsync(enrolled.DeviceId, new DeviceAgentChangeStoreRequest { StoreCode = "9999" }, "admin")).ErrorCode);

        // 已删除的门店也不能选。
        await _db.Updateable<Store>().SetColumns(item => item.IsDeleted == true).Where(item => item.StoreCode == "1012").ExecuteCommandAsync();
        Assert.Equal(
            DeviceAgentErrorCodes.StoreNotFound,
            (await service.ChangeDeviceStoreAsync(enrolled.DeviceId, toOtherStore, "admin")).ErrorCode);
        await _db.Updateable<Store>().SetColumns(item => item.IsDeleted == false).Where(item => item.StoreCode == "1012").ExecuteCommandAsync();

        // 吊销后的平板连不上总部，改门店没有意义。
        Assert.True((await service.RevokeDeviceAsync(enrolled.DeviceId, "admin")).Success);
        Assert.Equal(
            DeviceAgentErrorCodes.DeviceRevoked,
            (await service.ChangeDeviceStoreAsync(enrolled.DeviceId, toOtherStore, "admin")).ErrorCode);

        var row = await _db.Queryable<DeviceAgentDevice>().SingleAsync(item => item.DeviceId == enrolled.DeviceId);
        Assert.Equal(StoreCode, row.StoreCode);
    }

    [Fact]
    public async Task 管理端改门店_成功回200_设备或门店不存在回404_已吊销回409()
    {
        var service = CreateService();
        var enrolled = await EnrollAsync(service);
        var controller = new DeviceAgentAdminController(service)
        {
            ControllerContext = new ControllerContext { HttpContext = new DefaultHttpContext() },
        };

        Assert.IsType<NotFoundObjectResult>(
            await controller.ChangeDeviceStore(new string('0', 32), new DeviceAgentChangeStoreRequest { StoreCode = "1012" }));
        Assert.IsType<NotFoundObjectResult>(
            await controller.ChangeDeviceStore(enrolled.DeviceId, new DeviceAgentChangeStoreRequest { StoreCode = "9999" }));
        Assert.IsType<BadRequestObjectResult>(
            await controller.ChangeDeviceStore(enrolled.DeviceId, new DeviceAgentChangeStoreRequest()));
        Assert.IsType<OkObjectResult>(
            await controller.ChangeDeviceStore(enrolled.DeviceId, new DeviceAgentChangeStoreRequest { StoreCode = "1012" }));

        await service.RevokeDeviceAsync(enrolled.DeviceId, "admin");
        Assert.IsType<ConflictObjectResult>(
            await controller.ChangeDeviceStore(enrolled.DeviceId, new DeviceAgentChangeStoreRequest { StoreCode = StoreCode }));
    }

    private static long? CashierVersion(ApiResponse<DeviceAgentWirePolicy> policy)
    {
        Assert.True(policy.Success, policy.Message);
        return policy.Data!.Apps.SingleOrDefault(app => app.Package == DeviceAgentPackages.Cashier)?.VersionCode;
    }

    // ------------------------------------------------------------ 策略

    [Fact]
    public async Task 取策略_总部没保存过时明确回未配置_不发空策略()
    {
        var service = CreateService();
        var device = await AuthenticatedDeviceAsync(service);

        var policy = await service.GetDevicePolicyAsync(device);

        Assert.False(policy.Success);
        Assert.Equal(DeviceAgentErrorCodes.PolicyNotConfigured, policy.ErrorCode);
        var admin = await service.GetPolicyAsync();
        Assert.Equal(0, admin.Data!.PolicyVersion);
        Assert.False(admin.Data.Document.Cashier.Enabled);
        Assert.False(admin.Data.Document.Rustdesk.Enabled);
    }

    [Fact]
    public async Task 取策略_收银包按版本中心现查_试点门店拿试点版_RustDesk不带地址()
    {
        await SeedCashierBuildAsync(20, new string('A', 64));
        await SeedCashierBuildAsync(21, new string('c', 64));
        var service = CreateService();
        var saved = await service.SavePolicyAsync(
            new DeviceAgentSavePolicyRequest
            {
                ExpectedPolicyVersion = 0,
                Document = new DeviceAgentPolicyDocument
                {
                    Cashier = new DeviceAgentCashierPolicy
                    {
                        Enabled = true,
                        TargetVersionCode = 20,
                        PilotVersionCode = 21,
                        PilotStoreCodes = [" 1042 ", "1042"],
                        BlockUninstall = true,
                        RuntimePermissions = ["android.permission.CAMERA", "android.permission.CAMERA"],
                        // 跨午夜的时间段：晚上十点到次日凌晨一点。
                        UpgradeWindow = new DeviceAgentUpgradeWindowPolicy { Enabled = true, StartMinutes = 1320, EndMinutes = 60 },
                    },
                    Rustdesk = new DeviceAgentRustdeskPolicy { Enabled = true, BlockUninstall = true, ReinstallIfForeignInstaller = true },
                    SystemUpdate = new DeviceAgentSystemUpdatePolicy { Type = "Windowed", StartMinutes = 120, EndMinutes = 300 },
                    Restrictions = ["no_safe_boot", "no_add_user", "no_safe_boot"],
                },
            },
            "admin");
        Assert.True(saved.Success, saved.Message);
        Assert.Equal(1, saved.Data!.PolicyVersion);
        Assert.Empty(saved.Data.Problems);
        Assert.Equal(new[] { "1042" }, saved.Data.Document.Cashier.PilotStoreCodes);
        Assert.Equal(new[] { "android.permission.CAMERA" }, saved.Data.Document.Cashier.RuntimePermissions);
        Assert.Equal("windowed", saved.Data.Document.SystemUpdate.Type);

        var pilot = await service.GetDevicePolicyAsync(await AuthenticatedDeviceAsync(service, StoreCode));
        Assert.True(pilot.Success, pilot.Message);
        Assert.Equal(1, pilot.Data!.PolicyVersion);
        var cashier = Assert.Single(pilot.Data.Apps, app => app.Package == DeviceAgentPackages.Cashier);
        Assert.Equal(21, cashier.VersionCode);
        Assert.Equal(new string('c', 64), cashier.Sha256);
        Assert.Equal("https://downloads.example/pos-21.apk", cashier.Url);
        Assert.True(cashier.BlockUninstall);
        Assert.Equal(new[] { "android.permission.CAMERA" }, cashier.RuntimePermissions);
        // 收银 App 有本地数据，永远不下发「先卸再装」。
        Assert.False(cashier.ReinstallIfForeignInstaller);
        // 收银的时间段只挂在收银那一项上；RustDesk 没开自己的时间段就不受限。
        Assert.Equal(new DeviceAgentWireUpgradeWindow(1320, 60), cashier.UpgradeWindow);

        var rustdesk = Assert.Single(pilot.Data.Apps, app => app.Package == DeviceAgentPackages.Rustdesk);
        Assert.Equal(6707, rustdesk.VersionCode);
        Assert.Equal(RustdeskSha, rustdesk.Sha256);
        Assert.Null(rustdesk.Url);
        Assert.True(rustdesk.ReinstallIfForeignInstaller);
        Assert.Null(rustdesk.UpgradeWindow);
        Assert.Equal("windowed", pilot.Data.SystemUpdate.Type);
        Assert.Equal(120, pilot.Data.SystemUpdate.StartMinutes);
        Assert.Equal(300, pilot.Data.SystemUpdate.EndMinutes);
        Assert.Equal(new[] { "no_safe_boot", "no_add_user" }, pilot.Data.Restrictions);

        // 非试点门店拿全局版本；版本中心里的摘要是大写时下发统一转小写（管家按小写比）。
        var other = await service.GetDevicePolicyAsync(await AuthenticatedDeviceAsync(service, "1012"));
        var otherCashier = Assert.Single(other.Data!.Apps, app => app.Package == DeviceAgentPackages.Cashier);
        Assert.Equal(20, otherCashier.VersionCode);
        Assert.Equal(new string('a', 64), otherCashier.Sha256);
        // 时间段不分试点与否，全局版同样受限。
        Assert.Equal(new DeviceAgentWireUpgradeWindow(1320, 60), otherCashier.UpgradeWindow);
    }

    [Fact]
    public async Task RustDesk_试点门店装试点包_下载接口同口径_升级时间段随RustDesk下发()
    {
        var service = CreateService();
        DeviceAgentPolicyDocument Rustdesk(params string[] pilotStores) => new()
        {
            Rustdesk = new DeviceAgentRustdeskPolicy
            {
                Enabled = true,
                PilotStoreCodes = [.. pilotStores],
                UpgradeWindow = new DeviceAgentUpgradeWindowPolicy { Enabled = true, StartMinutes = 1320, EndMinutes = 60 },
            },
        };

        // 试点包没就绪时不许设试点门店；时间段规则与收银 App 一致。
        var noPilot = await service.SavePolicyAsync(
            new DeviceAgentSavePolicyRequest { ExpectedPolicyVersion = 0, Document = Rustdesk("1042") }, "admin");
        Assert.Equal(DeviceAgentErrorCodes.PolicyInvalid, noPilot.ErrorCode);
        _rustdesk.Pilot = FakeRustdeskArtifacts.PilotReady;
        var badWindow = Rustdesk("1042");
        badWindow.Rustdesk.UpgradeWindow = new DeviceAgentUpgradeWindowPolicy { Enabled = true, StartMinutes = 1320, EndMinutes = 1379 };
        Assert.Equal(
            DeviceAgentErrorCodes.PolicyInvalid,
            (await service.SavePolicyAsync(new DeviceAgentSavePolicyRequest { ExpectedPolicyVersion = 0, Document = badWindow }, "admin")).ErrorCode);
        Assert.Equal(
            DeviceAgentErrorCodes.PolicyInvalid,
            (await service.SavePolicyAsync(new DeviceAgentSavePolicyRequest { ExpectedPolicyVersion = 0, Document = Rustdesk("9999") }, "admin")).ErrorCode);

        var saved = await service.SavePolicyAsync(
            new DeviceAgentSavePolicyRequest { ExpectedPolicyVersion = 0, Document = Rustdesk(" 1042 ", "1042") }, "admin");
        Assert.True(saved.Success, saved.Message);
        Assert.Equal(new[] { "1042" }, saved.Data!.Document.Rustdesk.PilotStoreCodes);
        Assert.Empty(saved.Data.Problems);
        Assert.Equal(6707, saved.Data.AvailableRustdeskVersionCode);
        Assert.Equal(6708, saved.Data.AvailableRustdeskPilotVersionCode);

        var pilotDevice = await AuthenticatedDeviceAsync(service, StoreCode);
        var pilotApp = Assert.Single((await service.GetDevicePolicyAsync(pilotDevice)).Data!.Apps);
        Assert.Equal(6708, pilotApp.VersionCode);
        Assert.Equal(new string('e', 64), pilotApp.Sha256);
        Assert.Equal(new DeviceAgentWireUpgradeWindow(1320, 60), pilotApp.UpgradeWindow);
        Assert.Equal("/srv/rustdesk-hb8.apk", (await service.GetDeviceArtifactAsync(pilotDevice, DeviceAgentPackages.Rustdesk)).Data!.Path);

        var otherDevice = await AuthenticatedDeviceAsync(service, "1012");
        var otherApp = Assert.Single((await service.GetDevicePolicyAsync(otherDevice)).Data!.Apps);
        Assert.Equal(6707, otherApp.VersionCode);
        Assert.Equal(new DeviceAgentWireUpgradeWindow(1320, 60), otherApp.UpgradeWindow);
        Assert.Equal("/srv/rustdesk-hb7.apk", (await service.GetDeviceArtifactAsync(otherDevice, DeviceAgentPackages.Rustdesk)).Data!.Path);

        // 试点包后来被撤掉：试点门店退回正式包，策略仍完整，总部页面给出提示。
        _rustdesk.Pilot = null;
        Assert.Equal(6707, Assert.Single((await service.GetDevicePolicyAsync(pilotDevice)).Data!.Apps).VersionCode);
        Assert.Equal("/srv/rustdesk-hb7.apk", (await service.GetDeviceArtifactAsync(pilotDevice, DeviceAgentPackages.Rustdesk)).Data!.Path);
        Assert.Contains((await service.GetPolicyAsync()).Data!.Problems, problem => problem.Contains("试点安装包未就绪"));
    }

    [Fact]
    public void RustDesk_试点包不比正式包新时试点门店也装正式包()
    {
        var policy = new DeviceAgentRustdeskPolicy { Enabled = true, PilotStoreCodes = ["1042"] };
        var stable = FakeRustdeskArtifacts.Ready;
        var older = FakeRustdeskArtifacts.PilotReady with { VersionCode = stable.VersionCode };
        Assert.Same(stable, DeviceAgentService.PickRustdeskArtifact(policy, "1042", stable, older));
        Assert.Same(FakeRustdeskArtifacts.PilotReady, DeviceAgentService.PickRustdeskArtifact(policy, "1042", stable, FakeRustdeskArtifacts.PilotReady));
        Assert.Same(stable, DeviceAgentService.PickRustdeskArtifact(policy, "1012", stable, FakeRustdeskArtifacts.PilotReady));
        Assert.Same(stable, DeviceAgentService.PickRustdeskArtifact(policy, "1042", stable, null));
    }

    [Fact]
    public void 升级时间段_长度按跨午夜算_没启用或不完整时不下发()
    {
        Assert.Equal(60, DeviceAgentService.UpgradeWindowLength(1320, 1380));
        Assert.Equal(180, DeviceAgentService.UpgradeWindowLength(1320, 60));
        Assert.Equal(1439, DeviceAgentService.UpgradeWindowLength(1, 0));

        Assert.Equal(
            new DeviceAgentWireUpgradeWindow(1320, 60),
            DeviceAgentService.ToWireUpgradeWindow(new DeviceAgentUpgradeWindowPolicy { Enabled = true, StartMinutes = 1320, EndMinutes = 60 }));
        // 关着的时间段即使留着起止时间也不下发；正文里是 null（手改过）也不会抛。
        Assert.Null(DeviceAgentService.ToWireUpgradeWindow(new DeviceAgentUpgradeWindowPolicy { StartMinutes = 1320, EndMinutes = 60 }));
        Assert.Null(DeviceAgentService.ToWireUpgradeWindow(new DeviceAgentUpgradeWindowPolicy { Enabled = true, StartMinutes = 1320 }));
        Assert.Null(DeviceAgentService.ToWireUpgradeWindow(null));
    }

    [Fact]
    public void 试点门店取试点版与全局版里较大的_全局版超过试点版后不会被落在旧版()
    {
        var cashier = new DeviceAgentCashierPolicy
        {
            Enabled = true,
            TargetVersionCode = 20,
            PilotVersionCode = 21,
            PilotStoreCodes = ["1042"],
        };
        Assert.Equal(21, DeviceAgentService.ResolveCashierVersion(cashier, "1042"));
        Assert.Equal(20, DeviceAgentService.ResolveCashierVersion(cashier, "1012"));

        cashier.TargetVersionCode = 22;
        Assert.Equal(22, DeviceAgentService.ResolveCashierVersion(cashier, "1042"));

        // 只做试点、不设全局版本：非试点门店不管收银 App。
        cashier.TargetVersionCode = null;
        Assert.Equal(21, DeviceAgentService.ResolveCashierVersion(cashier, "1042"));
        Assert.Null(DeviceAgentService.ResolveCashierVersion(cashier, "1012"));

        cashier.Enabled = false;
        Assert.Null(DeviceAgentService.ResolveCashierVersion(cashier, "1042"));
    }

    [Fact]
    public async Task 取策略_安装包后来解析不出时整份不下发_管理端能看到原因()
    {
        await SeedCashierBuildAsync(20, new string('a', 64));
        var service = CreateService();
        var saved = await service.SavePolicyAsync(
            new DeviceAgentSavePolicyRequest
            {
                ExpectedPolicyVersion = 0,
                Document = new DeviceAgentPolicyDocument
                {
                    Cashier = new DeviceAgentCashierPolicy { Enabled = true, TargetVersionCode = 20 },
                    Rustdesk = new DeviceAgentRustdeskPolicy { Enabled = true },
                },
            },
            "admin");
        Assert.True(saved.Success, saved.Message);
        var device = await AuthenticatedDeviceAsync(service);
        Assert.True((await service.GetDevicePolicyAsync(device)).Success);

        // 服务器上的 RustDesk 包坏了：不能只发收银那一项。
        _rustdesk.Artifact = null;
        var withoutRustdesk = await service.GetDevicePolicyAsync(device);
        Assert.False(withoutRustdesk.Success);
        Assert.Equal(DeviceAgentErrorCodes.PolicyUnresolved, withoutRustdesk.ErrorCode);
        Assert.Null(withoutRustdesk.Data);
        _rustdesk.Artifact = FakeRustdeskArtifacts.Ready;

        // 钉住的收银包镜像状态变了（不再是可公开安装的包）。
        await _db.Updateable<MobileAppBuild>()
            .SetColumns(item => item.CosMirrorStatus == "failed")
            .Where(item => item.AppBuildVersion == "20")
            .ExecuteCommandAsync();
        var withoutCashier = await service.GetDevicePolicyAsync(device);
        Assert.Equal(DeviceAgentErrorCodes.PolicyUnresolved, withoutCashier.ErrorCode);

        var admin = await service.GetPolicyAsync();
        Assert.Equal(1, admin.Data!.PolicyVersion);
        Assert.Contains(admin.Data.Problems, problem => problem.Contains("versionCode 20", StringComparison.Ordinal));
    }

    [Fact]
    public async Task 取策略_管家自升级只发给明确选中的门店_排在最后_不带地址()
    {
        _agent.Artifact = FakeAgentArtifacts.Ready;
        var service = CreateService();
        var saved = await service.SavePolicyAsync(
            new DeviceAgentSavePolicyRequest
            {
                ExpectedPolicyVersion = 0,
                Document = new DeviceAgentPolicyDocument
                {
                    Rustdesk = new DeviceAgentRustdeskPolicy { Enabled = true },
                    Agent = new DeviceAgentSelfUpdatePolicy { Enabled = true, StoreCodes = [" 1042 ", "1042"] },
                },
            },
            "admin");
        Assert.True(saved.Success, saved.Message);
        Assert.Equal(new[] { "1042" }, saved.Data!.Document.Agent.StoreCodes);
        Assert.False(saved.Data.Document.Agent.AllStores);
        Assert.Equal(4, saved.Data.AvailableAgentVersionCode);
        Assert.Empty(saved.Data.Problems);

        var pilotDevice = await AuthenticatedDeviceAsync(service, StoreCode);
        var otherDevice = await AuthenticatedDeviceAsync(service, "1012");
        var pilot = await service.GetDevicePolicyAsync(pilotDevice);
        Assert.True(pilot.Success, pilot.Message);
        // 管家自己排在最后：它一升级进程就被结束，排前面会让同一轮里其它应用装不上。
        Assert.Equal(new[] { DeviceAgentPackages.Rustdesk, DeviceAgentPackages.Agent }, pilot.Data!.Apps.Select(app => app.Package));
        var agent = pilot.Data.Apps[^1];
        Assert.Equal(4, agent.VersionCode);
        Assert.Equal(AgentSha, agent.Sha256);
        Assert.Null(agent.Url);
        Assert.False(agent.BlockUninstall);
        Assert.False(agent.ReinstallIfForeignInstaller);
        Assert.Empty(agent.RuntimePermissions);

        var other = await service.GetDevicePolicyAsync(otherDevice);
        Assert.True(other.Success, other.Message);
        Assert.DoesNotContain(other.Data!.Apps, app => app.Package == DeviceAgentPackages.Agent);

        // 服务器上的管家包坏了：范围内的门店整份不下发，范围外的不受影响；管理端能看到原因。
        _agent.Artifact = null;
        Assert.Equal(DeviceAgentErrorCodes.PolicyUnresolved, (await service.GetDevicePolicyAsync(pilotDevice)).ErrorCode);
        Assert.True((await service.GetDevicePolicyAsync(otherDevice)).Success);
        var admin = await service.GetPolicyAsync();
        Assert.Null(admin.Data!.AvailableAgentVersionCode);
        Assert.Contains(admin.Data.Problems, problem => problem.Contains("设备管家安装包", StringComparison.Ordinal));
        _agent.Artifact = FakeAgentArtifacts.Ready;

        // 明确打开「全部门店」后，名单外的门店也升级。
        var widened = await service.SavePolicyAsync(
            new DeviceAgentSavePolicyRequest
            {
                ExpectedPolicyVersion = 1,
                Document = new DeviceAgentPolicyDocument
                {
                    Rustdesk = new DeviceAgentRustdeskPolicy { Enabled = true },
                    Agent = new DeviceAgentSelfUpdatePolicy { Enabled = true, AllStores = true },
                },
            },
            "admin");
        Assert.True(widened.Success, widened.Message);
        Assert.Contains(
            (await service.GetDevicePolicyAsync(otherDevice)).Data!.Apps,
            app => app.Package == DeviceAgentPackages.Agent);
    }

    [Fact]
    public void 管家自升级范围_名单留空不代表全部_门店号不分大小写()
    {
        var agent = new DeviceAgentSelfUpdatePolicy { Enabled = true };
        // 管家不能降级，误清空名单不应该变成全量推送。
        Assert.False(DeviceAgentService.IsAgentUpdateInScope(agent, "1042"));

        agent.StoreCodes = ["hb1042"];
        Assert.True(DeviceAgentService.IsAgentUpdateInScope(agent, "HB1042"));
        Assert.False(DeviceAgentService.IsAgentUpdateInScope(agent, "1012"));

        agent.AllStores = true;
        Assert.True(DeviceAgentService.IsAgentUpdateInScope(agent, "1012"));

        agent.Enabled = false;
        Assert.False(DeviceAgentService.IsAgentUpdateInScope(agent, "1012"));
    }

    [Fact]
    public async Task 取策略_加管家自升级之前保存的旧策略照常下发_按不启用处理()
    {
        _agent.Artifact = FakeAgentArtifacts.Ready;
        var service = CreateService();
        // 旧版主后台存下来的正文里没有 agent 这一项。
        await _db.Insertable(new DeviceAgentPolicy
        {
            PolicyVersion = 7,
            DocumentJson = """
                {"cashier":{"enabled":false,"targetVersionCode":null,"pilotVersionCode":null,"pilotStoreCodes":[],
                 "blockUninstall":false,"runtimePermissions":[]},
                 "rustdesk":{"enabled":true,"blockUninstall":false,"reinstallIfForeignInstaller":false},
                 "systemUpdate":{"type":"none","startMinutes":null,"endMinutes":null},"restrictions":[]}
                """,
            CreatedAt = _time.GetUtcNow().UtcDateTime,
            CreatedBy = "admin",
        }).ExecuteCommandAsync();

        var admin = await service.GetPolicyAsync();
        Assert.Equal(7, admin.Data!.PolicyVersion);
        Assert.False(admin.Data.Document.Agent.Enabled);
        Assert.False(admin.Data.Document.Agent.AllStores);
        Assert.Empty(admin.Data.Document.Agent.StoreCodes);
        // 旧正文里也没有收银 App 的升级时间段：按不限制处理。
        Assert.False(admin.Data.Document.Cashier.UpgradeWindow.Enabled);
        Assert.Null(admin.Data.Document.Cashier.UpgradeWindow.StartMinutes);
        // 旧正文里也没有屏幕这一项：关锁屏、插电常亮都按不管处理。
        Assert.False(admin.Data.Document.Screen.KeyguardDisabled);
        Assert.False(admin.Data.Document.Screen.StayOnWhilePluggedIn);
        // 旧正文里也没有锁机这一节：按默认值（不启用），其余字段是方案定下的推荐值，Web 打开就是这份。
        var kiosk = admin.Data.Document.Kiosk;
        Assert.False(kiosk.Enabled);
        Assert.False(kiosk.AllStores);
        Assert.Empty(kiosk.StoreCodes);
        Assert.Equal("full", kiosk.SettingsAccess);
        Assert.Equal(new[] { "systemInfo", "home", "overview", "powerMenu" }, kiosk.SystemUi);
        Assert.True(kiosk.AutoLaunchCashier);
        Assert.Equal(120, kiosk.EnrollGraceMinutes);
        Assert.False(kiosk.BlockDebugging);
        Assert.True(kiosk.Browser.Enabled);
        Assert.Equal("com.android.chrome", kiosk.Browser.PackageName);
        Assert.Equal(string.Empty, kiosk.Browser.StartUrl);
        Assert.Empty(kiosk.Browser.AllowedUrls);
        Assert.Equal(new[] { "com.android.systemui" }, kiosk.ExtraPackages);
        Assert.Empty(kiosk.MaintenancePackages);
        Assert.Empty(admin.Data.Problems);

        var wire = await service.GetDevicePolicyAsync(await AuthenticatedDeviceAsync(service));
        Assert.True(wire.Success, wire.Message);
        Assert.Equal(new[] { DeviceAgentPackages.Rustdesk }, wire.Data!.Apps.Select(app => app.Package));
        Assert.False(wire.Data.Screen.KeyguardDisabled);
        Assert.False(wire.Data.Screen.StayOnWhilePluggedIn);
        Assert.Equal("""{"enabled":false}""", WireJson(wire.Data.Kiosk));
    }

    [Fact]
    public async Task 保存策略_关锁屏与插电常亮原样保存_下发给管家_关掉后照样下发false()
    {
        var service = CreateService();
        var saved = await service.SavePolicyAsync(
            new DeviceAgentSavePolicyRequest
            {
                ExpectedPolicyVersion = 0,
                Document = new DeviceAgentPolicyDocument
                {
                    Screen = new DeviceAgentScreenPolicy { KeyguardDisabled = true, StayOnWhilePluggedIn = true },
                },
            },
            "admin");
        Assert.True(saved.Success, saved.Message);
        Assert.True(saved.Data!.Document.Screen.KeyguardDisabled);
        Assert.True(saved.Data.Document.Screen.StayOnWhilePluggedIn);

        var device = await AuthenticatedDeviceAsync(service);
        var wire = await service.GetDevicePolicyAsync(device);
        Assert.True(wire.Success, wire.Message);
        Assert.True(wire.Data!.Screen.KeyguardDisabled);
        Assert.True(wire.Data.Screen.StayOnWhilePluggedIn);

        // 关掉其中一项算改动、要升版；管家拿到 false 才会去恢复锁屏。
        var changed = await service.SavePolicyAsync(
            new DeviceAgentSavePolicyRequest
            {
                ExpectedPolicyVersion = 1,
                Document = new DeviceAgentPolicyDocument
                {
                    Screen = new DeviceAgentScreenPolicy { KeyguardDisabled = false, StayOnWhilePluggedIn = true },
                },
            },
            "admin");
        Assert.Equal(2, changed.Data!.PolicyVersion);
        var after = await service.GetDevicePolicyAsync(device);
        Assert.False(after.Data!.Screen.KeyguardDisabled);
        Assert.True(after.Data.Screen.StayOnWhilePluggedIn);

        // 提交时整段写成 null 也接受，按两项都不管保存。
        var nulled = await service.SavePolicyAsync(
            new DeviceAgentSavePolicyRequest
            {
                ExpectedPolicyVersion = 2,
                Document = new DeviceAgentPolicyDocument { Screen = null! },
            },
            "admin");
        Assert.True(nulled.Success, nulled.Message);
        Assert.False(nulled.Data!.Document.Screen.KeyguardDisabled);
        Assert.False(nulled.Data.Document.Screen.StayOnWhilePluggedIn);
    }

    [Fact]
    public async Task 保存策略_乐观锁_内容不变不升版_改了才加一()
    {
        await SeedCashierBuildAsync(20, new string('a', 64));
        var service = CreateService();
        DeviceAgentPolicyDocument Document(bool blockUninstall) =>
            new() { Cashier = new DeviceAgentCashierPolicy { Enabled = true, TargetVersionCode = 20, BlockUninstall = blockUninstall } };

        var missingVersion = await service.SavePolicyAsync(new DeviceAgentSavePolicyRequest { Document = Document(false) }, "admin");
        Assert.Equal(DeviceAgentErrorCodes.PolicyVersionRequired, missingVersion.ErrorCode);
        var staleFirst = await service.SavePolicyAsync(
            new DeviceAgentSavePolicyRequest { ExpectedPolicyVersion = 3, Document = Document(false) },
            "admin");
        Assert.Equal(DeviceAgentErrorCodes.PolicyVersionConflict, staleFirst.ErrorCode);
        Assert.Equal(0, await _db.Queryable<DeviceAgentPolicy>().CountAsync());

        var first = await service.SavePolicyAsync(
            new DeviceAgentSavePolicyRequest { ExpectedPolicyVersion = 0, Document = Document(false) },
            "alice");
        Assert.Equal(1, first.Data!.PolicyVersion);
        Assert.Equal("alice", first.Data.UpdatedBy);

        var same = await service.SavePolicyAsync(
            new DeviceAgentSavePolicyRequest { ExpectedPolicyVersion = 1, Document = Document(false) },
            "bob");
        Assert.True(same.Success, same.Message);
        Assert.Equal(1, same.Data!.PolicyVersion);
        Assert.Equal("alice", same.Data.UpdatedBy);

        var changed = await service.SavePolicyAsync(
            new DeviceAgentSavePolicyRequest { ExpectedPolicyVersion = 1, Document = Document(true) },
            "bob");
        Assert.Equal(2, changed.Data!.PolicyVersion);
        Assert.Equal("bob", changed.Data.UpdatedBy);
        Assert.True(changed.Data.Document.Cashier.BlockUninstall);

        // 另一个人拿着旧版本号来存。
        var stale = await service.SavePolicyAsync(
            new DeviceAgentSavePolicyRequest { ExpectedPolicyVersion = 1, Document = Document(false) },
            "carol");
        Assert.Equal(DeviceAgentErrorCodes.PolicyVersionConflict, stale.ErrorCode);
        var row = await _db.Queryable<DeviceAgentPolicy>().SingleAsync();
        Assert.Equal(2, row.PolicyVersion);
    }

    [Fact]
    public async Task 读取策略_带上可选的收银正式包_口径与保存校验一致()
    {
        await SeedCashierBuildAsync(20, new string('a', 64));
        // 同一个版本号出过两次包，只列一条。
        await SeedCashierBuildAsync(21, new string('b', 64));
        await SeedCashierBuildAsync(21, new string('c', 64));
        // 保存时会被拒的包不能出现在下拉里：别的 App、别的档位、镜像没成功、校验值不合法。
        await SeedCashierBuildAsync(30, new string('a', 64), appKey: MobileAppKeys.Mobile);
        await SeedCashierBuildAsync(31, new string('a', 64), profile: "preview");
        await SeedCashierBuildAsync(32, new string('a', 64), mirrorStatus: "pending");
        await SeedCashierBuildAsync(33, new string('z', 64));
        var service = CreateService();

        // 还没保存过策略时也要给：第一次填策略就得有得选。
        var empty = await service.GetPolicyAsync();
        Assert.Equal(0, empty.Data!.PolicyVersion);
        Assert.Equal(new long[] { 21, 20 }, empty.Data.AvailableCashierBuilds.Select(build => build.VersionCode));
        Assert.All(empty.Data.AvailableCashierBuilds, build => Assert.Equal("1.0.0", build.AppVersion));
        Assert.All(empty.Data.AvailableCashierBuilds, build => Assert.Equal(DateTimeKind.Utc, build.CompletedAtUtc!.Value.Kind));

        var saved = await service.SavePolicyAsync(
            new DeviceAgentSavePolicyRequest
            {
                ExpectedPolicyVersion = 0,
                Document = new DeviceAgentPolicyDocument
                {
                    Cashier = new DeviceAgentCashierPolicy { Enabled = true, TargetVersionCode = 21 },
                },
            },
            "admin");
        Assert.True(saved.Success, saved.Message);
        Assert.Equal(new long[] { 21, 20 }, saved.Data!.AvailableCashierBuilds.Select(build => build.VersionCode));
    }

    [Fact]
    public async Task 保存策略_管家不会接受或服务端解析不出的内容一律拒收()
    {
        await SeedCashierBuildAsync(20, new string('a', 64));
        // 同一个版本号但不是收银正式包的构建都不算数：别的 App、别的档位、镜像没成功。
        await SeedCashierBuildAsync(30, new string('a', 64), appKey: MobileAppKeys.Mobile);
        await SeedCashierBuildAsync(31, new string('a', 64), profile: "preview");
        await SeedCashierBuildAsync(32, new string('a', 64), mirrorStatus: "pending");
        await SeedCashierBuildAsync(33, new string('z', 64));
        var service = CreateService();
        _rustdesk.Artifact = null;
        // 管家包是就绪的：下面「没选范围」「门店不存在」两条必须是被范围校验本身拦下的。
        _agent.Artifact = FakeAgentArtifacts.Ready;

        DeviceAgentPolicyDocument Cashier(Action<DeviceAgentCashierPolicy> change)
        {
            var cashier = new DeviceAgentCashierPolicy { Enabled = true, TargetVersionCode = 20 };
            change(cashier);
            return new DeviceAgentPolicyDocument { Cashier = cashier };
        }

        var rejected = new (string Name, DeviceAgentPolicyDocument Document)[]
        {
            ("启用但没给版本", Cashier(cashier => cashier.TargetVersionCode = null)),
            ("版本号不是正整数", Cashier(cashier => cashier.TargetVersionCode = 0)),
            ("版本中心没有这个版本", Cashier(cashier => cashier.TargetVersionCode = 99)),
            ("别的 App 的包", Cashier(cashier => cashier.TargetVersionCode = 30)),
            ("不是正式档位", Cashier(cashier => cashier.TargetVersionCode = 31)),
            ("镜像没成功", Cashier(cashier => cashier.TargetVersionCode = 32)),
            ("摘要不是十六进制", Cashier(cashier => cashier.TargetVersionCode = 33)),
            ("试点只填了版本", Cashier(cashier => cashier.PilotVersionCode = 20)),
            ("试点只填了门店", Cashier(cashier => cashier.PilotStoreCodes = ["1042"])),
            ("试点门店不存在", Cashier(cashier => { cashier.PilotVersionCode = 20; cashier.PilotStoreCodes = ["9999"]; })),
            ("权限名不合法", Cashier(cashier => cashier.RuntimePermissions = ["CAMERA"])),
            ("升级时间段开了但没填", Cashier(cashier => cashier.UpgradeWindow = new DeviceAgentUpgradeWindowPolicy { Enabled = true })),
            ("升级时间段缺一端", Cashier(cashier => cashier.UpgradeWindow = new DeviceAgentUpgradeWindowPolicy { Enabled = true, StartMinutes = 1320 })),
            ("升级时间段首尾相同", Cashier(cashier => cashier.UpgradeWindow = new DeviceAgentUpgradeWindowPolicy { Enabled = true, StartMinutes = 1320, EndMinutes = 1320 })),
            ("升级时间段越界", Cashier(cashier => cashier.UpgradeWindow = new DeviceAgentUpgradeWindowPolicy { Enabled = true, StartMinutes = 1320, EndMinutes = 1440 })),
            ("升级时间段太短", Cashier(cashier => cashier.UpgradeWindow = new DeviceAgentUpgradeWindowPolicy { Enabled = true, StartMinutes = 1320, EndMinutes = 1379 })),
            // 跨午夜的短时间段：23:30 到 00:10 只有 40 分钟。
            ("跨午夜的升级时间段太短", Cashier(cashier => cashier.UpgradeWindow = new DeviceAgentUpgradeWindowPolicy { Enabled = true, StartMinutes = 1410, EndMinutes = 10 })),
            ("RustDesk 包未就绪", new DeviceAgentPolicyDocument { Rustdesk = new DeviceAgentRustdeskPolicy { Enabled = true } }),
            ("管家自升级没选范围", new DeviceAgentPolicyDocument { Agent = new DeviceAgentSelfUpdatePolicy { Enabled = true } }),
            ("管家升级范围里的门店不存在", new DeviceAgentPolicyDocument { Agent = new DeviceAgentSelfUpdatePolicy { StoreCodes = ["9999"] } }),
            ("不认识的系统更新方式", new DeviceAgentPolicyDocument { SystemUpdate = new DeviceAgentSystemUpdatePolicy { Type = "weekly" } }),
            ("时间窗缺一端", new DeviceAgentPolicyDocument { SystemUpdate = new DeviceAgentSystemUpdatePolicy { Type = "windowed", StartMinutes = 120 } }),
            ("时间窗首尾相同", new DeviceAgentPolicyDocument { SystemUpdate = new DeviceAgentSystemUpdatePolicy { Type = "windowed", StartMinutes = 120, EndMinutes = 120 } }),
            ("时间窗越界", new DeviceAgentPolicyDocument { SystemUpdate = new DeviceAgentSystemUpdatePolicy { Type = "windowed", StartMinutes = 0, EndMinutes = 1440 } }),
            // 一期不允许由策略关调试功能，管家端也会拒；在总部这一侧就挡住。
            ("关调试功能", new DeviceAgentPolicyDocument { Restrictions = ["no_debugging_features"] }),
            ("不认识的限制", new DeviceAgentPolicyDocument { Restrictions = ["no_bluetooth"] }),
        };
        foreach (var (name, document) in rejected)
        {
            var result = await service.SavePolicyAsync(
                new DeviceAgentSavePolicyRequest { ExpectedPolicyVersion = 0, Document = document },
                "admin");
            Assert.False(result.Success, name);
            Assert.Equal(DeviceAgentErrorCodes.PolicyInvalid, result.ErrorCode);
        }

        Assert.Equal(
            DeviceAgentErrorCodes.InvalidRequest,
            (await service.SavePolicyAsync(new DeviceAgentSavePolicyRequest { ExpectedPolicyVersion = 0 }, "admin")).ErrorCode);
        // 服务器上没有管家安装包时不能启用管家自升级。
        _agent.Artifact = null;
        var withoutAgentArtifact = await service.SavePolicyAsync(
            new DeviceAgentSavePolicyRequest
            {
                ExpectedPolicyVersion = 0,
                Document = new DeviceAgentPolicyDocument
                {
                    Agent = new DeviceAgentSelfUpdatePolicy { Enabled = true, AllStores = true },
                },
            },
            "admin");
        Assert.Equal(DeviceAgentErrorCodes.PolicyInvalid, withoutAgentArtifact.ErrorCode);
        Assert.Equal(0, await _db.Queryable<DeviceAgentPolicy>().CountAsync());

        // 全部关掉是合法策略（管家什么都不装），非 windowed 时不保留时间窗。
        var empty = await service.SavePolicyAsync(
            new DeviceAgentSavePolicyRequest
            {
                ExpectedPolicyVersion = 0,
                Document = new DeviceAgentPolicyDocument
                {
                    // 升级时间段关着时，带上来的起止时间（哪怕不合法）不保留也不报错。
                    Cashier = new DeviceAgentCashierPolicy
                    {
                        UpgradeWindow = new DeviceAgentUpgradeWindowPolicy { StartMinutes = 5, EndMinutes = 5 },
                    },
                    SystemUpdate = new DeviceAgentSystemUpdatePolicy { Type = "postpone", StartMinutes = 1, EndMinutes = 2 },
                },
            },
            "admin");
        Assert.True(empty.Success, empty.Message);
        Assert.Equal("postpone", empty.Data!.Document.SystemUpdate.Type);
        Assert.Null(empty.Data.Document.SystemUpdate.StartMinutes);
        Assert.Null(empty.Data.Document.SystemUpdate.EndMinutes);
        Assert.False(empty.Data.Document.Cashier.UpgradeWindow.Enabled);
        Assert.Null(empty.Data.Document.Cashier.UpgradeWindow.StartMinutes);
        Assert.Null(empty.Data.Document.Cashier.UpgradeWindow.EndMinutes);
        var wire = await service.GetDevicePolicyAsync(await AuthenticatedDeviceAsync(service));
        Assert.True(wire.Success, wire.Message);
        Assert.Empty(wire.Data!.Apps);
    }

    [Fact]
    public void 下发给管家的JSON字段名与管家解析器一致()
    {
        // 主后台全局用 camelCase；这里用同样的命名策略序列化，逐个核对管家 PolicyParser 取的名字。
        var json = JsonSerializer.Serialize(
            new DeviceAgentWirePolicy
            {
                PolicyVersion = 3,
                StoreCode = "1042",
                Apps =
                [
                    new DeviceAgentWireApp
                    {
                        Package = DeviceAgentPackages.Cashier,
                        VersionCode = 20,
                        Sha256 = new string('a', 64),
                        Url = "https://example/pos.apk",
                        BlockUninstall = true,
                        RuntimePermissions = ["android.permission.CAMERA"],
                        ReinstallIfForeignInstaller = false,
                        UpgradeWindow = new DeviceAgentWireUpgradeWindow(1320, 60),
                    },
                    new DeviceAgentWireApp { Package = DeviceAgentPackages.Rustdesk, VersionCode = 6707, Sha256 = new string('b', 64) },
                ],
                SystemUpdate = new DeviceAgentSystemUpdatePolicy { Type = "windowed", StartMinutes = 120, EndMinutes = 300 },
                Restrictions = ["no_safe_boot"],
                Screen = new DeviceAgentScreenPolicy { KeyguardDisabled = true, StayOnWhilePluggedIn = false },
                Kiosk = new DeviceAgentWireKioskPolicy
                {
                    Enabled = true,
                    NotBeforeMs = 0,
                    SettingsAccess = "full",
                    SystemUi = ["systemInfo", "home", "powerMenu"],
                    AutoLaunchCashier = true,
                    BlockDebugging = true,
                    Browser = new DeviceAgentWireKioskBrowser
                    {
                        Enabled = true,
                        PackageName = "com.android.chrome",
                        StartUrl = string.Empty,
                        AllowedUrls = [],
                    },
                    ExtraPackages = ["com.android.systemui"],
                    MaintenancePackages = [],
                },
            },
            new JsonSerializerOptions(JsonSerializerDefaults.Web));
        using var document = JsonDocument.Parse(json);
        var root = document.RootElement;

        Assert.Equal(3, root.GetProperty("policyVersion").GetInt64());
        Assert.Equal("1042", root.GetProperty("storeCode").GetString());
        var app = root.GetProperty("apps")[0];
        Assert.Equal("com.hbweb.posipad", app.GetProperty("package").GetString());
        Assert.Equal(20, app.GetProperty("versionCode").GetInt64());
        Assert.Equal(64, app.GetProperty("sha256").GetString()!.Length);
        Assert.Equal("https://example/pos.apk", app.GetProperty("url").GetString());
        Assert.True(app.GetProperty("blockUninstall").GetBoolean());
        Assert.Equal("android.permission.CAMERA", app.GetProperty("runtimePermissions")[0].GetString());
        Assert.False(app.GetProperty("reinstallIfForeignInstaller").GetBoolean());
        var upgradeWindow = app.GetProperty("upgradeWindow");
        Assert.Equal(1320, upgradeWindow.GetProperty("startMinutes").GetInt32());
        Assert.Equal(60, upgradeWindow.GetProperty("endMinutes").GetInt32());
        // 没有限制时是 JSON null（或不带），管家两种都按「不限制」处理；绝不能是别的形状——管家读不懂会暂停升级。
        var unrestricted = root.GetProperty("apps")[1];
        Assert.True(
            !unrestricted.TryGetProperty("upgradeWindow", out var noWindow) || noWindow.ValueKind == JsonValueKind.Null);
        var systemUpdate = root.GetProperty("systemUpdate");
        Assert.Equal("windowed", systemUpdate.GetProperty("type").GetString());
        Assert.Equal(120, systemUpdate.GetProperty("startMinutes").GetInt32());
        Assert.Equal(300, systemUpdate.GetProperty("endMinutes").GetInt32());
        Assert.Equal("no_safe_boot", root.GetProperty("restrictions")[0].GetString());
        var screen = root.GetProperty("screen");
        Assert.True(screen.GetProperty("keyguardDisabled").GetBoolean());
        Assert.False(screen.GetProperty("stayOnWhilePluggedIn").GetBoolean());
        // 锁机一节的字段名与方案「下发给管家的策略」逐字一致，管家按名字取。
        var kiosk = root.GetProperty("kiosk");
        Assert.Equal(
            new[]
            {
                "autoLaunchCashier", "blockDebugging", "browser", "enabled", "extraPackages", "maintenancePackages",
                "notBeforeMs", "settingsAccess", "systemUi",
            },
            kiosk.EnumerateObject().Select(property => property.Name).Order(StringComparer.Ordinal));
        Assert.Equal(
            new[] { "allowedUrls", "enabled", "packageName", "startUrl" },
            kiosk.GetProperty("browser").EnumerateObject().Select(property => property.Name).Order(StringComparer.Ordinal));
        Assert.Equal(JsonValueKind.True, kiosk.GetProperty("enabled").ValueKind);
        Assert.Equal(0, kiosk.GetProperty("notBeforeMs").GetInt64());
        Assert.Equal("full", kiosk.GetProperty("settingsAccess").GetString());
        Assert.Equal("home", kiosk.GetProperty("systemUi")[1].GetString());
        Assert.Equal(string.Empty, kiosk.GetProperty("browser").GetProperty("startUrl").GetString());
        Assert.Equal("com.android.systemui", kiosk.GetProperty("extraPackages")[0].GetString());

        // 包名与管家里写死的白名单一致。
        Assert.Equal("com.hbweb.deviceagent", DeviceAgentPackages.Agent);
        Assert.Equal("com.hbweb.rustdesk", DeviceAgentPackages.Rustdesk);
        Assert.Equal(RemoteMaintenanceService.AndroidRustdeskPackageName, DeviceAgentPackages.Rustdesk);
    }

    // ------------------------------------------------------------ 心跳、列表、安装包

    [Fact]
    public async Task 心跳_更新设备现状并保留原文_不可信字段截断或跳过_不会把刚发生的吊销盖掉()
    {
        var service = CreateService();
        var enrolled = await EnrollAsync(service);
        var device = (await service.AuthenticateAsync(enrolled.DeviceId, enrolled.DeviceKey))!;

        // 认证之后、写心跳之前，总部把这台吊销了。
        await service.RevokeDeviceAsync(enrolled.DeviceId, "admin");
        _time.Advance(TimeSpan.FromSeconds(1));
        var longModel = new string('M', 200);
        var heartbeat = Json($$"""
            {"agentVersionCode":4,"agentVersionName":"0.1.1","isDeviceOwner":false,"appliedPolicyVersion":7,
             "androidRelease":"16","sdkInt":"三十六","securityPatch":"2026-11-01","manufacturer":123,
             "model":"{{longModel}}","serialNumber":null,
             "apps":[{"package":"com.hbweb.posipad","installedVersionCode":20,"installerPackage":"com.hbweb.deviceagent",
                      "targetVersionCode":21,"lastOutcome":"BLOCKED","lastDetail":"Play Protect","failures":1,"nextAttemptAtMs":5}],
             "policyProblems":["kiosk：这一版管家还不支持锁机，已忽略"],"sentAtMs":2}
            """);

        var recorded = await service.RecordHeartbeatAsync(device, heartbeat);

        Assert.True(recorded.Success, recorded.Message);
        Assert.Equal(_time.GetUtcNow().UtcDateTime, recorded.Data!.ReceivedAtUtc);
        var row = await _db.Queryable<DeviceAgentDevice>().SingleAsync();
        Assert.Equal(4L, row.AgentVersionCode);
        Assert.Equal("0.1.1", row.AgentVersionName);
        Assert.False(row.IsDeviceOwner);
        Assert.Equal(7L, row.AppliedPolicyVersion);
        Assert.Equal(new string('M', 80), row.Model);
        // 类型不对的字段跳过，保留登记时的值。
        Assert.Equal("LENOVO", row.Manufacturer);
        Assert.Equal(36, row.SdkInt);
        Assert.Equal("HA1ABCDE", row.SerialNumber);
        Assert.NotNull(row.RevokedAtUtc);
        Assert.Equal("admin", row.RevokedBy);

        var listed = Assert.Single((await service.ListDevicesAsync()).Data!);
        Assert.Equal(enrolled.DeviceId, listed.DeviceId);
        Assert.Equal(DateTimeKind.Utc, listed.EnrolledAtUtc.Kind);
        Assert.Equal(DateTimeKind.Utc, listed.LastHeartbeatAtUtc!.Value.Kind);
        var app = listed.LastHeartbeat!.Value.GetProperty("apps")[0];
        Assert.Equal("BLOCKED", app.GetProperty("lastOutcome").GetString());
        Assert.Equal(21, app.GetProperty("targetVersionCode").GetInt64());

        var notObject = await service.RecordHeartbeatAsync(device, Json("[1,2]"));
        Assert.Equal(DeviceAgentErrorCodes.InvalidRequest, notObject.ErrorCode);
    }

    [Fact]
    public void 安装包接口只发公司版RustDesk和管家自己_未就绪时没有()
    {
        var service = CreateService();

        var rustdesk = service.GetArtifact(DeviceAgentPackages.Rustdesk);
        Assert.True(rustdesk.Success, rustdesk.Message);
        Assert.Equal("/srv/rustdesk-hb7.apk", rustdesk.Data!.Path);
        Assert.Equal("rustdesk-hb7.apk", rustdesk.Data.FileName);
        Assert.Equal(30_000_000L, rustdesk.Data.SizeBytes);

        foreach (var other in new string?[] { DeviceAgentPackages.Cashier, "com.hbweb.deviceagent", "com.carriez.flutter_hbb", "", null })
        {
            Assert.Equal(DeviceAgentErrorCodes.ArtifactNotFound, service.GetArtifact(other).ErrorCode);
        }

        _rustdesk.Artifact = null;
        Assert.Equal(DeviceAgentErrorCodes.ArtifactNotFound, service.GetArtifact(DeviceAgentPackages.Rustdesk).ErrorCode);

        // 管家自己的包：服务器上配好了才发（上面那一轮没配，所以没有）。
        _agent.Artifact = FakeAgentArtifacts.Ready;
        var agent = service.GetArtifact(DeviceAgentPackages.Agent);
        Assert.True(agent.Success, agent.Message);
        Assert.Equal("/srv/hb-device-agent-4.apk", agent.Data!.Path);
        Assert.Equal("hb-device-agent-4.apk", agent.Data.FileName);
        Assert.Equal(5_000_000L, agent.Data.SizeBytes);
        Assert.Equal(AgentSha, agent.Data.Sha256);
    }

    [Fact]
    public void 管家安装包配置_文件与配置对得上才算就绪()
    {
        var directory = Path.Combine(Path.GetTempPath(), $"device-agent-artifact-{Guid.NewGuid():N}");
        Directory.CreateDirectory(directory);
        try
        {
            var bytes = "not-a-real-apk"u8.ToArray();
            File.WriteAllBytes(Path.Combine(directory, "agent.apk"), bytes);
            var sha256 = Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(bytes));

            DeviceAgentSelfArtifact? Get(Action<DeviceAgentSelfArtifactOptions>? change = null, string? root = null)
            {
                var artifact = new DeviceAgentSelfArtifactOptions
                {
                    VersionCode = 4,
                    FileName = " hb-device-agent-4.apk ",
                    Path = "agent.apk",
                    Sha256 = sha256,
                    SizeBytes = bytes.Length,
                };
                change?.Invoke(artifact);
                return new ConfiguredDeviceAgentSelfArtifactProvider(
                    Options.Create(new DeviceAgentOptions { ArtifactRootPath = root ?? directory, AgentArtifact = artifact })).Get();
            }

            var ready = Get();
            Assert.NotNull(ready);
            Assert.Equal(4, ready!.VersionCode);
            // 下发给管家的摘要统一小写（管家按小写比）。
            Assert.Equal(sha256.ToLowerInvariant(), ready.Sha256);
            Assert.Equal("hb-device-agent-4.apk", ready.FileName);
            Assert.Equal(bytes.Length, ready.SizeBytes);
            Assert.Equal(Path.GetFullPath(Path.Combine(directory, "agent.apk")), ready.Path);
            // 绝对路径不看根目录。
            Assert.NotNull(Get(artifact => artifact.Path = Path.Combine(directory, "agent.apk"), root: "/nonexistent"));

            Assert.Null(Get(artifact => artifact.VersionCode = 0));
            Assert.Null(Get(artifact => artifact.FileName = " "));
            Assert.Null(Get(artifact => artifact.Path = "missing.apk"));
            Assert.Null(Get(artifact => artifact.SizeBytes = bytes.Length + 1));
            Assert.Null(Get(artifact => artifact.Sha256 = new string('0', 64)));
            Assert.Null(Get(artifact => artifact.Sha256 = "xyz"));
            Assert.Null(new ConfiguredDeviceAgentSelfArtifactProvider(Options.Create(new DeviceAgentOptions())).Get());

            // 同一个提供者：文件被换掉后不能继续凭上一次的校验结果放行。
            var provider = new ConfiguredDeviceAgentSelfArtifactProvider(Options.Create(new DeviceAgentOptions
            {
                ArtifactRootPath = directory,
                AgentArtifact = new DeviceAgentSelfArtifactOptions
                {
                    VersionCode = 4,
                    FileName = "hb-device-agent-4.apk",
                    Path = "agent.apk",
                    Sha256 = sha256,
                    SizeBytes = bytes.Length,
                },
            }));
            Assert.NotNull(provider.Get());
            var tampered = (byte[])bytes.Clone();
            tampered[0] ^= 0xFF;
            File.WriteAllBytes(Path.Combine(directory, "agent.apk"), tampered);
            File.SetLastWriteTimeUtc(Path.Combine(directory, "agent.apk"), DateTime.UtcNow.AddMinutes(5));
            Assert.Null(provider.Get());
        }
        finally
        {
            Directory.Delete(directory, recursive: true);
        }
    }

    /// <summary>
    /// 生产 compose 里的管家安装包映射。服务器 .env 一项都没写时必须照常绑定并判成「没放安装包」
    /// （数字项的默认值写成空字符串会让整节配置读取失败，主后台起不来）；写全了要能和磁盘上的文件对上。
    /// </summary>
    [Fact]
    public void 管家安装包配置_生产compose的映射_不写按没放处理_写全能就绪()
    {
        var notConfigured = BindComposeDeviceAgent(new Dictionary<string, string>());
        Assert.Equal("/app/App_Data/RemoteMaintenance/artifacts", notConfigured.ArtifactRootPath);
        Assert.Null(new ConfiguredDeviceAgentSelfArtifactProvider(Options.Create(notConfigured)).Get());

        // 安装包目录复用公司版 RustDesk 那个只读挂载，不另开挂载点。
        var compose = File.ReadAllText(Path.Combine(FindRepoRoot(), "services/backend/docker-compose.yml"));
        Assert.Contains(":/app/App_Data/RemoteMaintenance/artifacts:ro", compose);

        var directory = Path.Combine(Path.GetTempPath(), $"device-agent-compose-{Guid.NewGuid():N}");
        Directory.CreateDirectory(directory);
        try
        {
            var bytes = "not-a-real-apk"u8.ToArray();
            File.WriteAllBytes(Path.Combine(directory, "hb-device-agent-2.apk"), bytes);
            var sha256 = Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(bytes)).ToLowerInvariant();

            var configured = BindComposeDeviceAgent(new Dictionary<string, string>
            {
                ["DEVICE_AGENT_APK_VERSION_CODE"] = "2",
                ["DEVICE_AGENT_APK_FILE"] = "hb-device-agent-2.apk",
                ["DEVICE_AGENT_APK_SHA256"] = sha256,
                ["DEVICE_AGENT_APK_SIZE"] = bytes.Length.ToString(System.Globalization.CultureInfo.InvariantCulture),
            });
            Assert.Equal(2, configured.AgentArtifact!.VersionCode);
            Assert.Equal("hb-device-agent-2.apk", configured.AgentArtifact.FileName);
            // 文件名与相对路径取同一个变量：安装包就放在 artifacts 目录的第一层。
            Assert.Equal("hb-device-agent-2.apk", configured.AgentArtifact.Path);

            configured.ArtifactRootPath = directory;
            var ready = new ConfiguredDeviceAgentSelfArtifactProvider(Options.Create(configured)).Get();
            Assert.NotNull(ready);
            Assert.Equal(2, ready!.VersionCode);
            Assert.Equal(sha256, ready.Sha256);
        }
        finally
        {
            Directory.Delete(directory, recursive: true);
        }
    }

    /// <summary>
    /// 按 docker compose 的 ${变量:-默认值} 规则（未设置或为空都取默认值）展开主后台 compose 里的 DeviceAgent 环境变量，
    /// 再按 Program.cs 用的节名做配置绑定。compose 没有 env_file，只有显式映射的变量才会进容器。
    /// </summary>
    private static DeviceAgentOptions BindComposeDeviceAgent(IReadOnlyDictionary<string, string> serverEnv)
    {
        var compose = File.ReadAllText(Path.Combine(FindRepoRoot(), "services/backend/docker-compose.yml"));
        var values = System.Text.RegularExpressions.Regex
            .Matches(compose, @"^\s*- (DeviceAgent__\w+)=(.*?)\s*$", System.Text.RegularExpressions.RegexOptions.Multiline)
            .ToDictionary(
                line => line.Groups[1].Value.Replace("__", ":"),
                line => (string?)System.Text.RegularExpressions.Regex.Replace(line.Groups[2].Value, @"\$\{(\w+):-([^}]*)\}",
                    variable => serverEnv.TryGetValue(variable.Groups[1].Value, out var set) && set.Length > 0
                        ? set
                        : variable.Groups[2].Value));
        Assert.NotEmpty(values);
        return new Microsoft.Extensions.Configuration.ConfigurationBuilder().AddInMemoryCollection(values).Build()
            .GetSection(DeviceAgentOptions.SectionName).Get<DeviceAgentOptions>()!;
    }

    private static string FindRepoRoot()
    {
        var directory = new DirectoryInfo(AppContext.BaseDirectory);
        while (directory is not null)
        {
            if (File.Exists(Path.Combine(directory.FullName, "services/backend/BlazorApp.Api/Program.cs")))
                return directory.FullName;
            directory = directory.Parent;
        }

        throw new DirectoryNotFoundException("找不到仓库根目录");
    }

    // ------------------------------------------------------------ 控制器

    [Fact]
    public async Task 管家接口_没有或错误的本机凭据一律401_正确凭据能取到策略状态()
    {
        var service = CreateService();
        var enrolled = await EnrollAsync(service);

        var anonymous = CreateController(service);
        Assert.IsType<UnauthorizedObjectResult>(await anonymous.GetPolicy());
        Assert.IsType<UnauthorizedObjectResult>(await anonymous.Heartbeat(Json("{}")));
        Assert.IsType<UnauthorizedObjectResult>(await anonymous.DownloadArtifact(DeviceAgentPackages.Rustdesk));
        Assert.Equal("no-store", anonymous.Response.Headers.CacheControl.ToString());

        var wrongKey = CreateController(service, enrolled.DeviceId, "wrong-key-wrong-key-wrong-key");
        Assert.IsType<UnauthorizedObjectResult>(await wrongKey.GetPolicy());

        var authenticated = CreateController(service, enrolled.DeviceId, enrolled.DeviceKey);
        // 还没配置策略：404，管家当失败处理、什么都不做。
        var notConfigured = Assert.IsType<NotFoundObjectResult>(await authenticated.GetPolicy());
        Assert.Equal(StatusCodes.Status404NotFound, notConfigured.StatusCode);
        Assert.IsType<OkObjectResult>(await authenticated.Heartbeat(Json("""{"agentVersionCode":3}""")));
        var file = Assert.IsType<PhysicalFileResult>(await authenticated.DownloadArtifact(DeviceAgentPackages.Rustdesk));
        Assert.True(file.EnableRangeProcessing);
        Assert.Equal("application/vnd.android.package-archive", file.ContentType);
        Assert.IsType<NotFoundObjectResult>(await authenticated.DownloadArtifact(DeviceAgentPackages.Cashier));

        // 策略解析不出安装包：503，同样让管家沿用上一份。
        await SeedCashierBuildAsync(20, new string('a', 64));
        await service.SavePolicyAsync(
            new DeviceAgentSavePolicyRequest
            {
                ExpectedPolicyVersion = 0,
                Document = new DeviceAgentPolicyDocument { Rustdesk = new DeviceAgentRustdeskPolicy { Enabled = true } },
            },
            "admin");
        Assert.IsType<OkObjectResult>(await authenticated.GetPolicy());
        _rustdesk.Artifact = null;
        var unresolved = Assert.IsType<ObjectResult>(await authenticated.GetPolicy());
        Assert.Equal(StatusCodes.Status503ServiceUnavailable, unresolved.StatusCode);
    }

    [Fact]
    public void 扫码开通下载_不带任何凭据也能下管家_没放包回404_地址与二维码里的一致()
    {
        var service = CreateService();
        // 开机向导手里没有凭据：这个地址不看请求头。没放包时 404。
        var missing = CreateController(service);
        Assert.IsType<NotFoundObjectResult>(missing.DownloadProvisioningAgent());
        Assert.Equal("no-store", missing.Response.Headers.CacheControl.ToString());

        _agent.Artifact = FakeAgentArtifacts.Ready;
        var anonymous = CreateController(service);
        var file = Assert.IsType<PhysicalFileResult>(anonymous.DownloadProvisioningAgent());
        Assert.Equal(FakeAgentArtifacts.Ready.Path, file.FileName);
        Assert.Equal(FakeAgentArtifacts.Ready.FileName, file.FileDownloadName);
        Assert.Equal("application/vnd.android.package-archive", file.ContentType);
        Assert.True(file.EnableRangeProcessing);
        // 地址固定、文件会随管家发版更换：不许缓存。
        Assert.Equal("no-store", anonymous.Response.Headers.CacheControl.ToString());

        // 二维码里写的下载地址 = 控制器路由 + 这个动作的路由，两边拼不上扫码就下不到包。
        var action = typeof(DeviceAgentController).GetMethod(nameof(DeviceAgentController.DownloadProvisioningAgent))!;
        var route = action.GetCustomAttribute<HttpGetAttribute>()!.Template;
        Assert.Equal("provisioning/agent.apk", route);
        Assert.Equal(
            $"https://hotbargain.vip/{typeof(DeviceAgentController).GetCustomAttribute<RouteAttribute>()!.Template}/{route}",
            DeviceAgentProvisioning.AnonymousDownloadUrl);

        // 匿名的只有管家自己这一个包：公司版 RustDesk 仍然要本机凭据。
        Assert.Empty(action.GetParameters());
    }

    [Fact]
    public void 接口特性_管家端匿名且登记限流_管理端逐个动作有权限码()
    {
        var agent = typeof(DeviceAgentController);
        Assert.NotNull(agent.GetCustomAttribute<AllowAnonymousAttribute>());
        Assert.Equal("api/device-agent", agent.GetCustomAttribute<RouteAttribute>()!.Template);
        var enroll = agent.GetMethod(nameof(DeviceAgentController.Enroll))!;
        Assert.Equal(
            DeviceAgentRateLimits.EnrollPolicy,
            enroll.GetCustomAttribute<EnableRateLimitingAttribute>()!.PolicyName);
        Assert.NotNull(enroll.GetCustomAttribute<RequestSizeLimitAttribute>());
        Assert.NotNull(agent.GetMethod(nameof(DeviceAgentController.Heartbeat))!.GetCustomAttribute<RequestSizeLimitAttribute>());
        // 请求头名字是与管家约定的，改了管家就连不上。
        Assert.Equal("X-Device-Agent-Id", DeviceAgentController.DeviceIdHeader);
        Assert.Equal("X-Device-Agent-Key", DeviceAgentController.DeviceKeyHeader);

        var admin = typeof(DeviceAgentAdminController);
        Assert.NotNull(admin.GetCustomAttribute<AuthorizeAttribute>());
        Assert.Null(admin.GetCustomAttribute<AllowAnonymousAttribute>());
        var expected = new Dictionary<string, string>
        {
            [nameof(DeviceAgentAdminController.ListDevices)] = Permissions.DeviceRegistration.View,
            [nameof(DeviceAgentAdminController.GetPolicy)] = Permissions.DeviceRegistration.View,
            [nameof(DeviceAgentAdminController.CreateEnrollmentToken)] = Permissions.DeviceRegistration.Manage,
            [nameof(DeviceAgentAdminController.PutPolicy)] = Permissions.DeviceRegistration.Manage,
            [nameof(DeviceAgentAdminController.RevokeDevice)] = Permissions.DeviceRegistration.Manage,
            // 清空锁屏密码单独一个权限码，不跟着「管理设备注册」一起发出去。
            [nameof(DeviceAgentAdminController.ResetLockPassword)] =
                Permissions.DeviceRegistration.DeviceAgent.ResetLockPassword,
            [nameof(DeviceAgentAdminController.ChangeDeviceStore)] = Permissions.DeviceRegistration.Manage,
            // 锁机应答码用现有的「管」，不新增权限码。
            [nameof(DeviceAgentAdminController.CreateKioskUnlockCode)] = Permissions.DeviceRegistration.Manage,
            // 单台平板的锁机设置与应答码一样能决定一台平板锁不锁，用同一个「管」；修改记录沿用「看」。
            [nameof(DeviceAgentAdminController.SetKioskOverride)] = Permissions.DeviceRegistration.Manage,
            [nameof(DeviceAgentAdminController.GetKioskOverrideHistory)] = Permissions.DeviceRegistration.View,
            // 查找设备：看位置与下定位 / 响铃各一个权限码，都不跟着「管理设备注册」发出去。
            [nameof(DeviceAgentAdminController.GetLocations)] = Permissions.DeviceRegistration.DeviceAgent.ViewLocation,
            [nameof(DeviceAgentAdminController.Locate)] = Permissions.DeviceRegistration.DeviceAgent.FindDevice,
            [nameof(DeviceAgentAdminController.Ring)] = Permissions.DeviceRegistration.DeviceAgent.FindDevice,
            [nameof(DeviceAgentAdminController.StopRing)] = Permissions.DeviceRegistration.DeviceAgent.FindDevice,
            // 电池曲线与告警：电量温度不算敏感数据，沿用「看设备」，不新增权限码。
            [nameof(DeviceAgentAdminController.GetBattery)] = Permissions.DeviceRegistration.View,
            // 远程拍照：拍（含预检）与看照片（含下载 / 保全 / 删除）各一个权限码，都不跟着「管理设备注册」发出去。
            [nameof(DeviceAgentAdminController.GetPhotoPrecheck)] = Permissions.DeviceRegistration.DeviceAgent.TakePhoto,
            [nameof(DeviceAgentAdminController.TakePhoto)] = Permissions.DeviceRegistration.DeviceAgent.TakePhoto,
            [nameof(DeviceAgentAdminController.GetPhotos)] = Permissions.DeviceRegistration.DeviceAgent.ViewPhoto,
            [nameof(DeviceAgentAdminController.GetPhoto)] = Permissions.DeviceRegistration.DeviceAgent.ViewPhoto,
            [nameof(DeviceAgentAdminController.HoldPhoto)] = Permissions.DeviceRegistration.DeviceAgent.ViewPhoto,
            [nameof(DeviceAgentAdminController.UnholdPhoto)] = Permissions.DeviceRegistration.DeviceAgent.ViewPhoto,
            [nameof(DeviceAgentAdminController.DeletePhoto)] = Permissions.DeviceRegistration.DeviceAgent.ViewPhoto,
            [nameof(DeviceAgentAdminController.GetPhotoEvents)] = Permissions.DeviceRegistration.DeviceAgent.ViewPhoto,
            // 丢失模式：标记 / 处理案件一个码，看解锁 PIN 单独一个码（拿到 PIN 就能解锁平板）；轨迹沿用「看位置」。
            [nameof(DeviceAgentAdminController.GetLostPrecheck)] = Permissions.DeviceRegistration.DeviceAgent.LostMode,
            [nameof(DeviceAgentAdminController.MarkLost)] = Permissions.DeviceRegistration.DeviceAgent.LostMode,
            [nameof(DeviceAgentAdminController.GetLostCases)] = Permissions.DeviceRegistration.DeviceAgent.LostMode,
            [nameof(DeviceAgentAdminController.GetLostCase)] = Permissions.DeviceRegistration.DeviceAgent.LostMode,
            [nameof(DeviceAgentAdminController.EditLostCase)] = Permissions.DeviceRegistration.DeviceAgent.LostMode,
            [nameof(DeviceAgentAdminController.AcknowledgeLostCase)] = Permissions.DeviceRegistration.DeviceAgent.LostMode,
            [nameof(DeviceAgentAdminController.SetLostAutoPhoto)] = Permissions.DeviceRegistration.DeviceAgent.LostMode,
            [nameof(DeviceAgentAdminController.MarkLostCaseFound)] = Permissions.DeviceRegistration.DeviceAgent.LostMode,
            [nameof(DeviceAgentAdminController.ForceCloseLostCase)] = Permissions.DeviceRegistration.DeviceAgent.LostMode,
            [nameof(DeviceAgentAdminController.GetLostCasePin)] = Permissions.DeviceRegistration.DeviceAgent.ViewLostPin,
            [nameof(DeviceAgentAdminController.GetLostCaseLocations)] = Permissions.DeviceRegistration.DeviceAgent.ViewLocation,
        };
        var actions = admin.GetMethods(BindingFlags.Public | BindingFlags.Instance | BindingFlags.DeclaredOnly);
        Assert.Equal(expected.Keys.Order(), actions.Select(action => action.Name).Order());
        foreach (var action in actions)
        {
            Assert.Equal(expected[action.Name], action.GetCustomAttribute<AuthorizeAttribute>()!.Policy);
            Assert.Null(action.GetCustomAttribute<AllowAnonymousAttribute>());
        }
    }

    [Fact]
    public async Task 管理端_保存策略版本不对回409_门店或设备不存在回404()
    {
        var controller = new DeviceAgentAdminController(CreateService())
        {
            ControllerContext = new ControllerContext { HttpContext = new DefaultHttpContext() },
        };

        var conflict = await controller.PutPolicy(
            new DeviceAgentSavePolicyRequest { ExpectedPolicyVersion = 5, Document = new DeviceAgentPolicyDocument() });
        Assert.IsType<ConflictObjectResult>(conflict);
        Assert.IsType<ConflictObjectResult>(
            await controller.PutPolicy(new DeviceAgentSavePolicyRequest { Document = new DeviceAgentPolicyDocument() }));
        Assert.IsType<BadRequestObjectResult>(
            await controller.PutPolicy(new DeviceAgentSavePolicyRequest
            {
                ExpectedPolicyVersion = 0,
                Document = new DeviceAgentPolicyDocument { Restrictions = ["no_bluetooth"] },
            }));
        Assert.IsType<NotFoundObjectResult>(
            await controller.CreateEnrollmentToken(new DeviceAgentCreateEnrollmentTokenRequest { StoreCode = "9999" }));
        Assert.IsType<NotFoundObjectResult>(await controller.RevokeDevice(new string('0', 32)));
        Assert.IsType<OkObjectResult>(
            await controller.CreateEnrollmentToken(new DeviceAgentCreateEnrollmentTokenRequest { StoreCode = StoreCode }));
        Assert.Equal("no-store", controller.Response.Headers.CacheControl.ToString());
    }

    // ------------------------------------------------------------ 辅助

    // ------------------------------------------------------------ 总部指令：重置锁屏密码

    private const string TokenActiveHeartbeat = """{"lockReset":{"tokenRegistered":true,"tokenActive":true}}""";

    private async Task<(DeviceAgentService Service, DeviceAgentDevice Device)> EnrolledWithPolicyAsync(string heartbeatJson)
    {
        var service = CreateService();
        var saved = await service.SavePolicyAsync(
            new DeviceAgentSavePolicyRequest { ExpectedPolicyVersion = 0, Document = new DeviceAgentPolicyDocument() },
            "admin");
        Assert.True(saved.Success, saved.Message);
        var device = await AuthenticatedDeviceAsync(service);
        Assert.True((await service.RecordHeartbeatAsync(device, Json(heartbeatJson))).Success);
        return (service, device);
    }

    [Theory]
    // 旧版管家不报这一项。
    [InlineData("""{"agentVersionCode":2}""")]
    // 平板登记令牌时已有密码，还没人用旧密码解锁过。
    [InlineData("""{"lockReset":{"tokenRegistered":true,"tokenActive":false}}""")]
    // 平板报上来的东西不可信：不是布尔 true 一律不算。
    [InlineData("""{"lockReset":{"tokenActive":"true"}}""")]
    [InlineData("""{"lockReset":true}""")]
    public async Task 重置锁屏密码_平板没有生效的重置令牌时不让下_也不留记录(string heartbeatJson)
    {
        var (service, device) = await EnrolledWithPolicyAsync(heartbeatJson);

        var refused = await service.RequestLockPasswordResetAsync(device.DeviceId, "admin");

        Assert.Equal(DeviceAgentErrorCodes.LockResetUnavailable, refused.ErrorCode);
        Assert.Equal(0, await _db.Queryable<DeviceAgentCommand>().CountAsync());
        var listed = Assert.Single((await service.ListDevicesAsync()).Data!);
        Assert.False(listed.CanResetLockPassword);
        Assert.Null(listed.LatestLockResetCommand);
    }

    [Fact]
    public async Task 重置锁屏密码_下达后随策略发给这台平板_心跳回报后结案_同一条不会再发()
    {
        var (service, device) = await EnrolledWithPolicyAsync(TokenActiveHeartbeat);
        var requestedAt = _time.GetUtcNow().UtcDateTime;

        var requested = await service.RequestLockPasswordResetAsync($" {device.DeviceId.ToUpperInvariant()} ", "hq-admin");

        Assert.True(requested.Success, requested.Message);
        Assert.True(requested.Data!.CanResetLockPassword);
        var command = requested.Data.LatestLockResetCommand!;
        Assert.Equal(DeviceAgentCommandStatuses.Pending, command.Status);
        Assert.Equal(DeviceAgentCommandTypes.ResetLockPassword, command.Type);
        Assert.Equal("hq-admin", command.RequestedBy);
        Assert.Equal(requestedAt, command.RequestedAtUtc);
        Assert.Equal(requestedAt.AddHours(DeviceAgentService.LockResetCommandValidHours), command.ExpiresAtUtc);
        Assert.Equal(DateTimeKind.Utc, command.ExpiresAtUtc.Kind);
        Assert.Null(command.DeliveredAtUtc);
        Assert.True(command.CommandId > 0);

        // 还在等平板执行时不让重复下。
        var duplicate = await service.RequestLockPasswordResetAsync(device.DeviceId, "hq-admin");
        Assert.Equal(DeviceAgentErrorCodes.CommandPending, duplicate.ErrorCode);
        Assert.Equal(1, await _db.Queryable<DeviceAgentCommand>().CountAsync());

        // 别的平板取策略时看不到这条指令。
        var other = await AuthenticatedDeviceAsync(service, "1012");
        Assert.Empty((await service.GetDevicePolicyAsync(other)).Data!.Commands);

        _time.Advance(TimeSpan.FromMinutes(5));
        var deliveredAt = _time.GetUtcNow().UtcDateTime;
        var policy = await service.GetDevicePolicyAsync(device);
        Assert.True(policy.Success, policy.Message);
        var wire = Assert.Single(policy.Data!.Commands);
        Assert.Equal(command.CommandId, wire.Id);
        // 字段名和类型字符串是与管家约定的（管家的 DeviceCommands），改了管家就读不到。
        var wireJson = JsonSerializer.SerializeToElement(policy.Data, new JsonSerializerOptions(JsonSerializerDefaults.Web));
        var wireCommand = wireJson.GetProperty("commands")[0];
        Assert.Equal(command.CommandId, wireCommand.GetProperty("id").GetInt64());
        Assert.Equal("reset_lock_password", wireCommand.GetProperty("type").GetString());

        // 平板还没回报之前再取一次仍然带着（平板可能没收到上一次的响应），但「取走时间」只记第一次。
        _time.Advance(TimeSpan.FromMinutes(1));
        Assert.Single((await service.GetDevicePolicyAsync(device)).Data!.Commands);
        Assert.Equal(deliveredAt, (await _db.Queryable<DeviceAgentCommand>().SingleAsync()).DeliveredAtUtc);

        _time.Advance(TimeSpan.FromSeconds(3));
        var finishedAt = _time.GetUtcNow().UtcDateTime;
        var heartbeat = Json($$"""
            {"lockReset":{"tokenRegistered":true,"tokenActive":true},"lastCommandId":{{command.CommandId}},
             "commandResults":[{"id":{{command.CommandId}},"type":"reset_lock_password","outcome":"DONE","detail":null,"finishedAtMs":1}]}
            """);
        Assert.True((await service.RecordHeartbeatAsync(device, heartbeat)).Success);

        var listed = (await service.ListDevicesAsync()).Data!.Single(item => item.DeviceId == device.DeviceId);
        Assert.Equal(DeviceAgentCommandStatuses.Done, listed.LatestLockResetCommand!.Status);
        Assert.Equal(finishedAt, listed.LatestLockResetCommand.FinishedAtUtc);
        Assert.Equal(deliveredAt, listed.LatestLockResetCommand.DeliveredAtUtc);
        Assert.Empty((await service.GetDevicePolicyAsync(device)).Data!.Commands);

        // 同一份结果每次心跳都会再带一遍：已经结案的行不再被改动。
        _time.Advance(TimeSpan.FromMinutes(15));
        Assert.True((await service.RecordHeartbeatAsync(device, heartbeat)).Success);
        Assert.Equal(finishedAt, (await _db.Queryable<DeviceAgentCommand>().SingleAsync()).FinishedAtUtc);

        // 结案之后可以再下一条，编号比上一条大。
        var again = await service.RequestLockPasswordResetAsync(device.DeviceId, "hq-admin");
        Assert.True(again.Success, again.Message);
        Assert.True(again.Data!.LatestLockResetCommand!.CommandId > command.CommandId);
    }

    [Fact]
    public async Task 重置锁屏密码_心跳里的结果只认本机在等的指令_失败原因截断_丢了结果记为不知道()
    {
        var (service, device) = await EnrolledWithPolicyAsync(TokenActiveHeartbeat);
        var other = await AuthenticatedDeviceAsync(service, "1012");
        Assert.True((await service.RecordHeartbeatAsync(other, Json(TokenActiveHeartbeat))).Success);
        var mine = (await service.RequestLockPasswordResetAsync(device.DeviceId, "admin")).Data!.LatestLockResetCommand!.CommandId;
        var theirs = (await service.RequestLockPasswordResetAsync(other.DeviceId, "admin")).Data!.LatestLockResetCommand!.CommandId;

        // 一台平板报别的平板的指令编号、报不认识的结果、报乱七八糟的东西：都不改任何行。
        var forged = Json($$"""
            {"commandResults":[{"id":{{theirs}},"outcome":"DONE"},{"id":{{mine}},"outcome":"HACKED"},
                               {"id":"{{mine}}","outcome":"DONE"},"乱写",{"outcome":"DONE"}]}
            """);
        Assert.True((await service.RecordHeartbeatAsync(device, forged)).Success);
        Assert.All(
            await _db.Queryable<DeviceAgentCommand>().ToListAsync(),
            row => Assert.Equal(DeviceAgentCommandStatuses.Pending, row.Status));

        var failed = Json($$"""
            {"commandResults":[{"id":{{mine}},"outcome":"FAILED","detail":"{{new string('X', 300)}}"}]}
            """);
        Assert.True((await service.RecordHeartbeatAsync(device, failed)).Success);
        var myRow = await _db.Queryable<DeviceAgentCommand>().SingleAsync(row => row.CommandId == mine);
        Assert.Equal(DeviceAgentCommandStatuses.Failed, myRow.Status);
        Assert.Equal(new string('X', 200), myRow.ResultDetail);

        // 另一台说「已经处理到这个编号」却没带结果：如实记成不知道，而不是当成成功或失败。
        Assert.True((await service.RecordHeartbeatAsync(other, Json($$"""{"lastCommandId":{{theirs}},"commandResults":[]}"""))).Success);
        var theirRow = await _db.Queryable<DeviceAgentCommand>().SingleAsync(row => row.CommandId == theirs);
        Assert.Equal(DeviceAgentCommandStatuses.Unknown, theirRow.Status);
        Assert.Equal("RESULT_NOT_REPORTED", theirRow.ResultDetail);
    }

    [Fact]
    public async Task 重置锁屏密码_过期没取走的不再下发并显示为过期_吊销的设备和不存在的设备不让下()
    {
        var (service, device) = await EnrolledWithPolicyAsync(TokenActiveHeartbeat);
        Assert.True((await service.RequestLockPasswordResetAsync(device.DeviceId, "admin")).Success);

        // 平板一直离线，过了有效期才连上：不能在没人记得的时候把密码清掉。
        _time.Advance(TimeSpan.FromHours(DeviceAgentService.LockResetCommandValidHours));
        Assert.Empty((await service.GetDevicePolicyAsync(device)).Data!.Commands);
        var listed = Assert.Single((await service.ListDevicesAsync()).Data!);
        Assert.Equal(DeviceAgentCommandStatuses.Expired, listed.LatestLockResetCommand!.Status);
        Assert.Equal(DeviceAgentCommandStatuses.Pending, (await _db.Queryable<DeviceAgentCommand>().SingleAsync()).Status);

        // 过期的那条不挡新的。
        Assert.True((await service.RequestLockPasswordResetAsync(device.DeviceId, "admin")).Success);
        Assert.Equal(2, await _db.Queryable<DeviceAgentCommand>().CountAsync());

        Assert.Equal(
            DeviceAgentErrorCodes.DeviceNotFound,
            (await service.RequestLockPasswordResetAsync(new string('0', 32), "admin")).ErrorCode);
        Assert.Equal(
            DeviceAgentErrorCodes.DeviceNotFound,
            (await service.RequestLockPasswordResetAsync("不是设备号", "admin")).ErrorCode);

        var revoked = await service.RevokeDeviceAsync(device.DeviceId, "admin");
        Assert.False(revoked.Data!.CanResetLockPassword);
        Assert.Equal(
            DeviceAgentErrorCodes.DeviceRevoked,
            (await service.RequestLockPasswordResetAsync(device.DeviceId, "admin")).ErrorCode);
        Assert.Equal(2, await _db.Queryable<DeviceAgentCommand>().CountAsync());
    }

    [Fact]
    public async Task 管理端_重置锁屏密码被状态挡住时回409()
    {
        var (service, device) = await EnrolledWithPolicyAsync("""{"agentVersionCode":2}""");
        var controller = new DeviceAgentAdminController(service)
        {
            ControllerContext = new ControllerContext { HttpContext = new DefaultHttpContext() },
        };

        Assert.IsType<ConflictObjectResult>(await controller.ResetLockPassword(device.DeviceId));
        Assert.IsType<NotFoundObjectResult>(await controller.ResetLockPassword(new string('0', 32)));
    }

    [Fact]
    public void 重置锁屏密码权限码_已登记种子与可见面_文案与迁移入库的一致()
    {
        const string code = "DeviceRegistration.DeviceAgent.ResetLockPassword";
        Assert.Equal(code, Permissions.DeviceRegistration.DeviceAgent.ResetLockPassword);
        var seed = Assert.Single(PermissionSeedData.AllPermissions, item => item.Code == code);
        // 能让一台平板不设防的权限不进任何角色模板，只能手工授给具体的人。
        Assert.All(PermissionSeedData.RolePermissionTemplates, template => Assert.DoesNotContain(code, template.PermissionCodes));
        // 启动不跑种子，生产靠迁移把这一行插进权限表：两边的名称 / 描述必须一字不差。
        var apply = BlazorApp.Api.Data.SchemaMigrations.DeviceAgentCommandSchema.ApplySql;
        Assert.Contains($"(N'{code}', N'{seed.Name}',", apply, StringComparison.Ordinal);
        Assert.Contains($"N'{seed.Description}')", apply, StringComparison.Ordinal);
        Assert.Contains($"N'{seed.Category}'", apply, StringComparison.Ordinal);
    }

    // ------------------------------------------------------------ 锁机（kiosk）

    /// <summary>一份能通过校验、对门店 1042 启用锁机的策略：收银 App 管理已启用，必选的两条限制已勾。</summary>
    private static DeviceAgentPolicyDocument KioskDocument(
        Action<DeviceAgentKioskPolicy>? change = null,
        List<string>? restrictions = null,
        bool cashierEnabled = true)
    {
        var kiosk = new DeviceAgentKioskPolicy { Enabled = true, StoreCodes = [StoreCode] };
        change?.Invoke(kiosk);
        return new DeviceAgentPolicyDocument
        {
            Cashier = new DeviceAgentCashierPolicy { Enabled = cashierEnabled, TargetVersionCode = cashierEnabled ? 20 : null },
            Restrictions = restrictions ?? ["no_safe_boot", "no_factory_reset"],
            Kiosk = kiosk,
        };
    }

    private async Task<ApiResponse<DeviceAgentPolicyDto>> SaveFirstAsync(DeviceAgentService service, DeviceAgentPolicyDocument document) =>
        await service.SavePolicyAsync(new DeviceAgentSavePolicyRequest { ExpectedPolicyVersion = 0, Document = document }, "admin");

    /// <summary>按主后台的全局序列化选项（camelCase、跳过 null）写出 JSON：线上发给管家的就是这个形状。</summary>
    private static string WireJson<T>(T value) =>
        JsonSerializer.Serialize(
            value,
            new JsonSerializerOptions(JsonSerializerDefaults.Web)
            {
                DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull,
            });

    [Fact]
    public async Task 锁机_保存校验_方案第2到13条逐条拒收_名单留空放行_不启用时字段照样校验()
    {
        await SeedCashierBuildAsync(20, new string('a', 64));
        var service = CreateService();
        var rejected = new (string Name, DeviceAgentPolicyDocument Document)[]
        {
            ("2 门店不存在", KioskDocument(kiosk => kiosk.StoreCodes = ["9999"])),
            ("2 门店超过上限", KioskDocument(kiosk => kiosk.StoreCodes = Enumerable.Range(1, 201).Select(index => $"S{index}").ToList())),
            ("3 收银 App 管理没启用", KioskDocument(cashierEnabled: false)),
            ("4 没勾禁止安全模式", KioskDocument(restrictions: ["no_factory_reset"])),
            ("4 整包放行没勾禁止恢复出厂", KioskDocument(restrictions: ["no_safe_boot"])),
            ("5 没选的 shortcuts", KioskDocument(kiosk => kiosk.SettingsAccess = "shortcuts")),
            ("6 不认识的系统界面", KioskDocument(kiosk => kiosk.SystemUi = ["home", "keyguard"])),
            ("6 最近任务没配主屏键", KioskDocument(kiosk => { kiosk.SettingsAccess = "none"; kiosk.SystemUi = ["overview"]; })),
            ("6 通知没配主屏键", KioskDocument(kiosk => { kiosk.SettingsAccess = "none"; kiosk.SystemUi = ["notifications"]; })),
            ("6 放行设置却没有主屏键", KioskDocument(kiosk => kiosk.SystemUi = ["systemInfo", "powerMenu"])),
            ("7 宽限为负", KioskDocument(kiosk => kiosk.EnrollGraceMinutes = -1)),
            ("7 宽限超过一天", KioskDocument(kiosk => kiosk.EnrollGraceMinutes = 1441)),
            ("8 额外放行太多", KioskDocument(kiosk => kiosk.ExtraPackages = Enumerable.Range(1, 17).Select(index => $"com.vendor.p{index}").ToList())),
            ("8 额外放行只有一段", KioskDocument(kiosk => kiosk.ExtraPackages = ["systemui"])),
            ("8 额外放行段以数字开头", KioskDocument(kiosk => kiosk.ExtraPackages = ["com.1vendor"])),
            ("8 额外放行有空段", KioskDocument(kiosk => kiosk.ExtraPackages = ["com..vendor"])),
            ("8 额外放行带连字符", KioskDocument(kiosk => kiosk.ExtraPackages = ["com.vendor-x"])),
            ("8 额外放行是受管包", KioskDocument(kiosk => kiosk.ExtraPackages = [DeviceAgentPackages.Cashier])),
            ("8 额外放行是系统设置", KioskDocument(kiosk => kiosk.ExtraPackages = ["com.android.settings"])),
            ("8 额外放行是应用商店", KioskDocument(kiosk => kiosk.ExtraPackages = ["com.android.vending"])),
            ("8 额外放行是系统安装器", KioskDocument(kiosk => kiosk.ExtraPackages = ["com.google.android.packageinstaller"])),
            ("9 维护名单太多", KioskDocument(kiosk => kiosk.MaintenancePackages = Enumerable.Range(1, 9).Select(index => $"com.vendor.p{index}").ToList())),
            ("9 维护名单是受管包", KioskDocument(kiosk => kiosk.MaintenancePackages = [DeviceAgentPackages.Rustdesk])),
            ("9 维护名单形状不对", KioskDocument(kiosk => kiosk.MaintenancePackages = ["vending"])),
            ("11 浏览器包名为空", KioskDocument(kiosk => kiosk.Browser.PackageName = " ")),
            ("11 浏览器是系统设置", KioskDocument(kiosk => kiosk.Browser.PackageName = "com.android.settings")),
            ("11 浏览器是三星应用商店", KioskDocument(kiosk => kiosk.Browser.PackageName = "com.sec.android.app.samsungapps")),
            ("11 浏览器是受管包", KioskDocument(kiosk => kiosk.Browser.PackageName = DeviceAgentPackages.Agent)),
            ("12 起始网址不是 http(s)", KioskDocument(kiosk => kiosk.Browser.StartUrl = "ftp://example.com")),
            ("12 起始网址没写协议", KioskDocument(kiosk => kiosk.Browser.StartUrl = "example.com")),
            ("12 起始网址没有主机", KioskDocument(kiosk => kiosk.Browser.StartUrl = "https://")),
            ("12 起始网址带空格", KioskDocument(kiosk => kiosk.Browser.StartUrl = "https://exa mple.com")),
            ("12 起始网址太长", KioskDocument(kiosk => kiosk.Browser.StartUrl = "https://example.com/" + new string('a', 2029))),
            ("13 网站名单太多", KioskDocument(kiosk => kiosk.Browser.AllowedUrls = Enumerable.Range(1, 101).Select(index => $"site{index}.com").ToList())),
            ("13 网站太长", KioskDocument(kiosk => kiosk.Browser.AllowedUrls = [new string('a', 252) + ".com"])),
            ("13 限网站但浏览器不是 Chrome", KioskDocument(kiosk =>
            {
                kiosk.Browser.PackageName = "com.sec.android.app.sbrowser";
                kiosk.Browser.AllowedUrls = ["example.com"];
            })),
            // 10：没启用时照样校验（先配好名单再开），只是不下发。
            ("10 不启用也校验", new DeviceAgentPolicyDocument
            {
                Kiosk = new DeviceAgentKioskPolicy { ExtraPackages = ["com.android.vending"] },
            }),
        };
        foreach (var (name, document) in rejected)
        {
            var result = await SaveFirstAsync(service, document);
            Assert.False(result.Success, name);
            Assert.Equal(DeviceAgentErrorCodes.PolicyInvalid, result.ErrorCode);
            // 失败原因是中文、会原样显示在 Web 上。
            Assert.False(string.IsNullOrWhiteSpace(result.Message), name);
        }

        Assert.Equal(0, await _db.Queryable<DeviceAgentPolicy>().CountAsync());

        // 「强烈建议」的限制项没勾全服务端不拦（Web 保存前逐条警告）；不放行设置时也不要求恢复出厂和主屏键。
        foreach (var (name, document) in new (string, DeviceAgentPolicyDocument)[]
        {
            ("只勾两条必选", KioskDocument()),
            ("不放行设置只要求安全模式", KioskDocument(kiosk => { kiosk.SettingsAccess = "none"; kiosk.SystemUi = []; }, ["no_safe_boot"])),
            ("维护名单可以放应用商店、系统安装器和系统设置", KioskDocument(kiosk =>
                kiosk.MaintenancePackages = ["com.android.vending", "com.google.android.packageinstaller", "com.android.settings"])),
            ("全部门店不用选名单", KioskDocument(kiosk => { kiosk.AllStores = true; kiosk.StoreCodes = []; })),
            // 1（12-06 设备级锁机起放开）：名单留空不再拒收，含义是「只锁设成强制锁机的平板」，仍然不代表全部门店。
            ("1 启用但名单留空", KioskDocument(kiosk => kiosk.StoreCodes = [])),
            ("宽限 0 和 1440 都行", KioskDocument(kiosk => kiosk.EnrollGraceMinutes = 1440)),
            ("Chrome 限网站", KioskDocument(kiosk => kiosk.Browser.AllowedUrls = ["example.com", ".hotbargain.vip"])),
            ("浏览器关着时包名照样是 Chrome", KioskDocument(kiosk => kiosk.Browser.Enabled = false)),
        })
        {
            var accepted = await service.SavePolicyAsync(
                new DeviceAgentSavePolicyRequest { ExpectedPolicyVersion = (await service.GetPolicyAsync()).Data!.PolicyVersion, Document = document },
                "admin");
            Assert.True(accepted.Success, $"{name}: {accepted.Message}");
        }
    }

    [Fact]
    public async Task 锁机_保存时规范化_不启用的配置原样保留_提交null按默认值()
    {
        var service = CreateService();
        // 没启用锁机、也没启用收银 App 管理、一条限制都没勾：都合法，配置原样保留（方便先配好再开）。
        var saved = await SaveFirstAsync(service, new DeviceAgentPolicyDocument
        {
            Kiosk = new DeviceAgentKioskPolicy
            {
                StoreCodes = [" 1042 ", "1042", "", "1012"],
                SettingsAccess = " FULL ",
                SystemUi = ["powerMenu", " home ", "home", "systemInfo", "notifications"],
                AutoLaunchCashier = false,
                EnrollGraceMinutes = 0,
                BlockDebugging = false,
                Browser = new DeviceAgentKioskBrowserPolicy
                {
                    Enabled = false,
                    PackageName = " com.android.chrome ",
                    StartUrl = "  https://hotbargain.vip/shop  ",
                    AllowedUrls = [" hotbargain.vip ", "hotbargain.vip", ""],
                },
                ExtraPackages = [" com.android.systemui ", "com.android.systemui", "com.lenovo.settings.extra"],
                MaintenancePackages = ["com.android.vending"],
            },
        });

        Assert.True(saved.Success, saved.Message);
        var kiosk = saved.Data!.Document.Kiosk;
        Assert.False(kiosk.Enabled);
        Assert.Equal(new[] { "1042", "1012" }, kiosk.StoreCodes);
        Assert.Equal("full", kiosk.SettingsAccess);
        // 按固定顺序保存，同样的勾选不因顺序不同而升版。
        Assert.Equal(new[] { "systemInfo", "home", "notifications", "powerMenu" }, kiosk.SystemUi);
        Assert.False(kiosk.AutoLaunchCashier);
        Assert.Equal(0, kiosk.EnrollGraceMinutes);
        Assert.False(kiosk.BlockDebugging);
        Assert.False(kiosk.Browser.Enabled);
        Assert.Equal("com.android.chrome", kiosk.Browser.PackageName);
        Assert.Equal("https://hotbargain.vip/shop", kiosk.Browser.StartUrl);
        Assert.Equal(new[] { "hotbargain.vip" }, kiosk.Browser.AllowedUrls);
        Assert.Equal(new[] { "com.android.systemui", "com.lenovo.settings.extra" }, kiosk.ExtraPackages);
        Assert.Equal(new[] { "com.android.vending" }, kiosk.MaintenancePackages);

        // 不启用时一律只下发 {"enabled": false}。
        var wire = await service.GetDevicePolicyAsync(await AuthenticatedDeviceAsync(service));
        Assert.Equal("""{"enabled":false}""", WireJson(wire.Data!.Kiosk));

        // 整段写成 null 按默认值保存（不启用、推荐值）。
        var nulled = await service.SavePolicyAsync(
            new DeviceAgentSavePolicyRequest { ExpectedPolicyVersion = 1, Document = new DeviceAgentPolicyDocument { Kiosk = null! } },
            "admin");
        Assert.True(nulled.Success, nulled.Message);
        Assert.False(nulled.Data!.Document.Kiosk.Enabled);
        Assert.Equal(new[] { "com.android.systemui" }, nulled.Data.Document.Kiosk.ExtraPackages);
        Assert.False(nulled.Data.Document.Kiosk.BlockDebugging);
    }

    [Fact]
    public async Task 锁机_限制项白名单扩到14条_禁调试仍拒收()
    {
        var service = CreateService();
        var all = new List<string>
        {
            "no_factory_reset", "no_safe_boot", "no_add_user", "no_control_apps", "no_modify_accounts",
            "no_install_unknown_sources", "no_config_date_time", "no_network_reset", "no_airplane_mode",
            "no_usb_file_transfer", "no_config_locale", "no_config_vpn", "no_config_tethering", "no_config_screen_timeout",
        };
        Assert.Equal(all.Order(StringComparer.Ordinal), DeviceAgentService.SupportedRestrictions.Order(StringComparer.Ordinal));

        var saved = await SaveFirstAsync(service, new DeviceAgentPolicyDocument { Restrictions = all });
        Assert.True(saved.Success, saved.Message);
        Assert.Equal(all, saved.Data!.Document.Restrictions);
        var wire = await service.GetDevicePolicyAsync(await AuthenticatedDeviceAsync(service));
        Assert.Equal(all, wire.Data!.Restrictions);

        // 通用的限制项里仍然拒收禁调试：没锁机的门店照旧保留 adb，锁机门店走 kiosk.blockDebugging。
        foreach (var bad in new[] { "no_debugging_features", "no_install_apps", "no_config_wifi", "no_bluetooth", "no_adjust_volume", "no_create_windows" })
        {
            var rejected = await service.SavePolicyAsync(
                new DeviceAgentSavePolicyRequest { ExpectedPolicyVersion = 1, Document = new DeviceAgentPolicyDocument { Restrictions = [bad] } },
                "admin");
            Assert.Equal(DeviceAgentErrorCodes.PolicyInvalid, rejected.ErrorCode);
        }
    }

    [Fact]
    public async Task 锁机_只发给范围内的平板_不在范围的只收到enabled_false_宽限期按登记时间算()
    {
        await SeedCashierBuildAsync(20, new string('a', 64));
        var service = CreateService();
        var inScope = await AuthenticatedDeviceAsync(service);
        var outOfScope = await AuthenticatedDeviceAsync(service, "1012");
        var enrolledAt = _time.GetUtcNow();
        var saved = await SaveFirstAsync(service, KioskDocument(kiosk =>
        {
            // 门店号不分大小写（与管家自升级范围同一种写法）；入库时换成门店档案里的写法。
            kiosk.StoreCodes = ["1042"];
            kiosk.Browser.StartUrl = "https://hotbargain.vip";
            kiosk.MaintenancePackages = ["com.android.vending"];
        }));
        Assert.True(saved.Success, saved.Message);

        var wire = (await service.GetDevicePolicyAsync(inScope)).Data!.Kiosk;
        Assert.True(wire.Enabled);
        // 刚登记：登记时间 + 120 分钟之前管家不锁。
        Assert.Equal(enrolledAt.AddMinutes(120).ToUnixTimeMilliseconds(), wire.NotBeforeMs);
        Assert.Equal("full", wire.SettingsAccess);
        Assert.Equal(new[] { "systemInfo", "home", "overview", "powerMenu" }, wire.SystemUi);
        Assert.True(wire.AutoLaunchCashier);
        Assert.False(wire.BlockDebugging);
        Assert.Equal("com.android.chrome", wire.Browser!.PackageName);
        Assert.Equal("https://hotbargain.vip", wire.Browser.StartUrl);
        Assert.Equal(new[] { "com.android.systemui" }, wire.ExtraPackages);
        Assert.Equal(new[] { "com.android.vending" }, wire.MaintenancePackages);
        // 总部保存的范围字段（allStores / storeCodes / enrollGraceMinutes）不发给管家。
        using (var document = JsonDocument.Parse(WireJson(wire)))
        {
            var names = document.RootElement.EnumerateObject().Select(property => property.Name).ToList();
            Assert.DoesNotContain("storeCodes", names);
            Assert.DoesNotContain("allStores", names);
            Assert.DoesNotContain("enrollGraceMinutes", names);
            Assert.Equal("https://hotbargain.vip", document.RootElement.GetProperty("browser").GetProperty("startUrl").GetString());
        }

        Assert.Equal("""{"enabled":false}""", WireJson((await service.GetDevicePolicyAsync(outOfScope)).Data!.Kiosk));

        // 宽限期过了下发 0。
        _time.Advance(TimeSpan.FromMinutes(121));
        Assert.Equal(0, (await service.GetDevicePolicyAsync(inScope)).Data!.Kiosk.NotBeforeMs);
    }

    [Fact]
    public void 锁机下发_浏览器关着只发enabled_false_手改正文里的受管包不下发_全部门店与门店号大小写()
    {
        var enrolledAt = new DateTime(2026, 12, 1, 0, 0, 0, DateTimeKind.Unspecified);
        var now = new DateTime(2026, 12, 5, 0, 0, 0, DateTimeKind.Utc);
        var kiosk = new DeviceAgentKioskPolicy
        {
            Enabled = true,
            StoreCodes = ["hb1042"],
            Browser = new DeviceAgentKioskBrowserPolicy { Enabled = false, AllowedUrls = ["example.com"] },
            ExtraPackages = ["com.android.systemui", DeviceAgentPackages.Cashier],
            MaintenancePackages = [DeviceAgentPackages.Rustdesk, "com.android.vending"],
        };

        var wire = DeviceAgentService.ToWireKiosk(kiosk, "HB1042", enrolledAt, now);
        Assert.True(wire.Enabled);
        Assert.Equal(0, wire.NotBeforeMs);
        Assert.Equal("""{"enabled":false}""", WireJson(wire.Browser));
        Assert.Equal("""{"enabled":false}""", JsonSerializer.Serialize(wire.Browser, new JsonSerializerOptions(JsonSerializerDefaults.Web)));
        Assert.Equal(new[] { "com.android.systemui" }, wire.ExtraPackages);
        Assert.Equal(new[] { "com.android.vending" }, wire.MaintenancePackages);

        // 不在范围：不管全局序列化选项跳不跳 null，都只有 enabled 一个字段。
        var disabled = DeviceAgentService.ToWireKiosk(kiosk, "1012", enrolledAt, now);
        Assert.Equal("""{"enabled":false}""", WireJson(disabled));
        Assert.Equal("""{"enabled":false}""", JsonSerializer.Serialize(disabled, new JsonSerializerOptions(JsonSerializerDefaults.Web)));

        // 名单留空不代表全部；打开全部才全部；总开关关着时全部也不算。
        kiosk.StoreCodes = [];
        Assert.False(DeviceAgentService.IsKioskInScope(kiosk, "1012"));
        kiosk.AllStores = true;
        Assert.True(DeviceAgentService.IsKioskInScope(kiosk, "1012"));
        kiosk.Enabled = false;
        Assert.False(DeviceAgentService.IsKioskInScope(kiosk, "1012"));
        Assert.False(DeviceAgentService.IsKioskInScope(null, "1012"));
    }

    [Fact]
    public void 锁机心跳_宽松解析_需处理按state表_等主屏超24小时_维护到期_锁着时无障碍被关()
    {
        var now = new DateTime(2026, 12, 5, 2, 0, 0, DateTimeKind.Utc);
        var nowMs = new DateTimeOffset(now).ToUnixTimeMilliseconds();
        var hour = 3_600_000L;
        var cases = new (string Kiosk, string? State, string? Reason)[]
        {
            // 读不懂就当没有。
            ("null", null, null),
            ("[]", null, null),
            ("""{"state":"locked"}""", null, null),
            ("""{"state":"WHATEVER"}""", null, null),
            ("""{"state":1}""", null, null),
            // state 表。
            ("""{"state":"OFF"}""", "OFF", null),
            ("""{"state":"LOCKED","rustdeskAccessibilityOn":true}""", "LOCKED", null),
            ("""{"state":"GRACE"}""", "GRACE", null),
            ("""{"state":"SUSPENDED"}""", "SUSPENDED", "STATE"),
            ("""{"state":"SELF_RELEASED"}""", "SELF_RELEASED", "STATE"),
            ("""{"state":"BLOCKED","detail":"NOT_DEVICE_OWNER"}""", "BLOCKED", "STATE"),
            ("""{"state":"FAILED"}""", "FAILED", "STATE"),
            // 等回主屏：24 小时以内不算，超过才算；不知道从什么时候开始等的不判。
            ($$$"""{"state":"PENDING_HOME","lastChange":{"atMs":{{{nowMs - (23 * hour)}}},"reason":"POLICY"}}""", "PENDING_HOME", null),
            ($$$"""{"state":"PENDING_HOME","lastChange":{"atMs":{{{nowMs - (25 * hour)}}},"reason":"POLICY"}}""", "PENDING_HOME", "PENDING_TOO_LONG"),
            ("""{"state":"PENDING_HOME"}""", "PENDING_HOME", null),
            ("""{"state":"PENDING_HOME","lastChange":{"atMs":"long ago"}}""", "PENDING_HOME", null),
            // 维护模式：没到期不算，到期了还是这个状态才算。
            ($$"""{"state":"MAINTENANCE","maintenanceUntilMs":{{nowMs + hour}}}""", "MAINTENANCE", null),
            ($$"""{"state":"MAINTENANCE","maintenanceUntilMs":{{nowMs - 60_000}}}""", "MAINTENANCE", "MAINTENANCE_EXPIRED"),
            // 锁着时 RustDesk 无障碍被关：远程只能看不能点。只认布尔 false；没锁着时不算。
            ("""{"state":"LOCKED","rustdeskAccessibilityOn":false}""", "LOCKED", "RUSTDESK_ACCESSIBILITY_OFF"),
            ($$"""{"state":"MAINTENANCE","maintenanceUntilMs":{{nowMs + hour}},"rustdeskAccessibilityOn":false}""", "MAINTENANCE", "RUSTDESK_ACCESSIBILITY_OFF"),
            ("""{"state":"LOCKED","rustdeskAccessibilityOn":"false"}""", "LOCKED", null),
            ("""{"state":"OFF","rustdeskAccessibilityOn":false}""", "OFF", null),
            ("""{"state":"GRACE","rustdeskAccessibilityOn":false}""", "GRACE", null),
        };
        foreach (var (kioskJson, state, reason) in cases)
        {
            var status = DeviceAgentService.ReadKioskStatus(Json($$"""{"agentVersionCode":5,"kiosk":{{kioskJson}}}"""), now);
            Assert.True(state == status?.State, $"{kioskJson}: state {status?.State}");
            Assert.True(reason == status?.AttentionReason, $"{kioskJson}: reason {status?.AttentionReason}");
        }

        // 旧版管家的心跳没有 kiosk；心跳本身不是对象也不报错。
        Assert.Null(DeviceAgentService.ReadKioskStatus(Json("""{"agentVersionCode":3}"""), now));
        Assert.Null(DeviceAgentService.ReadKioskStatus(Json("[1]"), now));
        Assert.Null(DeviceAgentService.ReadKioskStatus(null, now));
    }

    [Fact]
    public async Task 锁机心跳_设备列表带出锁机状态和需处理()
    {
        var service = CreateService();
        var device = await AuthenticatedDeviceAsync(service);
        var listedBefore = Assert.Single((await service.ListDevicesAsync()).Data!);
        Assert.Null(listedBefore.KioskState);
        Assert.False(listedBefore.KioskNeedsAttention);
        Assert.Null(listedBefore.KioskAttentionReason);

        Assert.True((await service.RecordHeartbeatAsync(device, Json("""
            {"kiosk":{"desired":true,"state":"LOCKED","lockTaskMode":"LOCKED","homeIsAgent":true,"settingsAccess":"full",
             "packages":["com.hbweb.deviceagent"],"browser":"READY","screenLockSet":false,"rustdeskAccessibilityOn":false,
             "debuggingBlocked":true,"maintenanceUntilMs":0,"lastChange":{"atMs":0,"reason":"POLICY"},"detail":null}}
            """))).Success);
        var listed = Assert.Single((await service.ListDevicesAsync()).Data!);
        Assert.Equal("LOCKED", listed.KioskState);
        Assert.True(listed.KioskNeedsAttention);
        Assert.Equal("RUSTDESK_ACCESSIBILITY_OFF", listed.KioskAttentionReason);
        // 心跳原文照样整段给 Web，详情抽屉显示完整的 kiosk 一节。
        Assert.Equal("READY", listed.LastHeartbeat!.Value.GetProperty("kiosk").GetProperty("browser").GetString());
    }

    // ------------------------------------------------------------ 锁机应答码

    private const string UnlockVectorCredential = "test-device-key-0001";
    private const string UnlockVectorKeyHash = "42ed4320d2a77550c71af267d79cc42c2ea1b4069107d583bd91128633d7e831";

    private async Task<DeviceAgentDevice> InsertVectorDeviceAsync(string deviceId)
    {
        var device = new DeviceAgentDevice
        {
            DeviceId = deviceId,
            KeyHash = UnlockVectorKeyHash,
            StoreCode = StoreCode,
            EnrolledAtUtc = _time.GetUtcNow().UtcDateTime,
            CreatedAt = _time.GetUtcNow().UtcDateTime,
            CreatedBy = "device-agent",
        };
        await _db.Insertable(device).ExecuteCommandAsync();
        return device;
    }

    [Theory]
    [InlineData("suspend", "37580618")]
    [InlineData("maintenance15", "42028638")]
    [InlineData("maintenance60", "15130881")]
    [InlineData("maintenance240", "29410164")]
    public void 锁机应答码_算法与管家逐字节一致_测试向量(string action, string expected)
    {
        // KeyHash 就是凭据 UTF-8 的 SHA-256 小写十六进制（与登记时入库的算法相同）。
        Assert.Equal(UnlockVectorKeyHash, MobileDeviceCredentialCodec.HashCredentialToHex(UnlockVectorCredential));
        Assert.Equal(expected, DeviceAgentKioskUnlock.ComputeCode(Convert.FromHexString(UnlockVectorKeyHash), "ABCD2345", action));
    }

    [Fact]
    public async Task 锁机应答码_口令不分大小写去首尾空格_已吊销照样能生成_不落库_日志不记口令和应答码()
    {
        var logger = new CapturingLogger();
        var service = CreateService(logger);
        var deviceId = new string('c', 32);
        await InsertVectorDeviceAsync(deviceId);
        var devicesBefore = JsonSerializer.Serialize(await _db.Queryable<DeviceAgentDevice>().ToListAsync());

        var created = await service.CreateKioskUnlockCodeAsync(
            $" {deviceId.ToUpperInvariant()} ",
            new DeviceAgentKioskUnlockCodeRequest { Challenge = "  abcd2345 ", Action = "suspend" },
            "hq-admin");
        Assert.True(created.Success, created.Message);
        Assert.Equal("37580618", created.Data!.Code);

        // 吊销后那一行和 KeyHash 都还在：平板可能正锁着又连不上总部，店里仍要能解。
        await service.RevokeDeviceAsync(deviceId, "hq-admin");
        var afterRevoke = await service.CreateKioskUnlockCodeAsync(
            deviceId,
            new DeviceAgentKioskUnlockCodeRequest { Challenge = "ABCD2345", Action = "maintenance60" },
            "hq-admin");
        Assert.True(afterRevoke.Success, afterRevoke.Message);
        Assert.Equal("15130881", afterRevoke.Data!.Code);

        // 不落库：除了吊销本身，设备行没有别的变化，也没有指令。
        Assert.Equal(0, await _db.Queryable<DeviceAgentCommand>().CountAsync());
        Assert.Equal(1, await _db.Queryable<DeviceAgentDevice>().CountAsync());
        Assert.NotEqual(devicesBefore, JsonSerializer.Serialize(await _db.Queryable<DeviceAgentDevice>().ToListAsync()));

        // 审计日志：记操作人、设备、动作；不记口令和应答码。
        var unlockLogs = logger.Messages.Where(message => message.Contains("应答码", StringComparison.Ordinal)).ToList();
        Assert.Equal(2, unlockLogs.Count);
        Assert.Contains(unlockLogs, message => message.Contains("hq-admin", StringComparison.Ordinal)
            && message.Contains(deviceId, StringComparison.Ordinal)
            && message.Contains("suspend", StringComparison.Ordinal));
        Assert.All(logger.Messages, message =>
        {
            Assert.DoesNotContain("ABCD2345", message, StringComparison.OrdinalIgnoreCase);
            Assert.DoesNotContain("37580618", message, StringComparison.Ordinal);
            Assert.DoesNotContain("15130881", message, StringComparison.Ordinal);
        });
    }

    [Fact]
    public async Task 锁机应答码_口令或动作不对回无效请求_设备不存在回没有这台设备()
    {
        var service = CreateService();
        var deviceId = new string('c', 32);
        await InsertVectorDeviceAsync(deviceId);

        foreach (var challenge in new string?[] { null, "", "ABCD234", "ABCD23456", "ABCD2340", "ABCD2341", "ABCDI345", "ABCDO345", "ABCD 345", "ABCD-345" })
        {
            var invalid = await service.CreateKioskUnlockCodeAsync(
                deviceId,
                new DeviceAgentKioskUnlockCodeRequest { Challenge = challenge, Action = "suspend" },
                "admin");
            Assert.True(DeviceAgentErrorCodes.InvalidRequest == invalid.ErrorCode, $"口令 {challenge}");
        }

        foreach (var action in new string?[] { null, "", "maintenance30", "SUSPEND", "unlock" })
        {
            var invalid = await service.CreateKioskUnlockCodeAsync(
                deviceId,
                new DeviceAgentKioskUnlockCodeRequest { Challenge = "ABCD2345", Action = action },
                "admin");
            Assert.True(DeviceAgentErrorCodes.InvalidRequest == invalid.ErrorCode, $"动作 {action}");
        }

        Assert.Equal(
            DeviceAgentErrorCodes.InvalidRequest,
            (await service.CreateKioskUnlockCodeAsync(deviceId, null, "admin")).ErrorCode);
        foreach (var missing in new[] { new string('0', 32), "不是设备号", "" })
        {
            Assert.Equal(
                DeviceAgentErrorCodes.DeviceNotFound,
                (await service.CreateKioskUnlockCodeAsync(
                    missing,
                    new DeviceAgentKioskUnlockCodeRequest { Challenge = "ABCD2345", Action = "suspend" },
                    "admin")).ErrorCode);
        }
    }

    [Fact]
    public async Task 管理端_锁机应答码成功回200且不缓存_参数不对回400_设备不存在回404()
    {
        await InsertVectorDeviceAsync(new string('c', 32));
        var controller = new DeviceAgentAdminController(CreateService())
        {
            ControllerContext = new ControllerContext { HttpContext = new DefaultHttpContext() },
        };

        var ok = Assert.IsType<OkObjectResult>(await controller.CreateKioskUnlockCode(
            new string('c', 32),
            new DeviceAgentKioskUnlockCodeRequest { Challenge = "ABCD2345", Action = "maintenance15" }));
        Assert.Equal("42028638", Assert.IsType<ApiResponse<DeviceAgentKioskUnlockCodeDto>>(ok.Value).Data!.Code);
        Assert.Equal("no-store", controller.Response.Headers.CacheControl.ToString());
        // 响应字段名是 code（与 Web 约定）。
        Assert.Equal("""{"code":"42028638"}""", WireJson(new DeviceAgentKioskUnlockCodeDto("42028638")));

        Assert.IsType<BadRequestObjectResult>(await controller.CreateKioskUnlockCode(
            new string('c', 32),
            new DeviceAgentKioskUnlockCodeRequest { Challenge = "ABCD2345", Action = "reboot" }));
        Assert.IsType<NotFoundObjectResult>(await controller.CreateKioskUnlockCode(
            new string('0', 32),
            new DeviceAgentKioskUnlockCodeRequest { Challenge = "ABCD2345", Action = "suspend" }));
    }

    // ------------------------------------------------------------ 查找设备（定位 / 响铃 / 唤醒通道）

    private const string Bssid = "aa:bb:cc:dd:ee:01";

    /// <summary>心跳里的位置一节，形状与管家约定的一致（contract §2）。</summary>
    private static string LocationHeartbeat(
        double? latitude = -33.8688,
        double? longitude = 151.2093,
        string? bssid = Bssid,
        string reason = "periodic",
        string? error = null)
    {
        var coordinates = latitude is null
            ? string.Empty
            : string.Create(
                System.Globalization.CultureInfo.InvariantCulture,
                $"\"latitude\":{latitude},\"longitude\":{longitude},\"accuracyMeters\":35,\"provider\":\"fused\",\"capturedAtMs\":1796000000000,\"stale\":false,");
        var wifi = bssid is null ? "null" : $$"""{"ssid":"HB-Store","bssid":"{{bssid}}"}""";
        var errorJson = error is null ? "null" : $"\"{error}\"";
        return $$$"""
            {"agentVersionCode":3,"location":{"reason":"{{{reason}}}",{{{coordinates}}}"error":{{{errorJson}}},
             "wifi":{{{wifi}}},"battery":{"percent":87,"charging":true}},
             "sound":{"dnd":"OFF","ringing":false,"lastRing":null},"wakeChannel":{"state":"CONNECTED","lastOkAtMs":1796000000000}}
            """;
    }

    private static DeviceAgentPolicyDocument FindDeviceDocument(bool enabled = true, bool allStores = false, List<string>? stores = null) =>
        new()
        {
            FindDevice = new DeviceAgentFindDevicePolicy
            {
                Enabled = enabled,
                AllStores = allStores,
                StoreCodes = stores ?? [StoreCode],
            },
        };

    /// <summary>策略对门店 1042 开了查找设备、平板已经报过一次位置：可以下定位 / 响铃的起点。</summary>
    private async Task<(DeviceAgentService Service, DeviceAgentDevice Device)> FindReadyAsync(DeviceAgentCommandSignal? signal = null)
    {
        var service = CreateService(signal: signal);
        var saved = await SaveFirstAsync(service, FindDeviceDocument());
        Assert.True(saved.Success, saved.Message);
        var device = await AuthenticatedDeviceAsync(service);
        Assert.True((await service.RecordHeartbeatAsync(device, Json(LocationHeartbeat()), "203.0.113.9")).Success);
        return (service, device);
    }

    private Task<List<DeviceAgentLocation>> LocationRowsAsync() =>
        _db.Queryable<DeviceAgentLocation>().OrderBy(item => item.Id).ToListAsync();

    [Fact]
    public async Task 查找设备_保存校验_启用必须选范围_门店规范化_不启用原样保留()
    {
        var service = CreateService();

        var noScope = await SaveFirstAsync(service, FindDeviceDocument(stores: []));
        Assert.Equal(DeviceAgentErrorCodes.PolicyInvalid, noScope.ErrorCode);
        Assert.Contains("查找设备", noScope.Message, StringComparison.Ordinal);
        var unknownStore = await SaveFirstAsync(service, FindDeviceDocument(stores: ["9999"]));
        Assert.Equal(DeviceAgentErrorCodes.PolicyInvalid, unknownStore.ErrorCode);
        Assert.Contains("9999", unknownStore.Message, StringComparison.Ordinal);

        // 不启用时名单原样保存（方便先配好再打开）；空白与重复被清掉。
        var disabled = await SaveFirstAsync(service, FindDeviceDocument(enabled: false, stores: [" 1042 ", "1042", ""]));
        Assert.True(disabled.Success, disabled.Message);
        var saved = disabled.Data!.Document.FindDevice!;
        Assert.False(saved.Enabled);
        Assert.Equal(new[] { StoreCode }, saved.StoreCodes);

        // 旧策略正文没有这一节：按不启用处理，保存后补成完整的一节。
        var legacy = await service.SavePolicyAsync(
            new DeviceAgentSavePolicyRequest
            {
                ExpectedPolicyVersion = disabled.Data.PolicyVersion,
                Document = new DeviceAgentPolicyDocument { FindDevice = null },
            },
            "admin");
        Assert.True(legacy.Success, legacy.Message);
        Assert.False(legacy.Data!.Document.FindDevice!.Enabled);
        Assert.Empty(legacy.Data.Document.FindDevice.StoreCodes);
    }

    [Fact]
    public async Task 查找设备_只对范围内的平板下发enabled_true_全部门店都开_字段名与管家约定一致()
    {
        var service = CreateService();
        Assert.True((await SaveFirstAsync(service, FindDeviceDocument())).Success);
        var inScope = await AuthenticatedDeviceAsync(service);
        var outOfScope = await AuthenticatedDeviceAsync(service, "1012");

        var wire = await service.GetDevicePolicyAsync(inScope);
        Assert.True(wire.Data!.FindDevice.Enabled);
        // 管家按名字取：findDevice.enabled；远程拍照第 1 期起每份都带 photo（没开拍照时 enabled=false）。
        Assert.Contains(
            "\"findDevice\":{\"enabled\":true,\"photo\":{\"enabled\":false,\"noticeAfterCapture\":true}}",
            WireJson(wire.Data),
            StringComparison.Ordinal);
        Assert.False((await service.GetDevicePolicyAsync(outOfScope)).Data!.FindDevice.Enabled);

        var all = await service.SavePolicyAsync(
            new DeviceAgentSavePolicyRequest
            {
                ExpectedPolicyVersion = wire.Data.PolicyVersion,
                Document = FindDeviceDocument(allStores: true, stores: []),
            },
            "admin");
        Assert.True(all.Success, all.Message);
        Assert.True((await service.GetDevicePolicyAsync(outOfScope)).Data!.FindDevice.Enabled);
    }

    [Fact]
    public async Task 查找设备_位置记录_首条必写_没变不写_移动满100米_换WiFi_换公网IP_满一小时_立即定位_错误变化才写()
    {
        var service = CreateService();
        var device = await AuthenticatedDeviceAsync(service);

        // 旧版管家没有位置一节：什么都不写。
        Assert.True((await service.RecordHeartbeatAsync(device, Json("""{"agentVersionCode":2}"""), "203.0.113.9")).Success);
        Assert.Empty(await LocationRowsAsync());

        Assert.True((await service.RecordHeartbeatAsync(device, Json(LocationHeartbeat()), "203.0.113.9")).Success);
        var first = Assert.Single(await LocationRowsAsync());
        Assert.Equal("periodic", first.Reason);
        Assert.Equal(-33.8688, first.Latitude);
        Assert.Equal(151.2093, first.Longitude);
        Assert.Equal(35, first.AccuracyMeters);
        Assert.Equal("fused", first.Provider);
        Assert.Equal("HB-Store", first.WifiSsid);
        Assert.Equal(Bssid, first.WifiBssid);
        Assert.Equal("203.0.113.9", first.ClientIp);
        Assert.Equal(87, first.BatteryPercent);
        Assert.True(first.Charging);
        Assert.Equal(StoreCode, first.StoreCode);
        Assert.Equal(device.Id, first.DeviceRowId);
        Assert.Equal(DateTimeOffset.FromUnixTimeMilliseconds(1796000000000).UtcDateTime, first.CapturedAtUtc);

        async Task<int> SendAsync(string heartbeat, string ip = "203.0.113.9", int minutesLater = 15)
        {
            _time.Advance(TimeSpan.FromMinutes(minutesLater));
            Assert.True((await service.RecordHeartbeatAsync(device, Json(heartbeat), ip)).Success);
            return (await LocationRowsAsync()).Count;
        }

        // 原地不动：不写。0.0004° 纬度约 44 米，算室内漂移，也不写。
        Assert.Equal(1, await SendAsync(LocationHeartbeat()));
        Assert.Equal(1, await SendAsync(LocationHeartbeat(latitude: -33.8692)));
        // 0.0012° 纬度约 133 米：写。
        Assert.Equal(2, await SendAsync(LocationHeartbeat(latitude: -33.8700)));
        // 换了 Wi-Fi、换了公网 IP：各写一条。
        Assert.Equal(3, await SendAsync(LocationHeartbeat(latitude: -33.8700, bssid: "aa:bb:cc:dd:ee:02")));
        Assert.Equal(4, await SendAsync(LocationHeartbeat(latitude: -33.8700, bssid: "aa:bb:cc:dd:ee:02"), ip: "198.51.100.7"));
        // 什么都没变，但离上一条满一小时：写一条当「一直在这里」的证据。
        Assert.Equal(4, await SendAsync(LocationHeartbeat(latitude: -33.8700, bssid: "aa:bb:cc:dd:ee:02"), ip: "198.51.100.7", minutesLater: 59));
        Assert.Equal(5, await SendAsync(LocationHeartbeat(latitude: -33.8700, bssid: "aa:bb:cc:dd:ee:02"), ip: "198.51.100.7", minutesLater: 1));
        // 总部点了「立即定位」的回报：什么都没变也写。
        Assert.Equal(6, await SendAsync(
            LocationHeartbeat(latitude: -33.8700, bssid: "aa:bb:cc:dd:ee:02", reason: "locate"), ip: "198.51.100.7", minutesLater: 1));
        // 定位关了：坐标没了、带上错误，写；同样的错误再报，不写。
        Assert.Equal(7, await SendAsync(
            LocationHeartbeat(latitude: null, bssid: "aa:bb:cc:dd:ee:02", error: "LOCATION_OFF"), ip: "198.51.100.7"));
        Assert.Equal(7, await SendAsync(
            LocationHeartbeat(latitude: null, bssid: "aa:bb:cc:dd:ee:02", error: "LOCATION_OFF"), ip: "198.51.100.7"));
        var off = (await LocationRowsAsync())[^1];
        Assert.Null(off.Latitude);
        Assert.Null(off.CapturedAtUtc);
        Assert.Null(off.Provider);
        Assert.Equal("LOCATION_OFF", off.ErrorCode);
        Assert.Equal("locate", (await LocationRowsAsync())[5].Reason);
    }

    [Fact]
    public async Task 查找设备_位置记录_写入时顺带删这台平板90天前的_别的平板不动()
    {
        var service = CreateService();
        var device = await AuthenticatedDeviceAsync(service);
        var other = await AuthenticatedDeviceAsync(service, "1012");
        var now = _time.GetUtcNow().UtcDateTime;
        foreach (var (owner, daysAgo) in new[] { (device, 91), (device, 89), (other, 91) })
        {
            await _db.Insertable(new DeviceAgentLocation
            {
                DeviceRowId = owner.Id,
                DeviceId = owner.DeviceId,
                StoreCode = owner.StoreCode,
                Reason = "periodic",
                ReceivedAtUtc = now.AddDays(-daysAgo),
                CreatedAt = now.AddDays(-daysAgo),
            }).ExecuteCommandAsync();
        }

        Assert.True((await service.RecordHeartbeatAsync(device, Json(LocationHeartbeat()), null)).Success);

        var rows = await LocationRowsAsync();
        Assert.Equal(3, rows.Count);
        Assert.DoesNotContain(rows, row => row.DeviceRowId == device.Id && row.ReceivedAtUtc < now.AddDays(-90));
        Assert.Contains(rows, row => row.DeviceRowId == other.Id && row.ReceivedAtUtc < now.AddDays(-90));
    }

    [Fact]
    public async Task 查找设备_设备列表里的心跳去掉位置一节_坐标只能从位置历史看_天数越界与设备不存在被拒()
    {
        var (service, device) = await FindReadyAsync();

        var listed = Assert.Single((await service.ListDevicesAsync()).Data!);
        Assert.True(listed.FindDeviceInScope);
        Assert.True(listed.FindDeviceReporting);
        Assert.True(listed.CanFindDevice);
        Assert.False(listed.LastHeartbeat!.Value.TryGetProperty("location", out _));
        // 其余部分原样保留：响铃状态与唤醒通道是给管理端显示的。
        Assert.Equal("CONNECTED", listed.LastHeartbeat.Value.GetProperty("wakeChannel").GetProperty("state").GetString());
        Assert.DoesNotContain("-33.8688", WireJson(listed), StringComparison.Ordinal);

        // 8 天前的一条：默认只看 7 天，查 30 天才带出来。
        var now = _time.GetUtcNow().UtcDateTime;
        await _db.Insertable(new DeviceAgentLocation
        {
            DeviceRowId = device.Id,
            DeviceId = device.DeviceId,
            StoreCode = device.StoreCode,
            Reason = "periodic",
            ReceivedAtUtc = now.AddDays(-8),
            Latitude = -33.9,
            Longitude = 151.1,
            CreatedAt = now.AddDays(-8),
        }).ExecuteCommandAsync();

        var history = await service.GetLocationHistoryAsync($" {device.DeviceId.ToUpperInvariant()} ", null);
        Assert.True(history.Success, history.Message);
        var latest = Assert.Single(history.Data!.Items);
        Assert.Equal(-33.8688, latest.Latitude);
        Assert.Equal("203.0.113.9", latest.ClientIp);
        Assert.Equal(DateTimeKind.Utc, latest.ReceivedAtUtc.Kind);
        Assert.Equal(StoreCode, history.Data.StoreCode);
        var month = await service.GetLocationHistoryAsync(device.DeviceId, 30);
        Assert.Equal(2, month.Data!.Items.Count);
        // 新的在前。
        Assert.True(month.Data.Items[0].ReceivedAtUtc > month.Data.Items[1].ReceivedAtUtc);

        foreach (var days in new[] { 0, 91 })
        {
            Assert.Equal(DeviceAgentErrorCodes.InvalidRequest, (await service.GetLocationHistoryAsync(device.DeviceId, days)).ErrorCode);
        }

        Assert.Equal(DeviceAgentErrorCodes.DeviceNotFound, (await service.GetLocationHistoryAsync(new string('0', 32), 7)).ErrorCode);

        // 吊销之后仍能看历史（找丢失的平板时正需要），但不能再下指令。
        Assert.True((await service.RevokeDeviceAsync(device.DeviceId, "admin")).Success);
        Assert.True((await service.GetLocationHistoryAsync(device.DeviceId, 7)).Success);
        Assert.Equal(
            DeviceAgentErrorCodes.DeviceRevoked,
            (await service.RequestFindDeviceCommandAsync(device.DeviceId, DeviceAgentCommandTypes.Locate, "admin")).ErrorCode);
    }

    [Fact]
    public async Task 查找设备_策略没覆盖或平板没上报位置时不让下_也不留记录()
    {
        var service = CreateService();
        Assert.True((await SaveFirstAsync(service, FindDeviceDocument())).Success);
        // 1012 不在范围内，哪怕它报了位置。
        var outOfScope = await AuthenticatedDeviceAsync(service, "1012");
        Assert.True((await service.RecordHeartbeatAsync(outOfScope, Json(LocationHeartbeat()), null)).Success);
        // 1042 在范围内，但管家是旧版，没报位置。
        var oldAgent = await AuthenticatedDeviceAsync(service);
        Assert.True((await service.RecordHeartbeatAsync(oldAgent, Json("""{"agentVersionCode":2}"""), null)).Success);

        foreach (var device in new[] { outOfScope, oldAgent })
        {
            foreach (var type in DeviceAgentCommandTypes.FindDevice)
            {
                Assert.Equal(
                    DeviceAgentErrorCodes.FindDeviceUnavailable,
                    (await service.RequestFindDeviceCommandAsync(device.DeviceId, type, "admin")).ErrorCode);
            }
        }

        Assert.Equal(
            DeviceAgentErrorCodes.InvalidRequest,
            (await service.RequestFindDeviceCommandAsync(oldAgent.DeviceId, DeviceAgentCommandTypes.ResetLockPassword, "admin")).ErrorCode);
        Assert.Equal(0, await _db.Queryable<DeviceAgentCommand>().CountAsync());
        Assert.All((await service.ListDevicesAsync()).Data!, item => Assert.False(item.CanFindDevice));
    }

    [Fact]
    public async Task 查找设备_定位与响铃_有效期_同类在等不重复下_停止响铃撤回还没送到的响铃_已送到的留给平板停()
    {
        var (service, device) = await FindReadyAsync();
        var requestedAt = _time.GetUtcNow().UtcDateTime;

        var locate = await service.RequestFindDeviceCommandAsync(device.DeviceId, DeviceAgentCommandTypes.Locate, "hq-admin");
        Assert.True(locate.Success, locate.Message);
        var locateCommand = locate.Data!.LatestFindCommand!;
        Assert.Equal("locate", locateCommand.Type);
        Assert.Equal(DeviceAgentCommandStatuses.Pending, locateCommand.Status);
        Assert.Equal(requestedAt.AddMinutes(30), locateCommand.ExpiresAtUtc);
        Assert.Equal("hq-admin", locateCommand.RequestedBy);
        Assert.Equal(
            DeviceAgentErrorCodes.CommandPending,
            (await service.RequestFindDeviceCommandAsync(device.DeviceId, DeviceAgentCommandTypes.Locate, "hq-admin")).ErrorCode);

        // 响铃：没送到平板就点了停止 → 直接撤回，不再下发。
        var ring = await service.RequestFindDeviceCommandAsync(device.DeviceId, DeviceAgentCommandTypes.Ring, "hq-admin");
        Assert.True(ring.Success, ring.Message);
        Assert.Equal(requestedAt.AddMinutes(10), ring.Data!.LatestFindCommand!.ExpiresAtUtc);
        var stop = await service.RequestFindDeviceCommandAsync(device.DeviceId, DeviceAgentCommandTypes.StopRing, "hq-admin");
        Assert.True(stop.Success, stop.Message);
        Assert.Equal("stop_ring", stop.Data!.LatestFindCommand!.Type);
        var cancelled = await _db.Queryable<DeviceAgentCommand>().SingleAsync(item => item.CommandType == "ring");
        Assert.Equal(DeviceAgentCommandStatuses.Cancelled, cancelled.Status);
        Assert.Equal("CANCELLED_BY_STOP_RING", cancelled.ResultDetail);

        var wire = (await service.GetDevicePolicyAsync(device)).Data!;
        Assert.Equal(new[] { "locate", "stop_ring" }, wire.Commands.Select(command => command.Type));

        // 平板回报两条都执行完，再下一次响铃并让平板取走：这时点停止，响铃留着等平板回报，停止响铃照常下发。
        // 开着查找设备的管家每次心跳都带位置一节；不带就说明平板那头没开，管理端不让再下。
        var ids = wire.Commands.Select(command => command.Id).ToList();
        Assert.True((await service.RecordHeartbeatAsync(device, Json($$"""
            {"location":{"reason":"locate","latitude":-33.8688,"longitude":151.2093},
             "lastCommandId":{{ids[1]}},"commandResults":[
              {"id":{{ids[0]}},"type":"locate","outcome":"DONE","detail":"fused 35m"},
              {"id":{{ids[1]}},"type":"stop_ring","outcome":"DONE","detail":"NOT_RINGING"}]}
            """), null)).Success);
        Assert.True((await service.RequestFindDeviceCommandAsync(device.DeviceId, DeviceAgentCommandTypes.Ring, "hq-admin")).Success);
        Assert.Single((await service.GetDevicePolicyAsync(device)).Data!.Commands);
        Assert.True((await service.RequestFindDeviceCommandAsync(device.DeviceId, DeviceAgentCommandTypes.StopRing, "hq-admin")).Success);
        var delivered = await _db.Queryable<DeviceAgentCommand>()
            .Where(item => item.CommandType == "ring" && item.Status == DeviceAgentCommandStatuses.Pending)
            .SingleAsync();
        Assert.NotNull(delivered.DeliveredAtUtc);

        // 过了 10 分钟没人取走的响铃与停止响铃：不再下发，列表里显示过期。
        _time.Advance(TimeSpan.FromMinutes(10));
        Assert.Empty((await service.GetDevicePolicyAsync(device)).Data!.Commands);
        var listed = Assert.Single((await service.ListDevicesAsync()).Data!);
        Assert.Equal(DeviceAgentCommandStatuses.Expired, listed.LatestFindCommand!.Status);
    }

    [Fact]
    public async Task 唤醒通道_有新指令立即回答_不在范围回enabled_false_没有指令等到超时()
    {
        var (service, device) = await FindReadyAsync();
        var outOfScope = await AuthenticatedDeviceAsync(service, "1012");

        var disabled = await service.WaitForCommandsAsync(outOfScope, 0, TimeSpan.FromSeconds(30), CancellationToken.None);
        Assert.Equal(new DeviceAgentWaitResponse(HasCommands: false, Enabled: false), disabled.Data);

        var idle = await service.WaitForCommandsAsync(device, 0, TimeSpan.FromMilliseconds(50), CancellationToken.None);
        Assert.Equal(new DeviceAgentWaitResponse(HasCommands: false, Enabled: true), idle.Data);

        var locate = await service.RequestFindDeviceCommandAsync(device.DeviceId, DeviceAgentCommandTypes.Locate, "admin");
        var commandId = locate.Data!.LatestFindCommand!.CommandId;
        var watch = System.Diagnostics.Stopwatch.StartNew();
        var pending = await service.WaitForCommandsAsync(device, commandId - 1, TimeSpan.FromSeconds(30), CancellationToken.None);
        Assert.Equal(new DeviceAgentWaitResponse(HasCommands: true, Enabled: true), pending.Data);
        Assert.True(watch.Elapsed < TimeSpan.FromSeconds(5));
        // 管家说已经处理到这一条了：不算新指令。
        var handled = await service.WaitForCommandsAsync(device, commandId, TimeSpan.FromMilliseconds(50), CancellationToken.None);
        Assert.False(handled.Data!.HasCommands);

        // 平板断开（请求被取消）：立即结束，不报错。
        using var cancel = new CancellationTokenSource(TimeSpan.FromMilliseconds(50));
        var aborted = await service.WaitForCommandsAsync(device, commandId, TimeSpan.FromSeconds(30), cancel.Token);
        Assert.True(aborted.Success);
        Assert.False(aborted.Data!.HasCommands);
    }

    [Fact]
    public async Task 唤醒通道_挂着的等待被新下的指令几秒内叫醒()
    {
        // 下指令的请求与平板挂着的长轮询是两个请求作用域：两个服务实例、两条库连接，只共用单例信号。
        var signal = new DeviceAgentCommandSignal();
        var (service, device) = await FindReadyAsync(signal);
        using var waiterDb = new SqlSugarClient(new ConnectionConfig
        {
            ConnectionString = $"DataSource={_dbPath}",
            DbType = DbType.Sqlite,
            IsAutoCloseConnection = true,
            InitKeyType = InitKeyType.Attribute,
        });
        var waiter = CreateService(signal: signal, db: waiterDb);

        var watch = System.Diagnostics.Stopwatch.StartNew();
        var waiting = waiter.WaitForCommandsAsync(device, 0, TimeSpan.FromSeconds(20), CancellationToken.None);
        await Task.Delay(200);
        Assert.False(waiting.IsCompleted);
        Assert.True((await service.RequestFindDeviceCommandAsync(device.DeviceId, DeviceAgentCommandTypes.Ring, "admin")).Success);

        var woke = await waiting.WaitAsync(TimeSpan.FromSeconds(10));
        Assert.Equal(new DeviceAgentWaitResponse(HasCommands: true, Enabled: true), woke.Data);
        Assert.True(watch.Elapsed < TimeSpan.FromSeconds(10));
    }

    [Fact]
    public void 查找设备_位置一节宽松解析_不合法的字段当没有()
    {
        static DeviceAgentReportedLocation? Parse(string location) =>
            DeviceAgentLocationRules.Parse(Json($$"""{"location":{{location}}}"""));

        Assert.Null(DeviceAgentLocationRules.Parse(Json("""{"agentVersionCode":3}""")));
        Assert.Null(Parse("\"乱写\""));
        // 经纬度必须成对且在范围内；精度、来源、取得时间、是否旧值都跟着坐标走。
        foreach (var bad in new[]
                 {
                     """{"latitude":91,"longitude":151,"accuracyMeters":10,"provider":"gps","stale":true}""",
                     """{"latitude":-33.8,"accuracyMeters":10}""",
                     """{"latitude":"-33.8","longitude":"151.2"}""",
                 })
        {
            var parsed = Parse(bad)!;
            Assert.False(parsed.HasCoordinates);
            Assert.Null(parsed.AccuracyMeters);
            Assert.Null(parsed.Provider);
            Assert.False(parsed.IsStale);
            Assert.Equal("periodic", parsed.Reason);
        }

        var odd = Parse("""
            {"reason":"LOCATE","latitude":-33.8,"longitude":151.2,"accuracyMeters":-1,"capturedAtMs":0,"stale":true,
             "error":"no fix","wifi":{"ssid":"  ","bssid":"AA:BB:CC:DD:EE:0F"},"battery":{"percent":101,"charging":"yes"}}
            """)!;
        Assert.True(odd.HasCoordinates);
        Assert.True(odd.IsStale);
        // reason 只认管家约定的小写 locate，其余一律按定时上报。
        Assert.Equal("periodic", odd.Reason);
        Assert.Null(odd.AccuracyMeters);
        Assert.Null(odd.CapturedAtUtc);
        Assert.Equal("INVALID", odd.ErrorCode);
        Assert.Null(odd.WifiSsid);
        Assert.Equal("aa:bb:cc:dd:ee:0f", odd.WifiBssid);
        Assert.Null(odd.BatteryPercent);
        Assert.Null(odd.Charging);
        Assert.Null(Parse("""{"wifi":{"bssid":"02:00:00:00:00:0"}}""")!.WifiBssid);

        // 0.001° 纬度约 111 米。
        Assert.InRange(DeviceAgentLocationRules.DistanceMeters(-33.8688, 151.2093, -33.8698, 151.2093), 110, 112);
    }

    [Fact]
    public async Task 管理端_查找设备被状态挡住回409_设备不存在回404_位置历史不缓存()
    {
        var service = CreateService();
        Assert.True((await SaveFirstAsync(service, FindDeviceDocument())).Success);
        var device = await AuthenticatedDeviceAsync(service);
        var controller = new DeviceAgentAdminController(service)
        {
            ControllerContext = new ControllerContext { HttpContext = new DefaultHttpContext() },
        };

        // 还没报过位置。
        Assert.IsType<ConflictObjectResult>(await controller.Locate(device.DeviceId));
        Assert.IsType<ConflictObjectResult>(await controller.Ring(device.DeviceId));
        Assert.IsType<ConflictObjectResult>(await controller.StopRing(device.DeviceId));
        Assert.IsType<NotFoundObjectResult>(await controller.Locate(new string('0', 32)));
        Assert.IsType<BadRequestObjectResult>(await controller.GetLocations(device.DeviceId, 0));
        Assert.IsType<OkObjectResult>(await controller.GetLocations(device.DeviceId, null));
        Assert.Equal("no-store", controller.Response.Headers.CacheControl.ToString());

        Assert.True((await service.RecordHeartbeatAsync(device, Json(LocationHeartbeat()), null)).Success);
        Assert.IsType<OkObjectResult>(await controller.Locate(device.DeviceId));
        Assert.IsType<ConflictObjectResult>(await controller.Locate(device.DeviceId));
    }

    [Fact]
    public async Task 管家接口_心跳带上来源公网IP_唤醒通道要本机凭据()
    {
        var service = CreateService();
        Assert.True((await SaveFirstAsync(service, FindDeviceDocument())).Success);
        var enrolled = await EnrollAsync(service);

        var anonymous = CreateController(service);
        Assert.IsType<UnauthorizedObjectResult>(await anonymous.WaitForCommands(0));

        var controller = CreateController(service, enrolled.DeviceId, enrolled.DeviceKey);
        controller.HttpContext.Connection.RemoteIpAddress = System.Net.IPAddress.Parse("203.0.113.44");
        Assert.IsType<OkObjectResult>(await controller.Heartbeat(Json(LocationHeartbeat())));
        Assert.Equal("203.0.113.44", Assert.Single(await LocationRowsAsync()).ClientIp);

        // 有一条还在等的指令：立即回答，不挂 25 秒。
        Assert.True((await service.RequestFindDeviceCommandAsync(enrolled.DeviceId, DeviceAgentCommandTypes.Locate, "admin")).Success);
        var answered = Assert.IsType<OkObjectResult>(await controller.WaitForCommands(null));
        var body = Assert.IsType<ApiResponse<DeviceAgentWaitResponse>>(answered.Value);
        Assert.Equal(new DeviceAgentWaitResponse(HasCommands: true, Enabled: true), body.Data);
        Assert.Equal("no-store", controller.Response.Headers.CacheControl.ToString());
        // 管家按名字取：data.hasCommands / data.enabled。
        Assert.Contains("\"hasCommands\":true,\"enabled\":true", WireJson(body), StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("DeviceRegistration.DeviceAgent.ViewLocation")]
    [InlineData("DeviceRegistration.DeviceAgent.FindDevice")]
    public void 查找设备权限码_已登记种子与可见面_不进角色模板_文案与迁移入库的一致(string code)
    {
        Assert.Contains(code, new[]
        {
            Permissions.DeviceRegistration.DeviceAgent.ViewLocation,
            Permissions.DeviceRegistration.DeviceAgent.FindDevice,
        });
        var seed = Assert.Single(PermissionSeedData.AllPermissions, item => item.Code == code);
        Assert.All(PermissionSeedData.RolePermissionTemplates, template => Assert.DoesNotContain(code, template.PermissionCodes));
        Assert.True(PermissionSurfaceCatalog.IsRegistered(code));
        Assert.Equal(new[] { "web" }, PermissionSurfaceCatalog.ResolveNames(code));
        var apply = BlazorApp.Api.Data.SchemaMigrations.DeviceAgentLocationSchema.ApplySql;
        Assert.Contains($"(N'{code}', N'{seed.Name}',", apply, StringComparison.Ordinal);
        Assert.Contains($"N'{seed.Description}')", apply, StringComparison.Ordinal);
        Assert.Contains($"N'{seed.Category}'", apply, StringComparison.Ordinal);
    }

    /// <summary>把日志按格式化后的文本收下来，用来核对审计日志里有什么、没有什么。</summary>
    private sealed class CapturingLogger : ILogger<DeviceAgentService>
    {
        public List<string> Messages { get; } = new();

        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;

        public bool IsEnabled(LogLevel logLevel) => true;

        public void Log<TState>(
            LogLevel logLevel,
            EventId eventId,
            TState state,
            Exception? exception,
            Func<TState, Exception?, string> formatter) =>
            Messages.Add(formatter(state, exception));
    }

    private DeviceAgentService CreateService(
        ILogger<DeviceAgentService>? logger = null,
        DeviceAgentCommandSignal? signal = null,
        ISqlSugarClient? db = null) =>
        new(db ?? _db, _rustdesk, _agent, logger ?? NullLogger<DeviceAgentService>.Instance, _time, signal);

    private static DeviceAgentController CreateController(
        IDeviceAgentService service,
        string? deviceId = null,
        string? deviceKey = null)
    {
        var context = new DefaultHttpContext();
        if (deviceId is not null)
        {
            context.Request.Headers[DeviceAgentController.DeviceIdHeader] = deviceId;
        }

        if (deviceKey is not null)
        {
            context.Request.Headers[DeviceAgentController.DeviceKeyHeader] = deviceKey;
        }

        return new DeviceAgentController(service) { ControllerContext = new ControllerContext { HttpContext = context } };
    }

    private static async Task<string> CreateTokenAsync(DeviceAgentService service, string storeCode = StoreCode)
    {
        var created = await service.CreateEnrollmentTokenAsync(
            new DeviceAgentCreateEnrollmentTokenRequest { StoreCode = storeCode },
            "admin");
        Assert.True(created.Success, created.Message);
        return created.Data!.Token;
    }

    private static async Task<DeviceAgentEnrollResponse> EnrollAsync(DeviceAgentService service, string storeCode = StoreCode)
    {
        var enrolled = await service.EnrollAsync(new DeviceAgentEnrollRequest
        {
            Token = await CreateTokenAsync(service, storeCode),
            Device = Json("""{"manufacturer":"LENOVO","model":"TB375FC","serialNumber":"HA1ABCDE","sdkInt":36}"""),
        });
        Assert.True(enrolled.Success, enrolled.Message);
        return enrolled.Data!;
    }

    private static async Task<DeviceAgentDevice> AuthenticatedDeviceAsync(DeviceAgentService service, string storeCode = StoreCode)
    {
        var enrolled = await EnrollAsync(service, storeCode);
        var device = await service.AuthenticateAsync(enrolled.DeviceId, enrolled.DeviceKey);
        Assert.NotNull(device);
        return device!;
    }

    private async Task SeedCashierBuildAsync(
        long versionCode,
        string sha256,
        string appKey = MobileAppKeys.PosIpad,
        string profile = "production",
        string mirrorStatus = MobileAppBuildService.CosMirrorStatusSucceeded)
    {
        await _db.Insertable(
                new MobileAppBuild
                {
                    Id = Guid.NewGuid(),
                    AppKey = appKey,
                    EasBuildId = $"local-{Guid.NewGuid():N}",
                    AccountName = "hb",
                    ProjectName = "pos-ipad",
                    Platform = "android",
                    Status = "finished",
                    BuildProfile = profile,
                    AppVersion = "1.0.0",
                    AppBuildVersion = versionCode.ToString(),
                    ArtifactUrl = $"https://expo.dev/artifacts/pos-{versionCode}.apk",
                    CosArtifactUrl = $"https://downloads.example/pos-{versionCode}.apk",
                    CosMirrorStatus = mirrorStatus,
                    ArtifactSha256 = sha256,
                    ArtifactSize = 4096,
                    CompletedAt = new DateTime(2026, 12, 4, 5, 6, 0, DateTimeKind.Utc),
                    ReceivedAt = DateTime.UtcNow,
                }
            )
            .ExecuteCommandAsync();
    }

    private static JsonElement Json(string json)
    {
        using var document = JsonDocument.Parse(json);
        return document.RootElement.Clone();
    }

    private sealed class MutableTimeProvider(DateTimeOffset now) : TimeProvider
    {
        private DateTimeOffset _now = now;

        public override DateTimeOffset GetUtcNow() => _now;

        public void Advance(TimeSpan delta) => _now += delta;
    }

    private sealed class FakeRustdeskArtifacts : IDeviceAgentRustdeskArtifactProvider
    {
        public static readonly DeviceAgentRustdeskArtifact Ready =
            new(6707, RustdeskSha, "/srv/rustdesk-hb7.apk", "rustdesk-hb7.apk", 30_000_000);

        public DeviceAgentRustdeskArtifact? Artifact { get; set; } = Ready;

        public DeviceAgentRustdeskArtifact? Get() => Artifact;

        public static readonly DeviceAgentRustdeskArtifact PilotReady =
            new(6708, new string('e', 64), "/srv/rustdesk-hb8.apk", "rustdesk-hb8.apk", 31_000_000);

        /// <summary>默认没配试点包（与线上现状一致）。</summary>
        public DeviceAgentRustdeskArtifact? Pilot { get; set; }

        public DeviceAgentRustdeskArtifact? GetPilot() => Pilot;
    }

    /// <summary>默认没配管家安装包（与线上现状一致），要测自升级的用例自己设成 Ready。</summary>
    private sealed class FakeAgentArtifacts : IDeviceAgentSelfArtifactProvider
    {
        public static readonly DeviceAgentSelfArtifact Ready =
            new(4, AgentSha, "/srv/hb-device-agent-4.apk", "hb-device-agent-4.apk", 5_000_000);

        public DeviceAgentSelfArtifact? Artifact { get; set; }

        public DeviceAgentSelfArtifact? Get() => Artifact;
    }
}

using System.Reflection;
using System.Text;
using System.Text.Json;
using BlazorApp.Api.Controllers;
using BlazorApp.Api.Features.Notifications;
using BlazorApp.Api.Models;
using BlazorApp.Api.Services.DeviceAgent;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using BlazorApp.Shared.Models.HBweb;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.Extensions.Logging;
using SqlSugar;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 设备管家「查找设备 · 远程拍照」第 1 期（方案 docs/plans/2026-12-06-android-device-agent-remote-photo.md）：
/// 纯规则（JPEG 尺寸、理由校验、相机状态、在不在门店）、策略 findDevice.photo 的保存与下发、
/// 下指令的拦截顺序与次数上限、平板上传（拒收 / 幂等 / 存储失败）、管理端看 / 下载 / 保全 / 删除与审计、30 天到期清理、控制器状态码。
/// </summary>
public sealed class DeviceAgentPhotoTests : IDisposable
{
    private const string StoreCode = "1042";
    private const string OtherStore = "1012";

    private static readonly string CameraHeartbeat = """
        {"agentVersionCode":7,"camera":{"permission":"GRANTED","lenses":{"front":true,"back":true},
         "disabledByPolicy":false,"toggleLocked":true,"pendingUploads":0,
         "lastCapture":{"commandId":1,"atMs":1765000000000,"front":"OK","back":"OK"}}}
        """;

    private readonly string _dbPath = Path.Combine(Path.GetTempPath(), $"device-agent-photo-{Guid.NewGuid():N}.db");
    private readonly ISqlSugarClient _db;

    /// <summary>「现在」：UTC 2026-12-06 02:00 = 悉尼 12-06 13:00。</summary>
    private readonly MutableTimeProvider _time = new(new DateTimeOffset(2026, 12, 6, 2, 0, 0, TimeSpan.Zero));
    private readonly ErrorCollectingLogger _log = new();
    private readonly FakePhotoStore _store = new();

    public DeviceAgentPhotoTests()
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
            typeof(Store),
            typeof(User)
        );
        // 自增列 SQLite 自动建表建不对，这几张表手写；生产库的真表由迁移脚本建，在 SQL Server 集成测试里验。
        _db.Ado.ExecuteCommand("""
            CREATE TABLE DeviceAgentCommand (
                CommandId INTEGER PRIMARY KEY AUTOINCREMENT, DeviceRowId TEXT NOT NULL, DeviceId TEXT NOT NULL,
                StoreCode TEXT NOT NULL, CommandType TEXT NOT NULL, Status TEXT NOT NULL, RequestedBy TEXT NOT NULL,
                RequestedAtUtc DATETIME NOT NULL, ExpiresAtUtc DATETIME NOT NULL, DeliveredAtUtc DATETIME NULL,
                FinishedAtUtc DATETIME NULL, ResultDetail TEXT NULL, CreatedAt DATETIME NOT NULL, CreatedBy TEXT NULL,
                UpdatedAt DATETIME NULL, UpdatedBy TEXT NULL, IsDeleted INTEGER NOT NULL DEFAULT 0)
            """);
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
        _db.Ado.ExecuteCommand("""
            CREATE TABLE DeviceAgentBatterySample (
                DeviceRowId TEXT NOT NULL, Seq INTEGER NOT NULL, SampledAtUtc DATETIME NOT NULL, ReceivedAtUtc DATETIME NOT NULL,
                Level INTEGER NULL, Status INTEGER NULL, Plugged INTEGER NULL, Health INTEGER NULL, ChargingState INTEGER NULL,
                ThermalStatus INTEGER NULL, TemperatureDeciC INTEGER NULL, VoltageMv INTEGER NULL,
                PRIMARY KEY (DeviceRowId, Seq))
            """);
        // 电池第 2 期起设备列表 / 详情会读日汇总表取估算健康度；缺表会记 warning，让 Dispose 的空日志断言失败。
        _db.Ado.ExecuteCommand("""
            CREATE TABLE DeviceAgentBatteryDaily (
                DeviceRowId TEXT NOT NULL, StatDate DATETIME NOT NULL, SampleCount INTEGER NOT NULL, PluggedMinutes INTEGER NOT NULL,
                MinLevel INTEGER NULL, MaxLevel INTEGER NULL, MaxTemperatureDeciC INTEGER NULL, AvgTemperatureDeciC INTEGER NULL,
                MinutesAtOrAbove42C INTEGER NOT NULL, MinutesAtOrAbove45C INTEGER NOT NULL, PluggedNotChargingMinutes INTEGER NOT NULL,
                MaxPluggedDropIn60Min INTEGER NULL, LastHealth INTEGER NULL, LastCycleCount INTEGER NULL,
                EstimatedCapacityMah INTEGER NULL, MaxThermalStatus INTEGER NULL, ComputedAtUtc DATETIME NOT NULL,
                PRIMARY KEY (DeviceRowId, StatDate))
            """);
        _db.Ado.ExecuteCommand("""
            CREATE TABLE DeviceAgentBatteryAlert (
                Id INTEGER PRIMARY KEY AUTOINCREMENT, DeviceRowId TEXT NOT NULL, DeviceId TEXT NOT NULL, StoreCode TEXT NOT NULL,
                AlertType TEXT NOT NULL, Severity INTEGER NOT NULL, OpenedAtUtc DATETIME NOT NULL, LastSeenAtUtc DATETIME NOT NULL,
                ClosedAtUtc DATETIME NULL, Detail TEXT NULL, NotifiedAtUtc DATETIME NULL, CreatedAt DATETIME NOT NULL,
                CreatedBy TEXT NULL, UpdatedAt DATETIME NULL, UpdatedBy TEXT NULL, IsDeleted INTEGER NOT NULL DEFAULT 0)
            """);
        _db.Ado.ExecuteCommand("""
            CREATE TABLE DeviceAgentPhoto (
                Id INTEGER PRIMARY KEY AUTOINCREMENT, PhotoGuid TEXT NOT NULL, CommandId INTEGER NOT NULL, DeviceRowId TEXT NOT NULL,
                DeviceId TEXT NOT NULL, StoreCode TEXT NOT NULL, Lens TEXT NOT NULL, CapturedAtUtc DATETIME NULL,
                ReceivedAtUtc DATETIME NOT NULL, Width INTEGER NOT NULL, Height INTEGER NOT NULL, Bytes INTEGER NOT NULL,
                Sha256 TEXT NOT NULL, IsDark INTEGER NOT NULL DEFAULT 0, ObjectKey TEXT NOT NULL, ExpiresAtUtc DATETIME NOT NULL,
                HeldBy TEXT NULL, HeldAtUtc DATETIME NULL, HoldReason TEXT NULL, PurgedAtUtc DATETIME NULL,
                CreatedAt DATETIME NOT NULL, CreatedBy TEXT NULL, UpdatedAt DATETIME NULL, UpdatedBy TEXT NULL,
                IsDeleted INTEGER NOT NULL DEFAULT 0)
            """);
        _db.Ado.ExecuteCommand("CREATE UNIQUE INDEX UX_DeviceAgentPhoto_Command ON DeviceAgentPhoto (CommandId, Lens)");
        _db.Ado.ExecuteCommand("""
            CREATE TABLE DeviceAgentPhotoEvent (
                Id INTEGER PRIMARY KEY AUTOINCREMENT, AtUtc DATETIME NOT NULL, EventType TEXT NOT NULL, Actor TEXT NOT NULL,
                ClientIp TEXT NULL, CommandId INTEGER NOT NULL, PhotoId INTEGER NULL, DeviceRowId TEXT NOT NULL,
                StoreCode TEXT NOT NULL, ReasonCode TEXT NULL, Detail TEXT NULL)
            """);
        // 设备列表、取策略、心跳、每日清理都会读丢失案件表。
        DeviceAgentLostModeTestTables.Create(_db);
        _db.Insertable(new Store { StoreCode = StoreCode, StoreName = "Test Store" }).ExecuteCommand();
        _db.Insertable(new Store { StoreCode = OtherStore, StoreName = "Other Store" }).ExecuteCommand();
    }

    public void Dispose()
    {
        Assert.Empty(_log.Errors);
        _db.Dispose();
        SqliteTempFileCleanup.DeleteIfExists(_dbPath);
    }

    // ------------------------------------------------------------ 纯规则

    [Fact]
    public void JPEG尺寸_跳过APP段读SOF_不是JPEG或截断或先遇到SOS都返回null()
    {
        Assert.Equal((1600, 1200), DeviceAgentPhotoRules.ReadJpegSize(Jpeg(1600, 1200)));
        // 渐进式（SOF2）同样认。
        Assert.Equal((800, 600), DeviceAgentPhotoRules.ReadJpegSize(Jpeg(800, 600, sofMarker: 0xC2)));
        // DHT（C4）不是 SOF，要跳过去继续找。
        Assert.Equal((10, 20), DeviceAgentPhotoRules.ReadJpegSize(Jpeg(10, 20, withDht: true)));

        Assert.Null(DeviceAgentPhotoRules.ReadJpegSize(Encoding.ASCII.GetBytes("not a jpeg at all")));
        Assert.Null(DeviceAgentPhotoRules.ReadJpegSize([0xFF, 0xD8]));
        var truncated = Jpeg(1600, 1200);
        Assert.Null(DeviceAgentPhotoRules.ReadJpegSize(truncated.AsSpan(0, 12)));
        // 先遇到 SOS（扫描数据开始）还没有 SOF：不合格。
        Assert.Null(DeviceAgentPhotoRules.ReadJpegSize([0xFF, 0xD8, 0xFF, 0xDA, 0x00, 0x02, 0xFF, 0xD9]));
        Assert.Null(DeviceAgentPhotoRules.ReadJpegSize(Jpeg(0, 1200)));
    }

    [Fact]
    public void 下指令理由_三选一_其它至少10字_最多200字_必须勾选知情_说明去首尾空格()
    {
        Assert.NotNull(DeviceAgentPhotoRules.ValidateRequest(null).Problem);
        Assert.NotNull(DeviceAgentPhotoRules.ValidateRequest(new DeviceAgentPhotoRequest { Acknowledged = true }).Problem);
        Assert.NotNull(DeviceAgentPhotoRules.ValidateRequest(Request("LOST", acknowledged: true)).Problem);
        Assert.NotNull(DeviceAgentPhotoRules.ValidateRequest(Request("OTHER", "  太短了  ", true)).Problem);
        Assert.NotNull(DeviceAgentPhotoRules.ValidateRequest(Request("NOT_FOUND_IN_STORE", new string('字', 201), true)).Problem);
        Assert.NotNull(DeviceAgentPhotoRules.ValidateRequest(Request("NOT_FOUND_IN_STORE", acknowledged: false)).Problem);
        Assert.NotNull(DeviceAgentPhotoRules.ValidateRequest(Request("NOT_FOUND_IN_STORE", acknowledged: null)).Problem);

        var ok = DeviceAgentPhotoRules.ValidateRequest(Request("OTHER", "  门店说平板被借去仓库了没还回来  ", true));
        Assert.Null(ok.Problem);
        Assert.Equal("OTHER", ok.ReasonCode);
        Assert.Equal("门店说平板被借去仓库了没还回来", ok.Note);
        var blank = DeviceAgentPhotoRules.ValidateRequest(Request("SUSPECTED_STOLEN", "   ", true));
        Assert.Null(blank.Problem);
        Assert.Null(blank.Note);

        Assert.NotNull(DeviceAgentPhotoRules.ValidateActionReason(null).Problem);
        Assert.NotNull(DeviceAgentPhotoRules.ValidateActionReason(new DeviceAgentPhotoActionRequest { Reason = " 太短 " }).Problem);
        Assert.NotNull(DeviceAgentPhotoRules.ValidateActionReason(new DeviceAgentPhotoActionRequest { Reason = new string('a', 201) }).Problem);
        Assert.Equal("交给警方备案", DeviceAgentPhotoRules.ValidateActionReason(new DeviceAgentPhotoActionRequest { Reason = " 交给警方备案 " }).Reason);
    }

    [Fact]
    public void 能不能拍_按吊销_范围_上报_权限_停用_镜头的顺序给原因()
    {
        var device = new DeviceAgentDevice { StoreCode = StoreCode };
        var policy = PhotoPolicy(StoreCode);
        var granted = Json(CameraHeartbeat);

        Assert.Null(DeviceAgentPhotoRules.UnavailableReason(device, policy, granted));
        Assert.Equal("REVOKED", DeviceAgentPhotoRules.UnavailableReason(
            new DeviceAgentDevice { StoreCode = StoreCode, RevokedAtUtc = DateTime.UtcNow }, policy, granted));
        Assert.Equal("NOT_IN_SCOPE", DeviceAgentPhotoRules.UnavailableReason(device, PhotoPolicy(OtherStore), granted));
        Assert.Equal("NOT_IN_SCOPE", DeviceAgentPhotoRules.UnavailableReason(device, null, granted));
        // 查找设备关着，拍照子开关开着也不算在范围内。
        var findOff = PhotoPolicy(StoreCode);
        findOff.Enabled = false;
        Assert.Equal("NOT_IN_SCOPE", DeviceAgentPhotoRules.UnavailableReason(device, findOff, granted));
        Assert.Equal("NOT_REPORTING", DeviceAgentPhotoRules.UnavailableReason(device, policy, Json("""{"camera":null}""")));
        Assert.Equal("NOT_REPORTING", DeviceAgentPhotoRules.UnavailableReason(device, policy, null));
        Assert.Equal("PERMISSION_NOT_GRANTED", DeviceAgentPhotoRules.UnavailableReason(
            device, policy, Json("""{"camera":{"permission":"NOT_ADMIN_GRANTABLE","lenses":{"front":true}}}""")));
        Assert.Equal("CAMERA_DISABLED", DeviceAgentPhotoRules.UnavailableReason(
            device, policy, Json("""{"camera":{"permission":"GRANTED","lenses":{"front":true},"disabledByPolicy":true}}""")));
        Assert.Equal("NO_CAMERA", DeviceAgentPhotoRules.UnavailableReason(
            device, policy, Json("""{"camera":{"permission":"GRANTED","lenses":{"front":false,"back":"yes"}}}""")));
        // 只有一只镜头也能拍。
        Assert.Null(DeviceAgentPhotoRules.UnavailableReason(
            device, policy, Json("""{"camera":{"permission":"GRANTED","lenses":{"back":true}}}""")));
    }

    [Fact]
    public void 在不在门店_BSSID或公网IP与门店常用的一致为STORE_都不一致为AWAY_没记录或太旧或门店无可比为UNKNOWN()
    {
        var now = new DateTime(2026, 12, 6, 2, 0, 0, DateTimeKind.Utc);
        var store = new List<DeviceAgentLocation>
        {
            Location(now.AddHours(-30), "aa:bb", "1.1.1.1"),
            Location(now.AddHours(-20), "aa:bb", "1.1.1.1"),
            Location(now.AddHours(-10), "cc:dd", "2.2.2.2"),
        };

        Assert.Equal("STORE", DeviceAgentPhotoRules.NetworkHint(Location(now.AddMinutes(-5), "aa:bb", "9.9.9.9"), store, now));
        Assert.Equal("STORE", DeviceAgentPhotoRules.NetworkHint(Location(now.AddMinutes(-5), null, "1.1.1.1"), store, now));
        Assert.Equal("AWAY", DeviceAgentPhotoRules.NetworkHint(Location(now.AddMinutes(-5), "ee:ff", "9.9.9.9"), store, now));
        Assert.Equal("AWAY", DeviceAgentPhotoRules.NetworkHint(Location(now.AddMinutes(-5), null, "9.9.9.9"), store, now));
        Assert.Equal("UNKNOWN", DeviceAgentPhotoRules.NetworkHint(null, store, now));
        Assert.Equal("UNKNOWN", DeviceAgentPhotoRules.NetworkHint(Location(now.AddHours(-3), "aa:bb", "1.1.1.1"), store, now));
        Assert.Equal("UNKNOWN", DeviceAgentPhotoRules.NetworkHint(Location(now.AddMinutes(-5), "aa:bb", null), [], now));
        Assert.Equal("UNKNOWN", DeviceAgentPhotoRules.NetworkHint(Location(now.AddMinutes(-5), null, null), store, now));
    }

    [Fact]
    public void 拍照时刻_合理范围内才收_心跳原文删掉lastCapture_能力字段保留()
    {
        var now = new DateTime(2026, 12, 6, 2, 0, 0, DateTimeKind.Utc);
        Assert.Equal(now.AddMinutes(-3), DeviceAgentPhotoRules.ParseCapturedAt(Ms(now.AddMinutes(-3)).ToString(), now));
        Assert.Null(DeviceAgentPhotoRules.ParseCapturedAt("abc", now));
        Assert.Null(DeviceAgentPhotoRules.ParseCapturedAt("1000", now));
        Assert.Null(DeviceAgentPhotoRules.ParseCapturedAt(Ms(now.AddDays(2)).ToString(), now));

        var stripped = DeviceAgentPhotoRules.WithoutLastCapture(Json(CameraHeartbeat))!.Value;
        var camera = stripped.GetProperty("camera");
        Assert.False(camera.TryGetProperty("lastCapture", out _));
        Assert.Equal("GRANTED", camera.GetProperty("permission").GetString());
        Assert.True(camera.GetProperty("toggleLocked").GetBoolean());
        Assert.Equal(7, stripped.GetProperty("agentVersionCode").GetInt32());
        var noCamera = Json("""{"model":"x"}""");
        Assert.Equal(noCamera.GetRawText(), DeviceAgentPhotoRules.WithoutLastCapture(noCamera)!.Value.GetRawText());
    }

    // ------------------------------------------------------------ 策略

    [Fact]
    public async Task 策略_拍照启用要求查找设备启用_要选门店或全部_门店要存在_旧正文没有photo按关()
    {
        var service = CreateService();
        var bad = await SaveAsync(service, 0, new DeviceAgentPolicyDocument
        {
            FindDevice = new DeviceAgentFindDevicePolicy
            {
                Enabled = false,
                Photo = new DeviceAgentFindDevicePhotoPolicy { Enabled = true, StoreCodes = [StoreCode] },
            },
        });
        Assert.False(bad.Success);
        Assert.Contains("先启用查找设备", bad.Message);

        var noStores = await SaveAsync(service, 0, new DeviceAgentPolicyDocument
        {
            FindDevice = new DeviceAgentFindDevicePolicy
            {
                Enabled = true,
                AllStores = true,
                Photo = new DeviceAgentFindDevicePhotoPolicy { Enabled = true },
            },
        });
        Assert.False(noStores.Success);
        Assert.Contains("远程拍照时要选门店", noStores.Message);

        var missing = await SaveAsync(service, 0, new DeviceAgentPolicyDocument
        {
            FindDevice = new DeviceAgentFindDevicePolicy
            {
                Enabled = true,
                AllStores = true,
                Photo = new DeviceAgentFindDevicePhotoPolicy { Enabled = true, StoreCodes = ["9999"] },
            },
        });
        Assert.False(missing.Success);

        // 关着的子开关照样保存门店名单（先配好再打开）；noticeAfterCapture 原样保存。
        var saved = await SaveAsync(service, 0, new DeviceAgentPolicyDocument
        {
            FindDevice = new DeviceAgentFindDevicePolicy
            {
                Enabled = true,
                AllStores = true,
                Photo = new DeviceAgentFindDevicePhotoPolicy { Enabled = false, StoreCodes = [" 1042 ", "1042"], NoticeAfterCapture = false },
            },
        });
        Assert.True(saved.Success, saved.Message);
        var photo = saved.Data!.Document.FindDevice.Photo;
        Assert.False(photo.Enabled);
        Assert.Equal([StoreCode], photo.StoreCodes);
        Assert.False(photo.NoticeAfterCapture);

        // 旧正文没有 photo 一节：反序列化后按关。
        var legacy = JsonSerializer.Deserialize<DeviceAgentPolicyDocument>(
            """{"findDevice":{"enabled":true,"allStores":true}}""",
            new JsonSerializerOptions(JsonSerializerDefaults.Web))!;
        Assert.False(legacy.FindDevice.Photo.Enabled);
        Assert.True(legacy.FindDevice.Photo.NoticeAfterCapture);
    }

    [Fact]
    public async Task 下发策略_拍照只对查找设备与拍照两个范围都覆盖的门店开_每份都带photo()
    {
        var service = CreateService();
        await EnablePhotoAsync(service, noticeAfterCapture: false);
        var inScope = await AuthenticatedDeviceAsync(service, StoreCode);
        var outOfScope = await AuthenticatedDeviceAsync(service, OtherStore);

        var on = (await service.GetDevicePolicyAsync(inScope)).Data!;
        Assert.True(on.FindDevice.Enabled);
        Assert.True(on.FindDevice.Photo.Enabled);
        Assert.False(on.FindDevice.Photo.NoticeAfterCapture);

        // 1012 在查找设备范围（全部门店）里，但不在拍照范围里。
        var off = (await service.GetDevicePolicyAsync(outOfScope)).Data!;
        Assert.True(off.FindDevice.Enabled);
        Assert.False(off.FindDevice.Photo.Enabled);

        var wire = WireJson(on);
        Assert.Contains("\"findDevice\":{\"enabled\":true,\"photo\":{\"enabled\":true,\"noticeAfterCapture\":false}}", wire);
    }

    // ------------------------------------------------------------ 下指令

    [Fact]
    public async Task 下指令_不在范围或没上报相机就拦住且不留记录_能拍时写指令与带理由的REQUESTED审计()
    {
        var service = CreateService();
        var device = await AuthenticatedDeviceAsync(service);

        var notInScope = await service.RequestPhotoCommandAsync(device.DeviceId, Request("NOT_FOUND_IN_STORE", acknowledged: true), "boss");
        Assert.Equal(DeviceAgentErrorCodes.PhotoUnavailable, notInScope.ErrorCode);

        await EnablePhotoAsync(service);
        var notReporting = await service.RequestPhotoCommandAsync(device.DeviceId, Request("NOT_FOUND_IN_STORE", acknowledged: true), "boss");
        Assert.Equal(DeviceAgentErrorCodes.PhotoUnavailable, notReporting.ErrorCode);
        Assert.Contains("还没开始上报相机状态", notReporting.Message);
        Assert.Equal(0, await _db.Queryable<DeviceAgentCommand>().CountAsync());

        await service.RecordHeartbeatAsync(device, Json(CameraHeartbeat));
        var badReason = await service.RequestPhotoCommandAsync(device.DeviceId, Request("OTHER", "太短", true), "boss");
        Assert.Equal(DeviceAgentErrorCodes.InvalidRequest, badReason.ErrorCode);
        Assert.Equal(0, await _db.Queryable<DeviceAgentCommand>().CountAsync());

        var ok = await service.RequestPhotoCommandAsync(
            device.DeviceId.ToUpperInvariant(),
            Request("SUSPECTED_STOLEN", "  早上开店发现平板不在收银台  ", true),
            "boss",
            "203.0.113.9");
        Assert.True(ok.Success, ok.Message);
        var command = Assert.Single(await _db.Queryable<DeviceAgentCommand>().ToListAsync());
        Assert.Equal("photo", command.CommandType);
        Assert.Equal("Pending", command.Status);
        Assert.Equal(TimeSpan.FromMinutes(30), command.ExpiresAtUtc - command.RequestedAtUtc);
        var requested = Assert.Single(await _db.Queryable<DeviceAgentPhotoEvent>().ToListAsync());
        Assert.Equal("REQUESTED", requested.EventType);
        Assert.Equal("boss", requested.Actor);
        Assert.Equal("203.0.113.9", requested.ClientIp);
        Assert.Equal("SUSPECTED_STOLEN", requested.ReasonCode);
        Assert.Equal("早上开店发现平板不在收银台", requested.Detail);
        Assert.Equal(command.CommandId, requested.CommandId);

        // 设备 DTO：能拍、最近一条拍照指令、心跳原文里 lastCapture 已删、photo 不混进查找类指令。
        var dto = ok.Data!;
        Assert.True(dto.PhotoInScope);
        Assert.True(dto.PhotoReporting);
        Assert.True(dto.CanTakePhoto);
        Assert.Null(dto.PhotoUnavailableReason);
        Assert.Equal(command.CommandId, dto.LatestPhotoCommand!.CommandId);
        Assert.Null(dto.LatestFindCommand);
        Assert.False(dto.LastHeartbeat!.Value.GetProperty("camera").TryGetProperty("lastCapture", out _));

        // 平板正在下发的策略里带上这条指令。
        var policy = (await service.GetDevicePolicyAsync(device)).Data!;
        Assert.Contains(policy.Commands, item => item.Id == command.CommandId && item.Type == "photo");
    }

    [Fact]
    public async Task 下指令_已有一条在等回409_24小时内最多3条失败的也算_过窗口后恢复_预检给剩余次数与下一个空位()
    {
        var service = CreateService();
        var device = await ReadyDeviceAsync(service);
        var start = Now;

        var first = (await TakeAsync(service, device)).Data!.LatestPhotoCommand!.CommandId;
        var pending = await TakeAsync(service, device);
        Assert.Equal(DeviceAgentErrorCodes.CommandPending, pending.ErrorCode);
        var precheck = (await service.GetPhotoPrecheckAsync(device.DeviceId)).Data!;
        Assert.True(precheck.CommandPending);
        Assert.Equal(2, precheck.QuotaRemaining);
        Assert.Equal(3, precheck.QuotaLimit);

        // 第一条失败（平板回报 FAILED），失败的也计次。
        await ReportAsync(service, device, first, "FAILED", "NOT_UNLOCKED");
        _time.Advance(TimeSpan.FromHours(1));
        var second = (await TakeAsync(service, device)).Data!.LatestPhotoCommand!.CommandId;
        await ReportAsync(service, device, second, "DONE", "front:OK back:OK");
        _time.Advance(TimeSpan.FromHours(1));
        var third = (await TakeAsync(service, device)).Data!.LatestPhotoCommand!.CommandId;
        await ReportAsync(service, device, third, "DONE", "front:OK back:OK");

        var full = await TakeAsync(service, device);
        Assert.Equal(DeviceAgentErrorCodes.PhotoQuotaExceeded, full.ErrorCode);
        precheck = (await service.GetPhotoPrecheckAsync(device.DeviceId)).Data!;
        Assert.Equal(0, precheck.QuotaRemaining);
        Assert.False(precheck.CommandPending);
        Assert.Equal(start.AddHours(24), precheck.QuotaNextSlotAtUtc);
        Assert.True(precheck.CanTakePhoto);

        // 第一条下达满 24 小时后多出一次。
        _time.Advance(TimeSpan.FromHours(22) + TimeSpan.FromSeconds(1));
        Assert.True((await TakeAsync(service, device)).Success);
        Assert.Equal(4, await _db.Queryable<DeviceAgentCommand>().CountAsync());
    }

    [Fact]
    public async Task 下指令_吊销回409_服务器没配照片存储时不让平板白拍()
    {
        var service = CreateService();
        var device = await ReadyDeviceAsync(service);
        _store.Configured = false;
        var noStorage = await TakeAsync(service, device);
        Assert.Equal(DeviceAgentErrorCodes.PhotoStorageUnavailable, noStorage.ErrorCode);
        Assert.Equal(0, await _db.Queryable<DeviceAgentCommand>().CountAsync());

        _store.Configured = true;
        await service.RevokeDeviceAsync(device.DeviceId, "admin");
        Assert.Equal(DeviceAgentErrorCodes.DeviceRevoked, (await TakeAsync(service, device)).ErrorCode);
        Assert.Equal(DeviceAgentErrorCodes.DeviceNotFound, (await service.RequestPhotoCommandAsync("nope", null, "boss")).ErrorCode);
    }

    [Fact]
    public async Task 预检_在不在门店只给结论_按这家店所有平板近7天的常用网络判断()
    {
        var service = CreateService();
        var device = await ReadyDeviceAsync(service);
        var other = await AuthenticatedDeviceAsync(service, StoreCode);
        Assert.Equal("UNKNOWN", (await service.GetPhotoPrecheckAsync(device.DeviceId)).Data!.Network);

        await InsertLocationAsync(other, Now.AddDays(-2), "aa:bb", "1.1.1.1");
        await InsertLocationAsync(other, Now.AddDays(-1), "aa:bb", "1.1.1.1");
        await InsertLocationAsync(device, Now.AddMinutes(-10), "ee:ff", "9.9.9.9");
        var away = (await service.GetPhotoPrecheckAsync(device.DeviceId)).Data!;
        Assert.Equal("AWAY", away.Network);
        Assert.Equal(Now.AddMinutes(-10), away.NetworkObservedAtUtc);

        await InsertLocationAsync(device, Now.AddMinutes(-1), "aa:bb", "9.9.9.9");
        Assert.Equal("STORE", (await service.GetPhotoPrecheckAsync(device.DeviceId)).Data!.Network);
    }

    // ------------------------------------------------------------ 上传

    [Fact]
    public async Task 上传_存私有对象_写元数据与UPLOADED_同一指令同一镜头重传回原编号不覆盖_设备DTO计数()
    {
        var service = CreateService();
        var device = await ReadyDeviceAsync(service);
        var commandId = (await TakeAsync(service, device)).Data!.LatestPhotoCommand!.CommandId;
        var bytes = Jpeg(1600, 1200, padding: 2000);

        var first = await service.RecordPhotoUploadAsync(device, commandId, "front", bytes, Ms(Now.AddSeconds(-30)).ToString(), "true");
        Assert.True(first.Success, first.Message);
        Assert.False(first.Data!.Duplicate);
        var again = await service.RecordPhotoUploadAsync(device, commandId, "front", Jpeg(800, 600), null, null);
        Assert.True(again.Data!.Duplicate);
        Assert.Equal(first.Data.PhotoId, again.Data.PhotoId);
        Assert.Single(_store.Objects);

        var row = Assert.Single(await _db.Queryable<DeviceAgentPhoto>().ToListAsync());
        Assert.Equal(1600, row.Width);
        Assert.Equal(1200, row.Height);
        Assert.Equal(bytes.Length, row.Bytes);
        Assert.True(row.IsDark);
        Assert.Equal(Now.AddSeconds(-30), row.CapturedAtUtc);
        Assert.Equal(Now.AddDays(30), row.ExpiresAtUtc);
        Assert.Equal(64, row.Sha256.Length);
        Assert.StartsWith($"device-agent/photos/2026/12/{device.DeviceId}/{commandId}-front-", row.ObjectKey);
        Assert.Equal(bytes, _store.Objects[row.ObjectKey]);
        var uploaded = Assert.Single(await _db.Queryable<DeviceAgentPhotoEvent>().Where(item => item.EventType == "UPLOADED").ToListAsync());
        Assert.Equal("device-agent", uploaded.Actor);
        Assert.Equal(row.Id, uploaded.PhotoId);

        Assert.True((await service.RecordPhotoUploadAsync(device, commandId, "back", Jpeg(1600, 1200), null, "false")).Success);
        var dto = Assert.Single((await service.ListDevicesAsync()).Data!);
        Assert.Equal(2, dto.LatestPhotoUploadedCount);
    }

    [Fact]
    public async Task 上传_别的平板的指令_不是photo_镜头不对_不是JPEG_尺寸过大_超24小时一律永久拒收_存储失败回可重试()
    {
        var service = CreateService();
        var device = await ReadyDeviceAsync(service);
        var otherDevice = await AuthenticatedDeviceAsync(service, StoreCode);
        var commandId = (await TakeAsync(service, device)).Data!.LatestPhotoCommand!.CommandId;
        var locate = await _db.Insertable(new DeviceAgentCommand
        {
            DeviceRowId = device.Id,
            DeviceId = device.DeviceId,
            StoreCode = StoreCode,
            CommandType = DeviceAgentCommandTypes.Locate,
            Status = DeviceAgentCommandStatuses.Pending,
            RequestedBy = "boss",
            RequestedAtUtc = Now,
            ExpiresAtUtc = Now.AddMinutes(30),
            CreatedAt = Now,
        }).ExecuteReturnBigIdentityAsync();

        async Task<string?> Upload(DeviceAgentDevice who, long id, string lens, byte[] body) =>
            (await service.RecordPhotoUploadAsync(who, id, lens, body, null, null)).ErrorCode;

        Assert.Equal(DeviceAgentErrorCodes.PhotoUploadRejected, await Upload(otherDevice, commandId, "front", Jpeg(10, 10)));
        Assert.Equal(DeviceAgentErrorCodes.PhotoUploadRejected, await Upload(device, locate, "front", Jpeg(10, 10)));
        Assert.Equal(DeviceAgentErrorCodes.PhotoUploadRejected, await Upload(device, commandId, "side", Jpeg(10, 10)));
        Assert.Equal(DeviceAgentErrorCodes.PhotoUploadRejected, await Upload(device, commandId, "front", Encoding.ASCII.GetBytes("<html>")));
        Assert.Equal(DeviceAgentErrorCodes.PhotoUploadRejected, await Upload(device, commandId, "front", Jpeg(4000, 3000)));
        Assert.Equal(DeviceAgentErrorCodes.PhotoUploadRejected, await Upload(device, commandId, "front", Jpeg(10, 10, padding: 620_000)));

        _store.FailWrites = true;
        Assert.Equal(DeviceAgentErrorCodes.PhotoStorageUnavailable, await Upload(device, commandId, "front", Jpeg(10, 10)));
        _store.FailWrites = false;

        _time.Advance(TimeSpan.FromHours(24) + TimeSpan.FromMinutes(1));
        Assert.Equal(DeviceAgentErrorCodes.PhotoUploadRejected, await Upload(device, commandId, "front", Jpeg(10, 10)));
        Assert.Empty(_store.Objects);
        Assert.Equal(0, await _db.Queryable<DeviceAgentPhoto>().CountAsync());
    }

    // ------------------------------------------------------------ 管理端

    [Fact]
    public async Task 列表与取图_按指令分组带理由_每看一次记VIEWED_下载记DOWNLOADED_看过的人去重()
    {
        var service = CreateService();
        var device = await ReadyDeviceAsync(service);
        var commandId = (await TakeAsync(service, device, "OTHER", "店长报告平板下班后没放回充电柜")).Data!.LatestPhotoCommand!.CommandId;
        var back = (await service.RecordPhotoUploadAsync(device, commandId, "back", Jpeg(1600, 1200), null, null)).Data!.PhotoId;
        var front = (await service.RecordPhotoUploadAsync(device, commandId, "front", Jpeg(1200, 1600), null, null)).Data!.PhotoId;
        await ReportAsync(service, device, commandId, "DONE", "front:OK back:OK");

        var view = await service.GetPhotoContentAsync(front.ToString(), download: false, "alice", "198.51.100.1");
        Assert.True(view.Success, view.Message);
        Assert.Equal(1200, DeviceAgentPhotoRules.ReadJpegSize(view.Data!.Bytes)!.Value.Width);
        await service.GetPhotoContentAsync(front.ToString(), download: false, "alice");
        var download = await service.GetPhotoContentAsync(back.ToString(), download: true, "bob");
        Assert.Equal($"device-{device.DeviceId}-{commandId}-back.jpg", download.Data!.FileName);

        var list = (await service.GetPhotoListAsync(device.DeviceId, null)).Data!;
        Assert.Equal(30, list.RetentionDays);
        var group = Assert.Single(list.Groups);
        Assert.Equal("Done", group.Status);
        Assert.Equal("front:OK back:OK", group.ResultDetail);
        Assert.Equal("OTHER", group.ReasonCode);
        Assert.Equal("店长报告平板下班后没放回充电柜", group.ReasonNote);
        Assert.Equal(3, group.ViewCount);
        Assert.Equal(["alice", "bob"], group.Viewers);
        // 先前摄后后摄。
        Assert.Equal(["front", "back"], group.Photos.Select(item => item.Lens));
        Assert.All(group.Photos, item => Assert.Equal("AVAILABLE", item.State));

        var events = await _db.Queryable<DeviceAgentPhotoEvent>().ToListAsync();
        Assert.Equal(2, events.Count(item => item.EventType == "VIEWED"));
        Assert.Equal("198.51.100.1", events.First(item => item.EventType == "VIEWED").ClientIp);
        Assert.Single(events, item => item.EventType == "DOWNLOADED" && item.Actor == "bob");

        Assert.Equal(DeviceAgentErrorCodes.PhotoNotFound, (await service.GetPhotoContentAsync("not-a-guid", false, "alice")).ErrorCode);
        Assert.Equal(DeviceAgentErrorCodes.PhotoNotFound, (await service.GetPhotoContentAsync(Guid.NewGuid().ToString(), false, "alice")).ErrorCode);
        Assert.Equal(DeviceAgentErrorCodes.InvalidRequest, (await service.GetPhotoListAsync(device.DeviceId, 91)).ErrorCode);
        _store.FailReads = true;
        Assert.Equal(DeviceAgentErrorCodes.PhotoStorageUnavailable, (await service.GetPhotoContentAsync(front.ToString(), false, "alice")).ErrorCode);
    }

    [Fact]
    public async Task 保全取消保全删除_都要理由_保全中不能删_删后元数据保留不能再取图_每步写审计()
    {
        var service = CreateService();
        var device = await ReadyDeviceAsync(service);
        var commandId = (await TakeAsync(service, device)).Data!.LatestPhotoCommand!.CommandId;
        var photoId = (await service.RecordPhotoUploadAsync(device, commandId, "front", Jpeg(10, 10), null, null)).Data!.PhotoId.ToString();
        var reason = new DeviceAgentPhotoActionRequest { Reason = "交给警方备案" };

        Assert.Equal(DeviceAgentErrorCodes.InvalidRequest, (await service.SetPhotoHoldAsync(photoId, true, null, "alice")).ErrorCode);
        var held = await service.SetPhotoHoldAsync(photoId, true, reason, "alice");
        Assert.True(held.Data!.Held);
        Assert.Equal("alice", held.Data.HeldBy);
        Assert.Equal("交给警方备案", held.Data.HoldReason);
        // 已经是保全状态：不重复记审计。
        await service.SetPhotoHoldAsync(photoId, true, reason, "alice");

        var blocked = await service.DeletePhotoAsync(photoId, new DeviceAgentPhotoActionRequest { Reason = "误拍删除" }, "alice");
        Assert.Equal(DeviceAgentErrorCodes.PhotoHeld, blocked.ErrorCode);
        Assert.Single(_store.Objects);

        var unheld = await service.SetPhotoHoldAsync(photoId, false, new DeviceAgentPhotoActionRequest { Reason = "案件已结束" }, "bob");
        Assert.False(unheld.Data!.Held);
        var deleted = await service.DeletePhotoAsync(photoId, new DeviceAgentPhotoActionRequest { Reason = "误拍删除" }, "bob", "198.51.100.2");
        Assert.True(deleted.Success, deleted.Message);
        Assert.Equal("DELETED", deleted.Data!.State);
        Assert.Empty(_store.Objects);

        Assert.Equal(DeviceAgentErrorCodes.PhotoNotFound, (await service.GetPhotoContentAsync(photoId, false, "alice")).ErrorCode);
        Assert.Equal(DeviceAgentErrorCodes.PhotoNotFound, (await service.DeletePhotoAsync(photoId, reason, "bob")).ErrorCode);
        var listed = Assert.Single(Assert.Single((await service.GetPhotoListAsync(device.DeviceId, 30)).Data!.Groups).Photos);
        Assert.Equal("DELETED", listed.State);
        Assert.NotNull(listed.RemovedAtUtc);

        var events = (await _db.Queryable<DeviceAgentPhotoEvent>().OrderBy(item => item.Id).ToListAsync())
            .Select(item => item.EventType)
            .ToList();
        Assert.Equal(["REQUESTED", "UPLOADED", "HELD", "UNHELD", "DELETED"], events);
    }

    [Fact]
    public async Task 每日清理_收到满30天且没保全的删对象并记PURGED_保全的留着_COS删失败的明天再试()
    {
        var service = CreateService();
        var device = await ReadyDeviceAsync(service);
        var commandId = (await TakeAsync(service, device)).Data!.LatestPhotoCommand!.CommandId;
        var front = (await service.RecordPhotoUploadAsync(device, commandId, "front", Jpeg(10, 10), null, null)).Data!.PhotoId.ToString();
        var back = (await service.RecordPhotoUploadAsync(device, commandId, "back", Jpeg(10, 10), null, null)).Data!.PhotoId.ToString();
        await service.SetPhotoHoldAsync(back, true, new DeviceAgentPhotoActionRequest { Reason = "交给警方备案" }, "alice");

        Assert.Equal(new DeviceAgentPhotoPurgeResult(0, 0), await service.PurgeExpiredPhotosAsync(CancellationToken.None));

        _time.Advance(TimeSpan.FromDays(30) + TimeSpan.FromMinutes(1));
        _store.FailDeletes = true;
        Assert.Equal(new DeviceAgentPhotoPurgeResult(0, 1), await service.PurgeExpiredPhotosAsync(CancellationToken.None));
        _store.FailDeletes = false;
        Assert.Equal(new DeviceAgentPhotoPurgeResult(1, 0), await service.PurgeExpiredPhotosAsync(CancellationToken.None));
        Assert.Equal(new DeviceAgentPhotoPurgeResult(0, 0), await service.PurgeExpiredPhotosAsync(CancellationToken.None));

        var photos = Assert.Single((await service.GetPhotoListAsync(device.DeviceId, 90)).Data!.Groups).Photos;
        Assert.Equal("EXPIRED", photos.Single(item => item.Lens == "front").State);
        Assert.Equal("AVAILABLE", photos.Single(item => item.Lens == "back").State);
        Assert.Single(_store.Objects);
        var purged = Assert.Single(await _db.Queryable<DeviceAgentPhotoEvent>().Where(item => item.EventType == "PURGED").ToListAsync());
        Assert.Equal("system", purged.Actor);
        Assert.Equal(DeviceAgentErrorCodes.PhotoNotFound, (await service.GetPhotoContentAsync(front, false, "alice")).ErrorCode);
    }

    // ------------------------------------------------------------ 控制器

    [Fact]
    public void 接口特性_上传有大小上限与限流_管理端拍照与看照片各一个权限码()
    {
        var upload = typeof(DeviceAgentController).GetMethod(nameof(DeviceAgentController.UploadPhoto))!;
        Assert.Equal("photos/{commandId:long}/{lens}", upload.GetCustomAttribute<HttpPutAttribute>()!.Template);
        Assert.Equal(DeviceAgentRateLimits.PhotoUploadPolicy, upload.GetCustomAttribute<EnableRateLimitingAttribute>()!.PolicyName);
        Assert.NotNull(upload.GetCustomAttribute<RequestSizeLimitAttribute>());
        Assert.Equal(600 * 1024, DeviceAgentPhotoValues.MaxUploadBytes);

        var admin = typeof(DeviceAgentAdminController);
        foreach (var (action, policy) in new[]
        {
            (nameof(DeviceAgentAdminController.GetPhotoPrecheck), Permissions.DeviceRegistration.DeviceAgent.TakePhoto),
            (nameof(DeviceAgentAdminController.TakePhoto), Permissions.DeviceRegistration.DeviceAgent.TakePhoto),
            (nameof(DeviceAgentAdminController.GetPhotos), Permissions.DeviceRegistration.DeviceAgent.ViewPhoto),
            (nameof(DeviceAgentAdminController.GetPhoto), Permissions.DeviceRegistration.DeviceAgent.ViewPhoto),
            (nameof(DeviceAgentAdminController.HoldPhoto), Permissions.DeviceRegistration.DeviceAgent.ViewPhoto),
            (nameof(DeviceAgentAdminController.UnholdPhoto), Permissions.DeviceRegistration.DeviceAgent.ViewPhoto),
            (nameof(DeviceAgentAdminController.DeletePhoto), Permissions.DeviceRegistration.DeviceAgent.ViewPhoto),
        })
        {
            Assert.Equal(policy, admin.GetMethod(action)!.GetCustomAttribute<AuthorizeAttribute>()!.Policy);
        }

        // 两个新权限码都只登记、不进任何角色模板。
        Assert.DoesNotContain(
            PermissionSeedData.RolePermissionTemplates.SelectMany(template => template.PermissionCodes),
            code => code is Permissions.DeviceRegistration.DeviceAgent.TakePhoto or Permissions.DeviceRegistration.DeviceAgent.ViewPhoto);
    }

    [Fact]
    public async Task 上传控制器_没凭据401_不是JPEG415_超大413_存储失败503_成功200()
    {
        var service = CreateService();
        var enrolled = await EnrollAsync(service);
        var device = (await service.AuthenticateAsync(enrolled.DeviceId, enrolled.DeviceKey))!;
        await MakeReadyAsync(service, device);
        var commandId = (await TakeAsync(service, device)).Data!.LatestPhotoCommand!.CommandId;

        Assert.IsType<UnauthorizedObjectResult>(
            await UploadController(service, null, null, "image/jpeg", Jpeg(10, 10)).UploadPhoto(commandId, "front"));
        var wrongType = await UploadController(service, enrolled.DeviceId, enrolled.DeviceKey, "image/png", Jpeg(10, 10))
            .UploadPhoto(commandId, "front");
        Assert.Equal(StatusCodes.Status415UnsupportedMediaType, Assert.IsType<ObjectResult>(wrongType).StatusCode);
        var tooBig = await UploadController(service, enrolled.DeviceId, enrolled.DeviceKey, "image/jpeg", Jpeg(10, 10, padding: 620_000))
            .UploadPhoto(commandId, "front");
        Assert.Equal(StatusCodes.Status413PayloadTooLarge, Assert.IsType<ObjectResult>(tooBig).StatusCode);
        var notJpeg = await UploadController(service, enrolled.DeviceId, enrolled.DeviceKey, "image/jpeg", [1, 2, 3])
            .UploadPhoto(commandId, "front");
        Assert.IsType<BadRequestObjectResult>(notJpeg);

        _store.FailWrites = true;
        var failed = await UploadController(service, enrolled.DeviceId, enrolled.DeviceKey, "image/jpeg", Jpeg(10, 10))
            .UploadPhoto(commandId, "front");
        Assert.Equal(StatusCodes.Status503ServiceUnavailable, Assert.IsType<ObjectResult>(failed).StatusCode);
        _store.FailWrites = false;

        var controller = UploadController(service, enrolled.DeviceId, enrolled.DeviceKey, "image/jpeg; charset=binary", Jpeg(10, 10));
        var ok = Assert.IsType<OkObjectResult>(await controller.UploadPhoto(commandId, "front"));
        Assert.False(Assert.IsType<ApiResponse<DeviceAgentPhotoUploadResult>>(ok.Value).Data!.Duplicate);
        Assert.Equal("no-store", controller.Response.Headers.CacheControl.ToString());
    }

    [Fact]
    public async Task 管理端控制器_次数满或不能拍回409_照片不存在回404_取图回JPEG字节不缓存_下载带文件名()
    {
        var service = CreateService();
        var device = await ReadyDeviceAsync(service);
        var controller = AdminController(service);
        var request = Request("NOT_FOUND_IN_STORE", acknowledged: true);

        Assert.IsType<OkObjectResult>(await controller.TakePhoto(device.DeviceId, request));
        Assert.IsType<ConflictObjectResult>(await controller.TakePhoto(device.DeviceId, request));
        Assert.IsType<NotFoundObjectResult>(await controller.TakePhoto("0123456789abcdef0123456789abcdef", request));
        Assert.IsType<BadRequestObjectResult>(await AdminController(service).GetPhotos(device.DeviceId, 0));

        var commandId = (await _db.Queryable<DeviceAgentCommand>().FirstAsync()).CommandId;
        var photoId = (await service.RecordPhotoUploadAsync(device, commandId, "front", Jpeg(10, 10), null, null)).Data!.PhotoId;
        var viewController = AdminController(service);
        var file = Assert.IsType<FileContentResult>(await viewController.GetPhoto(photoId.ToString(), null));
        Assert.Equal("image/jpeg", file.ContentType);
        Assert.Equal(string.Empty, file.FileDownloadName);
        Assert.Equal("no-store", viewController.Response.Headers.CacheControl.ToString());
        var downloaded = Assert.IsType<FileContentResult>(await AdminController(service).GetPhoto(photoId.ToString(), 1));
        Assert.EndsWith("-front.jpg", downloaded.FileDownloadName);
        Assert.IsType<NotFoundObjectResult>(await AdminController(service).GetPhoto(Guid.NewGuid().ToString(), null));

        await service.SetPhotoHoldAsync(photoId.ToString(), true, new DeviceAgentPhotoActionRequest { Reason = "交给警方备案" }, "alice");
        Assert.IsType<ConflictObjectResult>(
            await AdminController(service).DeletePhoto(photoId.ToString(), new DeviceAgentPhotoActionRequest { Reason = "误拍删除" }));

        _store.FailReads = true;
        var unavailable = await AdminController(service).GetPhoto(photoId.ToString(), null);
        Assert.Equal(StatusCodes.Status503ServiceUnavailable, Assert.IsType<ObjectResult>(unavailable).StatusCode);
    }

    // ------------------------------------------------------------ 第 2 期：传回推送与审计明细

    [Fact]
    public async Task 传回推送_第一张入库就推给发起人_只带平板与指令号_重传不推_第二张同一幂等键交给发布器去重()
    {
        var bossGuid = await InsertUserAsync("boss");
        var publisher = new RecordingPublisher();
        var service = CreateService(publisher);
        var device = await ReadyDeviceAsync(service);
        var commandId = (await TakeAsync(service, device)).Data!.LatestPhotoCommand!.CommandId;
        Assert.Empty(publisher.Requests);   // 下指令本身不推

        device.SerialNumber = null;   // 没有序列号：正文退回设备编号前 8 位
        Assert.True((await service.RecordPhotoUploadAsync(device, commandId, "front", Jpeg(1600, 1200), null, null)).Success);
        var sent = Assert.Single(publisher.Requests);
        Assert.Equal(AppNotificationTypes.DeviceAgentPhotoUploaded, sent.Type);
        Assert.Equal([bossGuid], sent.Audience.UserGuids);
        Assert.Null(sent.Audience.StoreCode);   // 只推发起人，不按门店群发
        Assert.Equal($"device-agent-photo:{commandId}", sent.DedupeKey);
        Assert.Equal(
            new Dictionary<string, string> { ["deviceId"] = device.DeviceId, ["commandId"] = commandId.ToString() },
            sent.Data);
        Assert.Equal(StoreCode, sent.StoreCode);
        Assert.Equal("Remote photo received", sent.Title);
        Assert.Equal($"Tablet {device.DeviceId[..8]} (store {StoreCode}) has uploaded the remote photo.", sent.Body);
        Assert.DoesNotContain(device.DeviceId, sent.Body);
        Assert.Equal(Now.AddDays(30), sent.ExpiresAtUtc);

        // 同一镜头重传：直接回 duplicate，不再走到推送。
        Assert.True((await service.RecordPhotoUploadAsync(device, commandId, "front", Jpeg(800, 600), null, null)).Data!.Duplicate);
        Assert.Single(publisher.Requests);

        // 第二只镜头：照样交给发布器，但幂等键相同，真实发布器只发第一条（去重在 NotificationPublisher 里，有它自己的测试）。
        device.SerialNumber = " HA2PLL59 ";   // 有序列号就写序列号（Web / 员工 App 也这样称呼平板）
        Assert.True((await service.RecordPhotoUploadAsync(device, commandId, "back", Jpeg(1600, 1200), null, null)).Success);
        Assert.Equal(2, publisher.Requests.Count);
        Assert.Equal(publisher.Requests[0].DedupeKey, publisher.Requests[1].DedupeKey);
        Assert.StartsWith("Tablet HA2PLL59 (store ", publisher.Requests[1].Body);
    }

    [Fact]
    public async Task 传回推送_发起人没有唯一的启用账号就不推_停用和删除的账号不算_推送抛错不影响上传()
    {
        var publisher = new RecordingPublisher();
        var service = CreateService(publisher);
        var device = await ReadyDeviceAsync(service);

        // 1) 账号不存在：不推，上传照常成功。
        var first = (await TakeAsync(service, device)).Data!.LatestPhotoCommand!.CommandId;
        Assert.True((await service.RecordPhotoUploadAsync(device, first, "front", Jpeg(10, 10), null, null)).Success);
        Assert.Empty(publisher.Requests);
        await ReportAsync(service, device, first, "DONE", "front:OK back:NO_CAMERA");

        // 2) 同名的启用账号有两个：不猜人，不推。
        var bossA = await InsertUserAsync("boss");
        var bossB = await InsertUserAsync("boss");
        var second = (await TakeAsync(service, device)).Data!.LatestPhotoCommand!.CommandId;
        Assert.True((await service.RecordPhotoUploadAsync(device, second, "front", Jpeg(10, 10), null, null)).Success);
        Assert.Empty(publisher.Requests);
        await ReportAsync(service, device, second, "DONE", "front:OK back:NO_CAMERA");

        // 3) 其中一个停用、另一个改成已删除再补一个启用的：只剩一个启用账号，推给它。
        await _db.Updateable<User>().SetColumns(user => user.IsActive == false).Where(user => user.UserGUID == bossA).ExecuteCommandAsync();
        await _db.Updateable<User>().SetColumns(user => user.IsDeleted == true).Where(user => user.UserGUID == bossB).ExecuteCommandAsync();
        var bossC = await InsertUserAsync("boss");
        var third = (await TakeAsync(service, device)).Data!.LatestPhotoCommand!.CommandId;
        Assert.True((await service.RecordPhotoUploadAsync(device, third, "front", Jpeg(10, 10), null, null)).Success);
        Assert.Equal([bossC], Assert.Single(publisher.Requests).Audience.UserGuids);

        // 4) 发布器抛错：照片已经存好，上传仍成功，只记一条警告。
        var throwing = CreateService(new ThrowingPublisher());
        Assert.True((await throwing.RecordPhotoUploadAsync(device, third, "back", Jpeg(10, 10), null, null)).Success);
        Assert.Equal(2, await _db.Queryable<DeviceAgentPhoto>().Where(photo => photo.CommandId == third).CountAsync());
        Assert.Contains(_log.Warnings, message => message.Contains("推送给发起人失败"));
        Assert.Empty(_log.Errors);
    }

    [Fact]
    public async Task 审计明细_默认30天新的在前_补平板编号与照片编号镜头_按门店平板类型操作人指令号筛_分页()
    {
        var service = CreateService();
        var device = await ReadyDeviceAsync(service);
        await _db.Updateable<DeviceAgentDevice>()
            .SetColumns(row => row.SerialNumber == "HA2PLL59")
            .Where(row => row.Id == device.Id)
            .ExecuteCommandAsync();
        var commandId = (await TakeAsync(service, device)).Data!.LatestPhotoCommand!.CommandId;   // REQUESTED，操作人 boss
        _time.Advance(TimeSpan.FromMinutes(1));
        var photoId = (await service.RecordPhotoUploadAsync(device, commandId, "back", Jpeg(1600, 1200), null, "true")).Data!.PhotoId;
        _time.Advance(TimeSpan.FromMinutes(1));
        Assert.True((await service.GetPhotoContentAsync(photoId.ToString(), false, "Boss", "10.0.0.9")).Success);

        // 别的门店一条（设备行不存在）、超出 30 天一条。
        await _db.Insertable(new DeviceAgentPhotoEvent
        {
            AtUtc = Now.AddMinutes(-5),
            EventType = "REQUESTED",
            Actor = "carol",
            CommandId = 999,
            DeviceRowId = Guid.NewGuid(),
            StoreCode = OtherStore,
            ReasonCode = "OTHER",
            Detail = "收银台旁边找不到这台平板",
        }).ExecuteCommandAsync();
        await _db.Insertable(new DeviceAgentPhotoEvent
        {
            AtUtc = Now.AddDays(-40),
            EventType = "VIEWED",
            Actor = "boss",
            CommandId = commandId,
            DeviceRowId = device.Id,
            StoreCode = StoreCode,
        }).ExecuteCommandAsync();

        var all = (await service.GetPhotoEventsAsync(null)).Data!;
        Assert.Equal((30, 1, 50, 4), (all.Days, all.Page, all.PageSize, all.Total));
        Assert.Equal(["VIEWED", "UPLOADED", "REQUESTED", "REQUESTED"], all.Items.Select(item => item.EventType));

        var viewed = all.Items[0];
        Assert.Equal(("Boss", "10.0.0.9", commandId, device.DeviceId, StoreCode), (viewed.Actor, viewed.ClientIp, viewed.CommandId, viewed.DeviceId, viewed.StoreCode));
        Assert.Equal((photoId, "back"), (viewed.PhotoId!.Value, viewed.Lens));
        Assert.Equal(DateTimeKind.Utc, viewed.AtUtc.Kind);
        var uploaded = all.Items[1];
        Assert.Equal("device-agent", uploaded.Actor);
        Assert.StartsWith("1600x1200 ", uploaded.Detail);
        Assert.EndsWith(" dark", uploaded.Detail);
        var requested = all.Items[2];
        Assert.Equal(("boss", "NOT_FOUND_IN_STORE"), (requested.Actor, requested.ReasonCode));
        Assert.Null(requested.PhotoId);
        Assert.Null(requested.Lens);
        Assert.Equal(string.Empty, all.Items[3].DeviceId);   // 设备行找不到回空字符串
        Assert.Null(all.Items[3].SerialNumber);
        Assert.All(all.Items.Take(3), item => Assert.Equal("HA2PLL59", item.SerialNumber));

        async Task<DeviceAgentPhotoEventPageDto> Query(DeviceAgentPhotoEventQuery query)
        {
            var result = await service.GetPhotoEventsAsync(query);
            Assert.True(result.Success, result.Message);
            return result.Data!;
        }

        Assert.Equal(5, (await Query(new() { Days = 60 })).Total);
        Assert.Equal(999, Assert.Single((await Query(new() { StoreCode = $" {OtherStore} " })).Items).CommandId);
        Assert.Equal(3, (await Query(new() { DeviceId = device.DeviceId })).Total);
        Assert.Equal(3, (await Query(new() { DeviceId = device.DeviceId.ToUpperInvariant() })).Total);   // 编号按小写比
        Assert.Equal(3, (await Query(new() { DeviceId = " HA2PLL59 " })).Total);   // 序列号也认
        var unknownDevice = await Query(new() { DeviceId = "no-such-device" });
        Assert.Equal((0, 0), (unknownDevice.Total, unknownDevice.Items.Count));
        Assert.Equal("VIEWED", Assert.Single((await Query(new() { EventType = "viewed" })).Items).EventType);
        Assert.Equal(2, (await Query(new() { Actor = "BOSS" })).Total);   // 不分大小写：boss 的 REQUESTED + Boss 的 VIEWED
        Assert.Equal(3, (await Query(new() { CommandId = commandId })).Total);
        var secondPage = await Query(new() { Page = 2, PageSize = 3 });
        Assert.Equal(4, secondPage.Total);
        Assert.Equal(999, Assert.Single(secondPage.Items).CommandId);
    }

    [Fact]
    public async Task 审计明细_参数不合法回INVALID_REQUEST_控制器不缓存()
    {
        var service = CreateService();
        foreach (var query in new DeviceAgentPhotoEventQuery[]
        {
            new() { Days = 0 },
            new() { Days = 367 },
            new() { Page = 0 },
            new() { PageSize = 0 },
            new() { PageSize = 201 },
            new() { EventType = "SEEN" },
            new() { CommandId = 0 },
            new() { StoreCode = new string('1', 41) },
            new() { DeviceId = new string('a', 65) },
            new() { Actor = new string('b', 101) },
        })
        {
            var result = await service.GetPhotoEventsAsync(query);
            Assert.False(result.Success);
            Assert.Equal(DeviceAgentErrorCodes.InvalidRequest, result.ErrorCode);
        }

        Assert.True((await service.GetPhotoEventsAsync(new() { Days = 366, PageSize = 200 })).Success);

        var controller = AdminController(service);
        Assert.IsType<OkObjectResult>(await controller.GetPhotoEvents(new DeviceAgentPhotoEventQuery()));
        Assert.Equal("no-store", controller.Response.Headers.CacheControl.ToString());
        Assert.IsType<BadRequestObjectResult>(await AdminController(service).GetPhotoEvents(new DeviceAgentPhotoEventQuery { Days = 0 }));
    }

    // ------------------------------------------------------------ 工具

    private DateTime Now => _time.GetUtcNow().UtcDateTime;

    private DeviceAgentService CreateService(INotificationPublisher? publisher = null) =>
        new(_db, new NoRustdesk(), new NoAgentArtifact(), _log, _time, null, _store, publisher);

    private static DeviceAgentAdminController AdminController(IDeviceAgentService service) =>
        new(service) { ControllerContext = new ControllerContext { HttpContext = new DefaultHttpContext() } };

    private static DeviceAgentController UploadController(
        IDeviceAgentService service,
        string? deviceId,
        string? deviceKey,
        string contentType,
        byte[] body)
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

        context.Request.ContentType = contentType;
        context.Request.ContentLength = body.Length;
        context.Request.Body = new MemoryStream(body);
        return new DeviceAgentController(service) { ControllerContext = new ControllerContext { HttpContext = context } };
    }

    private static DeviceAgentPhotoRequest Request(string? reasonCode, string? note = null, bool? acknowledged = true) =>
        new() { ReasonCode = reasonCode, ReasonNote = note, Acknowledged = acknowledged };

    private static DeviceAgentFindDevicePolicy PhotoPolicy(string storeCode) =>
        new()
        {
            Enabled = true,
            AllStores = true,
            Photo = new DeviceAgentFindDevicePhotoPolicy { Enabled = true, StoreCodes = [storeCode] },
        };

    private static async Task<ApiResponse<DeviceAgentPolicyDto>> SaveAsync(DeviceAgentService service, long expectedVersion, DeviceAgentPolicyDocument document) =>
        await service.SavePolicyAsync(new DeviceAgentSavePolicyRequest { ExpectedPolicyVersion = expectedVersion, Document = document }, "admin");

    /// <summary>查找设备开全部门店，拍照只开 1042。</summary>
    private static async Task EnablePhotoAsync(DeviceAgentService service, bool noticeAfterCapture = true)
    {
        var current = await service.GetPolicyAsync();
        var saved = await SaveAsync(service, current.Data?.PolicyVersion ?? 0, new DeviceAgentPolicyDocument
        {
            FindDevice = new DeviceAgentFindDevicePolicy
            {
                Enabled = true,
                AllStores = true,
                Photo = new DeviceAgentFindDevicePhotoPolicy
                {
                    Enabled = true,
                    StoreCodes = [StoreCode],
                    NoticeAfterCapture = noticeAfterCapture,
                },
            },
        });
        Assert.True(saved.Success, saved.Message);
    }

    /// <summary>策略已开拍照、平板已报相机可用的一台 1042 平板。</summary>
    private static async Task<DeviceAgentDevice> ReadyDeviceAsync(DeviceAgentService service)
    {
        var device = await AuthenticatedDeviceAsync(service, StoreCode);
        await MakeReadyAsync(service, device);
        return device;
    }

    private static async Task MakeReadyAsync(DeviceAgentService service, DeviceAgentDevice device)
    {
        await EnablePhotoAsync(service);
        Assert.True((await service.RecordHeartbeatAsync(device, Json(CameraHeartbeat))).Success);
    }

    private static Task<ApiResponse<DeviceAgentDeviceDto>> TakeAsync(
        DeviceAgentService service,
        DeviceAgentDevice device,
        string reasonCode = "NOT_FOUND_IN_STORE",
        string? note = null) =>
        service.RequestPhotoCommandAsync(device.DeviceId, Request(reasonCode, note, true), "boss");

    private static async Task ReportAsync(DeviceAgentService service, DeviceAgentDevice device, long commandId, string outcome, string detail)
    {
        var heartbeat = JsonSerializer.Serialize(new
        {
            camera = new { permission = "GRANTED", lenses = new { front = true, back = true } },
            commandResults = new[] { new { id = commandId, outcome, detail } },
        });
        Assert.True((await service.RecordHeartbeatAsync(device, Json(heartbeat))).Success);
    }

    private async Task InsertLocationAsync(DeviceAgentDevice device, DateTime receivedAt, string? bssid, string? ip) =>
        await _db.Insertable(new DeviceAgentLocation
        {
            DeviceRowId = device.Id,
            DeviceId = device.DeviceId,
            StoreCode = device.StoreCode,
            Reason = "periodic",
            ReceivedAtUtc = receivedAt,
            WifiBssid = bssid,
            ClientIp = ip,
            CreatedAt = receivedAt,
        }).ExecuteCommandAsync();

    private static DeviceAgentLocation Location(DateTime receivedAt, string? bssid, string? ip) =>
        new() { ReceivedAtUtc = receivedAt, WifiBssid = bssid, ClientIp = ip };

    private static async Task<DeviceAgentEnrollResponse> EnrollAsync(DeviceAgentService service, string storeCode = StoreCode)
    {
        var token = await service.CreateEnrollmentTokenAsync(new DeviceAgentCreateEnrollmentTokenRequest { StoreCode = storeCode }, "admin");
        Assert.True(token.Success, token.Message);
        var enrolled = await service.EnrollAsync(new DeviceAgentEnrollRequest
        {
            Token = token.Data!.Token,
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

    /// <summary>
    /// 拼一个最小的 JPEG 头：SOI + APP0 +（可选 DHT）+ SOF + 可选的 COM 填充 + EOI。只用来测尺寸读取与大小上限，不是能显示的图。
    /// </summary>
    private static byte[] Jpeg(int width, int height, byte sofMarker = 0xC0, bool withDht = false, int padding = 0)
    {
        var bytes = new List<byte> { 0xFF, 0xD8 };
        bytes.AddRange([0xFF, 0xE0, 0x00, 0x10, (byte)'J', (byte)'F', (byte)'I', (byte)'F', 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]);
        if (withDht)
        {
            bytes.AddRange([0xFF, 0xC4, 0x00, 0x04, 0x00, 0x00]);
        }

        bytes.AddRange([0xFF, sofMarker, 0x00, 0x11, 0x08, (byte)(height >> 8), (byte)height, (byte)(width >> 8), (byte)width, 0x03,
            0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01]);
        while (padding > 0)
        {
            var chunk = Math.Min(padding, 65_000);
            bytes.AddRange([0xFF, 0xFE, (byte)((chunk + 2) >> 8), (byte)(chunk + 2)]);
            bytes.AddRange(new byte[chunk]);
            padding -= chunk;
        }

        bytes.AddRange([0xFF, 0xD9]);
        return bytes.ToArray();
    }

    private static long Ms(DateTime utc) => new DateTimeOffset(DateTime.SpecifyKind(utc, DateTimeKind.Utc)).ToUnixTimeMilliseconds();

    private static JsonElement Json(string json)
    {
        using var document = JsonDocument.Parse(json);
        return document.RootElement.Clone();
    }

    private static string WireJson<T>(T value) =>
        JsonSerializer.Serialize(
            value,
            new JsonSerializerOptions(JsonSerializerDefaults.Web)
            {
                DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull,
            });

    /// <summary>内存里的照片存储：可以切换「没配置」「写 / 读 / 删失败」。</summary>
    private sealed class FakePhotoStore : IDeviceAgentPhotoStore
    {
        public Dictionary<string, byte[]> Objects { get; } = new(StringComparer.Ordinal);
        public bool Configured { get; set; } = true;
        public bool FailWrites { get; set; }
        public bool FailReads { get; set; }
        public bool FailDeletes { get; set; }

        public bool IsConfigured => Configured;

        public Task<ApiResponse<string>> SaveAsync(string objectKey, byte[] bytes, CancellationToken cancellationToken = default)
        {
            if (FailWrites)
            {
                return Task.FromResult(ApiResponse<string>.Error("boom", DeviceAgentErrorCodes.PhotoStorageUnavailable));
            }

            Objects[objectKey] = bytes;
            return Task.FromResult(ApiResponse<string>.OK(objectKey));
        }

        public Task<ApiResponse<byte[]>> ReadAsync(string objectKey, CancellationToken cancellationToken = default) =>
            Task.FromResult(!FailReads && Objects.TryGetValue(objectKey, out var bytes)
                ? ApiResponse<byte[]>.OK(bytes)
                : ApiResponse<byte[]>.Error("boom", DeviceAgentErrorCodes.PhotoStorageUnavailable));

        public Task<ApiResponse<bool>> DeleteAsync(string objectKey, CancellationToken cancellationToken = default)
        {
            if (FailDeletes)
            {
                return Task.FromResult(ApiResponse<bool>.Error("boom", DeviceAgentErrorCodes.PhotoStorageUnavailable));
            }

            Objects.Remove(objectKey);
            return Task.FromResult(ApiResponse<bool>.OK(true));
        }
    }

    private sealed class MutableTimeProvider(DateTimeOffset now) : TimeProvider
    {
        private DateTimeOffset _now = now;

        public override DateTimeOffset GetUtcNow() => _now;

        public void Advance(TimeSpan delta) => _now += delta;
    }

    private sealed class ErrorCollectingLogger : ILogger<DeviceAgentService>
    {
        public List<string> Errors { get; } = new();
        public List<string> Warnings { get; } = new();

        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;

        public bool IsEnabled(LogLevel logLevel) => true;

        public void Log<TState>(
            LogLevel logLevel,
            EventId eventId,
            TState state,
            Exception? exception,
            Func<TState, Exception?, string> formatter)
        {
            if (logLevel >= LogLevel.Error)
            {
                Errors.Add($"{formatter(state, exception)} {exception}");
            }
            else if (logLevel == LogLevel.Warning)
            {
                Warnings.Add(formatter(state, exception));
            }
        }
    }

    private async Task<string> InsertUserAsync(string username)
    {
        var userGuid = Guid.NewGuid().ToString();
        await _db.Insertable(new User
        {
            UserGUID = userGuid,
            Username = username,
            Email = $"{userGuid}@example.test",
            PasswordHash = "x",
        }).ExecuteCommandAsync();
        return userGuid;
    }

    /// <summary>只记下请求、不落库的发布器（真实发布器的落库与去重有它自己的测试）。</summary>
    private sealed class RecordingPublisher : INotificationPublisher
    {
        public List<NotificationPublishRequest> Requests { get; } = new();

        public Task<NotificationPublishResult> PublishAsync(NotificationPublishRequest request, CancellationToken cancellationToken = default)
        {
            Requests.Add(request);
            return Task.FromResult(new NotificationPublishResult(Guid.NewGuid().ToString("N"), 1, Deduplicated: false));
        }

        public Task<bool> RevokeAsync(string dedupeKey, CancellationToken cancellationToken = default) => Task.FromResult(false);
    }

    private sealed class ThrowingPublisher : INotificationPublisher
    {
        public Task<NotificationPublishResult> PublishAsync(NotificationPublishRequest request, CancellationToken cancellationToken = default) =>
            throw new InvalidOperationException("推送通道坏了");

        public Task<bool> RevokeAsync(string dedupeKey, CancellationToken cancellationToken = default) => Task.FromResult(false);
    }

    private sealed class NoRustdesk : IDeviceAgentRustdeskArtifactProvider
    {
        public DeviceAgentRustdeskArtifact? Get() => null;
    }

    private sealed class NoAgentArtifact : IDeviceAgentSelfArtifactProvider
    {
        public DeviceAgentSelfArtifact? Get() => null;
    }
}

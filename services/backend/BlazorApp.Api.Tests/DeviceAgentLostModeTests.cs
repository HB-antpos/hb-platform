using System.Globalization;
using System.Reflection;
using System.Security.Claims;
using System.Text.Json;
using BlazorApp.Api.Controllers;
using BlazorApp.Api.Features.Notifications;
using BlazorApp.Api.Models;
using BlazorApp.Api.Security;
using BlazorApp.Api.Services.DeviceAgent;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using BlazorApp.Shared.Models.HBweb;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Routing;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.Extensions.Logging;
using SqlSugar;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 丢失模式的两张表在 SQLite 里的手写建表（自增列自动建表建不对）。设备列表、取策略、心跳都会读案件表，
/// 所以其它设备管家的测试类也要建。生产库的真表由迁移脚本建，在 SQL Server 集成测试里验。
/// </summary>
internal static class DeviceAgentLostModeTestTables
{
    public static void Create(ISqlSugarClient db)
    {
        db.Ado.ExecuteCommand("""
            CREATE TABLE DeviceAgentLostCase (
                Id INTEGER PRIMARY KEY AUTOINCREMENT, DeviceRowId TEXT NOT NULL, DeviceId TEXT NOT NULL, StoreCode TEXT NOT NULL,
                IsOpen INTEGER NOT NULL, Status TEXT NOT NULL, ReasonCode TEXT NOT NULL, ReasonNote TEXT NULL,
                ContactPhone TEXT NOT NULL, Message TEXT NOT NULL, Rev INTEGER NOT NULL, PinCipher TEXT NULL,
                PinAppliedAtUtc DATETIME NULL, LockedAtUtc DATETIME NULL, AutoPhoto INTEGER NOT NULL DEFAULT 0,
                AutoPhotoUntilUtc DATETIME NULL, LastAutoPhotoAtUtc DATETIME NULL, AutoPhotoCheckedAtUtc DATETIME NULL,
                LastContactAtUtc DATETIME NULL, LastReconnectAtUtc DATETIME NULL, ReconnectCount INTEGER NOT NULL DEFAULT 0,
                ReconnectUnacknowledged INTEGER NOT NULL DEFAULT 0, LastLocationSeq INTEGER NOT NULL DEFAULT 0,
                MarkedBy TEXT NOT NULL, MarkedAtUtc DATETIME NOT NULL, FoundBy TEXT NULL, FoundAtUtc DATETIME NULL,
                FoundReason TEXT NULL, FoundNote TEXT NULL, ClosedAtUtc DATETIME NULL, RetainUntilUtc DATETIME NULL,
                CreatedAt DATETIME NOT NULL, CreatedBy TEXT NULL, UpdatedAt DATETIME NULL, UpdatedBy TEXT NULL,
                IsDeleted INTEGER NOT NULL DEFAULT 0)
            """);
        // 与生产同样的过滤唯一索引：一台平板最多一个开着的案件。
        db.Ado.ExecuteCommand(
            "CREATE UNIQUE INDEX UX_DeviceAgentLostCase_OpenDevice ON DeviceAgentLostCase (DeviceRowId) WHERE IsOpen = 1");
        db.Ado.ExecuteCommand("""
            CREATE TABLE DeviceAgentLostEvent (
                Id INTEGER PRIMARY KEY AUTOINCREMENT, CaseId INTEGER NOT NULL, DeviceRowId TEXT NOT NULL, EventType TEXT NOT NULL,
                Actor TEXT NOT NULL, ClientIp TEXT NULL, CommandId INTEGER NULL, Detail TEXT NULL, AtUtc DATETIME NOT NULL)
            """);
    }
}

/// <summary>
/// 设备管家「查找设备 · 丢失模式」（方案 docs/plans/2026-12-06-android-device-agent-lost-mode.md，10 项拍板全按推荐）：
/// 标记的拦截与防误标、PIN 加密与下发、平板确认、重新联网（去抖、推送）、自动拍照的每个条件、位置补传的去重与丢弃、
/// 已找回到平板确认结案、保留期清理、控制器权限与状态码。
/// </summary>
public sealed class DeviceAgentLostModeTests : IDisposable
{
    private const string StoreCode = "1042";
    private const string OtherStore = "1012";
    private const string Serial = "HA1ABCDE";
    private const string StoreIp = "203.0.113.10";
    private const string StoreBssid = "aa:aa:aa:aa:aa:01";
    private const string OutsideIp = "198.51.100.77";
    private const string Phone = "(02) 9000 0000";
    private const string Message = "This tablet has been reported lost. Please call the number below.";

    private readonly string _dbPath = Path.Combine(Path.GetTempPath(), $"device-agent-lost-{Guid.NewGuid():N}.db");
    private readonly ISqlSugarClient _db;
    private readonly MutableTimeProvider _time = new(new DateTimeOffset(2026, 12, 7, 2, 0, 0, TimeSpan.Zero));
    private readonly ErrorCollectingLogger _log = new();
    private readonly FakePhotoStore _store = new();
    private readonly RecordingPublisher _publisher = new();
    private readonly FakeRecipients _recipients = new();
    private readonly DeviceAgentCommandSignal _signal = new();
    private readonly DeviceAgentLostPinProtector _pins = DeviceAgentLostPinProtector.Create(new EphemeralDataProtectionProvider());

    public DeviceAgentLostModeTests()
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
        DeviceAgentLostModeTestTables.Create(_db);
        _db.Insertable(new Store { StoreCode = StoreCode, StoreName = "Test Store" }).ExecuteCommand();
        _db.Insertable(new Store { StoreCode = OtherStore, StoreName = "Other Store" }).ExecuteCommand();
    }

    public void Dispose()
    {
        // 附带的记录（联系、状态、推送）出错只记日志，不会让接口失败；这里保证它们没有悄悄出错。
        Assert.Empty(_log.Errors);
        _db.Dispose();
        SqliteTempFileCleanup.DeleteIfExists(_dbPath);
    }

    // ------------------------------------------------------------ 纯规则

    [Fact]
    public void PIN_八位数字_弱码重抽()
    {
        foreach (var weak in new[] { "11111111", "12121212", "12345678", "34567890", "87654321", "32109876" })
        {
            Assert.True(DeviceAgentLostRules.IsWeakPin(weak), weak);
        }

        Assert.False(DeviceAgentLostRules.IsWeakPin("48302917"));
        Assert.False(DeviceAgentLostRules.IsWeakPin("12345679"));
        var pins = Enumerable.Range(0, 200).Select(_ => DeviceAgentLostRules.NewPin()).ToList();
        Assert.All(pins, pin =>
        {
            Assert.Matches("^[0-9]{8}$", pin);
            Assert.False(DeviceAgentLostRules.IsWeakPin(pin));
        });
        Assert.True(pins.Distinct().Count() > 190);
    }

    [Theory]
    [InlineData("+61 2 9000 0000", true)]
    [InlineData("(02) 9000-0000", true)]
    [InlineData("0412 345 678", true)]
    [InlineData("+61412345678", true)]
    [InlineData("1300 123 456", true)]
    [InlineData("1800 123 456", true)]
    [InlineData("13 12 13", true)]
    [InlineData("", false)]
    [InlineData("000", false)]
    [InlineData("12345", false)]
    [InlineData("+86 138 0000 0000", false)]
    [InlineData("02 9000 000", false)]
    [InlineData("call me", false)]
    public void 锁屏电话_只认澳洲号码(string input, bool valid)
    {
        var (phone, problem) = DeviceAgentLostRules.ValidatePhone($"  {input}  ");
        Assert.Equal(valid, problem is null);
        // 存原文（去首尾空格），不改写成纯数字：锁屏上要看得清。
        Assert.Equal(valid ? input : null, phone);
    }

    [Fact]
    public void 重新联网阈值_平时10分钟_平板没解锁时40分钟_没联系过也算()
    {
        var now = new DateTime(2026, 12, 7, 2, 0, 0, DateTimeKind.Utc);
        Assert.True(DeviceAgentLostRules.IsReconnect(null, lockedBefore: false, now));
        Assert.False(DeviceAgentLostRules.IsReconnect(now.AddMinutes(-9), lockedBefore: false, now));
        Assert.True(DeviceAgentLostRules.IsReconnect(now.AddMinutes(-10), lockedBefore: false, now));
        // 没解锁时只剩 15 分钟一轮的同步：正常的一轮、漏一轮都不能算重新联网。
        Assert.False(DeviceAgentLostRules.IsReconnect(now.AddMinutes(-15), lockedBefore: true, now));
        Assert.False(DeviceAgentLostRules.IsReconnect(now.AddMinutes(-31), lockedBefore: true, now));
        Assert.True(DeviceAgentLostRules.IsReconnect(now.AddMinutes(-40), lockedBefore: true, now));
    }

    [Fact]
    public void 唤醒通道版本_只有丢失中才是案件号加版本_旧管家不带就不叫它同步()
    {
        var open = new DeviceAgentLostCase { Id = 42, Rev = 3, Status = "OPEN", IsOpen = true };
        var releasing = new DeviceAgentLostCase { Id = 42, Rev = 3, Status = "RELEASING", IsOpen = true };
        Assert.False(DeviceAgentLostRules.NeedsSync("42.3", open));
        Assert.True(DeviceAgentLostRules.NeedsSync("42.2", open));
        Assert.True(DeviceAgentLostRules.NeedsSync("0.0", open));
        // 已点「已找回」：平板手里还是 42.3 就要同步解除，解除后报 0.0 就不用。
        Assert.True(DeviceAgentLostRules.NeedsSync("42.3", releasing));
        Assert.False(DeviceAgentLostRules.NeedsSync("0.0", releasing));
        Assert.False(DeviceAgentLostRules.NeedsSync("0.0", null));
        Assert.False(DeviceAgentLostRules.NeedsSync(null, open));
        Assert.False(DeviceAgentLostRules.NeedsSync("  ", open));
    }

    // ------------------------------------------------------------ 标记

    [Fact]
    public async Task 标记_拦截顺序_不存在_吊销_管家不支持_不在范围_填写不合格_都不留记录()
    {
        var service = CreateService();
        Assert.Equal(DeviceAgentErrorCodes.DeviceNotFound, (await MarkAsync(service, new string('0', 32))).ErrorCode);

        var device = await AuthenticatedDeviceAsync(service);
        // 旧管家：心跳里没有 lostMode 一节。
        Assert.True((await service.RecordHeartbeatAsync(device, Json("{}"), StoreIp)).Success);
        await EnableFindDeviceAsync(service);
        var unsupported = await MarkAsync(service, device.DeviceId);
        Assert.Equal(DeviceAgentErrorCodes.LostModeUnavailable, unsupported.ErrorCode);
        Assert.Equal("NOT_SUPPORTED", (await DeviceDtoAsync(service, device)).LostUnavailableReason);

        // 管家支持，但查找设备没覆盖这家店。
        await HeartbeatAsync(service, device, NotLost());
        await EnableFindDeviceAsync(service, OtherStore);
        Assert.Equal(DeviceAgentErrorCodes.LostModeUnavailable, (await MarkAsync(service, device.DeviceId)).ErrorCode);
        Assert.Equal("NOT_IN_SCOPE", (await DeviceDtoAsync(service, device)).LostUnavailableReason);

        await EnableFindDeviceAsync(service);
        foreach (var (request, expected) in new (DeviceAgentMarkLostRequest?, string)[]
        {
            (null, "缺少请求正文"),
            (Mark(reasonCode: "LOST"), "请选择标记理由"),
            (Mark(reasonCode: "OTHER", note: " 太短 "), "选「其它」时说明至少 10 个字"),
            (Mark(note: new string('字', 201)), "说明最多 200 个字"),
            (Mark(phone: "12345"), "联系电话格式不对"),
            (Mark(message: "  "), "请填写锁屏留言"),
            (Mark(message: new string('a', 121)), "锁屏留言最多 120 个字"),
            (Mark(last4: "XXXX"), "序列号后 4 位不对"),
            (Mark(acknowledged: false), "请先勾选"),
            (Mark(reasonCode: "NOT_RETURNED", autoPhoto: true), "「员工未归还」不能开自动拍照"),
            (Mark(autoPhoto: true, acknowledgedAutoPhoto: false), "请确认自动拍照"),
        })
        {
            var rejected = await service.MarkLostAsync(device.DeviceId, request, "boss");
            Assert.Equal(DeviceAgentErrorCodes.InvalidRequest, rejected.ErrorCode);
            Assert.StartsWith(expected, rejected.Message, StringComparison.Ordinal);
        }

        // 拍照没覆盖这家店：勾了自动拍照就不让标，不能悄悄当没勾。
        Assert.Equal(
            DeviceAgentErrorCodes.LostAutoPhotoUnavailable,
            (await service.MarkLostAsync(device.DeviceId, Mark(autoPhoto: true), "boss")).ErrorCode);

        // 没注入 PIN 加密器：不建一个设不上 PIN 的案件。
        var withoutProtector = new DeviceAgentService(_db, new NoRustdesk(), new NoAgentArtifact(), _log, _time, _signal, _store, _publisher);
        Assert.Equal(DeviceAgentErrorCodes.LostSaveFailed, (await MarkAsync(withoutProtector, device.DeviceId)).ErrorCode);
        Assert.Single(_log.Errors);
        _log.Errors.Clear();

        Assert.Empty(await _db.Queryable<DeviceAgentLostCase>().ToListAsync());
        Assert.Empty(await _db.Queryable<DeviceAgentLostEvent>().ToListAsync());

        await service.RevokeDeviceAsync(device.DeviceId, "boss");
        Assert.Equal(DeviceAgentErrorCodes.DeviceRevoked, (await MarkAsync(service, device.DeviceId)).ErrorCode);
        Assert.Equal("REVOKED", (await DeviceDtoAsync(service, device)).LostUnavailableReason);
    }

    [Fact]
    public async Task 标记成功_PIN只存密文_策略带完整lostMode_重置密码被拦_列表能看到()
    {
        var service = CreateService();
        var device = await ReadyDeviceAsync(service);
        // 标记前有一条还没执行的重置指令：它会把 PIN 清掉，要一并作废。
        Assert.True((await service.RequestLockPasswordResetAsync(device.DeviceId, "it")).Success);

        var precheck = (await service.GetLostPrecheckAsync(device.DeviceId)).Data!;
        Assert.True(precheck.CanMarkLost);
        Assert.True(precheck.CanSetPin);
        Assert.False(precheck.AutoPhotoAvailable);
        Assert.Equal("SERIAL", precheck.ConfirmCodeSource);
        Assert.Equal(new { active = false }, new { active = (await PolicyAsync(service, device)).LostMode.Active });

        var marked = await service.MarkLostAsync(device.DeviceId, Mark(reasonCode: "STOLEN"), "boss", "10.0.0.8");
        Assert.True(marked.Success, marked.Message);
        Assert.Equal("OPEN", marked.Data!.Status);
        Assert.Equal(1, marked.Data.Rev);
        Assert.Equal(Phone, marked.Data.ContactPhone);
        Assert.True(marked.Data.PinAvailable);
        Assert.Null(marked.Data.PinAppliedAtUtc);

        var row = await _db.Queryable<DeviceAgentLostCase>().SingleAsync();
        var pin = _pins.Unprotect(row.PinCipher!);
        Assert.Matches("^[0-9]{8}$", pin);
        Assert.DoesNotContain(pin, row.PinCipher!, StringComparison.Ordinal);
        var reset = await _db.Queryable<DeviceAgentCommand>().SingleAsync();
        Assert.Equal(DeviceAgentCommandStatuses.Cancelled, reset.Status);
        Assert.Equal("CANCELLED_BY_LOST_MODE", reset.ResultDetail);
        var created = Assert.Single(await EventsAsync(row.Id));
        Assert.Equal(("MARKED", "boss", "10.0.0.8"), (created.EventType, created.Actor, created.ClientIp));

        var wire = await PolicyAsync(service, device);
        Assert.True(wire.FindDevice.Enabled);
        Assert.False(wire.FindDevice.Photo.Enabled);
        Assert.Empty(wire.Commands);
        using var json = JsonDocument.Parse(JsonSerializer.Serialize(wire, new JsonSerializerOptions(JsonSerializerDefaults.Web)));
        var lostMode = json.RootElement.GetProperty("lostMode");
        Assert.True(lostMode.GetProperty("active").GetBoolean());
        Assert.Equal(row.Id, lostMode.GetProperty("caseId").GetInt64());
        Assert.Equal(1, lostMode.GetProperty("rev").GetInt32());
        Assert.Equal(Message, lostMode.GetProperty("message").GetString());
        Assert.Equal(Phone, lostMode.GetProperty("phone").GetString());
        Assert.Equal(pin, lostMode.GetProperty("pin").GetString());
        Assert.True(lostMode.GetProperty("trackLocation").GetBoolean());
        Assert.Equal(120, lostMode.GetProperty("locationIntervalSeconds").GetInt32());
        Assert.Equal(600, lostMode.GetProperty("lowBatteryIntervalSeconds").GetInt32());
        Assert.Equal(20, lostMode.GetProperty("lowBatteryPercent").GetInt32());

        var dto = await DeviceDtoAsync(service, device);
        Assert.Equal(row.Id, dto.LostCase!.CaseId);
        Assert.Equal("OPEN", dto.LostCase.Status);
        Assert.False(dto.CanMarkLost);
        Assert.Equal("ALREADY_LOST", dto.LostUnavailableReason);
        Assert.False(dto.CanResetLockPassword);
        Assert.Equal(
            DeviceAgentErrorCodes.LostModeActive,
            (await service.RequestLockPasswordResetAsync(device.DeviceId, "it")).ErrorCode);
        Assert.Equal(DeviceAgentErrorCodes.LostModeActive, (await MarkAsync(service, device.DeviceId)).ErrorCode);
        // 列表与详情里都没有 PIN。
        Assert.DoesNotContain(pin, JsonSerializer.Serialize(dto), StringComparison.Ordinal);
        Assert.DoesNotContain(pin, JsonSerializer.Serialize((await service.GetLostCaseAsync(row.Id)).Data), StringComparison.Ordinal);
        Assert.DoesNotContain(_log.Warnings, line => line.Contains(pin, StringComparison.Ordinal));
    }

    [Fact]
    public async Task 不在丢失中_策略只写出active为false()
    {
        var service = CreateService();
        var device = await ReadyDeviceAsync(service);
        using var json = JsonDocument.Parse(JsonSerializer.Serialize(
            await PolicyAsync(service, device),
            new JsonSerializerOptions(JsonSerializerDefaults.Web)));
        Assert.Equal("""{"active":false}""", json.RootElement.GetProperty("lostMode").GetRawText());
    }

    [Fact]
    public async Task 两人同时标记_唯一索引只留一个案件_输的回已在丢失中()
    {
        var service = CreateService();
        var device = await ReadyDeviceAsync(service);
        // 服务查完「没有开着的案件」之后才读时间，借这个时机插进另一个人刚建好的案件。
        _time.BeforeRead = () =>
        {
            _time.BeforeRead = null;
            _db.Insertable(new DeviceAgentLostCase
            {
                DeviceRowId = device.Id,
                DeviceId = device.DeviceId,
                StoreCode = StoreCode,
                IsOpen = true,
                Status = "OPEN",
                ReasonCode = "STOLEN",
                ContactPhone = Phone,
                Message = Message,
                Rev = 1,
                MarkedBy = "other",
                MarkedAtUtc = new DateTime(2026, 12, 7, 2, 0, 0),
                CreatedAt = new DateTime(2026, 12, 7, 2, 0, 0),
            }).ExecuteCommand();
        };
        Assert.Equal(DeviceAgentErrorCodes.LostModeActive, (await MarkAsync(service, device.DeviceId)).ErrorCode);
        Assert.Equal("other", (await _db.Queryable<DeviceAgentLostCase>().SingleAsync()).MarkedBy);
        // 整个事务回滚：输的那个人没留下 MARKED。
        Assert.Empty(await _db.Queryable<DeviceAgentLostEvent>().ToListAsync());
    }

    [Fact]
    public async Task 很可能正在使用_要多勾一项_唤醒通道刚连过也算在线()
    {
        var service = CreateService();
        var device = await ReadyDeviceAsync(service);
        await HeartbeatAsync(service, device, NotLost(), StoreIp, StoreBssid);
        // 心跳是 20 分钟前的，但唤醒通道刚连过：平板在线。
        _time.Advance(TimeSpan.FromMinutes(20));
        Assert.False((await service.GetLostPrecheckAsync(device.DeviceId)).Data!.LikelyInUse);
        await WaitAsync(service, device, "0.0");
        var precheck = (await service.GetLostPrecheckAsync(device.DeviceId)).Data!;
        Assert.Equal("STORE", precheck.Network);
        Assert.True(precheck.LikelyInUse);

        var rejected = await MarkAsync(service, device.DeviceId);
        Assert.Equal(DeviceAgentErrorCodes.InvalidRequest, rejected.ErrorCode);
        Assert.Contains("很可能正在使用", rejected.Message, StringComparison.Ordinal);
        var marked = await service.MarkLostAsync(device.DeviceId, Mark(acknowledgedInStore: true), "boss");
        Assert.True(marked.Success, marked.Message);

        // 在线时标记：紧接着的联系不算「重新联网」。
        await HeartbeatAsync(service, device, Active(marked.Data!.CaseId), StoreIp);
        Assert.Equal(0, (await CaseAsync(marked.Data.CaseId)).ReconnectCount);
    }

    [Fact]
    public async Task 没有序列号_改用设备编号后4位确认()
    {
        var service = CreateService();
        var device = await ReadyDeviceAsync(service);
        await _db.Updateable<DeviceAgentDevice>()
            .SetColumns(item => new DeviceAgentDevice { SerialNumber = null })
            .Where(item => item.Id == device.Id)
            .ExecuteCommandAsync();
        Assert.Equal("DEVICE_ID", (await service.GetLostPrecheckAsync(device.DeviceId)).Data!.ConfirmCodeSource);
        Assert.Equal("设备编号后 4 位不对", (await service.MarkLostAsync(device.DeviceId, Mark(), "boss")).Message);
        var marked = await service.MarkLostAsync(device.DeviceId, Mark(last4: device.DeviceId[^4..].ToUpperInvariant()), "boss");
        Assert.True(marked.Success, marked.Message);
    }

    [Fact]
    public async Task 员工未归还_只锁屏和留言_不定位_不收补传的位置()
    {
        var service = CreateService();
        var device = await ReadyDeviceAsync(service);
        var caseId = await MarkedAsync(service, device, Mark(reasonCode: "NOT_RETURNED"));
        var wire = await PolicyAsync(service, device);
        Assert.True(wire.LostMode.Active);
        Assert.NotNull(wire.LostMode.Pin);
        Assert.False(wire.LostMode.TrackLocation);

        // 心跳里的位置照旧按平时的规则记，不归到案件名下。
        await HeartbeatAsync(service, device, Active(caseId), OutsideIp, "bb:bb:bb:bb:bb:02");
        Assert.All(await _db.Queryable<DeviceAgentLocation>().ToListAsync(), item => Assert.Null(item.LostCaseId));
        var before = await _db.Queryable<DeviceAgentLocation>().CountAsync();
        var uploaded = await service.RecordLostLocationsAsync(device, Points(caseId, (1, Now)), OutsideIp);
        Assert.Equal(new DeviceAgentLostLocationsResponse(1, Active: false), uploaded.Data);
        Assert.Equal(before, await _db.Queryable<DeviceAgentLocation>().CountAsync());
    }

    // ------------------------------------------------------------ 丢失提示（标题、留言、默认电话）

    [Fact]
    public async Task 丢失提示没设过_预检和策略都给默认文字_按理由分两套()
    {
        var service = CreateService();
        var device = await ReadyDeviceAsync(service);
        var notice = (await service.GetLostPrecheckAsync(device.DeviceId)).Data!.Notice;
        Assert.Equal(string.Empty, notice.ContactPhone);
        Assert.Equal(("Lost tablet", "丢失的平板"), (notice.Lost.TitleEn, notice.Lost.TitleZh));
        Assert.Equal(("Please call us", "请联系我们"), (notice.NotReturned.TitleEn, notice.NotReturned.TitleZh));
        // 默认留言自己要能过标记时的校验，不然一打开就是错的。
        Assert.Null(DeviceAgentLostRules.ValidateMessage(notice.Lost.Message).Problem);
        Assert.Null(DeviceAgentLostRules.ValidateMessage(notice.NotReturned.Message).Problem);

        var caseId = await MarkedAsync(service, device, Mark(reasonCode: "NOT_RETURNED"));
        var wire = (await PolicyAsync(service, device)).LostMode;
        Assert.Equal(("Please call us", "请联系我们"), (wire.TitleEn, wire.TitleZh));
        await CloseAsync(service, device, caseId);

        await MarkedAsync(service, device, Mark(reasonCode: "STOLEN"));
        wire = (await PolicyAsync(service, device)).LostMode;
        Assert.Equal(("Lost tablet", "丢失的平板"), (wire.TitleEn, wire.TitleZh));
    }

    [Fact]
    public async Task 丢失提示改了_预检带新的_丢失中的平板换标题_留言和电话仍是案件自己的()
    {
        var service = CreateService();
        var device = await ReadyDeviceAsync(service);
        var caseId = await MarkedAsync(service, device);
        var saved = await SaveNoticeAsync(service, new DeviceAgentLostNoticePolicy
        {
            ContactPhone = " 1300 123 456 ",
            Lost = new DeviceAgentLostNoticeText { TitleEn = "Hot Bargain\n tablet", TitleZh = "Hot Bargain 的平板", Message = " Please call us. 请联系我们。 " },
            // 只改一项：其余留空的补成默认，不会把空标题发给平板。
            NotReturned = new DeviceAgentLostNoticeText { TitleZh = "请归还" },
        });
        Assert.True(saved.Success, saved.Message);
        var stored = saved.Data!.Document.FindDevice.LostNotice!;
        Assert.Equal("1300 123 456", stored.ContactPhone);
        Assert.Equal(("Hot Bargain tablet", "Please call us. 请联系我们。"), (stored.Lost.TitleEn, stored.Lost.Message));
        Assert.Equal(("Please call us", "请归还"), (stored.NotReturned.TitleEn, stored.NotReturned.TitleZh));
        Assert.StartsWith("This tablet belongs to the store.", stored.NotReturned.Message, StringComparison.Ordinal);

        Assert.Equal("1300 123 456", (await service.GetLostPrecheckAsync(device.DeviceId)).Data!.Notice.ContactPhone);
        var wire = (await PolicyAsync(service, device)).LostMode;
        Assert.Equal(("Hot Bargain tablet", "Hot Bargain 的平板"), (wire.TitleEn, wire.TitleZh));
        Assert.Equal((Message, Phone, caseId), (wire.Message, wire.Phone, wire.CaseId!.Value));
        Assert.Equal(1, wire.Rev);
    }

    [Fact]
    public async Task 旧客户端保存策略时没有丢失提示一节_保持原样()
    {
        var service = CreateService();
        await ReadyDeviceAsync(service);
        Assert.True((await SaveNoticeAsync(service, new DeviceAgentLostNoticePolicy { ContactPhone = "0412 345 678" })).Success);

        var old = (await service.GetPolicyAsync()).Data!;
        old.Document.FindDevice.LostNotice = null;
        old.Document.Screen.StayOnWhilePluggedIn = !old.Document.Screen.StayOnWhilePluggedIn;
        var saved = await service.SavePolicyAsync(
            new DeviceAgentSavePolicyRequest { ExpectedPolicyVersion = old.PolicyVersion, Document = old.Document },
            "old-app");
        Assert.True(saved.Success, saved.Message);
        Assert.Equal("0412 345 678", saved.Data!.Document.FindDevice.LostNotice!.ContactPhone);
    }

    [Fact]
    public async Task 丢失提示填得不对_不保存()
    {
        var service = CreateService();
        await ReadyDeviceAsync(service);
        var tooLong = new string('a', 41);
        await AssertNoticeRejectedAsync(service, "电话格式不对", new DeviceAgentLostNoticePolicy { ContactPhone = "12345" });
        await AssertNoticeRejectedAsync(service, "丢失提示：英文标题最多 40", new DeviceAgentLostNoticePolicy { Lost = new() { TitleEn = tooLong } });
        await AssertNoticeRejectedAsync(service, "员工未归还提示：中文标题最多 20", new DeviceAgentLostNoticePolicy { NotReturned = new() { TitleZh = new string('平', 21) } });
        await AssertNoticeRejectedAsync(service, "员工未归还提示：锁屏留言最多 120", new DeviceAgentLostNoticePolicy { NotReturned = new() { Message = new string('a', 121) } });
    }

    private static async Task AssertNoticeRejectedAsync(DeviceAgentService service, string expected, DeviceAgentLostNoticePolicy notice)
    {
        var result = await SaveNoticeAsync(service, notice);
        Assert.Equal(DeviceAgentErrorCodes.PolicyInvalid, result.ErrorCode);
        Assert.Contains(expected, result.Message, StringComparison.Ordinal);
    }

    private static async Task<ApiResponse<DeviceAgentPolicyDto>> SaveNoticeAsync(DeviceAgentService service, DeviceAgentLostNoticePolicy notice)
    {
        var current = (await service.GetPolicyAsync()).Data!;
        current.Document.FindDevice.LostNotice = notice;
        return await service.SavePolicyAsync(
            new DeviceAgentSavePolicyRequest { ExpectedPolicyVersion = current.PolicyVersion, Document = current.Document },
            "boss");
    }

    // ------------------------------------------------------------ 平板确认

    [Fact]
    public async Task 平板确认设上PIN并锁屏_策略不再带PIN_通知标记人一次()
    {
        var service = CreateService();
        var marker = await InsertUserAsync("boss");
        var device = await ReadyDeviceAsync(service);
        var caseId = await MarkedAsync(service, device);

        // 先报设不上（令牌没生效）：每轮都报，同一个错误只记一条。
        await HeartbeatAsync(service, device, Active(caseId, pinApplied: false, pinError: "TOKEN_NOT_ACTIVE"));
        await HeartbeatAsync(service, device, Active(caseId, pinApplied: false, pinError: "TOKEN_NOT_ACTIVE"));
        Assert.Equal("TOKEN_NOT_ACTIVE", Assert.Single(await EventsAsync(caseId, "PIN_FAILED")).Detail);
        Assert.NotNull((await PolicyAsync(service, device)).LostMode.Pin);
        Assert.Empty(_publisher.Requests);

        _time.Advance(TimeSpan.FromMinutes(1));
        await HeartbeatAsync(service, device, Active(caseId, locked: true));
        await HeartbeatAsync(service, device, Active(caseId, locked: true));
        var row = await CaseAsync(caseId);
        Assert.Equal(Now, row.PinAppliedAtUtc);
        Assert.Equal(Now, row.LockedAtUtc);
        Assert.Single(await EventsAsync(caseId, "PIN_APPLIED"));
        Assert.Single(await EventsAsync(caseId, "LOCKED"));
        Assert.Null((await PolicyAsync(service, device)).LostMode.Pin);
        Assert.True((await PolicyAsync(service, device)).LostMode.Active);

        var notice = Assert.Single(_publisher.Published);
        Assert.Equal("device-agent.lost-locked", notice.Type);
        Assert.Equal([marker], notice.Audience.UserGuids);
        Assert.Null(notice.Audience.PermissionHolders);
        Assert.Equal(device.DeviceId, notice.Data!["deviceId"]);
        Assert.Equal(caseId.ToString(CultureInfo.InvariantCulture), notice.Data["caseId"]);
        Assert.Contains(Serial, notice.Body, StringComparison.Ordinal);

        // 别的案件号、读不懂的内容都不影响这个案件。
        await HeartbeatAsync(service, device, """{"state":"ACTIVE","caseId":999,"pinApplied":true,"pinError":"drop table"}""");
        Assert.Equal(2, (await EventsAsync(caseId, "PIN_FAILED", "PIN_APPLIED")).Count);
        var agent = (await service.GetLostCaseAsync(caseId)).Data!.Agent!;
        Assert.Equal(999, agent.CaseId);
        Assert.Null(agent.PinError);
    }

    [Fact]
    public async Task 改留言_版本加一_唤醒通道叫平板同步_内容没变不动()
    {
        var service = CreateService();
        var device = await ReadyDeviceAsync(service);
        var caseId = await MarkedAsync(service, device);
        Assert.Equal(new DeviceAgentWaitResponse(false, true, SyncNow: true), await WaitAsync(service, device, "0.0"));
        Assert.Equal(new DeviceAgentWaitResponse(false, true, SyncNow: false), await WaitAsync(service, device, $"{caseId}.1"));

        // 平板挂着的长轮询与后台改留言是两个请求：各用各的库连接，只共用单例信号。
        using var waiterDb = new SqlSugarClient(new ConnectionConfig
        {
            ConnectionString = $"DataSource={_dbPath}",
            DbType = DbType.Sqlite,
            IsAutoCloseConnection = true,
            InitKeyType = InitKeyType.Attribute,
        });
        var waiter = new DeviceAgentService(
            waiterDb, new NoRustdesk(), new NoAgentArtifact(), _log, _time, _signal, _store, _publisher, _pins, _recipients);
        var waiting = waiter.WaitForCommandsAsync(
            device, 0, TimeSpan.FromSeconds(20), CancellationToken.None, $"{caseId}.1", OutsideIp);
        await Task.Delay(100);
        Assert.False(waiting.IsCompleted);
        var edited = await service.EditLostCaseAsync(
            caseId, new DeviceAgentEditLostCaseRequest { ContactPhone = "1300 123 456", Message = " Reward offered " }, "boss");
        Assert.True(edited.Success, edited.Message);
        Assert.Equal((2, "1300 123 456", "Reward offered"), (edited.Data!.Rev, edited.Data.ContactPhone, edited.Data.Message));
        Assert.True((await waiting.WaitAsync(TimeSpan.FromSeconds(10))).Data!.SyncNow);

        Assert.True((await service.EditLostCaseAsync(
            caseId, new DeviceAgentEditLostCaseRequest { ContactPhone = "1300 123 456", Message = "Reward offered" }, "boss")).Success);
        Assert.Equal(2, (await CaseAsync(caseId)).Rev);
        // 说明的格式被 Web 和员工 App 拆开翻译（下面「标记」那条同理），改了它们的英文界面会直接露出中文原文。
        Assert.Equal("电话：1300 123 456；留言：Reward offered", Assert.Single(await EventsAsync(caseId, "EDITED")).Detail);
        Assert.Equal(DeviceAgentErrorCodes.InvalidRequest, (await service.EditLostCaseAsync(
            caseId, new DeviceAgentEditLostCaseRequest { ContactPhone = "123", Message = "x" }, "boss")).ErrorCode);
        Assert.Equal(DeviceAgentErrorCodes.LostCaseNotFound, (await service.EditLostCaseAsync(
            caseId + 1, new DeviceAgentEditLostCaseRequest { ContactPhone = "1300 123 456", Message = "x" }, "boss")).ErrorCode);
    }

    [Fact]
    public async Task 策略范围后来改掉_丢失中的平板照样开着查找设备_拍照不跟着强开()
    {
        var service = CreateService();
        var device = await ReadyDeviceAsync(service);
        var caseId = await MarkedAsync(service, device);
        await EnableFindDeviceAsync(service, OtherStore, photoStore: OtherStore);
        var wire = await PolicyAsync(service, device);
        Assert.True(wire.FindDevice.Enabled);
        Assert.False(wire.FindDevice.Photo.Enabled);
        Assert.True((await WaitAsync(service, device, $"{caseId}.1")).Enabled);

        // 点了已找回之后恢复按策略：这家店不在范围内，唤醒通道关掉，但仍告诉平板去同步解除。
        Assert.True((await FoundAsync(service, caseId)).Success);
        Assert.False((await PolicyAsync(service, device)).FindDevice.Enabled);
        Assert.Equal(new DeviceAgentWaitResponse(false, false, SyncNow: true), await WaitAsync(service, device, $"{caseId}.1"));
    }

    // ------------------------------------------------------------ 重新联网

    [Fact]
    public async Task 断开10分钟再联系_标红计数推送_同一次联网的多个请求只算一次_知道了取消标红()
    {
        var service = CreateService();
        var marker = await InsertUserAsync("boss");
        var device = await ReadyDeviceAsync(service);
        var caseId = await MarkedAsync(service, device);
        await HeartbeatAsync(service, device, Active(caseId, locked: true));
        _publisher.Clear();

        _time.Advance(TimeSpan.FromMinutes(9));
        await PolicyAsync(service, device);
        Assert.Equal(0, (await CaseAsync(caseId)).ReconnectCount);

        _time.Advance(TimeSpan.FromMinutes(47));
        // 联网的一瞬间：唤醒通道、取策略、补传位置、心跳一起来。
        await WaitAsync(service, device, $"{caseId}.1", OutsideIp);
        await PolicyAsync(service, device);
        await service.RecordLostLocationsAsync(device, Points(caseId, (1, Now)), OutsideIp);
        await HeartbeatAsync(service, device, Active(caseId, locked: true), OutsideIp);
        var row = await CaseAsync(caseId);
        Assert.Equal(1, row.ReconnectCount);
        Assert.True(row.ReconnectUnacknowledged);
        Assert.Equal(Now, row.LastReconnectAtUtc);
        var reconnected = Assert.Single(await EventsAsync(caseId, "RECONNECTED"));
        Assert.Equal("OFFLINE_MINUTES:47", reconnected.Detail);
        // 平板的公网 IP 归「看位置」权限管，案件事件里不记。
        Assert.Null(reconnected.ClientIp);

        var notice = Assert.Single(_publisher.Published);
        Assert.Equal("device-agent.lost-reconnected", notice.Type);
        Assert.Equal(AppNotificationPriorities.High, notice.Priority);
        Assert.Equal([marker], notice.Audience.UserGuids);
        Assert.Equal(Permissions.DeviceRegistration.DeviceAgent.LostMode, notice.Audience.PermissionHolders);
        Assert.Contains(await EventsAsync(caseId, "NOTIFIED"), item => item.Detail == "device-agent.lost-reconnected:1");
        // 正文不带位置：坐标、Wi-Fi、IP 都不在锁屏和收件箱里出现。
        Assert.DoesNotContain(OutsideIp, notice.Body, StringComparison.Ordinal);

        Assert.True((await service.AcknowledgeLostCaseAsync(caseId, "boss", "10.0.0.8")).Success);
        Assert.False((await CaseAsync(caseId)).ReconnectUnacknowledged);
        Assert.True((await service.AcknowledgeLostCaseAsync(caseId, "boss")).Success);
        Assert.Single(await EventsAsync(caseId, "ACKNOWLEDGED"));

        // 同一个小时里又断又连：照样计数、标红，但不再推。
        _time.Advance(TimeSpan.FromMinutes(1));
        Assert.Equal(new DateTime(2026, 12, 7, 2, 57, 0), Now);
        await PolicyAsync(service, device);
        _time.Advance(TimeSpan.FromMinutes(-57));
        _time.Advance(TimeSpan.FromMinutes(70));
        Assert.Equal(3, Now.Hour);
        await PolicyAsync(service, device);
        _time.Advance(TimeSpan.FromMinutes(12));
        await PolicyAsync(service, device);
        row = await CaseAsync(caseId);
        Assert.Equal(3, row.ReconnectCount);
        Assert.True(row.ReconnectUnacknowledged);
        Assert.Equal(2, _publisher.Published.Count);
    }

    [Fact]
    public async Task 标记前就离线的平板_第一次联系算重新联网()
    {
        var service = CreateService();
        var device = await ReadyDeviceAsync(service);
        _time.Advance(TimeSpan.FromHours(3));
        var caseId = await MarkedAsync(service, device);
        _time.Advance(TimeSpan.FromMinutes(1));
        await PolicyAsync(service, device);
        Assert.Equal(1, (await CaseAsync(caseId)).ReconnectCount);
    }

    [Fact]
    public async Task 平板重启后没解锁_15分钟一轮的同步不算重新联网_超过40分钟才算()
    {
        var service = CreateService();
        var device = await ReadyDeviceAsync(service);
        var caseId = await MarkedAsync(service, device);
        await HeartbeatAsync(service, device, Active(caseId, unlocked: false));
        for (var round = 0; round < 4; round++)
        {
            _time.Advance(TimeSpan.FromMinutes(16));
            await PolicyAsync(service, device);
            await HeartbeatAsync(service, device, Active(caseId, unlocked: false));
        }

        Assert.Equal(0, (await CaseAsync(caseId)).ReconnectCount);
        _time.Advance(TimeSpan.FromMinutes(41));
        await PolicyAsync(service, device);
        Assert.Equal(1, (await CaseAsync(caseId)).ReconnectCount);
    }

    [Fact]
    public async Task 推送坏了_不影响心跳与案件状态()
    {
        var service = CreateService(new ThrowingPublisher());
        await InsertUserAsync("boss");
        var device = await ReadyDeviceAsync(service);
        var caseId = await MarkedAsync(service, device);
        _time.Advance(TimeSpan.FromMinutes(30));
        await HeartbeatAsync(service, device, Active(caseId, locked: true));
        var row = await CaseAsync(caseId);
        Assert.Equal(1, row.ReconnectCount);
        Assert.NotNull(row.LockedAtUtc);
        Assert.Empty(await EventsAsync(caseId, "NOTIFIED"));
    }

    // ------------------------------------------------------------ 自动拍照

    [Fact]
    public async Task 自动拍照_离店重新联网时下一条_每小时最多一条_不占人工名额()
    {
        var service = CreateService();
        var device = await PhotoReadyDeviceAsync(service);
        var caseId = await MarkedAsync(service, device, Mark(note: "后门监控拍到", autoPhoto: true));
        Assert.Equal("MISSING：后门监控拍到；自动拍照 72 小时", Assert.Single(await EventsAsync(caseId, "MARKED")).Detail);
        Assert.Equal(Now.AddHours(72), (await CaseAsync(caseId)).AutoPhotoUntilUtc);
        await HeartbeatAsync(service, device, Active(caseId), StoreIp, StoreBssid);
        Assert.Empty(await PhotoCommandsAsync());

        _time.Advance(TimeSpan.FromMinutes(30));
        // 取策略时不知道平板解锁过没有，先不判；紧接着的心跳才判。
        await service.GetDevicePolicyAsync(device, OutsideIp);
        Assert.Empty(await PhotoCommandsAsync());
        await HeartbeatAsync(service, device, Active(caseId), OutsideIp, "bb:bb:bb:bb:bb:02");
        var command = Assert.Single(await PhotoCommandsAsync());
        Assert.Equal("lost-mode", command.RequestedBy);
        var requested = Assert.Single(await EventsAsync(caseId, "AUTO_PHOTO_REQUESTED"));
        Assert.Equal(command.CommandId, requested.CommandId);
        var audit = await _db.Queryable<DeviceAgentPhotoEvent>().SingleAsync();
        Assert.Equal(
            ("REQUESTED", "system", "LOST_MODE_AUTO", $"丢失案件 #{caseId}"),
            (audit.EventType, audit.Actor, audit.ReasonCode, audit.Detail));
        Assert.Equal(3, (await service.GetPhotoPrecheckAsync(device.DeviceId)).Data!.QuotaRemaining);

        // 40 分钟后又重新联网：不满一小时，不拍，写明原因。
        await FinishCommandAsync(command.CommandId);
        _time.Advance(TimeSpan.FromMinutes(40));
        await WaitAsync(service, device, $"{caseId}.1", OutsideIp);
        Assert.Single(await PhotoCommandsAsync());
        Assert.Equal("RECENT", (await EventsAsync(caseId, "AUTO_PHOTO_SKIPPED")).Last().Detail);

        // 再过 25 分钟：满一小时了，唤醒通道连上来就拍（能连上说明解锁过），这次等待立刻返回「有指令」。
        _time.Advance(TimeSpan.FromMinutes(25));
        Assert.True((await WaitAsync(service, device, $"{caseId}.1", OutsideIp, command.CommandId)).HasCommands);
        Assert.Equal(2, (await PhotoCommandsAsync()).Count);
        Assert.Equal(3, (await service.GetPhotoPrecheckAsync(device.DeviceId)).Data!.QuotaRemaining);
    }

    [Fact]
    public async Task 自动拍照_在门店_没解锁_指令在等_范围外_没配存储_过期_都不拍并写明原因()
    {
        var service = CreateService();
        var device = await PhotoReadyDeviceAsync(service);
        var caseId = await MarkedAsync(service, device, Mark(autoPhoto: true));

        async Task<string?> ReconnectAsync(bool unlocked = true, string ip = OutsideIp)
        {
            _time.Advance(TimeSpan.FromMinutes(61));
            await HeartbeatAsync(service, device, Active(caseId, unlocked: unlocked), ip);
            Assert.Empty(await _db.Queryable<DeviceAgentCommand>().Where(item => item.RequestedBy == "lost-mode").ToListAsync());
            return (await EventsAsync(caseId, "AUTO_PHOTO_SKIPPED")).Last().Detail;
        }

        Assert.Equal("IN_STORE", await ReconnectAsync(ip: StoreIp));
        Assert.Equal("NOT_UNLOCKED", await ReconnectAsync(unlocked: false));

        // 同店另一台平板用过的公网 IP（门店第二条宽带）也算在门店。
        var sibling = await AuthenticatedDeviceAsync(service);
        await InsertLocationAsync(sibling, Now, null, "203.0.113.99");
        Assert.Equal("IN_STORE", await ReconnectAsync(ip: "203.0.113.99"));

        Assert.True((await service.RequestPhotoCommandAsync(
            device.DeviceId,
            new DeviceAgentPhotoRequest { ReasonCode = "SUSPECTED_STOLEN", Acknowledged = true },
            "boss")).Success);
        var manual = Assert.Single(await PhotoCommandsAsync());
        await _db.Updateable<DeviceAgentCommand>()
            .SetColumns(item => new DeviceAgentCommand { ExpiresAtUtc = Now.AddDays(1) })
            .Where(item => item.CommandId == manual.CommandId)
            .ExecuteCommandAsync();
        Assert.Equal("COMMAND_PENDING", await ReconnectAsync());
        await FinishCommandAsync(manual.CommandId);

        _store.Configured = false;
        Assert.Equal("STORAGE", await ReconnectAsync());
        _store.Configured = true;

        // 拍照范围是合规边界：标记之后策略关掉了拍照，就不再自动拍。
        await EnableFindDeviceAsync(service);
        Assert.Equal("UNAVAILABLE:NOT_IN_SCOPE", await ReconnectAsync());
        await EnableFindDeviceAsync(service, photoStore: StoreCode);

        _time.Advance(TimeSpan.FromHours(72));
        Assert.Equal("EXPIRED", await ReconnectAsync());
    }

    [Fact]
    public async Task 丢失期间的位置不参与门店常用网络的判断()
    {
        var service = CreateService();
        var device = await PhotoReadyDeviceAsync(service);
        var caseId = await MarkedAsync(service, device, Mark(autoPhoto: true));
        // 丢失的平板在别处待了一天，攒了上百条那里的网络记录，比门店的多得多。
        var points = Enumerable.Range(1, 100).Select(seq => ((long)seq, Now.AddSeconds(-seq))).ToArray();
        await service.RecordLostLocationsAsync(device, Points(caseId, points, "cc:cc:cc:cc:cc:03"), OutsideIp);
        Assert.Equal("AWAY", (await service.GetPhotoPrecheckAsync(device.DeviceId)).Data!.Network);
        _time.Advance(TimeSpan.FromMinutes(61));
        await HeartbeatAsync(service, device, Active(caseId), OutsideIp, "cc:cc:cc:cc:cc:03");
        Assert.Single(await PhotoCommandsAsync());
    }

    [Fact]
    public async Task 没勾自动拍照的案件_不拍不写跳过_也不能续期()
    {
        var service = CreateService();
        var device = await PhotoReadyDeviceAsync(service);
        var caseId = await MarkedAsync(service, device);
        _time.Advance(TimeSpan.FromMinutes(30));
        await HeartbeatAsync(service, device, Active(caseId), OutsideIp);
        Assert.Empty(await PhotoCommandsAsync());
        Assert.Empty(await EventsAsync(caseId, "AUTO_PHOTO_SKIPPED"));
        Assert.Equal(DeviceAgentErrorCodes.LostAutoPhotoUnavailable, (await AutoPhotoAsync(service, caseId, "extend")).ErrorCode);
    }

    [Fact]
    public async Task 自动拍照_停止作废没送到的指令_续期再开72小时且不补拍旧的联网()
    {
        var service = CreateService();
        var device = await PhotoReadyDeviceAsync(service);
        var caseId = await MarkedAsync(service, device, Mark(autoPhoto: true));
        _time.Advance(TimeSpan.FromMinutes(30));
        await HeartbeatAsync(service, device, Active(caseId), OutsideIp);
        Assert.Equal(DeviceAgentCommandStatuses.Pending, Assert.Single(await PhotoCommandsAsync()).Status);

        Assert.Equal(DeviceAgentErrorCodes.InvalidRequest, (await AutoPhotoAsync(service, caseId, "pause")).ErrorCode);
        Assert.Equal(DeviceAgentErrorCodes.InvalidRequest, (await AutoPhotoAsync(service, caseId, "extend", acknowledged: false)).ErrorCode);
        var stopped = await AutoPhotoAsync(service, caseId, "stop", acknowledged: false);
        Assert.False(stopped.Data!.AutoPhoto);
        Assert.Equal(DeviceAgentCommandStatuses.Cancelled, Assert.Single(await PhotoCommandsAsync()).Status);
        Assert.True((await AutoPhotoAsync(service, caseId, "stop")).Success);
        Assert.Single(await EventsAsync(caseId, "AUTO_PHOTO_STOPPED"));

        _time.Advance(TimeSpan.FromHours(2));
        await HeartbeatAsync(service, device, Active(caseId), OutsideIp);
        Assert.Single(await PhotoCommandsAsync());

        var extended = await AutoPhotoAsync(service, caseId, "extend");
        Assert.True(extended.Data!.AutoPhoto);
        Assert.Equal(Now.AddHours(72), extended.Data.AutoPhotoUntilUtc);
        await HeartbeatAsync(service, device, Active(caseId), OutsideIp);
        Assert.Single(await PhotoCommandsAsync());
        _time.Advance(TimeSpan.FromMinutes(30));
        await HeartbeatAsync(service, device, Active(caseId), OutsideIp);
        Assert.Equal(2, (await PhotoCommandsAsync()).Count);
    }

    [Fact]
    public async Task 自动照片_入库就由系统保全_只推给同时能看照片的人_结案满90天才清()
    {
        var service = CreateService();
        var marker = await InsertUserAsync("boss");
        _recipients.Holders[Permissions.DeviceRegistration.DeviceAgent.LostMode] = ["lost-only", "both"];
        _recipients.Holders[Permissions.DeviceRegistration.DeviceAgent.ViewPhoto] = ["both", "photo-only"];
        var device = await PhotoReadyDeviceAsync(service);
        var caseId = await MarkedAsync(service, device, Mark(autoPhoto: true));
        // 丢失期间人工拍的一张：不由系统保全，但案件开着时同样不删。
        Assert.True((await service.RequestPhotoCommandAsync(
            device.DeviceId, new DeviceAgentPhotoRequest { ReasonCode = "SUSPECTED_STOLEN", Acknowledged = true }, "boss")).Success);
        var manual = Assert.Single(await PhotoCommandsAsync());
        var manualPhoto = (await UploadAsync(service, device, manual.CommandId, "front")).PhotoId;
        await FinishCommandAsync(manual.CommandId);
        _publisher.Clear();

        _time.Advance(TimeSpan.FromMinutes(61));
        await HeartbeatAsync(service, device, Active(caseId), OutsideIp);
        var auto = (await PhotoCommandsAsync()).Last();
        var front = (await UploadAsync(service, device, auto.CommandId, "front")).PhotoId;
        var back = (await UploadAsync(service, device, auto.CommandId, "back")).PhotoId;
        var held = await PhotoAsync(front);
        Assert.Equal(("system", $"丢失案件 #{caseId}"), (held.HeldBy, held.HoldReason));
        Assert.Null((await PhotoAsync(manualPhoto)).HeldAtUtc);
        Assert.Equal(2, await _db.Queryable<DeviceAgentPhotoEvent>().CountAsync(item => item.EventType == "HELD" && item.Actor == "system"));
        var notice = Assert.Single(_publisher.Published, item => item.Type == "device-agent.lost-photo-uploaded");
        Assert.Equal(["both"], notice.Audience.UserGuids);
        Assert.DoesNotContain(marker, notice.Audience.UserGuids);
        Assert.Equal(auto.CommandId.ToString(CultureInfo.InvariantCulture), notice.Data!["commandId"]);
        Assert.DoesNotContain(_publisher.Published, item => item.Type == AppNotificationTypes.DeviceAgentPhotoUploaded);

        // 案件开了 200 天：三张都早过了 30 天，一张都不删。
        _time.Advance(TimeSpan.FromDays(200));
        Assert.Equal(new DeviceAgentPhotoPurgeResult(0, 0), await service.PurgeExpiredPhotosAsync(CancellationToken.None));

        // 有人把其中一张接过去保全（要交警方）。
        Assert.True((await service.SetPhotoHoldAsync(
            back.ToString(), hold: true, new DeviceAgentPhotoActionRequest { Reason = "交给警方备案" }, "lawyer")).Success);
        Assert.Equal("lawyer", (await PhotoAsync(back)).HeldBy);

        await CloseAsync(service, device, caseId);
        // 结案后人工拍的按平时规则（早过 30 天）删；系统保全的再留 90 天。
        Assert.Equal(new DeviceAgentPhotoPurgeResult(1, 0), await service.PurgeExpiredPhotosAsync(CancellationToken.None));
        Assert.NotNull((await PhotoAsync(manualPhoto)).PurgedAtUtc);
        _time.Advance(TimeSpan.FromDays(89));
        Assert.Equal(new DeviceAgentPhotoPurgeResult(0, 0), await service.PurgeExpiredPhotosAsync(CancellationToken.None));
        _time.Advance(TimeSpan.FromDays(2));
        Assert.Equal(new DeviceAgentPhotoPurgeResult(1, 0), await service.PurgeExpiredPhotosAsync(CancellationToken.None));
        Assert.NotNull((await PhotoAsync(front)).PurgedAtUtc);
        Assert.Null((await PhotoAsync(back)).PurgedAtUtc);
    }

    // ------------------------------------------------------------ 位置

    [Fact]
    public async Task 补传位置_按序号去重_离线攒的点不记公网IP_读不懂的点也确认掉()
    {
        var service = CreateService();
        var device = await ReadyDeviceAsync(service);
        var caseId = await MarkedAsync(service, device);
        var body = Points(caseId, [(1, Now.AddHours(-5)), (2, Now.AddMinutes(-1))], "dd:dd:dd:dd:dd:04");
        Assert.Equal(
            new DeviceAgentLostLocationsResponse(2, Active: true),
            (await service.RecordLostLocationsAsync(device, body, OutsideIp)).Data);
        // 平板没收到响应，原样重传：照样确认，不重复写。
        Assert.Equal(2, (await service.RecordLostLocationsAsync(device, body, OutsideIp)).Data!.AckSeq);
        // 重传里夹着新的一条：只写新的。
        Assert.Equal(3, (await service.RecordLostLocationsAsync(device, Points(caseId, (2, Now), (3, Now)), OutsideIp)).Data!.AckSeq);
        var rows = await _db.Queryable<DeviceAgentLocation>().Where(item => item.LostCaseId == caseId).OrderBy(item => item.Id).ToListAsync();
        Assert.Equal(3, rows.Count);
        Assert.All(rows, item => Assert.Equal("lost", item.Reason));
        Assert.Null(rows[0].ClientIp);
        Assert.Equal(OutsideIp, rows[1].ClientIp);

        // 坐标非法、缺字段的点：记一条没坐标的，序号照样确认，不会卡住整条队列；没有序号的直接忽略。
        var odd = Json($$"""{"caseId":{{caseId}},"points":[{"seq":4,"latitude":999,"longitude":"x"},{"latitude":1},7,{"seq":5,"errorCode":"NO_FIX"}]}""");
        Assert.Equal(5, (await service.RecordLostLocationsAsync(device, odd, OutsideIp)).Data!.AckSeq);
        var bad = await _db.Queryable<DeviceAgentLocation>().Where(item => item.LostCaseId == caseId).OrderBy(item => item.Id).ToListAsync();
        Assert.Equal(5, bad.Count);
        Assert.Null(bad[3].Latitude);
        Assert.Equal("NO_FIX", bad[4].ErrorCode);

        var track = (await service.GetLostCaseLocationsAsync(caseId)).Data!;
        Assert.Equal(5, track.Items.Count);
        Assert.False(track.Truncated);
        // 按平板取到的时间排：5 小时前那条排在最后，虽然它是和别的点同时收到的。
        Assert.Equal(Now.AddHours(-5), track.Items[^1].CapturedAtUtc);
    }

    [Fact]
    public async Task 补传位置_正文不对400_案件不是这台的照样确认并让平板停_结案后补传的照收()
    {
        var service = CreateService();
        var device = await ReadyDeviceAsync(service);
        var caseId = await MarkedAsync(service, device);
        foreach (var body in new[]
        {
            "[]",
            """{"points":[]}""",
            """{"caseId":0,"points":[]}""",
            JsonSerializer.Serialize(new { caseId, points = new { } }),
            // 一次最多 100 条。
            JsonSerializer.Serialize(new { caseId, points = Enumerable.Range(1, 101).Select(seq => new { seq }) }),
        })
        {
            Assert.Equal(
                DeviceAgentErrorCodes.InvalidRequest,
                (await service.RecordLostLocationsAsync(device, Json(body), OutsideIp)).ErrorCode);
        }

        var other = await AuthenticatedDeviceAsync(service);
        Assert.Equal(
            new DeviceAgentLostLocationsResponse(9, Active: false),
            (await service.RecordLostLocationsAsync(other, Points(caseId, (9, Now)), OutsideIp)).Data);
        Assert.Equal(
            new DeviceAgentLostLocationsResponse(3, Active: false),
            (await service.RecordLostLocationsAsync(device, Points(caseId + 50, (3, Now)), OutsideIp)).Data);
        Assert.Empty(await _db.Queryable<DeviceAgentLocation>().Where(item => item.LostCaseId != null).ToListAsync());

        await HeartbeatAsync(service, device, Active(caseId, locked: true));
        await CloseAsync(service, device, caseId);
        Assert.Equal(
            new DeviceAgentLostLocationsResponse(2, Active: false),
            (await service.RecordLostLocationsAsync(device, Points(caseId, (1, Now.AddHours(-1)), (2, Now.AddMinutes(-30))), OutsideIp)).Data);
        Assert.Equal(2, await _db.Queryable<DeviceAgentLocation>().CountAsync(item => item.LostCaseId == caseId));
    }

    [Fact]
    public async Task 丢失中_心跳位置不去重并归到案件_每日清理不动开着的_结案满90天整案清()
    {
        var service = CreateService();
        var device = await ReadyDeviceAsync(service);
        await InsertLocationAsync(device, Now.AddDays(-80), StoreBssid, StoreIp);
        var caseId = await MarkedAsync(service, device);
        var normal = await _db.Queryable<DeviceAgentLocation>().CountAsync();
        await HeartbeatAsync(service, device, Active(caseId, locked: true), OutsideIp, "bb:bb:bb:bb:bb:02");
        await HeartbeatAsync(service, device, Active(caseId, locked: true), OutsideIp, "bb:bb:bb:bb:bb:02");
        Assert.Equal(2, await _db.Queryable<DeviceAgentLocation>().CountAsync(item => item.LostCaseId == caseId));

        _time.Advance(TimeSpan.FromDays(120));
        await HeartbeatAsync(service, device, Active(caseId, locked: true), OutsideIp, "bb:bb:bb:bb:bb:02");
        await service.RunBatteryDailyAsync(CancellationToken.None);
        Assert.True(normal > 0);
        Assert.Equal(0, await _db.Queryable<DeviceAgentLocation>().CountAsync(item => item.LostCaseId == null));
        Assert.Equal(3, await _db.Queryable<DeviceAgentLocation>().CountAsync(item => item.LostCaseId == caseId));

        await CloseAsync(service, device, caseId);
        Assert.Equal(Now.AddDays(90), (await CaseAsync(caseId)).RetainUntilUtc);
        _time.Advance(TimeSpan.FromDays(89));
        await service.RunBatteryDailyAsync(CancellationToken.None);
        Assert.Equal(3, await _db.Queryable<DeviceAgentLocation>().CountAsync(item => item.LostCaseId == caseId));
        _time.Advance(TimeSpan.FromDays(2));
        var result = await service.RunBatteryDailyAsync(CancellationToken.None);
        Assert.True(result.LocationsPurged >= 3);
        Assert.Equal(0, await _db.Queryable<DeviceAgentLocation>().CountAsync(item => item.LostCaseId == caseId));
        // 案件与事件是审计记录，不清。
        Assert.NotEmpty(await EventsAsync(caseId));
    }

    // ------------------------------------------------------------ 已找回与结案

    [Fact]
    public async Task 已找回_策略改发false并下清密码指令_平板确认清掉PIN才结案_结案前PIN还能看()
    {
        var service = CreateService();
        var device = await ReadyDeviceAsync(service);
        var caseId = await MarkedAsync(service, device);
        await HeartbeatAsync(service, device, Active(caseId, locked: true));
        Assert.Equal(DeviceAgentErrorCodes.InvalidRequest, (await FoundAsync(service, caseId, "LOST")).ErrorCode);

        var found = await FoundAsync(service, caseId, "FOUND", " 在仓库找到 ");
        Assert.True(found.Success, found.Message);
        Assert.Equal(("RELEASING", "FOUND", "在仓库找到"), (found.Data!.Status, found.Data.FoundReason, found.Data.FoundNote));
        var command = await _db.Queryable<DeviceAgentCommand>().SingleAsync();
        Assert.Equal(("reset_lock_password", DeviceAgentCommandStatuses.Pending), (command.CommandType, command.Status));
        Assert.Equal(Now.AddDays(30), command.ExpiresAtUtc);
        Assert.Equal(command.CommandId, Assert.Single(await EventsAsync(caseId, "FOUND")).CommandId);
        // 重复点不再下第二条指令。
        Assert.True((await FoundAsync(service, caseId)).Success);
        Assert.Equal(1, await _db.Queryable<DeviceAgentCommand>().CountAsync());

        var wire = await PolicyAsync(service, device);
        Assert.False(wire.LostMode.Active);
        Assert.Null(wire.LostMode.Pin);
        Assert.Equal("reset_lock_password", Assert.Single(wire.Commands).Type);
        Assert.Equal("RELEASING", (await DeviceDtoAsync(service, device)).LostCase!.Status);

        // 等平板确认期间：不能改留言、不能重新标记，PIN 仍然能看（平板离线时靠它解锁）。
        Assert.Equal(DeviceAgentErrorCodes.LostCaseState, (await service.EditLostCaseAsync(
            caseId, new DeviceAgentEditLostCaseRequest { ContactPhone = Phone, Message = "x" }, "boss")).ErrorCode);
        Assert.Equal(DeviceAgentErrorCodes.LostModeActive, (await MarkAsync(service, device.DeviceId)).ErrorCode);
        var pin = (await service.GetLostCasePinAsync(caseId, "boss", "10.0.0.8")).Data!;
        Assert.Matches("^[0-9]{8}$", pin.Pin);
        Assert.Equal(("boss", "10.0.0.8"), (await EventsAsync(caseId, "PIN_VIEWED")).Select(item => (item.Actor, item.ClientIp)).Single());

        // 平板还没解除 / 说不在丢失中但没说 PIN 清掉 / 说的是别的案件：都不结案。
        await HeartbeatAsync(service, device, Active(caseId, locked: true));
        await HeartbeatAsync(service, device, NotLost());
        await HeartbeatAsync(service, device, NotLost(releasedCaseId: caseId, pinCleared: false));
        await HeartbeatAsync(service, device, NotLost(releasedCaseId: caseId + 1, pinCleared: true));
        Assert.Equal("RELEASING", (await CaseAsync(caseId)).Status);

        await HeartbeatAsync(service, device, NotLost(releasedCaseId: caseId, pinCleared: true));
        var row = await CaseAsync(caseId);
        Assert.Equal(("CLOSED", false), (row.Status, row.IsOpen));
        Assert.Null(row.PinCipher);
        Assert.Equal(Now, row.ClosedAtUtc);
        Assert.Single(await EventsAsync(caseId, "RELEASED"));
        Assert.Single(await EventsAsync(caseId, "PIN_ERASED"));
        // 平板靠策略解除的，没执行的清密码指令作废，免得以后把员工自己设的密码清掉。
        var cancelled = await _db.Queryable<DeviceAgentCommand>().SingleAsync();
        Assert.Equal((DeviceAgentCommandStatuses.Cancelled, "CANCELLED_BY_RELEASE"), (cancelled.Status, cancelled.ResultDetail));
        Assert.Equal(DeviceAgentErrorCodes.LostPinUnavailable, (await service.GetLostCasePinAsync(caseId, "boss")).ErrorCode);
        Assert.Single(await EventsAsync(caseId, "PIN_VIEWED"));
        Assert.Equal(DeviceAgentErrorCodes.LostCaseState, (await FoundAsync(service, caseId)).ErrorCode);

        var dto = await DeviceDtoAsync(service, device);
        Assert.Null(dto.LostCase);
        Assert.True(dto.CanMarkLost);
        Assert.True(dto.CanResetLockPassword);
        // 同一台平板可以再丢一次。
        Assert.True((await MarkAsync(service, device.DeviceId)).Success);
    }

    [Fact]
    public async Task 平板还没来得及设PIN就找回_不下清密码指令_平板说不在丢失中就结案()
    {
        var service = CreateService();
        var device = await ReadyDeviceAsync(service);
        var caseId = await MarkedAsync(service, device);
        Assert.True((await FoundAsync(service, caseId, "MISTAKEN")).Success);
        Assert.Empty(await _db.Queryable<DeviceAgentCommand>().ToListAsync());
        await HeartbeatAsync(service, device, NotLost());
        Assert.Equal("CLOSED", (await CaseAsync(caseId)).Status);
    }

    [Fact]
    public async Task 强制结案_要先点已找回_要写原因并勾确认_清掉PIN_只是离线的平板回来照样解除()
    {
        var service = CreateService();
        var device = await ReadyDeviceAsync(service);
        var caseId = await MarkedAsync(service, device);
        await HeartbeatAsync(service, device, Active(caseId, locked: true));
        Assert.Equal(DeviceAgentErrorCodes.LostCaseNotFound, (await ForceCloseAsync(service, caseId + 1)).ErrorCode);
        // 丢失中不能直接强制结案：先点「已找回」，找回的原因才有记录。
        Assert.Equal(DeviceAgentErrorCodes.LostCaseState, (await ForceCloseAsync(service, caseId)).ErrorCode);

        Assert.True((await FoundAsync(service, caseId)).Success);
        Assert.Equal(DeviceAgentErrorCodes.InvalidRequest, (await ForceCloseAsync(service, caseId, note: "  ")).ErrorCode);
        Assert.Equal(DeviceAgentErrorCodes.InvalidRequest, (await ForceCloseAsync(service, caseId, note: new string('长', 201))).ErrorCode);
        Assert.Equal(DeviceAgentErrorCodes.InvalidRequest, (await ForceCloseAsync(service, caseId, acknowledged: false)).ErrorCode);
        Assert.Equal(DeviceAgentErrorCodes.InvalidRequest, (await service.ForceCloseLostCaseAsync(caseId, null, "boss")).ErrorCode);
        var waiting = await CaseAsync(caseId);
        Assert.Equal("RELEASING", waiting.Status);
        Assert.NotNull(waiting.PinCipher);

        var closed = await ForceCloseAsync(service, caseId, note: " 刷机后重新登记了 ");
        Assert.True(closed.Success, closed.Message);
        Assert.Equal(("CLOSED", false), (closed.Data!.Status, closed.Data.PinAvailable));
        var row = await CaseAsync(caseId);
        Assert.Equal(("CLOSED", false), (row.Status, row.IsOpen));
        Assert.Null(row.PinCipher);
        Assert.Equal((Now, Now.AddDays(90)), (row.ClosedAtUtc, row.RetainUntilUtc));
        var forced = Assert.Single(await EventsAsync(caseId, "FORCE_CLOSED"));
        Assert.Equal(("boss", "10.0.0.8", "刷机后重新登记了"), (forced.Actor, forced.ClientIp, forced.Detail));
        Assert.Single(await EventsAsync(caseId, "PIN_ERASED"));
        Assert.Equal(DeviceAgentErrorCodes.LostPinUnavailable, (await service.GetLostCasePinAsync(caseId, "boss")).ErrorCode);
        // 重复点：已经结案了，不再记一遍。
        Assert.Equal(DeviceAgentErrorCodes.LostCaseState, (await ForceCloseAsync(service, caseId)).ErrorCode);

        // 平板其实只是离线：回来时策略明确说不在丢失中，清密码指令也还在，照样自己解除；迟到的确认不再记。
        Assert.True((await WaitAsync(service, device, $"{caseId}.1")).SyncNow);
        var wire = await PolicyAsync(service, device);
        Assert.False(wire.LostMode.Active);
        Assert.Equal("reset_lock_password", Assert.Single(wire.Commands).Type);
        await HeartbeatAsync(service, device, NotLost(releasedCaseId: caseId, pinCleared: true));
        Assert.Empty(await EventsAsync(caseId, "RELEASED"));
        Assert.Single(await EventsAsync(caseId, "FORCE_CLOSED"));
    }

    [Fact]
    public async Task 吊销的平板_点已找回后等不到确认_强制结案才能结掉()
    {
        var service = CreateService();
        var device = await ReadyDeviceAsync(service);
        var caseId = await MarkedAsync(service, device);
        await HeartbeatAsync(service, device, Active(caseId, locked: true));
        Assert.True((await service.RevokeDeviceAsync(device.DeviceId, "boss")).Success);
        Assert.True((await FoundAsync(service, caseId)).Success);
        Assert.Equal("RELEASING", (await CaseAsync(caseId)).Status);

        Assert.True((await ForceCloseAsync(service, caseId)).Success);
        Assert.Equal("CLOSED", (await CaseAsync(caseId)).Status);
        Assert.Null((await DeviceDtoAsync(service, device)).LostCase);
    }

    [Fact]
    public async Task 强制结案后重新标记_旧的清密码指令作废_平板还报旧案件也不影响新案件()
    {
        var service = CreateService();
        var device = await ReadyDeviceAsync(service);
        var oldCase = await MarkedAsync(service, device);
        await HeartbeatAsync(service, device, Active(oldCase, locked: true));
        Assert.True((await FoundAsync(service, oldCase)).Success);
        Assert.True((await ForceCloseAsync(service, oldCase)).Success);

        var newCase = await MarkedAsync(service, device);
        // 旧指令留着的话，会把新案件刚设上的 PIN 清掉。
        var command = await _db.Queryable<DeviceAgentCommand>().SingleAsync();
        Assert.Equal((DeviceAgentCommandStatuses.Cancelled, "CANCELLED_BY_LOST_MODE"), (command.Status, command.ResultDetail));
        // 平板还停在旧案件、设着旧 PIN：不能当成新案件的 PIN 已设上，新 PIN 要继续发。
        await HeartbeatAsync(service, device, Active(oldCase, locked: true));
        Assert.Null((await CaseAsync(newCase)).PinAppliedAtUtc);
        var wire = await PolicyAsync(service, device);
        Assert.Equal((true, (long?)newCase), (wire.LostMode.Active, wire.LostMode.CaseId));
        Assert.Matches("^[0-9]{8}$", wire.LostMode.Pin);
        Assert.Empty(wire.Commands);
    }

    [Fact]
    public async Task 丢失中平板说自己不在丢失中_不结案_策略继续发丢失()
    {
        var service = CreateService();
        var device = await ReadyDeviceAsync(service);
        var caseId = await MarkedAsync(service, device);
        // 平板被恢复出厂又重新登记不会走到这里（设备编号会变）；这里是平板本机状态丢了的情形。
        await HeartbeatAsync(service, device, NotLost(releasedCaseId: caseId, pinCleared: true));
        Assert.Equal("OPEN", (await CaseAsync(caseId)).Status);
        Assert.True((await PolicyAsync(service, device)).LostMode.Active);
    }

    [Fact]
    public async Task 已找回_没送到平板的自动拍照指令作废()
    {
        var service = CreateService();
        var device = await PhotoReadyDeviceAsync(service);
        var caseId = await MarkedAsync(service, device, Mark(autoPhoto: true));
        _time.Advance(TimeSpan.FromMinutes(30));
        await HeartbeatAsync(service, device, Active(caseId), OutsideIp);
        Assert.Single(await PhotoCommandsAsync());
        Assert.True((await FoundAsync(service, caseId)).Success);
        Assert.Equal(DeviceAgentCommandStatuses.Cancelled, Assert.Single(await PhotoCommandsAsync()).Status);
        // 等平板确认期间再联网：不计数、不推、不拍。
        _publisher.Clear();
        _time.Advance(TimeSpan.FromHours(5));
        await HeartbeatAsync(service, device, Active(caseId), OutsideIp);
        Assert.Equal(1, (await CaseAsync(caseId)).ReconnectCount);
        Assert.Single(await PhotoCommandsAsync());
        Assert.Empty(_publisher.Requests);
    }

    [Fact]
    public async Task PIN解不开_策略照样发丢失只是不带PIN_看PIN回409()
    {
        var service = CreateService();
        var device = await ReadyDeviceAsync(service);
        var caseId = await MarkedAsync(service, device);
        // 密钥环换过（例如服务器重建时漏挂目录）：用另一把钥匙的服务。
        var rekeyed = new DeviceAgentService(
            _db, new NoRustdesk(), new NoAgentArtifact(), _log, _time, _signal, _store, _publisher,
            DeviceAgentLostPinProtector.Create(new EphemeralDataProtectionProvider()), _recipients);
        var wire = await PolicyAsync(rekeyed, device);
        Assert.True(wire.LostMode.Active);
        Assert.Null(wire.LostMode.Pin);
        Assert.Equal(DeviceAgentErrorCodes.LostPinUnavailable, (await rekeyed.GetLostCasePinAsync(caseId, "boss")).ErrorCode);
        Assert.Empty(await EventsAsync(caseId, "PIN_VIEWED"));
        Assert.Equal(2, _log.Errors.Count);
        _log.Errors.Clear();
    }

    [Fact]
    public async Task 案件表读不了_取策略要失败_不能当成不在丢失中()
    {
        var service = CreateService();
        var device = await ReadyDeviceAsync(service);
        await MarkedAsync(service, device);
        _db.Ado.ExecuteCommand("ALTER TABLE DeviceAgentLostCase RENAME TO Broken");
        await Assert.ThrowsAnyAsync<Exception>(() => service.GetDevicePolicyAsync(device));
        await Assert.ThrowsAnyAsync<Exception>(() => WaitAsync(service, device, "0.0"));
    }

    [Fact]
    public async Task 案件列表_默认只看开着的_已结案按天数筛()
    {
        var service = CreateService();
        var device = await ReadyDeviceAsync(service);
        var first = await MarkedAsync(service, device);
        await CloseAsync(service, device, first);
        var second = await MarkedAsync(service, device);
        Assert.Equal([second], (await service.GetLostCasesAsync(null, null)).Data!.Select(item => item.CaseId));
        Assert.Equal([first], (await service.GetLostCasesAsync("closed", null)).Data!.Select(item => item.CaseId));
        Assert.Equal([second, first], (await service.GetLostCasesAsync("all", null)).Data!.Select(item => item.CaseId));
        Assert.Equal(Serial, (await service.GetLostCasesAsync("open", null)).Data!.Single().SerialNumber);
        _time.Advance(TimeSpan.FromDays(10));
        Assert.Empty((await service.GetLostCasesAsync("closed", 7)).Data!);
        // 开着的不受天数影响。
        Assert.Equal([second], (await service.GetLostCasesAsync("all", 7)).Data!.Select(item => item.CaseId));
        Assert.Equal(DeviceAgentErrorCodes.InvalidRequest, (await service.GetLostCasesAsync("lost", null)).ErrorCode);
        Assert.Equal(DeviceAgentErrorCodes.InvalidRequest, (await service.GetLostCasesAsync("all", 0)).ErrorCode);
        Assert.Equal(DeviceAgentErrorCodes.LostCaseNotFound, (await service.GetLostCaseAsync(999)).ErrorCode);
        Assert.Equal(DeviceAgentErrorCodes.LostCaseNotFound, (await service.GetLostCaseLocationsAsync(999)).ErrorCode);
    }

    // ------------------------------------------------------------ 控制器

    [Fact]
    public async Task 控制器_勾自动拍照和续期要远程拍照权限_停止不用_错误码对应状态码()
    {
        var service = CreateService();
        var device = await PhotoReadyDeviceAsync(service);
        var denied = AdminController(service, canTakePhoto: false);
        Assert.IsType<ForbidResult>(await denied.MarkLost(device.DeviceId, Mark(autoPhoto: true)));
        Assert.Empty(await _db.Queryable<DeviceAgentLostCase>().ToListAsync());
        // 没注入授权服务时按没有权限处理。
        Assert.IsType<ForbidResult>(await new DeviceAgentAdminController(service)
        {
            ControllerContext = new ControllerContext { HttpContext = new DefaultHttpContext() },
        }.MarkLost(device.DeviceId, Mark(autoPhoto: true)));

        var allowed = AdminController(service, canTakePhoto: true);
        Assert.IsType<OkObjectResult>(await allowed.MarkLost(device.DeviceId, Mark(autoPhoto: true)));
        var caseId = (await _db.Queryable<DeviceAgentLostCase>().SingleAsync()).Id;
        Assert.IsType<ConflictObjectResult>(await allowed.MarkLost(device.DeviceId, Mark()));
        Assert.IsType<ForbidResult>(await denied.SetLostAutoPhoto(caseId, new DeviceAgentLostAutoPhotoRequest { Action = "extend", Acknowledged = true }));
        Assert.IsType<OkObjectResult>(await denied.SetLostAutoPhoto(caseId, new DeviceAgentLostAutoPhotoRequest { Action = "stop" }));
        Assert.IsType<OkObjectResult>(await allowed.SetLostAutoPhoto(caseId, new DeviceAgentLostAutoPhotoRequest { Action = "extend", Acknowledged = true }));
        Assert.IsType<OkObjectResult>(await denied.GetLostCasePin(caseId));
        Assert.Equal("no-store", denied.Response.Headers.CacheControl.ToString());
        // 必须是 POST：iOS 会把 GET 的小响应写进系统缓存文件，PIN 会留在手机上。
        Assert.Equal(
            ["POST"],
            typeof(DeviceAgentAdminController).GetMethod(nameof(DeviceAgentAdminController.GetLostCasePin))!
                .GetCustomAttributes(typeof(HttpMethodAttribute), inherit: false)
                .Cast<HttpMethodAttribute>()
                .SelectMany(attribute => attribute.HttpMethods));
        // 强制结案：案件还没点「已找回」时回 409。
        var forceClose = new DeviceAgentLostForceCloseRequest { Note = "平板不会再联网", Acknowledged = true };
        Assert.IsType<ConflictObjectResult>(await denied.ForceCloseLostCase(caseId, forceClose));
        Assert.IsType<BadRequestObjectResult>(await denied.ForceCloseLostCase(caseId, new DeviceAgentLostForceCloseRequest()));
        Assert.IsType<NotFoundObjectResult>(await denied.GetLostCase(999));
        Assert.IsType<NotFoundObjectResult>(await denied.GetLostPrecheck(new string('0', 32)));
        Assert.IsType<BadRequestObjectResult>(await denied.GetLostCases("lost", null));
        Assert.IsType<ConflictObjectResult>(await denied.ResetLockPassword(device.DeviceId));
    }

    [Fact]
    public async Task 补传位置接口_没凭据401_正文不对400_成功200_有大小上限和自己的限流()
    {
        var service = CreateService();
        var enrolled = await EnrollAsync(service);
        var device = (await service.AuthenticateAsync(enrolled.DeviceId, enrolled.DeviceKey))!;
        await MakeReadyAsync(service, device);
        var caseId = await MarkedAsync(service, device);
        Assert.IsType<UnauthorizedObjectResult>(await DeviceController(service, null, null).UploadLostLocations(Points(caseId, (1, Now))));
        var controller = DeviceController(service, enrolled.DeviceId, enrolled.DeviceKey);
        Assert.IsType<BadRequestObjectResult>(await controller.UploadLostLocations(Json("[]")));
        Assert.IsType<OkObjectResult>(await controller.UploadLostLocations(Points(caseId, (1, Now))));

        var action = typeof(DeviceAgentController).GetMethod(nameof(DeviceAgentController.UploadLostLocations))!;
        Assert.Equal("lost-mode/locations", action.GetCustomAttribute<HttpPostAttribute>()!.Template);
        Assert.Equal(DeviceAgentRateLimits.LostLocationPolicy, action.GetCustomAttribute<EnableRateLimitingAttribute>()!.PolicyName);
        Assert.NotNull(action.GetCustomAttribute<RequestSizeLimitAttribute>());
        // 100 条全填满也放得下。
        var full = Points(caseId, Enumerable.Range(1, 100).Select(seq => ((long)seq, Now)).ToArray(), StoreBssid);
        Assert.True(System.Text.Encoding.UTF8.GetByteCount(full.GetRawText()) < DeviceAgentLostValues.MaxLocationBodyBytes);

        // 位置补传和照片上传各用各的次数。
        var context = new DefaultHttpContext();
        context.Request.Headers[DeviceAgentController.DeviceIdHeader] = enrolled.DeviceId;
        Assert.NotEqual(
            DeviceAgentRateLimits.ResolvePhotoPartitionKey(context),
            DeviceAgentRateLimits.ResolveLostLocationPartitionKey(context));
    }

    [Fact]
    public void 两个新权限码_只登记_不进任何角色模板()
    {
        var codes = new[]
        {
            Permissions.DeviceRegistration.DeviceAgent.LostMode,
            Permissions.DeviceRegistration.DeviceAgent.ViewLostPin,
        };
        Assert.All(codes, code => Assert.Single(PermissionSeedData.AllPermissions, item => item.Code == code));
        Assert.DoesNotContain(
            PermissionSeedData.RolePermissionTemplates.SelectMany(template => template.PermissionCodes),
            code => codes.Contains(code));
    }

    // ------------------------------------------------------------ 工具

    private DateTime Now => _time.Current.UtcDateTime;

    private DeviceAgentService CreateService(INotificationPublisher? publisher = null) =>
        new(_db, new NoRustdesk(), new NoAgentArtifact(), _log, _time, _signal, _store, publisher ?? _publisher, _pins, _recipients);

    private static DeviceAgentAdminController AdminController(IDeviceAgentService service, bool canTakePhoto) =>
        new(service, new FakeAuthorization(canTakePhoto))
        {
            ControllerContext = new ControllerContext { HttpContext = new DefaultHttpContext() },
        };

    private static DeviceAgentController DeviceController(IDeviceAgentService service, string? deviceId, string? deviceKey)
    {
        var context = new DefaultHttpContext();
        context.Request.Headers[DeviceAgentController.DeviceIdHeader] = deviceId;
        context.Request.Headers[DeviceAgentController.DeviceKeyHeader] = deviceKey;
        return new DeviceAgentController(service) { ControllerContext = new ControllerContext { HttpContext = context } };
    }

    private static DeviceAgentMarkLostRequest Mark(
        string reasonCode = "MISSING",
        string? note = null,
        string phone = Phone,
        string message = Message,
        string? last4 = null,
        bool acknowledged = true,
        bool acknowledgedInStore = false,
        bool autoPhoto = false,
        bool acknowledgedAutoPhoto = true) =>
        new()
        {
            ReasonCode = reasonCode,
            ReasonNote = note,
            ContactPhone = phone,
            Message = message,
            SerialLast4 = last4 ?? Serial[^4..].ToLowerInvariant(),
            Acknowledged = acknowledged,
            AcknowledgedInStore = acknowledgedInStore,
            AutoPhoto = autoPhoto,
            AcknowledgedAutoPhoto = acknowledgedAutoPhoto,
        };

    private static Task<ApiResponse<DeviceAgentLostCaseDto>> MarkAsync(DeviceAgentService service, string deviceId) =>
        service.MarkLostAsync(deviceId, Mark(), "boss");

    private static async Task<long> MarkedAsync(DeviceAgentService service, DeviceAgentDevice device, DeviceAgentMarkLostRequest? request = null)
    {
        var marked = await service.MarkLostAsync(device.DeviceId, request ?? Mark(), "boss");
        Assert.True(marked.Success, marked.Message);
        return marked.Data!.CaseId;
    }

    private static Task<ApiResponse<DeviceAgentLostCaseDto>> FoundAsync(
        DeviceAgentService service, long caseId, string reason = "FOUND", string? note = null) =>
        service.MarkLostCaseFoundAsync(caseId, new DeviceAgentLostFoundRequest { ReasonCode = reason, Note = note }, "boss");

    private static Task<ApiResponse<DeviceAgentLostCaseDto>> ForceCloseAsync(
        DeviceAgentService service, long caseId, string? note = "平板不会再联网", bool acknowledged = true) =>
        service.ForceCloseLostCaseAsync(
            caseId,
            new DeviceAgentLostForceCloseRequest { Note = note, Acknowledged = acknowledged },
            "boss",
            "10.0.0.8");

    private static Task<ApiResponse<DeviceAgentLostCaseDto>> AutoPhotoAsync(
        DeviceAgentService service, long caseId, string action, bool acknowledged = true) =>
        service.SetLostAutoPhotoAsync(caseId, new DeviceAgentLostAutoPhotoRequest { Action = action, Acknowledged = acknowledged }, "boss");

    /// <summary>点已找回，平板确认，案件结案。</summary>
    private async Task CloseAsync(DeviceAgentService service, DeviceAgentDevice device, long caseId)
    {
        Assert.True((await FoundAsync(service, caseId)).Success);
        await HeartbeatAsync(service, device, NotLost(releasedCaseId: caseId, pinCleared: true));
        Assert.Equal("CLOSED", (await CaseAsync(caseId)).Status);
    }

    private static string NotLost(long? releasedCaseId = null, bool? pinCleared = null) =>
        JsonSerializer.Serialize(new { state = "NONE", userUnlocked = true, releasedCaseId, pinCleared });

    private string Active(long caseId, bool pinApplied = true, string? pinError = null, bool locked = false, bool unlocked = true) =>
        JsonSerializer.Serialize(new
        {
            state = "ACTIVE",
            caseId,
            rev = 1,
            userUnlocked = unlocked,
            pinApplied,
            pinError,
            lockedAtMs = locked ? Ms(Now) : (long?)null,
            service = "RUNNING",
            queued = 0,
        });

    /// <summary>一次心跳：重置令牌已生效、相机可用，带 lostMode 一节；给了 bssid 就带一节位置。</summary>
    private async Task HeartbeatAsync(
        DeviceAgentService service, DeviceAgentDevice device, string lostMode, string? ip = null, string? bssid = null)
    {
        var location = bssid is null
            ? string.Empty
            : $$""","location":{"reason":"periodic","capturedAtMs":{{Ms(Now)}},"latitude":-33.8,"longitude":151.2,"wifiBssid":"{{bssid}}"}""";
        var heartbeat = Json($$"""
            {"serialNumber":"{{device.SerialNumber}}","lockReset":{"tokenRegistered":true,"tokenActive":true},
             "camera":{"permission":"GRANTED","lenses":{"front":true,"back":true},"disabledByPolicy":false},
             "lostMode":{{lostMode}}{{location}} }
            """);
        var result = await service.RecordHeartbeatAsync(device, heartbeat, ip);
        Assert.True(result.Success, result.Message);
    }

    private static async Task<DeviceAgentWirePolicy> PolicyAsync(DeviceAgentService service, DeviceAgentDevice device)
    {
        var policy = await service.GetDevicePolicyAsync(device, OutsideIp);
        Assert.True(policy.Success, policy.Message);
        return policy.Data!;
    }

    private static async Task<DeviceAgentWaitResponse> WaitAsync(
        DeviceAgentService service, DeviceAgentDevice device, string lostRev, string? ip = null, long after = 0) =>
        (await service.WaitForCommandsAsync(device, after, TimeSpan.Zero, CancellationToken.None, lostRev, ip)).Data!;

    private static async Task<DeviceAgentDeviceDto> DeviceDtoAsync(DeviceAgentService service, DeviceAgentDevice device) =>
        (await service.ListDevicesAsync()).Data!.Single(item => item.DeviceId == device.DeviceId);

    private JsonElement Points(long caseId, params (long Seq, DateTime At)[] points) => Points(caseId, points, null);

    private static JsonElement Points(long caseId, (long Seq, DateTime At)[] points, string? bssid) =>
        JsonSerializer.SerializeToElement(new
        {
            caseId,
            points = points.Select(item => new
            {
                seq = item.Seq,
                capturedAtMs = Ms(item.At),
                latitude = -33.865143,
                longitude = 151.2099,
                accuracyMeters = 12.5,
                provider = "fused",
                stale = false,
                wifiSsid = "Some Wi-Fi",
                wifiBssid = bssid,
                batteryPercent = 55,
                charging = false,
                errorCode = (string?)null,
            }),
        });

    /// <summary>查找设备开着（默认全部门店，或只开一家），拍照默认关，给了 photoStore 才开那一家。</summary>
    private static async Task EnableFindDeviceAsync(DeviceAgentService service, string? onlyStore = null, string? photoStore = null)
    {
        var current = await service.GetPolicyAsync();
        var saved = await service.SavePolicyAsync(
            new DeviceAgentSavePolicyRequest
            {
                ExpectedPolicyVersion = current.Data?.PolicyVersion ?? 0,
                Document = new DeviceAgentPolicyDocument
                {
                    FindDevice = new DeviceAgentFindDevicePolicy
                    {
                        Enabled = true,
                        AllStores = onlyStore is null,
                        StoreCodes = onlyStore is null ? [] : [onlyStore],
                        Photo = photoStore is null
                            ? new DeviceAgentFindDevicePhotoPolicy()
                            : new DeviceAgentFindDevicePhotoPolicy { Enabled = true, StoreCodes = [photoStore] },
                    },
                },
            },
            "admin");
        Assert.True(saved.Success, saved.Message);
    }

    /// <summary>支持丢失模式、查找设备已开、在门店上报过位置、拍照没开的一台 1042 平板（生产现在就是这样）。</summary>
    private async Task<DeviceAgentDevice> ReadyDeviceAsync(DeviceAgentService service)
    {
        var device = await AuthenticatedDeviceAsync(service);
        await MakeReadyAsync(service, device);
        return device;
    }

    private async Task MakeReadyAsync(DeviceAgentService service, DeviceAgentDevice device)
    {
        await EnableFindDeviceAsync(service);
        await HeartbeatAsync(service, device, NotLost());
    }

    /// <summary>再加上：拍照对 1042 开着，门店有常用网络的记录。</summary>
    private async Task<DeviceAgentDevice> PhotoReadyDeviceAsync(DeviceAgentService service)
    {
        var device = await ReadyDeviceAsync(service);
        await EnableFindDeviceAsync(service, photoStore: StoreCode);
        for (var hour = 1; hour <= 5; hour++)
        {
            await InsertLocationAsync(device, Now.AddHours(-hour), StoreBssid, StoreIp);
        }

        // 最近一条是别处的：平板此刻不像在店里，标记时不用多勾。
        await InsertLocationAsync(device, Now.AddMinutes(-1), "ee:ee:ee:ee:ee:05", OutsideIp);
        return device;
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

    private Task<DeviceAgentLostCase> CaseAsync(long caseId) =>
        _db.Queryable<DeviceAgentLostCase>().SingleAsync(item => item.Id == caseId);

    private async Task<List<DeviceAgentLostEvent>> EventsAsync(long caseId, params string[] types)
    {
        var events = await _db.Queryable<DeviceAgentLostEvent>().Where(item => item.CaseId == caseId).OrderBy(item => item.Id).ToListAsync();
        return types.Length == 0 ? events : events.Where(item => types.Contains(item.EventType)).ToList();
    }

    private Task<List<DeviceAgentCommand>> PhotoCommandsAsync() =>
        _db.Queryable<DeviceAgentCommand>().Where(item => item.CommandType == "photo").OrderBy(item => item.CommandId).ToListAsync();

    private Task FinishCommandAsync(long commandId) =>
        _db.Updateable<DeviceAgentCommand>()
            .SetColumns(item => new DeviceAgentCommand { Status = DeviceAgentCommandStatuses.Done })
            .Where(item => item.CommandId == commandId)
            .ExecuteCommandAsync();

    private Task<DeviceAgentPhoto> PhotoAsync(Guid photoId) =>
        _db.Queryable<DeviceAgentPhoto>().SingleAsync(item => item.PhotoGuid == photoId);

    private static async Task<DeviceAgentPhotoUploadResult> UploadAsync(
        DeviceAgentService service, DeviceAgentDevice device, long commandId, string lens)
    {
        byte[] jpeg =
        [
            0xFF, 0xD8, 0xFF, 0xC0, 0x00, 0x11, 0x08, 0x00, 0x14, 0x00, 0x0A, 0x03,
            0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xFF, 0xD9,
        ];
        var uploaded = await service.RecordPhotoUploadAsync(device, commandId, lens, jpeg, null, null);
        Assert.True(uploaded.Success, uploaded.Message);
        return uploaded.Data!;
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

    private static async Task<DeviceAgentEnrollResponse> EnrollAsync(DeviceAgentService service)
    {
        var token = await service.CreateEnrollmentTokenAsync(new DeviceAgentCreateEnrollmentTokenRequest { StoreCode = StoreCode }, "admin");
        Assert.True(token.Success, token.Message);
        var enrolled = await service.EnrollAsync(new DeviceAgentEnrollRequest
        {
            Token = token.Data!.Token,
            Device = Json($$"""{"manufacturer":"LENOVO","model":"TB375FC","serialNumber":"{{Serial}}","sdkInt":36}"""),
        });
        Assert.True(enrolled.Success, enrolled.Message);
        return enrolled.Data!;
    }

    private static async Task<DeviceAgentDevice> AuthenticatedDeviceAsync(DeviceAgentService service)
    {
        var enrolled = await EnrollAsync(service);
        var device = await service.AuthenticateAsync(enrolled.DeviceId, enrolled.DeviceKey);
        Assert.NotNull(device);
        return device!;
    }

    private static long Ms(DateTime utc) => new DateTimeOffset(DateTime.SpecifyKind(utc, DateTimeKind.Utc)).ToUnixTimeMilliseconds();

    private static JsonElement Json(string json)
    {
        using var document = JsonDocument.Parse(json);
        return document.RootElement.Clone();
    }

    private sealed class MutableTimeProvider(DateTimeOffset now) : TimeProvider
    {
        public DateTimeOffset Current { get; private set; } = now;

        /// <summary>服务每次读时间之前先跑它：用来在两步之间插进另一个人的操作。</summary>
        public Action? BeforeRead { get; set; }

        public override DateTimeOffset GetUtcNow()
        {
            BeforeRead?.Invoke();
            return Current;
        }

        public void Advance(TimeSpan delta) => Current += delta;
    }

    private sealed class FakeAuthorization(bool allowed) : IAuthorizationService
    {
        public Task<AuthorizationResult> AuthorizeAsync(ClaimsPrincipal user, object? resource, IEnumerable<IAuthorizationRequirement> requirements) =>
            throw new NotSupportedException();

        public Task<AuthorizationResult> AuthorizeAsync(ClaimsPrincipal user, object? resource, string policyName)
        {
            Assert.Equal(Permissions.DeviceRegistration.DeviceAgent.TakePhoto, policyName);
            return Task.FromResult(allowed ? AuthorizationResult.Success() : AuthorizationResult.Failed());
        }
    }

    /// <summary>按幂等键去重的发布器：Requests 是每次调用，Published 是真正发出去的。</summary>
    private sealed class RecordingPublisher : INotificationPublisher
    {
        private readonly HashSet<string> _keys = new(StringComparer.Ordinal);
        public List<NotificationPublishRequest> Requests { get; } = new();
        public List<NotificationPublishRequest> Published { get; } = new();

        public Task<NotificationPublishResult> PublishAsync(NotificationPublishRequest request, CancellationToken cancellationToken = default)
        {
            Requests.Add(request);
            if (request.DedupeKey is not null && !_keys.Add(request.DedupeKey))
            {
                return Task.FromResult(new NotificationPublishResult("existing", 0, Deduplicated: true));
            }

            Published.Add(request);
            return Task.FromResult(new NotificationPublishResult(Guid.NewGuid().ToString("N"), 1, Deduplicated: false));
        }

        public Task<bool> RevokeAsync(string dedupeKey, CancellationToken cancellationToken = default) => Task.FromResult(false);

        public void Clear()
        {
            Requests.Clear();
            Published.Clear();
        }
    }

    private sealed class ThrowingPublisher : INotificationPublisher
    {
        public Task<NotificationPublishResult> PublishAsync(NotificationPublishRequest request, CancellationToken cancellationToken = default) =>
            throw new InvalidOperationException("推送通道坏了");

        public Task<bool> RevokeAsync(string dedupeKey, CancellationToken cancellationToken = default) => Task.FromResult(false);
    }

    private sealed class FakeRecipients : INotificationRecipientResolver
    {
        public Dictionary<string, string[]> Holders { get; } = new(StringComparer.Ordinal);

        public Task<IReadOnlyList<string>> ResolveAsync(NotificationAudience audience, CancellationToken cancellationToken = default) =>
            Task.FromResult<IReadOnlyList<string>>(audience.UserGuids
                .Concat(audience.PermissionHolders is { } permission ? Holders.GetValueOrDefault(permission) ?? [] : [])
                .Distinct()
                .ToList());
    }

    private sealed class FakePhotoStore : IDeviceAgentPhotoStore
    {
        private readonly Dictionary<string, byte[]> _objects = new(StringComparer.Ordinal);
        public bool Configured { get; set; } = true;
        public bool IsConfigured => Configured;

        public Task<ApiResponse<string>> SaveAsync(string objectKey, byte[] bytes, CancellationToken cancellationToken = default)
        {
            _objects[objectKey] = bytes;
            return Task.FromResult(ApiResponse<string>.OK(objectKey));
        }

        public Task<ApiResponse<byte[]>> ReadAsync(string objectKey, CancellationToken cancellationToken = default) =>
            Task.FromResult(ApiResponse<byte[]>.OK(_objects[objectKey]));

        public Task<ApiResponse<bool>> DeleteAsync(string objectKey, CancellationToken cancellationToken = default)
        {
            _objects.Remove(objectKey);
            return Task.FromResult(ApiResponse<bool>.OK(true));
        }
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

    private sealed class NoRustdesk : IDeviceAgentRustdeskArtifactProvider
    {
        public DeviceAgentRustdeskArtifact? Get() => null;
    }

    private sealed class NoAgentArtifact : IDeviceAgentSelfArtifactProvider
    {
        public DeviceAgentSelfArtifact? Get() => null;
    }
}

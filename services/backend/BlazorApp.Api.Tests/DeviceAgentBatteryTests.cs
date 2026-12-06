using System.Reflection;
using System.Text.Json;
using System.Text.Json.Nodes;
using BlazorApp.Api.Controllers;
using BlazorApp.Api.Models;
using BlazorApp.Api.Services;
using BlazorApp.Api.Services.DeviceAgent;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using BlazorApp.Shared.Models.HBweb;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Logging;
using SqlSugar;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 设备管家电池与发热监控第 1 期：心跳 battery 一节的解析（不可信输入）、实时与长期规则的阈值和排除条件、
/// 每日汇总的时长算法、告警开 / 更新 / 结案、管理端曲线接口、每日任务的重算与清理、策略里的采样间隔。
/// </summary>
public sealed partial class DeviceAgentBatteryTests : IDisposable
{
    private const string StoreCode = "1042";

    /// <summary>纯规则用例的时间原点：悉尼 2026-12-05 11:00（夏令时，UTC+11）。</summary>
    private static readonly DateTime T0 = new(2026, 12, 5, 0, 0, 0, DateTimeKind.Utc);

    private static readonly Guid RowId = Guid.Parse("11111111-2222-3333-4444-555555555555");

    private static readonly string[] SampleFields =
        ["seq", "atMs", "level", "status", "plugged", "temperatureDeciC", "voltageMv", "health", "chargingState", "thermalStatus"];

    private readonly string _dbPath = Path.Combine(Path.GetTempPath(), $"device-agent-battery-{Guid.NewGuid():N}.db");
    private readonly ISqlSugarClient _db;

    /// <summary>服务用例的「现在」：UTC 2026-12-05 02:00 = 悉尼 12-05 13:00。</summary>
    private readonly MutableTimeProvider _time = new(new DateTimeOffset(2026, 12, 5, 2, 0, 0, TimeSpan.Zero));

    /// <summary>电池入库与告警读取出错只记日志不抛：用例结束时核对没有错误日志，免得「被 catch 吞了」也算通过。</summary>
    private readonly ErrorCollectingLogger _log = new();

    public DeviceAgentBatteryTests()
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
        // 自增列与复合主键 SQLite 自动建表建不对，这几张表手写；生产库的真表由迁移脚本建，在 SQL Server 集成测试里验。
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
        // 设备列表、取策略、心跳、每日清理都会读丢失案件表。
        DeviceAgentLostModeTestTables.Create(_db);
        _db.Insertable(new Store { StoreCode = StoreCode, StoreName = "Test Store" }).ExecuteCommand();
        _db.Insertable(new Store { StoreCode = "1012", StoreName = "Other Store" }).ExecuteCommand();
    }

    public void Dispose()
    {
        Assert.Empty(_log.Errors);
        _db.Dispose();
        SqliteTempFileCleanup.DeleteIfExists(_dbPath);
    }

    // ------------------------------------------------------------ 解析

    [Fact]
    public void 解析_按字段名取列_重复和非法行丢掉_越界格子为空_时钟偏差超2分钟整批校正()
    {
        var received = new DateTime(2026, 12, 5, 2, 0, 0, DateTimeKind.Utc);
        // 平板时钟慢 10 分钟：sentAtMs 比收到时间早 10 分钟，样本整批往后挪 10 分钟。
        var sentAt = received.AddMinutes(-10);
        var heartbeat = Json($$"""
            {
              "sentAtMs": {{Ms(sentAt)}},
              "battery": {
                "schema": 1,
                "current": { "level": 80, "cycleCount": 812 },
                "samples": {
                  "fields": ["atMs", "extra", "seq", "level", "status", "plugged", "temperatureDeciC", "voltageMv", "health", "chargingState", "thermalStatus"],
                  "rows": [
                    [{{Ms(sentAt.AddMinutes(-5))}}, 9, 1, 80, 2, 1, 315, 4100, 2, 1, 0],
                    [{{Ms(sentAt.AddMinutes(-5))}}, 9, 1, 81, 2, 1, 315, 4100, 2, 1, 0],
                    [{{Ms(sentAt)}}, 9, 2, 150, 9, 99, 2000, 100, 8, 6, 7],
                    [{{Ms(sentAt)}}, 9, 0, 80, 2, 1, 315, 4100, 2, 1, 0],
                    [{{Ms(sentAt.AddDays(-4))}}, 9, 3, 80, 2, 1, 315, 4100, 2, 1, 0],
                    [{{Ms(sentAt)}}, 9, "4", 80, 2, 1, 315, 4100, 2, 1, 0],
                    "not-a-row",
                    [{{Ms(sentAt)}}, 9, 5]
                  ],
                  "dropped": 0
                }
              }
            }
            """);

        var report = DeviceAgentBatteryRules.Parse(heartbeat, RowId, received);

        Assert.NotNull(report);
        Assert.Equal(812, report!.CycleCount);
        Assert.Equal(new long[] { 1, 2, 5 }, report.Samples.Select(item => item.Seq));
        var first = report.Samples[0];
        Assert.Equal(received.AddMinutes(-5), first.SampledAtUtc);
        Assert.Equal(received, first.ReceivedAtUtc);
        Assert.Equal(RowId, first.DeviceRowId);
        Assert.Equal((byte)80, first.Level);
        Assert.Equal((short)315, first.TemperatureDeciC);
        Assert.Equal((short)4100, first.VoltageMv);
        // 越界的格子一律为空，行本身保留（seq 合法、时间合法）。
        var bad = report.Samples[1];
        Assert.Null(bad.Level);
        Assert.Null(bad.Status);
        Assert.Null(bad.Plugged);
        Assert.Null(bad.TemperatureDeciC);
        Assert.Null(bad.VoltageMv);
        Assert.Null(bad.Health);
        Assert.Null(bad.ChargingState);
        Assert.Null(bad.ThermalStatus);
        // 只有 seq 和时间的行也收（其它格子为空）。
        Assert.Null(report.Samples[2].Level);
    }

    [Fact]
    public void 解析_偏差2分钟以内不校正_一次最多收96条_没有battery对象返回null()
    {
        var received = new DateTime(2026, 12, 5, 2, 0, 0, DateTimeKind.Utc);
        var sentAt = received.AddSeconds(-90);
        var rows = string.Join(",", Enumerable.Range(1, 120).Select(seq => $"[{seq},{Ms(sentAt.AddMinutes(-seq))},80,2,1,300,4000,2,1,0]"));
        var heartbeat = Json($$"""
            {"sentAtMs":{{Ms(sentAt)}},"battery":{"samples":{"fields":{{JsonSerializer.Serialize(SampleFields)}},"rows":[{{rows}}]} } }
            """);

        var report = DeviceAgentBatteryRules.Parse(heartbeat, RowId, received)!;

        Assert.Equal(DeviceAgentBatteryRules.MaxSamplesPerHeartbeat, report.Samples.Count);
        Assert.Equal(sentAt.AddMinutes(-1), report.Samples[0].SampledAtUtc);
        Assert.Null(report.CycleCount);

        Assert.Null(DeviceAgentBatteryRules.Parse(Json("""{"agentVersionCode":3}"""), RowId, received));
        Assert.Null(DeviceAgentBatteryRules.Parse(Json("""{"battery":null}"""), RowId, received));
        Assert.False(DeviceAgentBatteryRules.HasBatterySection(Json("""{"battery":"x"}""")));
        Assert.True(DeviceAgentBatteryRules.HasBatterySection(Json("""{"battery":{}}""")));
        Assert.False(DeviceAgentBatteryRules.HasBatterySection(null));
    }

    [Fact]
    public void 心跳原文去掉样本段_其它内容原样保留_中文不转义_没有样本段时原文不动()
    {
        var withSamples = Json("""
            {"model":"联想","battery":{"schema":1,"current":{"level":80,"cycleCount":12},"unavailable":{"cycleCount":"x"},
             "samples":{"fields":["seq"],"rows":[[1]],"dropped":0}},"kiosk":{"state":"OFF"}}
            """);

        var stored = DeviceAgentBatteryRules.WithoutSamples(withSamples);

        Assert.DoesNotContain("samples", stored, StringComparison.Ordinal);
        Assert.Contains("\"model\":\"联想\"", stored, StringComparison.Ordinal);
        using var document = JsonDocument.Parse(stored);
        Assert.Equal(80, document.RootElement.GetProperty("battery").GetProperty("current").GetProperty("level").GetInt32());
        Assert.True(document.RootElement.GetProperty("battery").TryGetProperty("unavailable", out _));
        Assert.Equal("OFF", document.RootElement.GetProperty("kiosk").GetProperty("state").GetString());
        Assert.Equal(12, DeviceAgentBatteryRules.ReadCycleCount(stored));

        const string raw = """{"model":"TB375FC",  "battery":{"current":{"level":80}}}""";
        Assert.Equal(raw, DeviceAgentBatteryRules.WithoutSamples(Json(raw)));
        Assert.Null(DeviceAgentBatteryRules.ReadCycleCount(raw));
        Assert.Null(DeviceAgentBatteryRules.ReadCycleCount("not json"));
        Assert.Null(DeviceAgentBatteryRules.ReadCycleCount("""{"battery":{"current":{"cycleCount":0}}}"""));
    }

    // ------------------------------------------------------------ 实时规则

    [Fact]
    public void 过热_连续两次50度或系统报过热或温控3级_告警_单次高温不报_冷却满1小时才结案()
    {
        var hot = Series(2, i => S(i * 5, temp: 505));
        AssertRaised(DeviceAgentBatteryRules.EvaluateOverheat(hot), DeviceAgentBatteryRules.SeverityAlert, "50.5 ℃");

        // 两点间隔超过 20 分钟不算连续。
        Assert.Equal(DeviceAgentBatteryVerdictKind.Keep, DeviceAgentBatteryRules.EvaluateOverheat([S(0, temp: 505), S(25, temp: 505)]).Kind);
        Assert.Equal(DeviceAgentBatteryVerdictKind.Keep, DeviceAgentBatteryRules.EvaluateOverheat([S(0, temp: 400), S(5, temp: 520)]).Kind);
        AssertRaised(DeviceAgentBatteryRules.EvaluateOverheat([S(0, health: 3)]), DeviceAgentBatteryRules.SeverityAlert, "系统报电池过热");
        AssertRaised(DeviceAgentBatteryRules.EvaluateOverheat([S(0, thermal: 3)]), DeviceAgentBatteryRules.SeverityAlert, "温控级别 3");
        Assert.Equal(DeviceAgentBatteryVerdictKind.Keep, DeviceAgentBatteryRules.EvaluateOverheat([S(0, thermal: 2)]).Kind);

        // 最近 1 小时都低于 45 ℃ 才结案；只有半小时的数据不够。
        Assert.Equal(DeviceAgentBatteryVerdictKind.Resolve, DeviceAgentBatteryRules.EvaluateOverheat(Series(13, i => S(i * 5, temp: 440))).Kind);
        Assert.Equal(DeviceAgentBatteryVerdictKind.Keep, DeviceAgentBatteryRules.EvaluateOverheat(Series(7, i => S(i * 5, temp: 440))).Kind);
        Assert.Equal(
            DeviceAgentBatteryVerdictKind.Keep,
            DeviceAgentBatteryRules.EvaluateOverheat(Series(13, i => S(i * 5, temp: (short)(i == 6 ? 455 : 440)))).Kind);
    }

    [Fact]
    public void 插电掉电_三个窗口的阈值与级别_掉到30以下升告警()
    {
        // 60 分钟掉 5 个点：关注。
        var watch = Series(25, i => S(i * 5, level: (byte)(i * 5 <= 60 ? 85 : 85 - (i * 5 - 60) / 12)));
        AssertRaised(DeviceAgentBatteryRules.EvaluatePluggedDrain(watch, null), DeviceAgentBatteryRules.SeverityWatch, "插着电从 85% 掉到 80%");

        // 2 小时掉 10 个点：告警。
        var alert = Series(25, i => S(i * 5, level: (byte)(90 - i * 5 / 12)));
        AssertRaised(DeviceAgentBatteryRules.EvaluatePluggedDrain(alert, null), DeviceAgentBatteryRules.SeverityAlert, "从 90% 掉到 80%");

        // 4 小时掉 8 个点（2 小时、1 小时都没到线）：关注。
        var slow = Series(49, i => S(i * 5, level: (byte)(88 - i * 5 / 30)));
        AssertRaised(DeviceAgentBatteryRules.EvaluatePluggedDrain(slow, null), DeviceAgentBatteryRules.SeverityWatch, "从 88% 掉到 80%");

        // 掉到 30% 以下：哪个窗口命中都升成告警。
        var critical = Series(25, i => S(i * 5, level: (byte)(i * 5 <= 60 ? 34 : 34 - (i * 5 - 60) / 12)));
        AssertRaised(DeviceAgentBatteryRules.EvaluatePluggedDrain(critical, null), DeviceAgentBatteryRules.SeverityAlert, "掉到 29%");

        // 拔了电不归这条规则管。
        Assert.Equal(
            DeviceAgentBatteryVerdictKind.Keep,
            DeviceAgentBatteryRules.EvaluatePluggedDrain([.. alert.Take(24), S(120, level: 80, plugged: 0, status: 3)], null).Kind);
    }

    [Fact]
    public void 插电掉电_刚插上10分钟内与95以上的点不当起点_限充自适应与厂商充电上限不报_充满或回升结案()
    {
        // 刚插上头 10 分钟的回落不算（插上瞬间读数会跳）。
        var settling = Series(13, i => S(i * 5, level: (byte)(i * 5 < 10 ? 70 - i : 64)));
        Assert.Equal(DeviceAgentBatteryVerdictKind.Keep, DeviceAgentBatteryRules.EvaluatePluggedDrain(settling, null).Kind);

        // 充满后从 100% 慢慢回落到 94%：起点不能是 95% 及以上，不报。
        var trickle = Series(25, i => S(i * 5, level: (byte)(i * 5 <= 60 ? 100 : 100 - (i * 5 - 60) / 10)));
        Assert.Equal((byte)94, trickle[^1].Level);
        Assert.Equal(DeviceAgentBatteryVerdictKind.Keep, DeviceAgentBatteryRules.EvaluatePluggedDrain(trickle, null).Kind);

        // 长寿命限充 / 自适应充电 / 过热停充：不报。
        var drain = Series(25, i => S(i * 5, level: (byte)(90 - i * 5 / 12)));
        foreach (byte state in new byte[] { 3, 4, 5 })
        {
            var limited = drain.Select(item => Clone(item, chargingState: state)).ToList();
            Assert.Equal(DeviceAgentBatteryVerdictKind.Keep, DeviceAgentBatteryRules.EvaluatePluggedDrain(limited, null).Kind);
        }

        // 近 7 天插电最高只到 85%（厂商充电上限）且现在不低于 80%：不报；最高到过 100% 就照报。
        var capped = Series(25, i => S(i * 5, level: (byte)(i * 5 <= 60 ? 85 : 85 - (i * 5 - 60) / 12)));
        Assert.Equal(DeviceAgentBatteryVerdictKind.Keep, DeviceAgentBatteryRules.EvaluatePluggedDrain(capped, 85).Kind);
        Assert.Equal(DeviceAgentBatteryVerdictKind.Raise, DeviceAgentBatteryRules.EvaluatePluggedDrain(capped, 100).Kind);

        // 充满了，或最近 30 分钟一路没降且有回升：结案。
        Assert.Equal(
            DeviceAgentBatteryVerdictKind.Resolve,
            DeviceAgentBatteryRules.EvaluatePluggedDrain([.. drain.Take(24), S(120, level: 80, status: 5)], null).Kind);
        var rising = Series(25, i => S(i * 5, level: (byte)(i * 5 <= 90 ? 80 : 80 + (i * 5 - 90) / 5)));
        Assert.Equal(DeviceAgentBatteryVerdictKind.Resolve, DeviceAgentBatteryRules.EvaluatePluggedDrain(rising, null).Kind);
    }

    [Fact]
    public void 充不进电_持续30分钟关注_2小时或低于30告警_停充保护不报_充上或拔电或回到80结案()
    {
        AssertRaised(
            DeviceAgentBatteryRules.EvaluateNotCharging(Series(8, i => S(i * 5, level: 60, status: 3))),
            DeviceAgentBatteryRules.SeverityWatch,
            "插着电却没在充电，现在 60%");
        Assert.Equal(DeviceAgentBatteryVerdictKind.Keep, DeviceAgentBatteryRules.EvaluateNotCharging(Series(6, i => S(i * 5, level: 60, status: 4))).Kind);
        AssertRaised(
            DeviceAgentBatteryRules.EvaluateNotCharging(Series(25, i => S(i * 5, level: 60, status: 4))),
            DeviceAgentBatteryRules.SeverityAlert,
            "现在 60%");
        AssertRaised(
            DeviceAgentBatteryRules.EvaluateNotCharging(Series(7, i => S(i * 5, level: 25, status: 3))),
            DeviceAgentBatteryRules.SeverityAlert,
            "现在 25%");

        // 只从「插着电且不在充」这一段算起：前面在充的那段不算时长。
        var segment = Series(13, i => S(i * 5, level: 60, status: (byte)(i < 8 ? 2 : 3)));
        Assert.Equal(DeviceAgentBatteryVerdictKind.Keep, DeviceAgentBatteryRules.EvaluateNotCharging(segment).Kind);

        foreach (var limited in new[]
        {
            Series(8, i => S(i * 5, level: 60, status: 4, chargingState: 2)),
            Series(8, i => S(i * 5, level: 60, status: 4, chargingState: 4)),
            Series(8, i => S(i * 5, level: 60, status: 4, health: 7)),
            Series(8, i => S(i * 5, level: 60, status: 4, health: 3)),
        })
        {
            Assert.Equal(DeviceAgentBatteryVerdictKind.Keep, DeviceAgentBatteryRules.EvaluateNotCharging(limited).Kind);
        }

        Assert.Equal(DeviceAgentBatteryVerdictKind.Resolve, DeviceAgentBatteryRules.EvaluateNotCharging([S(0, level: 60, status: 2)]).Kind);
        Assert.Equal(DeviceAgentBatteryVerdictKind.Resolve, DeviceAgentBatteryRules.EvaluateNotCharging([S(0, level: 60, status: 3, plugged: 0)]).Kind);
        Assert.Equal(DeviceAgentBatteryVerdictKind.Resolve, DeviceAgentBatteryRules.EvaluateNotCharging([S(0, level: 85, status: 4)]).Kind);
    }

    [Fact]
    public void 电池健康与快没电_阈值和结案()
    {
        AssertRaised(
            DeviceAgentBatteryRules.EvaluateHealth([S(0, health: 4), S(5, health: 4)]),
            DeviceAgentBatteryRules.SeverityAlert,
            "系统报电池损坏");
        AssertRaised(DeviceAgentBatteryRules.EvaluateHealth([S(0, health: 5), S(5, health: 7)]), DeviceAgentBatteryRules.SeverityAlert, "过冷");
        Assert.Equal(DeviceAgentBatteryVerdictKind.Keep, DeviceAgentBatteryRules.EvaluateHealth([S(0, health: 4)]).Kind);
        Assert.Equal(DeviceAgentBatteryVerdictKind.Keep, DeviceAgentBatteryRules.EvaluateHealth([S(0, health: 4), S(5, health: 2)]).Kind);
        Assert.Equal(DeviceAgentBatteryVerdictKind.Resolve, DeviceAgentBatteryRules.EvaluateHealth([S(0, health: 2), S(5, health: 2)]).Kind);
        // 「过热」归过热规则，这里不报。
        Assert.Equal(DeviceAgentBatteryVerdictKind.Resolve, DeviceAgentBatteryRules.EvaluateHealth([S(0, health: 3), S(5, health: 3)]).Kind);

        AssertRaised(DeviceAgentBatteryRules.EvaluateLowBattery([S(0, level: 18, plugged: 0, status: 3)]), DeviceAgentBatteryRules.SeverityWatch, "没插电，电量 18%");
        AssertRaised(DeviceAgentBatteryRules.EvaluateLowBattery([S(0, level: 10, plugged: 0, status: 3)]), DeviceAgentBatteryRules.SeverityAlert, "电量 10%");
        Assert.Equal(DeviceAgentBatteryVerdictKind.Resolve, DeviceAgentBatteryRules.EvaluateLowBattery([S(0, level: 10, plugged: 1)]).Kind);
        Assert.Equal(DeviceAgentBatteryVerdictKind.Resolve, DeviceAgentBatteryRules.EvaluateLowBattery([S(0, level: 21, plugged: 0)]).Kind);
        Assert.Equal(DeviceAgentBatteryVerdictKind.Keep, DeviceAgentBatteryRules.EvaluateLowBattery([S(0, level: 15, plugged: null)]).Kind);
    }

    // ------------------------------------------------------------ 每日汇总与长期规则

    [Fact]
    public void 每日汇总_按悉尼日切_时长记在前一个点上_断档不计_跨到次日的截掉()
    {
        // 悉尼 2026-12-04（夏令时 UTC+11）= UTC 12-03 13:00 至 12-04 13:00。
        var date = new DateOnly(2026, 12, 4);
        var dayStart = new DateTime(2026, 12, 3, 13, 0, 0, DateTimeKind.Utc);
        var samples = new List<DeviceAgentBatterySample>
        {
            // 前一天的点不计。
            At(dayStart.AddMinutes(-5), level: 10, temp: 600),
        };
        for (var i = 0; i <= 24; i++)
        {
            // 前 1 小时在充、46 ℃；后 1 小时插着电却在放电、43 ℃，电量从 81 掉到 75。
            samples.Add(i < 12
                ? At(dayStart.AddMinutes(i * 5), level: (byte)(70 + i), status: 2, temp: 460, thermal: (byte)(i == 3 ? 2 : 0))
                : At(dayStart.AddMinutes(i * 5), level: (byte)(81 - (i - 12) / 2), status: 3, temp: 430));
        }

        // 断档 30 分钟（不计），然后拔了电。
        samples.Add(At(dayStart.AddMinutes(150), level: 60, status: 3, plugged: 0, temp: 300));
        // 一天最后一个点到次日第一个点隔 20 分钟：只计到 24:00 的 10 分钟。
        samples.Add(At(dayStart.AddHours(24).AddMinutes(-10), level: 50, status: 2, temp: 300));
        samples.Add(At(dayStart.AddHours(24).AddMinutes(10), level: 51, status: 2, temp: 300));

        var computedAt = new DateTime(2026, 12, 5, 17, 20, 0, DateTimeKind.Utc);
        var daily = DeviceAgentBatteryRules.BuildDaily(RowId, date, samples, 640, computedAt)!;

        Assert.Equal(new DateTime(2026, 12, 4), daily.StatDate);
        Assert.Equal(27, daily.SampleCount);
        Assert.Equal(130, daily.PluggedMinutes);
        Assert.Equal(120, daily.MinutesAtOrAbove42C);
        Assert.Equal(60, daily.MinutesAtOrAbove45C);
        Assert.Equal(60, daily.PluggedNotChargingMinutes);
        Assert.Equal((byte)6, daily.MaxPluggedDropIn60Min);
        Assert.Equal((byte)50, daily.MinLevel);
        Assert.Equal((byte)81, daily.MaxLevel);
        Assert.Equal((short)460, daily.MaxTemperatureDeciC);
        Assert.Equal((short)434, daily.AvgTemperatureDeciC);
        Assert.Equal((byte)2, daily.MaxThermalStatus);
        Assert.Equal((byte)2, daily.LastHealth);
        Assert.Equal(640, daily.LastCycleCount);
        Assert.Equal(computedAt, daily.ComputedAtUtc);

        Assert.Null(DeviceAgentBatteryRules.BuildDaily(RowId, date.AddDays(-5), samples, null, computedAt));
    }

    [Fact]
    public void 长期发热_7天里3天关注5天告警_最近3个有数据的日子都正常结案_循环次数800关注1000告警()
    {
        static DeviceAgentBatteryDaily Day(int offset, int hotMinutes, int samples = 200) => new()
        {
            DeviceRowId = RowId,
            StatDate = new DateTime(2026, 12, 1).AddDays(offset),
            SampleCount = samples,
            MinutesAtOrAbove45C = hotMinutes,
            MaxTemperatureDeciC = (short)(hotMinutes >= 60 ? 472 : 400),
        };

        AssertRaised(
            DeviceAgentBatteryRules.EvaluateChronicHeat([Day(0, 0), Day(1, 0), Day(2, 0), Day(3, 0), Day(4, 60), Day(5, 90), Day(6, 61)]),
            DeviceAgentBatteryRules.SeverityWatch,
            "近 7 天有 3 天电池 ≥ 45 ℃ 累计超过 1 小时（最高 47.2 ℃）");
        AssertRaised(
            DeviceAgentBatteryRules.EvaluateChronicHeat([Day(0, 0), Day(1, 0), Day(2, 60), Day(3, 60), Day(4, 60), Day(5, 60), Day(6, 60)]),
            DeviceAgentBatteryRules.SeverityAlert,
            "5 天");
        // 发热日只有 2 天：不报也不结案。
        Assert.Equal(
            DeviceAgentBatteryVerdictKind.Keep,
            DeviceAgentBatteryRules.EvaluateChronicHeat([Day(0, 0), Day(1, 0), Day(5, 60), Day(6, 60)]).Kind);
        // 前 4 天发热、后 3 天正常：结案。没数据的日子不算「正常」。
        Assert.Equal(
            DeviceAgentBatteryVerdictKind.Resolve,
            DeviceAgentBatteryRules.EvaluateChronicHeat([Day(0, 60), Day(1, 60), Day(2, 60), Day(3, 60), Day(4, 0), Day(5, 0), Day(6, 0)]).Kind);
        Assert.Equal(
            DeviceAgentBatteryVerdictKind.Raise,
            DeviceAgentBatteryRules.EvaluateChronicHeat([Day(0, 60), Day(1, 60), Day(2, 60), Day(3, 60), Day(4, 0), Day(5, 0, 0), Day(6, 0, 0)]).Kind);

        Assert.Equal(DeviceAgentBatteryVerdictKind.Keep, DeviceAgentBatteryRules.EvaluateCycleCount(null).Kind);
        Assert.Equal(DeviceAgentBatteryVerdictKind.Resolve, DeviceAgentBatteryRules.EvaluateCycleCount(799).Kind);
        AssertRaised(DeviceAgentBatteryRules.EvaluateCycleCount(800), DeviceAgentBatteryRules.SeverityWatch, "循环次数 800");
        AssertRaised(DeviceAgentBatteryRules.EvaluateCycleCount(1000), DeviceAgentBatteryRules.SeverityAlert, "循环次数 1000");
    }

    [Fact]
    public void 每日任务触发_悉尼时间过了0410且今天没跑过才跑()
    {
        // UTC 12-05 17:00 = 悉尼 12-06 04:00（夏令时）：还没到点。
        Assert.False(DeviceAgentBatteryDailyWorker.ShouldRun(new DateTime(2026, 12, 5, 17, 0, 0, DateTimeKind.Utc), null, out var today));
        Assert.Equal(new DateOnly(2026, 12, 6), today);
        Assert.True(DeviceAgentBatteryDailyWorker.ShouldRun(new DateTime(2026, 12, 5, 17, 15, 0, DateTimeKind.Utc), new DateOnly(2026, 12, 5), out _));
        Assert.False(DeviceAgentBatteryDailyWorker.ShouldRun(new DateTime(2026, 12, 5, 17, 15, 0, DateTimeKind.Utc), new DateOnly(2026, 12, 6), out _));
        // 冬令时（UTC+10）：UTC 6-30 18:05 = 悉尼 7-01 04:05，还没到点；18:10 到点。
        Assert.False(DeviceAgentBatteryDailyWorker.ShouldRun(new DateTime(2026, 6, 30, 18, 5, 0, DateTimeKind.Utc), null, out _));
        Assert.True(DeviceAgentBatteryDailyWorker.ShouldRun(new DateTime(2026, 6, 30, 18, 10, 0, DateTimeKind.Utc), null, out var winter));
        Assert.Equal(new DateOnly(2026, 7, 1), winter);
    }

    // ------------------------------------------------------------ 收心跳：入库、去重、告警

    [Fact]
    public async Task 心跳_样本按seq去重入库_设备行不存样本_列表标出管家已在报电池()
    {
        var service = CreateService();
        var device = await AuthenticatedDeviceAsync(service);
        var oldAgent = await AuthenticatedDeviceAsync(service, "1012");
        var now = Now;

        var first = await service.RecordHeartbeatAsync(device, BatteryHeartbeat(now, [Row(1, now.AddMinutes(-10)), Row(2, now.AddMinutes(-5)), Row(3, now)], cycleCount: 321));
        Assert.True(first.Success, first.Message);
        var second = await service.RecordHeartbeatAsync(device, BatteryHeartbeat(now, [Row(2, now.AddMinutes(-5)), Row(3, now), Row(4, now), Row(5, now)]));
        Assert.True(second.Success, second.Message);
        Assert.True((await service.RecordHeartbeatAsync(oldAgent, Json("""{"agentVersionCode":3}"""))).Success);

        var stored = await _db.Queryable<DeviceAgentBatterySample>().Where(item => item.DeviceRowId == device.Id).OrderBy(item => item.Seq).ToListAsync();
        Assert.Equal(new long[] { 1, 2, 3, 4, 5 }, stored.Select(item => item.Seq));
        Assert.All(stored, item => Assert.Equal((byte)80, item.Level));

        var row = await _db.Queryable<DeviceAgentDevice>().SingleAsync(item => item.Id == device.Id);
        Assert.DoesNotContain("samples", row.LastHeartbeatJson, StringComparison.Ordinal);
        Assert.Contains("\"current\"", row.LastHeartbeatJson, StringComparison.Ordinal);

        var list = (await service.ListDevicesAsync()).Data!;
        Assert.True(list.Single(item => item.DeviceId == device.DeviceId).BatteryReporting);
        Assert.False(list.Single(item => item.DeviceId == oldAgent.DeviceId).BatteryReporting);
        Assert.All(list, item => Assert.Empty(item.BatteryAlerts));
    }

    [Fact]
    public async Task 心跳_电池一节格式乱也不影响心跳本身()
    {
        var service = CreateService();
        var device = await AuthenticatedDeviceAsync(service);

        foreach (var body in new[]
        {
            """{"battery":{"samples":{"fields":"x","rows":5}}}""",
            """{"battery":{"samples":{"fields":["seq","atMs"],"rows":[["a","b"],[1]]}}}""",
            """{"battery":[1,2,3]}""",
        })
        {
            var result = await service.RecordHeartbeatAsync(device, Json(body));
            Assert.True(result.Success, result.Message);
        }

        Assert.Equal(0, await _db.Queryable<DeviceAgentBatterySample>().CountAsync());
        Assert.Equal(0, await _db.Queryable<DeviceAgentBatteryAlert>().CountAsync());
    }

    [Fact]
    public async Task 告警_成立时新开_再次成立只更新同一条_恢复后结案_不碰别的平板()
    {
        var service = CreateService();
        var device = await AuthenticatedDeviceAsync(service);
        var other = await AuthenticatedDeviceAsync(service, "1012");
        var openedAt = Now;

        await service.RecordHeartbeatAsync(device, BatteryHeartbeat(openedAt, [Row(1, openedAt.AddMinutes(-5), temp: 510), Row(2, openedAt, temp: 520)]));
        await service.RecordHeartbeatAsync(other, BatteryHeartbeat(openedAt, [Row(1, openedAt.AddMinutes(-5), temp: 510), Row(2, openedAt, temp: 520)]));

        var listed = (await service.ListDevicesAsync()).Data!.Single(item => item.DeviceId == device.DeviceId);
        var alert = Assert.Single(listed.BatteryAlerts);
        Assert.Equal(DeviceAgentBatteryAlertTypes.Overheat, alert.AlertType);
        Assert.Equal(DeviceAgentBatteryRules.SeverityAlert, alert.Severity);
        Assert.Equal(openedAt, alert.OpenedAtUtc);
        Assert.Equal(DateTimeKind.Utc, alert.OpenedAtUtc.Kind);
        Assert.Null(alert.ClosedAtUtc);

        _time.Advance(TimeSpan.FromMinutes(5));
        await service.RecordHeartbeatAsync(device, BatteryHeartbeat(Now, [Row(3, Now, temp: 530)]));
        var rows = await _db.Queryable<DeviceAgentBatteryAlert>().Where(item => item.DeviceRowId == device.Id).ToListAsync();
        var updated = Assert.Single(rows);
        Assert.Equal(openedAt, updated.OpenedAtUtc);
        Assert.Equal(Now, updated.LastSeenAtUtc);
        Assert.Contains("53.0 ℃", updated.Detail, StringComparison.Ordinal);

        // 冷却满 1 小时：结案；另一台的告警原样开着。
        _time.Advance(TimeSpan.FromMinutes(65));
        await service.RecordHeartbeatAsync(device, BatteryHeartbeat(Now, Enumerable.Range(0, 13).Select(i => Row(10 + i, Now.AddMinutes(-60 + i * 5), temp: 400))));
        var closed = await _db.Queryable<DeviceAgentBatteryAlert>().SingleAsync(item => item.DeviceRowId == device.Id);
        Assert.Equal(Now, closed.ClosedAtUtc);
        Assert.Equal("device-agent", closed.UpdatedBy);
        Assert.Null((await _db.Queryable<DeviceAgentBatteryAlert>().SingleAsync(item => item.DeviceRowId == other.Id)).ClosedAtUtc);

        var after = (await service.ListDevicesAsync()).Data!;
        Assert.Empty(after.Single(item => item.DeviceId == device.DeviceId).BatteryAlerts);
        Assert.Single(after.Single(item => item.DeviceId == other.DeviceId).BatteryAlerts);
    }

    [Fact]
    public async Task 告警_级别只升不降_插电掉电用近7天插电最高电量排除厂商充电上限()
    {
        var service = CreateService();
        var device = await AuthenticatedDeviceAsync(service);
        var start = Now.AddHours(-2);

        // 近 7 天插电最高只到 85%：从 85 掉到 80 视为厂商充电上限，不报。
        var capped = Enumerable.Range(0, 25)
            .Select(i => Row(1 + i, start.AddMinutes(i * 5), level: i * 5 <= 60 ? 85 : 85 - (i * 5 - 60) / 12))
            .ToList();
        await service.RecordHeartbeatAsync(device, BatteryHeartbeat(Now, capped));
        Assert.Equal(0, await _db.Queryable<DeviceAgentBatteryAlert>().CountAsync());

        // 掉到 78%：低于上限减 5，按插电掉电报（1 小时掉 7 个点、2 小时不到 10 个点）为关注；
        // 再掉到 29% 升成告警；之后又只够关注时级别不降回去。
        _time.Advance(TimeSpan.FromMinutes(5));
        await service.RecordHeartbeatAsync(device, BatteryHeartbeat(Now, [Row(30, Now, level: 78)]));
        var watch = await _db.Queryable<DeviceAgentBatteryAlert>().SingleAsync();
        Assert.Equal(DeviceAgentBatteryAlertTypes.PluggedDrain, watch.AlertType);
        Assert.Equal(DeviceAgentBatteryRules.SeverityWatch, watch.Severity);

        _time.Advance(TimeSpan.FromMinutes(5));
        await service.RecordHeartbeatAsync(device, BatteryHeartbeat(Now, [Row(31, Now, level: 29)]));
        Assert.Equal(DeviceAgentBatteryRules.SeverityAlert, (await _db.Queryable<DeviceAgentBatteryAlert>().SingleAsync()).Severity);

        _time.Advance(TimeSpan.FromMinutes(5));
        await service.RecordHeartbeatAsync(device, BatteryHeartbeat(Now, [Row(32, Now, level: 77)]));
        var kept = await _db.Queryable<DeviceAgentBatteryAlert>().SingleAsync();
        Assert.Equal(DeviceAgentBatteryRules.SeverityAlert, kept.Severity);
        Assert.Null(kept.ClosedAtUtc);
    }

    // ------------------------------------------------------------ 管理端曲线接口

    [Fact]
    public async Task 曲线接口_天数只认1_7_30_样本只给7天内_每日汇总不含今天_告警含开着的与30天内结案的()
    {
        var service = CreateService();
        var device = await AuthenticatedDeviceAsync(service);
        await service.RecordHeartbeatAsync(device, BatteryHeartbeat(Now, [Row(100, Now.AddHours(-2)), Row(101, Now)]));
        await _db.Insertable(new DeviceAgentBatterySample
        {
            DeviceRowId = device.Id,
            Seq = 1,
            SampledAtUtc = Now.AddDays(-2),
            ReceivedAtUtc = Now.AddDays(-2),
            Level = 66,
        }).ExecuteCommandAsync();
        // 悉尼今天是 12-05：今天的汇总不给（还没算完），8 天前的不在 7 天范围里。
        foreach (var day in new[] { new DateTime(2026, 12, 5), new DateTime(2026, 12, 4), new DateTime(2026, 12, 3), new DateTime(2026, 11, 27) })
        {
            await _db.Insertable(new DeviceAgentBatteryDaily
            {
                DeviceRowId = device.Id,
                StatDate = day,
                SampleCount = 10,
                MinutesAtOrAbove45C = day.Day,
                ComputedAtUtc = Now,
            }).ExecuteCommandAsync();
        }

        await InsertAlertAsync(device, DeviceAgentBatteryAlertTypes.Overheat, openedAt: Now.AddHours(-1));
        await InsertAlertAsync(device, DeviceAgentBatteryAlertTypes.LowBattery, openedAt: Now.AddDays(-11), closedAt: Now.AddDays(-10));
        await InsertAlertAsync(device, DeviceAgentBatteryAlertTypes.NotCharging, openedAt: Now.AddDays(-41), closedAt: Now.AddDays(-40));

        var oneDay = (await service.GetBatteryHistoryAsync(device.DeviceId.ToUpperInvariant(), 5)).Data!;
        Assert.Equal(1, oneDay.Days);
        Assert.Equal(device.DeviceId, oneDay.DeviceId);
        Assert.Equal(StoreCode, oneDay.StoreCode);
        Assert.NotNull(oneDay.LastHeartbeatAtUtc);
        Assert.Equal(new[] { Now.AddHours(-2), Now }, oneDay.Samples.Select(item => item.SampledAtUtc));
        Assert.All(oneDay.Samples, item => Assert.Equal(DateTimeKind.Utc, item.SampledAtUtc.Kind));
        Assert.Equal(new[] { "2026-12-04" }, oneDay.Daily.Select(item => item.StatDate));

        var week = (await service.GetBatteryHistoryAsync(device.DeviceId, 7)).Data!;
        Assert.Equal(3, week.Samples.Count);
        Assert.Equal(new[] { "2026-12-03", "2026-12-04" }, week.Daily.Select(item => item.StatDate));
        Assert.Equal(
            new[] { DeviceAgentBatteryAlertTypes.Overheat, DeviceAgentBatteryAlertTypes.LowBattery },
            week.Alerts.Select(item => item.AlertType));

        var month = (await service.GetBatteryHistoryAsync(device.DeviceId, 30)).Data!;
        Assert.Empty(month.Samples);
        Assert.Equal(new[] { "2026-11-27", "2026-12-03", "2026-12-04" }, month.Daily.Select(item => item.StatDate));

        Assert.Equal(DeviceAgentErrorCodes.DeviceNotFound, (await service.GetBatteryHistoryAsync("nope", 1)).ErrorCode);
        Assert.Equal(DeviceAgentErrorCodes.DeviceNotFound, (await service.GetBatteryHistoryAsync(null, 1)).ErrorCode);
    }

    [Fact]
    public void 曲线接口_路由与权限沿用看设备()
    {
        var method = typeof(DeviceAgentAdminController).GetMethod(nameof(DeviceAgentAdminController.GetBattery))!;
        Assert.Equal("devices/{deviceId}/battery", method.GetCustomAttribute<HttpGetAttribute>()!.Template);
        Assert.Equal(Permissions.DeviceRegistration.View, method.GetCustomAttribute<AuthorizeAttribute>()!.Policy);
    }

    // ------------------------------------------------------------ 每日任务

    [Fact]
    public async Task 每日任务_重算近3天汇总可重复执行_长期发热与循环次数开告警_陈旧与已吊销平板的告警结案()
    {
        var service = CreateService();
        var device = await AuthenticatedDeviceAsync(service);
        var revoked = await AuthenticatedDeviceAsync(service, "1012");
        await service.RecordHeartbeatAsync(device, Json("""{"battery":{"schema":1,"current":{"level":90,"cycleCount":850}}}"""));

        // 悉尼 12-02、12-03、12-04 三天，每天 75 分钟 ≥ 45 ℃。
        long seq = 1;
        foreach (var date in new[] { new DateOnly(2026, 12, 2), new DateOnly(2026, 12, 3), new DateOnly(2026, 12, 4) })
        {
            var (startUtc, _) = DeviceAgentBatteryRules.SydneyDayRange(date);
            for (var i = 0; i < 16; i++)
            {
                await _db.Insertable(new DeviceAgentBatterySample
                {
                    DeviceRowId = device.Id,
                    Seq = seq++,
                    SampledAtUtc = startUtc.AddHours(2).AddMinutes(i * 5),
                    ReceivedAtUtc = startUtc.AddHours(2).AddMinutes(i * 5),
                    Level = 90,
                    Status = 2,
                    Plugged = 1,
                    TemperatureDeciC = 460,
                }).ExecuteCommandAsync();
            }
        }

        var stale = await InsertAlertAsync(device, DeviceAgentBatteryAlertTypes.Overheat, openedAt: Now.AddHours(-30), lastSeenAt: Now.AddHours(-25));
        var fresh = await InsertAlertAsync(device, DeviceAgentBatteryAlertTypes.LowBattery, openedAt: Now.AddHours(-2), lastSeenAt: Now.AddHours(-1));
        var orphan = await InsertAlertAsync(revoked, DeviceAgentBatteryAlertTypes.NotCharging, openedAt: Now.AddHours(-2), lastSeenAt: Now.AddHours(-1));
        Assert.True((await service.RevokeDeviceAsync(revoked.DeviceId, "admin")).Success);

        var result = await service.RunBatteryDailyAsync(CancellationToken.None);

        Assert.Equal(3, result.DailyRows);
        Assert.Equal(2, result.AlertsOpenedOrUpdated);
        Assert.Equal(2, result.AlertsClosed);
        var daily = await _db.Queryable<DeviceAgentBatteryDaily>().OrderBy(item => item.StatDate).ToListAsync();
        Assert.Equal(new[] { 75, 75, 75 }, daily.Select(item => item.MinutesAtOrAbove45C));
        Assert.Equal(new int?[] { null, null, 850 }, daily.Select(item => item.LastCycleCount));

        var open = await _db.Queryable<DeviceAgentBatteryAlert>().Where(item => item.ClosedAtUtc == null).ToListAsync();
        Assert.Equal(
            new[] { DeviceAgentBatteryAlertTypes.ChronicHeat, DeviceAgentBatteryAlertTypes.HighCycleCount, DeviceAgentBatteryAlertTypes.LowBattery },
            open.Select(item => item.AlertType).Order(StringComparer.Ordinal));
        Assert.All(open.Where(item => item.Id != fresh), item => Assert.Equal("battery-daily", item.CreatedBy));
        Assert.Equal(DeviceAgentBatteryRules.SeverityWatch, open.Single(item => item.AlertType == DeviceAgentBatteryAlertTypes.ChronicHeat).Severity);
        Assert.NotNull((await _db.Queryable<DeviceAgentBatteryAlert>().SingleAsync(item => item.Id == stale)).ClosedAtUtc);
        Assert.NotNull((await _db.Queryable<DeviceAgentBatteryAlert>().SingleAsync(item => item.Id == orphan)).ClosedAtUtc);

        // 再跑一次：汇总行数不变、告警不重复开。
        _time.Advance(TimeSpan.FromMinutes(30));
        var again = await service.RunBatteryDailyAsync(CancellationToken.None);
        Assert.Equal(3, again.DailyRows);
        Assert.Equal(0, again.AlertsClosed);
        Assert.Equal(3, await _db.Queryable<DeviceAgentBatteryDaily>().CountAsync());
        Assert.Equal(3, await _db.Queryable<DeviceAgentBatteryAlert>().Where(item => item.ClosedAtUtc == null).CountAsync());
    }

    [Fact]
    public async Task 每日任务_按保留期清理样本_汇总_已结案告警_以及所有平板的旧位置()
    {
        var service = CreateService();
        var device = await AuthenticatedDeviceAsync(service);
        await _db.Insertable(new List<DeviceAgentBatterySample>
        {
            new() { DeviceRowId = device.Id, Seq = 1, SampledAtUtc = Now.AddDays(-31), ReceivedAtUtc = Now.AddDays(-31) },
            new() { DeviceRowId = device.Id, Seq = 2, SampledAtUtc = Now.AddDays(-29), ReceivedAtUtc = Now.AddDays(-29) },
        }).ExecuteCommandAsync();
        await _db.Insertable(new List<DeviceAgentBatteryDaily>
        {
            new() { DeviceRowId = device.Id, StatDate = new DateTime(2025, 10, 30), SampleCount = 1, ComputedAtUtc = Now },
            new() { DeviceRowId = device.Id, StatDate = new DateTime(2025, 11, 5), SampleCount = 1, ComputedAtUtc = Now },
        }).ExecuteCommandAsync();
        var oldClosed = await InsertAlertAsync(device, DeviceAgentBatteryAlertTypes.LowBattery, openedAt: Now.AddDays(-400), closedAt: Now.AddDays(-366));
        var keptClosed = await InsertAlertAsync(device, DeviceAgentBatteryAlertTypes.LowBattery, openedAt: Now.AddDays(-400), closedAt: Now.AddDays(-364));
        foreach (var days in new[] { 91, 89 })
        {
            // 不属于任何在册平板的旧位置也要清（吊销或恢复出厂后不再写入的平板）。
            await _db.Insertable(new DeviceAgentLocation
            {
                DeviceRowId = Guid.NewGuid(),
                DeviceId = "gone",
                StoreCode = StoreCode,
                Reason = "heartbeat",
                ReceivedAtUtc = Now.AddDays(-days),
                CreatedAt = Now.AddDays(-days),
            }).ExecuteCommandAsync();
        }

        var result = await service.RunBatteryDailyAsync(CancellationToken.None);

        Assert.Equal(1, result.SamplesPurged);
        Assert.Equal(1, result.DailyPurged);
        Assert.Equal(1, result.AlertsPurged);
        Assert.Equal(1, result.LocationsPurged);
        Assert.Equal(new long[] { 2 }, (await _db.Queryable<DeviceAgentBatterySample>().ToListAsync()).Select(item => item.Seq));
        Assert.Equal(new DateTime(2025, 11, 5), (await _db.Queryable<DeviceAgentBatteryDaily>().SingleAsync()).StatDate);
        Assert.Equal(new[] { keptClosed }, (await _db.Queryable<DeviceAgentBatteryAlert>().ToListAsync()).Select(item => item.Id));
        Assert.DoesNotContain(oldClosed, (await _db.Queryable<DeviceAgentBatteryAlert>().ToListAsync()).Select(item => item.Id));
        Assert.Equal(1, await _db.Queryable<DeviceAgentLocation>().CountAsync());
    }

    // ------------------------------------------------------------ 策略

    [Fact]
    public async Task 策略_采样间隔0到60分钟_越界拒收_不填按5分钟_下发给管家的字段名()
    {
        var service = CreateService();
        var device = await AuthenticatedDeviceAsync(service);

        foreach (var bad in new[] { -1, 61 })
        {
            var rejected = await SaveAsync(service, 0, new DeviceAgentPolicyDocument { Battery = new DeviceAgentBatteryPolicy { SampleIntervalMinutes = bad } });
            Assert.Equal(DeviceAgentErrorCodes.PolicyInvalid, rejected.ErrorCode);
            Assert.Contains("电池采样间隔", rejected.Message, StringComparison.Ordinal);
        }

        var saved = await SaveAsync(service, 0, new DeviceAgentPolicyDocument { Battery = new DeviceAgentBatteryPolicy { SampleIntervalMinutes = 15 } });
        Assert.True(saved.Success, saved.Message);
        Assert.Equal(15, saved.Data!.Document.Battery.SampleIntervalMinutes);
        var wire = (await service.GetDevicePolicyAsync(device)).Data!;
        Assert.Contains("\"battery\":{\"sampleIntervalMinutes\":15}", WireJson(wire), StringComparison.Ordinal);

        var zero = await SaveAsync(service, 1, new DeviceAgentPolicyDocument { Battery = new DeviceAgentBatteryPolicy { SampleIntervalMinutes = 0 } });
        Assert.True(zero.Success, zero.Message);
        Assert.Equal(0, (await service.GetDevicePolicyAsync(device)).Data!.Battery.SampleIntervalMinutes);

        // 整段写成 null（旧网页）按默认 5 分钟保存。
        var nulled = await SaveAsync(service, 2, new DeviceAgentPolicyDocument { Battery = null! });
        Assert.True(nulled.Success, nulled.Message);
        Assert.Equal(DeviceAgentBatteryPolicy.DefaultSampleIntervalMinutes, nulled.Data!.Document.Battery.SampleIntervalMinutes);

        // 上线前保存的策略行里没有 battery 一节：下发时按默认 5 分钟。
        var stored = JsonNode.Parse(await _db.Ado.GetStringAsync("SELECT DocumentJson FROM DeviceAgentPolicy"))!.AsObject();
        stored.Remove("battery");
        stored.Remove("Battery");
        await _db.Ado.ExecuteCommandAsync("UPDATE DeviceAgentPolicy SET DocumentJson = @json", new { json = stored.ToJsonString() });
        Assert.Equal(DeviceAgentBatteryPolicy.DefaultSampleIntervalMinutes, (await service.GetDevicePolicyAsync(device)).Data!.Battery.SampleIntervalMinutes);
    }

    // ------------------------------------------------------------ 工具

    private DateTime Now => _time.GetUtcNow().UtcDateTime;

    private DeviceAgentService CreateService() =>
        new(_db, new NoRustdesk(), new NoAgentArtifact(), _log, _time, null);

    private static async Task<ApiResponse<DeviceAgentPolicyDto>> SaveAsync(DeviceAgentService service, long expectedVersion, DeviceAgentPolicyDocument document) =>
        await service.SavePolicyAsync(new DeviceAgentSavePolicyRequest { ExpectedPolicyVersion = expectedVersion, Document = document }, "admin");

    private static async Task<DeviceAgentDevice> AuthenticatedDeviceAsync(DeviceAgentService service, string storeCode = StoreCode)
    {
        var token = await service.CreateEnrollmentTokenAsync(new DeviceAgentCreateEnrollmentTokenRequest { StoreCode = storeCode }, "admin");
        Assert.True(token.Success, token.Message);
        var enrolled = await service.EnrollAsync(new DeviceAgentEnrollRequest
        {
            Token = token.Data!.Token,
            Device = Json("""{"manufacturer":"LENOVO","model":"TB375FC","serialNumber":"HA1ABCDE","sdkInt":36}"""),
        });
        Assert.True(enrolled.Success, enrolled.Message);
        var device = await service.AuthenticateAsync(enrolled.Data!.DeviceId, enrolled.Data.DeviceKey);
        Assert.NotNull(device);
        return device!;
    }

    private async Task<long> InsertAlertAsync(
        DeviceAgentDevice device,
        string type,
        DateTime openedAt,
        DateTime? lastSeenAt = null,
        DateTime? closedAt = null)
    {
        return await _db.Insertable(new DeviceAgentBatteryAlert
        {
            DeviceRowId = device.Id,
            DeviceId = device.DeviceId,
            StoreCode = device.StoreCode,
            AlertType = type,
            Severity = DeviceAgentBatteryRules.SeverityWatch,
            OpenedAtUtc = openedAt,
            LastSeenAtUtc = lastSeenAt ?? closedAt ?? openedAt,
            ClosedAtUtc = closedAt,
            Detail = "seed",
            CreatedAt = openedAt,
            CreatedBy = "seed",
        }).ExecuteReturnBigIdentityAsync();
    }

    private sealed record SampleRow(long Seq, DateTime At, int? Level, int? Status, int? Plugged, int? Temp, int? Health, int? ChargingState, int? Thermal);

    private static SampleRow Row(
        long seq,
        DateTime at,
        int? level = 80,
        int? status = 2,
        int? plugged = 1,
        int? temp = 300,
        int? health = 2,
        int? chargingState = 1,
        int? thermal = 0) =>
        new(seq, at, level, status, plugged, temp, health, chargingState, thermal);

    /// <summary>按契约拼一次带 battery 一节的心跳；sentAtMs 取「现在」，不触发时钟校正。</summary>
    private static JsonElement BatteryHeartbeat(DateTime sentAt, IEnumerable<SampleRow> rows, int? cycleCount = null)
    {
        var rowJson = rows.Select(row => JsonSerializer.Serialize(new object?[]
        {
            row.Seq, Ms(row.At), row.Level, row.Status, row.Plugged, row.Temp, 4000, row.Health, row.ChargingState, row.Thermal,
        }));
        return Json($$"""
            {"agentVersionCode":5,"sentAtMs":{{Ms(sentAt)}},"battery":{"schema":1,
             "current":{"level":80,"cycleCount":{{(cycleCount?.ToString() ?? "null")}}},
             "unavailable":{},
             "samples":{"fields":{{JsonSerializer.Serialize(SampleFields)}},"rows":[{{string.Join(",", rowJson)}}],"dropped":0} } }
            """);
    }

    private static List<DeviceAgentBatterySample> Series(int count, Func<int, DeviceAgentBatterySample> make) =>
        Enumerable.Range(0, count).Select(make).ToList();

    /// <summary>纯规则用的样本：minute 是相对 <see cref="T0"/> 的分钟数；默认插着电在充、80%、30 ℃、健康良好。</summary>
    private static DeviceAgentBatterySample S(
        int minute,
        byte? level = 80,
        byte? status = 2,
        byte? plugged = 1,
        short? temp = 300,
        byte? health = 2,
        byte? chargingState = 1,
        byte? thermal = 0) =>
        At(T0.AddMinutes(minute), level, status, plugged, temp, health, chargingState, thermal);

    private static DeviceAgentBatterySample At(
        DateTime at,
        byte? level = 80,
        byte? status = 2,
        byte? plugged = 1,
        short? temp = 300,
        byte? health = 2,
        byte? chargingState = 1,
        byte? thermal = 0) =>
        new()
        {
            DeviceRowId = RowId,
            Seq = (long)(at - T0.AddDays(-30)).TotalMinutes,
            SampledAtUtc = at,
            ReceivedAtUtc = at,
            Level = level,
            Status = status,
            Plugged = plugged,
            TemperatureDeciC = temp,
            Health = health,
            ChargingState = chargingState,
            ThermalStatus = thermal,
            VoltageMv = 4000,
        };

    private static DeviceAgentBatterySample Clone(DeviceAgentBatterySample source, byte? chargingState) =>
        At(source.SampledAtUtc, source.Level, source.Status, source.Plugged, source.TemperatureDeciC, source.Health, chargingState, source.ThermalStatus);

    private static void AssertRaised(DeviceAgentBatteryVerdict verdict, byte severity, string detailContains)
    {
        Assert.Equal(DeviceAgentBatteryVerdictKind.Raise, verdict.Kind);
        Assert.Equal(severity, verdict.Severity);
        Assert.Contains(detailContains, verdict.Detail, StringComparison.Ordinal);
    }

    private static long Ms(DateTime utc) => new DateTimeOffset(DateTime.SpecifyKind(utc, DateTimeKind.Utc)).ToUnixTimeMilliseconds();

    private static JsonElement Json(string json)
    {
        using var document = JsonDocument.Parse(json);
        return document.RootElement.Clone();
    }

    /// <summary>按主后台的全局序列化选项（camelCase、跳过 null）写出 JSON：线上发给管家的就是这个形状。</summary>
    private static string WireJson<T>(T value) =>
        JsonSerializer.Serialize(
            value,
            new JsonSerializerOptions(JsonSerializerDefaults.Web)
            {
                DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull,
            });

    private sealed class MutableTimeProvider(DateTimeOffset now) : TimeProvider
    {
        private DateTimeOffset _now = now;

        public override DateTimeOffset GetUtcNow() => _now;

        public void Advance(TimeSpan delta) => _now += delta;
    }

    private sealed class ErrorCollectingLogger : ILogger<DeviceAgentService>
    {
        public List<string> Errors { get; } = new();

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

using System.Text.Json.Nodes;
using BlazorApp.Api.Features.Notifications;
using BlazorApp.Api.Models;
using BlazorApp.Api.Services.DeviceAgent;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.Models;
using Xunit;

namespace BlazorApp.Api.Tests;

/// <summary>
/// 设备管家电池监控第 2 期：阈值从策略页来、估算健康度、同店同日发热、告警级即时推送、悉尼 8 点汇总、策略校验。
/// 与第 1 期共用 SQLite 夹具与工具（partial）。
/// </summary>
public sealed partial class DeviceAgentBatteryTests
{
    // ------------------------------------------------------------ 规则：阈值按传入值判

    [Fact]
    public void 规则_过热_充不进电_快没电_循环次数_插电掉电都按传入阈值判_不传按默认值()
    {
        // 过热：52、53 ℃ 默认（50）报，过热温度调到 55 不报；56、57 ℃ 报，证据写调过的温度。
        var warm = new[] { S(0, temp: 520), S(5, temp: 530) };
        AssertRaised(DeviceAgentBatteryRules.EvaluateOverheat(warm), DeviceAgentBatteryRules.SeverityAlert, "≥ 50 ℃");
        var hotter = new DeviceAgentBatteryThresholds { OverheatC = 55 };
        Assert.Equal(DeviceAgentBatteryVerdictKind.Keep, DeviceAgentBatteryRules.EvaluateOverheat(warm, hotter).Kind);
        AssertRaised(
            DeviceAgentBatteryRules.EvaluateOverheat([S(0, temp: 560), S(5, temp: 570)], hotter),
            DeviceAgentBatteryRules.SeverityAlert,
            "≥ 55 ℃");

        // 充不进电：插着电在放电、60%，持续 45 分钟。默认 30 分钟关注；关注调到 60 分钟不报；20 / 40 分钟则直接告警。
        var notCharging = Series(10, i => S(i * 5, level: 60, status: 3));
        AssertRaised(DeviceAgentBatteryRules.EvaluateNotCharging(notCharging), DeviceAgentBatteryRules.SeverityWatch, "没在充电");
        Assert.Equal(
            DeviceAgentBatteryVerdictKind.Keep,
            DeviceAgentBatteryRules.EvaluateNotCharging(notCharging, new DeviceAgentBatteryThresholds { NotChargingWatchMinutes = 60 }).Kind);
        AssertRaised(
            DeviceAgentBatteryRules.EvaluateNotCharging(
                notCharging,
                new DeviceAgentBatteryThresholds { NotChargingWatchMinutes = 20, NotChargingAlertMinutes = 40 }),
            DeviceAgentBatteryRules.SeverityAlert,
            "没在充电");
        // 电量上限调到 50：60% 不再判（直接结案）。
        Assert.Equal(
            DeviceAgentBatteryVerdictKind.Resolve,
            DeviceAgentBatteryRules.EvaluateNotCharging(notCharging, new DeviceAgentBatteryThresholds { NotChargingLevelCeiling = 50 }).Kind);

        // 快没电：没插电 25%。默认（20 / 10）不算；关注线调到 30 算关注，告警线调到 25 算告警。
        var unplugged = new[] { S(0, level: 25, status: 3, plugged: 0) };
        Assert.Equal(DeviceAgentBatteryVerdictKind.Resolve, DeviceAgentBatteryRules.EvaluateLowBattery(unplugged).Kind);
        AssertRaised(
            DeviceAgentBatteryRules.EvaluateLowBattery(unplugged, new DeviceAgentBatteryThresholds { LowBatteryWatchLevel = 30 }),
            DeviceAgentBatteryRules.SeverityWatch,
            "25%");
        AssertRaised(
            DeviceAgentBatteryRules.EvaluateLowBattery(
                unplugged,
                new DeviceAgentBatteryThresholds { LowBatteryWatchLevel = 30, LowBatteryAlertLevel = 25 }),
            DeviceAgentBatteryRules.SeverityAlert,
            "25%");

        // 循环次数 900：默认关注；关注 / 告警线调到 1000 / 1200 则结案。
        AssertRaised(DeviceAgentBatteryRules.EvaluateCycleCount(900), DeviceAgentBatteryRules.SeverityWatch, "≥ 800");
        Assert.Equal(
            DeviceAgentBatteryVerdictKind.Resolve,
            DeviceAgentBatteryRules.EvaluateCycleCount(900, new DeviceAgentBatteryThresholds { CycleCountWatch = 1000, CycleCountAlert = 1200 }).Kind);
        AssertRaised(
            DeviceAgentBatteryRules.EvaluateCycleCount(900, new DeviceAgentBatteryThresholds { CycleCountWatch = 500, CycleCountAlert = 900 }),
            DeviceAgentBatteryRules.SeverityAlert,
            "≥ 900");

        // 插电掉电：一直插着电，第 15 分钟起 60 分钟从 80% 掉到 74%。默认 60 分钟掉 5 个点就关注；
        // 60 分钟 / 4 小时两条关注线都调到 7 个点则不报。
        var drain = Series(16, i => S(i * 5, level: (byte)(i * 5 <= 15 ? 80 : 80 - (i * 5 - 15) / 10)));
        AssertRaised(DeviceAgentBatteryRules.EvaluatePluggedDrain(drain, null), DeviceAgentBatteryRules.SeverityWatch, "从 80% 掉到 74%");
        Assert.Equal(
            DeviceAgentBatteryVerdictKind.Keep,
            DeviceAgentBatteryRules.EvaluatePluggedDrain(
                drain,
                null,
                new DeviceAgentBatteryThresholds { DrainWatch60MinPercent = 7, DrainWatch4HourPercent = 7 }).Kind);
    }

    // ------------------------------------------------------------ 规则：同店同日发热

    [Fact]
    public void 规则_同店有数据的平板都是发热日才算门店环境_单台门店与有一台不热都不算_长期发热证据带上这句()
    {
        var d1 = new DateTime(2026, 12, 2);
        var d2 = new DateTime(2026, 12, 3);
        var d3 = new DateTime(2026, 12, 4);
        var dev1 = Guid.NewGuid();
        var dev2 = Guid.NewGuid();
        var dev3 = Guid.NewGuid();
        var dev4 = Guid.NewGuid();
        var rows = new List<(string, DeviceAgentBatteryDaily)>
        {
            // 门店 1042：d1 两台都热；d2 一台不热；d3 dev2 当天没数据（不计），另两台都热。
            ("1042", Day(dev1, d1, 75)), ("1042", Day(dev2, d1, 80)),
            ("1042", Day(dev1, d2, 75)), ("1042", Day(dev2, d2, 10)),
            ("1042", Day(dev1, d3, 75)), ("1042", Day(dev2, d3, 0, samples: 0)), ("1042", Day(dev3, d3, 90)),
            // 门店 1012 只有一台：再热也说明不了是环境。
            ("1012", Day(dev4, d1, 200)),
        };

        var storeWide = DeviceAgentBatteryRules.StoreWideHotDates(rows);

        Assert.Equal(new[] { d1, d3 }, storeWide["1042"].Order());
        Assert.False(storeWide.ContainsKey("1012"));
        // 发热日累计时长调到 78 分钟：d1 的 dev1（75 分钟）不热了，d1 不再算；d3 只剩 dev3 热，dev1 不热，也不算。
        Assert.Empty(DeviceAgentBatteryRules.StoreWideHotDates(rows, new DeviceAgentBatteryThresholds { HotDayMinutes = 78 }));

        var dev1Days = rows.Where(row => row.Item2.DeviceRowId == dev1).Select(row => row.Item2).ToList();
        AssertRaised(
            DeviceAgentBatteryRules.EvaluateChronicHeat(dev1Days, storeWideHotDates: storeWide["1042"]),
            DeviceAgentBatteryRules.SeverityWatch,
            "其中 2 天同店所有平板都发热，可能是门店环境（空调 / 日晒）");
        var plain = DeviceAgentBatteryRules.EvaluateChronicHeat(dev1Days);
        AssertRaised(plain, DeviceAgentBatteryRules.SeverityWatch, "累计超过 1 小时");
        Assert.DoesNotContain("门店环境", plain.Detail, StringComparison.Ordinal);
        // 天数按策略：关注 2 天、告警 3 天 → 3 个发热日直接告警；发热日时长 90 分钟写进证据。
        AssertRaised(
            DeviceAgentBatteryRules.EvaluateChronicHeat(
                [Day(dev1, d1, 95), Day(dev1, d2, 95), Day(dev1, d3, 95)],
                new DeviceAgentBatteryThresholds { ChronicHeatWatchDays = 2, ChronicHeatAlertDays = 3, HotDayMinutes = 90 }),
            DeviceAgentBatteryRules.SeverityAlert,
            "累计超过 90 分钟");
    }

    // ------------------------------------------------------------ 估算健康度

    [Fact]
    public void 估算健康度_电量至少90且插着电才估_心跳超过26小时不用_离谱值丢掉_机型对照表与健康度()
    {
        var now = new DateTime(2026, 12, 5, 2, 0, 0, DateTimeKind.Utc);
        static string Current(string body) => "{\"battery\":{\"schema\":1,\"current\":{" + body + "}}}";

        // 9,690,000 µAh ÷ 95% = 10,200 mAh。
        Assert.Equal(10200, DeviceAgentBatteryRules.EstimateCapacityMah(Current("\"level\":95,\"plugged\":2,\"chargeCounterUah\":9690000"), now.AddHours(-3), now));
        Assert.Equal(10000, DeviceAgentBatteryRules.EstimateCapacityMah(Current("\"level\":100,\"plugged\":1,\"chargeCounterUah\":10000000"), now, now));
        foreach (var bad in new[]
        {
            "\"level\":89,\"plugged\":1,\"chargeCounterUah\":9000000",   // 电量不够高
            "\"level\":95,\"plugged\":0,\"chargeCounterUah\":9690000",   // 没插电
            "\"level\":95,\"plugged\":null,\"chargeCounterUah\":9690000",
            "\"level\":95,\"plugged\":1,\"chargeCounterUah\":0",         // 读不到
            "\"level\":95,\"plugged\":1,\"chargeCounterUah\":null",
            "\"level\":95,\"plugged\":1,\"chargeCounterUah\":950",       // 单位错（离谱的小）
            "\"level\":95,\"plugged\":1,\"chargeCounterUah\":95000000",  // 离谱的大
            "\"level\":101,\"plugged\":1,\"chargeCounterUah\":9690000",
        })
        {
            Assert.Null(DeviceAgentBatteryRules.EstimateCapacityMah(Current(bad), now, now));
        }

        Assert.Null(DeviceAgentBatteryRules.EstimateCapacityMah(Current("\"level\":95,\"plugged\":1,\"chargeCounterUah\":9690000"), now.AddHours(-27), now));
        Assert.Null(DeviceAgentBatteryRules.EstimateCapacityMah(Current("\"level\":95,\"plugged\":1,\"chargeCounterUah\":9690000"), null, now));
        Assert.Null(DeviceAgentBatteryRules.EstimateCapacityMah("""{"battery":{"schema":1}}""", now, now));
        Assert.Null(DeviceAgentBatteryRules.EstimateCapacityMah("not json", now, now));
        Assert.Null(DeviceAgentBatteryRules.EstimateCapacityMah(null, now, now));

        Assert.Equal(10200, DeviceAgentBatteryRules.NominalCapacityMah("TB373FU"));
        Assert.Equal(10200, DeviceAgentBatteryRules.NominalCapacityMah(" tb373fu "));
        Assert.Equal(10090, DeviceAgentBatteryRules.NominalCapacityMah("SM-X820"));
        Assert.Null(DeviceAgentBatteryRules.NominalCapacityMah("TB375FC"));
        Assert.Null(DeviceAgentBatteryRules.NominalCapacityMah(null));
        Assert.Equal(95, DeviceAgentBatteryRules.HealthPercent(9690, 10200));
        Assert.Equal(101, DeviceAgentBatteryRules.HealthPercent(10200, 10090));
        Assert.Null(DeviceAgentBatteryRules.HealthPercent(9690, null));
    }

    // ------------------------------------------------------------ 策略校验

    [Fact]
    public void 策略校验_逐项范围_告警不低于关注_缺节按默认值_读库补默认值()
    {
        var (defaults, none) = DeviceAgentBatteryPolicyRules.Normalize(null);
        Assert.Null(none);
        // 提醒默认开（用户 12-06 定）。
        Assert.True(defaults!.Notify.Enabled);
        Assert.Equal(DeviceAgentBatteryPolicy.DefaultSampleIntervalMinutes, defaults.SampleIntervalMinutes);
        AssertDefaultThresholds(defaults.Thresholds);

        var (partial, _) = DeviceAgentBatteryPolicyRules.Normalize(new DeviceAgentBatteryPolicy { Notify = null!, Thresholds = null! });
        Assert.True(partial!.Notify.Enabled);
        AssertDefaultThresholds(partial.Thresholds);

        var cases = new (Action<DeviceAgentBatteryThresholds> Change, string Message)[]
        {
            (t => t.OverheatC = 44, "过热温度要在 45 到 70 ℃之间"),
            (t => t.OverheatC = 71, "过热温度"),
            (t => t.HotDayMinutes = 9, "发热日累计时长"),
            (t => t.HotDayMinutes = 721, "发热日累计时长"),
            (t => t.ChronicHeatWatchDays = 0, "长期发热「关注」天数"),
            (t => t.ChronicHeatAlertDays = 2, "长期发热「告警」天数（不能少于关注天数）"),
            (t => t.ChronicHeatAlertDays = 8, "长期发热「告警」天数"),
            (t => t.DrainWatch60MinPercent = 0, "插电掉电 60 分钟"),
            (t => t.DrainWatch4HourPercent = 51, "插电掉电 4 小时"),
            (t => t.DrainAlert2HourPercent = 0, "插电掉电 2 小时"),
            (t => t.DrainCriticalLevel = 100, "直接升告警的电量线要在 0% 到 99% 之间"),
            (t => t.NotChargingWatchMinutes = 211, "充不进电「关注」时长"),
            (t => t.NotChargingAlertMinutes = 20, "充不进电「告警」时长（不能短于关注时长）"),
            (t => t.NotChargingLevelCeiling = 0, "充不进电的电量上限"),
            (t => t.LowBatteryWatchLevel = 100, "快没电「关注」电量"),
            (t => t.LowBatteryAlertLevel = 21, "快没电「告警」电量（不能高于关注电量）"),
            (t => t.CycleCountWatch = 0, "循环次数「关注」线"),
            (t => t.CycleCountAlert = 799, "循环次数「告警」线（不能低于关注线）"),
            (t => t.CycleCountAlert = 100_001, "循环次数「告警」线"),
        };
        foreach (var (change, message) in cases)
        {
            var thresholds = new DeviceAgentBatteryThresholds();
            change(thresholds);
            var (policy, error) = DeviceAgentBatteryPolicyRules.Normalize(new DeviceAgentBatteryPolicy { Thresholds = thresholds });
            Assert.Null(policy);
            Assert.Contains(message, error, StringComparison.Ordinal);
        }

        // 两端都能取到：告警等于关注、快没电告警线 0、电量线 0（不按电量升级）、上限 100。
        var edge = new DeviceAgentBatteryThresholds
        {
            OverheatC = 70,
            ChronicHeatWatchDays = 7,
            ChronicHeatAlertDays = 7,
            DrainCriticalLevel = 0,
            NotChargingWatchMinutes = 210,
            NotChargingAlertMinutes = 210,
            NotChargingLevelCeiling = 100,
            LowBatteryAlertLevel = 0,
            CycleCountWatch = 1000,
            CycleCountAlert = 1000,
        };
        var (accepted, edgeError) = DeviceAgentBatteryPolicyRules.Normalize(
            new DeviceAgentBatteryPolicy { Notify = new DeviceAgentBatteryNotifyPolicy { Enabled = false }, Thresholds = edge });
        Assert.Null(edgeError);
        // 明确写 false 才关。
        Assert.False(accepted!.Notify.Enabled);
        Assert.Equal(70, accepted.Thresholds.OverheatC);
        Assert.Equal(0, accepted.Thresholds.LowBatteryAlertLevel);
        // 规整后是新实例，不与提交的对象共用（之后改提交的对象不影响已保存的）。
        Assert.NotSame(edge, accepted.Thresholds);

        var filled = DeviceAgentBatteryPolicyRules.OrDefault(new DeviceAgentBatteryPolicy { SampleIntervalMinutes = 15, Notify = null!, Thresholds = null! });
        Assert.Equal(15, filled.SampleIntervalMinutes);
        Assert.True(filled.Notify.Enabled);
        AssertDefaultThresholds(filled.Thresholds);
        AssertDefaultThresholds(DeviceAgentBatteryPolicyRules.OrDefault(null).Thresholds);
    }

    [Fact]
    public async Task 策略_提醒开关与阈值随策略保存_越界拒收_下发给管家的仍只有采样间隔_旧正文读出来补默认值()
    {
        var service = CreateService();
        var device = await AuthenticatedDeviceAsync(service);

        var rejected = await SaveAsync(service, 0, new DeviceAgentPolicyDocument
        {
            Battery = new DeviceAgentBatteryPolicy { Thresholds = new DeviceAgentBatteryThresholds { OverheatC = 80 } },
        });
        Assert.Equal(DeviceAgentErrorCodes.PolicyInvalid, rejected.ErrorCode);
        Assert.Contains("过热温度", rejected.Message, StringComparison.Ordinal);

        var saved = await SaveAsync(service, 0, new DeviceAgentPolicyDocument
        {
            Battery = new DeviceAgentBatteryPolicy
            {
                SampleIntervalMinutes = 10,
                Notify = new DeviceAgentBatteryNotifyPolicy { Enabled = false },
                Thresholds = new DeviceAgentBatteryThresholds { OverheatC = 55, HotDayMinutes = 90 },
            },
        });
        Assert.True(saved.Success, saved.Message);
        var policy = (await service.GetPolicyAsync()).Data!.Document.Battery;
        Assert.False(policy.Notify.Enabled);
        Assert.Equal(55, policy.Thresholds.OverheatC);
        Assert.Equal(90, policy.Thresholds.HotDayMinutes);
        Assert.Equal(10, policy.Thresholds.LowBatteryAlertLevel);

        // 管家收到的电池一节与第 1 期逐字相同：不出新版管家安装包。
        var wire = WireJson((await service.GetDevicePolicyAsync(device)).Data!);
        Assert.Contains("\"battery\":{\"sampleIntervalMinutes\":10}", wire, StringComparison.Ordinal);
        var wireBattery = JsonNode.Parse(wire)!["battery"]!.AsObject();
        Assert.Equal(new[] { "sampleIntervalMinutes" }, wireBattery.Select(pair => pair.Key));

        // 第 1 期保存的正文：battery 一节只有采样间隔，或者阈值写成 null。读出来补成默认值（提醒开）。
        var stored = JsonNode.Parse(await _db.Ado.GetStringAsync("SELECT DocumentJson FROM DeviceAgentPolicy"))!.AsObject();
        var batteryKey = stored.ContainsKey("battery") ? "battery" : "Battery";
        stored[batteryKey] = JsonNode.Parse("""{"sampleIntervalMinutes":5,"thresholds":null}""");
        await _db.Ado.ExecuteCommandAsync("UPDATE DeviceAgentPolicy SET DocumentJson = @json", new { json = stored.ToJsonString() });
        var legacy = (await service.GetPolicyAsync()).Data!.Document.Battery;
        Assert.True(legacy.Notify.Enabled);
        AssertDefaultThresholds(legacy.Thresholds);
        Assert.Contains("\"battery\":{\"sampleIntervalMinutes\":5}", WireJson((await service.GetDevicePolicyAsync(device)).Data!), StringComparison.Ordinal);
    }

    [Fact]
    public async Task 心跳_实时规则按策略里的阈值判()
    {
        var service = CreateService();
        var device = await AuthenticatedDeviceAsync(service);
        await SaveBatteryPolicyAsync(service, 0, notify: false, new DeviceAgentBatteryThresholds { OverheatC = 60 });

        // 55、56 ℃：默认会报过热，过热温度调到 60 不报。
        await service.RecordHeartbeatAsync(device, BatteryHeartbeat(Now, [Row(1, Now.AddMinutes(-5), temp: 550), Row(2, Now, temp: 560)]));
        Assert.Equal(0, await _db.Queryable<DeviceAgentBatteryAlert>().CountAsync());

        _time.Advance(TimeSpan.FromMinutes(5));
        await service.RecordHeartbeatAsync(device, BatteryHeartbeat(Now, [Row(3, Now.AddMinutes(-1), temp: 610), Row(4, Now, temp: 620)]));
        var alert = await _db.Queryable<DeviceAgentBatteryAlert>().SingleAsync();
        Assert.Equal(DeviceAgentBatteryAlertTypes.Overheat, alert.AlertType);
        Assert.Contains("≥ 60 ℃", alert.Detail, StringComparison.Ordinal);
    }

    // ------------------------------------------------------------ 即时推送

    [Fact]
    public async Task 即时推送_告警级新开才推_持续中不重复_同台同类24小时最多一次_快没电不推_没人收不记推送时间()
    {
        var publisher = new RecordingPublisher();
        var service = CreateService(publisher);
        var device = await AuthenticatedDeviceAsync(service);
        await _db.Updateable<DeviceAgentDevice>()
            .SetColumns(item => new DeviceAgentDevice { Model = "TB373FU" })
            .Where(item => item.Id == device.Id)
            .ExecuteCommandAsync();
        device.Model = "TB373FU";
        await SaveBatteryPolicyAsync(service, 0, notify: true);
        var openedAt = Now;

        await service.RecordHeartbeatAsync(device, BatteryHeartbeat(Now, [Row(1, Now.AddMinutes(-5), temp: 510), Row(2, Now, temp: 520)]));

        var request = Assert.Single(publisher.Requests);
        Assert.Equal(AppNotificationTypes.DeviceAgentBatteryAlert, request.Type);
        Assert.Equal(Permissions.DeviceRegistration.DeviceAgent.BatteryAlert, request.Audience.PermissionHolders);
        Assert.Null(request.Audience.StoreCode);
        Assert.Empty(request.Audience.UserGuids);
        Assert.Equal("Tablet battery alert · Store 1042", request.Title);
        Assert.Equal("Tablet TB373FU at store 1042: Overheating. Open Device agent for details.", request.Body);
        Assert.Equal(device.DeviceId, request.Data!["deviceId"]);
        Assert.Equal(StoreCode, request.Data["storeCode"]);
        Assert.Equal(DeviceAgentBatteryAlertTypes.Overheat, request.Data["alertType"]);
        Assert.Equal($"battery:{device.DeviceId}:OVERHEAT:{openedAt:yyyyMMddHHmmss}", request.DedupeKey);
        Assert.Equal(StoreCode, request.StoreCode);
        // 证据是中文且可能带时间电量：不进通知正文。
        Assert.DoesNotContain("℃", request.Body, StringComparison.Ordinal);
        Assert.Equal(openedAt, (await _db.Queryable<DeviceAgentBatteryAlert>().SingleAsync()).NotifiedAtUtc);

        // 持续过热：同一条告警只更新，不再推。
        _time.Advance(TimeSpan.FromMinutes(5));
        await service.RecordHeartbeatAsync(device, BatteryHeartbeat(Now, [Row(3, Now, temp: 530)]));
        Assert.Single(publisher.Requests);

        // 冷却结案后 2 小时内又过热：新开一条告警，但同台同类 24 小时内推过，不推。
        _time.Advance(TimeSpan.FromMinutes(65));
        await service.RecordHeartbeatAsync(device, BatteryHeartbeat(Now, Enumerable.Range(0, 13).Select(i => Row(10 + i, Now.AddMinutes(-60 + i * 5), temp: 400))));
        _time.Advance(TimeSpan.FromMinutes(30));
        await service.RecordHeartbeatAsync(device, BatteryHeartbeat(Now, [Row(30, Now.AddMinutes(-5), temp: 510), Row(31, Now, temp: 520)]));
        Assert.Equal(2, await _db.Queryable<DeviceAgentBatteryAlert>().CountAsync());
        Assert.Single(publisher.Requests);

        // 快没电（没插电 5%，告警级）只在网页 / App 标出，不推送。
        _time.Advance(TimeSpan.FromMinutes(5));
        await service.RecordHeartbeatAsync(device, BatteryHeartbeat(Now, [Row(40, Now, level: 5, status: 3, plugged: 0, temp: 300)]));
        Assert.True(await _db.Queryable<DeviceAgentBatteryAlert>().AnyAsync(item => item.AlertType == DeviceAgentBatteryAlertTypes.LowBattery && item.Severity == DeviceAgentBatteryRules.SeverityAlert));
        Assert.Single(publisher.Requests);

        // 第一次推送 24 小时后再过热：又能推。先让上一条过热结案。
        _time.Advance(TimeSpan.FromHours(24));
        await service.RecordHeartbeatAsync(device, BatteryHeartbeat(Now, Enumerable.Range(0, 13).Select(i => Row(50 + i, Now.AddMinutes(-60 + i * 5), temp: 400))));
        _time.Advance(TimeSpan.FromMinutes(5));
        await service.RecordHeartbeatAsync(device, BatteryHeartbeat(Now, [Row(70, Now.AddMinutes(-5), temp: 510), Row(71, Now, temp: 520)]));
        Assert.Equal(2, publisher.Requests.Count);

        // 没有任何人持有接收权限：通知平台不发，告警的推送时间不记。
        publisher.HasRecipients = false;
        var other = await AuthenticatedDeviceAsync(service, "1012");
        await service.RecordHeartbeatAsync(other, BatteryHeartbeat(Now, [Row(1, Now.AddMinutes(-5), temp: 510), Row(2, Now, temp: 520)]));
        Assert.Equal(3, publisher.Requests.Count);
        Assert.Null((await _db.Queryable<DeviceAgentBatteryAlert>().SingleAsync(item => item.DeviceRowId == other.Id)).NotifiedAtUtc);
    }

    [Fact]
    public async Task 即时推送_关注级不推_从关注升到告警时推一次_提醒开关关着一律不推()
    {
        var publisher = new RecordingPublisher();
        var service = CreateService(publisher);
        var device = await AuthenticatedDeviceAsync(service);
        await SaveBatteryPolicyAsync(service, 0, notify: true);

        // 插着电却在放电、60%，连续 35 分钟：充不进电「关注」，不推。
        var start = Now.AddMinutes(-35);
        await service.RecordHeartbeatAsync(device, BatteryHeartbeat(Now, Enumerable.Range(0, 8).Select(i => Row(1 + i, start.AddMinutes(i * 5), level: 60, status: 3))));
        Assert.Equal(DeviceAgentBatteryRules.SeverityWatch, (await _db.Queryable<DeviceAgentBatteryAlert>().SingleAsync()).Severity);
        Assert.Empty(publisher.Requests);

        // 再持续 90 分钟（共 125 分钟 ≥ 2 小时）：升到告警，推一次；继续持续不再推。
        _time.Advance(TimeSpan.FromMinutes(90));
        await service.RecordHeartbeatAsync(device, BatteryHeartbeat(Now, Enumerable.Range(0, 18).Select(i => Row(9 + i, start.AddMinutes(40 + i * 5), level: 60, status: 3))));
        var escalated = await _db.Queryable<DeviceAgentBatteryAlert>().SingleAsync();
        Assert.Equal(DeviceAgentBatteryRules.SeverityAlert, escalated.Severity);
        var request = Assert.Single(publisher.Requests);
        Assert.Contains("Not charging while plugged in", request.Body, StringComparison.Ordinal);
        Assert.Equal($"battery:{device.DeviceId}:NOT_CHARGING:{escalated.OpenedAtUtc:yyyyMMddHHmmss}", request.DedupeKey);
        _time.Advance(TimeSpan.FromMinutes(5));
        await service.RecordHeartbeatAsync(device, BatteryHeartbeat(Now, [Row(30, Now, level: 60, status: 3)]));
        Assert.Single(publisher.Requests);

        // 提醒开关关着：另一台过热也不推（告警照常开）。
        await SaveBatteryPolicyAsync(service, 1, notify: false);
        var other = await AuthenticatedDeviceAsync(service, "1012");
        await service.RecordHeartbeatAsync(other, BatteryHeartbeat(Now, [Row(1, Now.AddMinutes(-5), temp: 510), Row(2, Now, temp: 520)]));
        Assert.True(await _db.Queryable<DeviceAgentBatteryAlert>().AnyAsync(item => item.DeviceRowId == other.Id));
        Assert.Single(publisher.Requests);
    }

    // ------------------------------------------------------------ 8 点汇总

    [Fact]
    public async Task 汇总_没存过策略按开_开关关着不发_没有告警不发_快没电与已吊销平板不算_过去24小时开过的都算_幂等键按悉尼日期()
    {
        var publisher = new RecordingPublisher();
        var service = CreateService(publisher);
        var device = await AuthenticatedDeviceAsync(service);
        var second = await AuthenticatedDeviceAsync(service);
        var lowOnly = await AuthenticatedDeviceAsync(service, "1012");
        var revoked = await AuthenticatedDeviceAsync(service, "1012");

        // 从没保存过策略：提醒默认开，走到「没有告警」而不是「开关关着」。
        Assert.Equal("no-alerts", (await service.SendBatteryDailySummaryAsync(CancellationToken.None)).Reason);

        await SaveBatteryPolicyAsync(service, 0, notify: false);
        var disabled = await service.SendBatteryDailySummaryAsync(CancellationToken.None);
        Assert.False(disabled.Sent);
        Assert.Equal("notify-disabled", disabled.Reason);

        await SaveBatteryPolicyAsync(service, 1, notify: true);
        Assert.Equal("no-alerts", (await service.SendBatteryDailySummaryAsync(CancellationToken.None)).Reason);

        // 只有快没电、24 小时前就结案的、已吊销平板的：都不算。
        await SeedAlertAsync(lowOnly, DeviceAgentBatteryAlertTypes.LowBattery, Now.AddHours(-3), severity: DeviceAgentBatteryRules.SeverityAlert);
        await SeedAlertAsync(device, DeviceAgentBatteryAlertTypes.PluggedDrain, Now.AddHours(-40), closedAt: Now.AddHours(-25));
        await SeedAlertAsync(revoked, DeviceAgentBatteryAlertTypes.NotCharging, Now.AddHours(-2));
        Assert.True((await service.RevokeDeviceAsync(revoked.DeviceId, "admin")).Success);
        Assert.Equal("no-alerts", (await service.SendBatteryDailySummaryAsync(CancellationToken.None)).Reason);
        Assert.Empty(publisher.Requests);

        // 过去 24 小时里开着过的：2 小时前结案的过热（告警级）、还开着的长期发热（两台）、还开着的循环次数。
        await SeedAlertAsync(device, DeviceAgentBatteryAlertTypes.Overheat, Now.AddHours(-5), closedAt: Now.AddHours(-2), severity: DeviceAgentBatteryRules.SeverityAlert);
        await SeedAlertAsync(device, DeviceAgentBatteryAlertTypes.ChronicHeat, Now.AddDays(-3));
        await SeedAlertAsync(second, DeviceAgentBatteryAlertTypes.ChronicHeat, Now.AddDays(-2));
        await SeedAlertAsync(second, DeviceAgentBatteryAlertTypes.HighCycleCount, Now.AddDays(-9));

        var sent = await service.SendBatteryDailySummaryAsync(CancellationToken.None);

        Assert.True(sent.Sent);
        Assert.Equal("sent", sent.Reason);
        Assert.Equal(4, sent.Alerts);
        Assert.Equal(2, sent.Devices);
        var request = Assert.Single(publisher.Requests);
        Assert.Equal(AppNotificationTypes.DeviceAgentBatteryDaily, request.Type);
        Assert.Equal(Permissions.DeviceRegistration.DeviceAgent.BatteryAlert, request.Audience.PermissionHolders);
        Assert.Equal("Tablet battery daily summary", request.Title);
        Assert.Equal(
            "2 tablets with battery issues in the last 24 hours (overheating ×1, running hot for days ×2, high charge cycle count ×1). 3 still open. Stores: 1042.",
            request.Body);
        // 服务用例的现在是悉尼 12-05 13:00。
        Assert.Equal("battery-daily:2026-12-05", request.DedupeKey);
        Assert.Equal("2026-12-05", request.Data!["date"]);
        Assert.Null(request.StoreCode);

        // 同一天再调：通知平台按幂等键去重，不重发。
        var again = await service.SendBatteryDailySummaryAsync(CancellationToken.None);
        Assert.False(again.Sent);
        Assert.Equal("deduplicated", again.Reason);
    }

    [Fact]
    public void 汇总_门店超过5家只列前5家_单台用单数()
    {
        var alerts = Enumerable.Range(0, 7)
            .Select(i => new DeviceAgentBatteryAlert
            {
                DeviceRowId = Guid.NewGuid(),
                StoreCode = $"10{i:D2}",
                AlertType = DeviceAgentBatteryAlertTypes.Overheat,
                Severity = DeviceAgentBatteryRules.SeverityAlert,
                ClosedAtUtc = i == 0 ? Now : null,
            })
            .ToList();
        var request = DeviceAgentService.BuildBatterySummaryNotification(alerts, new DateOnly(2026, 12, 6));
        Assert.Equal(
            "7 tablets with battery issues in the last 24 hours (overheating ×7). 6 still open. Stores: 1000, 1001, 1002, 1003, 1004 and 2 more.",
            request.Body);

        var single = DeviceAgentService.BuildBatterySummaryNotification(alerts.Take(1).ToList(), new DateOnly(2026, 12, 6));
        Assert.StartsWith("1 tablet with battery issues", single.Body, StringComparison.Ordinal);
        Assert.Equal("battery-daily:2026-12-06", single.DedupeKey);
    }

    [Fact]
    public void 汇总_每天悉尼8点到中午之间发一次_夏令时与冬令时()
    {
        // 夏令时（UTC+11）：UTC 12-05 20:59 = 悉尼 12-06 07:59，还没到；21:00 = 08:00 到点；00:59 = 11:59 还在；01:00 = 12:00 过了。
        Assert.False(DeviceAgentBatteryDailyWorker.ShouldSendSummary(new DateTime(2026, 12, 5, 20, 59, 0, DateTimeKind.Utc), null, out _));
        Assert.True(DeviceAgentBatteryDailyWorker.ShouldSendSummary(new DateTime(2026, 12, 5, 21, 0, 0, DateTimeKind.Utc), null, out var today));
        Assert.Equal(new DateOnly(2026, 12, 6), today);
        Assert.True(DeviceAgentBatteryDailyWorker.ShouldSendSummary(new DateTime(2026, 12, 6, 0, 59, 0, DateTimeKind.Utc), new DateOnly(2026, 12, 5), out _));
        Assert.False(DeviceAgentBatteryDailyWorker.ShouldSendSummary(new DateTime(2026, 12, 6, 1, 0, 0, DateTimeKind.Utc), null, out _));
        Assert.False(DeviceAgentBatteryDailyWorker.ShouldSendSummary(new DateTime(2026, 12, 5, 21, 30, 0, DateTimeKind.Utc), new DateOnly(2026, 12, 6), out _));
        // 冬令时（UTC+10）：UTC 6-30 22:00 = 悉尼 7-01 08:00。
        Assert.False(DeviceAgentBatteryDailyWorker.ShouldSendSummary(new DateTime(2026, 6, 30, 21, 59, 0, DateTimeKind.Utc), null, out _));
        Assert.True(DeviceAgentBatteryDailyWorker.ShouldSendSummary(new DateTime(2026, 6, 30, 22, 0, 0, DateTimeKind.Utc), null, out var winter));
        Assert.Equal(new DateOnly(2026, 7, 1), winter);
    }

    // ------------------------------------------------------------ 每日任务：估算容量与同店发热

    [Fact]
    public async Task 每日任务_昨天那行记上估算容量_心跳不满足条件时沿用上次_列表与曲线带估算健康度()
    {
        var service = CreateService();
        var device = await AuthenticatedDeviceAsync(service);
        await _db.Updateable<DeviceAgentDevice>()
            .SetColumns(item => new DeviceAgentDevice { Model = "TB373FU" })
            .Where(item => item.Id == device.Id)
            .ExecuteCommandAsync();
        // 心跳会把内存里的设备行写回库：内存里的机型也要一致。
        device.Model = "TB373FU";
        await service.RecordHeartbeatAsync(device, Json("""{"battery":{"schema":1,"current":{"level":95,"plugged":2,"chargeCounterUah":9196500}}}"""));
        await InsertDaySamplesAsync(device, new DateOnly(2026, 12, 4), temp: 300);

        await service.RunBatteryDailyAsync(CancellationToken.None);

        // 9,196,500 µAh ÷ 95% = 9,681 mAh；TB373FU 标称 10,200 → 95%。
        var row = await _db.Queryable<DeviceAgentBatteryDaily>().SingleAsync();
        Assert.Equal(9681, row.EstimatedCapacityMah);
        var health = (await service.ListDevicesAsync()).Data!.Single().BatteryHealth;
        Assert.NotNull(health);
        Assert.Equal(9681, health!.EstimatedCapacityMah);
        Assert.Equal(10200, health.NominalCapacityMah);
        Assert.Equal(95, health.HealthPercent);
        Assert.Equal("2026-12-04", health.StatDate);
        var history = (await service.GetBatteryHistoryAsync(device.DeviceId, 7)).Data!;
        Assert.Equal(9681, Assert.Single(history.Daily).EstimatedCapacityMah);

        // 之后心跳电量只有 50%（不满足估算条件）：重跑每日任务不把昨天的值抹掉。
        await service.RecordHeartbeatAsync(device, Json("""{"battery":{"schema":1,"current":{"level":50,"plugged":0,"chargeCounterUah":4800000}}}"""));
        _time.Advance(TimeSpan.FromMinutes(30));
        await service.RunBatteryDailyAsync(CancellationToken.None);
        Assert.Equal(9681, (await _db.Queryable<DeviceAgentBatteryDaily>().SingleAsync()).EstimatedCapacityMah);

        // 对照表里没有的机型：只有估算容量，没有标称与健康度。
        await _db.Updateable<DeviceAgentDevice>()
            .SetColumns(item => new DeviceAgentDevice { Model = "TB375FC" })
            .Where(item => item.Id == device.Id)
            .ExecuteCommandAsync();
        var unknown = (await service.ListDevicesAsync()).Data!.Single().BatteryHealth!;
        Assert.Equal(9681, unknown.EstimatedCapacityMah);
        Assert.Null(unknown.NominalCapacityMah);
        Assert.Null(unknown.HealthPercent);
    }

    [Fact]
    public async Task 每日任务_同店所有平板同日发热_长期发热证据写可能是门店环境_单台门店不写()
    {
        var service = CreateService();
        var first = await AuthenticatedDeviceAsync(service);
        var second = await AuthenticatedDeviceAsync(service);
        var alone = await AuthenticatedDeviceAsync(service, "1012");
        foreach (var date in new[] { new DateOnly(2026, 12, 2), new DateOnly(2026, 12, 3), new DateOnly(2026, 12, 4) })
        {
            await InsertDaySamplesAsync(first, date, temp: 460);
            await InsertDaySamplesAsync(second, date, temp: 460);
            await InsertDaySamplesAsync(alone, date, temp: 460);
        }

        await service.RunBatteryDailyAsync(CancellationToken.None);

        var chronic = await _db.Queryable<DeviceAgentBatteryAlert>()
            .Where(item => item.AlertType == DeviceAgentBatteryAlertTypes.ChronicHeat)
            .ToListAsync();
        Assert.Equal(3, chronic.Count);
        foreach (var storeMate in new[] { first, second })
        {
            Assert.Contains(
                "其中 3 天同店所有平板都发热，可能是门店环境（空调 / 日晒）",
                chronic.Single(item => item.DeviceRowId == storeMate.Id).Detail,
                StringComparison.Ordinal);
        }

        Assert.DoesNotContain("门店环境", chronic.Single(item => item.DeviceRowId == alone.Id).Detail, StringComparison.Ordinal);
    }

    // ------------------------------------------------------------ 第 2 期工具

    private DeviceAgentService CreateService(INotificationPublisher publisher) =>
        new(_db, new NoRustdesk(), new NoAgentArtifact(), _log, _time, null, notificationPublisher: publisher);

    private static async Task SaveBatteryPolicyAsync(
        DeviceAgentService service,
        long expectedVersion,
        bool notify,
        DeviceAgentBatteryThresholds? thresholds = null)
    {
        var saved = await SaveAsync(service, expectedVersion, new DeviceAgentPolicyDocument
        {
            Battery = new DeviceAgentBatteryPolicy
            {
                Notify = new DeviceAgentBatteryNotifyPolicy { Enabled = notify },
                Thresholds = thresholds ?? new DeviceAgentBatteryThresholds(),
            },
        });
        Assert.True(saved.Success, saved.Message);
    }

    private async Task<long> SeedAlertAsync(
        DeviceAgentDevice device,
        string type,
        DateTime openedAt,
        DateTime? closedAt = null,
        byte severity = DeviceAgentBatteryRules.SeverityWatch)
    {
        var id = await InsertAlertAsync(device, type, openedAt, lastSeenAt: closedAt ?? Now, closedAt: closedAt);
        await _db.Updateable<DeviceAgentBatteryAlert>()
            .SetColumns(item => new DeviceAgentBatteryAlert { Severity = severity })
            .Where(item => item.Id == id)
            .ExecuteCommandAsync();
        return id;
    }

    /// <summary>悉尼某日 02:00 起每 5 分钟一条、共 16 条（75 分钟）样本，插着电在充、90%。</summary>
    private async Task InsertDaySamplesAsync(DeviceAgentDevice device, DateOnly date, short temp)
    {
        var (startUtc, _) = DeviceAgentBatteryRules.SydneyDayRange(date);
        var baseSeq = (long)(date.DayNumber % 1000) * 100;
        await _db.Insertable(Enumerable.Range(0, 16).Select(i => new DeviceAgentBatterySample
        {
            DeviceRowId = device.Id,
            Seq = baseSeq + i,
            SampledAtUtc = startUtc.AddHours(2).AddMinutes(i * 5),
            ReceivedAtUtc = startUtc.AddHours(2).AddMinutes(i * 5),
            Level = 90,
            Status = 2,
            Plugged = 1,
            TemperatureDeciC = temp,
        }).ToList()).ExecuteCommandAsync();
    }

    private static DeviceAgentBatteryDaily Day(Guid device, DateTime date, int minutesAt45, int samples = 100) => new()
    {
        DeviceRowId = device,
        StatDate = date,
        SampleCount = samples,
        MinutesAtOrAbove45C = minutesAt45,
        MaxTemperatureDeciC = 470,
        ComputedAtUtc = date,
    };

    private static void AssertDefaultThresholds(DeviceAgentBatteryThresholds t)
    {
        Assert.Equal(
            new[] { 50, 60, 3, 5, 5, 8, 10, 30, 30, 120, 80, 20, 10, 800, 1000 },
            new[]
            {
                t.OverheatC, t.HotDayMinutes, t.ChronicHeatWatchDays, t.ChronicHeatAlertDays,
                t.DrainWatch60MinPercent, t.DrainWatch4HourPercent, t.DrainAlert2HourPercent, t.DrainCriticalLevel,
                t.NotChargingWatchMinutes, t.NotChargingAlertMinutes, t.NotChargingLevelCeiling,
                t.LowBatteryWatchLevel, t.LowBatteryAlertLevel, t.CycleCountWatch, t.CycleCountAlert,
            });
    }

    /// <summary>记下每次发布请求；按幂等键模拟通知平台的去重。HasRecipients=false 模拟「还没给任何人授权」。</summary>
    private sealed class RecordingPublisher : INotificationPublisher
    {
        private readonly HashSet<string> _keys = new(StringComparer.Ordinal);

        public List<NotificationPublishRequest> Requests { get; } = new();

        public bool HasRecipients { get; set; } = true;

        public Task<NotificationPublishResult> PublishAsync(NotificationPublishRequest request, CancellationToken cancellationToken = default)
        {
            if (request.DedupeKey is { } key && _keys.Contains(key))
            {
                return Task.FromResult(new NotificationPublishResult("existing", 0, Deduplicated: true));
            }

            Requests.Add(request);
            if (!HasRecipients)
            {
                return Task.FromResult(new NotificationPublishResult(null, 0, Deduplicated: false));
            }

            if (request.DedupeKey is { } newKey)
            {
                _keys.Add(newKey);
            }

            return Task.FromResult(new NotificationPublishResult($"n{Requests.Count}", 1, Deduplicated: false));
        }

        public Task<bool> RevokeAsync(string dedupeKey, CancellationToken cancellationToken = default) => Task.FromResult(false);
    }
}

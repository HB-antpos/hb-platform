using System.Globalization;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Nodes;
using BlazorApp.Api.Models;

namespace BlazorApp.Api.Services.DeviceAgent;

/// <summary>电池告警类型。字段值写进库、发给网页，改名等于改接口。</summary>
public static class DeviceAgentBatteryAlertTypes
{
    /// <summary>长期发热（每日任务判）。</summary>
    public const string ChronicHeat = "CHRONIC_HEAT";

    /// <summary>过热（收心跳时判）。</summary>
    public const string Overheat = "OVERHEAT";

    /// <summary>插着电电量却在掉：充电器、扩展坞供电不够，或电池有问题（收心跳时判）。</summary>
    public const string PluggedDrain = "PLUGGED_DRAIN";

    /// <summary>插着电却不充（收心跳时判）。</summary>
    public const string NotCharging = "NOT_CHARGING";

    /// <summary>系统报电池损坏、过压、未知故障或过冷（收心跳时判）。</summary>
    public const string BatteryHealth = "BATTERY_HEALTH";

    /// <summary>循环次数过高（每日任务判）。</summary>
    public const string HighCycleCount = "HIGH_CYCLE_COUNT";

    /// <summary>没插电且快没电：收银平板本该一直插着电，抓「被拔了电没人发现」（收心跳时判）。</summary>
    public const string LowBattery = "LOW_BATTERY";

    /// <summary>收心跳时判的几类。长时间没再出现（见 <see cref="DeviceAgentBatteryRules.StaleAlertAfter"/>）由每日任务结案。</summary>
    public static readonly string[] Realtime = [Overheat, PluggedDrain, NotCharging, BatteryHealth, LowBattery];
}

/// <summary>一条规则这一次的结论：成立（开 / 更新告警）、已恢复（结案）、数据不够或不适用（什么都不做）。</summary>
internal enum DeviceAgentBatteryVerdictKind
{
    Keep,
    Raise,
    Resolve,
}

internal sealed record DeviceAgentBatteryVerdict(string AlertType, DeviceAgentBatteryVerdictKind Kind, byte Severity = 0, string? Detail = null)
{
    public static DeviceAgentBatteryVerdict Keep(string type) => new(type, DeviceAgentBatteryVerdictKind.Keep);

    public static DeviceAgentBatteryVerdict Resolve(string type) => new(type, DeviceAgentBatteryVerdictKind.Resolve);

    public static DeviceAgentBatteryVerdict Raise(string type, byte severity, string detail) =>
        new(type, DeviceAgentBatteryVerdictKind.Raise, severity, detail.Length <= 400 ? detail : detail[..400]);
}

/// <summary>心跳里 battery 一节解析后的结果。平板报上来的东西一律当不可信输入，不合法的格子为 null、不合法的行丢掉。</summary>
internal sealed record DeviceAgentBatteryReport(List<DeviceAgentBatterySample> Samples, int? CycleCount);

/// <summary>
/// 电池监控的解析、实时规则、每日汇总与长期规则（方案「判定规则和默认阈值」）。全部是纯函数，便于单测。
/// 第 2 期起可调的阈值从策略页来（<see cref="DeviceAgentBatteryThresholds"/>，每个规则函数的 thresholds 参数，不传按默认值）；
/// 这里的常量只剩写死不让调的（汇总表的 42 / 45 ℃ 列定义、窗口长度、充电上限识别等）。
/// </summary>
internal static class DeviceAgentBatteryRules
{
    public const byte SeverityWatch = 1;
    public const byte SeverityAlert = 2;

    /// <summary>一次心跳最多收这么多条样本，多的丢掉（管家一次本来最多带 96 条）。</summary>
    public const int MaxSamplesPerHeartbeat = 96;

    /// <summary>平板与服务器时钟差超过这个值才校正样本时间（小误差不动，免得同一批样本时间来回跳）。</summary>
    public static readonly TimeSpan ClockSkewTolerance = TimeSpan.FromMinutes(2);

    /// <summary>校正后早于「收到时间 − 3 天」或晚于「收到时间 + 10 分钟」的样本丢掉。</summary>
    public static readonly TimeSpan MaxSampleAge = TimeSpan.FromDays(3);
    public static readonly TimeSpan MaxSampleFuture = TimeSpan.FromMinutes(10);

    /// <summary>相邻两点间隔超过这个值视为缺数据：不连成一段，也不计入时长。</summary>
    public static readonly TimeSpan GapTolerance = TimeSpan.FromMinutes(20);

    /// <summary>实时规则只看这台平板最近这么久的样本。</summary>
    public static readonly TimeSpan RealtimeWindow = TimeSpan.FromHours(4);

    /// <summary>实时类告警这么久没再成立（也没满足结案条件）就由每日任务结案，例如平板一直没再插电、或已离线。</summary>
    public static readonly TimeSpan StaleAlertAfter = TimeSpan.FromHours(24);

    public const int SampleRetentionDays = 30;
    public const int DailyRetentionDays = 400;
    public const int ClosedAlertRetentionDays = 365;

    /// <summary>每日任务重算最近几个悉尼日：样本最晚可能晚 3 天才补报上来。</summary>
    public const int DailyRecomputeDays = 3;

    /// <summary>详情里列出最近多少天内结案的告警。</summary>
    public const int HistoryAlertDays = 30;

    // ---- 写死的阈值（可调的在策略 battery.thresholds 里）
    /// <summary>每日汇总「≥ 45 ℃ 分钟数」列的定义，也是过热结案线；改它等于改汇总表口径，所以不进策略页。</summary>
    public const int HotDeciC = 450;
    public const int WarmDeciC = 420;
    public const int ChronicHeatWindowDays = 7;
    public const int ChronicHeatNormalDaysToClose = 3;
    public const int SevereThermalStatus = 3;
    public static readonly TimeSpan OverheatCoolDown = TimeSpan.FromMinutes(60);

    public static readonly TimeSpan DrainSettleAfterPlug = TimeSpan.FromMinutes(10);
    public const int DrainStartLevelCeiling = 95;
    public const int ChargeLimitLow = 80;
    public const int ChargeLimitHigh = 90;
    public const int ChargeLimitMargin = 5;
    public static readonly TimeSpan DrainRecoverAfter = TimeSpan.FromMinutes(30);

    // ---- 估算健康度（第 2 期，只显示、不告警）
    /// <summary>电量 ≥ 该值且插着电时才用 CHARGE_COUNTER ÷ 电量% 估满电容量：电量低时计数误差被放大。</summary>
    public const int EstimateMinLevel = 90;

    /// <summary>每日任务只用这么新的心跳估算：离线多天的平板不把旧读数记到昨天头上。</summary>
    public static readonly TimeSpan EstimateMaxHeartbeatAge = TimeSpan.FromHours(26);

    /// <summary>估出来的值落在这个范围外当读数不可信（单位错、计数没清零等），不记。</summary>
    public const int EstimateMinMah = 1000;
    public const int EstimateMaxMah = 50_000;

    /// <summary>
    /// 机型标称（typical）容量，mAh，按官方规格填：联想 Idea Tab Pro（TB373FU）10200；三星 Galaxy Tab S10+（SM-X820）10090（rated 9800）。
    /// 对照表里没有的机型只显示估算容量、不算健康度。按型号忽略大小写匹配。
    /// </summary>
    private static readonly Dictionary<string, int> NominalCapacityByModel = new(StringComparer.OrdinalIgnoreCase)
    {
        ["TB373FU"] = 10200,
        ["SM-X820"] = 10090,
    };

    /// <summary>同店同日至少这么多台平板都是发热日才算「门店环境」：只有一台的店说明不了是环境。</summary>
    public const int StoreWideHotMinDevices = 2;

    // ---- 安卓常量原值
    public const int StatusCharging = 2;
    public const int StatusDischarging = 3;
    public const int StatusNotCharging = 4;
    public const int StatusFull = 5;
    public const int HealthGood = 2;
    public const int HealthOverheat = 3;
    public const int HealthCold = 7;
    public const int ChargingStateTooCold = 2;
    public const int ChargingStateTooHot = 3;
    public const int ChargingStateLongLife = 4;
    public const int ChargingStateAdaptive = 5;

    /// <summary>插电掉电的三个窗口：(时长, 掉多少个百分点, 级别)。窗口长度写死，掉多少按策略。</summary>
    private static (TimeSpan Window, int Drop, byte Severity)[] DrainWindows(DeviceAgentBatteryThresholds t) =>
    [
        (TimeSpan.FromHours(2), t.DrainAlert2HourPercent, SeverityAlert),
        (TimeSpan.FromMinutes(60), t.DrainWatch60MinPercent, SeverityWatch),
        (TimeSpan.FromHours(4), t.DrainWatch4HourPercent, SeverityWatch),
    ];

    /// <summary>没传阈值时用默认值（就是第 1 期的常量）。每次新建一份，不共享可变实例。</summary>
    private static DeviceAgentBatteryThresholds Use(DeviceAgentBatteryThresholds? thresholds) => thresholds ?? new();

    private static readonly Dictionary<int, string> BadHealthNames = new()
    {
        [4] = "损坏",
        [5] = "过压",
        [6] = "未知故障",
        [HealthCold] = "过冷",
    };

    private static readonly JsonSerializerOptions RelaxedJson = new() { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping };

    private static readonly Lazy<TimeZoneInfo> Sydney = new(() =>
    {
        foreach (var id in new[] { "Australia/Sydney", "AUS Eastern Standard Time" })
        {
            try
            {
                return TimeZoneInfo.FindSystemTimeZoneById(id);
            }
            catch (TimeZoneNotFoundException)
            {
            }
            catch (InvalidTimeZoneException)
            {
            }
        }

        return TimeZoneInfo.Utc;
    });

    /// <summary>每日汇总、告警证据里的时间都按悉尼时间（门店都在澳东）。</summary>
    public static TimeZoneInfo SydneyZone => Sydney.Value;

    // ------------------------------------------------------------ 解析

    /// <summary>最近一次心跳里带着 battery 对象：管家版本支持电池监控。</summary>
    public static bool HasBatterySection(JsonElement? heartbeat) =>
        heartbeat is { ValueKind: JsonValueKind.Object } root
        && root.TryGetProperty("battery", out var battery)
        && battery.ValueKind == JsonValueKind.Object;

    /// <summary>心跳里没有 battery 对象（旧版管家）时返回 null。</summary>
    public static DeviceAgentBatteryReport? Parse(JsonElement heartbeat, Guid deviceRowId, DateTime receivedAtUtc)
    {
        if (heartbeat.ValueKind != JsonValueKind.Object
            || !heartbeat.TryGetProperty("battery", out var battery)
            || battery.ValueKind != JsonValueKind.Object)
        {
            return null;
        }

        int? cycleCount = null;
        if (battery.TryGetProperty("current", out var current) && current.ValueKind == JsonValueKind.Object)
        {
            cycleCount = InRange(ReadLong(current, "cycleCount"), 1, 100_000);
        }

        // 平板时钟可能不准：用心跳的 sentAtMs 和收到时间算偏差，超过 2 分钟就整批校正。
        var shift = TimeSpan.Zero;
        if (ReadEpochMs(heartbeat, "sentAtMs") is { } sentAt)
        {
            var skew = receivedAtUtc - sentAt;
            if (skew.Duration() > ClockSkewTolerance)
            {
                shift = skew;
            }
        }

        var samples = new List<DeviceAgentBatterySample>();
        if (battery.TryGetProperty("samples", out var block) && block.ValueKind == JsonValueKind.Object
            && block.TryGetProperty("fields", out var fieldsElement) && fieldsElement.ValueKind == JsonValueKind.Array
            && block.TryGetProperty("rows", out var rowsElement) && rowsElement.ValueKind == JsonValueKind.Array)
        {
            // 按字段名取下标，不按位置：管家以后加字段不会让主后台读错列。
            var index = new Dictionary<string, int>(StringComparer.Ordinal);
            var position = 0;
            foreach (var field in fieldsElement.EnumerateArray())
            {
                if (field.ValueKind == JsonValueKind.String && field.GetString() is { } name)
                {
                    index.TryAdd(name, position);
                }

                position++;
            }

            var seen = new HashSet<long>();
            var earliest = receivedAtUtc - MaxSampleAge;
            var latest = receivedAtUtc + MaxSampleFuture;
            foreach (var row in rowsElement.EnumerateArray().Take(MaxSamplesPerHeartbeat))
            {
                if (row.ValueKind != JsonValueKind.Array)
                {
                    continue;
                }

                var cells = row.EnumerateArray().ToArray();
                long? Cell(string name) =>
                    index.TryGetValue(name, out var at) && at < cells.Length && cells[at].ValueKind == JsonValueKind.Number
                    && cells[at].TryGetInt64(out var value)
                        ? value
                        : null;

                if (Cell("seq") is not (> 0 and var seq) || !seen.Add(seq) || Cell("atMs") is not { } atMs
                    || EpochMsToUtc(atMs) is not { } rawAt)
                {
                    continue;
                }

                var sampledAt = rawAt + shift;
                if (sampledAt < earliest || sampledAt > latest)
                {
                    continue;
                }

                samples.Add(new DeviceAgentBatterySample
                {
                    DeviceRowId = deviceRowId,
                    Seq = seq,
                    SampledAtUtc = sampledAt,
                    ReceivedAtUtc = receivedAtUtc,
                    Level = ToByte(InRange(Cell("level"), 0, 100)),
                    Status = ToByte(InRange(Cell("status"), 1, 5)),
                    Plugged = ToByte(InRange(Cell("plugged"), 0, 15)),
                    Health = ToByte(InRange(Cell("health"), 1, 7)),
                    ChargingState = ToByte(InRange(Cell("chargingState"), 1, 5)),
                    ThermalStatus = ToByte(InRange(Cell("thermalStatus"), 0, 6)),
                    TemperatureDeciC = ToShort(InRange(Cell("temperatureDeciC"), -400, 1000)),
                    VoltageMv = ToShort(InRange(Cell("voltageMv"), 2000, 6000)),
                });
            }
        }

        return new DeviceAgentBatteryReport(samples, cycleCount);
    }

    /// <summary>
    /// 入库的心跳原文去掉 battery.samples：设备行只留当前状态（current、unavailable），样本进样本表。
    /// 没有样本段时原样返回，不重新序列化。
    /// </summary>
    public static string WithoutSamples(JsonElement heartbeat)
    {
        if (heartbeat.ValueKind != JsonValueKind.Object
            || !heartbeat.TryGetProperty("battery", out var battery)
            || battery.ValueKind != JsonValueKind.Object
            || !battery.TryGetProperty("samples", out _))
        {
            return heartbeat.GetRawText();
        }

        var node = JsonNode.Parse(heartbeat.GetRawText())!.AsObject();
        node["battery"]!.AsObject().Remove("samples");
        return node.ToJsonString(RelaxedJson);
    }

    /// <summary>设备行心跳原文里 battery.current.cycleCount（每日任务记进汇总、判循环次数用）。</summary>
    public static int? ReadCycleCount(string? heartbeatJson)
    {
        if (string.IsNullOrWhiteSpace(heartbeatJson))
        {
            return null;
        }

        try
        {
            using var document = JsonDocument.Parse(heartbeatJson);
            return document.RootElement.ValueKind == JsonValueKind.Object
                && document.RootElement.TryGetProperty("battery", out var battery)
                && battery.ValueKind == JsonValueKind.Object
                && battery.TryGetProperty("current", out var current)
                && current.ValueKind == JsonValueKind.Object
                    ? InRange(ReadLong(current, "cycleCount"), 1, 100_000)
                    : null;
        }
        catch (JsonException)
        {
            return null;
        }
    }

    // ------------------------------------------------------------ 实时规则

    /// <summary>
    /// 收心跳时跑的五条规则。samples 是这台平板最近 4 小时的样本（按时间升序），pluggedMax7d 是近 7 天插电时的最高电量。
    /// 都以最新一个样本为「现在」：一批里中途出现又恢复的情况不追报。thresholds 来自策略页，不传按默认值。
    /// </summary>
    public static List<DeviceAgentBatteryVerdict> EvaluateRealtime(
        IReadOnlyList<DeviceAgentBatterySample> samples,
        int? pluggedMax7d,
        DeviceAgentBatteryThresholds? thresholds = null)
    {
        if (samples.Count == 0)
        {
            return [];
        }

        var t = Use(thresholds);
        return
        [
            EvaluateOverheat(samples, t),
            EvaluatePluggedDrain(samples, pluggedMax7d, t),
            EvaluateNotCharging(samples, t),
            EvaluateHealth(samples),
            EvaluateLowBattery(samples, t),
        ];
    }

    /// <summary>
    /// 过热：最近两个样本（间隔不超过 20 分钟）都 ≥ overheatC（默认 50 ℃），或系统报电池过热，或温控级别 ≥ 3（严重）。
    /// 结案：最近 1 小时的样本都低于 45 ℃（且覆盖了至少 50 分钟），并且不再报过热、温控降到 3 以下。
    /// </summary>
    internal static DeviceAgentBatteryVerdict EvaluateOverheat(
        IReadOnlyList<DeviceAgentBatterySample> samples,
        DeviceAgentBatteryThresholds? thresholds = null)
    {
        var type = DeviceAgentBatteryAlertTypes.Overheat;
        var overheatDeciC = Use(thresholds).OverheatC * 10;
        var last = samples[^1];
        if (last.Health == HealthOverheat)
        {
            return DeviceAgentBatteryVerdict.Raise(type, SeverityAlert, $"{Clock(last.SampledAtUtc)} 系统报电池过热");
        }

        if (last.ThermalStatus is { } thermal && thermal >= SevereThermalStatus)
        {
            return DeviceAgentBatteryVerdict.Raise(
                type,
                SeverityAlert,
                $"{Clock(last.SampledAtUtc)} 系统温控级别 {thermal}（3 及以上为严重）");
        }

        if (samples.Count >= 2)
        {
            var previous = samples[^2];
            if (last.SampledAtUtc - previous.SampledAtUtc <= GapTolerance
                && last.TemperatureDeciC >= overheatDeciC && previous.TemperatureDeciC >= overheatDeciC)
            {
                return DeviceAgentBatteryVerdict.Raise(
                    type,
                    SeverityAlert,
                    $"{Clock(previous.SampledAtUtc)}–{Clock(last.SampledAtUtc)} 电池温度 {Celsius(previous.TemperatureDeciC)}、{Celsius(last.TemperatureDeciC)}（≥ {overheatDeciC / 10} ℃）");
            }
        }

        var since = last.SampledAtUtc - OverheatCoolDown;
        var recent = samples.Where(item => item.SampledAtUtc >= since).ToList();
        var covered = recent.Count > 0 && last.SampledAtUtc - recent[0].SampledAtUtc >= OverheatCoolDown - TimeSpan.FromMinutes(10);
        return covered && recent.All(item => item.TemperatureDeciC is { } t && t < HotDeciC)
            ? DeviceAgentBatteryVerdict.Resolve(type)
            : DeviceAgentBatteryVerdict.Keep(type);
    }

    /// <summary>
    /// 插电掉电：从最新样本往回找「一直插着电、相邻间隔不超过 20 分钟」的一段，段内（刚插上 10 分钟内的点、≥ 95% 的点不当起点）
    /// 60 分钟内掉 ≥ 5% 或 4 小时内掉 ≥ 8% 为关注；2 小时内掉 ≥ 10%，或掉到 30% 以下为告警（百分点与 30% 都按策略，括号里是默认值）。
    /// 排除：过热停充（归过热）、长寿命限充 / 自适应充电、近 7 天插电最高电量稳定在 80–90% 且当前不低于它减 5（厂商充电上限）。
    /// 结案：已充满，或最近 30 分钟电量一直没降且有回升。
    /// </summary>
    internal static DeviceAgentBatteryVerdict EvaluatePluggedDrain(
        IReadOnlyList<DeviceAgentBatterySample> samples,
        int? pluggedMax7d,
        DeviceAgentBatteryThresholds? thresholds = null)
    {
        var type = DeviceAgentBatteryAlertTypes.PluggedDrain;
        var t = Use(thresholds);
        var last = samples[^1];
        if (!IsPlugged(last) || last.Level is not { } lastLevel)
        {
            return DeviceAgentBatteryVerdict.Keep(type);
        }

        var segmentStart = SegmentStart(samples, samples.Count - 1, IsPlugged);
        var segment = samples.Skip(segmentStart).ToList();
        if (last.Status == StatusFull || Recovered(segment, last))
        {
            return DeviceAgentBatteryVerdict.Resolve(type);
        }

        if (last.ChargingState is ChargingStateTooHot or ChargingStateLongLife or ChargingStateAdaptive
            || last.Health == HealthOverheat
            || (pluggedMax7d is >= ChargeLimitLow and <= ChargeLimitHigh && lastLevel >= pluggedMax7d.Value - ChargeLimitMargin))
        {
            return DeviceAgentBatteryVerdict.Keep(type);
        }

        var settledAt = segment[0].SampledAtUtc + DrainSettleAfterPlug;
        var starts = segment.Take(segment.Count - 1)
            .Where(item => item.SampledAtUtc >= settledAt && item.Level is { } level && level < DrainStartLevelCeiling)
            .ToList();
        foreach (var (window, drop, severity) in DrainWindows(t))
        {
            var from = last.SampledAtUtc - window;
            var start = starts.Where(item => item.SampledAtUtc >= from).OrderByDescending(item => item.Level).FirstOrDefault();
            if (start?.Level is { } startLevel && startLevel - lastLevel >= drop)
            {
                var level = lastLevel < t.DrainCriticalLevel ? SeverityAlert : severity;
                return DeviceAgentBatteryVerdict.Raise(
                    type,
                    level,
                    $"{Clock(start.SampledAtUtc)}–{Clock(last.SampledAtUtc)} 插着电从 {startLevel}% 掉到 {lastLevel}%");
            }
        }

        return DeviceAgentBatteryVerdict.Keep(type);
    }

    /// <summary>
    /// 充不进电：插着电、状态是「放电 / 未在充电」、电量 &lt; 80%，连续 ≥ 30 分钟为关注；≥ 2 小时或电量 &lt; 30% 为告警（都按策略，括号里是默认值）。
    /// 排除：过冷 / 过热停充、长寿命限充、自适应充电，以及健康状态过热、过冷。
    /// 结案：在充电或已充满、拔了电、电量回到 80% 以上。
    /// </summary>
    internal static DeviceAgentBatteryVerdict EvaluateNotCharging(
        IReadOnlyList<DeviceAgentBatterySample> samples,
        DeviceAgentBatteryThresholds? thresholds = null)
    {
        var type = DeviceAgentBatteryAlertTypes.NotCharging;
        var t = Use(thresholds);
        var last = samples[^1];
        if (last.Status is StatusCharging or StatusFull || last.Plugged == 0 || last.Level >= t.NotChargingLevelCeiling)
        {
            return DeviceAgentBatteryVerdict.Resolve(type);
        }

        if (!IsNotCharging(last) || last.Level is not { } level
            || last.ChargingState is ChargingStateTooCold or ChargingStateTooHot or ChargingStateLongLife or ChargingStateAdaptive
            || last.Health is HealthOverheat or HealthCold)
        {
            return DeviceAgentBatteryVerdict.Keep(type);
        }

        var start = samples[SegmentStart(samples, samples.Count - 1, IsNotCharging)];
        var lasting = last.SampledAtUtc - start.SampledAtUtc;
        if (lasting < TimeSpan.FromMinutes(t.NotChargingWatchMinutes))
        {
            return DeviceAgentBatteryVerdict.Keep(type);
        }

        var severity = lasting >= TimeSpan.FromMinutes(t.NotChargingAlertMinutes) || level < t.DrainCriticalLevel
            ? SeverityAlert
            : SeverityWatch;
        return DeviceAgentBatteryVerdict.Raise(
            type,
            severity,
            $"{Clock(start.SampledAtUtc)} 起插着电却没在充电，现在 {level}%");
    }

    /// <summary>电池健康异常：最近两个样本都报损坏、过压、未知故障或过冷（「未知」不报，「过热」归过热规则）。两个样本都正常就结案。</summary>
    internal static DeviceAgentBatteryVerdict EvaluateHealth(IReadOnlyList<DeviceAgentBatterySample> samples)
    {
        var type = DeviceAgentBatteryAlertTypes.BatteryHealth;
        if (samples.Count < 2)
        {
            return DeviceAgentBatteryVerdict.Keep(type);
        }

        var last = samples[^1];
        var previous = samples[^2];
        if (last.Health is { } health && BadHealthNames.TryGetValue(health, out var name)
            && previous.Health is { } previousHealth && BadHealthNames.ContainsKey(previousHealth)
            && last.SampledAtUtc - previous.SampledAtUtc <= GapTolerance)
        {
            return DeviceAgentBatteryVerdict.Raise(type, SeverityAlert, $"{Clock(previous.SampledAtUtc)} 起系统报电池{name}");
        }

        return last.Health is { } a && !BadHealthNames.ContainsKey(a) && previous.Health is { } b && !BadHealthNames.ContainsKey(b)
            ? DeviceAgentBatteryVerdict.Resolve(type)
            : DeviceAgentBatteryVerdict.Keep(type);
    }

    /// <summary>快没电：没插电且电量 ≤ 20% 为关注，≤ 10% 为告警（按策略）。插回去或电量回到关注线以上就结案。只标不推。</summary>
    internal static DeviceAgentBatteryVerdict EvaluateLowBattery(
        IReadOnlyList<DeviceAgentBatterySample> samples,
        DeviceAgentBatteryThresholds? thresholds = null)
    {
        var type = DeviceAgentBatteryAlertTypes.LowBattery;
        var t = Use(thresholds);
        var last = samples[^1];
        if (IsPlugged(last) || last.Level > t.LowBatteryWatchLevel)
        {
            return DeviceAgentBatteryVerdict.Resolve(type);
        }

        if (last.Plugged != 0 || last.Level is not { } level)
        {
            return DeviceAgentBatteryVerdict.Keep(type);
        }

        return DeviceAgentBatteryVerdict.Raise(
            type,
            level <= t.LowBatteryAlertLevel ? SeverityAlert : SeverityWatch,
            $"{Clock(last.SampledAtUtc)} 没插电，电量 {level}%");
    }

    // ------------------------------------------------------------ 每日汇总与长期规则

    /// <summary>悉尼日 date 对应的 UTC 起止（夏令时切换当天不是 24 小时）。</summary>
    public static (DateTime StartUtc, DateTime EndUtc) SydneyDayRange(DateOnly date)
    {
        var zone = SydneyZone;
        var start = TimeZoneInfo.ConvertTimeToUtc(date.ToDateTime(TimeOnly.MinValue, DateTimeKind.Unspecified), zone);
        var end = TimeZoneInfo.ConvertTimeToUtc(date.AddDays(1).ToDateTime(TimeOnly.MinValue, DateTimeKind.Unspecified), zone);
        return (start, end);
    }

    public static DateOnly SydneyToday(DateTime utcNow) =>
        DateOnly.FromDateTime(TimeZoneInfo.ConvertTimeFromUtc(DateTime.SpecifyKind(utcNow, DateTimeKind.Utc), SydneyZone));

    /// <summary>
    /// 一台平板一个悉尼日的汇总。samples 要包含这一天的样本，外加次日开头 20 分钟内的（算这一天最后一段的时长用），按时间升序。
    /// 时长按「相邻两点的间隔记在前一个点的状态上」累计，间隔超过 20 分钟的那段不计，跨到次日的部分截掉。
    /// 这一天没有样本时返回 null。
    /// </summary>
    public static DeviceAgentBatteryDaily? BuildDaily(
        Guid deviceRowId,
        DateOnly date,
        IReadOnlyList<DeviceAgentBatterySample> samples,
        int? cycleCount,
        DateTime computedAtUtc)
    {
        var (startUtc, endUtc) = SydneyDayRange(date);
        var day = samples.Where(item => item.SampledAtUtc >= startUtc && item.SampledAtUtc < endUtc).ToList();
        if (day.Count == 0)
        {
            return null;
        }

        double plugged = 0, warm = 0, hot = 0, notCharging = 0;
        for (var i = 0; i < samples.Count - 1; i++)
        {
            var from = samples[i].SampledAtUtc;
            var to = samples[i + 1].SampledAtUtc;
            if (from < startUtc || from >= endUtc || to - from > GapTolerance)
            {
                continue;
            }

            var minutes = ((to < endUtc ? to : endUtc) - from).TotalMinutes;
            var item = samples[i];
            if (IsPlugged(item))
            {
                plugged += minutes;
                if (item.Status is StatusDischarging or StatusNotCharging)
                {
                    notCharging += minutes;
                }
            }

            if (item.TemperatureDeciC >= WarmDeciC)
            {
                warm += minutes;
            }

            if (item.TemperatureDeciC >= HotDeciC)
            {
                hot += minutes;
            }
        }

        var temperatures = day.Where(item => item.TemperatureDeciC is not null).Select(item => (int)item.TemperatureDeciC!.Value).ToList();
        var levels = day.Where(item => item.Level is not null).Select(item => (int)item.Level!.Value).ToList();
        var thermals = day.Where(item => item.ThermalStatus is not null).Select(item => (int)item.ThermalStatus!.Value).ToList();
        return new DeviceAgentBatteryDaily
        {
            DeviceRowId = deviceRowId,
            StatDate = date.ToDateTime(TimeOnly.MinValue, DateTimeKind.Unspecified),
            SampleCount = day.Count,
            PluggedMinutes = (int)Math.Round(plugged),
            MinLevel = levels.Count == 0 ? null : (byte)levels.Min(),
            MaxLevel = levels.Count == 0 ? null : (byte)levels.Max(),
            MaxTemperatureDeciC = temperatures.Count == 0 ? null : (short)temperatures.Max(),
            AvgTemperatureDeciC = temperatures.Count == 0 ? null : (short)Math.Round(temperatures.Average()),
            MinutesAtOrAbove42C = (int)Math.Round(warm),
            MinutesAtOrAbove45C = (int)Math.Round(hot),
            PluggedNotChargingMinutes = (int)Math.Round(notCharging),
            MaxPluggedDropIn60Min = MaxPluggedDrop(day, TimeSpan.FromMinutes(60)),
            LastHealth = day.LastOrDefault(item => item.Health is not null)?.Health,
            LastCycleCount = cycleCount,
            EstimatedCapacityMah = null,
            MaxThermalStatus = thermals.Count == 0 ? null : (byte)thermals.Max(),
            ComputedAtUtc = computedAtUtc,
        };
    }

    /// <summary>一天是不是「发热日」：有样本，且电池 ≥ 45 ℃ 累计满 hotDayMinutes 分钟。</summary>
    public static bool IsHotDay(DeviceAgentBatteryDaily day, DeviceAgentBatteryThresholds? thresholds = null) =>
        day.SampleCount > 0 && day.MinutesAtOrAbove45C >= Use(thresholds).HotDayMinutes;

    /// <summary>
    /// 长期发热：近 7 个有数据的悉尼日里，电池 ≥ 45 ℃ 累计满 60 分钟的「发热日」≥ 3 天为关注、≥ 5 天为告警（分钟数与天数按策略）。
    /// 最近 3 个有数据的日子都正常就结案（没数据的日子不算）。days 是近 7 天的汇总，顺序不限。
    /// storeWideHotDates 是这台所在门店「同店所有平板都是发热日」的日期（见 <see cref="StoreWideHotDates"/>）：
    /// 这台的发热日里有这样的日子，证据末尾加一句「可能是门店环境」，提醒先查空调 / 日晒，再怀疑平板本身。
    /// </summary>
    public static DeviceAgentBatteryVerdict EvaluateChronicHeat(
        IReadOnlyList<DeviceAgentBatteryDaily> days,
        DeviceAgentBatteryThresholds? thresholds = null,
        IReadOnlySet<DateTime>? storeWideHotDates = null)
    {
        var type = DeviceAgentBatteryAlertTypes.ChronicHeat;
        var t = Use(thresholds);
        var withData = days.Where(item => item.SampleCount > 0).OrderBy(item => item.StatDate).ToList();
        var recent = withData.TakeLast(ChronicHeatNormalDaysToClose).ToList();
        if (recent.Count == ChronicHeatNormalDaysToClose && recent.All(item => !IsHotDay(item, t)))
        {
            return DeviceAgentBatteryVerdict.Resolve(type);
        }

        var hotDays = withData.Where(item => IsHotDay(item, t)).ToList();
        if (hotDays.Count < t.ChronicHeatWatchDays)
        {
            return DeviceAgentBatteryVerdict.Keep(type);
        }

        var hottest = hotDays.Max(item => item.MaxTemperatureDeciC ?? 0);
        var detail = $"近 {ChronicHeatWindowDays} 天有 {hotDays.Count} 天电池 ≥ 45 ℃ 累计超过 {DurationText(t.HotDayMinutes)}（最高 {Celsius((short)hottest)}）";
        var storeWide = storeWideHotDates is null ? 0 : hotDays.Count(item => storeWideHotDates.Contains(item.StatDate.Date));
        if (storeWide > 0)
        {
            detail += $"；其中 {storeWide} 天同店所有平板都发热，可能是门店环境（空调 / 日晒）";
        }

        return DeviceAgentBatteryVerdict.Raise(
            type,
            hotDays.Count >= t.ChronicHeatAlertDays ? SeverityAlert : SeverityWatch,
            detail);
    }

    /// <summary>
    /// 同店同日：一家门店当天有数据的平板 ≥ 2 台、而且全部是发热日，这一天就算「同店所有平板都发热」。
    /// 当天没样本的平板（离线、关机）不算进去。rows 是全部未吊销平板近 7 天的汇总；返回 门店 → 日期集合。
    /// </summary>
    public static Dictionary<string, HashSet<DateTime>> StoreWideHotDates(
        IEnumerable<(string StoreCode, DeviceAgentBatteryDaily Day)> rows,
        DeviceAgentBatteryThresholds? thresholds = null)
    {
        var t = Use(thresholds);
        var result = new Dictionary<string, HashSet<DateTime>>(StringComparer.OrdinalIgnoreCase);
        foreach (var group in rows
            .Where(row => row.Day.SampleCount > 0)
            .GroupBy(row => (Store: row.StoreCode.ToUpperInvariant(), Date: row.Day.StatDate.Date)))
        {
            var devices = group.GroupBy(row => row.Day.DeviceRowId).ToList();
            if (devices.Count >= StoreWideHotMinDevices && devices.All(device => device.Any(row => IsHotDay(row.Day, t))))
            {
                if (!result.TryGetValue(group.Key.Store, out var dates))
                {
                    result[group.Key.Store] = dates = [];
                }

                dates.Add(group.Key.Date);
            }
        }

        return result;
    }

    /// <summary>循环次数：≥ 800 关注、≥ 1000 告警（按策略）；读不到不判；降到关注线以下（换了电池或计数重置）结案。</summary>
    public static DeviceAgentBatteryVerdict EvaluateCycleCount(int? cycleCount, DeviceAgentBatteryThresholds? thresholds = null)
    {
        var type = DeviceAgentBatteryAlertTypes.HighCycleCount;
        var t = Use(thresholds);
        return cycleCount switch
        {
            null => DeviceAgentBatteryVerdict.Keep(type),
            { } count when count >= t.CycleCountAlert =>
                DeviceAgentBatteryVerdict.Raise(type, SeverityAlert, $"循环次数 {count}（≥ {t.CycleCountAlert} 为告警）"),
            { } count when count >= t.CycleCountWatch =>
                DeviceAgentBatteryVerdict.Raise(type, SeverityWatch, $"循环次数 {count}（≥ {t.CycleCountWatch} 为关注）"),
            _ => DeviceAgentBatteryVerdict.Resolve(type),
        };
    }

    // ------------------------------------------------------------ 估算健康度（只显示、不告警）

    /// <summary>
    /// 用设备行心跳原文里的 battery.current 估满电容量（mAh）：电量 ≥ 90%、插着电、CHARGE_COUNTER &gt; 0 时，
    /// 满电容量 ≈ CHARGE_COUNTER（µAh）÷ 1000 ÷ 电量%。心跳早于 heartbeatAtUtc 之前 26 小时、条件不满足或结果离谱都返回 null。
    /// 注意：有的电量计只是按「设计容量 × 电量%」倒推 CHARGE_COUNTER，估出来永远约等于标称，所以只显示、不告警。
    /// </summary>
    public static int? EstimateCapacityMah(string? heartbeatJson, DateTime? heartbeatAtUtc, DateTime nowUtc)
    {
        if (string.IsNullOrWhiteSpace(heartbeatJson) || heartbeatAtUtc is not { } at || nowUtc - at > EstimateMaxHeartbeatAge)
        {
            return null;
        }

        try
        {
            using var document = JsonDocument.Parse(heartbeatJson);
            if (document.RootElement.ValueKind != JsonValueKind.Object
                || !document.RootElement.TryGetProperty("battery", out var battery)
                || battery.ValueKind != JsonValueKind.Object
                || !battery.TryGetProperty("current", out var current)
                || current.ValueKind != JsonValueKind.Object)
            {
                return null;
            }

            if (InRange(ReadLong(current, "level"), EstimateMinLevel, 100) is not { } level
                || InRange(ReadLong(current, "plugged"), 1, 15) is null
                || ReadLong(current, "chargeCounterUah") is not (> 0 and var counterUah))
            {
                return null;
            }

            var estimate = (int)Math.Round(counterUah / 1000.0 * 100 / level);
            return estimate is >= EstimateMinMah and <= EstimateMaxMah ? estimate : null;
        }
        catch (JsonException)
        {
            return null;
        }
    }

    /// <summary>机型标称容量（mAh）；对照表里没有为 null。</summary>
    public static int? NominalCapacityMah(string? model) =>
        !string.IsNullOrWhiteSpace(model) && NominalCapacityByModel.TryGetValue(model.Trim(), out var mah) ? mah : null;

    /// <summary>估算健康度 = round(估算 ÷ 标称 × 100)；没有标称为 null。可能超过 100（电量计按设计容量倒推、或标称取的是 rated）。</summary>
    public static int? HealthPercent(int estimatedMah, int? nominalMah) =>
        nominalMah is > 0 ? (int)Math.Round(estimatedMah * 100.0 / nominalMah.Value) : null;

    // ------------------------------------------------------------ 小工具

    private static bool IsPlugged(DeviceAgentBatterySample item) => item.Plugged is > 0;

    private static bool IsNotCharging(DeviceAgentBatterySample item) =>
        IsPlugged(item) && item.Status is StatusDischarging or StatusNotCharging;

    /// <summary>从 endIndex 往回，连续满足条件且相邻间隔不超过 20 分钟的那一段的起点下标。</summary>
    private static int SegmentStart(IReadOnlyList<DeviceAgentBatterySample> samples, int endIndex, Func<DeviceAgentBatterySample, bool> predicate)
    {
        var start = endIndex;
        while (start > 0
            && predicate(samples[start - 1])
            && samples[start].SampledAtUtc - samples[start - 1].SampledAtUtc <= GapTolerance)
        {
            start--;
        }

        return start;
    }

    /// <summary>最近 30 分钟（同一段插电内）电量一路没降，而且比 30 分钟前高：视为恢复充电。</summary>
    private static bool Recovered(List<DeviceAgentBatterySample> segment, DeviceAgentBatterySample last)
    {
        var anchor = segment.LastOrDefault(item => item.SampledAtUtc <= last.SampledAtUtc - DrainRecoverAfter);
        if (anchor?.Level is not { } anchorLevel || last.Level is not { } lastLevel || lastLevel <= anchorLevel)
        {
            return false;
        }

        var previous = anchorLevel;
        foreach (var item in segment.Where(item => item.SampledAtUtc > anchor.SampledAtUtc))
        {
            if (item.Level is not { } level || level < previous)
            {
                return false;
            }

            previous = level;
        }

        return true;
    }

    /// <summary>一直插着电（相邻间隔不超过 20 分钟）的任一 window 内，最多掉了几个百分点。没有插电段为 null。</summary>
    private static byte? MaxPluggedDrop(List<DeviceAgentBatterySample> day, TimeSpan window)
    {
        int? best = null;
        for (var j = 0; j < day.Count; j++)
        {
            if (!IsPlugged(day[j]) || day[j].Level is not { } endLevel)
            {
                continue;
            }

            best ??= 0;
            for (var i = j - 1; i >= 0; i--)
            {
                if (!IsPlugged(day[i]) || day[i + 1].SampledAtUtc - day[i].SampledAtUtc > GapTolerance
                    || day[j].SampledAtUtc - day[i].SampledAtUtc > window)
                {
                    break;
                }

                if (day[i].Level is { } startLevel && startLevel - endLevel > best)
                {
                    best = startLevel - endLevel;
                }
            }
        }

        return best is null ? null : (byte)Math.Min(best.Value, 100);
    }

    private static string DurationText(int minutes) =>
        minutes % 60 == 0 ? $"{minutes / 60} 小时" : $"{minutes} 分钟";

    private static string Clock(DateTime utc) =>
        TimeZoneInfo.ConvertTimeFromUtc(DateTime.SpecifyKind(utc, DateTimeKind.Utc), SydneyZone)
            .ToString("HH:mm", CultureInfo.InvariantCulture);

    private static string Celsius(short? deciC) =>
        deciC is { } value ? (value / 10.0).ToString("0.0", CultureInfo.InvariantCulture) + " ℃" : "—";

    private static long? ReadLong(JsonElement source, string name) =>
        source.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.Number && value.TryGetInt64(out var number)
            ? number
            : null;

    private static int? InRange(long? value, int min, int max) => value is { } v && v >= min && v <= max ? (int)v : null;

    private static byte? ToByte(int? value) => value is { } v ? (byte)v : null;

    private static short? ToShort(int? value) => value is { } v ? (short)v : null;

    private static DateTime? ReadEpochMs(JsonElement source, string name) =>
        ReadLong(source, name) is { } ms ? EpochMsToUtc(ms) : null;

    /// <summary>平板时钟可能不准，这里只做粗筛：2020–2100 年之外的值当没有。</summary>
    private static DateTime? EpochMsToUtc(long ms)
    {
        var min = new DateTimeOffset(2020, 1, 1, 0, 0, 0, TimeSpan.Zero).ToUnixTimeMilliseconds();
        var max = new DateTimeOffset(2100, 1, 1, 0, 0, 0, TimeSpan.Zero).ToUnixTimeMilliseconds();
        return ms >= min && ms < max ? DateTimeOffset.FromUnixTimeMilliseconds(ms).UtcDateTime : null;
    }
}

/// <summary>
/// 策略正文 battery 一节的保存校验（第 2 期）：采样间隔、提醒开关、判定阈值逐项查范围，跨字段的「告警不低于关注」另查。
/// 整节、notify 或 thresholds 写成 null 都按默认值（与旧正文没有这些节一致）；缺的单项按默认值（反序列化时属性初始值生效）。
/// 取值范围与 Web 策略页的输入框一致，以这里为准。
/// </summary>
internal static class DeviceAgentBatteryPolicyRules
{
    /// <summary>返回 (规整后的一节, null) 或 (null, 中文原因)。</summary>
    public static (DeviceAgentBatteryPolicy? Policy, string? Error) Normalize(DeviceAgentBatteryPolicy? input)
    {
        var battery = input ?? new DeviceAgentBatteryPolicy();
        if (battery.SampleIntervalMinutes is < 0 or > DeviceAgentBatteryPolicy.MaxSampleIntervalMinutes)
        {
            return (null, $"电池采样间隔要在 0 到 {DeviceAgentBatteryPolicy.MaxSampleIntervalMinutes} 分钟之间");
        }

        var t = battery.Thresholds ?? new DeviceAgentBatteryThresholds();
        var error =
            Range(t.OverheatC, DeviceAgentBatteryThresholdLimits.OverheatCMin, DeviceAgentBatteryThresholdLimits.OverheatCMax, "过热温度", "℃")
            ?? Range(t.HotDayMinutes, DeviceAgentBatteryThresholdLimits.HotDayMinutesMin, DeviceAgentBatteryThresholdLimits.HotDayMinutesMax, "发热日累计时长", "分钟")
            ?? Range(t.ChronicHeatWatchDays, 1, DeviceAgentBatteryThresholdLimits.ChronicHeatDaysMax, "长期发热「关注」天数", "天")
            ?? Range(t.ChronicHeatAlertDays, t.ChronicHeatWatchDays, DeviceAgentBatteryThresholdLimits.ChronicHeatDaysMax, "长期发热「告警」天数（不能少于关注天数）", "天")
            ?? Range(t.DrainWatch60MinPercent, DeviceAgentBatteryThresholdLimits.DrainPercentMin, DeviceAgentBatteryThresholdLimits.DrainPercentMax, "插电掉电 60 分钟「关注」幅度", "个百分点")
            ?? Range(t.DrainWatch4HourPercent, DeviceAgentBatteryThresholdLimits.DrainPercentMin, DeviceAgentBatteryThresholdLimits.DrainPercentMax, "插电掉电 4 小时「关注」幅度", "个百分点")
            ?? Range(t.DrainAlert2HourPercent, DeviceAgentBatteryThresholdLimits.DrainPercentMin, DeviceAgentBatteryThresholdLimits.DrainPercentMax, "插电掉电 2 小时「告警」幅度", "个百分点")
            ?? Range(t.DrainCriticalLevel, 0, DeviceAgentBatteryThresholdLimits.DrainCriticalLevelMax, "直接升告警的电量线", "%")
            ?? Range(t.NotChargingWatchMinutes, DeviceAgentBatteryThresholdLimits.NotChargingMinutesMin, DeviceAgentBatteryThresholdLimits.NotChargingMinutesMax, "充不进电「关注」时长", "分钟")
            ?? Range(t.NotChargingAlertMinutes, t.NotChargingWatchMinutes, DeviceAgentBatteryThresholdLimits.NotChargingMinutesMax, "充不进电「告警」时长（不能短于关注时长）", "分钟")
            ?? Range(t.NotChargingLevelCeiling, 1, 100, "充不进电的电量上限", "%")
            ?? Range(t.LowBatteryWatchLevel, 1, DeviceAgentBatteryThresholdLimits.LowBatteryWatchLevelMax, "快没电「关注」电量", "%")
            ?? Range(t.LowBatteryAlertLevel, 0, t.LowBatteryWatchLevel, "快没电「告警」电量（不能高于关注电量）", "%")
            ?? Range(t.CycleCountWatch, 1, DeviceAgentBatteryThresholdLimits.CycleCountMax, "循环次数「关注」线", "次")
            ?? Range(t.CycleCountAlert, t.CycleCountWatch, DeviceAgentBatteryThresholdLimits.CycleCountMax, "循环次数「告警」线（不能低于关注线）", "次");
        if (error is not null)
        {
            return (null, error);
        }

        return (
            new DeviceAgentBatteryPolicy
            {
                SampleIntervalMinutes = battery.SampleIntervalMinutes,
                // 提醒默认开：notify 整节写成 null 时按开（与旧正文没有这一节一致）。
                Notify = new DeviceAgentBatteryNotifyPolicy { Enabled = battery.Notify?.Enabled ?? true },
                Thresholds = new DeviceAgentBatteryThresholds
                {
                    OverheatC = t.OverheatC,
                    HotDayMinutes = t.HotDayMinutes,
                    ChronicHeatWatchDays = t.ChronicHeatWatchDays,
                    ChronicHeatAlertDays = t.ChronicHeatAlertDays,
                    DrainWatch60MinPercent = t.DrainWatch60MinPercent,
                    DrainWatch4HourPercent = t.DrainWatch4HourPercent,
                    DrainAlert2HourPercent = t.DrainAlert2HourPercent,
                    DrainCriticalLevel = t.DrainCriticalLevel,
                    NotChargingWatchMinutes = t.NotChargingWatchMinutes,
                    NotChargingAlertMinutes = t.NotChargingAlertMinutes,
                    NotChargingLevelCeiling = t.NotChargingLevelCeiling,
                    LowBatteryWatchLevel = t.LowBatteryWatchLevel,
                    LowBatteryAlertLevel = t.LowBatteryAlertLevel,
                    CycleCountWatch = t.CycleCountWatch,
                    CycleCountAlert = t.CycleCountAlert,
                },
            },
            null);
    }

    /// <summary>
    /// 读库里的策略正文时用：正文里 battery / notify / thresholds 写成 null 或整节没有都补成默认值；
    /// 存进去的值本就经过 <see cref="Normalize"/>，这里不再校验范围（历史正文万一越界也照用，不让心跳失败）。
    /// </summary>
    public static DeviceAgentBatteryPolicy OrDefault(DeviceAgentBatteryPolicy? stored) => new()
    {
        SampleIntervalMinutes = stored?.SampleIntervalMinutes ?? DeviceAgentBatteryPolicy.DefaultSampleIntervalMinutes,
        Notify = stored?.Notify ?? new DeviceAgentBatteryNotifyPolicy(),
        Thresholds = stored?.Thresholds ?? new DeviceAgentBatteryThresholds(),
    };

    private static string? Range(int value, int min, int max, string name, string unit) =>
        value >= min && value <= max
            ? null
            : unit == "%" ? $"{name}要在 {min}% 到 {max}% 之间" : $"{name}要在 {min} 到 {max} {unit}之间";
}

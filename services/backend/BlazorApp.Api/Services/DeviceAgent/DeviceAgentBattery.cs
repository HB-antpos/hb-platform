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
/// 电池监控第 1 期的解析、实时规则、每日汇总与长期规则（方案「判定规则和默认阈值」）。全部是纯函数，便于单测。
/// 阈值放在这里的常量里，第 2 期再挪到策略页。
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

    // ---- 阈值（方案表）
    public const int OverheatDeciC = 500;
    public const int HotDeciC = 450;
    public const int WarmDeciC = 420;
    public const int HotDayMinutes = 60;
    public const int ChronicHeatWatchDays = 3;
    public const int ChronicHeatAlertDays = 5;
    public const int ChronicHeatWindowDays = 7;
    public const int ChronicHeatNormalDaysToClose = 3;
    public const int SevereThermalStatus = 3;
    public static readonly TimeSpan OverheatCoolDown = TimeSpan.FromMinutes(60);

    public static readonly TimeSpan DrainSettleAfterPlug = TimeSpan.FromMinutes(10);
    public const int DrainStartLevelCeiling = 95;
    public const int ChargeLimitLow = 80;
    public const int ChargeLimitHigh = 90;
    public const int ChargeLimitMargin = 5;
    public const int DrainCriticalLevel = 30;
    public static readonly TimeSpan DrainRecoverAfter = TimeSpan.FromMinutes(30);

    public static readonly TimeSpan NotChargingWatchAfter = TimeSpan.FromMinutes(30);
    public static readonly TimeSpan NotChargingAlertAfter = TimeSpan.FromHours(2);
    public const int NotChargingLevelCeiling = 80;

    public const int LowBatteryWatchLevel = 20;
    public const int LowBatteryAlertLevel = 10;

    public const int CycleCountWatch = 800;
    public const int CycleCountAlert = 1000;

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

    /// <summary>插电掉电的三个窗口：(时长, 掉多少个百分点, 级别)。</summary>
    private static readonly (TimeSpan Window, int Drop, byte Severity)[] DrainWindows =
    [
        (TimeSpan.FromHours(2), 10, SeverityAlert),
        (TimeSpan.FromMinutes(60), 5, SeverityWatch),
        (TimeSpan.FromHours(4), 8, SeverityWatch),
    ];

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
    /// 都以最新一个样本为「现在」：一批里中途出现又恢复的情况不追报。
    /// </summary>
    public static List<DeviceAgentBatteryVerdict> EvaluateRealtime(IReadOnlyList<DeviceAgentBatterySample> samples, int? pluggedMax7d)
    {
        if (samples.Count == 0)
        {
            return [];
        }

        return
        [
            EvaluateOverheat(samples),
            EvaluatePluggedDrain(samples, pluggedMax7d),
            EvaluateNotCharging(samples),
            EvaluateHealth(samples),
            EvaluateLowBattery(samples),
        ];
    }

    /// <summary>
    /// 过热：最近两个样本（间隔不超过 20 分钟）都 ≥ 50 ℃，或系统报电池过热，或温控级别 ≥ 3（严重）。
    /// 结案：最近 1 小时的样本都低于 45 ℃（且覆盖了至少 50 分钟），并且不再报过热、温控降到 3 以下。
    /// </summary>
    internal static DeviceAgentBatteryVerdict EvaluateOverheat(IReadOnlyList<DeviceAgentBatterySample> samples)
    {
        var type = DeviceAgentBatteryAlertTypes.Overheat;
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
                && last.TemperatureDeciC >= OverheatDeciC && previous.TemperatureDeciC >= OverheatDeciC)
            {
                return DeviceAgentBatteryVerdict.Raise(
                    type,
                    SeverityAlert,
                    $"{Clock(previous.SampledAtUtc)}–{Clock(last.SampledAtUtc)} 电池温度 {Celsius(previous.TemperatureDeciC)}、{Celsius(last.TemperatureDeciC)}（≥ 50 ℃）");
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
    /// 60 分钟内掉 ≥ 5% 或 4 小时内掉 ≥ 8% 为关注；2 小时内掉 ≥ 10%，或掉到 30% 以下为告警。
    /// 排除：过热停充（归过热）、长寿命限充 / 自适应充电、近 7 天插电最高电量稳定在 80–90% 且当前不低于它减 5（厂商充电上限）。
    /// 结案：已充满，或最近 30 分钟电量一直没降且有回升。
    /// </summary>
    internal static DeviceAgentBatteryVerdict EvaluatePluggedDrain(IReadOnlyList<DeviceAgentBatterySample> samples, int? pluggedMax7d)
    {
        var type = DeviceAgentBatteryAlertTypes.PluggedDrain;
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
        foreach (var (window, drop, severity) in DrainWindows)
        {
            var from = last.SampledAtUtc - window;
            var start = starts.Where(item => item.SampledAtUtc >= from).OrderByDescending(item => item.Level).FirstOrDefault();
            if (start?.Level is { } startLevel && startLevel - lastLevel >= drop)
            {
                var level = lastLevel < DrainCriticalLevel ? SeverityAlert : severity;
                return DeviceAgentBatteryVerdict.Raise(
                    type,
                    level,
                    $"{Clock(start.SampledAtUtc)}–{Clock(last.SampledAtUtc)} 插着电从 {startLevel}% 掉到 {lastLevel}%");
            }
        }

        return DeviceAgentBatteryVerdict.Keep(type);
    }

    /// <summary>
    /// 充不进电：插着电、状态是「放电 / 未在充电」、电量 &lt; 80%，连续 ≥ 30 分钟为关注；≥ 2 小时或电量 &lt; 30% 为告警。
    /// 排除：过冷 / 过热停充、长寿命限充、自适应充电，以及健康状态过热、过冷。
    /// 结案：在充电或已充满、拔了电、电量回到 80% 以上。
    /// </summary>
    internal static DeviceAgentBatteryVerdict EvaluateNotCharging(IReadOnlyList<DeviceAgentBatterySample> samples)
    {
        var type = DeviceAgentBatteryAlertTypes.NotCharging;
        var last = samples[^1];
        if (last.Status is StatusCharging or StatusFull || last.Plugged == 0 || last.Level >= NotChargingLevelCeiling)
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
        if (lasting < NotChargingWatchAfter)
        {
            return DeviceAgentBatteryVerdict.Keep(type);
        }

        var severity = lasting >= NotChargingAlertAfter || level < DrainCriticalLevel ? SeverityAlert : SeverityWatch;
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

    /// <summary>快没电：没插电且电量 ≤ 20% 为关注，≤ 10% 为告警。插回去或电量回到 20% 以上就结案。只标不推。</summary>
    internal static DeviceAgentBatteryVerdict EvaluateLowBattery(IReadOnlyList<DeviceAgentBatterySample> samples)
    {
        var type = DeviceAgentBatteryAlertTypes.LowBattery;
        var last = samples[^1];
        if (IsPlugged(last) || last.Level > LowBatteryWatchLevel)
        {
            return DeviceAgentBatteryVerdict.Resolve(type);
        }

        if (last.Plugged != 0 || last.Level is not { } level)
        {
            return DeviceAgentBatteryVerdict.Keep(type);
        }

        return DeviceAgentBatteryVerdict.Raise(
            type,
            level <= LowBatteryAlertLevel ? SeverityAlert : SeverityWatch,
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

    /// <summary>
    /// 长期发热：近 7 个有数据的悉尼日里，电池 ≥ 45 ℃ 累计满 60 分钟的「发热日」≥ 3 天为关注、≥ 5 天为告警。
    /// 最近 3 个有数据的日子都正常就结案（没数据的日子不算）。days 是近 7 天的汇总，顺序不限。
    /// </summary>
    public static DeviceAgentBatteryVerdict EvaluateChronicHeat(IReadOnlyList<DeviceAgentBatteryDaily> days)
    {
        var type = DeviceAgentBatteryAlertTypes.ChronicHeat;
        var withData = days.Where(item => item.SampleCount > 0).OrderBy(item => item.StatDate).ToList();
        var recent = withData.TakeLast(ChronicHeatNormalDaysToClose).ToList();
        if (recent.Count == ChronicHeatNormalDaysToClose && recent.All(item => item.MinutesAtOrAbove45C < HotDayMinutes))
        {
            return DeviceAgentBatteryVerdict.Resolve(type);
        }

        var hotDays = withData.Where(item => item.MinutesAtOrAbove45C >= HotDayMinutes).ToList();
        if (hotDays.Count < ChronicHeatWatchDays)
        {
            return DeviceAgentBatteryVerdict.Keep(type);
        }

        var hottest = hotDays.Max(item => item.MaxTemperatureDeciC ?? 0);
        return DeviceAgentBatteryVerdict.Raise(
            type,
            hotDays.Count >= ChronicHeatAlertDays ? SeverityAlert : SeverityWatch,
            $"近 {ChronicHeatWindowDays} 天有 {hotDays.Count} 天电池 ≥ 45 ℃ 累计超过 1 小时（最高 {Celsius((short)hottest)}）");
    }

    /// <summary>循环次数：≥ 800 关注、≥ 1000 告警；读不到不判；降到 800 以下（换了电池或计数重置）结案。</summary>
    public static DeviceAgentBatteryVerdict EvaluateCycleCount(int? cycleCount)
    {
        var type = DeviceAgentBatteryAlertTypes.HighCycleCount;
        return cycleCount switch
        {
            null => DeviceAgentBatteryVerdict.Keep(type),
            >= CycleCountAlert => DeviceAgentBatteryVerdict.Raise(type, SeverityAlert, $"循环次数 {cycleCount}（≥ {CycleCountAlert} 为告警）"),
            >= CycleCountWatch => DeviceAgentBatteryVerdict.Raise(type, SeverityWatch, $"循环次数 {cycleCount}（≥ {CycleCountWatch} 为关注）"),
            _ => DeviceAgentBatteryVerdict.Resolve(type),
        };
    }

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

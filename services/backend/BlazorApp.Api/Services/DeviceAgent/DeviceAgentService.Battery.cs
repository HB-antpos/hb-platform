using System.Globalization;
using System.Linq.Expressions;
using System.Text.Json;
using BlazorApp.Api.Models;
using BlazorApp.Shared.DTOs;
using SqlSugar;

namespace BlazorApp.Api.Services.DeviceAgent;

/// <summary>每日任务这一轮做了多少事，写日志用。</summary>
public sealed record DeviceAgentBatteryDailyResult(
    int DailyRows,
    int AlertsOpenedOrUpdated,
    int AlertsClosed,
    int SamplesPurged,
    int DailyPurged,
    int AlertsPurged,
    int LocationsPurged);

/// <summary>
/// 电池监控的服务端：收心跳时存样本、跑实时规则（阈值读策略页）、告警级即时推送；管理端的告警、估算健康度与曲线；
/// 每日汇总、长期规则（含同店同日发热）与清理。规则本身在 <see cref="DeviceAgentBatteryRules"/>（纯函数），
/// 提醒（即时推送与 8 点汇总）在 DeviceAgentService.BatteryNotify.cs。
/// </summary>
public sealed partial class DeviceAgentService
{
    /// <summary>清理按批删，每批这么多行，避免一次长事务锁住大表。</summary>
    internal const int PurgeBatchSize = 5000;

    private const string BatteryDailyActor = "battery-daily";

    /// <summary>
    /// 心跳里带了 battery 一节：样本按 (设备, seq) 去重入库，再用这台平板最近 4 小时的样本跑实时规则。
    /// 电池数据是附带的：出错只记日志，不让整次心跳失败（心跳失败会让管家以为没连上总部）。
    /// </summary>
    private async Task RecordBatteryAsync(DeviceAgentDevice device, JsonElement heartbeat, DateTime now)
    {
        if (DeviceAgentBatteryRules.Parse(heartbeat, device.Id, now) is not { Samples.Count: > 0 } report)
        {
            return;
        }

        try
        {
            var min = report.Samples.Min(item => item.Seq);
            var max = report.Samples.Max(item => item.Seq);
            var existing = (await db.Queryable<DeviceAgentBatterySample>()
                    .Where(item => item.DeviceRowId == device.Id && item.Seq >= min && item.Seq <= max)
                    .Select(item => item.Seq)
                    .ToListAsync())
                .ToHashSet();
            var fresh = report.Samples.Where(item => !existing.Contains(item.Seq)).ToList();
            if (fresh.Count > 0)
            {
                await db.Insertable(fresh).ExecuteCommandAsync();
            }

            // 以这一批最新的样本为「现在」：断网后分批补报旧样本时，判的是当时的情况。
            var latest = report.Samples.Max(item => item.SampledAtUtc);
            var since = latest - DeviceAgentBatteryRules.RealtimeWindow;
            // 上界（不晚于这一批最新的样本）在内存里筛：库里比较「等于」依赖时间文本格式，
            // SQLite 单测里批量插入与参数绑定的格式不同，正好等于最新样本的那一行会被漏掉。
            var recent = (await db.Queryable<DeviceAgentBatterySample>()
                    .Where(item => item.DeviceRowId == device.Id && item.SampledAtUtc >= since)
                    .OrderBy(item => item.SampledAtUtc)
                    .OrderBy(item => item.Seq)
                    .ToListAsync())
                .Where(item => item.SampledAtUtc <= latest)
                .ToList();
            var weekAgo = latest.AddDays(-7);
            var pluggedMax7d = await db.Queryable<DeviceAgentBatterySample>()
                .Where(item => item.DeviceRowId == device.Id
                    && item.SampledAtUtc >= weekAgo
                    && item.Plugged > 0
                    && item.Level != null)
                .MaxAsync(item => item.Level);
            var policy = await LoadBatteryPolicyAsync();
            var verdicts = DeviceAgentBatteryRules.EvaluateRealtime(recent, pluggedMax7d, policy.Thresholds);
            var (_, _, escalated) = await ApplyBatteryVerdictsAsync(device, verdicts, now, "device-agent");
            // 告警落库之后、在任何事务之外推送；推送失败只记日志（见 PushBatteryAlertsAsync）。
            await PushBatteryAlertsAsync(device, escalated, policy, now);
        }
        catch (Exception error) when (error is not OperationCanceledException)
        {
            logger.LogError(error, "设备管家设备 {DeviceId} 的电池样本写入或判定失败", device.DeviceId);
        }
    }

    /// <summary>
    /// 把规则结论落到告警表：成立时没开着就新开、开着就更新最后出现时间（级别只升不降，证据换成最新的）；
    /// 已恢复时结案。同一台同一类同时只开一条。
    /// Escalated 是这一次「新开就是告警级」或「从关注升到告警」的告警（带库里的 Id），即时推送只看这些：
    /// 持续中的告警每次心跳都会更新，但不会重复进 Escalated。
    /// </summary>
    private async Task<(int Raised, int Closed, List<DeviceAgentBatteryAlert> Escalated)> ApplyBatteryVerdictsAsync(
        DeviceAgentDevice device,
        IReadOnlyList<DeviceAgentBatteryVerdict> verdicts,
        DateTime now,
        string actor)
    {
        var actionable = verdicts.Where(item => item.Kind != DeviceAgentBatteryVerdictKind.Keep).ToList();
        var escalated = new List<DeviceAgentBatteryAlert>();
        if (actionable.Count == 0)
        {
            return (0, 0, escalated);
        }

        var types = actionable.Select(item => item.AlertType).ToList();
        var open = await db.Queryable<DeviceAgentBatteryAlert>()
            .Where(item => !item.IsDeleted
                && item.DeviceRowId == device.Id
                && item.ClosedAtUtc == null
                && types.Contains(item.AlertType))
            .ToListAsync();
        var raised = 0;
        var closed = 0;
        foreach (var verdict in actionable)
        {
            var current = open.Where(item => item.AlertType == verdict.AlertType).OrderByDescending(item => item.OpenedAtUtc).ToList();
            if (verdict.Kind == DeviceAgentBatteryVerdictKind.Raise)
            {
                raised++;
                if (current.Count == 0)
                {
                    var opened = new DeviceAgentBatteryAlert
                    {
                        DeviceRowId = device.Id,
                        DeviceId = device.DeviceId,
                        StoreCode = device.StoreCode,
                        AlertType = verdict.AlertType,
                        Severity = verdict.Severity,
                        OpenedAtUtc = now,
                        LastSeenAtUtc = now,
                        Detail = verdict.Detail,
                        CreatedAt = now,
                        CreatedBy = actor,
                    };
                    // 要拿回自增 Id：推送后按 Id 记 NotifiedAtUtc。
                    opened.Id = await db.Insertable(opened).ExecuteReturnBigIdentityAsync();
                    if (opened.Severity >= DeviceAgentBatteryRules.SeverityAlert)
                    {
                        escalated.Add(opened);
                    }

                    continue;
                }

                var alert = current[0];
                if (alert.Severity < DeviceAgentBatteryRules.SeverityAlert && verdict.Severity >= DeviceAgentBatteryRules.SeverityAlert)
                {
                    escalated.Add(alert);
                }

                alert.Severity = Math.Max(alert.Severity, verdict.Severity);
                alert.Detail = verdict.Detail;
                alert.LastSeenAtUtc = now;
                alert.UpdatedAt = now;
                alert.UpdatedBy = actor;
                await db.Updateable(alert)
                    .UpdateColumns(item => new { item.Severity, item.Detail, item.LastSeenAtUtc, item.UpdatedAt, item.UpdatedBy })
                    .ExecuteCommandAsync();
                continue;
            }

            foreach (var alert in current)
            {
                closed += await CloseBatteryAlertAsync(alert, now, actor);
            }
        }

        return (raised, closed, escalated);
    }

    private async Task<int> CloseBatteryAlertAsync(DeviceAgentBatteryAlert alert, DateTime now, string actor)
    {
        var id = alert.Id;
        alert.ClosedAtUtc = now;
        alert.UpdatedAt = now;
        alert.UpdatedBy = actor;
        // 条件里显式带上主键：实体更新一旦加了 Where，SqlSugar 不保证还会自动拼主键条件；
        // 「还没结案」这一条防止心跳与每日任务同时结案时重复计数。
        return await db.Updateable(alert)
            .UpdateColumns(item => new { item.ClosedAtUtc, item.UpdatedAt, item.UpdatedBy })
            .Where(item => item.Id == id && item.ClosedAtUtc == null)
            .ExecuteCommandAsync();
    }

    /// <summary>
    /// 未结告警，按设备分组（级别降序、开始时间降序）。deviceRowId 为 null 时取全部平板。
    /// 告警表读不出来（例如迁移还没跑）时只记日志、按没有告警返回，不拖垮整个设备列表。
    /// </summary>
    private async Task<Dictionary<Guid, List<DeviceAgentBatteryAlertDto>>> LoadOpenBatteryAlertsAsync(Guid? deviceRowId = null)
    {
        try
        {
            var rows = await db.Queryable<DeviceAgentBatteryAlert>()
                .Where(item => !item.IsDeleted && item.ClosedAtUtc == null)
                .WhereIF(deviceRowId is not null, item => item.DeviceRowId == deviceRowId)
                .ToListAsync();
            return rows
                .GroupBy(item => item.DeviceRowId)
                .ToDictionary(
                    group => group.Key,
                    group => group.OrderByDescending(item => item.Severity)
                        .ThenByDescending(item => item.OpenedAtUtc)
                        .Select(ToBatteryAlertDto)
                        .ToList());
        }
        catch (Exception error) when (error is not OperationCanceledException)
        {
            logger.LogError(error, "设备管家电池告警读取失败");
            return new();
        }
    }

    /// <summary>估算健康度只看最近这么多天的每日汇总：太久没估出来的不显示，免得把旧电池的数当成现在的。</summary>
    internal const int BatteryHealthLookbackDays = 30;

    /// <summary>
    /// 每台平板近 30 天最近一份带估算容量的每日汇总，换算成健康度（机型标称见 <see cref="DeviceAgentBatteryRules.NominalCapacityMah"/>）。
    /// 汇总表读不出来时只记日志、按没有返回，不拖垮设备列表。
    /// </summary>
    private async Task<Dictionary<Guid, DeviceAgentBatteryHealthDto>> LoadBatteryHealthAsync(
        IReadOnlyCollection<DeviceAgentDevice> devices,
        DateTime now)
    {
        if (devices.Count == 0)
        {
            return new();
        }

        try
        {
            var since = DeviceAgentBatteryRules.SydneyToday(now).AddDays(-BatteryHealthLookbackDays)
                .ToDateTime(TimeOnly.MinValue, DateTimeKind.Unspecified);
            var ids = devices.Select(item => item.Id).ToList();
            var rows = await db.Queryable<DeviceAgentBatteryDaily>()
                .Where(item => item.StatDate >= since && item.EstimatedCapacityMah != null && ids.Contains(item.DeviceRowId))
                .ToListAsync();
            var models = devices.ToDictionary(item => item.Id, item => item.Model);
            return rows
                .GroupBy(item => item.DeviceRowId)
                .ToDictionary(
                    group => group.Key,
                    group =>
                    {
                        var latest = group.OrderByDescending(item => item.StatDate).First();
                        var estimate = latest.EstimatedCapacityMah!.Value;
                        var nominal = DeviceAgentBatteryRules.NominalCapacityMah(models.GetValueOrDefault(group.Key));
                        return new DeviceAgentBatteryHealthDto
                        {
                            EstimatedCapacityMah = estimate,
                            NominalCapacityMah = nominal,
                            HealthPercent = DeviceAgentBatteryRules.HealthPercent(estimate, nominal),
                            StatDate = latest.StatDate.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
                        };
                    });
        }
        catch (Exception error) when (error is not OperationCanceledException)
        {
            logger.LogError(error, "设备管家电池估算健康度读取失败");
            return new();
        }
    }

    internal static DeviceAgentBatteryAlertDto ToBatteryAlertDto(DeviceAgentBatteryAlert alert) => new()
    {
        Id = alert.Id,
        AlertType = alert.AlertType,
        Severity = alert.Severity,
        OpenedAtUtc = AsUtc(alert.OpenedAtUtc),
        LastSeenAtUtc = AsUtc(alert.LastSeenAtUtc),
        ClosedAtUtc = alert.ClosedAtUtc is { } closedAt ? AsUtc(closedAt) : null,
        Detail = alert.Detail,
    };

    // ---------------------------------------------------------------- 管理端：曲线与告警

    public async Task<ApiResponse<DeviceAgentBatteryHistoryDto>> GetBatteryHistoryAsync(string? deviceId, int? days)
    {
        // 只认 1 / 7 / 30，其它值按 1（契约第 5 节）。
        var range = days is 7 or 30 ? days.Value : 1;
        var normalizedId = deviceId?.Trim().ToLowerInvariant();
        if (!DeviceAgentCredentials.IsDeviceIdShapeValid(normalizedId))
        {
            return Fail<DeviceAgentBatteryHistoryDto>("没有这台设备", DeviceAgentErrorCodes.DeviceNotFound);
        }

        var device = await db.Queryable<DeviceAgentDevice>()
            .FirstAsync(item => !item.IsDeleted && item.DeviceId == normalizedId);
        if (device is null)
        {
            return Fail<DeviceAgentBatteryHistoryDto>("没有这台设备", DeviceAgentErrorCodes.DeviceNotFound);
        }

        var now = UtcNow;
        var samples = new List<DeviceAgentBatterySample>();
        if (range <= 7)
        {
            var since = now.AddDays(-range);
            samples = await db.Queryable<DeviceAgentBatterySample>()
                .Where(item => item.DeviceRowId == device.Id && item.SampledAtUtc >= since)
                .OrderBy(item => item.SampledAtUtc)
                .OrderBy(item => item.Seq)
                .Take(range * 24 * 60)
                .ToListAsync();
        }

        var today = DeviceAgentBatteryRules.SydneyToday(now);
        var firstDay = today.AddDays(-range).ToDateTime(TimeOnly.MinValue, DateTimeKind.Unspecified);
        var todayColumn = today.ToDateTime(TimeOnly.MinValue, DateTimeKind.Unspecified);
        var daily = await db.Queryable<DeviceAgentBatteryDaily>()
            .Where(item => item.DeviceRowId == device.Id && item.StatDate >= firstDay && item.StatDate < todayColumn)
            .OrderBy(item => item.StatDate)
            .ToListAsync();

        var closedSince = now.AddDays(-DeviceAgentBatteryRules.HistoryAlertDays);
        var alerts = await db.Queryable<DeviceAgentBatteryAlert>()
            .Where(item => !item.IsDeleted
                && item.DeviceRowId == device.Id
                && (item.ClosedAtUtc == null || item.ClosedAtUtc >= closedSince))
            .OrderBy(item => item.OpenedAtUtc, OrderByType.Desc)
            .Take(200)
            .ToListAsync();

        return ApiResponse<DeviceAgentBatteryHistoryDto>.OK(new DeviceAgentBatteryHistoryDto
        {
            DeviceId = device.DeviceId,
            StoreCode = device.StoreCode,
            Days = range,
            LastHeartbeatAtUtc = device.LastHeartbeatAtUtc is { } heartbeatAt ? AsUtc(heartbeatAt) : null,
            Samples = samples.Select(item => new DeviceAgentBatterySampleDto
            {
                SampledAtUtc = AsUtc(item.SampledAtUtc),
                Level = item.Level,
                Status = item.Status,
                Plugged = item.Plugged,
                TemperatureDeciC = item.TemperatureDeciC,
                VoltageMv = item.VoltageMv,
                Health = item.Health,
                ChargingState = item.ChargingState,
                ThermalStatus = item.ThermalStatus,
            }).ToList(),
            Daily = daily.Select(item => new DeviceAgentBatteryDailyDto
            {
                StatDate = item.StatDate.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
                SampleCount = item.SampleCount,
                PluggedMinutes = item.PluggedMinutes,
                MinLevel = item.MinLevel,
                MaxLevel = item.MaxLevel,
                MaxTemperatureDeciC = item.MaxTemperatureDeciC,
                AvgTemperatureDeciC = item.AvgTemperatureDeciC,
                MinutesAtOrAbove42C = item.MinutesAtOrAbove42C,
                MinutesAtOrAbove45C = item.MinutesAtOrAbove45C,
                PluggedNotChargingMinutes = item.PluggedNotChargingMinutes,
                MaxPluggedDropIn60Min = item.MaxPluggedDropIn60Min,
                LastHealth = item.LastHealth,
                LastCycleCount = item.LastCycleCount,
                MaxThermalStatus = item.MaxThermalStatus,
                EstimatedCapacityMah = item.EstimatedCapacityMah,
            }).ToList(),
            Alerts = alerts.Select(ToBatteryAlertDto).ToList(),
        });
    }

    // ---------------------------------------------------------------- 每日任务

    /// <summary>
    /// 每日任务（悉尼时间 04:10 起由 DeviceAgentBatteryDailyWorker 调）：
    /// 1. 重算最近 3 个悉尼日的每日汇总（样本最晚可能晚 3 天才补报）；「昨天」那一行记上最近心跳里的循环次数与估算满电容量；
    /// 2. 跑长期类规则（长期发热、循环次数；阈值读策略页）；长期发热先算「同店所有平板都发热」的日子写进证据；
    ///    吊销的平板未结告警一律结案；
    /// 3. 实时类告警 24 小时没再成立的结案；
    /// 4. 清理：样本 30 天、每日汇总 400 天、已结案告警 1 年，顺带清所有平板 90 天前的位置记录。
    /// 可重复执行：同一天跑两次结果一样。长期类告警不即时推送，进 8 点汇总。
    /// </summary>
    public async Task<DeviceAgentBatteryDailyResult> RunBatteryDailyAsync(CancellationToken cancellationToken)
    {
        var now = UtcNow;
        var today = DeviceAgentBatteryRules.SydneyToday(now);
        var thresholds = (await LoadBatteryPolicyAsync()).Thresholds;
        var devices = await db.Queryable<DeviceAgentDevice>().Where(item => !item.IsDeleted).ToListAsync();
        var dailyRows = 0;
        var raised = 0;
        var closed = 0;
        var cycleCounts = new Dictionary<Guid, int?>();
        foreach (var device in devices)
        {
            cancellationToken.ThrowIfCancellationRequested();
            var cycleCount = DeviceAgentBatteryRules.ReadCycleCount(device.LastHeartbeatJson);
            cycleCounts[device.Id] = cycleCount;
            // 估算满电容量同循环次数：只随当前状态报，记到「昨天」（每日任务凌晨跑，平板通常插着电、电量满，正好满足估算条件）。
            var estimate = DeviceAgentBatteryRules.EstimateCapacityMah(device.LastHeartbeatJson, device.LastHeartbeatAtUtc, now);
            for (var offset = DeviceAgentBatteryRules.DailyRecomputeDays; offset >= 1; offset--)
            {
                var yesterday = offset == 1;
                dailyRows += await RecomputeDailyAsync(
                    device,
                    today.AddDays(-offset),
                    yesterday ? cycleCount : null,
                    yesterday ? estimate : null,
                    now);
            }

            if (device.RevokedAtUtc is not null)
            {
                // 吊销后不会再有心跳，开着的告警没人能结案：一律结掉。
                var stillOpen = await db.Queryable<DeviceAgentBatteryAlert>()
                    .Where(item => !item.IsDeleted && item.DeviceRowId == device.Id && item.ClosedAtUtc == null)
                    .ToListAsync();
                foreach (var alert in stillOpen)
                {
                    closed += await CloseBatteryAlertAsync(alert, now, BatteryDailyActor);
                }
            }
        }

        // 长期规则要看同店其它平板（同店同日都发热 → 可能是门店环境），所以等所有平板的汇总都重算完再统一判。
        var active = devices.Where(item => item.RevokedAtUtc is null).ToList();
        var activeIds = active.Select(item => item.Id).ToHashSet();
        var storeOf = active.ToDictionary(item => item.Id, item => item.StoreCode);
        var weekStart = today.AddDays(-DeviceAgentBatteryRules.ChronicHeatWindowDays).ToDateTime(TimeOnly.MinValue, DateTimeKind.Unspecified);
        var todayColumn = today.ToDateTime(TimeOnly.MinValue, DateTimeKind.Unspecified);
        var weekRows = (await db.Queryable<DeviceAgentBatteryDaily>()
                .Where(item => item.StatDate >= weekStart && item.StatDate < todayColumn)
                .ToListAsync())
            .Where(item => activeIds.Contains(item.DeviceRowId))
            .ToList();
        var storeWide = DeviceAgentBatteryRules.StoreWideHotDates(
            weekRows.Select(item => (storeOf[item.DeviceRowId], item)),
            thresholds);
        var weekByDevice = weekRows.GroupBy(item => item.DeviceRowId).ToDictionary(group => group.Key, group => group.ToList());
        foreach (var device in active)
        {
            cancellationToken.ThrowIfCancellationRequested();
            var (r, c, _) = await ApplyBatteryVerdictsAsync(
                device,
                [
                    DeviceAgentBatteryRules.EvaluateChronicHeat(
                        weekByDevice.GetValueOrDefault(device.Id) ?? [],
                        thresholds,
                        storeWide.GetValueOrDefault(device.StoreCode)),
                    DeviceAgentBatteryRules.EvaluateCycleCount(cycleCounts.GetValueOrDefault(device.Id), thresholds),
                ],
                now,
                BatteryDailyActor);
            raised += r;
            closed += c;
        }

        // 实时类告警：既没再成立、也没等到结案条件（例如一直没再插电、平板离线了），24 小时后结案。
        var staleBefore = now - DeviceAgentBatteryRules.StaleAlertAfter;
        var realtimeTypes = DeviceAgentBatteryAlertTypes.Realtime.ToList();
        var stale = await db.Queryable<DeviceAgentBatteryAlert>()
            .Where(item => !item.IsDeleted
                && item.ClosedAtUtc == null
                && item.LastSeenAtUtc < staleBefore
                && realtimeTypes.Contains(item.AlertType))
            .ToListAsync();
        foreach (var alert in stale)
        {
            closed += await CloseBatteryAlertAsync(alert, now, BatteryDailyActor);
        }

        var sampleCutoff = now.AddDays(-DeviceAgentBatteryRules.SampleRetentionDays);
        var dailyCutoff = today.AddDays(-DeviceAgentBatteryRules.DailyRetentionDays).ToDateTime(TimeOnly.MinValue, DateTimeKind.Unspecified);
        var alertCutoff = now.AddDays(-DeviceAgentBatteryRules.ClosedAlertRetentionDays);
        var locationCutoff = now.AddDays(-DeviceAgentLocationRules.RetentionDays);
        var samplesPurged = await PurgeAsync<DeviceAgentBatterySample>(
            item => item.SampledAtUtc < sampleCutoff, "DeviceAgentBatterySample", "SampledAtUtc", sampleCutoff, cancellationToken);
        var dailyPurged = await PurgeAsync<DeviceAgentBatteryDaily>(
            item => item.StatDate < dailyCutoff, "DeviceAgentBatteryDaily", "StatDate", dailyCutoff, cancellationToken);
        var alertsPurged = await PurgeAsync<DeviceAgentBatteryAlert>(
            item => item.ClosedAtUtc != null && item.ClosedAtUtc < alertCutoff, "DeviceAgentBatteryAlert", "ClosedAtUtc", alertCutoff, cancellationToken);
        // 位置表原来只在写入时删「这一台」的旧行，吊销或恢复出厂后不再写入的平板旧行一直留着；这里按全表补上。
        // 丢失案件的位置不按 90 天删：案件开着时不删，结案满 90 天由下面那一步整案删。
        var locationsPurged = await PurgeAsync<DeviceAgentLocation>(
            item => item.ReceivedAtUtc < locationCutoff && item.LostCaseId == null,
            "DeviceAgentLocation",
            "ReceivedAtUtc",
            locationCutoff,
            cancellationToken,
            extraCondition: "AND [LostCaseId] IS NULL");
        locationsPurged += await PurgeLostCaseLocationsAsync(now, cancellationToken);

        return new DeviceAgentBatteryDailyResult(dailyRows, raised, closed, samplesPurged, dailyPurged, alertsPurged, locationsPurged);
    }

    /// <summary>
    /// 重算一台平板一个悉尼日的汇总：先删后插。这一天没有样本就不动（不删已有的行）。返回写了几行。
    /// cycleCount / estimatedCapacityMah 为 null 时沿用这一行上次算的值（同一天跑两次、心跳这次不满足估算条件都不会把值抹掉）。
    /// </summary>
    private async Task<int> RecomputeDailyAsync(
        DeviceAgentDevice device,
        DateOnly date,
        int? cycleCount,
        int? estimatedCapacityMah,
        DateTime now)
    {
        var (startUtc, endUtc) = DeviceAgentBatteryRules.SydneyDayRange(date);
        var until = endUtc + DeviceAgentBatteryRules.GapTolerance;
        var samples = await db.Queryable<DeviceAgentBatterySample>()
            .Where(item => item.DeviceRowId == device.Id && item.SampledAtUtc >= startUtc && item.SampledAtUtc < until)
            .OrderBy(item => item.SampledAtUtc)
            .OrderBy(item => item.Seq)
            .ToListAsync();
        var column = date.ToDateTime(TimeOnly.MinValue, DateTimeKind.Unspecified);
        var previous = cycleCount is null || estimatedCapacityMah is null
            ? await db.Queryable<DeviceAgentBatteryDaily>().FirstAsync(item => item.DeviceRowId == device.Id && item.StatDate == column)
            : null;
        // 循环次数与估算容量只随当前状态报：只有「昨天」用心跳里的值，更早的日子沿用上次算的。
        var row = DeviceAgentBatteryRules.BuildDaily(device.Id, date, samples, cycleCount ?? previous?.LastCycleCount, now);
        if (row is null)
        {
            return 0;
        }

        row.EstimatedCapacityMah = estimatedCapacityMah ?? previous?.EstimatedCapacityMah;

        await db.Deleteable<DeviceAgentBatteryDaily>()
            .Where(item => item.DeviceRowId == device.Id && item.StatDate == column)
            .ExecuteCommandAsync();
        await db.Insertable(row).ExecuteCommandAsync();
        return 1;
    }

    /// <summary>
    /// 删 column &lt; cutoff 的行。SQL Server 上按批删（DELETE TOP），每批 5000 行，避免长事务；
    /// 其它库（单测用的 SQLite）一次删。表名、列名、extraCondition 都是代码里的常量，不来自外部输入；
    /// 传了 extraCondition 时 predicate 要写同样的条件，否则两种库删的不一样。
    /// </summary>
    private async Task<int> PurgeAsync<T>(
        Expression<Func<T, bool>> predicate,
        string table,
        string column,
        DateTime cutoff,
        CancellationToken cancellationToken,
        string extraCondition = "")
        where T : class, new()
    {
        if (db.CurrentConnectionConfig.DbType != DbType.SqlServer)
        {
            return await db.Deleteable<T>().Where(predicate).ExecuteCommandAsync();
        }

        var total = 0;
        while (true)
        {
            cancellationToken.ThrowIfCancellationRequested();
            var deleted = await db.Ado.ExecuteCommandAsync(
                $"DELETE TOP ({PurgeBatchSize}) FROM [dbo].[{table}] WHERE [{column}] < @cutoff {extraCondition}",
                new SugarParameter("@cutoff", cutoff));
            total += deleted;
            if (deleted < PurgeBatchSize)
            {
                return total;
            }
        }
    }
}

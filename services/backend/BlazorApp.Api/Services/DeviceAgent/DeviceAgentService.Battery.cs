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
/// 电池监控第 1 期的服务端：收心跳时存样本、跑实时规则；管理端的告警与曲线；每日汇总、长期规则与清理。
/// 规则本身在 <see cref="DeviceAgentBatteryRules"/>（纯函数）。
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
            var verdicts = DeviceAgentBatteryRules.EvaluateRealtime(recent, pluggedMax7d);
            await ApplyBatteryVerdictsAsync(device, verdicts, now, "device-agent");
        }
        catch (Exception error) when (error is not OperationCanceledException)
        {
            logger.LogError(error, "设备管家设备 {DeviceId} 的电池样本写入或判定失败", device.DeviceId);
        }
    }

    /// <summary>
    /// 把规则结论落到告警表：成立时没开着就新开、开着就更新最后出现时间（级别只升不降，证据换成最新的）；
    /// 已恢复时结案。同一台同一类同时只开一条。
    /// </summary>
    private async Task<(int Raised, int Closed)> ApplyBatteryVerdictsAsync(
        DeviceAgentDevice device,
        IReadOnlyList<DeviceAgentBatteryVerdict> verdicts,
        DateTime now,
        string actor)
    {
        var actionable = verdicts.Where(item => item.Kind != DeviceAgentBatteryVerdictKind.Keep).ToList();
        if (actionable.Count == 0)
        {
            return (0, 0);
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
                    await db.Insertable(new DeviceAgentBatteryAlert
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
                    }).ExecuteCommandAsync();
                    continue;
                }

                var alert = current[0];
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

        return (raised, closed);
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
            }).ToList(),
            Alerts = alerts.Select(ToBatteryAlertDto).ToList(),
        });
    }

    // ---------------------------------------------------------------- 每日任务

    /// <summary>
    /// 每日任务（悉尼时间 04:10 起由 DeviceAgentBatteryDailyWorker 调）：
    /// 1. 重算最近 3 个悉尼日的每日汇总（样本最晚可能晚 3 天才补报）；
    /// 2. 跑长期类规则（长期发热、循环次数）；吊销的平板未结告警一律结案；
    /// 3. 实时类告警 24 小时没再成立的结案；
    /// 4. 清理：样本 30 天、每日汇总 400 天、已结案告警 1 年，顺带清所有平板 90 天前的位置记录。
    /// 可重复执行：同一天跑两次结果一样。
    /// </summary>
    public async Task<DeviceAgentBatteryDailyResult> RunBatteryDailyAsync(CancellationToken cancellationToken)
    {
        var now = UtcNow;
        var today = DeviceAgentBatteryRules.SydneyToday(now);
        var devices = await db.Queryable<DeviceAgentDevice>().Where(item => !item.IsDeleted).ToListAsync();
        var dailyRows = 0;
        var raised = 0;
        var closed = 0;
        foreach (var device in devices)
        {
            cancellationToken.ThrowIfCancellationRequested();
            var cycleCount = DeviceAgentBatteryRules.ReadCycleCount(device.LastHeartbeatJson);
            for (var offset = DeviceAgentBatteryRules.DailyRecomputeDays; offset >= 1; offset--)
            {
                dailyRows += await RecomputeDailyAsync(device, today.AddDays(-offset), offset == 1 ? cycleCount : null, now);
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

                continue;
            }

            var weekStart = today.AddDays(-DeviceAgentBatteryRules.ChronicHeatWindowDays).ToDateTime(TimeOnly.MinValue, DateTimeKind.Unspecified);
            var todayColumn = today.ToDateTime(TimeOnly.MinValue, DateTimeKind.Unspecified);
            var week = await db.Queryable<DeviceAgentBatteryDaily>()
                .Where(item => item.DeviceRowId == device.Id && item.StatDate >= weekStart && item.StatDate < todayColumn)
                .ToListAsync();
            var (r, c) = await ApplyBatteryVerdictsAsync(
                device,
                [DeviceAgentBatteryRules.EvaluateChronicHeat(week), DeviceAgentBatteryRules.EvaluateCycleCount(cycleCount)],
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
        var locationsPurged = await PurgeAsync<DeviceAgentLocation>(
            item => item.ReceivedAtUtc < locationCutoff, "DeviceAgentLocation", "ReceivedAtUtc", locationCutoff, cancellationToken);

        return new DeviceAgentBatteryDailyResult(dailyRows, raised, closed, samplesPurged, dailyPurged, alertsPurged, locationsPurged);
    }

    /// <summary>重算一台平板一个悉尼日的汇总：先删后插。这一天没有样本就不动（不删已有的行）。返回写了几行。</summary>
    private async Task<int> RecomputeDailyAsync(DeviceAgentDevice device, DateOnly date, int? cycleCount, DateTime now)
    {
        var (startUtc, endUtc) = DeviceAgentBatteryRules.SydneyDayRange(date);
        var until = endUtc + DeviceAgentBatteryRules.GapTolerance;
        var samples = await db.Queryable<DeviceAgentBatterySample>()
            .Where(item => item.DeviceRowId == device.Id && item.SampledAtUtc >= startUtc && item.SampledAtUtc < until)
            .OrderBy(item => item.SampledAtUtc)
            .OrderBy(item => item.Seq)
            .ToListAsync();
        var column = date.ToDateTime(TimeOnly.MinValue, DateTimeKind.Unspecified);
        var previous = cycleCount is null
            ? await db.Queryable<DeviceAgentBatteryDaily>().FirstAsync(item => item.DeviceRowId == device.Id && item.StatDate == column)
            : null;
        // 循环次数只随当前状态报：只有「昨天」用心跳里的值，更早的日子沿用上次算的。
        var row = DeviceAgentBatteryRules.BuildDaily(device.Id, date, samples, cycleCount ?? previous?.LastCycleCount, now);
        if (row is null)
        {
            return 0;
        }

        await db.Deleteable<DeviceAgentBatteryDaily>()
            .Where(item => item.DeviceRowId == device.Id && item.StatDate == column)
            .ExecuteCommandAsync();
        await db.Insertable(row).ExecuteCommandAsync();
        return 1;
    }

    /// <summary>
    /// 删 column &lt; cutoff 的行。SQL Server 上按批删（DELETE TOP），每批 5000 行，避免长事务；
    /// 其它库（单测用的 SQLite）一次删。表名、列名都是代码里的常量，不来自外部输入。
    /// </summary>
    private async Task<int> PurgeAsync<T>(
        Expression<Func<T, bool>> predicate,
        string table,
        string column,
        DateTime cutoff,
        CancellationToken cancellationToken)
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
                $"DELETE TOP ({PurgeBatchSize}) FROM [dbo].[{table}] WHERE [{column}] < @cutoff",
                new SugarParameter("@cutoff", cutoff));
            total += deleted;
            if (deleted < PurgeBatchSize)
            {
                return total;
            }
        }
    }
}

using BlazorApp.Api.Services.Attendance;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;

namespace BlazorApp.Api.Services.React
{
    /// <summary>
    /// 迟到早退记录：一个班过完后按员工真正扫过的卡和当时的排班写一次，之后不改不删，供以后评判员工。
    /// 审核、补工时、修改计入工时、改排班都不影响它；后来怎么处理的在查询时另外算出来，不写进记录。
    /// </summary>
    public partial class AttendanceReactService
    {
        /// <summary>一周（周一到周日）小迟到或小早退满几次标「经常」。</summary>
        internal const int FrequentMinorLatenessCount = 3;
        private const int LatenessQueryMaxDays = 92;
        /// <summary>过完几天后才生成的算补算（正常当晚就写好）。</summary>
        private const int LatenessBackfillAfterDays = 3;

        /// <summary>员工自己扫的码：排除店长修正 / 补录的旧卡、系统自动下班卡和计入工时的虚拟卡。</summary>
        internal static bool IsEmployeeScan(AttendancePunch punch) =>
            !punch.IsDeleted
            && !punch.IsSystemAutoClockOut
            && string.IsNullOrWhiteSpace(punch.AdjustmentGuid)
            && punch.Source is not (ManualAdjustmentPunchSource or ManualEntryPunchSource or AutoClockOutSource);

        /// <summary>
        /// 一个班的迟到、早退（纯规则，便于单测）：只看第一张扫码是不是上班卡、最后一张是不是下班卡。
        /// 分钟向下取整，不满 1 分钟不记；在宽限以内（含正好等于）的是小迟到 / 小早退。
        /// </summary>
        internal static List<AttendanceLatenessRecord> BuildLatenessRecords(
            AttendanceSchedule schedule,
            IEnumerable<AttendancePunch> punches,
            AttendanceTimingRules rules)
        {
            var records = new List<AttendanceLatenessRecord>();
            var scans = punches
                .Where(item => IsEmployeeScan(item)
                    && string.Equals(item.ScheduleGuid, schedule.ScheduleGuid, StringComparison.OrdinalIgnoreCase))
                .OrderBy(item => item.PunchTimeUtc)
                .ThenBy(item => item.Id)
                .ToList();
            if (scans.Count == 0)
            {
                return records;
            }
            var start = schedule.WorkDate.Date.Add(schedule.StartTime);
            var end = ResolveScheduleWindowEnd(schedule);

            void Add(AttendancePunch punch, TimeSpan delta, int graceMinutes, bool isEarlyLeave)
            {
                var minutes = (int)Math.Floor(delta.TotalMinutes);
                if (minutes < 1)
                {
                    return;
                }
                records.Add(new AttendanceLatenessRecord
                {
                    StoreCode = schedule.StoreCode,
                    UserGuid = schedule.UserGuid,
                    ScheduleGuid = schedule.ScheduleGuid,
                    WorkDate = schedule.WorkDate.Date,
                    ScheduleStartLocal = start,
                    ScheduleEndLocal = end,
                    PunchGuid = punch.PunchGuid,
                    PunchTimeLocal = punch.PunchTimeLocal,
                    Minutes = minutes,
                    IsEarlyLeave = isEarlyLeave,
                    // 分界线与打卡异常审核一致：超过宽限才是正式的迟到 / 早退。
                    IsMinor = delta <= TimeSpan.FromMinutes(graceMinutes),
                });
            }

            if (scans[0].PunchType.Equals("ClockIn", StringComparison.OrdinalIgnoreCase))
            {
                Add(scans[0], scans[0].PunchTimeLocal - start, rules.LateGraceMinutes, isEarlyLeave: false);
            }
            if (scans[^1].PunchType.Equals("ClockOut", StringComparison.OrdinalIgnoreCase))
            {
                Add(scans[^1], end - scans[^1].PunchTimeLocal, rules.EarlyLeaveGraceMinutes, isEarlyLeave: true);
            }
            return records;
        }

        /// <summary>
        /// 这些班里该写但还没写的记录（只读）。punches 必须已包含这些班的打卡。
        /// 排班在那天过完之后才新建或修改的，且当时系统已经在记录：不再写，避免改排班凭空多出一条迟到。
        /// </summary>
        private async Task<List<AttendanceLatenessRecord>> BuildMissingLatenessRecordsAsync(
            IReadOnlyCollection<AttendanceSchedule> schedules,
            IReadOnlyCollection<AttendancePunch> punches,
            AttendanceTimingRuleBook timingBook)
        {
            var nowUtc = _timeProvider.GetUtcNow().UtcDateTime;
            var punchesBySchedule = punches
                .Where(item => item.ScheduleGuid != null)
                .ToLookup(item => item.ScheduleGuid!, StringComparer.OrdinalIgnoreCase);
            var timeZones = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            var expected = new List<(AttendanceLatenessRecord Record, AttendanceSchedule Schedule, DateTime ClosedAtUtc)>();
            foreach (var schedule in schedules)
            {
                if (schedule.WorkDate.Date < NoShowDetectionStartDate || !punchesBySchedule.Contains(schedule.ScheduleGuid))
                {
                    continue;
                }
                if (!timeZones.TryGetValue(schedule.StoreCode, out var timeZone))
                {
                    timeZone = await ResolveStoreTimeZoneAsync(schedule.StoreCode, null);
                    timeZones[schedule.StoreCode] = timeZone;
                }
                if (!IsWorkDayOver(schedule, ConvertUtcToStoreLocal(nowUtc, timeZone)))
                {
                    continue;
                }
                var closedAtUtc = ConvertStoreLocalToUtc(schedule.WorkDate.Date.AddDays(1), timeZone);
                expected.AddRange(BuildLatenessRecords(
                        schedule,
                        punchesBySchedule[schedule.ScheduleGuid],
                        timingBook.Resolve(schedule.StoreCode, schedule.WorkDate))
                    .Select(record => (record, schedule, closedAtUtc)));
            }
            if (expected.Count == 0)
            {
                return new List<AttendanceLatenessRecord>();
            }

            var scheduleGuids = expected.Select(item => item.Record.ScheduleGuid).Distinct().ToList();
            var existing = (await _db.Queryable<AttendanceLatenessRecord>()
                    .Where(item => scheduleGuids.Contains(item.ScheduleGuid))
                    .Select(item => new { item.ScheduleGuid, item.IsEarlyLeave })
                    .ToListAsync())
                .Select(item => (item.ScheduleGuid.ToUpperInvariant(), item.IsEarlyLeave))
                .ToHashSet();
            expected = expected
                .Where(item => !existing.Contains((item.Record.ScheduleGuid.ToUpperInvariant(), item.Record.IsEarlyLeave)))
                .ToList();
            DateTime? recordingSince = null;
            if (expected.Any(item => ScheduleChangedAt(item.Schedule) > item.ClosedAtUtc))
            {
                recordingSince = (await _db.Queryable<AttendanceLatenessRecord>()
                        .OrderBy(item => item.CreatedAtUtc)
                        .Take(1)
                        .ToListAsync())
                    .FirstOrDefault()?.CreatedAtUtc;
            }

            var missing = new List<AttendanceLatenessRecord>();
            foreach (var (record, schedule, closedAtUtc) in expected)
            {
                var changedAfterClose = ScheduleChangedAt(schedule) > closedAtUtc;
                if (changedAfterClose && recordingSince <= closedAtUtc)
                {
                    continue;
                }
                record.IsBackfilled = changedAfterClose || nowUtc - closedAtUtc > TimeSpan.FromDays(LatenessBackfillAfterDays);
                record.CreatedAtUtc = nowUtc;
                missing.Add(record);
            }
            return missing;
        }

        private static DateTime ScheduleChangedAt(AttendanceSchedule schedule) => schedule.UpdatedAt ?? schedule.CreatedAt;

        /// <summary>写入缺的迟到早退记录；在员工锁和事务内调用，同一个班同一种只会写一次。</summary>
        private async Task WriteLatenessRecordsAsync(
            IReadOnlyCollection<AttendanceSchedule> schedules,
            IReadOnlyCollection<AttendancePunch> punches,
            AttendanceTimingRuleBook timingBook)
        {
            var missing = await BuildMissingLatenessRecordsAsync(schedules, punches, timingBook);
            if (missing.Count > 0)
            {
                await _db.Insertable(missing).ExecuteCommandAsync();
            }
        }

        /// <summary>店长查本店的迟到早退记录和每周次数；没生成过的日期先补算。</summary>
        public async Task<ApiResponse<AttendanceLatenessReportDto>> GetManagedLatenessRecordsAsync(AttendanceLatenessQueryDto query)
        {
            if (string.IsNullOrWhiteSpace(query.StoreCode))
            {
                return ApiResponse<AttendanceLatenessReportDto>.Error("分店代码不能为空", "STORE_REQUIRED");
            }
            var storeCode = query.StoreCode.Trim();
            var access = await ResolveManagedStoreAccessAsync(storeCode);
            if (!access.Success)
            {
                return ApiResponse<AttendanceLatenessReportDto>.Error(access.Message, access.ErrorCode);
            }
            return await BuildLatenessReportAsync(storeCode, NormalizeOptional(query.UserGuid, 50), query.FromDate, query.ToDate);
        }

        /// <summary>员工看自己的迟到早退记录和每周次数（所有上过班的分店）。</summary>
        public async Task<ApiResponse<AttendanceLatenessReportDto>> GetMyLatenessRecordsAsync(AttendanceLatenessQueryDto query)
        {
            var userGuid = ResolveCurrentUserGuid();
            return string.IsNullOrWhiteSpace(userGuid)
                ? ApiResponse<AttendanceLatenessReportDto>.Error("无法识别当前员工", "USER_NOT_FOUND")
                : await BuildLatenessReportAsync(NormalizeOptional(query.StoreCode, 50), userGuid, query.FromDate, query.ToDate);
        }

        private async Task<ApiResponse<AttendanceLatenessReportDto>> BuildLatenessReportAsync(
            string? storeCode,
            string? userGuid,
            DateTime? fromDate,
            DateTime? toDate)
        {
            var nowUtc = _timeProvider.GetUtcNow().UtcDateTime;
            var today = ConvertUtcToStoreLocal(nowUtc, await ResolveStoreTimeZoneAsync(storeCode, null)).Date;
            var to = (toDate ?? today).Date;
            var from = (fromDate ?? GetWeekStart(to).AddDays(-21)).Date;
            if (from > to || (to - from).TotalDays >= LatenessQueryMaxDays)
            {
                return ApiResponse<AttendanceLatenessReportDto>.Error(
                    $"日期区间不正确，最多查 {LatenessQueryMaxDays} 天", "INVALID_DATE_RANGE");
            }
            // 每周次数按整周算，不受所选日期切断，否则「一周满 3 次」会因为筛选条件忽有忽无。
            var weekFrom = GetWeekStart(from);
            var weekUntil = GetWeekStart(to).AddDays(7);
            await BackfillLatenessRecordsAsync(storeCode, userGuid, weekFrom, weekUntil);

            var records = await _db.Queryable<AttendanceLatenessRecord>()
                .Where(item => item.WorkDate >= weekFrom && item.WorkDate < weekUntil)
                .WhereIF(!string.IsNullOrWhiteSpace(storeCode), item => item.StoreCode == storeCode)
                .WhereIF(!string.IsNullOrWhiteSpace(userGuid), item => item.UserGuid == userGuid)
                .ToListAsync();
            var names = await ResolveUserDisplayNamesAsync(records.Select(item => (string?)item.UserGuid));
            var storeCodes = records.Select(item => item.StoreCode).Distinct().ToList();
            var storeNames = storeCodes.Count == 0
                ? new Dictionary<string, string?>(StringComparer.OrdinalIgnoreCase)
                : (await _db.Queryable<Store>().Where(item => storeCodes.Contains(item.StoreCode)).ToListAsync())
                    .GroupBy(item => item.StoreCode, StringComparer.OrdinalIgnoreCase)
                    .ToDictionary(group => group.Key, group => (string?)group.First().StoreName, StringComparer.OrdinalIgnoreCase);
            var visible = records.Where(item => item.WorkDate.Date >= from && item.WorkDate.Date <= to).ToList();
            var outcomes = await ResolveLatenessOutcomesAsync(visible);

            var report = new AttendanceLatenessReportDto
            {
                FromDate = from,
                ToDate = to,
                FrequentMinorCount = FrequentMinorLatenessCount,
                Records = visible
                    .OrderByDescending(item => item.WorkDate)
                    .ThenBy(item => item.PunchTimeLocal)
                    .Select(item =>
                    {
                        var outcome = outcomes[item.RecordGuid];
                        return new AttendanceLatenessRecordDto
                        {
                            RecordGuid = item.RecordGuid,
                            StoreCode = item.StoreCode,
                            StoreName = storeNames.GetValueOrDefault(item.StoreCode),
                            UserGuid = item.UserGuid,
                            UserName = names.GetValueOrDefault(item.UserGuid),
                            WorkDate = item.WorkDate.Date,
                            ScheduleStart = item.ScheduleStartLocal.ToString("HH:mm"),
                            ScheduleEnd = item.ScheduleEndLocal.ToString("HH:mm"),
                            PunchTime = item.PunchTimeLocal.ToString("HH:mm"),
                            Minutes = item.Minutes,
                            IsEarlyLeave = item.IsEarlyLeave,
                            IsMinor = item.IsMinor,
                            IsBackfilled = item.IsBackfilled,
                            Outcome = outcome.Outcome,
                            CorrectionReason = outcome.Reason,
                            CorrectedByName = outcome.ByName,
                        };
                    })
                    .ToList(),
            };
            foreach (var group in records.GroupBy(item => (
                Store: item.StoreCode.ToUpperInvariant(),
                User: item.UserGuid.ToUpperInvariant(),
                Week: GetWeekStart(item.WorkDate))))
            {
                var first = group.First();
                (int Count, int Minutes) Tally(bool earlyLeave, bool minor)
                {
                    var rows = group.Where(item => item.IsEarlyLeave == earlyLeave && item.IsMinor == minor).ToList();
                    return (rows.Count, rows.Sum(item => item.Minutes));
                }
                var late = Tally(false, false);
                var earlyLeave = Tally(true, false);
                var minorLate = Tally(false, true);
                var minorEarlyLeave = Tally(true, true);
                report.Weeks.Add(new AttendanceLatenessWeekDto
                {
                    StoreCode = first.StoreCode,
                    StoreName = storeNames.GetValueOrDefault(first.StoreCode),
                    UserGuid = first.UserGuid,
                    UserName = names.GetValueOrDefault(first.UserGuid),
                    WeekStart = group.Key.Week,
                    LateCount = late.Count,
                    LateMinutes = late.Minutes,
                    EarlyLeaveCount = earlyLeave.Count,
                    EarlyLeaveMinutes = earlyLeave.Minutes,
                    MinorLateCount = minorLate.Count,
                    MinorLateMinutes = minorLate.Minutes,
                    MinorEarlyLeaveCount = minorEarlyLeave.Count,
                    MinorEarlyLeaveMinutes = minorEarlyLeave.Minutes,
                    IsFrequentMinorLate = minorLate.Count >= FrequentMinorLatenessCount,
                    IsFrequentMinorEarlyLeave = minorEarlyLeave.Count >= FrequentMinorLatenessCount,
                });
            }
            report.Weeks = report.Weeks
                .OrderByDescending(item => item.WeekStart)
                .ThenBy(item => item.UserName, StringComparer.OrdinalIgnoreCase)
                .ToList();
            return ApiResponse<AttendanceLatenessReportDto>.OK(report);
        }

        /// <summary>
        /// 查询前补齐这段日期的记录（上线前的班靠这里补算一次）。只写记录表，不生成任何审核卡；失败只记日志，照常返回已有的。
        /// </summary>
        private async Task BackfillLatenessRecordsAsync(string? storeCode, string? userGuid, DateTime from, DateTime until)
        {
            try
            {
                var start = Max(from, NoShowDetectionStartDate);
                var schedules = await _db.Queryable<AttendanceSchedule>()
                    .Where(item => !item.IsDeleted && item.Status == "Active" && item.WorkDate >= start && item.WorkDate < until)
                    .WhereIF(!string.IsNullOrWhiteSpace(storeCode), item => item.StoreCode == storeCode)
                    .WhereIF(!string.IsNullOrWhiteSpace(userGuid), item => item.UserGuid == userGuid)
                    .ToListAsync();
                if (schedules.Count == 0)
                {
                    return;
                }
                var timingBook = await LoadTimingRuleBookAsync(await GetOrCreateSettingsModelAsync());
                var punches = await LoadWorkTimePunchesAsync(_db, schedules.Select(item => item.ScheduleGuid).ToList());
                var missingUsers = (await BuildMissingLatenessRecordsAsync(schedules, punches, timingBook))
                    .Select(item => item.UserGuid)
                    .Distinct(StringComparer.OrdinalIgnoreCase)
                    .ToList();
                foreach (var missingUser in missingUsers)
                {
                    // 与后台任务用同一把员工锁：锁内再算一次，已经被它写好的就不会重复写。
                    var userSchedules = schedules
                        .Where(item => item.UserGuid.Equals(missingUser, StringComparison.OrdinalIgnoreCase))
                        .ToList();
                    var resource = AttendanceDailyMutationLock.BuildResource(missingUser, string.Empty, default);
                    await using var processLock = await AttendanceDailyMutationLock.AcquireProcessAsync(resource);
                    await _db.Ado.BeginTranAsync();
                    try
                    {
                        await AttendanceDailyMutationLock.AcquireDatabaseAsync(_db, resource);
                        await WriteLatenessRecordsAsync(userSchedules, punches, timingBook);
                        await _db.Ado.CommitTranAsync();
                    }
                    catch
                    {
                        await _db.Ado.RollbackTranAsync();
                        throw;
                    }
                }
            }
            catch (Exception exception)
            {
                _logger.LogWarning(
                    exception,
                    "补算迟到早退记录失败，照常返回已有记录: StoreCode={StoreCode}, From={From}",
                    storeCode,
                    from);
            }
        }

        /// <summary>
        /// 每条记录后来怎么处理的：Corrected 店长已更正（现在用的不是那张卡）/ MadeUp 已补工时 / Pending 待审核 / ByPunch 按打卡计算。
        /// </summary>
        private async Task<Dictionary<string, (string Outcome, string? Reason, string? ByName)>> ResolveLatenessOutcomesAsync(
            List<AttendanceLatenessRecord> records)
        {
            var result = new Dictionary<string, (string, string?, string?)>(StringComparer.OrdinalIgnoreCase);
            if (records.Count == 0)
            {
                return result;
            }
            var scheduleGuids = records.Select(item => item.ScheduleGuid).Distinct().ToList();
            var punchGuids = records.Select(item => item.PunchGuid).Distinct().ToList();
            var userGuids = records.Select(item => item.UserGuid).Distinct().ToList();
            var punches = (await LoadWorkTimePunchesAsync(_db, scheduleGuids))
                .ToLookup(item => item.ScheduleGuid!, StringComparer.OrdinalIgnoreCase);
            var pendingPunches = (await _db.Queryable<AttendanceApproval>()
                    .Where(item => !item.IsDeleted && item.SourceType == "Punch" && item.ReviewStatus == "Pending"
                        && punchGuids.Contains(item.SourceGuid))
                    .Select(item => item.SourceGuid)
                    .ToListAsync())
                .ToHashSet(StringComparer.OrdinalIgnoreCase);
            var makeups = await LoadMakeupApprovalsAsync(userGuids, includePending: false);
            var adjustmentGuids = punches.SelectMany(group => group)
                .Where(item => !string.IsNullOrWhiteSpace(item.AdjustmentGuid))
                .Select(item => item.AdjustmentGuid!)
                .Distinct()
                .ToList();
            var adjustments = adjustmentGuids.Count == 0
                ? new Dictionary<string, AttendancePunchAdjustment>(StringComparer.OrdinalIgnoreCase)
                : (await _db.Queryable<AttendancePunchAdjustment>()
                        .Where(item => adjustmentGuids.Contains(item.AdjustmentGuid))
                        .ToListAsync())
                    .ToDictionary(item => item.AdjustmentGuid, StringComparer.OrdinalIgnoreCase);
            var names = await ResolveUserDisplayNamesAsync(
                adjustments.Values.Select(item => item.ReviewedByUserGuid ?? item.RequestedByUserGuid));

            foreach (var record in records)
            {
                var effective = EffectivePunches(punches[record.ScheduleGuid]);
                var edge = record.IsEarlyLeave ? effective.LastOrDefault() : effective.FirstOrDefault();
                if (edge != null
                    && !edge.PunchGuid.Equals(record.PunchGuid, StringComparison.OrdinalIgnoreCase)
                    && adjustments.TryGetValue(edge.AdjustmentGuid ?? string.Empty, out var adjustment))
                {
                    result[record.RecordGuid] = (
                        "Corrected",
                        adjustment.Reason,
                        names.GetValueOrDefault(adjustment.ReviewedByUserGuid ?? adjustment.RequestedByUserGuid));
                    continue;
                }
                var madeUp = !record.IsMinor
                    && FindMakeup(makeups, record.UserGuid, record.StoreCode, record.WorkDate)?.ReviewStatus == "Approved";
                result[record.RecordGuid] = (
                    madeUp ? "MadeUp" : pendingPunches.Contains(record.PunchGuid) ? "Pending" : "ByPunch",
                    null,
                    null);
            }
            return result;
        }

        /// <summary>生效的打卡：去掉已被顶替的，按真实先后排序。</summary>
        internal static List<AttendancePunch> EffectivePunches(IEnumerable<AttendancePunch> punches)
        {
            var rows = punches.Where(item => !item.IsDeleted).ToList();
            var superseded = rows
                .Where(item => !string.IsNullOrWhiteSpace(item.SupersedesPunchGuid))
                .Select(item => item.SupersedesPunchGuid!)
                .ToHashSet(StringComparer.OrdinalIgnoreCase);
            return rows
                .Where(item => !superseded.Contains(item.PunchGuid))
                .OrderBy(item => item.PunchTimeUtc)
                .ThenBy(item => item.Id)
                .ToList();
        }
    }
}

using BlazorApp.Api.Services.Attendance;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;
using Microsoft.Extensions.Logging;

namespace BlazorApp.Api.Services.React
{
    /// <summary>
    /// 一天过完后的收尾：门店时区过了 00:00，前一天没下班卡的班生成「漏下班」审核卡、关掉忘记结束的用餐、
    /// 写迟到早退记录；周一 00:00 后再合计上一周的补工时。
    /// 以前这里会往打卡表补一张 24:00 的系统下班卡；现在打卡表只由员工扫码写入，不再补卡，旧的自动卡仍按漏下班处理。
    /// 由 AttendanceAutoClockOutWorker 定时调用，也可被测试直接调用；整体幂等，重复跑只处理还没处理过的班。
    /// </summary>
    public partial class AttendanceReactService
    {
        /// <summary>回看几天的排班：后台停机一两天后恢复，也能把漏掉的补上。</summary>
        internal const int DayCloseLookbackDays = 3;

        /// <summary>旧版系统自动下班卡的来源标记；只用来识别历史数据，不再生成。</summary>
        internal const string AutoClockOutSource = "SystemAutoClockOut";

        /// <summary>过完一天的收尾，返回本轮进入对账的排班数。单个员工失败只记日志，不影响其他员工。</summary>
        public async Task<int> RunDayCloseReconcileAsync(CancellationToken cancellationToken = default)
        {
            var settings = await GetOrCreateSettingsModelAsync();
            var nowUtc = _timeProvider.GetUtcNow().UtcDateTime;
            // 澳洲门店本地日期比 UTC 早一天开始；是否「过完」由 IsWorkDayOver 逐店精确判断。
            var from = nowUtc.Date.AddDays(-DayCloseLookbackDays);
            var until = nowUtc.Date.AddDays(1);
            var schedules = await _db.Queryable<AttendanceSchedule>()
                .Where(item =>
                    !item.IsDeleted
                    && item.Status == "Active"
                    && item.WorkDate >= from
                    && item.WorkDate < until)
                .ToListAsync();
            var (candidates, openUserGuids) = await FilterDayCloseCandidatesAsync(schedules, settings, nowUtc);
            var processed = 0;
            foreach (var userSchedules in candidates.GroupBy(item => item.UserGuid, StringComparer.OrdinalIgnoreCase))
            {
                cancellationToken.ThrowIfCancellationRequested();
                try
                {
                    await ReconcileDerivedApprovalsUnderEmployeeLocksAsync(userSchedules);
                    processed += userSchedules.Count();
                    if (openUserGuids.Contains(userSchedules.Key))
                    {
                        // 没打下班卡的人到了第二天就不算在班，让群聊重新判断对讲。
                        _chatPunchChangeNotifier?.NotifyPunchChanged(userSchedules.Key);
                    }
                }
                catch (Exception exception) when (exception is not OperationCanceledException)
                {
                    _logger.LogError(
                        exception,
                        "生成漏下班审核失败，下一轮重试: UserGuid={UserGuid}",
                        userSchedules.Key);
                }
            }

            // 周一 00:00 后合计上一周；平时没有变化时只读不写。
            var storeCodes = await _db.Queryable<AttendanceSchedule>()
                .Where(item => !item.IsDeleted && item.Status == "Active"
                    && item.WorkDate >= nowUtc.Date.AddDays(-14) && item.WorkDate < until)
                .Select(item => item.StoreCode)
                .Distinct()
                .ToListAsync();
            await ReconcileWeeklyMakeupsForStoresAsync(storeCodes, nowUtc.Date.AddDays(-7), nowUtc.Date);
            return processed;
        }

        /// <summary>
        /// 锁外预筛（只读）：这一天已过完，且漏下班还没有审核卡、或该写的迟到早退记录还没写的排班。
        /// 锁内还会重读再决定，这里只为少开事务。第二个返回值是没有下班卡的员工。
        /// </summary>
        private async Task<(List<AttendanceSchedule> Schedules, HashSet<string> OpenUserGuids)> FilterDayCloseCandidatesAsync(
            List<AttendanceSchedule> schedules,
            AttendanceSettings settings,
            DateTime nowUtc)
        {
            var openUserGuids = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var closed = new List<(AttendanceSchedule Schedule, DateTime NowLocal)>();
            foreach (var storeSchedules in schedules.GroupBy(item => item.StoreCode, StringComparer.OrdinalIgnoreCase))
            {
                var nowLocal = ConvertUtcToStoreLocal(nowUtc, await ResolveStoreTimeZoneAsync(storeSchedules.Key, null));
                closed.AddRange(storeSchedules
                    .Where(item => IsWorkDayOver(item, nowLocal))
                    .Select(item => (item, nowLocal)));
            }
            if (closed.Count == 0)
            {
                return (new List<AttendanceSchedule>(), openUserGuids);
            }

            var closedSchedules = closed.Select(item => item.Schedule).ToList();
            var scheduleGuids = closedSchedules.Select(item => item.ScheduleGuid).ToList();
            var punches = await LoadWorkTimePunchesAsync(_db, scheduleGuids);
            var punchesBySchedule = punches.ToLookup(item => item.ScheduleGuid!, StringComparer.OrdinalIgnoreCase);
            var handledGuids = (await _db.Queryable<AttendanceApproval>()
                    .Where(item => !item.IsDeleted
                        && item.SourceType == "MissingClockOut"
                        && item.ReviewStatus != "Cancelled"
                        && scheduleGuids.Contains(item.SourceGuid))
                    .Select(item => item.SourceGuid)
                    .ToListAsync())
                .ToHashSet(StringComparer.OrdinalIgnoreCase);
            var segmentLimitMap = await ResolveSegmentLimitMapAsync(closedSchedules);
            var timingBook = await LoadTimingRuleBookAsync(settings);
            var candidateGuids = (await BuildMissingLatenessRecordsAsync(closedSchedules, punches, timingBook))
                .Select(item => item.ScheduleGuid)
                .ToHashSet(StringComparer.OrdinalIgnoreCase);
            var reviewStarts = await LoadReviewStartDatesAsync();
            foreach (var (schedule, nowLocal) in closed)
            {
                // 早于分店审核起算日的班不生成漏下班卡；该写的迟到早退记录（上面已收进候选）照常写。
                if (handledGuids.Contains(schedule.ScheduleGuid)
                    || IsBeforeReviewStart(reviewStarts, schedule.StoreCode, schedule.WorkDate))
                {
                    continue;
                }
                var session = AttendanceWorkSessionCalculator.Calculate(
                    schedule,
                    punchesBySchedule[schedule.ScheduleGuid],
                    segmentLimitMap.GetValueOrDefault(schedule.UserGuid, ResolveEmployeeSegmentLimit(settings)),
                    nowLocal,
                    timingBook.Resolve(schedule.StoreCode, schedule.WorkDate),
                    settings.OvertimeThresholdMinutes);
                if (session.HasMissingClockOut)
                {
                    candidateGuids.Add(schedule.ScheduleGuid);
                    if (session.HasOpenSegment)
                    {
                        openUserGuids.Add(schedule.UserGuid);
                    }
                }
            }
            return (closedSchedules.Where(item => candidateGuids.Contains(item.ScheduleGuid)).ToList(), openUserGuids);
        }

        /// <summary>
        /// 这一天过完时关掉忘记结束的用餐：按零时长结束，不算一次用餐，也不挡住之后开始新的休息。
        /// 在员工锁和事务内调用。
        /// </summary>
        private async Task CloseOutWorkDayAsync(
            AttendanceSchedule schedule,
            AttendanceWorkSessionDto session,
            DateTime nowLocal)
        {
            if (!session.HasOpenSegment || !IsWorkDayOver(schedule, nowLocal))
            {
                return;
            }
            var openBreak = await _db.Queryable<AttendanceMealBreak>().FirstAsync(item =>
                item.UserGuid == schedule.UserGuid
                && item.ScheduleGuid == schedule.ScheduleGuid
                && item.EndUtc == null);
            if (openBreak != null)
            {
                openBreak.EndUtc = openBreak.StartUtc;
                await _db.Updateable(openBreak).ExecuteCommandAsync();
            }
        }
    }
}

using BlazorApp.Api.Services.Attendance;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;

namespace BlazorApp.Api.Services.React
{
    /// <summary>
    /// 整周补工时：一周（周一到周日）内超过宽限的迟到、早退，用同一家店同一周没算加班的早到、晚走补回来。
    /// 可用的要多于缺的才能补，缺多少补多少；不够或正好相等完全不补。下周一 00:00 生成审核卡，由店长批准。
    /// 每人每店每周只有一行审核卡（MakeupWeekStart 唯一），取消后又够了就复用同一行。
    /// </summary>
    public partial class AttendanceReactService
    {
        internal const string WeeklyMakeupSourceType = "WeeklyMakeup";

        /// <summary>从这一周（周一）起才合计补工时：更早的周按旧规则处理过，不追溯。</summary>
        internal static readonly DateTime WeeklyMakeupStartDate = new(2026, 12, 21);

        /// <summary>批准后因为打卡、加班变化而不够，退回待审的标记；这类卡保留给店长处理，不自动消失。</summary>
        internal const string MakeupRevertedRemark = "这一周的打卡或加班有变化，原来的批准已自动取消，请重新审核";
        private const string MakeupCancelledRemark = "整周合计后不需要补或不够补，待审已自动取消";

        internal enum MakeupAction { None, Open, Update, Revert, Cancel }

        /// <summary>可用的必须多于缺的；相等也不能补。</summary>
        internal static bool CanMakeUp(int shortMinutes, int availableMinutes) =>
            shortMinutes > 0 && availableMinutes > shortMinutes;

        /// <summary>按最新合计决定审核卡怎么变（纯规则，便于单测）；店长选过「不补」的不再动。</summary>
        internal static MakeupAction DecideMakeupAction(
            string? reviewStatus,
            int cardMinutes,
            bool wasReverted,
            int shortMinutes,
            int availableMinutes)
        {
            var enough = CanMakeUp(shortMinutes, availableMinutes);
            switch (reviewStatus)
            {
                case null:
                case "Cancelled":
                    return enough ? MakeupAction.Open : MakeupAction.None;
                case "Pending":
                    if (shortMinutes == 0 || (!enough && !wasReverted))
                    {
                        return MakeupAction.Cancel;
                    }
                    return cardMinutes == shortMinutes ? MakeupAction.None : MakeupAction.Update;
                case "Approved":
                    if (shortMinutes == 0)
                    {
                        return MakeupAction.Cancel;
                    }
                    if (!enough || shortMinutes > cardMinutes)
                    {
                        // 不够了，或要补的比批准过的还多：都得店长重新看过。
                        return MakeupAction.Revert;
                    }
                    return shortMinutes < cardMinutes ? MakeupAction.Update : MakeupAction.None;
                default:
                    return MakeupAction.None;
            }
        }

        /// <summary>早到、晚走里没被加班用掉的分钟：加班先从晚走扣，不够再从早到扣。</summary>
        internal static int AvailableMakeupMinutes(int earlyArrivalMinutes, int lateDepartureMinutes, int overtimeMinutes) =>
            Math.Max(0, earlyArrivalMinutes + lateDepartureMinutes - Math.Max(0, overtimeMinutes));

        private static bool IsMakeupWeekClosed(DateTime weekStart, DateTime nowLocal) =>
            nowLocal.Date >= weekStart.Date.AddDays(7);

        /// <summary>这些员工待审（可选）或已批准的补工时。</summary>
        private async Task<List<AttendanceApproval>> LoadMakeupApprovalsAsync(
            IReadOnlyCollection<string> userGuids,
            bool includePending)
        {
            if (userGuids.Count == 0)
            {
                return new List<AttendanceApproval>();
            }
            var users = userGuids.Distinct(StringComparer.OrdinalIgnoreCase).ToList();
            return await _db.Queryable<AttendanceApproval>()
                .Where(item => !item.IsDeleted && item.SourceType == WeeklyMakeupSourceType && item.MakeupWeekStart != null
                    && users.Contains(item.ApplicantUserGuid))
                .WhereIF(includePending, item => item.ReviewStatus == "Approved" || item.ReviewStatus == "Pending")
                .WhereIF(!includePending, item => item.ReviewStatus == "Approved")
                .ToListAsync();
        }

        private static AttendanceApproval? FindMakeup(
            IEnumerable<AttendanceApproval> rows,
            string userGuid,
            string storeCode,
            DateTime workDate) =>
            rows.FirstOrDefault(item =>
                item.ApplicantUserGuid.Equals(userGuid, StringComparison.OrdinalIgnoreCase)
                && item.StoreCode.Equals(storeCode, StringComparison.OrdinalIgnoreCase)
                && item.MakeupWeekStart!.Value.Date == GetWeekStart(workDate));

        /// <summary>把补的分钟按日期先后分到缺的那几天，合计不超过 totalMinutes。返回 排班 → 分钟。</summary>
        private static Dictionary<string, int> AllocateMakeupMinutes(IEnumerable<SchedulePayResult> weekPays, int totalMinutes)
        {
            var result = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
            var remaining = Math.Max(0, totalMinutes);
            foreach (var pay in weekPays
                .OrderBy(item => item.Schedule.WorkDate)
                .ThenBy(item => item.Schedule.StartTime))
            {
                var minutes = Math.Min(remaining, pay.MakeupCapMinutes);
                if (minutes > 0)
                {
                    result[pay.Schedule.ScheduleGuid] = minutes;
                    remaining -= minutes;
                }
            }
            return result;
        }

        /// <summary>
        /// 这些排班各自有多少已批准的补工时。补在哪天要看整周，所以会把那几周的排班整周取出来再分配；
        /// 绝大多数时候没有补工时，查一次审核表就返回。
        /// </summary>
        private async Task<Dictionary<string, int>> LoadMakeupMinutesByScheduleAsync(
            IReadOnlyCollection<AttendanceSchedule> schedules,
            AttendanceSettings settings,
            bool includePending)
        {
            var result = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
            var approvals = await LoadMakeupApprovalsAsync(schedules.Select(item => item.UserGuid).ToList(), includePending);
            var rows = schedules
                .Select(item => FindMakeup(approvals, item.UserGuid, item.StoreCode, item.WorkDate))
                .Where(item => item != null)
                .Select(item => item!)
                .DistinctBy(item => item.ApprovalGuid)
                .ToList();
            if (rows.Count == 0)
            {
                return result;
            }
            var users = rows.Select(item => item.ApplicantUserGuid).Distinct().ToList();
            var from = rows.Min(item => item.MakeupWeekStart!.Value.Date);
            var until = rows.Max(item => item.MakeupWeekStart!.Value.Date).AddDays(7);
            var weekSchedules = (await _db.Queryable<AttendanceSchedule>()
                    .Where(item => !item.IsDeleted && item.Status == "Active" && users.Contains(item.UserGuid)
                        && item.WorkDate >= from && item.WorkDate < until)
                    .ToListAsync())
                .Where(item => FindMakeup(rows, item.UserGuid, item.StoreCode, item.WorkDate) != null)
                .ToList();
            var pays = (await ComputeSchedulePayCoreAsync(weekSchedules, settings, includePending)).Values;
            foreach (var row in rows)
            {
                var weekPays = pays.Where(item =>
                    FindMakeup(new[] { row }, item.Schedule.UserGuid, item.Schedule.StoreCode, item.Schedule.WorkDate) != null);
                foreach (var (scheduleGuid, minutes) in AllocateMakeupMinutes(weekPays, row.MakeupMinutes ?? 0))
                {
                    result[scheduleGuid] = minutes;
                }
            }
            return result;
        }

        private async Task<List<AttendanceSchedule>> LoadMakeupWeekSchedulesAsync(
            string userGuid,
            string storeCode,
            DateTime weekStart)
        {
            var until = weekStart.AddDays(7);
            return await _db.Queryable<AttendanceSchedule>()
                .Where(item => !item.IsDeleted && item.Status == "Active"
                    && item.UserGuid == userGuid && item.StoreCode == storeCode
                    && item.WorkDate >= weekStart && item.WorkDate < until)
                .ToListAsync();
        }

        /// <summary>
        /// 按最新的打卡和加班重新合计一个员工一周，并据此生成、更新、取消或退回审核卡。
        /// 必须在员工锁和事务内调用；这周没过完、早于启用周或工时已提交时什么都不做。
        /// </summary>
        private async Task ReconcileWeeklyMakeupAsync(string userGuid, string storeCode, DateTime weekStart)
        {
            weekStart = weekStart.Date;
            // 周一早于分店审核起算日的那一周不合计：那一周前几天的迟到早退没有审核过，合计出来也不准。
            if (weekStart < WeeklyMakeupStartDate || await IsBeforeReviewStartAsync(storeCode, weekStart))
            {
                return;
            }
            var nowUtc = _timeProvider.GetUtcNow().UtcDateTime;
            var nowLocal = ConvertUtcToStoreLocal(nowUtc, await ResolveStoreTimeZoneAsync(storeCode, null));
            if (!IsMakeupWeekClosed(weekStart, nowLocal)
                || await IsPayPeriodLockedAsync(storeCode, weekStart, weekStart.AddDays(6)))
            {
                return;
            }
            var settings = await GetOrCreateSettingsModelAsync();
            var pays = (await ComputeSchedulePayCoreAsync(
                await LoadMakeupWeekSchedulesAsync(userGuid, storeCode, weekStart), settings, includePending: false)).Values;
            var shortMinutes = pays.Sum(item => item.ShortMinutes);
            var availableMinutes = pays.Sum(item => item.AvailableMinutes);
            var row = await _db.Queryable<AttendanceApproval>().FirstAsync(item =>
                !item.IsDeleted && item.SourceType == WeeklyMakeupSourceType && item.ApplicantUserGuid == userGuid
                && item.StoreCode == storeCode && item.MakeupWeekStart == weekStart);
            var action = DecideMakeupAction(
                row?.ReviewStatus,
                row?.MakeupMinutes ?? 0,
                row?.ReviewRemark == MakeupRevertedRemark,
                shortMinutes,
                availableMinutes);
            if (action == MakeupAction.None)
            {
                return;
            }
            var username = _currentUserService.GetCurrentUsername();
            if (row == null)
            {
                var approvalGuid = Guid.NewGuid().ToString();
                await _db.Insertable(new AttendanceApproval
                {
                    ApprovalGuid = approvalGuid,
                    SourceType = WeeklyMakeupSourceType,
                    // 没有对应的业务行，来源就是这张卡自己；每周一行由 MakeupWeekStart 的唯一索引保证。
                    SourceGuid = approvalGuid,
                    StoreCode = storeCode,
                    ApplicantUserGuid = userGuid,
                    MakeupWeekStart = weekStart,
                    MakeupMinutes = shortMinutes,
                    ReviewStatus = "Pending",
                    CreatedAt = nowUtc,
                    CreatedBy = username,
                }).ExecuteCommandAsync();
                return;
            }

            if (action is MakeupAction.Open or MakeupAction.Revert)
            {
                row.ReviewStatus = "Pending";
                row.ReviewRemark = action == MakeupAction.Revert ? MakeupRevertedRemark : null;
                row.ReviewerUserGuid = null;
                row.ReviewedAt = null;
                row.IsSelfReview = false;
            }
            else if (action == MakeupAction.Cancel)
            {
                row.ReviewStatus = "Cancelled";
                row.ReviewRemark = MakeupCancelledRemark;
                row.ReviewerUserGuid = "system";
                row.ReviewedAt = nowUtc;
            }
            if (action != MakeupAction.Cancel)
            {
                row.MakeupMinutes = shortMinutes;
            }
            row.UpdatedAt = nowUtc;
            row.UpdatedBy = username;
            await _db.Updateable(row).ExecuteCommandAsync();
        }

        /// <summary>
        /// 给这些分店在 [from, to] 内已经过完的周补合计。先只读算一遍，只有审核卡需要变的员工才加锁写入。
        /// 单个员工失败只记日志。
        /// </summary>
        private async Task ReconcileWeeklyMakeupsForStoresAsync(
            IReadOnlyCollection<string> storeCodes,
            DateTime from,
            DateTime to)
        {
            if (storeCodes.Count == 0)
            {
                return;
            }
            var nowUtc = _timeProvider.GetUtcNow().UtcDateTime;
            var openStores = new Dictionary<string, DateTime>(StringComparer.OrdinalIgnoreCase);
            foreach (var storeCode in storeCodes.Distinct(StringComparer.OrdinalIgnoreCase))
            {
                openStores[storeCode] = ConvertUtcToStoreLocal(nowUtc, await ResolveStoreTimeZoneAsync(storeCode, null));
            }
            var reviewStarts = await LoadReviewStartDatesAsync();
            for (var weekStart = Max(WeeklyMakeupStartDate, GetWeekStart(from)); weekStart <= to.Date; weekStart = weekStart.AddDays(7))
            {
                var week = weekStart;
                var closedStores = openStores.Where(item => IsMakeupWeekClosed(week, item.Value)).Select(item => item.Key).ToList();
                if (closedStores.Count == 0)
                {
                    break;
                }
                // 早于分店审核起算日的周不合计。这里不能 break：后面的周可能已经过了起算日。
                closedStores = closedStores.Where(item => !IsBeforeReviewStart(reviewStarts, item, week)).ToList();
                if (closedStores.Count == 0)
                {
                    continue;
                }
                foreach (var (userGuid, storeCode) in await FindStaleMakeupsAsync(closedStores, week))
                {
                    try
                    {
                        var resource = AttendanceDailyMutationLock.BuildResource(userGuid, storeCode, week);
                        await using var processLock = await AttendanceDailyMutationLock.AcquireProcessAsync(resource);
                        await _db.Ado.BeginTranAsync();
                        try
                        {
                            await AttendanceDailyMutationLock.AcquireDatabaseAsync(_db, resource);
                            await ReconcileWeeklyMakeupAsync(userGuid, storeCode, week);
                            await _db.Ado.CommitTranAsync();
                        }
                        catch
                        {
                            await _db.Ado.RollbackTranAsync();
                            throw;
                        }
                    }
                    catch (Exception exception)
                    {
                        _logger.LogError(
                            exception,
                            "合计整周补工时失败，下一轮重试: StoreCode={StoreCode}, UserGuid={UserGuid}, WeekStart={WeekStart:yyyy-MM-dd}",
                            storeCode,
                            userGuid,
                            week);
                    }
                }
            }
        }

        /// <summary>只读预筛：这一周哪些员工的审核卡和最新合计对不上。</summary>
        private async Task<List<(string UserGuid, string StoreCode)>> FindStaleMakeupsAsync(List<string> storeCodes, DateTime weekStart)
        {
            var until = weekStart.AddDays(7);
            var schedules = await _db.Queryable<AttendanceSchedule>()
                .Where(item => !item.IsDeleted && item.Status == "Active" && storeCodes.Contains(item.StoreCode)
                    && item.WorkDate >= weekStart && item.WorkDate < until)
                .ToListAsync();
            var rows = await _db.Queryable<AttendanceApproval>()
                .Where(item => !item.IsDeleted && item.SourceType == WeeklyMakeupSourceType && item.MakeupWeekStart == weekStart
                    && storeCodes.Contains(item.StoreCode))
                .ToListAsync();
            var pays = await ComputeSchedulePayCoreAsync(schedules, await GetOrCreateSettingsModelAsync(), includePending: false);
            var totals = pays.Values
                .GroupBy(item => (User: item.Schedule.UserGuid.ToUpperInvariant(), Store: item.Schedule.StoreCode.ToUpperInvariant()))
                .ToDictionary(group => group.Key, group => (
                    group.First().Schedule.UserGuid,
                    group.First().Schedule.StoreCode,
                    Short: group.Sum(item => item.ShortMinutes),
                    Available: group.Sum(item => item.AvailableMinutes)));
            var rowMap = rows.ToDictionary(item => (User: item.ApplicantUserGuid.ToUpperInvariant(), Store: item.StoreCode.ToUpperInvariant()));
            var stale = new List<(string UserGuid, string StoreCode)>();
            foreach (var key in totals.Keys.Union(rowMap.Keys))
            {
                var hasTotal = totals.TryGetValue(key, out var total);
                rowMap.TryGetValue(key, out var row);
                var action = DecideMakeupAction(
                    row?.ReviewStatus,
                    row?.MakeupMinutes ?? 0,
                    row?.ReviewRemark == MakeupRevertedRemark,
                    hasTotal ? total.Short : 0,
                    hasTotal ? total.Available : 0);
                if (action != MakeupAction.None)
                {
                    stale.Add(hasTotal ? (total.UserGuid, total.StoreCode) : (row!.ApplicantUserGuid, row.StoreCode));
                }
            }
            return stale;
        }

        /// <summary>这一周没处理完的打卡异常、漏下班、缺勤、补卡申请：每处理一张合计都会变，清零前不能批准补工时。</summary>
        private async Task<List<AttendanceMakeupBlockerDto>> LoadMakeupBlockersAsync(string userGuid, string storeCode, DateTime weekStart)
        {
            var pending = (await _db.Queryable<AttendanceApproval>()
                    .Where(item => !item.IsDeleted && item.ReviewStatus == "Pending"
                        && item.ApplicantUserGuid == userGuid && item.StoreCode == storeCode)
                    .ToListAsync())
                .Where(item => item.SourceType is "Punch" or "MissingClockOut" or "PunchAdjustment" or NoShowSourceType)
                .ToList();
            var ranges = await ResolveApprovalDateRangesAsync(pending);
            return pending
                .Where(item => ranges.TryGetValue(item.ApprovalGuid, out var range)
                    && range.From >= weekStart && range.From < weekStart.AddDays(7))
                .Select(item => new AttendanceMakeupBlockerDto
                {
                    ApprovalGuid = item.ApprovalGuid,
                    SourceType = item.SourceType,
                    WorkDate = ranges[item.ApprovalGuid].From,
                })
                .OrderBy(item => item.WorkDate)
                .ToList();
        }

        /// <summary>批准前在锁内重新合计；返回 null 表示可以批准。返回错误时卡上的分钟可能已更新，调用方要提交事务。</summary>
        private async Task<ApiResponse<AttendanceApprovalDto>?> ValidateWeeklyMakeupApprovalAsync(AttendanceApproval model)
        {
            var weekStart = model.MakeupWeekStart!.Value.Date;
            var blockers = await LoadMakeupBlockersAsync(model.ApplicantUserGuid, model.StoreCode, weekStart);
            if (blockers.Count > 0)
            {
                return ApiResponse<AttendanceApprovalDto>.Error(
                    $"这一周还有 {blockers.Count} 项打卡异常、漏下班或缺勤没处理，先处理完再批准补工时",
                    "MAKEUP_BLOCKED");
            }
            await ReconcileWeeklyMakeupAsync(model.ApplicantUserGuid, model.StoreCode, weekStart);
            var latest = await _db.Queryable<AttendanceApproval>().FirstAsync(item => item.ApprovalGuid == model.ApprovalGuid);
            if (latest.ReviewStatus != "Pending" || latest.MakeupMinutes != model.MakeupMinutes)
            {
                return ApiResponse<AttendanceApprovalDto>.Error(
                    "这一周的合计刚刚有变化，请核对新的分钟数后再批准",
                    "MAKEUP_CHANGED");
            }
            var pays = (await ComputeSchedulePayCoreAsync(
                await LoadMakeupWeekSchedulesAsync(model.ApplicantUserGuid, model.StoreCode, weekStart),
                await GetOrCreateSettingsModelAsync(),
                includePending: false)).Values;
            return CanMakeUp(pays.Sum(item => item.ShortMinutes), pays.Sum(item => item.AvailableMinutes))
                ? null
                : ApiResponse<AttendanceApprovalDto>.Error(
                    "早到、晚走的时间不够补，只能选「不补，按打卡计算」",
                    "MAKEUP_NOT_ENOUGH");
        }

        /// <summary>改动一个班之后，这一周已批准的补工时会不会失效；返回会失效的分钟，不受影响为 0。</summary>
        private async Task<int> EstimateMakeupLossAsync(
            AttendanceSchedule schedule,
            Func<SchedulePayResult, (int Short, int Available)> changed,
            AttendanceSettings settings)
        {
            var row = FindMakeup(
                await LoadMakeupApprovalsAsync(new[] { schedule.UserGuid }, includePending: false),
                schedule.UserGuid, schedule.StoreCode, schedule.WorkDate);
            if (row == null)
            {
                return 0;
            }
            var pays = (await ComputeSchedulePayCoreAsync(
                await LoadMakeupWeekSchedulesAsync(row.ApplicantUserGuid, row.StoreCode, row.MakeupWeekStart!.Value.Date),
                settings,
                includePending: false)).Values;
            var totals = pays
                .Select(item => item.Schedule.ScheduleGuid.Equals(schedule.ScheduleGuid, StringComparison.OrdinalIgnoreCase)
                    ? changed(item)
                    : (Short: item.ShortMinutes, Available: item.AvailableMinutes))
                .ToList();
            var minutes = row.MakeupMinutes ?? 0;
            var action = DecideMakeupAction(
                row.ReviewStatus, minutes, false, totals.Sum(item => item.Short), totals.Sum(item => item.Available));
            return action == MakeupAction.Revert ? minutes : 0;
        }

        /// <summary>店长看本店每周补工时合计：只列这一周有迟到或早退、或生成过审核卡的员工。</summary>
        public async Task<ApiResponse<List<AttendanceWeeklyMakeupDto>>> GetManagedWeeklyMakeupsAsync(AttendanceWeeklyMakeupQueryDto query)
        {
            if (string.IsNullOrWhiteSpace(query.StoreCode))
            {
                return ApiResponse<List<AttendanceWeeklyMakeupDto>>.Error("分店代码不能为空", "STORE_REQUIRED");
            }
            var storeCode = query.StoreCode.Trim();
            var access = await ResolveManagedStoreAccessAsync(storeCode);
            return access.Success
                ? await BuildWeeklyMakeupsAsync(query, storeCode, NormalizeOptional(query.UserGuid, 50), includeAll: false)
                : ApiResponse<List<AttendanceWeeklyMakeupDto>>.Error(access.Message, access.ErrorCode);
        }

        /// <summary>员工看自己的补工时进度；没有迟到早退的周也返回，页面自己决定显不显示。</summary>
        public async Task<ApiResponse<List<AttendanceWeeklyMakeupDto>>> GetMyWeeklyMakeupsAsync(AttendanceWeeklyMakeupQueryDto query)
        {
            var userGuid = ResolveCurrentUserGuid();
            return string.IsNullOrWhiteSpace(userGuid)
                ? ApiResponse<List<AttendanceWeeklyMakeupDto>>.Error("无法识别当前员工", "USER_NOT_FOUND")
                : await BuildWeeklyMakeupsAsync(query, NormalizeOptional(query.StoreCode, 50), userGuid, includeAll: true);
        }

        private async Task<ApiResponse<List<AttendanceWeeklyMakeupDto>>> BuildWeeklyMakeupsAsync(
            AttendanceWeeklyMakeupQueryDto query,
            string? storeCode,
            string? userGuid,
            bool includeAll)
        {
            var nowUtc = _timeProvider.GetUtcNow().UtcDateTime;
            var firstWeek = GetWeekStart(query.WeekStart?.Date
                ?? ConvertUtcToStoreLocal(nowUtc, await ResolveStoreTimeZoneAsync(storeCode, null)).Date);
            var until = firstWeek.AddDays(Math.Clamp(query.Weeks ?? 1, 1, 2) * 7);
            var schedules = await _db.Queryable<AttendanceSchedule>()
                .Where(item => !item.IsDeleted && item.Status == "Active" && item.WorkDate >= firstWeek && item.WorkDate < until)
                .WhereIF(!string.IsNullOrWhiteSpace(storeCode), item => item.StoreCode == storeCode)
                .WhereIF(!string.IsNullOrWhiteSpace(userGuid), item => item.UserGuid == userGuid)
                .ToListAsync();
            var approvals = await _db.Queryable<AttendanceApproval>()
                .Where(item => !item.IsDeleted && item.SourceType == WeeklyMakeupSourceType
                    && item.MakeupWeekStart >= firstWeek && item.MakeupWeekStart < until)
                .WhereIF(!string.IsNullOrWhiteSpace(storeCode), item => item.StoreCode == storeCode)
                .WhereIF(!string.IsNullOrWhiteSpace(userGuid), item => item.ApplicantUserGuid == userGuid)
                .ToListAsync();
            var pays = await ComputeSchedulePayCoreAsync(schedules, await GetOrCreateSettingsModelAsync(), includePending: false);
            var names = await ResolveUserDisplayNamesAsync(schedules.Select(item => (string?)item.UserGuid)
                .Concat(approvals.Select(item => item.ReviewerUserGuid)));
            var storeCodes = schedules.Select(item => item.StoreCode).Distinct().ToList();
            var storeNames = storeCodes.Count == 0
                ? new Dictionary<string, string?>(StringComparer.OrdinalIgnoreCase)
                : (await _db.Queryable<Store>().Where(item => storeCodes.Contains(item.StoreCode)).ToListAsync())
                    .GroupBy(item => item.StoreCode, StringComparer.OrdinalIgnoreCase)
                    .ToDictionary(group => group.Key, group => (string?)group.First().StoreName, StringComparer.OrdinalIgnoreCase);

            var result = new List<AttendanceWeeklyMakeupDto>();
            foreach (var group in pays.Values.GroupBy(item => (
                User: item.Schedule.UserGuid.ToUpperInvariant(),
                Store: item.Schedule.StoreCode.ToUpperInvariant(),
                Week: GetWeekStart(item.Schedule.WorkDate))))
            {
                var weekPays = group.OrderBy(item => item.Schedule.WorkDate).ThenBy(item => item.Schedule.StartTime).ToList();
                var user = weekPays[0].Schedule.UserGuid;
                var store = weekPays[0].Schedule.StoreCode;
                var weekStart = group.Key.Week;
                var row = FindMakeup(approvals, user, store, weekStart);
                var shortMinutes = weekPays.Sum(item => item.ShortMinutes);
                var availableMinutes = weekPays.Sum(item => item.AvailableMinutes);
                if (!includeAll && shortMinutes == 0 && row?.ReviewStatus is null or "Cancelled")
                {
                    continue;
                }
                var locked = await IsPayPeriodLockedAsync(store, weekStart, weekStart.AddDays(6));
                var nowLocal = ConvertUtcToStoreLocal(nowUtc, await ResolveStoreTimeZoneAsync(store, null));
                var status = row?.ReviewStatus switch
                {
                    "Approved" => "Approved",
                    "Rejected" => "Declined",
                    "Pending" => "Pending",
                    _ when weekStart < WeeklyMakeupStartDate => "NotStarted",
                    _ when !IsMakeupWeekClosed(weekStart, nowLocal) => "InProgress",
                    _ when shortMinutes > 0 && availableMinutes == shortMinutes => "Equal",
                    _ when !CanMakeUp(shortMinutes, availableMinutes) => "NotEnough",
                    _ when locked => "Locked",
                    // 够补但审核卡还没生成：后台每 5 分钟合计一次，马上就会出现。
                    _ => "Pending",
                };
                var makeupMinutes = status switch
                {
                    "Approved" => row!.MakeupMinutes ?? 0,
                    "Pending" or "InProgress" when CanMakeUp(shortMinutes, availableMinutes) => shortMinutes,
                    _ => 0,
                };
                var allocation = AllocateMakeupMinutes(weekPays, makeupMinutes);
                var paidBefore = weekPays.Sum(item => item.Pay.PaidMinutes);
                result.Add(new AttendanceWeeklyMakeupDto
                {
                    ApprovalGuid = row?.ReviewStatus == "Cancelled" ? null : row?.ApprovalGuid,
                    StoreCode = store,
                    StoreName = storeNames.GetValueOrDefault(store),
                    UserGuid = user,
                    UserName = names.GetValueOrDefault(user),
                    WeekStart = weekStart,
                    Status = status,
                    ShortMinutes = shortMinutes,
                    AvailableMinutes = availableMinutes,
                    MakeupMinutes = makeupMinutes,
                    PaidMinutesBefore = paidBefore,
                    PaidMinutesAfter = paidBefore + allocation.Values.Sum(),
                    Blockers = status is "Pending" or "InProgress"
                        ? await LoadMakeupBlockersAsync(user, store, weekStart)
                        : new List<AttendanceMakeupBlockerDto>(),
                    ReviewRemark = row?.ReviewStatus == "Cancelled" ? null : row?.ReviewRemark,
                    ReviewedByName = row?.ReviewStatus is "Approved" or "Rejected" && row.ReviewerUserGuid != null
                        ? names.GetValueOrDefault(row.ReviewerUserGuid)
                        : null,
                    ReviewedAt = row?.ReviewStatus is "Approved" or "Rejected" ? row.ReviewedAt : null,
                    Days = weekPays.Select(item => new AttendanceMakeupDayDto
                    {
                        ScheduleGuid = item.Schedule.ScheduleGuid,
                        WorkDate = item.Schedule.WorkDate.Date,
                        ScheduleStart = item.Schedule.StartTime.ToString(@"hh\:mm"),
                        ScheduleEnd = item.Schedule.EndTime.ToString(@"hh\:mm"),
                        RawPunches = item.RawPunches,
                        WorkStart = item.Segments.FirstOrDefault()?.Start,
                        WorkEnd = item.Segments.LastOrDefault()?.End,
                        IsCompleted = item.IsCompleted,
                        LateMinutes = item.LateMinutes,
                        EarlyLeaveMinutes = item.EarlyLeaveMinutes,
                        EarlyArrivalMinutes = item.EarlyArrivalMinutes,
                        LateDepartureMinutes = item.LateDepartureMinutes,
                        UsedByOvertimeMinutes = item.EarlyArrivalMinutes + item.LateDepartureMinutes - item.AvailableMinutes,
                        ShortMinutes = item.ShortMinutes,
                        AvailableMinutes = item.AvailableMinutes,
                        MakeupMinutes = allocation.GetValueOrDefault(item.Schedule.ScheduleGuid),
                    }).ToList(),
                });
            }
            return ApiResponse<List<AttendanceWeeklyMakeupDto>>.OK(result
                .OrderBy(item => item.WeekStart)
                .ThenBy(item => item.UserName, StringComparer.OrdinalIgnoreCase)
                .ToList());
        }
    }
}

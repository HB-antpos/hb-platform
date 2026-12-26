using BlazorApp.Api.Features.Chat;
using BlazorApp.Api.Services.Attendance;
using BlazorApp.Shared.Models;

namespace BlazorApp.Api.Services.React
{
    /// <summary>
    /// 打卡后在对应的门店群里发一张卡片：谁、上班 / 下班、几点、排班几点到几点。
    /// 每张都带着这个人当天的全部打卡（见 ChatPunchDay），App 合成一张显示；审核、排班备注、工时都不发。
    /// 只发员工自己扫码打的卡和自己点的用餐；补卡、改卡、手动补录、午夜自动下班都不发。
    /// </summary>
    public partial class AttendanceReactService
    {
        /// <summary>
        /// 到点之后多久以内还发「未打卡」。每分钟会重报一次（群聊服务按排班去重），服务重启、群聊短暂不通都能补上；
        /// 过了这段时间就不发了：下午才补建的早班、停机半天后恢复，都不该往群里刷旧消息。
        /// </summary>
        internal static readonly TimeSpan NotClockedInWindow = TimeSpan.FromMinutes(30);

        /// <summary>最近多少天有人扫码打过卡，才算这家店在用 App 打卡；没在用的店会全员显示「未打卡」，所以不发。</summary>
        internal const int AppPunchStoreLookbackDays = 14;

        /// <summary>时间块的颜色（纯规则，便于单测）。宽限内都算准时；在宽限里就不会算严重迟到。</summary>
        internal static string ResolvePunchCardTone(
            AttendanceSchedule? schedule,
            string punchType,
            TimeSpan localTime,
            AttendanceTimingRules rules,
            bool isFirstClockIn)
        {
            if (schedule == null)
            {
                return ChatPunchCardTones.Neutral;
            }
            if (punchType == "ClockOut")
            {
                // 没到点就下班，当场分不清是中途离店还是早退，用灰色。
                return localTime >= schedule.EndTime.Subtract(TimeSpan.FromMinutes(rules.EarlyLeaveGraceMinutes))
                    ? ChatPunchCardTones.OnTime
                    : ChatPunchCardTones.Neutral;
            }
            if (!isFirstClockIn)
            {
                return ChatPunchCardTones.Neutral;
            }
            var late = localTime - schedule.StartTime;
            return late <= TimeSpan.FromMinutes(rules.LateGraceMinutes) ? ChatPunchCardTones.OnTime
                : late < TimeSpan.FromMinutes(rules.SevereLateMinutes) ? ChatPunchCardTones.Late
                : ChatPunchCardTones.VeryLate;
        }

        /// <summary>
        /// 现在该不该报「未打卡」（纯规则，便于单测）：排班开始满「严重迟到」分钟，之后 30 分钟以内，而且还没到下班时间。
        /// 有的店把迟到宽限设得比严重迟到还长，宽限之内不算迟到，也就不能先报未打卡，所以取两个里长的。
        /// </summary>
        internal static bool IsNotClockedInDue(AttendanceSchedule schedule, AttendanceTimingRules rules, DateTime nowLocal)
        {
            var dueAt = ResolveNotClockedInDueAt(schedule, rules);
            return nowLocal >= dueAt
                && nowLocal < dueAt.Add(NotClockedInWindow)
                && nowLocal < ResolveScheduleWindowEnd(schedule);
        }

        private static DateTime ResolveNotClockedInDueAt(AttendanceSchedule schedule, AttendanceTimingRules rules) =>
            schedule.WorkDate.Date.Add(schedule.StartTime).AddMinutes(Math.Max(rules.SevereLateMinutes, rules.LateGraceMinutes));

        private void SendPunchCard(
            AttendancePunch punch,
            AttendanceSchedule? schedule,
            User? employee,
            AttendanceTimingRules rules,
            bool isFirstClockIn)
        {
            if (_chatPunchCardSender?.IsEnabled != true)
            {
                return;
            }
            _chatPunchCardSender.Send(new ChatPunchCard(
                $"punch:{punch.PunchGuid}",
                punch.StoreCode,
                punch.UserGuid,
                ToChatName(employee),
                punch.PunchType == "ClockOut" ? ChatPunchCardEvents.ClockOut : ChatPunchCardEvents.ClockIn,
                ResolvePunchCardTone(schedule, punch.PunchType, punch.PunchTimeLocal.TimeOfDay, rules, isFirstClockIn),
                ToClock(punch.PunchTimeLocal.TimeOfDay),
                RosterStart: schedule == null ? null : ToClock(schedule.StartTime),
                RosterEnd: schedule == null ? null : ToClock(schedule.EndTime),
                WorkDate: punch.WorkDate));
        }

        /// <summary>开始用餐发「用餐中」，结束用餐再发一张带起止时间的。休息已经存好，这里出什么错都不能让员工看到失败。</summary>
        private async Task SendMealCardAsync(AttendanceMealBreak mealBreak)
        {
            if (_chatPunchCardSender?.IsEnabled != true)
            {
                return;
            }
            try
            {
                var userGuid = mealBreak.UserGuid;
                var employee = await _db.Queryable<User>().FirstAsync(item => item.UserGUID == userGuid);
                var timeZone = await ResolveStoreTimeZoneAsync(mealBreak.StoreCode, null);
                string Local(DateTime utc) => ToClock(ConvertUtcToStoreLocal(DateTime.SpecifyKind(utc, DateTimeKind.Utc), timeZone).TimeOfDay);
                var ended = mealBreak.EndUtc.HasValue;
                _chatPunchCardSender.Send(new ChatPunchCard(
                    $"{(ended ? "meal-end" : "meal-start")}:{mealBreak.BreakGuid}",
                    mealBreak.StoreCode,
                    userGuid,
                    ToChatName(employee),
                    ended ? ChatPunchCardEvents.MealEnded : ChatPunchCardEvents.MealStarted,
                    Time: Local(mealBreak.StartUtc),
                    EndTime: ended ? Local(mealBreak.EndUtc!.Value) : null,
                    WorkDate: mealBreak.WorkDate));
            }
            catch (Exception exception)
            {
                _logger.LogWarning(exception, "用餐卡片没发出去: BreakGuid={BreakGuid}", mealBreak.BreakGuid);
            }
        }

        /// <summary>后台每分钟调用：到点还没打上班卡的排班，各往门店群报一张「未打卡」。返回本轮报了几张（含重报）。</summary>
        public async Task<int> SendNotClockedInCardsAsync(CancellationToken cancellationToken = default)
        {
            if (_chatPunchCardSender?.IsEnabled != true)
            {
                return 0;
            }

            var nowUtc = _timeProvider.GetUtcNow().UtcDateTime;
            // 澳洲门店的当地日期只可能是 UTC 的今天或明天，逐店再按时区精确判断。
            var from = nowUtc.Date;
            var until = from.AddDays(2);
            var schedules = await _db.Queryable<AttendanceSchedule>()
                .Where(item => !item.IsDeleted && item.Status == "Active" && item.WorkDate >= from && item.WorkDate < until)
                .ToListAsync();
            if (schedules.Count == 0)
            {
                return 0;
            }

            var book = await LoadTimingRuleBookAsync(await GetOrCreateSettingsModelAsync());
            var timeZones = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            var due = new List<AttendanceSchedule>();
            foreach (var schedule in schedules)
            {
                if (!timeZones.TryGetValue(schedule.StoreCode, out var timeZone))
                {
                    timeZones[schedule.StoreCode] = timeZone = await ResolveStoreTimeZoneAsync(schedule.StoreCode, null);
                }
                if (IsNotClockedInDue(
                        schedule,
                        book.Resolve(schedule.StoreCode, schedule.WorkDate),
                        ConvertUtcToStoreLocal(nowUtc, timeZone)))
                {
                    due.Add(schedule);
                }
            }
            if (due.Count == 0)
            {
                return 0;
            }
            cancellationToken.ThrowIfCancellationRequested();

            var storeCodes = due.Select(item => item.StoreCode).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
            var since = from.AddDays(-AppPunchStoreLookbackDays);
            var appStores = (await _db.Queryable<AttendancePunch>()
                    .Where(item => !item.IsDeleted && item.Source == QrPunchSource && item.WorkDate >= since && storeCodes.Contains(item.StoreCode))
                    .Select(item => item.StoreCode)
                    .Distinct()
                    .ToListAsync())
                .ToHashSet(StringComparer.OrdinalIgnoreCase);
            var userGuids = due.Select(item => item.UserGuid).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
            var employees = (await _db.Queryable<User>()
                    .Where(item => item.IsActive && !item.IsDeleted && userGuids.Contains(item.UserGUID))
                    .ToListAsync())
                .ToDictionary(item => item.UserGUID, StringComparer.OrdinalIgnoreCase);
            var punches = await _db.Queryable<AttendancePunch>()
                .Where(item => !item.IsDeleted && item.WorkDate >= from && item.WorkDate < until && userGuids.Contains(item.UserGuid))
                .ToListAsync();
            var leaves = await _db.Queryable<AttendanceLeaveRequest>()
                .Where(item => !item.IsDeleted
                    && userGuids.Contains(item.UserGuid)
                    && (item.Status == "Approved" || item.Status == "Pending")
                    && item.StartDate < until
                    && item.EndDate >= from)
                .ToListAsync();

            var sent = 0;
            foreach (var schedule in due)
            {
                var dayPunches = punches
                    .Where(item => item.WorkDate.Date == schedule.WorkDate.Date
                        && item.UserGuid.Equals(schedule.UserGuid, StringComparison.OrdinalIgnoreCase)
                        && item.StoreCode.Equals(schedule.StoreCode, StringComparison.OrdinalIgnoreCase))
                    .ToList();
                if (!appStores.Contains(schedule.StoreCode)
                    || !employees.TryGetValue(schedule.UserGuid, out var employee)
                    || HasTurnedUp(schedule.ScheduleGuid, dayPunches)
                    || IsScheduleCoveredByLeave(schedule, leaves))
                {
                    continue;
                }
                _chatPunchCardSender.Send(new ChatPunchCard(
                    $"{NotClockedInKeyPrefix}{schedule.ScheduleGuid}",
                    schedule.StoreCode,
                    schedule.UserGuid,
                    ToChatName(employee),
                    ChatPunchCardEvents.NotClockedIn,
                    RosterStart: ToClock(schedule.StartTime),
                    RosterEnd: ToClock(schedule.EndTime),
                    WorkDate: schedule.WorkDate));
                sent++;
            }
            return sent;
        }

        /// <summary>和群聊人员名单里的名字同一口径：有姓名用姓名，没有用账号名。</summary>
        private static string ToChatName(User? employee) =>
            string.IsNullOrWhiteSpace(employee?.FullName) ? employee?.Username ?? string.Empty : employee.FullName.Trim();

        private static string ToClock(TimeSpan time) => time.ToString(@"hh\:mm");
    }
}

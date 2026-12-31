using System.Globalization;
using BlazorApp.Api.Features.Chat;
using BlazorApp.Api.Services.Attendance;
using BlazorApp.Shared.Models;

namespace BlazorApp.Api.Services.React
{
    /// <summary>打卡卡片里「这个人今天的全部打卡」，以及没发出去的卡片怎么补报。</summary>
    public partial class AttendanceReactService
    {
        /// <summary>补报最近多久的打卡：和「未打卡」一样是 30 分钟，更早的不往群里刷。</summary>
        internal static readonly TimeSpan PunchCardResendWindow = TimeSpan.FromMinutes(30);

        private const string QrPunchSource = "PosQr";
        private const string NotClockedInKeyPrefix = "not-clocked-in:";

        /// <summary>
        /// 发出去之前才读当天的打卡：卡片是一张一张按顺序发的，所以后发的内容一定不比先发的旧。
        /// 返回空表示不用发了：排队期间已经打了卡，或者这个班取消了，再报「未打卡」就是错的。
        /// </summary>
        public async Task<ChatPunchCard?> AttachPunchDayAsync(ChatPunchCard card, CancellationToken cancellationToken = default)
        {
            var workDate = card.WorkDate.Date;
            var nextDate = workDate.AddDays(1);
            var (storeCode, userGuid) = (card.StoreCode, card.UserGuid);
            var schedules = await _db.Queryable<AttendanceSchedule>()
                .Where(item => !item.IsDeleted && item.Status == "Active" && item.StoreCode == storeCode && item.UserGuid == userGuid
                    && item.WorkDate >= workDate && item.WorkDate < nextDate)
                .ToListAsync(cancellationToken);
            var punches = await _db.Queryable<AttendancePunch>()
                .Where(item => !item.IsDeleted && item.StoreCode == storeCode && item.UserGuid == userGuid
                    && item.WorkDate >= workDate && item.WorkDate < nextDate)
                .ToListAsync(cancellationToken);
            var leaves = await _db.Queryable<AttendanceLeaveRequest>()
                .Where(item => !item.IsDeleted && item.UserGuid == userGuid
                    && (item.Status == "Approved" || item.Status == "Pending")
                    && item.StartDate < nextDate && item.EndDate >= workDate)
                .ToListAsync(cancellationToken);
            // 请了假又没来的班不提；请了假还是来打了卡的，照实显示。
            schedules = schedules
                .Where(schedule => punches.Any(punch => IsQrPunchOf(punch, schedule)) || !IsScheduleCoveredByLeave(schedule, leaves))
                .ToList();

            if (card.Event == ChatPunchCardEvents.NotClockedIn)
            {
                var scheduleGuid = card.Key[NotClockedInKeyPrefix.Length..];
                if (schedules.All(item => item.ScheduleGuid != scheduleGuid) || HasTurnedUp(scheduleGuid, punches))
                {
                    return null;
                }
            }

            var meals = await _db.Queryable<AttendanceMealBreak>()
                .Where(item => item.StoreCode == storeCode && item.UserGuid == userGuid
                    && item.WorkDate >= workDate && item.WorkDate < nextDate)
                .ToListAsync(cancellationToken);
            var rules = (await LoadTimingRuleBookAsync(await GetOrCreateSettingsModelAsync())).Resolve(storeCode, workDate);
            var timeZone = await ResolveStoreTimeZoneAsync(storeCode, null);
            var nowUtc = _timeProvider.GetUtcNow().UtcDateTime;
            var nowLocal = ConvertUtcToStoreLocal(nowUtc, timeZone);

            var shifts = BuildPunchShifts(schedules, punches, rules, nowLocal);
            // 改了排班后没有班可写（「未打卡」报早了、班取消了）：把空的发过去，App 就不再显示那张。
            if (shifts.Count == 0 && !card.IsDayUpdate)
            {
                // 排队期间上班时间改晚了，还没到点，不能报「未打卡」。
                // 其他的是只有店长补的卡、员工自己只点了用餐：没有扫码记录可写，照旧单独一张。
                return card.Event == ChatPunchCardEvents.NotClockedIn ? null : card;
            }
            return card with
            {
                Day = new ChatPunchDay(
                    string.Join('|', storeCode.Trim(), userGuid.Trim(), workDate.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture)).ToLowerInvariant(),
                    workDate.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
                    (int)Math.Round((nowLocal - nowUtc).TotalMinutes),
                    shifts,
                    meals
                        // 忘记结束、被系统按零时长收掉的，不算一次用餐。
                        .Where(item => item.EndUtc != item.StartUtc)
                        .OrderBy(item => item.StartUtc)
                        .Select(item => new ChatPunchMeal(
                            ToClock(ConvertUtcToStoreLocal(item.StartUtc, timeZone).TimeOfDay),
                            item.EndUtc is { } end ? ToClock(ConvertUtcToStoreLocal(end, timeZone).TimeOfDay) : null))
                        .ToList()),
            };
        }

        /// <summary>
        /// 排班变了（改时间、发布、删除、找回）：群里已经有这个人当天的打卡卡片，就地换成新内容，不发新卡片。
        /// 只是排个队，不影响排班本身；当天没有卡片的，群聊服务什么都不会做。必须在事务提交之后调用。
        /// </summary>
        private void UpdateChatPunchDays(string storeCode, params (string UserGuid, DateTime WorkDate)[] days)
        {
            if (_chatPunchCardSender?.IsEnabled != true)
            {
                return;
            }

            // 澳洲门店的当地日期只可能是 UTC 的今天或明天，再往后的还没人打过卡。
            var latest = _timeProvider.GetUtcNow().UtcDateTime.Date.AddDays(1);
            foreach (var (userGuid, workDate) in days
                         .Select(item => (item.UserGuid, WorkDate: item.WorkDate.Date))
                         .Where(item => item.WorkDate <= latest)
                         .Distinct())
            {
                _chatPunchCardSender.Send(ChatPunchCard.ForDayUpdate(storeCode, userGuid, workDate));
            }
        }

        /// <summary>
        /// 按班分段（纯规则，便于单测）：每个班一段，没挂上排班的打卡合成一段，按时间先后排。
        /// 只认员工自己扫的码：店长补的、改的、半夜自动补的下班卡都不算，没扫的那一头留空。
        /// </summary>
        internal static List<ChatPunchShift> BuildPunchShifts(
            IReadOnlyCollection<AttendanceSchedule> schedules,
            IEnumerable<AttendancePunch> punches,
            AttendanceTimingRules rules,
            DateTime nowLocal)
        {
            var scans = punches
                .Where(item => item.Source == QrPunchSource)
                .OrderBy(item => item.PunchTimeUtc)
                .ThenBy(item => item.Id)
                .ToList();
            // 班已经取消或删掉的，打卡按没有排班算。
            var loose = PairPunches(scans.Where(item => !schedules.Any(schedule => IsQrPunchOf(item, schedule))));
            var shifts = new List<(DateTime At, ChatPunchShift Shift)>();
            if (loose.Count > 0)
            {
                shifts.Add((loose[0].At, new ChatPunchShift(null, null, loose.Select(item => ToSegment(null, item, rules, false)).ToList())));
            }

            foreach (var schedule in schedules)
            {
                var pairs = PairPunches(scans.Where(item => IsQrPunchOf(item, schedule)));
                if (pairs.Count == 0 && !IsMissedShift(schedule, scans, loose, rules, nowLocal))
                {
                    continue;
                }
                shifts.Add((
                    schedule.WorkDate.Date.Add(schedule.StartTime),
                    new ChatPunchShift(
                        ToClock(schedule.StartTime),
                        ToClock(schedule.EndTime),
                        pairs.Select((item, index) => ToSegment(schedule, item, rules, index == 0)).ToList())));
            }
            return shifts.OrderBy(item => item.At).Select(item => item.Shift).ToList();
        }

        /// <summary>
        /// 一张卡都没有的班，要不要写成「未打卡」。和群里发「未打卡」是同一个意思：到点之后的 30 分钟里人一直在店里
        /// （上一个班连着上）、或者在这个班结束前打过没挂上排班的卡，都不算没来。
        /// </summary>
        private static bool IsMissedShift(
            AttendanceSchedule schedule,
            IEnumerable<AttendancePunch> scans,
            IEnumerable<PunchPair> loose,
            AttendanceTimingRules rules,
            DateTime nowLocal)
        {
            var dueAt = ResolveNotClockedInDueAt(schedule, rules);
            var endsAt = ResolveScheduleWindowEnd(schedule);
            if (nowLocal < dueAt || loose.Any(item => item.At < endsAt))
            {
                return false;
            }
            var reportedUntil = dueAt.Add(NotClockedInWindow) < endsAt ? dueAt.Add(NotClockedInWindow) : endsAt;
            return !PairPunches(scans).Any(item =>
                item.In?.PunchTimeLocal <= dueAt && (item.Out == null || item.Out.PunchTimeLocal >= reportedUntil));
        }

        private sealed record PunchPair(AttendancePunch? In, AttendancePunch? Out)
        {
            public DateTime At => (In ?? Out)!.PunchTimeLocal;
        }

        /// <summary>上班卡开一段，下班卡收掉它；前面没有上班卡的下班卡自成一段。传进来的要按时间排好。</summary>
        private static List<PunchPair> PairPunches(IEnumerable<AttendancePunch> scans)
        {
            var pairs = new List<PunchPair>();
            foreach (var scan in scans)
            {
                if (scan.PunchType != "ClockOut")
                {
                    pairs.Add(new PunchPair(scan, null));
                }
                else if (pairs.Count > 0 && pairs[^1].Out == null)
                {
                    pairs[^1] = pairs[^1] with { Out = scan };
                }
                else
                {
                    pairs.Add(new PunchPair(null, scan));
                }
            }
            return pairs;
        }

        private static ChatPunchSegment ToSegment(AttendanceSchedule? schedule, PunchPair pair, AttendanceTimingRules rules, bool isFirst)
        {
            string? Tone(AttendancePunch? punch) => punch == null
                ? null
                : ResolvePunchCardTone(schedule, punch.PunchType, punch.PunchTimeLocal.TimeOfDay, rules, isFirst);
            var outTone = Tone(pair.Out);
            return new ChatPunchSegment(
                pair.In == null ? null : ToClock(pair.In.PunchTimeLocal.TimeOfDay),
                Tone(pair.In),
                pair.Out == null ? null : ToClock(pair.Out.PunchTimeLocal.TimeOfDay),
                // 没到点就下班：先记成「可能早退」，到排班结束还没回来，App 才变橘色。
                schedule != null && outTone == ChatPunchCardTones.Neutral ? ChatPunchCardTones.Early : outTone);
        }

        private static bool IsQrPunchOf(AttendancePunch punch, AttendanceSchedule schedule) =>
            punch.Source == QrPunchSource && string.Equals(punch.ScheduleGuid, schedule.ScheduleGuid, StringComparison.OrdinalIgnoreCase);

        /// <summary>打过这个班的卡、有还没挂上排班的卡（排班是后补的）、或者上一个班还没下班（人就在店里），都不算未打卡。</summary>
        private static bool HasTurnedUp(string scheduleGuid, IReadOnlyCollection<AttendancePunch> dayPunches) =>
            dayPunches.Any(item => item.ScheduleGuid == null || item.ScheduleGuid == scheduleGuid)
            || ResolveUnscheduledNextPunchType(dayPunches) == "ClockOut";

        /// <summary>
        /// 重新报一遍最近 30 分钟的打卡和用餐，编号和第一次一样，群聊服务收过的会忽略。
        /// 主后台重启、群聊服务一时不通时会丢卡片；丢的如果是下班卡，合并后的卡过了 24:00 会误写成「未打卡」，所以要补。
        /// </summary>
        public async Task<int> ResendRecentPunchCardsAsync(CancellationToken cancellationToken = default)
        {
            if (_chatPunchCardSender?.IsEnabled != true)
            {
                return 0;
            }

            var since = _timeProvider.GetUtcNow().UtcDateTime - PunchCardResendWindow;
            var punches = await _db.Queryable<AttendancePunch>()
                .Where(item => !item.IsDeleted && item.Source == QrPunchSource && item.PunchTimeUtc >= since)
                .ToListAsync(cancellationToken);
            var meals = await _db.Queryable<AttendanceMealBreak>()
                .Where(item => item.StartUtc >= since || item.EndUtc >= since)
                .ToListAsync(cancellationToken);
            if (punches.Count == 0 && meals.Count == 0)
            {
                return 0;
            }

            var userGuids = punches.Select(item => item.UserGuid).Distinct().ToList();
            var employees = (await _db.Queryable<User>().Where(item => userGuids.Contains(item.UserGUID)).ToListAsync(cancellationToken))
                .ToDictionary(item => item.UserGUID, StringComparer.OrdinalIgnoreCase);
            var scheduleGuids = punches.Where(item => item.ScheduleGuid != null).Select(item => item.ScheduleGuid!).Distinct().ToList();
            var schedules = (await _db.Queryable<AttendanceSchedule>()
                    .Where(item => scheduleGuids.Contains(item.ScheduleGuid)).ToListAsync(cancellationToken))
                .ToDictionary(item => item.ScheduleGuid, StringComparer.OrdinalIgnoreCase);
            var shiftPunches = await _db.Queryable<AttendancePunch>()
                .Where(item => !item.IsDeleted && item.ScheduleGuid != null && scheduleGuids.Contains(item.ScheduleGuid))
                .ToListAsync(cancellationToken);
            var book = await LoadTimingRuleBookAsync(await GetOrCreateSettingsModelAsync());

            // 按发生的先后报，群里的顺序才对。
            var resends = new List<(DateTime AtUtc, Func<Task> Send)>();
            foreach (var punch in punches)
            {
                var schedule = punch.ScheduleGuid == null ? null : schedules.GetValueOrDefault(punch.ScheduleGuid);
                var isFirstClockIn = !shiftPunches.Any(item =>
                    string.Equals(item.ScheduleGuid, punch.ScheduleGuid, StringComparison.OrdinalIgnoreCase)
                    && item.PunchType == "ClockIn" && item.PunchTimeUtc < punch.PunchTimeUtc);
                resends.Add((punch.PunchTimeUtc, () =>
                {
                    SendPunchCard(
                        punch, schedule, employees.GetValueOrDefault(punch.UserGuid), book.Resolve(punch.StoreCode, punch.WorkDate), isFirstClockIn);
                    return Task.CompletedTask;
                }));
            }
            foreach (var meal in meals)
            {
                if (meal.StartUtc >= since)
                {
                    var started = new AttendanceMealBreak
                    {
                        BreakGuid = meal.BreakGuid, UserGuid = meal.UserGuid, StoreCode = meal.StoreCode, WorkDate = meal.WorkDate, StartUtc = meal.StartUtc,
                    };
                    resends.Add((meal.StartUtc, () => SendMealCardAsync(started)));
                }
                // 打下班卡时顺带结束的、隔天才收掉的，当时就没有单独发「用餐结束」，这里也不补。
                if (meal.EndUtc is { } endUtc && endUtc >= since && endUtc != meal.StartUtc
                    && punches.All(item => item.UserGuid != meal.UserGuid || item.PunchTimeUtc != endUtc)
                    && ConvertUtcToStoreLocal(endUtc, await ResolveStoreTimeZoneAsync(meal.StoreCode, null)).Date == meal.WorkDate.Date)
                {
                    resends.Add((endUtc, () => SendMealCardAsync(meal)));
                }
            }
            foreach (var resend in resends.OrderBy(item => item.AtUtc))
            {
                await resend.Send();
            }
            return resends.Count;
        }
    }
}

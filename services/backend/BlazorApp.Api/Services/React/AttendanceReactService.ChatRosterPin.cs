using System.Globalization;
using BlazorApp.Api.Features.Chat;
using BlazorApp.Shared.Models;

namespace BlazorApp.Api.Services.React
{
    // partial：把已发布的排班同步到群聊门店群顶上那一行。
    // 这里只负责「读出一周现在的内容」和「说一声可能变了」；什么时候发、发几次、失败怎么办都在 ChatRosterPinSender。
    public partial class AttendanceReactService
    {
        /// <summary>过去这么多天里有过已发布排班的分店才同步：从没用过排班的店，群里就没有这一行。</summary>
        private const int ChatRosterActiveStoreDays = 56;

        /// <summary>
        /// 这家店这一周现在已发布的全部班，口径和员工端「整店排班」一样：
        /// 只取已发布的；已批准请假盖住的班不给（请假是个人隐私，对同事就是「那天没班」）；只有姓名和时间，没有备注、工时、工资。
        /// </summary>
        public async Task<ChatRosterWeek> BuildChatRosterWeekAsync(
            string storeCode,
            DateTime weekStart,
            CancellationToken cancellationToken = default
        )
        {
            var start = GetWeekStart(weekStart).Date;
            var end = start.AddDays(6);
            var rows = await _db.Queryable<AttendanceSchedule>()
                .Where(item =>
                    !item.IsDeleted
                    && item.Status == "Active"
                    && item.StoreCode == storeCode
                    && item.WorkDate >= start
                    && item.WorkDate <= end)
                .ToListAsync();

            var userGuids = rows.Select(item => item.UserGuid).Distinct().ToList();
            var users = userGuids.Count == 0
                ? new List<User>()
                : await _db.Queryable<User>().Where(item => userGuids.Contains(item.UserGUID)).ToListAsync();
            var userMap = users.ToDictionary(item => item.UserGUID, StringComparer.OrdinalIgnoreCase);
            var approvedLeaves = userGuids.Count == 0
                ? new List<AttendanceLeaveRequest>()
                : await _db.Queryable<AttendanceLeaveRequest>()
                    .Where(item =>
                        !item.IsDeleted
                        && item.Status == "Approved"
                        && userGuids.Contains(item.UserGuid)
                        && item.StartDate <= end
                        && item.EndDate >= start)
                    .ToListAsync();

            var shifts = rows
                .Where(row => !approvedLeaves.Any(leave =>
                    leave.UserGuid.Equals(row.UserGuid, StringComparison.OrdinalIgnoreCase)
                    && leave.StartDate.Date <= row.WorkDate.Date
                    && leave.EndDate.Date >= row.WorkDate.Date))
                .Select(row => new ChatRosterShift(
                    row.UserGuid,
                    ToChatName(userMap.GetValueOrDefault(row.UserGuid)),
                    row.WorkDate.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
                    ToClock(row.StartTime),
                    ToClock(row.EndTime)))
                // 账号已经查不到的班不发：没有名字，群里显示不出是谁。
                .Where(shift => shift.DisplayName.Length > 0)
                .OrderBy(shift => shift.Date, StringComparer.Ordinal)
                .ThenBy(shift => shift.Start, StringComparer.Ordinal)
                .ThenBy(shift => shift.DisplayName, StringComparer.OrdinalIgnoreCase)
                .ToList();

            var nowUtc = _timeProvider.GetUtcNow().UtcDateTime;
            var storeNow = ConvertUtcToStoreLocal(nowUtc, await ResolveStoreTimeZoneAsync(storeCode, null));
            return new ChatRosterWeek(
                storeCode,
                start.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
                (int)Math.Round((storeNow - nowUtc).TotalMinutes),
                // 「已发布」看请假过滤之前：整周同事都请假也不能说成「店长没发布」。
                Published: rows.Count > 0,
                shifts);
        }

        /// <summary>定时对账要发哪些：近 8 周用过排班的分店，各自的本周和下周。「本周」按门店当地日期算，周一 00:00 换周。</summary>
        public async Task<IReadOnlyList<(string StoreCode, DateTime WeekStart)>> ListChatRosterWeeksAsync(
            CancellationToken cancellationToken = default
        )
        {
            var nowUtc = _timeProvider.GetUtcNow().UtcDateTime;
            var since = nowUtc.Date.AddDays(-ChatRosterActiveStoreDays);
            var storeCodes = await _db.Queryable<AttendanceSchedule>()
                .Where(item => !item.IsDeleted && item.Status == "Active" && item.WorkDate >= since)
                .Select(item => item.StoreCode)
                .Distinct()
                .ToListAsync();

            var weeks = new List<(string StoreCode, DateTime WeekStart)>();
            foreach (var storeCode in storeCodes
                         .Where(code => !string.IsNullOrWhiteSpace(code))
                         .Distinct(StringComparer.OrdinalIgnoreCase)
                         .OrderBy(code => code, StringComparer.OrdinalIgnoreCase))
            {
                var today = ConvertUtcToStoreLocal(nowUtc, await ResolveStoreTimeZoneAsync(storeCode, null)).Date;
                var thisWeek = GetWeekStart(today).Date;
                weeks.Add((storeCode, thisWeek));
                weeks.Add((storeCode, thisWeek.AddDays(7)));
            }

            return weeks;
        }

        /// <summary>
        /// 已发布的排班可能变了：告诉群聊那边重新取这几天所在的那一周。只是记一笔，绝不影响排班本身。
        /// 必须在事务提交之后调用。改的是草稿也可以调：发过去的内容没变，群聊那边什么都不会做。
        /// </summary>
        private async Task NotifyChatRosterChangedAsync(string storeCode, params DateTime[] workDates)
        {
            if (_chatRosterPinSender?.IsEnabledFor(storeCode) != true)
            {
                return;
            }

            try
            {
                var userGuid = ResolveCurrentUserGuid();
                var user = string.IsNullOrWhiteSpace(userGuid)
                    ? null
                    : await _db.Queryable<User>().FirstAsync(item => item.UserGUID == userGuid);
                var name = ToChatName(user);
                // 查不到是谁改的就不带人：群聊那边只更新内容，不出「谁更新了排班」的提示。
                var actor = name.Length == 0 ? null : new ChatRosterActor(userGuid, name);
                foreach (var weekStart in workDates.Select(date => GetWeekStart(date).Date).Distinct())
                {
                    _chatRosterPinSender.NotifyChanged(storeCode, weekStart, actor);
                }
            }
            catch (Exception exception)
            {
                _logger.LogWarning(exception, "排班变了没通知到群聊，等下一轮对账: Store={StoreCode}", storeCode);
            }
        }
    }
}

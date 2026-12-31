using BlazorApp.Shared.Models;

namespace BlazorApp.Api.Services.React
{
    /// <summary>
    /// 下班时间过后才第一次扫码：不收卡，当场按缺勤生成审核卡，这个班今天不能再打。
    /// 扫码时间只记在审核卡上（RejectedScanAtUtc）给店长参考，不算一次打卡。
    /// </summary>
    public partial class AttendanceReactService
    {
        internal const string ShiftEndedErrorCode = "SHIFT_ENDED_NO_PUNCH";

        /// <summary>
        /// 这次扫码是不是「班已结束才第一次打卡」：返回那个已结束且整班没有打卡的班，不是则返回 null（按原规则处理）。
        /// 排班结束时间起就算，不留宽限；同一天还有没结束的班、或当天已有不属于任何班的卡、
        /// 或那个班结束之后已经打过卡（人后来在上别的班），都不拦。
        /// </summary>
        private async Task<AttendanceSchedule?> FindEndedShiftWithoutPunchAsync(
            string storeCode,
            string userGuid,
            DateTime workDate,
            DateTime punchLocal,
            IReadOnlyCollection<AttendancePunch> todayPunches,
            AttendanceSettings settings)
        {
            // 缺勤审核关掉时没有卡可生成，拦下来员工就无处申诉，保持原来的「没有排班的打卡」。
            // 早于分店审核起算日同理：不会生成缺勤卡，就不能把这次扫码拦下来。
            if (!settings.NoShowApprovalEnabled
                || workDate < NoShowDetectionStartDate
                || await IsBeforeReviewStartAsync(storeCode, workDate))
            {
                return null;
            }
            var nextDay = workDate.AddDays(1);
            var schedules = await _db.Queryable<AttendanceSchedule>()
                .Where(item => !item.IsDeleted && item.Status == "Active"
                    && item.StoreCode == storeCode && item.UserGuid == userGuid
                    && item.WorkDate >= workDate && item.WorkDate < nextDay)
                .ToListAsync();
            var ended = schedules
                .Where(item => punchLocal >= ResolveScheduleWindowEnd(item)
                    && !todayPunches.Any(punch =>
                        string.Equals(punch.ScheduleGuid, item.ScheduleGuid, StringComparison.OrdinalIgnoreCase)
                        || punch.PunchTimeLocal >= ResolveScheduleWindowEnd(item)))
                .OrderByDescending(ResolveScheduleWindowEnd)
                .FirstOrDefault();
            return ended == null || await HasNoShowExemptionAsync(ended) ? null : ended;
        }

        /// <summary>生成（或沿用）缺勤待审，并记下第一次被拒的扫码时间；再扫不会重复生成，也不改已记的时间。</summary>
        private async Task RegisterRejectedScanAsync(AttendanceSchedule schedule, DateTime scanUtc)
        {
            await CreatePendingApprovalAsync(
                NoShowSourceType,
                schedule.ScheduleGuid,
                schedule.StoreCode,
                schedule.UserGuid);
            var scheduleGuid = schedule.ScheduleGuid;
            await _db.Updateable<AttendanceApproval>()
                .SetColumns(item => item.RejectedScanAtUtc == scanUtc)
                .Where(item => !item.IsDeleted
                    && item.SourceType == NoShowSourceType
                    && item.SourceGuid == scheduleGuid
                    && item.ReviewStatus == "Pending"
                    && item.RejectedScanAtUtc == null)
                .ExecuteCommandAsync();
        }
    }
}

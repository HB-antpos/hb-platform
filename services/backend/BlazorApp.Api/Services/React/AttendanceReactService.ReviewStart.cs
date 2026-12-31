using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;

namespace BlazorApp.Api.Services.React
{
    /// <summary>
    /// 分店的考勤审核起算日：起算日之前的工作日不再生成系统待审核（打卡异常、漏下班、缺勤、补工时）。
    /// 用在分店排班早就发了、但打卡是后来才开始用的情况：不设的话，没人打卡的每个班都会生成一张缺勤卡，
    /// 而且取消了还会被对账重新生成（系统取消不算结案）。
    /// 保存起算日时，这家分店起算日之前还没处理的系统待审一并取消；已经处理过的不动。
    /// 员工自己提交的申请（改工时、请假、用餐申报）和店长创建的加班不归这里管。
    /// </summary>
    public partial class AttendanceReactService
    {
        internal const string ReviewStartCancelledRemarkPrefix = "早于分店审核起算日";

        /// <summary>设了起算日的分店 → 起算日。没设的分店不在字典里。</summary>
        private async Task<Dictionary<string, DateTime>> LoadReviewStartDatesAsync()
        {
            var rows = await _db.Queryable<AttendanceReviewStart>()
                .Where(item => !item.IsDeleted)
                .ToListAsync();
            return rows
                .GroupBy(item => item.StoreCode, StringComparer.OrdinalIgnoreCase)
                .ToDictionary(group => group.Key, group => group.First().StartDate.Date, StringComparer.OrdinalIgnoreCase);
        }

        /// <summary>这个工作日是否早于分店的起算日（纯规则，便于单测）。分店没设起算日时永远不算。</summary>
        internal static bool IsBeforeReviewStart(
            IReadOnlyDictionary<string, DateTime> reviewStarts,
            string storeCode,
            DateTime workDate) =>
            reviewStarts.TryGetValue(storeCode, out var startDate) && workDate.Date < startDate;

        private async Task<bool> IsBeforeReviewStartAsync(string storeCode, DateTime workDate)
        {
            var row = await _db.Queryable<AttendanceReviewStart>()
                .FirstAsync(item => !item.IsDeleted && item.StoreCode == storeCode);
            return row != null && workDate.Date < row.StartDate.Date;
        }

        /// <summary>
        /// 生成系统待审（打卡异常 / 漏下班 / 缺勤）前的门槛：来源的工作日早于分店起算日就不生成。
        /// 打卡异常的来源是打卡，漏下班和缺勤的来源是排班；其他类型（员工申请、加班等）不受起算日影响。
        /// </summary>
        private async Task<bool> IsDerivedSourceBeforeReviewStartAsync(string sourceType, string sourceGuid, string storeCode)
        {
            if (sourceType is not ("Punch" or "MissingClockOut" or NoShowSourceType))
            {
                return false;
            }
            var row = await _db.Queryable<AttendanceReviewStart>()
                .FirstAsync(item => !item.IsDeleted && item.StoreCode == storeCode);
            if (row == null)
            {
                return false;
            }
            DateTime? workDate = sourceType == "Punch"
                ? (await _db.Queryable<AttendancePunch>().FirstAsync(item => item.PunchGuid == sourceGuid))?.WorkDate
                : (await _db.Queryable<AttendanceSchedule>().FirstAsync(item => item.ScheduleGuid == sourceGuid))?.WorkDate;
            return workDate.HasValue && workDate.Value.Date < row.StartDate.Date;
        }

        public async Task<ApiResponse<AttendanceReviewStartsDto>> GetReviewStartsAsync()
        {
            var access = await ResolveManagedStoreAccessAsync(null);
            return access.Success
                ? ApiResponse<AttendanceReviewStartsDto>.OK(await BuildReviewStartsDtoAsync(access.StoreCodes))
                : ApiResponse<AttendanceReviewStartsDto>.Error(access.Message, access.ErrorCode);
        }

        /// <summary>
        /// 给一家或多家分店设（StartDate 有值）或清除（StartDate 为空）审核起算日，只有管理员能改。
        /// 设的同时取消这些分店起算日之前还在待处理的系统待审；清除只是不再拦，已取消的不会自己恢复，
        /// 要等下一次对账（后台任务、打开审核列表或工时统计）按排班重新生成。
        /// </summary>
        public async Task<ApiResponse<AttendanceReviewStartsDto>> SaveReviewStartAsync(SaveAttendanceReviewStartDto request)
        {
            if (!IsAdmin())
            {
                return ApiResponse<AttendanceReviewStartsDto>.Error("只有 Admin 可以设置审核起算日", "ADMIN_REQUIRED");
            }
            var storeCodes = (request.StoreCodes ?? new List<string>())
                .Select(item => item?.Trim() ?? string.Empty)
                .Where(item => item.Length > 0)
                .Distinct(StringComparer.OrdinalIgnoreCase)
                .ToList();
            if (storeCodes.Count == 0)
            {
                return ApiResponse<AttendanceReviewStartsDto>.Error("请选择分店", "STORE_REQUIRED");
            }
            var knownStoreCodes = await _db.Queryable<Store>()
                .Where(item => !item.IsDeleted && storeCodes.Contains(item.StoreCode))
                .Select(item => item.StoreCode)
                .ToListAsync();
            if (storeCodes.Any(code => !knownStoreCodes.Contains(code, StringComparer.OrdinalIgnoreCase)))
            {
                return ApiResponse<AttendanceReviewStartsDto>.Error("分店不存在", "STORE_NOT_FOUND");
            }

            var startDate = request.StartDate?.Date;
            var now = _timeProvider.GetUtcNow().UtcDateTime;
            var username = _currentUserService.GetCurrentUsername();
            var reviewer = ResolveCurrentUserGuid();
            var cancelledCount = 0;
            await _db.Ado.BeginTranAsync();
            try
            {
                // 含已软删的行：一家分店只有一行（唯一索引不带过滤），清除过再设就是把这一行改回来。
                var rows = await _db.Queryable<AttendanceReviewStart>()
                    .Where(item => storeCodes.Contains(item.StoreCode))
                    .ToListAsync();
                foreach (var storeCode in storeCodes)
                {
                    var row = rows.FirstOrDefault(item =>
                        item.StoreCode.Equals(storeCode, StringComparison.OrdinalIgnoreCase));
                    if (startDate == null)
                    {
                        if (row is { IsDeleted: false })
                        {
                            row.IsDeleted = true;
                            row.UpdatedAt = now;
                            row.UpdatedBy = username;
                            await _db.Updateable(row).ExecuteCommandAsync();
                        }
                        continue;
                    }

                    if (row == null)
                    {
                        await _db.Insertable(new AttendanceReviewStart
                        {
                            StoreCode = storeCode,
                            StartDate = startDate.Value,
                            CreatedAt = now,
                            CreatedBy = username,
                            UpdatedAt = now,
                            UpdatedBy = username,
                        }).ExecuteCommandAsync();
                    }
                    else
                    {
                        row.StartDate = startDate.Value;
                        row.IsDeleted = false;
                        row.UpdatedAt = now;
                        row.UpdatedBy = username;
                        await _db.Updateable(row).ExecuteCommandAsync();
                    }
                    cancelledCount += await CancelDerivedReviewsBeforeStartAsync(
                        storeCode, startDate.Value, reviewer, username, now);
                }
                await _db.Ado.CommitTranAsync();
            }
            catch
            {
                await _db.Ado.RollbackTranAsync();
                throw;
            }

            var access = await ResolveManagedStoreAccessAsync(null);
            var result = await BuildReviewStartsDtoAsync(access.Success ? access.StoreCodes : storeCodes);
            result.CancelledCount = cancelledCount;
            return ApiResponse<AttendanceReviewStartsDto>.OK(
                result,
                startDate == null ? "已清除审核起算日" : $"审核起算日已保存，取消了 {cancelledCount} 条旧待审核");
        }

        /// <summary>
        /// 取消这家分店起算日之前还在待处理的系统待审（在调用方事务内），返回取消的条数。
        /// 工作日按来源算：打卡异常看打卡，漏下班 / 缺勤看排班，补工时看那一周的周一；来源查不到的不动。
        /// 取消人记操作的管理员（不是 system），以后能查到是谁清的。
        /// </summary>
        private async Task<int> CancelDerivedReviewsBeforeStartAsync(
            string storeCode,
            DateTime startDate,
            string reviewer,
            string? username,
            DateTime now)
        {
            var pending = await _db.Queryable<AttendanceApproval>()
                .Where(item => !item.IsDeleted
                    && item.StoreCode == storeCode
                    && item.ReviewStatus == "Pending"
                    && (item.SourceType == "Punch"
                        || item.SourceType == "MissingClockOut"
                        || item.SourceType == NoShowSourceType
                        || item.SourceType == WeeklyMakeupSourceType))
                .ToListAsync();
            if (pending.Count == 0)
            {
                return 0;
            }

            var punchGuids = pending
                .Where(item => item.SourceType == "Punch")
                .Select(item => item.SourceGuid)
                .Distinct()
                .ToList();
            var scheduleGuids = pending
                .Where(item => item.SourceType is "MissingClockOut" or NoShowSourceType)
                .Select(item => item.SourceGuid)
                .Distinct()
                .ToList();
            // 不过滤软删：排班或打卡后来被删了，待审也该按它原来的日期清掉。
            var workDates = new Dictionary<string, DateTime>(StringComparer.OrdinalIgnoreCase);
            if (punchGuids.Count > 0)
            {
                foreach (var punch in await _db.Queryable<AttendancePunch>()
                             .Where(item => punchGuids.Contains(item.PunchGuid))
                             .ToListAsync())
                {
                    workDates[punch.PunchGuid] = punch.WorkDate.Date;
                }
            }
            if (scheduleGuids.Count > 0)
            {
                foreach (var schedule in await _db.Queryable<AttendanceSchedule>()
                             .Where(item => scheduleGuids.Contains(item.ScheduleGuid))
                             .ToListAsync())
                {
                    workDates[schedule.ScheduleGuid] = schedule.WorkDate.Date;
                }
            }

            var staleGuids = pending
                .Where(item =>
                {
                    DateTime? workDate = item.SourceType == WeeklyMakeupSourceType
                        ? item.MakeupWeekStart
                        : workDates.TryGetValue(item.SourceGuid, out var sourceDate) ? sourceDate : null;
                    return workDate.HasValue && workDate.Value.Date < startDate;
                })
                .Select(item => item.ApprovalGuid)
                .ToList();
            if (staleGuids.Count == 0)
            {
                return 0;
            }

            var remark = $"{ReviewStartCancelledRemarkPrefix} {startDate:yyyy-MM-dd}，待审已取消";
            // 条件里再带一次 Pending：店长同一时刻刚处理完的不会被这里盖掉。
            return await _db.Updateable<AttendanceApproval>()
                .SetColumns(item => item.ReviewStatus == "Cancelled")
                .SetColumns(item => item.ReviewRemark == remark)
                .SetColumns(item => item.ReviewerUserGuid == reviewer)
                .SetColumns(item => item.ReviewedAt == now)
                .SetColumns(item => item.UpdatedAt == now)
                .SetColumns(item => item.UpdatedBy == username)
                .Where(item => !item.IsDeleted
                    && item.ReviewStatus == "Pending"
                    && staleGuids.Contains(item.ApprovalGuid))
                .ExecuteCommandAsync();
        }

        /// <summary>storeCodes 为空 = 管理员看全部分店；否则只返回这些分店里设了起算日的。</summary>
        private async Task<AttendanceReviewStartsDto> BuildReviewStartsDtoAsync(IReadOnlyCollection<string> storeCodes)
        {
            var rows = await _db.Queryable<AttendanceReviewStart>()
                .Where(item => !item.IsDeleted)
                .WhereIF(storeCodes.Count > 0, item => storeCodes.Contains(item.StoreCode))
                .ToListAsync();
            var rowStoreCodes = rows.Select(item => item.StoreCode).ToList();
            var storeNames = rowStoreCodes.Count == 0
                ? new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
                : (await _db.Queryable<Store>().Where(item => rowStoreCodes.Contains(item.StoreCode)).ToListAsync())
                    .GroupBy(item => item.StoreCode, StringComparer.OrdinalIgnoreCase)
                    .ToDictionary(group => group.Key, group => group.First().StoreName, StringComparer.OrdinalIgnoreCase);
            return new AttendanceReviewStartsDto
            {
                CanEdit = IsAdmin(),
                Stores = rows
                    .OrderBy(item => item.StoreCode, StringComparer.OrdinalIgnoreCase)
                    .Select(item => new AttendanceReviewStartDto
                    {
                        StoreCode = item.StoreCode,
                        StoreName = storeNames.GetValueOrDefault(item.StoreCode) ?? item.StoreCode,
                        StartDate = item.StartDate.Date,
                        UpdatedBy = item.UpdatedBy ?? item.CreatedBy,
                        UpdatedAt = item.UpdatedAt ?? item.CreatedAt,
                    })
                    .ToList(),
            };
        }
    }
}

using System.Data;
using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using BlazorApp.Api.Services.Attendance;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Models;

namespace BlazorApp.Api.Services.React
{
    /// <summary>
    /// 店长处理打卡异常、漏下班、缺勤时录入计入工时，或把缺勤转成病假。
    /// 录入、对账、结案在同一个事务内完成；员工的原始打卡一律不动。
    /// 不受「只能改本周」限制：凌晨生成的卡可能过几天才处理，只要工时没提交就能处理。
    /// </summary>
    public partial class AttendanceReactService
    {
        internal const string ResolveActionSetWorkTime = "SetWorkTime";
        internal const string ResolveActionExcludeSegment = "ExcludeSegment";
        internal const string ResolveActionSickLeave = "ConvertSickLeave";
        private const int ResolveReasonMaxLength = 400;
        private const int ReviewRemarkMaxLength = 500;

        private sealed record ApprovalResolveContext(
            string? ErrorMessage,
            string? ErrorCode,
            AttendanceApproval Approval,
            AttendanceSchedule Schedule,
            List<AttendancePunch> Changes,
            AttendanceLeaveRequest? Leave,
            AttendanceApprovalResolvePreviewDto Preview)
        {
            public static ApprovalResolveContext Error(string message, string? code) =>
                new(message, code, null!, null!, new List<AttendancePunch>(), null, null!);
        }

        public async Task<ApiResponse<AttendanceApprovalResolvePreviewDto>> PreviewApprovalResolutionAsync(
            string approvalGuid,
            ResolveAttendanceApprovalDto request)
        {
            var context = await BuildApprovalResolveContextAsync(approvalGuid, request);
            return context.ErrorMessage == null
                ? ApiResponse<AttendanceApprovalResolvePreviewDto>.OK(context.Preview)
                : ApiResponse<AttendanceApprovalResolvePreviewDto>.Error(context.ErrorMessage, context.ErrorCode);
        }

        public async Task<ApiResponse<AttendanceApprovalDto>> ResolveApprovalAsync(
            string approvalGuid,
            ResolveAttendanceApprovalDto request)
        {
            var reason = request.Reason?.Trim() ?? string.Empty;
            if (reason.Length == 0)
            {
                return ApiResponse<AttendanceApprovalDto>.Error("原因不能为空", "REASON_REQUIRED");
            }
            if (reason.Length > ResolveReasonMaxLength)
            {
                return ApiResponse<AttendanceApprovalDto>.Error($"原因不能超过 {ResolveReasonMaxLength} 个字", "REASON_TOO_LONG");
            }
            if (request.Action == ResolveActionExcludeSegment)
            {
                return await ExcludeOpenSegmentAsync(approvalGuid, reason);
            }

            var context = await BuildApprovalResolveContextAsync(approvalGuid, request);
            if (context.ErrorMessage != null)
            {
                return ApiResponse<AttendanceApprovalDto>.Error(context.ErrorMessage, context.ErrorCode);
            }
            var resource = AttendanceDailyMutationLock.BuildResource(
                context.Schedule.UserGuid, context.Schedule.StoreCode, context.Schedule.WorkDate);
            await using var processLock = await AttendanceDailyMutationLock.AcquireProcessAsync(resource);
            // Serializable：预览版本依据的打卡、排班、审核状态要保持到写入提交。
            await _db.Ado.BeginTranAsync(IsolationLevel.Serializable);
            try
            {
                await AttendanceDailyMutationLock.AcquireDatabaseAsync(_db, resource);
                context = await BuildApprovalResolveContextAsync(approvalGuid, request);
                if (context.ErrorMessage != null)
                {
                    await _db.Ado.RollbackTranAsync();
                    return ApiResponse<AttendanceApprovalDto>.Error(context.ErrorMessage, context.ErrorCode);
                }
                if (!string.Equals(request.PreviewRevision, context.Preview.PreviewRevision, StringComparison.Ordinal))
                {
                    await _db.Ado.RollbackTranAsync();
                    return ApiResponse<AttendanceApprovalDto>.Error(
                        "打卡或排班刚刚有变化，请核对后重新提交", "RESOLVE_PREVIEW_STALE");
                }

                // 先结案再对账：对账只取消「待处理」的卡，这张卡要留下处理结果。
                // 缺勤卡的 Approved 表示确认缺勤，所以录入时间、转病假都记成 Rejected（不是缺勤）。
                var status = context.Approval.SourceType == NoShowSourceType ? "Rejected" : "Approved";
                var now = _timeProvider.GetUtcNow().UtcDateTime;
                var reviewer = ResolveCurrentUserGuid();
                var username = _currentUserService.GetCurrentUsername();
                var isSelfReview = context.Approval.ApplicantUserGuid.Equals(reviewer, StringComparison.OrdinalIgnoreCase);
                var claimed = await _db.Updateable<AttendanceApproval>()
                    .SetColumns(item => item.ReviewStatus == status)
                    .SetColumns(item => item.ReviewRemark == reason)
                    .SetColumns(item => item.ReviewerUserGuid == reviewer)
                    .SetColumns(item => item.ReviewedAt == now)
                    .SetColumns(item => item.IsSelfReview == isSelfReview)
                    .SetColumns(item => item.UpdatedAt == now)
                    .SetColumns(item => item.UpdatedBy == username)
                    .Where(item => item.ApprovalGuid == approvalGuid && item.ReviewStatus == "Pending")
                    .ExecuteCommandAsync();
                if (claimed != 1)
                {
                    await _db.Ado.RollbackTranAsync();
                    return ApiResponse<AttendanceApprovalDto>.Error("审核记录已处理", "APPROVAL_ALREADY_REVIEWED");
                }

                if (context.Leave != null)
                {
                    context.Leave.ReviewedBy = reviewer;
                    context.Leave.ReviewedAt = now;
                    context.Leave.CreatedAt = now;
                    context.Leave.CreatedBy = username;
                    await _db.Insertable(context.Leave).ExecuteCommandAsync();
                    await CancelNoShowApprovalsCoveredByLeaveAsync(context.Leave);
                }
                foreach (var change in context.Changes)
                {
                    var adjustment = new AttendancePunchAdjustment
                    {
                        AdjustmentGuid = change.PunchGuid,
                        StoreCode = change.StoreCode,
                        UserGuid = change.UserGuid,
                        ScheduleGuid = change.ScheduleGuid,
                        OriginalPunchGuid = change.SupersedesPunchGuid,
                        ApprovalGuid = approvalGuid,
                        PunchType = change.PunchType,
                        RequestedPunchTimeLocal = change.PunchTimeLocal,
                        RequestedPunchTimeUtc = change.PunchTimeUtc,
                        Reason = reason,
                        Status = AdjustmentStatusApplied,
                        IsManagerSelfDirect = isSelfReview,
                        RequestedByUserGuid = reviewer,
                        ReviewedByUserGuid = reviewer,
                        ReviewedAt = now,
                        CreatedAt = now,
                        CreatedBy = username,
                    };
                    await _db.Insertable(adjustment).ExecuteCommandAsync();
                    await ApplyWorkTimeAdjustmentAsync(adjustment, context.Schedule.WorkDate, ManualAdjustmentPunchSource);
                }
                await ReconcileDerivedApprovalsForScheduleAsync(context.Schedule.ScheduleGuid);
                await _db.Ado.CommitTranAsync();
            }
            catch
            {
                await _db.Ado.RollbackTranAsync();
                throw;
            }

            _chatPunchChangeNotifier?.NotifyPunchChanged(context.Schedule.UserGuid);
            return await LoadApprovalResponseAsync(approvalGuid, context.Leave == null ? "计入工时已保存" : "已转为病假");
        }

        /// <summary>漏打下班卡、又确认不了下班时间：这一段不计工时，等于驳回，但原因必填。</summary>
        private async Task<ApiResponse<AttendanceApprovalDto>> ExcludeOpenSegmentAsync(string approvalGuid, string reason)
        {
            var isMissingClockOut = await _db.Queryable<AttendanceApproval>().AnyAsync(item =>
                !item.IsDeleted && item.ApprovalGuid == approvalGuid && item.SourceType == "MissingClockOut");
            if (!isMissingClockOut)
            {
                return ApiResponse<AttendanceApprovalDto>.Error("只有漏打下班卡能选「这段不计工时」", "RESOLVE_NOT_SUPPORTED");
            }
            var reviewed = await ReviewApprovalAsync(approvalGuid, "Rejected", reason, null);
            return reviewed.Success ? await LoadApprovalResponseAsync(approvalGuid, "这段不计工时") : reviewed;
        }

        private async Task<ApiResponse<AttendanceApprovalDto>> LoadApprovalResponseAsync(string approvalGuid, string message)
        {
            var dto = ToDto(await _db.Queryable<AttendanceApproval>().FirstAsync(item => item.ApprovalGuid == approvalGuid));
            await PopulateApprovalDisplayFieldsAsync(new List<AttendanceApprovalDto> { dto });
            return ApiResponse<AttendanceApprovalDto>.OK(dto, message);
        }

        /// <summary>校验与预览；保存前会在员工锁内再算一遍。不写库。</summary>
        private async Task<ApprovalResolveContext> BuildApprovalResolveContextAsync(
            string approvalGuid,
            ResolveAttendanceApprovalDto request)
        {
            var approval = await _db.Queryable<AttendanceApproval>()
                .FirstAsync(item => !item.IsDeleted && item.ApprovalGuid == approvalGuid);
            if (approval == null)
            {
                return ApprovalResolveContext.Error("审核记录不存在", "NOT_FOUND");
            }
            var access = await ResolveManagedStoreAccessAsync(approval.StoreCode);
            if (!access.Success)
            {
                return ApprovalResolveContext.Error(access.Message, access.ErrorCode);
            }
            if (approval.ReviewStatus != "Pending")
            {
                return ApprovalResolveContext.Error("审核记录已处理", "APPROVAL_ALREADY_REVIEWED");
            }
            if (!await CurrentUserHasPermissionAsync(Permissions.Attendance.Punch.AdjustManagedStore))
            {
                return ApprovalResolveContext.Error("没有修改打卡的权限", "FORBIDDEN");
            }
            if (approval.ApplicantUserGuid.Equals(ResolveCurrentUserGuid(), StringComparison.OrdinalIgnoreCase)
                && !await CurrentUserHasPermissionAsync(Permissions.Attendance.Approval.ReviewSelf))
            {
                return ApprovalResolveContext.Error("申请人不能审核自己的考勤申请", "SELF_REVIEW_FORBIDDEN");
            }

            string? scheduleGuid = null;
            if (approval.SourceType == "Punch")
            {
                var sourcePunch = await _db.Queryable<AttendancePunch>()
                    .FirstAsync(item => !item.IsDeleted && item.PunchGuid == approval.SourceGuid);
                scheduleGuid = sourcePunch?.ScheduleGuid;
            }
            else if (approval.SourceType is "MissingClockOut" or NoShowSourceType)
            {
                scheduleGuid = approval.SourceGuid;
            }
            var schedule = string.IsNullOrWhiteSpace(scheduleGuid)
                ? null
                : await _db.Queryable<AttendanceSchedule>().FirstAsync(item =>
                    !item.IsDeleted && item.Status == "Active" && item.ScheduleGuid == scheduleGuid);
            if (schedule == null)
            {
                return ApprovalResolveContext.Error("这张卡没有对应的排班，只能批准或拒绝", "RESOLVE_NOT_SUPPORTED");
            }
            if (await IsPayPeriodLockedAsync(schedule.StoreCode, schedule.WorkDate))
            {
                return ApprovalResolveContext.Error(PeriodLockedMessage, PeriodLockedErrorCode);
            }
            return request.Action switch
            {
                ResolveActionSetWorkTime => await BuildSetWorkTimeContextAsync(approval, schedule, request),
                ResolveActionSickLeave => await BuildSickLeaveContextAsync(approval, schedule, request),
                _ => ApprovalResolveContext.Error("处理方式无效", "INVALID_RESOLVE_ACTION"),
            };
        }

        private async Task<ApprovalResolveContext> BuildSetWorkTimeContextAsync(
            AttendanceApproval approval,
            AttendanceSchedule schedule,
            ResolveAttendanceApprovalDto request)
        {
            if (!TryParseWorkTime(request.ClockInTime, out var clockIn) || !TryParseWorkTime(request.ClockOutTime, out var clockOut))
            {
                return ApprovalResolveContext.Error("时间格式不正确，请用 HH:mm", "INVALID_PUNCH_TIME");
            }
            if (await IsBlockedByAnnualLeaveAsync(schedule.StoreCode, schedule.UserGuid, schedule.WorkDate.Date)
                || (approval.SourceType == NoShowSourceType && await IsScheduleOnLeaveAsync(schedule)))
            {
                return ApprovalResolveContext.Error("员工这天已请假，不能录入工时；请先撤销请假", "LEAVE_OVERLAP");
            }

            var schedulePunches = await LoadWorkTimePunchesAsync(_db, new[] { schedule.ScheduleGuid });
            var effective = EffectivePunches(schedulePunches);
            var firstIn = effective.FirstOrDefault(item => item.PunchType == "ClockIn");
            // 最后一张是下班卡才算「有下班时间」；最后一张是上班卡说明漏打，要新加一个。
            var lastOut = effective.LastOrDefault() is { PunchType: "ClockOut" } last ? last : null;
            if ((clockIn == null && firstIn == null)
                || (clockOut == null && approval.SourceType is "MissingClockOut" or NoShowSourceType))
            {
                return ApprovalResolveContext.Error("请填写完整的上下班时间", "WORK_TIME_REQUIRED");
            }

            var timeZone = await ResolveStoreTimeZoneAsync(schedule.StoreCode, null);
            var zone = TimeZoneInfo.FindSystemTimeZoneById(timeZone);
            var nowUtc = _timeProvider.GetUtcNow().UtcDateTime;
            var changes = new List<AttendancePunch>();
            foreach (var (type, time, current) in new[] { ("ClockIn", clockIn, firstIn), ("ClockOut", clockOut, lastOut) })
            {
                if (time == null)
                {
                    continue;
                }
                var local = schedule.WorkDate.Date.Add(time.Value);
                if (zone.IsInvalidTime(local) || zone.IsAmbiguousTime(local))
                {
                    return ApprovalResolveContext.Error("这个时间落在夏令时切换时段，请换一个时间", "PUNCH_TIME_INVALID");
                }
                // 按分钟比较：打卡带秒，页面只能填到分钟，没改的时间不能当成改过。
                if (current != null
                    && !current.IsSystemAutoClockOut
                    && current.PunchTimeLocal.Date == local.Date
                    && current.PunchTimeLocal.ToString("HH:mm") == local.ToString("HH:mm"))
                {
                    continue;
                }
                var utc = ConvertStoreLocalToUtc(local, timeZone);
                if (utc > nowUtc)
                {
                    return ApprovalResolveContext.Error("计入工时的时间不能晚于现在", "PUNCH_TIME_IN_FUTURE");
                }
                changes.Add(new AttendancePunch
                {
                    PunchGuid = Guid.NewGuid().ToString(),
                    SupersedesPunchGuid = current?.PunchGuid,
                    ScheduleGuid = schedule.ScheduleGuid,
                    StoreCode = schedule.StoreCode,
                    UserGuid = schedule.UserGuid,
                    WorkDate = schedule.WorkDate.Date,
                    StoreTimeZone = timeZone,
                    PunchType = type,
                    PunchTimeLocal = local,
                    PunchTimeUtc = utc,
                    Status = "Normal",
                    Source = ManualAdjustmentPunchSource,
                });
            }
            if (changes.Count == 0)
            {
                return ApprovalResolveContext.Error("时间没有改动；按打卡时间算请选「按打卡计算」", "WORK_TIME_UNCHANGED");
            }

            // 排班不允许跨午夜，上下班都在排班当天。先直接比较这两个时间，报错比「打卡顺序不对」好懂。
            var workStart = changes.FirstOrDefault(item => item.PunchType == "ClockIn") ?? firstIn;
            var workEnd = changes.FirstOrDefault(item => item.PunchType == "ClockOut") ?? lastOut;
            if (workStart != null && workEnd != null && workEnd.PunchTimeUtc <= workStart.PunchTimeUtc)
            {
                return ApprovalResolveContext.Error("下班时间要晚于上班时间", "INVALID_WORK_TIME_RANGE");
            }
            var proposed = schedulePunches.Concat(changes).ToList();
            var segmentLimit = await ResolveSegmentLimitAsync(schedule.UserGuid, schedule.StoreCode);
            var sequence = ValidateEffectivePunchSequence(proposed, segmentLimit);
            if (!sequence.Success)
            {
                return ApprovalResolveContext.Error(sequence.Message, sequence.ErrorCode ?? "INVALID_PUNCH_SEQUENCE");
            }
            var adjacent = await GetAdjacentBusinessDayPunchesAsync(schedule.UserGuid, schedule.WorkDate);
            adjacent.AddRange(changes);
            var daily = ValidateDailyStoreSegmentLimit(
                adjacent.Where(item => item.WorkDate.Date == schedule.WorkDate.Date
                    && item.StoreCode.Equals(schedule.StoreCode, StringComparison.OrdinalIgnoreCase)),
                segmentLimit);
            if (!daily.Success)
            {
                return ApprovalResolveContext.Error(daily.Message, daily.ErrorCode ?? "SEGMENT_LIMIT_REACHED");
            }
            if (HasCrossScheduleOverlap(adjacent))
            {
                return ApprovalResolveContext.Error("修改后与其他排班或分店的班段重叠", "PUNCH_TIME_OVERLAP");
            }

            var settings = await GetOrCreateSettingsModelAsync();
            var one = new List<AttendanceSchedule> { schedule };
            var before = (await ComputeSchedulePayAsync(one, settings, includePending: false))[schedule.ScheduleGuid];
            var after = (await ComputeSchedulePayCoreAsync(one, settings, includePending: false, changes))[schedule.ScheduleGuid];
            var makeupLost = await EstimateMakeupLossAsync(
                schedule, _ => (after.ShortMinutes, after.AvailableMinutes), settings);
            var preview = new AttendanceApprovalResolvePreviewDto
            {
                ScheduleGuid = schedule.ScheduleGuid,
                PaidMinutesBefore = before.PaidMinutes,
                PaidMinutesAfter = after.Pay.PaidMinutes
                    + (makeupLost > 0 ? 0 : Math.Min(before.MakeupMinutes, after.MakeupCapMinutes)),
                MakeupMinutesLost = makeupLost,
            };
            preview.PreviewRevision = BuildResolveRevision(
                approval,
                schedule,
                effective,
                $"{clockIn:hh\\:mm}-{clockOut:hh\\:mm}",
                preview);
            return new ApprovalResolveContext(null, null, approval, schedule, changes, null, preview);
        }

        private async Task<ApprovalResolveContext> BuildSickLeaveContextAsync(
            AttendanceApproval approval,
            AttendanceSchedule schedule,
            ResolveAttendanceApprovalDto request)
        {
            if (approval.SourceType != NoShowSourceType)
            {
                return ApprovalResolveContext.Error("只有整班没打卡的缺勤能转病假", "RESOLVE_NOT_SUPPORTED");
            }
            var employeeType = await _db.Queryable<EmployeeProfile>()
                .Where(item => !item.IsDeleted && item.UserGUID == schedule.UserGuid)
                .Select(item => item.EmployeeType)
                .FirstAsync();
            if (employeeType is not EmployeeType.FullTime and not EmployeeType.PartTime)
            {
                return ApprovalResolveContext.Error("只有全职或兼职员工能转病假", "PAID_LEAVE_NOT_ELIGIBLE");
            }
            if ((await LoadWorkTimePunchesAsync(_db, new[] { schedule.ScheduleGuid })).Count > 0)
            {
                return ApprovalResolveContext.Error("已有打卡的班不能转病假", "SICK_LEAVE_SCHEDULE_PUNCHED");
            }
            var workDate = schedule.WorkDate.Date;
            var overlapping = await _db.Queryable<AttendanceLeaveRequest>()
                .Where(item => !item.IsDeleted && item.StoreCode == schedule.StoreCode && item.UserGuid == schedule.UserGuid
                    && (item.Status == "Pending" || item.Status == "Approved")
                    && item.StartDate <= workDate && item.EndDate >= workDate)
                .ToListAsync();
            foreach (var existing in overlapping)
            {
                // 同一天两个班各转一次病假是允许的：只要不是同一个班就不算重复。
                var conflicts = existing.LeaveType == PaidSickLeaveType && ParseJsonStringList(existing.ScheduleGuids).Count > 0
                    ? ParseJsonStringList(existing.ScheduleGuids).Contains(schedule.ScheduleGuid, StringComparer.OrdinalIgnoreCase)
                    : (await ResolveLeaveCoveredDatesAsync(existing)).Contains(workDate);
                if (conflicts)
                {
                    return ApprovalResolveContext.Error("员工这天已有请假记录，请先处理那条请假", "LEAVE_OVERLAP");
                }
            }

            var hours = PayrollCalculator.Round2(SickLeaveHoursForSchedule(schedule));
            var reason = request.Reason?.Trim() ?? string.Empty;
            var leave = new AttendanceLeaveRequest
            {
                LeaveGuid = Guid.NewGuid().ToString(),
                StoreCode = schedule.StoreCode,
                UserGuid = schedule.UserGuid,
                LeaveType = PaidSickLeaveType,
                StartDate = workDate,
                EndDate = workDate,
                Reason = reason,
                Status = "Approved",
                // 与店长补录的病假同一种记录：工时统计能看到来源，也能在同一处撤销。
                ReviewRemark = ManualLeaveRemarkPrefix + reason,
                PaidHours = hours,
                ScheduleGuids = SerializeStringList(new List<string> { schedule.ScheduleGuid }),
            };
            var preview = new AttendanceApprovalResolvePreviewDto
            {
                ScheduleGuid = schedule.ScheduleGuid,
                PaidMinutesBefore = 0,
                PaidMinutesAfter = (int)Math.Round(hours * 60m, MidpointRounding.AwayFromZero),
            };
            preview.PreviewRevision = BuildResolveRevision(
                approval, schedule, Array.Empty<AttendancePunch>(), ResolveActionSickLeave, preview);
            return new ApprovalResolveContext(null, null, approval, schedule, new List<AttendancePunch>(), leave, preview);
        }

        /// <summary>空值表示不改这个时间，返回 true；填了但格式不对返回 false。</summary>
        private static bool TryParseWorkTime(string? value, out TimeSpan? time)
        {
            time = null;
            if (string.IsNullOrWhiteSpace(value))
            {
                return true;
            }
            if (!TimeSpan.TryParseExact(value.Trim(), @"hh\:mm", CultureInfo.InvariantCulture, out var parsed)
                || parsed >= TimeSpan.FromDays(1))
            {
                return false;
            }
            time = parsed;
            return true;
        }

        /// <summary>预览版本：覆盖店长当时看到的排班、打卡、填写的时间和工时结果；原因不影响结果，不进版本。</summary>
        private static string BuildResolveRevision(
            AttendanceApproval approval,
            AttendanceSchedule schedule,
            IEnumerable<AttendancePunch> effectivePunches,
            string requested,
            AttendanceApprovalResolvePreviewDto preview) =>
            Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(string.Join(
                "|",
                approval.ApprovalGuid,
                schedule.ScheduleGuid,
                schedule.StartTime,
                schedule.EndTime,
                schedule.MealBreakCount?.ToString() ?? "auto",
                string.Join(",", effectivePunches.Select(item => $"{item.PunchGuid}:{item.PunchTimeUtc:O}")),
                requested,
                preview.PaidMinutesBefore,
                preview.PaidMinutesAfter,
                preview.MakeupMinutesLost))));

        // ---------------- 恢复按打卡计算 ----------------

        public async Task<ApiResponse<bool>> RestoreManagedWorkTimeAsync(RestoreAttendanceWorkTimeDto request)
        {
            var approvalGuid = NormalizeOptional(request.ApprovalGuid, 50);
            return approvalGuid != null
                ? await ReopenWeeklyMakeupAsync(approvalGuid)
                : await RestorePunchTimesAsync(NormalizeOptional(request.ScheduleGuid, 50) ?? string.Empty);
        }

        /// <summary>撤掉店长改过的时间，工时回到原始打卡；处理过的审核卡作废，由对账重新生成待审。</summary>
        private async Task<ApiResponse<bool>> RestorePunchTimesAsync(string scheduleGuid)
        {
            var schedule = await _db.Queryable<AttendanceSchedule>().FirstAsync(item =>
                !item.IsDeleted && item.Status == "Active" && item.ScheduleGuid == scheduleGuid);
            if (schedule == null)
            {
                return ApiResponse<bool>.Error("班次不存在或已失效，请刷新", "SCHEDULE_NOT_FOUND");
            }
            var denied = await CheckRestoreAccessAsync(schedule.StoreCode, schedule.UserGuid);
            if (denied != null)
            {
                return denied;
            }
            if (schedule.Remark?.StartsWith(ManualEntryScheduleRemarkPrefix, StringComparison.Ordinal) == true)
            {
                return ApiResponse<bool>.Error("这个班是补录时新建的，请用「撤销补录」", "RESTORE_USE_REVOKE_ENTRY");
            }

            var resource = AttendanceDailyMutationLock.BuildResource(schedule.UserGuid, schedule.StoreCode, schedule.WorkDate);
            await using var processLock = await AttendanceDailyMutationLock.AcquireProcessAsync(resource);
            await _db.Ado.BeginTranAsync(IsolationLevel.Serializable);
            try
            {
                await AttendanceDailyMutationLock.AcquireDatabaseAsync(_db, resource);
                if (await IsPayPeriodLockedAsync(schedule.StoreCode, schedule.WorkDate))
                {
                    await _db.Ado.RollbackTranAsync();
                    return PayPeriodLocked<bool>();
                }
                var now = _timeProvider.GetUtcNow().UtcDateTime;
                var username = _currentUserService.GetCurrentUsername();
                var restored = await _db.Updateable<AttendancePunchAdjustment>()
                    .SetColumns(item => item.Status == AdjustmentStatusRevoked)
                    .SetColumns(item => item.UpdatedAt == now)
                    .SetColumns(item => item.UpdatedBy == username)
                    .Where(item => !item.IsDeleted && item.IsWorkTimeOnly && item.Status == AdjustmentStatusApplied
                        && item.ScheduleGuid == scheduleGuid)
                    .ExecuteCommandAsync();
                var punchGuids = await _db.Queryable<AttendancePunch>()
                    .Where(item => !item.IsDeleted && item.ScheduleGuid == scheduleGuid)
                    .Select(item => item.PunchGuid)
                    .ToListAsync();
                var reviewed = (await _db.Queryable<AttendanceApproval>()
                        .Where(item => !item.IsDeleted
                            && (item.ReviewStatus == "Approved" || item.ReviewStatus == "Rejected")
                            && (item.SourceGuid == scheduleGuid || punchGuids.Contains(item.SourceGuid)))
                        .ToListAsync())
                    .Where(item => item.SourceType is "Punch" or "MissingClockOut" or NoShowSourceType)
                    .ToList();
                if (await IsScheduleOnLeaveAsync(schedule))
                {
                    // 转成病假的要先撤销病假；那时缺勤卡会一起作废。
                    reviewed.RemoveAll(item => item.SourceType == NoShowSourceType);
                }
                if (restored == 0 && reviewed.Count == 0)
                {
                    await _db.Ado.RollbackTranAsync();
                    return ApiResponse<bool>.Error("这个班已经是按打卡计算", "NOTHING_TO_RESTORE");
                }
                await CancelReviewedApprovalsAsync(reviewed, "已恢复按打卡计算");
                await ReconcileDerivedApprovalsForScheduleAsync(scheduleGuid);
                await _db.Ado.CommitTranAsync();
            }
            catch
            {
                await _db.Ado.RollbackTranAsync();
                throw;
            }
            _chatPunchChangeNotifier?.NotifyPunchChanged(schedule.UserGuid);
            return ApiResponse<bool>.OK(true, "已恢复按打卡计算");
        }

        /// <summary>把批准过或选了「不补」的补工时重新打开；合计已经不够的直接作废。</summary>
        private async Task<ApiResponse<bool>> ReopenWeeklyMakeupAsync(string approvalGuid)
        {
            var row = await _db.Queryable<AttendanceApproval>().FirstAsync(item =>
                !item.IsDeleted && item.ApprovalGuid == approvalGuid && item.SourceType == WeeklyMakeupSourceType);
            if (row == null)
            {
                return ApiResponse<bool>.Error("补工时记录不存在", "NOT_FOUND");
            }
            var denied = await CheckRestoreAccessAsync(row.StoreCode, row.ApplicantUserGuid);
            if (denied != null)
            {
                return denied;
            }
            var weekStart = row.MakeupWeekStart!.Value.Date;
            var resource = AttendanceDailyMutationLock.BuildResource(row.ApplicantUserGuid, row.StoreCode, weekStart);
            await using var processLock = await AttendanceDailyMutationLock.AcquireProcessAsync(resource);
            await _db.Ado.BeginTranAsync(IsolationLevel.Serializable);
            try
            {
                await AttendanceDailyMutationLock.AcquireDatabaseAsync(_db, resource);
                if (await IsPayPeriodLockedAsync(row.StoreCode, weekStart, weekStart.AddDays(6)))
                {
                    await _db.Ado.RollbackTranAsync();
                    return PayPeriodLocked<bool>();
                }
                row = await _db.Queryable<AttendanceApproval>().FirstAsync(item => item.ApprovalGuid == approvalGuid);
                if (row.ReviewStatus is not "Approved" and not "Rejected")
                {
                    await _db.Ado.RollbackTranAsync();
                    return ApiResponse<bool>.Error("这条补工时还没处理，不用恢复", "NOTHING_TO_RESTORE");
                }
                await CancelReviewedApprovalsAsync(new[] { row }, "已重新打开");
                // 作废后重新合计：还够就用同一行变回待处理。
                await ReconcileWeeklyMakeupAsync(row.ApplicantUserGuid, row.StoreCode, weekStart);
                await _db.Ado.CommitTranAsync();
            }
            catch
            {
                await _db.Ado.RollbackTranAsync();
                throw;
            }
            return ApiResponse<bool>.OK(true, "补工时已重新待处理");
        }

        private async Task<ApiResponse<bool>?> CheckRestoreAccessAsync(string storeCode, string userGuid)
        {
            var access = await ResolveManagedStoreAccessAsync(storeCode);
            if (!access.Success)
            {
                return ApiResponse<bool>.Error(access.Message, access.ErrorCode);
            }
            if (!await CurrentUserHasPermissionAsync(Permissions.Attendance.Punch.AdjustManagedStore))
            {
                return ApiResponse<bool>.Error("没有修改打卡的权限", "FORBIDDEN");
            }
            return userGuid.Equals(ResolveCurrentUserGuid(), StringComparison.OrdinalIgnoreCase)
                && !await CurrentUserHasPermissionAsync(Permissions.Attendance.Approval.ReviewSelf)
                    ? ApiResponse<bool>.Error("不能处理自己的考勤", "SELF_REVIEW_FORBIDDEN")
                    : null;
        }

        /// <summary>已处理的卡作废：处理人和处理时间保留，原来的结论写进备注，事后能查。</summary>
        private async Task CancelReviewedApprovalsAsync(IEnumerable<AttendanceApproval> rows, string note)
        {
            var now = _timeProvider.GetUtcNow().UtcDateTime;
            var username = _currentUserService.GetCurrentUsername();
            foreach (var row in rows)
            {
                var remark = $"{note}（原处理：{row.ReviewStatus}，{row.ReviewRemark ?? "无备注"}）";
                row.ReviewStatus = "Cancelled";
                row.ReviewRemark = remark.Length <= ReviewRemarkMaxLength ? remark : remark[..ReviewRemarkMaxLength];
                row.UpdatedAt = now;
                row.UpdatedBy = username;
                await _db.Updateable(row).ExecuteCommandAsync();
            }
        }

        /// <summary>缺勤转成的病假被撤销时，作废原来那张「不是缺勤」的卡，之后才能重新生成缺勤待审。</summary>
        private async Task CancelSickLeaveNoShowApprovalsAsync(IReadOnlyCollection<string> scheduleGuids)
        {
            if (scheduleGuids.Count == 0)
            {
                return;
            }
            var guids = scheduleGuids.ToList();
            await CancelReviewedApprovalsAsync(
                await _db.Queryable<AttendanceApproval>()
                    .Where(item => !item.IsDeleted && item.SourceType == NoShowSourceType && item.ReviewStatus == "Rejected"
                        && guids.Contains(item.SourceGuid))
                    .ToListAsync(),
                "病假已撤销");
        }

        // ---------------- 展示：处理结果、原始打卡对照 ----------------

        /// <summary>审核卡的处理结果；待处理、已取消和其他类型为 null。</summary>
        private static string? ResolveApprovalResolution(
            AttendanceApprovalDto approval,
            IReadOnlySet<string> editedApprovalGuids,
            IReadOnlySet<string> sickLeaveScheduleGuids)
        {
            if (approval.ReviewStatus is not "Approved" and not "Rejected")
            {
                return null;
            }
            if (editedApprovalGuids.Contains(approval.ApprovalGuid))
            {
                return "WorkTimeEdited";
            }
            var approved = approval.ReviewStatus == "Approved";
            return approval.SourceType switch
            {
                "Punch" => approved ? "ByPunch" : null,
                // 改版前填了实际下班时间的漏下班，结案就是 Approved。
                "MissingClockOut" => approved ? "WorkTimeEdited" : "SegmentExcluded",
                // 改版前直接「拒绝」的缺勤卡没有录入时间也没有病假，只能说明店长认为不是缺勤。
                NoShowSourceType => approved ? "NoShowConfirmed"
                    : sickLeaveScheduleGuids.Contains(approval.SourceGuid) ? "SickLeave" : "NotAbsent",
                WeeklyMakeupSourceType => approved ? "MakeupApproved" : "MakeupDeclined",
                _ => null,
            };
        }

        /// <summary>这些员工已批准的病假各覆盖哪些班，用来认出「缺勤转病假」。</summary>
        private async Task<HashSet<string>> LoadSickLeaveScheduleGuidsAsync(IEnumerable<AttendanceApprovalDto> approvals)
        {
            var users = approvals
                .Where(item => item.SourceType == NoShowSourceType && item.ReviewStatus == "Rejected")
                .Select(item => item.ApplicantUserGuid)
                .Distinct()
                .ToList();
            return users.Count == 0
                ? new HashSet<string>(StringComparer.OrdinalIgnoreCase)
                : (await _db.Queryable<AttendanceLeaveRequest>()
                        .Where(item => !item.IsDeleted && item.LeaveType == PaidSickLeaveType && item.Status == "Approved"
                            && users.Contains(item.UserGuid))
                        .Select(item => item.ScheduleGuids)
                        .ToListAsync())
                    .SelectMany(ParseJsonStringList)
                    .ToHashSet(StringComparer.OrdinalIgnoreCase);
        }

        /// <summary>漏打下班卡的班，员工最后一次扫的上班卡时间；只看员工自己扫的，不看店长改过的。</summary>
        private async Task<Dictionary<string, string>> LoadLastClockInTimesAsync(IEnumerable<AttendanceApprovalDto> approvals)
        {
            var guids = approvals
                .Where(item => item.SourceType == "MissingClockOut")
                .Select(item => item.SourceGuid)
                .Distinct()
                .ToList();
            return guids.Count == 0
                ? new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
                : (await LoadWorkTimePunchesAsync(_db, guids))
                    .Where(item => item.PunchType == "ClockIn" && IsEmployeeScan(item))
                    .GroupBy(item => item.ScheduleGuid!, StringComparer.OrdinalIgnoreCase)
                    .ToDictionary(
                        group => group.Key,
                        group => group.Max(item => item.PunchTimeLocal).ToString("HH:mm", CultureInfo.InvariantCulture),
                        StringComparer.OrdinalIgnoreCase);
        }

        private static List<AttendanceRawPunchDto> ToRawPunchDtos(IEnumerable<AttendancePunch> punches) =>
            punches.Where(IsEmployeeScan)
                .OrderBy(item => item.PunchTimeUtc)
                .ThenBy(item => item.Id)
                .Select(item => new AttendanceRawPunchDto
                {
                    PunchGuid = item.PunchGuid,
                    PunchType = item.PunchType,
                    Time = item.PunchTimeLocal.ToString("HH:mm", CultureInfo.InvariantCulture),
                })
                .ToList();

        /// <summary>
        /// 每个班的原始打卡、现在生效的时间修改、处理结果。
        /// 改版前的修正卡、补录卡存在打卡表里，按来源同样当成「计入工时」显示，不当成员工打的卡。
        /// </summary>
        private async Task<Dictionary<string, AttendanceWorkTimeTraceDto>> LoadWorkTimeTracesAsync(
            IReadOnlyCollection<string> scheduleGuids)
        {
            var result = new Dictionary<string, AttendanceWorkTimeTraceDto>(StringComparer.OrdinalIgnoreCase);
            if (scheduleGuids.Count == 0)
            {
                return result;
            }
            var guids = scheduleGuids.Distinct(StringComparer.OrdinalIgnoreCase).ToList();
            var punches = (await LoadWorkTimePunchesAsync(_db, guids))
                .ToLookup(item => item.ScheduleGuid!, StringComparer.OrdinalIgnoreCase);
            var adjustments = (await _db.Queryable<AttendancePunchAdjustment>()
                    .Where(item => !item.IsDeleted && item.Status == AdjustmentStatusApplied
                        && item.ScheduleGuid != null && guids.Contains(item.ScheduleGuid))
                    .ToListAsync())
                .ToDictionary(item => item.AdjustmentGuid, StringComparer.OrdinalIgnoreCase);
            var reviewed = (await _db.Queryable<AttendanceApproval>()
                    .Where(item => !item.IsDeleted && guids.Contains(item.SourceGuid)
                        && (item.SourceType == "MissingClockOut" || item.SourceType == NoShowSourceType)
                        && (item.ReviewStatus == "Approved" || item.ReviewStatus == "Rejected"))
                    .ToListAsync())
                .ToLookup(item => item.SourceGuid, StringComparer.OrdinalIgnoreCase);
            var names = await ResolveUserDisplayNamesAsync(
                adjustments.Values.Select(item => item.ReviewedByUserGuid ?? item.RequestedByUserGuid));

            foreach (var scheduleGuid in guids)
            {
                var rows = punches[scheduleGuid].ToList();
                var byGuid = rows.ToDictionary(item => item.PunchGuid, StringComparer.OrdinalIgnoreCase);
                var trace = new AttendanceWorkTimeTraceDto { RawPunches = ToRawPunchDtos(rows) };
                foreach (var punch in EffectivePunches(rows).Where(item => !IsEmployeeScan(item) && !item.IsSystemAutoClockOut))
                {
                    // 旧数据可能改过好几次：顺着「顶替」一直找到员工打的那张。
                    var original = punch;
                    while (original.SupersedesPunchGuid != null
                        && byGuid.TryGetValue(original.SupersedesPunchGuid, out var previous)
                        && previous != original)
                    {
                        original = previous;
                    }
                    adjustments.TryGetValue(punch.AdjustmentGuid ?? string.Empty, out var adjustment);
                    trace.Edits.Add(new AttendanceWorkTimeEditDto
                    {
                        PunchType = punch.PunchType,
                        Time = punch.PunchTimeLocal.ToString("HH:mm", CultureInfo.InvariantCulture),
                        OriginalTime = IsEmployeeScan(original)
                            ? original.PunchTimeLocal.ToString("HH:mm", CultureInfo.InvariantCulture)
                            : null,
                        Reason = adjustment?.Reason ?? punch.Remark,
                        ByName = adjustment == null
                            ? punch.CreatedBy
                            : names.GetValueOrDefault(adjustment.ReviewedByUserGuid ?? adjustment.RequestedByUserGuid),
                        At = punch.CreatedAt,
                    });
                }
                var excluded = reviewed[scheduleGuid].FirstOrDefault(item =>
                    item.SourceType == "MissingClockOut" && item.ReviewStatus == "Rejected");
                trace.IsSegmentExcluded = excluded != null;
                trace.ExcludedReason = excluded?.ReviewRemark;
                trace.CanRestore = excluded != null
                    || rows.Any(item => IsWorkTimePunch(item.PunchGuid, item.AdjustmentGuid))
                    || reviewed[scheduleGuid].Any(item => item.SourceType == NoShowSourceType && item.ReviewStatus == "Approved");
                result[scheduleGuid] = trace;
            }
            return result;
        }
    }
}

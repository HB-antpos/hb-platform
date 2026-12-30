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
    // partial：加班由店长主动创建。
    // 早到 / 晚走只按排班时段计工时，系统不再据此生成加班待审；要计薪就由店长填时长创建一条加班。
    // 不新建表：沿用 AttendanceApproval 的 Overtime 类型，IsManagerCreated = true。
    // 保存即生效；只有店长给自己创建、又没有「审核本人申请」权限时才是待审，由别人批。
    // 修改 = 旧记录改 Cancelled 再插一条，撤销 = 改 Cancelled，全程不删记录。
    public partial class AttendanceReactService
    {
        internal const string OvertimeSourceType = "Overtime";
        /// <summary>每个班次的加班合计上限：4 小时。</summary>
        internal const int ManagerOvertimeMaxMinutes = 240;
        /// <summary>
        /// 超出排班满多少分钟才在页面上提示「超 N」。早到几分钟是常态，不设下限的话几乎每个格子都会亮；
        /// 只影响提示，不影响能不能创建，也不影响工时。
        /// </summary>
        internal const int OutsideScheduleHintMinutes = 15;
        private const int OvertimeReasonMaxLength = 300;
        private const int OvertimeRemarkMaxLength = 500;
        private const int OvertimeShiftDefaultDays = 28;
        private const int OvertimeShiftMaxDays = 62;

        private sealed class ManagerOvertimeContext
        {
            public string? ErrorMessage { get; private init; }
            public string ErrorCode { get; private init; } = "OVERTIME_INVALID";
            public AttendanceSchedule Schedule { get; private init; } = new();
            public AttendanceApproval? Replaced { get; private init; }
            public AttendanceManagerOvertimePreviewDto Preview { get; private init; } = new();

            public static ManagerOvertimeContext Error(string message, string? errorCode) =>
                new() { ErrorMessage = message, ErrorCode = errorCode ?? "OVERTIME_INVALID" };

            public static ManagerOvertimeContext OK(
                AttendanceSchedule schedule,
                AttendanceApproval? replaced,
                AttendanceManagerOvertimePreviewDto preview) =>
                new() { Schedule = schedule, Replaced = replaced, Preview = preview };
        }

        public async Task<ApiResponse<List<AttendanceOvertimeShiftDto>>> GetManagedOvertimeShiftsAsync(
            AttendanceOvertimeShiftQueryDto query)
        {
            if (string.IsNullOrWhiteSpace(query.StoreCode))
            {
                return ApiResponse<List<AttendanceOvertimeShiftDto>>.Error("分店代码不能为空", "STORE_REQUIRED");
            }
            var storeCode = query.StoreCode.Trim();
            var access = await ResolveManagedStoreAccessAsync(storeCode);
            if (!access.Success)
            {
                return ApiResponse<List<AttendanceOvertimeShiftDto>>.Error(access.Message, access.ErrorCode);
            }

            var schedulesQuery = _db.Queryable<AttendanceSchedule>()
                .Where(item => !item.IsDeleted && item.Status == "Active" && item.StoreCode == storeCode);
            if (!string.IsNullOrWhiteSpace(query.ScheduleGuid))
            {
                var scheduleGuid = query.ScheduleGuid.Trim();
                schedulesQuery = schedulesQuery.Where(item => item.ScheduleGuid == scheduleGuid);
            }
            else
            {
                var storeToday = ConvertUtcToStoreLocal(
                    _timeProvider.GetUtcNow().UtcDateTime,
                    await ResolveStoreTimeZoneAsync(storeCode, null)).Date;
                var to = (query.ToDate ?? storeToday).Date;
                var from = (query.FromDate ?? to.AddDays(-(OvertimeShiftDefaultDays - 1))).Date;
                if (from > to || (to - from).TotalDays >= OvertimeShiftMaxDays)
                {
                    return ApiResponse<List<AttendanceOvertimeShiftDto>>.Error(
                        $"日期区间不正确，最多查 {OvertimeShiftMaxDays} 天",
                        "INVALID_DATE_RANGE");
                }
                var until = to.AddDays(1);
                schedulesQuery = schedulesQuery.Where(item => item.WorkDate >= from && item.WorkDate < until);
            }
            if (!string.IsNullOrWhiteSpace(query.UserGuid))
            {
                var userGuid = query.UserGuid.Trim();
                schedulesQuery = schedulesQuery.Where(item => item.UserGuid == userGuid);
            }

            var schedules = await schedulesQuery.ToListAsync();
            var pays = await ComputeSchedulePayAsync(schedules, await GetOrCreateSettingsModelAsync(), includePending: false);
            var names = await ResolveUserDisplayNamesAsync(
                schedules.Select(item => (string?)item.UserGuid).Concat(OvertimeCreatorGuids(pays.Values)));
            var lockedPeriods = await _db.Queryable<AttendancePayPeriod>()
                .Where(item => item.StoreCode == storeCode && item.Status == PayPeriodStatusSubmitted)
                .ToListAsync();

            var shifts = new List<AttendanceOvertimeShiftDto>();
            foreach (var pay in pays.Values
                .OrderByDescending(item => item.Schedule.WorkDate)
                .ThenByDescending(item => item.Schedule.StartTime))
            {
                var date = pay.Schedule.WorkDate.Date;
                var locked = lockedPeriods.Any(item => item.PeriodStart.Date <= date
                    && item.PeriodStart.Date.AddDays(Math.Max(1, item.Weeks) * 7) > date);
                shifts.Add(new AttendanceOvertimeShiftDto
                {
                    ScheduleGuid = pay.Schedule.ScheduleGuid,
                    StoreCode = pay.Schedule.StoreCode,
                    UserGuid = pay.Schedule.UserGuid,
                    UserName = names.GetValueOrDefault(pay.Schedule.UserGuid),
                    WorkDate = date,
                    ScheduleStart = pay.Schedule.StartTime.ToString(@"hh\:mm", CultureInfo.InvariantCulture),
                    ScheduleEnd = pay.Schedule.EndTime.ToString(@"hh\:mm", CultureInfo.InvariantCulture),
                    Segments = pay.Segments,
                    WorkedMinutes = pay.Pay.WorkedMinutes,
                    OutsideScheduleMinutes = pay.OutsideScheduleMinutes,
                    EarlyOutsideMinutes = pay.Pay.EarlyOutsideMinutes,
                    LateOutsideMinutes = pay.Pay.LateOutsideMinutes,
                    OvertimeMinutes = pay.Pay.OvertimeMinutes,
                    PaidMinutes = pay.PaidMinutes,
                    CanCreateOvertime = pay.IsCompleted && !locked,
                    SuggestOvertime = pay.SuggestOvertime && !locked,
                    IsPeriodLocked = locked,
                    Overtimes = ToOvertimeRecordDtos(pay.Overtimes, names),
                });
            }
            return ApiResponse<List<AttendanceOvertimeShiftDto>>.OK(shifts);
        }

        public async Task<ApiResponse<AttendanceManagerOvertimePreviewDto>> PreviewManagedOvertimeAsync(
            SaveAttendanceManagerOvertimeDto request)
        {
            var context = await BuildManagerOvertimeContextAsync(request);
            return context.ErrorMessage == null
                ? ApiResponse<AttendanceManagerOvertimePreviewDto>.OK(context.Preview)
                : ApiResponse<AttendanceManagerOvertimePreviewDto>.Error(context.ErrorMessage, context.ErrorCode);
        }

        /// <summary>创建加班；带 ReplaceApprovalGuid 时是修改（旧记录改 Cancelled 再插一条）。</summary>
        public async Task<ApiResponse<AttendanceOvertimeRecordDto>> SaveManagedOvertimeAsync(
            SaveAttendanceManagerOvertimeDto request)
        {
            var reason = request.Reason?.Trim() ?? string.Empty;
            if (reason.Length == 0)
            {
                return ApiResponse<AttendanceOvertimeRecordDto>.Error("加班原因不能为空", "REASON_REQUIRED");
            }
            if (reason.Length > OvertimeReasonMaxLength)
            {
                return ApiResponse<AttendanceOvertimeRecordDto>.Error(
                    $"加班原因不能超过 {OvertimeReasonMaxLength} 个字", "REASON_TOO_LONG");
            }
            var context = await BuildManagerOvertimeContextAsync(request);
            if (context.ErrorMessage != null)
            {
                return ApiResponse<AttendanceOvertimeRecordDto>.Error(context.ErrorMessage, context.ErrorCode);
            }

            var mutationResource = AttendanceDailyMutationLock.BuildResource(
                context.Schedule.UserGuid, context.Schedule.StoreCode, context.Schedule.WorkDate);
            await using var processLock = await AttendanceDailyMutationLock.AcquireProcessAsync(mutationResource);
            AttendanceApproval created;
            // Serializable：合计 240 分钟上限与预览版本依据的快照要保持到写入提交。
            await _db.Ado.BeginTranAsync(IsolationLevel.Serializable);
            try
            {
                await AttendanceDailyMutationLock.AcquireDatabaseAsync(_db, mutationResource);
                // 锁内重算：别人刚改了打卡、排班或加班，都会让预览版本变化。
                context = await BuildManagerOvertimeContextAsync(request);
                if (context.ErrorMessage != null)
                {
                    await _db.Ado.RollbackTranAsync();
                    return ApiResponse<AttendanceOvertimeRecordDto>.Error(context.ErrorMessage, context.ErrorCode);
                }
                if (!string.Equals(request.PreviewRevision, context.Preview.PreviewRevision, StringComparison.Ordinal))
                {
                    await _db.Ado.RollbackTranAsync();
                    return ApiResponse<AttendanceOvertimeRecordDto>.Error(
                        "打卡、排班或加班刚刚有变化，请核对后重新提交", "OVERTIME_PREVIEW_STALE");
                }

                // 改版前系统生成的待审与店长创建的加班不能并存，否则同一段时间会被批两次。
                await CancelLegacyPendingOvertimeAsync(context.Schedule.ScheduleGuid);
                if (context.Replaced != null)
                {
                    await CancelManagerOvertimeRowAsync(context.Replaced, $"已修改为 {request.Minutes} 分钟");
                }

                var now = _timeProvider.GetUtcNow().UtcDateTime;
                var operatorGuid = ResolveCurrentUserGuid();
                var pending = context.Preview.RequiresApproval;
                created = new AttendanceApproval
                {
                    ApprovalGuid = Guid.NewGuid().ToString(),
                    SourceType = OvertimeSourceType,
                    SourceGuid = context.Schedule.ScheduleGuid,
                    StoreCode = context.Schedule.StoreCode,
                    ApplicantUserGuid = context.Schedule.UserGuid,
                    IsManagerCreated = true,
                    CandidateOvertimeMinutes = request.Minutes,
                    ApprovedOvertimeMinutes = pending ? null : request.Minutes,
                    ReviewStatus = pending ? "Pending" : "Approved",
                    ReviewerUserGuid = pending ? null : operatorGuid,
                    ReviewedAt = pending ? null : now,
                    ReviewRemark = reason,
                    IsSelfReview = !pending
                        && string.Equals(context.Schedule.UserGuid, operatorGuid, StringComparison.OrdinalIgnoreCase),
                    CreatedAt = now,
                    CreatedBy = _currentUserService.GetCurrentUsername(),
                };
                await _db.Insertable(created).ExecuteCommandAsync();
                // 算成加班的早到、晚走不能再拿去补工时：重新合计，已批准的可能退回待审。
                await ReconcileWeeklyMakeupAsync(
                    context.Schedule.UserGuid, context.Schedule.StoreCode, GetWeekStart(context.Schedule.WorkDate));
                await _db.Ado.CommitTranAsync();
            }
            catch (Exception exception) when (AttendancePunchPersistenceException.IsUniqueConstraintViolation(exception))
            {
                await _db.Ado.RollbackTranAsync();
                return ApiResponse<AttendanceOvertimeRecordDto>.Error(
                    "这个班次已有待审的加班，请刷新后修改那一条", "OVERTIME_PENDING_EXISTS");
            }
            catch
            {
                await _db.Ado.RollbackTranAsync();
                throw;
            }

            var names = await ResolveUserDisplayNamesAsync(OvertimeCreatorGuids(new[] { created }));
            return ApiResponse<AttendanceOvertimeRecordDto>.OK(
                ToOvertimeRecordDtos(new[] { created }, names)[0],
                created.ReviewStatus == "Pending" ? "加班已提交，等其他人审核" : "加班已生效");
        }

        /// <summary>撤销一条店长创建的加班（已生效或待审），周期提交前可做。</summary>
        public async Task<ApiResponse<bool>> RevokeManagedOvertimeAsync(RevokeAttendanceManagerOvertimeDto request)
        {
            var approvalGuid = request.ApprovalGuid?.Trim() ?? string.Empty;
            var row = await _db.Queryable<AttendanceApproval>().FirstAsync(item =>
                !item.IsDeleted && item.ApprovalGuid == approvalGuid && item.SourceType == OvertimeSourceType);
            if (row == null)
            {
                return ApiResponse<bool>.Error("加班记录不存在", "OVERTIME_NOT_FOUND");
            }
            var access = await ResolveManagedStoreAccessAsync(row.StoreCode);
            if (!access.Success)
            {
                return ApiResponse<bool>.Error(access.Message, access.ErrorCode);
            }

            var mutationResource = AttendanceDailyMutationLock.BuildResource(row.ApplicantUserGuid, row.StoreCode, default);
            await using var processLock = await AttendanceDailyMutationLock.AcquireProcessAsync(mutationResource);
            await _db.Ado.BeginTranAsync(IsolationLevel.Serializable);
            try
            {
                await AttendanceDailyMutationLock.AcquireDatabaseAsync(_db, mutationResource);
                row = await _db.Queryable<AttendanceApproval>().FirstAsync(item =>
                    !item.IsDeleted && item.ApprovalGuid == approvalGuid);
                if (row == null || !IsLiveManagerOvertime(row))
                {
                    await _db.Ado.RollbackTranAsync();
                    return ApiResponse<bool>.Error("这条加班已不能撤销，请刷新", "OVERTIME_NOT_EDITABLE");
                }
                var scheduleGuid = row.SourceGuid;
                var schedule = await _db.Queryable<AttendanceSchedule>()
                    .FirstAsync(item => item.ScheduleGuid == scheduleGuid);
                if (schedule != null && await IsPayPeriodLockedAsync(row.StoreCode, schedule.WorkDate))
                {
                    await _db.Ado.RollbackTranAsync();
                    return PayPeriodLocked<bool>();
                }
                await CancelManagerOvertimeRowAsync(row, "已撤销");
                if (schedule != null)
                {
                    await ReconcileWeeklyMakeupAsync(schedule.UserGuid, schedule.StoreCode, GetWeekStart(schedule.WorkDate));
                }
                await _db.Ado.CommitTranAsync();
            }
            catch
            {
                await _db.Ado.RollbackTranAsync();
                throw;
            }
            return ApiResponse<bool>.OK(true, "加班已撤销");
        }

        /// <summary>校验与预览；保存前会在员工锁内再算一遍。不写库。</summary>
        private async Task<ManagerOvertimeContext> BuildManagerOvertimeContextAsync(SaveAttendanceManagerOvertimeDto request)
        {
            var scheduleGuid = request.ScheduleGuid?.Trim() ?? string.Empty;
            if (request.Minutes < 1 || request.Minutes > ManagerOvertimeMaxMinutes)
            {
                return ManagerOvertimeContext.Error("加班时长要在 1 分钟到 4 小时之间", "INVALID_OVERTIME_MINUTES");
            }
            var schedule = await _db.Queryable<AttendanceSchedule>().FirstAsync(item =>
                !item.IsDeleted && item.Status == "Active" && item.ScheduleGuid == scheduleGuid);
            if (schedule == null)
            {
                return ManagerOvertimeContext.Error("班次不存在或已失效，请刷新", "SCHEDULE_NOT_FOUND");
            }
            var access = await ResolveManagedStoreAccessAsync(schedule.StoreCode);
            if (!access.Success)
            {
                return ManagerOvertimeContext.Error(access.Message, access.ErrorCode);
            }
            if (await IsPayPeriodLockedAsync(schedule.StoreCode, schedule.WorkDate))
            {
                return ManagerOvertimeContext.Error(PeriodLockedMessage, PeriodLockedErrorCode);
            }

            var settings = await GetOrCreateSettingsModelAsync();
            var pay = (await ComputeSchedulePayAsync(
                new List<AttendanceSchedule> { schedule },
                settings,
                includePending: false))[schedule.ScheduleGuid];
            if (!pay.IsCompleted)
            {
                return ManagerOvertimeContext.Error(
                    "班次还没有完整的上下班时间，请先录入计入工时或等员工下班", "OVERTIME_SHIFT_INCOMPLETE");
            }

            AttendanceApproval? replaced = null;
            if (!string.IsNullOrWhiteSpace(request.ReplaceApprovalGuid))
            {
                var replaceGuid = request.ReplaceApprovalGuid.Trim();
                replaced = pay.Overtimes.FirstOrDefault(item =>
                    item.ApprovalGuid.Equals(replaceGuid, StringComparison.OrdinalIgnoreCase));
                if (replaced == null || !IsLiveManagerOvertime(replaced))
                {
                    return ManagerOvertimeContext.Error("这条加班已不能修改，请刷新", "OVERTIME_NOT_EDITABLE");
                }
            }

            var pendingOther = pay.Overtimes
                .Where(item => item.IsManagerCreated && item.ReviewStatus == "Pending" && item != replaced)
                .Sum(item => item.CandidateOvertimeMinutes ?? 0);
            // 计薪口径的已生效加班（历史加班已封顶），去掉正在修改的那条，再加上别的待审。
            var replacedApproved = replaced?.ReviewStatus == "Approved" ? replaced.ApprovedOvertimeMinutes ?? 0 : 0;
            var approvedOther = Math.Max(0, pay.Pay.OvertimeMinutes - replacedApproved);
            var other = approvedOther + pendingOther;
            if (other + request.Minutes > ManagerOvertimeMaxMinutes)
            {
                return ManagerOvertimeContext.Error(
                    $"每个班次的加班合计最多 4 小时，这个班次已有 {other} 分钟", "OVERTIME_LIMIT_EXCEEDED");
            }

            var operatorGuid = ResolveCurrentUserGuid();
            // 给自己创建沿用「审核本人申请」权限：没有就只能提交待审。
            var requiresApproval = string.Equals(schedule.UserGuid, operatorGuid, StringComparison.OrdinalIgnoreCase)
                && !await CurrentUserHasPermissionAsync(Permissions.Attendance.Approval.ReviewSelf);
            if (requiresApproval && pendingOther > 0)
            {
                return ManagerOvertimeContext.Error("这个班次已有待审的加班，请修改那一条", "OVERTIME_PENDING_EXISTS");
            }

            // 待审的加班还没生效，等批准时才占用早到、晚走的时间。
            var makeupLost = requiresApproval
                ? 0
                : await EstimateMakeupLossAsync(
                    schedule,
                    item => (item.ShortMinutes, AvailableMakeupMinutes(
                        item.EarlyArrivalMinutes, item.LateDepartureMinutes, approvedOther + request.Minutes)),
                    settings);
            var preview = new AttendanceManagerOvertimePreviewDto
            {
                ScheduleGuid = schedule.ScheduleGuid,
                Minutes = request.Minutes,
                OutsideScheduleMinutes = pay.OutsideScheduleMinutes,
                OtherOvertimeMinutes = other,
                MaxMinutes = ManagerOvertimeMaxMinutes - other,
                PaidMinutesBefore = pay.PaidMinutes,
                PaidMinutesAfter = Math.Max(
                    0,
                    pay.Pay.InScheduleMinutes + approvedOther + request.Minutes
                        - pay.Pay.MealDeductionMinutes + pay.Pay.MealAddBackMinutes)
                    + (makeupLost > 0 ? 0 : pay.MakeupMinutes),
                MakeupMinutesLost = makeupLost,
                ExceedsPunch = other + request.Minutes > pay.OutsideScheduleMinutes,
                RequiresApproval = requiresApproval,
            };
            // 版本覆盖「店长在预览里看到的东西」：排班、打卡、已有加班、计薪结果；原因不影响结果，不进版本。
            var revisionSource = string.Join(
                "|",
                schedule.ScheduleGuid,
                schedule.StartTime,
                schedule.EndTime,
                string.Join(",", pay.Segments.Select(item => $"{item.Start}-{item.End}")),
                string.Join(",", pay.Overtimes
                    .Select(item => $"{item.ApprovalGuid}:{item.ReviewStatus}:{item.CandidateOvertimeMinutes}:{item.ApprovedOvertimeMinutes}")
                    .OrderBy(item => item, StringComparer.Ordinal)),
                request.Minutes,
                replaced?.ApprovalGuid ?? "new",
                preview.PaidMinutesBefore,
                preview.PaidMinutesAfter,
                makeupLost,
                requiresApproval);
            preview.PreviewRevision = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(revisionSource)));
            return ManagerOvertimeContext.OK(schedule, replaced, preview);
        }

        /// <summary>
        /// 计入工时的加班分钟：店长创建的按所填时长；改版前系统生成的历史批准仍封顶到打卡候选分钟，旧周期工时不变。
        /// </summary>
        private static int ResolvePaidOvertimeMinutes(
            IReadOnlyCollection<AttendanceApproval> overtimeRows,
            int punchCandidateMinutes,
            bool includePending = false)
        {
            int Sum(bool managerCreated) => overtimeRows
                .Where(item => item.IsManagerCreated == managerCreated)
                .Sum(item => item.ReviewStatus switch
                {
                    "Approved" => item.ApprovedOvertimeMinutes ?? 0,
                    "Pending" when includePending => item.CandidateOvertimeMinutes ?? 0,
                    _ => 0,
                });
            return Sum(true) + Math.Min(punchCandidateMinutes, Sum(false));
        }

        private static bool IsLiveManagerOvertime(AttendanceApproval row) =>
            row.IsManagerCreated && (row.ReviewStatus is "Approved" or "Pending");

        /// <summary>原因留在最前面，后面的审核 / 修改 / 撤销说明用括号追加，总长不超过备注列上限。</summary>
        private static string AppendOvertimeRemark(string? reason, string? note)
        {
            var text = string.IsNullOrWhiteSpace(note)
                ? reason ?? string.Empty
                : string.IsNullOrWhiteSpace(reason) ? note.Trim() : $"{reason}（{note.Trim()}）";
            return text.Length <= OvertimeRemarkMaxLength ? text : text[..OvertimeRemarkMaxLength];
        }

        private async Task CancelManagerOvertimeRowAsync(AttendanceApproval row, string note)
        {
            // 创建人（ReviewerUserGuid）、分钟和原因都保留，只改状态并追加说明，事后能查清是谁改的。
            var approvalGuid = row.ApprovalGuid;
            var remark = AppendOvertimeRemark(row.ReviewRemark, note);
            var now = _timeProvider.GetUtcNow().UtcDateTime;
            var updatedBy = _currentUserService.GetCurrentUsername();
            await _db.Updateable<AttendanceApproval>()
                .SetColumns(item => item.ReviewStatus == "Cancelled")
                .SetColumns(item => item.ReviewRemark == remark)
                .SetColumns(item => item.UpdatedAt == now)
                .SetColumns(item => item.UpdatedBy == updatedBy)
                .Where(item => item.ApprovalGuid == approvalGuid
                    && (item.ReviewStatus == "Approved" || item.ReviewStatus == "Pending"))
                .ExecuteCommandAsync();
        }

        /// <summary>排班删除或整班打卡撤销后，这个班次上店长创建的加班一并失效（已生效的也失效）。</summary>
        private async Task CancelManagerOvertimesForScheduleAsync(string scheduleGuid, string note)
        {
            var rows = await _db.Queryable<AttendanceApproval>()
                .Where(item => !item.IsDeleted && item.SourceType == "Overtime" && item.SourceGuid == scheduleGuid
                    && item.IsManagerCreated && (item.ReviewStatus == "Approved" || item.ReviewStatus == "Pending"))
                .ToListAsync();
            foreach (var row in rows)
            {
                await CancelManagerOvertimeRowAsync(row, note);
            }
        }

        private async Task CancelLegacyPendingOvertimeAsync(string scheduleGuid)
        {
            var legacyGuids = await _db.Queryable<AttendanceApproval>()
                .Where(item => !item.IsDeleted && item.SourceType == "Overtime" && item.SourceGuid == scheduleGuid
                    && !item.IsManagerCreated && item.ReviewStatus == "Pending")
                .Select(item => item.ApprovalGuid)
                .ToListAsync();
            foreach (var approvalGuid in legacyGuids)
            {
                await CancelPendingApprovalAsync(approvalGuid, LegacyOvertimeCancelledRemark);
            }
        }

        internal const string LegacyOvertimeCancelledRemark = "加班改为店长创建，原待审已自动取消";

        private static IEnumerable<string?> OvertimeCreatorGuids(IEnumerable<SchedulePayResult> pays) =>
            OvertimeCreatorGuids(pays.SelectMany(item => item.Overtimes));

        private static IEnumerable<string?> OvertimeCreatorGuids(IEnumerable<AttendanceApproval> rows) =>
            rows.Select(item => (string?)(item.ReviewerUserGuid ?? item.ApplicantUserGuid));

        private static List<AttendanceOvertimeRecordDto> ToOvertimeRecordDtos(
            IEnumerable<AttendanceApproval> rows,
            IReadOnlyDictionary<string, string> names) =>
            rows.OrderBy(item => item.CreatedAt).Select(item => new AttendanceOvertimeRecordDto
            {
                ApprovalGuid = item.ApprovalGuid,
                Minutes = item.ApprovedOvertimeMinutes ?? item.CandidateOvertimeMinutes ?? 0,
                Status = item.ReviewStatus,
                Reason = item.ReviewRemark,
                CreatedByName = names.GetValueOrDefault(item.ReviewerUserGuid ?? item.ApplicantUserGuid),
                CreatedAt = item.CreatedAt,
                IsManagerCreated = item.IsManagerCreated,
            }).ToList();
    }
}

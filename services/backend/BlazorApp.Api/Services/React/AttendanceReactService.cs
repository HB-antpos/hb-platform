using System.Data;
using System.Security.Claims;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using BlazorApp.Api.Data;
using BlazorApp.Api.Features.Chat;
using BlazorApp.Api.Interfaces;
using BlazorApp.Api.Interfaces.React;
using BlazorApp.Api.Services;
using BlazorApp.Api.Services.Attendance;
using BlazorApp.Api.Security;
using BlazorApp.Shared.DTOs;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.Models;
using BlazorApp.Shared.Security;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Logging;
using SqlSugar;

namespace BlazorApp.Api.Services.React
{
    // partial：用餐休息相关逻辑在 AttendanceReactService.MealBreaks.cs，避免这个已有 5000+ 行的文件继续膨胀。
    public partial class AttendanceReactService : IAttendanceReactService
    {
        private const string DefaultStoreTimeZone = StoreTimeZonePolicy.Sydney;

        private readonly ISqlSugarClient _db;
        private readonly ICurrentUserService _currentUserService;
        private readonly ICurrentUserManageableStoreScopeService _scopeService;
        private readonly IHttpContextAccessor _httpContextAccessor;
        private readonly ILogger<AttendanceReactService> _logger;
        private readonly TencentCloudUploadService _uploadService;
        private readonly IAttendancePosDeviceStatusProvider? _attendancePosDeviceStatusProvider;
        private readonly TimeProvider _timeProvider;
        private readonly AttendanceQrKeyProtector _attendanceQrKeyProtector;
        private readonly AttendancePunchAuthorizationProtector _punchAuthorizationProtector;
        private readonly IAuthorizationService? _authorizationService;
        // 审批推送（提交 / 结果 / 失效撤回）。可选依赖：为 null 时所有推送逻辑静默跳过，行为与未接入通知平台时完全一致。
        private readonly IAttendanceApprovalNotifier? _approvalNotifier;
        // 打卡有变化时告诉群聊服务重新查是否在班（对讲靠它及时关）。可选依赖：为 null 或没配群聊服务时什么都不做。
        private readonly IChatPunchChangeNotifier? _chatPunchChangeNotifier;
        // 打卡后往门店群发卡片。可选依赖：为 null 或开关没开时什么都不做。
        private readonly IChatPunchCardSender? _chatPunchCardSender;
        // 已发布的排班变了以后同步到门店群顶上那一行。可选依赖：为 null 或开关没开时什么都不做。
        private readonly IChatRosterPinSender? _chatRosterPinSender;

        public AttendanceReactService(
            SqlSugarContext context,
            ICurrentUserService currentUserService,
            ICurrentUserManageableStoreScopeService scopeService,
            IHttpContextAccessor httpContextAccessor,
            ILogger<AttendanceReactService> logger,
            TencentCloudUploadService uploadService,
            IAttendancePosDeviceStatusProvider? attendancePosDeviceStatusProvider = null,
            TimeProvider? timeProvider = null,
            AttendanceQrKeyProtector? attendanceQrKeyProtector = null,
            AttendancePunchAuthorizationProtector? punchAuthorizationProtector = null,
            IAuthorizationService? authorizationService = null,
            IAttendanceApprovalNotifier? approvalNotifier = null,
            IChatPunchChangeNotifier? chatPunchChangeNotifier = null,
            IChatPunchCardSender? chatPunchCardSender = null,
            IChatRosterPinSender? chatRosterPinSender = null
        )
        {
            _db = context.Db;
            _currentUserService = currentUserService;
            _scopeService = scopeService;
            _httpContextAccessor = httpContextAccessor;
            _logger = logger;
            _uploadService = uploadService;
            _attendancePosDeviceStatusProvider = attendancePosDeviceStatusProvider;
            _timeProvider = timeProvider ?? TimeProvider.System;
            _attendanceQrKeyProtector = attendanceQrKeyProtector
                ?? throw new ArgumentNullException(nameof(attendanceQrKeyProtector));
            _punchAuthorizationProtector = punchAuthorizationProtector
                ?? throw new ArgumentNullException(nameof(punchAuthorizationProtector));
            _authorizationService = authorizationService;
            _approvalNotifier = approvalNotifier;
            _chatPunchChangeNotifier = chatPunchChangeNotifier;
            _chatPunchCardSender = chatPunchCardSender;
            _chatRosterPinSender = chatRosterPinSender;
        }

        public async Task<ApiResponse<List<AttendanceScheduleDto>>> GetSchedulesAsync(
            AttendanceScheduleQueryDto query
        )
        {
            var storeAccess = await ResolveManagedStoreAccessAsync(query.StoreCode);
            if (!storeAccess.Success)
            {
                return ApiResponse<List<AttendanceScheduleDto>>.Error(storeAccess.Message, storeAccess.ErrorCode);
            }

            var rows = await _db.Queryable<AttendanceSchedule>()
                .Where(item => !item.IsDeleted)
                .WhereIF(!string.IsNullOrWhiteSpace(query.StoreCode), item => item.StoreCode == query.StoreCode!.Trim())
                .WhereIF(string.IsNullOrWhiteSpace(query.StoreCode) && storeAccess.StoreCodes.Count > 0, item => storeAccess.StoreCodes.Contains(item.StoreCode))
                .WhereIF(!string.IsNullOrWhiteSpace(query.UserGuid), item => item.UserGuid == query.UserGuid!.Trim())
                .WhereIF(query.WeekStartDate.HasValue, item => item.WorkDate >= query.WeekStartDate!.Value.Date && item.WorkDate <= query.WeekStartDate!.Value.Date.AddDays(6))
                .WhereIF(query.FromDate.HasValue, item => item.WorkDate >= query.FromDate!.Value.Date)
                .WhereIF(query.ToDate.HasValue, item => item.WorkDate <= query.ToDate!.Value.Date)
                .OrderBy(item => item.WorkDate)
                .OrderBy(item => item.StartTime)
                .ToListAsync();

            var result = rows.Select(item => ToDto(item)).ToList();
            await PopulateScheduleDisplayFieldsAsync(result);
            await PopulateMinorEmploymentComplianceAsync(result);
            await PopulatePublishedWeekLockAsync(result);
            return ApiResponse<List<AttendanceScheduleDto>>.OK(result);
        }

        public Task<ApiResponse<List<AttendanceScheduleDto>>> GetWeekSchedulesAsync(
            AttendanceScheduleQueryDto query
        )
        {
            query.WeekStartDate ??= GetWeekStart(DateTime.Today);
            return GetSchedulesAsync(query);
        }

        public async Task<ApiResponse<PagedResult<AttendanceScheduleDto>>> GetAttendanceRecordsAsync(
            AttendanceScheduleQueryDto query)
        {
            var storeAccess = await ResolveManagedStoreAccessAsync(query.StoreCode);
            if (!storeAccess.Success)
            {
                return ApiResponse<PagedResult<AttendanceScheduleDto>>.Error(
                    storeAccess.Message,
                    storeAccess.ErrorCode);
            }

            var page = Math.Max(1, query.Page);
            var pageSize = Math.Clamp(query.PageSize, 1, 200);
            var rowsQuery = _db.Queryable<AttendanceSchedule>()
                .Where(item => !item.IsDeleted)
                .WhereIF(!string.IsNullOrWhiteSpace(query.StoreCode), item => item.StoreCode == query.StoreCode!.Trim())
                .WhereIF(string.IsNullOrWhiteSpace(query.StoreCode) && storeAccess.StoreCodes.Count > 0, item => storeAccess.StoreCodes.Contains(item.StoreCode))
                .WhereIF(!string.IsNullOrWhiteSpace(query.UserGuid), item => item.UserGuid == query.UserGuid!.Trim())
                .WhereIF(query.WeekStartDate.HasValue, item => item.WorkDate >= query.WeekStartDate!.Value.Date && item.WorkDate <= query.WeekStartDate!.Value.Date.AddDays(6))
                .WhereIF(query.FromDate.HasValue, item => item.WorkDate >= query.FromDate!.Value.Date)
                .WhereIF(query.ToDate.HasValue, item => item.WorkDate <= query.ToDate!.Value.Date);
            var total = await rowsQuery.CountAsync();
            // 关键逻辑：先由数据库分页，再批量加载当前页打卡，避免全量记录和逐排班查询。
            var rows = await rowsQuery
                .OrderBy(item => item.WorkDate)
                .OrderBy(item => item.StartTime)
                .Skip((page - 1) * pageSize)
                .Take(pageSize)
                .ToListAsync();
            var items = rows.Select(item => ToDto(item)).ToList();
            await PopulateScheduleDisplayFieldsAsync(items);
            await PopulateMinorEmploymentComplianceAsync(items);
            await PopulateWorkSessionFieldsAsync(items, rows, reconcileDerivedApprovals: false);
            return ApiResponse<PagedResult<AttendanceScheduleDto>>.OK(new PagedResult<AttendanceScheduleDto>
            {
                Items = items,
                Total = total,
                Page = page,
                PageSize = pageSize,
            });
        }

        public async Task<ApiResponse<MinorEmploymentComplianceEvaluationDto>> PreviewMinorEmploymentComplianceAsync(CreateAttendanceScheduleDto request)
        {
            var validation = ValidateSchedulePayload(request.StoreCode, request.UserGuid, request.StartTime, request.EndTime);
            if (!validation.Success)
                return ApiResponse<MinorEmploymentComplianceEvaluationDto>.Error(validation.Message, validation.ErrorCode);
            var storeAccess = await ResolveManagedStoreAccessAsync(request.StoreCode);
            if (!storeAccess.Success)
                return ApiResponse<MinorEmploymentComplianceEvaluationDto>.Error(storeAccess.Message, storeAccess.ErrorCode);
            var evaluation = await EvaluateMinorEmploymentAsync(request.UserGuid.Trim(), new AttendanceSchedule
            {
                ScheduleGuid = string.Empty, StoreCode = request.StoreCode.Trim(), UserGuid = request.UserGuid.Trim(),
                WorkDate = request.WorkDate.Date, StartTime = request.StartTime, EndTime = request.EndTime, Status = "Draft",
            });
            return ApiResponse<MinorEmploymentComplianceEvaluationDto>.OK(evaluation ?? new(), "预检完成；所有提醒均不阻断排班保存或发布");
        }

        public async Task<ApiResponse<AttendanceScheduleDto>> CreateScheduleAsync(
            CreateAttendanceScheduleDto request
        )
        {
            var validation = ValidateSchedulePayload(request.StoreCode, request.UserGuid, request.StartTime, request.EndTime);
            if (!validation.Success)
            {
                return ApiResponse<AttendanceScheduleDto>.Error(validation.Message, validation.ErrorCode);
            }
            if (!IsValidMealBreakCount(request.MealBreakCount))
            {
                return InvalidMealBreakCountError();
            }

            var storeAccess = await ResolveManagedStoreAccessAsync(request.StoreCode);
            if (!storeAccess.Success)
            {
                return ApiResponse<AttendanceScheduleDto>.Error(storeAccess.Message, storeAccess.ErrorCode);
            }

            // 被排班人必须是绑定本店的有效账号：防止误传或伪造的员工 GUID 在库里建出无主班次。
            var boundUsers = await LoadStoreBoundUserGuidsAsync(request.StoreCode.Trim(), new[] { request.UserGuid.Trim() });
            if (!boundUsers.Contains(request.UserGuid.Trim()))
            {
                return ApiResponse<AttendanceScheduleDto>.Error("员工不存在或不属于该分店", "EMPLOYEE_NOT_IN_STORE");
            }
            if (await IsPayPeriodLockedAsync(request.StoreCode.Trim(), request.WorkDate))
            {
                return PayPeriodLocked<AttendanceScheduleDto>();
            }
            if (await IsBlockedByAnnualLeaveAsync(request.StoreCode.Trim(), request.UserGuid.Trim(), request.WorkDate))
            {
                return ApiResponse<AttendanceScheduleDto>.Error(
                    "员工这天休带薪年假（已批准），不能排班",
                    "ANNUAL_LEAVE_UNAVAILABLE");
            }

            var now = DateTime.UtcNow;
            var model = new AttendanceSchedule
            {
                ScheduleGuid = Guid.NewGuid().ToString(),
                StoreCode = request.StoreCode.Trim(),
                UserGuid = request.UserGuid.Trim(),
                WorkDate = request.WorkDate.Date,
                StartTime = request.StartTime,
                EndTime = request.EndTime,
                Status = "Draft",
                Remark = request.Remark,
                MealBreakCount = request.MealBreakCount,
                CreatedAt = now,
                CreatedBy = _currentUserService.GetCurrentUsername(),
                UpdatedAt = now,
                UpdatedBy = _currentUserService.GetCurrentUsername(),
            };

            // 与 UpdateScheduleAsync 一致：重叠检查和写入必须在同一把员工锁和事务里，
            // 否则两个并发新建请求都能通过检查，落出两条重叠排班。
            var mutationResource = AttendanceDailyMutationLock.BuildResource(
                model.UserGuid,
                model.StoreCode,
                model.WorkDate);
            await using (await AttendanceDailyMutationLock.AcquireProcessAsync(mutationResource))
            {
                await _db.Ado.BeginTranAsync();
                try
                {
                    await AttendanceDailyMutationLock.AcquireDatabaseAsync(_db, mutationResource);
                    if (await HasOverlappingScheduleAsync(null, model.StoreCode, model.UserGuid, model.WorkDate, model.StartTime, model.EndTime))
                    {
                        await _db.Ado.RollbackTranAsync();
                        return ApiResponse<AttendanceScheduleDto>.Error("同员工同分店同日排班时间不能重叠", "SCHEDULE_OVERLAP");
                    }

                    await _db.Insertable(model).ExecuteCommandAsync();
                    await _db.Ado.CommitTranAsync();
                }
                catch
                {
                    await _db.Ado.RollbackTranAsync();
                    throw;
                }
            }
            var result = ToDto(model);
            result.MinorCompliance = await EvaluateMinorEmploymentAsync(model.UserGuid, model);
            if (result.MinorCompliance != null)
                await RecordMinorEmploymentEvaluationAsync(model.UserGuid, model.StoreCode, model.ScheduleGuid, "schedule_created", result.MinorCompliance);
            return ApiResponse<AttendanceScheduleDto>.OK(result, "排班已创建");
        }

        /// <summary>
        /// 复制上周排班：来源周未取消的排班按星期平移到目标周，新排班为草稿（需再发布）。
        /// 目标周同员工同一天已有排班就整天跳过，避免与店长已手工排的班重叠。
        /// </summary>
        public async Task<ApiResponse<CopyAttendanceScheduleWeekResultDto>> CopyScheduleWeekAsync(
            CopyAttendanceScheduleWeekDto request)
        {
            if (string.IsNullOrWhiteSpace(request.StoreCode))
            {
                return ApiResponse<CopyAttendanceScheduleWeekResultDto>.Error("分店代码不能为空", "STORE_REQUIRED");
            }
            var storeCode = request.StoreCode.Trim();
            var storeAccess = await ResolveManagedStoreAccessAsync(storeCode);
            if (!storeAccess.Success)
            {
                return ApiResponse<CopyAttendanceScheduleWeekResultDto>.Error(storeAccess.Message, storeAccess.ErrorCode);
            }

            var sourceStart = GetWeekStart(request.SourceWeekStartDate.Date);
            var targetStart = GetWeekStart(request.TargetWeekStartDate.Date);
            if (sourceStart == targetStart)
            {
                return ApiResponse<CopyAttendanceScheduleWeekResultDto>.Error("来源周与目标周不能相同", "SAME_WEEK");
            }
            if (await IsPayPeriodLockedAsync(storeCode, targetStart, targetStart.AddDays(6)))
            {
                return PayPeriodLocked<CopyAttendanceScheduleWeekResultDto>();
            }

            var sourceRows = await _db.Queryable<AttendanceSchedule>()
                .Where(item =>
                    !item.IsDeleted
                    && item.Status != "Cancelled"
                    && item.StoreCode == storeCode
                    && item.WorkDate >= sourceStart
                    && item.WorkDate < sourceStart.AddDays(7))
                .ToListAsync();
            var targetRows = await _db.Queryable<AttendanceSchedule>()
                .Where(item =>
                    !item.IsDeleted
                    && item.Status != "Cancelled"
                    && item.StoreCode == storeCode
                    && item.WorkDate >= targetStart
                    && item.WorkDate < targetStart.AddDays(7))
                .ToListAsync();
            var occupied = targetRows
                .Select(item => $"{item.UserGuid}|{item.WorkDate:yyyy-MM-dd}")
                .ToHashSet(StringComparer.OrdinalIgnoreCase);
            // 来源周里已不属于本店（离职、解绑或无效 GUID）的员工不再复制。
            var boundUsers = await LoadStoreBoundUserGuidsAsync(
                storeCode,
                sourceRows.Select(item => item.UserGuid).Distinct(StringComparer.OrdinalIgnoreCase));

            var now = DateTime.UtcNow;
            var username = _currentUserService.GetCurrentUsername();
            var offset = (targetStart - sourceStart).Days;
            var created = new List<AttendanceSchedule>();
            var skipped = 0;
            foreach (var source in sourceRows.OrderBy(item => item.WorkDate).ThenBy(item => item.StartTime))
            {
                var workDate = source.WorkDate.Date.AddDays(offset);
                if (!boundUsers.Contains(source.UserGuid)
                    || occupied.Contains($"{source.UserGuid}|{workDate:yyyy-MM-dd}"))
                {
                    skipped++;
                    continue;
                }
                created.Add(new AttendanceSchedule
                {
                    ScheduleGuid = Guid.NewGuid().ToString(),
                    StoreCode = storeCode,
                    UserGuid = source.UserGuid,
                    WorkDate = workDate,
                    StartTime = source.StartTime,
                    EndTime = source.EndTime,
                    Status = "Draft",
                    Remark = source.Remark,
                    // 店长对来源班次指定的用餐次数随班次一起复制，null（自动）仍保持自动。
                    MealBreakCount = source.MealBreakCount,
                    CreatedAt = now,
                    CreatedBy = username,
                    UpdatedAt = now,
                    UpdatedBy = username,
                });
            }

            if (created.Count > 0)
            {
                await _db.Insertable(created).ExecuteCommandAsync();
            }
            return ApiResponse<CopyAttendanceScheduleWeekResultDto>.OK(
                new CopyAttendanceScheduleWeekResultDto { CreatedCount = created.Count, SkippedCount = skipped },
                $"已复制 {created.Count} 个班次");
        }

        public async Task<ApiResponse<AttendanceScheduleDto>> UpdateScheduleAsync(
            string scheduleGuid,
            UpdateAttendanceScheduleDto request
        )
        {
            var model = await _db.Queryable<AttendanceSchedule>()
                .FirstAsync(item => item.ScheduleGuid == scheduleGuid && !item.IsDeleted);
            if (model == null)
            {
                return ApiResponse<AttendanceScheduleDto>.Error("排班不存在", "NOT_FOUND");
            }

            // 改之前是哪天：把班挪到别的周时，两周在群聊里的排班都要同步。
            var previousWorkDate = model.WorkDate;
            var storeAccess = await ResolveManagedStoreAccessAsync(model.StoreCode);
            if (!storeAccess.Success)
            {
                return ApiResponse<AttendanceScheduleDto>.Error(storeAccess.Message, storeAccess.ErrorCode);
            }

            if (request.StartTime >= request.EndTime)
            {
                return ApiResponse<AttendanceScheduleDto>.Error("排班结束时间必须晚于开始时间", "INVALID_TIME_RANGE");
            }
            // 恢复自动时忽略 MealBreakCount，不做范围校验。
            if (!request.ResetMealBreakCount && !IsValidMealBreakCount(request.MealBreakCount))
            {
                return InvalidMealBreakCountError();
            }
            if (await IsPayPeriodLockedAsync(model.StoreCode, model.WorkDate)
                || await IsPayPeriodLockedAsync(model.StoreCode, request.WorkDate))
            {
                return PayPeriodLocked<AttendanceScheduleDto>();
            }
            if (request.WorkDate != default
                && request.WorkDate.Date != model.WorkDate.Date
                && await IsBlockedByAnnualLeaveAsync(model.StoreCode, model.UserGuid, request.WorkDate))
            {
                return ApiResponse<AttendanceScheduleDto>.Error(
                    "员工这天休带薪年假（已批准），不能排班",
                    "ANNUAL_LEAVE_UNAVAILABLE");
            }

            var mutationResource = AttendanceDailyMutationLock.BuildResource(
                model.UserGuid,
                model.StoreCode,
                model.WorkDate);
            await using var processLock = await AttendanceDailyMutationLock.AcquireProcessAsync(
                mutationResource);
            // 排班失效时被一并取消的用餐申报与待审补卡；事务提交后据此撤回审批人手里的待办通知。
            var cancelledSources = CancelledScheduleSources.Empty;
            await _db.Ado.BeginTranAsync();
            try
            {
                await AttendanceDailyMutationLock.AcquireDatabaseAsync(_db, mutationResource);
                model = await _db.Queryable<AttendanceSchedule>()
                    .FirstAsync(item => item.ScheduleGuid == scheduleGuid && !item.IsDeleted);
                if (model == null)
                {
                    await _db.Ado.RollbackTranAsync();
                    return ApiResponse<AttendanceScheduleDto>.Error("排班不存在", "NOT_FOUND");
                }
                // 已发布周锁定：在锁内重读后判断，防止并发下按旧状态放行。
                // 原日期和目标日期都要查，避免把已发布的班挪进 / 挪出已锁定的周；改状态（撤回发布、取消）同样拦截。
                var targetWorkDate = request.WorkDate == default ? model.WorkDate : request.WorkDate;
                if (await IsBlockedByPublishedWeekLockAsync(model.StoreCode, model.WorkDate, model.Status)
                    || await IsBlockedByPublishedWeekLockAsync(model.StoreCode, targetWorkDate, model.Status))
                {
                    await _db.Ado.RollbackTranAsync();
                    return PublishedWeekLocked<AttendanceScheduleDto>();
                }
                if (await HasOverlappingScheduleAsync(
                        model.ScheduleGuid,
                        model.StoreCode,
                        model.UserGuid,
                        request.WorkDate.Date,
                        request.StartTime,
                        request.EndTime))
                {
                    await _db.Ado.RollbackTranAsync();
                    return ApiResponse<AttendanceScheduleDto>.Error(
                        "同员工同分店同日排班时间不能重叠",
                        "SCHEDULE_OVERLAP");
                }

                model.WorkDate = request.WorkDate.Date;
                model.StartTime = request.StartTime;
                model.EndTime = request.EndTime;
                model.Status = NormalizeScheduleStatus(request.Status, defaultStatus: model.Status);
                model.Remark = request.Remark;
                // 用餐次数三态：显式恢复自动 → null；传了次数 → 覆盖；都没传（含旧版 App）→ 保持原值。
                if (request.ResetMealBreakCount)
                {
                    model.MealBreakCount = null;
                }
                else if (request.MealBreakCount.HasValue)
                {
                    model.MealBreakCount = request.MealBreakCount;
                }
                model.UpdatedAt = DateTime.UtcNow;
                model.UpdatedBy = _currentUserService.GetCurrentUsername();
                await _db.Updateable(model).ExecuteCommandAsync();
                if (model.Status == "Active")
                {
                    // 排班晚建 / 晚发布：把该员工当天此前未挂排班的打卡挂回来，再统一对账派生审批。
                    var settings = await GetOrCreateSettingsModelAsync();
                    var adoptedScheduleGuids = await AdoptUnscheduledPunchesAsync(
                        model.StoreCode,
                        model.UserGuid,
                        model.WorkDate,
                        settings,
                        await LoadTimingRuleBookAsync(settings));
                    await ReconcileDerivedApprovalsForScheduleAsync(model.ScheduleGuid);
                    foreach (var adoptedScheduleGuid in adoptedScheduleGuids.Where(item =>
                                 !string.Equals(item, model.ScheduleGuid, StringComparison.OrdinalIgnoreCase)))
                    {
                        await ReconcileDerivedApprovalsForScheduleAsync(adoptedScheduleGuid);
                    }
                }
                else
                {
                    cancelledSources = await CancelScheduleDerivedApprovalsAsync(
                        model.ScheduleGuid,
                        "排班已失效，相关待审考勤已自动取消");
                }
                await _db.Ado.CommitTranAsync();
            }
            catch
            {
                await _db.Ado.RollbackTranAsync();
                throw;
            }
            // 走到这里事务已提交；撤回推送在事务之外，失败只记日志。
            await RevokeCancelledScheduleSourceNotificationsAsync(cancelledSources);
            var result = ToDto(model);
            result.MinorCompliance = await EvaluateMinorEmploymentAsync(model.UserGuid, model);
            if (result.MinorCompliance != null)
                await RecordMinorEmploymentEvaluationAsync(model.UserGuid, model.StoreCode, model.ScheduleGuid, "schedule_updated", result.MinorCompliance);
            await NotifyChatRosterChangedAsync(model.StoreCode, previousWorkDate, model.WorkDate);
            UpdateChatPunchDays(model.StoreCode, (model.UserGuid, previousWorkDate), (model.UserGuid, model.WorkDate));
            return ApiResponse<AttendanceScheduleDto>.OK(result, "排班已更新");
        }

        public async Task<ApiResponse<int>> PublishWeekAsync(PublishAttendanceWeekDto request)
        {
            if (string.IsNullOrWhiteSpace(request.StoreCode))
            {
                return ApiResponse<int>.Error("分店代码不能为空", "STORE_REQUIRED");
            }

            var storeCode = request.StoreCode.Trim();
            var storeAccess = await ResolveManagedStoreAccessAsync(storeCode);
            if (!storeAccess.Success)
            {
                return ApiResponse<int>.Error(storeAccess.Message, storeAccess.ErrorCode);
            }

            var weekStart = request.WeekStartDate.Date;
            var weekEnd = weekStart.AddDays(6);
            if (await IsPayPeriodLockedAsync(storeCode, weekStart, weekEnd))
            {
                return PayPeriodLocked<int>();
            }
            var now = DateTime.UtcNow;
            var username = _currentUserService.GetCurrentUsername();
            var affected = await _db.Updateable<AttendanceSchedule>()
                .SetColumns(item => item.Status == "Active")
                .SetColumns(item => item.UpdatedAt == now)
                .SetColumns(item => item.UpdatedBy == username)
                .Where(item =>
                    !item.IsDeleted
                    && item.StoreCode == storeCode
                    && item.Status == "Draft"
                    && item.WorkDate >= weekStart
                    && item.WorkDate <= weekEnd
                )
                .ExecuteCommandAsync();

            var publishedSchedules = await _db.Queryable<AttendanceSchedule>()
                .Where(item => !item.IsDeleted && item.StoreCode == storeCode && item.Status == "Active"
                    && item.WorkDate >= weekStart && item.WorkDate <= weekEnd)
                .ToListAsync();
            await AdoptUnscheduledPunchesAfterPublishAsync(storeCode, publishedSchedules);
            var findings = new List<MinorEmploymentComplianceFindingDto>();
            foreach (var schedule in publishedSchedules)
            {
                var evaluation = await EvaluateMinorEmploymentAsync(schedule.UserGuid, schedule);
                if (evaluation != null)
                {
                    findings.AddRange(evaluation.Findings);
                    await RecordMinorEmploymentEvaluationAsync(schedule.UserGuid, schedule.StoreCode, schedule.ScheduleGuid, "schedule_published", evaluation);
                }
            }
            await NotifyChatRosterChangedAsync(storeCode, weekStart);
            if (affected > 0)
            {
                UpdateChatPunchDays(storeCode, publishedSchedules.Select(item => (item.UserGuid, item.WorkDate)).ToArray());
            }
            return ApiResponse<int>.OK(affected, findings.Count == 0
                ? "排班已发布"
                : $"排班已发布；保留 {findings.Count} 条未成年用工提醒");
        }

        public async Task<ApiResponse<bool>> DeleteScheduleAsync(string scheduleGuid)
        {
            var model = await _db.Queryable<AttendanceSchedule>()
                .FirstAsync(item => item.ScheduleGuid == scheduleGuid && !item.IsDeleted);
            if (model == null)
            {
                return ApiResponse<bool>.Error("排班不存在", "NOT_FOUND");
            }

            var storeAccess = await ResolveManagedStoreAccessAsync(model.StoreCode);
            if (!storeAccess.Success)
            {
                return ApiResponse<bool>.Error(storeAccess.Message, storeAccess.ErrorCode);
            }
            if (await IsPayPeriodLockedAsync(model.StoreCode, model.WorkDate))
            {
                return PayPeriodLocked<bool>();
            }

            var mutationResource = AttendanceDailyMutationLock.BuildResource(
                model.UserGuid,
                model.StoreCode,
                model.WorkDate);
            await using var processLock = await AttendanceDailyMutationLock.AcquireProcessAsync(
                mutationResource);
            // 排班删除时被一并取消的用餐申报与待审补卡；事务提交后据此撤回审批人手里的待办通知。
            var cancelledSources = CancelledScheduleSources.Empty;
            await _db.Ado.BeginTranAsync();
            try
            {
                await AttendanceDailyMutationLock.AcquireDatabaseAsync(_db, mutationResource);
                model = await _db.Queryable<AttendanceSchedule>()
                    .FirstAsync(item => item.ScheduleGuid == scheduleGuid && !item.IsDeleted);
                if (model == null)
                {
                    await _db.Ado.RollbackTranAsync();
                    return ApiResponse<bool>.Error("排班不存在", "NOT_FOUND");
                }
                // 已发布周锁定：已发布且过了周一的排班只有管理员能删。
                if (await IsBlockedByPublishedWeekLockAsync(model.StoreCode, model.WorkDate, model.Status))
                {
                    await _db.Ado.RollbackTranAsync();
                    return PublishedWeekLocked<bool>();
                }

                // 只做软删除并留痕：有打卡的排班也允许删除，之后可在「已删除排班」里找回。
                var deletedAt = _timeProvider.GetUtcNow().UtcDateTime;
                var deletedBy = _currentUserService.GetCurrentUsername();
                model.Status = "Cancelled";
                model.IsDeleted = true;
                model.DeletedAt = deletedAt;
                model.DeletedBy = deletedBy;
                model.UpdatedAt = deletedAt;
                model.UpdatedBy = deletedBy;
                await _db.Updateable(model).ExecuteCommandAsync();
                cancelledSources = await CancelScheduleDerivedApprovalsAsync(
                    model.ScheduleGuid,
                    "排班已删除，相关待审考勤已自动取消",
                    invalidateManagerOvertime: true);
                await _db.Ado.CommitTranAsync();
            }
            catch
            {
                await _db.Ado.RollbackTranAsync();
                throw;
            }
            // 走到这里事务已提交；撤回推送在事务之外，失败只记日志。
            await RevokeCancelledScheduleSourceNotificationsAsync(cancelledSources);
            await NotifyChatRosterChangedAsync(model.StoreCode, model.WorkDate);
            UpdateChatPunchDays(model.StoreCode, (model.UserGuid, model.WorkDate));
            return ApiResponse<bool>.OK(true, "排班已取消");
        }

        public async Task<ApiResponse<AttendanceTodayDto>> GetMyTodayAsync(
            DateTime? workDate = null,
            string? storeCode = null
        )
        {
            var userGuid = ResolveCurrentUserGuid();
            if (string.IsNullOrWhiteSpace(userGuid))
            {
                return ApiResponse<AttendanceTodayDto>.Error("无法识别当前员工", "USER_NOT_FOUND");
            }

            var access = await ResolveRelatedStoreAccessAsync(
                userGuid,
                storeCode,
                includeRelatedStoreCodes: true);
            if (!access.Success)
            {
                return ApiResponse<AttendanceTodayDto>.Error(access.Message, access.ErrorCode);
            }

            var today = (workDate ?? DateTime.Today).Date;
            var tomorrow = today.AddDays(1);
            // 空范围沿用原语义：不加门店条件；否则加载请求门店与关联门店的并集。
            var snapshotStoreCodes = access.StoreCodes.Count == 0 || access.RelatedStoreCodes.Count == 0
                ? new List<string>()
                : access.StoreCodes
                    .Concat(access.RelatedStoreCodes)
                    .Distinct(StringComparer.OrdinalIgnoreCase)
                    .ToList();
            // 先按统一快照范围读取排班，确保一次锁内协调覆盖当前门店和关联门店。
            var scheduleSnapshots = await _db.Queryable<AttendanceSchedule>()
                .Where(item =>
                    !item.IsDeleted
                    && item.Status == "Active"
                    && item.UserGuid == userGuid
                    && item.WorkDate >= today
                    && item.WorkDate < tomorrow
                )
                .WhereIF(snapshotStoreCodes.Count > 0, item => snapshotStoreCodes.Contains(item.StoreCode))
                .ToListAsync();
            var holidays = await _db.Queryable<AttendanceStoreHoliday>()
                .Where(item => !item.IsDeleted && item.HolidayDate >= today && item.HolidayDate < tomorrow)
                .WhereIF(access.StoreCodes.Count > 0, item => access.StoreCodes.Contains(item.StoreCode))
                .ToListAsync();

            // GET 会创建/取消派生审批；协调提交后再读取一次统一快照，供两个门店视图共同投影。
            await ReconcileDerivedApprovalsUnderEmployeeLocksAsync(scheduleSnapshots);
            var schedules = await _db.Queryable<AttendanceSchedule>()
                .Where(item =>
                    !item.IsDeleted
                    && item.Status == "Active"
                    && item.UserGuid == userGuid
                    && item.WorkDate >= today
                    && item.WorkDate < tomorrow
                )
                .WhereIF(snapshotStoreCodes.Count > 0, item => snapshotStoreCodes.Contains(item.StoreCode))
                .ToListAsync();
            // 快照为空（没有关联分店）时不限分店，与排班查询同口径。
            var punches = (await LoadWorkTimePunchesAsync(
                    _db, new[] { userGuid }, snapshotStoreCodes, today, tomorrow))
                .OrderBy(item => item.PunchTimeUtc)
                .ToList();

            var allScheduleDtos = schedules.Select(item => ToDto(item, userGuid)).ToList();
            var punchDtos = punches.Select(item => ToDto(item)).ToList();
            await PopulateScheduleDisplayFieldsAsync(allScheduleDtos);
            await PopulateWorkSessionFieldsAsync(
                allScheduleDtos,
                schedules,
                punches,
                punchDtos,
                reconcileDerivedApprovals: false);
            // 排班有用餐要求时附上用餐状态：休息横幅、休息计时、下班前的缺休息确认都读它。
            await PopulateMealStatesAsync(allScheduleDtos, schedules, punches, userGuid);
            var scheduleDtos = access.StoreCodes.Count == 0
                ? allScheduleDtos
                : allScheduleDtos.Where(item => access.StoreCodes.Contains(
                    item.StoreCode,
                    StringComparer.OrdinalIgnoreCase)).ToList();
            var requestedStorePunchDtos = access.StoreCodes.Count == 0
                ? punchDtos
                : punchDtos.Where(item => access.StoreCodes.Contains(
                    item.StoreCode,
                    StringComparer.OrdinalIgnoreCase)).ToList();
            // 刷新首页时也重新计算未下班的实际班段；评估和待办归档都是最佳努力，绝不影响考勤查询。
            var minorCompliance = await EvaluateMinorEmploymentAsync(userGuid, referenceDate: today);
            if (minorCompliance != null && !string.IsNullOrWhiteSpace(scheduleDtos.FirstOrDefault()?.StoreCode ?? storeCode))
                await RecordMinorEmploymentReminderAsync(userGuid, scheduleDtos.FirstOrDefault()?.StoreCode ?? storeCode!, scheduleDtos.FirstOrDefault()?.ScheduleGuid, "actual_ongoing", minorCompliance);
            var todayDto = new AttendanceTodayDto
            {
                WorkDate = today,
                // 未成年用工提醒只给主管（排班格与提醒待办），员工本人的今日打卡不再下发；旧版 App 也就不再显示横幅。
                MinorCompliance = null,
                Schedules = scheduleDtos,
                Punches = requestedStorePunchDtos,
                Holidays = holidays.Select(ToDto).ToList(),
                CanRequestAdjustment = await IsWithinAdjustmentWindowAsync(
                    today,
                    scheduleDtos.FirstOrDefault()?.StoreCode ?? storeCode),
                StorePunchStates = await BuildRelatedStorePunchStatesAsync(
                    allScheduleDtos,
                    punches,
                    access.RelatedStoreCodes),
            };
            return ApiResponse<AttendanceTodayDto>.OK(todayDto);
        }

        public async Task<ApiResponse<List<AttendanceScheduleDto>>> GetMyWeekAsync(
            DateTime? weekStartDate,
            string? storeCode = null
        )
        {
            var userGuid = ResolveCurrentUserGuid();
            var access = await ResolveRelatedStoreAccessAsync(userGuid, storeCode);
            if (!access.Success)
            {
                return ApiResponse<List<AttendanceScheduleDto>>.Error(access.Message, access.ErrorCode);
            }

            var start = (weekStartDate ?? GetWeekStart(DateTime.Today)).Date;
            var end = start.AddDays(6);
            var rows = await _db.Queryable<AttendanceSchedule>()
                .Where(item =>
                    !item.IsDeleted
                    && item.Status == "Active"
                    && item.UserGuid == userGuid
                    && item.WorkDate >= start
                    && item.WorkDate <= end
                )
                .WhereIF(access.StoreCodes.Count > 0, item => access.StoreCodes.Contains(item.StoreCode))
                .OrderBy(item => item.WorkDate)
                .OrderBy(item => item.StartTime)
                .ToListAsync();

            var result = rows.Select(item => ToDto(item, userGuid)).ToList();
            await PopulateScheduleDisplayFieldsAsync(result);
            await PopulateWorkSessionFieldsAsync(result, rows);
            return ApiResponse<List<AttendanceScheduleDto>>.OK(result);
        }

        public async Task<ApiResponse<List<AttendanceAvailabilityDto>>> GetMyAvailabilityAsync(
            DateTime? weekStartDate,
            string? storeCode = null
        )
        {
            var userGuid = ResolveCurrentUserGuid();
            var access = await ResolveRelatedStoreAccessAsync(userGuid, storeCode);
            if (!access.Success)
            {
                return ApiResponse<List<AttendanceAvailabilityDto>>.Error(access.Message, access.ErrorCode);
            }

            var start = (weekStartDate ?? GetWeekStart(DateTime.Today)).Date;
            var nextWeek = start.AddDays(7);
            var rows = await _db.Queryable<AttendanceAvailability>()
                .Where(item => !item.IsDeleted && item.UserGuid == userGuid && item.WeekStartDate >= start && item.WeekStartDate < nextWeek)
                .WhereIF(access.StoreCodes.Count > 0, item => access.StoreCodes.Contains(item.StoreCode))
                .OrderBy(item => item.AvailableDate)
                .OrderBy(item => item.StartTime)
                .ToListAsync();

            return ApiResponse<List<AttendanceAvailabilityDto>>.OK(rows.Select(ToDto).ToList());
        }

        public async Task<ApiResponse<List<AttendanceAvailabilityDto>>> CreateMyAvailabilityAsync(
            CreateAttendanceAvailabilityDto request
        )
        {
            // 空分店会让关联门店校验放行（视为「全部关联门店」），随后落出 StoreCode 为空的脏记录，必须先拦下。
            if (string.IsNullOrWhiteSpace(request.StoreCode))
            {
                return ApiResponse<List<AttendanceAvailabilityDto>>.Error("请选择分店", "STORE_REQUIRED");
            }

            var userGuid = ResolveCurrentUserGuid();
            var access = await ResolveRelatedStoreAccessAsync(userGuid, request.StoreCode);
            if (!access.Success)
            {
                return ApiResponse<List<AttendanceAvailabilityDto>>.Error(access.Message, access.ErrorCode);
            }

            var weekStart = request.WeekStartDate.Date;
            if (request.Segments.Count == 0)
            {
                return ApiResponse<List<AttendanceAvailabilityDto>>.Error("请至少提交一个可上班时间段", "EMPTY_SEGMENTS");
            }

            if (request.Segments.Any(segment => segment.StartTime >= segment.EndTime))
            {
                return ApiResponse<List<AttendanceAvailabilityDto>>.Error("可上班结束时间必须晚于开始时间", "INVALID_TIME_RANGE");
            }

            if (request.Segments.Any(segment => segment.AvailableDate.Date < weekStart || segment.AvailableDate.Date > weekStart.AddDays(6)))
            {
                return ApiResponse<List<AttendanceAvailabilityDto>>.Error("可上班日期必须在指定周内", "DATE_OUT_OF_WEEK");
            }

            var now = DateTime.UtcNow;
            var rows = request.Segments.Select(segment => new AttendanceAvailability
            {
                AvailabilityGuid = Guid.NewGuid().ToString(),
                StoreCode = request.StoreCode.Trim(),
                UserGuid = userGuid,
                WeekStartDate = weekStart,
                AvailableDate = segment.AvailableDate.Date,
                StartTime = segment.StartTime,
                EndTime = segment.EndTime,
                // 同一张表区分可上班与不能上班，旧客户端不传即为可上班。
                IsUnavailable = segment.IsUnavailable,
                Status = "Active",
                Remark = segment.Remark,
                CreatedAt = now,
                CreatedBy = _currentUserService.GetCurrentUsername(),
                UpdatedAt = now,
                UpdatedBy = _currentUserService.GetCurrentUsername(),
            }).ToList();

            await _db.Insertable(rows).ExecuteCommandAsync();
            return ApiResponse<List<AttendanceAvailabilityDto>>.OK(rows.Select(ToDto).ToList(), "可上班时间已提交");
        }

        public async Task<ApiResponse<AttendanceAvailabilityDto>> UpdateMyAvailabilityAsync(
            string availabilityGuid,
            UpdateAttendanceAvailabilityDto request
        )
        {
            var userGuid = ResolveCurrentUserGuid();
            var model = await _db.Queryable<AttendanceAvailability>()
                .FirstAsync(item => item.AvailabilityGuid == availabilityGuid && item.UserGuid == userGuid && !item.IsDeleted);
            if (model == null)
            {
                return ApiResponse<AttendanceAvailabilityDto>.Error("可上班时间不存在", "NOT_FOUND");
            }

            var access = await ResolveRelatedStoreAccessAsync(userGuid, model.StoreCode);
            if (!access.Success)
            {
                return ApiResponse<AttendanceAvailabilityDto>.Error(access.Message, access.ErrorCode);
            }

            if (request.StartTime >= request.EndTime)
            {
                return ApiResponse<AttendanceAvailabilityDto>.Error("可上班结束时间必须晚于开始时间", "INVALID_TIME_RANGE");
            }

            model.AvailableDate = request.AvailableDate.Date;
            model.WeekStartDate = GetWeekStart(request.AvailableDate.Date);
            model.StartTime = request.StartTime;
            model.EndTime = request.EndTime;
            model.Remark = request.Remark;
            // 旧 App 更新时不带类型字段，保持原值，避免把不能上班误改回可上班。
            if (request.IsUnavailable.HasValue)
            {
                model.IsUnavailable = request.IsUnavailable.Value;
            }
            model.UpdatedAt = DateTime.UtcNow;
            model.UpdatedBy = _currentUserService.GetCurrentUsername();
            await _db.Updateable(model).ExecuteCommandAsync();
            return ApiResponse<AttendanceAvailabilityDto>.OK(ToDto(model), "可上班时间已更新");
        }

        public async Task<ApiResponse<bool>> CancelMyAvailabilityAsync(string availabilityGuid)
        {
            var userGuid = ResolveCurrentUserGuid();
            var model = await _db.Queryable<AttendanceAvailability>()
                .FirstAsync(item => item.AvailabilityGuid == availabilityGuid && item.UserGuid == userGuid && !item.IsDeleted);
            if (model == null)
            {
                return ApiResponse<bool>.Error("可上班时间不存在", "NOT_FOUND");
            }

            model.Status = "Cancelled";
            model.IsDeleted = true;
            model.UpdatedAt = DateTime.UtcNow;
            model.UpdatedBy = _currentUserService.GetCurrentUsername();
            await _db.Updateable(model).ExecuteCommandAsync();
            return ApiResponse<bool>.OK(true, "可上班时间已取消");
        }

        public async Task<ApiResponse<AttendancePunchDto>> PunchAsync(AttendancePunchRequestDto request)
        {
            var userGuid = ResolveCurrentUserGuid();
            if (string.IsNullOrWhiteSpace(request.QrToken))
            {
                return ApiResponse<AttendancePunchDto>.Error("请扫描 POS 考勤二维码后打卡", "QR_REQUIRED");
            }

            if (!AttendanceQrTokenCodec.TryGetKeyId(request.QrToken, out var signingKeyId, out var tokenError))
            {
                return ApiResponse<AttendancePunchDto>.Error("考勤二维码格式无效", tokenError);
            }

            var signingKey = await _db.Queryable<AttendancePosQrKey>()
                .FirstAsync(item => item.Kid == signingKeyId);
            if (signingKey == null)
            {
                return ApiResponse<AttendancePunchDto>.Error("考勤二维码密钥未知", "ATTENDANCE_QR_KEY_UNKNOWN");
            }
            if (!string.Equals(signingKey.Status, "Active", StringComparison.Ordinal))
            {
                return ApiResponse<AttendancePunchDto>.Error("考勤二维码密钥已撤销", "ATTENDANCE_QR_KEY_REVOKED");
            }
            if (!string.Equals(signingKey.Algorithm, "A256GCM", StringComparison.Ordinal))
            {
                return ApiResponse<AttendancePunchDto>.Error(
                    "考勤二维码密钥算法无效", "ATTENDANCE_QR_KEY_INVALID");
            }

            var serverNow = _timeProvider.GetUtcNow().UtcDateTime;
            byte[] qrKey;
            try
            {
                qrKey = _attendanceQrKeyProtector.Unprotect(signingKey.ProtectedKey);
            }
            catch (Exception exception) when (exception is CryptographicException or FormatException)
            {
                return ApiResponse<AttendancePunchDto>.Error(
                    "考勤二维码密钥无法安全读取",
                    "ATTENDANCE_QR_KEY_DECRYPT_FAILED");
            }

            AttendanceQrTokenPayload? tokenPayload;
            try
            {
                if (!AttendanceQrTokenCodec.TryDecryptIdentity(
                        request.QrToken,
                        qrKey,
                        out tokenPayload,
                        out _,
                        out tokenError))
                {
                    return ApiResponse<AttendancePunchDto>.Error("考勤二维码验证失败", tokenError);
                }
            }
            finally
            {
                CryptographicOperations.ZeroMemory(qrKey);
            }

            // 关键逻辑：门店和设备只信任签名载荷及登记记录，忽略手机请求中的同名字段。
            if (!string.Equals(tokenPayload!.StoreCode, signingKey.StoreCode, StringComparison.Ordinal)
                || !string.Equals(tokenPayload.DeviceCode, signingKey.DeviceCode, StringComparison.Ordinal))
            {
                return ApiResponse<AttendancePunchDto>.Error(
                    "考勤二维码与登记设备不匹配",
                    "ATTENDANCE_QR_DEVICE_MISMATCH");
            }

            if (_attendancePosDeviceStatusProvider == null
                || !await _attendancePosDeviceStatusProvider.IsActiveAsync(
                    signingKey.DeviceCode,
                    signingKey.StoreCode,
                    signingKey.HardwareId))
            {
                return ApiResponse<AttendancePunchDto>.Error("POS 设备已停用", "POS_DEVICE_DISABLED");
            }

            var storeCode = tokenPayload.StoreCode;

            var access = await ResolveRelatedStoreAccessAsync(userGuid, storeCode);
            if (!access.Success)
            {
                return ApiResponse<AttendancePunchDto>.Error(access.Message, access.ErrorCode);
            }

            var employee = await _db.Queryable<User>().FirstAsync(item => item.UserGUID == userGuid);
            var store = await _db.Queryable<Store>().FirstAsync(item => item.StoreCode == storeCode);
            var employeeName = employee?.FullName ?? employee?.Username;
            var storeName = store?.StoreName;

            var tokenId = tokenPayload.TokenId.ToString();
            var existingTokenPunch = await _db.Queryable<AttendancePunch>().FirstAsync(item =>
                item.UserGuid == userGuid && item.QrTokenId == tokenId);
            if (existingTokenPunch != null)
            {
                return ApiResponse<AttendancePunchDto>.OK(
                    ToDto(existingTokenPunch, employeeName, storeName, serverNow),
                    "打卡已保存");
            }

            var hasPunchAuthorization = !string.IsNullOrWhiteSpace(
                request.PunchAuthorizationToken);
            if (hasPunchAuthorization)
            {
                // 关键逻辑：凭证只替代二维码过期检查，原二维码认证和所有设备、门店校验仍照常执行。
                var authorizationValidation = _punchAuthorizationProtector.Validate(
                    request.PunchAuthorizationToken,
                    userGuid,
                    request.QrToken,
                    signingKeyId,
                    tokenPayload,
                    serverNow);
                if (authorizationValidation == AttendancePunchAuthorizationValidationResult.Expired)
                {
                    return ApiResponse<AttendancePunchDto>.Error(
                        "打卡授权凭证已过期，请重新扫码",
                        "ATTENDANCE_PUNCH_AUTHORIZATION_EXPIRED");
                }
                if (authorizationValidation != AttendancePunchAuthorizationValidationResult.Valid)
                {
                    return ApiResponse<AttendancePunchDto>.Error(
                        "打卡授权凭证无效，请重新扫码",
                        "ATTENDANCE_PUNCH_AUTHORIZATION_INVALID");
                }
            }

            if (!AttendanceQrTokenCodec.TryValidateLifetime(tokenPayload, serverNow, out tokenError)
                && (!hasPunchAuthorization
                    || !string.Equals(
                        tokenError,
                        "ATTENDANCE_QR_EXPIRED",
                        StringComparison.Ordinal)))
            {
                return ApiResponse<AttendancePunchDto>.Error("考勤二维码验证失败", tokenError);
            }

            var locationValidation = RequiredLocationValidator.Validate(
                request.LocationLatitude,
                request.LocationLongitude,
                // Expo 仅发送真实 GPS 样本；操作系统权限状态不作为可伪造的网络字段上传。
                "granted",
                request.LocationCapturedAtUtc,
                "打卡需要位置信息",
                TimeSpan.FromMinutes(5)
            );
            if (!locationValidation.Success)
            {
                return ApiResponse<AttendancePunchDto>.Error(
                    locationValidation.Message,
                    locationValidation.ErrorCode
                );
            }

            var storeTimeZone = store == null || store.IsDeleted
                ? DefaultStoreTimeZone
                : ResolveStoreTimeZoneFromStore(store) ?? DefaultStoreTimeZone;
            var punchUtc = DateTime.SpecifyKind(serverNow, DateTimeKind.Utc);
            var punchLocal = ConvertUtcToStoreLocal(punchUtc, storeTimeZone);
            var workDate = punchLocal.Date;
            // 该店这一期工资已锁定：打卡也算改动锁定期数据。
            if (await IsPayPeriodLockedAsync(storeCode, workDate))
            {
                return PayPeriodLocked<AttendancePunchDto>();
            }
            // 关键逻辑：设置必须在开事务、拿员工锁之前取好。库里没有设置行时这里会触发“首次创建”，
            // 放在事务外，后续事务内的 GetOrCreateSettingsModelAsync（分段上限、排班匹配等）只会读到已存在的行，
            // 唯一冲突的重读也不会牵连打卡事务。设置是低频改动，提前到锁外读取可以接受。
            var settings = await GetOrCreateSettingsModelAsync();
            var timingBook = await LoadTimingRuleBookAsync(settings);
            // 按打卡的分店和门店当地日期取规则，不看员工所属分店。
            var rules = timingBook.Resolve(storeCode, workDate);
            var observedPunchCount = await _db.Queryable<AttendancePunch>().CountAsync(item =>
                !item.IsDeleted
                && item.UserGuid == userGuid
                && item.StoreCode == storeCode
                && item.WorkDate >= workDate
                && item.WorkDate < workDate.AddDays(1));
            var mutationResource = AttendanceDailyMutationLock.BuildResource(
                userGuid,
                storeCode,
                workDate);
            await using var processLock = await AttendanceDailyMutationLock.AcquireProcessAsync(
                mutationResource);
            await _db.Ado.BeginTranAsync();
            try
            {
                await AttendanceDailyMutationLock.AcquireDatabaseAsync(_db, mutationResource);
                // 进锁后必须重新查 token；不同实例可能已经完成同一二维码请求。
                existingTokenPunch = await _db.Queryable<AttendancePunch>().FirstAsync(item =>
                    item.UserGuid == userGuid && item.QrTokenId == tokenId);
                if (existingTokenPunch != null)
                {
                    await _db.Ado.CommitTranAsync();
                    return ApiResponse<AttendancePunchDto>.OK(
                        ToDto(existingTokenPunch, employeeName, storeName, serverNow),
                        "打卡已保存");
                }
            var scheduleSegmentLimit = await ResolveSegmentLimitAsync(userGuid, storeCode);
            // 排班可能在今天更早的打卡之后才建 / 才发布：先把那些未挂排班的卡挂回去，
            // 否则已发布排班名下看不到那张上班卡，这次扫码会被记成第二张上班卡而不是下班。
            var adoptedScheduleGuids = await AdoptUnscheduledPunchesAsync(
                storeCode,
                userGuid,
                workDate,
                settings,
                timingBook);
            var schedule = await FindScheduleForPunchAsync(
                storeCode,
                userGuid,
                workDate,
                punchLocal.TimeOfDay,
                scheduleSegmentLimit,
                settings,
                rules);
            // 上班还是下班按计入工时口径判断：店长已经录过这一段，就不能再收一张同样的卡。
            var sameDayUserPunches = await LoadWorkTimePunchesAsync(
                _db, new[] { userGuid }, null, workDate, workDate.AddDays(1));
            var adjacentBusinessDayPunches = await GetAdjacentBusinessDayPunchesAsync(
                userGuid,
                workDate);
            var todayPunches = sameDayUserPunches
                .Where(item => item.StoreCode.Equals(storeCode, StringComparison.OrdinalIgnoreCase))
                .ToList();
            string punchType;
            // 无排班和有排班一样受每天班段数上限约束（员工 / 店长各自的上限，可在考勤设置里调），不再只认「一对」。
            var segmentLimit = scheduleSegmentLimit;
            var isFirstClockIn = false;
            var isFinalClockOut = false;
            if (schedule == null)
            {
                // 无排班：按「最后一张有效卡」判断上班 / 下班——最后一张是上班卡（还没下班）这次就是下班，否则是新的一段上班。
                // 上限只拦「新开一段」；还没下班的那一段任何时候都允许下班，不会被上限卡住下不了班。
                punchType = ResolveUnscheduledNextPunchType(todayPunches);
                var endedSchedule = punchType == "ClockIn"
                    ? await FindEndedShiftWithoutPunchAsync(
                        storeCode, userGuid, workDate, punchLocal, todayPunches, settings)
                    : null;
                if (endedSchedule != null)
                {
                    // 下班时间已过才第一次扫码：不收卡，当场按缺勤生成审核卡。前面挂回打卡的改动也要一起提交，不能回滚。
                    foreach (var adoptedScheduleGuid in adoptedScheduleGuids)
                    {
                        await ReconcileDerivedApprovalsForScheduleAsync(adoptedScheduleGuid);
                    }
                    await RegisterRejectedScanAsync(endedSchedule, punchUtc);
                    await _db.Ado.CommitTranAsync();
                    return ApiResponse<AttendancePunchDto>.Error(
                        $"今天 {endedSchedule.StartTime:hh\\:mm}–{endedSchedule.EndTime:hh\\:mm} 的班已经结束，不能再打卡；已通知店长处理",
                        ShiftEndedErrorCode);
                }
                if (punchType == "ClockIn"
                    && CountEffectiveStoreSegments(todayPunches) >= scheduleSegmentLimit)
                {
                    await _db.Ado.RollbackTranAsync();
                    return ApiResponse<AttendancePunchDto>.Error(
                        "该员工在本店今日班段数量已达到上限",
                        "SEGMENT_LIMIT_REACHED");
                }
                isFirstClockIn = punchType == "ClockIn";
                isFinalClockOut = punchType == "ClockOut";
            }
            else
            {
                var existingSession = AttendanceWorkSessionCalculator.Calculate(
                    schedule,
                    todayPunches,
                    segmentLimit,
                    punchLocal,
                    rules,
                    settings.OvertimeThresholdMinutes);
                if (!existingSession.HasOpenSegment
                    && existingSession.Segments.Count >= segmentLimit)
                {
                    await _db.Ado.RollbackTranAsync();
                    return ApiResponse<AttendancePunchDto>.Error(
                        "班段数量已达到今日上限",
                        "SEGMENT_LIMIT_REACHED");
                }
                if (!existingSession.HasOpenSegment
                    && existingSession.ScheduleState == "Completed")
                {
                    await _db.Ado.RollbackTranAsync();
                    return ApiResponse<AttendancePunchDto>.Error(
                        "今日排班打卡已完成",
                        "DAY_COMPLETE");
                }
                punchType = existingSession.HasOpenSegment ? "ClockOut" : "ClockIn";
                isFirstClockIn = punchType == "ClockIn" && existingSession.Segments.Count == 0;
                isFinalClockOut = punchType == "ClockOut"
                    && (existingSession.Segments.Count >= segmentLimit
                        || punchLocal.TimeOfDay >= schedule.EndTime.Subtract(
                            TimeSpan.FromMinutes(rules.EarlyLeaveGraceMinutes)));
            }
            // 客户端按今日状态带上期望的打卡类型；与服务端判定不一致说明手机上的状态已过期（例如另一台设备刚打过卡），
            // 直接拒绝，避免员工以为在上班却记成了下班。旧客户端不带该字段，按原逻辑。
            if (!string.IsNullOrWhiteSpace(request.ExpectedPunchType)
                && !string.Equals(request.ExpectedPunchType.Trim(), punchType, StringComparison.OrdinalIgnoreCase))
            {
                await _db.Ado.RollbackTranAsync();
                return ApiResponse<AttendancePunchDto>.Error(
                    punchType == "ClockOut"
                        ? "系统记录你已上班，这次扫码将记为下班；请刷新后再试"
                        : "系统记录你已下班，这次扫码将记为上班；请刷新后再试",
                    "PUNCH_TYPE_MISMATCH");
            }
            if (punchType == "ClockIn"
                && CountEffectiveStoreSegments(todayPunches) >= segmentLimit)
            {
                await _db.Ado.RollbackTranAsync();
                return ApiResponse<AttendancePunchDto>.Error(
                    "该员工在本店今日班段数量已达到上限",
                    "SEGMENT_LIMIT_REACHED");
            }

            var status = ResolveSegmentPunchStatus(
                schedule,
                punchType,
                punchLocal.TimeOfDay,
                rules,
                isFirstClockIn,
                isFinalClockOut);
            if (status == "NoSchedule" && !settings.AllowNoSchedulePunch)
            {
                await _db.Ado.RollbackTranAsync();
                return ApiResponse<AttendancePunchDto>.Error("当前没有排班，无法打卡", "NO_SCHEDULE");
            }

            // 并发判断只数员工真正打的卡：进锁前后张数的口径必须一致，店长录的时间不算。
            var scannedPunches = todayPunches
                .Where(item => !IsWorkTimePunch(item.PunchGuid, item.AdjustmentGuid))
                .ToList();
            var latestPunch = scannedPunches
                .OrderByDescending(item => item.PunchTimeUtc)
                .FirstOrDefault();
            if (latestPunch != null
                && latestPunch.QrTokenId != tokenId
                && scannedPunches.Count > observedPunchCount)
            {
                await _db.Ado.RollbackTranAsync();
                return ApiResponse<AttendancePunchDto>.Error(
                    "另一次打卡正在处理，请稍后重试",
                    "PUNCH_CONCURRENT_CONFLICT");
            }

            var now = serverNow;
            var punch = new AttendancePunch
            {
                PunchGuid = Guid.NewGuid().ToString(),
                ScheduleGuid = schedule?.ScheduleGuid,
                StoreCode = storeCode,
                UserGuid = userGuid,
                WorkDate = workDate,
                StoreTimeZone = storeTimeZone,
                PunchType = punchType,
                PunchTimeUtc = punchUtc,
                PunchTimeLocal = punchLocal,
                Status = status,
                // 设备 ID 是手机端自报的本机安装 ID（与登录审计同一个值），仅作复核线索：去空白并截到列宽，
                // 超长值不能让整笔打卡因为「字符串被截断」落库失败。
                DeviceId = NormalizeOptional(request.DeviceId, 100),
                LocationLatitude = request.LocationLatitude,
                LocationLongitude = request.LocationLongitude,
                LocationAccuracyMeters = request.LocationAccuracy,
                LocationPermissionStatus = NormalizeOptional(request.LocationPermissionStatus, 30),
                LocationCapturedAtUtc = NormalizeUtc(request.LocationCapturedAtUtc),
                Source = "PosQr",
                QrTokenId = tokenId,
                PosDeviceCode = signingKey.DeviceCode,
                SigningKeyId = signingKey.Kid,
                Remark = request.Remark,
                CreatedAt = now,
                CreatedBy = _currentUserService.GetCurrentUsername(),
            };

            if (punchType == "ClockOut"
                && HasCrossScheduleOverlap(adjacentBusinessDayPunches.Append(punch).ToList()))
            {
                await _db.Ado.RollbackTranAsync();
                return ApiResponse<AttendancePunchDto>.Error(
                    "该下班卡会与其他分店的已完成班段重叠，请联系店长录入漏打的时间",
                    "CROSS_STORE_PUNCH_OVERLAP");
            }

            await _db.Insertable(punch).ExecuteCommandAsync();
            if (RequiresApproval(status, settings))
            {
                await CreatePendingApprovalAsync("Punch", punch.PunchGuid, punch.StoreCode, userGuid);
            }
            if (schedule != null)
            {
                var updatedSession = AttendanceWorkSessionCalculator.Calculate(
                    schedule,
                    todayPunches.Append(punch),
                    segmentLimit,
                    punchLocal,
                    rules,
                    settings.OvertimeThresholdMinutes);
                // 打卡恢复漏下班、覆盖早退边界等状态时，派生审批必须在本次员工锁内同步撤销或更新。
                await ReconcileOvertimeApprovalAsync(schedule, updatedSession);
                await ReconcileFinalPunchApprovalsAsync(schedule, updatedSession, settings);
                await ReconcileMissingClockOutApprovalAsync(schedule, updatedSession, punchLocal);
            }
            // 刚挂回了打卡、但这次扫码没落在其上的排班：同样要在本次员工锁内对账（取消已过时的「未排班」待审等）。
            foreach (var adoptedScheduleGuid in adoptedScheduleGuids.Where(item =>
                         !string.Equals(item, schedule?.ScheduleGuid, StringComparison.OrdinalIgnoreCase)))
            {
                await ReconcileDerivedApprovalsForScheduleAsync(adoptedScheduleGuid);
            }
            AttendanceMealClaim? mealClaim = null;
            if (punchType == "ClockOut" && schedule != null)
            {
                // 下班时结束仍在进行的休息，并按排班检查缺几次休息；声明与待审批和下班卡在同一事务里落库。
                mealClaim = await ApplyClockOutMealCheckAsync(
                    schedule,
                    punch,
                    todayPunches.Append(punch),
                    segmentLimit,
                    punchLocal,
                    settings,
                    rules,
                    isFinalClockOut,
                    request.MealDeclaration);
            }
            await _db.Ado.CommitTranAsync();
            _chatPunchChangeNotifier?.NotifyPunchChanged(userGuid);
            SendPunchCard(punch, schedule, employee, rules, isFirstClockIn);
            if (mealClaim?.Status == AttendanceMealBreakRules.ClaimStatusPending)
            {
                // 声明「没休息」产生了待审的用餐加工时审批：事务已提交，通知审批人；推送失败只记日志，打卡照常成功。
                await NotifyApprovalSubmittedAsync("MealBreak", mealClaim.ClaimGuid);
            }
            var resultDto = ToDto(punch, employeeName, storeName, serverNow);
            resultDto.MealClaim = mealClaim == null ? null : ToDto(mealClaim);
            // 打卡后照常评估并写入主管提醒待办；打卡结果是给员工本人看的，不再带未成年用工提醒。
            var punchMinorCompliance = await EvaluateMinorEmploymentAsync(userGuid, schedule, punch);
            if (punchMinorCompliance != null)
            {
                await RecordMinorEmploymentEvaluationAsync(userGuid, punch.StoreCode, punch.ScheduleGuid, "punch_recorded", punchMinorCompliance);
            }
            if (schedule != null)
            {
                var updatedSession = AttendanceWorkSessionCalculator.Calculate(
                    schedule,
                    todayPunches.Append(punch),
                    segmentLimit,
                    punchLocal,
                    rules,
                    settings.OvertimeThresholdMinutes);
                var segment = updatedSession.Segments.FirstOrDefault(item =>
                    item.ClockIn?.PunchGuid == punch.PunchGuid
                    || item.ClockOut?.PunchGuid == punch.PunchGuid);
                if (segment != null)
                {
                    var projectedPunch = punchType == "ClockIn" ? segment.ClockIn : segment.ClockOut;
                    ApplySegmentMetadata(
                        projectedPunch,
                        segment,
                        new Dictionary<string, AttendancePunchDto>(StringComparer.OrdinalIgnoreCase)
                        {
                            [resultDto.PunchGuid] = resultDto,
                        });
                }
            }
            return ApiResponse<AttendancePunchDto>.OK(
                resultDto,
                "打卡已保存");
            }
            catch (Exception exception) when (
                AttendancePunchPersistenceException.IsUniqueConstraintViolation(exception))
            {
                await _db.Ado.RollbackTranAsync();
                // 关键逻辑：并发重复扫码由数据库唯一索引裁决，输掉竞争的请求返回首次结果，不能翻转动作。
                var firstResult = await _db.Queryable<AttendancePunch>().FirstAsync(item =>
                    item.UserGuid == userGuid && item.QrTokenId == tokenId);
                if (firstResult != null)
                {
                    return ApiResponse<AttendancePunchDto>.OK(
                        ToDto(firstResult, employeeName, storeName, serverNow),
                        "打卡已保存");
                }

                throw;
            }
            catch
            {
                await _db.Ado.RollbackTranAsync();
                throw;
            }
        }

        public Task<ApiResponse<AttendancePunchAdjustmentPreviewDto>> PreviewMyPunchAdjustmentAsync(
            CreateAttendancePunchAdjustmentDto request) =>
            PreviewPunchAdjustmentAsync(request, managedTargetUserGuid: null);

        public async Task<ApiResponse<AttendancePunchAdjustmentPreviewDto>> PreviewManagedPunchAdjustmentAsync(
            CreateManagedAttendancePunchAdjustmentDto request)
        {
            if (string.IsNullOrWhiteSpace(request.UserGuid))
            {
                return ApiResponse<AttendancePunchAdjustmentPreviewDto>.Error("员工不能为空", "USER_REQUIRED");
            }

            return await PreviewPunchAdjustmentAsync(request, request.UserGuid.Trim());
        }

        private async Task<ApiResponse<AttendancePunchAdjustmentPreviewDto>> PreviewPunchAdjustmentAsync(
            CreateAttendancePunchAdjustmentDto request,
            string? managedTargetUserGuid)
        {
            var context = await BuildPunchAdjustmentContextAsync(request, managedTargetUserGuid);
            if (!context.Success)
            {
                return ApiResponse<AttendancePunchAdjustmentPreviewDto>.Error(
                    context.Message,
                    context.ErrorCode);
            }

            return ApiResponse<AttendancePunchAdjustmentPreviewDto>.OK(context.Preview!);
        }

        public async Task<ApiResponse<List<AttendancePunchAdjustmentDto>>> GetMyPunchAdjustmentsAsync()
        {
            var userGuid = ResolveCurrentUserGuid();
            if (string.IsNullOrWhiteSpace(userGuid))
            {
                return ApiResponse<List<AttendancePunchAdjustmentDto>>.Error(
                    "无法识别当前员工",
                    "USER_NOT_FOUND");
            }

            var rows = await _db.Queryable<AttendancePunchAdjustment>()
                .Where(item => !item.IsDeleted && item.UserGuid == userGuid)
                .OrderByDescending(item => item.CreatedAt)
                .ToListAsync();
            var adjustmentGuids = rows.Select(item => item.AdjustmentGuid).ToList();
            // 驳回原因记在审核记录上；同一补卡只取最近一次已处理的审核。
            var remarks = adjustmentGuids.Count == 0
                ? new Dictionary<string, string?>()
                : (await _db.Queryable<AttendanceApproval>()
                    .Where(item =>
                        !item.IsDeleted
                        && item.SourceType == "PunchAdjustment"
                        && adjustmentGuids.Contains(item.SourceGuid)
                        && item.ReviewedAt != null)
                    .ToListAsync())
                    .GroupBy(item => item.SourceGuid, StringComparer.OrdinalIgnoreCase)
                    .ToDictionary(
                        group => group.Key,
                        group => group.OrderByDescending(item => item.ReviewedAt).First().ReviewRemark,
                        StringComparer.OrdinalIgnoreCase);
            var reviewerNames = await ResolveUserDisplayNamesAsync(
                rows.Select(item => item.ReviewedByUserGuid));
            return ApiResponse<List<AttendancePunchAdjustmentDto>>.OK(rows.Select(item =>
            {
                var dto = ToDto(item);
                dto.ReviewRemark = remarks.GetValueOrDefault(item.AdjustmentGuid);
                dto.ReviewedByName = item.ReviewedByUserGuid != null
                    ? reviewerNames.GetValueOrDefault(item.ReviewedByUserGuid)
                    : null;
                return dto;
            }).ToList());
        }

        /// <summary>
        /// 考勤排班、登记请假用的本店员工列表。不复用用户管理接口（需要 Users.View 且返回联系方式），
        /// 只返回身份与用工类型；口径与店员列表一致（StoreStaff 角色 + 关联该店）。
        /// </summary>
        public async Task<ApiResponse<List<AttendanceEmployeeDto>>> GetStoreEmployeesAsync(string? storeCode)
        {
            var allowed = IsAdmin();
            foreach (var permission in new[]
            {
                Permissions.Attendance.Schedule.ViewStore,
                Permissions.Attendance.Schedule.EditManagedStore,
                Permissions.Attendance.Leave.ViewManagedStore,
                Permissions.Attendance.Leave.ReviewManagedStore,
                Permissions.Attendance.Admin.View,
            })
            {
                if (allowed) break;
                allowed = await CurrentUserHasPermissionAsync(permission);
            }
            if (!allowed)
            {
                return ApiResponse<List<AttendanceEmployeeDto>>.Error("没有权限查看分店员工", "FORBIDDEN");
            }
            if (string.IsNullOrWhiteSpace(storeCode))
            {
                return ApiResponse<List<AttendanceEmployeeDto>>.Error("分店代码不能为空", "STORE_REQUIRED");
            }

            var normalizedStoreCode = storeCode.Trim();
            var access = await ResolveManagedStoreAccessAsync(normalizedStoreCode);
            if (!access.Success)
            {
                return ApiResponse<List<AttendanceEmployeeDto>>.Error(access.Message, access.ErrorCode);
            }

            // 可排班员工：店员与绑定在本店的店长（店长也要上班，需要给自己排班）。
            // 仓库管理员不排门店班：一并查出其角色，下面整人剔除（即使同时是店长）。
            var schedulableRoleNames = Permissions.StoreManagerRoleNames.Append("StoreStaff").ToArray();
            var queriedRoleNames = schedulableRoleNames.Concat(Permissions.WarehouseManagerRoleNames).ToArray();
            var rows = await _db.Queryable<User>()
                .InnerJoin<UserRole>((u, ur) => u.UserGUID == ur.UserGUID)
                .InnerJoin<Role>((u, ur, r) => ur.RoleGUID == r.RoleGUID)
                .InnerJoin<UserStore>((u, ur, r, us) => u.UserGUID == us.UserGUID)
                .InnerJoin<Store>((u, ur, r, us, s) => us.StoreGUID == s.StoreGUID)
                .LeftJoin<EmployeeProfile>((u, ur, r, us, s, profile) => u.UserGUID == profile.UserGUID)
                .Where((u, ur, r, us, s) =>
                    !u.IsDeleted
                    && !ur.IsDeleted
                    && !r.IsDeleted
                    && !us.IsDeleted
                    && !s.IsDeleted
                    && queriedRoleNames.Contains(r.RoleName)
                    && s.StoreCode == normalizedStoreCode)
                .Select((u, ur, r, us, s, profile) => new
                {
                    u.UserGUID,
                    u.Username,
                    u.FullName,
                    u.GivenName,
                    u.MiddleName,
                    u.FamilyName,
                    u.Nickname,
                    profile.EmployeeType,
                    profile.Birthday,
                    r.RoleName,
                    us.IsPrimary,
                })
                .ToListAsync();
            // 年龄按门店当地日期计算，避免跨时区在生日前后差一天。
            var storeToday = ConvertUtcToStoreLocal(
                _timeProvider.GetUtcNow().UtcDateTime,
                await ResolveStoreTimeZoneAsync(normalizedStoreCode, null)).Date;
            var employees = rows
                .GroupBy(item => item.UserGUID, StringComparer.OrdinalIgnoreCase)
                .Where(group =>
                    group.Any(row => schedulableRoleNames.Contains(row.RoleName, StringComparer.OrdinalIgnoreCase))
                    && !group.Any(row => Permissions.WarehouseManagerRoleNames.Contains(
                        row.RoleName,
                        StringComparer.OrdinalIgnoreCase)))
                .Select(group =>
                {
                    var item = group.First();
                    // 店长分两类：本店是其主分店（管理本店）与仅关联本店。口径与三段打卡上限一致（店长角色 + 主分店关系）。
                    // 每行的 IsPrimary 都是该员工与本店的绑定关系（已按本店过滤）。
                    var isStoreManager = group.Any(row => Permissions.StoreManagerRoleNames.Contains(
                        row.RoleName,
                        StringComparer.OrdinalIgnoreCase));
                    return new AttendanceEmployeeDto
                    {
                        UserGuid = item.UserGUID,
                        Username = item.Username,
                        FullName = item.FullName,
                        GivenName = item.GivenName,
                        MiddleName = item.MiddleName,
                        FamilyName = item.FamilyName,
                        Nickname = item.Nickname,
                        EmploymentType = item.EmployeeType switch
                        {
                            EmployeeType.FullTime => "fullTime",
                            EmployeeType.PartTime => "partTime",
                            EmployeeType.Temporary => "casual",
                            _ => null,
                        },
                        Age = ResolveMinorAge(item.Birthday, storeToday),
                        IsStoreManager = isStoreManager,
                        ManagesStore = isStoreManager && group.Any(row => row.IsPrimary),
                    };
                })
                .OrderBy(item => item.FullName ?? item.Username, StringComparer.OrdinalIgnoreCase)
                .ToList();
            return ApiResponse<List<AttendanceEmployeeDto>>.OK(employees);
        }

        /// <summary>返回给定员工中「账号有效且绑定该分店」的 GUID 集合（忽略大小写）。</summary>
        private async Task<HashSet<string>> LoadStoreBoundUserGuidsAsync(
            string storeCode,
            IEnumerable<string> userGuids)
        {
            var guids = userGuids
                .Where(item => !string.IsNullOrWhiteSpace(item))
                .Distinct(StringComparer.OrdinalIgnoreCase)
                .ToList();
            if (guids.Count == 0)
            {
                return new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            }

            var bound = await _db.Queryable<User>()
                .InnerJoin<UserStore>((u, us) => u.UserGUID == us.UserGUID)
                .InnerJoin<Store>((u, us, s) => us.StoreGUID == s.StoreGUID)
                .Where((u, us, s) =>
                    !u.IsDeleted
                    && !us.IsDeleted
                    && !s.IsDeleted
                    && s.StoreCode == storeCode
                    && guids.Contains(u.UserGUID))
                .Select((u, us, s) => u.UserGUID)
                .ToListAsync();
            return bound.ToHashSet(StringComparer.OrdinalIgnoreCase);
        }

        /// <summary>
        /// 排班表 / 工时表显示年龄的门槛：未满 21 岁显示周岁（澳洲青少年时薪按年龄逐年变，过生日要核对时薪）。
        /// 与未成年合规建档门槛（<see cref="MinorEmploymentComplianceCalculator.MinorAgeLimit"/> = 16）不是一回事。
        /// </summary>
        internal const int JuniorAgeLimit = 21;

        /// <summary>未满 21 岁（JuniorAgeLimit）返回周岁，否则（含生日缺失、未来日期）返回 null。</summary>
        internal static int? ResolveMinorAge(DateTime? birthday, DateTime today)
        {
            if (birthday == null || birthday.Value.Date > today.Date)
            {
                return null;
            }

            var age = today.Year - birthday.Value.Year;
            if (birthday.Value.Date > today.AddYears(-age).Date)
            {
                age--;
            }
            return age < JuniorAgeLimit ? age : null;
        }

        private async Task<Dictionary<string, string>> ResolveUserDisplayNamesAsync(IEnumerable<string?> userGuids)
        {
            var guids = userGuids
                .Where(item => !string.IsNullOrWhiteSpace(item))
                .Select(item => item!)
                .Distinct(StringComparer.OrdinalIgnoreCase)
                .ToList();
            if (guids.Count == 0)
            {
                return new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            }

            var users = await _db.Queryable<User>()
                .Where(item => guids.Contains(item.UserGUID))
                .Select(item => new { item.UserGUID, item.FullName, item.Username })
                .ToListAsync();
            return users.ToDictionary(
                item => item.UserGUID,
                item => string.IsNullOrWhiteSpace(item.FullName) ? item.Username : item.FullName!,
                StringComparer.OrdinalIgnoreCase);
        }

        public Task<ApiResponse<AttendancePunchAdjustmentDto>> CreateMyPunchAdjustmentAsync(
            CreateAttendancePunchAdjustmentDto request) =>
            CreatePunchAdjustmentAsync(request, managedTargetUserGuid: null);

        public async Task<ApiResponse<AttendancePunchAdjustmentDto>> CreateManagedPunchAdjustmentAsync(
            CreateManagedAttendancePunchAdjustmentDto request)
        {
            if (string.IsNullOrWhiteSpace(request.UserGuid))
            {
                return ApiResponse<AttendancePunchAdjustmentDto>.Error("员工不能为空", "USER_REQUIRED");
            }

            return await CreatePunchAdjustmentAsync(request, request.UserGuid.Trim());
        }

        /// <summary>
        /// 补卡写入的公共实现。managedTargetUserGuid 为空表示员工本人补卡；
        /// 非空表示持「补卡与修改管理分店打卡」权限的店长代员工补录/修改，直接生效。
        /// </summary>
        private async Task<ApiResponse<AttendancePunchAdjustmentDto>> CreatePunchAdjustmentAsync(
            CreateAttendancePunchAdjustmentDto request,
            string? managedTargetUserGuid)
        {
            var context = await BuildPunchAdjustmentContextAsync(request, managedTargetUserGuid);
            if (!context.Success)
            {
                return ApiResponse<AttendancePunchAdjustmentDto>.Error(
                    context.Message,
                    context.ErrorCode);
            }
            if (await IsPayPeriodLockedAsync(context.Schedule!.StoreCode, context.Schedule.WorkDate))
            {
                return PayPeriodLocked<AttendancePunchAdjustmentDto>();
            }
            if (string.IsNullOrWhiteSpace(request.PreviewRevision))
            {
                return ApiResponse<AttendancePunchAdjustmentDto>.Error(
                    "打卡或排班刚刚有变化，请重新预览后再提交",
                    "ADJUSTMENT_PREVIEW_STALE");
            }

            var now = _timeProvider.GetUtcNow().UtcDateTime;
            var requesterUserGuid = ResolveCurrentUserGuid();
            // 卡序属于被补卡员工，锁与落库都以员工为准；申请人/审核人记录操作者，作为审计依据。
            var userGuid = managedTargetUserGuid ?? requesterUserGuid;
            var mutationResource = AttendanceDailyMutationLock.BuildResource(
                userGuid,
                context.Schedule!.StoreCode,
                context.Schedule.WorkDate);
            await using var processLock = await AttendanceDailyMutationLock.AcquireProcessAsync(
                mutationResource);
            AttendancePunchAdjustment? adjustment = null;

            // SQL Server 的 Serializable 范围锁把 revision 输入快照保持到写入提交；SQLite 也支持该隔离级别。
            await _db.Ado.BeginTranAsync(IsolationLevel.Serializable);
            try
            {
                await AttendanceDailyMutationLock.AcquireDatabaseAsync(_db, mutationResource);
                // 补卡无论待审还是店长直生效，都会改变同一员工的有效卡序，必须锁内重算。
                var lockedContext = await BuildPunchAdjustmentContextAsync(request, managedTargetUserGuid);
                if (!lockedContext.Success)
                {
                    await _db.Ado.RollbackTranAsync();
                    return ApiResponse<AttendancePunchAdjustmentDto>.Error(
                        lockedContext.Message,
                        lockedContext.ErrorCode);
                }
                if (!string.Equals(
                        request.PreviewRevision,
                        lockedContext.Preview!.PreviewRevision,
                        StringComparison.Ordinal))
                {
                    await _db.Ado.RollbackTranAsync();
                    return ApiResponse<AttendancePunchAdjustmentDto>.Error(
                        "打卡或排班刚刚有变化，请重新预览后再提交",
                        "ADJUSTMENT_PREVIEW_STALE");
                }
                context = lockedContext;
                adjustment = new AttendancePunchAdjustment
                {
                    AdjustmentGuid = Guid.NewGuid().ToString(),
                    StoreCode = request.StoreCode.Trim(),
                    UserGuid = userGuid,
                    ScheduleGuid = context.Schedule!.ScheduleGuid,
                    // 改过的时间点先记虚拟卡：生效时再换成最初那张原卡，避开「一张原卡一条修改」的唯一索引。
                    OriginalPunchGuid = context.OriginalPunchGuid,
                    PunchType = NormalizePunchType(request.PunchType),
                    RequestedPunchTimeLocal = context.ProposedPunch!.PunchTimeLocal,
                    RequestedPunchTimeUtc = context.ProposedPunch!.PunchTimeUtc,
                    Reason = request.Reason.Trim(),
                    Status = context.Preview!.WouldAutoApprove ? "Applied" : "Pending",
                    // 仅本人直生效才算「店长自补」；代员工修改通过 RequestedBy ≠ UserGuid 区分。
                    IsManagerSelfDirect = context.Preview.WouldAutoApprove
                        && string.Equals(userGuid, requesterUserGuid, StringComparison.OrdinalIgnoreCase),
                    RequestedByUserGuid = requesterUserGuid,
                    ReviewedByUserGuid = context.Preview.WouldAutoApprove ? requesterUserGuid : null,
                    ReviewedAt = context.Preview.WouldAutoApprove ? now : null,
                    CreatedAt = now,
                    CreatedBy = _currentUserService.GetCurrentUsername(),
                };
                await _db.Insertable(adjustment).ExecuteCommandAsync();
                if (context.Preview!.WouldAutoApprove)
                {
                    await ApplyWorkTimeAdjustmentAsync(adjustment, context.Schedule!.WorkDate, ManualAdjustmentPunchSource);
                    await ReconcileDerivedApprovalsForScheduleAsync(context.Schedule!.ScheduleGuid);
                }
                else
                {
                    await CreatePendingApprovalAsync(
                        "PunchAdjustment",
                        adjustment.AdjustmentGuid,
                        adjustment.StoreCode,
                        userGuid);
                }
                await _db.Ado.CommitTranAsync();
            }
            catch (Exception exception) when (
                AttendancePunchPersistenceException.IsUniqueConstraintViolation(exception))
            {
                await _db.Ado.RollbackTranAsync();
                return ApiResponse<AttendancePunchAdjustmentDto>.Error(
                    "这张卡已有待审或已生效的修改",
                    "ADJUSTMENT_ALREADY_EXISTS");
            }
            catch
            {
                await _db.Ado.RollbackTranAsync();
                throw;
            }

            // 走到这里事务已提交。只有待审的补卡才有审批（店长代改 / 店长自补直接生效的不产生审批，不推）；
            // 推送在事务之外，失败只记日志，不影响补卡结果。
            if (adjustment!.Status == "Pending")
            {
                await NotifyApprovalSubmittedAsync("PunchAdjustment", adjustment.AdjustmentGuid);
            }
            else
            {
                // 直接生效的补卡已经改了打卡记录；待审的还没改，等审批通过时再通知。
                _chatPunchChangeNotifier?.NotifyPunchChanged(adjustment.UserGuid);
            }

            return ApiResponse<AttendancePunchAdjustmentDto>.OK(
                ToDto(adjustment!),
                adjustment!.Status == "Applied" ? "计入工时已修改" : "改工时申请已提交");
        }

        public async Task<ApiResponse<AttendanceQrResolveDto>> ResolveAttendanceQrAsync(
            AttendanceQrResolveRequestDto request)
        {
            var userGuid = ResolveCurrentUserGuid();
            if (string.IsNullOrWhiteSpace(request.QrToken))
            {
                return ApiResponse<AttendanceQrResolveDto>.Error("请扫描 POS 考勤二维码", "QR_REQUIRED");
            }

            if (!AttendanceQrTokenCodec.TryGetKeyId(request.QrToken, out var kid, out var tokenError))
            {
                return ApiResponse<AttendanceQrResolveDto>.Error("考勤二维码格式无效", tokenError);
            }

            var qrKeyRecord = await _db.Queryable<AttendancePosQrKey>()
                .FirstAsync(item => item.Kid == kid);
            if (qrKeyRecord == null)
            {
                return ApiResponse<AttendanceQrResolveDto>.Error(
                    "考勤二维码密钥未知", "ATTENDANCE_QR_KEY_UNKNOWN");
            }
            if (!string.Equals(qrKeyRecord.Status, "Active", StringComparison.Ordinal))
            {
                return ApiResponse<AttendanceQrResolveDto>.Error(
                    "考勤二维码密钥已撤销", "ATTENDANCE_QR_KEY_REVOKED");
            }
            if (!string.Equals(qrKeyRecord.Algorithm, "A256GCM", StringComparison.Ordinal))
            {
                return ApiResponse<AttendanceQrResolveDto>.Error(
                    "考勤二维码密钥算法无效", "ATTENDANCE_QR_KEY_INVALID");
            }

            byte[] qrKey;
            try
            {
                qrKey = _attendanceQrKeyProtector.Unprotect(qrKeyRecord.ProtectedKey);
            }
            catch (Exception exception) when (exception is CryptographicException or FormatException)
            {
                return ApiResponse<AttendanceQrResolveDto>.Error(
                    "考勤二维码密钥无法安全读取", "ATTENDANCE_QR_KEY_DECRYPT_FAILED");
            }

            AttendanceQrTokenPayload? payload;
            try
            {
                if (!AttendanceQrTokenCodec.TryDecryptIdentity(
                        request.QrToken, qrKey, out payload, out _, out tokenError))
                {
                    return ApiResponse<AttendanceQrResolveDto>.Error("考勤二维码验证失败", tokenError);
                }
            }
            finally
            {
                CryptographicOperations.ZeroMemory(qrKey);
            }

            // 关键逻辑：resolve 只返回服务端重验后的设备身份；Punch 仍会对原始令牌完整重验。
            if (!string.Equals(payload!.StoreCode, qrKeyRecord.StoreCode, StringComparison.Ordinal)
                || !string.Equals(payload.DeviceCode, qrKeyRecord.DeviceCode, StringComparison.Ordinal))
            {
                return ApiResponse<AttendanceQrResolveDto>.Error(
                    "考勤二维码与登记设备不匹配", "ATTENDANCE_QR_DEVICE_MISMATCH");
            }

            if (_attendancePosDeviceStatusProvider == null
                || !await _attendancePosDeviceStatusProvider.IsActiveAsync(
                    qrKeyRecord.DeviceCode,
                    qrKeyRecord.StoreCode,
                    qrKeyRecord.HardwareId))
            {
                return ApiResponse<AttendanceQrResolveDto>.Error("POS 设备已停用", "POS_DEVICE_DISABLED");
            }

            var access = await ResolveRelatedStoreAccessAsync(userGuid, payload.StoreCode);
            if (!access.Success)
            {
                return ApiResponse<AttendanceQrResolveDto>.Error(access.Message, access.ErrorCode);
            }

            var serverNow = _timeProvider.GetUtcNow().UtcDateTime;
            if (!AttendanceQrTokenCodec.TryValidateLifetime(payload, serverNow, out tokenError))
            {
                return ApiResponse<AttendanceQrResolveDto>.Error("考勤二维码验证失败", tokenError);
            }

            var store = await _db.Queryable<Store>()
                .FirstAsync(item => item.StoreCode == payload.StoreCode);
            var punchAuthorization = _punchAuthorizationProtector.Issue(
                userGuid,
                request.QrToken,
                kid,
                payload,
                serverNow);
            return ApiResponse<AttendanceQrResolveDto>.OK(new AttendanceQrResolveDto
            {
                StoreCode = payload.StoreCode,
                DeviceCode = payload.DeviceCode,
                StoreName = store?.StoreName,
                ExpiresAtUtc = payload.ExpiresAtUtc,
                PunchAuthorizationToken = punchAuthorization.Token,
                PunchAuthorizationExpiresAtUtc = punchAuthorization.ExpiresAtUtc,
            });
        }

        public async Task<ApiResponse<AttendanceLocationSampleDto>> CreateLocationSampleAsync(
            AttendanceLocationSampleRequestDto request
        )
        {
            var userGuid = ResolveCurrentUserGuid();
            var storeCode = request.StoreCode?.Trim();
            if (string.IsNullOrWhiteSpace(storeCode))
            {
                return ApiResponse<AttendanceLocationSampleDto>.Error("请选择分店后再上传定位", "STORE_REQUIRED");
            }

            var access = await ResolveRelatedStoreAccessAsync(userGuid, storeCode);
            if (!access.Success)
            {
                return ApiResponse<AttendanceLocationSampleDto>.Error(access.Message, access.ErrorCode);
            }

            var locationValidation = RequiredLocationValidator.Validate(
                request.LocationLatitude,
                request.LocationLongitude,
                request.LocationPermissionStatus,
                request.LocationCapturedAtUtc,
                "班中定位需要位置信息",
                TimeSpan.FromMinutes(30)
            );
            if (!locationValidation.Success)
            {
                return ApiResponse<AttendanceLocationSampleDto>.Error(
                    locationValidation.Message,
                    locationValidation.ErrorCode
                );
            }

            var capturedAt = NormalizeUtc(request.LocationCapturedAtUtc)!.Value;
            var now = _timeProvider.GetUtcNow().UtcDateTime;
            if (!await HasActiveLocationSampleShiftAsync(userGuid, storeCode, capturedAt))
            {
                return ApiResponse<AttendanceLocationSampleDto>.Error(
                    "当前没有有效的班中打卡，无法上传定位",
                    "ACTIVE_SHIFT_REQUIRED"
                );
            }

            var locationLatitude = request.LocationLatitude!.Value;
            var locationLongitude = request.LocationLongitude!.Value;
            var sample = new AttendanceLocationSample
            {
                SampleGuid = Guid.NewGuid().ToString(),
                UserGuid = userGuid,
                StoreCode = storeCode,
                HardwareId = NormalizeOptional(request.HardwareId, 100),
                SystemDeviceNumber = NormalizeOptional(request.SystemDeviceNumber, 100),
                DeviceSystem = NormalizeOptional(request.DeviceSystem, 30),
                EventType = NormalizeOptional(request.EventType, 30) ?? "ShiftInterval",
                LocationLatitude = locationLatitude,
                LocationLongitude = locationLongitude,
                LocationAccuracyMeters = request.LocationAccuracy,
                LocationPermissionStatus = NormalizeOptional(request.LocationPermissionStatus, 30),
                LocationCapturedAtUtc = capturedAt,
                CreatedAt = now,
                CreatedBy = _currentUserService.GetCurrentUsername(),
            };

            // 关键位置：班中定位样本按追加写入，不反向修改打卡记录，避免轨迹和打卡状态耦合。
            await _db.Insertable(sample).ExecuteCommandAsync();
            return ApiResponse<AttendanceLocationSampleDto>.OK(ToDto(sample), "定位已保存");
        }

        private async Task<bool> HasActiveLocationSampleShiftAsync(
            string userGuid,
            string storeCode,
            DateTime capturedAt
        )
        {
            var storeTimeZone = await ResolveStoreTimeZoneAsync(storeCode, null);
            var capturedAtUtc = DateTime.SpecifyKind(capturedAt, DateTimeKind.Utc);
            var windowStartUtc = ResolveLocationSampleWindowStartUtc(capturedAtUtc, storeTimeZone);

            var candidatePunches = await LoadLocationSampleCandidatePunchesAsync(
                userGuid,
                storeCode,
                windowStartUtc,
                capturedAtUtc
            );
            if (candidatePunches.Count == 0)
            {
                return false;
            }

            var supersededPunchGuidSet = await LoadSupersededPunchGuidsAsync(candidatePunches);
            // 只允许门店本地当日、10 小时以内的最后一条有效上班卡，且样本必须在该卡之后采集；
            // 判定本体是与批量上传共用的纯函数，保证单条与批量对同一采集时刻结论一致。
            return AttendanceLocationSampleShiftRules.IsShiftActiveAt(
                candidatePunches,
                supersededPunchGuidSet,
                capturedAtUtc,
                windowStartUtc
            );
        }

        public async Task<ApiResponse<List<AttendanceLeaveRequestDto>>> GetMyLeaveRequestsAsync()
        {
            var userGuid = ResolveCurrentUserGuid();
            var rows = await _db.Queryable<AttendanceLeaveRequest>()
                .Where(item => !item.IsDeleted && item.UserGuid == userGuid)
                .OrderByDescending(item => item.CreatedAt)
                .ToListAsync();
            var reviewerNames = await ResolveUserDisplayNamesAsync(rows.Select(item => item.ReviewedBy));
            return ApiResponse<List<AttendanceLeaveRequestDto>>.OK(rows.Select(item =>
            {
                var dto = ToDto(item);
                dto.ReviewedByName = item.ReviewedBy != null
                    ? reviewerNames.GetValueOrDefault(item.ReviewedBy)
                    : null;
                return dto;
            }).ToList());
        }

        public async Task<ApiResponse<AttendanceLeaveRequestDto>> CreateMyLeaveRequestAsync(
            CreateAttendanceLeaveRequestDto request
        )
        {
            var validation = ValidateSelfLeaveRequest(request);
            if (!validation.Success)
            {
                return ApiResponse<AttendanceLeaveRequestDto>.Error(validation.Message, validation.ErrorCode);
            }

            var userGuid = ResolveCurrentUserGuid();
            var access = await ResolveRelatedStoreAccessAsync(userGuid, request.StoreCode);
            if (!access.Success)
            {
                return ApiResponse<AttendanceLeaveRequestDto>.Error(access.Message, access.ErrorCode);
            }

            var storeCode = request.StoreCode.Trim();
            var leaveType = NormalizeManagedLeaveType(request.LeaveType);
            var startDate = request.StartDate.Date;
            var endDate = request.EndDate.Date;
            decimal? paidHours = null;
            var scheduleGuids = new List<string>();
            var attachmentUrls = CollectAttachmentUrls(request);
            if (IsPaidLeaveType(leaveType))
            {
                // 带薪假：按设置参数校验并在申请时算好带薪工时；病假日期以所选排班为准。
                var paid = await ValidatePaidLeaveAsync(request, userGuid, storeCode, leaveType);
                if (paid.Error != null)
                {
                    return paid.Error;
                }
                startDate = paid.StartDate;
                endDate = paid.EndDate;
                paidHours = paid.PaidHours;
                scheduleGuids = paid.ScheduleGuids;
                attachmentUrls = paid.AttachmentUrls;
            }
            if (await IsPayPeriodLockedAsync(storeCode, startDate, endDate))
            {
                return PayPeriodLocked<AttendanceLeaveRequestDto>();
            }

            var now = DateTime.UtcNow;
            var model = new AttendanceLeaveRequest
            {
                LeaveGuid = Guid.NewGuid().ToString(),
                StoreCode = storeCode,
                UserGuid = userGuid,
                LeaveType = leaveType,
                StartDate = startDate,
                EndDate = endDate,
                StartTime = IsPaidLeaveType(leaveType) ? null : request.StartTime,
                EndTime = IsPaidLeaveType(leaveType) ? null : request.EndTime,
                Reason = request.Reason,
                // 旧单字段写第一张，兼容旧客户端读取。
                AttachmentUrl = attachmentUrls.FirstOrDefault(),
                AttachmentUrls = SerializeStringList(attachmentUrls),
                ScheduleGuids = SerializeStringList(scheduleGuids),
                PaidHours = paidHours,
                Status = "Pending",
                CreatedAt = now,
                CreatedBy = _currentUserService.GetCurrentUsername(),
            };

            await _db.Insertable(model).ExecuteCommandAsync();
            await CreatePendingApprovalAsync("Leave", model.LeaveGuid, model.StoreCode, userGuid);
            // 待审的假也算有交代：被它覆盖的缺勤待审先取消；之后被拒 / 撤销会在下一次对账重新生成。
            await CancelNoShowApprovalsCoveredByLeaveAsync(model);
            // 本人提交的请假通知能审该门店的人（无事务，审批已落库）；失败只记日志，不影响提交结果。
            // 店长代提请假（CreateManagedLeaveRequestAsync）是店长自己操作的，不推。
            await NotifyApprovalSubmittedAsync("Leave", model.LeaveGuid);
            return ApiResponse<AttendanceLeaveRequestDto>.OK(ToDto(model), "请假申请已提交");
        }

        public async Task<ApiResponse<AttendanceLeaveRequestDto>> CreateManagedLeaveRequestAsync(
            CreateManagedAttendanceLeaveRequestDto request
        )
        {
            var validation = ValidateManagedLeaveRequest(request);
            if (!validation.Success)
            {
                return ApiResponse<AttendanceLeaveRequestDto>.Error(validation.Message, validation.ErrorCode);
            }

            var storeCode = request.StoreCode.Trim();
            var userGuid = request.UserGuid.Trim();
            var storeAccess = await ResolveManagedStoreAccessAsync(storeCode);
            if (!storeAccess.Success)
            {
                return ApiResponse<AttendanceLeaveRequestDto>.Error(storeAccess.Message, storeAccess.ErrorCode);
            }

            var isEmployeeInStore = await _db.Queryable<UserStore>()
                .InnerJoin<Store>((us, s) => us.StoreGUID == s.StoreGUID)
                .Where((us, s) =>
                    us.UserGUID == userGuid
                    && !us.IsDeleted
                    && !s.IsDeleted
                    && s.StoreCode == storeCode
                )
                .AnyAsync();
            if (!isEmployeeInStore)
            {
                return ApiResponse<AttendanceLeaveRequestDto>.Error("员工不属于该分店", "FORBIDDEN_STORE");
            }

            var employeeType = await _db.Queryable<EmployeeProfile>()
                .Where(item => !item.IsDeleted && item.UserGUID == userGuid)
                .Select(item => item.EmployeeType)
                .FirstAsync();
            if (employeeType is not EmployeeType.FullTime and not EmployeeType.PartTime)
            {
                return ApiResponse<AttendanceLeaveRequestDto>.Error(
                    "仅全职或兼职员工可由管理端创建请假",
                    "INVALID_EMPLOYMENT_TYPE"
                );
            }
            if (await IsPayPeriodLockedAsync(storeCode, request.StartDate, request.EndDate))
            {
                return PayPeriodLocked<AttendanceLeaveRequestDto>();
            }

            var now = DateTime.UtcNow;
            var model = new AttendanceLeaveRequest
            {
                LeaveGuid = Guid.NewGuid().ToString(),
                StoreCode = storeCode,
                UserGuid = userGuid,
                LeaveType = NormalizeManagedLeaveType(request.LeaveType),
                StartDate = request.StartDate.Date,
                EndDate = request.EndDate.Date,
                StartTime = request.StartTime,
                EndTime = request.EndTime,
                Reason = request.Reason,
                AttachmentUrl = request.AttachmentUrl,
                Status = "Pending",
                CreatedAt = now,
                CreatedBy = _currentUserService.GetCurrentUsername(),
            };

            await _db.Insertable(model).ExecuteCommandAsync();
            await CreatePendingApprovalAsync("Leave", model.LeaveGuid, model.StoreCode, userGuid);
            await CancelNoShowApprovalsCoveredByLeaveAsync(model);
            return ApiResponse<AttendanceLeaveRequestDto>.OK(ToDto(model), "请假申请已提交");
        }

        public async Task<ApiResponse<bool>> CancelMyLeaveRequestAsync(string leaveGuid)
        {
            var userGuid = ResolveCurrentUserGuid();
            if (string.IsNullOrWhiteSpace(userGuid))
            {
                return ApiResponse<bool>.Error("无法识别当前员工", "USER_NOT_FOUND");
            }

            // 与审批同一把员工锁：撤销和店长批准并发时只能有一方生效，不能出现「已批准却被撤销」。
            var mutationResource = AttendanceDailyMutationLock.BuildResource(userGuid, string.Empty, default);
            await using (await AttendanceDailyMutationLock.AcquireProcessAsync(mutationResource))
            {
                await _db.Ado.BeginTranAsync();
                try
                {
                    await AttendanceDailyMutationLock.AcquireDatabaseAsync(_db, mutationResource);
                    var model = await _db.Queryable<AttendanceLeaveRequest>()
                        .FirstAsync(item => item.LeaveGuid == leaveGuid && item.UserGuid == userGuid && !item.IsDeleted);
                    if (model == null)
                    {
                        await _db.Ado.RollbackTranAsync();
                        return ApiResponse<bool>.Error("请假申请不存在", "NOT_FOUND");
                    }
                    // 已批准 / 已拒绝的请假是审批结论，员工不能自行撤销（需要店长处理）。
                    if (!string.Equals(model.Status, "Pending", StringComparison.OrdinalIgnoreCase))
                    {
                        await _db.Ado.RollbackTranAsync();
                        return ApiResponse<bool>.Error("只能撤销待审核的请假申请", "LEAVE_NOT_PENDING");
                    }
                    if (await IsPayPeriodLockedAsync(model.StoreCode, model.StartDate, model.EndDate))
                    {
                        await _db.Ado.RollbackTranAsync();
                        return PayPeriodLocked<bool>();
                    }

                    var now = _timeProvider.GetUtcNow().UtcDateTime;
                    var username = _currentUserService.GetCurrentUsername();
                    var cancelled = await _db.Updateable<AttendanceLeaveRequest>()
                        .SetColumns(item => item.Status == "Cancelled")
                        .SetColumns(item => item.IsDeleted == true)
                        .SetColumns(item => item.UpdatedAt == now)
                        .SetColumns(item => item.UpdatedBy == username)
                        .Where(item => item.LeaveGuid == leaveGuid && !item.IsDeleted && item.Status == "Pending")
                        .ExecuteCommandAsync();
                    if (cancelled != 1)
                    {
                        await _db.Ado.RollbackTranAsync();
                        return ApiResponse<bool>.Error("只能撤销待审核的请假申请", "LEAVE_NOT_PENDING");
                    }
                    await _db.Updateable<AttendanceApproval>()
                        .SetColumns(item => item.ReviewStatus == "Cancelled")
                        .SetColumns(item => item.UpdatedAt == now)
                        .SetColumns(item => item.UpdatedBy == username)
                        .Where(item => item.SourceType == "Leave" && item.SourceGuid == leaveGuid && item.ReviewStatus == "Pending")
                        .ExecuteCommandAsync();
                    // 待审请假本不会有自动写入的「不能上班」；保险起见一并清除。
                    await ClearLeaveUnavailabilityAsync(leaveGuid, now, username);
                    await _db.Ado.CommitTranAsync();
                }
                catch
                {
                    await _db.Ado.RollbackTranAsync();
                    throw;
                }
            }
            // 申请已撤销且事务已提交，审批人手里的待办失效；撤回绝不抛异常。
            await RevokeApprovalSubmittedNotificationsForSourcesAsync("Leave", new[] { leaveGuid });
            return ApiResponse<bool>.OK(true, "请假申请已取消");
        }

        /// <summary>
        /// 请假附件直传签名：店长（Leave.ReviewManagedStore）沿用原行为；员工本人（Leave.ApplySelf）也可以拿签名，
        /// 但对象键只能落在本人目录 attendance/leave-attachments/{userGuid}/ 下，传别的键一律改写成本人目录。
        /// </summary>
        public async Task<ApiResponse<DirectUploadSignature>> GetLeaveAttachmentUploadSignatureAsync(
            DirectUploadRequest request
        )
        {
            if (request == null || string.IsNullOrWhiteSpace(request.FileName))
            {
                return ApiResponse<DirectUploadSignature>.Error("文件名不能为空", "INVALID_REQUEST");
            }

            var canManage = await CurrentUserHasPermissionAsync(Permissions.Attendance.Leave.ReviewManagedStore);
            if (!canManage && !await CurrentUserHasPermissionAsync(Permissions.Attendance.Leave.ApplySelf))
            {
                return ApiResponse<DirectUploadSignature>.Error("没有权限上传请假附件", "FORBIDDEN");
            }
            var userGuid = ResolveCurrentUserGuid();
            if (string.IsNullOrWhiteSpace(userGuid))
            {
                return ApiResponse<DirectUploadSignature>.Error("无法识别当前员工", "USER_NOT_FOUND");
            }

            var ownPrefix = $"{LeaveAttachmentPathPrefix}{userGuid}/";
            var objectKey = request.ObjectKey?.Trim().TrimStart('/');
            var keyIsOwn = !string.IsNullOrWhiteSpace(objectKey)
                && objectKey.StartsWith(ownPrefix, StringComparison.OrdinalIgnoreCase)
                && !objectKey.Contains("..", StringComparison.Ordinal);
            if (string.IsNullOrWhiteSpace(objectKey) || (!canManage && !keyIsOwn))
            {
                var safeFileName = SanitizeFileName(request.FileName);
                objectKey = $"{ownPrefix}{DateTime.UtcNow:yyyyMMddHHmmss}-{Guid.NewGuid():N}-{safeFileName}";
            }

            var signature = _uploadService.GetDirectUploadSignature(objectKey, request.ContentType);

            return ApiResponse<DirectUploadSignature>.OK(signature, "签名生成成功");
        }

        public async Task<ApiResponse<List<AttendanceAvailabilityDto>>> GetAvailabilityAsync(
            AttendanceAvailabilityQueryDto query
        )
        {
            var storeAccess = await ResolveManagedStoreAccessAsync(query.StoreCode);
            if (!storeAccess.Success)
            {
                return ApiResponse<List<AttendanceAvailabilityDto>>.Error(storeAccess.Message, storeAccess.ErrorCode);
            }

            var rows = await _db.Queryable<AttendanceAvailability>()
                .Where(item => !item.IsDeleted)
                .WhereIF(!string.IsNullOrWhiteSpace(query.StoreCode), item => item.StoreCode == query.StoreCode!.Trim())
                .WhereIF(string.IsNullOrWhiteSpace(query.StoreCode) && storeAccess.StoreCodes.Count > 0, item => storeAccess.StoreCodes.Contains(item.StoreCode))
                .WhereIF(!string.IsNullOrWhiteSpace(query.UserGuid), item => item.UserGuid == query.UserGuid!.Trim())
                .WhereIF(query.WeekStartDate.HasValue, item => item.WeekStartDate >= query.WeekStartDate!.Value.Date && item.WeekStartDate < query.WeekStartDate!.Value.Date.AddDays(1))
                .WhereIF(query.FromDate.HasValue, item => item.AvailableDate >= query.FromDate!.Value.Date)
                .WhereIF(query.ToDate.HasValue, item => item.AvailableDate < query.ToDate!.Value.Date.AddDays(1))
                .OrderBy(item => item.AvailableDate)
                .OrderBy(item => item.StartTime)
                .ToListAsync();
            // 管理端列表要显示员工名，否则只能看到 GUID。
            var userNames = await ResolveUserDisplayNamesAsync(rows.Select(item => (string?)item.UserGuid));
            return ApiResponse<List<AttendanceAvailabilityDto>>.OK(rows.Select(item =>
            {
                var dto = ToDto(item);
                dto.UserName = userNames.GetValueOrDefault(item.UserGuid);
                return dto;
            }).ToList());
        }

        public async Task<ApiResponse<List<AttendancePunchDto>>> GetPunchesAsync(
            AttendancePunchQueryDto query
        )
        {
            var storeAccess = await ResolveManagedStoreAccessAsync(query.StoreCode);
            if (!storeAccess.Success)
            {
                return ApiResponse<List<AttendancePunchDto>>.Error(storeAccess.Message, storeAccess.ErrorCode);
            }

            var rows = await _db.Queryable<AttendancePunch>()
                .Where(item => !item.IsDeleted)
                .WhereIF(!string.IsNullOrWhiteSpace(query.StoreCode), item => item.StoreCode == query.StoreCode!.Trim())
                .WhereIF(string.IsNullOrWhiteSpace(query.StoreCode) && storeAccess.StoreCodes.Count > 0, item => storeAccess.StoreCodes.Contains(item.StoreCode))
                .WhereIF(!string.IsNullOrWhiteSpace(query.UserGuid), item => item.UserGuid == query.UserGuid!.Trim())
                .WhereIF(query.FromDate.HasValue, item => item.WorkDate >= query.FromDate!.Value.Date)
                .WhereIF(query.ToDate.HasValue, item => item.WorkDate <= query.ToDate!.Value.Date)
                .WhereIF(!string.IsNullOrWhiteSpace(query.Status), item => item.Status == query.Status!.Trim())
                .OrderByDescending(item => item.PunchTimeUtc)
                .ToListAsync();
            // 店长改过的计入工时也列出来（IsWorkTimeOnly = true），页面和员工打的卡分开显示；它没有异常状态。
            if (string.IsNullOrWhiteSpace(query.Status) || query.Status.Trim() == "Normal")
            {
                var workTimeRows = await _db.Queryable<AttendancePunchAdjustment>()
                    .Where(item => !item.IsDeleted && item.IsWorkTimeOnly && item.Status == AdjustmentStatusApplied)
                    .WhereIF(!string.IsNullOrWhiteSpace(query.StoreCode), item => item.StoreCode == query.StoreCode!.Trim())
                    .WhereIF(string.IsNullOrWhiteSpace(query.StoreCode) && storeAccess.StoreCodes.Count > 0, item => storeAccess.StoreCodes.Contains(item.StoreCode))
                    .WhereIF(!string.IsNullOrWhiteSpace(query.UserGuid), item => item.UserGuid == query.UserGuid!.Trim())
                    .WhereIF(query.FromDate.HasValue, item => item.WorkDate >= query.FromDate!.Value.Date)
                    .WhereIF(query.ToDate.HasValue, item => item.WorkDate <= query.ToDate!.Value.Date)
                    .ToListAsync();
                rows = rows.Concat(workTimeRows.Select(ToWorkTimePunch))
                    .OrderByDescending(item => item.PunchTimeUtc)
                    .ToList();
            }
            var result = rows.Select(item => ToDto(item)).ToList();
            await PopulatePunchEmployeeNamesAsync(result);
            try
            {
                // 共用设备标记只给店长复核用：员工自己的视图（my/today 等）不走这里，也不会带标记。
                await AttendancePunchDeviceFlagEvaluator.PopulateAsync(_db, result);
            }
            catch (Exception exception)
            {
                // 标记只是辅助线索，登录审计表查询出错时只记日志，不能让打卡列表跟着失败。
                _logger.LogWarning(exception, "打卡共用设备标记计算失败，已忽略");
            }
            var scheduleGuids = rows
                .Where(item => !string.IsNullOrWhiteSpace(item.ScheduleGuid))
                .Select(item => item.ScheduleGuid!)
                .Distinct()
                .ToList();
            if (scheduleGuids.Count > 0)
            {
                var schedules = await _db.Queryable<AttendanceSchedule>()
                    .Where(item => !item.IsDeleted && scheduleGuids.Contains(item.ScheduleGuid))
                    .ToListAsync();
                await PopulateWorkSessionFieldsAsync(
                    schedules.Select(item => ToDto(item)).ToList(),
                    schedules,
                    knownPunches: null,
                    punchDtos: result);
            }
            return ApiResponse<List<AttendancePunchDto>>.OK(result);
        }

        public async Task<ApiResponse<List<AttendanceLocationSampleDto>>> GetLocationSamplesAsync(
            AttendanceLocationSampleQueryDto query
        )
        {
            var storeAccess = await ResolveManagedStoreAccessAsync(query.StoreCode);
            if (!storeAccess.Success)
            {
                return ApiResponse<List<AttendanceLocationSampleDto>>.Error(storeAccess.Message, storeAccess.ErrorCode);
            }

            // 管理端定位查询默认只看门店本地当天，传入本地日期时转成 UTC 边界，避免澳洲早班样本被漏掉。
            var storeTimeZone = await ResolveStoreTimeZoneAsync(query.StoreCode, query.StoreTimeZone);
            var fromDate = query.FromDate?.Date ?? ConvertUtcToStoreLocal(DateTime.UtcNow, storeTimeZone).Date;
            var toDate = query.ToDate?.Date ?? fromDate;
            if (toDate < fromDate)
            {
                return ApiResponse<List<AttendanceLocationSampleDto>>.Error(
                    "结束日期不能早于开始日期",
                    "INVALID_DATE_RANGE"
                );
            }
            if ((toDate - fromDate).TotalDays > 31)
            {
                return ApiResponse<List<AttendanceLocationSampleDto>>.Error(
                    "定位样本查询范围不能超过31天",
                    "DATE_RANGE_TOO_LARGE"
                );
            }
            var fromUtc = ConvertStoreLocalToUtc(fromDate, storeTimeZone);
            var toExclusiveUtc = ConvertStoreLocalToUtc(toDate.AddDays(1), storeTimeZone);

            var rows = await _db.Queryable<AttendanceLocationSample>()
                .Where(item => !item.IsDeleted)
                .WhereIF(!string.IsNullOrWhiteSpace(query.StoreCode), item => item.StoreCode == query.StoreCode!.Trim())
                .WhereIF(string.IsNullOrWhiteSpace(query.StoreCode) && storeAccess.StoreCodes.Count > 0, item => item.StoreCode != null && storeAccess.StoreCodes.Contains(item.StoreCode))
                .WhereIF(!string.IsNullOrWhiteSpace(query.UserGuid), item => item.UserGuid == query.UserGuid!.Trim())
                .Where(item => item.LocationCapturedAtUtc >= fromUtc)
                .Where(item => item.LocationCapturedAtUtc < toExclusiveUtc)
                // 同一采集时刻可能有多条，追加 Id 作为次级排序，保证偏移分页稳定、不重不漏。
                .OrderByDescending(item => item.LocationCapturedAtUtc)
                .OrderByDescending(item => item.Id)
                .Skip(Math.Max(0, query.Offset ?? 0))
                .Take(1000)
                .ToListAsync();
            return ApiResponse<List<AttendanceLocationSampleDto>>.OK(rows.Select(ToDto).ToList());
        }

        public async Task<ApiResponse<List<AttendanceApprovalDto>>> GetApprovalsAsync(
            AttendanceApprovalQueryDto query
        )
        {
            var storeAccess = await ResolveManagedStoreAccessAsync(query.StoreCode);
            if (!storeAccess.Success)
            {
                return ApiResponse<List<AttendanceApprovalDto>>.Error(storeAccess.Message, storeAccess.ErrorCode);
            }

            var rows = await _db.Queryable<AttendanceApproval>()
                .Where(item => !item.IsDeleted)
                .WhereIF(!string.IsNullOrWhiteSpace(query.StoreCode), item => item.StoreCode == query.StoreCode!.Trim())
                .WhereIF(string.IsNullOrWhiteSpace(query.StoreCode) && storeAccess.StoreCodes.Count > 0, item => storeAccess.StoreCodes.Contains(item.StoreCode))
                .WhereIF(!string.IsNullOrWhiteSpace(query.SourceType), item => item.SourceType == query.SourceType!.Trim())
                .WhereIF(!string.IsNullOrWhiteSpace(query.ReviewStatus), item => item.ReviewStatus == query.ReviewStatus!.Trim())
                .WhereIF(query.IsSelfReview.HasValue, item => item.IsSelfReview == query.IsSelfReview!.Value)
                .OrderByDescending(item => item.CreatedAt)
                .ToListAsync();
            var result = rows.Select(ToDto).ToList();
            await PopulateApprovalDisplayFieldsAsync(result);
            return ApiResponse<List<AttendanceApprovalDto>>.OK(result);
        }

        public async Task<ApiResponse<List<AttendanceApprovalDto>>> GetPendingApprovalsAsync(
            AttendanceApprovalQueryDto query
        )
        {
            var storeAccess = await ResolveManagedStoreAccessAsync(query.StoreCode);
            if (storeAccess.Success)
            {
                await ReconcileRecentStoreSchedulesForReviewAsync(storeAccess.StoreCodes);
                // 带薪公假确认也在店长打开审核列表时生成（同一回看窗口；失败只记日志）。
                await GenerateRecentPublicHolidayPayApprovalsAsync(storeAccess.StoreCodes);
            }

            query.ReviewStatus = "Pending";
            return await GetApprovalsAsync(query);
        }

        /// <summary>对账回看天数：店长打开审核列表时，近 14 天的漏下班等派生待审就地生成。</summary>
        internal const int PendingReviewReconcileDays = 14;

        /// <summary>
        /// 店长打开审核列表时，先对这些分店近 14 天（门店本地日期，含今天）的有效排班做一次派生审批对账，
        /// 让漏下班等不必等员工自己打开「今日」才生成。对账逐员工加锁；任何失败只记日志，绝不阻断列表。
        /// 未指定分店且范围为空（Admin 看全部）时不做全量对账，避免一次请求扫全公司。
        /// </summary>
        private async Task ReconcileRecentStoreSchedulesForReviewAsync(IReadOnlyCollection<string> storeCodes)
        {
            if (storeCodes.Count == 0)
            {
                return;
            }

            try
            {
                var schedules = new List<AttendanceSchedule>();
                var nowUtc = _timeProvider.GetUtcNow().UtcDateTime;
                foreach (var storeCode in storeCodes.Distinct(StringComparer.OrdinalIgnoreCase))
                {
                    var storeToday = ConvertUtcToStoreLocal(
                        nowUtc,
                        await ResolveStoreTimeZoneAsync(storeCode, null)).Date;
                    var from = storeToday.AddDays(-(PendingReviewReconcileDays - 1));
                    var until = storeToday.AddDays(1);
                    schedules.AddRange(await _db.Queryable<AttendanceSchedule>()
                        .Where(item =>
                            !item.IsDeleted
                            && item.Status == "Active"
                            && item.StoreCode == storeCode
                            && item.WorkDate >= from
                            && item.WorkDate < until)
                        .ToListAsync());
                }

                await ReconcileDerivedApprovalsUnderEmployeeLocksAsync(schedules);
                var utcToday = nowUtc.Date;
                await ReconcileWeeklyMakeupsForStoresAsync(
                    storeCodes, utcToday.AddDays(-(PendingReviewReconcileDays - 1)), utcToday);
            }
            catch (Exception exception)
            {
                _logger.LogWarning(
                    exception,
                    "打开审核列表前的考勤对账失败，列表照常返回: StoreCodes={StoreCodes}",
                    string.Join(",", storeCodes));
            }
        }

        public Task<ApiResponse<AttendanceApprovalDto>> ApproveAsync(
            string approvalGuid,
            ReviewAttendanceApprovalDto request
        ) => ReviewApprovalAsync(
            approvalGuid,
            "Approved",
            request.ReviewRemark,
            request.ApprovedOvertimeMinutes,
            request.ApprovedPaidHours);

        public Task<ApiResponse<AttendanceApprovalDto>> RejectAsync(
            string approvalGuid,
            ReviewAttendanceApprovalDto request
        ) => ReviewApprovalAsync(approvalGuid, "Rejected", request.ReviewRemark, null, null);

        public async Task<ApiResponse<List<AttendanceStoreHolidayDto>>> GetHolidaysAsync(
            AttendanceStoreHolidayQueryDto query
        )
        {
            var storeAccess = await ResolveManagedStoreAccessAsync(query.StoreCode);
            if (!storeAccess.Success)
            {
                return ApiResponse<List<AttendanceStoreHolidayDto>>.Error(storeAccess.Message, storeAccess.ErrorCode);
            }

            var rows = await _db.Queryable<AttendanceStoreHoliday>()
                .Where(item => !item.IsDeleted)
                .WhereIF(!string.IsNullOrWhiteSpace(query.StoreCode), item => item.StoreCode == query.StoreCode!.Trim())
                .WhereIF(string.IsNullOrWhiteSpace(query.StoreCode) && storeAccess.StoreCodes.Count > 0, item => storeAccess.StoreCodes.Contains(item.StoreCode))
                .WhereIF(query.FromDate.HasValue, item => item.HolidayDate >= query.FromDate!.Value.Date)
                .WhereIF(query.ToDate.HasValue, item => item.HolidayDate <= query.ToDate!.Value.Date)
                .OrderBy(item => item.HolidayDate)
                .ToListAsync();
            return ApiResponse<List<AttendanceStoreHolidayDto>>.OK(rows.Select(ToDto).ToList());
        }

        public async Task<ApiResponse<AttendanceStoreHolidayDto>> CreateHolidayAsync(
            CreateAttendanceStoreHolidayDto request
        )
        {
            var result = await BatchUpsertHolidaysAsync(new BatchUpsertAttendanceStoreHolidayDto
            {
                StoreCodes = new List<string> { request.StoreCode },
                HolidayDate = request.HolidayDate,
                HolidayName = request.HolidayName,
                BusinessStatus = request.BusinessStatus,
                OpenTime = request.OpenTime,
                CloseTime = request.CloseTime,
                IsPaidHoliday = request.IsPaidHoliday,
                Remark = request.Remark,
            });

            if (!result.Success)
            {
                return ApiResponse<AttendanceStoreHolidayDto>.Error(result.Message, result.ErrorCode, result.Details);
            }

            var item = result.Data?.Items.FirstOrDefault();
            return item == null
                ? ApiResponse<AttendanceStoreHolidayDto>.Error("公共假期保存失败", "HOLIDAY_SAVE_FAILED")
                : ApiResponse<AttendanceStoreHolidayDto>.OK(item, "公共假期已创建");
        }

        public async Task<ApiResponse<BatchUpsertAttendanceStoreHolidayResultDto>> BatchUpsertHolidaysAsync(
            BatchUpsertAttendanceStoreHolidayDto request
        )
        {
            var storeCodes = NormalizeStoreCodes(request.StoreCodes);
            var validation = ValidateHolidayBatchPayload(storeCodes, request.HolidayDate, request.HolidayName);
            if (!validation.Success)
            {
                return ApiResponse<BatchUpsertAttendanceStoreHolidayResultDto>.Error(validation.Message, validation.ErrorCode);
            }

            foreach (var storeCode in storeCodes)
            {
                var storeAccess = await ResolveManagedStoreAccessAsync(storeCode);
                if (!storeAccess.Success)
                {
                    return ApiResponse<BatchUpsertAttendanceStoreHolidayResultDto>.Error(storeAccess.Message, storeAccess.ErrorCode);
                }
            }

            var result = new BatchUpsertAttendanceStoreHolidayResultDto();
            var now = DateTime.UtcNow;
            var username = _currentUserService.GetCurrentUsername();
            var holidayDate = request.HolidayDate.Date;
            var holidayName = request.HolidayName.Trim();
            var businessStatus = NormalizeBusinessStatus(request.BusinessStatus);

            await _db.Ado.BeginTranAsync();
            try
            {
                foreach (var storeCode in storeCodes)
                {
                    var existingRows = await _db.Queryable<AttendanceStoreHoliday>()
                        .Where(item => !item.IsDeleted)
                        .Where(item =>
                            item.StoreCode == storeCode
                            && item.HolidayDate >= holidayDate
                            && item.HolidayDate < holidayDate.AddDays(1)
                        )
                        .OrderBy(item => item.CreatedAt)
                        .OrderBy(item => item.Id)
                        .ToListAsync();

                    AttendanceStoreHoliday model;
                    if (existingRows.Count > 0)
                    {
                        model = existingRows[0];
                        ApplyHolidayValues(
                            model,
                            holidayName,
                            businessStatus,
                            request.OpenTime,
                            request.CloseTime,
                            request.IsPaidHoliday,
                            request.Remark,
                            now,
                            username
                        );
                        await _db.Updateable(model).ExecuteCommandAsync();
                        result.UpdatedCount++;

                        foreach (var duplicate in existingRows.Skip(1))
                        {
                            duplicate.IsDeleted = true;
                            duplicate.UpdatedAt = now;
                            duplicate.UpdatedBy = username;
                            await _db.Updateable(duplicate).ExecuteCommandAsync();
                        }
                    }
                    else
                    {
                        model = new AttendanceStoreHoliday
                        {
                            HolidayGuid = Guid.NewGuid().ToString(),
                            StoreCode = storeCode,
                            HolidayDate = holidayDate,
                            HolidayName = holidayName,
                            BusinessStatus = businessStatus,
                            OpenTime = request.OpenTime,
                            CloseTime = request.CloseTime,
                            IsPaidHoliday = request.IsPaidHoliday,
                            Remark = request.Remark,
                            CreatedAt = now,
                            CreatedBy = username,
                            UpdatedAt = now,
                            UpdatedBy = username,
                        };
                        await _db.Insertable(model).ExecuteCommandAsync();
                        result.CreatedCount++;
                    }

                    result.Items.Add(ToDto(model));
                }

                await _db.Ado.CommitTranAsync();
            }
            catch (Exception ex)
            {
                await _db.Ado.RollbackTranAsync();
                _logger.LogError(ex, "批量保存公共假期失败");
                return ApiResponse<BatchUpsertAttendanceStoreHolidayResultDto>.Error(
                    "批量保存公共假期失败",
                    "HOLIDAY_BATCH_SAVE_FAILED"
                );
            }

            return ApiResponse<BatchUpsertAttendanceStoreHolidayResultDto>.OK(result, "公共假期已批量保存");
        }

        public async Task<ApiResponse<AttendanceStoreHolidayDto>> UpdateHolidayAsync(
            string holidayGuid,
            UpdateAttendanceStoreHolidayDto request
        )
        {
            var model = await _db.Queryable<AttendanceStoreHoliday>()
                .FirstAsync(item => item.HolidayGuid == holidayGuid && !item.IsDeleted);
            if (model == null)
            {
                return ApiResponse<AttendanceStoreHolidayDto>.Error("公共假期不存在", "NOT_FOUND");
            }

            var storeAccess = await ResolveManagedStoreAccessAsync(model.StoreCode);
            if (!storeAccess.Success)
            {
                return ApiResponse<AttendanceStoreHolidayDto>.Error(storeAccess.Message, storeAccess.ErrorCode);
            }

            model.HolidayDate = request.HolidayDate.Date;
            model.HolidayName = request.HolidayName.Trim();
            model.BusinessStatus = NormalizeBusinessStatus(request.BusinessStatus);
            model.OpenTime = request.OpenTime;
            model.CloseTime = request.CloseTime;
            model.IsPaidHoliday = request.IsPaidHoliday;
            model.Remark = request.Remark;
            model.UpdatedAt = DateTime.UtcNow;
            model.UpdatedBy = _currentUserService.GetCurrentUsername();
            await _db.Updateable(model).ExecuteCommandAsync();
            return ApiResponse<AttendanceStoreHolidayDto>.OK(ToDto(model), "公共假期已更新");
        }

        public async Task<ApiResponse<bool>> DeleteHolidayAsync(string holidayGuid)
        {
            var model = await _db.Queryable<AttendanceStoreHoliday>()
                .FirstAsync(item => item.HolidayGuid == holidayGuid && !item.IsDeleted);
            if (model == null)
            {
                return ApiResponse<bool>.Error("公共假期不存在", "NOT_FOUND");
            }

            var storeAccess = await ResolveManagedStoreAccessAsync(model.StoreCode);
            if (!storeAccess.Success)
            {
                return ApiResponse<bool>.Error(storeAccess.Message, storeAccess.ErrorCode);
            }

            model.IsDeleted = true;
            model.UpdatedAt = DateTime.UtcNow;
            model.UpdatedBy = _currentUserService.GetCurrentUsername();
            await _db.Updateable(model).ExecuteCommandAsync();
            return ApiResponse<bool>.OK(true, "公共假期已删除");
        }

        public async Task<ApiResponse<AttendanceSettingsDto>> GetSettingsAsync()
        {
            var settings = await GetOrCreateSettingsModelAsync();
            return ApiResponse<AttendanceSettingsDto>.OK(await ToSettingsDtoAsync(settings));
        }

        public async Task<ApiResponse<AttendanceSettingsDto>> UpdateSettingsAsync(
            UpdateAttendanceSettingsDto request
        )
        {
            if (!IsAdmin())
            {
                return ApiResponse<AttendanceSettingsDto>.Error("只有 Admin 可以修改考勤设置", "ADMIN_REQUIRED");
            }

            var settings = await GetOrCreateSettingsModelAsync();
            // 迟到 / 早退宽限已改为按生效日管理。这里不能再改设置表里的值：它是第一版规则生效前的基准，改了会连历史一起变。
            // 旧页面会原样带回当前值，照常保存其他设置；值不同则明确拒绝，避免管理员以为已经改了。
            var currentRules = (await LoadTimingRuleBookAsync(settings)).ResolveCompany(GetTimingRuleToday());
            if ((request.LateGraceMinutes ?? currentRules.LateGraceMinutes) != currentRules.LateGraceMinutes
                || (request.EarlyLeaveGraceMinutes ?? currentRules.EarlyLeaveGraceMinutes) != currentRules.EarlyLeaveGraceMinutes)
            {
                return ApiResponse<AttendanceSettingsDto>.Error(
                    "迟到 / 早退宽限已改到「迟到早退规则」里按生效日设置，请刷新页面后再改",
                    "TIMING_RULES_MOVED");
            }
            settings.AllowNoSchedulePunch = request.AllowNoSchedulePunch;
            settings.RequireApprovalForLate = request.RequireApprovalForLate;
            settings.RequireApprovalForEarlyLeave = request.RequireApprovalForEarlyLeave;
            settings.RequireApprovalForNoSchedule = request.RequireApprovalForNoSchedule;
            settings.RequireApprovalForDuplicate = request.RequireApprovalForDuplicate;
            // 新字段可空：旧客户端不带时保持原值，避免把段数上限冲回默认。
            if (request.EmployeeSegmentLimit.HasValue)
            {
                settings.EmployeeSegmentLimit = Math.Clamp(request.EmployeeSegmentLimit.Value, 1, MaxSegmentLimit);
            }
            if (request.ManagerSegmentLimit.HasValue)
            {
                settings.ManagerSegmentLimit = Math.Clamp(request.ManagerSegmentLimit.Value, 1, MaxSegmentLimit);
            }
            if (request.AutoClockOutAtMidnight.HasValue)
            {
                settings.AutoClockOutAtMidnight = request.AutoClockOutAtMidnight.Value;
            }
            // 带薪假与工时统计参数：可空，旧客户端不带时保持原值；范围夹在合理区间。
            if (request.DefaultPeriodWeeks.HasValue)
            {
                settings.DefaultPeriodWeeks = request.DefaultPeriodWeeks.Value == 2 ? 2 : 1;
            }
            if (request.FortnightAnchorDate.HasValue)
            {
                // 双周起始日统一存为所在周的周一。
                settings.FortnightAnchorDate = GetWeekStart(request.FortnightAnchorDate.Value.Date);
            }
            if (request.PublicHolidayLookbackWeeks.HasValue)
            {
                settings.PublicHolidayLookbackWeeks = Math.Clamp(request.PublicHolidayLookbackWeeks.Value, 1, 52);
            }
            if (request.PublicHolidayMinCount.HasValue)
            {
                settings.PublicHolidayMinCount = Math.Clamp(request.PublicHolidayMinCount.Value, 1, 52);
            }
            if (request.SickLeaveSubmitDays.HasValue)
            {
                settings.SickLeaveSubmitDays = Math.Clamp(request.SickLeaveSubmitDays.Value, 0, 60);
            }
            if (request.AnnualLeaveLeadWeeks.HasValue)
            {
                settings.AnnualLeaveLeadWeeks = Math.Clamp(request.AnnualLeaveLeadWeeks.Value, 0, 52);
            }
            if (request.AnnualLeaveMaxWeeks.HasValue)
            {
                settings.AnnualLeaveMaxWeeks = Math.Clamp(request.AnnualLeaveMaxWeeks.Value, 1, 52);
            }
            if (request.AnnualCashOutLeadDays.HasValue)
            {
                settings.AnnualCashOutLeadDays = Math.Clamp(request.AnnualCashOutLeadDays.Value, 0, 365);
            }
            if (request.AnnualCashOutMaxWeeks.HasValue)
            {
                settings.AnnualCashOutMaxWeeks = Math.Clamp(request.AnnualCashOutMaxWeeks.Value, 1, 52);
            }
            if (request.BirthdayRemindDays.HasValue)
            {
                settings.BirthdayRemindDays = Math.Clamp(request.BirthdayRemindDays.Value, 0, 60);
            }
            if (request.OvertimeThresholdMinutes.HasValue)
            {
                var threshold = request.OvertimeThresholdMinutes.Value;
                if (threshold < 0 || threshold > 120)
                {
                    return ApiResponse<AttendanceSettingsDto>.Error("加班候选门槛须为 0–120 分钟的整数", "INVALID_OVERTIME_THRESHOLD");
                }
                settings.OvertimeThresholdMinutes = threshold;
            }
            if (request.NoShowApprovalEnabled.HasValue)
            {
                settings.NoShowApprovalEnabled = request.NoShowApprovalEnabled.Value;
            }
            if (request.NoShowGraceMinutes.HasValue)
            {
                var grace = request.NoShowGraceMinutes.Value;
                if (grace < MinNoShowGraceMinutes || grace > MaxNoShowGraceMinutes)
                {
                    return ApiResponse<AttendanceSettingsDto>.Error(
                        $"缺勤判定宽限须为 {MinNoShowGraceMinutes}–{MaxNoShowGraceMinutes} 分钟的整数",
                        "INVALID_NO_SHOW_GRACE");
                }
                settings.NoShowGraceMinutes = grace;
            }
            settings.UpdatedAt = DateTime.UtcNow;
            settings.UpdatedBy = _currentUserService.GetCurrentUsername();
            await _db.Updateable(settings).ExecuteCommandAsync();
            return ApiResponse<AttendanceSettingsDto>.OK(await ToSettingsDtoAsync(settings), "考勤设置已更新");
        }

        private async Task<ApiResponse<AttendanceApprovalDto>> ReviewApprovalAsync(
            string approvalGuid,
            string reviewStatus,
            string? reviewRemark,
            int? approvedOvertimeMinutes,
            decimal? approvedPaidHours = null
        )
        {
            var model = await _db.Queryable<AttendanceApproval>()
                .FirstAsync(item => item.ApprovalGuid == approvalGuid && !item.IsDeleted);
            if (model == null)
            {
                return ApiResponse<AttendanceApprovalDto>.Error("审核记录不存在", "NOT_FOUND");
            }

            var storeAccess = await ResolveManagedStoreAccessAsync(model.StoreCode);
            if (!storeAccess.Success)
            {
                return ApiResponse<AttendanceApprovalDto>.Error(storeAccess.Message, storeAccess.ErrorCode);
            }

            var reviewer = ResolveCurrentUserGuid();
            if (!model.ReviewStatus.Equals("Pending", StringComparison.OrdinalIgnoreCase))
            {
                return ApiResponse<AttendanceApprovalDto>.Error("审核记录已处理", "APPROVAL_ALREADY_REVIEWED");
            }
            // 申请人默认不能审自己；持 Attendance.Approval.ReviewSelf（默认不授予任何角色）时允许，并标记「本人审批」。
            var isSelfReview = model.ApplicantUserGuid.Equals(reviewer, StringComparison.OrdinalIgnoreCase);
            if (isSelfReview
                && !await CurrentUserHasPermissionAsync(Permissions.Attendance.Approval.ReviewSelf))
            {
                return ApiResponse<AttendanceApprovalDto>.Error(
                    "申请人不能审核自己的考勤申请",
                    "SELF_REVIEW_FORBIDDEN");
            }
            // 锁定期内的审批结论会改动该期工资，必须先解锁。
            var approvalRange = (await ResolveApprovalDateRangesAsync(new[] { model }))
                .GetValueOrDefault(model.ApprovalGuid);
            if (approvalRange != default
                && await IsPayPeriodLockedAsync(model.StoreCode, approvalRange.From, approvalRange.To))
            {
                return PayPeriodLocked<AttendanceApprovalDto>();
            }

            AttendancePunchAdjustment? adjustment = null;
            if (model.SourceType == "PunchAdjustment")
            {
                adjustment = await _db.Queryable<AttendancePunchAdjustment>()
                    .FirstAsync(item => item.AdjustmentGuid == model.SourceGuid && !item.IsDeleted);
                if (adjustment == null)
                {
                    return ApiResponse<AttendanceApprovalDto>.Error(
                        "改工时申请不存在",
                        "ADJUSTMENT_NOT_FOUND");
                }
            }
            AttendanceSchedule? overtimeSchedule = null;
            AttendanceMealClaim? mealClaim = null;
            AttendancePublicHolidayPay? holidayPay = null;
            decimal? confirmedHolidayHours = null;
            var reviewedAt = _timeProvider.GetUtcNow().UtcDateTime;
            var updatedBy = _currentUserService.GetCurrentUsername();
            // 请假也进员工锁：与员工撤销请假（CancelMyLeaveRequestAsync）互斥。
            var mutationResource = model.SourceType is "Punch" or "MissingClockOut" or "Overtime" or "PunchAdjustment" or "MealBreak" or "Leave" or NoShowSourceType or WeeklyMakeupSourceType
                ? AttendanceDailyMutationLock.BuildResource(
                    model.ApplicantUserGuid,
                    model.StoreCode,
                    default)
                : null;
            await using IAsyncDisposable? processLock = mutationResource == null
                ? null
                : await AttendanceDailyMutationLock.AcquireProcessAsync(mutationResource);
            // 审批 claim 前会重读设置、角色关系、打卡和排班；Serializable 保证该判断快照持续到提交。
            await _db.Ado.BeginTranAsync(IsolationLevel.Serializable);
            try
            {
                if (mutationResource != null)
                {
                    await AttendanceDailyMutationLock.AcquireDatabaseAsync(_db, mutationResource);
                }
                // 进员工日锁后重读审批和候选分钟，禁止用锁外旧快照批准已变化的加班。
                model = await _db.Queryable<AttendanceApproval>()
                    .FirstAsync(item => item.ApprovalGuid == approvalGuid && !item.IsDeleted);
                if (model == null
                    || !model.ReviewStatus.Equals("Pending", StringComparison.OrdinalIgnoreCase))
                {
                    await _db.Ado.RollbackTranAsync();
                    return ApiResponse<AttendanceApprovalDto>.Error(
                        "审核记录已处理",
                        "APPROVAL_ALREADY_REVIEWED");
                }
                if (model.SourceType == "Punch")
                {
                    var sourcePunch = await _db.Queryable<AttendancePunch>().FirstAsync(item =>
                        !item.IsDeleted && item.PunchGuid == model.SourceGuid);
                    var sourceWasSuperseded = sourcePunch != null
                        && (await _db.Queryable<AttendancePunch>().AnyAsync(item =>
                                !item.IsDeleted && item.SupersedesPunchGuid == sourcePunch.PunchGuid)
                            || await _db.Queryable<AttendancePunchAdjustment>().AnyAsync(item =>
                                !item.IsDeleted && item.IsWorkTimeOnly && item.Status == AdjustmentStatusApplied
                                && item.OriginalPunchGuid == sourcePunch.PunchGuid));
                    var settings = await GetOrCreateSettingsModelAsync();
                    if (sourcePunch != null && !sourceWasSuperseded
                        && string.IsNullOrWhiteSpace(sourcePunch.ScheduleGuid))
                    {
                        // 这张卡打的时候还没有已发布排班：先尝试挂回（排班晚建 / 晚发布），
                        // 挂上了就改按排班口径判断是否仍需审核，而不是一律判成「状态已变化」。
                        var adoptedScheduleGuids = await AdoptUnscheduledPunchesAsync(
                            sourcePunch.StoreCode,
                            sourcePunch.UserGuid,
                            sourcePunch.WorkDate,
                            settings,
                            await LoadTimingRuleBookAsync(settings));
                        if (adoptedScheduleGuids.Count > 0)
                        {
                            foreach (var adoptedScheduleGuid in adoptedScheduleGuids)
                            {
                                await ReconcileDerivedApprovalsForScheduleAsync(adoptedScheduleGuid);
                            }
                            sourcePunch = await _db.Queryable<AttendancePunch>().FirstAsync(item =>
                                !item.IsDeleted && item.PunchGuid == model.SourceGuid);
                        }
                    }
                    var stillRequiresApproval = false;
                    if (sourcePunch != null && !sourceWasSuperseded
                        && !string.IsNullOrWhiteSpace(sourcePunch.ScheduleGuid))
                    {
                        var activeSchedule = await _db.Queryable<AttendanceSchedule>().FirstAsync(item =>
                            !item.IsDeleted
                            && item.Status == "Active"
                            && item.ScheduleGuid == sourcePunch.ScheduleGuid);
                        if (activeSchedule != null)
                        {
                            var currentSession = await BuildWorkSessionAsync(activeSchedule);
                            stillRequiresApproval = GetExpectedPunchApprovalCandidates(
                                    currentSession,
                                    settings)
                                .Any(item => item.PunchGuid.Equals(
                                    sourcePunch.PunchGuid,
                                    StringComparison.OrdinalIgnoreCase));
                        }
                    }
                    else if (sourcePunch != null && !sourceWasSuperseded)
                    {
                        // 上面已尝试挂回：到这里仍没挂上排班，就是确实不属于任何排班的打卡
                        // （例如下班时间过后才第一次扫码），即使当天有已发布排班也照常审核。
                        // 以前这里只要当天有已发布排班就取消待审，这类卡会永远审不了。
                        stillRequiresApproval = RequiresApproval(sourcePunch.Status, settings);
                    }
                    if (!stillRequiresApproval)
                    {
                        await CancelPendingApprovalAsync(
                            model.ApprovalGuid,
                            "原打卡已失效或异常状态已变化，待审记录已自动取消");
                        await _db.Ado.CommitTranAsync();
                        return ApiResponse<AttendanceApprovalDto>.Error(
                            "原打卡异常状态已变化，不能批准",
                            "PUNCH_APPROVAL_STALE");
                    }
                }
                if (model.SourceType == "MissingClockOut")
                {
                    var missingClockOutSchedule = await _db.Queryable<AttendanceSchedule>().FirstAsync(item =>
                        !item.IsDeleted
                        && item.Status == "Active"
                        && item.ScheduleGuid == model.SourceGuid);
                    var currentSession = missingClockOutSchedule == null
                        ? null
                        : await BuildWorkSessionAsync(missingClockOutSchedule);
                    if (currentSession?.HasMissingClockOut != true)
                    {
                        await CancelPendingApprovalAsync(
                            model.ApprovalGuid,
                            "漏下班状态已消除，待审记录已自动取消");
                        await _db.Ado.CommitTranAsync();
                        return ApiResponse<AttendanceApprovalDto>.Error(
                            "漏下班状态已消除，不能批准",
                            "MISSING_CLOCK_OUT_RESOLVED");
                    }
                }
                if (model.SourceType == NoShowSourceType)
                {
                    // 这个接口只能「确认缺勤」；录入计入工时、转病假走 ResolveApprovalAsync，由它自己结案。
                    if (reviewStatus != "Approved")
                    {
                        await _db.Ado.RollbackTranAsync();
                        return ApiResponse<AttendanceApprovalDto>.Error(
                            "缺勤待审不能驳回；员工其实来上班了请录入计入工时，生病了请转病假",
                            "NO_SHOW_REJECT_NOT_ALLOWED");
                    }
                    var noShowSchedule = await _db.Queryable<AttendanceSchedule>().FirstAsync(item =>
                        !item.IsDeleted
                        && item.Status == "Active"
                        && item.ScheduleGuid == model.SourceGuid);
                    if (noShowSchedule == null || !await IsScheduleStillNoShowAsync(noShowSchedule))
                    {
                        await CancelPendingApprovalAsync(model.ApprovalGuid, NoShowResolvedRemark);
                        await _db.Ado.CommitTranAsync();
                        return ApiResponse<AttendanceApprovalDto>.Error(
                            "该班已有打卡、请假或排班已失效，缺勤待审已自动取消",
                            "NO_SHOW_RESOLVED");
                    }
                }
                if (model.SourceType == "PunchAdjustment")
                {
                    adjustment = await _db.Queryable<AttendancePunchAdjustment>()
                        .FirstAsync(item => item.AdjustmentGuid == model.SourceGuid && !item.IsDeleted);
                    if (adjustment == null || adjustment.Status != "Pending")
                    {
                        await CancelPendingApprovalAsync(
                            model.ApprovalGuid,
                            "改工时申请已失效，待审记录已自动取消");
                        await _db.Ado.CommitTranAsync();
                        // 事务已提交：审批已被系统取消，审批人手里的待办通知失效（撤回不会抛异常）。
                        await RevokeApprovalSubmittedNotificationsAsync(new[] { model.ApprovalGuid });
                        return ApiResponse<AttendanceApprovalDto>.Error(
                            "改工时申请已失效，不能批准",
                            "ADJUSTMENT_NOT_FOUND");
                    }
                }
                if (model.SourceType == "Overtime")
                {
                    overtimeSchedule = await _db.Queryable<AttendanceSchedule>().FirstAsync(item =>
                        !item.IsDeleted
                        && item.Status == "Active"
                        && item.ScheduleGuid == model.SourceGuid);
                    if (overtimeSchedule == null)
                    {
                        await CancelPendingApprovalAsync(
                            model.ApprovalGuid,
                            "排班已失效，待审加班已自动取消");
                        await _db.Ado.CommitTranAsync();
                        return ApiResponse<AttendanceApprovalDto>.Error(
                            "加班排班已失效，不能批准",
                            "OVERTIME_APPROVAL_STALE");
                    }
                    if (!model.IsManagerCreated)
                    {
                        // 改版前系统按打卡生成的待审：加班已改为店长创建，不再批准 / 拒绝，点到就取消。
                        await CancelPendingApprovalAsync(model.ApprovalGuid, LegacyOvertimeCancelledRemark);
                        await _db.Ado.CommitTranAsync();
                        return ApiResponse<AttendanceApprovalDto>.Error(
                            "加班已改为店长创建，这条待审已取消；需要计加班请到工时统计创建",
                            "OVERTIME_APPROVAL_STALE");
                    }

                    if (reviewStatus == "Approved")
                    {
                        // 店长给自己申请的加班：审核人可以改少，不能改多；合计仍受每个班次 240 分钟限制。
                        var requested = model.CandidateOvertimeMinutes ?? 0;
                        var approved = approvedOvertimeMinutes ?? requested;
                        if (approved < 1 || approved > requested)
                        {
                            await _db.Ado.RollbackTranAsync();
                            return ApiResponse<AttendanceApprovalDto>.Error(
                                "批准的加班分钟只能在 1 到申请分钟之间",
                                "INVALID_OVERTIME_MINUTES");
                        }
                        if (approved < requested && string.IsNullOrWhiteSpace(reviewRemark))
                        {
                            await _db.Ado.RollbackTranAsync();
                            return ApiResponse<AttendanceApprovalDto>.Error(
                                "下调加班分钟数必须填写审核备注",
                                "REVIEW_REMARK_REQUIRED");
                        }
                        var currentSession = await BuildWorkSessionAsync(overtimeSchedule);
                        if (currentSession.ScheduleState != "Completed")
                        {
                            await _db.Ado.RollbackTranAsync();
                            return ApiResponse<AttendanceApprovalDto>.Error(
                                "班次还没有完整的上下班时间，请先录入计入工时",
                                "OVERTIME_SHIFT_INCOMPLETE");
                        }
                        var overtimeRows = await _db.Queryable<AttendanceApproval>()
                            .Where(item =>
                                !item.IsDeleted
                                && item.SourceType == "Overtime"
                                && item.SourceGuid == model.SourceGuid)
                            .ToListAsync();
                        if (approved + ResolvePaidOvertimeMinutes(overtimeRows, currentSession.CandidateOvertimeMinutes)
                            > ManagerOvertimeMaxMinutes)
                        {
                            await _db.Ado.RollbackTranAsync();
                            return ApiResponse<AttendanceApprovalDto>.Error(
                                "每个班次的加班合计最多 4 小时",
                                "OVERTIME_LIMIT_EXCEEDED");
                        }
                        model.ApprovedOvertimeMinutes = approved;
                    }
                    if (reviewStatus == "Rejected" && string.IsNullOrWhiteSpace(reviewRemark))
                    {
                        await _db.Ado.RollbackTranAsync();
                        return ApiResponse<AttendanceApprovalDto>.Error(
                            "拒绝加班必须填写审核备注",
                            "REVIEW_REMARK_REQUIRED");
                    }
                    // 备注列里已经存着申请原因，审核备注追加在后面，不能把原因盖掉。
                    reviewRemark = AppendOvertimeRemark(model.ReviewRemark, reviewRemark);
                }
                if (model.SourceType == WeeklyMakeupSourceType && reviewStatus == "Approved")
                {
                    // 锁内重新合计：这一周的打卡、加班刚被别人改过时，不能按旧数字批准。
                    var makeupError = await ValidateWeeklyMakeupApprovalAsync(model);
                    if (makeupError != null)
                    {
                        // 卡上的分钟可能已更新为最新合计，提交后让店长看到新数字再决定。
                        await _db.Ado.CommitTranAsync();
                        return makeupError;
                    }
                }
                if (model.SourceType == "MealBreak")
                {
                    // 用餐加工时：进员工日锁后重读声明，排班或下班打卡已失效就自动取消；拒绝必须填备注。
                    var (claim, claimError, approvalCancelled) = await ValidateMealClaimReviewAsync(
                        model,
                        reviewStatus,
                        reviewRemark);
                    if (claimError != null)
                    {
                        if (approvalCancelled)
                        {
                            // 申请已失效且事务已提交：审批被系统自动取消，其他审批人手里的待办一并撤回。
                            await RevokeApprovalSubmittedNotificationsAsync(new[] { model.ApprovalGuid });
                        }
                        return claimError;
                    }
                    mealClaim = claim;
                }
                if (model.SourceType == PublicHolidayPaySourceType)
                {
                    holidayPay = await _db.Queryable<AttendancePublicHolidayPay>()
                        .FirstAsync(item => item.PayGuid == model.SourceGuid);
                    if (holidayPay == null || holidayPay.Status != PublicHolidayPayStatusPending)
                    {
                        await CancelPendingApprovalAsync(model.ApprovalGuid, "带薪公假确认已失效，待审记录已自动取消");
                        await _db.Ado.CommitTranAsync();
                        return ApiResponse<AttendanceApprovalDto>.Error(
                            "带薪公假确认已失效，不能处理",
                            "PUBLIC_HOLIDAY_PAY_STALE");
                    }
                    if (reviewStatus == "Approved")
                    {
                        // 确认工时：店长填的优先，没填用建议工时；最多 2 位小数、0 < h ≤ 24。
                        confirmedHolidayHours = approvedPaidHours.HasValue
                            ? PayrollCalculator.Round2(approvedPaidHours.Value)
                            : holidayPay.SuggestedHours;
                        if (confirmedHolidayHours is not > 0 || confirmedHolidayHours > 24)
                        {
                            await _db.Ado.RollbackTranAsync();
                            return ApiResponse<AttendanceApprovalDto>.Error(
                                "带薪公假工时必须大于 0 且不超过 24 小时",
                                "INVALID_PAID_HOURS");
                        }
                    }
                }
                // 条件更新是审批的原子领取点；并发请求只有一个能把 Pending 改为终态。
                var claimed = await _db.Updateable<AttendanceApproval>()
                    .SetColumns(item => item.ReviewStatus == reviewStatus)
                    .SetColumns(item => item.ReviewRemark == reviewRemark)
                    .SetColumns(item => item.ReviewerUserGuid == reviewer)
                    .SetColumns(item => item.ReviewedAt == reviewedAt)
                    .SetColumns(item => item.ApprovedOvertimeMinutes == model.ApprovedOvertimeMinutes)
                    .SetColumns(item => item.IsSelfReview == isSelfReview)
                    .SetColumns(item => item.UpdatedAt == reviewedAt)
                    .SetColumns(item => item.UpdatedBy == updatedBy)
                    .Where(item =>
                        !item.IsDeleted
                        && item.ApprovalGuid == approvalGuid
                        && item.ReviewStatus == "Pending")
                    .ExecuteCommandAsync();
                if (claimed != 1)
                {
                    await _db.Ado.RollbackTranAsync();
                    return ApiResponse<AttendanceApprovalDto>.Error(
                        "审核记录已处理",
                        "APPROVAL_ALREADY_REVIEWED");
                }

                PunchAdjustmentApplicationContext? application = null;
                if (adjustment != null && reviewStatus == "Approved")
                {
                    application = await ValidateStoredPunchAdjustmentForApplicationAsync(adjustment);
                    if (!application.Success)
                    {
                        await _db.Ado.RollbackTranAsync();
                        return ApiResponse<AttendanceApprovalDto>.Error(
                            application.Message,
                            application.ErrorCode);
                    }
                }

                // 打卡异常的处理结果只记在审核卡上：原始打卡只读，审核不改它的状态。
                if (model.SourceType == "Leave")
                {
                    await _db.Updateable<AttendanceLeaveRequest>()
                        .SetColumns(item => item.Status == reviewStatus)
                        .SetColumns(item => item.ReviewedBy == reviewer)
                        .SetColumns(item => item.ReviewedAt == reviewedAt)
                        .SetColumns(item => item.ReviewRemark == reviewRemark)
                        .Where(item => item.LeaveGuid == model.SourceGuid)
                        .ExecuteCommandAsync();
                    // 带薪年假（休息）批准后，区间内每天自动标「不能上班」，排班时被拦。
                    var approvedLeave = reviewStatus == "Approved"
                        ? await _db.Queryable<AttendanceLeaveRequest>()
                            .FirstAsync(item => item.LeaveGuid == model.SourceGuid && !item.IsDeleted)
                        : null;
                    if (approvedLeave?.LeaveType == PaidAnnualLeaveType)
                    {
                        await ApplyAnnualLeaveUnavailabilityAsync(approvedLeave, reviewedAt, updatedBy);
                    }
                    if (approvedLeave != null)
                    {
                        await CancelNoShowApprovalsCoveredByLeaveAsync(approvedLeave);
                    }
                }
                else if (holidayPay != null)
                {
                    var holidayStatus = reviewStatus == "Approved"
                        ? PublicHolidayPayStatusConfirmed
                        : PublicHolidayPayStatusNotApplicable;
                    await _db.Updateable<AttendancePublicHolidayPay>()
                        .SetColumns(item => item.Status == holidayStatus)
                        .SetColumns(item => item.Hours == confirmedHolidayHours)
                        .SetColumns(item => item.ReviewedBy == reviewer)
                        .SetColumns(item => item.ReviewedAt == reviewedAt)
                        .Where(item => item.PayGuid == holidayPay.PayGuid && item.Status == PublicHolidayPayStatusPending)
                        .ExecuteCommandAsync();
                }
                else if (mealClaim != null)
                {
                    await ApplyMealClaimReviewAsync(mealClaim, reviewStatus, reviewedAt);
                }
                else if (adjustment != null)
                {
                    adjustment.Status = reviewStatus == "Approved" ? "Applied" : "Rejected";
                    adjustment.ReviewedByUserGuid = reviewer;
                    adjustment.ReviewedAt = reviewedAt;
                    if (reviewStatus == "Approved")
                    {
                        await ApplyWorkTimeAdjustmentAsync(
                            adjustment,
                            application!.Schedule!.WorkDate,
                            ManualAdjustmentPunchSource);
                    }
                    else
                    {
                        await _db.Updateable(adjustment).ExecuteCommandAsync();
                    }
                    if (reviewStatus == "Approved" && adjustment.ScheduleGuid != null)
                    {
                        await ReconcileOvertimeForScheduleAsync(adjustment.ScheduleGuid);
                    }
                }
                if (overtimeSchedule != null && reviewStatus == "Approved")
                {
                    // 刚批准的加班会占用早到、晚走的时间，已批准的补工时可能因此不够。
                    await ReconcileWeeklyMakeupAsync(
                        overtimeSchedule.UserGuid, overtimeSchedule.StoreCode, GetWeekStart(overtimeSchedule.WorkDate));
                }
                await _db.Ado.CommitTranAsync();
                model.ReviewStatus = reviewStatus;
                model.ReviewRemark = reviewRemark;
                model.ReviewerUserGuid = reviewer;
                model.ReviewedAt = reviewedAt;
                model.IsSelfReview = isSelfReview;
                model.UpdatedAt = reviewedAt;
                model.UpdatedBy = updatedBy;
            }
            catch (Exception exception) when (
                AttendancePunchPersistenceException.IsUniqueConstraintViolation(exception))
            {
                await _db.Ado.RollbackTranAsync();
                return ApiResponse<AttendanceApprovalDto>.Error(
                    "改工时申请已被其他人处理",
                    "ADJUSTMENT_CONFLICT");
            }
            catch
            {
                await _db.Ado.RollbackTranAsync();
                throw;
            }

            if (adjustment?.Status == "Applied")
            {
                _chatPunchChangeNotifier?.NotifyPunchChanged(adjustment.UserGuid);
            }

            // 走到这里审批已通过 / 驳回且事务已提交（所有失败分支都已 return / throw）：
            // 通知申请人结果并撤回审批人手里的待办。系统派生类（打卡 / 加班 / 漏下班）不推；推送失败只记日志。
            await NotifyApprovalDecidedAsync(model);
            return ApiResponse<AttendanceApprovalDto>.OK(ToDto(model), "审核已处理");
        }

        private async Task CreatePendingApprovalAsync(
            string sourceType,
            string sourceGuid,
            string storeCode,
            string applicantUserGuid,
            int? candidateOvertimeMinutes = null
        )
        {
            // 分店设了审核起算日：之前的工作日不再生成系统待审（打卡异常 / 漏下班 / 缺勤）。
            if (await IsDerivedSourceBeforeReviewStartAsync(sourceType, sourceGuid, storeCode))
            {
                return;
            }

            var exists = await BuildPendingApprovalExistenceQuery(
                _db,
                sourceType,
                sourceGuid).AnyAsync();
            if (exists)
            {
                return;
            }

            await InsertPendingApprovalWithConflictGuardAsync(
                sourceType,
                sourceGuid,
                storeCode,
                applicantUserGuid,
                candidateOvertimeMinutes);
        }

        internal static ISugarQueryable<AttendanceApproval> BuildPendingApprovalExistenceQuery(
            ISqlSugarClient db,
            string sourceType,
            string sourceGuid)
        {
            var query = db.Queryable<AttendanceApproval>().Where(item =>
                !item.IsDeleted
                && item.SourceType == sourceType
                && item.SourceGuid == sourceGuid);

            if (sourceType == "Overtime")
            {
                // 加班可以有多条已结案记录，这里只防重复的待审。
                query = query.Where(item => item.ReviewStatus == "Pending");
            }
            else if (sourceType is "MissingClockOut" or "Punch" or NoShowSourceType)
            {
                // 漏下班 / 打卡异常 / 缺勤：已批准或已拒绝就是结案，不再重开；
                // 系统自动取消（状态消失、排班失效后恢复等）不算结案，状态再次出现时要能重新生成。
                query = query.Where(item => item.ReviewStatus != "Cancelled");
            }

            return query;
        }

        private async Task InsertPendingApprovalWithConflictGuardAsync(
            string sourceType,
            string sourceGuid,
            string storeCode,
            string applicantUserGuid,
            int? candidateOvertimeMinutes)
        {
            try
            {
                await _db.Insertable(new AttendanceApproval
                {
                    ApprovalGuid = Guid.NewGuid().ToString(),
                    SourceType = sourceType,
                    SourceGuid = sourceGuid,
                    StoreCode = storeCode,
                    ApplicantUserGuid = applicantUserGuid,
                    ReviewStatus = "Pending",
                    CandidateOvertimeMinutes = candidateOvertimeMinutes,
                    CreatedAt = _timeProvider.GetUtcNow().UtcDateTime,
                    CreatedBy = _currentUserService.GetCurrentUsername(),
                }).ExecuteCommandAsync();
            }
            catch (Exception exception) when (
                AttendancePunchPersistenceException.IsUniqueConstraintViolation(exception))
            {
                var existing = await _db.Queryable<AttendanceApproval>().AnyAsync(item =>
                    !item.IsDeleted
                    && item.SourceType == sourceType
                    && item.SourceGuid == sourceGuid
                    && item.ReviewStatus == "Pending");
                if (!existing)
                {
                    throw;
                }
            }
        }

        private async Task CancelPendingApprovalsAsync(
            string sourceType,
            string sourceGuid,
            string reason)
        {
            var now = _timeProvider.GetUtcNow().UtcDateTime;
            await _db.Updateable<AttendanceApproval>()
                .SetColumns(item => item.ReviewStatus == "Cancelled")
                .SetColumns(item => item.ReviewRemark == reason)
                .SetColumns(item => item.ReviewerUserGuid == "system")
                .SetColumns(item => item.ReviewedAt == now)
                .SetColumns(item => item.UpdatedAt == now)
                .SetColumns(item => item.UpdatedBy == "system")
                .Where(item =>
                    !item.IsDeleted
                    && item.SourceType == sourceType
                    && item.SourceGuid == sourceGuid
                    && item.ReviewStatus == "Pending")
                .ExecuteCommandAsync();
        }

        private async Task CancelPendingApprovalAsync(string approvalGuid, string reason)
        {
            var now = _timeProvider.GetUtcNow().UtcDateTime;
            await _db.Updateable<AttendanceApproval>()
                .SetColumns(item => item.ReviewStatus == "Cancelled")
                .SetColumns(item => item.ReviewRemark == reason)
                .SetColumns(item => item.ReviewerUserGuid == "system")
                .SetColumns(item => item.ReviewedAt == now)
                .SetColumns(item => item.UpdatedAt == now)
                .SetColumns(item => item.UpdatedBy == "system")
                .Where(item =>
                    !item.IsDeleted
                    && item.ApprovalGuid == approvalGuid
                    && item.ReviewStatus == "Pending")
                .ExecuteCommandAsync();
        }

        /// <summary>
        /// 排班失效时取消它名下所有待审的派生记录。返回被取消的用餐申报 ClaimGuid 与补卡 AdjustmentGuid：
        /// 这两类是员工发起、会推送给审批人的审批，调用方在事务提交后据此撤回待办通知。
        /// invalidateManagerOvertime：排班真的被删除时传 true，店长已创建生效的加班也一并失效；
        /// 只是改回草稿（重新发布后还要用）时不动，草稿本来就不计薪。
        /// </summary>
        private async Task<CancelledScheduleSources> CancelScheduleDerivedApprovalsAsync(
            string scheduleGuid,
            string reason,
            bool invalidateManagerOvertime = false)
        {
            var punchGuids = await _db.Queryable<AttendancePunch>()
                .Where(item => item.ScheduleGuid == scheduleGuid)
                .Select(item => item.PunchGuid)
                .ToListAsync();
            foreach (var punchGuid in punchGuids)
            {
                await CancelPendingApprovalsAsync("Punch", punchGuid, reason);
            }
            if (invalidateManagerOvertime)
            {
                await CancelManagerOvertimesForScheduleAsync(scheduleGuid, "班次已删除，加班一并失效");
            }
            await CancelPendingApprovalsAsync("Overtime", scheduleGuid, reason);
            await CancelPendingApprovalsAsync("MissingClockOut", scheduleGuid, reason);
            await CancelPendingApprovalsAsync(NoShowSourceType, scheduleGuid, reason);
            if (invalidateManagerOvertime)
            {
                // 整个班被删除：这一周的缺和多都会变，已批准的补工时要重新合计。
                var removed = await _db.Queryable<AttendanceSchedule>().FirstAsync(item => item.ScheduleGuid == scheduleGuid);
                if (removed != null)
                {
                    await ReconcileWeeklyMakeupAsync(removed.UserGuid, removed.StoreCode, GetWeekStart(removed.WorkDate));
                }
            }
            var adjustmentGuids = await CancelPendingAdjustmentsForScheduleAsync(scheduleGuid, reason);
            var mealClaimGuids = await CancelMealClaimsForScheduleAsync(scheduleGuid, reason);
            return new CancelledScheduleSources(mealClaimGuids, adjustmentGuids);
        }

        /// <summary>
        /// 排班删除 / 作废后，挂在它下面的待审补卡已无法批准（批准时排班校验必失败），
        /// 与审批一起改为 Cancelled，避免店长在审核列表里看到注定失败的申请。
        /// </summary>
        private async Task<List<string>> CancelPendingAdjustmentsForScheduleAsync(
            string scheduleGuid,
            string reason)
        {
            var adjustmentGuids = await _db.Queryable<AttendancePunchAdjustment>()
                .Where(item =>
                    !item.IsDeleted
                    && item.ScheduleGuid == scheduleGuid
                    && item.Status == "Pending")
                .Select(item => item.AdjustmentGuid)
                .ToListAsync();
            if (adjustmentGuids.Count == 0)
            {
                return adjustmentGuids;
            }

            var now = _timeProvider.GetUtcNow().UtcDateTime;
            await _db.Updateable<AttendancePunchAdjustment>()
                .SetColumns(item => item.Status == "Cancelled")
                .SetColumns(item => item.UpdatedAt == now)
                .SetColumns(item => item.UpdatedBy == "system")
                .Where(item =>
                    !item.IsDeleted
                    && item.Status == "Pending"
                    && adjustmentGuids.Contains(item.AdjustmentGuid))
                .ExecuteCommandAsync();
            foreach (var adjustmentGuid in adjustmentGuids)
            {
                await CancelPendingApprovalsAsync("PunchAdjustment", adjustmentGuid, reason);
            }
            return adjustmentGuids;
        }

        /// <summary>事务提交后撤回排班失效带走的用餐申报与补卡待办（绝不抛异常）。</summary>
        private async Task RevokeCancelledScheduleSourceNotificationsAsync(CancelledScheduleSources sources)
        {
            await RevokeApprovalSubmittedNotificationsForSourcesAsync(
                AttendanceApprovalNotificationPolicy.SourceTypeMealBreak,
                sources.MealClaimGuids);
            await RevokeApprovalSubmittedNotificationsForSourcesAsync(
                AttendanceApprovalNotificationPolicy.SourceTypePunchAdjustment,
                sources.AdjustmentGuids);
        }

        /// <summary>
        /// 加班对账：早到 / 晚走只按排班计工时，系统不再据此生成加班待审，改卡也不自动批准加班。
        /// 这里只处理失效：整班打卡都撤销了，店长创建的加班（含待审）跟着失效。时长不随改卡自动增减。
        /// </summary>
        private async Task ReconcileOvertimeApprovalAsync(
            AttendanceSchedule schedule,
            AttendanceWorkSessionDto session)
        {
            if (session.Segments.Count == 0)
            {
                await CancelManagerOvertimesForScheduleAsync(schedule.ScheduleGuid, "整班打卡已撤销，加班一并失效");
            }
        }

        private async Task ReconcileDerivedApprovalsForScheduleAsync(string scheduleGuid)
        {
            var schedule = await _db.Queryable<AttendanceSchedule>().FirstAsync(item =>
                !item.IsDeleted && item.ScheduleGuid == scheduleGuid);
            if (schedule == null)
            {
                return;
            }
            var session = await BuildWorkSessionAsync(schedule);
            await ReconcileOvertimeApprovalAsync(schedule, session);
            var settings = await GetOrCreateSettingsModelAsync();
            var timeZone = await ResolveStoreTimeZoneAsync(schedule.StoreCode, null);
            var nowLocal = ConvertUtcToStoreLocal(_timeProvider.GetUtcNow().UtcDateTime, timeZone);
            await ReconcileFinalPunchApprovalsAsync(schedule, session, settings);
            await ReconcileMissingClockOutApprovalAsync(schedule, session, nowLocal);
            if (schedule.Status == "Active")
            {
                // 补卡 / 手动补录打卡后这里会看到打卡，缺勤待审随之自动取消。
                var workTimePunches = await LoadWorkTimePunchesAsync(_db, new[] { scheduleGuid });
                await ReconcileNoShowApprovalAsync(schedule, workTimePunches.Count > 0, settings, nowLocal);
                await CloseOutWorkDayAsync(schedule, session, nowLocal);
                await WriteLatenessRecordsAsync(
                    new[] { schedule }, workTimePunches, await LoadTimingRuleBookAsync(settings));
                // 改了计入工时，这一周缺多少、能用多少都会变。
                await ReconcileWeeklyMakeupAsync(schedule.UserGuid, schedule.StoreCode, GetWeekStart(schedule.WorkDate));
            }
            else
            {
                await CancelPendingApprovalsAsync(NoShowSourceType, scheduleGuid, "排班已失效，缺勤待审已自动取消");
            }
        }

        private Task ReconcileOvertimeForScheduleAsync(string scheduleGuid)
        {
            // 保留旧调用名，确保任何补卡恢复路径同步协调所有派生审批而非只处理加班。
            return ReconcileDerivedApprovalsForScheduleAsync(scheduleGuid);
        }

        private async Task<AttendanceWorkSessionDto> BuildWorkSessionAsync(
            AttendanceSchedule schedule)
        {
            var punches = await LoadWorkTimePunchesAsync(_db, new[] { schedule.ScheduleGuid });
            var settings = await GetOrCreateSettingsModelAsync();
            var timingBook = await LoadTimingRuleBookAsync(settings);
            var segmentLimit = await ResolveSegmentLimitAsync(schedule.UserGuid, schedule.StoreCode);
            var timeZone = await ResolveStoreTimeZoneAsync(schedule.StoreCode, null);
            return AttendanceWorkSessionCalculator.Calculate(
                schedule,
                punches,
                segmentLimit,
                ConvertUtcToStoreLocal(_timeProvider.GetUtcNow().UtcDateTime, timeZone),
                timingBook.Resolve(schedule.StoreCode, schedule.WorkDate),
                settings.OvertimeThresholdMinutes);
        }

        private async Task ReconcileFinalPunchApprovalsAsync(
            AttendanceSchedule schedule,
            AttendanceWorkSessionDto session,
            AttendanceSettings settings)
        {
            var expected = GetExpectedPunchApprovalCandidates(session, settings);
            var expectedGuids = expected
                .Select(item => item.PunchGuid)
                .ToHashSet(StringComparer.OrdinalIgnoreCase);
            var schedulePunchGuids = await _db.Queryable<AttendancePunch>()
                .Where(item => item.ScheduleGuid == schedule.ScheduleGuid)
                .Select(item => item.PunchGuid)
                .ToListAsync();
            if (schedulePunchGuids.Count > 0)
            {
                var pending = await _db.Queryable<AttendanceApproval>()
                    .Where(item =>
                        !item.IsDeleted
                        && item.SourceType == "Punch"
                        && item.ReviewStatus == "Pending"
                        && schedulePunchGuids.Contains(item.SourceGuid))
                    .ToListAsync();
                foreach (var stale in pending.Where(item => !expectedGuids.Contains(item.SourceGuid)))
                {
                    await CancelPendingApprovalAsync(
                        stale.ApprovalGuid,
                        "打卡异常状态已变化，原待审记录已自动取消");
                }
            }

            foreach (var punch in expected)
            {
                await CreatePendingApprovalAsync(
                    "Punch",
                    punch.PunchGuid,
                    punch.StoreCode,
                    punch.UserGuid);
            }
        }

        private static List<AttendancePunchDto> GetExpectedPunchApprovalCandidates(
            AttendanceWorkSessionDto session,
            AttendanceSettings settings)
        {
            var firstClockIn = session.Segments.FirstOrDefault()?.ClockIn;
            var finalClockOut = session.Segments.LastOrDefault(item => item.Status == "Final")?.ClockOut;
            return new[] { firstClockIn, finalClockOut }
                // 店长录入的时间已经是处理结果，不再为它生成打卡异常。
                .Where(item => item != null && !item.IsWorkTimeOnly && RequiresApproval(item.Status, settings))
                .Select(item => item!)
                .GroupBy(item => item.PunchGuid, StringComparer.OrdinalIgnoreCase)
                .Select(group => group.First())
                .ToList();
        }

        private async Task ReconcileMissingClockOutApprovalAsync(
            AttendanceSchedule schedule,
            AttendanceWorkSessionDto session,
            DateTime nowLocal)
        {
            if (!session.HasMissingClockOut)
            {
                await CancelPendingApprovalsAsync(
                    "MissingClockOut",
                    schedule.ScheduleGuid,
                    "漏下班状态已消除，待处理记录已自动取消");
                return;
            }
            // 当天没过完员工还可能回来打下班卡，次日 00:00 之后才生成；已提交的工资期不再塞新待审。
            if (!IsWorkDayOver(schedule, nowLocal)
                || await IsPayPeriodLockedAsync(schedule.StoreCode, schedule.WorkDate))
            {
                return;
            }
            await CreatePendingApprovalAsync(
                "MissingClockOut",
                schedule.ScheduleGuid,
                schedule.StoreCode,
                schedule.UserGuid);
        }

        private async Task<PunchAdjustmentContext> BuildPunchAdjustmentContextAsync(
            CreateAttendancePunchAdjustmentDto request,
            string? managedTargetUserGuid = null)
        {
            var isManaged = !string.IsNullOrWhiteSpace(managedTargetUserGuid);
            var userGuid = isManaged ? managedTargetUserGuid!.Trim() : ResolveCurrentUserGuid();
            if (string.IsNullOrWhiteSpace(userGuid))
            {
                return PunchAdjustmentContext.Error("无法识别当前员工", "USER_NOT_FOUND");
            }
            if (string.IsNullOrWhiteSpace(request.StoreCode))
            {
                return PunchAdjustmentContext.Error("分店代码不能为空", "STORE_REQUIRED");
            }
            if (string.IsNullOrWhiteSpace(request.Reason))
            {
                return PunchAdjustmentContext.Error("原因不能为空", "REASON_REQUIRED");
            }

            var storeCode = request.StoreCode.Trim();
            // 代员工补卡校验操作者的管理分店范围；员工归属由下方「该员工在该店有排班」保证。
            var access = isManaged
                ? await ResolveManagedStoreAccessAsync(storeCode)
                : await ResolveRelatedStoreAccessAsync(userGuid, storeCode);
            if (!access.Success)
            {
                return PunchAdjustmentContext.Error(access.Message, access.ErrorCode);
            }
            if (isManaged && !await IsCurrentUserManagerForStoreAsync(storeCode))
            {
                return PunchAdjustmentContext.Error("只能修改自己管理分店的打卡", "FORBIDDEN_STORE");
            }

            var punchType = NormalizePunchType(request.PunchType);
            var storeTimeZone = await ResolveStoreTimeZoneAsync(storeCode, null);
            DateTime requestedPunchTimeLocal;
            DateTime requestedPunchTimeUtc;
            if (request.RequestedPunchTimeUtc.HasValue)
            {
                // 服务器与数据库以 UTC 为权威；客户端 local 只用于兼容未升级的旧请求。
                requestedPunchTimeUtc = request.RequestedPunchTimeUtc.Value.UtcDateTime;
                requestedPunchTimeLocal = DateTime.SpecifyKind(
                    ConvertUtcToStoreLocal(requestedPunchTimeUtc, storeTimeZone),
                    DateTimeKind.Unspecified);
            }
            else
            {
                requestedPunchTimeLocal = DateTime.SpecifyKind(
                    request.RequestedPunchTimeLocal,
                    DateTimeKind.Unspecified);
                TimeZoneInfo timezone;
                try
                {
                    timezone = TimeZoneInfo.FindSystemTimeZoneById(storeTimeZone);
                }
                catch (TimeZoneNotFoundException)
                {
                    timezone = TimeZoneInfo.FindSystemTimeZoneById(DefaultStoreTimeZone);
                }
                catch (InvalidTimeZoneException)
                {
                    timezone = TimeZoneInfo.FindSystemTimeZoneById(DefaultStoreTimeZone);
                }

                if (timezone.IsInvalidTime(requestedPunchTimeLocal)
                    || timezone.IsAmbiguousTime(requestedPunchTimeLocal))
                {
                    return PunchAdjustmentContext.Error(
                        "该门店本地时间无效或存在歧义，请升级客户端并传入 UTC 时间",
                        "PUNCH_TIME_INVALID");
                }
                requestedPunchTimeUtc = ConvertStoreLocalToUtc(
                    requestedPunchTimeLocal,
                    storeTimeZone);
            }

            var scheduleQuery = _db.Queryable<AttendanceSchedule>()
                .Where(item =>
                    !item.IsDeleted
                    && item.Status == "Active"
                    && item.StoreCode == storeCode
                    && item.UserGuid == userGuid
                    && item.WorkDate >= requestedPunchTimeLocal.Date
                    && item.WorkDate < requestedPunchTimeLocal.Date.AddDays(1));
            var schedule = string.IsNullOrWhiteSpace(request.ScheduleGuid)
                ? await scheduleQuery.OrderBy(item => item.StartTime).FirstAsync()
                : await scheduleQuery.FirstAsync(item => item.ScheduleGuid == request.ScheduleGuid.Trim());
            if (schedule == null)
            {
                return PunchAdjustmentContext.Error("这一天没有有效排班", "SCHEDULE_NOT_FOUND");
            }

            var nowUtc = _timeProvider.GetUtcNow().UtcDateTime;
            var nowLocal = ConvertUtcToStoreLocal(nowUtc, storeTimeZone);
            // 直接生效只认「补卡与修改管理分店打卡」权限：代员工修改本身已由接口策略校验，
            // 店长本人补卡则需同时持有该权限并管理该分店，否则与普通员工一样进入审核。
            var wouldAutoApprove = isManaged
                || (await IsCurrentUserManagerForStoreAsync(storeCode)
                    && await CurrentUserHasPermissionAsync(Permissions.Attendance.Punch.AdjustManagedStore));
            if (!IsAdmin())
            {
                if (isManaged)
                {
                    if (!IsWithinManagedAdjustmentWindow(schedule.WorkDate, nowLocal.Date))
                    {
                        return PunchAdjustmentContext.Error(
                            "只能修改本周的打卡；周一、周二仍可修改上周",
                            "ADJUSTMENT_WINDOW_EXPIRED");
                    }
                }
                else
                {
                    var ageDays = (nowLocal.Date - requestedPunchTimeLocal.Date).Days;
                    if (ageDays < 0 || ageDays > 2)
                    {
                        return PunchAdjustmentContext.Error(
                            "员工只能申请修改两天内的计入工时",
                            "ADJUSTMENT_WINDOW_EXPIRED");
                    }
                }
            }
            // 补卡只能补已经发生的打卡：本人、店长代补、Admin 所有路径一律禁止未来时间。
            if (requestedPunchTimeUtc > nowUtc)
            {
                return PunchAdjustmentContext.Error("计入工时的时间不能晚于现在", "PUNCH_TIME_IN_FUTURE");
            }

            // 计入工时口径：原始打卡 + 店长已改过的时间；同一处可以再改，新的一条顶替旧的。
            var punches = await LoadWorkTimePunchesAsync(_db, new[] { schedule.ScheduleGuid });
            AttendancePunch? originalPunch = null;
            if (!string.IsNullOrWhiteSpace(request.OriginalPunchGuid))
            {
                var target = await ResolveWorkTimeTargetAsync(request.OriginalPunchGuid.Trim());
                var currentGuid = target.Previous?.AdjustmentGuid ?? target.RootPunchGuid;
                originalPunch = punches.FirstOrDefault(item =>
                    item.PunchGuid.Equals(currentGuid, StringComparison.OrdinalIgnoreCase)
                    && item.UserGuid.Equals(userGuid, StringComparison.OrdinalIgnoreCase)
                    && item.StoreCode.Equals(storeCode, StringComparison.OrdinalIgnoreCase));
                if (originalPunch == null)
                {
                    return PunchAdjustmentContext.Error("原打卡记录不存在", "PUNCH_NOT_FOUND");
                }

                // 待审的补卡可能是改过之前提的（记着原卡），也可能是改过之后提的（记着虚拟卡），两种都算。
                var rootGuid = target.RootPunchGuid;
                var existingAdjustment = await _db.Queryable<AttendancePunchAdjustment>().AnyAsync(item =>
                    !item.IsDeleted
                    && item.OriginalPunchGuid != null
                    && (item.OriginalPunchGuid == originalPunch.PunchGuid || item.OriginalPunchGuid == rootGuid)
                    && (item.Status == "Pending" || (item.Status == "Applied" && !item.IsWorkTimeOnly)));
                if (existingAdjustment)
                {
                    return PunchAdjustmentContext.Error(
                        "原打卡记录已有待处理或已生效的调整",
                        "ADJUSTMENT_ALREADY_EXISTS");
                }

                if (punches.Any(item => originalPunch.PunchGuid.Equals(item.SupersedesPunchGuid, StringComparison.OrdinalIgnoreCase)))
                {
                    return PunchAdjustmentContext.Error("原打卡记录已被调整", "PUNCH_ALREADY_ADJUSTED");
                }
            }

            var segmentLimit = await ResolveSegmentLimitAsync(userGuid, storeCode);
            var proposedPunch = new AttendancePunch
            {
                PunchGuid = Guid.NewGuid().ToString(),
                ScheduleGuid = schedule.ScheduleGuid,
                StoreCode = storeCode,
                UserGuid = userGuid,
                WorkDate = schedule.WorkDate,
                StoreTimeZone = storeTimeZone,
                PunchType = punchType,
                PunchTimeLocal = requestedPunchTimeLocal,
                PunchTimeUtc = requestedPunchTimeUtc,
                Status = "Normal",
                Source = ManualAdjustmentPunchSource,
                SupersedesPunchGuid = originalPunch?.PunchGuid,
            };
            var proposedPunches = punches.Append(proposedPunch).ToList();
            var sequenceValidation = ValidateEffectivePunchSequence(proposedPunches, segmentLimit);
            if (!sequenceValidation.Success)
            {
                return PunchAdjustmentContext.Error(sequenceValidation.Message, sequenceValidation.ErrorCode);
            }

            var adjacentBusinessDayPunches = await GetAdjacentBusinessDayPunchesAsync(
                userGuid,
                schedule.WorkDate);
            var sameStoreBusinessDayPunches = adjacentBusinessDayPunches
                .Where(item =>
                    item.WorkDate >= schedule.WorkDate.Date
                    && item.WorkDate < schedule.WorkDate.Date.AddDays(1)
                    && item.StoreCode.Equals(storeCode, StringComparison.OrdinalIgnoreCase))
                .ToList();
            sameStoreBusinessDayPunches.Add(proposedPunch);
            var dailyLimitValidation = ValidateDailyStoreSegmentLimit(
                sameStoreBusinessDayPunches,
                segmentLimit);
            if (!dailyLimitValidation.Success)
            {
                return PunchAdjustmentContext.Error(
                    dailyLimitValidation.Message,
                    dailyLimitValidation.ErrorCode);
            }
            adjacentBusinessDayPunches.Add(proposedPunch);
            if (HasCrossScheduleOverlap(adjacentBusinessDayPunches))
            {
                return PunchAdjustmentContext.Error(
                    "改后的时间与其他排班或分店的班段重叠",
                    "PUNCH_TIME_OVERLAP");
            }

            var settings = await GetOrCreateSettingsModelAsync();
            var timingBook = await LoadTimingRuleBookAsync(settings);
            var rules = timingBook.Resolve(schedule.StoreCode, schedule.WorkDate);
            var existingSession = AttendanceWorkSessionCalculator.Calculate(
                schedule,
                punches,
                segmentLimit,
                nowLocal,
                rules,
                settings.OvertimeThresholdMinutes);
            var proposedSession = AttendanceWorkSessionCalculator.Calculate(
                schedule,
                proposedPunches,
                segmentLimit,
                nowLocal,
                rules,
                settings.OvertimeThresholdMinutes);
            return PunchAdjustmentContext.OK(
                schedule,
                proposedPunch,
                originalPunch?.PunchGuid,
                new AttendancePunchAdjustmentPreviewDto
                {
                    IsValid = true,
                    ExistingSession = existingSession,
                    ProposedSession = proposedSession,
                    WorkedMinutesDelta = proposedSession.WorkedMinutes - existingSession.WorkedMinutes,
                    CandidateOvertimeMinutesDelta = proposedSession.CandidateOvertimeMinutes
                        - existingSession.CandidateOvertimeMinutes,
                    OutsideScheduleMinutesDelta = OutsideScheduleMinutes(schedule, proposedSession)
                        - OutsideScheduleMinutes(schedule, existingSession),
                    WouldAutoApprove = wouldAutoApprove,
                    PreviewRevision = ComputePunchAdjustmentPreviewRevision(
                        schedule,
                        proposedPunch,
                        punches,
                        adjacentBusinessDayPunches,
                        segmentLimit,
                        settings,
                        rules,
                        wouldAutoApprove),
                });
        }

        private async Task<PunchAdjustmentApplicationContext> ValidateStoredPunchAdjustmentForApplicationAsync(
            AttendancePunchAdjustment adjustment)
        {
            var schedule = await _db.Queryable<AttendanceSchedule>().FirstAsync(item =>
                !item.IsDeleted
                && item.Status == "Active"
                && item.ScheduleGuid == adjustment.ScheduleGuid
                && item.StoreCode == adjustment.StoreCode
                && item.UserGuid == adjustment.UserGuid);
            if (schedule == null)
            {
                return PunchAdjustmentApplicationContext.Error(
                    "对应的排班已失效",
                    "SCHEDULE_NOT_FOUND");
            }

            var schedulePunches = await LoadWorkTimePunchesAsync(_db, new[] { schedule.ScheduleGuid });
            // 旧版系统零点才补自动下班卡：员工在那之前提交的「新加一张下班卡」不指向任何原卡，
            // 到审核时这个班最后一张已经是自动卡，直接追加会变成一上两下、批不了。
            // 这里把申请落到自动卡这个时间点上，批准后由它顶替自动卡并结掉漏下班，
            // 与店长「填实际下班时间」同一口径，也和审核页的预览一致。只认还没被顶替的系统自动卡，员工自己打的下班卡不动。
            if (string.IsNullOrWhiteSpace(adjustment.OriginalPunchGuid)
                && adjustment.PunchType.Equals("ClockOut", StringComparison.OrdinalIgnoreCase)
                && EffectivePunches(schedulePunches).LastOrDefault()
                    is { PunchType: "ClockOut", IsSystemAutoClockOut: true } legacyAutoClockOut)
            {
                adjustment.OriginalPunchGuid = legacyAutoClockOut.PunchGuid;
            }
            string? currentPunchGuid = null;
            if (!string.IsNullOrWhiteSpace(adjustment.OriginalPunchGuid))
            {
                // 提交之后店长可能又改过同一处：按现在生效的那张重新定位，批准后由这条顶替它。
                var target = await ResolveWorkTimeTargetAsync(adjustment.OriginalPunchGuid);
                currentPunchGuid = target.Previous?.AdjustmentGuid ?? target.RootPunchGuid;
                if (!schedulePunches.Any(item => item.PunchGuid.Equals(currentPunchGuid, StringComparison.OrdinalIgnoreCase)))
                {
                    return PunchAdjustmentApplicationContext.Error(
                        "原打卡记录不存在",
                        "PUNCH_NOT_FOUND");
                }
                if (schedulePunches.Any(item => currentPunchGuid!.Equals(item.SupersedesPunchGuid, StringComparison.OrdinalIgnoreCase)))
                {
                    return PunchAdjustmentApplicationContext.Error(
                        "原打卡记录已被调整",
                        "PUNCH_ALREADY_ADJUSTED");
                }
                var competingAdjustment = await _db.Queryable<AttendancePunchAdjustment>().AnyAsync(item =>
                    !item.IsDeleted
                    && item.AdjustmentGuid != adjustment.AdjustmentGuid
                    && item.OriginalPunchGuid == adjustment.OriginalPunchGuid
                    && (item.Status == "Pending" || (item.Status == "Applied" && !item.IsWorkTimeOnly)));
                if (competingAdjustment)
                {
                    return PunchAdjustmentApplicationContext.Error(
                        "原打卡记录已有其他待处理或已生效的调整",
                        "ADJUSTMENT_ALREADY_EXISTS");
                }
            }

            var storeTimeZone = await ResolveStoreTimeZoneAsync(adjustment.StoreCode, null);
            var proposedPunch = new AttendancePunch
            {
                PunchGuid = Guid.NewGuid().ToString(),
                ScheduleGuid = schedule.ScheduleGuid,
                StoreCode = adjustment.StoreCode,
                UserGuid = adjustment.UserGuid,
                WorkDate = schedule.WorkDate,
                StoreTimeZone = storeTimeZone,
                PunchType = adjustment.PunchType,
                PunchTimeLocal = adjustment.RequestedPunchTimeLocal,
                PunchTimeUtc = adjustment.RequestedPunchTimeUtc,
                Status = "Normal",
                Source = ManualAdjustmentPunchSource,
                SupersedesPunchGuid = currentPunchGuid,
                AdjustmentGuid = adjustment.AdjustmentGuid,
            };
            var segmentLimit = await ResolveSegmentLimitAsync(adjustment.UserGuid, adjustment.StoreCode);
            var sequenceValidation = ValidateEffectivePunchSequence(
                schedulePunches.Append(proposedPunch).ToList(),
                segmentLimit);
            if (!sequenceValidation.Success)
            {
                return PunchAdjustmentApplicationContext.Error(
                    sequenceValidation.Message,
                    sequenceValidation.ErrorCode);
            }

            var adjacentBusinessDayPunches = await GetAdjacentBusinessDayPunchesAsync(
                adjustment.UserGuid,
                schedule.WorkDate);
            var sameStoreBusinessDayPunches = adjacentBusinessDayPunches
                .Where(item =>
                    item.WorkDate >= schedule.WorkDate.Date
                    && item.WorkDate < schedule.WorkDate.Date.AddDays(1)
                    && item.StoreCode.Equals(adjustment.StoreCode, StringComparison.OrdinalIgnoreCase))
                .ToList();
            sameStoreBusinessDayPunches.Add(proposedPunch);
            var dailyLimitValidation = ValidateDailyStoreSegmentLimit(
                sameStoreBusinessDayPunches,
                segmentLimit);
            if (!dailyLimitValidation.Success)
            {
                return PunchAdjustmentApplicationContext.Error(
                    dailyLimitValidation.Message,
                    dailyLimitValidation.ErrorCode);
            }
            adjacentBusinessDayPunches.Add(proposedPunch);
            if (HasCrossScheduleOverlap(adjacentBusinessDayPunches))
            {
                return PunchAdjustmentApplicationContext.Error(
                    "改后的时间与其他排班或分店的班段重叠",
                    "PUNCH_TIME_OVERLAP");
            }

            return PunchAdjustmentApplicationContext.OK(schedule, proposedPunch);
        }

        /// <summary>
        /// 午夜自动下班卡被「实际下班时间」覆盖：该排班的漏下班待处理以「已批准」结案（审核人＝批准补卡的人），
        /// 结案后 BuildPendingApprovalExistenceQuery 视为终态，不再重开。
        /// </summary>
        private async Task CloseMissingClockOutAfterActualTimeAsync(AttendancePunchAdjustment adjustment)
        {
            var now = _timeProvider.GetUtcNow().UtcDateTime;
            var reviewer = adjustment.ReviewedByUserGuid ?? ResolveCurrentUserGuid();
            var updatedBy = _currentUserService.GetCurrentUsername();
            await _db.Updateable<AttendanceApproval>()
                .SetColumns(item => item.ReviewStatus == "Approved")
                .SetColumns(item => item.ReviewRemark == "已填写实际下班时间，漏下班已结案")
                .SetColumns(item => item.ReviewerUserGuid == reviewer)
                .SetColumns(item => item.ReviewedAt == now)
                .SetColumns(item => item.UpdatedAt == now)
                .SetColumns(item => item.UpdatedBy == updatedBy)
                .Where(item =>
                    !item.IsDeleted
                    && item.SourceType == "MissingClockOut"
                    && item.SourceGuid == adjustment.ScheduleGuid
                    && item.ReviewStatus == "Pending")
                .ExecuteCommandAsync();
        }

        private async Task<bool> IsCurrentUserManagerForStoreAsync(string storeCode)
        {
            if (IsAdmin())
            {
                return true;
            }

            var user = _httpContextAccessor.HttpContext?.User;
            // 开关打开后仓库经理与店长同口径（按自己「管理」的分店），见 StoreScopePolicy。
            if (!StoreScopePolicy.IsStoreScopedManager(user))
            {
                return false;
            }

            var scope = await _scopeService.GetScopeAsync();
            return scope.IsAllowed && scope.CanAccessStoreCode(storeCode);
        }

        private async Task<int> ResolveSegmentLimitAsync(string userGuid, string storeCode)
        {
            var settings = await GetOrCreateSettingsModelAsync();
            var roleNames = await _db.Queryable<UserRole>()
                .InnerJoin<Role>((userRole, role) => userRole.RoleGUID == role.RoleGUID)
                .Where((userRole, role) =>
                    !userRole.IsDeleted
                    && !role.IsDeleted
                    && role.IsActive
                    && userRole.UserGUID == userGuid)
                .Select((userRole, role) => role.RoleName)
                .ToListAsync();
            if (!roleNames.Any(roleName => Permissions.StoreManagerRoleNames.Contains(
                    roleName,
                    StringComparer.OrdinalIgnoreCase)))
            {
                return ResolveEmployeeSegmentLimit(settings);
            }

            // 任一仍有效的店长管理关系即可获得店长上限，不把上限错误收窄到当前门店。
            var hasActiveManagementRelation = await _db.Queryable<UserStore>()
                .InnerJoin<Store>((userStore, store) => userStore.StoreGUID == store.StoreGUID)
                .Where((userStore, store) =>
                    !userStore.IsDeleted
                    && !store.IsDeleted
                    && userStore.IsPrimary
                    && userStore.UserGUID == userGuid)
                .AnyAsync();
            return hasActiveManagementRelation
                ? ResolveManagerSegmentLimit(settings)
                : ResolveEmployeeSegmentLimit(settings);
        }

        // 段数上限可在考勤设置里调（列默认员工 4、店长 6）；防御历史脏值，至少 1 段、最多 MaxSegmentLimit 段。
        internal const int MaxSegmentLimit = 10;

        internal static int ResolveEmployeeSegmentLimit(AttendanceSettings settings) =>
            Math.Clamp(settings.EmployeeSegmentLimit, 1, MaxSegmentLimit);

        internal static int ResolveManagerSegmentLimit(AttendanceSettings settings) =>
            Math.Clamp(settings.ManagerSegmentLimit, 1, MaxSegmentLimit);

        private static ValidationResult ValidateEffectivePunchSequence(
            List<AttendancePunch> punches,
            int segmentLimit)
        {
            var superseded = punches
                .Where(item => !string.IsNullOrWhiteSpace(item.SupersedesPunchGuid))
                .Select(item => item.SupersedesPunchGuid!)
                .ToHashSet(StringComparer.OrdinalIgnoreCase);
            var effective = punches
                .Where(item => !superseded.Contains(item.PunchGuid))
                // 有效卡序必须按真实 UTC 先后验证，不能受 Sydney 回拨时本地时间倒退影响。
                .OrderBy(item => item.PunchTimeUtc)
                .ThenBy(item => item.Id)
                .ToList();
            if (effective.Count > segmentLimit * 2)
            {
                return ValidationResult.Error("班段数量已达到上限", "SEGMENT_LIMIT_REACHED");
            }

            for (var index = 0; index < effective.Count; index++)
            {
                var expectedType = index % 2 == 0 ? "ClockIn" : "ClockOut";
                if (!effective[index].PunchType.Equals(expectedType, StringComparison.OrdinalIgnoreCase))
                {
                    return ValidationResult.Error("打卡顺序无效或班段发生重叠", "INVALID_PUNCH_SEQUENCE");
                }
            }

            return ValidationResult.OK();
        }

        private static ValidationResult ValidateDailyStoreSegmentLimit(
            IEnumerable<AttendancePunch> punches,
            int segmentLimit)
        {
            if (CountEffectiveStoreSegments(punches) > segmentLimit)
            {
                return ValidationResult.Error(
                    "该员工在本店当日班段数量已达到上限",
                    "SEGMENT_LIMIT_REACHED");
            }
            return ValidationResult.OK();
        }

        /// <summary>
        /// 无排班时这次打卡的类型：最后一张有效卡（排除已被补卡替换的原卡，按真实 UTC 先后）是上班卡＝这段还没下班，
        /// 这次就是下班；否则是新的一段上班。同一时刻的卡用 Id 兜底排序，与有效卡序校验一致。
        /// </summary>
        internal static string ResolveUnscheduledNextPunchType(IEnumerable<AttendancePunch> punches)
        {
            var last = ResolveLastEffectivePunch(punches);
            return last != null && last.PunchType.Equals("ClockIn", StringComparison.OrdinalIgnoreCase)
                ? "ClockOut"
                : "ClockIn";
        }

        /// <summary>最后一张有效卡：排除已被补卡替换的原卡，按真实 UTC 先后，同一时刻用 Id 兜底；没有卡时为空。</summary>
        internal static AttendancePunch? ResolveLastEffectivePunch(IEnumerable<AttendancePunch> punches)
        {
            var rows = punches.ToList();
            var superseded = rows
                .Where(item => !string.IsNullOrWhiteSpace(item.SupersedesPunchGuid))
                .Select(item => item.SupersedesPunchGuid!)
                .ToHashSet(StringComparer.OrdinalIgnoreCase);
            return rows
                .Where(item => !superseded.Contains(item.PunchGuid))
                .OrderBy(item => item.PunchTimeUtc)
                .ThenBy(item => item.Id)
                .LastOrDefault();
        }

        private static int CountEffectiveStoreSegments(IEnumerable<AttendancePunch> punches)
        {
            var rows = punches.ToList();
            var superseded = rows
                .Where(item => !string.IsNullOrWhiteSpace(item.SupersedesPunchGuid))
                .Select(item => item.SupersedesPunchGuid!)
                .ToHashSet(StringComparer.OrdinalIgnoreCase);
            return rows.Count(item =>
                !superseded.Contains(item.PunchGuid)
                && item.PunchType.Equals("ClockIn", StringComparison.OrdinalIgnoreCase));
        }

        private async Task<List<AttendancePunch>> GetAdjacentBusinessDayPunchesAsync(
            string userGuid,
            DateTime workDate)
        {
            // 门店时区不同会使同一 UTC 班段落在相邻本地业务日；只查当天会漏掉重叠。
            var from = workDate.Date.AddDays(-1);
            var until = workDate.Date.AddDays(2);
            return await LoadWorkTimePunchesAsync(_db, new[] { userGuid }, null, from, until);
        }

        private static string ComputePunchAdjustmentPreviewRevision(
            AttendanceSchedule schedule,
            AttendancePunch proposedPunch,
            IEnumerable<AttendancePunch> schedulePunches,
            IEnumerable<AttendancePunch> adjacentBusinessDayPunches,
            int segmentLimit,
            AttendanceSettings settings,
            AttendanceTimingRules rules,
            bool wouldAutoApprove)
        {
            var values = new List<string>
            {
                "attendance-adjustment-preview-v2",
                schedule.ScheduleGuid,
                schedule.StoreCode,
                schedule.UserGuid,
                schedule.WorkDate.Date.Ticks.ToString(),
                schedule.StartTime.Ticks.ToString(),
                schedule.EndTime.Ticks.ToString(),
                schedule.Status,
                segmentLimit.ToString(),
                rules.LateGraceMinutes.ToString(),
                rules.EarlyLeaveGraceMinutes.ToString(),
                settings.AllowNoSchedulePunch ? "1" : "0",
                settings.RequireApprovalForLate ? "1" : "0",
                settings.RequireApprovalForEarlyLeave ? "1" : "0",
                settings.RequireApprovalForNoSchedule ? "1" : "0",
                settings.RequireApprovalForDuplicate ? "1" : "0",
                wouldAutoApprove ? "1" : "0",
                proposedPunch.PunchType,
                proposedPunch.PunchTimeUtc.Ticks.ToString(),
                proposedPunch.PunchTimeLocal.Ticks.ToString(),
                proposedPunch.SupersedesPunchGuid ?? string.Empty,
            };

            // revision 只编码参与计算的有效卡链；审批状态等展示字段变化不能让预览失效。
            var revisionPunches = schedulePunches
                .Concat(adjacentBusinessDayPunches)
                .GroupBy(item => item.PunchGuid, StringComparer.OrdinalIgnoreCase)
                .Select(group => group.First())
                .ToList();
            var supersededPunchGuids = revisionPunches
                .Where(item => !string.IsNullOrWhiteSpace(item.SupersedesPunchGuid))
                .Select(item => item.SupersedesPunchGuid!)
                .ToHashSet(StringComparer.OrdinalIgnoreCase);
            foreach (var punch in revisionPunches
                // proposedPunch 的 GUID 每次预览重算都会新建；候选本身已在上方固定字段中编码。
                .Where(item => !item.PunchGuid.Equals(
                    proposedPunch.PunchGuid,
                    StringComparison.OrdinalIgnoreCase))
                .Where(item => !supersededPunchGuids.Contains(item.PunchGuid))
                .OrderBy(item => item.PunchTimeUtc)
                .ThenBy(item => item.PunchGuid, StringComparer.OrdinalIgnoreCase))
            {
                values.Add(string.Join(":",
                    punch.PunchGuid,
                    punch.ScheduleGuid ?? string.Empty,
                    punch.StoreCode,
                    punch.UserGuid,
                    punch.WorkDate.Date.Ticks,
                    punch.PunchType,
                    punch.PunchTimeUtc.Ticks,
                    punch.PunchTimeLocal.Ticks,
                    punch.SupersedesPunchGuid ?? string.Empty));
            }

            var payload = Encoding.UTF8.GetBytes(string.Join("|", values));
            try
            {
                return Convert.ToHexString(SHA256.HashData(payload));
            }
            finally
            {
                CryptographicOperations.ZeroMemory(payload);
            }
        }

        private static bool HasCrossScheduleOverlap(List<AttendancePunch> punches)
        {
            var superseded = punches
                .Where(item => !string.IsNullOrWhiteSpace(item.SupersedesPunchGuid))
                .Select(item => item.SupersedesPunchGuid!)
                .ToHashSet(StringComparer.OrdinalIgnoreCase);
            var intervals = new List<(string Key, DateTime Start, DateTime End)>();
            foreach (var group in punches
                .Where(item => !superseded.Contains(item.PunchGuid))
                .GroupBy(item => item.ScheduleGuid ?? $"{item.StoreCode}:{item.WorkDate:yyyyMMdd}"))
            {
                var ordered = group.OrderBy(item => item.PunchTimeUtc).ThenBy(item => item.Id).ToList();
                for (var index = 0; index + 1 < ordered.Count; index += 2)
                {
                    if (ordered[index].PunchType != "ClockIn"
                        || ordered[index + 1].PunchType != "ClockOut"
                        // 午夜自动下班卡补的是 24:00，不代表真实在岗；拿它判重叠会挡住员工在别的店的正常补卡。
                        || ordered[index + 1].IsSystemAutoClockOut)
                    {
                        continue;
                    }
                    intervals.Add((group.Key, ordered[index].PunchTimeUtc, ordered[index + 1].PunchTimeUtc));
                }
            }

            var orderedIntervals = intervals.OrderBy(item => item.Start).ToList();
            for (var index = 1; index < orderedIntervals.Count; index++)
            {
                if (orderedIntervals[index].Start < orderedIntervals[index - 1].End
                    && !orderedIntervals[index].Key.Equals(
                        orderedIntervals[index - 1].Key,
                        StringComparison.OrdinalIgnoreCase))
                {
                    return true;
                }
            }
            return false;
        }

        /// <summary>
        /// 店长代员工补卡窗口：按单周（周一起）工资周期，可改本周至今天；
        /// 周一、周二是上周的结算核对期，仍可改上周。
        /// </summary>
        internal static bool IsWithinManagedAdjustmentWindow(DateTime workDate, DateTime storeToday)
        {
            var today = storeToday.Date;
            var currentWeekStart = GetWeekStart(today);
            var isSettlementGrace = today.DayOfWeek is DayOfWeek.Monday or DayOfWeek.Tuesday;
            var earliest = isSettlementGrace ? currentWeekStart.AddDays(-7) : currentWeekStart;
            return workDate.Date >= earliest && workDate.Date <= today;
        }

        private async Task<bool> CurrentUserHasPermissionAsync(string permission)
        {
            var user = _httpContextAccessor.HttpContext?.User;
            if (user == null || _authorizationService == null)
            {
                return false;
            }

            return (await _authorizationService.AuthorizeAsync(user, permission)).Succeeded;
        }

        private async Task<bool> IsWithinAdjustmentWindowAsync(DateTime workDate, string? storeCode)
        {
            if (IsAdmin())
            {
                return true;
            }

            var timeZone = await ResolveStoreTimeZoneAsync(storeCode, null);
            var today = ConvertUtcToStoreLocal(_timeProvider.GetUtcNow().UtcDateTime, timeZone).Date;
            var ageDays = (today - workDate.Date).Days;
            return ageDays is >= 0 and <= 2;
        }

        private async Task<bool> HasOverlappingScheduleAsync(
            string? currentScheduleGuid,
            string storeCode,
            string userGuid,
            DateTime workDate,
            TimeSpan startTime,
            TimeSpan endTime
        )
        {
            var rows = await _db.Queryable<AttendanceSchedule>()
                .Where(item =>
                    !item.IsDeleted
                    && item.Status != "Cancelled"
                    && item.StoreCode == storeCode.Trim()
                    && item.UserGuid == userGuid.Trim()
                    && item.WorkDate >= workDate.Date
                    && item.WorkDate < workDate.Date.AddDays(1)
                )
                .WhereIF(!string.IsNullOrWhiteSpace(currentScheduleGuid), item => item.ScheduleGuid != currentScheduleGuid)
                .ToListAsync();

            return rows.Any(item => startTime < item.EndTime && endTime > item.StartTime);
        }

        private async Task<AttendanceSchedule?> FindScheduleForPunchAsync(
            string storeCode,
            string userGuid,
            DateTime workDate,
            TimeSpan localTime,
            int segmentLimit,
            AttendanceSettings settings,
            AttendanceTimingRules rules
        )
        {
            var rows = await _db.Queryable<AttendanceSchedule>()
                .Where(item =>
                    !item.IsDeleted
                    && item.Status == "Active"
                    && item.StoreCode == storeCode.Trim()
                    && item.UserGuid == userGuid
                    && item.WorkDate >= workDate.Date
                    && item.WorkDate < workDate.Date.AddDays(1)
                )
                .ToListAsync();
            if (rows.Count == 0)
            {
                return null;
            }

            var scheduleGuids = rows.Select(item => item.ScheduleGuid).ToList();
            var punches = await LoadWorkTimePunchesAsync(_db, scheduleGuids);
            // 选择规则与「未排班打卡挂回」的重放共用同一个纯函数，保证两处口径永远一致。
            return SelectScheduleForPunch(rows, punches, workDate, localTime, segmentLimit, settings, rules);
        }

        private static string ResolveSegmentPunchStatus(
            AttendanceSchedule? schedule,
            string punchType,
            TimeSpan localTime,
            AttendanceTimingRules rules,
            bool isFirstClockIn,
            bool isFinalClockOut)
        {
            if (schedule == null)
            {
                return "NoSchedule";
            }
            if (punchType == "ClockIn")
            {
                if (!isFirstClockIn)
                {
                    return "Normal";
                }
                if (localTime > schedule.StartTime.Add(
                        TimeSpan.FromMinutes(rules.LateGraceMinutes)))
                {
                    return "Late";
                }
                return schedule.StartTime - localTime >= TimeSpan.FromMinutes(rules.EarlyArrivalTagMinutes)
                    ? "Early"
                    : "Normal";
            }
            if (!isFinalClockOut)
            {
                return "Break";
            }
            if (localTime < schedule.EndTime.Subtract(
                    TimeSpan.FromMinutes(rules.EarlyLeaveGraceMinutes)))
            {
                return "EarlyLeave";
            }
            return localTime - schedule.EndTime >= TimeSpan.FromMinutes(rules.LateLeaveTagMinutes)
                ? "LateLeave"
                : "Normal";
        }

        private static bool RequiresApproval(string status, AttendanceSettings settings) =>
            status switch
            {
                "Late" => settings.RequireApprovalForLate,
                "EarlyLeave" => settings.RequireApprovalForEarlyLeave,
                "NoSchedule" => settings.RequireApprovalForNoSchedule,
                "Duplicate" => settings.RequireApprovalForDuplicate,
                _ => false,
            };

        private Task<AttendanceSettings> GetOrCreateSettingsModelAsync() =>
            GetOrCreateSettingsAsync(_db);

        private static async Task<AttendanceSettings?> FindActiveSettingsAsync(
            ISqlSugarClient db,
            bool skipLockedRows = false)
        {
            var query = db.Queryable<AttendanceSettings>().Where(item => !item.IsDeleted);
            if (skipLockedRows && db.CurrentConnectionConfig.DbType == SqlSugar.DbType.SqlServer)
            {
                // READPAST 不能单独用在 Serializable 事务里（报 650），所以同时写明按读已提交加锁。
                query = query.With("WITH(READCOMMITTEDLOCK,READPAST)");
            }

            return await query.OrderBy(item => item.Id).FirstAsync();
        }

        // internal static：测试用多个独立连接并发调用它，验证真实 SQL Server 上“首次创建”只会留下一行。
        internal static async Task<AttendanceSettings> GetOrCreateSettingsAsync(ISqlSugarClient db)
        {
            var settings = await FindActiveSettingsAsync(db);
            if (settings != null)
            {
                return settings;
            }

            settings = new AttendanceSettings
            {
                LateGraceMinutes = 5,
                EarlyLeaveGraceMinutes = 5,
                AllowNoSchedulePunch = true,
                RequireApprovalForLate = true,
                RequireApprovalForEarlyLeave = true,
                RequireApprovalForNoSchedule = true,
                RequireApprovalForDuplicate = true,
                EmployeeSegmentLimit = 4,
                ManagerSegmentLimit = 6,
                AutoClockOutAtMidnight = true,
                CreatedAt = DateTime.UtcNow,
                CreatedBy = "system",
            };
            try
            {
                // 关键逻辑：用 ExecuteReturnIdentityAsync 回填自增 Id。ExecuteCommandAsync 不写回，
                // Id 留 0 会让随后的 Updateable(settings)（如 UpdateSettingsAsync）匹配 0 行而静默丢失修改。
                settings.Id = await db.Insertable(settings).ExecuteReturnIdentityAsync();
                return settings;
            }
            catch (Exception exception) when (
                AttendancePunchPersistenceException.IsUniqueConstraintViolation(exception))
            {
                // 关键逻辑：多个请求同时发现没有设置行时，数据库过滤唯一索引（迁移 20261030.004）只放行一条；
                // 输掉竞争的请求在这里重读赢家那一行。必须在本方法内处理：调用方可能正处在打卡事务里，
                // PunchAsync 外层的唯一冲突处理会把它误当成“重复扫码”。
                // 重读要跳过被锁的行：在事务里插入失败后，唯一索引键上的 X 锁会留到事务结束；这时按 Id 往后扫，
                // 会等另一个输家还没回滚的行，而那个输家正等着这把索引键锁，两边互等成死锁。
                // 能报唯一冲突说明赢家已经提交，跳过的只会是注定回滚的行；万一赢家行正被别人修改，再退回普通读取。
                var winner = await FindActiveSettingsAsync(db, skipLockedRows: true)
                    ?? await FindActiveSettingsAsync(db);
                if (winner != null)
                {
                    return winner;
                }

                throw;
            }
        }

        private async Task<StoreAccessResult> ResolveManagedStoreAccessAsync(string? requestedStoreCode)
        {
            var scope = await _scopeService.GetScopeAsync();
            if (!scope.IsAllowed)
            {
                return StoreAccessResult.Forbidden(scope.Message);
            }

            var requested = requestedStoreCode?.Trim();
            if (!string.IsNullOrWhiteSpace(requested) && !scope.CanAccessStoreCode(requested))
            {
                return StoreAccessResult.Forbidden("没有权限访问该分店", "FORBIDDEN_STORE");
            }

            return StoreAccessResult.Allowed(
                string.IsNullOrWhiteSpace(requested)
                    ? scope.StoreCodes.ToList()
                    : new List<string> { requested }
            );
        }

        private async Task<StoreAccessResult> ResolveRelatedStoreAccessAsync(
            string userGuid,
            string? requestedStoreCode,
            bool includeRelatedStoreCodes = false
        )
        {
            if (string.IsNullOrWhiteSpace(userGuid))
            {
                return StoreAccessResult.Forbidden("无法识别当前员工", "USER_NOT_FOUND");
            }

            var relatedStoreCodes = !IsAdmin() || includeRelatedStoreCodes
                ? await GetRelatedStoreCodesAsync(userGuid)
                : new List<string>();
            if (IsAdmin())
            {
                return StoreAccessResult.Allowed(
                    string.IsNullOrWhiteSpace(requestedStoreCode)
                        ? new List<string>()
                        : new List<string> { requestedStoreCode.Trim() },
                    relatedStoreCodes
                );
            }

            var requested = requestedStoreCode?.Trim();
            if (!string.IsNullOrWhiteSpace(requested) && !relatedStoreCodes.Contains(requested, StringComparer.OrdinalIgnoreCase))
            {
                return StoreAccessResult.Forbidden("没有权限访问该分店", "FORBIDDEN_STORE");
            }

            return StoreAccessResult.Allowed(
                string.IsNullOrWhiteSpace(requested) ? relatedStoreCodes : new List<string> { requested },
                relatedStoreCodes
            );
        }

        private async Task<List<string>> GetRelatedStoreCodesAsync(string userGuid)
        {
            return await _db.Queryable<UserStore>()
                .InnerJoin<Store>((us, s) => us.StoreGUID == s.StoreGUID)
                .Where((us, s) => us.UserGUID == userGuid && !us.IsDeleted && !s.IsDeleted)
                .Select((us, s) => s.StoreCode)
                .ToListAsync();
        }

        /// <summary>
        /// 打卡列表按 UserGuid 补员工姓名（全名 / 昵称 / 名）。
        /// 管理端原先只靠「分店在职名单」补名字，名单外的人（管理员 / 仓库经理在店里打卡、已离职员工、
        /// 或没选分店看全部）只能显示 GUID；这里直接从用户表取，已删除的账号也保留名字，便于对账。
        /// </summary>
        private async Task PopulatePunchEmployeeNamesAsync(List<AttendancePunchDto> punches)
        {
            if (punches.Count == 0)
            {
                return;
            }

            var userGuids = punches.Select(item => item.UserGuid).Distinct().ToList();
            var users = await _db.Queryable<User>()
                .Where(item => userGuids.Contains(item.UserGUID))
                .Select(item => new { item.UserGUID, item.Username, item.FullName, item.GivenName, item.Nickname })
                .ToListAsync();
            var userMap = users
                .GroupBy(item => item.UserGUID, StringComparer.OrdinalIgnoreCase)
                .ToDictionary(group => group.Key, group => group.First(), StringComparer.OrdinalIgnoreCase);

            foreach (var punch in punches)
            {
                if (!userMap.TryGetValue(punch.UserGuid, out var user))
                {
                    continue;
                }

                // 全名口径与排班列表一致：没填全名用登录名
                punch.EmployeeName = string.IsNullOrWhiteSpace(user.FullName) ? user.Username : user.FullName.Trim();
                punch.EmployeeNickname = string.IsNullOrWhiteSpace(user.Nickname) ? null : user.Nickname.Trim();
                punch.EmployeeGivenName = string.IsNullOrWhiteSpace(user.GivenName) ? null : user.GivenName.Trim();
            }
        }

        private async Task PopulateScheduleDisplayFieldsAsync(List<AttendanceScheduleDto> schedules)
        {
            if (schedules.Count == 0)
            {
                return;
            }

            var userGuids = schedules.Select(item => item.UserGuid).Distinct().ToList();
            var storeCodes = schedules.Select(item => item.StoreCode).Distinct().ToList();
            var users = await _db.Queryable<User>()
                .Where(item => userGuids.Contains(item.UserGUID))
                .ToListAsync();
            var stores = await _db.Queryable<Store>()
                .Where(item => storeCodes.Contains(item.StoreCode))
                .ToListAsync();
            var userMap = users.ToDictionary(item => item.UserGUID, StringComparer.OrdinalIgnoreCase);
            var storeMap = stores.ToDictionary(item => item.StoreCode, StringComparer.OrdinalIgnoreCase);
            // 已批准请假覆盖到的班次标注为请假：不改排班状态，只在返回时附加，界面据此不计工时、不算缺卡。
            var minDate = schedules.Min(item => item.WorkDate.Date);
            var maxDate = schedules.Max(item => item.WorkDate.Date);
            var approvedLeaves = await _db.Queryable<AttendanceLeaveRequest>()
                .Where(item =>
                    !item.IsDeleted
                    && item.Status == "Approved"
                    && userGuids.Contains(item.UserGuid)
                    && item.StartDate <= maxDate
                    && item.EndDate >= minDate)
                .ToListAsync();

            foreach (var schedule in schedules)
            {
                var leave = approvedLeaves.FirstOrDefault(item =>
                    item.UserGuid.Equals(schedule.UserGuid, StringComparison.OrdinalIgnoreCase)
                    && item.StartDate.Date <= schedule.WorkDate.Date
                    && item.EndDate.Date >= schedule.WorkDate.Date);
                if (leave != null)
                {
                    schedule.LeaveType = leave.LeaveType;
                    schedule.LeaveGuid = leave.LeaveGuid;
                }

                if (userMap.TryGetValue(schedule.UserGuid, out var user))
                {
                    schedule.EmployeeName = string.IsNullOrWhiteSpace(user.FullName)
                        ? user.Username
                        : user.FullName;
                }

                if (storeMap.TryGetValue(schedule.StoreCode, out var store))
                {
                    schedule.StoreName = store.StoreName;
                }
            }
        }

        private async Task PopulateMinorEmploymentComplianceAsync(List<AttendanceScheduleDto> schedules)
        {
            foreach (var schedule in schedules)
                schedule.MinorCompliance = await EvaluateMinorEmploymentAsync(schedule.UserGuid, new AttendanceSchedule
                {
                    ScheduleGuid = schedule.ScheduleGuid, StoreCode = schedule.StoreCode, UserGuid = schedule.UserGuid,
                    WorkDate = schedule.WorkDate, StartTime = schedule.StartTime, EndTime = schedule.EndTime, Status = schedule.Status,
                });
        }

        private async Task<List<AttendanceStorePunchStateDto>> BuildRelatedStorePunchStatesAsync(
            List<AttendanceScheduleDto> scheduleDtos,
            List<AttendancePunch> punches,
            IReadOnlyCollection<string> relatedStoreCodes)
        {
            var stateScheduleDtos = relatedStoreCodes.Count == 0
                ? scheduleDtos
                : scheduleDtos.Where(item => relatedStoreCodes.Contains(
                    item.StoreCode,
                    StringComparer.OrdinalIgnoreCase)).ToList();
            var statePunches = relatedStoreCodes.Count == 0
                ? punches
                : punches.Where(item => relatedStoreCodes.Contains(
                    item.StoreCode,
                    StringComparer.OrdinalIgnoreCase)).ToList();
            // 同店可能有多个排班；异常必须按门店 any 聚合，不能被后一个已完成排班覆盖。
            var states = stateScheduleDtos
                .GroupBy(item => item.StoreCode, StringComparer.OrdinalIgnoreCase)
                .Select(group =>
                {
                    var primary = group
                        .OrderByDescending(item => StorePunchStatePriority(item.ScheduleState))
                        .ThenBy(item => item.StartTime)
                        .First();
                    var hasMissingClockOut = group.Any(item => item.HasMissingClockOut);
                    var hasOpenSegment = group.Any(item => item.HasOpenSegment);
                    return new AttendanceStorePunchStateDto
                    {
                        StoreCode = group.Key,
                        StoreName = primary.StoreName,
                        ScheduleGuid = primary.ScheduleGuid,
                        State = hasMissingClockOut
                            ? "MissingClockOut"
                            : hasOpenSegment
                                ? "Working"
                                : primary.ScheduleState,
                        HasOpenSegment = hasOpenSegment,
                        HasMissingClockOut = hasMissingClockOut,
                    };
                })
                .ToList();
            var scheduledStores = states.Select(item => item.StoreCode)
                .ToHashSet(StringComparer.OrdinalIgnoreCase);
            var storeNames = relatedStoreCodes.Count == 0
                ? new List<Store>()
                : await _db.Queryable<Store>()
                    .Where(item => relatedStoreCodes.Contains(item.StoreCode))
                    .ToListAsync();
            var storeNameMap = storeNames.ToDictionary(
                item => item.StoreCode,
                item => item.StoreName,
                StringComparer.OrdinalIgnoreCase);
            foreach (var group in statePunches
                .Where(item => !scheduledStores.Contains(item.StoreCode))
                .GroupBy(item => item.StoreCode, StringComparer.OrdinalIgnoreCase))
            {
                var ordered = group.OrderBy(item => item.PunchTimeLocal).ToList();
                var hasOpenSegment = ordered.Count(item => item.PunchType == "ClockIn")
                    > ordered.Count(item => item.PunchType == "ClockOut");
                states.Add(new AttendanceStorePunchStateDto
                {
                    StoreCode = group.Key,
                    StoreName = storeNameMap.GetValueOrDefault(group.Key),
                    State = hasOpenSegment ? "Working" : "Completed",
                    HasOpenSegment = hasOpenSegment,
                });
            }
            return states;
        }

        private static int StorePunchStatePriority(string? state) => state switch
        {
            "MissingClockOut" => 5,
            "Working" => 4,
            "OnBreak" => 3,
            "Completed" => 2,
            _ => 1,
        };

        private async Task ReconcileDerivedApprovalsUnderEmployeeLocksAsync(
            IEnumerable<AttendanceSchedule> scheduleSnapshots)
        {
            // 对账会在读接口（GET 今日 / 排班列表）里顺手取消已失效排班名下的用餐申报与待审补卡。
            // 收集「已提交事务」里被取消的来源，循环全部结束后统一撤回审批人手里的待办通知；
            // 撤回在事务之外且绝不抛异常，GET 不会因为推送失败而报错。用 finally 保证中途某个员工的事务失败时，
            // 前面已提交的取消也不会漏撤回。
            var cancelledMealClaimGuids = new List<string>();
            var cancelledAdjustmentGuids = new List<string>();
            try
            {
                await ReconcileDerivedApprovalsUnderEmployeeLocksCoreAsync(
                    scheduleSnapshots,
                    cancelledMealClaimGuids,
                    cancelledAdjustmentGuids);
            }
            finally
            {
                await RevokeCancelledScheduleSourceNotificationsAsync(
                    new CancelledScheduleSources(cancelledMealClaimGuids, cancelledAdjustmentGuids));
            }
        }

        private async Task ReconcileDerivedApprovalsUnderEmployeeLocksCoreAsync(
            IEnumerable<AttendanceSchedule> scheduleSnapshots,
            List<string> committedCancelledMealClaimGuids,
            List<string> committedCancelledAdjustmentGuids)
        {
            foreach (var userSchedules in scheduleSnapshots
                .GroupBy(item => item.UserGuid, StringComparer.OrdinalIgnoreCase))
            {
                var scheduleGuids = userSchedules
                    .Select(item => item.ScheduleGuid)
                    .Distinct(StringComparer.OrdinalIgnoreCase)
                    .ToList();
                if (scheduleGuids.Count == 0)
                {
                    continue;
                }

                var mutationResource = AttendanceDailyMutationLock.BuildResource(
                    userSchedules.Key,
                    string.Empty,
                    default);
                await using var processLock = await AttendanceDailyMutationLock.AcquireProcessAsync(
                    mutationResource);
                // 本轮事务里被取消的用餐申报与补卡；提交成功后才并入 committed 列表（回滚的不算）。
                var iterationCancelledMealClaimGuids = new List<string>();
                var iterationCancelledAdjustmentGuids = new List<string>();
                await _db.Ado.BeginTranAsync();
                try
                {
                    await AttendanceDailyMutationLock.AcquireDatabaseAsync(_db, mutationResource);
                    // GET 也可能创建/取消审批，因此必须锁内重读排班、打卡和规则，不能复用入口快照。
                    var lockedSchedules = await _db.Queryable<AttendanceSchedule>()
                        .Where(item => !item.IsDeleted && scheduleGuids.Contains(item.ScheduleGuid))
                        .ToListAsync();
                    var activeSchedules = lockedSchedules
                        .Where(item => item.Status == "Active")
                        .ToList();
                    var activeScheduleGuids = activeSchedules
                        .Select(item => item.ScheduleGuid)
                        .ToHashSet(StringComparer.OrdinalIgnoreCase);
                    foreach (var staleScheduleGuid in scheduleGuids
                        .Where(scheduleGuid => !activeScheduleGuids.Contains(scheduleGuid)))
                    {
                        var cancelled = await CancelScheduleDerivedApprovalsAsync(
                            staleScheduleGuid,
                            "排班已失效，相关待审考勤已自动取消");
                        iterationCancelledMealClaimGuids.AddRange(cancelled.MealClaimGuids);
                        iterationCancelledAdjustmentGuids.AddRange(cancelled.AdjustmentGuids);
                    }

                    if (activeSchedules.Count > 0)
                    {
                        var settings = await GetOrCreateSettingsModelAsync();
                        var timingBook = await LoadTimingRuleBookAsync(settings);
                        // 对账前先把未挂排班的打卡挂回（排班晚建 / 晚发布留下的，含修复上线前的历史数据）。
                        // 挂回可能落在同一天的其他已发布排班上，这些排班也要并入本轮对账。
                        var adoptedScheduleGuids = await AdoptUnscheduledPunchesForSchedulesAsync(
                            activeSchedules,
                            settings,
                            timingBook);
                        var extraScheduleGuids = adoptedScheduleGuids
                            .Where(item => !activeScheduleGuids.Contains(item))
                            .ToList();
                        if (extraScheduleGuids.Count > 0)
                        {
                            activeSchedules.AddRange(await _db.Queryable<AttendanceSchedule>()
                                .Where(item => !item.IsDeleted
                                    && item.Status == "Active"
                                    && extraScheduleGuids.Contains(item.ScheduleGuid))
                                .ToListAsync());
                        }
                        var activeGuids = activeSchedules.Select(item => item.ScheduleGuid).ToList();
                        var lockedPunches = await LoadWorkTimePunchesAsync(_db, activeGuids);
                        var segmentLimitMap = await ResolveSegmentLimitMapAsync(activeSchedules);
                        foreach (var schedule in activeSchedules)
                        {
                            var timeZone = await ResolveStoreTimeZoneAsync(schedule.StoreCode, null);
                            var nowLocal = ConvertUtcToStoreLocal(_timeProvider.GetUtcNow().UtcDateTime, timeZone);
                            var session = AttendanceWorkSessionCalculator.Calculate(
                                schedule,
                                lockedPunches,
                                segmentLimitMap.GetValueOrDefault(
                                    schedule.UserGuid,
                                    ResolveEmployeeSegmentLimit(settings)),
                                nowLocal,
                                timingBook.Resolve(schedule.StoreCode, schedule.WorkDate),
                                settings.OvertimeThresholdMinutes);
                            await ReconcileOvertimeApprovalAsync(schedule, session);
                            await ReconcileFinalPunchApprovalsAsync(schedule, session, settings);
                            await ReconcileMissingClockOutApprovalAsync(schedule, session, nowLocal);
                            // 缺勤（整班零打卡）：用锁内重读（且已收编零散打卡）后的打卡判断。
                            await ReconcileNoShowApprovalAsync(
                                schedule,
                                lockedPunches.Any(item => string.Equals(
                                    item.ScheduleGuid,
                                    schedule.ScheduleGuid,
                                    StringComparison.OrdinalIgnoreCase)),
                                settings,
                                nowLocal);
                            await CloseOutWorkDayAsync(schedule, session, nowLocal);
                        }
                        await WriteLatenessRecordsAsync(activeSchedules, lockedPunches, timingBook);
                    }
                    foreach (var week in lockedSchedules
                        .Concat(activeSchedules)
                        .Select(item => (item.UserGuid, item.StoreCode, Week: GetWeekStart(item.WorkDate)))
                        .Distinct())
                    {
                        await ReconcileWeeklyMakeupAsync(week.UserGuid, week.StoreCode, week.Week);
                    }

                    await _db.Ado.CommitTranAsync();
                    committedCancelledMealClaimGuids.AddRange(iterationCancelledMealClaimGuids);
                    committedCancelledAdjustmentGuids.AddRange(iterationCancelledAdjustmentGuids);
                }
                catch
                {
                    await _db.Ado.RollbackTranAsync();
                    throw;
                }
            }
        }

        /// <summary>
        /// 按工资口径（PayrollCalculator.CalculateDay）算单个排班当天的工时；只取已闭合班段，
        /// 跨午夜排班的结束时间顺延一天，与工资快照的窗口算法一致。
        /// </summary>
        private static PayrollDayResult CalculatePayrollDay(
            AttendanceSchedule schedule,
            AttendanceWorkSessionDto session,
            int approvedOvertimeMinutes,
            int approvedMealAddBackMinutes)
        {
            var segments = session.Segments
                .Where(item => item.ClockIn != null && item.ClockOut != null)
                .Select(item => new PayrollSegment(
                    item.ClockIn!.PunchTimeLocal,
                    item.ClockOut!.PunchTimeLocal,
                    item.ClockOut.IsSystemAutoClockOut))
                .ToList();
            var windowStart = schedule.WorkDate.Date.Add(schedule.StartTime);
            var windowEnd = schedule.WorkDate.Date.Add(schedule.EndTime);
            if (windowEnd <= windowStart)
            {
                windowEnd = windowEnd.AddDays(1);
            }
            return PayrollCalculator.CalculateDay(new PayrollDayInput(
                windowStart,
                windowEnd,
                segments,
                AttendanceMealBreakRules.EffectiveCount(schedule.MealBreakCount, schedule.StartTime, schedule.EndTime),
                approvedOvertimeMinutes,
                approvedMealAddBackMinutes));
        }

        /// <summary>打卡落在排班时段外的实际分钟（早到 + 晚走）；只提示，不计薪。</summary>
        private static int OutsideScheduleMinutes(AttendanceSchedule schedule, AttendanceWorkSessionDto session)
        {
            var day = CalculatePayrollDay(schedule, session, 0, 0);
            return day.WorkedMinutes - day.InScheduleMinutes;
        }

        private async Task PopulateWorkSessionFieldsAsync(
            List<AttendanceScheduleDto> scheduleDtos,
            List<AttendanceSchedule> schedules,
            List<AttendancePunch>? knownPunches = null,
            List<AttendancePunchDto>? punchDtos = null,
            bool reconcileDerivedApprovals = true)
        {
            if (schedules.Count == 0)
            {
                return;
            }

            if (reconcileDerivedApprovals)
            {
                await ReconcileDerivedApprovalsUnderEmployeeLocksAsync(schedules);
                // 协调已用锁内重读后的状态完成；下方只投影 DTO，不能再用入口快照写审批。
                reconcileDerivedApprovals = false;
            }

            var scheduleGuids = schedules.Select(item => item.ScheduleGuid).Distinct().ToList();
            var punches = knownPunches ?? await LoadWorkTimePunchesAsync(_db, scheduleGuids);
            var settings = await GetOrCreateSettingsModelAsync();
            var timingBook = await LoadTimingRuleBookAsync(settings);
            var dtoMap = scheduleDtos.ToDictionary(item => item.ScheduleGuid, StringComparer.OrdinalIgnoreCase);
            var segmentLimitMap = await ResolveSegmentLimitMapAsync(schedules);
            var makeupMinutes = await LoadMakeupMinutesByScheduleAsync(schedules, settings, includePending: false);
            var traces = await LoadWorkTimeTracesAsync(scheduleGuids);
            var storeCodes = schedules.Select(item => item.StoreCode).Distinct().ToList();
            var stores = await _db.Queryable<Store>()
                .Where(item => !item.IsDeleted && storeCodes.Contains(item.StoreCode))
                .ToListAsync();
            var timeZoneMap = stores.ToDictionary(
                item => item.StoreCode,
                item => ResolveStoreTimeZoneFromStore(item) ?? DefaultStoreTimeZone,
                StringComparer.OrdinalIgnoreCase);
            Dictionary<string, List<AttendanceApproval>>? overtimeApprovalMap = null;
            if (!reconcileDerivedApprovals)
            {
                var overtimeApprovals = await _db.Queryable<AttendanceApproval>()
                    .Where(item =>
                        !item.IsDeleted
                        && item.SourceType == "Overtime"
                        && scheduleGuids.Contains(item.SourceGuid))
                    .OrderByDescending(item => item.CreatedAt)
                    .ToListAsync();
                overtimeApprovalMap = overtimeApprovals
                    .GroupBy(item => item.SourceGuid, StringComparer.OrdinalIgnoreCase)
                    .ToDictionary(
                        group => group.Key,
                        group => group.ToList(),
                        StringComparer.OrdinalIgnoreCase);
            }
            var punchDtoMap = punchDtos?.ToDictionary(
                item => item.PunchGuid,
                StringComparer.OrdinalIgnoreCase);
            // 用餐声明按排班批量读取，用于计算计薪工时里的用餐扣除与加回。
            var mealClaimsBySchedule = (await _db.Queryable<AttendanceMealClaim>()
                    .Where(item => scheduleGuids.Contains(item.ScheduleGuid))
                    .ToListAsync())
                .GroupBy(item => item.ScheduleGuid, StringComparer.OrdinalIgnoreCase)
                .ToDictionary(
                    group => group.Key,
                    group => group.ToList(),
                    StringComparer.OrdinalIgnoreCase);

            foreach (var schedule in schedules)
            {
                if (!dtoMap.TryGetValue(schedule.ScheduleGuid, out var dto))
                {
                    continue;
                }

                var segmentLimit = segmentLimitMap.GetValueOrDefault(
                    schedule.UserGuid,
                    ResolveEmployeeSegmentLimit(settings));
                var timeZone = timeZoneMap.GetValueOrDefault(schedule.StoreCode, DefaultStoreTimeZone);
                var nowLocal = ConvertUtcToStoreLocal(_timeProvider.GetUtcNow().UtcDateTime, timeZone);
                var session = AttendanceWorkSessionCalculator.Calculate(
                    schedule,
                    punches,
                    segmentLimit,
                    nowLocal,
                    timingBook.Resolve(schedule.StoreCode, schedule.WorkDate),
                    settings.OvertimeThresholdMinutes);
                dto.ScheduleState = session.ScheduleState;
                dto.SegmentLimit = session.SegmentLimit;
                dto.CompletedSegmentCount = session.CompletedSegmentCount;
                dto.WorkedMinutes = session.WorkedMinutes;
                dto.BreakMinutes = session.BreakMinutes;
                dto.HasOpenSegment = session.HasOpenSegment;
                dto.HasMissingClockOut = session.HasMissingClockOut;
                dto.EarlyOvertimeMinutes = session.EarlyOvertimeMinutes;
                dto.LateOvertimeMinutes = session.LateOvertimeMinutes;
                dto.CandidateOvertimeMinutes = session.CandidateOvertimeMinutes;
                dto.Segments = session.Segments;
                ApplyMealPayFields(
                    dto,
                    schedule,
                    session,
                    mealClaimsBySchedule.GetValueOrDefault(schedule.ScheduleGuid)
                        ?? new List<AttendanceMealClaim>());
                var overtimeApprovals = overtimeApprovalMap != null
                    ? overtimeApprovalMap.GetValueOrDefault(schedule.ScheduleGuid) ?? new List<AttendanceApproval>()
                    : await _db.Queryable<AttendanceApproval>()
                        .Where(item =>
                            !item.IsDeleted
                            && item.SourceType == "Overtime"
                            && item.SourceGuid == schedule.ScheduleGuid)
                        .OrderByDescending(item => item.CreatedAt)
                        .ToListAsync();
                dto.ApprovedOvertimeMinutes = ResolvePaidOvertimeMinutes(
                    overtimeApprovals,
                    session.CandidateOvertimeMinutes);
                // 工资口径的计薪分钟：与工资快照（BuildPayrollSnapshotAsync）同样只计已批加班、已批用餐加回，
                // 避免审核台把未批的早到 / 晚走算进「计薪工时」，与工资表对不上。
                var payrollDay = CalculatePayrollDay(
                    schedule,
                    session,
                    dto.ApprovedOvertimeMinutes,
                    dto.ApprovedMealAddBackMinutes);
                dto.MakeupMinutes = makeupMinutes.GetValueOrDefault(schedule.ScheduleGuid);
                dto.PayrollPaidMinutes = payrollDay.PaidMinutes + dto.MakeupMinutes;
                dto.WorkTime = traces.GetValueOrDefault(schedule.ScheduleGuid) ?? new AttendanceWorkTimeTraceDto();
                dto.OutsideScheduleMinutes = payrollDay.WorkedMinutes - payrollDay.InScheduleMinutes;
                if (overtimeApprovals.Any(item => item.ReviewStatus == "Pending"))
                {
                    dto.OvertimeApprovalStatus = "Pending";
                }
                else if (dto.ApprovedOvertimeMinutes > 0)
                {
                    dto.OvertimeApprovalStatus = "Approved";
                }
                else
                {
                    dto.OvertimeApprovalStatus = overtimeApprovals.FirstOrDefault()?.ReviewStatus;
                }

                if (punchDtoMap == null)
                {
                    continue;
                }
                foreach (var segment in session.Segments)
                {
                    ApplySegmentMetadata(segment.ClockIn, segment, punchDtoMap);
                    ApplySegmentMetadata(segment.ClockOut, segment, punchDtoMap);
                }
            }
        }

        private async Task<Dictionary<string, int>> ResolveSegmentLimitMapAsync(
            List<AttendanceSchedule> schedules)
        {
            var userGuids = schedules.Select(item => item.UserGuid).Distinct().ToList();
            var roleLinks = await _db.Queryable<UserRole>()
                .InnerJoin<Role>((userRole, role) => userRole.RoleGUID == role.RoleGUID)
                .Where((userRole, role) =>
                    !userRole.IsDeleted
                    && !role.IsDeleted
                    && role.IsActive
                    && userGuids.Contains(userRole.UserGUID))
                .Select((userRole, role) => new { userRole.UserGUID, role.RoleName })
                .ToListAsync();
            var managerUsers = roleLinks
                .Where(item => Permissions.StoreManagerRoleNames.Contains(
                    item.RoleName,
                    StringComparer.OrdinalIgnoreCase))
                .Select(item => item.UserGUID)
                .ToHashSet(StringComparer.OrdinalIgnoreCase);
            var managedUsers = await _db.Queryable<UserStore>()
                .InnerJoin<Store>((userStore, store) => userStore.StoreGUID == store.StoreGUID)
                .Where((userStore, store) =>
                    !userStore.IsDeleted
                    && !store.IsDeleted
                    && userStore.IsPrimary
                    && userGuids.Contains(userStore.UserGUID))
                .Select((userStore, store) => userStore.UserGUID)
                .ToListAsync();
            var managedUserSet = managedUsers.ToHashSet(StringComparer.OrdinalIgnoreCase);
            var settings = await GetOrCreateSettingsModelAsync();
            var employeeLimit = ResolveEmployeeSegmentLimit(settings);
            var managerLimit = ResolveManagerSegmentLimit(settings);
            return userGuids.ToDictionary(
                userGuid => userGuid,
                userGuid => managerUsers.Contains(userGuid) && managedUserSet.Contains(userGuid)
                    ? managerLimit
                    : employeeLimit,
                StringComparer.OrdinalIgnoreCase);
        }

        private static void ApplySegmentMetadata(
            AttendancePunchDto? projectedPunch,
            AttendanceShiftSegmentDto segment,
            Dictionary<string, AttendancePunchDto> punchDtoMap)
        {
            if (projectedPunch == null
                || !punchDtoMap.TryGetValue(projectedPunch.PunchGuid, out var punch))
            {
                return;
            }

            punch.SegmentIndex = segment.SegmentIndex;
            punch.SegmentStatus = segment.Status;
            punch.IsBreakBoundary = punch.PunchType == "ClockOut" && segment.Status == "Break";
            punch.Status = projectedPunch.Status;
            punch.EarlyArrivalMinutes = projectedPunch.EarlyArrivalMinutes;
            punch.LateMinutes = projectedPunch.LateMinutes;
            punch.EarlyLeaveMinutes = projectedPunch.EarlyLeaveMinutes;
            punch.LateDepartureMinutes = projectedPunch.LateDepartureMinutes;
        }

        private async Task PopulateApprovalDisplayFieldsAsync(List<AttendanceApprovalDto> approvals)
        {
            if (approvals.Count == 0)
            {
                return;
            }

            var userGuids = approvals.Select(item => item.ApplicantUserGuid).Distinct().ToList();
            var storeCodes = approvals.Select(item => item.StoreCode).Distinct().ToList();
            var punchGuids = approvals
                .Where(item => item.SourceType.Equals("Punch", StringComparison.OrdinalIgnoreCase))
                .Select(item => item.SourceGuid)
                .Distinct()
                .ToList();
            var leaveGuids = approvals
                .Where(item => item.SourceType.Equals("Leave", StringComparison.OrdinalIgnoreCase))
                .Select(item => item.SourceGuid)
                .Distinct()
                .ToList();
            var adjustmentGuids = approvals
                .Where(item => item.SourceType.Equals("PunchAdjustment", StringComparison.OrdinalIgnoreCase))
                .Select(item => item.SourceGuid)
                .Distinct()
                .ToList();
            var scheduleGuids = approvals
                .Where(item => item.SourceType.Equals("Overtime", StringComparison.OrdinalIgnoreCase)
                    || item.SourceType.Equals("MissingClockOut", StringComparison.OrdinalIgnoreCase)
                    || item.SourceType.Equals(NoShowSourceType, StringComparison.OrdinalIgnoreCase))
                .Select(item => item.SourceGuid)
                .Distinct()
                .ToList();
            var mealClaimGuids = approvals
                .Where(item => item.SourceType.Equals("MealBreak", StringComparison.OrdinalIgnoreCase))
                .Select(item => item.SourceGuid)
                .Distinct()
                .ToList();

            var mealClaims = mealClaimGuids.Count == 0
                ? new List<AttendanceMealClaim>()
                : await _db.Queryable<AttendanceMealClaim>()
                    .Where(item => mealClaimGuids.Contains(item.ClaimGuid))
                    .ToListAsync();
            var mealClaimMap = mealClaims.ToDictionary(
                item => item.ClaimGuid,
                StringComparer.OrdinalIgnoreCase);
            var users = await _db.Queryable<User>()
                .Where(item => userGuids.Contains(item.UserGUID))
                .ToListAsync();
            var stores = await _db.Queryable<Store>()
                .Where(item => storeCodes.Contains(item.StoreCode))
                .ToListAsync();
            var punches = punchGuids.Count == 0
                ? new List<AttendancePunch>()
                : await _db.Queryable<AttendancePunch>()
                    .Where(item => punchGuids.Contains(item.PunchGuid))
                    .ToListAsync();
            var leaves = leaveGuids.Count == 0
                ? new List<AttendanceLeaveRequest>()
                : await _db.Queryable<AttendanceLeaveRequest>()
                    .Where(item => leaveGuids.Contains(item.LeaveGuid))
                    .ToListAsync();
            var adjustments = adjustmentGuids.Count == 0
                ? new List<AttendancePunchAdjustment>()
                : await _db.Queryable<AttendancePunchAdjustment>()
                    .Where(item => adjustmentGuids.Contains(item.AdjustmentGuid))
                    .ToListAsync();
            var originalPunchGuids = adjustments
                .Where(item => !string.IsNullOrWhiteSpace(item.OriginalPunchGuid))
                .Select(item => item.OriginalPunchGuid!)
                .Distinct(StringComparer.OrdinalIgnoreCase)
                .ToList();
            // 原卡即使已被补卡覆盖或软删除，审批详情仍需展示其历史本地时间。
            var originalPunches = originalPunchGuids.Count == 0
                ? new List<AttendancePunch>()
                : await _db.Queryable<AttendancePunch>()
                    .Where(item => originalPunchGuids.Contains(item.PunchGuid))
                    .ToListAsync();
            // 要改的那个时间点如果店长已经改过，指向的是「计入工时」的修改记录，不在打卡表里。
            var missingOriginals = originalPunchGuids
                .Except(originalPunches.Select(item => item.PunchGuid), StringComparer.OrdinalIgnoreCase)
                .ToList();
            if (missingOriginals.Count > 0)
            {
                originalPunches.AddRange((await _db.Queryable<AttendancePunchAdjustment>()
                        .Where(item => item.IsWorkTimeOnly && missingOriginals.Contains(item.AdjustmentGuid))
                        .ToListAsync())
                    .Select(ToWorkTimePunch));
            }
            var handledApprovalGuids = approvals
                .Where(item => item.ReviewStatus is "Approved" or "Rejected")
                .Select(item => item.ApprovalGuid)
                .ToList();
            var editedApprovalGuids = handledApprovalGuids.Count == 0
                ? new HashSet<string>(StringComparer.OrdinalIgnoreCase)
                : (await _db.Queryable<AttendancePunchAdjustment>()
                        .Where(item => item.ApprovalGuid != null && handledApprovalGuids.Contains(item.ApprovalGuid))
                        .Select(item => item.ApprovalGuid)
                        .ToListAsync())
                    .Select(item => item!)
                    .ToHashSet(StringComparer.OrdinalIgnoreCase);
            // 打卡异常 / 补卡关联的排班一起批量查，卡片要写「排班 10:00–18:00」并算迟到 / 早退分钟。
            scheduleGuids = scheduleGuids
                .Concat(punches.Select(item => item.ScheduleGuid ?? string.Empty))
                .Concat(adjustments.Select(item => item.ScheduleGuid ?? string.Empty))
                .Where(item => !string.IsNullOrWhiteSpace(item))
                .Distinct(StringComparer.OrdinalIgnoreCase)
                .ToList();
            var schedules = scheduleGuids.Count == 0
                ? new List<AttendanceSchedule>()
                : await _db.Queryable<AttendanceSchedule>()
                    .Where(item => scheduleGuids.Contains(item.ScheduleGuid))
                    .ToListAsync();

            var userMap = users.ToDictionary(item => item.UserGUID, StringComparer.OrdinalIgnoreCase);
            var storeMap = stores.ToDictionary(item => item.StoreCode, StringComparer.OrdinalIgnoreCase);
            var punchMap = punches.ToDictionary(item => item.PunchGuid, StringComparer.OrdinalIgnoreCase);
            var leaveMap = leaves.ToDictionary(item => item.LeaveGuid, StringComparer.OrdinalIgnoreCase);
            var adjustmentMap = adjustments.ToDictionary(
                item => item.AdjustmentGuid,
                StringComparer.OrdinalIgnoreCase);
            var originalPunchMap = originalPunches.ToDictionary(
                item => item.PunchGuid,
                StringComparer.OrdinalIgnoreCase);
            var scheduleMap = schedules.ToDictionary(
                item => item.ScheduleGuid,
                StringComparer.OrdinalIgnoreCase);

            var sickLeaveScheduleGuids = await LoadSickLeaveScheduleGuidsAsync(approvals);
            var lastClockIns = await LoadLastClockInTimesAsync(approvals);
            var noShowUserGuids = approvals
                .Where(item => item.SourceType.Equals(NoShowSourceType, StringComparison.OrdinalIgnoreCase))
                .Select(item => item.ApplicantUserGuid)
                .Distinct()
                .ToList();
            var employeeTypes = noShowUserGuids.Count == 0
                ? new Dictionary<string, EmployeeType?>(StringComparer.OrdinalIgnoreCase)
                : (await _db.Queryable<EmployeeProfile>()
                        .Where(item => !item.IsDeleted && noShowUserGuids.Contains(item.UserGUID))
                        .Select(item => new { item.UserGUID, item.EmployeeType })
                        .ToListAsync())
                    .GroupBy(item => item.UserGUID, StringComparer.OrdinalIgnoreCase)
                    .ToDictionary(group => group.Key, group => (EmployeeType?)group.First().EmployeeType, StringComparer.OrdinalIgnoreCase);
            foreach (var approval in approvals)
            {
                if (approval.SourceType.Equals(NoShowSourceType, StringComparison.OrdinalIgnoreCase))
                {
                    approval.EmploymentType = ToEmploymentTypeCode(employeeTypes.GetValueOrDefault(approval.ApplicantUserGuid));
                }
                approval.Resolution = ResolveApprovalResolution(approval, editedApprovalGuids, sickLeaveScheduleGuids);
                if (userMap.TryGetValue(approval.ApplicantUserGuid, out var user))
                {
                    approval.EmployeeName = string.IsNullOrWhiteSpace(user.FullName)
                        ? user.Username
                        : user.FullName;
                }

                if (storeMap.TryGetValue(approval.StoreCode, out var store))
                {
                    approval.StoreName = store.StoreName;
                }

                if (approval.SourceType.Equals("Punch", StringComparison.OrdinalIgnoreCase)
                    && punchMap.TryGetValue(approval.SourceGuid, out var punch))
                {
                    approval.WorkDate = punch.WorkDate;
                    approval.Title = punch.PunchType;
                    approval.Detail = $"{punch.PunchType} · {punch.Status}";
                    var punchSchedule = scheduleMap.GetValueOrDefault(punch.ScheduleGuid ?? string.Empty);
                    approval.Punch = ToApprovalPunchDto(punch, punchSchedule);
                    ApplyApprovalScheduleWindow(approval, punchSchedule);
                }
                else if (approval.SourceType.Equals("Leave", StringComparison.OrdinalIgnoreCase)
                    && leaveMap.TryGetValue(approval.SourceGuid, out var leave))
                {
                    approval.WorkDate = leave.StartDate;
                    approval.Title = leave.LeaveType;
                    approval.Detail = $"{leave.StartDate:yyyy-MM-dd} - {leave.EndDate:yyyy-MM-dd}"
                        + (string.IsNullOrWhiteSpace(leave.Reason) ? string.Empty : $" · {leave.Reason}");
                }
                else if (approval.SourceType.Equals("PunchAdjustment", StringComparison.OrdinalIgnoreCase)
                    && adjustmentMap.TryGetValue(approval.SourceGuid, out var adjustment))
                {
                    approval.WorkDate = adjustment.RequestedPunchTimeLocal.Date;
                    approval.Title = "改工时申请";
                    approval.Detail = $"{adjustment.PunchType} · {adjustment.RequestedPunchTimeLocal:yyyy-MM-dd HH:mm} · {adjustment.Reason}";
                    approval.Adjustment = ToDto(
                        adjustment,
                        originalPunchMap.GetValueOrDefault(adjustment.OriginalPunchGuid ?? string.Empty));
                    ApplyApprovalScheduleWindow(
                        approval,
                        scheduleMap.GetValueOrDefault(adjustment.ScheduleGuid ?? string.Empty));
                }
                else if (approval.SourceType.Equals("Overtime", StringComparison.OrdinalIgnoreCase))
                {
                    if (scheduleMap.TryGetValue(approval.SourceGuid, out var schedule))
                    {
                        approval.WorkDate = schedule.WorkDate;
                        ApplyApprovalScheduleWindow(approval, schedule);
                    }
                    approval.Title = "加班审批";
                    approval.Detail = $"{(approval.IsManagerCreated ? "加班" : "候选")} {approval.CandidateOvertimeMinutes ?? 0} 分钟";
                }
                else if (approval.SourceType.Equals("MissingClockOut", StringComparison.OrdinalIgnoreCase))
                {
                    if (scheduleMap.TryGetValue(approval.SourceGuid, out var schedule))
                    {
                        approval.WorkDate = schedule.WorkDate;
                        ApplyApprovalScheduleWindow(approval, schedule);
                    }
                    approval.Title = "漏打下班卡";
                    approval.LastClockInTime = lastClockIns.GetValueOrDefault(approval.SourceGuid);
                    approval.Detail = "当天没有下班卡，请录入计入工时的下班时间";
                }
                else if (approval.SourceType.Equals(NoShowSourceType, StringComparison.OrdinalIgnoreCase))
                {
                    if (scheduleMap.TryGetValue(approval.SourceGuid, out var schedule))
                    {
                        approval.WorkDate = schedule.WorkDate;
                        ApplyApprovalScheduleWindow(approval, schedule);
                    }
                    approval.Title = "缺勤待确认";
                    approval.Detail = approval.RejectedScanAtUtc.HasValue
                        ? "下班时间过后才第一次扫码，没有收卡"
                        : "有排班但整班没有打卡";
                    if (approval.RejectedScanAtUtc.HasValue
                        && storeMap.TryGetValue(approval.StoreCode, out var scanStore))
                    {
                        approval.RejectedScanAtLocal = ConvertUtcToStoreLocal(
                            DateTime.SpecifyKind(approval.RejectedScanAtUtc.Value, DateTimeKind.Utc),
                            ResolveStoreTimeZoneFromStore(scanStore) ?? DefaultStoreTimeZone);
                    }
                }
                else if (approval.SourceType.Equals(WeeklyMakeupSourceType, StringComparison.OrdinalIgnoreCase))
                {
                    approval.WorkDate = approval.MakeupWeekStart;
                    approval.Title = "补工时";
                    approval.Detail = $"整周补 {approval.MakeupMinutes ?? 0} 分钟";
                }
                else if (approval.SourceType.Equals("MealBreak", StringComparison.OrdinalIgnoreCase))
                {
                    approval.Title = "用餐未休息加工时";
                    if (mealClaimMap.TryGetValue(approval.SourceGuid, out var mealClaim))
                    {
                        approval.WorkDate = mealClaim.WorkDate;
                        approval.MealClaim = ToDto(mealClaim);
                        approval.Detail = $"排班用餐 {mealClaim.ExpectedCount} 次，缺 {mealClaim.MissingCount} 次，"
                            + $"声明没休息 {mealClaim.NotTakenCount} 次，申请加回 {mealClaim.ClaimedMinutes} 分钟"
                            + (string.IsNullOrWhiteSpace(mealClaim.Reason) ? string.Empty : $" · {mealClaim.Reason}");
                    }
                }
                else
                {
                    approval.Title = approval.SourceType;
                }
            }

            await PopulatePaidLeaveApprovalFieldsAsync(approvals);
        }

        private static void ApplyApprovalScheduleWindow(AttendanceApprovalDto approval, AttendanceSchedule? schedule)
        {
            if (schedule == null)
            {
                return;
            }
            approval.ScheduleStartTime = schedule.StartTime.ToString(@"hh\:mm");
            approval.ScheduleEndTime = schedule.EndTime.ToString(@"hh\:mm");
        }

        /// <summary>
        /// 打卡异常卡片要的打卡信息。迟到 / 早退分钟按排班窗口现算（向下取整，与卡片「迟到 26 分钟」口径一致）；
        /// 排班跨午夜（结束 ≤ 开始）时结束时间落到次日。
        /// </summary>
        internal static AttendanceApprovalPunchDto ToApprovalPunchDto(AttendancePunch punch, AttendanceSchedule? schedule)
        {
            int? lateMinutes = null;
            int? earlyLeaveMinutes = null;
            var mayHaveMissedClockIn = false;
            if (schedule != null)
            {
                var start = schedule.WorkDate.Date.Add(schedule.StartTime);
                var end = schedule.WorkDate.Date.Add(schedule.EndTime);
                if (end <= start)
                {
                    end = end.AddDays(1);
                }
                if (punch.Status == "Late")
                {
                    lateMinutes = Math.Max(0, (int)Math.Floor((punch.PunchTimeLocal - start).TotalMinutes));
                    // 第一次扫码已过班次中点（不扣用餐，正好中点不算）：多半是漏打了上班卡，提醒店长核实。
                    mayHaveMissedClockIn = punch.PunchTimeLocal > start.AddTicks((end - start).Ticks / 2);
                }
                else if (punch.Status == "EarlyLeave")
                {
                    earlyLeaveMinutes = Math.Max(0, (int)Math.Floor((end - punch.PunchTimeLocal).TotalMinutes));
                }
            }

            return new AttendanceApprovalPunchDto
            {
                PunchGuid = punch.PunchGuid,
                PunchType = punch.PunchType,
                PunchTimeLocal = punch.PunchTimeLocal,
                Status = punch.Status,
                LateMinutes = lateMinutes,
                EarlyLeaveMinutes = earlyLeaveMinutes,
                MayHaveMissedClockIn = mayHaveMissedClockIn,
                Source = punch.Source,
                PosDeviceCode = punch.PosDeviceCode,
                HasLocation = punch.LocationLatitude.HasValue && punch.LocationLongitude.HasValue,
                LocationAccuracy = punch.LocationAccuracyMeters,
            };
        }

        private string ResolveCurrentUserGuid()
        {
            var user = _httpContextAccessor.HttpContext?.User;
            return user?.FindFirst("userGuid")?.Value
                ?? user?.FindFirst("userId")?.Value
                ?? user?.FindFirst(ClaimTypes.NameIdentifier)?.Value
                ?? _currentUserService.GetCurrentUserGuid();
        }

        private bool IsAdmin()
        {
            var user = _httpContextAccessor.HttpContext?.User;
            return user?.IsInRole("Admin") == true || user?.IsInRole("管理员") == true;
        }

        private static ValidationResult ValidateSchedulePayload(
            string storeCode,
            string userGuid,
            TimeSpan startTime,
            TimeSpan endTime
        )
        {
            if (string.IsNullOrWhiteSpace(storeCode))
            {
                return ValidationResult.Error("分店代码不能为空", "STORE_REQUIRED");
            }

            if (string.IsNullOrWhiteSpace(userGuid))
            {
                return ValidationResult.Error("员工不能为空", "USER_REQUIRED");
            }

            if (startTime >= endTime)
            {
                return ValidationResult.Error("排班结束时间必须晚于开始时间", "INVALID_TIME_RANGE");
            }

            return ValidationResult.OK();
        }

        // 用餐次数覆盖值只允许 0–3 次；null 表示按时长自动，不受限制。
        private const int MaxMealBreakCount = 3;

        private static bool IsValidMealBreakCount(int? mealBreakCount) =>
            mealBreakCount is null or (>= 0 and <= MaxMealBreakCount);

        private static ApiResponse<AttendanceScheduleDto> InvalidMealBreakCountError() =>
            ApiResponse<AttendanceScheduleDto>.Error("用餐次数必须在 0 到 3 之间", "INVALID_MEAL_BREAK_COUNT");

        private static ValidationResult ValidateHolidayBatchPayload(
            List<string> storeCodes,
            DateTime holidayDate,
            string holidayName
        )
        {
            if (storeCodes.Count == 0)
            {
                return ValidationResult.Error("请选择至少一个分店", "STORE_REQUIRED");
            }

            if (holidayDate == default)
            {
                return ValidationResult.Error("假期日期不能为空", "HOLIDAY_DATE_REQUIRED");
            }

            if (string.IsNullOrWhiteSpace(holidayName))
            {
                return ValidationResult.Error("假期名称不能为空", "HOLIDAY_NAME_REQUIRED");
            }

            return ValidationResult.OK();
        }

        private static ValidationResult ValidateManagedLeaveRequest(
            CreateManagedAttendanceLeaveRequestDto request
        )
        {
            if (string.IsNullOrWhiteSpace(request.StoreCode))
            {
                return ValidationResult.Error("分店代码不能为空", "STORE_REQUIRED");
            }

            if (string.IsNullOrWhiteSpace(request.UserGuid))
            {
                return ValidationResult.Error("员工不能为空", "USER_REQUIRED");
            }

            if (request.StartDate == default || request.EndDate == default)
            {
                return ValidationResult.Error("请假日期不能为空", "DATE_REQUIRED");
            }

            if (request.StartDate.Date > request.EndDate.Date)
            {
                return ValidationResult.Error("结束日期不能早于开始日期", "INVALID_DATE_RANGE");
            }

            if (request.StartTime.HasValue && request.EndTime.HasValue && request.StartTime >= request.EndTime)
            {
                return ValidationResult.Error("请假结束时间必须晚于开始时间", "INVALID_TIME_RANGE");
            }

            var leaveType = NormalizeManagedLeaveType(request.LeaveType);
            if (leaveType is not "AnnualLeave" and not "SickLeave")
            {
                return ValidationResult.Error("管理端仅支持创建年假或病假", "INVALID_LEAVE_TYPE");
            }

            if (leaveType == "SickLeave" && string.IsNullOrWhiteSpace(request.AttachmentUrl))
            {
                return ValidationResult.Error("病假必须上传附件", "ATTACHMENT_REQUIRED");
            }

            if (leaveType == "SickLeave" && !IsManagedLeaveAttachmentUrl(request.AttachmentUrl))
            {
                return ValidationResult.Error("病假附件地址无效", "INVALID_ATTACHMENT_URL");
            }

            return ValidationResult.OK();
        }

        /// <summary>
        /// 本人请假：分店必填、日期先后、时段先后、类型只认年假 / 病假；附件可不传（移动端病假暂不上传），
        /// 但传了就必须是考勤请假附件目录下的地址，防止把任意外链当作证明存进来。
        /// </summary>
        private static ValidationResult ValidateSelfLeaveRequest(CreateAttendanceLeaveRequestDto request)
        {
            if (string.IsNullOrWhiteSpace(request.StoreCode))
            {
                return ValidationResult.Error("分店代码不能为空", "STORE_REQUIRED");
            }

            // 带薪病假的日期以所选排班为准，不要求客户端传日期。
            var isPaidSick = NormalizeManagedLeaveType(request.LeaveType) == PaidSickLeaveType;
            if (!isPaidSick && (request.StartDate == default || request.EndDate == default))
            {
                return ValidationResult.Error("请假日期不能为空", "DATE_REQUIRED");
            }

            if (!isPaidSick && request.StartDate.Date > request.EndDate.Date)
            {
                return ValidationResult.Error("结束日期不能早于开始日期", "INVALID_DATE_RANGE");
            }

            if (request.StartTime.HasValue && request.EndTime.HasValue && request.StartTime >= request.EndTime)
            {
                return ValidationResult.Error("请假结束时间必须晚于开始时间", "INVALID_TIME_RANGE");
            }

            var leaveType = NormalizeManagedLeaveType(request.LeaveType);
            if (leaveType is not "AnnualLeave" and not "SickLeave" && !IsPaidLeaveType(leaveType))
            {
                return ValidationResult.Error("请假类型无效", "INVALID_LEAVE_TYPE");
            }

            // 带薪假的附件在 ValidatePaidLeaveAsync 里按本人目录校验。
            if (!IsPaidLeaveType(leaveType)
                && CollectAttachmentUrls(request).Any(item => !IsManagedLeaveAttachmentUrl(item)))
            {
                return ValidationResult.Error("请假附件地址无效", "INVALID_ATTACHMENT_URL");
            }

            return ValidationResult.OK();
        }

        private static List<string> NormalizeStoreCodes(IEnumerable<string>? storeCodes)
        {
            return (storeCodes ?? Enumerable.Empty<string>())
                .Select(item => item.Trim())
                .Where(item => !string.IsNullOrWhiteSpace(item))
                .Distinct(StringComparer.OrdinalIgnoreCase)
                .ToList();
        }

        private static void ApplyHolidayValues(
            AttendanceStoreHoliday model,
            string holidayName,
            string businessStatus,
            TimeSpan? openTime,
            TimeSpan? closeTime,
            bool isPaidHoliday,
            string? remark,
            DateTime updatedAt,
            string? updatedBy
        )
        {
            model.HolidayName = holidayName;
            model.BusinessStatus = businessStatus;
            model.OpenTime = openTime;
            model.CloseTime = closeTime;
            model.IsPaidHoliday = isPaidHoliday;
            model.Remark = remark;
            model.UpdatedAt = updatedAt;
            model.UpdatedBy = updatedBy;
        }

        private async Task<string> ResolveStoreTimeZoneAsync(string? storeCode, string? fallbackTimeZone)
        {
            // 客户端请求字段只为兼容旧 API 保留，考勤日界必须以门店配置或门店资料为准。
            var resolved = await ResolveStoreTimeZoneFromStoreAsync(storeCode);
            if (!string.IsNullOrWhiteSpace(resolved))
            {
                return resolved;
            }

            return DefaultStoreTimeZone;
        }

        private async Task<string?> ResolveStoreTimeZoneFromStoreAsync(string? storeCode)
        {
            var normalizedStoreCode = storeCode?.Trim();
            if (string.IsNullOrWhiteSpace(normalizedStoreCode))
            {
                return null;
            }

            var store = await _db.Queryable<Store>()
                .FirstAsync(item => !item.IsDeleted && item.StoreCode == normalizedStoreCode);
            return store == null ? null : ResolveStoreTimeZoneFromStore(store);
        }

        private string? ResolveStoreTimeZoneFromStore(Store store)
        {
            if (!string.IsNullOrWhiteSpace(store.TimeZoneId))
            {
                if (StoreTimeZonePolicy.TryNormalize(store.TimeZoneId, out var configuredTimeZone))
                {
                    return configuredTimeZone;
                }

                // 历史数据可能绕过 CRUD 写入；不能让无效配置覆盖既有的地址推导和 Sydney 默认值。
                _logger.LogWarning(
                    "门店 {StoreCode} 配置了不支持的考勤时区 {TimeZoneId}，将按门店资料回退推导",
                    store.StoreCode,
                    store.TimeZoneId);
            }

            var postcode = PublicHolidaySyncHelper.ExtractPostcodeFromAddress(store.Address);
            var jurisdiction = PublicHolidaySyncHelper.ResolveJurisdictionFromPostcode(postcode);
            if (jurisdiction == "QLD")
            {
                return "Australia/Brisbane";
            }

            if (jurisdiction == "NSW")
            {
                return DefaultStoreTimeZone;
            }

            var storeText = $"{store.StoreCode} {store.StoreName} {store.Address}".ToUpperInvariant();
            if (storeText.Contains("BRI") || storeText.Contains("BRISBANE") || storeText.Contains("QLD") || storeText.Contains("QUEENSLAND"))
            {
                return "Australia/Brisbane";
            }

            if (storeText.Contains("MEL") || storeText.Contains("MELBOURNE") || storeText.Contains("VIC") || storeText.Contains("VICTORIA"))
            {
                return "Australia/Melbourne";
            }

            if (storeText.Contains("SYD") || storeText.Contains("SYDNEY") || storeText.Contains("NSW") || storeText.Contains("NEW SOUTH WALES"))
            {
                return DefaultStoreTimeZone;
            }

            return null;
        }

        private static string? NormalizeOptional(string? value, int maxLength)
        {
            var normalized = value?.Trim();
            if (string.IsNullOrWhiteSpace(normalized))
            {
                return null;
            }

            return normalized.Length > maxLength ? normalized[..maxLength] : normalized;
        }

        private static DateTime? NormalizeUtc(DateTime? value)
        {
            return value.HasValue ? DateTime.SpecifyKind(value.Value, DateTimeKind.Utc) : null;
        }

        private static DateTime ConvertUtcToStoreLocal(DateTime utc, string storeTimeZone)
        {
            try
            {
                var timezone = TimeZoneInfo.FindSystemTimeZoneById(storeTimeZone);
                return TimeZoneInfo.ConvertTimeFromUtc(DateTime.SpecifyKind(utc, DateTimeKind.Utc), timezone);
            }
            catch (TimeZoneNotFoundException)
            {
                var timezone = TimeZoneInfo.FindSystemTimeZoneById(DefaultStoreTimeZone);
                return TimeZoneInfo.ConvertTimeFromUtc(DateTime.SpecifyKind(utc, DateTimeKind.Utc), timezone);
            }
            catch (InvalidTimeZoneException)
            {
                var timezone = TimeZoneInfo.FindSystemTimeZoneById(DefaultStoreTimeZone);
                return TimeZoneInfo.ConvertTimeFromUtc(DateTime.SpecifyKind(utc, DateTimeKind.Utc), timezone);
            }
        }

        private static DateTime ConvertStoreLocalToUtc(DateTime local, string storeTimeZone)
        {
            var localUnspecified = DateTime.SpecifyKind(local, DateTimeKind.Unspecified);
            try
            {
                var timezone = TimeZoneInfo.FindSystemTimeZoneById(storeTimeZone);
                return TimeZoneInfo.ConvertTimeToUtc(localUnspecified, timezone);
            }
            catch (TimeZoneNotFoundException)
            {
                var timezone = TimeZoneInfo.FindSystemTimeZoneById(DefaultStoreTimeZone);
                return TimeZoneInfo.ConvertTimeToUtc(localUnspecified, timezone);
            }
            catch (InvalidTimeZoneException)
            {
                var timezone = TimeZoneInfo.FindSystemTimeZoneById(DefaultStoreTimeZone);
                return TimeZoneInfo.ConvertTimeToUtc(localUnspecified, timezone);
            }
        }

        private static string NormalizePunchType(string? punchType) =>
            punchType?.Trim().Equals("ClockOut", StringComparison.OrdinalIgnoreCase) == true
                ? "ClockOut"
                : "ClockIn";

        private static string NormalizeScheduleStatus(string? status, string defaultStatus)
        {
            var normalized = status?.Trim();
            return normalized switch
            {
                "Draft" or "Active" or "Cancelled" => normalized,
                _ => defaultStatus,
            };
        }

        private static string NormalizeBusinessStatus(string? status)
        {
            var normalized = status?.Trim();
            return normalized is "Closed" or "Partial" ? normalized : "Open";
        }

        private static string NormalizeManagedLeaveType(string? leaveType)
        {
            var normalized = leaveType?.Trim();
            return normalized switch
            {
                "AnnualLeave" => "AnnualLeave",
                "SickLeave" => "SickLeave",
                PaidSickLeaveType => PaidSickLeaveType,
                PaidAnnualLeaveType => PaidAnnualLeaveType,
                AnnualCashOutLeaveType => AnnualCashOutLeaveType,
                _ => normalized ?? string.Empty,
            };
        }

        private static bool IsManagedLeaveAttachmentUrl(string? attachmentUrl)
        {
            if (!Uri.TryCreate(attachmentUrl?.Trim(), UriKind.Absolute, out var uri))
            {
                return false;
            }

            return uri.AbsolutePath.Contains(
                "/attendance/leave-attachments/",
                StringComparison.OrdinalIgnoreCase
            );
        }

        private static string SanitizeFileName(string fileName)
        {
            var extension = Path.GetExtension(fileName);
            var extensionChars = extension
                .Where(ch => char.IsLetterOrDigit(ch) || ch == '.')
                .ToArray();
            var safeExtension = new string(extensionChars);
            var safeBaseName = new string(
                Path.GetFileNameWithoutExtension(fileName)
                    .Select(ch => char.IsLetterOrDigit(ch) ? ch : '-')
                    .ToArray()
            );

            while (safeBaseName.Contains("--", StringComparison.Ordinal))
            {
                safeBaseName = safeBaseName.Replace("--", "-", StringComparison.Ordinal);
            }

            safeBaseName = safeBaseName.Trim('-');
            if (string.IsNullOrWhiteSpace(safeBaseName))
            {
                safeBaseName = "attachment";
            }

            return $"{safeBaseName}{safeExtension}";
        }

        private static DateTime GetWeekStart(DateTime date)
        {
            var diff = ((int)date.DayOfWeek + 6) % 7;
            return date.Date.AddDays(-diff);
        }

        /// <summary>
        /// 读取当前不可变档案版本与关联门店班次。任何资料缺失都会成为提醒，绝不回写或阻断排班/打卡。
        /// </summary>
        private async Task<MinorEmploymentComplianceEvaluationDto?> EvaluateMinorEmploymentAsync(
            string userGuid,
            AttendanceSchedule? changedSchedule = null,
            AttendancePunch? newPunch = null,
            DateTime? referenceDate = null)
        {
            try
            {
                return await EvaluateMinorEmploymentCoreAsync(userGuid, changedSchedule, newPunch, referenceDate);
            }
            catch (Exception exception)
            {
                // 合规资料反序列化、迁移或规则计算故障只能降级为无结果，绝不能把已保存的排班/打卡变成失败响应。
                _logger.LogWarning(exception, "未成年用工提醒计算失败；核心考勤动作已保留。用户 {UserGuid}", userGuid);
                return null;
            }
        }

        private async Task<MinorEmploymentComplianceEvaluationDto?> EvaluateMinorEmploymentCoreAsync(
            string userGuid,
            AttendanceSchedule? changedSchedule,
            AttendancePunch? newPunch,
            DateTime? referenceDate)
        {
            var profileRow = await _db.Queryable<EmployeeMinorCompliance>()
                .Where(item => !item.IsDeleted && item.UserGUID == userGuid)
                .OrderBy(item => item.Version, OrderByType.Desc)
                .FirstAsync();
            if (profileRow == null)
            {
                var birthday = await _db.Queryable<EmployeeProfile>().Where(item => !item.IsDeleted && item.UserGUID == userGuid).Select(item => item.Birthday).FirstAsync();
                var reference = referenceDate ?? changedSchedule?.WorkDate ?? newPunch?.WorkDate ?? DateTime.Today;
                // 已满 16 岁（MinorAgeLimit）不在未成年合规范围，不再提示「未找到合规档案」。
                if (birthday.HasValue && birthday.Value.AddYears(MinorEmploymentComplianceCalculator.MinorAgeLimit) <= reference) return null;
                return MapMinorEvaluation(MinorEmploymentComplianceCalculator.Evaluate(new()
                {
                    WorkItems = changedSchedule == null ? [] : [ToMinorWorkItem(changedSchedule)],
                }));
            }

            var school = DeserializeMinor<EmployeeMinorSchoolCalendarDto>(profileRow.SchoolCalendarJson);
            var otherWork = DeserializeMinor<EmployeeMinorOtherWorkDto>(profileRow.OtherWorkJson);
            var commute = DeserializeMinor<EmployeeMinorCommuteDto>(profileRow.CommuteJson);
            var relatedStores = await GetRelatedStoreCodesAsync(userGuid);
            var anchorDate = referenceDate ?? changedSchedule?.WorkDate ?? newPunch?.WorkDate ?? DateTime.Today;
            var sunday = anchorDate.Date.AddDays(-(int)anchorDate.DayOfWeek);
            var weekEnd = sunday.AddDays(7);
            // 多取目标周前后各一天，仅供跨周的同雇主 12 小时间隔判断；周累计仍严格以 sunday..weekEnd 计算。
            var boundaryStart = sunday.AddDays(-1);
            var boundaryEnd = weekEnd.AddDays(1);
            var schedules = await _db.Queryable<AttendanceSchedule>()
                .Where(item => !item.IsDeleted && item.UserGuid == userGuid
                    && relatedStores.Contains(item.StoreCode)
                    && item.Status != "Cancelled"
                    && item.WorkDate >= boundaryStart && item.WorkDate < boundaryEnd)
                .ToListAsync();
            if (changedSchedule != null)
            {
                schedules.RemoveAll(item => !string.IsNullOrWhiteSpace(changedSchedule.ScheduleGuid)
                    && item.ScheduleGuid == changedSchedule.ScheduleGuid);
                schedules.Add(changedSchedule);
            }

            var items = schedules.Select(ToMinorWorkItem).ToList();
            if (otherWork?.PlannedIntervals != null)
            {
                foreach (var interval in otherWork.PlannedIntervals.Where(interval => IntervalTouchesWindow(interval, boundaryStart, boundaryEnd, school?.TimeZoneId)))
                    AddExternalWorkItem(items, interval, school?.TimeZoneId);
            }
            var actualWork = await BuildActualWorkItemsAsync(userGuid, relatedStores, boundaryStart, boundaryEnd, newPunch);
            if (actualWork.Count > 0)
            {
                // 已完成的实际段替换对应计划；进行中段拆成“已工作 + 同一排班剩余预测”，避免漏掉尚未发生的尾段。
                var ongoingTailPlans = new List<MinorEmploymentWorkItem>();
                foreach (var actual in actualWork.Where(item => item.IsOngoing && !string.IsNullOrWhiteSpace(item.ScheduleGuid)))
                {
                    var scheduled = items.FirstOrDefault(item => string.Equals(item.EmployerId, "HB", StringComparison.OrdinalIgnoreCase)
                        && string.Equals(item.ScheduleGuid, actual.ScheduleGuid, StringComparison.OrdinalIgnoreCase));
                    if (scheduled != null && actual.EndLocal < scheduled.EndLocal)
                        ongoingTailPlans.Add(new MinorEmploymentWorkItem
                        {
                            EmployerId = "HB", ScheduleGuid = scheduled.ScheduleGuid, WorkDate = scheduled.WorkDate,
                            StartLocal = actual.EndLocal, EndLocal = scheduled.EndLocal, IsTimeKnown = true,
                        });
                }
                items.RemoveAll(item => string.Equals(item.EmployerId, "HB", StringComparison.OrdinalIgnoreCase)
                    && actualWork.Any(actual => !string.IsNullOrWhiteSpace(actual.ScheduleGuid)
                        ? string.Equals(item.ScheduleGuid, actual.ScheduleGuid, StringComparison.OrdinalIgnoreCase)
                        : item.StartLocal < actual.EndLocal && item.EndLocal > actual.StartLocal));
                items.AddRange(actualWork);
                items.AddRange(ongoingTailPlans);
            }
            if (otherWork?.ActualIntervals?.Count > 0)
            {
                // 外部实际申报只取目标窗口并替换时间重叠的计划，避免与未来或下月计划重复累计。
                foreach (var interval in otherWork.ActualIntervals.Where(interval => IntervalTouchesWindow(interval, boundaryStart, boundaryEnd, school?.TimeZoneId)))
                {
                    var actual = ToExternalWorkItem(interval, school?.TimeZoneId, "external:actual");
                    if (actual == null) continue;
                    items.RemoveAll(item => item.EmployerId?.StartsWith("external", StringComparison.OrdinalIgnoreCase) == true
                        && item.StartLocal < actual.EndLocal && item.EndLocal > actual.StartLocal);
                    items.Add(actual);
                }
            }
            else if (otherWork?.HasOtherWork == true && otherWork.Employers.Count > 0 && otherWork.PlannedIntervals.Count == 0)
            {
                foreach (var employer in otherWork.Employers)
                    foreach (var day in Enumerable.Range(0, 7).Select(offset => sunday.AddDays(offset)))
                        if (employer.WeeklyHours.TryGetValue(day.DayOfWeek, out var hours) && hours > 0)
                            items.Add(new MinorEmploymentWorkItem { EmployerId = $"external:weekly:{employer.CompanyName ?? employer.TradingName ?? "unknown"}", WorkDate = day, StartLocal = day, EndLocal = day.AddMinutes((double)hours * 60), ActualWorkedMinutes = (int)Math.Round(hours * 60m), IsTimeKnown = false });
            }

            var input = new MinorEmploymentComplianceInput
            {
                Profile = new MinorEmploymentProfile
                {
                    DateOfBirth = profileRow.DateOfBirth,
                    WorkState = profileRow.StateCode,
                    IsQldSchoolAgedChild = ResolveQldSchoolAgedChild(profileRow, anchorDate),
                    ConsentStatus = profileRow.GuardianSignedAtUtc.HasValue ? "Signed" : profileRow.Status,
                    ReviewStatus = profileRow.Status,
                    AwardCode = null,
                    ExternalWorkKnown = otherWork is not { HoursUnknown: true }
                        && (otherWork is not { HasOtherWork: true }
                            || otherWork.PlannedIntervals.Count > 0 || otherWork.ActualIntervals.Count > 0 || otherWork.Employers.Any(item => item.WeeklyHours.Count > 0)),
                    CommuteFromSchoolMinutes = commute?.AfterSchoolToStoreMinutes,
                    HomewardMinutes = commute?.HomewardMinutes,
                    LatestTransportLocalTime = ParseMinorTime(commute?.LatestTransportLocalTime),
                    LatestWorkEndLocalTime = ParseMinorTime(commute?.LatestWorkEndLocalTime),
                    RequiredSchoolDays = BuildSchoolDays(school, boundaryStart, boundaryEnd),
                },
                AssessmentDate = anchorDate,
                TargetWeekStart = sunday,
                WorkItems = items,
            };
            return MapMinorEvaluation(MinorEmploymentComplianceCalculator.Evaluate(input));
        }

        private async Task<List<MinorEmploymentWorkItem>> BuildActualWorkItemsAsync(
            string userGuid, IReadOnlyCollection<string> stores, DateTime from, DateTime to, AttendancePunch? newPunch)
        {
            var loaded = stores.Count == 0
                ? new List<AttendancePunch>()
                : await LoadWorkTimePunchesAsync(_db, new[] { userGuid }, stores, from, to);
            // 店长改过的时间点只算改后的那个，被顶替的原卡不能再算一遍。
            var replacedGuids = loaded.Where(item => item.SupersedesPunchGuid != null)
                .Select(item => item.SupersedesPunchGuid!).ToHashSet(StringComparer.OrdinalIgnoreCase);
            var punches = loaded.Where(item => !replacedGuids.Contains(item.PunchGuid)).ToList();
            if (newPunch != null && !punches.Any(item => item.PunchGuid == newPunch.PunchGuid)) punches.Add(newPunch);
            var results = new List<MinorEmploymentWorkItem>();
            foreach (var group in punches.GroupBy(item => item.StoreCode, StringComparer.OrdinalIgnoreCase))
            {
                AttendancePunch? clockIn = null;
                foreach (var punch in group.OrderBy(item => item.PunchTimeUtc))
                {
                    if (punch.PunchType.Equals("ClockIn", StringComparison.OrdinalIgnoreCase)) { clockIn = punch; continue; }
                    if (!punch.PunchType.Equals("ClockOut", StringComparison.OrdinalIgnoreCase) || clockIn == null || punch.PunchTimeUtc <= clockIn.PunchTimeUtc) continue;
                    results.Add(new MinorEmploymentWorkItem { EmployerId = "HB", ScheduleGuid = clockIn.ScheduleGuid, WorkDate = clockIn.WorkDate, StartLocal = clockIn.PunchTimeLocal, EndLocal = punch.PunchTimeLocal, ActualWorkedMinutes = (int)Math.Round((punch.PunchTimeUtc - clockIn.PunchTimeUtc).TotalMinutes), IsActual = true });
                    clockIn = null;
                }
                // 未下班班段要按门店时区计到现在；ClockIn/ClockOut 之间的间隔天然不计为工作时间。
                if (clockIn != null)
                {
                    var nowLocal = ConvertUtcToStoreLocal(_timeProvider.GetUtcNow().UtcDateTime, string.IsNullOrWhiteSpace(clockIn.StoreTimeZone) ? DefaultStoreTimeZone : clockIn.StoreTimeZone);
                    if (nowLocal > clockIn.PunchTimeLocal)
                        results.Add(new MinorEmploymentWorkItem { EmployerId = "HB", ScheduleGuid = clockIn.ScheduleGuid, WorkDate = clockIn.WorkDate, StartLocal = clockIn.PunchTimeLocal, EndLocal = nowLocal, ActualWorkedMinutes = (int)Math.Round((nowLocal - clockIn.PunchTimeLocal).TotalMinutes), IsActual = true, IsOngoing = true });
                }
            }
            return results;
        }

        private static MinorEmploymentWorkItem ToMinorWorkItem(AttendanceSchedule item) => new()
        { EmployerId = "HB", ScheduleGuid = item.ScheduleGuid, WorkDate = item.WorkDate, StartLocal = item.WorkDate.Date.Add(item.StartTime), EndLocal = item.WorkDate.Date.Add(item.EndTime) };
        private static void AddExternalWorkItem(List<MinorEmploymentWorkItem> items, EmployeeMinorWorkIntervalDto interval, string? timezone)
        {
            var item = ToExternalWorkItem(interval, timezone, "external:planned");
            if (item != null) items.Add(item);
        }
        private static MinorEmploymentWorkItem? ToExternalWorkItem(EmployeeMinorWorkIntervalDto interval, string? timezone, string employerId)
        {
            if (interval.EndUtc <= interval.StartUtc) return null;
            var zone = string.IsNullOrWhiteSpace(timezone) ? "Australia/Brisbane" : timezone;
            var local = ConvertUtcToStoreLocal(interval.StartUtc, zone);
            var end = ConvertUtcToStoreLocal(interval.EndUtc, zone);
            return new MinorEmploymentWorkItem { EmployerId = employerId, WorkDate = local.Date, StartLocal = local, EndLocal = end, ActualWorkedMinutes = interval.Hours > 0 ? (int)Math.Round(interval.Hours * 60m) : null, IsActual = employerId.EndsWith("actual", StringComparison.Ordinal) };
        }
        private static bool IntervalTouchesWindow(EmployeeMinorWorkIntervalDto interval, DateTime from, DateTime to, string? timezone)
        {
            var zone = string.IsNullOrWhiteSpace(timezone) ? "Australia/Brisbane" : timezone;
            var localStart = ConvertUtcToStoreLocal(interval.StartUtc, zone);
            var localEnd = ConvertUtcToStoreLocal(interval.EndUtc, zone);
            return localEnd > from && localStart < to;
        }
        private static bool? ResolveQldSchoolAgedChild(EmployeeMinorCompliance profile, DateTime anchorDate)
        {
            if (!string.Equals(profile.StateCode, "QLD", StringComparison.OrdinalIgnoreCase)) return null;
            // 评估日已满 16 岁、已完成 Year 10 或有已核验豁免时，不能把 QLD 学龄儿童数值限额套用到该员工。
            // 其余未满 16 岁且档案明确要求入学时才启用 4/8/12/38 小时提醒；资料不足则返回未知。
            if (!profile.DateOfBirth.HasValue) return null;
            if (profile.DateOfBirth.Value.Date.AddYears(16) <= anchorDate.Date) return false;
            if (profile.CompletedYear10 == true || profile.EducationExemptionVerified == true) return false;
            return profile.RequiredToBeEnrolled == true ? true : null;
        }
        private static Dictionary<DateTime, MinorEmploymentSchoolDay> BuildSchoolDays(EmployeeMinorSchoolCalendarDto? school, DateTime from, DateTime to)
        {
            var days = new Dictionary<DateTime, MinorEmploymentSchoolDay>();
            if (school == null) return days;
            for (var day = from.Date; day < to.Date; day = day.AddDays(1))
            {
                var excluded = school.Holidays.Concat(school.PupilFreeDays).Any(range => range.StartDate.Date <= day && range.EndDate.Date >= day);
                var attendance = school.WeeklySchedule.FirstOrDefault(item => item.DayOfWeek == day.DayOfWeek && item.MustAttend);
                if (excluded) { days[day] = new() { IsRequired = false }; continue; }
                if (attendance != null) { days[day] = new() { IsRequired = true, Start = ParseMinorTime(attendance.StartLocalTime), End = ParseMinorTime(attendance.EndLocalTime) }; continue; }
                if (day.DayOfWeek is DayOfWeek.Saturday or DayOfWeek.Sunday) { days[day] = new() { IsRequired = false }; continue; }
                var inTerm = school.TermRanges.Any(range => range.StartDate.Date <= day && range.EndDate.Date >= day);
                if (!inTerm) continue;
                // 学期内工作日没有具体周课表时仍保留“学校日”状态，但不虚构上下课时间。
                days[day] = new() { IsRequired = true };
            }
            return days;
        }
        private static TimeSpan? ParseMinorTime(string? value) => TimeSpan.TryParse(value, out var result) ? result : null;
        private static T? DeserializeMinor<T>(string? json) where T : class => string.IsNullOrWhiteSpace(json) || json == "null" ? null : JsonSerializer.Deserialize<T>(json, new JsonSerializerOptions(JsonSerializerDefaults.Web));
        private static MinorEmploymentComplianceEvaluationDto MapMinorEvaluation(MinorEmploymentComplianceEvaluation evaluation) => new()
        {
            Findings = evaluation.Findings.Select(item => new MinorEmploymentComplianceFindingDto { RuleId = item.RuleId, Severity = item.Severity, Message = item.Message, WorkDate = item.WorkDate, ActualMinutes = item.ActualMinutes, LimitMinutes = item.LimitMinutes, RuleCategory = item.RuleCategory, SourceUrl = item.SourceUrl }).ToList(),
        };
        private async Task RecordMinorEmploymentEvaluationAsync(string userGuid, string storeCode, string? scheduleGuid, string trigger, MinorEmploymentComplianceEvaluationDto evaluation)
        {
            // 提醒审计或待办记录失败不能撤销已成功的排班、发布和真实打卡。
            await RecordMinorEmploymentReminderAsync(userGuid, storeCode, scheduleGuid, trigger, evaluation);
            try
            {
                var profile = await _db.Queryable<EmployeeMinorCompliance>().Where(item => !item.IsDeleted && item.UserGUID == userGuid).OrderBy(item => item.Version, OrderByType.Desc).FirstAsync();
                if (profile == null) return;
                await _db.Insertable(new EmployeeMinorComplianceAudit { ComplianceId = profile.Id, Action = trigger, ActorUserGuid = _currentUserService.GetCurrentUserGuid(), ActorLabel = _currentUserService.GetCurrentUsername(), MetadataJson = JsonSerializer.Serialize(new { count = evaluation.Findings.Count, ruleIds = evaluation.Findings.Select(item => item.RuleId).Distinct().Take(20).ToArray() }, new JsonSerializerOptions(JsonSerializerDefaults.Web)) }).ExecuteCommandAsync();
            }
            catch (Exception exception)
            {
                _logger.LogWarning(exception, "未成年用工评估审计失败；核心考勤动作已保留。用户 {UserGuid}，触发 {Trigger}", userGuid, trigger);
            }
        }

        private async Task RecordMinorEmploymentReminderAsync(string userGuid, string storeCode, string? scheduleGuid, string trigger, MinorEmploymentComplianceEvaluationDto evaluation)
        {
            try
            {
                await MinorEmploymentReminderService.RecordAsync(_db, userGuid, storeCode, scheduleGuid, trigger, evaluation, _currentUserService.GetCurrentUsername());
            }
            catch (Exception exception)
            {
                _logger.LogWarning(exception, "未成年用工提醒待办记录失败；核心考勤动作已保留。用户 {UserGuid}，触发 {Trigger}", userGuid, trigger);
            }
        }

        private static AttendanceScheduleDto ToDto(AttendanceSchedule item, string? currentUserGuid = null) => new()
        {
            ScheduleGuid = item.ScheduleGuid,
            StoreCode = item.StoreCode,
            UserGuid = item.UserGuid,
            IsMine = !string.IsNullOrWhiteSpace(currentUserGuid)
                && item.UserGuid.Equals(currentUserGuid, StringComparison.OrdinalIgnoreCase),
            WorkDate = item.WorkDate,
            StartTime = item.StartTime,
            EndTime = item.EndTime,
            Status = item.Status,
            Remark = item.Remark,
            MealBreakCount = item.MealBreakCount,
            EffectiveMealBreakCount = AttendanceMealBreakRules.EffectiveCount(
                item.MealBreakCount,
                item.StartTime,
                item.EndTime),
        };

        private static AttendanceAvailabilityDto ToDto(AttendanceAvailability item) => new()
        {
            AvailabilityGuid = item.AvailabilityGuid,
            StoreCode = item.StoreCode,
            UserGuid = item.UserGuid,
            WeekStartDate = item.WeekStartDate,
            AvailableDate = item.AvailableDate,
            StartTime = item.StartTime,
            EndTime = item.EndTime,
            IsUnavailable = item.IsUnavailable,
            Status = item.Status,
            Remark = item.Remark,
        };

        private static AttendancePunchDto ToDto(
            AttendancePunch item,
            string? employeeName = null,
            string? storeName = null,
            DateTime? serverTimeUtc = null) => new()
            {
                PunchGuid = item.PunchGuid,
                ScheduleGuid = item.ScheduleGuid,
                StoreCode = item.StoreCode,
                UserGuid = item.UserGuid,
                WorkDate = item.WorkDate,
                StoreTimeZone = item.StoreTimeZone,
                PunchType = item.PunchType,
                PunchTimeUtc = item.PunchTimeUtc,
                PunchTimeLocal = item.PunchTimeLocal,
                Status = item.Status,
                DeviceId = item.DeviceId,
                LocationLatitude = item.LocationLatitude,
                LocationLongitude = item.LocationLongitude,
                LocationAccuracy = item.LocationAccuracyMeters,
                LocationPermissionStatus = item.LocationPermissionStatus,
                LocationCapturedAtUtc = item.LocationCapturedAtUtc,
                Source = item.Source,
                QrTokenId = item.QrTokenId,
                PosDeviceCode = item.PosDeviceCode,
                SigningKeyId = item.SigningKeyId,
                SupersedesPunchGuid = item.SupersedesPunchGuid,
                AdjustmentGuid = item.AdjustmentGuid,
                IsSystemAutoClockOut = item.IsSystemAutoClockOut,
                IsWorkTimeOnly = IsWorkTimePunch(item.PunchGuid, item.AdjustmentGuid),
                EmployeeName = employeeName,
                StoreName = storeName,
                ServerTimeUtc = serverTimeUtc,
                Remark = item.Remark,
            };

        private static AttendanceLocationSampleDto ToDto(AttendanceLocationSample item) => new()
        {
            SampleGuid = item.SampleGuid,
            UserGuid = item.UserGuid,
            StoreCode = item.StoreCode,
            HardwareId = item.HardwareId,
            SystemDeviceNumber = item.SystemDeviceNumber,
            DeviceSystem = item.DeviceSystem,
            EventType = item.EventType,
            LocationLatitude = item.LocationLatitude,
            LocationLongitude = item.LocationLongitude,
            LocationAccuracy = item.LocationAccuracyMeters,
            LocationPermissionStatus = item.LocationPermissionStatus,
            LocationCapturedAtUtc = item.LocationCapturedAtUtc,
            CreatedAt = item.CreatedAt,
        };

        private static AttendanceApprovalDto ToDto(AttendanceApproval item) => new()
        {
            ApprovalGuid = item.ApprovalGuid,
            SourceType = item.SourceType,
            SourceGuid = item.SourceGuid,
            StoreCode = item.StoreCode,
            ApplicantUserGuid = item.ApplicantUserGuid,
            ReviewerUserGuid = item.ReviewerUserGuid,
            Title = item.SourceType,
            ReviewStatus = item.ReviewStatus,
            ReviewRemark = item.ReviewRemark,
            ReviewedAt = item.ReviewedAt,
            CreatedAt = item.CreatedAt,
            CandidateOvertimeMinutes = item.CandidateOvertimeMinutes,
            ApprovedOvertimeMinutes = item.ApprovedOvertimeMinutes,
            IsSelfReview = item.IsSelfReview,
            IsManagerCreated = item.IsManagerCreated,
            RejectedScanAtUtc = item.RejectedScanAtUtc,
            MakeupWeekStart = item.MakeupWeekStart,
            MakeupMinutes = item.MakeupMinutes,
        };

        private static AttendancePunchAdjustmentDto ToDto(
            AttendancePunchAdjustment item,
            AttendancePunch? originalPunch = null) => new()
        {
            AdjustmentGuid = item.AdjustmentGuid,
            StoreCode = item.StoreCode,
            UserGuid = item.UserGuid,
            ScheduleGuid = item.ScheduleGuid,
            OriginalPunchGuid = item.OriginalPunchGuid,
            OriginalPunchTimeLocal = originalPunch?.PunchTimeLocal,
            PunchType = item.PunchType,
            RequestedPunchTimeLocal = item.RequestedPunchTimeLocal,
            RequestedPunchTimeUtc = item.RequestedPunchTimeUtc,
            Reason = item.Reason,
            Status = item.Status,
            AppliedPunchGuid = item.AppliedPunchGuid,
            IsManagerSelfDirect = item.IsManagerSelfDirect,
            RequestedByUserGuid = item.RequestedByUserGuid,
            ReviewedByUserGuid = item.ReviewedByUserGuid,
            ReviewedAt = item.ReviewedAt,
            CreatedAt = item.CreatedAt,
        };

        private static AttendanceStoreHolidayDto ToDto(AttendanceStoreHoliday item) => new()
        {
            HolidayGuid = item.HolidayGuid,
            StoreCode = item.StoreCode,
            HolidayDate = item.HolidayDate,
            HolidayName = item.HolidayName,
            BusinessStatus = item.BusinessStatus,
            OpenTime = item.OpenTime,
            CloseTime = item.CloseTime,
            IsPaidHoliday = item.IsPaidHoliday,
            Remark = item.Remark,
        };

        private static AttendanceLeaveRequestDto ToDto(AttendanceLeaveRequest item) => new()
        {
            LeaveGuid = item.LeaveGuid,
            StoreCode = item.StoreCode,
            UserGuid = item.UserGuid,
            LeaveType = item.LeaveType,
            StartDate = item.StartDate,
            EndDate = item.EndDate,
            StartTime = item.StartTime,
            EndTime = item.EndTime,
            Reason = item.Reason,
            AttachmentUrl = item.AttachmentUrl,
            Status = item.Status,
            ReviewedBy = item.ReviewedBy,
            ReviewedAt = item.ReviewedAt,
            ReviewRemark = item.ReviewRemark,
            PaidHours = item.PaidHours,
            AttachmentUrls = ParseAttachmentUrls(item),
            ScheduleGuids = ParseJsonStringList(item.ScheduleGuids),
        };

        private async Task<AttendanceSettingsDto> ToSettingsDtoAsync(AttendanceSettings settings) =>
            ToDto(settings, (await LoadTimingRuleBookAsync(settings)).ResolveCompany(GetTimingRuleToday()));

        private static AttendanceSettingsDto ToDto(AttendanceSettings item, AttendanceTimingRules companyRules) => new()
        {
            LateGraceMinutes = companyRules.LateGraceMinutes,
            EarlyLeaveGraceMinutes = companyRules.EarlyLeaveGraceMinutes,
            AllowNoSchedulePunch = item.AllowNoSchedulePunch,
            RequireApprovalForLate = item.RequireApprovalForLate,
            RequireApprovalForEarlyLeave = item.RequireApprovalForEarlyLeave,
            RequireApprovalForNoSchedule = item.RequireApprovalForNoSchedule,
            RequireApprovalForDuplicate = item.RequireApprovalForDuplicate,
            EmployeeSegmentLimit = ResolveEmployeeSegmentLimit(item),
            ManagerSegmentLimit = ResolveManagerSegmentLimit(item),
            AutoClockOutAtMidnight = item.AutoClockOutAtMidnight,
            DefaultPeriodWeeks = item.DefaultPeriodWeeks == 2 ? 2 : 1,
            FortnightAnchorDate = (item.FortnightAnchorDate ?? DefaultFortnightAnchorDate).Date,
            PublicHolidayLookbackWeeks = item.PublicHolidayLookbackWeeks,
            PublicHolidayMinCount = item.PublicHolidayMinCount,
            SickLeaveSubmitDays = item.SickLeaveSubmitDays,
            AnnualLeaveLeadWeeks = item.AnnualLeaveLeadWeeks,
            AnnualLeaveMaxWeeks = item.AnnualLeaveMaxWeeks,
            AnnualCashOutLeadDays = item.AnnualCashOutLeadDays,
            AnnualCashOutMaxWeeks = item.AnnualCashOutMaxWeeks,
            BirthdayRemindDays = item.BirthdayRemindDays,
            OvertimeThresholdMinutes = item.OvertimeThresholdMinutes,
            NoShowApprovalEnabled = item.NoShowApprovalEnabled,
            NoShowGraceMinutes = item.NoShowGraceMinutes,
        };

        private sealed class StoreAccessResult
        {
            public bool Success { get; private init; }
            public string Message { get; private init; } = string.Empty;
            public string? ErrorCode { get; private init; }
            public List<string> StoreCodes { get; private init; } = new();
            public List<string> RelatedStoreCodes { get; private init; } = new();

            public static StoreAccessResult Allowed(
                List<string> storeCodes,
                List<string>? relatedStoreCodes = null) => new()
            {
                Success = true,
                StoreCodes = storeCodes,
                RelatedStoreCodes = relatedStoreCodes ?? storeCodes,
            };

            public static StoreAccessResult Forbidden(string message, string errorCode = "FORBIDDEN") => new()
            {
                Success = false,
                Message = message,
                ErrorCode = errorCode,
            };
        }

        private sealed record PunchAdjustmentContext(
            bool Success,
            string Message,
            string? ErrorCode,
            AttendanceSchedule? Schedule,
            AttendancePunch? ProposedPunch,
            string? OriginalPunchGuid,
            AttendancePunchAdjustmentPreviewDto? Preview)
        {
            public static PunchAdjustmentContext Error(string message, string? errorCode) =>
                new(false, message, errorCode, null, null, null, null);

            public static PunchAdjustmentContext OK(
                AttendanceSchedule schedule,
                AttendancePunch proposedPunch,
                string? originalPunchGuid,
                AttendancePunchAdjustmentPreviewDto preview) =>
                new(true, string.Empty, null, schedule, proposedPunch, originalPunchGuid, preview);
        }

        private sealed record PunchAdjustmentApplicationContext(
            bool Success,
            string Message,
            string? ErrorCode,
            AttendanceSchedule? Schedule,
            AttendancePunch? ProposedPunch)
        {
            public static PunchAdjustmentApplicationContext Error(
                string message,
                string? errorCode) =>
                new(false, message, errorCode, null, null);

            public static PunchAdjustmentApplicationContext OK(
                AttendanceSchedule schedule,
                AttendancePunch proposedPunch) =>
                new(true, string.Empty, null, schedule, proposedPunch);
        }

        /// <summary>排班失效时被系统取消、需要撤回待办通知的来源。</summary>
        private sealed record CancelledScheduleSources(
            IReadOnlyCollection<string> MealClaimGuids,
            IReadOnlyCollection<string> AdjustmentGuids)
        {
            public static CancelledScheduleSources Empty { get; } = new(
                Array.Empty<string>(),
                Array.Empty<string>());
        }

        private sealed class ValidationResult
        {
            public bool Success { get; private init; }
            public string Message { get; private init; } = string.Empty;
            public string? ErrorCode { get; private init; }

            public static ValidationResult OK() => new() { Success = true };
            public static ValidationResult Error(string message, string errorCode) => new()
            {
                Success = false,
                Message = message,
                ErrorCode = errorCode,
            };
        }
    }
}

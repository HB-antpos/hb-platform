using BlazorApp.Api.Interfaces;
using BlazorApp.Api.Interfaces.React;
using BlazorApp.Shared.Constants;
using BlazorApp.Shared.DTOs;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace BlazorApp.Api.Controllers.React
{
    [ApiController]
    [Route("api/react/v1/attendance")]
    [Authorize]
    public class ReactAttendanceController : ControllerBase
    {
        private readonly IAttendanceReactService _service;
        private readonly IAttendancePublicHolidaySyncService _holidaySyncService;

        public ReactAttendanceController(
            IAttendanceReactService service,
            IAttendancePublicHolidaySyncService holidaySyncService
        )
        {
            _service = service;
            _holidaySyncService = holidaySyncService;
        }

        [HttpGet("schedules")]
        [Authorize(Policy = Permissions.Attendance.Schedule.ViewStore)]
        public async Task<IActionResult> GetSchedules([FromQuery] AttendanceScheduleQueryDto query) =>
            Ok(await _service.GetSchedulesAsync(query));

        [HttpGet("schedules/week")]
        [Authorize(Policy = Permissions.Attendance.Schedule.ViewStore)]
        public async Task<IActionResult> GetWeekSchedules([FromQuery] AttendanceScheduleQueryDto query) =>
            Ok(await _service.GetWeekSchedulesAsync(query));

        [HttpGet("records")]
        [Authorize(Policy = Permissions.Attendance.Punch.ViewManagedStore)]
        public async Task<IActionResult> GetAttendanceRecords(
            [FromQuery] AttendanceScheduleQueryDto query) =>
            Ok(await _service.GetAttendanceRecordsAsync(query));

        [HttpPost("schedules/compliance-preview")]
        [Authorize(Policy = Permissions.Attendance.Schedule.EditManagedStore)]
        public async Task<IActionResult> PreviewMinorEmploymentCompliance([FromBody] CreateAttendanceScheduleDto request) =>
            Ok(await _service.PreviewMinorEmploymentComplianceAsync(request));

        [HttpPost("schedules")]
        [Authorize(Policy = Permissions.Attendance.Schedule.EditManagedStore)]
        public async Task<IActionResult> CreateSchedule([FromBody] CreateAttendanceScheduleDto request) =>
            Ok(await _service.CreateScheduleAsync(request));

        [HttpPut("schedules/{scheduleGuid}")]
        [Authorize(Policy = Permissions.Attendance.Schedule.EditManagedStore)]
        public async Task<IActionResult> UpdateSchedule(
            string scheduleGuid,
            [FromBody] UpdateAttendanceScheduleDto request
        ) => Ok(await _service.UpdateScheduleAsync(scheduleGuid, request));

        [HttpPost("schedules/publish-week")]
        [Authorize(Policy = Permissions.Attendance.Schedule.EditManagedStore)]
        public async Task<IActionResult> PublishWeek([FromBody] PublishAttendanceWeekDto request) =>
            Ok(await _service.PublishWeekAsync(request));

        [HttpPost("schedules/copy-week")]
        [Authorize(Policy = Permissions.Attendance.Schedule.EditManagedStore)]
        public async Task<IActionResult> CopyScheduleWeek([FromBody] CopyAttendanceScheduleWeekDto request) =>
            Ok(await _service.CopyScheduleWeekAsync(request));

        [HttpDelete("schedules/{scheduleGuid}")]
        [Authorize(Policy = Permissions.Attendance.Schedule.EditManagedStore)]
        public async Task<IActionResult> DeleteSchedule(string scheduleGuid) =>
            Ok(await _service.DeleteScheduleAsync(scheduleGuid));

        // 软删除的排班列表与找回；恢复后重新对账派生审批。
        [HttpGet("schedules/deleted")]
        [Authorize(Policy = Permissions.Attendance.Schedule.EditManagedStore)]
        public async Task<IActionResult> GetDeletedSchedules([FromQuery] AttendanceScheduleQueryDto query) =>
            Ok(await _service.GetDeletedSchedulesAsync(query));

        [HttpPost("schedules/{scheduleGuid}/restore")]
        [Authorize(Policy = Permissions.Attendance.Schedule.EditManagedStore)]
        public async Task<IActionResult> RestoreSchedule(string scheduleGuid) =>
            Ok(await _service.RestoreScheduleAsync(scheduleGuid));

        [HttpGet("my/today")]
        [Authorize(Policy = Permissions.Attendance.Schedule.ViewSelf)]
        public async Task<IActionResult> GetMyToday(
            [FromQuery] string? storeCode = null,
            [FromQuery] DateTime? workDate = null
        ) => Ok(await _service.GetMyTodayAsync(workDate, storeCode));

        [HttpGet("my/week")]
        [Authorize(Policy = Permissions.Attendance.Schedule.ViewSelf)]
        public async Task<IActionResult> GetMyWeek(
            [FromQuery] DateTime? weekStartDate = null,
            [FromQuery] string? storeCode = null
        ) => Ok(await _service.GetMyWeekAsync(weekStartDate, storeCode));

        // 员工查看自己关联分店的整周排班（只读，只含姓名与班次时间）；权限同 my/week，不需要店长权限。
        [HttpGet("my/store-week")]
        [Authorize(Policy = Permissions.Attendance.Schedule.ViewSelf)]
        public async Task<IActionResult> GetMyStoreWeek(
            [FromQuery] DateTime? weekStartDate = null,
            [FromQuery] string? storeCode = null
        ) => Ok(await _service.GetMyStoreWeekAsync(weekStartDate, storeCode));

        [HttpGet("my/availability")]
        [Authorize(Policy = Permissions.Attendance.Availability.SubmitSelf)]
        public async Task<IActionResult> GetMyAvailability(
            [FromQuery] DateTime? weekStartDate = null,
            [FromQuery] string? storeCode = null
        ) => Ok(await _service.GetMyAvailabilityAsync(weekStartDate, storeCode));

        [HttpPost("my/availability")]
        [Authorize(Policy = Permissions.Attendance.Availability.SubmitSelf)]
        public async Task<IActionResult> CreateMyAvailability(
            [FromBody] CreateAttendanceAvailabilityDto request
        ) => Ok(await _service.CreateMyAvailabilityAsync(request));

        [HttpPut("my/availability/{availabilityGuid}")]
        [Authorize(Policy = Permissions.Attendance.Availability.SubmitSelf)]
        public async Task<IActionResult> UpdateMyAvailability(
            string availabilityGuid,
            [FromBody] UpdateAttendanceAvailabilityDto request
        ) => Ok(await _service.UpdateMyAvailabilityAsync(availabilityGuid, request));

        [HttpPost("my/availability/{availabilityGuid}/cancel")]
        [Authorize(Policy = Permissions.Attendance.Availability.SubmitSelf)]
        public async Task<IActionResult> CancelMyAvailability(string availabilityGuid) =>
            Ok(await _service.CancelMyAvailabilityAsync(availabilityGuid));

        [HttpPost("punch")]
        [Authorize(Policy = Permissions.Attendance.Punch.Self)]
        public async Task<IActionResult> Punch([FromBody] AttendancePunchRequestDto request) =>
            Ok(await _service.PunchAsync(request));

        // 当班期间一键开始/结束休息：不扫码、不要求定位，只在进行中的班段里有效；与打卡同一权限。
        [HttpPost("my/meal-breaks/start")]
        [Authorize(Policy = Permissions.Attendance.Punch.Self)]
        public async Task<IActionResult> StartMyMealBreak([FromBody] AttendanceMealBreakRequestDto request) =>
            Ok(await _service.StartMyMealBreakAsync(request));

        [HttpPost("my/meal-breaks/end")]
        [Authorize(Policy = Permissions.Attendance.Punch.Self)]
        public async Task<IActionResult> EndMyMealBreak([FromBody] AttendanceMealBreakRequestDto request) =>
            Ok(await _service.EndMyMealBreakAsync(request));

        [HttpPost("my/punch-adjustments/preview")]
        [Authorize(Policy = Permissions.Attendance.Punch.Self)]
        public async Task<IActionResult> PreviewMyPunchAdjustment(
            [FromBody] CreateAttendancePunchAdjustmentDto request
        ) => Ok(await _service.PreviewMyPunchAdjustmentAsync(request));

        [HttpPost("my/punch-adjustments")]
        [Authorize(Policy = Permissions.Attendance.Punch.Self)]
        public async Task<IActionResult> CreateMyPunchAdjustment(
            [FromBody] CreateAttendancePunchAdjustmentDto request
        ) => Ok(await _service.CreateMyPunchAdjustmentAsync(request));

        [HttpGet("my/punch-adjustments")]
        [Authorize(Policy = Permissions.Attendance.Punch.Self)]
        public async Task<IActionResult> GetMyPunchAdjustments() =>
            Ok(await _service.GetMyPunchAdjustmentsAsync());

        [HttpPost("managed/punch-adjustments/preview")]
        [Authorize(Policy = Permissions.Attendance.Punch.AdjustManagedStore)]
        public async Task<IActionResult> PreviewManagedPunchAdjustment(
            [FromBody] CreateManagedAttendancePunchAdjustmentDto request
        ) => Ok(await _service.PreviewManagedPunchAdjustmentAsync(request));

        [HttpPost("managed/punch-adjustments")]
        [Authorize(Policy = Permissions.Attendance.Punch.AdjustManagedStore)]
        public async Task<IActionResult> CreateManagedPunchAdjustment(
            [FromBody] CreateManagedAttendancePunchAdjustmentDto request
        ) => Ok(await _service.CreateManagedPunchAdjustmentAsync(request));

        // 店长 / Admin 为「当天没有任何打卡」的员工补录整天工时：预览 → 保存 → 撤销（权限同代员工补卡）。
        [HttpPost("managed/manual-entries/preview")]
        [Authorize(Policy = Permissions.Attendance.Punch.AdjustManagedStore)]
        public async Task<IActionResult> PreviewManagedManualEntry(
            [FromBody] CreateAttendanceManualEntryDto request
        ) => Ok(await _service.PreviewManagedManualEntryAsync(request));

        [HttpPost("managed/manual-entries")]
        [Authorize(Policy = Permissions.Attendance.Punch.AdjustManagedStore)]
        public async Task<IActionResult> CreateManagedManualEntry(
            [FromBody] CreateAttendanceManualEntryDto request
        ) => Ok(await _service.CreateManagedManualEntryAsync(request));

        [HttpPost("managed/manual-entries/revoke")]
        [Authorize(Policy = Permissions.Attendance.Punch.AdjustManagedStore)]
        public async Task<IActionResult> RevokeManagedManualEntry(
            [FromBody] RevokeAttendanceManualEntryDto request
        ) => Ok(await _service.RevokeManagedManualEntryAsync(request));

        // 补录带薪假：与补录工时同一个入口、同一个权限（修改打卡）；直接生效，不走审批。
        [HttpPost("managed/manual-leaves/preview")]
        [Authorize(Policy = Permissions.Attendance.Punch.AdjustManagedStore)]
        public async Task<IActionResult> PreviewManagedManualLeave(
            [FromBody] CreateAttendanceManualLeaveDto request
        ) => Ok(await _service.PreviewManagedManualLeaveAsync(request));

        [HttpPost("managed/manual-leaves")]
        [Authorize(Policy = Permissions.Attendance.Punch.AdjustManagedStore)]
        public async Task<IActionResult> CreateManagedManualLeave(
            [FromBody] CreateAttendanceManualLeaveDto request
        ) => Ok(await _service.CreateManagedManualLeaveAsync(request));

        [HttpPost("managed/manual-leaves/revoke")]
        [Authorize(Policy = Permissions.Attendance.Punch.AdjustManagedStore)]
        public async Task<IActionResult> RevokeManagedManualLeave(
            [FromBody] RevokeAttendanceManualLeaveDto request
        ) => Ok(await _service.RevokeManagedManualLeaveAsync(request));

        // 加班由店长主动创建，保存即生效；权限与审核考勤相同。
        [HttpGet("managed/overtime/shifts")]
        [Authorize(Policy = Permissions.Attendance.Approval.ReviewManagedStore)]
        public async Task<IActionResult> GetManagedOvertimeShifts(
            [FromQuery] AttendanceOvertimeShiftQueryDto query
        ) => Ok(await _service.GetManagedOvertimeShiftsAsync(query));

        [HttpPost("managed/overtime/preview")]
        [Authorize(Policy = Permissions.Attendance.Approval.ReviewManagedStore)]
        public async Task<IActionResult> PreviewManagedOvertime(
            [FromBody] SaveAttendanceManagerOvertimeDto request
        ) => Ok(await _service.PreviewManagedOvertimeAsync(request));

        [HttpPost("managed/overtime")]
        [Authorize(Policy = Permissions.Attendance.Approval.ReviewManagedStore)]
        public async Task<IActionResult> SaveManagedOvertime(
            [FromBody] SaveAttendanceManagerOvertimeDto request
        ) => Ok(await _service.SaveManagedOvertimeAsync(request));

        [HttpPost("managed/overtime/revoke")]
        [Authorize(Policy = Permissions.Attendance.Approval.ReviewManagedStore)]
        public async Task<IActionResult> RevokeManagedOvertime(
            [FromBody] RevokeAttendanceManagerOvertimeDto request
        ) => Ok(await _service.RevokeManagedOvertimeAsync(request));

        [HttpPost("qr/resolve")]
        [Authorize(Policy = Permissions.Attendance.Punch.Self)]
        public async Task<IActionResult> ResolveQr([FromBody] AttendanceQrResolveRequestDto request) =>
            Ok(await _service.ResolveAttendanceQrAsync(request));

        [HttpPost("location-samples")]
        [Authorize(Policy = Permissions.Attendance.Punch.Self)]
        public async Task<IActionResult> CreateLocationSample([FromBody] AttendanceLocationSampleRequestDto request) =>
            Ok(await _service.CreateLocationSampleAsync(request));

        // 班中定位完整轨迹：客户端本地攒点、批量上传、可补传；按 ClientSampleId 幂等，逐点返回结果。
        [HttpPost("location-samples/batch")]
        [Authorize(Policy = Permissions.Attendance.Punch.Self)]
        public async Task<IActionResult> CreateLocationSamplesBatch(
            [FromBody] AttendanceLocationSampleBatchRequestDto request) =>
            Ok(await _service.CreateLocationSamplesBatchAsync(request));

        [HttpGet("location-samples")]
        [Authorize(Policy = Permissions.Attendance.Punch.ViewManagedStore)]
        public async Task<IActionResult> GetLocationSamples([FromQuery] AttendanceLocationSampleQueryDto query) =>
            Ok(await _service.GetLocationSamplesAsync(query));

        [HttpGet("my/leave-requests")]
        [Authorize(Policy = Permissions.Attendance.Leave.ApplySelf)]
        public async Task<IActionResult> GetMyLeaveRequests() =>
            Ok(await _service.GetMyLeaveRequestsAsync());

        [HttpPost("my/leave-requests")]
        [Authorize(Policy = Permissions.Attendance.Leave.ApplySelf)]
        public async Task<IActionResult> CreateMyLeaveRequest(
            [FromBody] CreateAttendanceLeaveRequestDto request
        ) => Ok(await _service.CreateMyLeaveRequestAsync(request));

        [HttpPost("my/leave-requests/{leaveGuid}/cancel")]
        [Authorize(Policy = Permissions.Attendance.Leave.ApplySelf)]
        public async Task<IActionResult> CancelMyLeaveRequest(string leaveGuid) =>
            Ok(await _service.CancelMyLeaveRequestAsync(leaveGuid));

        [HttpGet("my/leave-options")]
        [Authorize(Policy = Permissions.Attendance.Leave.ApplySelf)]
        public async Task<IActionResult> GetMyLeaveOptions([FromQuery] string? storeCode) =>
            Ok(await _service.GetMyLeaveOptionsAsync(storeCode));

        [HttpPost("managed/leave-requests/{leaveGuid}/revoke")]
        [Authorize(Policy = Permissions.Attendance.Leave.ReviewManagedStore)]
        public async Task<IActionResult> RevokeManagedLeaveRequest(
            string leaveGuid,
            [FromBody] ReviewAttendanceApprovalDto? request
        ) => Ok(await _service.RevokeManagedLeaveRequestAsync(leaveGuid, request ?? new ReviewAttendanceApprovalDto()));

        [HttpPost("managed/leave-requests")]
        [Authorize(Policy = Permissions.Attendance.Leave.ReviewManagedStore)]
        public async Task<IActionResult> CreateManagedLeaveRequest(
            [FromBody] CreateManagedAttendanceLeaveRequestDto request
        ) => Ok(await _service.CreateManagedLeaveRequestAsync(request));

        // 店长（Leave.ReviewManagedStore）与员工本人（Leave.ApplySelf）都可以拿签名；
        // 两个权限是「或」关系，由服务层判断，员工的对象键限制在本人目录。
        [HttpPost("leave-attachments/upload-signature")]
        [Authorize]
        public async Task<IActionResult> GetLeaveAttachmentUploadSignature(
            [FromBody] DirectUploadRequest request
        ) => Ok(await _service.GetLeaveAttachmentUploadSignatureAsync(request));

        // 页面级可见性由服务层按任一考勤管理权限判断，见 GetStoreEmployeesAsync。
        [HttpGet("employees")]
        [Authorize]
        public async Task<IActionResult> GetStoreEmployees([FromQuery] string? storeCode) =>
            Ok(await _service.GetStoreEmployeesAsync(storeCode));

        [HttpGet("availability")]
        [Authorize(Policy = Permissions.Attendance.Availability.ViewManagedStore)]
        public async Task<IActionResult> GetAvailability([FromQuery] AttendanceAvailabilityQueryDto query) =>
            Ok(await _service.GetAvailabilityAsync(query));

        [HttpGet("punches")]
        [Authorize(Policy = Permissions.Attendance.Punch.ViewManagedStore)]
        public async Task<IActionResult> GetPunches([FromQuery] AttendancePunchQueryDto query) =>
            Ok(await _service.GetPunchesAsync(query));

        // 打卡位置异常报告只给管理员：复用「查看全部考勤管理」，管理员自动拥有，店长没有。
        [HttpGet("location-anomalies")]
        [Authorize(Policy = Permissions.Attendance.Admin.View)]
        public async Task<IActionResult> GetLocationAnomalies([FromQuery] AttendanceLocationAnomalyQueryDto query) =>
            Ok(await _service.GetLocationAnomaliesAsync(query));

        [HttpGet("approvals")]
        [Authorize(Policy = Permissions.Attendance.Approval.ViewManagedStore)]
        public async Task<IActionResult> GetApprovals([FromQuery] AttendanceApprovalQueryDto query) =>
            Ok(await _service.GetApprovalsAsync(query));

        [HttpGet("approvals/pending")]
        [Authorize(Policy = Permissions.Attendance.Approval.ViewManagedStore)]
        public async Task<IActionResult> GetPendingApprovals([FromQuery] AttendanceApprovalQueryDto query) =>
            Ok(await _service.GetPendingApprovalsAsync(query));

        [HttpPost("approvals/{approvalGuid}/approve")]
        [Authorize(Policy = Permissions.Attendance.Approval.ReviewManagedStore)]
        public async Task<IActionResult> Approve(
            string approvalGuid,
            [FromBody] ReviewAttendanceApprovalDto request
        ) => Ok(await _service.ApproveAsync(approvalGuid, request));

        [HttpPost("approvals/{approvalGuid}/reject")]
        [Authorize(Policy = Permissions.Attendance.Approval.ReviewManagedStore)]
        public async Task<IActionResult> Reject(
            string approvalGuid,
            [FromBody] ReviewAttendanceApprovalDto request
        ) => Ok(await _service.RejectAsync(approvalGuid, request));

        // 审核时修改计入工时 / 转病假：接口要审核权限，服务层再查「修改打卡」权限。
        [HttpPost("approvals/{approvalGuid}/resolve/preview")]
        [Authorize(Policy = Permissions.Attendance.Approval.ReviewManagedStore)]
        public async Task<IActionResult> PreviewApprovalResolution(
            string approvalGuid,
            [FromBody] ResolveAttendanceApprovalDto request
        ) => Ok(await _service.PreviewApprovalResolutionAsync(approvalGuid, request));

        [HttpPost("approvals/{approvalGuid}/resolve")]
        [Authorize(Policy = Permissions.Attendance.Approval.ReviewManagedStore)]
        public async Task<IActionResult> ResolveApproval(
            string approvalGuid,
            [FromBody] ResolveAttendanceApprovalDto request
        ) => Ok(await _service.ResolveApprovalAsync(approvalGuid, request));

        [HttpPost("managed/work-time/restore")]
        [Authorize(Policy = Permissions.Attendance.Approval.ReviewManagedStore)]
        public async Task<IActionResult> RestoreManagedWorkTime([FromBody] RestoreAttendanceWorkTimeDto request) =>
            Ok(await _service.RestoreManagedWorkTimeAsync(request));

        [HttpGet("managed/lateness-records")]
        [Authorize(Policy = Permissions.Attendance.Punch.ViewManagedStore)]
        public async Task<IActionResult> GetManagedLatenessRecords([FromQuery] AttendanceLatenessQueryDto query) =>
            Ok(await _service.GetManagedLatenessRecordsAsync(query));

        [HttpGet("my/lateness-records")]
        [Authorize(Policy = Permissions.Attendance.Punch.Self)]
        public async Task<IActionResult> GetMyLatenessRecords([FromQuery] AttendanceLatenessQueryDto query) =>
            Ok(await _service.GetMyLatenessRecordsAsync(query));

        [HttpGet("managed/weekly-makeups")]
        [Authorize(Policy = Permissions.Attendance.Punch.ViewManagedStore)]
        public async Task<IActionResult> GetManagedWeeklyMakeups([FromQuery] AttendanceWeeklyMakeupQueryDto query) =>
            Ok(await _service.GetManagedWeeklyMakeupsAsync(query));

        [HttpGet("my/weekly-makeups")]
        [Authorize(Policy = Permissions.Attendance.Punch.Self)]
        public async Task<IActionResult> GetMyWeeklyMakeups([FromQuery] AttendanceWeeklyMakeupQueryDto query) =>
            Ok(await _service.GetMyWeeklyMakeupsAsync(query));

        [HttpGet("holidays")]
        [Authorize(Policy = Permissions.Attendance.Holiday.ViewStore)]
        public async Task<IActionResult> GetHolidays([FromQuery] AttendanceStoreHolidayQueryDto query) =>
            Ok(await _service.GetHolidaysAsync(query));

        [HttpPost("holidays")]
        [Authorize(Policy = Permissions.Attendance.Holiday.EditManagedStore)]
        public async Task<IActionResult> CreateHoliday([FromBody] CreateAttendanceStoreHolidayDto request) =>
            Ok(await _service.CreateHolidayAsync(request));

        [HttpPost("holidays/batch-upsert")]
        [Authorize(Policy = Permissions.Attendance.Holiday.EditManagedStore)]
        public async Task<IActionResult> BatchUpsertHolidays(
            [FromBody] BatchUpsertAttendanceStoreHolidayDto request
        ) => Ok(await _service.BatchUpsertHolidaysAsync(request));

        [HttpPost("holidays/sync")]
        [Authorize(Policy = Permissions.Attendance.Holiday.EditManagedStore)]
        public async Task<IActionResult> SyncHolidays(
            [FromBody] SyncAttendanceStoreHolidayDto request
        ) => Ok(await _holidaySyncService.SyncStoreAsync(request, HttpContext.RequestAborted));

        [HttpPut("holidays/{holidayGuid}")]
        [Authorize(Policy = Permissions.Attendance.Holiday.EditManagedStore)]
        public async Task<IActionResult> UpdateHoliday(
            string holidayGuid,
            [FromBody] UpdateAttendanceStoreHolidayDto request
        ) => Ok(await _service.UpdateHolidayAsync(holidayGuid, request));

        [HttpDelete("holidays/{holidayGuid}")]
        [Authorize(Policy = Permissions.Attendance.Holiday.EditManagedStore)]
        public async Task<IActionResult> DeleteHoliday(string holidayGuid) =>
            Ok(await _service.DeleteHolidayAsync(holidayGuid));

        [HttpGet("settings")]
        [Authorize(Policy = Permissions.Attendance.Settings.Edit)]
        public async Task<IActionResult> GetSettings() => Ok(await _service.GetSettingsAsync());

        [HttpPut("settings")]
        [Authorize(Policy = Permissions.Attendance.Settings.Edit)]
        public async Task<IActionResult> UpdateSettings([FromBody] UpdateAttendanceSettingsDto request) =>
            Ok(await _service.UpdateSettingsAsync(request));

        // 迟到 / 早退 / 早到 / 晚走规则：看得到排班的店长可以查看（服务层只返回自己管理的分店），修改由服务层限定 Admin。
        [HttpGet("settings/timing-rules")]
        [Authorize(Policy = Permissions.Attendance.Schedule.ViewStore)]
        public async Task<IActionResult> GetTimingRules() => Ok(await _service.GetTimingRulesAsync());

        [HttpPut("settings/timing-rules")]
        [Authorize(Policy = Permissions.Attendance.Settings.Edit)]
        public async Task<IActionResult> SaveTimingRule([FromBody] SaveAttendanceTimingRuleDto request) =>
            Ok(await _service.SaveTimingRuleAsync(request));

        [HttpPost("settings/timing-rules/restore-default")]
        [Authorize(Policy = Permissions.Attendance.Settings.Edit)]
        public async Task<IActionResult> RestoreTimingRuleDefault([FromBody] RestoreAttendanceTimingRuleDto request) =>
            Ok(await _service.RestoreTimingRuleDefaultAsync(request));

        [HttpDelete("settings/timing-rules/{ruleGuid}")]
        [Authorize(Policy = Permissions.Attendance.Settings.Edit)]
        public async Task<IActionResult> CancelScheduledTimingRule(string ruleGuid) =>
            Ok(await _service.CancelScheduledTimingRuleAsync(ruleGuid));

        // 分店审核起算日：能看审核列表的人可以查看（服务层只返回自己管理的分店），修改由服务层限定 Admin。
        [HttpGet("settings/review-starts")]
        [Authorize(Policy = Permissions.Attendance.Approval.ViewManagedStore)]
        public async Task<IActionResult> GetReviewStarts() => Ok(await _service.GetReviewStartsAsync());

        [HttpPut("settings/review-starts")]
        [Authorize(Policy = Permissions.Attendance.Settings.Edit)]
        public async Task<IActionResult> SaveReviewStart([FromBody] SaveAttendanceReviewStartDto request) =>
            Ok(await _service.SaveReviewStartAsync(request));

        // ---- 工时统计与工资（规格第 2 节）；工资三项权限默认谁都没有，Edit / Unlock 不隐含 View ----

        [HttpGet("payroll/hours")]
        [Authorize(Policy = Permissions.Attendance.Punch.ViewManagedStore)]
        public async Task<IActionResult> GetPayrollHours([FromQuery] AttendancePayrollQueryDto query) =>
            Ok(await _service.GetPayrollHoursAsync(query));

        [HttpGet("payroll/pay")]
        [Authorize(Policy = Permissions.Attendance.Payroll.View)]
        public async Task<IActionResult> GetPayrollPay([FromQuery] AttendancePayrollQueryDto query) =>
            Ok(await _service.GetPayrollPayAsync(query));

        // 分店侧栏的「🔒 / 未锁」：与工时页同一权限（看得到工时页就看得到锁定状态）
        [HttpGet("payroll/period-statuses")]
        [Authorize(Policy = Permissions.Attendance.Punch.ViewManagedStore)]
        public async Task<IActionResult> GetPayPeriodStatuses([FromQuery] AttendancePayPeriodStatusQueryDto query) =>
            Ok(await _service.GetPayPeriodStatusesAsync(query));

        [HttpGet("payroll/rates")]
        [Authorize(Policy = Permissions.Attendance.Payroll.View)]
        public async Task<IActionResult> GetPayRates([FromQuery] AttendancePayRateQueryDto query) =>
            Ok(await _service.GetPayRatesAsync(query));

        [HttpGet("payroll/rates/{userGuid}/history")]
        [Authorize(Policy = Permissions.Attendance.Payroll.View)]
        public async Task<IActionResult> GetPayRateHistory(string userGuid, [FromQuery] string? storeCode) =>
            Ok(await _service.GetPayRateHistoryAsync(userGuid, storeCode));

        [HttpPost("payroll/rates")]
        [Authorize(Policy = Permissions.Attendance.Payroll.Edit)]
        public async Task<IActionResult> CreatePayRate([FromBody] CreateEmployeePayRateDto request) =>
            Ok(await _service.CreatePayRateAsync(request));

        [HttpPut("payroll/periods/notes")]
        [Authorize(Policy = Permissions.Attendance.Payroll.Edit)]
        public async Task<IActionResult> UpsertPayPeriodNote([FromBody] UpsertAttendancePayPeriodNoteDto request) =>
            Ok(await _service.UpsertPayPeriodNoteAsync(request));

        /// <summary>手填 / 清除某人某期「公假」「带薪假」的现金金额（覆盖该档系统值）；权限与备注、年假核定一致。</summary>
        [HttpPut("payroll/periods/cash-overrides")]
        [Authorize(Policy = Permissions.Attendance.Payroll.Edit)]
        public async Task<IActionResult> UpsertPayPeriodCashOverride([FromBody] UpsertAttendancePayPeriodCashOverrideDto request) =>
            Ok(await _service.UpsertPayPeriodCashOverrideAsync(request));

        [HttpPut("payroll/periods/leave-approvals")]
        [Authorize(Policy = Permissions.Attendance.Payroll.Edit)]
        public async Task<IActionResult> UpsertPayPeriodLeaveApproval(
            [FromBody] UpsertAttendancePayPeriodLeaveApprovalDto request
        ) => Ok(await _service.UpsertPayPeriodLeaveApprovalAsync(request));

        [HttpPost("payroll/periods/submit")]
        [Authorize(Policy = Permissions.Attendance.Payroll.Edit)]
        public async Task<IActionResult> SubmitPayPeriod([FromBody] AttendancePayPeriodKeyDto request) =>
            Ok(await _service.SubmitPayPeriodAsync(request));

        [HttpPost("payroll/periods/unlock")]
        [Authorize(Policy = Permissions.Attendance.Payroll.Unlock)]
        public async Task<IActionResult> UnlockPayPeriod([FromBody] UnlockAttendancePayPeriodDto request) =>
            Ok(await _service.UnlockPayPeriodAsync(request));
    }
}

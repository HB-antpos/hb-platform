using BlazorApp.Api.Features.Chat;
using BlazorApp.Shared.DTOs;

namespace BlazorApp.Api.Interfaces.React
{
    public interface IAttendanceReactService
    {
        Task<ApiResponse<List<AttendanceScheduleDto>>> GetSchedulesAsync(AttendanceScheduleQueryDto query);
        Task<ApiResponse<List<AttendanceScheduleDto>>> GetWeekSchedulesAsync(AttendanceScheduleQueryDto query);
        Task<ApiResponse<PagedResult<AttendanceScheduleDto>>> GetAttendanceRecordsAsync(AttendanceScheduleQueryDto query);
        Task<ApiResponse<AttendanceScheduleDto>> CreateScheduleAsync(CreateAttendanceScheduleDto request);
        Task<ApiResponse<MinorEmploymentComplianceEvaluationDto>> PreviewMinorEmploymentComplianceAsync(CreateAttendanceScheduleDto request);
        Task<ApiResponse<AttendanceScheduleDto>> UpdateScheduleAsync(string scheduleGuid, UpdateAttendanceScheduleDto request);
        Task<ApiResponse<int>> PublishWeekAsync(PublishAttendanceWeekDto request);
        Task<ApiResponse<CopyAttendanceScheduleWeekResultDto>> CopyScheduleWeekAsync(CopyAttendanceScheduleWeekDto request);
        Task<ApiResponse<bool>> DeleteScheduleAsync(string scheduleGuid);
        Task<ApiResponse<List<AttendanceScheduleDto>>> GetDeletedSchedulesAsync(AttendanceScheduleQueryDto query);
        Task<ApiResponse<AttendanceScheduleDto>> RestoreScheduleAsync(string scheduleGuid);
        /// <summary>过完一天的收尾（后台任务调用）：门店次日 00:00 后生成漏下班审核、迟到早退记录和整周补工时，返回处理的排班数。</summary>
        Task<int> RunDayCloseReconcileAsync(CancellationToken cancellationToken = default);
        /// <summary>整班未打卡（缺勤）待审的后台检测；返回本轮进入对账的排班数。</summary>
        Task<int> RunNoShowDetectionAsync(CancellationToken cancellationToken = default);
        /// <summary>后台每分钟调用：到点还没打上班卡的，往门店群发「未打卡」卡片；返回本轮发了几张（含重报）。</summary>
        Task<int> SendNotClockedInCardsAsync(CancellationToken cancellationToken = default);
        /// <summary>打卡卡片发出去之前，填上这个人当天的全部打卡；返回空表示不用发了（已经打了卡，不能再报「未打卡」）。</summary>
        Task<ChatPunchCard?> AttachPunchDayAsync(ChatPunchCard card, CancellationToken cancellationToken = default);
        /// <summary>把最近 30 分钟的打卡和用餐按原编号再报一遍，补上没发出去的；返回报了几张。</summary>
        Task<int> ResendRecentPunchCardsAsync(CancellationToken cancellationToken = default);
        /// <summary>群聊门店群顶上的排班：这家店这一周现在已发布的全部班（已批准请假盖住的不在里面）。</summary>
        Task<ChatRosterWeek> BuildChatRosterWeekAsync(string storeCode, DateTime weekStart, CancellationToken cancellationToken = default);
        /// <summary>排班定时对账要发哪些：近 8 周用过排班的分店，各自的本周和下周（按门店当地日期）。</summary>
        Task<IReadOnlyList<(string StoreCode, DateTime WeekStart)>> ListChatRosterWeeksAsync(CancellationToken cancellationToken = default);
        Task<ApiResponse<AttendanceTodayDto>> GetMyTodayAsync(DateTime? workDate = null, string? storeCode = null);
        Task<ApiResponse<List<AttendanceScheduleDto>>> GetMyWeekAsync(DateTime? weekStartDate, string? storeCode = null);
        Task<ApiResponse<AttendanceStoreWeekDto>> GetMyStoreWeekAsync(DateTime? weekStartDate, string? storeCode = null);
        Task<ApiResponse<List<AttendanceAvailabilityDto>>> GetMyAvailabilityAsync(DateTime? weekStartDate, string? storeCode = null);
        Task<ApiResponse<List<AttendanceAvailabilityDto>>> CreateMyAvailabilityAsync(CreateAttendanceAvailabilityDto request);
        Task<ApiResponse<AttendanceAvailabilityDto>> UpdateMyAvailabilityAsync(string availabilityGuid, UpdateAttendanceAvailabilityDto request);
        Task<ApiResponse<bool>> CancelMyAvailabilityAsync(string availabilityGuid);
        Task<ApiResponse<AttendancePunchDto>> PunchAsync(AttendancePunchRequestDto request);
        Task<ApiResponse<AttendanceMealStateDto>> StartMyMealBreakAsync(AttendanceMealBreakRequestDto request);
        Task<ApiResponse<AttendanceMealStateDto>> EndMyMealBreakAsync(AttendanceMealBreakRequestDto request);
        Task<ApiResponse<AttendancePunchAdjustmentPreviewDto>> PreviewMyPunchAdjustmentAsync(CreateAttendancePunchAdjustmentDto request);
        Task<ApiResponse<AttendancePunchAdjustmentDto>> CreateMyPunchAdjustmentAsync(CreateAttendancePunchAdjustmentDto request);
        Task<ApiResponse<List<AttendancePunchAdjustmentDto>>> GetMyPunchAdjustmentsAsync();
        Task<ApiResponse<List<AttendanceEmployeeDto>>> GetStoreEmployeesAsync(string? storeCode);
        Task<ApiResponse<AttendancePunchAdjustmentPreviewDto>> PreviewManagedPunchAdjustmentAsync(CreateManagedAttendancePunchAdjustmentDto request);
        Task<ApiResponse<AttendancePunchAdjustmentDto>> CreateManagedPunchAdjustmentAsync(CreateManagedAttendancePunchAdjustmentDto request);
        Task<ApiResponse<AttendanceManualEntryPreviewDto>> PreviewManagedManualEntryAsync(CreateAttendanceManualEntryDto request);
        Task<ApiResponse<AttendanceManualEntryResultDto>> CreateManagedManualEntryAsync(CreateAttendanceManualEntryDto request);
        Task<ApiResponse<bool>> RevokeManagedManualEntryAsync(RevokeAttendanceManualEntryDto request);
        // 加班由店长主动创建：选班次 → 预览 → 保存（创建 / 修改）→ 撤销
        Task<ApiResponse<List<AttendanceOvertimeShiftDto>>> GetManagedOvertimeShiftsAsync(AttendanceOvertimeShiftQueryDto query);
        Task<ApiResponse<AttendanceManagerOvertimePreviewDto>> PreviewManagedOvertimeAsync(SaveAttendanceManagerOvertimeDto request);
        Task<ApiResponse<AttendanceOvertimeRecordDto>> SaveManagedOvertimeAsync(SaveAttendanceManagerOvertimeDto request);
        Task<ApiResponse<bool>> RevokeManagedOvertimeAsync(RevokeAttendanceManagerOvertimeDto request);
        // 补录带薪假（忘记申请的带薪病假 / 年假 / 年假发放）：直接生效，预览 → 保存 → 撤销
        Task<ApiResponse<AttendanceManualLeavePreviewDto>> PreviewManagedManualLeaveAsync(CreateAttendanceManualLeaveDto request);
        Task<ApiResponse<AttendanceManualLeaveResultDto>> CreateManagedManualLeaveAsync(CreateAttendanceManualLeaveDto request);
        Task<ApiResponse<bool>> RevokeManagedManualLeaveAsync(RevokeAttendanceManualLeaveDto request);
        Task<ApiResponse<AttendanceQrResolveDto>> ResolveAttendanceQrAsync(AttendanceQrResolveRequestDto request);
        Task<ApiResponse<AttendanceLocationSampleDto>> CreateLocationSampleAsync(AttendanceLocationSampleRequestDto request);
        Task<ApiResponse<AttendanceLocationSampleBatchResultDto>> CreateLocationSamplesBatchAsync(AttendanceLocationSampleBatchRequestDto request);
        Task<ApiResponse<List<AttendanceLocationSampleDto>>> GetLocationSamplesAsync(AttendanceLocationSampleQueryDto query);
        Task<ApiResponse<List<AttendanceLeaveRequestDto>>> GetMyLeaveRequestsAsync();
        Task<ApiResponse<AttendanceLeaveRequestDto>> CreateMyLeaveRequestAsync(CreateAttendanceLeaveRequestDto request);
        Task<ApiResponse<bool>> CancelMyLeaveRequestAsync(string leaveGuid);
        Task<ApiResponse<AttendanceLeaveRequestDto>> CreateManagedLeaveRequestAsync(CreateManagedAttendanceLeaveRequestDto request);
        Task<ApiResponse<DirectUploadSignature>> GetLeaveAttachmentUploadSignatureAsync(DirectUploadRequest request);
        Task<ApiResponse<List<AttendanceAvailabilityDto>>> GetAvailabilityAsync(AttendanceAvailabilityQueryDto query);
        Task<ApiResponse<List<AttendancePunchDto>>> GetPunchesAsync(AttendancePunchQueryDto query);
        /// <summary>打卡位置异常报告：离分店超过 200 米的扫码打卡。</summary>
        Task<ApiResponse<AttendanceLocationAnomalyReportDto>> GetLocationAnomaliesAsync(AttendanceLocationAnomalyQueryDto query);
        Task<ApiResponse<List<AttendanceApprovalDto>>> GetApprovalsAsync(AttendanceApprovalQueryDto query);
        Task<ApiResponse<List<AttendanceApprovalDto>>> GetPendingApprovalsAsync(AttendanceApprovalQueryDto query);
        Task<ApiResponse<AttendanceApprovalDto>> ApproveAsync(string approvalGuid, ReviewAttendanceApprovalDto request);
        Task<ApiResponse<AttendanceApprovalDto>> RejectAsync(string approvalGuid, ReviewAttendanceApprovalDto request);
        // 审核时修改计入工时、这段不计工时、转病假；原始打卡不动
        Task<ApiResponse<AttendanceApprovalResolvePreviewDto>> PreviewApprovalResolutionAsync(string approvalGuid, ResolveAttendanceApprovalDto request);
        Task<ApiResponse<AttendanceApprovalDto>> ResolveApprovalAsync(string approvalGuid, ResolveAttendanceApprovalDto request);
        /// <summary>恢复按打卡计算（审核卡重新待处理），或把已处理的补工时重新打开。</summary>
        Task<ApiResponse<bool>> RestoreManagedWorkTimeAsync(RestoreAttendanceWorkTimeDto request);
        Task<ApiResponse<AttendanceLatenessReportDto>> GetManagedLatenessRecordsAsync(AttendanceLatenessQueryDto query);
        Task<ApiResponse<AttendanceLatenessReportDto>> GetMyLatenessRecordsAsync(AttendanceLatenessQueryDto query);
        Task<ApiResponse<List<AttendanceWeeklyMakeupDto>>> GetManagedWeeklyMakeupsAsync(AttendanceWeeklyMakeupQueryDto query);
        Task<ApiResponse<List<AttendanceWeeklyMakeupDto>>> GetMyWeeklyMakeupsAsync(AttendanceWeeklyMakeupQueryDto query);
        Task<ApiResponse<List<AttendanceStoreHolidayDto>>> GetHolidaysAsync(AttendanceStoreHolidayQueryDto query);
        Task<ApiResponse<AttendanceStoreHolidayDto>> CreateHolidayAsync(CreateAttendanceStoreHolidayDto request);
        Task<ApiResponse<BatchUpsertAttendanceStoreHolidayResultDto>> BatchUpsertHolidaysAsync(BatchUpsertAttendanceStoreHolidayDto request);
        Task<ApiResponse<AttendanceStoreHolidayDto>> UpdateHolidayAsync(string holidayGuid, UpdateAttendanceStoreHolidayDto request);
        Task<ApiResponse<bool>> DeleteHolidayAsync(string holidayGuid);
        Task<ApiResponse<AttendanceSettingsDto>> GetSettingsAsync();
        Task<ApiResponse<AttendanceSettingsDto>> UpdateSettingsAsync(UpdateAttendanceSettingsDto request);
        Task<ApiResponse<AttendanceTimingRulesDto>> GetTimingRulesAsync();
        Task<ApiResponse<AttendanceTimingRulesDto>> SaveTimingRuleAsync(SaveAttendanceTimingRuleDto request);
        Task<ApiResponse<AttendanceTimingRulesDto>> RestoreTimingRuleDefaultAsync(RestoreAttendanceTimingRuleDto request);
        Task<ApiResponse<AttendanceTimingRulesDto>> CancelScheduledTimingRuleAsync(string ruleGuid);
        Task<ApiResponse<AttendanceReviewStartsDto>> GetReviewStartsAsync();
        Task<ApiResponse<AttendanceReviewStartsDto>> SaveReviewStartAsync(SaveAttendanceReviewStartDto request);

        // 带薪假与工资（规格第 2 节）
        Task<ApiResponse<AttendanceLeaveOptionsDto>> GetMyLeaveOptionsAsync(string? storeCode);
        Task<ApiResponse<bool>> RevokeManagedLeaveRequestAsync(string leaveGuid, ReviewAttendanceApprovalDto request);
        Task<ApiResponse<AttendancePayrollHoursDto>> GetPayrollHoursAsync(AttendancePayrollQueryDto query);
        Task<ApiResponse<AttendancePayrollPayDto>> GetPayrollPayAsync(AttendancePayrollQueryDto query);
        Task<ApiResponse<List<AttendancePayRateDto>>> GetPayRatesAsync(AttendancePayRateQueryDto query);
        Task<ApiResponse<List<AttendancePayPeriodStoreStatusDto>>> GetPayPeriodStatusesAsync(AttendancePayPeriodStatusQueryDto query);
        Task<ApiResponse<List<AttendancePayRateDto>>> GetPayRateHistoryAsync(string userGuid, string? storeCode);
        Task<ApiResponse<AttendancePayRateDto>> CreatePayRateAsync(CreateEmployeePayRateDto request);
        Task<ApiResponse<AttendancePayPeriodNoteDto>> UpsertPayPeriodNoteAsync(UpsertAttendancePayPeriodNoteDto request);
        Task<ApiResponse<AttendancePayPeriodCashOverrideDto>> UpsertPayPeriodCashOverrideAsync(UpsertAttendancePayPeriodCashOverrideDto request);
        Task<ApiResponse<AttendancePayPeriodLeaveApprovalDto>> UpsertPayPeriodLeaveApprovalAsync(UpsertAttendancePayPeriodLeaveApprovalDto request);
        Task<ApiResponse<AttendancePayPeriodDto>> SubmitPayPeriodAsync(AttendancePayPeriodKeyDto request);
        Task<ApiResponse<AttendancePayPeriodDto>> UnlockPayPeriodAsync(UnlockAttendancePayPeriodDto request);
    }
}

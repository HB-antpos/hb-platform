namespace BlazorApp.Shared.DTOs
{
    public class AttendanceScheduleQueryDto
    {
        public string? StoreCode { get; set; }
        public string? UserGuid { get; set; }
        public DateTime? WeekStartDate { get; set; }
        public DateTime? FromDate { get; set; }
        public DateTime? ToDate { get; set; }
        public int Page { get; set; } = 1;
        public int PageSize { get; set; } = 50;
    }

    public class CreateAttendanceScheduleDto
    {
        public string StoreCode { get; set; } = string.Empty;
        public string UserGuid { get; set; } = string.Empty;
        public DateTime WorkDate { get; set; }
        public TimeSpan StartTime { get; set; }
        public TimeSpan EndTime { get; set; }
        public string? Status { get; set; }
        public string? Remark { get; set; }
        /// <summary>用餐次数覆盖值（0–3）；null 表示按班次时长自动计算。</summary>
        public int? MealBreakCount { get; set; }
    }

    public class PublishAttendanceWeekDto
    {
        public string StoreCode { get; set; } = string.Empty;
        public DateTime WeekStartDate { get; set; }
    }

    /// <summary>未成年用工规则只提供可继续操作的提醒，不改变排班或打卡成功状态。</summary>
    public class MinorEmploymentComplianceFindingDto
    {
        public string RuleId { get; set; } = string.Empty;
        public string Severity { get; set; } = "review";
        public string Message { get; set; } = string.Empty;
        public DateTime? WorkDate { get; set; }
        public int? ActualMinutes { get; set; }
        public int? LimitMinutes { get; set; }
        public string RuleCategory { get; set; } = "incomplete";
        public string? SourceUrl { get; set; }
    }

    public class MinorEmploymentComplianceEvaluationDto
    {
        public List<MinorEmploymentComplianceFindingDto> Findings { get; set; } = new();
        public bool HasFindings => Findings.Count > 0;
    }

    public class UpdateAttendanceScheduleDto
    {
        public DateTime WorkDate { get; set; }
        public TimeSpan StartTime { get; set; }
        public TimeSpan EndTime { get; set; }
        public string? Status { get; set; }
        public string? Remark { get; set; }
        /// <summary>
        /// 用餐次数覆盖值（0–3）；null 表示不修改、保持原值，
        /// 避免旧版 App 不传该字段时把店长已设置的次数冲掉。
        /// </summary>
        public int? MealBreakCount { get; set; }
        /// <summary>true 表示恢复按时长自动计算（写回 null），优先级高于 MealBreakCount。</summary>
        public bool ResetMealBreakCount { get; set; }
    }

    public class AttendanceScheduleDto
    {
        public string ScheduleGuid { get; set; } = string.Empty;
        public string StoreCode { get; set; } = string.Empty;
        public string? StoreName { get; set; }
        public string UserGuid { get; set; } = string.Empty;
        public string? EmployeeName { get; set; }
        public bool IsMine { get; set; }
        public DateTime WorkDate { get; set; }
        public TimeSpan StartTime { get; set; }
        public TimeSpan EndTime { get; set; }
        public string Status { get; set; } = string.Empty;
        /// <summary>已发布且已过所在周周一 00:00（分店当地时间），当前用户（非管理员）不能再修改或删除。</summary>
        public bool IsPublishedWeekLocked { get; set; }
        public string? Remark { get; set; }
        /// <summary>软删除时间（UTC），仅「已删除排班」列表返回。</summary>
        public DateTime? DeletedAt { get; set; }
        /// <summary>软删除操作者，仅「已删除排班」列表返回。</summary>
        public string? DeletedBy { get; set; }
        /// <summary>店长指定的用餐次数；null 表示按班次时长自动计算。</summary>
        public int? MealBreakCount { get; set; }
        /// <summary>排班的有效用餐次数：店长指定值，否则按班次时长默认（超 4.5 小时 1 次、超 9 小时 2 次）。后端统一计算，移动端以此为准。</summary>
        public int EffectiveMealBreakCount { get; set; }
        /// <summary>计薪时从已闭合班段工时里扣除的用餐分钟数（是否休息过都按排班扣）。</summary>
        public int MealDeductionMinutes { get; set; }
        /// <summary>声明没休息且店长已批准、加回工时的分钟数。</summary>
        public int ApprovedMealAddBackMinutes { get; set; }
        /// <summary>声明没休息、等待店长审核的分钟数（只展示，未计入 PaidMinutes）。</summary>
        public int PendingMealAddBackMinutes { get; set; }
        /// <summary>计薪工时 = 已闭合班段工时 − 用餐扣除 + 已批准加回；WorkedMinutes 含义不变（仍是原始班段时长）。</summary>
        public int PaidMinutes { get; set; }
        /// <summary>
        /// 工资口径的计薪分钟（与工时统计 / 工资表同一算法）：排班时段内工时 + 已批准加班 − 用餐扣除 + 已批准加回。
        /// 未批准的加班、排班外的早到晚走都不计；审核台用它显示「计薪工时（现在）」，并据此推算批准加班后的值。
        /// </summary>
        public int PayrollPaidMinutes { get; set; }
        /// <summary>已批准的整周补工时分到这一天的分钟；已含在 PayrollPaidMinutes 里。</summary>
        public int MakeupMinutes { get; set; }
        /// <summary>员工原始打卡、店长改过的时间和原因；Segments 是计入工时口径。</summary>
        public AttendanceWorkTimeTraceDto WorkTime { get; set; } = new();
        /// <summary>用餐状态（休息横幅、计时、下班前确认）；仅「我的今日」接口且排班有用餐时返回。</summary>
        public AttendanceMealStateDto? Meal { get; set; }
        /// <summary>只读合规提醒；存在提醒时排班仍可保存和发布。</summary>
        public MinorEmploymentComplianceEvaluationDto? MinorCompliance { get; set; }
        public string ScheduleState { get; set; } = "NotStarted";
        public int SegmentLimit { get; set; } = 2;
        public int CompletedSegmentCount { get; set; }
        public int WorkedMinutes { get; set; }
        public int BreakMinutes { get; set; }
        public bool HasOpenSegment { get; set; }
        public bool HasMissingClockOut { get; set; }
        public int EarlyOvertimeMinutes { get; set; }
        public int LateOvertimeMinutes { get; set; }
        public int CandidateOvertimeMinutes { get; set; }
        public int ApprovedOvertimeMinutes { get; set; }
        public string? OvertimeApprovalStatus { get; set; }
        /// <summary>打卡落在排班时段外的实际分钟（早到 + 晚走），不计薪；要计薪由店长创建加班。</summary>
        public int OutsideScheduleMinutes { get; set; }
        /// <summary>当天已批准的请假类型；有值表示该班次员工请假，不计工时、不计缺卡。</summary>
        public string? LeaveType { get; set; }
        public string? LeaveGuid { get; set; }
        public List<AttendanceShiftSegmentDto> Segments { get; set; } = new();
    }

    /// <summary>把来源周的排班复制到目标周（作为草稿），已有排班的员工当天跳过。</summary>
    public class CopyAttendanceScheduleWeekDto
    {
        public string StoreCode { get; set; } = string.Empty;
        public DateTime SourceWeekStartDate { get; set; }
        public DateTime TargetWeekStartDate { get; set; }
    }

    public class CopyAttendanceScheduleWeekResultDto
    {
        public int CreatedCount { get; set; }
        public int SkippedCount { get; set; }
    }

    public class AttendanceShiftSegmentDto
    {
        public int SegmentIndex { get; set; }
        public AttendancePunchDto? ClockIn { get; set; }
        public AttendancePunchDto? ClockOut { get; set; }
        public int? DurationMinutes { get; set; }
        public string Status { get; set; } = "Open";
    }

    public class AttendanceWorkSessionDto
    {
        public string ScheduleState { get; set; } = "NotStarted";
        public int SegmentLimit { get; set; }
        public int CompletedSegmentCount { get; set; }
        public int WorkedMinutes { get; set; }
        public int BreakMinutes { get; set; }
        public bool HasOpenSegment { get; set; }
        public bool HasMissingClockOut { get; set; }
        public int EarlyOvertimeMinutes { get; set; }
        public int LateOvertimeMinutes { get; set; }
        public int CandidateOvertimeMinutes { get; set; }
        public List<AttendanceShiftSegmentDto> Segments { get; set; } = new();
    }

    public class AttendanceAvailabilityQueryDto
    {
        public string? StoreCode { get; set; }
        public string? UserGuid { get; set; }
        public DateTime? WeekStartDate { get; set; }
        /// <summary>按可上班日期过滤的起止（含当天）；可与 WeekStartDate 同时使用。</summary>
        public DateTime? FromDate { get; set; }
        public DateTime? ToDate { get; set; }
    }

    public class AttendanceAvailabilitySegmentDto
    {
        public DateTime AvailableDate { get; set; }
        public TimeSpan StartTime { get; set; }
        public TimeSpan EndTime { get; set; }
        public string? Remark { get; set; }
        // true＝不能上班；旧客户端不传即 false＝可上班。
        public bool IsUnavailable { get; set; }
    }

    public class CreateAttendanceAvailabilityDto
    {
        public string StoreCode { get; set; } = string.Empty;
        public DateTime WeekStartDate { get; set; }
        public List<AttendanceAvailabilitySegmentDto> Segments { get; set; } = new();
    }

    public class UpdateAttendanceAvailabilityDto
    {
        public DateTime AvailableDate { get; set; }
        public TimeSpan StartTime { get; set; }
        public TimeSpan EndTime { get; set; }
        public string? Remark { get; set; }
        // null＝保持原类型（兼容不传该字段的旧 App），有值才覆盖。
        public bool? IsUnavailable { get; set; }
    }

    public class AttendanceAvailabilityDto
    {
        public string AvailabilityGuid { get; set; } = string.Empty;
        public string StoreCode { get; set; } = string.Empty;
        public string UserGuid { get; set; } = string.Empty;
        /// <summary>员工显示名（全名，缺省用户名）；管理端列表填充。</summary>
        public string? UserName { get; set; }
        public DateTime WeekStartDate { get; set; }
        public DateTime AvailableDate { get; set; }
        public TimeSpan StartTime { get; set; }
        public TimeSpan EndTime { get; set; }
        public bool IsUnavailable { get; set; }
        public string Status { get; set; } = string.Empty;
        public string? Remark { get; set; }
    }

    public class AttendancePunchRequestDto
    {
        public string? QrToken { get; set; }
        public string? PunchAuthorizationToken { get; set; }
        public string StoreCode { get; set; } = string.Empty;
        public string PunchType { get; set; } = "ClockIn";
        public string? StoreTimeZone { get; set; }
        public DateTime? PunchTimeUtc { get; set; }
        public string? DeviceId { get; set; }
        public double? LocationLatitude { get; set; }
        public double? LocationLongitude { get; set; }
        public double? LocationAccuracy { get; set; }
        public string? LocationPermissionStatus { get; set; }
        public DateTime? LocationCapturedAtUtc { get; set; }
        public string? Remark { get; set; }
        /// <summary>下班时对「缺休息」的声明；旧版 App 不带，服务端按「已休息」处理。</summary>
        public AttendanceMealDeclarationDto? MealDeclaration { get; set; }
        /// <summary>
        /// 客户端按今日状态期望的打卡类型（ClockIn / ClockOut）；null＝旧客户端，按服务端判定。
        /// 与服务端判定不一致时拒绝，错误码 PUNCH_TYPE_MISMATCH。
        /// </summary>
        public string? ExpectedPunchType { get; set; }
    }

    public class AttendanceQrResolveRequestDto
    {
        public string? QrToken { get; set; }
    }

    public class AttendanceQrResolveDto
    {
        public string StoreCode { get; set; } = string.Empty;
        public string DeviceCode { get; set; } = string.Empty;
        public string? StoreName { get; set; }
        public DateTime ExpiresAtUtc { get; set; }
        public string PunchAuthorizationToken { get; set; } = string.Empty;
        public DateTime PunchAuthorizationExpiresAtUtc { get; set; }
    }

    public class AttendancePunchQueryDto
    {
        public string? StoreCode { get; set; }
        public string? UserGuid { get; set; }
        public DateTime? FromDate { get; set; }
        public DateTime? ToDate { get; set; }
        public string? Status { get; set; }
    }

    /// <summary>打卡当天用过同一台手机的账号；姓名三项的口径与打卡列表的员工列一致，页面按「昵称 / 全名」开关显示。</summary>
    public class AttendanceSharedDeviceAccountDto
    {
        public string UserGuid { get; set; } = string.Empty;
        /// <summary>全名；没填全名时是登录名。账号在用户表里查不到时为空。</summary>
        public string? EmployeeName { get; set; }
        public string? EmployeeNickname { get; set; }
        public string? EmployeeGivenName { get; set; }
    }

    public class AttendancePunchDto
    {
        public string PunchGuid { get; set; } = string.Empty;
        public string? ScheduleGuid { get; set; }
        public string StoreCode { get; set; } = string.Empty;
        public string UserGuid { get; set; } = string.Empty;
        public DateTime WorkDate { get; set; }
        public string StoreTimeZone { get; set; } = string.Empty;
        public string PunchType { get; set; } = string.Empty;
        public DateTime PunchTimeUtc { get; set; }
        public DateTime PunchTimeLocal { get; set; }
        public string Status { get; set; } = string.Empty;
        public string? DeviceId { get; set; }
        /// <summary>
        /// 共用设备标记（仅店长查看打卡列表时计算；员工自己的视图恒为空）：打卡当天（门店当地日期）这台手机上用过几个账号，登录或打卡都算。
        /// 2 及以上表示可能有人登录同事账号替人打卡，只是复核线索不是违规结论；空表示没有标记。
        /// </summary>
        public int? SharedDeviceAccountCount { get; set; }
        /// <summary>
        /// 共用设备标记对应的账号名单（打卡人自己排第一，其余按最近使用时间倒序），条数与 <see cref="SharedDeviceAccountCount"/> 一致。
        /// 没有标记时为空；员工自己的视图恒为空，不能让员工看到还有谁用过。
        /// </summary>
        public List<AttendanceSharedDeviceAccountDto>? SharedDeviceAccounts { get; set; }
        public double? LocationLatitude { get; set; }
        public double? LocationLongitude { get; set; }
        public double? LocationAccuracy { get; set; }
        public string? LocationPermissionStatus { get; set; }
        public DateTime? LocationCapturedAtUtc { get; set; }
        public string Source { get; set; } = string.Empty;
        public string? QrTokenId { get; set; }
        public string? PosDeviceCode { get; set; }
        public string? SigningKeyId { get; set; }
        public string? EmployeeName { get; set; }
        /// <summary>员工昵称：打卡列表按 UserGuid 补全，管理端「昵称 / 全名」开关用；分店名单外的人（如管理员、已离职）也靠它显示昵称。</summary>
        public string? EmployeeNickname { get; set; }
        /// <summary>员工的「名」：没填昵称时作昵称兜底（与 PersonNameFormatter 的短名顺序一致：昵称 → 名 → 全名 → 登录名）。</summary>
        public string? EmployeeGivenName { get; set; }
        public string? StoreName { get; set; }
        public DateTime? ServerTimeUtc { get; set; }
        public string? Remark { get; set; }
        /// <summary>打卡已保存后的未成年用工提醒，不能作为打卡失败条件。</summary>
        public MinorEmploymentComplianceEvaluationDto? MinorCompliance { get; set; }
        /// <summary>下班打卡时产生的用餐声明；声明没休息时同时有一条待审的 MealBreak 审批。</summary>
        public AttendanceMealClaimDto? MealClaim { get; set; }
        public int? SegmentIndex { get; set; }
        public string? SegmentStatus { get; set; }
        public bool IsBreakBoundary { get; set; }
        public string? SupersedesPunchGuid { get; set; }
        public string? AdjustmentGuid { get; set; }
        /// <summary>系统在门店时区 00:00 补的自动下班卡；它闭合的班段不计薪，等店长填实际下班时间。</summary>
        public bool IsSystemAutoClockOut { get; set; }
        /// <summary>true：店长改过的计入工时，不是员工打的卡（PunchGuid 是修改记录的编号）。</summary>
        public bool IsWorkTimeOnly { get; set; }
        public int? EarlyArrivalMinutes { get; set; }
        public int? LateMinutes { get; set; }
        public int? EarlyLeaveMinutes { get; set; }
        public int? LateDepartureMinutes { get; set; }
    }

    public class AttendanceLocationSampleRequestDto
    {
        public string? StoreCode { get; set; }
        public string? HardwareId { get; set; }
        public string? SystemDeviceNumber { get; set; }
        public string? DeviceSystem { get; set; }
        public string EventType { get; set; } = "ShiftInterval";
        public double? LocationLatitude { get; set; }
        public double? LocationLongitude { get; set; }
        public double? LocationAccuracy { get; set; }
        public string? LocationPermissionStatus { get; set; }
        public DateTime? LocationCapturedAtUtc { get; set; }
    }

    /// <summary>
    /// 班中定位批量上传请求（POST api/react/v1/attendance/location-samples/batch）。
    /// 客户端本地攒点后批量提交，可补传；门店与设备信息整单共用，逐点字段在 Samples 里。
    /// 引用类型字段全部声明为可空：缺失/为 null 时由服务端按逐点错误码处理，而不是被模型绑定整单 400。
    /// </summary>
    public class AttendanceLocationSampleBatchRequestDto
    {
        public string? StoreCode { get; set; }
        public string? HardwareId { get; set; }
        public string? SystemDeviceNumber { get; set; }
        public string? DeviceSystem { get; set; }

        /// <summary>1～200 个采样点；为空或超过 200 个整单报 TOO_MANY_SAMPLES。</summary>
        public List<AttendanceLocationSampleBatchItemDto?>? Samples { get; set; } = new();
    }

    public class AttendanceLocationSampleBatchItemDto
    {
        /// <summary>客户端生成的采样点 ID（GUID，1～50 字符），是幂等键：同一用户同一 ID 只入库一次。</summary>
        public string? ClientSampleId { get; set; }

        /// <summary>ShiftSample（默认）或 ShiftHeartbeat。</summary>
        public string? EventType { get; set; } = "ShiftSample";

        public double? LocationLatitude { get; set; }
        public double? LocationLongitude { get; set; }
        public double? LocationAccuracy { get; set; }
        public bool? IsMocked { get; set; }
        public string? LocationPermissionStatus { get; set; }
        public DateTime? LocationCapturedAtUtc { get; set; }
    }

    /// <summary>
    /// 批量上传结果。Accepted / Duplicates / Rejected 里的点客户端都会从本地队列删除；
    /// 整单失败（ApiResponse.Error）、网络错误、5xx 则保留重试。
    /// </summary>
    public class AttendanceLocationSampleBatchResultDto
    {
        /// <summary>本次新入库的 ClientSampleId。</summary>
        public List<string> Accepted { get; set; } = new();

        /// <summary>该用户下已存在（含同请求内重复）的 ClientSampleId，视为幂等成功。</summary>
        public List<string> Duplicates { get; set; } = new();

        /// <summary>逐点拒绝（这些点重试也不会成功，客户端应丢弃）。</summary>
        public List<AttendanceLocationSampleBatchRejectedDto> Rejected { get; set; } = new();
    }

    public class AttendanceLocationSampleBatchRejectedDto
    {
        public string ClientSampleId { get; set; } = string.Empty;

        /// <summary>
        /// LOCATION_REQUIRED / SAMPLE_TOO_OLD / SAMPLE_IN_FUTURE / ACTIVE_SHIFT_REQUIRED / CLIENT_SAMPLE_ID_INVALID。
        /// </summary>
        public string ErrorCode { get; set; } = string.Empty;

        public string Message { get; set; } = string.Empty;
    }

    public class AttendanceLocationSampleQueryDto
    {
        public string? StoreCode { get; set; }
        public string? UserGuid { get; set; }
        public DateTime? FromDate { get; set; }
        public DateTime? ToDate { get; set; }
        public string? StoreTimeZone { get; set; }
        // 分页偏移：单日样本超过单次上限（1000）时，管理端按偏移继续取下一页，直到取完。
        public int? Offset { get; set; }
    }

    public class AttendanceLocationSampleDto
    {
        public string SampleGuid { get; set; } = string.Empty;
        public string UserGuid { get; set; } = string.Empty;
        public string? StoreCode { get; set; }
        public string? HardwareId { get; set; }
        public string? SystemDeviceNumber { get; set; }
        public string? DeviceSystem { get; set; }
        public string EventType { get; set; } = string.Empty;
        public double LocationLatitude { get; set; }
        public double LocationLongitude { get; set; }
        public double? LocationAccuracy { get; set; }
        public string? LocationPermissionStatus { get; set; }
        public DateTime LocationCapturedAtUtc { get; set; }
        public DateTime CreatedAt { get; set; }
    }

    public class AttendanceTodayDto
    {
        public DateTime WorkDate { get; set; }
        public MinorEmploymentComplianceEvaluationDto? MinorCompliance { get; set; }
        public List<AttendanceScheduleDto> Schedules { get; set; } = new();
        public List<AttendancePunchDto> Punches { get; set; } = new();
        public List<AttendanceStoreHolidayDto> Holidays { get; set; } = new();
        public bool CanRequestAdjustment { get; set; }
        public List<AttendanceStorePunchStateDto> StorePunchStates { get; set; } = new();
    }

    public class AttendanceStorePunchStateDto
    {
        public string StoreCode { get; set; } = string.Empty;
        public string? StoreName { get; set; }
        public string State { get; set; } = "NotStarted";
        public bool HasOpenSegment { get; set; }
        public bool HasMissingClockOut { get; set; }
        public string? ScheduleGuid { get; set; }
    }

    public class AttendanceApprovalQueryDto
    {
        public string? StoreCode { get; set; }
        public string? SourceType { get; set; }
        public string? ReviewStatus { get; set; }
        /// <summary>只看（true）或排除（false）本人审批的记录；null 不过滤。</summary>
        public bool? IsSelfReview { get; set; }
    }

    public class ReviewAttendanceApprovalDto
    {
        public string? ReviewRemark { get; set; }
        public int? ApprovedOvertimeMinutes { get; set; }
        /// <summary>带薪公假确认（SourceType = PublicHolidayPay）批准时的确认工时；null 时用建议工时。</summary>
        public decimal? ApprovedPaidHours { get; set; }
    }

    public class AttendanceApprovalDto
    {
        public string ApprovalGuid { get; set; } = string.Empty;
        public string SourceType { get; set; } = string.Empty;
        public string SourceGuid { get; set; } = string.Empty;
        public string StoreCode { get; set; } = string.Empty;
        public string? StoreName { get; set; }
        public string ApplicantUserGuid { get; set; } = string.Empty;
        public string? EmployeeName { get; set; }
        public string? ReviewerUserGuid { get; set; }
        public DateTime? WorkDate { get; set; }
        public string Title { get; set; } = string.Empty;
        public string? Detail { get; set; }
        public string ReviewStatus { get; set; } = string.Empty;
        public string? ReviewRemark { get; set; }
        public DateTime? ReviewedAt { get; set; }
        public DateTime CreatedAt { get; set; }
        public int? CandidateOvertimeMinutes { get; set; }
        public int? ApprovedOvertimeMinutes { get; set; }
        /// <summary>本人审批：审核人持 Attendance.Approval.ReviewSelf 处理了自己的申请。</summary>
        public bool IsSelfReview { get; set; }
        /// <summary>SourceType = Overtime 时：店长主动创建的加班（原因在 ReviewRemark）；false 是改版前系统生成的。</summary>
        public bool IsManagerCreated { get; set; }
        public AttendancePunchAdjustmentDto? Adjustment { get; set; }
        /// <summary>SourceType = MealBreak 时的用餐声明（缺几次、申请加回多少分钟）。</summary>
        public AttendanceMealClaimDto? MealClaim { get; set; }
        /// <summary>SourceType = Leave 时的结构化请假信息（病假审核一屏要用）。</summary>
        public AttendanceApprovalLeaveDto? Leave { get; set; }
        /// <summary>SourceType = PublicHolidayPay 时的带薪公假确认信息。</summary>
        public AttendanceApprovalPublicHolidayPayDto? PublicHolidayPay { get; set; }
        /// <summary>SourceType = Punch 时被审核的那次打卡：时间、异常原因与分钟数、打卡方式、设备与定位精度。</summary>
        public AttendanceApprovalPunchDto? Punch { get; set; }
        /// <summary>SourceType = MissingClockOut：员工最后一次扫的上班卡，门店本地 HH:mm。</summary>
        public string? LastClockInTime { get; set; }
        /// <summary>SourceType = NoShow：FullTime / PartTime / Casual，没填为 null。只有全职、兼职能转病假。</summary>
        public string? EmploymentType { get; set; }
        /// <summary>SourceType = NoShow：下班时间过后才第一次扫码的时间。那次扫码不收卡，只作参考。</summary>
        public DateTime? RejectedScanAtUtc { get; set; }
        /// <summary>同上，门店本地时间。</summary>
        public DateTime? RejectedScanAtLocal { get; set; }
        /// <summary>SourceType = WeeklyMakeup：补的是哪一周（周一）、补多少分钟。</summary>
        public DateTime? MakeupWeekStart { get; set; }
        public int? MakeupMinutes { get; set; }
        /// <summary>
        /// 处理结果：ByPunch 按打卡计算 / WorkTimeEdited 改了计入工时 / SegmentExcluded 这段不计工时 /
        /// NoShowConfirmed 确认缺勤 / SickLeave 转病假 / MakeupApproved 批准补工时 / MakeupDeclined 不补；其他类型或未处理为 null。
        /// </summary>
        public string? Resolution { get; set; }
        /// <summary>当天排班窗口（门店本地 HH:mm）：打卡异常 / 补卡 / 加班 / 漏下班能关联到排班时填。</summary>
        public string? ScheduleStartTime { get; set; }
        public string? ScheduleEndTime { get; set; }
    }

    /// <summary>打卡异常审核卡片要展示的打卡信息（只读，不含经纬度等原始定位）。</summary>
    public class AttendanceApprovalPunchDto
    {
        public string PunchGuid { get; set; } = string.Empty;
        public string PunchType { get; set; } = string.Empty;
        public DateTime PunchTimeLocal { get; set; }
        /// <summary>异常原因：Late / EarlyLeave / NoSchedule / Duplicate（与 RequiresApproval 一致）。</summary>
        public string Status { get; set; } = string.Empty;
        /// <summary>Late：比排班开始晚几分钟。</summary>
        public int? LateMinutes { get; set; }
        /// <summary>EarlyLeave：比排班结束早几分钟。</summary>
        public int? EarlyLeaveMinutes { get; set; }
        /// <summary>Late 且第一次扫码已过班次中点：可能漏打了上班卡，提醒店长核实。</summary>
        public bool MayHaveMissedClockIn { get; set; }
        /// <summary>打卡方式：PosQr（员工手机扫收银台考勤码）/ ManualAdjustment / SystemAutoClockOut 等。</summary>
        public string Source { get; set; } = string.Empty;
        /// <summary>扫的是哪台收银设备的考勤码。</summary>
        public string? PosDeviceCode { get; set; }
        /// <summary>打卡时手机是否带了定位，以及定位精度（米）。</summary>
        public bool HasLocation { get; set; }
        public double? LocationAccuracy { get; set; }
    }

    public class AttendanceApprovalLeaveDto
    {
        public string LeaveType { get; set; } = string.Empty;
        public DateTime StartDate { get; set; }
        public DateTime EndDate { get; set; }
        public int DayCount { get; set; }
        public decimal? PaidHours { get; set; }
        public string? Reason { get; set; }
        public List<string> AttachmentUrls { get; set; } = new();
        /// <summary>病假所选排班（含当天是否已打卡）。</summary>
        public List<AttendanceLeaveScheduleDto> Schedules { get; set; } = new();
        /// <summary>请假区间内已有的有效排班，格式 "YYYY-MM-DD HH:mm-HH:mm"（年假休息提示店长）。</summary>
        public List<string> ScheduleConflicts { get; set; } = new();
    }

    public class AttendanceLeaveScheduleDto
    {
        public string ScheduleGuid { get; set; } = string.Empty;
        public DateTime WorkDate { get; set; }
        public TimeSpan StartTime { get; set; }
        public TimeSpan EndTime { get; set; }
        /// <summary>带薪工时 = 排班工时扣餐。</summary>
        public decimal PaidHours { get; set; }
        public bool HasPunch { get; set; }
    }

    public class AttendanceApprovalPublicHolidayPayDto
    {
        public DateTime HolidayDate { get; set; }
        public string? HolidayName { get; set; }
        public int OrdinaryCount { get; set; }
        public int LookbackWeeks { get; set; }
        public decimal? SuggestedHours { get; set; }
        public decimal? Hours { get; set; }
        public string Status { get; set; } = string.Empty;
    }

    public class CreateAttendancePunchAdjustmentDto
    {
        public string StoreCode { get; set; } = string.Empty;
        public string? ScheduleGuid { get; set; }
        public string? OriginalPunchGuid { get; set; }
        // Preview 与提交之间的服务端状态版本；旧客户端可忽略返回字段，但新提交流程必须带回。
        public string? PreviewRevision { get; set; }
        public string PunchType { get; set; } = "ClockIn";
        public DateTime RequestedPunchTimeLocal { get; set; }
        public DateTimeOffset? RequestedPunchTimeUtc { get; set; }
        public string Reason { get; set; } = string.Empty;
    }

    /// <summary>
    /// 店长代员工补录/修改打卡：在本人补卡字段基础上指定被修改的员工。
    /// </summary>
    public class CreateManagedAttendancePunchAdjustmentDto : CreateAttendancePunchAdjustmentDto
    {
        public string UserGuid { get; set; } = string.Empty;
    }

    public class AttendancePunchAdjustmentDto
    {
        public string AdjustmentGuid { get; set; } = string.Empty;
        public string StoreCode { get; set; } = string.Empty;
        public string UserGuid { get; set; } = string.Empty;
        public string? ScheduleGuid { get; set; }
        public string? OriginalPunchGuid { get; set; }
        public DateTime? OriginalPunchTimeLocal { get; set; }
        public string PunchType { get; set; } = string.Empty;
        public DateTime RequestedPunchTimeLocal { get; set; }
        public DateTime RequestedPunchTimeUtc { get; set; }
        public string Reason { get; set; } = string.Empty;
        public string Status { get; set; } = string.Empty;
        public string? AppliedPunchGuid { get; set; }
        public bool IsManagerSelfDirect { get; set; }
        public string RequestedByUserGuid { get; set; } = string.Empty;
        public string? ReviewedByUserGuid { get; set; }
        /// <summary>审核人显示名，仅「我的补卡」列表填充。</summary>
        public string? ReviewedByName { get; set; }
        /// <summary>审核备注（驳回原因），来自对应审核记录，仅「我的补卡」列表填充。</summary>
        public string? ReviewRemark { get; set; }
        public DateTime? ReviewedAt { get; set; }
        public DateTime CreatedAt { get; set; }
    }

    /// <summary>考勤用的本店员工精简信息：排班与登记请假只需要身份和用工类型。</summary>
    public class AttendanceEmployeeDto
    {
        public string UserGuid { get; set; } = string.Empty;
        public string Username { get; set; } = string.Empty;
        public string? FullName { get; set; }
        public string? GivenName { get; set; }
        public string? MiddleName { get; set; }
        public string? FamilyName { get; set; }
        public string? Nickname { get; set; }
        public string? EmploymentType { get; set; }
        /// <summary>仅未满 21 岁时返回年龄（排班需关注青少年工时与按年龄计的时薪），21 岁及以上为空，不下发生日。</summary>
        public int? Age { get; set; }
        /// <summary>是否店长角色（店长也要排班）。</summary>
        public bool IsStoreManager { get; set; }
        /// <summary>店长且本店是其主分店（管理本店）；排班表默认只显示管理本店的店长，仅关联本店的店长需筛选后显示。</summary>
        public bool ManagesStore { get; set; }
    }

    public class AttendancePunchAdjustmentPreviewDto
    {
        public bool IsValid { get; set; }
        public string PreviewRevision { get; set; } = string.Empty;
        public string? ValidationErrorCode { get; set; }
        public string? ValidationMessage { get; set; }
        public AttendanceWorkSessionDto? ExistingSession { get; set; }
        public AttendanceWorkSessionDto? ProposedSession { get; set; }
        public int WorkedMinutesDelta { get; set; }
        public int CandidateOvertimeMinutesDelta { get; set; }
        /// <summary>改卡后，落在排班时段外的分钟变化；不计薪，只提示。</summary>
        public int OutsideScheduleMinutesDelta { get; set; }
        public bool WouldAutoApprove { get; set; }
    }

    public class AttendanceStoreHolidayQueryDto
    {
        public string? StoreCode { get; set; }
        public DateTime? FromDate { get; set; }
        public DateTime? ToDate { get; set; }
    }

    public class CreateAttendanceStoreHolidayDto
    {
        public string StoreCode { get; set; } = string.Empty;
        public DateTime HolidayDate { get; set; }
        public string HolidayName { get; set; } = string.Empty;
        public string BusinessStatus { get; set; } = "Open";
        public TimeSpan? OpenTime { get; set; }
        public TimeSpan? CloseTime { get; set; }
        public bool IsPaidHoliday { get; set; }
        public string? Remark { get; set; }
    }

    public class UpdateAttendanceStoreHolidayDto : CreateAttendanceStoreHolidayDto { }

    public class BatchUpsertAttendanceStoreHolidayDto
    {
        public List<string> StoreCodes { get; set; } = new();
        public DateTime HolidayDate { get; set; }
        public string HolidayName { get; set; } = string.Empty;
        public string BusinessStatus { get; set; } = "Open";
        public TimeSpan? OpenTime { get; set; }
        public TimeSpan? CloseTime { get; set; }
        public bool IsPaidHoliday { get; set; }
        public string? Remark { get; set; }
    }

    public class BatchUpsertAttendanceStoreHolidayResultDto
    {
        public int CreatedCount { get; set; }
        public int UpdatedCount { get; set; }
        public List<AttendanceStoreHolidayDto> Items { get; set; } = new();
    }

    public class SyncAttendanceStoreHolidayDto
    {
        public string StoreCode { get; set; } = string.Empty;
        public string? Postcode { get; set; }
        public string? StateCode { get; set; }
        public string? Jurisdiction { get; set; }
        public DateTime? FromDate { get; set; }
        public DateTime? ToDate { get; set; }
        public int? DaysAhead { get; set; } = 30;
    }

    public class SyncAttendanceStoreHolidayResultDto
    {
        public string StoreCode { get; set; } = string.Empty;
        public string? Jurisdiction { get; set; }
        public DateTime FromDate { get; set; }
        public DateTime ToDate { get; set; }
        public int SyncedCount { get; set; }
        public int CreatedCount { get; set; }
        public int UpdatedCount { get; set; }
        public int SkippedCount { get; set; }
        public List<string> SkippedStores { get; set; } = new();
        public List<AttendanceStoreHolidayDto> Holidays { get; set; } = new();
        public DateTime SyncedAt { get; set; } = DateTime.UtcNow;
    }

    public class AttendanceStoreHolidayDto
    {
        public string HolidayGuid { get; set; } = string.Empty;
        public string StoreCode { get; set; } = string.Empty;
        public DateTime HolidayDate { get; set; }
        public string HolidayName { get; set; } = string.Empty;
        public string BusinessStatus { get; set; } = string.Empty;
        public TimeSpan? OpenTime { get; set; }
        public TimeSpan? CloseTime { get; set; }
        public bool IsPaidHoliday { get; set; }
        public string? Remark { get; set; }
    }

    public class CreateAttendanceLeaveRequestDto
    {
        public string StoreCode { get; set; } = string.Empty;
        public string LeaveType { get; set; } = "AnnualLeave";
        public DateTime StartDate { get; set; }
        public DateTime EndDate { get; set; }
        public TimeSpan? StartTime { get; set; }
        public TimeSpan? EndTime { get; set; }
        public string? Reason { get; set; }
        public string? AttachmentUrl { get; set; }
        /// <summary>附件地址（病假医嘱 1–3 张）；旧客户端只传 AttachmentUrl。</summary>
        public List<string>? AttachmentUrls { get; set; }
        /// <summary>带薪病假所选排班；PaidSick 必填，日期以排班为准。</summary>
        public List<string>? ScheduleGuids { get; set; }
    }

    public class CreateManagedAttendanceLeaveRequestDto
    {
        public string StoreCode { get; set; } = string.Empty;
        public string UserGuid { get; set; } = string.Empty;
        public string LeaveType { get; set; } = "AnnualLeave";
        public DateTime StartDate { get; set; }
        public DateTime EndDate { get; set; }
        public TimeSpan? StartTime { get; set; }
        public TimeSpan? EndTime { get; set; }
        public string? Reason { get; set; }
        public string? AttachmentUrl { get; set; }
    }

    public class AttendanceLeaveRequestDto
    {
        public string LeaveGuid { get; set; } = string.Empty;
        public string StoreCode { get; set; } = string.Empty;
        public string UserGuid { get; set; } = string.Empty;
        public string LeaveType { get; set; } = string.Empty;
        public DateTime StartDate { get; set; }
        public DateTime EndDate { get; set; }
        public TimeSpan? StartTime { get; set; }
        public TimeSpan? EndTime { get; set; }
        public string? Reason { get; set; }
        public string? AttachmentUrl { get; set; }
        public string Status { get; set; } = string.Empty;
        public string? ReviewedBy { get; set; }
        /// <summary>审核人显示名，仅「我的请假」列表填充。</summary>
        public string? ReviewedByName { get; set; }
        public DateTime? ReviewedAt { get; set; }
        public string? ReviewRemark { get; set; }
        /// <summary>申请的带薪工时（无薪类型为 null）；年假最终发多少以工资表财务核定为准。</summary>
        public decimal? PaidHours { get; set; }
        public List<string> AttachmentUrls { get; set; } = new();
        public List<string> ScheduleGuids { get; set; } = new();
    }

    public class UpdateAttendanceSettingsDto
    {
        /// <summary>全公司当前的迟到宽限，只读回显；修改走 settings/timing-rules。null＝不带。</summary>
        public int? LateGraceMinutes { get; set; }
        /// <summary>全公司当前的早退宽限，只读回显；修改走 settings/timing-rules。null＝不带。</summary>
        public int? EarlyLeaveGraceMinutes { get; set; }
        public bool AllowNoSchedulePunch { get; set; } = true;
        public bool RequireApprovalForLate { get; set; } = true;
        public bool RequireApprovalForEarlyLeave { get; set; } = true;
        public bool RequireApprovalForNoSchedule { get; set; } = true;
        public bool RequireApprovalForDuplicate { get; set; } = true;
        /// <summary>员工每日每店段数上限；null＝不修改（兼容不带该字段的旧客户端）。</summary>
        public int? EmployeeSegmentLimit { get; set; }
        /// <summary>店长每日每店段数上限；null＝不修改。</summary>
        public int? ManagerSegmentLimit { get; set; }
        /// <summary>午夜自动下班开关；null＝不修改。</summary>
        public bool? AutoClockOutAtMidnight { get; set; }
        // 以下为带薪假与工时统计参数（规格第 1 节）；null＝不修改。
        public int? DefaultPeriodWeeks { get; set; }
        public DateTime? FortnightAnchorDate { get; set; }
        public int? PublicHolidayLookbackWeeks { get; set; }
        public int? PublicHolidayMinCount { get; set; }
        public int? SickLeaveSubmitDays { get; set; }
        public int? AnnualLeaveLeadWeeks { get; set; }
        public int? AnnualLeaveMaxWeeks { get; set; }
        public int? AnnualCashOutLeadDays { get; set; }
        public int? AnnualCashOutMaxWeeks { get; set; }
        public int? BirthdayRemindDays { get; set; }
        /// <summary>早到 / 晚走满多少分钟才算加班候选（0–120 整数）；加班改为店长创建后只用于历史加班封顶，页面不再提供修改。null＝不修改。</summary>
        public int? OvertimeThresholdMinutes { get; set; }
        /// <summary>整班未打卡是否生成缺勤待审；null＝不修改。</summary>
        public bool? NoShowApprovalEnabled { get; set; }
        /// <summary>排班结束后多少分钟仍零打卡算缺勤（15–720 整数）；null＝不修改。</summary>
        public int? NoShowGraceMinutes { get; set; }
    }

    public class AttendanceSettingsDto : UpdateAttendanceSettingsDto { }

    /// <summary>五项考勤时间规则；null＝该项跟随全公司默认（只对分店有意义）。</summary>
    public class AttendanceTimingRuleValuesDto
    {
        public int? LateGraceMinutes { get; set; }
        public int? EarlyLeaveGraceMinutes { get; set; }
        public int? EarlyArrivalTagMinutes { get; set; }
        public int? LateLeaveTagMinutes { get; set; }
        /// <summary>晚到满多少分钟算严重迟到。</summary>
        public int? SevereLateMinutes { get; set; }
    }

    public class SaveAttendanceTimingRuleDto : AttendanceTimingRuleValuesDto
    {
        /// <summary>空＝全公司默认（五项必填）；否则为分店代码。</summary>
        public string? StoreCode { get; set; }
        /// <summary>从哪一天的排班起生效，最早明天。</summary>
        public DateTime? EffectiveDate { get; set; }
    }

    public class RestoreAttendanceTimingRuleDto
    {
        public string? StoreCode { get; set; }
        public DateTime? EffectiveDate { get; set; }
    }

    public class AttendanceTimingRuleVersionDto : AttendanceTimingRuleValuesDto
    {
        public string RuleGuid { get; set; } = string.Empty;
        public DateTime EffectiveDate { get; set; }
        /// <summary>Scheduled 待生效 / Current 当前 / Past 已过去。</summary>
        public string State { get; set; } = string.Empty;
        public string? CreatedBy { get; set; }
        public DateTime CreatedAt { get; set; }
    }

    public class AttendanceTimingRuleScopeDto
    {
        /// <summary>空串＝全公司默认。</summary>
        public string StoreCode { get; set; } = string.Empty;
        public string? StoreName { get; set; }
        /// <summary>今天实际使用的五项值（已合并全公司默认，不会为 null）。</summary>
        public AttendanceTimingRuleValuesDto Current { get; set; } = new();
        /// <summary>今天这家店单独设的项；没单独设的为 null。全公司默认与 Current 相同。</summary>
        public AttendanceTimingRuleValuesDto Overrides { get; set; } = new();
        /// <summary>全部有效版本，生效日从新到旧。</summary>
        public List<AttendanceTimingRuleVersionDto> Versions { get; set; } = new();
    }

    public class AttendanceTimingRulesDto
    {
        public bool CanEdit { get; set; }
        /// <summary>新规则最早可选的生效日。</summary>
        public DateTime EarliestEffectiveDate { get; set; }
        public AttendanceTimingRuleScopeDto Company { get; set; } = new();
        /// <summary>设过单独规则（含待生效、已恢复默认）的分店，只含当前账号管得到的。</summary>
        public List<AttendanceTimingRuleScopeDto> Stores { get; set; } = new();
    }

    /// <summary>一家分店的考勤审核起算日：这一天之前的工作日不再生成系统待审核。</summary>
    public class AttendanceReviewStartDto
    {
        public string StoreCode { get; set; } = string.Empty;
        public string StoreName { get; set; } = string.Empty;
        public DateTime StartDate { get; set; }
        public string? UpdatedBy { get; set; }
        public DateTime UpdatedAt { get; set; }
    }

    public class AttendanceReviewStartsDto
    {
        /// <summary>只有 Admin 能改。</summary>
        public bool CanEdit { get; set; }
        /// <summary>设了起算日的分店，只含当前账号管得到的；没设的分店不在里面。</summary>
        public List<AttendanceReviewStartDto> Stores { get; set; } = new();
        /// <summary>只在保存后有值：这次一并取消了多少条起算日之前的系统待审核。</summary>
        public int CancelledCount { get; set; }
    }

    public class SaveAttendanceReviewStartDto
    {
        public List<string> StoreCodes { get; set; } = new();
        /// <summary>空 = 清除这些分店的起算日（不再限制）。</summary>
        public DateTime? StartDate { get; set; }
    }
}

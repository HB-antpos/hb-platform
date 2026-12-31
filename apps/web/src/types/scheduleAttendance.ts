import type { PagedResult } from './api'
import type {
  AttendanceApprovalLeaveDetailDto,
  AttendanceApprovalPublicHolidayDto,
  AttendanceWorkTimeTraceDto,
} from './attendancePayroll'

export type AttendanceScheduleStatus = 'Draft' | 'Active' | 'Cancelled'
export type AttendanceAvailabilityStatus = 'Active' | 'Cancelled'
export type AttendancePunchType = 'ClockIn' | 'ClockOut'
export type AttendancePunchStatus =
  | 'Normal'
  | 'Late'
  | 'EarlyLeave'
  | 'NoSchedule'
  | 'Duplicate'
  | 'PendingApproval'
  | 'Approved'
  | 'Rejected'
export type AttendanceApprovalSourceType = 'Punch' | 'Leave' | 'PunchAdjustment' | 'Overtime' | 'MissingClockOut' | 'MealBreak' | 'PublicHolidayPay' | 'NoShow' | 'WeeklyMakeup'
export type AttendanceReviewStatus = 'Pending' | 'Approved' | 'Rejected' | 'Cancelled'
export type AttendanceScheduleState = 'NotStarted' | 'InProgress' | 'Completed' | 'MissingClockOut' | string
export type AttendanceSegmentStatus = 'NotStarted' | 'Open' | 'Completed' | 'MissingClockOut' | string
export type AttendanceOvertimeApprovalStatus = 'NotRequired' | 'Pending' | 'Approved' | 'Rejected' | string
export type AttendancePunchAdjustmentStatus = 'Pending' | 'Applied' | 'Approved' | 'Rejected' | 'Cancelled' | string
export type AttendanceHolidayBusinessStatus = 'Open' | 'Closed' | 'Partial'
export type AttendanceLeaveType = 'AnnualLeave' | 'SickLeave' | 'PublicHoliday'

export interface AttendanceQuery {
  page?: number
  pageSize?: number
  storeCode?: string
  userGuid?: string
  weekStartDate?: string
  fromDate?: string
  toDate?: string
  storeTimeZone?: string
  status?: string
  keyword?: string
  offset?: number
}

/** 排班用的分店员工（GET attendance/employees，与手机排班表同一接口）；age 只在 21 岁以下时有值（后端 ResolveMinorAge）。 */
export interface AttendanceEmployeeDto {
  userGuid: string
  username: string
  fullName?: string | null
  /** 姓名拆分字段（后端本就返回，旧后端缺省）：排班看板「昵称 / 全名」显示名要用；店长不在员工管理列表里，只有这个接口能拿到他们的昵称。 */
  givenName?: string | null
  middleName?: string | null
  familyName?: string | null
  nickname?: string | null
  employmentType?: 'fullTime' | 'partTime' | 'casual' | null
  age?: number | null
  isStoreManager?: boolean
  managesStore?: boolean
}

export interface AttendanceScheduleDto {
  scheduleGuid: string
  storeCode: string
  storeName?: string
  userGuid: string
  userName?: string
  workDate: string
  startTime: string
  endTime: string
  status: AttendanceScheduleStatus
  /** 已发布且已过所在周周一（分店当地时间），当前用户不能再改或删；后端算好下发，管理员恒为 false。 */
  isPublishedWeekLocked?: boolean
  remark?: string
  createdAt?: string
  updatedAt?: string
  scheduleState?: AttendanceScheduleState
  segmentLimit?: number
  completedSegmentCount?: number
  workedMinutes?: number
  breakMinutes?: number
  hasOpenSegment?: boolean
  hasMissingClockOut?: boolean
  earlyOvertimeMinutes?: number
  lateOvertimeMinutes?: number
  candidateOvertimeMinutes?: number
  approvedOvertimeMinutes?: number
  /** 打卡落在排班时段外的分钟（早到 + 晚走），不计薪；旧后端不返回。 */
  outsideScheduleMinutes?: number
  overtimeApprovalStatus?: AttendanceOvertimeApprovalStatus
  lateMinutes?: number
  earlyLeaveMinutes?: number
  crossStoreMissingClockOutStoreCode?: string
  segments?: AttendanceScheduleSegmentDto[]
  /** 店长手动指定的用餐次数（0–3）；缺省 / null＝按班次时长自动。 */
  mealBreakCount?: number | null
  /** 排班有效用餐次数（指定值优先，否则按时长默认）；旧后端不返回。 */
  effectiveMealBreakCount?: number
  /** 计薪时扣除的用餐分钟（是否休息过都按排班扣）。 */
  mealDeductionMinutes?: number
  /** 员工声明没休息且已批准、加回工时的分钟。 */
  approvedMealAddBackMinutes?: number
  /** 员工声明没休息、等待审核的分钟（未计入计薪工时）。 */
  pendingMealAddBackMinutes?: number
  /** 计薪工时 = 已闭合班段工时 − 用餐扣除 + 已批准加回；workedMinutes 含义不变。 */
  paidMinutes?: number
  /** 工资口径计薪分钟（与工时统计 / 工资表同算法）：排班内工时 + 已批加班 − 用餐扣除 + 已批加回；旧后端不返回。 */
  payrollPaidMinutes?: number
  /** 批准补工时后加在这一天的分钟，已含在 payrollPaidMinutes 里。 */
  makeupMinutes?: number
  /** 原始打卡、店长改过的计入工时；没有打卡也没有改动时为空。 */
  workTime?: AttendanceWorkTimeTraceDto
}

/** 审核卡的处理结果；待处理、已取消和其他类型为空。 */
export type AttendanceApprovalResolution =
  | 'ByPunch'
  | 'WorkTimeEdited'
  | 'SegmentExcluded'
  | 'NoShowConfirmed'
  | 'SickLeave'
  | 'NotAbsent'
  | 'MakeupApproved'
  | 'MakeupDeclined'

/** 打卡异常对应的那张卡；status 是当时的异常原因，不随审核结果变化。 */
export interface AttendanceApprovalPunchDto {
  punchGuid: string
  punchType: AttendancePunchType
  punchTimeLocal: string
  status: string
  lateMinutes?: number
  earlyLeaveMinutes?: number
  /** 第一次扫码已过班次一半，可能漏打了上班卡。 */
  mayHaveMissedClockIn: boolean
}

/** 下班时的用餐声明：员工声明没休息时生成 MealBreak 审批。 */
export interface AttendanceMealClaimDto {
  claimGuid: string
  expectedCount: number
  recordedCount: number
  missingCount: number
  notTakenCount: number
  claimedMinutes: number
  approvedMinutes?: number
  status: string
  reason?: string
}

export interface AttendanceScheduleSegmentDto {
  segmentIndex: number
  clockIn?: string | AttendancePunchDto
  clockOut?: string | AttendancePunchDto
  durationMinutes?: number
  status?: AttendanceSegmentStatus
}

export interface SaveAttendanceSchedulePayload {
  storeCode: string
  userGuid: string
  workDate: string
  startTime: string
  endTime: string
  status?: AttendanceScheduleStatus
  remark?: string
  /** 用餐次数（0–3）；新建不传＝自动，更新不传＝后端保持原值。 */
  mealBreakCount?: number
  /** 仅更新用：true＝恢复按时长自动（后端把次数写回 null）。 */
  resetMealBreakCount?: boolean
}

export interface AttendanceAvailabilityDto {
  availabilityGuid: string
  storeCode: string
  storeName?: string
  userGuid: string
  userName?: string
  weekStartDate: string
  availableDate: string
  startTime: string
  endTime: string
  status: AttendanceAvailabilityStatus
  remark?: string
  createdAt?: string
  /** true＝员工标记的不能上班时段，false/缺省＝可上班 */
  isUnavailable?: boolean
}

/** 打卡当天用过同一台手机的账号（后端 AttendanceSharedDeviceAccountDto）；姓名三项与打卡记录的员工列同口径。 */
export interface AttendanceSharedDeviceAccountDto {
  userGuid: string
  userName?: string
  userNickname?: string
  userGivenName?: string
}

export interface AttendancePunchDto {
  punchGuid: string
  scheduleGuid?: string
  storeCode: string
  storeName?: string
  userGuid: string
  userName?: string
  /** 员工昵称（后端 EmployeeNickname）：分店名单外的人（管理员、已离职等）也能按「昵称 / 全名」显示。 */
  userNickname?: string
  /** 员工的「名」（后端 EmployeeGivenName）：没填昵称时作昵称兜底。 */
  userGivenName?: string
  workDate: string
  storeTimeZone?: string
  punchType: AttendancePunchType
  punchTimeUtc?: string
  punchTimeLocal?: string
  status: AttendancePunchStatus
  deviceId?: string
  /**
   * 共用设备标记（后端 SharedDeviceAccountCount，仅店长查看打卡列表时有值）：
   * 打卡当天（门店当地日期）这台手机上用过几个账号，登录或打卡都算。≥2 表示可能有人登录同事账号代打卡，是复核线索而非违规结论。
   */
  sharedDeviceAccountCount?: number
  /** 共用设备标记对应的账号名单，打卡人自己排第一；旧后端不返回时为空，只显示账号数。 */
  sharedDeviceAccounts?: AttendanceSharedDeviceAccountDto[]
  source?: string
  remark?: string
  locationLatitude?: number
  locationLongitude?: number
  locationAccuracy?: number
  locationPermissionStatus?: string
  locationCapturedAtUtc?: string
  createdAt?: string
  segmentIndex?: number
  segmentStatus?: AttendanceSegmentStatus
  isBreakBoundary?: boolean
  supersedesPunchGuid?: string
  /** 门店时区 00:00 系统补的自动下班卡（该时段不计薪）。 */
  isSystemAutoClockOut?: boolean
  adjustmentGuid?: string
}

export interface AttendanceLocationSampleDto {
  sampleGuid: string
  userGuid: string
  storeCode?: string
  hardwareId?: string
  systemDeviceNumber?: string
  deviceSystem?: string
  eventType: string
  locationLatitude: number
  locationLongitude: number
  locationAccuracy?: number
  locationPermissionStatus?: string
  locationCapturedAtUtc: string
  createdAt?: string
}

export interface AttendanceApprovalDto {
  approvalGuid: string
  sourceType: AttendanceApprovalSourceType
  sourceGuid: string
  storeCode: string
  storeName?: string
  applicantUserGuid: string
  applicantName?: string
  reviewerUserGuid?: string
  reviewerName?: string
  workDate?: string
  title: string
  detail?: string
  reviewStatus: AttendanceReviewStatus
  reviewRemark?: string
  reviewedAt?: string
  createdAt?: string
  candidateOvertimeMinutes?: number
  approvedOvertimeMinutes?: number
  /** 加班：店长主动创建的（原因在 reviewRemark）；false / 缺省 = 改版前系统按打卡生成的。 */
  isManagerCreated?: boolean
  /** 关联排班的时段（HH:mm）；缺勤 / 漏下班 / 加班 / 打卡异常有值。 */
  scheduleStartTime?: string
  scheduleEndTime?: string
  adjustment?: AttendanceAdjustmentDetailDto
  /** sourceType 为 MealBreak 时的用餐声明。 */
  mealClaim?: AttendanceMealClaimDto
  /** 审核人与申请人是同一人（持 Attendance.Approval.ReviewSelf 审本人申请），审批记录可按 isSelfReview 筛选。 */
  isSelfReview?: boolean
  /** 请假（含带薪病假、年假、年假发放）的类型、区间、带薪工时与医嘱。 */
  leave?: AttendanceApprovalLeaveDetailDto
  /** sourceType 为 PublicHolidayPay 时的公假与规则命中次数。 */
  publicHolidayPay?: AttendanceApprovalPublicHolidayDto
  /** sourceType 为 Punch 时的打卡明细。 */
  punch?: AttendanceApprovalPunchDto
  /** 漏下班：最后一张上班卡的时间（HH:mm）。 */
  lastClockInTime?: string
  /** 缺勤：下班后才扫码、没有收卡的时间（分店当地时间）。 */
  rejectedScanAtLocal?: string
  /** 补工时：所在周的周一与分钟数。 */
  makeupWeekStart?: string
  makeupMinutes?: number
  resolution?: AttendanceApprovalResolution
}

export interface ReviewAttendanceApprovalPayload {
  reviewRemark?: string
  approvedOvertimeMinutes?: number
  /** 带薪公假批准时由店长确认的工时（null 用建议工时）。 */
  approvedPaidHours?: number
}

export interface AttendanceAdjustmentDetailDto {
  adjustmentGuid?: string
  originalPunchGuid?: string
  punchType?: AttendancePunchType
  originalPunchTimeLocal?: string
  requestedPunchTimeLocal?: string
  effectivePunchTimeLocal?: string
  reason?: string
  status?: AttendancePunchAdjustmentStatus
  isDirectAdjustment?: boolean
  requestedByUserGuid?: string
  reviewedByUserGuid?: string
  reviewedAt?: string
}

export interface AttendancePunchAdjustmentDto extends AttendanceAdjustmentDetailDto {
  adjustmentGuid: string
  storeCode: string
  userGuid?: string
  scheduleGuid?: string
  punchType: AttendancePunchType
  requestedPunchTimeLocal: string
  reason: string
  status: AttendancePunchAdjustmentStatus
  createdAt?: string
  requestedPunchTimeUtc?: string
  appliedPunchGuid?: string
  isManagerSelfDirect?: boolean
  beforeWorkedMinutes?: number
  afterWorkedMinutes?: number
  beforeCandidateOvertimeMinutes?: number
  afterCandidateOvertimeMinutes?: number
  exceptionChanges?: string[]
}

export interface AttendancePunchAdjustmentPreviewDto {
  isValid: boolean
  validationErrorCode?: string
  validationMessage?: string
  existingSession?: AttendanceWorkSessionDto
  proposedSession?: AttendanceWorkSessionDto
  workedMinutesDelta: number
  candidateOvertimeMinutesDelta: number
  /** 改卡后落在排班时段外的分钟变化，不计薪；旧后端不返回。 */
  outsideScheduleMinutesDelta?: number
  wouldAutoApprove: boolean
  previewRevision?: string
}

export interface AttendanceWorkSessionDto {
  scheduleState?: AttendanceScheduleState
  segmentLimit?: number
  completedSegmentCount?: number
  workedMinutes: number
  breakMinutes: number
  hasOpenSegment?: boolean
  hasMissingClockOut?: boolean
  earlyOvertimeMinutes?: number
  lateOvertimeMinutes?: number
  candidateOvertimeMinutes: number
  segments?: AttendanceScheduleSegmentDto[]
}

export interface SaveAttendancePunchAdjustmentPayload {
  storeCode: string
  scheduleGuid?: string
  originalPunchGuid?: string
  punchType: AttendancePunchType
  requestedPunchTimeLocal: string
  reason: string
  previewRevision?: string
}

export interface AttendanceStoreHolidayDto {
  holidayGuid: string
  storeCode: string
  storeName?: string
  holidayDate: string
  holidayName: string
  businessStatus: AttendanceHolidayBusinessStatus
  openTime?: string
  closeTime?: string
  isPaidHoliday?: boolean
  remark?: string
  createdAt?: string
  updatedAt?: string
}

export interface SaveAttendanceHolidayPayload {
  storeCode: string
  holidayDate: string
  holidayName: string
  businessStatus: AttendanceHolidayBusinessStatus
  openTime?: string
  closeTime?: string
  isPaidHoliday?: boolean
  remark?: string
}

export interface BatchUpsertAttendanceHolidayPayload {
  storeCodes: string[]
  holidayDate: string
  holidayName: string
  businessStatus: AttendanceHolidayBusinessStatus
  openTime?: string
  closeTime?: string
  isPaidHoliday?: boolean
  remark?: string
}

export interface BatchUpsertAttendanceHolidayResult {
  createdCount: number
  updatedCount: number
  items: AttendanceStoreHolidayDto[]
}

export interface SyncAttendanceHolidayPayload {
  storeCode: string
  daysAhead?: number
}

export interface SyncAttendanceHolidayResult {
  storeCode?: string
  jurisdiction?: 'NSW' | 'QLD'
  fromDate: string
  toDate: string
  syncedCount: number
  createdCount: number
  updatedCount: number
  skippedCount: number
  holidays: AttendanceStoreHolidayDto[]
  skippedStores?: string[]
  syncedAt?: string
}

export interface AttendanceSettingsDto {
  lateGraceMinutes: number
  earlyLeaveGraceMinutes: number
  allowNoSchedulePunch: boolean
  requireApprovalForLate: boolean
  requireApprovalForEarlyLeave: boolean
  requireApprovalForNoSchedule: boolean
  updatedAt?: string
  updatedBy?: string
  overtimeMinimumMinutes?: number
  requireOvertimeApproval?: boolean
  allowManagerDirectOwnAdjustment?: boolean
  // ===== 规格第 1 节新增（卡 B）；旧后端不返回 =====
  /** 工时统计默认周期：1 或 2 周。 */
  defaultPeriodWeeks?: 1 | 2
  /** 双周起始日（与发薪周期对齐），YYYY-MM-DD。 */
  fortnightAnchorDate?: string
  publicHolidayLookbackWeeks?: number
  publicHolidayMinCount?: number
  sickLeaveSubmitDays?: number
  annualLeaveLeadWeeks?: number
  annualLeaveMaxWeeks?: number
  annualCashOutLeadDays?: number
  annualCashOutMaxWeeks?: number
  birthdayRemindDays?: number
  overtimeThresholdMinutes?: number
  employeeSegmentLimit?: number
  managerSegmentLimit?: number
  /** 整班未打卡（缺勤）是否生成待审给店长。 */
  noShowApprovalEnabled?: boolean
}

export type SaveAttendanceSettingsPayload = Pick<
  AttendanceSettingsDto,
  | 'allowNoSchedulePunch'
  | 'requireApprovalForLate'
  | 'requireApprovalForEarlyLeave'
  | 'requireApprovalForNoSchedule'
> & Partial<Pick<
  AttendanceSettingsDto,
  | 'overtimeMinimumMinutes'
  | 'requireOvertimeApproval'
  | 'allowManagerDirectOwnAdjustment'
  | 'defaultPeriodWeeks'
  | 'fortnightAnchorDate'
  | 'publicHolidayLookbackWeeks'
  | 'publicHolidayMinCount'
  | 'sickLeaveSubmitDays'
  | 'annualLeaveLeadWeeks'
  | 'annualLeaveMaxWeeks'
  | 'annualCashOutLeadDays'
  | 'annualCashOutMaxWeeks'
  | 'birthdayRemindDays'
  | 'overtimeThresholdMinutes'
  | 'employeeSegmentLimit'
  | 'managerSegmentLimit'
  | 'noShowApprovalEnabled'
>>

/** 五项考勤时间规则；null = 跟随全公司默认。 */
export interface AttendanceTimingRuleValues {
  lateGraceMinutes: number | null
  earlyLeaveGraceMinutes: number | null
  earlyArrivalTagMinutes: number | null
  lateLeaveTagMinutes: number | null
  /** 晚到满多少分钟算严重迟到 */
  severeLateMinutes: number | null
}

export interface AttendanceTimingRuleVersionDto extends AttendanceTimingRuleValues {
  ruleGuid: string
  /** YYYY-MM-DD */
  effectiveDate: string
  state: 'Scheduled' | 'Current' | 'Past'
  createdBy?: string
  createdAt: string
}

export interface AttendanceTimingRuleScopeDto {
  /** 空串 = 全公司默认 */
  storeCode: string
  storeName?: string
  /** 今天实际使用的值（已合并默认） */
  current: AttendanceTimingRuleValues
  overrides: AttendanceTimingRuleValues
  versions: AttendanceTimingRuleVersionDto[]
}

export interface AttendanceTimingRulesDto {
  canEdit: boolean
  /** YYYY-MM-DD，最早可选的生效日 */
  earliestEffectiveDate: string
  company: AttendanceTimingRuleScopeDto
  stores: AttendanceTimingRuleScopeDto[]
}

export interface AttendanceTimingRuleTarget {
  /** 空串 = 全公司默认 */
  storeCode: string
  effectiveDate: string
}

export type AttendancePagedResult<T> = PagedResult<T>

/** 一家分店的审核起算日：之前的排班不再生成系统待审核（打卡异常 / 漏下班 / 缺勤 / 补工时）。 */
export interface AttendanceReviewStartDto {
  storeCode: string
  storeName?: string
  /** YYYY-MM-DD */
  startDate: string
  updatedBy?: string
  updatedAt?: string
}

export interface AttendanceReviewStartsDto {
  /** 只有 Admin 能改，以后端为准 */
  canEdit: boolean
  stores: AttendanceReviewStartDto[]
  /** 保存时一并取消的旧待审核条数；查询时为 0 */
  cancelledCount: number
}

export interface SaveAttendanceReviewStartPayload {
  storeCodes: string[]
  /** YYYY-MM-DD；null = 清除起算日 */
  startDate: string | null
}

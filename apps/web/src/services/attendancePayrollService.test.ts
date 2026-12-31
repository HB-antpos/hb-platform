import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { normalizePayRate, normalizePayrollHours, normalizePayrollPay } from './attendancePayrollService'
import {
  normalizeAttendanceApproval,
  normalizeAttendancePunch,
  normalizeAttendanceSettings,
  normalizeAttendanceWorkTimeTrace,
} from './scheduleAttendanceService'

// 联调口径：字段按后端 AttendancePayrollDtos.cs / AttendanceDtos.cs 的 camelCase 返回，DateTime 截成 YYYY-MM-DD。

// 工时统计：日期规整、提醒用 type、可空字段兜底
const hours = normalizePayrollHours({
  storeCode: '1013',
  periodStart: '2026-10-05T00:00:00',
  periodEnd: '2026-10-18T00:00:00',
  weeks: 2,
  weekNumber: 41,
  periodStatus: 'Open',
  pendingCount: 6,
  days: [{ date: '2026-10-05T00:00:00', isoWeekday: 1, isPublicHoliday: true, holidayName: "King's Birthday" }],
  employees: [{
    userGuid: 'u1',
    userName: 'Jack Nguyen',
    employmentType: null,
    birthday: '2009-10-16T00:00:00',
    days: [{
      date: '2026-10-05T00:00:00',
      paidHours: null,
      byTier: { weekday: 0, saturday: 0, sunday: 0, publicHoliday: 0 },
      hasSchedule: false,
      publicHolidayPay: { state: 'Confirmed', hours: 7.6, count: 8 },
    }],
    totals: { weekday: 38.78, saturday: 8, sunday: 3.5, publicHoliday: 0, leave: 15.6, total: 65.88, sick: 8, annual: 0, cashOut: 0, publicHolidayPay: 7.6 },
  }],
  alerts: [{
    type: 'MultiStore',
    otherStoreItems: [{ userGuid: 'u2', userName: 'Liam Patel', date: '2026-10-07T00:00:00', storeCode: '1042', storeName: 'Sunnybank', hours: 5.5 }],
  }],
})
assert.equal(hours.periodStart, '2026-10-05')
assert.equal(hours.periodEnd, '2026-10-18')
assert.equal(hours.days[0].date, '2026-10-05')
assert.equal(hours.employees[0].days[0].date, '2026-10-05')
assert.equal(hours.employees[0].birthday, '2009-10-16')
assert.deepEqual(hours.employees[0].days[0].pending, [], '后端缺 pending 时兜底为空数组')
assert.equal(hours.alerts[0].type, 'MultiStore')
assert.equal(hours.alerts[0].otherStoreItems?.[0].date, '2026-10-07')

// 工资表：后端总会返回 annual / cashOut（默认 0），申请与核定都为 0 时去掉，界面不显示核定框
const pay = normalizePayrollPay({
  storeCode: '1013',
  periodStart: '2026-10-05T00:00:00',
  weeks: 2,
  periodStatus: 'Open',
  pendingCount: 0,
  rows: [
    {
      userGuid: 'u-emma',
      userName: 'Emma Walsh',
      payMode: 'Transfer',
      hours: { weekday: 19, saturday: 14.98, sunday: 0, publicHoliday: 0, leave: 20, total: 53.98 },
      leaveDetail: {
        sick: 0,
        publicHolidayPay: 0,
        annual: { leaveType: 'PaidAnnual', requestedHours: 24, approvedHours: 20, isFinanceApproved: true },
        cashOut: { leaveType: 'AnnualCashOut', requestedHours: 0, approvedHours: 0, isFinanceApproved: false },
      },
      transfer: { buckets: { sunday: 0, saturday: 14.98, leave: 20, publicHoliday: 0, weekday: 19 }, hours: 53.98, amount: 1702.96 },
      cash: { buckets: { sunday: 0, saturday: 0, leave: 0, publicHoliday: 0, weekday: 0 }, hours: 0, amount: 0 },
      allowance: 0,
      grossPay: 1702.96,
      warnings: [],
    },
    {
      userGuid: 'u-new',
      userName: 'New Staff',
      payMode: null,
      hours: { weekday: 4, saturday: 0, sunday: 0, publicHoliday: 0, leave: 0, total: 4 },
      transfer: { buckets: { sunday: 0, saturday: 0, leave: 0, publicHoliday: 0, weekday: 0 }, hours: 0, amount: 0 },
      cash: { buckets: { sunday: 0, saturday: 0, leave: 0, publicHoliday: 0, weekday: 0 }, hours: 0, amount: 0 },
      allowance: 0,
      grossPay: 0,
      warnings: ['NO_RATE'],
    },
  ],
  totalGrossPay: 1702.96,
})
assert.equal(pay.periodStart, '2026-10-05')
assert.equal(pay.rows[0].grossPay, 1702.96, '应发金额原样展示后端结果（验收样例 Emma $1,702.96）')
assert.deepEqual([pay.rows[0].leaveDetail.annual?.requestedHours, pay.rows[0].leaveDetail.annual?.approvedHours], [24, 20])
assert.equal(pay.rows[0].leaveDetail.cashOut, undefined, '申请与核定都为 0 的年假发放不显示')
assert.equal(pay.rows[1].payMode, null)
assert.deepEqual(pay.rows[1].leaveDetail, { sick: 0, publicHolidayPay: 0, annual: undefined, cashOut: undefined }, '缺 leaveDetail 时兜底')

// 时薪：日期截断、补贴兜底
const rate = normalizePayRate({ userGuid: 'u1', payMode: 'Mixed', effectiveFrom: '2026-10-05T00:00:00', birthday: null, cashAllowancePerPeriod: -20 })
assert.equal(rate.effectiveFrom, '2026-10-05')
assert.equal(rate.birthday, undefined)
assert.equal(rate.cashAllowancePerPeriod, -20)
// 生日后时薪待办：那次生日的日期同样截成 YYYY-MM-DD，岁数原样保留（刚满 21 岁时 ageYears 为 null，岁数只在 birthdayReviewAge 里）
const reviewRate = normalizePayRate({
  userGuid: 'u2', birthdayReviewHint: true, birthdayReviewDate: '2026-11-10T00:00:00', birthdayReviewAge: 21, ageYears: null,
})
assert.equal(reviewRate.birthdayReviewDate, '2026-11-10')
assert.equal(reviewRate.birthdayReviewAge, 21)
assert.equal(reviewRate.ageYears, null)
assert.equal(normalizePayRate({ userGuid: 'u3' }).birthdayReviewDate, undefined)

// 审批：请假 / 带薪公假结构化字段（DateTime、TimeSpan 规整）
const approval = normalizeAttendanceApproval({
  approvalGuid: 'a1',
  sourceType: 'Leave',
  sourceGuid: 'l1',
  storeCode: '1013',
  applicantUserGuid: 'u1',
  employeeName: 'Jack Nguyen',
  reviewStatus: 'Pending',
  isSelfReview: false,
  leave: {
    leaveType: 'PaidSick',
    startDate: '2026-10-21T00:00:00',
    endDate: '2026-10-21T00:00:00',
    dayCount: 1,
    paidHours: 8,
    reason: '发烧',
    attachmentUrls: ['https://cos.example.invalid/a.jpg'],
    schedules: [{ scheduleGuid: 's1', workDate: '2026-10-21T00:00:00', startTime: '09:00:00', endTime: '17:30:00', paidHours: 8, hasPunch: false }],
    scheduleConflicts: [],
  },
})
assert.equal(approval.applicantName, 'Jack Nguyen')
assert.equal(approval.leave?.startDate, '2026-10-21')
assert.deepEqual(approval.leave?.schedules?.[0], { scheduleGuid: 's1', workDate: '2026-10-21', startTime: '09:00', endTime: '17:30', paidHours: 8, hasPunch: false })
const holiday = normalizeAttendanceApproval({
  approvalGuid: 'a2',
  sourceType: 'PublicHolidayPay',
  publicHolidayPay: { holidayDate: '2026-10-05T00:00:00', holidayName: "King's Birthday", ordinaryCount: 7, lookbackWeeks: 10, suggestedHours: 6, status: 'Pending' },
})
assert.equal(holiday.publicHolidayPay?.holidayDate, '2026-10-05')
assert.equal(holiday.publicHolidayPay?.suggestedHours, 6)

// 系统午夜自动下班卡标记（卡 A）
assert.equal(normalizeAttendancePunch({ punchGuid: 'p1', isSystemAutoClockOut: true }).isSystemAutoClockOut, true)

// 考勤设置新参数（卡 A 的段数 / 午夜自动下班 + 卡 B 的工资参数）；双周起始日截成日期
const settings = normalizeAttendanceSettings({
  lateGraceMinutes: 5,
  defaultPeriodWeeks: 2,
  fortnightAnchorDate: '2026-10-05T00:00:00',
  employeeSegmentLimit: 4,
  managerSegmentLimit: 6,
  autoClockOutAtMidnight: true,
  overtimeThresholdMinutes: 30,
  NoShowApprovalEnabled: false,
  NoShowGraceMinutes: 90,
})
assert.equal(settings.overtimeThresholdMinutes, 30)
// 缺勤待审设置：兼容 PascalCase，false 也要保留（不能被当成「没传」丢掉）
assert.equal(settings.noShowApprovalEnabled, false)
// 已不用的两项设置不带进页面，保存时也就不会提交
assert.equal('noShowGraceMinutes' in settings, false)
assert.equal('autoClockOutAtMidnight' in settings, false)
assert.equal(settings.defaultPeriodWeeks, 2)
assert.equal(settings.fortnightAnchorDate, '2026-10-05')
assert.equal(settings.managerSegmentLimit, 6)

// 前端字段名必须在后端 DTO 里存在（PascalCase），防止联调后一边改名另一边没跟上
const backendPayroll = readFileSync(join(process.cwd(), '../../services/backend/BlazorApp.Shared/DTOs/AttendancePayrollDtos.cs'), 'utf8')
for (const field of [
  'PaidHours', 'ByTier', 'HasSchedule', 'IsUnavailable', 'PublicHolidayPay', 'ApprovedMarks', 'OtherStores', 'IsBirthday',
  'OtherStoreItems', 'OrdinaryCount', 'LookbackWeeks', 'MinCount', 'IsMinor', 'PeriodStatus', 'PendingCount',
  'LeaveDetail', 'RequestedHours', 'ApprovedHours', 'FixedTransferHoursPerWeek', 'Allowance', 'GrossPay', 'Warnings',
  'TransferWeekdayRate', 'TransferSaturdayRate', 'TransferSundayRate', 'TransferPublicHolidayRate', 'CashRate',
  'CashAllowancePerPeriod', 'MinimumRate', 'EffectiveFrom', 'BirthdayReviewHint', 'BirthdayReviewDate', 'BirthdayReviewAge', 'RateReview',
  // 缺勤确认与昵称（工时表 / 工资表姓名后括号显示）
  'NoShowConfirmed', 'Nickname',
  // 店长创建加班
  'OutsideScheduleMinutes', 'EarlyOutsideMinutes', 'LateOutsideMinutes', 'CanCreateOvertime', 'SuggestOvertime', 'Overtimes',
]) {
  assert.ok(new RegExp(`public [^\\n]* ${field} \\{`).test(backendPayroll), `后端 AttendancePayrollDtos 缺字段 ${field}`)
}
const backendAttendance = readFileSync(join(process.cwd(), '../../services/backend/BlazorApp.Shared/DTOs/AttendanceDtos.cs'), 'utf8')
for (const field of ['IsSelfReview', 'IsManagerCreated', 'OutsideScheduleMinutesDelta', 'ApprovedPaidHours', 'ScheduleConflicts', 'AttachmentUrls', 'SuggestedHours', 'DeletedAt', 'DeletedBy', 'FortnightAnchorDate']) {
  assert.ok(new RegExp(`public [^\\n]* ${field} \\{`).test(backendAttendance), `后端 AttendanceDtos 缺字段 ${field}`)
}
const backendOvertime = readFileSync(join(process.cwd(), '../../services/backend/BlazorApp.Shared/DTOs/AttendanceManagerOvertimeDtos.cs'), 'utf8')
for (const field of [
  'ApprovalGuid', 'Minutes', 'Status', 'Reason', 'CreatedByName', 'CreatedAt', 'IsManagerCreated', 'ReplaceApprovalGuid', 'PreviewRevision',
  'OtherOvertimeMinutes', 'MaxMinutes', 'PaidMinutesBefore', 'PaidMinutesAfter', 'ExceedsPunch', 'RequiresApproval',
  'EarlyOutsideMinutes', 'LateOutsideMinutes',
]) {
  assert.ok(new RegExp(`public [^\\n]* ${field} \\{`).test(backendOvertime), `后端 AttendanceManagerOvertimeDtos 缺字段 ${field}`)
}
const controller = readFileSync(join(process.cwd(), '../../services/backend/BlazorApp.Api/Controllers/React/ReactAttendanceController.cs'), 'utf8')
for (const route of [
  'payroll/hours', 'payroll/pay', 'payroll/rates', 'payroll/rates/{userGuid}/history', 'payroll/periods/notes',
  'payroll/periods/leave-approvals', 'payroll/periods/submit', 'payroll/periods/unlock', 'schedules/deleted',
  'schedules/{scheduleGuid}/restore', 'managed/punch-adjustments/preview', 'managed/punch-adjustments',
  'managed/overtime/shifts', 'managed/overtime/preview', 'managed/overtime', 'managed/overtime/revoke',
]) {
  assert.ok(controller.includes(`"${route}"`), `后端缺路由 ${route}`)
}

console.log('attendancePayrollService.test: ok')

// 漏打卡审核改版：新字段两种大小写都要带到页面，漏了列表摘要和详情就是空的
{
  const approval = normalizeAttendanceApproval({
    ApprovalGuid: 'a', SourceType: 'WeeklyMakeup', SourceGuid: 'a', StoreCode: '1002', ApplicantUserGuid: 'u', Title: '', ReviewStatus: 'Approved',
    MakeupWeekStart: '2026-12-21T00:00:00', MakeupMinutes: 58, Resolution: 'MakeupApproved',
  })
  assert.equal(approval.makeupWeekStart, '2026-12-21', '周起始只留日期')
  assert.equal(approval.makeupMinutes, 58)
  assert.equal(approval.resolution, 'MakeupApproved')
  const punchCard = normalizeAttendanceApproval({
    approvalGuid: 'b', sourceType: 'Punch', punch: { punchGuid: 'p', punchType: 'ClockIn', punchTimeLocal: '2026-12-22T13:42:00', status: 'Late', lateMinutes: 282, mayHaveMissedClockIn: true },
  })
  assert.equal(punchCard.punch?.mayHaveMissedClockIn, true)
  assert.equal(punchCard.punch?.lateMinutes, 282)
  assert.equal(normalizeAttendanceApproval({ sourceType: 'MissingClockOut', lastClockInTime: '13:33' }).lastClockInTime, '13:33')
  assert.equal(normalizeAttendanceApproval({ sourceType: 'NoShow', rejectedScanAtLocal: '2026-12-22T15:34:00' }).rejectedScanAtLocal, '2026-12-22T15:34:00')
  assert.deepEqual(
    normalizeAttendanceWorkTimeTrace({ canRestore: true }),
    { canRestore: true, isSegmentExcluded: false, rawPunches: [], edits: [] },
    '缺数组时按空处理',
  )
  assert.equal(normalizeAttendanceWorkTimeTrace(null), undefined)

  // 前端用到的字段名必须在后端 DTO 里存在
  const backendWorkTime = readFileSync(join(process.cwd(), '../../services/backend/BlazorApp.Shared/DTOs/AttendanceWorkTimeReviewDtos.cs'), 'utf8')
  for (const field of [
    'RawPunches', 'Edits', 'OriginalTime', 'IsSegmentExcluded', 'ExcludedReason', 'CanRestore', 'PreviewRevision', 'PaidMinutesBefore', 'PaidMinutesAfter', 'MakeupMinutesLost',
    'ShortMinutes', 'AvailableMinutes', 'MakeupMinutes', 'UsedByOvertimeMinutes', 'EarlyArrivalMinutes', 'LateDepartureMinutes', 'IsCompleted', 'Blockers', 'ReviewedByName',
    'FrequentMinorCount', 'IsMinor', 'IsBackfilled', 'Outcome', 'CorrectionReason', 'CorrectedByName', 'IsFrequentMinorLate', 'IsFrequentMinorEarlyLeave',
  ]) assert.match(backendWorkTime, new RegExp(`\\b${field}\\b`), `后端缺少字段 ${field}`)
}

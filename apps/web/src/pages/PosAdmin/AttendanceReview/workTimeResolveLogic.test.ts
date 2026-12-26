import assert from 'node:assert/strict'
import type { AttendanceMakeupDayDto, AttendanceWeeklyMakeupDto } from '../../../types/attendancePayroll'
import type { AttendanceApprovalDto, AttendanceScheduleDto } from '../../../types/scheduleAttendance'
import {
  buildMakeupBars,
  buildResolvePayload,
  clampToSchedule,
  defaultResolveTimes,
  hasTimeChange,
  isWorkTimeApproval,
  pairRawPunches,
  scheduleMidpoint,
  summarizeMakeup,
  workTimePairs,
} from './workTimeResolveLogic'

const approval = (patch: Partial<AttendanceApprovalDto>): AttendanceApprovalDto => ({
  approvalGuid: 'a', sourceType: 'MissingClockOut', sourceGuid: 's', storeCode: '1002', applicantUserGuid: 'u', title: '', reviewStatus: 'Pending',
  scheduleStartTime: '09:00', scheduleEndTime: '17:30', ...patch,
})
const late = { punchGuid: 'p', punchType: 'ClockIn' as const, punchTimeLocal: '2026-12-21T13:42:00', status: 'Late', mayHaveMissedClockIn: false }

// 原始打卡配对：漏打的一边留空，不和下一张卡错配
assert.deepEqual(pairRawPunches([
  { punchType: 'ClockIn', time: '08:58' }, { punchType: 'ClockOut', time: '12:31' }, { punchType: 'ClockIn', time: '13:33' },
]), [{ clockIn: '08:58', clockOut: '12:31' }, { clockIn: '13:33' }])
assert.deepEqual(pairRawPunches([{ punchType: 'ClockOut', time: '17:00' }]), [{ clockOut: '17:00' }])
assert.deepEqual(pairRawPunches([
  { punchType: 'ClockIn', time: '09:00' }, { punchType: 'ClockIn', time: '13:00' }, { punchType: 'ClockOut', time: '17:00' },
]), [{ clockIn: '09:00' }, { clockIn: '13:00', clockOut: '17:00' }])

// 计入工时班段：旧数据的系统自动下班、没有下班都算「没有下班时间」
const punch = (punchGuid: string, time: string, isSystemAutoClockOut = false) => ({
  punchGuid, punchTimeLocal: `2026-12-21T${time}:00`, isSystemAutoClockOut, storeCode: '1002', userGuid: 'u', workDate: '2026-12-21', punchType: 'ClockIn' as const, status: 'Normal' as const,
})
const record = (segments: AttendanceScheduleDto['segments']): AttendanceScheduleDto => ({
  scheduleGuid: 's', storeCode: '1002', userGuid: 'u', workDate: '2026-12-21', startTime: '09:00', endTime: '17:30', status: 'Active', segments,
})
assert.deepEqual(workTimePairs(record([
  { segmentIndex: 0, clockIn: punch('i1', '08:58'), clockOut: punch('o1', '12:31') },
  { segmentIndex: 1, clockIn: punch('i2', '13:33'), clockOut: punch('auto', '00:00', true) },
])), [{ clockIn: '08:58', clockOut: '12:31' }, { clockIn: '13:33', clockOut: undefined }])
assert.deepEqual(workTimePairs(record([{ segmentIndex: 0, clockIn: punch('i1', '08:58') }])), [{ clockIn: '08:58', clockOut: undefined }])
assert.deepEqual(workTimePairs(null), [])

// 排班截断与中点
assert.equal(clampToSchedule('08:58', '09:00', '17:30'), '09:00')
assert.equal(clampToSchedule('15:34', '10:00', '15:30'), '15:30')
assert.equal(clampToSchedule('12:00', '09:00', '17:30'), '12:00')
assert.equal(clampToSchedule('12:00', undefined, '17:30'), '12:00')
assert.equal(scheduleMidpoint('09:00', '17:00'), '13:00')
assert.equal(scheduleMidpoint(undefined, '17:00'), undefined)

// 哪些卡能录入计入工时：没有排班的打卡不行
assert.equal(isWorkTimeApproval(approval({})), true)
assert.equal(isWorkTimeApproval(approval({ sourceType: 'Punch', punch: late })), true)
assert.equal(isWorkTimeApproval(approval({ sourceType: 'Punch', punch: { ...late, status: 'NoSchedule' }, scheduleStartTime: undefined })), false)
assert.equal(isWorkTimeApproval(approval({ sourceType: 'WeeklyMakeup' })), false)

// 默认时间
assert.deepEqual(defaultResolveTimes(approval({}), []), { clockIn: null, clockOut: '17:30' })
assert.deepEqual(defaultResolveTimes(approval({ sourceType: 'NoShow' }), []), { clockIn: '09:00', clockOut: '17:30' })
assert.deepEqual(
  defaultResolveTimes(approval({ sourceType: 'NoShow', rejectedScanAtLocal: '2026-12-21T17:34:00' }), []),
  { clockIn: '09:00', clockOut: '17:34' },
  '下班后才扫码：下班时间带出扫码时间',
)
const current = [{ clockIn: '13:42', clockOut: '17:01' }]
assert.deepEqual(defaultResolveTimes(approval({ sourceType: 'Punch', punch: late }), current), { clockIn: '13:42', clockOut: '17:01' })
assert.deepEqual(
  defaultResolveTimes(approval({ sourceType: 'Punch', punch: { ...late, mayHaveMissedClockIn: true } }), current),
  { clockIn: '09:00', clockOut: '17:01' },
  '可能漏打上班卡：上班时间先带出排班开始',
)
assert.equal(hasTimeChange({ clockIn: '13:42', clockOut: '17:01' }, current), false)
assert.equal(hasTimeChange({ clockIn: '09:00', clockOut: '17:01' }, current), true)

// 请求体：漏下班不动上班时间；缺必填时间不发请求
assert.deepEqual(buildResolvePayload('MissingClockOut', 'edit', { clockIn: '09:00', clockOut: '17:30' }), { action: 'SetWorkTime', clockInTime: null, clockOutTime: '17:30' })
assert.equal(buildResolvePayload('MissingClockOut', 'edit', { clockIn: null, clockOut: null }), null)
assert.equal(buildResolvePayload('NoShow', 'edit', { clockIn: '09:00', clockOut: null }), null)
assert.deepEqual(buildResolvePayload('Punch', 'edit', { clockIn: '09:00', clockOut: null }), { action: 'SetWorkTime', clockInTime: '09:00', clockOutTime: null })
assert.deepEqual(buildResolvePayload('NoShow', 'sick', { clockIn: null, clockOut: null }), { action: 'ConvertSickLeave' })

// 补工时时间条：排班 09:00–17:00，迟到 18、晚走 65（其中 30 已算加班）
const day: AttendanceMakeupDayDto = {
  scheduleGuid: 's', workDate: '2026-12-22', scheduleStart: '09:00', scheduleEnd: '17:00', rawPunches: [], workStart: '09:18', workEnd: '18:05', isCompleted: true,
  lateMinutes: 18, earlyLeaveMinutes: 0, earlyArrivalMinutes: 0, lateDepartureMinutes: 65, usedByOvertimeMinutes: 30, shortMinutes: 18, availableMinutes: 35, makeupMinutes: 18,
}
const bars = buildMakeupBars(day)
assert.deepEqual(bars.map((bar) => bar.kind), ['short', 'work', 'available', 'overtime'])
assert.ok(Math.abs(bars.reduce((sum, bar) => sum + bar.width, 0) - 100) < 0.001, '各段首尾相接铺满整条')
// 加班比晚走多：多出的部分算在早到上
assert.deepEqual(
  buildMakeupBars({ ...day, lateMinutes: 0, earlyArrivalMinutes: 25, lateDepartureMinutes: 10, usedByOvertimeMinutes: 20 }).map((bar) => bar.kind),
  ['overtime', 'available', 'work', 'overtime'],
)
assert.deepEqual(buildMakeupBars({ ...day, isCompleted: false }), [], '还没打完卡的班不画')

const week = { shortMinutes: 58, availableMinutes: 82, days: [day, { ...day, isCompleted: false }] } as unknown as AttendanceWeeklyMakeupDto
assert.deepEqual(summarizeMakeup(week), { late: 18, earlyLeave: 0, earlyArrival: 0, lateDeparture: 65, usedByOvertime: 30, enough: true, leftover: 24 })
assert.equal(summarizeMakeup({ ...week, availableMinutes: 58 }).enough, false, '正好相等也不能补')

console.log('workTimeResolveLogic.test.ts: ok')

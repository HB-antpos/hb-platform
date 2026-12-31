import assert from 'node:assert/strict'
import type { AttendanceLatenessRecordDto, AttendanceLatenessReportDto, AttendanceLatenessWeekDto } from '../../../types/attendancePayroll'
import { minorWeeksOf, summarizeLateness } from './latenessLogic'

const record = (recordGuid: string, patch: Partial<AttendanceLatenessRecordDto> = {}): AttendanceLatenessRecordDto => ({
  recordGuid, storeCode: '1002', userGuid: 'u1', workDate: '2026-12-22', scheduleStart: '09:00', scheduleEnd: '17:00', punchTime: '09:03',
  minutes: 3, isEarlyLeave: false, isMinor: true, isBackfilled: false, outcome: 'ByPunch', ...patch,
})
const week = (patch: Partial<AttendanceLatenessWeekDto> = {}): AttendanceLatenessWeekDto => ({
  storeCode: '1002', userGuid: 'u1', weekStart: '2026-12-21', lateCount: 0, lateMinutes: 0, earlyLeaveCount: 0, earlyLeaveMinutes: 0,
  minorLateCount: 1, minorLateMinutes: 3, minorEarlyLeaveCount: 0, minorEarlyLeaveMinutes: 0, isFrequentMinorLate: false, isFrequentMinorEarlyLeave: false, ...patch,
})

// 小迟到不进明细和次数
const summary = summarizeLateness([
  record('minor'),
  record('late', { isMinor: false, minutes: 18 }),
  record('early', { isMinor: false, isEarlyLeave: true, minutes: 40 }),
])
assert.deepEqual(summary.records.map((item) => item.recordGuid), ['late', 'early'])
assert.equal(summary.lateCount, 1)
assert.equal(summary.earlyLeaveCount, 1)

// 按人按周归组：首尾日都算；别的周、别人、别的店、超过宽限的都不算
const report: AttendanceLatenessReportDto = {
  fromDate: '2026-12-21', toDate: '2027-01-03', frequentMinorCount: 3,
  weeks: [week(), week({ userGuid: 'u2' }), week({ userGuid: 'u3', minorLateCount: 0 })],
  records: [
    record('mon', { workDate: '2026-12-21' }), record('sun', { workDate: '2026-12-27' }), record('next', { workDate: '2026-12-28' }),
    record('other', { userGuid: 'u2' }), record('store', { storeCode: '1013' }), record('major', { isMinor: false }),
  ],
}
const rows = minorWeeksOf(report)
assert.deepEqual(rows.map((row) => row.week.userGuid), ['u1', 'u2'], '这一周没有小迟到、小早退的人不列')
assert.deepEqual(rows[0].records.map((item) => item.recordGuid), ['mon', 'sun'])
assert.deepEqual(minorWeeksOf(report, 'u2').map((row) => row.week.userGuid), ['u2'])
assert.deepEqual(minorWeeksOf(null), [])

console.log('latenessLogic.test.ts: ok')

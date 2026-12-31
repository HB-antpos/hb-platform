import assert from 'node:assert/strict'

import type { AttendanceHoursShiftDto, AttendanceOvertimeShiftDto } from '../../../types/attendancePayroll'
import { buildCellDetail } from './hoursCellDetailLogic'
import {
  buildOvertimeTimeline,
  cellOvertimeBadges,
  defaultOvertimeMinutes,
  isAttendanceErrorCode,
  lastClockOut,
  overtimeMaxMinutes,
  overtimeQuickOptions,
  selectableOvertimeShifts,
  toOvertimeShift,
} from './managerOvertimeLogic'

const record = (approvalGuid: string, minutes: number) => ({
  approvalGuid, minutes, status: 'Approved' as const, createdAt: '2026-12-22T09:41:00', isManagerCreated: true,
})
const shift = (patch: Partial<AttendanceOvertimeShiftDto> = {}): AttendanceOvertimeShiftDto => ({
  scheduleGuid: 's1', storeCode: '1042', userGuid: 'u1', userName: 'Jack Nguyen', workDate: '2026-12-17',
  scheduleStart: '09:00', scheduleEnd: '17:30',
  segments: [{ start: '08:58', end: '13:02' }, { start: '13:33', end: '18:15' }],
  outsideScheduleMinutes: 47, earlyOutsideMinutes: 2, lateOutsideMinutes: 45, overtimeMinutes: 0, paidMinutes: 479,
  canCreateOvertime: true, suggestOvertime: true, overtimes: [],
  ...patch,
})

// ---------- 时长上限与默认值 ----------
assert.equal(overtimeMaxMinutes(shift()), 240)
const withTwo = shift({ overtimes: [record('a', 30), record('b', 60)] })
assert.equal(overtimeMaxMinutes(withTwo), 150, '同班次合计最多 4 小时')
assert.equal(overtimeMaxMinutes(withTwo, 'a'), 180, '修改时不算正在改的那条')
assert.equal(defaultOvertimeMinutes(shift()), 47, '默认按打卡超出的分钟')
assert.equal(defaultOvertimeMinutes(shift({ outsideScheduleMinutes: 400 })), 240, '默认值不超过上限')
assert.equal(defaultOvertimeMinutes(withTwo, 'b'), 60, '修改时带出原时长')
const quick = (early: number, late: number, max = 240) =>
  overtimeQuickOptions({ outsideScheduleMinutes: early + late, earlyOutsideMinutes: early, lateOutsideMinutes: late }, max)
    .map((item) => `${item.kind}:${item.minutes}`)
assert.deepEqual(quick(20, 45), ['early:20', 'late:45', 'total:65', 'fixed:30', 'fixed:60', 'fixed:120'], '早到、晚走、合计分开给')
assert.deepEqual(quick(0, 45), ['late:45', 'fixed:30', 'fixed:60', 'fixed:120'], '只有晚走时不重复给合计')
assert.deepEqual(quick(30, 0), ['early:30', 'fixed:60', 'fixed:120'], '与早到时长相同的固定项不重复')
assert.deepEqual(quick(0, 0, 60), ['fixed:30', 'fixed:60'], '没有超出就只有固定项；超过上限的不出现')
assert.deepEqual(quick(50, 200), ['early:50', 'late:200', 'fixed:30', 'fixed:60', 'fixed:120'], '合计超过上限时只留单项')

// ---------- 时间轴 ----------
const timeline = buildOvertimeTimeline(shift())!
assert.deepEqual(timeline.punches.map((bar) => bar.kind), ['outside', 'actual', 'actual', 'outside'], '早到、晚走单独成段')
assert.ok(timeline.punches.every((bar) => bar.left >= 0 && bar.width > 0 && bar.left + bar.width <= 100.001))
const overnight = buildOvertimeTimeline(shift({
  scheduleStart: '22:00', scheduleEnd: '06:00',
  segments: [{ start: '21:55', end: '01:00' }, { start: '01:30', end: '06:40' }],
}))!
assert.deepEqual(overnight.punches.map((bar) => bar.kind), ['outside', 'actual', 'actual', 'outside'], '跨午夜的班不画反')
assert.ok(overnight.punches[2].left > overnight.punches[1].left)
assert.equal(buildOvertimeTimeline(shift({ segments: [{ start: '09:00', end: '24:00', isAutoClockOut: true }] }))!.punches.length, 0)
assert.equal(buildOvertimeTimeline(shift({ scheduleStart: '' })), null)
assert.equal(lastClockOut(shift().segments), '18:15')
assert.equal(lastClockOut([{ start: '09:00', end: '24:00', isAutoClockOut: true }]), null)

// ---------- 格子标记 ----------
const hoursShift = (patch: Partial<AttendanceHoursShiftDto> = {}): AttendanceHoursShiftDto => ({
  scheduleStart: '09:00', scheduleEnd: '17:30', workedMinutes: 526, inScheduleMinutes: 479, mealDeductionMinutes: 0,
  mealAddBackMinutes: 0, overtimeMinutes: 0, paidMinutes: 479, segments: [{ start: '09:00', end: '18:15' }], ...patch,
})
const hinted = hoursShift({ scheduleGuid: 's1', outsideScheduleMinutes: 45, suggestOvertime: true, canCreateOvertime: true })
assert.deepEqual(cellOvertimeBadges({ shifts: [hinted] }), { outside: 45, overtime: 0 })
assert.deepEqual(cellOvertimeBadges({ shifts: [hoursShift({ outsideScheduleMinutes: 5 })] }), { outside: 0, overtime: 0 }, '早到几分钟不提示')
assert.deepEqual(cellOvertimeBadges({ shifts: [hoursShift({ overtimeMinutes: 30, outsideScheduleMinutes: 45 })] }), { outside: 0, overtime: 30 })
assert.deepEqual(cellOvertimeBadges({}), { outside: 0, overtime: 0 }, '旧接口没有 shifts')

// ---------- 选班次 ----------
const owner = { storeCode: '1042', userGuid: 'u1', userName: 'Jack', workDate: '2026-12-17' }
assert.equal(toOvertimeShift(hoursShift(), owner), null, '旧后端没有 scheduleGuid 时不给创建入口')
assert.equal(toOvertimeShift(hinted, owner)?.outsideScheduleMinutes, 45)
const split = toOvertimeShift({ ...hinted, earlyOutsideMinutes: 10, lateOutsideMinutes: 35 }, owner)
assert.deepEqual([split?.earlyOutsideMinutes, split?.lateOutsideMinutes], [10, 35], '早到、晚走带进创建页')
const list = [
  shift(),
  shift({ scheduleGuid: 's2', workDate: '2026-12-18', suggestOvertime: false }),
  shift({ scheduleGuid: 's3', userGuid: 'u2', workDate: '2026-12-15' }),
  shift({ scheduleGuid: 's4', canCreateOvertime: false }),
]
assert.deepEqual(selectableOvertimeShifts(list).map((item) => item.scheduleGuid), ['s1', 's3'], '默认只列有提示的')
assert.deepEqual(selectableOvertimeShifts(list, 'u1').map((item) => item.scheduleGuid), ['s2', 's1'], '选员工后也列没超出的，不能创建的不列')

// ---------- 气泡模型 ----------
const detail = buildCellDetail({
  date: '2026-12-17', paidHours: 7.98, byTier: { weekday: 7.98, saturday: 0, sunday: 0, publicHoliday: 0 }, hasSchedule: true,
  pending: [], approvedMarks: [], otherStores: [], shifts: [hinted, hoursShift()],
})
assert.equal(detail.shifts[0].outsideMinutes, 45)
assert.equal(detail.shifts[0].canCreateOvertime, true)
assert.deepEqual([detail.shifts[1].outsideMinutes, detail.shifts[1].overtimes.length, detail.shifts[1].canCreateOvertime], [0, 0, false], '旧接口字段缺失时安全降级')

assert.equal(isAttendanceErrorCode(new Error('OVERTIME_PREVIEW_STALE: x'), 'OVERTIME_PREVIEW_STALE'), true)
assert.equal(isAttendanceErrorCode(new Error('x'), 'OVERTIME_PREVIEW_STALE'), false)

console.log('managerOvertimeLogic tests passed')

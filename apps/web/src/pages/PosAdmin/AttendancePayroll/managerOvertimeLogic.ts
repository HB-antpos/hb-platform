// 店长创建加班用的纯函数：不碰界面、不读接口，便于单测。工时统计、考勤审核两处共用。

import type {
  AttendanceHoursDayDto,
  AttendanceHoursSegmentDto,
  AttendanceHoursShiftDto,
  AttendanceOvertimeShiftDto,
} from '../../../types/attendancePayroll'
import { clockToMinutes } from './hoursCellDetailLogic'

/** 每个班次的加班合计上限（与后端 ManagerOvertimeMaxMinutes 一致）。 */
export const OVERTIME_MAX_MINUTES = 240
export const OVERTIME_REASON_MAX = 300

const sumMinutes = (items: readonly { minutes: number }[]) => items.reduce((sum, item) => sum + item.minutes, 0)

/** 这一条最多还能填多少分钟：上限减去同班次其他加班（正在修改的那条不算）。 */
export function overtimeMaxMinutes(shift: Pick<AttendanceOvertimeShiftDto, 'overtimes'>, editingGuid?: string): number {
  return Math.max(0, OVERTIME_MAX_MINUTES - sumMinutes(shift.overtimes.filter((item) => item.approvalGuid !== editingGuid)))
}

/** 打开创建页时的默认时长：修改用原时长，新建按打卡超出排班的时间；都不超过上限。 */
export function defaultOvertimeMinutes(shift: AttendanceOvertimeShiftDto, editingGuid?: string): number {
  const editing = shift.overtimes.find((item) => item.approvalGuid === editingGuid)
  return Math.min(overtimeMaxMinutes(shift, editingGuid), editing?.minutes ?? shift.outsideScheduleMinutes)
}

export interface OvertimeQuickOption {
  kind: 'early' | 'late' | 'total' | 'fixed'
  minutes: number
}

/**
 * 快捷时长：早到、晚走、两者合计，再加 30 分、1 小时、2 小时。
 * 只有早到或只有晚走时不重复给合计；与前面时长相同的固定项、超过还能填的上限的都不出现。
 */
export function overtimeQuickOptions(
  shift: Pick<AttendanceOvertimeShiftDto, 'outsideScheduleMinutes' | 'earlyOutsideMinutes' | 'lateOutsideMinutes'>,
  maxMinutes: number,
): OvertimeQuickOption[] {
  const early = shift.earlyOutsideMinutes
  const late = shift.lateOutsideMinutes
  const punched: OvertimeQuickOption[] = []
  if (early > 0) punched.push({ kind: 'early', minutes: early })
  if (late > 0) punched.push({ kind: 'late', minutes: late })
  if (early > 0 && late > 0) punched.push({ kind: 'total', minutes: shift.outsideScheduleMinutes })
  const fixed = [30, 60, 120]
    .filter((minutes) => !punched.some((option) => option.minutes === minutes))
    .map((minutes): OvertimeQuickOption => ({ kind: 'fixed', minutes }))
  return [...punched, ...fixed].filter((option) => option.minutes <= maxMinutes)
}

export interface OvertimeTimelineBar {
  left: number
  width: number
  kind: 'schedule' | 'actual' | 'outside'
}

export interface OvertimeTimeline {
  schedule: OvertimeTimelineBar
  punches: OvertimeTimelineBar[]
  ticks: { left: number; label: string }[]
}

/** 打卡时刻平移到离排班开始最近的那一天，跨午夜的班才不会画反。 */
function alignTo(value: number, anchor: number): number {
  if (value - anchor > 720) return value - 1440
  if (value - anchor < -720) return value + 1440
  return value
}

/**
 * 排班与实际打卡的时间轴（百分比位置）。实际打卡在排班时段外的部分单独成段（斜纹），一眼看出超出多少。
 * 没下班或系统自动下班的段不画；排班时刻不合法时返回 null，页面只显示文字。
 */
export function buildOvertimeTimeline(
  shift: Pick<AttendanceOvertimeShiftDto, 'scheduleStart' | 'scheduleEnd' | 'segments'>,
): OvertimeTimeline | null {
  const start = clockToMinutes(shift.scheduleStart)
  let end = clockToMinutes(shift.scheduleEnd)
  if (start === null || end === null) return null
  if (end <= start) end += 1440
  const ranges: [number, number][] = []
  for (const segment of shift.segments) {
    const rawIn = clockToMinutes(segment.start)
    const rawOut = clockToMinutes(segment.end)
    if (rawIn === null || rawOut === null || segment.isAutoClockOut) continue
    let clockIn = alignTo(rawIn, start)
    // 班段按时间排序：后一段一定不早于前一段的下班
    const previousEnd = ranges[ranges.length - 1]?.[1]
    if (previousEnd !== undefined && clockIn < previousEnd) clockIn += 1440
    let clockOut = rawOut
    while (clockOut <= clockIn) clockOut += 1440
    ranges.push([clockIn, clockOut])
  }
  const from = Math.floor(Math.min(start, ...ranges.map(([value]) => value)) / 60) * 60
  const to = Math.ceil(Math.max(end, ...ranges.map(([, value]) => value)) / 60) * 60
  const percent = (value: number) => ((value - from) / (to - from)) * 100
  const bar = (left: number, right: number, kind: OvertimeTimelineBar['kind']): OvertimeTimelineBar => ({
    left: percent(left), width: percent(right) - percent(left), kind,
  })
  const punches: OvertimeTimelineBar[] = []
  for (const [clockIn, clockOut] of ranges) {
    if (clockIn < start) punches.push(bar(clockIn, Math.min(clockOut, start), 'outside'))
    if (Math.min(clockOut, end) > Math.max(clockIn, start)) punches.push(bar(Math.max(clockIn, start), Math.min(clockOut, end), 'actual'))
    if (clockOut > end) punches.push(bar(Math.max(clockIn, end), clockOut, 'outside'))
  }
  const step = Math.max(1, Math.ceil((to - from) / 60 / 6)) * 60
  const ticks: OvertimeTimeline['ticks'] = []
  for (let value = from; value <= to; value += step) {
    ticks.push({ left: percent(value), label: String(((value / 60) % 24 + 24) % 24).padStart(2, '0') })
  }
  return { schedule: bar(start, end, 'schedule'), punches, ticks }
}

/** 最后一次下班时刻；还没下班或系统自动下班时为 null。 */
export function lastClockOut(segments: readonly AttendanceHoursSegmentDto[]): string | null {
  const last = segments[segments.length - 1]
  return last && !last.isAutoClockOut ? last.end ?? null : null
}

/** 工时统计一个格子的加班标记：灰标「超 N」与蓝标「加班 N」。 */
export function cellOvertimeBadges(day: Pick<AttendanceHoursDayDto, 'shifts'>): { outside: number; overtime: number } {
  let outside = 0
  let overtime = 0
  for (const shift of day.shifts ?? []) {
    if (shift.suggestOvertime) outside += shift.outsideScheduleMinutes ?? 0
    overtime += shift.overtimeMinutes
  }
  return { outside, overtime }
}

/** 工时统计里的班次 → 创建加班用的班次；旧后端没有 scheduleGuid 时返回 null（不显示创建入口）。 */
export function toOvertimeShift(
  shift: AttendanceHoursShiftDto,
  owner: { storeCode: string; userGuid: string; userName: string; workDate: string },
): AttendanceOvertimeShiftDto | null {
  if (!shift.scheduleGuid) return null
  return {
    ...owner,
    scheduleGuid: shift.scheduleGuid,
    scheduleStart: shift.scheduleStart,
    scheduleEnd: shift.scheduleEnd,
    segments: shift.segments,
    outsideScheduleMinutes: shift.outsideScheduleMinutes ?? 0,
    earlyOutsideMinutes: shift.earlyOutsideMinutes ?? 0,
    lateOutsideMinutes: shift.lateOutsideMinutes ?? 0,
    overtimeMinutes: shift.overtimeMinutes,
    paidMinutes: shift.paidMinutes,
    canCreateOvertime: shift.canCreateOvertime ?? false,
    suggestOvertime: shift.suggestOvertime ?? false,
    overtimes: shift.overtimes ?? [],
  }
}

/** 选班次列表：没选员工只列「超出排班、还没创建加班」的；选了员工列他全部可创建的班次。按日期倒序。 */
export function selectableOvertimeShifts(shifts: readonly AttendanceOvertimeShiftDto[], userGuid?: string): AttendanceOvertimeShiftDto[] {
  return shifts
    .filter((shift) => shift.canCreateOvertime && (userGuid ? shift.userGuid === userGuid : shift.suggestOvertime))
    .sort((a, b) => b.workDate.localeCompare(a.workDate) || (a.userName ?? '').localeCompare(b.userName ?? '') || a.scheduleStart.localeCompare(b.scheduleStart))
}

/** 后端错误是「错误码: 文案」，判断是不是某个错误码。 */
export function isAttendanceErrorCode(error: unknown, code: string): boolean {
  return error instanceof Error && error.message.startsWith(`${code}:`)
}

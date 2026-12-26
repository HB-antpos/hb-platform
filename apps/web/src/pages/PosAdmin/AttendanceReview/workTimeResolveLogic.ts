import type {
  AttendanceMakeupDayDto,
  AttendanceRawPunchDto,
  AttendanceWeeklyMakeupDto,
  ResolveAttendanceApprovalPayload,
} from '../../../types/attendancePayroll'
import type { AttendanceApprovalDto, AttendanceScheduleDto } from '../../../types/scheduleAttendance'
import { recordSegments, toClock } from './reviewLogic'

/**
 * 审核时录入「计入工时」：员工的原始打卡只读，店长只改拿来算工资的上下班时间。
 * 计薪分钟一律以后端预览为准，这里只做展示用的配对、截断和默认值。
 */

export interface TimePair {
  clockIn?: string
  clockOut?: string
}

const toMinutes = (clock: string) => {
  const [hour, minute] = clock.split(':').map(Number)
  return hour * 60 + (minute || 0)
}
const toText = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`

/** 按扫码顺序两两配成一段：漏打的那一边留空。 */
export function pairRawPunches(punches: readonly Pick<AttendanceRawPunchDto, 'punchType' | 'time'>[]): TimePair[] {
  const pairs: TimePair[] = []
  for (const punch of punches) {
    const last = pairs[pairs.length - 1]
    if (punch.punchType === 'ClockIn') pairs.push({ clockIn: punch.time })
    else if (last && !last.clockOut) last.clockOut = punch.time
    else pairs.push({ clockOut: punch.time })
  }
  return pairs
}

/** 现在拿来算工时的班段；旧数据里系统 00:00 自动下班的段按「没有下班」处理。 */
export function workTimePairs(record: AttendanceScheduleDto | null | undefined): TimePair[] {
  if (!record) return []
  const byNumber = recordSegments(record)
  return byNumber.map((segment) => ({
    clockIn: segment.start,
    clockOut: segment.isSystemAutoClockOut || !segment.clockOutGuid ? undefined : segment.end,
  }))
}

/** 审核卡能不能录入计入工时：没有排班的打卡只能批准 / 拒绝。 */
export function isWorkTimeApproval(item: Pick<AttendanceApprovalDto, 'sourceType' | 'punch' | 'scheduleStartTime'>): boolean {
  if (item.sourceType === 'MissingClockOut' || item.sourceType === 'NoShow') return true
  return item.sourceType === 'Punch' && Boolean(item.scheduleStartTime) && item.punch?.status !== 'NoSchedule'
}

/** 排班以外的时间不算：早于上班从排班开始算，晚于下班算到排班结束。跨夜或缺排班时原样返回。 */
export function clampToSchedule(clock: string, start?: string, end?: string): string {
  if (!start || !end || toMinutes(end) <= toMinutes(start)) return clock
  return toText(Math.min(Math.max(toMinutes(clock), toMinutes(start)), toMinutes(end)))
}

/** 班次时间中点：第一次扫码过了它，就提示可能漏打上班卡。 */
export function scheduleMidpoint(start?: string, end?: string): string | undefined {
  if (!start || !end || toMinutes(end) <= toMinutes(start)) return undefined
  return toText(Math.floor((toMinutes(start) + toMinutes(end)) / 2))
}

export interface ResolveTimes {
  clockIn: string | null
  clockOut: string | null
}

/** 录入框的默认时间：店长核实后再改，不是系统替员工认定的时间。 */
export function defaultResolveTimes(
  item: Pick<AttendanceApprovalDto, 'sourceType' | 'punch' | 'scheduleStartTime' | 'scheduleEndTime' | 'rejectedScanAtLocal'>,
  current: readonly TimePair[],
): ResolveTimes {
  const start = item.scheduleStartTime?.slice(0, 5) ?? null
  const end = item.scheduleEndTime?.slice(0, 5) ?? null
  if (item.sourceType === 'NoShow') return { clockIn: start, clockOut: toClock(item.rejectedScanAtLocal) ?? end }
  // 漏下班只补最后一段的下班时间，上班时间不动
  if (item.sourceType === 'MissingClockOut') return { clockIn: null, clockOut: end }
  const firstIn = current[0]?.clockIn ?? (item.punch?.punchType === 'ClockIn' ? toClock(item.punch.punchTimeLocal) : undefined)
  const lastOut = current[current.length - 1]?.clockOut
    ?? (item.punch?.punchType === 'ClockOut' ? toClock(item.punch.punchTimeLocal) : undefined)
  return { clockIn: (item.punch?.mayHaveMissedClockIn ? start : firstIn) ?? null, clockOut: lastOut ?? null }
}

export type ResolveMode = 'confirm' | 'edit' | 'sick'

/** 拼预览 / 保存的请求体；必填的时间没填返回 null，不发请求。 */
export function buildResolvePayload(
  sourceType: string,
  mode: Exclude<ResolveMode, 'confirm'>,
  times: ResolveTimes,
): ResolveAttendanceApprovalPayload | null {
  if (mode === 'sick') return { action: 'ConvertSickLeave' }
  if (sourceType === 'NoShow' && (!times.clockIn || !times.clockOut)) return null
  if (sourceType === 'MissingClockOut' && !times.clockOut) return null
  if (!times.clockIn && !times.clockOut) return null
  return {
    action: 'SetWorkTime',
    clockInTime: sourceType === 'MissingClockOut' ? null : times.clockIn,
    clockOutTime: times.clockOut,
  }
}

/** 打卡异常选「修改计入工时」但时间没动过：先不预览，也不能保存。 */
export function hasTimeChange(times: ResolveTimes, current: readonly TimePair[]): boolean {
  return times.clockIn !== (current[0]?.clockIn ?? null) || times.clockOut !== (current[current.length - 1]?.clockOut ?? null)
}

// ===== 整周补工时：每天一条时间条 =====

export type MakeupBarKind = 'work' | 'short' | 'available' | 'overtime'
export interface MakeupBar {
  kind: MakeupBarKind
  left: number
  width: number
}

/**
 * 蓝 = 排班内上班，红斜纹 = 迟到 / 早退，绿框 = 可以拿来补，紫框 = 已经算成加班。
 * 后端只给「当天有多少分钟已算加班」，画图时先算在晚走上，剩下的算在早到上；合计数字不受影响。
 */
export function buildMakeupBars(day: AttendanceMakeupDayDto): MakeupBar[] {
  if (!day.isCompleted || !day.workStart || !day.workEnd) return []
  const start = toMinutes(day.scheduleStart)
  const end = toMinutes(day.scheduleEnd)
  const axisStart = Math.min(start, start - day.earlyArrivalMinutes)
  const axisEnd = Math.max(end, end + day.lateDepartureMinutes)
  const span = axisEnd - axisStart
  if (span <= 0) return []
  const bars: MakeupBar[] = []
  const push = (kind: MakeupBarKind, from: number, minutes: number) => {
    if (minutes > 0) bars.push({ kind, left: ((from - axisStart) / span) * 100, width: (minutes / span) * 100 })
  }
  const overtimeLate = Math.min(day.usedByOvertimeMinutes, day.lateDepartureMinutes)
  const overtimeEarly = Math.min(day.usedByOvertimeMinutes - overtimeLate, day.earlyArrivalMinutes)
  push('overtime', start - day.earlyArrivalMinutes, overtimeEarly)
  push('available', start - day.earlyArrivalMinutes + overtimeEarly, day.earlyArrivalMinutes - overtimeEarly)
  push('short', start, day.lateMinutes)
  push('work', start + day.lateMinutes, end - start - day.lateMinutes - day.earlyLeaveMinutes)
  push('short', end - day.earlyLeaveMinutes, day.earlyLeaveMinutes)
  push('available', end, day.lateDepartureMinutes - overtimeLate)
  push('overtime', end + day.lateDepartureMinutes - overtimeLate, overtimeLate)
  return bars
}

/** 合计区的四个分项与多出来的分钟。 */
export function summarizeMakeup(week: AttendanceWeeklyMakeupDto) {
  const sum = (pick: (day: AttendanceMakeupDayDto) => number) => week.days.filter((day) => day.isCompleted).reduce((total, day) => total + pick(day), 0)
  return {
    late: sum((day) => day.lateMinutes),
    earlyLeave: sum((day) => day.earlyLeaveMinutes),
    earlyArrival: sum((day) => day.earlyArrivalMinutes),
    lateDeparture: sum((day) => day.lateDepartureMinutes),
    usedByOvertime: sum((day) => day.usedByOvertimeMinutes),
    enough: week.shortMinutes > 0 && week.availableMinutes > week.shortMinutes,
    leftover: Math.max(0, week.availableMinutes - week.shortMinutes),
  }
}

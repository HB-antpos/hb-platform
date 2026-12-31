import dayjs from 'dayjs'
import isoWeek from 'dayjs/plugin/isoWeek'

dayjs.extend(isoWeek)

export type QuickRange = 'today' | 'yesterday' | 'thisWeek' | 'lastWeek' | 'thisMonth' | 'lastMonth' | 'custom'
/** 报表最长区间：两年（含闰日），与后端 SalesDetailReportController.MaxReportDays 一致。 */
export const MAX_REPORT_DAYS = 731
export interface ReportPeriod {
  startDate: string
  endDate: string
  compareStartDate?: string
  compareEndDate?: string
  compareMode: 'ByDate' | 'ByWeek'
}
export interface DateSelection {
  startDate: string
  endDate: string
  quick: QuickRange
  compare: boolean
  compareMode: 'ByDate' | 'ByWeek'
}

export function quickDateSelection(quick: Exclude<QuickRange, 'custom'>, today = dayjs().format('YYYY-MM-DD')): DateSelection {
  const now = dayjs(today)
  let start = now
  let end = now
  if (quick === 'yesterday') start = end = now.subtract(1, 'day')
  if (quick === 'thisWeek') start = now.startOf('isoWeek')
  if (quick === 'lastWeek') {
    start = now.subtract(1, 'week').startOf('isoWeek')
    end = start.add(6, 'day')
  }
  if (quick === 'thisMonth') start = now.startOf('month')
  if (quick === 'lastMonth') {
    start = now.subtract(1, 'month').startOf('month')
    end = start.endOf('month')
  }
  return { startDate: start.format('YYYY-MM-DD'), endDate: end.format('YYYY-MM-DD'), quick, compare: true,
    compareMode: quick.endsWith('Month') ? 'ByDate' : 'ByWeek' }
}

// 按周同比固定往前推 52 周整：星期几不变，也是离去年同一天最近的同星期几。
// 不能按 ISO 周号去找去年：有第 53 周的年份（如 2026 年）从第 53 周起一整年都会多退一周。
// 与员工 App（reports/periods.ts）、后端 MobileProductReportRange 同一规则，要一起改。
const LAST_YEAR_OFFSET_DAYS = 364

export function reportPeriod(selection: DateSelection): ReportPeriod {
  const { startDate, endDate, compareMode } = selection
  const result: ReportPeriod = { startDate, endDate, compareMode }
  if (!selection.compare) return result
  const start = dayjs(startDate)
  const compareStart = compareMode === 'ByWeek' ? start.subtract(LAST_YEAR_OFFSET_DAYS, 'day') : start.subtract(1, 'year')
  return { ...result, compareStartDate: compareStart.format('YYYY-MM-DD'),
    compareEndDate: compareStart.add(dayjs(endDate).diff(start, 'day'), 'day').format('YYYY-MM-DD') }
}

export function validPeriod(start: string, end: string): boolean {
  return [start, end].every(value => /^\d{4}-\d{2}-\d{2}$/.test(value) && dayjs(value).format('YYYY-MM-DD') === value)
    && end >= start && dayjs(end).diff(dayjs(start), 'day') < MAX_REPORT_DAYS
}

export function growth(current: number | null | undefined, previous: number | null | undefined): number | 'new' | null {
  if (current == null || previous == null) return null
  if (previous === 0) return current === 0 ? 0 : 'new'
  return (current - previous) / Math.abs(previous)
}

export function completeSum(values: (number | null | undefined)[]): number | null {
  return values.some(value => value == null) ? null : values.reduce<number>((sum, value) => sum + (value ?? 0), 0)
}

export function margin(profit: number | null, revenue: number): number | null {
  return profit == null || revenue === 0 ? null : profit / revenue
}

export function normalizeKeyword(value: string): string {
  return value.trim().replace(/\s+/g, ' ')
}

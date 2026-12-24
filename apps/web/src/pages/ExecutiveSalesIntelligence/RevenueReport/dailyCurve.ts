import dayjs from 'dayjs'
import isoWeek from 'dayjs/plugin/isoWeek'
import { normalizeBranchKey } from './hourlyCumulative'
import { getHierarchyBranchCode } from './logic'
import type { RevenueWeeklyNode } from './types'

dayjs.extend(isoWeek)

/**
 * 多日区间的「日曲线对比」：全部取自整页快照的周层级（周 → 分店 → 日期），不另发请求。
 * 传入的周层级必须是对齐到截止整点之后的，这样今天与页面卡片同一口径，合计才对得上。
 */

export type DailyMetric = 'revenue' | 'orders' | 'aov'

/** 超过这个天数时一天一个点已看不清，改为按 ISO 周汇总。 */
export const MAX_DAILY_POINTS = 92

const DAY_MS = 86_400_000

export interface DailyPoint {
  /** 该点覆盖的本期日期；按天时首尾相同，按周汇总时为该周落在区间内的首尾日。 */
  startDate: string
  endDate: string
  compareStartDate: string | null
  compareEndDate: string | null
  revenue: number
  compareRevenue: number
  orders: number
  compareOrders: number
}

export interface DailyCurveValue {
  current: number | null
  compare: number | null
  difference: number | null
}

export interface DailyCurveSummary {
  current: number | null
  compare: number | null
  ahead: number
  behind: number
  level: number
  /** 同期没有销售、不参与单日比较的点数。 */
  withoutCompare: number
  bestIndex: number | null
  worstIndex: number | null
}

interface DailyTotals {
  revenue: number
  compareRevenue: number
  orders: number
  compareOrders: number
}

const emptyTotals = (): DailyTotals => ({ revenue: 0, compareRevenue: 0, orders: 0, compareOrders: 0 })

function finiteOrZero(value: number | null | undefined) {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function toUtcDay(date: string) {
  return Date.parse(`${date}T00:00:00Z`)
}

function addDays(date: string, days: number) {
  return new Date(toUtcDay(date) + days * DAY_MS).toISOString().slice(0, 10)
}

export function getWeekday(date: string) {
  return new Date(toUtcDay(date)).getUTCDay()
}

/**
 * 周层级 → 每日序列。区间内没有任何记录的日期补 0（闭店），保证横轴连续；
 * 同期日期由后端按「区间内第几天」平移到本期日期，这里用同样的偏移还原成真实日期供提示显示。
 */
export function buildDailyPoints(
  nodes: readonly RevenueWeeklyNode[],
  range: { startDate: string; endDate: string; compareStartDate?: string },
  branchCode: string | null,
): DailyPoint[] {
  const branchKey = branchCode ? normalizeBranchKey(branchCode) : null
  const byDate = new Map<string, DailyTotals>()
  for (const week of nodes) {
    for (const branch of week.children ?? []) {
      if (branchKey && normalizeBranchKey(getHierarchyBranchCode(branch)) !== branchKey) continue
      for (const day of branch.children ?? []) {
        if (day.level !== 'date') continue
        const totals = byDate.get(day.hierarchy) ?? emptyTotals()
        totals.revenue += finiteOrZero(day.revenue)
        totals.compareRevenue += finiteOrZero(day.revenueLY)
        totals.orders += finiteOrZero(day.orders)
        totals.compareOrders += finiteOrZero(day.ordersLY)
        byDate.set(day.hierarchy, totals)
      }
    }
  }
  const dayCount = Math.round((toUtcDay(range.endDate) - toUtcDay(range.startDate)) / DAY_MS) + 1
  return Array.from({ length: Math.max(0, dayCount) }, (_, index) => {
    const date = addDays(range.startDate, index)
    const compareDate = range.compareStartDate ? addDays(range.compareStartDate, index) : null
    return {
      startDate: date,
      endDate: date,
      compareStartDate: compareDate,
      compareEndDate: compareDate,
      ...(byDate.get(date) ?? emptyTotals()),
    }
  })
}

/** 按 ISO 周汇总；首尾不满一周时两期天数仍相同，可以直接比较。 */
export function groupPointsByWeek(points: readonly DailyPoint[]): DailyPoint[] {
  const weeks: DailyPoint[] = []
  let weekKey = ''
  for (const point of points) {
    const key = dayjs(point.startDate).startOf('isoWeek').format('YYYY-MM-DD')
    const last = weeks[weeks.length - 1]
    if (!last || key !== weekKey) {
      weeks.push({ ...point })
      weekKey = key
      continue
    }
    last.endDate = point.endDate
    last.compareEndDate = point.compareEndDate
    last.revenue += point.revenue
    last.compareRevenue += point.compareRevenue
    last.orders += point.orders
    last.compareOrders += point.compareOrders
  }
  return weeks
}

/** 同期当天没有任何销售（多为闭店）：按 0 算会得出没有意义的涨幅，单日比较时排除。 */
export function hasNoCompareSales(point: DailyPoint) {
  return point.compareRevenue === 0 && point.compareOrders === 0
}

/** 今天开门前或首个整点未结束时两期都还是 0，这个点还没有内容，不画也不提示「同期无销售」。 */
export function isPointNotStarted(point: DailyPoint, isLive: boolean) {
  return isLive && point.revenue === 0 && point.orders === 0 && hasNoCompareSales(point)
}

function metricValue(metric: DailyMetric, revenue: number, orders: number) {
  if (metric === 'revenue') return revenue
  if (metric === 'orders') return orders
  return orders > 0 ? revenue / orders : null
}

/** 浮点相加的尾差会让本应持平的一天变成 ±$0.00，统一取到分。 */
function toCents(value: number) {
  const rounded = Math.round(value * 100) / 100
  return rounded === 0 ? 0 : rounded
}

function valueOf(metric: DailyMetric, totals: DailyTotals, compareVisible: boolean): DailyCurveValue {
  const current = metricValue(metric, totals.revenue, totals.orders)
  const compare = compareVisible ? metricValue(metric, totals.compareRevenue, totals.compareOrders) : null
  return { current, compare, difference: current === null || compare === null ? null : toCents(current - compare) }
}

/**
 * 曲线上每个点的本期、同期与差额。
 * 每日口径：同期没有销售的点 compare 为 null，曲线在此断开；
 * 累计口径：照常累加，累计客单价用累计销售额 ÷ 累计订单数，不能平均每日客单价。
 */
export function buildCurveValues(
  points: readonly DailyPoint[],
  { metric, cumulative, compare, liveLastPoint = false }: {
    metric: DailyMetric
    cumulative: boolean
    compare: boolean
    liveLastPoint?: boolean
  },
): DailyCurveValue[] {
  const running = emptyTotals()
  return points.map((point, index) => {
    if (isPointNotStarted(point, liveLastPoint && index === points.length - 1)) {
      return { current: null, compare: null, difference: null }
    }
    if (!cumulative) return valueOf(metric, point, compare && !hasNoCompareSales(point))
    running.revenue += point.revenue
    running.compareRevenue += point.compareRevenue
    running.orders += point.orders
    running.compareOrders += point.compareOrders
    return valueOf(metric, running, compare)
  })
}

/** 区间合计与领先 / 落后统计；始终按单点比较，不随「累计」口径变化。 */
export function summarizeDailyPoints(
  points: readonly DailyPoint[],
  metric: DailyMetric,
  compare: boolean,
  liveLastPoint = false,
): DailyCurveSummary {
  const totals = points.reduce<DailyTotals>((sum, point) => ({
    revenue: sum.revenue + point.revenue,
    compareRevenue: sum.compareRevenue + point.compareRevenue,
    orders: sum.orders + point.orders,
    compareOrders: sum.compareOrders + point.compareOrders,
  }), emptyTotals())
  const summary: DailyCurveSummary = {
    current: metricValue(metric, totals.revenue, totals.orders),
    compare: compare ? metricValue(metric, totals.compareRevenue, totals.compareOrders) : null,
    ahead: 0,
    behind: 0,
    level: 0,
    withoutCompare: 0,
    bestIndex: null,
    worstIndex: null,
  }
  if (!compare) return summary
  const values = buildCurveValues(points, { metric, cumulative: false, compare, liveLastPoint })
  values.forEach(({ difference }, index) => {
    if (difference === null) {
      if (!isPointNotStarted(points[index]!, liveLastPoint && index === points.length - 1)) summary.withoutCompare += 1
      return
    }
    if (difference > 0) {
      summary.ahead += 1
      if (summary.bestIndex === null || difference > values[summary.bestIndex]!.difference!) summary.bestIndex = index
    } else if (difference < 0) {
      summary.behind += 1
      if (summary.worstIndex === null || difference < values[summary.worstIndex]!.difference!) summary.worstIndex = index
    } else {
      summary.level += 1
    }
  })
  return summary
}

/** 两期首日星期相差几天；0 表示同星期几对齐。按日期同比时通常差 1 天，闰年后差 2 天。 */
export function getWeekdayOffset(startDate: string, compareStartDate: string | null | undefined) {
  if (!compareStartDate) return 0
  return (getWeekday(startDate) - getWeekday(compareStartDate) + 7) % 7
}

/** 纵轴刻度取 1/2/2.5/5 × 10ⁿ，最多 7 格；整天净退款为负时向下延伸，否则从 0 开始。 */
export function getCurveScale(values: readonly (number | null)[]) {
  const finite = values.filter((value): value is number => value !== null && Number.isFinite(value))
  const top = Math.max(0, ...finite) * 1.08
  const bottom = Math.min(0, ...finite) * 1.08
  const span = top - bottom || 1
  const magnitude = 10 ** Math.floor(Math.log10(span / 7))
  const step = [1, 2, 2.5, 5, 10].map(factor => factor * magnitude).find(value => span / value <= 7) ?? 10 * magnitude
  const min = Math.floor(bottom / step) * step
  const max = Math.max(min + step, Math.ceil(top / step) * step)
  const ticks: number[] = []
  // 按格数生成，避免小数步长累加误差漏掉最后一格。
  for (let index = 0; index <= Math.round((max - min) / step); index += 1) ticks.push(Number((min + index * step).toFixed(6)))
  return { min: min === 0 ? 0 : min, max, ticks }
}

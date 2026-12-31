import assert from 'node:assert/strict'
import {
  buildCurveValues,
  buildDailyPoints,
  getCurveScale,
  getWeekdayOffset,
  groupPointsByWeek,
  isPointNotStarted,
  summarizeDailyPoints,
  type DailyPoint,
} from './dailyCurve'
import { alignRangeBranchesToCutoff, alignRangeWeeklyToCutoff, groupHourlySeriesByBranch } from './hourlyCumulative'
import type { RevenueBranch, RevenueHourly, RevenueWeeklyNode } from './types'

type Day = [date: string, revenue: number, revenueLY: number, orders: number, ordersLY: number]

const sum = (rows: readonly RevenueWeeklyNode[], key: 'revenue' | 'revenueLY' | 'orders' | 'ordersLY') => rows.reduce((total, row) => total + row[key], 0)
const total = (children: RevenueWeeklyNode[]) => ({
  revenue: sum(children, 'revenue'), revenueLY: sum(children, 'revenueLY'),
  orders: sum(children, 'orders'), ordersLY: sum(children, 'ordersLY'), aov: 0, aovLY: 0, children,
})
const branch = (week: string, code: string, days: Day[]): RevenueWeeklyNode => ({
  key: `w${week}-${code}`, level: 'branch', hierarchy: `${code} 店`,
  ...total(days.map(([date, revenue, revenueLY, orders, ordersLY]) => ({
    key: `w${week}-${code}-${date.replace(/-/g, '')}`, level: 'date' as const, hierarchy: date,
    revenue, revenueLY, orders, ordersLY, aov: 0, aovLY: 0,
  }))),
})
const week = (key: string, branches: RevenueWeeklyNode[]): RevenueWeeklyNode => ({
  key: `w${key}`, level: 'week', hierarchy: key, ...total(branches),
})

// 后端按周倒序返回；2026-12-31 与 2027-01-03 同属 ISO 2026-W53，2027-01-04 起是 2027-W01。
const nodes = [
  week('2027-01', [branch('2027-01', 'B-02', [['2027-01-04', 70, 60, 7, 6]])]),
  week('2026-53', [
    branch('2026-53', 'A01', [['2027-01-02', 30, 40, 3, 2], ['2026-12-31', 100, 80, 10, 10]]),
    branch('2026-53', 'B-02', [['2026-12-31', 50, 50, 5, 5]]),
  ]),
]
const range = { startDate: '2026-12-31', endDate: '2027-01-04', compareStartDate: '2025-12-31' }

const all = buildDailyPoints(nodes, range, null)
assert.deepEqual(all.map(point => point.startDate),
  ['2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03', '2027-01-04'], '跨年跨 ISO 周必须按日期升序且连续')
assert.deepEqual(all.map(point => point.revenue), [150, 0, 30, 0, 70], '同日多店相加，没有记录的日期补 0')
assert.equal(all[0]!.compareStartDate, '2025-12-31')
assert.equal(all[4]!.compareStartDate, '2026-01-04', '同期日期按区间内第几天还原')
assert.deepEqual(buildDailyPoints(nodes, range, ' b-02 ').map(point => point.revenue), [50, 0, 0, 0, 70],
  '分店代码忽略大小写与空格，且代码本身可含连字符')
assert.equal(buildDailyPoints(nodes, { startDate: '2026-12-31', endDate: '2027-01-04' }, null)[0]!.compareStartDate, null)

// 每日口径：同期没有销售的日期断开，不得算成 100% 增长。
const daily = buildCurveValues(all, { metric: 'revenue', cumulative: false, compare: true })
assert.deepEqual(daily.map(value => value.compare), [130, null, 40, null, 60])
assert.deepEqual(daily.map(value => value.difference), [20, null, -10, null, 10])
assert.ok(buildCurveValues(all, { metric: 'revenue', cumulative: false, compare: false }).every(value => value.compare === null && value.difference === null),
  '关闭对比或同期未齐时不得画出同期')

// 累计口径：同期为 0 的日期照常累加；累计客单价 = 累计销售额 ÷ 累计订单数。
const cumulative = buildCurveValues(all, { metric: 'revenue', cumulative: true, compare: true })
assert.deepEqual(cumulative.map(value => value.current), [150, 150, 180, 180, 250])
assert.deepEqual(cumulative.map(value => value.compare), [130, 130, 170, 170, 230])
const cumulativeAov = buildCurveValues(all, { metric: 'aov', cumulative: true, compare: true })
assert.equal(cumulativeAov[4]!.current, 250 / 25, '累计客单价不能平均每日客单价')
assert.equal(buildCurveValues(all, { metric: 'aov', cumulative: false, compare: true })[1]!.current, null, '没有订单时客单价为空而不是 0')

const summary = summarizeDailyPoints(all, 'revenue', true)
assert.deepEqual(summary, { current: 250, compare: 230, ahead: 2, behind: 1, level: 0, withoutCompare: 2, bestIndex: 0, worstIndex: 2 })
assert.equal(summarizeDailyPoints(all, 'aov', true).current, 10)
assert.deepEqual(summarizeDailyPoints(all, 'revenue', false),
  { current: 250, compare: null, ahead: 0, behind: 0, level: 0, withoutCompare: 0, bestIndex: null, worstIndex: null })
const point = (startDate: string, revenue: number, compareRevenue: number, orders = 1, compareOrders = 1): DailyPoint => ({
  startDate, endDate: startDate, compareStartDate: null, compareEndDate: null, revenue, compareRevenue, orders, compareOrders,
})
assert.equal(summarizeDailyPoints([point('2026-12-01', 0.1 + 0.2, 0.3)], 'revenue', true).level, 1, '浮点尾差不得算作领先')

// 今天还没开始：不画点，也不计入「同期没有销售」。
const notStarted = [point('2026-12-23', 10, 8), point('2026-12-24', 0, 0, 0, 0)]
assert.equal(isPointNotStarted(notStarted[1]!, true), true)
assert.equal(isPointNotStarted(notStarted[1]!, false), false, '历史日期两期都为 0 是闭店，不是未开始')
assert.equal(buildCurveValues(notStarted, { metric: 'revenue', cumulative: true, compare: true, liveLastPoint: true })[1]!.current, null)
assert.equal(summarizeDailyPoints(notStarted, 'revenue', true, true).withoutCompare, 0)

// 按周汇总：ISO 周边界跨年不拆开，合计不变。
const weeks = groupPointsByWeek(all)
assert.deepEqual(weeks.map(item => [item.startDate, item.endDate, item.revenue]),
  [['2026-12-31', '2027-01-03', 180], ['2027-01-04', '2027-01-04', 70]])
assert.deepEqual([weeks[0]!.compareStartDate, weeks[0]!.compareEndDate], ['2025-12-31', '2026-01-03'])
assert.equal(all[0]!.endDate, '2026-12-31', '按周汇总不得改动每日序列')

assert.equal(getWeekdayOffset('2026-12-01', '2025-12-01'), 1, '按日期同比：周二对周一')
assert.equal(getWeekdayOffset('2026-12-01', '2025-12-02'), 0, '按周同比：同为周二')
assert.equal(getWeekdayOffset('2024-12-01', '2023-12-01'), 2, '跨闰日差两天')
assert.equal(getWeekdayOffset('2026-12-01', undefined), 0)

assert.deepEqual(getCurveScale([10_194, null]), { min: 0, max: 12_000, ticks: [0, 2_000, 4_000, 6_000, 8_000, 10_000, 12_000] })
assert.equal(getCurveScale([15.3]).max, 17.5)
assert.deepEqual(getCurveScale([]).ticks[0], 0, '没有数据时刻度仍然有效')
const negative = getCurveScale([-50, 100])
assert.ok(negative.min <= -54 && negative.max >= 108 && negative.ticks.includes(0), '净退款为负的日期不得画到图外')

// 含今天的区间：各日之和必须等于页面分店排行对齐后的合计。
const lastDate = '2026-12-24'
const rawWeekly = [week('2026-52', [branch('2026-52', 'A01', [['2026-12-23', 300, 250, 30, 25], [lastDate, 200, 400, 20, 40]])])]
const row = (revenue: number, revenueLY: number, orderCount: number, orderCountLY: number): RevenueBranch => ({
  rank: 1, branchCode: 'A01', branchName: 'A01 店', revenue, revenueLY, orderCount, orderCountLY, aov: 0, aovLY: 0,
})
const hour = (value: string, revenue: number, revenueLY: number, orderCount: number, orderCountLY: number): RevenueHourly => ({
  hour: value, branchCode: 'A01', revenue, revenueLY, orderCount, orderCountLY, percentage: 0, isPeak: false,
})
const series = groupHourlySeriesByBranch([hour('09:00', 120, 100, 12, 10), hour('15:00', 80, 300, 8, 30)])
const [aligned] = alignRangeBranchesToCutoff([row(500, 650, 50, 65)], [row(200, 400, 20, 40)], series, 15)
const alignedPoints = buildDailyPoints(alignRangeWeeklyToCutoff(rawWeekly, lastDate, series, 15),
  { startDate: '2026-12-23', endDate: lastDate, compareStartDate: '2025-12-23' }, 'A01')
const alignedSummary = summarizeDailyPoints(alignedPoints, 'revenue', true, true)
assert.deepEqual([alignedSummary.current, alignedSummary.compare], [aligned!.revenue, aligned!.revenueLY], '弹窗合计必须与页面卡片一致')
assert.deepEqual([alignedPoints[1]!.revenue, alignedPoints[1]!.compareRevenue], [120, 100], '今天与同期对应日只算到同一整点')

console.log('营业额日曲线每日序列、累计、按周汇总与口径一致性：通过')

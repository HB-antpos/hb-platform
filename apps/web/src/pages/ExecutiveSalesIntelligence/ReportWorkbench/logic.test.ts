import assert from 'node:assert/strict'
import dayjs from 'dayjs'
import { completeSum, growth, margin, normalizeKeyword, quickDateSelection, reportPeriod, validPeriod } from './logic'

assert.deepEqual(quickDateSelection('thisWeek', '2026-09-02'), {
  startDate: '2026-08-31', endDate: '2026-09-02', quick: 'thisWeek', compare: true, compareMode: 'ByWeek',
})
assert.equal(quickDateSelection('thisMonth', '2026-09-02').endDate, '2026-09-02')
assert.equal(quickDateSelection('lastMonth', '2024-03-01').endDate, '2024-02-29')
assert.equal(reportPeriod(quickDateSelection('today', '2021-01-01')).compareStartDate, '2020-01-03')
// 2026 年有 53 个 ISO 周、2025 年只有 52 个：按周号找去年，2026-12-28 到 2028-01-02 会多退一周。
for (const [date, expected] of [
  ['2026-12-27', '2025-12-28'], ['2026-12-28', '2025-12-29'], ['2026-12-29', '2025-12-30'],
  ['2027-01-04', '2026-01-05'], ['2027-06-15', '2026-06-16'], ['2028-01-02', '2027-01-03'], ['2028-02-29', '2027-03-02'],
] as const) {
  const period = reportPeriod(quickDateSelection('today', date))
  assert.deepEqual([period.compareStartDate, period.compareEndDate], [expected, expected], `${date} 的按周同比`)
}
const lastWeek = reportPeriod(quickDateSelection('lastWeek', '2027-01-05'))
assert.deepEqual([lastWeek.startDate, lastWeek.endDate, lastWeek.compareStartDate, lastWeek.compareEndDate],
  ['2026-12-28', '2027-01-03', '2025-12-29', '2026-01-04'], '第 53 周仍是整周对整周')
// 逐日核对 10 年：同期必须是同星期几，且离去年同一天不超过 3 天。
for (let offset = 0; offset < 3660; offset += 1) {
  const date = dayjs('2024-01-01').add(offset, 'day')
  const key = date.format('YYYY-MM-DD')
  const compare = dayjs(reportPeriod(quickDateSelection('today', key)).compareStartDate)
  assert.equal(compare.day(), date.day(), `${key} 同期星期几必须相同`)
  assert.ok(Math.abs(compare.diff(date.subtract(1, 'year'), 'day')) <= 3, `${key} 同期偏离去年同一天超过 3 天`)
}
assert.equal(reportPeriod({ ...quickDateSelection('today', '2026-12-29'), compareMode: 'ByDate' }).compareStartDate, '2025-12-29', '按日期同比不受影响')
assert.equal(reportPeriod({ ...quickDateSelection('today', '2026-09-01'), compare: false }).compareStartDate, undefined)
assert.equal(validPeriod('2026-02-30', '2026-03-01'), false)
assert.equal(validPeriod('2026-09-06', '2026-09-01'), false)
assert.equal(validPeriod('2024-09-22', '2026-09-22'), true, '两年区间可查')
assert.equal(validPeriod('2024-09-21', '2026-09-22'), false, '超过两年拒绝')
assert.equal(growth(0, 0), 0)
assert.equal(growth(10, 0), 'new')
assert.equal(growth(10, null), null)
assert.equal(completeSum([10, null]), null)
assert.equal(completeSum([10, 0]), 10)
assert.equal(margin(10, 40), 0.25)
assert.equal(margin(0, 0), null)
assert.equal(normalizeKeyword('  玛索   Notebook  '), '玛索 Notebook')
console.log('报表日期、零基数、毛利完整性：通过')

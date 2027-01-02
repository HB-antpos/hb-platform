import assert from 'node:assert/strict'

import type { StocktakeOtherArea } from '../../../../types/storeInventory'
import type { StocktakeArea, StocktakeLine } from '../../../../types/storeStocktake'
import { zhPageText as tr, zhStocktakeText as t } from '../zhText.fixture'
import { parseStocktakeFilters, stocktakeParams } from './filters'
import { areaNames, areaStateOf, countAreaLabel, hasAmounts, movedOrder, otherAreaText, otherAreaWarning, toCountQuery } from './logic'

// 盘点页签的纯逻辑：地址栏、区域状态、上移下移、其它区域那几件怎么来的。

const TODAY = '2027-01-28'

// ---- 地址栏 ----

const parse = (search: string) => parseStocktakeFilters(new URLSearchParams(search))
assert.deepEqual(parse('area=A1&status=in-progress&days=7'), { areaGuid: 'A1', status: 'in-progress', range: 7 })
assert.deepEqual(parse('area=%20&status=done&days=5'), { areaGuid: undefined, status: undefined, range: 90 }, '不认识的都当没选，默认近 90 天')
assert.equal(parse('days=0').range, 0, '0 = 不限日期，不能当成没写')
assert.deepEqual(stocktakeParams(parse('')), { area: undefined, status: undefined, days: undefined }, '默认值不写进地址')
assert.equal(stocktakeParams(parse('days=0')).days, '0')

assert.deepEqual(
  toCountQuery('1013', { areaGuid: 'A1', status: 'submitted', range: 7 }, TODAY),
  { storeCode: '1013', areaGuid: 'A1', status: 'submitted', from: '2027-01-22' },
  '近 7 天含今天',
)
assert.equal(toCountQuery('1013', { range: 0 }, TODAY).from, undefined)

// ---- 区域 ----

const area = (areaGuid: string, more: Partial<StocktakeArea> = {}): StocktakeArea =>
  ({ areaGuid, name: `过道 ${areaGuid}`, sortOrder: 0, isActive: true, ...more })
const countedOn = (date: string, daysSinceCounted: number) => ({ lastCountedAt: `${date}T10:00:00`, lastLineCount: 200, daysSinceCounted })
const openCount = { countGuid: 'c1', startedAt: '2027-01-28T13:50:00', counterName: 'Emma', lineCount: 86 }

assert.deepEqual(areaStateOf(area('1', countedOn('2027-01-25', 3)), TODAY), { kind: 'this-month' })
assert.deepEqual(areaStateOf(area('1', countedOn('2027-01-14', 14)), TODAY), { kind: 'this-month' }, '刚好 14 天还不算久')
assert.deepEqual(areaStateOf(area('1', countedOn('2027-01-13', 15)), TODAY), { kind: 'overdue', days: 15 }, '本月盘过，但超过 14 天：该再盘了')
assert.deepEqual(areaStateOf(area('1', countedOn('2027-01-30', 3)), '2027-02-02'), { kind: 'earlier', days: 3 }, '上个月底盘的，不能写成本月已盘')
assert.deepEqual(areaStateOf(area('1'), TODAY), { kind: 'never' })
assert.deepEqual(areaStateOf(area('1', { ...countedOn('2026-12-19', 40), openCount }), TODAY), { kind: 'counting', lineCount: 86 }, '正在盘的先写正在盘')
assert.deepEqual(areaStateOf(area('1', { ...countedOn('2026-12-19', 40), isActive: false }), TODAY), { kind: 'inactive' })

const areas = [
  area('1', countedOn('2027-01-25', 3)),
  area('2', { ...countedOn('2026-12-19', 40), openCount }),
  area('3', { openCount }),
  area('4', countedOn('2026-12-24', 35)),
  area('5'),
  area('6', { isActive: false }),
  area('7', { ...countedOn('2026-11-30', 59), isActive: false }),
]
assert.deepEqual(areaNames(areas), {
  counting: ['过道 2', '过道 3'],
  overdue: ['过道 2', '过道 4'],
  never: ['过道 5'],
}, '停用的都不算；正在盘、还没提交的不说成没盘过')

assert.deepEqual(movedOrder(areas, '2', -1), ['2', '1', '3', '4', '5'])
assert.deepEqual(movedOrder(areas, '2', 1), ['1', '3', '2', '4', '5'], '只排在用的，停用的不交')
assert.equal(movedOrder(areas, '1', -1), null, '已经在最前面')
assert.equal(movedOrder(areas, '5', 1), null, '在用的里已经是最后一个')
assert.equal(movedOrder(areas, '6', 1), null)

// ---- 盘点单 ----

assert.equal(countAreaLabel({ areaName: '过道 3' }, tr), '过道 3')
assert.equal(countAreaLabel({}, tr), '单品盘点')

const other = (more: Partial<StocktakeOtherArea> = {}): StocktakeOtherArea =>
  ({ areaGuid: 'a6', areaName: '过道 6', countedAt: '2027-01-12T10:00:00', countedQuantity: 5, soldQuantity: 2, movedQuantity: 0, remaining: 3, ...more })
assert.equal(otherAreaText(other(), TODAY, t), '过道 6：01-12 盘到 5，之后卖了 2')
assert.equal(otherAreaText(other({ soldQuantity: 0 }), TODAY, t), '过道 6：01-12 盘到 5', '没卖过就不写卖了 0')
assert.equal(otherAreaText(other({ areaName: undefined }), TODAY, t), '已删除的区域：01-12 盘到 5，之后卖了 2')
assert.equal(otherAreaWarning(other(), t), null)
assert.equal(otherAreaWarning(other({ movedQuantity: 6 }), t), '其间另有 6 件进出没算进来，最好把那里也盘一下')
assert.equal(otherAreaWarning(other({ movedQuantity: -6 }), t), '其间另有 6 件进出没算进来，最好把那里也盘一下', '出去的也写几件，不写负数')

const line = (differenceAmount?: number) => ({ result: { differenceAmount } }) as StocktakeLine
assert.equal(hasAmounts([line(), { } as StocktakeLine]), false, '一个金额都没有 = 没权限看')
assert.equal(hasAmounts([line(), line(0)]), true)

console.log('storeInventory stocktake/logic.test: ok')

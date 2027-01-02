import assert from 'node:assert/strict'

import type { AllocationItem, AllocationSuggestions } from '../../../types/storeAllocation'
import { draftKey } from './draftStore'
import {
  coverRangeText,
  displayMinOrder,
  EMPTY_SUGGESTIONS,
  hasSuggestedQuantity,
  indexSuggestions,
  pageFills,
  summarizeCover,
} from './suggestions'

// 建议配货量的纯逻辑：接口给的一页建议怎么摆到格子上、哪些格子可以一键填、覆盖天数怎么说、最小订货量写哪个。

const store = (storeCode: string, orderCycleDays = 14, leadTimeDays = 7, safetyDays = 7) => ({
  storeCode, orderCycleDays, leadTimeDays, safetyDays, coverDays: orderCycleDays + leadTimeDays + safetyDays,
})
const data: AllocationSuggestions = {
  stores: [store('1013'), store('1020'), store('1099')],
  products: [{ productCode: 'P1', minOrderQuantity: 12 }, { productCode: 'P2', minOrderQuantity: 1 }],
  suggestions: [
    { productCode: 'P1', storeCode: '1020', quantity: 24, forecastDailySales: 0.9 },
    { productCode: 'P1', storeCode: '1013', quantity: 48, forecastDailySales: 1.5, onOrderQuantity: 12 },
    // 不用配，只是有货在路上。
    { productCode: 'P2', storeCode: '1013', quantity: 0, forecastDailySales: 0.2, onOrderQuantity: 6 },
    { productCode: 'P2', storeCode: '1020', quantity: 36, sellsElsewhere: true, sellingStoreCount: 8, averageStoreSales28Days: 42 },
    // 这家店已经不在矩阵的列里了（两次请求之间刚停用）。
    { productCode: 'P1', storeCode: '1099', quantity: 60 },
  ],
}
const columns = new Set(['1013', '1020'])

// ---- 摆到格子上 ----
assert.equal(indexSuggestions(null, columns), EMPTY_SUGGESTIONS, '还没取到：什么都没有')
assert.equal(indexSuggestions(undefined, columns), EMPTY_SUGGESTIONS)
const index = indexSuggestions(data, columns)
assert.deepEqual(index.cells.get(draftKey('P1', '1013')), data.suggestions[1], '格子按「商品 + 分店」找自己的建议，键和草稿一样')
assert.equal(index.cells.get(draftKey('P2', '1013'))?.onOrderQuantity, 6, '不用配、只有在路上的也带着，格子上要标「已订」')
assert.equal(index.cells.get(draftKey('P1', '1099')), undefined, '不在列里的店不要')
assert.equal(index.cells.size, 4)
assert.deepEqual([...index.stores.keys()], ['1013', '1020'], '天数也只留列里的店')
assert.deepEqual([...index.minOrders], [['P1', 12], ['P2', 1]])

// ---- 哪些格子可以一键填 ----
assert.deepEqual(index.fills.get('P1'), [
  { productCode: 'P1', storeCode: '1013', quantity: 48 },
  { productCode: 'P1', storeCode: '1020', quantity: 24 },
], '一行里有建议量的格子，按分店编码排；看不见的那家店不能填进去')
assert.deepEqual(index.fills.get('P2'), [{ productCode: 'P2', storeCode: '1020', quantity: 36 }], '建议量是 0 的不填；别店好卖的首批量照填')
assert.equal(index.fills.get('P3'), undefined)

const item = (productCode: string): AllocationItem => ({ productCode, cells: [] } as unknown as AllocationItem)
assert.deepEqual(pageFills([item('P2'), item('P3'), item('P1')], index), [
  { productCode: 'P2', storeCode: '1020', quantity: 36 },
  { productCode: 'P1', storeCode: '1013', quantity: 48 },
  { productCode: 'P1', storeCode: '1020', quantity: 24 },
], '整页：只算这一页上的商品，按页面上的顺序')
assert.deepEqual(pageFills([item('P3')], index), [])
assert.deepEqual(pageFills([item('P1')], EMPTY_SUGGESTIONS), [], '建议量还在取的时候一格也不填')

// ---- 有没有建议量 ----
assert.equal(hasSuggestedQuantity(undefined), false)
assert.equal(hasSuggestedQuantity({ productCode: 'P1', storeCode: '1013', quantity: 0 }), false)
assert.equal(hasSuggestedQuantity({ productCode: 'P1', storeCode: '1013', quantity: -12 }), false)
assert.equal(hasSuggestedQuantity({ productCode: 'P1', storeCode: '1013', quantity: 1.5 }), false, '配货量只认整数')
assert.equal(hasSuggestedQuantity({ productCode: 'P1', storeCode: '1013', quantity: Number.NaN }), false)
assert.equal(hasSuggestedQuantity({ productCode: 'P1', storeCode: '1013', quantity: 12 }), true)
// 接口万一给了不对的数：不摆进可以填的格子里。
assert.equal(indexSuggestions({ ...data, suggestions: [{ productCode: 'P1', storeCode: '1013', quantity: 1.5 }] }, columns).fills.size, 0)

// ---- 覆盖天数怎么说 ----
assert.deepEqual(summarizeCover([]), { kind: 'none' }, '没有算得出建议量的店')
assert.deepEqual(summarizeCover(index.stores.values()), { kind: 'same', orderCycleDays: 14, leadTimeDays: 7, safetyDays: 7, coverDays: 28 })
assert.deepEqual(
  summarizeCover([store('1013'), store('1020', 14, 2, 5), store('1021', 7, 3, 4)]),
  { kind: 'mixed', minDays: 14, maxDays: 28 },
  '有的店单独设过：只说范围',
)
assert.deepEqual(
  summarizeCover([store('1013', 14, 7, 7), store('1020', 21, 0, 7)]),
  { kind: 'mixed', minDays: 28, maxDays: 28 },
  '合计一样、拆开不一样也算不一样：三个数写不成一句',
)
assert.equal(coverRangeText(14, 28), '14–28')
assert.equal(coverRangeText(28, 28), '28', '各店合计一样时只写一个数，不写成 28–28')

// ---- 「仓库参考」写哪个最小订货量 ----
assert.equal(displayMinOrder(12, undefined), 12, '建议量没到：仓库档案里的')
assert.equal(displayMinOrder(undefined, undefined), undefined)
assert.equal(displayMinOrder(12, 24), 24, '建议量到了：生效的那个（总部手工设的优先）')
assert.equal(displayMinOrder(undefined, 6), 6, '档案里没填、历史上有：写生效的')
assert.equal(displayMinOrder(undefined, 1), undefined, '生效值是 1、档案里也没填：等于没有要求，不写')
assert.equal(displayMinOrder(12, 1), 1, '档案里写了 12、生效的是 1：照生效的写，不然和建议量对不上')

console.log('storeAllocation suggestions.test: ok')

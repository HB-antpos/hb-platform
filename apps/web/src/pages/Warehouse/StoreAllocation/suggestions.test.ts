import assert from 'node:assert/strict'

import { ALLOCATION_MAX_QUANTITY } from '../../../services/storeAllocationService'
import type { AllocationItem, AllocationSuggestions } from '../../../types/storeAllocation'
import { draftKey } from './draftStore'
import {
  coverRangeText,
  displayMinOrder,
  EMPTY_SUGGESTIONS,
  hasSuggestedQuantity,
  indexSuggestions,
  loadKeyedSuggestions,
  pageFills,
  resolveShownItems,
  resolveSuggestions,
  suggestedItems,
  SuggestionLoadError,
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
const onPage = ['P1', 'P2', 'P3']

// ---- 摆到格子上 ----
assert.equal(indexSuggestions(null, columns, onPage), EMPTY_SUGGESTIONS, '还没取到：什么都没有')
assert.equal(indexSuggestions(undefined, columns, onPage), EMPTY_SUGGESTIONS)
const index = indexSuggestions(data, columns, onPage)
assert.deepEqual(index.cells.get(draftKey('P1', '1013')), data.suggestions[1], '格子按「商品 + 分店」找自己的建议，键和草稿一样')
assert.equal(index.cells.get(draftKey('P2', '1013'))?.onOrderQuantity, 6, '不用配、只有在路上的也带着，格子上要标「已订」')
assert.equal(index.cells.get(draftKey('P1', '1099')), undefined, '不在列里的店不要')
assert.equal(index.cells.size, 4)
assert.deepEqual([...index.stores.keys()], ['1013', '1020'], '天数也只留列里的店')
assert.deepEqual([...index.minOrders], [['P1', 12], ['P2', 1]])

// 不在这一页的商品不要：和不在列里的店一样，填进去了页面上看不见，却会被提交。
const onlyP2 = indexSuggestions(data, columns, ['P2'])
assert.deepEqual([...onlyP2.cells.keys()], [draftKey('P2', '1013'), draftKey('P2', '1020')])
assert.deepEqual([...onlyP2.fills.keys()], ['P2'])
assert.deepEqual([...onlyP2.minOrders], [['P2', 1]])
assert.equal(indexSuggestions(data, columns, []).cells.size, 0)
// 接口给回来的编码去了首尾空白，大小写也可能不同：对得上，而且一律换成矩阵里的写法（格子、草稿、提交认的都是它）。
const spaced = indexSuggestions({
  stores: [store('1013')],
  products: [{ productCode: 'ab-1', minOrderQuantity: 6 }],
  suggestions: [{ productCode: 'ab-1', storeCode: '1013', quantity: 12 }],
}, columns, ['AB-1 '])
assert.equal(spaced.cells.get(draftKey('AB-1 ', '1013'))?.quantity, 12)
assert.deepEqual(spaced.fills.get('AB-1 '), [{ productCode: 'AB-1 ', storeCode: '1013', quantity: 12 }], '填进草稿用的是矩阵里的编码')
assert.deepEqual([...spaced.minOrders], [['AB-1 ', 6]])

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
assert.equal(hasSuggestedQuantity({ productCode: 'P1', storeCode: '1013', quantity: ALLOCATION_MAX_QUANTITY }), true)
assert.equal(
  hasSuggestedQuantity({ productCode: 'P1', storeCode: '1013', quantity: ALLOCATION_MAX_QUANTITY + 1 }),
  false,
  '比一格能填的上限还大的不算：填进去整批配货单都会被拒',
)
// 接口万一给了不对的数：不摆进可以填的格子里。
assert.equal(indexSuggestions({ ...data, suggestions: [{ productCode: 'P1', storeCode: '1013', quantity: 1.5 }] }, columns, onPage).fills.size, 0)
assert.equal(
  indexSuggestions({ ...data, suggestions: [{ productCode: 'P1', storeCode: '1013', quantity: ALLOCATION_MAX_QUANTITY + 1 }] }, columns, onPage).fills.size,
  0,
)

// ---- 这一页的建议量现在能不能用 ----
const loaded = { key: 'K2', data }
const ready = { matrixPending: false, key: 'K2', loaded, error: null as unknown }
assert.deepEqual(resolveSuggestions(ready), { phase: 'ready', data }, '键对得上：就是为这一页、这一次取的')
assert.equal(resolveSuggestions({ ...ready, matrixPending: true }).phase, 'pending', '矩阵在取（翻页、换筛选、刷新）：手上的是上一页的，不能再让人填')
assert.equal(resolveSuggestions({ ...ready, key: 'K3' }).phase, 'pending', '换了商品、点了刷新或重试、刚生成过配货单：键变了，手上那份当场作废')
assert.equal(resolveSuggestions({ ...ready, loaded: null }).phase, 'pending', '还没取到过')
assert.equal(resolveSuggestions({ ...ready, loaded: undefined }).phase, 'pending')
// 没取到也只认键：取数钩子上的「出错」要等下一次请求开始才清，比键晚一次渲染。
const failedK2 = new SuggestionLoadError('K2')
assert.equal(resolveSuggestions({ ...ready, loaded: null, error: failedK2 }).phase, 'failed', '没取到：不影响手填，可以重试')
assert.equal(
  resolveSuggestions({ ...ready, key: 'K3', loaded: null, error: failedK2 }).phase,
  'pending',
  '上一页、上一次没取到留下的不算这一页的：翻到下一页的头一帧不能被当成没取到（开着「本页只看有建议的」会整页先摆出来）',
)
assert.equal(resolveSuggestions({ ...ready, key: 'K3', error: failedK2 }).phase, 'pending')
assert.equal(resolveSuggestions({ ...ready, loaded: null, error: new Error('别的错') }).phase, 'pending', '不带键的错分不出是哪一次的，不当成这一页没取到')
assert.equal(resolveSuggestions({ ...ready, error: failedK2 }).phase, 'ready', '键对得上就用')
assert.equal(resolveSuggestions({ ...ready, matrixPending: true, loaded: null, error: failedK2 }).phase, 'pending', '矩阵在取的时候不说没取到')
// 这一页没有商品（搜不到、矩阵没取到）：没有什么可取的，不能一直显示「正在算」，也不能拿上一页的来用。
assert.deepEqual(resolveSuggestions({ matrixPending: false, key: null, loaded, error: null }), { phase: 'ready', data: null })
assert.deepEqual(resolveSuggestions({ matrixPending: false, key: null, loaded: null, error: failedK2 }), { phase: 'ready', data: null })

// ---- 取一次建议量：取到的、没取到的都带上是用哪个键取的 ----
assert.deepEqual(await loadKeyedSuggestions('K2', async () => data), { key: 'K2', data })
const rejected = await loadKeyedSuggestions('K2', async () => { throw new Error('算不出来') }).then(() => null, (error: unknown) => error)
assert.ok(rejected instanceof SuggestionLoadError && rejected.key === 'K2', '没取到：抛出去的错带着键')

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

// ---- 本页只看有建议的 ----
// 有建议的商品 = 至少一家店有建议配货量（大于 0）的：别店好卖的首批量算，只是有货在路上（建议量 0）的不算。
const withOnOrderOnly = indexSuggestions({
  ...data,
  suggestions: [...data.suggestions, { productCode: 'P4', storeCode: '1013', quantity: 0, onOrderQuantity: 24 }],
}, columns, ['P1', 'P2', 'P3', 'P4'])
const pageItems = [item('P3'), item('P2'), item('P4'), item('P1')]
const suggested = suggestedItems(pageItems, withOnOrderOnly)
assert.deepEqual(suggested.map((entry) => entry.productCode), ['P2', 'P1'], '按页面上的顺序；没有建议的、只是有货在路上的都不算')
assert.deepEqual(suggestedItems(pageItems, EMPTY_SUGGESTIONS), [], '建议量没到：一个都算不出来')

// 表格现在显示哪些商品。比的是「是不是同一个数组」：每次都新建一个的话，表格会跟着无谓地重画。
const previous = [item('P9')]
const shown = { suggestedOnly: true, items: pageItems, suggested, phase: 'ready' as const, previous }
assert.equal(resolveShownItems({ ...shown, suggestedOnly: false }), pageItems, '没开：整页都显示')
assert.equal(resolveShownItems({ ...shown, suggestedOnly: false, phase: 'pending' }), pageItems, '没开的时候不等建议量')
assert.equal(resolveShownItems(shown), suggested, '开着、建议量到了：只显示有建议的')
assert.equal(
  resolveShownItems({ ...shown, phase: 'pending' }),
  previous,
  '开着、建议量还在算（翻页、换筛选、刷新、刚生成过配货单）：先照上一刻显示的不动，不把整页摆出来再抽掉一部分',
)
assert.equal(resolveShownItems({ ...shown, phase: 'pending', previous: null }), pageItems, '没有上一刻：先显示整页，表格挂着加载中')
assert.equal(resolveShownItems({ ...shown, phase: 'failed' }), pageItems, '建议量没取到就筛不了：整页都显示，不能让人以为这一页没有要配的')

console.log('storeAllocation suggestions.test: ok')

import assert from 'node:assert/strict'

import type { ReceiptDetail, ReceiptDocument, ReceiptLine, StockItem } from '../../../types/storeInventory'
import { RequestError } from '../../../utils/request'
import {
  barcodeTail,
  buildReceiveLines,
  buildReceiveRows,
  buildStockRows,
  clampPage,
  coverOf,
  createReceiveDraft,
  draftOf,
  forecastGapOf,
  formatAverage,
  formatDay,
  formatMoment,
  formatMoney,
  formatQuantity,
  formatSigned,
  isChangedElsewhere,
  parseStoreInventorySearch,
  percentOf,
  receivedSets,
  resolveInventoryError,
  serializeStoreInventoryQuery,
  shiftDay,
  shortfallOf,
  summarizeReceive,
  toReceiptListQuery,
} from './logic'

const TODAY = '2027-01-01'

// ---- 地址栏 ----

const stockSearch = 'tab=stocks&store=1013&supplier=200&source=predicted&status=low&q=KI09&sort=sales&desc=1'
const stockQuery = parseStoreInventorySearch(`?${stockSearch}`)
assert.deepEqual(stockQuery.stocks, {
  supplierCode: '200', source: 'predicted', status: 'low', keyword: 'KI09', sort: 'sales', descending: true,
})
assert.equal(stockQuery.storeCode, '1013')
assert.equal(serializeStoreInventoryQuery(stockQuery), stockSearch, '库存页签的筛选原样写回地址栏')

const receiptSearch = 'tab=receipts&store=1013&type=invoice&status=pending&days=7&q=INV-1'
const receiptQuery = parseStoreInventorySearch(receiptSearch)
assert.deepEqual(receiptQuery.receipts, { documentType: 'invoice', status: 'pending', range: 7, keyword: 'INV-1' })
assert.equal(serializeStoreInventoryQuery(receiptQuery), receiptSearch, '单据页签的筛选原样写回地址栏')
assert.equal(receiptQuery.stocks.keyword, '', '地址里的搜索词只归当前页签')

for (const search of [
  'tab=stocktake&store=1013&area=A1&status=submitted&days=30',
  'tab=adjustments&store=1013&kinds=store-use%2Cwrite-off&reason=damaged&from=2026-11-01&to=2026-11-30&q=KI09&all=1',
  'tab=forecast&store=1013&days=180&supplier=250',
]) {
  assert.equal(serializeStoreInventoryQuery(parseStoreInventorySearch(search)), search, '后三个页签的筛选也原样写回地址栏')
}
const forecastQuery = parseStoreInventorySearch('tab=forecast&days=30')
assert.deepEqual(
  [forecastQuery.forecast.days, forecastQuery.stocktake.range, forecastQuery.receipts.range],
  [30, 90, 30],
  '几个页签都叫 days，各认各的',
)
assert.equal(
  serializeStoreInventoryQuery({ ...forecastQuery, tab: 'stocktake' }),
  'tab=stocktake',
  '切到别的页签，上一个页签的筛选不跟过去',
)

const unknown = parseStoreInventorySearch('tab=counts&source=guess&status=weird&sort=price&type=transfer&days=5')
assert.equal(unknown.tab, 'stocks', '不认识的页签回到库存')
assert.deepEqual(unknown.stocks, { supplierCode: undefined, source: undefined, status: undefined, keyword: '', sort: 'cover', descending: false })
assert.equal(serializeStoreInventoryQuery(unknown), 'tab=stocks', '默认值不写进地址')
assert.equal(parseStoreInventorySearch('tab=receipts&days=0').receipts.range, 0, '0 = 不限日期')
assert.equal(parseStoreInventorySearch('tab=receipts').receipts.range, 30)

// ---- 数字和日期 ----

assert.equal(formatQuantity(1234.5), '1,234.5')
assert.equal(formatQuantity(-3), '−3')
assert.equal(formatQuantity(0), '0')
assert.equal(formatQuantity(undefined), '—', '没有库存数据不能显示成 0')
assert.equal(formatSigned(24), '+24')
assert.equal(formatSigned(-20), '−20')
assert.deepEqual([0, 0.04, 1.26, 12].map(formatAverage), ['0', '0.04', '1.3', '12'])
assert.deepEqual([71.3, -1234.5, 0].map(formatMoney), ['$71.30', '−$1,234.50', '$0.00'])

assert.deepEqual(
  [[1240, 8856], [0, 12], [1, 300], [1103, 1104], [12, 12]].map(([part, total]) => percentOf(part, total)),
  ['14%', '0%', '<1%', '99%', '100%'],
  '有就不写成 0%，没满就不写成 100%',
)
assert.equal(percentOf(0, 0), null, '没有分母算不出，不写成 0%')

assert.deepEqual(forecastGapOf(38, 34), { kind: 'over', quantity: 4, percent: 12 }, '差多少以实盘为准')
assert.deepEqual(forecastGapOf(0, 46), { kind: 'under', quantity: 46, percent: 100 })
assert.deepEqual(forecastGapOf(11, 0), { kind: 'over', quantity: 11, percent: null }, '实盘是 0，算不出百分比')
assert.deepEqual(forecastGapOf(0.3, 0.3), { kind: 'same', quantity: 0, percent: 0 })

assert.deepEqual(coverOf({}), { kind: 'unknown' }, '没有库存数据')
assert.deepEqual(coverOf({ quantity: 0, daysOfCover: 0 }), { kind: 'out' })
assert.deepEqual(coverOf({ quantity: -2 }), { kind: 'out' })
assert.deepEqual(coverOf({ quantity: 9 }), { kind: 'unknown' }, '近 28 天没卖过，算不出天数')
assert.deepEqual(coverOf({ quantity: 9, daysOfCover: 6.8 }), { kind: 'days', days: 6, isLow: true })
assert.deepEqual(coverOf({ quantity: 9, daysOfCover: 7 }), { kind: 'days', days: 7, isLow: false }, '满 7 天不算低库存，和接口同一条线')

assert.equal(shiftDay(TODAY, -1), '2026-12-31')
assert.equal(shiftDay('2028-02-28', 1), '2028-02-29')
assert.equal(formatDay('2026-12-28T09:00:00', TODAY), '12-28')
assert.equal(formatDay('2026-01-05', TODAY), '2026-01-05', '离今天快一年的带年份')
assert.equal(formatMoment('2027-01-01T14:30:12', TODAY), '14:30', '按字面切，不做时区换算')
assert.equal(formatMoment('2026-12-31T22:55:00', TODAY), '12-31 22:55')
assert.equal(formatMoment(undefined, TODAY), '—')

// ---- 库存列表 ----

const figures = {
  source: 'accumulated' as const,
  isOversold: false,
  unresolvedSalesQuantity: 0,
  salesToday: 0,
  sales28Days: 0,
  averageDailySales: 0,
}
const child = (setCodeId: string, quantity: number) => ({ ...figures, setCodeId, itemNumber: `SET-${setCodeId}`, isActive: true, quantity })
const item = (productCode: string, children: StockItem['children'] = []): StockItem =>
  ({ ...figures, productCode, barcodeCount: 1, outOfStockChildCount: 0, children })
const stocks = [item('A'), item('B', [child('1', 12), child('2', 10)]), item('C')]
assert.deepEqual(buildStockRows(stocks, new Set()).map((row) => row.key), ['A', 'B', 'C'], '套装默认合成一行')
assert.deepEqual(buildStockRows(stocks, new Set(['B'])).map((row) => row.key), ['A', 'B', 'B/1', 'B/2', 'C'], '点开后子项紧跟在套装后面')
assert.equal(barcodeTail('9412345678905'), '8905')
assert.equal(barcodeTail('123'), null)
assert.equal(barcodeTail(undefined), null)

// ---- 入库单据 ----

assert.deepEqual(
  toReceiptListQuery('1013', { range: 30, keyword: 'x', status: 'pending' }, TODAY),
  { storeCode: '1013', documentType: undefined, status: 'pending', keyword: 'x', from: '2026-12-03' },
  '近 30 天含今天',
)
assert.equal(toReceiptListQuery('1013', { range: 0, keyword: '' }, TODAY).from, undefined, '不限日期就不传')

// ---- 翻页 ----

assert.equal(clampPage(2, 20, 20), 1, '第 2 页唯一的一张入了库，退到第 1 页，不能停在空白页')
assert.equal(clampPage(2, 20, 21), 2)
assert.equal(clampPage(5, 50, 120), 3, '少了不止一页，退到现在的最后一页')
assert.equal(clampPage(3, 20, 0), 1, '一条都没有就是第 1 页')

// ---- 核对实收 ----

const line = (lineGuid: string, patch: Partial<ReceiptLine> = {}): ReceiptLine => ({
  lineGuid,
  state: 'ready',
  documentQuantity: 24,
  receivedQuantity: 0,
  remainingQuantity: 24,
  children: [],
  ...patch,
})
const part = (setCodeId: string, remainingQuantity: number) =>
  ({ setCodeId, documentQuantity: 12, receivedQuantity: 12 - remainingQuantity, remainingQuantity })
const detail = (lines: ReceiptLine[]): ReceiptDetail => ({ document: {} as ReceiptDocument, storeCode: '1013', version: 'v1', lines })

const mixed = detail([
  line('plain'),
  line('set', { documentQuantity: 12, remainingQuantity: 36, children: [part('a', 12), part('b', 12), part('c', 12)] }),
  line('unmatched', { state: 'unmatched' }),
  line('done', { state: 'received', receivedQuantity: 24, remainingQuantity: 0 }),
  line('ignored', { state: 'ignored', documentQuantity: 0, remainingQuantity: 0 }),
])
const draft = createReceiveDraft(mixed)
assert.deepEqual(draft, { plain: 24, 'set/a': 12, 'set/b': 12, 'set/c': 12 }, '一开始按单据上的数填好；没匹配、入过的没有格子')
assert.deepEqual(summarizeReceive(mixed, draft), { lineCount: 2, quantity: 60, short: 0, over: 0, blankCount: 0, unmatchedCount: 1, hasSets: true })
assert.deepEqual(buildReceiveLines(mixed, draft), [], '没改过的行不交，由后端按单据数量入')
assert.equal(receivedSets(mixed.lines[1], draft), 12, '各子项一样就是收到几套')

const changed = { ...draft, plain: 18, 'set/b': 10 }
assert.deepEqual(summarizeReceive(mixed, changed), { lineCount: 2, quantity: 52, short: 8, over: 0, blankCount: 0, unmatchedCount: 1, hasSets: true })
const swapped = summarizeReceive(mixed, { ...draft, plain: 30, 'set/a': 6 })
assert.deepEqual([swapped.quantity, swapped.short, swapped.over], [60, 6, 6], '少收和多收抵消了，也不能当成和单据一样')
assert.deepEqual(buildReceiveLines(mixed, changed), [
  { lineGuid: 'plain', quantity: 18 },
  {
    lineGuid: 'set',
    children: [
      { setCodeId: 'a', quantity: 12 },
      { setCodeId: 'b', quantity: 10 },
      { setCodeId: 'c', quantity: 12 },
    ],
  },
], '套装改了一个子项，整行的子项一起交')
assert.equal(receivedSets(mixed.lines[1], changed), null, '各子项不一样时不写几套')

const blank = { ...draft, plain: null }
assert.equal(summarizeReceive(mixed, blank).blankCount, 1, '清空的格子算没填，不能当成按单据全收')
assert.deepEqual(buildReceiveLines(mixed, { ...draft, plain: 0 }), [{ lineGuid: 'plain', quantity: 0 }], '填 0 是一件都没到，和没填不一样')

// 签过一部分箱的订单：只剩没到的子项能填。
const rest = detail([line('set', { documentQuantity: 12, receivedQuantity: 20, remainingQuantity: 16, children: [part('a', 0), part('b', 12), part('c', 4)] })])
assert.deepEqual(createReceiveDraft(rest), { 'set/b': 12, 'set/c': 4 }, '已经入够的子项不再列出来')
// 退货行：单据写负数，照着减。
const returned = detail([line('return', { documentQuantity: -3, remainingQuantity: -3 })])
assert.equal(summarizeReceive(returned, createReceiveDraft(returned)).quantity, -3)
const lessReturned = summarizeReceive(returned, { return: -2 })
assert.deepEqual([lessReturned.short, lessReturned.over, shortfallOf(-3, -2)], [1, 0, -1], '库存多了一件，但说的是少退一件')
// 小数相加不留尾巴。
const decimals = detail([line('x', { remainingQuantity: 0.1 }), line('y', { remainingQuantity: 0.2 })])
assert.equal(summarizeReceive(decimals, createReceiveDraft(decimals)).quantity, 0.3)

assert.deepEqual(buildReceiveRows(mixed.lines).map((row) => row.key), ['plain', 'set', 'set/a', 'set/b', 'set/c', 'unmatched', 'done', 'ignored'])

// 单据写的就是某一个子项的码：只进那一个，一行就够，不按整套算。
const single = detail([line('one', { documentQuantity: 12, remainingQuantity: 12, children: [part('b', 12)] })])
assert.deepEqual(buildReceiveRows(single.lines).map((row) => [row.key, row.child?.setCodeId, row.isNested]), [['one/b', 'b', false]])
assert.deepEqual([summarizeReceive(single, { 'one/b': 12 }).quantity, summarizeReceive(single, { 'one/b': 12 }).hasSets], [12, false])
assert.deepEqual(buildReceiveLines(single, { 'one/b': 10 }), [{ lineGuid: 'one', children: [{ setCodeId: 'b', quantity: 10 }] }])

// 核对到一半单据变过：没变的格子留着填过的（清空的也算填过），变了的从新单据上的数重新开始。
const checked = detail([
  line('same', { productCode: 'P1' }),
  line('cleared', { productCode: 'P2' }),
  line('more', { productCode: 'P3' }),
  line('rematched', { productCode: 'P4' }),
  line('gone', { productCode: 'P5' }),
  line('set', { productCode: 'S', children: [part('a', 12), part('b', 12)] }),
])
const filled = { same: 20, cleared: null, more: 20, rematched: 20, gone: 20, 'set/a': 10, 'set/b': 11 }
assert.equal(draftOf(checked, null).same, 24, '没填过就是单据上的数')
assert.equal(draftOf(checked, { detail: checked, draft: filled }), filled, '还是那一份，填什么就是什么')
const latest = detail([
  line('same', { productCode: 'P1' }),
  line('cleared', { productCode: 'P2' }),
  line('more', { productCode: 'P3', documentQuantity: 30, remainingQuantity: 30 }),
  line('rematched', { productCode: 'P9' }),
  line('added', { productCode: 'P6' }),
  line('set', { productCode: 'S', children: [part('a', 12), part('b', 4)] }),
])
assert.deepEqual(
  draftOf(latest, { detail: checked, draft: filled }),
  { same: 20, cleared: null, more: 30, rematched: 24, added: 24, 'set/a': 10, 'set/b': 4 },
  '改了数、换了商品、签收进来一部分的，都不能拿旧数去入',
)

// ---- 报错 ----

assert.deepEqual(
  resolveInventoryError(new RequestError('x', 409, { success: false, errorCode: 'INVENTORY_BUSY', message: '库存正在更新，请稍后再试' })),
  { kind: 'error', key: 'errors.busy', message: '库存正在更新，请稍后再试' },
)
assert.deepEqual(
  resolveInventoryError(new RequestError('x', 409, { errorCode: 'UNDO_RECEIPT_FIRST', message: '要先撤销入库' })),
  { kind: 'error', key: 'errors.unknown', message: '要先撤销入库' },
  '不认识的错误码也要把接口的说明带出来',
)
assert.deepEqual(
  resolveInventoryError(new RequestError('Internal Server Error', 500, { message: 'An error occurred' })),
  { kind: 'error', key: 'errors.unknown', message: null },
  '不是库存接口给的说明不直接显示',
)
assert.deepEqual(resolveInventoryError(new TypeError('Failed to fetch')), { kind: 'error', key: 'errors.network', message: null })
assert.deepEqual(
  resolveInventoryError(new RequestError('x', 409, { errorCode: 'COUNT_CHANGED', message: '这张盘点单刚刚变过' })),
  { kind: 'error', key: 'errors.countChanged', message: '这张盘点单刚刚变过' },
)
for (const errorCode of [
  'DOCUMENT_CHANGED', 'DOCUMENT_ALREADY_RECEIVED', 'DOCUMENT_NOT_FOUND', 'NOTHING_TO_RECEIVE',
  'COUNT_CHANGED', 'COUNT_NOT_OPEN', 'COUNT_AREA_IN_USE', 'COUNT_AREA_NOT_FOUND', 'COUNT_UNCLAIMED_NOT_FOUND', 'ADJUSTMENT_NOT_FOUND',
]) {
  assert.equal(isChangedElsewhere(new RequestError('x', 409, { errorCode })), true, `${errorCode}：页面上的已经不对，要重新取`)
}
for (const errorCode of ['INVENTORY_BUSY', 'INVENTORY_NOT_READY', 'INVALID_REQUEST', 'ADJUSTMENT_CONFLICT', 'PHOTO_INVALID']) {
  assert.equal(isChangedElsewhere(new RequestError('x', 409, { errorCode })), false, `${errorCode}：单据没变，填好的留着再点一次`)
}
assert.equal(isChangedElsewhere(new TypeError('Failed to fetch')), false)
assert.deepEqual(resolveInventoryError(Object.assign(new Error('aborted'), { name: 'AbortError' })), { kind: 'abort' })

console.log('storeInventory logic.test: ok')

import assert from 'node:assert/strict'

import type { StockItem } from '../../../../types/storeInventory'
import type { StockAdjustment, StockAdjustmentSummaryRow } from '../../../../types/storeStockAdjustment'
import { adjustmentParams, DEFAULT_ADJUSTMENT_FILTERS, parseAdjustmentFilters, rangeOf, reasonsOf, withKinds, withRange } from './filters'
import {
  buildAdjustment,
  filledItems,
  isOutcomeUnknown,
  isPhotoAllowed,
  isSameRecord,
  missingOf,
  productStockAfter,
  quantitySlotsOf,
  signedQuantity,
  startQuantities,
  startsStock,
  statsByKind,
  statsByStore,
  stockAfter,
  stockText,
  toAdjustmentQuery,
  type AdjustmentDraft,
} from './logic'

// 「自用和损耗」的纯逻辑：地址栏、类型和原因的搭配、统计合计、登记草稿、提交后还有几件。

const TODAY = '2027-01-28'

// ---- 地址栏 ----

const parse = (search: string) => parseAdjustmentFilters(new URLSearchParams(search))
assert.deepEqual(parse(''), { ...DEFAULT_ADJUSTMENT_FILTERS, reason: undefined, from: undefined, to: undefined })
assert.deepEqual(
  parse('kinds=write-off,store-use,guess&reason=damaged&from=2026-12-01&to=2026-12-31&q=KI09&all=1'),
  { kinds: ['store-use', 'write-off'], reason: 'damaged', from: '2026-12-01', to: '2026-12-31', keyword: 'KI09', allStores: true },
  '不认识的类型丢掉，顺序固定',
)
assert.equal(parse('kinds=store-use&reason=damaged').reason, undefined, '自用没有「破损」，留着就一条都筛不出来')
assert.deepEqual(parse('kinds=store-use,write-off,other-in,other-out').kinds, [], '四种全选等于没选')
for (const search of ['from=2026-12-31&to=2026-12-01', 'from=2026-12-01', 'from=12-01&to=12-31']) {
  const { from, to } = parse(search)
  assert.deepEqual([from, to], [undefined, undefined], `${search} 不成一段日期，用默认的`)
}
assert.deepEqual(
  Object.entries(adjustmentParams(parse('kinds=write-off&all=1'))).filter(([, value]) => value),
  [['kinds', 'write-off'], ['all', '1']],
  '默认值不写进地址',
)

// ---- 类型、原因、日期 ----

assert.deepEqual(reasonsOf(['store-use']), ['cleaning', 'display', 'office', 'other'])
assert.deepEqual(reasonsOf(['store-use', 'write-off']), ['cleaning', 'display', 'office', 'damaged', 'expired', 'stolen', 'other'], '「其它」只列一次、排最后')
assert.equal(reasonsOf([]).length, 10)
const byReason = { ...DEFAULT_ADJUSTMENT_FILTERS, kinds: ['write-off'] as const, reason: 'damaged' as const }
assert.equal(withKinds(byReason, ['write-off', 'store-use']).reason, 'damaged', '新选的类型里还有这个原因，留着')
assert.equal(withKinds(byReason, ['store-use']).reason, undefined)

assert.deepEqual(rangeOf(DEFAULT_ADJUSTMENT_FILTERS, TODAY), { from: '2027-01-01', to: TODAY }, '默认本月 1 号到今天')
const december = withRange(DEFAULT_ADJUSTMENT_FILTERS, { from: '2026-12-01', to: '2026-12-31' }, TODAY)
assert.deepEqual(rangeOf(december, TODAY), { from: '2026-12-01', to: '2026-12-31' })
const thisMonth = withRange(december, { from: '2027-01-01', to: TODAY }, TODAY)
assert.deepEqual(rangeOf(thisMonth, '2027-01-29'), { from: '2027-01-01', to: '2027-01-29' }, '选回本月到今天，明天打开要看到明天')

assert.deepEqual(
  toAdjustmentQuery('1013', { ...DEFAULT_ADJUSTMENT_FILTERS, kinds: ['store-use', 'write-off'], keyword: 'KI09' }, TODAY),
  { storeCode: '1013', kinds: 'store-use,write-off', reason: undefined, keyword: 'KI09', from: '2027-01-01', to: TODAY },
)
assert.equal(toAdjustmentQuery('1013', DEFAULT_ADJUSTMENT_FILTERS, TODAY).kinds, undefined, '四种都要就不传')

assert.deepEqual(
  (['store-use', 'write-off', 'other-in', 'other-out'] as const).map((kind) => signedQuantity({ kind, quantity: 3 })),
  [-3, -3, 3, -3],
  '只有其它入库是加库存',
)

// ---- 统计 ----

const row = (storeCode: string, kind: StockAdjustmentSummaryRow['kind'], reason: StockAdjustmentSummaryRow['reason'], count: number, quantity: number, amount?: number, missingCostCount = 0) =>
  ({ storeCode, storeName: `店 ${storeCode}`, kind, reason, count, quantity, missingCostCount, ...(amount === undefined ? {} : { amount }) })
const rows = [
  row('1028', 'store-use', 'cleaning', 1, 2, 3.1),
  row('1013', 'store-use', 'display', 2, 4, 10.2),
  row('1013', 'store-use', 'cleaning', 3, 6, 0.1, 1),
  row('1013', 'other-in', 'gift', 1, 12, 0),
]
const [storeUse, writeOff, otherIn] = statsByKind(rows)
assert.deepEqual(
  [storeUse.kind, storeUse.count, storeUse.quantity, storeUse.amount, storeUse.missingCostCount],
  ['store-use', 6, 12, 13.4, 1],
  '几家店、几个原因加在一起，小数不留尾巴',
)
assert.deepEqual(
  storeUse.reasons.map(({ reason, count, quantity, amount }) => [reason, count, quantity, amount]),
  [['cleaning', 4, 8, 3.2], ['display', 2, 4, 10.2]],
  '原因按固定顺序，没登记过的不列',
)
assert.deepEqual([writeOff.count, writeOff.quantity, writeOff.amount, writeOff.reasons], [0, 0, null, []], '没有登记的类型也有一份')
assert.equal(otherIn.amount, 0, '真的是 0 块，和没权限看不一样')

const noAmounts = statsByKind([row('1013', 'store-use', 'cleaning', 3, 6)])
assert.equal(noAmounts[0].amount, null, '没权限看金额的不能显示成 $0.00')

const stores = statsByStore(rows)
assert.deepEqual(stores.map(({ storeCode, storeName }) => [storeCode, storeName]), [['1013', '店 1013'], ['1028', '店 1028']], '一家店一行，按店号排')
assert.deepEqual([stores[0].kinds['store-use'].quantity, stores[0].kinds['other-in'].quantity, stores[1].kinds['other-in'].count], [10, 12, 0])

// ---- 登记 ----

const figures = { isOversold: false, unresolvedSalesQuantity: 0, salesToday: 0, sales28Days: 0, averageDailySales: 0 }
const child = (setCodeId: string, quantity: number, isActive = true) =>
  ({ ...figures, setCodeId, itemNumber: `SET-${setCodeId}`, barcode: `930${setCodeId}`, isActive, source: 'counted' as const, quantity })
const plain: StockItem = { ...figures, productCode: 'P1', source: 'predicted', quantity: 14, barcodeCount: 1, outOfStockChildCount: 0, children: [] }
const set: StockItem = { ...plain, productCode: 'S1', source: 'counted', children: [child('red', 9), child('blue', 4), child('pink', 1, false)] }
const lonely: StockItem = { ...set, productCode: 'S2', children: [child('only', 3)] }

assert.deepEqual(quantitySlotsOf(plain), [{ setCodeId: '', source: 'predicted', quantity: 14 }])
assert.deepEqual(quantitySlotsOf(set).map(({ setCodeId, itemNumber, quantity }) => [setCodeId, itemNumber, quantity]), [['red', 'SET-red', 9], ['blue', 'SET-blue', 4]], '停用的子项不能登记')
assert.equal(quantitySlotsOf({ ...set, children: [{ ...child('red', 9), itemNumber: undefined }] })[0].itemNumber, '930red', '子项没货号的写条码')

assert.deepEqual(startQuantities(null, plain, undefined), { productCode: 'P1', values: { '': 1 } }, '先填好 1 件')
assert.deepEqual(startQuantities(null, set, undefined), { productCode: 'S1', values: {} }, '扫的是套装主码，不知道是哪个子项，空着让人填')
assert.deepEqual(startQuantities(null, lonely, undefined), { productCode: 'S2', values: { only: 1 } }, '只有一个子项就是它')
const red = startQuantities(null, set, 'red')
assert.deepEqual(startQuantities({ ...red, values: { red: 3 } }, set, 'blue'), { productCode: 'S1', values: { red: 3, blue: 1 } }, '接着扫同一套的另一个子项，填过的留着')
assert.deepEqual(startQuantities({ ...red, values: { red: 3 } }, set, 'red').values, { red: 3 }, '又扫到填过的那个，不改回 1')
assert.deepEqual(startQuantities({ ...red, values: { red: 3 } }, plain, undefined), { productCode: 'P1', values: { '': 1 } }, '换了商品，填过的不算')

const draft: AdjustmentDraft = { kind: 'store-use', reason: 'cleaning', quantities: { productCode: 'S1', values: { red: 2, blue: null, pink: 5 } }, note: ' 拖地用 ', photos: [] }
assert.deepEqual(filledItems(draft, set), [{ setCodeId: 'red', quantity: 2 }], '没填的、停用的都不交')
assert.deepEqual(filledItems(draft, plain), [], '数量是别的商品的，不能算到这个商品上')

assert.equal(missingOf(draft, null), 'product')
assert.equal(missingOf({ ...draft, quantities: null }, set), 'quantity')
assert.equal(missingOf({ ...draft, quantities: { productCode: 'S1', values: { red: 0 } } }, set), 'quantity', '填 0 等于没填')
assert.equal(missingOf({ ...draft, reason: undefined }, set), 'reason')
assert.equal(missingOf({ ...draft, photos: [{ id: 1, state: 'uploading' }] }, set), 'photos')
assert.equal(missingOf({ ...draft, photos: [{ id: 1, state: 'uploading' }, { id: 2, state: 'failed' }] }, set), 'failedPhotos', '没传上的不能悄悄不带')
assert.equal(missingOf(draft, set), null)

const filled = { ...draft, quantities: { productCode: 'S1', values: { red: 2, blue: 1 } }, photos: [{ id: 1, state: 'done' as const, photoKey: 'k1' }] }
const input = buildAdjustment('1013', 'R1', filled, set)
assert.deepEqual(input, {
  storeCode: '1013', requestId: 'R1', kind: 'store-use', productCode: 'S1',
  items: [{ setCodeId: 'red', quantity: 2 }, { setCodeId: 'blue', quantity: 1 }], reason: 'cleaning', note: '拖地用', photoKeys: ['k1'],
})
assert.equal(buildAdjustment('1013', 'R1', { ...filled, note: '  ' }, set).note, undefined, '只有空格的备注不交')

const recorded = (setCodeId: string, quantity: number, change: Partial<StockAdjustment> = {}) =>
  ({ setCodeId, quantity, reason: 'cleaning', note: '拖地用', photoUrls: ['https://photos/k1'], ...change }) as StockAdjustment
assert.equal(isSameRecord(input, [recorded('blue', 1), recorded('red', 2)]), true, '顺序不一样没关系')
assert.equal(isSameRecord(input, [recorded('blue', 1), recorded('red', 5)]), false, '记上的是上一次填的数量')
assert.equal(isSameRecord(input, [recorded('red', 2)]), false)
for (const change of [{ reason: 'display' }, { note: '摆样用' }, { note: undefined }, { photoUrls: [] }] as const) {
  assert.equal(isSameRecord(input, [recorded('red', 2, change as Partial<StockAdjustment>), recorded('blue', 1, change as Partial<StockAdjustment>)]), false, `后来改的没记上：${JSON.stringify(change)}`)
}
assert.equal(isSameRecord({ ...input, note: undefined }, [recorded('red', 2, { note: undefined }), recorded('blue', 1, { note: undefined })]), true, '都没写备注')

// 没收到回音的才是不知道记上没有；接口明确拒绝的就是没记上。
const failed = (status: number, errorCode?: string) => Object.assign(new Error('failed'), { status, payload: { errorCode } })
assert.deepEqual(
  [new TypeError('Failed to fetch'), failed(504), failed(502), failed(403), failed(409, 'INVENTORY_BUSY'), failed(503, 'PHOTO_STORAGE_FAILED')].map(isOutcomeUnknown),
  [true, true, true, false, false, false],
)

// ---- 提交后还有几件 ----

assert.deepEqual([stockText({ source: 'counted', quantity: 14 }), stockAfter({ source: 'counted', quantity: 14 }, 'store-use', 2)], ['14', '12'])
assert.deepEqual([stockText(plain), stockAfter(plain, 'other-in', 2)], ['≈14', '≈16'], '预测的前后都带「≈」')
assert.equal(stockAfter({ source: 'counted', quantity: 1 }, 'write-off', 3), '−2', '实数减多了是负的')
assert.equal(stockAfter({ source: 'predicted', quantity: 1 }, 'write-off', 3), '≈0', '预测最少是 0')
assert.deepEqual([stockText({ source: 'none' }), stockAfter({ source: 'none' }, 'store-use', 2)], [null, null], '没有库存数据的不写成 0')

const one = (setCodeId: string, quantity: number) => ({ setCodeId, quantity })
assert.equal(productStockAfter(plain, 'store-use', [one('', 2)]), '≈12')
assert.equal(productStockAfter({ ...plain, source: 'none', quantity: undefined }, 'store-use', [one('', 2)]), null)
const mixed: StockItem = { ...set, quantity: 13, children: [child('red', 9), { ...child('blue', 4), source: 'predicted' }, { ...child('green', 0), source: 'none', quantity: undefined }] }
assert.equal(productStockAfter(mixed, 'write-off', [one('red', 2), one('blue', 1)]), '10')
assert.equal(productStockAfter(mixed, 'write-off', [one('red', 2), one('green', 5)]), '11', '绿色没有库存数据，只记进统计，合计里不能减')
assert.equal(productStockAfter(mixed, 'write-off', [one('blue', 9)]), '9', '蓝色的预测减到 0 为止')
assert.equal(productStockAfter(mixed, 'other-in', [one('red', 2), one('green', 5)]), '20', '绿色入库之后就有数了，合计里要加上')
assert.deepEqual((['store-use', 'write-off', 'other-in', 'other-out'] as const).map(startsStock), [false, false, true, false])

const photo = (type: string, size: number) => ({ type, size }) as Blob
assert.equal(isPhotoAllowed(photo('image/jpeg', 2_000_000)), true)
assert.equal(isPhotoAllowed(photo('image/heic', 2_000_000)), false, 'iPhone 的 HEIC 接口不收')
assert.equal(isPhotoAllowed(photo('image/png', 9_000_000)), false)

console.log('storeInventory adjustments/logic.test: ok')

import assert from 'node:assert/strict'

import type { ReorderItem, ReorderOpportunity, ReorderSetting, ReorderSupplier } from '../../../types/storeReorder'
import {
  buildOrderLines,
  buildOrderText,
  arrangeColumns,
  canPinColumns,
  cartQuantities,
  cartQuantityOf,
  checkMinOrder,
  countByStatus,
  defaultQuantity,
  errorCodeOf,
  filterItems,
  formatAmount,
  formatPrice,
  groupSuppliers,
  inheritedParameters,
  initialParameterDraft,
  isParameterDirty,
  isStale,
  isStillRunning,
  isTight,
  parameterDraftFor,
  parseStoreReorderSearch,
  percentOf,
  pickSupplier,
  PIN_MIN_MIDDLE,
  planCartTopUp,
  planParameterSave,
  quantityOf,
  resolveReorderError,
  sameProductCode,
  serializeStoreReorderQuery,
  summarizeOrder,
  SYSTEM_PARAMETERS,
  toPlaceLines,
  type ParameterDraft,
} from './logic'

// 供应商订货推荐页的纯逻辑：地址栏、供应商分组、这次订什么和合计、购物车只补差额、订货参数存哪几项、报错对照。

function item(overrides: Partial<ReorderItem> & { productCode: string }): ReorderItem {
  return {
    itemNumber: overrides.productCode,
    productName: `商品 ${overrides.productCode}`,
    supplierCode: 'S001',
    status: 'due',
    stockQuantity: 2,
    stockSource: 'counted',
    childCount: 0,
    outOfStockChildCount: 0,
    sales28Days: 28,
    recentDailySales: 1,
    forecastDailySales: 1,
    coverDays: 28,
    daysOfCover: 2,
    onOrderQuantity: 0,
    targetQuantity: 28,
    minOrderQuantity: 6,
    suggestedQuantity: 30,
    purchasePrice: 2.5,
    ...overrides,
  }
}

function supplier(overrides: Partial<ReorderSupplier> & { supplierCode: string }): ReorderSupplier {
  return {
    supplierName: `Supplier ${overrides.supplierCode}`,
    isWarehouse: false,
    dueCount: 0,
    canWaitCount: 0,
    orderedCount: 0,
    noStockDataCount: 0,
    opportunityCount: 0,
    dueQuantity: 0,
    suggestedQuantity: 0,
    openPlacedOrderCount: 0,
    orderCycleDays: 14,
    leadTimeDays: 7,
    safetyDays: 7,
    coverDays: 28,
    hasStoreOverride: false,
    ...overrides,
  }
}

function opportunity(overrides: Partial<ReorderOpportunity> & { productCode: string }): ReorderOpportunity {
  return {
    itemNumber: overrides.productCode,
    productName: `机会 ${overrides.productCode}`,
    supplierCode: 'S001',
    status: 'recommended',
    sellingStoreCount: 12,
    averageStoreSales28Days: 20,
    averageStoreDailySales: 0.7143,
    storeScaleFactor: 1.1,
    coverDays: 28,
    minOrderQuantity: 6,
    firstOrderQuantity: 24,
    isNewProduct: false,
    purchasePrice: 3,
    ...overrides,
  }
}

// ---- 地址栏 ----
assert.deepEqual(parseStoreReorderSearch('?store=9001&supplier=S001&status=due'), { storeCode: '9001', supplierCode: 'S001', status: 'due' })
assert.deepEqual(parseStoreReorderSearch(''), { storeCode: undefined, supplierCode: undefined, status: 'all' })
assert.deepEqual(parseStoreReorderSearch('?store=%209001%20&status=whatever'), { storeCode: '9001', supplierCode: undefined, status: 'all' }, '不认识的状态当成全部')
assert.equal(parseStoreReorderSearch('?status=no-stock').status, 'no-stock')
assert.equal(serializeStoreReorderQuery({ status: 'all' }), '', '默认的不写进地址')
assert.equal(serializeStoreReorderQuery({ storeCode: '9001', supplierCode: 'S001', status: 'wait' }), 'store=9001&supplier=S001&status=wait')
const roundTrip = { storeCode: '9001', supplierCode: 'A B/1', status: 'ordered' as const }
assert.deepEqual(parseStoreReorderSearch(`?${serializeStoreReorderQuery(roundTrip)}`), roundTrip, '带空格和斜杠的供应商编码来回不变')

// ---- 供应商分组 ----
const groups = groupSuppliers([
  supplier({ supplierCode: 'W2', supplierName: 'Beta', openPlacedOrderCount: 0 }),
  supplier({ supplierCode: 'D2', supplierName: 'Delta', dueCount: 3, minDaysOfCover: 6 }),
  supplier({ supplierCode: 'W1', supplierName: 'Zeta', openPlacedOrderCount: 2 }),
  supplier({ supplierCode: 'D3', supplierName: 'Alpha', dueCount: 1, minDaysOfCover: null }),
  supplier({ supplierCode: 'D1', supplierName: 'Gamma', dueCount: 9, minDaysOfCover: 0.5 }),
  supplier({ supplierCode: 'D4', supplierName: 'Bravo', dueCount: 2, minDaysOfCover: 6 }),
  supplier({ supplierCode: 'W3', supplierName: 'Alpha', openPlacedOrderCount: 0 }),
])
assert.deepEqual(groups.due.map((entry) => entry.supplierCode), ['D1', 'D4', 'D2', 'D3'], '最紧的排第一，一样紧按名称，算不出天数的排最后')
assert.deepEqual(groups.wait.map((entry) => entry.supplierCode), ['W1', 'W3', 'W2'], '有货在路上的排前面，其余按名称')
assert.equal(pickSupplier(groups, 'W2')?.supplierCode, 'W2')
assert.equal(pickSupplier(groups, 'GONE')?.supplierCode, 'D1', '地址里的供应商不在了就选第一家')
assert.equal(pickSupplier(groups, undefined)?.supplierCode, 'D1')
assert.equal(pickSupplier(groupSuppliers([]), 'S001'), undefined)

// ---- 推荐表 ----
const due = item({ productCode: 'P1', barcode: '9300000000017' })
const wait = item({ productCode: 'P2', itemNumber: 'AB-200', status: 'wait', suggestedQuantity: 12, stockQuantity: 40, daysOfCover: 40 })
const ordered = item({ productCode: 'P3', status: 'ordered', suggestedQuantity: 0, onOrderQuantity: 24 })
const noStock = item({ productCode: 'P4', productName: 'Blue Kettle', status: 'no-stock', stockQuantity: null, daysOfCover: null, suggestedQuantity: 0 })
const items = [due, wait, ordered, noStock]

assert.deepEqual([due, wait, ordered].map(defaultQuantity), [30, 0, 0], '只有该订了的默认订建议量')
assert.equal(quantityOf(due, {}), 30)
assert.equal(quantityOf(due, { P1: 18 }), 18, '改过的用改过的')
assert.equal(quantityOf(due, { P1: 0 }), 0, '改成 0 就是不订')
assert.equal(quantityOf(wait, { P2: 12 }), 12, '可以等的也能订')
assert.equal(quantityOf(noStock, { P4: 6 }), 0, '库存没数的不让订')
assert.deepEqual(countByStatus(items), { due: 1, ordered: 1, wait: 1, 'no-stock': 1 })

assert.deepEqual(filterItems(items, 'all', '').map((entry) => entry.productCode), ['P1', 'P2', 'P3', 'P4'], '不动接口给的顺序')
assert.deepEqual(filterItems(items, 'wait', '').map((entry) => entry.productCode), ['P2'])
assert.deepEqual(filterItems(items, 'all', ' ab-2 ').map((entry) => entry.productCode), ['P2'], '货号不分大小写')
assert.deepEqual(filterItems(items, 'all', '0000017').map((entry) => entry.productCode), ['P1'], '条码')
assert.deepEqual(filterItems(items, 'all', 'kettle').map((entry) => entry.productCode), ['P4'], '名称')
assert.deepEqual(filterItems(items, 'due', 'kettle'), [], '状态和关键字都要符合')

assert.equal(isTight(due, 14), true)
assert.equal(isTight(wait, 14), false)
assert.equal(isTight({ status: 'wait', stockQuantity: 5, daysOfCover: 9 }, 14), true, '撑不到到货加安全的天数')
assert.equal(isTight({ status: 'ordered', stockQuantity: 0, daysOfCover: 0 }, 14), true, '没货')
assert.equal(isTight({ status: 'no-stock', stockQuantity: null, daysOfCover: null }, 14), false, '没有库存数据的不标')

// ---- 这次订什么 ----
const opportunities = [
  opportunity({ productCode: 'O1', status: 'added', addedQuantity: 12 }),
  opportunity({ productCode: 'O2' }),
  opportunity({ productCode: 'O3', status: 'added', addedQuantity: 0 }),
  opportunity({ productCode: 'p1', status: 'added', addedQuantity: 6 }),
]
const lines = buildOrderLines(items, { P2: 12 }, opportunities)
assert.deepEqual(
  lines.map((line) => [line.productCode, line.quantity, line.isOpportunity]),
  [['P1', 30, false], ['P2', 12, false], ['O1', 12, true]],
  '推荐表里数量大于 0 的，加上别店好卖里已加入的；同一个商品不算两次',
)
assert.deepEqual(buildOrderLines(items, { P1: 0 }, []).map((line) => line.productCode), [], '都改成 0 就什么都不订')

assert.deepEqual(summarizeOrder(lines, true), { lineCount: 3, quantity: 54, amount: 141 })
assert.deepEqual(summarizeOrder(lines, false), { lineCount: 3, quantity: 54, amount: null }, '看不到进货价的不算金额')
assert.equal(summarizeOrder([{ ...lines[0], quantity: 3, purchasePrice: 0.335 }], true).amount, 1.01, '金额四舍五入到分')
assert.equal(summarizeOrder([{ ...lines[0], purchasePrice: null }], true).amount, 0, '没有进货价的按 0 算')

assert.deepEqual(checkMinOrder(600, 500), { kind: 'met', minimum: 500 })
assert.deepEqual(checkMinOrder(500, 500), { kind: 'met', minimum: 500 })
assert.deepEqual(checkMinOrder(320.5, 500), { kind: 'short', minimum: 500, shortBy: 179.5 })
for (const [amount, minimum] of [[null, 500], [600, null], [600, undefined], [600, 0]] as const) {
  assert.deepEqual(checkMinOrder(amount, minimum), { kind: 'none' }, '没设起订金额、或者看不到金额的不提示')
}

assert.deepEqual(toPlaceLines(lines), [{ productCode: 'P1', quantity: 30 }, { productCode: 'P2', quantity: 12 }, { productCode: 'O1', quantity: 12 }])
const text = buildOrderText('头', lines, '尾')
assert.equal(text, ['头', 'P1  商品 P1  × 30', 'AB-200  商品 P2  × 12', 'O1  机会 O1  × 12', '尾'].join('\n'))
assert.ok(!text.includes('2.5') && !text.includes('9300000000017'), '给供应商的清单不带进货价和条码')
assert.equal(buildOrderText('头', [{ ...lines[0], itemNumber: '' }], '尾').split('\n')[1], '商品 P1  × 30', '没有货号的不留空位')

// ---- 仓库商品：购物车只补差额 ----
const inCart = cartQuantities([{ productCode: 'p1 ', quantity: 6 }, { productCode: 'P1', quantity: 4 }, { productCode: 'P2', quantity: 40 }])
assert.deepEqual([...inCart], [['P1', 10], ['P2', 40]], '同一个商品有几行的加起来，编码不分大小写')
assert.deepEqual([cartQuantityOf(inCart, 'p1'), cartQuantityOf(inCart, 'P9'), cartQuantityOf(null, 'P1'), cartQuantityOf(undefined, 'P1')], [10, 0, 0, 0])
assert.deepEqual(
  planCartTopUp([{ productCode: 'P1', quantity: 30 }, { productCode: 'P2', quantity: 12 }, { productCode: 'P3', quantity: 6 }, { productCode: 'P4', quantity: 40 }], new Map([...inCart, ['P4', 40]])),
  { adds: [{ productCode: 'P1', quantity: 20 }, { productCode: 'P3', quantity: 6 }], alreadyEnough: 2 },
  '已经有的只补差额，够了的、多了的都不动',
)
assert.deepEqual(planCartTopUp([], inCart), { adds: [], alreadyEnough: 0 })
assert.deepEqual(
  planCartTopUp([{ productCode: 'P1', quantity: 30 }], cartQuantities([{ productCode: 'P1', quantity: 30 }])),
  { adds: [], alreadyEnough: 1 },
  '点第二次什么都不加',
)

// ---- 订货参数 ----
function setting(supplierDefault: ReorderSetting['supplierDefault'], storeOverride?: ReorderSetting['storeOverride']): ReorderSetting {
  return { supplierCode: 'S001', storeCode: '9001', supplierDefault, storeOverride: storeOverride ?? null, effective: {} }
}
const draftOf = (orderCycleDays: number | null, leadTimeDays: number | null, safetyDays: number | null, minOrderAmount: number | null): ParameterDraft =>
  ({ orderCycleDays, leadTimeDays, safetyDays, minOrderAmount })
const NONE = draftOf(null, null, null, null)

assert.deepEqual(SYSTEM_PARAMETERS, draftOf(14, 7, 7, null), '方案里的默认：订货周期 14 天、到货 7 天、安全 7 天')

// 这家供应商从来没设过：表单里是系统默认的数，只存改过的那一项。
const untouched = setting({})
assert.deepEqual(initialParameterDraft(untouched), { storeOnly: false, draft: draftOf(14, 7, 7, null) })
assert.equal(isParameterDirty(untouched, false, draftOf(14, 7, 7, null)), false)
assert.equal(isParameterDirty(untouched, false, draftOf(null, 7, 7, null)), false, '清空 = 跟系统默认，和原来一样')
assert.deepEqual(planParameterSave(untouched, '9001', false, draftOf(14, 7, 7, null)), [], '没改就不发请求')
assert.deepEqual(planParameterSave(untouched, '9001', false, draftOf(21, 7, 7, 500)), [{ storeCode: null, parameters: draftOf(21, null, null, 500) }])
assert.equal(isParameterDirty(untouched, true, draftOf(14, 7, 7, null)), false, '只勾「只对这家店生效」、数没改，没有要存的')
assert.deepEqual(planParameterSave(untouched, '9001', true, draftOf(14, 7, 7, null)), [])

// 供应商有默认、这家店没单独设：勾上之后看到的是供应商的默认，只存和它不一样的。
const withDefault = setting({ orderCycleDays: 21, minOrderAmount: 500 })
assert.deepEqual(initialParameterDraft(withDefault), { storeOnly: false, draft: draftOf(21, 7, 7, 500) })
assert.deepEqual(inheritedParameters(withDefault, true), draftOf(21, 7, 7, 500), '分店留空的项跟供应商的默认')
assert.deepEqual(inheritedParameters(withDefault, false), SYSTEM_PARAMETERS, '供应商留空的项跟系统默认')
assert.deepEqual(parameterDraftFor(withDefault, true), draftOf(21, 7, 7, 500))
assert.equal(isParameterDirty(withDefault, true, draftOf(21, 10, 7, 500)), true)
assert.deepEqual(
  planParameterSave(withDefault, '9001', true, draftOf(21, 10, 7, 500)),
  [{ storeCode: '9001', parameters: draftOf(null, 10, null, null) }],
  '分店只改了到货天数：另外三项不钉死，以后跟着供应商的默认变',
)
assert.deepEqual(
  planParameterSave(withDefault, '9001', false, draftOf(14, 7, 7, null)),
  [{ storeCode: null, parameters: NONE }],
  '改回系统默认 = 四项都空，后端会把这一行删掉',
)

// 这家店单独设过：一开始就勾着；清空一项 = 那一项回到供应商的默认。
const withOverride = setting({ orderCycleDays: 21, minOrderAmount: 500 }, { leadTimeDays: 10 })
assert.deepEqual(initialParameterDraft(withOverride), { storeOnly: true, draft: draftOf(21, 10, 7, 500) })
assert.equal(isParameterDirty(withOverride, true, draftOf(21, 10, 7, 500)), false)
assert.equal(isParameterDirty(withOverride, true, draftOf(21, null, 7, 500)), true)
assert.deepEqual(planParameterSave(withOverride, '9001', true, draftOf(21, null, 7, 500)), [{ storeCode: '9001', parameters: NONE }])
assert.deepEqual(planParameterSave(withOverride, '9001', true, draftOf(21, 7, 7, 500)), [{ storeCode: '9001', parameters: NONE }], '填回和上一级一样的数，等于不单独设')
assert.deepEqual(
  planParameterSave(withOverride, '9001', true, draftOf(21, 12, 3, 500)),
  [{ storeCode: '9001', parameters: draftOf(null, 12, 3, null) }],
)
// 取消「只对这家店生效」：这家店原来单独设的要清掉；供应商的默认没改就不写。
assert.equal(isParameterDirty(withOverride, false, parameterDraftFor(withOverride, false)), true, '有单独设的要清，所以能保存')
assert.deepEqual(planParameterSave(withOverride, '9001', false, draftOf(21, 7, 7, 500)), [{ storeCode: '9001', parameters: NONE }])
assert.deepEqual(
  planParameterSave(withOverride, '9001', false, draftOf(28, 7, 7, 500)),
  [{ storeCode: null, parameters: draftOf(28, null, null, 500) }, { storeCode: '9001', parameters: NONE }],
  '先写供应商的默认，再清这家店的',
)

// ---- 格式 ----
assert.deepEqual([formatPrice(4), formatPrice(1234.5)], ['$4.00', '$1,234.50'])
assert.deepEqual([formatAmount(2460), formatAmount(12.5), formatAmount(0)], ['$2,460', '$12.50', '$0'])
assert.deepEqual([percentOf(0.86), percentOf(1.234), percentOf(0)], [86, 123, 0])
assert.equal(sameProductCode(' ab-1', 'AB-1 '), true)
assert.deepEqual([sameProductCode('AB-1', 'AB-2'), sameProductCode(null, 'AB-1'), sameProductCode(undefined, undefined)], [false, false, false])

// ---- 报错 ----
const failure = (errorCode: string, message = '接口给的中文说明', status = 409) => ({ name: 'RequestError', status, payload: { errorCode, message } })
assert.equal(errorCodeOf(failure('REORDER_JUST_REFRESHED')), 'REORDER_JUST_REFRESHED')
assert.deepEqual([errorCodeOf(null), errorCodeOf({}), errorCodeOf({ payload: { errorCode: 42 } })], ['', '', ''])
assert.deepEqual(resolveReorderError({ name: 'AbortError' }), { kind: 'abort' }, '取消的请求不提示')
assert.deepEqual(
  resolveReorderError(failure('REORDER_STOCK_NOT_READY', ' 这家店的库存还没算出来 ')),
  { kind: 'error', key: 'errors.stockNotReady', message: '这家店的库存还没算出来' },
)
for (const [code, key] of [
  ['INVENTORY_STORE_NOT_ALLOWED', 'errors.notAllowed'],
  ['INVENTORY_NOT_ENABLED', 'errors.notEnabled'],
  ['REORDER_WAREHOUSE_SUPPLIER', 'errors.warehouseSupplier'],
  ['REORDER_CART_NOT_ALLOWED', 'errors.cartNotAllowed'],
  ['REORDER_CART_FAILED', 'errors.cart'],
]) {
  assert.equal((resolveReorderError(failure(code)) as { key: string }).key, key)
}
assert.deepEqual(resolveReorderError(failure('SOMETHING_NEW')), { kind: 'error', key: 'errors.unknown', message: '接口给的中文说明' }, '不认识的错误码照样显示接口的说明')
assert.deepEqual(resolveReorderError({ payload: { message: '没有错误码的说明' } }), { kind: 'error', key: 'errors.unknown', message: null }, '没有错误码的说明不可信，不显示')
assert.deepEqual(resolveReorderError(new TypeError('Failed to fetch')), { kind: 'error', key: 'errors.network', message: null })
assert.deepEqual(resolveReorderError(undefined), { kind: 'error', key: 'errors.unknown', message: null })

for (const code of ['REORDER_JUST_REFRESHED', 'REORDER_OPPORTUNITY_NOT_FOUND', 'REORDER_ORDER_NOT_FOUND', 'REORDER_ORDER_CLOSED', 'REORDER_EXCLUSION_NOT_FOUND', 'INVENTORY_NOT_ENABLED']) {
  assert.equal(isStale(failure(code)), true, `${code} 之后要重新取`)
}
assert.deepEqual([isStale(failure('INVENTORY_BUSY')), isStale(new TypeError('x')), isStale(null)], [false, false, false])
assert.deepEqual([504, 408, 409, 500].map((status) => isStillRunning({ status })), [true, true, false, false], '网关等不及断开的，后台还在算')
assert.equal(isStillRunning(null), false)

// 两头的列：固定之后中间至少还露出一列半才固定。
// 推荐表两头共 460：1440 宽的屏幕（表格约 846）和 1280 宽的笔记本（约 688）都固定；768 的平板（约 494）和手机（约 358）不固定。
assert.equal(PIN_MIN_MIDDLE, 120)
assert.deepEqual([846, 688, 580, 579, 494, 358, 0].map((width) => canPinColumns(width, 460)), [true, true, true, false, false, false, false])
// 别店好卖两头共 558（操作列宽）：门槛跟着高。
assert.deepEqual([846, 688, 678, 677, 613].map((width) => canPinColumns(width, 558)), [true, true, true, false, false])

// 不固定的时候，订几个那几列挪到商品后面：窄屏上不用横向滚就看得到要订多少。固定的时候照原样。
const arranged = [{ key: 'product' }, { key: 'stock' }, { key: 'sales' }, { key: 'suggested' }, { key: 'status' }]
const keysOf = (columns: readonly { key?: unknown }[]) => columns.map((column) => column.key)
assert.deepEqual(keysOf(arrangeColumns(arranged, true, ['suggested', 'status'])), ['product', 'stock', 'sales', 'suggested', 'status'])
assert.deepEqual(keysOf(arrangeColumns(arranged, false, ['suggested', 'status'])), ['product', 'suggested', 'status', 'stock', 'sales'])
assert.deepEqual(keysOf(arrangeColumns(arranged, false, ['status', 'suggested'])), ['product', 'suggested', 'status', 'stock', 'sales'], '挪过去之后保持原来的先后')
assert.deepEqual(keysOf(arrangeColumns(arranged, false, ['nope'])), ['product', 'stock', 'sales', 'suggested', 'status'])
assert.deepEqual(arrangeColumns([], false, ['suggested']), [])
assert.notEqual(arrangeColumns(arranged, true, []), arranged, '不改传进来的数组')

console.log('storeReorder logic.test: ok')

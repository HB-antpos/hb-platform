import assert from 'node:assert/strict'

import type { AllocationChild, AllocationItem, AllocationStore } from '../../../types/storeAllocation'
import {
  allocationSignature,
  ARRIVAL_ALL,
  arrivalOfContainer,
  arrivalOfDays,
  barcodeTail,
  buildAllocationRows,
  buildCategoryTree,
  DEFAULT_ALLOCATION_FILTERS,
  isNotAvailable,
  parseQuantityInput,
  resolveAllocationError,
  sanitizeQuantityText,
  storeDataGap,
  summarizeByStore,
  toMatrixQuery,
  type ChildrenState,
} from './logic'

// 仓库配货页的纯逻辑：筛选条件怎么变成接口参数、矩阵的行、数量输入、提交内容的指纹、报错。

// ---- 筛选 ----
assert.deepEqual(toMatrixQuery(DEFAULT_ALLOCATION_FILTERS, 1, 50), { page: 1, pageSize: 50, arrivedWithinDays: 30 }, '默认看近 30 天到仓的货')
assert.deepEqual(
  toMatrixQuery({ arrival: ARRIVAL_ALL, keyword: '  ', includePaused: false }, 2, 20),
  { page: 2, pageSize: 20 },
  '全部仓库商品：不带货柜条件；只有空格的关键字不传',
)
assert.deepEqual(
  toMatrixQuery({ categoryGuid: 'cat-1', arrival: arrivalOfDays(7), keyword: ' KI09 ', includePaused: true }, 1, 100),
  { page: 1, pageSize: 100, categoryGuid: 'cat-1', arrivedWithinDays: 7, keyword: 'KI09', includePaused: true },
)
// 货柜的内部编号里可能有冒号：只按第一个冒号切。
assert.deepEqual(
  toMatrixQuery({ arrival: arrivalOfContainer('C:2026:12'), keyword: '', includePaused: false }, 1, 50),
  { page: 1, pageSize: 50, containerCode: 'C:2026:12' },
)
assert.deepEqual(toMatrixQuery({ arrival: 'days:abc', keyword: '', includePaused: false }, 1, 50), { page: 1, pageSize: 50 }, '认不出的天数当作不筛')

// 类别树：平铺的拼成树、按名称排；中文界面优先中文名；上级不在清单里的当顶层，不丢。
const categories = [
  { categoryGuid: 'toys', name: 'Toys', chineseName: '玩具' },
  { categoryGuid: 'kitchen', name: 'Kitchen' },
  { categoryGuid: 'cups', name: 'Cups', chineseName: '杯子', parentGuid: 'kitchen' },
  { categoryGuid: 'orphan', name: 'Orphan', parentGuid: 'gone' },
  { categoryGuid: 'self', name: 'Self', parentGuid: 'self' },
]
assert.deepEqual(buildCategoryTree(categories, false), [
  { value: 'kitchen', title: 'Kitchen', children: [{ value: 'cups', title: 'Cups', children: [] }] },
  { value: 'orphan', title: 'Orphan', children: [] },
  { value: 'self', title: 'Self', children: [] },
  { value: 'toys', title: 'Toys', children: [] },
])
const chineseTree = buildCategoryTree(categories, true)
assert.equal(chineseTree.find((node) => node.value === 'toys')?.title, '玩具')
assert.equal(chineseTree.find((node) => node.value === 'kitchen')?.title, 'Kitchen', '没填中文名的用英文名')
assert.equal(chineseTree.find((node) => node.value === 'kitchen')?.children[0].title, '杯子')

// ---- 矩阵的行 ----
const plain: AllocationItem = {
  productCode: 'P1',
  itemNumber: 'KI091207',
  cells: [
    { storeCode: '1013', source: 'predicted', quantity: 38, daysOfCover: 18.4, averageDailySales: 2 },
    { storeCode: '1020', source: 'counted', quantity: 52, averageDailySales: 0 },
  ],
}
const set: AllocationItem = { productCode: 'S1', itemNumber: 'KI093120', isSet: true, childCount: 3, cells: [] }
const child = (setCodeId: string): AllocationChild => ({
  setCodeId,
  itemNumber: setCodeId,
  cells: [{ storeCode: '1013', source: 'counted', quantity: 4, averageDailySales: 0.5 }],
})
const none = new Map<string, ChildrenState>()

// 没展开：一个商品一行，格子按分店取得到。
const closed = buildAllocationRows([plain, set], new Set(), none)
assert.deepEqual(closed.map((row) => [row.kind, row.key]), [['item', 'P1'], ['item', 'S1']])
assert.equal(closed[0].kind === 'item' && closed[0].cells.get('1013')?.quantity, 38)
assert.equal(closed[0].kind === 'item' && closed[0].cells.get('2001'), undefined, '没有数据的店没有格子')

// 展开套装：正在取、没取到、一个都没有，各占一行说明；取到了每个子项一行。
const open = new Set(['S1', 'P1'])
assert.deepEqual(
  buildAllocationRows([plain, set], open, none).map((row) => [row.kind, row.key]),
  [['item', 'P1'], ['item', 'S1'], ['note', 'S1/loading']],
  '不是套装的商品点不开；还没开始取也算正在取',
)
const failed = buildAllocationRows([set], open, new Map([['S1', { status: 'error', message: '网络不通' }]]))
assert.deepEqual(failed[1], { kind: 'note', key: 'S1/error', item: set, status: 'error', message: '网络不通' })
assert.deepEqual(
  buildAllocationRows([set], open, new Map([['S1', { status: 'ready', children: [] }]])).map((row) => row.key),
  ['S1', 'S1/empty'],
)
const ready = buildAllocationRows([plain, set], open, new Map([['S1', { status: 'ready', children: [child('S1-01'), child('S1-02')] }]]))
assert.deepEqual(ready.map((row) => [row.kind, row.key]), [['item', 'P1'], ['item', 'S1'], ['child', 'S1/S1-01'], ['child', 'S1/S1-02']])
assert.equal(ready[2].kind === 'child' && ready[2].cells.get('1013')?.quantity, 4)
// 行的键不重复（表格靠它认行）。
assert.equal(new Set(ready.map((row) => row.key)).size, ready.length)

// 这家店为什么没有库存数据。
const store = (patch: Partial<AllocationStore>): AllocationStore => ({
  storeCode: '1013', storeName: 'Orion', stockEnabled: true, isNewStore: false, stockDate: '2027-01-01', ...patch,
})
assert.equal(storeDataGap(store({})), null)
assert.equal(storeDataGap(store({ stockEnabled: false, stockDate: undefined })), 'disabled')
assert.equal(storeDataGap(store({ stockDate: undefined })), 'calculating')

assert.equal(barcodeTail('9412345674471'), '4471')
assert.equal(barcodeTail(' 471 '), '471')
assert.equal(barcodeTail(''), null)
assert.equal(barcodeTail(undefined), null)

// ---- 数量输入 ----
assert.equal(parseQuantityInput('12'), 12)
assert.equal(parseQuantityInput(' 1,200 '), 1200, '粘贴进来的千分位逗号、空格去掉再认')
assert.equal(parseQuantityInput('99999'), 99999)
assert.equal(parseQuantityInput('100000'), 99999, '超过上限的按上限')
for (const text of ['', '0', '000', '-5', '1.5', 'abc', '12a']) {
  assert.equal(parseQuantityInput(text), undefined, `「${text}」应当算没填`)
}
assert.equal(sanitizeQuantityText('1a2,3 4'), '1234')
assert.equal(sanitizeQuantityText('1234567'), '12345', '位数不超过上限的位数')
assert.equal(sanitizeQuantityText('-'), '')

// ---- 提交 ----
const lines = [
  { productCode: 'P1', storeCode: '1013', quantity: 12 },
  { productCode: 'P2', storeCode: '1013', quantity: 6 },
  { productCode: 'P1', storeCode: '1020', quantity: 24 },
]
// 指纹：内容一样就一样（备注两头的空格不算）；数量、备注、行变了就变。
assert.equal(allocationSignature(lines, ' 首批 '), allocationSignature(lines.map((line) => ({ ...line })), '首批'))
assert.notEqual(allocationSignature(lines, ''), allocationSignature(lines, '首批'))
assert.notEqual(allocationSignature(lines, ''), allocationSignature([{ ...lines[0], quantity: 13 }, ...lines.slice(1)], ''))
assert.notEqual(allocationSignature(lines, ''), allocationSignature(lines.slice(0, 2), ''))

assert.deepEqual(summarizeByStore([lines[2], lines[0], lines[1]]), [
  { storeCode: '1013', lineCount: 2, quantity: 18 },
  { storeCode: '1020', lineCount: 1, quantity: 24 },
])
assert.deepEqual(summarizeByStore([]), [])

// ---- 报错 ----
const apiError = (errorCode: string, message = '接口给的说明') => ({ name: 'RequestError', payload: { errorCode, message } })
assert.deepEqual(resolveAllocationError({ name: 'AbortError' }), { kind: 'abort' })
assert.deepEqual(resolveAllocationError(apiError('ALLOCATION_REQUEST_REUSED')), {
  kind: 'error',
  code: 'ALLOCATION_REQUEST_REUSED',
  key: 'warehouseUi.storeAllocation.errors.requestReused',
  message: '接口给的说明',
})
// 不认识的错误码：用通用文案，但接口的中文说明照样带上。
assert.deepEqual(resolveAllocationError(apiError('SOMETHING_NEW')), {
  kind: 'error', code: 'SOMETHING_NEW', key: 'warehouseUi.storeAllocation.errors.unknown', message: '接口给的说明',
})
// 没有错误码的（网关报错之类）不拿它的说明当中文提示。
assert.deepEqual(resolveAllocationError({ payload: { message: 'Bad Gateway' } }), {
  kind: 'error', code: '', key: 'warehouseUi.storeAllocation.errors.unknown', message: null,
})
assert.equal(resolveAllocationError(new TypeError('Failed to fetch')).kind === 'error'
  && (resolveAllocationError(new TypeError('Failed to fetch')) as { key: string }).key, 'warehouseUi.storeAllocation.errors.network')
assert.equal(isNotAvailable(apiError('ALLOCATION_NOT_AVAILABLE')), true)
assert.equal(isNotAvailable(apiError('INVALID_REQUEST')), false)
assert.equal(isNotAvailable(null), false)
assert.equal(isNotAvailable({ name: 'AbortError' }), false)

console.log('storeAllocation logic.test: ok')

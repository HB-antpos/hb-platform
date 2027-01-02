import assert from 'node:assert/strict'

import { RequestError } from '../utils/request'
import {
  createAllocationOrders,
  getAllocationBatches,
  getAllocationChildren,
  getAllocationMatrix,
  getAllocationOptions,
  getAllocationSuggestions,
} from './storeAllocationService'

// 仓库配货接口封装：路径、参数、信封解包、数组字段兜底、失败带着错误码抛出。

interface Captured { method: string; path: string; query: Record<string, string>; body: unknown; signal?: AbortSignal | null }
const requests: Captured[] = []
let respond: (request: Captured) => unknown = () => ({})
let status = 200
const originalFetch = globalThis.fetch
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), 'http://localhost')
  // 失败请求会另外上报中心日志，不算在内。
  if (!url.pathname.startsWith('/api/react/v1/store-allocation/')) return new Response('{}', { status: 200 })
  const request = {
    method: init?.method ?? 'GET',
    path: url.pathname.replace('/api/react/v1/store-allocation/', ''),
    query: Object.fromEntries(url.searchParams),
    body: init?.body ? JSON.parse(String(init.body)) : undefined,
    signal: init?.signal,
  }
  requests.push(request)
  return new Response(JSON.stringify(respond(request)), { status, headers: { 'content-type': 'application/json' } })
}) as typeof fetch

const ok = (data: unknown) => {
  respond = () => ({ success: true, data })
}
function last(): Captured {
  const request = requests[requests.length - 1]
  assert.ok(request, '应发出请求')
  return request
}

try {
  // ---- 选项 ----
  const store = { storeCode: '1013', storeName: 'Orion', stockEnabled: true, isNewStore: false, stockDate: '2027-01-01' }
  ok({ stores: [store], categories: [{ categoryGuid: 'c1', name: 'Kitchen' }], containers: [], today: '2027-01-01' })
  assert.deepEqual(await getAllocationOptions(), {
    stores: [store], categories: [{ categoryGuid: 'c1', name: 'Kitchen' }], containers: [], today: '2027-01-01',
  })
  assert.deepEqual([last().method, last().path, last().query], ['GET', 'options', {}])
  ok({ today: '2027-01-01' })
  assert.deepEqual(await getAllocationOptions(), { stores: [], categories: [], containers: [], today: '2027-01-01' }, '缺的数组当作空的')

  // ---- 矩阵 ----
  const cell = { storeCode: '1013', source: 'predicted', quantity: 38, daysOfCover: 18.4, averageDailySales: 2 }
  ok({ stores: [store], items: [{ productCode: 'P1', cells: [cell] }, { productCode: 'P2' }], total: 2, page: 1, pageSize: 50 })
  const matrix = await getAllocationMatrix({
    categoryGuid: 'c1', arrivedWithinDays: 30, keyword: 'KI09', includePaused: true, page: 1, pageSize: 50,
  })
  assert.deepEqual([last().method, last().path], ['GET', 'matrix'])
  assert.deepEqual(last().query, {
    categoryGuid: 'c1', arrivedWithinDays: '30', keyword: 'KI09', includePaused: 'true', page: '1', pageSize: '50',
  })
  assert.deepEqual(matrix.items, [{ productCode: 'P1', cells: [cell] }, { productCode: 'P2', cells: [] }], '没有格子的商品补成空数组')
  await getAllocationMatrix({ page: 2, pageSize: 20 })
  assert.deepEqual(last().query, { page: '2', pageSize: '20' }, '没选的筛选条件不传')
  ok({})
  assert.deepEqual(await getAllocationMatrix({ page: 1, pageSize: 50 }), { stores: [], items: [] })

  // ---- 套装的各子项：商品编码走查询参数（编码里可能有斜杠）----
  ok({ productCode: 'A/B 1', children: [{ setCodeId: 'A/B 1-01', cells: [cell] }, { setCodeId: 'A/B 1-02' }] })
  const children = await getAllocationChildren('A/B 1')
  assert.deepEqual([last().method, last().path, last().query], ['GET', 'matrix/children', { productCode: 'A/B 1' }])
  assert.deepEqual(children.children.map((child) => child.cells.length), [1, 0])
  ok({ productCode: 'P1' })
  assert.deepEqual((await getAllocationChildren('P1')).children, [])

  // ---- 建议配货量：商品编码放在请求体里（一页最多 100 个，放不进网址）----
  const suggestion = { productCode: 'P1', storeCode: '1013', quantity: 48, forecastDailySales: 1.5, onOrderQuantity: 12 }
  const days = { storeCode: '1013', orderCycleDays: 14, leadTimeDays: 7, safetyDays: 7, coverDays: 28 }
  ok({ stores: [days], products: [{ productCode: 'P1', minOrderQuantity: 12 }], suggestions: [suggestion] })
  const codes = ['P1', 'A/B 1']
  assert.deepEqual(await getAllocationSuggestions(codes), {
    stores: [days], products: [{ productCode: 'P1', minOrderQuantity: 12 }], suggestions: [suggestion],
  })
  assert.deepEqual([last().method, last().path, last().query, last().body], ['POST', 'matrix/suggestions', {}, { productCodes: codes }])
  ok({})
  assert.deepEqual(await getAllocationSuggestions([]), { stores: [], products: [], suggestions: [] }, '缺的数组当作空的')
  assert.deepEqual(last().body, { productCodes: [] })

  // ---- 生成配货单 ----
  const batch = {
    batchGuid: 'b1', duplicate: false, storeCount: 1, lineCount: 1, totalQuantity: 12, createdByName: 'Hana', createdAtUtc: '2027-01-01T03:30:00Z',
    orders: [{ storeCode: '1013', storeName: 'Orion', orderGuid: 'o1', orderNo: 'WO1', lineCount: 1, quantity: 12 }],
  }
  ok(batch)
  const payload = { clientRequestId: 'req-1', remarks: '首批', lines: [{ productCode: 'P1', storeCode: '1013', quantity: 12 }] }
  assert.deepEqual(await createAllocationOrders(payload), batch)
  assert.deepEqual([last().method, last().path, last().body], ['POST', 'orders', payload])
  ok({ ...batch, orders: undefined, duplicate: true })
  assert.deepEqual((await createAllocationOrders(payload)).orders, [])

  // ---- 配货记录 ----
  ok({ items: [batch, { ...batch, batchGuid: 'b0', orders: null }], total: 2, page: 1, pageSize: 20 })
  const page = await getAllocationBatches(1, 20)
  assert.deepEqual([last().method, last().path, last().query], ['GET', 'batches', { page: '1', pageSize: '20' }])
  assert.deepEqual(page.items.map((item) => item.orders.length), [1, 0])
  ok({})
  assert.deepEqual((await getAllocationBatches(3, 20)).items, [])

  // ---- 失败：HTTP 4xx 带着错误码和中文说明抛出 ----
  status = 409
  respond = () => ({ success: false, errorCode: 'ALLOCATION_NOT_AVAILABLE', message: '还没有分店启用库存' })
  await assert.rejects(getAllocationOptions(), (error: unknown) => {
    assert.ok(error instanceof RequestError)
    assert.deepEqual(
      [error.status, (error.payload as { errorCode?: string }).errorCode, (error.payload as { message?: string }).message],
      [409, 'ALLOCATION_NOT_AVAILABLE', '还没有分店启用库存'],
    )
    return true
  })
  respond = () => ({ success: false, errorCode: 'ALLOCATION_REQUEST_REUSED', message: '提交号重复' })
  await assert.rejects(createAllocationOrders(payload), (error: unknown) =>
    error instanceof RequestError && (error.payload as { errorCode?: string }).errorCode === 'ALLOCATION_REQUEST_REUSED')
  status = 200

  // ---- 取消：页面给的中止信号原样交给请求（换筛选、翻页时旧请求才停得下来）----
  const controller = new AbortController()
  ok({})
  await getAllocationMatrix({ page: 1, pageSize: 50 }, controller.signal)
  assert.equal(last().signal, controller.signal)
  await getAllocationChildren('P1', controller.signal)
  assert.equal(last().signal, controller.signal)
  await getAllocationSuggestions(['P1'], controller.signal)
  assert.equal(last().signal, controller.signal)

  console.log('storeAllocationService.test: ok')
} finally {
  globalThis.fetch = originalFetch
}

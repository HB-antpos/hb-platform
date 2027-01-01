import assert from 'node:assert/strict'

import { RequestError } from '../utils/request'
import {
  getReceiptDetail,
  getReceipts,
  getReceiptStatuses,
  getReceiptSummary,
  getStockDetail,
  getStockMovements,
  getStocks,
  getStockSummary,
  getStockTickets,
  getStoreInventoryStores,
  queryStocks,
  receiveReceipt,
  saveStoreInventorySetting,
  undoReceipt,
} from './storeInventoryService'

// 分店库存接口封装：路径、参数、信封解包、数组字段兜底、批量接口超过 500 个自动分批、失败带着错误码抛出。

interface Captured { method: string; path: string; query: Record<string, string>; body: unknown }
const requests: Captured[] = []
let respond: (request: Captured) => unknown = () => ({})
let status = 200
const originalFetch = globalThis.fetch
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), 'http://localhost')
  // 失败请求会另外上报中心日志，不算在内。
  if (!url.pathname.startsWith('/api/react/v1/store-inventory/')) return new Response('{}', { status: 200 })
  const request = {
    method: init?.method ?? 'GET',
    path: url.pathname.replace('/api/react/v1/store-inventory/', ''),
    query: Object.fromEntries(url.searchParams),
    body: init?.body ? JSON.parse(String(init.body)) : undefined,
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
  // ---- 分店和设置 ----
  ok({ canManage: true, stores: [{ storeCode: '1013' }] })
  assert.deepEqual(await getStoreInventoryStores(), { canManage: true, stores: [{ storeCode: '1013' }] })
  assert.deepEqual([last().method, last().path], ['GET', 'settings/stores'])
  ok({})
  assert.deepEqual(await getStoreInventoryStores(), { canManage: false, stores: [] }, '缺字段时当作什么都没有')

  const setting = { isEnabled: true, enabledDate: '2027-01-01', isNewStoreMode: false, autoReceiveOnSign: true, autoReceiveInvoiceDays: 7 }
  ok({ storeCode: '1013', ...setting })
  await saveStoreInventorySetting('1013', setting)
  assert.deepEqual([last().method, last().path, last().body], ['PUT', 'settings/1013', setting])

  // ---- 库存 ----
  ok({ storeCode: '1013', total: 1, page: 1, pageSize: 20, items: [{ productCode: 'P1' }] })
  const page = await getStocks({ storeCode: '1013', keyword: '', sort: 'cover', descending: false, page: 1, pageSize: 20 })
  assert.deepEqual(page.items[0].children, [], '不是套装时 children 也是空数组，页面不用判断')
  assert.equal(last().path, 'stocks')
  assert.deepEqual(last().query, { storeCode: '1013', sort: 'cover', descending: 'false', page: '1', pageSize: '20' }, '空的条件不带上')

  ok({ storeCode: '1013', productCount: 0 })
  assert.deepEqual((await getStockSummary('1013')).suppliers, [])
  ok({ item: { productCode: 'P1' }, explanations: [{ setCodeId: '' }] })
  const detail = await getStockDetail('1013', 'P1')
  assert.deepEqual([detail.item.children, detail.explanations[0].steps], [[], []])
  assert.deepEqual(last().query, { storeCode: '1013', productCode: 'P1' })
  ok({ total: 0 })
  assert.deepEqual((await getStockMovements({ storeCode: '1013', productCode: 'P1', setCodeId: 'c1', page: 2, pageSize: 10 })).items, [])
  assert.deepEqual([last().path, last().query.setCodeId, last().query.page], ['stocks/movements', 'c1', '2'])
  ok(undefined)
  assert.deepEqual(await getStockTickets({ storeCode: '1013', productCode: 'P1', date: '2027-01-01' }), [])
  assert.equal(last().path, 'stocks/tickets')

  // ---- 按商品批量取：去重、分批、合起来 ----
  requests.length = 0
  assert.deepEqual(await queryStocks('1013', ['', '']), { storeCode: '1013', enabled: false, items: [] })
  assert.equal(requests.length, 0, '没有商品就不请求')

  const codes = Array.from({ length: 501 }, (_, index) => `P${index}`)
  respond = ({ body }) => ({
    success: true,
    data: {
      storeCode: '1013',
      enabled: true,
      salesSyncedAt: '2027-01-01T14:30:00',
      items: (body as { productCodes: string[] }).productCodes.map((productCode) => ({ productCode })),
    },
  })
  const stocks = await queryStocks('1013', [...codes, 'P0'])
  assert.deepEqual(requests.map(({ body }) => (body as { productCodes: string[] }).productCodes.length), [500, 1], '一次最多 500 个，超过的分批')
  assert.equal(stocks.items.length, 501, '各批合在一起')
  assert.deepEqual([stocks.enabled, stocks.salesSyncedAt, stocks.items[500].children], [true, '2027-01-01T14:30:00', []])

  // ---- 入库单据 ----
  ok({ total: 0, page: 1, pageSize: 20 })
  assert.deepEqual((await getReceipts({ storeCode: '1013', status: 'pending', from: '2026-12-03' })).items, [])
  assert.deepEqual([last().path, last().query], ['receipts', { storeCode: '1013', status: 'pending', from: '2026-12-03' }])
  ok({ pendingInvoiceCount: 1 })
  assert.deepEqual((await getReceiptSummary('1013')).undoneLast30DaysByReason, {})

  requests.length = 0
  respond = ({ body }) => ({
    success: true,
    data: (body as { documentGuids: string[] }).documentGuids.map((documentGuid) => ({ documentGuid, status: 'pending' })),
  })
  const statuses = await getReceiptStatuses('order', [...codes, 'P0', ''])
  assert.equal(statuses.length, 501)
  assert.deepEqual(requests.map(({ path, body }) => [path, (body as { documentType: string }).documentType]), [
    ['receipts/statuses', 'order'], ['receipts/statuses', 'order'],
  ])
  requests.length = 0
  assert.deepEqual(await getReceiptStatuses('invoice', []), [])
  assert.equal(requests.length, 0)

  ok({ document: { documentGuid: 'd1' }, storeCode: '1013', lines: [{ lineGuid: 'l1' }] })
  assert.deepEqual((await getReceiptDetail('invoice', 'd1')).lines[0].children, [])
  assert.equal(last().path, 'receipts/invoice/d1')
  ok({ status: 'received' })
  await receiveReceipt('invoice', 'd1', 'v1', [{ lineGuid: 'l1', quantity: 18 }])
  assert.deepEqual([last().method, last().path, last().body], ['POST', 'receipts/invoice/d1/receive', { version: 'v1', lines: [{ lineGuid: 'l1', quantity: 18 }] }])
  await undoReceipt('order', 'd2', 'goods-returned', '整箱退回')
  assert.deepEqual([last().path, last().body], ['receipts/order/d2/undo', { reason: 'goods-returned', note: '整箱退回' }])

  // ---- 失败 ----
  status = 409
  respond = () => ({ success: false, errorCode: 'DOCUMENT_ALREADY_RECEIVED', message: '这张单已经入过库了' })
  await assert.rejects(receiveReceipt('invoice', 'd1', 'v1', []), (error: unknown) => {
    assert.ok(error instanceof RequestError)
    assert.equal((error.payload as { errorCode: string }).errorCode, 'DOCUMENT_ALREADY_RECEIVED', '错误码要留给页面换成对应的文字')
    return true
  })
} finally {
  globalThis.fetch = originalFetch
}

console.log('storeInventoryService.test: ok')

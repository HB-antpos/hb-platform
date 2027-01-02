import assert from 'node:assert/strict'

import { RequestError } from '../utils/request'
import {
  createStocktakeArea,
  getForecastCheck,
  getStocktakeCount,
  getStocktakeCounts,
  getStocktakeOverview,
  getStocktakeThresholds,
  getStocktakeUnclaimed,
  removeStocktakeArea,
  resolveStocktakeUnclaimed,
  saveStocktakeThresholds,
  sortStocktakeAreas,
  updateStocktakeArea,
  voidStocktakeCount,
} from './storeStocktakeService'

// 盘点和预测校验接口封装：路径、参数、正文、数组字段兜底、失败带着错误码抛出。

interface Captured { method: string; path: string; query: Record<string, string>; body: unknown }
const requests: Captured[] = []
let reply: unknown = {}
let status = 200
const originalFetch = globalThis.fetch
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), 'http://localhost')
  // 失败请求会另外上报中心日志，不算在内。
  if (!url.pathname.startsWith('/api/react/v1/store-inventory/')) return new Response('{}', { status: 200 })
  requests.push({
    method: init?.method ?? 'GET',
    path: url.pathname.replace('/api/react/v1/store-inventory/', ''),
    query: Object.fromEntries(url.searchParams),
    body: init?.body ? JSON.parse(String(init.body)) : undefined,
  })
  return new Response(JSON.stringify(reply), { status, headers: { 'content-type': 'application/json' } })
}) as typeof fetch

const ok = (data: unknown) => {
  reply = { success: true, data }
}
function sent() {
  const request = requests[requests.length - 1]
  assert.ok(request, '应发出请求')
  return [request.method, request.path, request.method === 'GET' ? request.query : request.body]
}

try {
  // ---- 首页和区域 ----
  ok({ storeCode: '1013', areaCount: 0 })
  assert.deepEqual((await getStocktakeOverview('1013')).areas, [], '没有区域时页面也拿到空数组')
  assert.deepEqual(sent(), ['GET', 'stocktake/overview', { storeCode: '1013' }])

  ok({ areaGuid: 'a1', name: '过道 1' })
  await createStocktakeArea('1013', '过道 1')
  assert.deepEqual(sent(), ['POST', 'stocktake/areas', { storeCode: '1013', name: '过道 1' }])
  await updateStocktakeArea('a/1', { name: '过道 1A' })
  assert.deepEqual(sent(), ['PUT', 'stocktake/areas/a%2F1', { name: '过道 1A' }], '只改名时不带 isActive')
  await updateStocktakeArea('a1', { isActive: false })
  assert.deepEqual(sent(), ['PUT', 'stocktake/areas/a1', { isActive: false }])

  ok({ deleted: false })
  assert.equal(await removeStocktakeArea('a1'), false, '盘过的没真删，改成停用了')
  assert.deepEqual(sent(), ['DELETE', 'stocktake/areas/a1', undefined])
  ok({ deleted: true })
  assert.equal(await removeStocktakeArea('a1'), true)

  ok([])
  await sortStocktakeAreas('1013', ['a2', 'a1'])
  assert.deepEqual(sent(), ['POST', 'stocktake/areas/sort', { storeCode: '1013', areaGuids: ['a2', 'a1'] }])

  // ---- 盘点单 ----
  ok({ total: 0, page: 1, pageSize: 20 })
  assert.deepEqual((await getStocktakeCounts({ storeCode: '1013', areaGuid: undefined, status: 'submitted', from: '2026-10-05', page: 1, pageSize: 20 })).items, [])
  assert.deepEqual(
    sent(),
    ['GET', 'stocktake/counts', { storeCode: '1013', status: 'submitted', from: '2026-10-05', page: '1', pageSize: '20' }],
    '没选的条件不带上',
  )

  // expected 是手机端用的，网页不留；别的区域的结余可能没有返回。
  ok({ count: { countGuid: 'c1' }, lines: [{ lineGuid: 'l1' }, { lineGuid: 'l2', result: { countedQuantity: 3 } }], expected: [{ product: {} }] })
  const detail = await getStocktakeCount('c1')
  assert.deepEqual(detail, {
    count: { countGuid: 'c1' },
    lines: [{ lineGuid: 'l1' }, { lineGuid: 'l2', result: { countedQuantity: 3, otherAreas: [] } }],
    unclaimed: [],
  })
  assert.deepEqual(sent(), ['GET', 'stocktake/counts/c1', {}])

  ok({ countGuid: 'c1', status: 'voided' })
  await voidStocktakeCount('c1', 'submitted', ' 数错了 ')
  assert.deepEqual(sent(), ['POST', 'stocktake/counts/c1/void', { status: 'submitted', reason: '数错了' }], '作废要带上看到的状态')
  await voidStocktakeCount('c1', 'in-progress', '  ')
  assert.deepEqual(sent(), ['POST', 'stocktake/counts/c1/void', { status: 'in-progress' }], '没填原因就不带')

  // ---- 待认领的码 ----
  ok({ total: 0 })
  assert.deepEqual((await getStocktakeUnclaimed({ storeCode: '1013', status: 'pending', page: 1, pageSize: 20 })).items, [])
  assert.deepEqual(sent(), ['GET', 'stocktake/unclaimed', { storeCode: '1013', status: 'pending', page: '1', pageSize: '20' }])
  ok({ unclaimedGuid: 'u1' })
  await resolveStocktakeUnclaimed('u1', { action: 'claim', productCode: 'P1', setCodeId: 'c1' })
  assert.deepEqual(sent(), ['POST', 'stocktake/unclaimed/u1/resolve', { action: 'claim', productCode: 'P1', setCodeId: 'c1' }])
  await resolveStocktakeUnclaimed('u1', { action: 'dismiss' })
  assert.deepEqual(sent(), ['POST', 'stocktake/unclaimed/u1/resolve', { action: 'dismiss' }])

  // ---- 门槛、预测校验 ----
  ok({ storeCode: '1013', largeQuantity: 3, largeAmount: 20, isDefault: true })
  assert.equal((await getStocktakeThresholds('1013')).largeAmount, 20)
  await saveStocktakeThresholds('1013', { largeQuantity: 5, largeAmount: 30 })
  assert.deepEqual(sent(), ['PUT', 'stocktake/thresholds', { storeCode: '1013', largeQuantity: 5, largeAmount: 30 }])
  await saveStocktakeThresholds('1013', {})
  assert.deepEqual(sent(), ['PUT', 'stocktake/thresholds', { storeCode: '1013' }], '两个都不带 = 恢复默认')

  ok({ storeCode: '1013', comparedCount: 0 })
  const check = await getForecastCheck({ storeCode: '1013', days: 90, supplierCode: undefined })
  assert.deepEqual([check.bands, check.suppliers, check.items], [[], [], []])
  assert.deepEqual(sent(), ['GET', 'forecast-check', { storeCode: '1013', days: '90' }])

  // ---- 失败：带着错误码抛出，页面才认得出是「别人刚改过」 ----
  status = 409
  reply = { success: false, errorCode: 'COUNT_CHANGED', message: '这张盘点单刚刚提交了' }
  await assert.rejects(
    voidStocktakeCount('c1', 'in-progress'),
    (error: unknown) => error instanceof RequestError
      && error.status === 409
      && (error.payload as { errorCode: string }).errorCode === 'COUNT_CHANGED',
  )
} finally {
  globalThis.fetch = originalFetch
}

console.log('storeStocktakeService.test: ok')

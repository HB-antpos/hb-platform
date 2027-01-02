import assert from 'node:assert/strict'

import { RequestError } from '../utils/request'
import {
  addReorderExclusion,
  addReorderOpportunity,
  cancelReorderPlacedOrder,
  dismissReorderOpportunity,
  getReorderExclusions,
  getReorderInner,
  getReorderInnerMismatches,
  getReorderItems,
  getReorderOpportunities,
  getReorderOverview,
  getReorderPlacedOrders,
  getReorderSetting,
  getReorderStores,
  getReorderThresholds,
  OPPORTUNITY_LIMIT_MAX,
  placeReorder,
  refreshReorder,
  removeReorderOpportunity,
  revokeReorderExclusion,
  saveReorderInner,
  saveReorderSetting,
  saveReorderThresholds,
} from './storeReorderService'

// 供应商订货推荐接口封装：路径、参数、信封解包、数组字段兜底、失败带着错误码抛出。

interface Captured { method: string; path: string; query: Record<string, string>; body: unknown }
const BASE = '/api/react/v1/store-inventory/reorder/'
const requests: Captured[] = []
let respond: (request: Captured) => unknown = () => ({})
let status = 200
const originalFetch = globalThis.fetch
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), 'http://localhost')
  // 失败请求会另外上报中心日志，不算在内。
  if (!url.pathname.startsWith(BASE)) return new Response('{}', { status: 200 })
  const request = {
    method: init?.method ?? 'GET',
    path: url.pathname.slice(BASE.length),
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
const shape = () => [last().method, last().path, last().query, last().body]

try {
  // ---- 分店和推荐 ----
  ok({ canManage: true, canSeeCost: true, stores: [{ storeCode: '9001', storeName: 'Test Store', isEnabled: true }] })
  assert.deepEqual(await getReorderStores(), { canManage: true, canSeeCost: true, stores: [{ storeCode: '9001', storeName: 'Test Store', isEnabled: true }] })
  assert.deepEqual(shape(), ['GET', 'stores', {}, undefined])
  ok({})
  assert.deepEqual(await getReorderStores(), { canManage: false, canSeeCost: false, stores: [] }, '缺字段时当作什么都没有')

  ok({ storeCode: '9001', today: '2027-01-02' })
  assert.deepEqual((await getReorderOverview('9001')).suppliers, [], '没有供应商时也是空数组')
  assert.deepEqual(shape(), ['GET', 'overview', { storeCode: '9001' }, undefined])

  ok({ storeCode: '9001', supplierCode: 'S001', total: 0 })
  assert.deepEqual((await getReorderItems('9001', 'S001')).items, [])
  assert.deepEqual(shape(), ['GET', 'items', { storeCode: '9001', supplierCode: 'S001', all: 'true' }, undefined], '一家供应商的推荐行一次取全')
  await getReorderItems('9001', undefined)
  assert.deepEqual(last().query, { storeCode: '9001', all: 'true' }, '不传供应商 = 整家店')

  ok({ storeCode: '9001', today: '2027-01-02', suppliers: [{ supplierCode: 'S001' }] })
  assert.equal((await refreshReorder('9001')).suppliers.length, 1)
  assert.deepEqual(shape(), ['POST', 'refresh', {}, { storeCode: '9001' }])

  // ---- 别店好卖 ----
  ok({ storeCode: '9001', supplierCode: 'S001' })
  assert.deepEqual(await getReorderOpportunities('9001', 'S001', 30), { storeCode: '9001', supplierCode: 'S001', items: [], total: 0 })
  assert.deepEqual(shape(), ['GET', 'opportunities', { storeCode: '9001', supplierCode: 'S001', limit: '30' }, undefined])
  await getReorderOpportunities('9001', 'S001', undefined)
  assert.deepEqual(last().query, { storeCode: '9001', supplierCode: 'S001' }, '不传数量用后端的默认')
  assert.equal(OPPORTUNITY_LIMIT_MAX, 200, '和后端的上限一致')

  ok({ productCode: 'P1', status: 'added' })
  await addReorderOpportunity('9001', 'P1', 12)
  assert.deepEqual(shape(), ['POST', 'opportunities/add', {}, { storeCode: '9001', productCode: 'P1', quantity: 12 }])
  await removeReorderOpportunity('9001', 'P1')
  assert.deepEqual(shape(), ['POST', 'opportunities/remove', {}, { storeCode: '9001', productCode: 'P1' }])
  await dismissReorderOpportunity('9001', 'P1', '没有位置摆')
  assert.deepEqual(shape(), ['POST', 'opportunities/dismiss', {}, { storeCode: '9001', productCode: 'P1', reason: '没有位置摆' }])
  await dismissReorderOpportunity('9001', 'P1', undefined)
  assert.deepEqual(last().body, { storeCode: '9001', productCode: 'P1' }, '原因可以不填')

  // ---- 已下单 ----
  ok([{ placedOrderGuid: 'g1' }])
  assert.deepEqual(await getReorderPlacedOrders('9001', 'S001'), [{ placedOrderGuid: 'g1', lines: [] }])
  assert.deepEqual(shape(), ['GET', 'placed-orders', { storeCode: '9001', supplierCode: 'S001' }, undefined])
  ok(null)
  assert.deepEqual(await getReorderPlacedOrders('9001', 'S001'), [])

  ok({ placedOrderGuid: 'g2', lines: [{ productCode: 'P1', quantity: 30 }] })
  const placed = await placeReorder('9001', 'S001', [{ productCode: 'P1', quantity: 30 }])
  assert.equal(placed.lines.length, 1)
  assert.deepEqual(shape(), ['POST', 'placed-orders', {}, { storeCode: '9001', supplierCode: 'S001', lines: [{ productCode: 'P1', quantity: 30 }] }])
  await cancelReorderPlacedOrder('g 2/x')
  assert.deepEqual([last().method, last().path, last().body], ['POST', 'placed-orders/g%202%2Fx/cancel', {}], '编号里的特殊字符要转义')

  // ---- 订货参数和门槛 ----
  ok({ supplierCode: 'S001', supplierDefault: {}, storeOverride: null, effective: { orderCycleDays: 14 } })
  assert.equal((await getReorderSetting('9001', 'S001')).effective.orderCycleDays, 14)
  assert.deepEqual(shape(), ['GET', 'settings', { storeCode: '9001', supplierCode: 'S001' }, undefined])
  await saveReorderSetting('S001', null, { orderCycleDays: 21, leadTimeDays: null, safetyDays: null, minOrderAmount: 500 })
  assert.deepEqual(shape(), ['PUT', 'settings', {}, { supplierCode: 'S001', storeCode: null, orderCycleDays: 21, leadTimeDays: null, safetyDays: null, minOrderAmount: 500 }], '不带分店 = 改供应商的默认')
  await saveReorderSetting('S001', '9001', { orderCycleDays: null, leadTimeDays: null, safetyDays: null, minOrderAmount: null })
  assert.deepEqual(last().body, { supplierCode: 'S001', storeCode: '9001', orderCycleDays: null, leadTimeDays: null, safetyDays: null, minOrderAmount: null }, '四项都空 = 这家店不再单独设')

  const thresholds = { minStores: 5, minAverageSales: 8.5, dismissDays: 90 }
  ok(thresholds)
  assert.deepEqual(await getReorderThresholds(), thresholds)
  assert.deepEqual(shape(), ['GET', 'opportunity-thresholds', {}, undefined])
  await saveReorderThresholds(thresholds)
  assert.deepEqual(shape(), ['PUT', 'opportunity-thresholds', {}, thresholds])

  // ---- 不要 / 排除 ----
  ok([{ exclusionGuid: 'e1' }])
  assert.equal((await getReorderExclusions('9001')).length, 1)
  assert.deepEqual(shape(), ['GET', 'exclusions', { storeCode: '9001' }, undefined])
  await getReorderExclusions(undefined)
  assert.deepEqual(last().query, {}, '不带分店 = 总部排除的')
  ok(null)
  assert.deepEqual(await getReorderExclusions('9001'), [])
  ok({ exclusionGuid: 'e2' })
  await addReorderExclusion('P1', undefined)
  assert.deepEqual(shape(), ['POST', 'exclusions', {}, { productCode: 'P1' }])
  ok(true)
  assert.equal(await revokeReorderExclusion('e/2'), true)
  assert.deepEqual([last().method, last().path], ['POST', 'exclusions/e%2F2/revoke'])

  // ---- 最小订货量 ----
  ok({ productCode: 'A/B 1', effectiveQuantity: 6 })
  assert.deepEqual((await getReorderInner('A/B 1')).history, [])
  assert.deepEqual(shape(), ['GET', 'inner', { productCode: 'A/B 1' }, undefined], '商品编码走查询参数：编码里可能有斜杠')
  await saveReorderInner('A/B 1', 12)
  assert.deepEqual(shape(), ['PUT', 'inner', {}, { productCode: 'A/B 1', quantity: 12 }])
  await saveReorderInner('A/B 1', null)
  assert.deepEqual(last().body, { productCode: 'A/B 1', quantity: null }, '空 = 取消手工值')

  ok({ items: [{ productCode: 'P1' }], total: 1, page: 2, pageSize: 50 })
  const mismatches = await getReorderInnerMismatches({ keyword: 'AB', page: 2, pageSize: 50 })
  assert.deepEqual([mismatches.total, mismatches.items[0].history], [1, []])
  assert.deepEqual(shape(), ['GET', 'inner/mismatches', { keyword: 'AB', page: '2', pageSize: '50' }, undefined])
  ok({})
  assert.deepEqual(await getReorderInnerMismatches({ page: 1, pageSize: 50 }), { items: [], total: 0 })
  assert.deepEqual(last().query, { page: '1', pageSize: '50' }, '没有关键字就不带')

  // ---- 失败：带着错误码和接口的说明抛出来 ----
  status = 409
  respond = () => ({ success: false, errorCode: 'REORDER_JUST_REFRESHED', message: '刚刚算过，两分钟内不用重复计算' })
  await assert.rejects(refreshReorder('9001'), (error: unknown) => {
    assert.ok(error instanceof RequestError)
    assert.equal(error.status, 409)
    assert.deepEqual(error.payload, { success: false, errorCode: 'REORDER_JUST_REFRESHED', message: '刚刚算过，两分钟内不用重复计算' })
    return true
  })
  // 请求可以中止：换分店、换供应商时旧的那次不再理会。
  status = 200
  ok({ storeCode: '9001', today: '2027-01-02' })
  const controller = new AbortController()
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(init?.signal, controller.signal, '中止信号要传到请求上')
    return new Response(JSON.stringify({ success: true, data: { storeCode: '9001', today: '2027-01-02' } }), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  await getReorderOverview('9001', controller.signal)
} finally {
  globalThis.fetch = originalFetch
}

console.log('storeReorderService.test: ok')

import assert from 'node:assert/strict'

import { RequestError } from '../utils/request'
import {
  createStockAdjustment,
  getStockAdjustments,
  getStockAdjustmentSummary,
  lookupStockProduct,
  undoStockAdjustment,
  uploadStockPhoto,
} from './storeStockAdjustmentService'

// 自用损耗接口封装：路径、参数、正文、数组字段兜底；照片的正文就是图片本身。

interface Captured { method: string; path: string; query: Record<string, string>; headers: Headers; body: unknown }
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
    headers: new Headers(init?.headers),
    body: typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body,
  })
  return new Response(JSON.stringify(reply), { status, headers: { 'content-type': 'application/json' } })
}) as typeof fetch

const ok = (data: unknown) => {
  reply = { success: true, data }
}
function last(): Captured {
  const request = requests[requests.length - 1]
  assert.ok(request, '应发出请求')
  return request
}

try {
  // ---- 认商品 ----
  ok({ status: 'choose-child', product: { productCode: 'P1' } })
  const found = await lookupStockProduct('1013', '9304000000019')
  assert.deepEqual([found.product?.children, found.candidates, found.isCaseCode], [[], [], false], '没返回的数组都兜底成空的')
  assert.deepEqual([last().method, last().path, last().query], ['GET', 'adjustments/lookup', { storeCode: '1013', code: '9304000000019' }])
  ok({ status: 'choose-product', candidates: [{ productCode: 'P1' }, { productCode: 'P2', children: [{ setCodeId: 'c1' }] }] })
  assert.deepEqual((await lookupStockProduct('1013', 'x')).candidates.map((item) => item.children.length), [0, 1])
  ok({ status: 'not-found', candidates: [] })
  assert.equal((await lookupStockProduct('1013', 'x')).product, undefined)

  // ---- 登记和撤销 ----
  const input = {
    storeCode: '1013',
    requestId: 'r1',
    kind: 'write-off' as const,
    productCode: 'P1',
    items: [{ setCodeId: '', quantity: 2 }],
    reason: 'damaged' as const,
    note: '摔裂了',
    photoKeys: ['k1'],
  }
  ok({ adjustments: [{ adjustmentGuid: 'a1' }], stock: { productCode: 'P1', quantity: 9 } })
  const outcome = await createStockAdjustment(input)
  assert.deepEqual([outcome.adjustments[0].photoUrls, outcome.stock?.children], [[], []])
  assert.deepEqual([last().method, last().path, last().body], ['POST', 'adjustments', input])
  ok({ adjustments: [{ adjustmentGuid: 'a1', isReversed: true }] })
  assert.equal((await undoStockAdjustment('a1')).stock, undefined)
  assert.deepEqual([last().method, last().path, last().body], ['POST', 'adjustments/a1/undo', undefined])

  // ---- 列表和统计 ----
  ok({ total: 0 })
  assert.deepEqual((await getStockAdjustments({ storeCode: '1013', kinds: 'store-use,write-off', from: '2027-01-01', keyword: '', page: 1, pageSize: 20 })).items, [])
  assert.deepEqual(last().query, { storeCode: '1013', kinds: 'store-use,write-off', from: '2027-01-01', page: '1', pageSize: '20' })
  ok({ from: '2027-01-01', to: '2027-01-02' })
  assert.deepEqual((await getStockAdjustmentSummary({ from: '2027-01-01', to: '2027-01-02' })).rows, [])
  assert.deepEqual(last().query, { from: '2027-01-01', to: '2027-01-02' }, '不带分店 = 全部分店')

  // ---- 传照片 ----
  // 正文必须就是这张图片：被 JSON.stringify 过的话，接口收到的是两个字节的「{}」。
  const photo = new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: 'image/jpeg' })
  ok({ photoKey: 'store-inventory/1013/a.jpg', photoUrl: 'https://img/a.jpg?sign=1' })
  assert.equal((await uploadStockPhoto('1013', photo)).photoKey, 'store-inventory/1013/a.jpg')
  assert.deepEqual([last().method, last().path, last().query], ['POST', 'photos', { storeCode: '1013' }])
  assert.equal(last().body, photo, '原样发出去')
  assert.equal(last().headers.get('content-type'), null, '类型由浏览器按图片自己写，不能写成 JSON')

  // ---- 失败 ----
  status = 409
  reply = { success: false, errorCode: 'ADJUSTMENT_CONFLICT', message: '这个登记编号已经用过了，请重新登记' }
  await assert.rejects(
    createStockAdjustment(input),
    (error: unknown) => error instanceof RequestError && (error.payload as { errorCode: string }).errorCode === 'ADJUSTMENT_CONFLICT',
  )
} finally {
  globalThis.fetch = originalFetch
}

console.log('storeStockAdjustmentService.test: ok')

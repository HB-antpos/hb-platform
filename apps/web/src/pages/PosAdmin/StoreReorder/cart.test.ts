import assert from 'node:assert/strict'

import { RequestError } from '../../../utils/request'
import { CART_FAILED, CART_NOT_ALLOWED, failedCartProduct, loadCartQuantities, topUpCart } from './cart'
import { resolveReorderError } from './logic'

// 仓库商品加进订货购物车：只调用购物车现成的接口；先读购物车、只补差额；停在哪个商品上要说得出来。

interface Captured { method: string; path: string; body: unknown }
const requests: Captured[] = []
let cart: { productCode: string; quantity: number }[] | null = []
/** 加哪个商品时让它失败：商品编码 → HTTP 状态 */
let failOn: Record<string, number> = {}
let cartStatus = 200
let offline = false

const CART = '/api/react/v1/store-order/cart/'
const originalFetch = globalThis.fetch
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), 'http://localhost')
  // 失败请求会另外上报中心日志，不算在内。
  if (!url.pathname.startsWith(CART)) return new Response('{}', { status: 200 })
  if (offline) throw new TypeError('Failed to fetch')
  const request = { method: init?.method ?? 'GET', path: url.pathname.slice(CART.length), body: init?.body ? JSON.parse(String(init.body)) : undefined }
  requests.push(request)
  const json = (status: number, payload: unknown) => new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } })
  if (request.method === 'GET') {
    return cartStatus === 200
      ? json(200, { success: true, data: cart ? { orderGUID: 'cart-1', storeCode: '9001', items: cart } : null })
      : json(cartStatus, { success: false, message: '当前账号不能访问这家店的购物车' })
  }
  const { productCode, quantity } = request.body as { productCode: string; quantity: number }
  const status = failOn[productCode]
  if (status) return json(status, { success: false, message: status === 403 ? '没有权限' : '这个商品暂停供货' })
  // 购物车的接口是「在现有数量上加」。
  const line = cart?.find((item) => item.productCode === productCode)
  if (line) line.quantity += quantity
  else (cart ??= []).push({ productCode, quantity })
  return json(200, { success: true, data: { orderGUID: 'cart-1', storeCode: '9001', items: cart } })
}) as typeof fetch

const posts = () => requests.filter((request) => request.method === 'POST')
function reset(next: typeof cart) {
  requests.length = 0
  cart = next
  failOn = {}
  cartStatus = 200
  offline = false
}
async function failureOf(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run()
  } catch (error) {
    return error
  }
  return assert.fail('应该抛出错误')
}

const lines = [{ productCode: 'P1', quantity: 30 }, { productCode: 'P2', quantity: 12 }, { productCode: 'P3', quantity: 6 }]

try {
  // ---- 读购物车 ----
  reset(null)
  assert.deepEqual([...(await loadCartQuantities('9001'))], [], '还没有购物车就是空的')
  assert.deepEqual(requests, [{ method: 'GET', path: '9001', body: undefined }])
  reset([{ productCode: 'p1', quantity: 4 }, { productCode: 'P1', quantity: 6 }])
  assert.deepEqual([...(await loadCartQuantities('9001'))], [['P1', 10]])

  // ---- 只补差额 ----
  reset([{ productCode: 'P1', quantity: 10 }, { productCode: 'P3', quantity: 40 }])
  assert.deepEqual(await topUpCart('9001', lines), { added: 2, alreadyEnough: 1 })
  assert.deepEqual(requests.map((request) => request.method), ['GET', 'POST', 'POST'], '先读一次购物车，再一个一个加')
  assert.deepEqual(posts().map((request) => [request.path, request.body]), [
    ['add', { storeCode: '9001', productCode: 'P1', quantity: 20 }],
    ['add', { storeCode: '9001', productCode: 'P2', quantity: 12 }],
  ], '已经有 10 个的只补 20 个；够了的不动')
  assert.deepEqual(cart, [{ productCode: 'P1', quantity: 30 }, { productCode: 'P3', quantity: 40 }, { productCode: 'P2', quantity: 12 }])

  // 再点一次：什么都不加。
  requests.length = 0
  assert.deepEqual(await topUpCart('9001', lines), { added: 0, alreadyEnough: 3 })
  assert.deepEqual(posts(), [], '点第二次不会翻倍')

  // ---- 停在哪个商品上 ----
  reset([])
  failOn = { P2: 400 }
  const stopped = await failureOf(() => topUpCart('9001', lines))
  assert.ok(stopped instanceof RequestError)
  assert.deepEqual(stopped.payload, { errorCode: CART_FAILED, message: '这个商品暂停供货', productCode: 'P2' })
  assert.equal(failedCartProduct(stopped), 'P2')
  assert.deepEqual(posts().map((request) => (request.body as { productCode: string }).productCode), ['P1', 'P2'], '停在加不进去的那个上，后面的不再试')
  assert.deepEqual(cart, [{ productCode: 'P1', quantity: 30 }], '前面已经加进去的留着')
  assert.deepEqual(resolveReorderError(stopped), { kind: 'error', key: 'errors.cart', message: '这个商品暂停供货' }, '中文界面显示接口的说明，英文界面用 errors.cart')
  // 把那个改成不订，再点一次：接着加剩下的，已经加进去的不重复。
  requests.length = 0
  failOn = {}
  assert.deepEqual(await topUpCart('9001', [lines[0], lines[2]]), { added: 1, alreadyEnough: 1 })
  assert.deepEqual(posts().map((request) => request.body), [{ storeCode: '9001', productCode: 'P3', quantity: 6 }])

  // ---- 没有权限、断网 ----
  reset([])
  cartStatus = 403
  const denied = await failureOf(() => topUpCart('9001', lines))
  assert.ok(denied instanceof RequestError)
  assert.equal((denied.payload as { errorCode: string }).errorCode, CART_NOT_ALLOWED)
  assert.equal(failedCartProduct(denied), null, '读购物车那一步失败的，不指向哪个商品')
  assert.deepEqual(posts(), [], '读不到购物车就不加')
  assert.equal((resolveReorderError(denied) as { key: string }).key, 'errors.cartNotAllowed')
  assert.equal(((await failureOf(() => loadCartQuantities('9001'))) as RequestError).status, 403)

  reset([])
  failOn = { P1: 403 }
  assert.equal(((await failureOf(() => topUpCart('9001', lines))) as { payload: { errorCode: string } }).payload.errorCode, CART_NOT_ALLOWED)

  reset([])
  offline = true
  const network = await failureOf(() => topUpCart('9001', lines))
  assert.ok(network instanceof TypeError, '断网的照原样抛，页面按网络错误提示')
  assert.equal((resolveReorderError(network) as { key: string }).key, 'errors.network')
  assert.deepEqual([failedCartProduct(network), failedCartProduct(null), failedCartProduct({ payload: { productCode: '' } })], [null, null, null])
} finally {
  globalThis.fetch = originalFetch
}

console.log('storeReorder cart.test: ok')

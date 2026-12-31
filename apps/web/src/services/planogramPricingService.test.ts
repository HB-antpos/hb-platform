import assert from 'node:assert/strict'
import { resolvePlanogramError } from '../pages/PosAdmin/Planogram/planogramLogic'
import { getProductPricing, normalizeProductPricing } from './planogramPricingService'
import { PLANOGRAM_API_BASE } from './planogramService'

// 定价现状接口封装：路径、请求体、信封解包、字段兜底、失败时带 errorCode 抛错。

interface Captured { url: URL; init?: RequestInit }
const originalFetch = globalThis.fetch
const requests: Captured[] = []
let nextStatus = 200
let nextBody: unknown = {}

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), 'http://localhost')
  // 失败请求会异步上报中心日志，这些请求不计入断言。
  if (!url.pathname.startsWith(PLANOGRAM_API_BASE)) {
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
  }
  requests.push({ url, init })
  return new Response(JSON.stringify(nextBody), { status: nextStatus, headers: { 'content-type': 'application/json' } })
}) as typeof fetch

function last(): Captured {
  const request = requests[requests.length - 1]
  assert.ok(request, '应发出请求')
  return request
}

function ok(data: unknown) {
  nextStatus = 200
  nextBody = { success: true, data }
}

function bodyOf(request: Captured): Record<string, unknown> {
  return JSON.parse(String(request.init?.body)) as Record<string, unknown>
}

try {
  // 定价现状：只读的 POST，请求体只有商品编码；线上不输出空值字段，缺了的价格 / 折扣 / 等级都是 null
  ok({
    activeStoreCount: 30,
    items: [
      {
        productCode: 'P1',
        productRetailPrice: 10,
        hasWarehouseProduct: true,
        warehouseRetailPrice: '12.5',
        targetRetailPrice: 12.5,
        suggestedDiscountRate: 0,
        grade: 'b',
        gradeId: 'grade-1',
        stores: {
          storeCount: 29,
          autoPricingStoreCount: 2,
          specialStoreCount: 1,
          discountedStoreCount: 3,
          minRetailPrice: 9.99,
          maxRetailPrice: 12.5,
          priceGroups: [{ retailPrice: 12.5, storeCount: 20 }, { retailPrice: 9.99, storeCount: 8 }, { storeCount: 1 }],
          otherPriceStoreCount: 0,
          discountGroups: [{ discountRate: 0, storeCount: 26 }, { discountRate: 0.2, storeCount: 3 }],
          otherDiscountStoreCount: 0,
        },
        pendingPriceUpdateStores: 4,
        pendingLabelOnlyStores: 1,
      },
      // 没有仓库商品记录、没设建议折扣、没分级、没有任何分店价：这些字段线上整个不出现
      { productCode: 'P2', productRetailPrice: 8, targetRetailPrice: 8, stores: {} },
    ],
  })
  const pricingAbort = new AbortController()
  const pricing = await getProductPricing(['P1', 'P2'], pricingAbort.signal)
  assert.equal(last().url.pathname, '/api/react/v1/planogram/product-pricing')
  assert.equal(last().url.search, '', '参数都在请求体里')
  assert.equal(last().init?.method, 'POST')
  assert.equal(last().init?.signal, pricingAbort.signal, '弹窗关掉时能取消请求')
  assert.deepEqual(bodyOf(last()), { productCodes: ['P1', 'P2'] })
  assert.equal(pricing.activeStoreCount, 30)
  assert.deepEqual(pricing.items[0], {
    productCode: 'P1',
    productRetailPrice: 10,
    hasWarehouseProduct: true,
    warehouseRetailPrice: 12.5,
    targetRetailPrice: 12.5,
    suggestedDiscountRate: 0,
    grade: 'B',
    gradeId: 'grade-1',
    stores: {
      storeCount: 29,
      autoPricingStoreCount: 2,
      specialStoreCount: 1,
      discountedStoreCount: 3,
      minRetailPrice: 9.99,
      maxRetailPrice: 12.5,
      priceGroups: [{ retailPrice: 12.5, storeCount: 20 }, { retailPrice: 9.99, storeCount: 8 }, { retailPrice: null, storeCount: 1 }],
      otherPriceStoreCount: 0,
      discountGroups: [{ discountRate: 0, storeCount: 26 }, { discountRate: 0.2, storeCount: 3 }],
      otherDiscountStoreCount: 0,
    },
    pendingPriceUpdateStores: 4,
    pendingLabelOnlyStores: 1,
  }, '建议折扣 0（明确无折扣）照实带回，不当成没设；没填零售价的那组价格是 null')
  assert.deepEqual(pricing.items[1], {
    productCode: 'P2',
    productRetailPrice: 8,
    hasWarehouseProduct: false,
    warehouseRetailPrice: null,
    targetRetailPrice: 8,
    suggestedDiscountRate: null,
    grade: null,
    gradeId: null,
    stores: {
      storeCount: 0,
      autoPricingStoreCount: 0,
      specialStoreCount: 0,
      discountedStoreCount: 0,
      minRetailPrice: null,
      maxRetailPrice: null,
      priceGroups: [],
      otherPriceStoreCount: 0,
      discountGroups: [],
      otherDiscountStoreCount: 0,
    },
    pendingPriceUpdateStores: 0,
    pendingLabelOnlyStores: 0,
  }, '缺字段：没有仓库商品记录、建议折扣没设（不是 0）、未分级')
  // 兜底：缺编码的条目丢掉；等级不认识时连 Id 一起丢掉（不拿着 Id 去删一条看不懂的记录）；整体缺失不抛错
  assert.deepEqual(
    normalizeProductPricing({ items: [{ productRetailPrice: 5 }, null, { productCode: 'P3', grade: 'Z', gradeId: 'grade-z' }] } as never).items
      .map((item) => [item.productCode, item.grade, item.gradeId]),
    [['P3', null, null]],
  )
  assert.deepEqual(normalizeProductPricing(null), { activeStoreCount: 0, items: [] })
  assert.deepEqual(normalizeProductPricing({ activeStoreCount: '30', items: 'x' } as never), { activeStoreCount: 30, items: [] })
  // 商品太多：后端返回校验错误，带着错误码抛出来
  nextStatus = 400
  nextBody = { success: false, errorCode: 'PLANOGRAM_VALIDATION', message: '一次最多查 200 个商品', details: [{ field: 'productCodes', message: '一次最多查 200 个商品' }] }
  await assert.rejects(getProductPricing(['P1']), (error: unknown) => {
    const resolved = resolvePlanogramError(error)
    return resolved.kind === 'error' && resolved.code === 'PLANOGRAM_VALIDATION' && resolved.fieldErrors[0]?.field === 'productCodes'
  })

  console.log('planogramPricingService.test: ok')
} finally {
  globalThis.fetch = originalFetch
}

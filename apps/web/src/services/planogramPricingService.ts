import type { ApiResponse } from '../types/api'
import type {
  PlanogramProductPricingDto,
  PlanogramProductPricingItemDto,
  PlanogramStorePriceSummaryDto,
} from '../types/planogramPricing'
import request, { unwrapApiData } from '../utils/request'
import { normalizeGradeLetter, PLANOGRAM_API_BASE } from './planogramService'

/**
 * 定价现状：陈列图设计器里就地改价 / 打折 / 改等级之前看的。只有这一个只读接口，单独放一个文件
 * （陈列方案自己的接口在 planogramService.ts，两边各改各的）；接口前缀和等级的兜底用那边导出的同一份。
 * 做法和 planogramService 一样：只做信封解包与字段兜底，不改写任何业务数值。
 */

type Envelope<T> = ApiResponse<T> | T

function num(value: unknown, fallback = 0): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return fallback
}

function nullableNum(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const parsed = num(value, Number.NaN)
  return Number.isNaN(parsed) ? null : parsed
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function nullableText(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null
}

function normalizeStorePriceSummary(raw: unknown): PlanogramStorePriceSummaryDto {
  const r = (raw ?? {}) as Record<string, unknown>
  return {
    storeCount: num(r.storeCount),
    autoPricingStoreCount: num(r.autoPricingStoreCount),
    specialStoreCount: num(r.specialStoreCount),
    discountedStoreCount: num(r.discountedStoreCount),
    minRetailPrice: nullableNum(r.minRetailPrice),
    maxRetailPrice: nullableNum(r.maxRetailPrice),
    priceGroups: (Array.isArray(r.priceGroups) ? r.priceGroups : []).map((entry) => {
      const group = (entry ?? {}) as Record<string, unknown>
      return { retailPrice: nullableNum(group.retailPrice), storeCount: num(group.storeCount) }
    }),
    otherPriceStoreCount: num(r.otherPriceStoreCount),
    discountGroups: (Array.isArray(r.discountGroups) ? r.discountGroups : []).map((entry) => {
      const group = (entry ?? {}) as Record<string, unknown>
      return { discountRate: num(group.discountRate), storeCount: num(group.storeCount) }
    }),
    otherDiscountStoreCount: num(r.otherDiscountStoreCount),
  }
}

/** 线上的接口不输出空值字段，所以「没有」一律按缺字段处理：价格、折扣、等级缺了就是 null，不当成 0。 */
export function normalizeProductPricing(raw: Partial<PlanogramProductPricingDto> | null | undefined): PlanogramProductPricingDto {
  const r = (raw ?? {}) as Record<string, unknown>
  return {
    activeStoreCount: num(r.activeStoreCount),
    items: (Array.isArray(r.items) ? r.items : []).flatMap((entry): PlanogramProductPricingItemDto[] => {
      const item = (entry ?? {}) as Record<string, unknown>
      const productCode = text(item.productCode)
      if (!productCode) return []
      const grade = normalizeGradeLetter(item.grade)
      return [{
        productCode,
        productRetailPrice: nullableNum(item.productRetailPrice),
        // 缺了按「没有仓库商品记录」算：宁可不让改，也不对着一个改不了的商品发改价请求
        hasWarehouseProduct: item.hasWarehouseProduct === true,
        warehouseRetailPrice: nullableNum(item.warehouseRetailPrice),
        targetRetailPrice: nullableNum(item.targetRetailPrice),
        suggestedDiscountRate: nullableNum(item.suggestedDiscountRate),
        grade,
        // 等级不认识时连 Id 一起丢掉：免得拿着 Id 把一条看不懂的记录删了
        gradeId: grade ? nullableText(item.gradeId) : null,
        stores: normalizeStorePriceSummary(item.stores),
        pendingPriceUpdateStores: num(item.pendingPriceUpdateStores),
        pendingLabelOnlyStores: num(item.pendingLabelOnlyStores),
      }]
    }),
  }
}

/**
 * 陈列图设计器用（权限 Planogram.View，只读）：一批商品的定价现状——主档零售价（价签上的数字）、仓库零售价、
 * 建议折扣、等级，以及各启用分店的现价分布和未完成的价格任务数。最多 200 个商品。
 * 修改不走这里：改价、建议折扣、改等级分别调用仓库商品、价格任务、商品等级各自的原接口。
 */
export async function getProductPricing(productCodes: string[], signal?: AbortSignal): Promise<PlanogramProductPricingDto> {
  const payload = await request<Envelope<PlanogramProductPricingDto>>(`${PLANOGRAM_API_BASE}/product-pricing`, {
    method: 'POST',
    data: { productCodes },
    signal,
  })
  return normalizeProductPricing(unwrapApiData(payload))
}

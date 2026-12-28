/**
 * 「改价 / 打折」弹窗的纯逻辑：输入框初值、这次到底改了什么、该发哪些请求、怎么发、保存前要提醒什么。
 *
 * 写数据只有两条路，都是原入口（仓库商品）在用的接口，所以审计、分店价格任务、通知汇总和原入口一样：
 * - 改零售价：仓库商品的行内改价，带「同步分店零售价」「生成价格任务」两个开关；
 * - 打折：价格任务的建议折扣（没有起止日期，分店在员工 App 里确认后才生效）。
 * 和原入口只有两处不同（用户 2026-12-28 定）：两个开关的默认值、审计来源，见下面两个常量。
 */
import type { PlanogramProductPricingItemDto } from '../../../../types/planogramPricing'
import { createPriceNotificationCapture, suggestedDiscountPercentToRate, suggestedDiscountRateToPercent, type PriceNotificationSummary } from '../../../../utils/priceNotification'
import type { RetailPriceSyncChoice } from '../../../Warehouse/Products/retailPriceSyncOptions'
import { formatMoney } from '../planogramLogic'
import type { ProductActionAccess } from './productActions'

// ---------------------------------------------------------------------------
// 和原入口不同的两处
// ---------------------------------------------------------------------------

/**
 * 陈列图里改价时两个开关的默认值：不同步分店零售价、生成价格任务。
 * 各分店的现价常常本来就不一样，默认直接同步会把它们拉成同一个价，连把它标成特殊商品（分店自己定价）的店也改掉；
 * 所以这里默认只给价格不同的店发「改价格」任务，由分店在员工 App 里确认。要直接下发，自己勾上「同步分店零售价」。
 * 仓库商品页的默认值（两个都勾）不变，那边用的是 DEFAULT_RETAIL_PRICE_SYNC_CHOICE。
 */
export const PLANOGRAM_PRICE_SYNC_DEFAULT: Readonly<RetailPriceSyncChoice> = Object.freeze({
  syncStoreRetailPrices: false,
  generateTasks: true,
})

/**
 * 审计来源：从陈列图里改的零售价、设的建议折扣都记成 Planogram，
 * 商品修改记录和分店价格任务里显示成「商品陈列图」，和在仓库商品页改的分得开。
 * 后端改价接口只认名单里的来源代码（WarehouseProductPatchDto.ResolveSource），这个值要和那边一字不差。
 */
export const PLANOGRAM_CHANGE_SOURCE = 'Planogram' as const

// ---------------------------------------------------------------------------
// 现状 → 输入框初值
// ---------------------------------------------------------------------------

/** 金额按两位小数比较（接口给的是数字，避免 12.3 和 12.30000001 被当成两个价）。 */
export function sameMoney(a: number | null | undefined, b: number | null | undefined): boolean {
  const left = a === null || a === undefined || !Number.isFinite(a) ? null : Math.round(a * 100)
  const right = b === null || b === undefined || !Number.isFinite(b) ? null : Math.round(b * 100)
  return left === right
}

export interface PricingBaseline {
  /** 价签上印的价：主档零售价。 */
  tagPrice: number | null
  /** 分店价格任务现在按哪个价比较：仓库零售价优先，其次主档零售价。 */
  targetPrice: number | null
  /** 上面两个是不是同一个价。不是的话，价签上的数字就不是分店任务的目标价。 */
  pricesAgree: boolean
  /** 「新零售价」的初值：两个价一致时是当前价；不一致时留空，必须自己填一个（保存后两处都改成它）。 */
  initialRetailPrice: number | null
  /** 「建议折扣 %」的初值；null = 未设置。 */
  initialDiscountPercent: number | null
}

export function pricingBaseline(item: PlanogramProductPricingItemDto): PricingBaseline {
  const tagPrice = item.productRetailPrice
  const targetPrice = item.targetRetailPrice
  const pricesAgree = sameMoney(tagPrice, targetPrice)
  return {
    tagPrice,
    targetPrice,
    pricesAgree,
    initialRetailPrice: pricesAgree ? targetPrice : null,
    initialDiscountPercent: suggestedDiscountRateToPercent(item.suggestedDiscountRate),
  }
}

/**
 * 这次保存会不会改零售价：填了，并且和价签价、任务目标价里任意一个不同。
 * 两个价本来就不一致时，填什么都算改（保存后两处统一成填的这个价）。
 */
export function isRetailPriceEdited(baseline: PricingBaseline, value: number | null | undefined): value is number {
  if (value === null || value === undefined || !Number.isFinite(value) || value < 0) return false
  return !sameMoney(value, baseline.tagPrice) || !sameMoney(value, baseline.targetPrice)
}

/**
 * 保存后通知里「零售价 A → B」的 A：平时是价签上的价（主档零售价）。
 * 两个价不一致、新价又恰好等于价签价时，真正变的是仓库零售价，用它当 A，免得写成「$10 → $10」。
 */
export function retailPriceBefore(item: PlanogramProductPricingItemDto, savedRetailPrice: number): number | null {
  return sameMoney(item.productRetailPrice, savedRetailPrice) ? item.targetRetailPrice : item.productRetailPrice
}

/** 这次保存会不会改建议折扣：和打开时不一样（留空 = 未设置，和 0 不是一回事）。 */
export function isDiscountEdited(baseline: PricingBaseline, percent: number | null | undefined): boolean {
  const next = percent === undefined || (percent !== null && !Number.isFinite(percent)) ? null : percent
  return next !== baseline.initialDiscountPercent
}

// ---------------------------------------------------------------------------
// 该发哪些请求
// ---------------------------------------------------------------------------

export interface PricingDraft {
  /** 「新零售价」里的数；null = 没填。 */
  retailPrice: number | null
  /** 「建议折扣 %」里的数；null = 留空（未设置）。 */
  discountPercent: number | null
  sync: RetailPriceSyncChoice
}

export interface PricingPlan {
  /** 改价请求；null = 这次不改价。两个开关一律显式发送，不依赖后端默认值。 */
  price: { oemPrice: number; syncStoreRetailPrices: boolean; generateTasks: boolean } | null
  /** 建议折扣请求；null = 这次不改。suggestedDiscountRate 为 null = 清除（改回未设置）。 */
  discount: { suggestedDiscountRate: number | null } | null
}

/**
 * 按现状、角色和输入算出要发的请求。
 * 没有仓库商品记录的商品两样都不能改（原入口「仓库商品」里也没有它）；没有相应角色的那一样不发。
 */
export function buildPricingPlan(item: PlanogramProductPricingItemDto, access: ProductActionAccess, draft: PricingDraft): PricingPlan {
  if (!item.hasWarehouseProduct) return { price: null, discount: null }
  const baseline = pricingBaseline(item)
  const price = access.canChangePrice && isRetailPriceEdited(baseline, draft.retailPrice)
    ? { oemPrice: draft.retailPrice, syncStoreRetailPrices: draft.sync.syncStoreRetailPrices, generateTasks: draft.sync.generateTasks }
    : null
  const discount = access.canChangeDiscount && isDiscountEdited(baseline, draft.discountPercent)
    ? { suggestedDiscountRate: suggestedDiscountPercentToRate(draft.discountPercent) }
    : null
  return { price, discount }
}

export function isPlanEmpty(plan: PricingPlan): boolean {
  return plan.price === null && plan.discount === null
}

// ---------------------------------------------------------------------------
// 怎么发
// ---------------------------------------------------------------------------

type ResponseHandler = (response: Response) => void

/** 两个原接口，由调用方传进来（测试里换成替身）。两个请求都带上审计来源。 */
export interface PricingServices {
  /** 仓库商品的行内改价。 */
  patchWarehouseProduct: (
    productCode: string,
    payload: { oemPrice: number; syncStoreRetailPrices: boolean; generateTasks: boolean; source: typeof PLANOGRAM_CHANGE_SOURCE },
    options: { onResponse: ResponseHandler },
  ) => Promise<unknown>
  /** 价格任务的建议折扣。 */
  setSuggestedDiscounts: (
    payload: { productCodes: string[]; suggestedDiscountRate: number | null; source: typeof PLANOGRAM_CHANGE_SOURCE },
    options: { onResponse: ResponseHandler },
  ) => Promise<unknown>
}

export interface PricingOutcome {
  /** 零售价改成了多少；这次没改价为 null。 */
  savedRetailPrice: number | null
  discountSaved: boolean
  /** 零售价已经改好、建议折扣没存上时的错误：不回滚改价，只提示（和原入口一样）。 */
  discountError: unknown
  /** 分店通知汇总：一次保存连发两个请求时以最后一个带汇总的响应为准，不相加。 */
  summary: PriceNotificationSummary | null
}

/**
 * 按计划保存：先改价，再改建议折扣（和原入口的编辑弹窗同一个顺序）。
 * - 改价失败：直接抛出，建议折扣不再发；
 * - 建议折扣失败：这次也改了价 → 价已经生效，把错误带回去只做提示；这次只改折扣 → 抛出。
 * 两个请求的审计来源都是 PLANOGRAM_CHANGE_SOURCE（修改记录和价格任务里显示成「商品陈列图」）。
 */
export async function runPricingPlan(services: PricingServices, productCode: string, plan: PricingPlan): Promise<PricingOutcome> {
  const capture = createPriceNotificationCapture()
  let savedRetailPrice: number | null = null
  if (plan.price) {
    await services.patchWarehouseProduct(productCode, { ...plan.price, source: PLANOGRAM_CHANGE_SOURCE }, { onResponse: capture.onResponse })
    savedRetailPrice = plan.price.oemPrice
  }
  let discountSaved = false
  let discountError: unknown = null
  if (plan.discount) {
    try {
      await services.setSuggestedDiscounts(
        { productCodes: [productCode], suggestedDiscountRate: plan.discount.suggestedDiscountRate, source: PLANOGRAM_CHANGE_SOURCE },
        { onResponse: capture.onResponse },
      )
      discountSaved = true
    } catch (error) {
      if (savedRetailPrice === null) throw error
      discountError = error
    }
  }
  return { savedRetailPrice, discountSaved, discountError, summary: capture.getSummary() }
}

// ---------------------------------------------------------------------------
// 保存前要提醒什么
// ---------------------------------------------------------------------------

/**
 * 改价时按两个开关的勾选情况，要写给操作人看的提醒。每一种都对应后端的一个实际行为：
 * - syncAll：勾了同步，全部启用分店的零售价直接改成新价；
 * - syncAutoPricing：其中自动定价的店也一样被改；
 * - syncSpecial：其中特殊商品（分店自己定价）的店也一样被改，而且不给它们发任务；
 * - syncMissing：还没有这个商品价格的店，按新价补上；
 * - noLabelTask：勾了同步但不生成任务，价格立即生效，货架上的价签没人去换；
 * - taskOnly：不同步只生成任务，分店价不动，价格不同的店收到「改价格」任务；
 * - taskSkipsAutoPricing / taskSkipsSpecial：这些店不比较零售价 / 不发任务；
 * - headOfficeOnly：两个都不勾，只改总部的价，分店价不动也不通知。
 */
export type PricingNoteKind =
  | 'syncAll' | 'syncAutoPricing' | 'syncSpecial' | 'syncMissing' | 'noLabelTask'
  | 'taskOnly' | 'taskSkipsAutoPricing' | 'taskSkipsSpecial'
  | 'headOfficeOnly'

export interface PricingNote {
  kind: PricingNoteKind
  /** 涉及几家店；没有数量的提醒为 0。 */
  count: number
  /** 要醒目提示的（会改掉分店自己定的价，或者改完价签和分店价对不上）。 */
  warn: boolean
}

/** 启用分店里还没有这个商品价格的店数。 */
export function missingStoreCount(item: PlanogramProductPricingItemDto, activeStoreCount: number): number {
  return Math.max(0, activeStoreCount - item.stores.storeCount)
}

export function pricingNotes(item: PlanogramProductPricingItemDto, activeStoreCount: number, sync: RetailPriceSyncChoice): PricingNote[] {
  const { autoPricingStoreCount, specialStoreCount } = item.stores
  const notes: PricingNote[] = []
  const add = (kind: PricingNoteKind, count: number, warn = false) => notes.push({ kind, count, warn })
  if (sync.syncStoreRetailPrices) {
    add('syncAll', activeStoreCount)
    if (autoPricingStoreCount > 0) add('syncAutoPricing', autoPricingStoreCount)
    if (specialStoreCount > 0) add('syncSpecial', specialStoreCount, true)
    const missing = missingStoreCount(item, activeStoreCount)
    if (missing > 0) add('syncMissing', missing)
    if (!sync.generateTasks) add('noLabelTask', 0, true)
    return notes
  }
  if (sync.generateTasks) {
    add('taskOnly', 0)
    if (autoPricingStoreCount > 0) add('taskSkipsAutoPricing', autoPricingStoreCount)
    if (specialStoreCount > 0) add('taskSkipsSpecial', specialStoreCount)
    return notes
  }
  add('headOfficeOnly', 0, true)
  return notes
}

/**
 * 保存前预告用哪句话。几种情况的数字来自同一个预告接口（价格或折扣和目标不同、会被通知的分店数），说法不同：
 * - discountOnly：这次只改建议折扣，用原入口那句；
 * - taskOnly：改价、只生成任务（这里的默认做法）：分店价不动，数字就是会收到「改价格」任务的店数；
 * - syncAndLabel：改价、两个开关都勾（仓库商品页的默认做法）：用原入口那句「自动下发 + 待换标签」；
 * - none：改价但不生成任务，没有任务可预告，不显示。
 */
export type PricingPreviewKind = 'discountOnly' | 'taskOnly' | 'syncAndLabel' | 'none'

export function pricingPreviewKind(retailPriceChanged: boolean, sync: RetailPriceSyncChoice): PricingPreviewKind {
  if (!retailPriceChanged) return 'discountOnly'
  if (!sync.generateTasks) return 'none'
  return sync.syncStoreRetailPrices ? 'syncAndLabel' : 'taskOnly'
}

// ---------------------------------------------------------------------------
// 显示
// ---------------------------------------------------------------------------

/** 金额：$12.99（和陈列图别处同一个写法）；没有为「--」。 */
export function formatPrice(value: number | null | undefined): string {
  return value === null || value === undefined || !Number.isFinite(value) ? '--' : formatMoney(value)
}

/** 折扣比例 → 百分数文字：0.2 → 20%，0.125 → 12.5%。 */
export function formatRatePercent(rate: number): string {
  return `${suggestedDiscountRateToPercent(rate) ?? 0}%`
}

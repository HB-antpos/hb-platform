// 商品管理「同步到分店」弹窗与结果的纯函数：请求拼装、分店筛选、预览统计、结果汇总（页面和测试共用）。
import type {
  SyncProductsToStoresField,
  SyncProductsToStoresMode,
  SyncProductsToStoresPreview,
  SyncProductsToStoresPreviewOutcome,
  SyncProductsToStoresPreviewProduct,
  SyncProductsToStoresRequest,
  SyncProductsToStoresResult,
} from '../../../types/posProduct'
import { suggestedDiscountRateToPercent } from '../../../utils/priceNotification'

export const SYNC_TO_STORES_I18N = 'posAdmin.products.syncToStoresDialog'

/** 弹窗字段顺序；isSpecialProduct 保留旧能力但默认不勾（会改分店自己定的特殊商品标记）。 */
export const SYNC_TO_STORES_FIELDS: readonly SyncProductsToStoresField[] = [
  'purchasePrice',
  'retailPrice',
  'discountRate',
  'isAutoPricing',
  'isSpecialProduct',
]

/** 会影响货架标签的字段：勾了这两项才可能产生换标签 / 改价任务。 */
export const LABEL_AFFECTING_FIELDS: ReadonlySet<SyncProductsToStoresField> = new Set(['retailPrice', 'discountRate'])

export const DEFAULT_SYNC_TO_STORES_FIELDS: readonly SyncProductsToStoresField[] = [
  'purchasePrice',
  'retailPrice',
  'discountRate',
  'isAutoPricing',
]

/** 预览表最多显示的行数（后端最多回 300 行，弹窗只画前 50 行）。 */
export const PREVIEW_VISIBLE_ROWS = 50

export interface SyncToStoresFormState {
  storeCodes: string[]
  fields: SyncProductsToStoresField[]
  mode: SyncProductsToStoresMode
  onlyFillEmpty: boolean
  skipSpecialProducts: boolean
  createPriceTasks: boolean
}

export interface SyncStoreOption {
  label: string
  value: string
}

export function createDefaultSyncToStoresState(overrides?: Partial<SyncToStoresFormState>): SyncToStoresFormState {
  return {
    storeCodes: [],
    fields: [...DEFAULT_SYNC_TO_STORES_FIELDS],
    mode: 'DirectUpdate',
    onlyFillEmpty: false,
    skipSpecialProducts: true,
    createPriceTasks: true,
    ...overrides,
  }
}

/** 组装提交 / 预览请求；字段按固定顺序输出，「只补空值」只在直接改价时带上。 */
export function buildSyncToStoresRequest(productCodes: string[], state: SyncToStoresFormState): SyncProductsToStoresRequest {
  const selected = new Set(state.fields)
  return {
    productCodes: [...productCodes],
    storeCodes: [...state.storeCodes],
    fields: SYNC_TO_STORES_FIELDS.filter((field) => selected.has(field)),
    mode: state.mode,
    onlyFillEmpty: state.mode === 'DirectUpdate' && state.onlyFillEmpty,
    skipSpecialProducts: state.skipSpecialProducts,
    // 通知分店改价不写零售价 / 折扣，全靠「需改价」任务落地，所以这一模式下任务开关恒为开。
    createPriceTasks: state.mode === 'NotifyStores' ? true : state.createPriceTasks,
  }
}

/** 只列当前账号能管理的分店：allowedStoreCodes 为 null 表示不限分店。 */
export function filterStoresByScope(options: SyncStoreOption[], allowedStoreCodes: string[] | null): SyncStoreOption[] {
  if (allowedStoreCodes === null) return options
  const allowed = new Set(allowedStoreCodes.map((code) => code.trim().toLowerCase()))
  return options.filter((option) => allowed.has(option.value.trim().toLowerCase()))
}

export function filterStoresByKeyword(options: SyncStoreOption[], keyword: string): SyncStoreOption[] {
  const text = keyword.trim().toLowerCase()
  if (!text) return options
  return options.filter((option) => option.label.toLowerCase().includes(text) || option.value.toLowerCase().includes(text))
}

/** 分店已有记录的选中商品数：后端字典忽略大小写，前端按原码和小写各查一次。 */
export function getStoreRecordCount(counts: Record<string, number>, storeCode: string): number {
  if (storeCode in counts) return counts[storeCode] ?? 0
  const lower = storeCode.toLowerCase()
  const matched = Object.keys(counts).find((key) => key.toLowerCase() === lower)
  return matched ? counts[matched] ?? 0 : 0
}

export function storesWithRecords(options: SyncStoreOption[], counts: Record<string, number>): string[] {
  return options.filter((option) => getStoreRecordCount(counts, option.value) > 0).map((option) => option.value)
}

export function formatSyncMoney(value: number | null | undefined): string {
  return value === null || value === undefined || !Number.isFinite(value) ? '' : `$${value.toFixed(2)}`
}

export function formatSyncDiscount(rate: number | null | undefined): string {
  const percent = suggestedDiscountRateToPercent(rate)
  return percent === null ? '' : `${percent}%`
}

/** 字段的主档值：多个商品取值一致时显示该值，不一致返回 null（页面显示「按各商品」）。 */
export function resolveMasterFieldValue(
  products: SyncProductsToStoresPreviewProduct[],
  field: SyncProductsToStoresField,
): { kind: 'value'; text: string } | { kind: 'missing' } | { kind: 'mixed' } | { kind: 'unknown' } {
  if (!products.length) return { kind: 'unknown' }
  const texts = products.map((product) => {
    switch (field) {
      case 'purchasePrice':
        return formatSyncMoney(product.purchasePrice)
      case 'retailPrice':
        return formatSyncMoney(product.retailPrice)
      case 'discountRate':
        return formatSyncDiscount(product.suggestedDiscountRate)
      case 'isAutoPricing':
        return product.isAutoPricing ? 'yes' : 'no'
      default:
        return ''
    }
  })
  if (field === 'isSpecialProduct') return { kind: 'unknown' }
  const unique = new Set(texts)
  if (unique.size > 1) return { kind: 'mixed' }
  const [text] = texts
  return text ? { kind: 'value', text } : { kind: 'missing' }
}

/** 仓库零售价与商品管理零售价不一致的商品：同步按仓库零售价（与价格任务同一口径），需要提示。 */
export function findRetailSourceMismatches(products: SyncProductsToStoresPreviewProduct[]): SyncProductsToStoresPreviewProduct[] {
  return products.filter((product) => {
    const target = product.retailPrice
    const own = product.productRetailPrice
    if (target === null || target === undefined || own === null || own === undefined) return false
    return Math.round(target * 100) !== Math.round(own * 100)
  })
}

export type PreviewStatTone = 'warning' | 'danger' | 'info' | 'muted' | 'default'

export interface PreviewStat {
  key: string
  value: number
  tone: PreviewStatTone
}

/**
 * 预览统计条：两种模式的重点不同——直接改价先看「待换标签」，通知分店先看「需改价」。
 * 0 的次要项照样显示，免得用户以为漏算；「有差异未发」「任务关闭」只在非 0 时出现。
 */
export function buildPreviewStats(preview: SyncProductsToStoresPreview, mode: SyncProductsToStoresMode): PreviewStat[] {
  const primary: PreviewStat[] =
    mode === 'NotifyStores'
      ? [
          { key: 'priceUpdate', value: preview.priceUpdateCount, tone: 'danger' },
          { key: 'labelOnly', value: preview.labelOnlyCount, tone: 'warning' },
        ]
      : [
          { key: 'labelOnly', value: preview.labelOnlyCount, tone: 'warning' },
          { key: 'priceUpdate', value: preview.priceUpdateCount, tone: 'danger' },
        ]
  const rest: PreviewStat[] = [
    { key: 'unchanged', value: preview.unchangedCount + preview.updatedCount, tone: 'default' },
    { key: 'created', value: preview.createdCount, tone: 'info' },
    { key: 'skippedSpecial', value: preview.skippedSpecialCount + preview.specialNoTaskCount, tone: 'muted' },
  ]
  const optional: PreviewStat[] = [
    { key: 'notNotified', value: preview.notNotifiedCount, tone: 'muted' },
    { key: 'taskClosed', value: preview.taskClosedCount, tone: 'muted' },
  ].filter((item) => item.value > 0) as PreviewStat[]
  return [...primary, ...rest, ...optional]
}

export interface PreviewOutcomeView {
  color: string
  key: string
}

/** 预览行结果 → 标签颜色与文案键（文案在 messages 的 outcome.* 下）。 */
export function resolvePreviewOutcomeView(outcome: SyncProductsToStoresPreviewOutcome | string): PreviewOutcomeView {
  switch (outcome) {
    case 'LabelOnly':
      return { color: 'orange', key: 'LabelOnly' }
    case 'PriceUpdate':
      return { color: 'red', key: 'PriceUpdate' }
    case 'Created':
      return { color: 'blue', key: 'Created' }
    case 'SkippedSpecial':
      return { color: 'purple', key: 'SkippedSpecial' }
    case 'SpecialNoTask':
      return { color: 'purple', key: 'SpecialNoTask' }
    case 'NotNotified':
      return { color: 'default', key: 'NotNotified' }
    case 'TaskClosed':
      return { color: 'green', key: 'TaskClosed' }
    case 'Updated':
      return { color: 'default', key: 'Updated' }
    default:
      return { color: 'default', key: 'Unchanged' }
  }
}

export interface SyncResultView {
  mode: SyncProductsToStoresMode
  updated: number
  created: number
  skippedSpecial: number
  failedStores: number
  failedStoreCodes: string[]
  /** null = 这次没有评估任务（没勾零售价 / 折扣、任务表不可用或全部分店失败）。 */
  tasks: {
    labelOnly: number
    priceUpdate: number
    refreshed: number
    converted: number
    closed: number
    unchanged: number
    notNotified: number
    storeCodes: string[]
  } | null
  taskError: string | null
}

/** 结果弹窗用的汇总：分店价格块用价格行计数（不含多码），换标签任务块单独成块。 */
export function buildSyncResultView(result: SyncProductsToStoresResult): SyncResultView {
  const priceTasks = result.priceTasks ?? null
  const storeCodes = priceTasks
    ? Array.from(new Set([...priceTasks.labelOnlyStoreCodes, ...priceTasks.priceUpdateStoreCodes]))
    : []
  return {
    mode: result.mode ?? 'DirectUpdate',
    updated: result.storeRetailPriceUpdatedCount ?? result.updatedCount ?? 0,
    created: result.storeRetailPriceCreatedCount ?? result.createdCount ?? 0,
    skippedSpecial: result.skippedSpecialCount ?? 0,
    failedStores: result.failedStoreCodes?.length ?? 0,
    failedStoreCodes: result.failedStoreCodes ?? [],
    tasks: priceTasks
      ? {
          labelOnly: priceTasks.labelOnlyCreated,
          priceUpdate: priceTasks.priceUpdateCreated,
          refreshed: priceTasks.refreshed,
          converted: priceTasks.convertedToLabelOnly,
          closed: priceTasks.closed,
          unchanged: priceTasks.unchanged,
          notNotified: priceTasks.notNotified,
          storeCodes,
        }
      : null,
    taskError: result.priceTaskError ?? null,
  }
}

/** 「只重试失败的分店」：沿用上次的商品与选项，只换成失败的分店；没有失败分店返回 null。 */
export function buildRetryFailedStoresState(
  lastRequest: SyncProductsToStoresRequest | null,
  failedStoreCodes: string[],
): { productCodes: string[]; state: SyncToStoresFormState } | null {
  if (!lastRequest || !failedStoreCodes.length) return null
  return {
    productCodes: [...lastRequest.productCodes],
    state: createDefaultSyncToStoresState({
      storeCodes: [...failedStoreCodes],
      fields: [...lastRequest.fields],
      mode: lastRequest.mode ?? 'DirectUpdate',
      onlyFillEmpty: lastRequest.onlyFillEmpty ?? false,
      skipSpecialProducts: lastRequest.skipSpecialProducts ?? true,
      createPriceTasks: lastRequest.createPriceTasks ?? true,
    }),
  }
}

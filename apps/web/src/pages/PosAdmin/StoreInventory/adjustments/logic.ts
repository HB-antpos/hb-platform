import { STOCK_PHOTO_MAX_BYTES, STOCK_PHOTO_TYPES } from '../../../../services/storeStockAdjustmentService'
import type { StockAdjustmentKind, StockAdjustmentReason, StockItem, StockSource } from '../../../../types/storeInventory'
import type {
  CreateStockAdjustment,
  StockAdjustment,
  StockAdjustmentQuery,
  StockAdjustmentSummaryRow,
} from '../../../../types/storeStockAdjustment'
import { APPROX, errorCodeOf, formatQuantity, round2 } from '../logic'
import { ADJUSTMENT_KINDS, ADJUSTMENT_REASONS, rangeOf, type AdjustmentFilters } from './filters'

/** 一笔登记最多几张照片、数量最多多少，和接口的限制一致。 */
export const MAX_PHOTOS = 3
export const MAX_QUANTITY = 100_000
export const MAX_NOTE_LENGTH = 300

// ---- 加还是减 ----

function signOf(kind: StockAdjustmentKind): 1 | -1 {
  return kind === 'other-in' ? 1 : -1
}

/** 列表里的数量：加库存的是正数，减库存的是负数。 */
export function signedQuantity({ kind, quantity }: Pick<StockAdjustment, 'kind' | 'quantity'>): number {
  return signOf(kind) * quantity
}

// ---- 列表 ----

/** 筛选换成接口参数。 */
export function toAdjustmentQuery(storeCode: string, filters: AdjustmentFilters, today: string): StockAdjustmentQuery {
  const { kinds, reason, keyword } = filters
  return { storeCode, kinds: kinds.join(',') || undefined, reason, keyword: keyword || undefined, ...rangeOf(filters, today) }
}

// ---- 统计 ----

export interface StatLine {
  count: number
  quantity: number
  /** 没权限看金额的是空的 */
  amount: number | null
  missingCostCount: number
}

function sumOf(rows: readonly StockAdjustmentSummaryRow[]): StatLine {
  const amounts = rows.flatMap(({ amount }) => (amount === undefined ? [] : [amount]))
  return {
    count: rows.reduce((sum, row) => sum + row.count, 0),
    quantity: round2(rows.reduce((sum, row) => sum + row.quantity, 0)),
    amount: amounts.length > 0 ? round2(amounts.reduce((sum, amount) => sum + amount, 0)) : null,
    missingCostCount: rows.reduce((sum, row) => sum + row.missingCostCount, 0),
  }
}

export interface KindStat extends StatLine {
  kind: StockAdjustmentKind
  /** 有登记的原因，按固定顺序 */
  reasons: (StatLine & { reason: StockAdjustmentReason })[]
}

/** 四种类型各一份，没有登记的也在；几家店的加在一起。 */
export function statsByKind(rows: readonly StockAdjustmentSummaryRow[]): KindStat[] {
  return ADJUSTMENT_KINDS.map((kind) => {
    const ofKind = rows.filter((row) => row.kind === kind)
    return {
      kind,
      ...sumOf(ofKind),
      reasons: ADJUSTMENT_REASONS[kind]
        .map((reason) => ({ reason, ...sumOf(ofKind.filter((row) => row.reason === reason)) }))
        .filter((line) => line.count > 0),
    }
  })
}

export interface StoreStat {
  storeCode: string
  storeName: string
  kinds: Record<StockAdjustmentKind, StatLine>
}

/** 一家店一行，四种类型分开：有的加库存、有的减库存，不能加在一起。 */
export function statsByStore(rows: readonly StockAdjustmentSummaryRow[]): StoreStat[] {
  const stores = new Map(rows.map((row) => [row.storeCode, row.storeName]))
  return [...stores].sort(([left], [right]) => left.localeCompare(right)).map(([storeCode, storeName]) => ({
    storeCode,
    storeName,
    kinds: Object.fromEntries(ADJUSTMENT_KINDS.map((kind) => [
      kind,
      sumOf(rows.filter((row) => row.storeCode === storeCode && row.kind === kind)),
    ])) as StoreStat['kinds'],
  }))
}

// ---- 登记 ----

/** 填数量的一格：套装一个子项一格，其余商品就一格、setCodeId 是空串。 */
export interface QuantitySlot {
  setCodeId: string
  /** 子项货号；不是套装的没有 */
  itemNumber?: string
  source: StockSource
  quantity?: number
}

export function quantitySlotsOf(product: StockItem): QuantitySlot[] {
  // 停用的子项不再计算库存，也不能登记。
  const children = product.children.filter((child) => child.isActive)
  return children.length === 0
    ? [{ setCodeId: '', source: product.source, quantity: product.quantity }]
    : children.map(({ setCodeId, itemNumber, barcode, source, quantity }) =>
      ({ setCodeId, itemNumber: itemNumber || barcode, source, quantity }))
}

/** 填的数量；记着是哪个商品的，换了商品就不算。 */
export interface DraftQuantities {
  productCode: string
  values: Readonly<Record<string, number | null>>
}

/**
 * 找到商品之后先填好 1 件。套装只填扫到的那个子项，扫的是主码就都空着让人填。
 * 同一个商品又扫了一次（多半是接着扫套装的另一个子项），填过的留着。
 */
export function startQuantities(previous: DraftQuantities | null, product: StockItem, setCodeId: string | undefined): DraftQuantities {
  const { productCode } = product
  const values = previous?.productCode === productCode ? previous.values : {}
  const slots = quantitySlotsOf(product)
  const target = slots.length === 1 ? slots[0].setCodeId : setCodeId
  return target === undefined || values[target] ? { productCode, values } : { productCode, values: { ...values, [target]: 1 } }
}

export interface DraftPhoto {
  id: number
  state: 'uploading' | 'done' | 'failed'
  photoKey?: string
  photoUrl?: string
}

export interface AdjustmentDraft {
  kind: StockAdjustmentKind
  reason?: StockAdjustmentReason
  quantities: DraftQuantities | null
  note: string
  photos: readonly DraftPhoto[]
}

/** 这个商品填了数量的那几格。 */
export function filledItems({ quantities }: AdjustmentDraft, product: StockItem | null): { setCodeId: string; quantity: number }[] {
  if (!product || quantities?.productCode !== product.productCode) return []
  return quantitySlotsOf(product).flatMap(({ setCodeId }) => {
    const quantity = quantities.values[setCodeId]
    return quantity ? [{ setCodeId, quantity }] : []
  })
}

/** 还差什么才能提交；都齐了是 null。照片没传上的不能悄悄不带，要人删掉或重新加。 */
export function missingOf(draft: AdjustmentDraft, product: StockItem | null): 'product' | 'quantity' | 'reason' | 'photos' | 'failedPhotos' | null {
  if (!product) return 'product'
  if (filledItems(draft, product).length === 0) return 'quantity'
  if (!draft.reason) return 'reason'
  if (draft.photos.some((photo) => photo.state === 'failed')) return 'failedPhotos'
  return draft.photos.some((photo) => photo.state === 'uploading') ? 'photos' : null
}

export function buildAdjustment(storeCode: string, requestId: string, draft: AdjustmentDraft, product: StockItem): CreateStockAdjustment {
  return {
    storeCode,
    requestId,
    kind: draft.kind,
    productCode: product.productCode,
    items: filledItems(draft, product),
    reason: draft.reason!,
    note: draft.note.trim() || undefined,
    photoKeys: draft.photos.flatMap(({ photoKey }) => (photoKey ? [photoKey] : [])),
  }
}

/**
 * 接口给回来的是不是这次填的：同一个编号以前已经记上过，给回的是那一次的，后来改的数量、原因、备注、照片都没记。
 * 照片给回的是看图的地址，不是编号，只能比张数。
 */
export function isSameRecord(
  { items, reason, note = '', photoKeys }: CreateStockAdjustment,
  adjustments: readonly StockAdjustment[],
): boolean {
  return items.length === adjustments.length && items.every((item) => adjustments.some((record) =>
    record.setCodeId === item.setCodeId
    && record.quantity === item.quantity
    && record.reason === reason
    && (record.note ?? '') === note
    && record.photoUrls.length === photoKeys.length))
}

/** 没收到接口的回音（网络断了、网关先超时了）：不知道记上没有。接口明确拒绝的不算，那是没记上。 */
export function isOutcomeUnknown(error: unknown): boolean {
  const status = (error as { status?: number } | null)?.status
  return !errorCodeOf(error) && (status === undefined || status >= 500)
}

type StockNow = { source: StockSource; quantity?: number }

/** 现在几件，预测的带「≈」；没有库存数据的是 null。 */
export function stockText({ source, quantity }: StockNow): string | null {
  return source === 'none' || quantity === undefined ? null : `${source === 'predicted' ? APPROX : ''}${formatQuantity(quantity)}`
}

/** 和接口一样：实数减多了是负的（卖超），预测最少是 0。 */
function quantityAfter({ source, quantity = 0 }: StockNow, kind: StockAdjustmentKind, change: number): number {
  const next = round2(quantity + signOf(kind) * change)
  return source === 'predicted' ? Math.max(0, next) : next
}

/** 登记 change 件之后这一格还有几件；没有库存数据的是 null。 */
export function stockAfter(now: StockNow, kind: StockAdjustmentKind, change: number): string | null {
  return stockText(now) === null ? null : stockText({ source: now.source, quantity: quantityAfter(now, kind, change) })
}

/** 没有库存数据的商品，登记这一类之后有没有数：入库的从这批货开始就有了，其余的只记进统计，不改库存。 */
export function startsStock(kind: StockAdjustmentKind): boolean {
  return kind === 'other-in'
}

/** 整个商品登记之后还有几件。套装的子项各算各的再加起来。 */
export function productStockAfter(
  product: StockItem,
  kind: StockAdjustmentKind,
  items: readonly { setCodeId: string; quantity: number }[],
): string | null {
  const change = quantitySlotsOf(product).reduce((sum, slot) => {
    const filled = items.find((item) => item.setCodeId === slot.setCodeId)
    return filled && (stockText(slot) !== null || startsStock(kind)) ? sum + quantityAfter(slot, kind, filled.quantity) - (slot.quantity ?? 0) : sum
  }, 0)
  return stockText({ source: product.source, quantity: product.quantity === undefined ? undefined : round2(product.quantity + change) })
}

/** 照片能不能传：格式和大小不对的，传上去接口也不收。 */
export function isPhotoAllowed({ type, size }: Blob): boolean {
  return STOCK_PHOTO_TYPES.includes(type) && size <= STOCK_PHOTO_MAX_BYTES
}

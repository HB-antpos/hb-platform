import type { StockAdjustmentKind, StockAdjustmentReason } from '../../../../types/storeInventory'

/** 「自用和损耗」页签的筛选，写在地址栏里。 */

/** 每种登记能选的原因，和接口的限制一致。 */
export const ADJUSTMENT_REASONS: Readonly<Record<StockAdjustmentKind, readonly StockAdjustmentReason[]>> = {
  'store-use': ['cleaning', 'display', 'office', 'other'],
  'write-off': ['damaged', 'expired', 'stolen', 'other'],
  'other-in': ['gift', 'no-document', 'other'],
  'other-out': ['return-to-supplier', 'other'],
}
export const ADJUSTMENT_KINDS: readonly StockAdjustmentKind[] = ['store-use', 'write-off', 'other-in', 'other-out']

export interface AdjustmentFilters {
  /** 空 = 四种都看 */
  kinds: readonly StockAdjustmentKind[]
  reason?: StockAdjustmentReason
  /** 两个都没有 = 本月 1 号到今天 */
  from?: string
  to?: string
  keyword: string
  /** 统计看全部分店；下面的列表始终是选中的这家店 */
  allStores: boolean
}

export const DEFAULT_ADJUSTMENT_FILTERS: AdjustmentFilters = { kinds: [], keyword: '', allStores: false }

/** 选了哪几种类型，就只能选它们的原因；没选就是全部原因。「其它」每种都有，只列一次。 */
export function reasonsOf(kinds: readonly StockAdjustmentKind[]): StockAdjustmentReason[] {
  const reasons = new Set((kinds.length > 0 ? kinds : ADJUSTMENT_KINDS).flatMap((kind) => ADJUSTMENT_REASONS[kind]))
  reasons.delete('other')
  return [...reasons, 'other']
}

/** 换类型；原来选的原因新类型里没有的，一起清掉，不然一条都筛不出来。 */
export function withKinds(filters: AdjustmentFilters, kinds: readonly StockAdjustmentKind[]): AdjustmentFilters {
  // 按固定顺序排，先点谁后点谁地址都一样；四种全选等于没选。
  const sorted = ADJUSTMENT_KINDS.filter((kind) => kinds.includes(kind))
  const next = sorted.length === ADJUSTMENT_KINDS.length ? [] : sorted
  return { ...filters, kinds: next, reason: filters.reason && reasonsOf(next).includes(filters.reason) ? filters.reason : undefined }
}

export interface DateRange {
  from: string
  to: string
}

function thisMonth(today: string): DateRange {
  return { from: `${today.slice(0, 7)}-01`, to: today }
}

export function rangeOf({ from, to }: AdjustmentFilters, today: string): DateRange {
  return from && to ? { from, to } : thisMonth(today)
}

/** 选的正好是本月 1 号到今天，就当没选：明天再打开还是「本月到今天」，不会停在今天这个日期上。 */
export function withRange(filters: AdjustmentFilters, { from, to }: DateRange, today: string): AdjustmentFilters {
  const initial = thisMonth(today)
  return from === initial.from && to === initial.to
    ? { ...filters, from: undefined, to: undefined }
    : { ...filters, from, to }
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

export function parseAdjustmentFilters(params: URLSearchParams): AdjustmentFilters {
  const wanted = (params.get('kinds') ?? '').split(',')
  const [from, to] = [params.get('from') ?? '', params.get('to') ?? '']
  const hasRange = ISO_DATE.test(from) && ISO_DATE.test(to) && from <= to
  const filters: AdjustmentFilters = {
    kinds: [],
    reason: reasonsOf([]).find((item) => item === params.get('reason')),
    from: hasRange ? from : undefined,
    to: hasRange ? to : undefined,
    keyword: params.get('q')?.trim() ?? '',
    allStores: params.get('all') === '1',
  }
  return withKinds(filters, ADJUSTMENT_KINDS.filter((kind) => wanted.includes(kind)))
}

/** 写回地址栏的几项；默认值不写。 */
export function adjustmentParams({ kinds, reason, from, to, keyword, allStores }: AdjustmentFilters): Record<string, string | undefined> {
  return { kinds: kinds.join(','), reason, from, to, q: keyword, all: allStores ? '1' : undefined }
}

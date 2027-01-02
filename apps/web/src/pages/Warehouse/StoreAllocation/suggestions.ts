import type {
  AllocationItem,
  AllocationLine,
  AllocationSuggestion,
  AllocationSuggestions,
  AllocationSuggestionStore,
} from '../../../types/storeAllocation'
import { draftKey } from './draftStore'

/**
 * 建议配货量的纯逻辑：把接口给的一页建议摆成格子查得到的样子、哪些格子可以一键填进去、覆盖天数怎么说。
 * 不碰界面和接口。建议量只是参考：不会自己进草稿，总部点了「填入」或者自己输入才算数。
 */

export interface SuggestionIndex {
  /** 每格的建议，键和草稿一样（商品 + 分店） */
  cells: ReadonlyMap<string, AllocationSuggestion>
  /** 算得出建议量的店和它用的天数 */
  stores: ReadonlyMap<string, AllocationSuggestionStore>
  /** 商品生效的最小订货量 */
  minOrders: ReadonlyMap<string, number>
  /** 每个商品有建议量（大于 0）的格子，按分店编码排：点一下填进草稿用 */
  fills: ReadonlyMap<string, readonly AllocationLine[]>
}

export const EMPTY_SUGGESTIONS: SuggestionIndex = {
  cells: new Map(),
  stores: new Map(),
  minOrders: new Map(),
  fills: new Map(),
}

function compareCodes(left: string, right: string): number {
  if (left === right) return 0
  return left < right ? -1 : 1
}

/**
 * @param storeCodes 矩阵现在有哪几列。不在列里的店（两次请求之间刚停用）不要：填进去了页面上看不见，却会被提交。
 */
export function indexSuggestions(
  data: AllocationSuggestions | null | undefined,
  storeCodes: ReadonlySet<string>,
): SuggestionIndex {
  if (!data) return EMPTY_SUGGESTIONS
  const cells = new Map<string, AllocationSuggestion>()
  const fills = new Map<string, AllocationLine[]>()
  for (const suggestion of data.suggestions) {
    if (!storeCodes.has(suggestion.storeCode)) continue
    cells.set(draftKey(suggestion.productCode, suggestion.storeCode), suggestion)
    if (!hasSuggestedQuantity(suggestion)) continue
    const lines = fills.get(suggestion.productCode) ?? []
    lines.push({ productCode: suggestion.productCode, storeCode: suggestion.storeCode, quantity: suggestion.quantity })
    fills.set(suggestion.productCode, lines)
  }
  for (const lines of fills.values()) lines.sort((left, right) => compareCodes(left.storeCode, right.storeCode))
  return {
    cells,
    stores: new Map(data.stores.filter((store) => storeCodes.has(store.storeCode)).map((store) => [store.storeCode, store])),
    minOrders: new Map(data.products.map((product) => [product.productCode, product.minOrderQuantity])),
    fills,
  }
}

/** 有没有建议配的数量：0 只是告诉页面有货在路上，不算。 */
export function hasSuggestedQuantity(suggestion: AllocationSuggestion | undefined): suggestion is AllocationSuggestion {
  return suggestion !== undefined && Number.isInteger(suggestion.quantity) && suggestion.quantity > 0
}

/** 这一页所有有建议量的格子，按页面上的商品顺序。 */
export function pageFills(items: readonly AllocationItem[], index: SuggestionIndex): AllocationLine[] {
  return items.flatMap((item) => index.fills.get(item.productCode) ?? [])
}

export type CoverSummary =
  /** 没有算得出建议量的店：新店和没有库存数据的店由总部手填 */
  | { kind: 'none' }
  /** 各店用的是同一组天数 */
  | { kind: 'same'; orderCycleDays: number; leadTimeDays: number; safetyDays: number; coverDays: number }
  /** 有的店单独设过：只说范围，具体的看每一格 */
  | { kind: 'mixed'; minDays: number; maxDays: number }

/** 覆盖天数怎么跟总部说：各店一样就把三个数写出来，不一样只说从几天到几天。 */
export function summarizeCover(stores: Iterable<AllocationSuggestionStore>): CoverSummary {
  const list = [...stores]
  const first = list[0]
  if (!first) return { kind: 'none' }
  const same = list.every((store) =>
    store.orderCycleDays === first.orderCycleDays
    && store.leadTimeDays === first.leadTimeDays
    && store.safetyDays === first.safetyDays)
  if (same) {
    return {
      kind: 'same',
      orderCycleDays: first.orderCycleDays,
      leadTimeDays: first.leadTimeDays,
      safetyDays: first.safetyDays,
      coverDays: first.coverDays,
    }
  }
  const days = list.map((store) => store.coverDays)
  return { kind: 'mixed', minDays: Math.min(...days), maxDays: Math.max(...days) }
}

/** 各店覆盖天数的范围：「14–28」；各店合计一样、只是拆法不同时只写一个数。 */
export function coverRangeText(minDays: number, maxDays: number): string {
  return minDays === maxDays ? String(minDays) : `${minDays}–${maxDays}`
}

/**
 * 「仓库参考」那一列写哪个最小订货量：建议量到了之后用生效的那个（建议量就是按它取整的），没到之前用仓库档案里的。
 * 生效值是 1、档案里又没填的不写：等于没有要求。
 */
export function displayMinOrder(archive: number | undefined, effective: number | undefined): number | undefined {
  if (effective === undefined) return archive
  return effective === 1 && archive === undefined ? undefined : effective
}

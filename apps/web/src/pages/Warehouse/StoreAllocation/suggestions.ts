import type {
  AllocationItem,
  AllocationLine,
  AllocationSuggestion,
  AllocationSuggestions,
  AllocationSuggestionStore,
} from '../../../types/storeAllocation'
import { ALLOCATION_MAX_QUANTITY } from '../../../services/storeAllocationService'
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

/** 商品编码对不对得上：接口给回来的是去了首尾空白的写法，大小写也不分（和后端比编码的办法一样）。 */
export function codeKey(code: string): string {
  return code.trim().toUpperCase()
}

/**
 * 只留「这一页的商品 × 矩阵现在的分店列」里的建议，别的都不要：填进去了页面上看不见，却会被提交。
 * @param storeCodes 矩阵现在有哪几列（两次请求之间刚停用的店不在里面）。
 * @param productCodes 矩阵这一页有哪些商品。建议里的编码统一换成矩阵里的写法：格子、草稿、提交认的都是那个写法。
 */
export function indexSuggestions(
  data: AllocationSuggestions | null | undefined,
  storeCodes: ReadonlySet<string>,
  productCodes: readonly string[],
): SuggestionIndex {
  if (!data) return EMPTY_SUGGESTIONS
  const onPage = new Map<string, string>()
  for (const code of productCodes) {
    if (!onPage.has(codeKey(code))) onPage.set(codeKey(code), code)
  }
  const cells = new Map<string, AllocationSuggestion>()
  const fills = new Map<string, AllocationLine[]>()
  for (const suggestion of data.suggestions) {
    const productCode = onPage.get(codeKey(suggestion.productCode))
    if (productCode === undefined || !storeCodes.has(suggestion.storeCode)) continue
    cells.set(draftKey(productCode, suggestion.storeCode), suggestion)
    if (!hasSuggestedQuantity(suggestion)) continue
    const lines = fills.get(productCode) ?? []
    lines.push({ productCode, storeCode: suggestion.storeCode, quantity: suggestion.quantity })
    fills.set(productCode, lines)
  }
  for (const lines of fills.values()) lines.sort((left, right) => compareCodes(left.storeCode, right.storeCode))
  const minOrders = new Map<string, number>()
  for (const product of data.products) {
    const productCode = onPage.get(codeKey(product.productCode))
    if (productCode !== undefined) minOrders.set(productCode, product.minOrderQuantity)
  }
  return {
    cells,
    stores: new Map(data.stores.filter((store) => storeCodes.has(store.storeCode)).map((store) => [store.storeCode, store])),
    minOrders,
    fills,
  }
}

/**
 * 有没有建议配的数量：0 只是告诉页面有货在路上，不算。
 * 超过一格能填的上限的也不算（只有数据坏了才会这么大）：填进去的话整批配货单都会被拒。
 */
export function hasSuggestedQuantity(suggestion: AllocationSuggestion | undefined): suggestion is AllocationSuggestion {
  return suggestion !== undefined
    && Number.isInteger(suggestion.quantity)
    && suggestion.quantity > 0
    && suggestion.quantity <= ALLOCATION_MAX_QUANTITY
}

/** 一次取回来的建议量，连同它是用哪个查询键取的。 */
export interface LoadedSuggestions {
  key: string
  data: AllocationSuggestions
}

/** 取建议量没取到：和取到的那一份一样，带上是用哪个查询键取的。 */
export class SuggestionLoadError extends Error {
  readonly key: string

  constructor(key: string) {
    super('allocation suggestions could not be loaded')
    this.name = 'SuggestionLoadError'
    this.key = key
  }
}

/** 用这个键取一次建议量：取到的、没取到的都带着键交回去，下面 resolveSuggestions 只认键对得上的。 */
export async function loadKeyedSuggestions(key: string, load: () => Promise<AllocationSuggestions>): Promise<LoadedSuggestions> {
  try {
    return { key, data: await load() }
  } catch {
    throw new SuggestionLoadError(key)
  }
}

export type SuggestionState =
  /** 还没到：矩阵在取，或者这一页的建议量在取 */
  | { phase: 'pending' }
  /** 这一页的建议量没取到 */
  | { phase: 'failed' }
  /** 到了。这一页没有商品时没有什么可取的，data 为 null */
  | { phase: 'ready'; data: AllocationSuggestions | null }

const PENDING: SuggestionState = { phase: 'pending' }
const FAILED: SuggestionState = { phase: 'failed' }
const NOTHING_TO_LOAD: SuggestionState = { phase: 'ready', data: null }

/**
 * 这一页的建议量现在能不能用。宁可多等一会儿，也不让人照着不是这一页、不是这一次的建议量去填：
 * - 矩阵还没到（第一次打开、翻页、换筛选、刷新）：表格马上要换内容，手上的建议量是上一页的；
 * - 手上那份不是用现在这个键取的（换了商品、点了刷新或重试、刚生成过配货单）：等新的。
 * 只认键，不看请求的「加载中」标记：那个标记比键晚一拍才变，键一变这里当场就知道手上那份作废了。
 * 「没取到」也只认键：请求留下的错同样要等下一次请求开始才清，翻到下一页的头一帧它还是上一页的。
 * 当成这一页没取到的话，开着「本页只看有建议的」会把整页先摆出来，等建议量到了再抽掉一部分。
 */
export function resolveSuggestions(input: {
  /** 矩阵正在取，或者还没取到过 */
  matrixPending: boolean
  /** 现在这一页建议量的查询键；这一页没有商品时为 null */
  key: string | null
  /** 手上取回来的那一份 */
  loaded: LoadedSuggestions | null | undefined
  /** 最近一次取建议量留下的错（loadKeyedSuggestions 抛的那个，带着键）；没出过错、已经在重新取时为空 */
  error: unknown
}): SuggestionState {
  if (input.matrixPending) return PENDING
  if (input.key === null) return NOTHING_TO_LOAD
  if (input.loaded && input.loaded.key === input.key) return { phase: 'ready', data: input.loaded.data }
  return input.error instanceof SuggestionLoadError && input.error.key === input.key ? FAILED : PENDING
}

/** 这一页所有有建议量的格子，按页面上的商品顺序。 */
export function pageFills(items: readonly AllocationItem[], index: SuggestionIndex): AllocationLine[] {
  return items.flatMap((item) => index.fills.get(item.productCode) ?? [])
}

/** 这一页里有建议配货量的商品（至少一家店有，和「填入建议」认的是同一批），按页面上的顺序。 */
export function suggestedItems(items: readonly AllocationItem[], index: SuggestionIndex): AllocationItem[] {
  return items.filter((item) => index.fills.has(item.productCode))
}

/**
 * 「本页只看有建议的」：表格现在显示哪些商品。只筛这一页——建议量是按页取的，别的页的还没算。
 * 建议量比矩阵晚到，所以开着的时候：
 * - 建议量还在算（翻页、换筛选、刷新、刚生成过配货单）：照着表格里上一刻显示的不动，表格挂着加载中，
 *   等算好了一次换成筛好的。不先把整页摆出来再抽掉一部分：行在眼前跳，正要点的那一行会跑掉；
 * - 没取到：筛不了，整页都显示（界面上另外说明），不能让人以为这一页没有要配的。
 * 返回的一定是传进来的三个数组之一，不新建：表格的行、上下键的行号都跟着它算，换了数组就要重画。
 */
export function resolveShownItems(input: {
  /** 开关开着没有 */
  suggestedOnly: boolean
  /** 矩阵这一页的全部商品 */
  items: readonly AllocationItem[]
  /** 其中有建议配货量的（suggestedItems 算出来的那一份） */
  suggested: readonly AllocationItem[]
  phase: SuggestionState['phase']
  /** 表格里上一刻显示的；还没显示过时为 null */
  previous: readonly AllocationItem[] | null
}): readonly AllocationItem[] {
  if (!input.suggestedOnly || input.phase === 'failed') return input.items
  if (input.phase === 'ready') return input.suggested
  return input.previous ?? input.items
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

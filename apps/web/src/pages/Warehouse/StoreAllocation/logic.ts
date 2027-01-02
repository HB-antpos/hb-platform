import { ALLOCATION_MAX_QUANTITY } from '../../../services/storeAllocationService'
import type {
  AllocationCategory,
  AllocationCell,
  AllocationChild,
  AllocationChildCell,
  AllocationItem,
  AllocationLine,
  AllocationMatrixQuery,
  AllocationStore,
} from '../../../types/storeAllocation'

/** 仓库配货页的纯逻辑：筛选条件、矩阵的行、数量输入、提交内容。不碰界面和接口。 */

export const STORE_ALLOCATION_PATH = '/warehouse/store-allocation'

// ---- 筛选 ----

/** 「近多少天到仓」可以选的天数。 */
export const ARRIVAL_DAY_OPTIONS = [7, 14, 30, 60, 90] as const
/** 不按货柜筛，列出全部仓库商品。 */
export const ARRIVAL_ALL = 'all'
/** 打开页面时看「近 30 天到仓」的货：配货主要配刚到的。 */
export const DEFAULT_ARRIVAL = 'days:30'

export interface AllocationFilters {
  categoryGuid?: string
  /** 'all' 全部仓库商品 / 'days:30' 近 30 天到仓的货柜 / 'container:<货柜内部编号>' 某一个货柜 */
  arrival: string
  keyword: string
  /** 仓库已下架（暂停供货）的也列出来：剩下的货可以配给分店 */
  includePaused: boolean
}

export const DEFAULT_ALLOCATION_FILTERS: AllocationFilters = { arrival: DEFAULT_ARRIVAL, keyword: '', includePaused: false }

export function arrivalOfDays(days: number): string {
  return `days:${days}`
}

export function arrivalOfContainer(containerCode: string): string {
  return `container:${containerCode}`
}

export function toMatrixQuery(filters: AllocationFilters, page: number, pageSize: number): AllocationMatrixQuery {
  const query: AllocationMatrixQuery = { page, pageSize }
  if (filters.categoryGuid) query.categoryGuid = filters.categoryGuid
  const separator = filters.arrival.indexOf(':')
  const kind = separator < 0 ? filters.arrival : filters.arrival.slice(0, separator)
  const value = separator < 0 ? '' : filters.arrival.slice(separator + 1)
  if (kind === 'days' && Number(value) > 0) query.arrivedWithinDays = Number(value)
  if (kind === 'container' && value) query.containerCode = value
  const keyword = filters.keyword.trim()
  if (keyword) query.keyword = keyword
  if (filters.includePaused) query.includePaused = true
  return query
}

export interface CategoryNode {
  value: string
  title: string
  children: CategoryNode[]
}

/** 类别名：中文界面优先中文名，没填就用英文名。 */
export function categoryTitle(category: AllocationCategory, chinese: boolean): string {
  return (chinese && category.chineseName?.trim()) || category.name
}

/** 平铺的类别拼成树（按名称排）。上级不在清单里的（已停用）当作顶层，不丢。 */
export function buildCategoryTree(categories: readonly AllocationCategory[], chinese: boolean): CategoryNode[] {
  const nodes = new Map<string, CategoryNode>()
  for (const category of categories) {
    nodes.set(category.categoryGuid, { value: category.categoryGuid, title: categoryTitle(category, chinese), children: [] })
  }
  const roots: CategoryNode[] = []
  for (const category of categories) {
    const node = nodes.get(category.categoryGuid)!
    const parent = category.parentGuid && category.parentGuid !== category.categoryGuid ? nodes.get(category.parentGuid) : undefined
    ;(parent ? parent.children : roots).push(node)
  }
  const sort = (list: CategoryNode[]) => {
    list.sort((left, right) => left.title.localeCompare(right.title))
    for (const node of list) sort(node.children)
  }
  sort(roots)
  return roots
}

// ---- 矩阵的行 ----

/** 展开一个套装时，各子项的取数状态。 */
export interface ChildrenState {
  status: 'loading' | 'ready' | 'error'
  children?: AllocationChild[]
  /** 失败时给人看的说明 */
  message?: string
}

export type AllocationRow =
  | { kind: 'item'; key: string; item: AllocationItem; cells: ReadonlyMap<string, AllocationCell> }
  | { kind: 'child'; key: string; item: AllocationItem; child: AllocationChild; cells: ReadonlyMap<string, AllocationChildCell> }
  /** 展开之后还没有子项可显示：正在取、没取到、一个都没有 */
  | { kind: 'note'; key: string; item: AllocationItem; status: 'loading' | 'error' | 'empty'; message?: string }

function byStore<T extends { storeCode: string }>(cells: readonly T[]): Map<string, T> {
  return new Map(cells.map((cell) => [cell.storeCode, cell]))
}

/**
 * 商品行，展开的套装后面跟着它的子项行（和分店库存页同一种做法：子项是真的行，才能和各店那一列对齐）。
 * 不用 antd 的树形数据，行的键自己给。
 */
export function buildAllocationRows(
  items: readonly AllocationItem[],
  openSets: ReadonlySet<string>,
  children: ReadonlyMap<string, ChildrenState>,
): AllocationRow[] {
  return items.flatMap((item): AllocationRow[] => {
    const row: AllocationRow = { kind: 'item', key: item.productCode, item, cells: byStore(item.cells) }
    if (!item.isSet || !openSets.has(item.productCode)) return [row]
    const state = children.get(item.productCode)
    if (!state || state.status === 'loading') return [row, { kind: 'note', key: `${item.productCode}/loading`, item, status: 'loading' }]
    if (state.status === 'error') {
      return [row, { kind: 'note', key: `${item.productCode}/error`, item, status: 'error', message: state.message }]
    }
    const list = state.children ?? []
    if (list.length === 0) return [row, { kind: 'note', key: `${item.productCode}/empty`, item, status: 'empty' }]
    return [
      row,
      ...list.map((child): AllocationRow => ({
        kind: 'child', key: `${item.productCode}/${child.setCodeId}`, item, child, cells: byStore(child.cells),
      })),
    ]
  })
}

/** 这一列的店为什么没有库存数据：没启用 / 启用了还在算。有数据的店返回 null。 */
export function storeDataGap(store: AllocationStore): 'disabled' | 'calculating' | null {
  if (!store.stockEnabled) return 'disabled'
  return store.stockDate ? null : 'calculating'
}

/** 条码尾号（后 4 位），子项行里和货号放在一起方便对实物。 */
export function barcodeTail(barcode: string | null | undefined): string | null {
  const value = barcode?.trim()
  return value ? value.slice(-4) : null
}

// ---- 数量输入 ----

/**
 * 输入框里的字 → 数量。只认正整数：空、0、不是数字的都算没填；超过上限的按上限。
 * 粘贴进来的千分位逗号、空格去掉再认。
 */
export function parseQuantityInput(text: string): number | undefined {
  const digits = text.replace(/[,\s]/g, '')
  if (!/^\d+$/.test(digits)) return undefined
  const value = Number(digits)
  if (!Number.isSafeInteger(value) || value <= 0) return undefined
  return Math.min(value, ALLOCATION_MAX_QUANTITY)
}

/** 输入时只留数字，长度不超过上限的位数。 */
export function sanitizeQuantityText(text: string): string {
  return text.replace(/\D/g, '').slice(0, String(ALLOCATION_MAX_QUANTITY).length)
}

// ---- 提交 ----

/** 这次要提交的内容的指纹：内容没变（失败重试、连点）就复用同一个提交号，变了才换号。 */
export function allocationSignature(lines: readonly AllocationLine[], remarks: string): string {
  return JSON.stringify([remarks.trim(), lines.map(({ storeCode, productCode, quantity }) => [storeCode, productCode, quantity])])
}

export interface StoreLineSummary {
  storeCode: string
  lineCount: number
  quantity: number
}

/** 每家店这次几行、一共多少，按分店编号排。确认框里给人最后看一眼。 */
export function summarizeByStore(lines: readonly AllocationLine[]): StoreLineSummary[] {
  const byCode = new Map<string, StoreLineSummary>()
  for (const { storeCode, quantity } of lines) {
    const entry = byCode.get(storeCode) ?? { storeCode, lineCount: 0, quantity: 0 }
    entry.lineCount += 1
    entry.quantity += quantity
    byCode.set(storeCode, entry)
  }
  return [...byCode.values()].sort((left, right) => (left.storeCode < right.storeCode ? -1 : left.storeCode > right.storeCode ? 1 : 0))
}

// ---- 报错 ----

/** 接口错误码 → 文案键（英文界面用；中文界面直接显示接口给的说明）。键写全名，文案契约测试才核对得到。 */
const ERROR_KEYS: Record<string, string> = {
  ALLOCATION_NOT_AVAILABLE: 'warehouseUi.storeAllocation.errors.notAvailable',
  ALLOCATION_REQUEST_REUSED: 'warehouseUi.storeAllocation.errors.requestReused',
  PRODUCT_NOT_FOUND: 'warehouseUi.storeAllocation.errors.productNotFound',
  STORE_NOT_FOUND: 'warehouseUi.storeAllocation.errors.storeNotFound',
  INVALID_REQUEST: 'warehouseUi.storeAllocation.errors.invalid',
}
const NETWORK_ERROR_KEY = 'warehouseUi.storeAllocation.errors.network'
const UNKNOWN_ERROR_KEY = 'warehouseUi.storeAllocation.errors.unknown'

export type AllocationError = { kind: 'abort' } | { kind: 'error'; code: string; key: string; message: string | null }

interface RawError {
  name?: unknown
  payload?: { errorCode?: unknown; message?: unknown }
}

/** 请求取消的不提示；其余带上错误码、接口的中文说明和英文界面用的文案键。 */
export function resolveAllocationError(error: unknown): AllocationError {
  const raw = (error ?? {}) as RawError
  if (raw.name === 'AbortError') return { kind: 'abort' }
  const code = typeof raw.payload?.errorCode === 'string' ? raw.payload.errorCode : ''
  const message = typeof raw.payload?.message === 'string' ? raw.payload.message.trim() : ''
  const fallback = error instanceof TypeError ? NETWORK_ERROR_KEY : UNKNOWN_ERROR_KEY
  return { kind: 'error', code, key: ERROR_KEYS[code] ?? fallback, message: code && message ? message : null }
}

/** 还没有一家分店启用库存：这一页没有数据可看（入口本来也不显示，直接敲地址进来的才会遇到）。 */
export function isNotAvailable(error: unknown): boolean {
  const resolved = resolveAllocationError(error)
  return resolved.kind === 'error' && resolved.code === 'ALLOCATION_NOT_AVAILABLE'
}

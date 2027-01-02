import type {
  ReceiptDetail,
  ReceiptDocumentType,
  ReceiptLine,
  ReceiptLineChild,
  ReceiptListQuery,
  ReceiptStatus,
  ReceiveLineInput,
  StockChild,
  StockFigures,
  StockItem,
  StockSort,
  StockSource,
  StockStatusFilter,
} from '../../../types/storeInventory'
import { adjustmentParams, DEFAULT_ADJUSTMENT_FILTERS, parseAdjustmentFilters, type AdjustmentFilters } from './adjustments/filters'
import { DEFAULT_FORECAST_FILTERS, forecastParams, parseForecastFilters, type ForecastFilters } from './forecastCheck/filters'
import { DEFAULT_STOCKTAKE_FILTERS, parseStocktakeFilters, stocktakeParams, type StocktakeFilters } from './stocktake/filters'

/**
 * 分店库存页的纯逻辑：地址栏参数、数字和日期怎么显示、套装展开、核对实收。不依赖 React、i18n 和 DOM。
 * 接口给的日期时间都是分店当地的，这里只按字面切，不做时区换算。
 */

export const STORE_INVENTORY_PATH = '/pos-admin/store-inventory'
export const EMPTY_CELL = '—'
/** 预测出来的库存，数字前面一律带它。 */
export const APPROX = '≈'
/** 还能卖不到几天算「低库存」，和接口的 status=low 同一条线。 */
export const LOW_COVER_DAYS = 7
/** 供应商编码 200 = 自家仓库的货，界面上写「仓库」。 */
export const WAREHOUSE_SUPPLIER_CODE = '200'

// ---- 地址栏 ----

/** forecast 只有能管理分店库存的账号看得到，页面拿到权限之后再把别人退回「库存」。 */
export const STORE_INVENTORY_TABS = ['stocks', 'stocktake', 'receipts', 'adjustments', 'forecast'] as const
export type StoreInventoryTab = (typeof STORE_INVENTORY_TABS)[number]

const STOCK_SOURCES: readonly StockSource[] = ['counted', 'accumulated', 'predicted', 'none']
export const STOCK_STATUSES: readonly StockStatusFilter[] = ['low', 'attention', 'out']
const STOCK_SORTS: readonly StockSort[] = ['cover', 'quantity', 'sales', 'received']
const DOCUMENT_TYPES: readonly ReceiptDocumentType[] = ['invoice', 'order']
export const RECEIPT_STATUSES: readonly ReceiptStatus[] = ['pending', 'partial', 'received']
/** 入库单据按单据日期看最近几天；0 = 不限。 */
export const RECEIPT_RANGES = [7, 30, 90, 0] as const
export type ReceiptRange = (typeof RECEIPT_RANGES)[number]

export interface StockFilters {
  supplierCode?: string
  source?: StockSource
  status?: StockStatusFilter
  keyword: string
  sort: StockSort
  descending: boolean
}

export interface ReceiptFilters {
  documentType?: ReceiptDocumentType
  status?: ReceiptStatus
  range: ReceiptRange
  keyword: string
}

export interface StoreInventoryQuery {
  tab: StoreInventoryTab
  storeCode?: string
  stocks: StockFilters
  stocktake: StocktakeFilters
  receipts: ReceiptFilters
  adjustments: AdjustmentFilters
  forecast: ForecastFilters
}

export const DEFAULT_STOCK_FILTERS: StockFilters = { keyword: '', sort: 'cover', descending: false }
export const DEFAULT_RECEIPT_FILTERS: ReceiptFilters = { range: 30, keyword: '' }

function oneOf<T extends string>(values: readonly T[], value: string | null): T | undefined {
  return values.find((item) => item === value)
}

/** 解析地址栏；不认识的值丢掉，回到默认。只有当前页签的筛选写在地址里。 */
export function parseStoreInventorySearch(search: string): StoreInventoryQuery {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search)
  const tab = oneOf(STORE_INVENTORY_TABS, params.get('tab')) ?? 'stocks'
  const keyword = params.get('q')?.trim() ?? ''
  const range = RECEIPT_RANGES.find((item) => String(item) === params.get('days'))
  return {
    tab,
    storeCode: params.get('store')?.trim() || undefined,
    stocks: tab === 'stocks'
      ? {
        supplierCode: params.get('supplier')?.trim() || undefined,
        source: oneOf(STOCK_SOURCES, params.get('source')),
        status: oneOf(STOCK_STATUSES, params.get('status')),
        keyword,
        sort: oneOf(STOCK_SORTS, params.get('sort')) ?? DEFAULT_STOCK_FILTERS.sort,
        descending: params.get('desc') === '1',
      }
      : DEFAULT_STOCK_FILTERS,
    receipts: tab === 'receipts'
      ? {
        documentType: oneOf(DOCUMENT_TYPES, params.get('type')),
        status: oneOf(RECEIPT_STATUSES, params.get('status')),
        range: range ?? DEFAULT_RECEIPT_FILTERS.range,
        keyword,
      }
      : DEFAULT_RECEIPT_FILTERS,
    stocktake: tab === 'stocktake' ? parseStocktakeFilters(params) : DEFAULT_STOCKTAKE_FILTERS,
    adjustments: tab === 'adjustments' ? parseAdjustmentFilters(params) : DEFAULT_ADJUSTMENT_FILTERS,
    forecast: tab === 'forecast' ? parseForecastFilters(params) : DEFAULT_FORECAST_FILTERS,
  }
}

export function serializeStoreInventoryQuery(query: StoreInventoryQuery): string {
  const params = new URLSearchParams({ tab: query.tab })
  const put = (key: string, value: string | undefined) => {
    if (value) params.set(key, value)
  }
  const putAll = (values: Record<string, string | undefined>) => Object.entries(values).forEach(([key, value]) => put(key, value))
  put('store', query.storeCode)
  if (query.tab === 'stocks') {
    const { supplierCode, source, status, keyword, sort, descending } = query.stocks
    put('supplier', supplierCode)
    put('source', source)
    put('status', status)
    put('q', keyword)
    put('sort', sort === DEFAULT_STOCK_FILTERS.sort ? undefined : sort)
    put('desc', descending ? '1' : undefined)
  } else if (query.tab === 'receipts') {
    const { documentType, status, range, keyword } = query.receipts
    put('type', documentType)
    put('status', status)
    put('days', range === DEFAULT_RECEIPT_FILTERS.range ? undefined : String(range))
    put('q', keyword)
  } else if (query.tab === 'stocktake') {
    putAll(stocktakeParams(query.stocktake))
  } else if (query.tab === 'adjustments') {
    putAll(adjustmentParams(query.adjustments))
  } else {
    putAll(forecastParams(query.forecast))
  }
  return params.toString()
}

// ---- 数字 ----

const quantityFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 })

/** 件数：千分位，最多两位小数，负数用「−」。 */
export function formatQuantity(value: number | null | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? quantityFormat.format(value).replace('-', '−') : EMPTY_CELL
}

/** 进出数量：+24、−20。 */
export function formatSigned(value: number): string {
  return value > 0 ? `+${formatQuantity(value)}` : formatQuantity(value)
}

const moneyFormat = new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' })

/** 按进货价算的金额：$71.30，负数用「−」。 */
export function formatMoney(value: number): string {
  return moneyFormat.format(value).replace('-', '−')
}

/** 占百分之几；不到 1% 的不写成 0%，没满的不写成 100%。没有分母的算不出。 */
export function percentOf(part: number, total: number): string | null {
  if (total <= 0) return null
  const percent = (part / total) * 100
  if (percent > 0 && percent < 1) return '<1%'
  return `${percent < 100 ? Math.min(99, Math.round(percent)) : 100}%`
}

export interface ForecastGap {
  /** over 多估 / under 少估 / same 一样 */
  kind: 'over' | 'under' | 'same'
  quantity: number
  /** 差占实盘百分之几；实盘是 0 的算不出 */
  percent: number | null
}

/** 预测和实盘差多少，以实盘为准。 */
export function forecastGapOf(predicted: number, counted: number): ForecastGap {
  const difference = round2(predicted - counted)
  return {
    kind: difference > 0 ? 'over' : difference < 0 ? 'under' : 'same',
    quantity: Math.abs(difference),
    percent: counted > 0 ? Math.round((Math.abs(difference) / counted) * 100) : null,
  }
}

/** 日均：一位小数；卖得很慢的（不到 0.1）留两位，免得都显示成 0。 */
export function formatAverage(value: number): string {
  if (!value) return '0'
  return String(Number(value.toFixed(value < 0.1 ? 2 : 1)))
}

export type Cover =
  | { kind: 'unknown' }
  | { kind: 'out' }
  | { kind: 'days'; days: number; isLow: boolean }

/** 还能卖几天。没有库存数据、或近 28 天没卖过的算不出；天数往下取整，6.8 天显示 6 天。 */
export function coverOf(figures: Pick<StockFigures, 'quantity' | 'daysOfCover'>): Cover {
  if (typeof figures.quantity !== 'number') return { kind: 'unknown' }
  if (figures.quantity <= 0) return { kind: 'out' }
  if (typeof figures.daysOfCover !== 'number') return { kind: 'unknown' }
  return { kind: 'days', days: Math.floor(figures.daysOfCover), isLow: figures.daysOfCover < LOW_COVER_DAYS }
}

// ---- 日期 ----

const DAY_MS = 86_400_000

function dayNumber(date: string): number {
  return Math.floor(Date.parse(`${date.slice(0, 10)}T00:00:00Z`) / DAY_MS)
}

/** 往前 / 往后几天，yyyy-MM-dd。 */
export function shiftDay(date: string, days: number): string {
  return new Date((dayNumber(date) + days) * DAY_MS).toISOString().slice(0, 10)
}

/** 12-28；离今天快一年的才带年份。 */
export function formatDay(value: string | null | undefined, today: string): string {
  if (!value) return EMPTY_CELL
  const date = value.slice(0, 10)
  return Math.abs(dayNumber(today) - dayNumber(date)) < 300 ? date.slice(5) : date
}

/** 分店当地时间的「时:分」。 */
export function timeOf(value: string): string {
  return value.slice(11, 16)
}

export function isSameDay(value: string, today: string): boolean {
  return value.slice(0, 10) === today
}

/** 12-28 14:30；今天的只写 14:30，由页面加「今天」。 */
export function formatMoment(value: string | null | undefined, today: string): string {
  if (!value) return EMPTY_CELL
  return isSameDay(value, today) ? timeOf(value) : `${formatDay(value, today)} ${timeOf(value)}`
}

// ---- 翻页 ----

/** 总数变少之后，这一页可能已经没有了（最后一张入了库）：退到现在的最后一页。 */
export function clampPage(page: number, pageSize: number, total: number): number {
  return Math.min(page, Math.max(1, Math.ceil(total / pageSize)))
}

// ---- 库存列表 ----

export interface StockRow {
  key: string
  item: StockItem
  /** 套装展开出来的子项行才有 */
  child?: StockChild
}

/** 列表一行一个商品；点开的套装，子项紧跟在它后面。 */
export function buildStockRows(items: readonly StockItem[], openSets: ReadonlySet<string>): StockRow[] {
  return items.flatMap((item) => [
    { key: item.productCode, item },
    ...(openSets.has(item.productCode)
      ? item.children.map((child) => ({ key: `${item.productCode}/${child.setCodeId}`, item, child }))
      : []),
  ])
}

/** 套装子项的条码后四位，方便对着货架看。 */
export function barcodeTail(barcode: string | null | undefined): string | null {
  const code = barcode?.trim()
  return code && code.length > 4 ? code.slice(-4) : null
}

// ---- 入库单据 ----

/** 筛选换成接口参数；「近 N 天」含今天，按单据日期算。 */
export function toReceiptListQuery(storeCode: string, filters: ReceiptFilters, today: string): ReceiptListQuery {
  const { documentType, status, range, keyword } = filters
  return { storeCode, documentType, status, keyword, from: range === 0 ? undefined : shiftDay(today, 1 - range) }
}

// ---- 核对实收 ----

/** 一格实收：普通商品一行一格，套装一个子项一格。 */
export interface ReceiveSlot {
  key: string
  setCodeId?: string
  remaining: number
}

/** 每一格填的实收；空着（还没填）是 null，填好之前不能入库。 */
export type ReceiveDraft = Readonly<Record<string, number | null>>

/** 这一行还能入的格子；已经入过的、没匹配到商品的、不用入库的都没有。 */
export function slotsOf(line: ReceiptLine): ReceiveSlot[] {
  if (line.state !== 'ready') return []
  if (line.children.length === 0) return [{ key: line.lineGuid, remaining: line.remainingQuantity }]
  return line.children
    .filter((child) => child.remainingQuantity !== 0)
    .map((child) => ({
      key: `${line.lineGuid}/${child.setCodeId}`,
      setCodeId: child.setCodeId,
      remaining: child.remainingQuantity,
    }))
}

/** 一开始按单据上的数填好，少收、多收的再改。 */
export function createReceiveDraft(detail: ReceiptDetail): ReceiveDraft {
  return Object.fromEntries(detail.lines.flatMap(slotsOf).map((slot) => [slot.key, slot.remaining]))
}

/** 填过的数，和填的时候看的是哪一份明细。 */
export interface EditedDraft {
  detail: ReceiptDetail
  draft: ReceiveDraft
}

/**
 * 现在每一格该显示什么。单据在别处变过、重新取过之后：还是那个商品、该入的数也没变的格子，留着填过的；
 * 别的从新单据上的数重新开始，不能拿着旧数去入新单据。
 */
export function draftOf(detail: ReceiptDetail, edited: EditedDraft | null): ReceiveDraft {
  if (edited?.detail === detail) return edited.draft
  const initial = createReceiveDraft(detail)
  if (!edited) return initial
  const contentsOf = (source: ReceiptDetail) => new Map(
    source.lines.flatMap((line) => slotsOf(line).map((slot): [string, string] => [slot.key, `${line.productCode}/${slot.remaining}`])),
  )
  const [before, now] = [contentsOf(edited.detail), contentsOf(detail)]
  return Object.fromEntries(
    Object.entries(initial).map(([key, value]) => [key, before.get(key) === now.get(key) ? edited.draft[key] : value]),
  )
}

/** 这一行按整套算。单据上写的就是某一个子项的码时只进那一个子项，不是一套。 */
export function isSetLine(line: ReceiptLine): boolean {
  return line.children.length > 1
}

/** 这一格和单据差多少：负数是少了几件，退货行也按件数比（少退了几件）。没填的不算。 */
export function shortfallOf(remaining: number, value: number | null): number {
  return value === null ? 0 : round2(Math.abs(value) - Math.abs(remaining))
}

export interface ReceiveSummary {
  lineCount: number
  /** 库存一共会变多少件（套装按子项件数算） */
  quantity: number
  /** 比单据少收几件、多收几件，各算各的：一样少 6 件、另一样多 6 件，不能当成和单据一样 */
  short: number
  over: number
  /** 还有几格没填 */
  blankCount: number
  unmatchedCount: number
  /** 有套装：件数是各子项加起来的，和单据上写的几套对不上，要说明一句 */
  hasSets: boolean
}

export function summarizeReceive(detail: ReceiptDetail, draft: ReceiveDraft): ReceiveSummary {
  const ready = detail.lines.filter((line) => slotsOf(line).length > 0)
  const slots = ready.flatMap(slotsOf)
  const differences = slots.map((slot) => shortfallOf(slot.remaining, draft[slot.key]))
  const sumOf = (numbers: readonly number[]) => round2(numbers.reduce((sum, value) => sum + value, 0))
  return {
    lineCount: ready.length,
    quantity: sumOf(slots.map((slot) => draft[slot.key] ?? 0)),
    short: sumOf(differences.map((value) => Math.max(0, -value))),
    over: sumOf(differences.map((value) => Math.max(0, value))),
    blankCount: slots.filter((slot) => draft[slot.key] === null).length,
    unmatchedCount: detail.lines.filter((line) => line.state === 'unmatched').length,
    hasSets: ready.some(isSetLine),
  }
}

/** 只把改过的行交给接口；没改的由后端按单据数量入。填好之后才能调用（没有空着的格子）。 */
export function buildReceiveLines(detail: ReceiptDetail, draft: ReceiveDraft): ReceiveLineInput[] {
  return detail.lines.flatMap((line): ReceiveLineInput[] => {
    const slots = slotsOf(line).map((slot) => ({ ...slot, quantity: draft[slot.key] ?? 0 }))
    if (slots.every((slot) => slot.quantity === slot.remaining)) return []
    return line.children.length === 0
      ? [{ lineGuid: line.lineGuid, quantity: slots[0].quantity }]
      : [{
        lineGuid: line.lineGuid,
        children: slots.map(({ setCodeId, quantity }) => ({ setCodeId: setCodeId as string, quantity })),
      }]
  })
}

/** 套装各子项实收一样时，就是收到了几套；不一样、或者没填时为空。 */
export function receivedSets(line: ReceiptLine, draft: ReceiveDraft): number | null {
  const values = new Set(slotsOf(line).map((slot) => draft[slot.key]))
  return values.size === 1 ? [...values][0] : null
}

/** 实收最多两位小数，和接口的限制一致。 */
export function round2(value: number): number {
  return Math.round(value * 100) / 100
}

// ---- 核对实收的行 ----

export interface ReceiveRow {
  key: string
  line: ReceiptLine
  /** 这一行填的是哪个子项；整套那一行和普通商品没有 */
  child?: ReceiptLineChild
  /** 排在整套那一行下面的子项 */
  isNested?: boolean
}

/** 一个商品一行；套装的各子项跟在后面，可以逐个改实收。只进一个子项的就是一行。 */
export function buildReceiveRows(lines: readonly ReceiptLine[]): ReceiveRow[] {
  return lines.flatMap((line): ReceiveRow[] => {
    const isNested = isSetLine(line)
    const children = line.children.map((child) => ({ key: `${line.lineGuid}/${child.setCodeId}`, line, child, isNested }))
    return children.length === 1 ? children : [{ key: line.lineGuid, line }, ...children]
  })
}

// ---- 报错 ----

/** 错误码 → 英文界面用的文案键；中文界面直接显示接口给的中文说明。 */
const ERROR_KEYS: Readonly<Record<string, string>> = {
  INVALID_REQUEST: 'errors.invalidRequest',
  INVENTORY_NOT_ALLOWED: 'errors.notAllowed',
  INVENTORY_STORE_NOT_ALLOWED: 'errors.notAllowed',
  INVENTORY_NOT_ENABLED: 'errors.notEnabled',
  INVENTORY_BUSY: 'errors.busy',
  PRODUCT_NOT_FOUND: 'errors.productNotFound',
  DOCUMENT_NOT_FOUND: 'errors.documentNotFound',
  DOCUMENT_BEFORE_ENABLED: 'errors.beforeEnabled',
  DOCUMENT_ALREADY_RECEIVED: 'errors.alreadyReceived',
  DOCUMENT_CHANGED: 'errors.documentChanged',
  DOCUMENT_NOT_RECEIVED: 'errors.notReceived',
  ORDER_NOT_COMPLETED: 'errors.orderNotCompleted',
  NOTHING_TO_RECEIVE: 'errors.nothingToReceive',
  UNDO_DISPATCH_FIRST: 'errors.undoDispatchFirst',
  INVENTORY_NOT_READY: 'errors.notReady',
  COUNT_AREA_NOT_FOUND: 'errors.areaNotFound',
  COUNT_AREA_NAME_EXISTS: 'errors.areaNameExists',
  COUNT_AREA_IN_USE: 'errors.areaInUse',
  COUNT_NOT_FOUND: 'errors.countNotFound',
  COUNT_NOT_OPEN: 'errors.countNotOpen',
  COUNT_CHANGED: 'errors.countChanged',
  COUNT_EMPTY: 'errors.countEmpty',
  COUNT_MISSING_UNDECIDED: 'errors.countMissingUndecided',
  COUNT_LINE_INVALID: 'errors.countLineInvalid',
  COUNT_UNCLAIMED_NOT_FOUND: 'errors.unclaimedNotFound',
  ADJUSTMENT_NOT_FOUND: 'errors.adjustmentNotFound',
  ADJUSTMENT_CONFLICT: 'errors.adjustmentConflict',
  PHOTO_INVALID: 'errors.photoInvalid',
  PHOTO_STORAGE_FAILED: 'errors.photoStorageFailed',
}

export type InventoryError = { kind: 'abort' } | { kind: 'error'; key: string; message: string | null }

interface RawError {
  name?: unknown
  payload?: { errorCode?: unknown; message?: unknown }
}

export function errorCodeOf(error: unknown): string {
  const code = ((error ?? {}) as RawError).payload?.errorCode
  return typeof code === 'string' ? code : ''
}

/** 在别处被动过（别人刚入了库、撤了、作废了盘点单、改了区域）：页面上这份已经不对，要重新取。 */
const CHANGED_ELSEWHERE: ReadonlySet<string> = new Set([
  'INVENTORY_NOT_ENABLED',
  'DOCUMENT_NOT_FOUND',
  'DOCUMENT_BEFORE_ENABLED',
  'DOCUMENT_ALREADY_RECEIVED',
  'DOCUMENT_CHANGED',
  'DOCUMENT_NOT_RECEIVED',
  'ORDER_NOT_COMPLETED',
  'NOTHING_TO_RECEIVE',
  'COUNT_AREA_NOT_FOUND',
  'COUNT_AREA_NAME_EXISTS',
  'COUNT_AREA_IN_USE',
  'COUNT_NOT_FOUND',
  'COUNT_NOT_OPEN',
  'COUNT_CHANGED',
  'COUNT_UNCLAIMED_NOT_FOUND',
  'ADJUSTMENT_NOT_FOUND',
])

export function isChangedElsewhere(error: unknown): boolean {
  return CHANGED_ELSEWHERE.has(errorCodeOf(error))
}

/** 请求取消的不提示；其余带上接口的中文说明和英文界面用的文案键。 */
export function resolveInventoryError(error: unknown): InventoryError {
  const raw = (error ?? {}) as RawError
  if (raw.name === 'AbortError') return { kind: 'abort' }
  const code = errorCodeOf(error)
  const message = typeof raw.payload?.message === 'string' ? raw.payload.message.trim() : ''
  const fallback = error instanceof TypeError ? 'errors.network' : 'errors.unknown'
  return { kind: 'error', key: ERROR_KEYS[code] ?? fallback, message: code && message ? message : null }
}

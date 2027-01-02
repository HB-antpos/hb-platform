import type { ApiResponse } from '../types/api'
import type {
  ReceiptDetail,
  ReceiptDocumentType,
  ReceiptListQuery,
  ReceiptOutcome,
  ReceiptPage,
  ReceiptStatusInfo,
  ReceiptSummary,
  ReceiveLineInput,
  SaveStoreInventorySetting,
  StockDetail,
  StockItem,
  StockListQuery,
  StockMovementPage,
  StockPage,
  StockQueryResult,
  StockSummary,
  StockTicket,
  StoreInventorySetting,
  StoreInventoryStores,
  UndoReason,
} from '../types/storeInventory'
import request, { unwrapApiData } from '../utils/request'

/**
 * 分店库存接口。失败时 HTTP 是 4xx，由 request 抛 RequestError，payload 里有 errorCode 和可以直接显示的中文 message。
 * 这里只解包、给数组字段兜底，不改任何数字。
 */

export const STORE_INVENTORY_API_BASE = '/api/react/v1/store-inventory'

/** 库存列表一页最多几个（导出按它分页取）。 */
export const STOCK_PAGE_LIMIT = 2000
/** 入库单据一页最多几张。 */
export const RECEIPT_PAGE_LIMIT = 200
/** 按商品批量取库存、按单据批量取入库状态，一次最多几个。 */
export const STORE_INVENTORY_BATCH_LIMIT = 500

function url(path: string) {
  return `${STORE_INVENTORY_API_BASE}/${path}`
}

function arrayOf<T>(value: T[] | null | undefined): T[] {
  return Array.isArray(value) ? value : []
}

function withChildren(item: StockItem): StockItem {
  return { ...item, children: arrayOf(item.children) }
}

async function get<T>(path: string, params: object | undefined, signal?: AbortSignal): Promise<T> {
  return unwrapApiData(await request.get<ApiResponse<T>>(url(path), { params: params as Record<string, unknown> | undefined, signal }))
}

async function post<T>(path: string, data: unknown, signal?: AbortSignal): Promise<T> {
  return unwrapApiData(await request.post<ApiResponse<T>>(url(path), data, { signal }))
}

/** 盘点、自用损耗两个服务（storeStocktakeService、storeStockAdjustmentService）也用这几个，接口前缀只写一处。 */
export { arrayOf, get as getInventory, post as postInventory, url as inventoryUrl, withChildren }

function chunk<T>(values: readonly T[], size: number): T[][] {
  const chunks: T[][] = []
  for (let index = 0; index < values.length; index += size) chunks.push(values.slice(index, index + size))
  return chunks
}

// ---- 设置 ----

/** 账号能看哪几家店、各店启用了没有。页面不要直接调它，用 useStoreInventoryStores（带缓存）。 */
export async function getStoreInventoryStores(signal?: AbortSignal): Promise<StoreInventoryStores> {
  const raw = await get<StoreInventoryStores>('settings/stores', undefined, signal)
  return { canManage: raw?.canManage === true, stores: arrayOf(raw?.stores) }
}

export async function saveStoreInventorySetting(storeCode: string, setting: SaveStoreInventorySetting): Promise<StoreInventorySetting> {
  return unwrapApiData(
    await request.put<ApiResponse<StoreInventorySetting>>(url(`settings/${encodeURIComponent(storeCode)}`), setting),
  )
}

// ---- 库存 ----

export async function getStocks(query: StockListQuery, signal?: AbortSignal): Promise<StockPage> {
  const raw = await get<StockPage>('stocks', query, signal)
  return { ...raw, items: arrayOf(raw.items).map(withChildren) }
}

export async function getStockSummary(storeCode: string, signal?: AbortSignal): Promise<StockSummary> {
  const raw = await get<StockSummary>('stocks/summary', { storeCode }, signal)
  return { ...raw, suppliers: arrayOf(raw.suppliers) }
}

export async function getStockDetail(storeCode: string, productCode: string, signal?: AbortSignal): Promise<StockDetail> {
  const raw = await get<StockDetail>('stocks/detail', { storeCode, productCode }, signal)
  return {
    ...raw,
    item: withChildren(raw.item),
    explanations: arrayOf(raw.explanations).map((explanation) => ({
      ...explanation,
      steps: arrayOf(explanation.steps).map((step) =>
        step.count ? { ...step, count: { ...step.count, otherAreas: arrayOf(step.count.otherAreas) } } : step),
    })),
  }
}

export async function getStockMovements(
  query: { storeCode: string; productCode: string; setCodeId?: string; page?: number; pageSize?: number },
  signal?: AbortSignal,
): Promise<StockMovementPage> {
  const raw = await get<StockMovementPage>('stocks/movements', query, signal)
  return { ...raw, items: arrayOf(raw.items) }
}

export async function getStockTickets(
  query: { storeCode: string; productCode: string; setCodeId?: string; date: string },
  signal?: AbortSignal,
): Promise<StockTicket[]> {
  return arrayOf(await get<StockTicket[]>('stocks/tickets', query, signal))
}

/** 按商品取库存；超过一次的上限就分批取，再合成一份。这家店没启用库存时 enabled=false。 */
export async function queryStocks(storeCode: string, productCodes: readonly string[], signal?: AbortSignal): Promise<StockQueryResult> {
  const codes = [...new Set(productCodes.filter(Boolean))]
  if (codes.length === 0) return { storeCode, enabled: false, items: [] }
  const parts = await Promise.all(
    chunk(codes, STORE_INVENTORY_BATCH_LIMIT).map((batch) =>
      post<StockQueryResult>('stocks/query', { storeCode, productCodes: batch }, signal)),
  )
  return { ...parts[0], items: parts.flatMap((part) => arrayOf(part.items).map(withChildren)) }
}

// ---- 入库单据 ----

function receiptUrl(documentType: ReceiptDocumentType, documentGuid: string) {
  return `receipts/${documentType}/${encodeURIComponent(documentGuid)}`
}

export async function getReceipts(query: ReceiptListQuery, signal?: AbortSignal): Promise<ReceiptPage> {
  const raw = await get<ReceiptPage>('receipts', query, signal)
  return { ...raw, items: arrayOf(raw.items) }
}

export async function getReceiptSummary(storeCode: string, signal?: AbortSignal): Promise<ReceiptSummary> {
  const raw = await get<ReceiptSummary>('receipts/summary', { storeCode }, signal)
  return { ...raw, undoneLast30DaysByReason: raw.undoneLast30DaysByReason ?? {} }
}

/** 现有的进货单列表、仓库订单列表按页取入库状态；没启用库存的分店的单据不在结果里。 */
export async function getReceiptStatuses(
  documentType: ReceiptDocumentType,
  documentGuids: readonly string[],
  signal?: AbortSignal,
): Promise<ReceiptStatusInfo[]> {
  const guids = [...new Set(documentGuids.filter(Boolean))]
  const parts = await Promise.all(
    chunk(guids, STORE_INVENTORY_BATCH_LIMIT).map((batch) =>
      post<ReceiptStatusInfo[]>('receipts/statuses', { documentType, documentGuids: batch }, signal)),
  )
  return parts.flatMap(arrayOf)
}

export async function getReceiptDetail(
  documentType: ReceiptDocumentType,
  documentGuid: string,
  signal?: AbortSignal,
): Promise<ReceiptDetail> {
  const raw = await get<ReceiptDetail>(receiptUrl(documentType, documentGuid), undefined, signal)
  return { ...raw, lines: arrayOf(raw.lines).map((line) => ({ ...line, children: arrayOf(line.children) })) }
}

/** 入库。version 是核对时那份明细的版本；lines 只放改过实收的行，不放的按单据数量入。 */
export function receiveReceipt(
  documentType: ReceiptDocumentType,
  documentGuid: string,
  version: string,
  lines: ReceiveLineInput[],
): Promise<ReceiptOutcome> {
  return post(`${receiptUrl(documentType, documentGuid)}/receive`, { version, lines })
}

export function undoReceipt(
  documentType: ReceiptDocumentType,
  documentGuid: string,
  reason: UndoReason,
  note?: string,
): Promise<ReceiptOutcome> {
  return post(`${receiptUrl(documentType, documentGuid)}/undo`, { reason, note: note?.trim() || undefined })
}

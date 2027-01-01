// 分店库存接口：基础路径 /react/v1/store-inventory（apiClient 的 baseURL 已含 /api）。
// apiClient 的响应拦截器已把 { success, data } 解包成 data；失败时抛错，错误码见 errors.ts。
// 这里只给数组字段兜底，不改任何数字。
import type {
  InventoryStores,
  ReceiptDetail,
  ReceiptDocumentType,
  ReceiptListQuery,
  ReceiptOutcome,
  ReceiptPage,
  ReceiptSummary,
  ReceiveLineInput,
  StockDetail,
  StockItem,
  StockListQuery,
  StockMovementPage,
  StockPage,
  StockQueryResult,
  StockSummary,
  StockTicket,
  UndoReason,
} from "./types";

const BASE_PATH = "/react/v1/store-inventory";

async function getApiClient() {
  // 延迟加载，让纯逻辑测试不必初始化 React Native 运行时。
  const { apiClient } = await import("@/shared/api/client");
  return apiClient;
}

async function get<T>(path: string, params?: object, signal?: AbortSignal): Promise<T> {
  const client = await getApiClient();
  return (await client.get<T>(`${BASE_PATH}/${path}`, { params, signal })).data;
}

async function post<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const client = await getApiClient();
  return (await client.post<T>(`${BASE_PATH}/${path}`, body, { signal })).data;
}

function arrayOf<T>(value: T[] | null | undefined): T[] {
  return Array.isArray(value) ? value : [];
}

function withChildren(item: StockItem): StockItem {
  return { ...item, children: arrayOf(item.children) };
}

/** 账号能看哪几家店、各店启用了没有。 */
export async function fetchInventoryStores(signal?: AbortSignal): Promise<InventoryStores> {
  const raw = await get<InventoryStores>("settings/stores", undefined, signal);
  return { canManage: raw?.canManage === true, stores: arrayOf(raw?.stores) };
}

// ---- 库存 ----

export async function fetchStocks(query: StockListQuery, signal?: AbortSignal): Promise<StockPage> {
  const raw = await get<StockPage>("stocks", query, signal);
  return { ...raw, items: arrayOf(raw.items).map(withChildren) };
}

export function fetchStockSummary(storeCode: string, signal?: AbortSignal): Promise<StockSummary> {
  return get("stocks/summary", { storeCode }, signal);
}

export async function fetchStockDetail(storeCode: string, productCode: string, signal?: AbortSignal): Promise<StockDetail> {
  const raw = await get<StockDetail>("stocks/detail", { storeCode, productCode }, signal);
  return {
    ...raw,
    item: withChildren(raw.item),
    explanations: arrayOf(raw.explanations).map((explanation) => ({ ...explanation, steps: arrayOf(explanation.steps) })),
  };
}

export async function fetchStockMovements(
  query: { storeCode: string; productCode: string; setCodeId?: string; page: number; pageSize: number },
  signal?: AbortSignal,
): Promise<StockMovementPage> {
  const raw = await get<StockMovementPage>("stocks/movements", query, signal);
  return { ...raw, items: arrayOf(raw.items) };
}

export async function fetchStockTickets(
  query: { storeCode: string; productCode: string; setCodeId?: string; date: string },
  signal?: AbortSignal,
): Promise<StockTicket[]> {
  return arrayOf(await get<StockTicket[]>("stocks/tickets", query, signal));
}

/** 取一个商品的库存；没启用库存、或这个商品没有库存数据时为空。 */
export async function fetchProductStock(storeCode: string, productCode: string, signal?: AbortSignal): Promise<StockQueryResult> {
  const raw = await post<StockQueryResult>("stocks/query", { storeCode, productCodes: [productCode] }, signal);
  return { ...raw, items: arrayOf(raw.items).map(withChildren) };
}

// ---- 入库单据 ----

function receiptPath(documentType: ReceiptDocumentType, documentGuid: string): string {
  return `receipts/${documentType}/${encodeURIComponent(documentGuid)}`;
}

export async function fetchReceipts(query: ReceiptListQuery, signal?: AbortSignal): Promise<ReceiptPage> {
  const raw = await get<ReceiptPage>("receipts", query, signal);
  return { ...raw, items: arrayOf(raw.items) };
}

export function fetchReceiptSummary(storeCode: string, signal?: AbortSignal): Promise<ReceiptSummary> {
  return get("receipts/summary", { storeCode }, signal);
}

export async function fetchReceipt(
  documentType: ReceiptDocumentType,
  documentGuid: string,
  signal?: AbortSignal,
): Promise<ReceiptDetail> {
  const raw = await get<ReceiptDetail>(receiptPath(documentType, documentGuid), undefined, signal);
  return { ...raw, lines: arrayOf(raw.lines).map((line) => ({ ...line, children: arrayOf(line.children) })) };
}

/** 入库。version 是核对的那份明细上的；lines 只放改过实收的行，不放的按单据数量入。 */
export function receiveReceipt(
  documentType: ReceiptDocumentType,
  documentGuid: string,
  version: string,
  lines: ReceiveLineInput[],
): Promise<ReceiptOutcome> {
  return post(`${receiptPath(documentType, documentGuid)}/receive`, { version, lines });
}

export function undoReceipt(
  documentType: ReceiptDocumentType,
  documentGuid: string,
  reason: UndoReason,
  note: string,
): Promise<ReceiptOutcome> {
  return post(`${receiptPath(documentType, documentGuid)}/undo`, { reason, note: note.trim() || undefined });
}

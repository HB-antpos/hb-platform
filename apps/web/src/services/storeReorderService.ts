import type { ApiResponse } from '../types/api'
import type {
  PlaceReorderLine,
  ReorderExclusion,
  ReorderInner,
  ReorderInnerMismatchPage,
  ReorderItemPage,
  ReorderOpportunity,
  ReorderOpportunityList,
  ReorderOverview,
  ReorderParameters,
  ReorderPlacedOrder,
  ReorderSetting,
  ReorderStores,
  ReorderThresholds,
} from '../types/storeReorder'
import request, { unwrapApiData } from '../utils/request'

/**
 * 供应商订货推荐接口。失败时 HTTP 是 4xx，由 request 抛 RequestError，payload 里有 errorCode 和可以直接显示的中文 message。
 * 这里只解包、给数组字段兜底，不改任何数字。
 */

export const STORE_REORDER_API_BASE = '/api/react/v1/store-inventory/reorder'

/** 「别店好卖」一个供应商最多列几个（后端的上限）。 */
export const OPPORTUNITY_LIMIT_MAX = 200

function url(path: string) {
  return `${STORE_REORDER_API_BASE}/${path}`
}

function arrayOf<T>(value: T[] | null | undefined): T[] {
  return Array.isArray(value) ? value : []
}

async function get<T>(path: string, params: object | undefined, signal?: AbortSignal): Promise<T> {
  return unwrapApiData(await request.get<ApiResponse<T>>(url(path), { params: params as Record<string, unknown> | undefined, signal }))
}

async function post<T>(path: string, data: unknown): Promise<T> {
  return unwrapApiData(await request.post<ApiResponse<T>>(url(path), data))
}

async function put<T>(path: string, data: unknown): Promise<T> {
  return unwrapApiData(await request.put<ApiResponse<T>>(url(path), data))
}

function withSuppliers(overview: ReorderOverview): ReorderOverview {
  return { ...overview, suppliers: arrayOf(overview?.suppliers) }
}

function withLines(order: ReorderPlacedOrder): ReorderPlacedOrder {
  return { ...order, lines: arrayOf(order?.lines) }
}

function withHistory(inner: ReorderInner): ReorderInner {
  return { ...inner, history: arrayOf(inner?.history) }
}

// ---- 分店和推荐 ----

export async function getReorderStores(signal?: AbortSignal): Promise<ReorderStores> {
  const raw = await get<ReorderStores>('stores', undefined, signal)
  return { canManage: raw?.canManage === true, canSeeCost: raw?.canSeeCost === true, stores: arrayOf(raw?.stores) }
}

export async function getReorderOverview(storeCode: string, signal?: AbortSignal): Promise<ReorderOverview> {
  return withSuppliers(await get<ReorderOverview>('overview', { storeCode }, signal))
}

/** 一家供应商的全部推荐行（不分页）；不传供应商 = 整家店，导出全部用。 */
export async function getReorderItems(storeCode: string, supplierCode: string | undefined, signal?: AbortSignal): Promise<ReorderItemPage> {
  const raw = await get<ReorderItemPage>('items', { storeCode, supplierCode, all: true }, signal)
  return { ...raw, items: arrayOf(raw?.items) }
}

/** 现在就把这家店重算一遍；返回新的总览。 */
export async function refreshReorder(storeCode: string): Promise<ReorderOverview> {
  return withSuppliers(await post<ReorderOverview>('refresh', { storeCode }))
}

// ---- 别店好卖、本店没有 ----

export async function getReorderOpportunities(
  storeCode: string,
  supplierCode: string,
  limit: number | undefined,
  signal?: AbortSignal,
): Promise<ReorderOpportunityList> {
  const raw = await get<ReorderOpportunityList>('opportunities', { storeCode, supplierCode, limit }, signal)
  return { ...raw, items: arrayOf(raw?.items), total: raw?.total ?? 0 }
}

export function addReorderOpportunity(storeCode: string, productCode: string, quantity: number): Promise<ReorderOpportunity> {
  return post<ReorderOpportunity>('opportunities/add', { storeCode, productCode, quantity })
}

export function removeReorderOpportunity(storeCode: string, productCode: string): Promise<ReorderOpportunity> {
  return post<ReorderOpportunity>('opportunities/remove', { storeCode, productCode })
}

/** 本店点「不要」：一段时间内不再推荐。 */
export function dismissReorderOpportunity(storeCode: string, productCode: string, reason: string | undefined): Promise<ReorderExclusion> {
  return post<ReorderExclusion>('opportunities/dismiss', { storeCode, productCode, reason })
}

// ---- 已下单（澳洲供应商） ----

export async function getReorderPlacedOrders(storeCode: string, supplierCode: string, signal?: AbortSignal): Promise<ReorderPlacedOrder[]> {
  return arrayOf(await get<ReorderPlacedOrder[]>('placed-orders', { storeCode, supplierCode }, signal)).map(withLines)
}

export async function placeReorder(storeCode: string, supplierCode: string, lines: readonly PlaceReorderLine[]): Promise<ReorderPlacedOrder> {
  return withLines(await post<ReorderPlacedOrder>('placed-orders', { storeCode, supplierCode, lines }))
}

export async function cancelReorderPlacedOrder(placedOrderGuid: string): Promise<ReorderPlacedOrder> {
  return withLines(await post<ReorderPlacedOrder>(`placed-orders/${encodeURIComponent(placedOrderGuid)}/cancel`, {}))
}

// ---- 订货参数和门槛 ----

export function getReorderSetting(storeCode: string, supplierCode: string, signal?: AbortSignal): Promise<ReorderSetting> {
  return get<ReorderSetting>('settings', { storeCode, supplierCode }, signal)
}

/** storeCode 为空 = 改这个供应商的默认；四项都为空 = 不再单独设，回到上一级。 */
export function saveReorderSetting(supplierCode: string, storeCode: string | null, parameters: ReorderParameters): Promise<ReorderSetting> {
  return put<ReorderSetting>('settings', { supplierCode, storeCode, ...parameters })
}

export function getReorderThresholds(signal?: AbortSignal): Promise<ReorderThresholds> {
  return get<ReorderThresholds>('opportunity-thresholds', undefined, signal)
}

export function saveReorderThresholds(thresholds: ReorderThresholds): Promise<ReorderThresholds> {
  return put<ReorderThresholds>('opportunity-thresholds', thresholds)
}

// ---- 不要 / 排除 ----

/** 不传分店 = 总部排除的；传了分店 = 这家店点过「不要」还没到期的。 */
export async function getReorderExclusions(storeCode: string | undefined, signal?: AbortSignal): Promise<ReorderExclusion[]> {
  return arrayOf(await get<ReorderExclusion[]>('exclusions', { storeCode }, signal))
}

/** 总部排除一个商品：所有分店都不再推荐。 */
export function addReorderExclusion(productCode: string, reason: string | undefined): Promise<ReorderExclusion> {
  return post<ReorderExclusion>('exclusions', { productCode, reason })
}

export function revokeReorderExclusion(exclusionGuid: string): Promise<boolean> {
  return post<boolean>(`exclusions/${encodeURIComponent(exclusionGuid)}/revoke`, {})
}

// ---- 最小订货量（总部） ----

/** 商品编码走查询参数：编码里可能有斜杠。 */
export async function getReorderInner(productCode: string, signal?: AbortSignal): Promise<ReorderInner> {
  return withHistory(await get<ReorderInner>('inner', { productCode }, signal))
}

/** quantity 为空 = 取消手工值，回到算出来的。 */
export async function saveReorderInner(productCode: string, quantity: number | null): Promise<ReorderInner> {
  return withHistory(await put<ReorderInner>('inner', { productCode, quantity }))
}

export async function getReorderInnerMismatches(
  query: { keyword?: string; page: number; pageSize: number },
  signal?: AbortSignal,
): Promise<ReorderInnerMismatchPage> {
  const raw = await get<ReorderInnerMismatchPage>('inner/mismatches', query, signal)
  return { ...raw, items: arrayOf(raw?.items).map(withHistory), total: raw?.total ?? 0 }
}

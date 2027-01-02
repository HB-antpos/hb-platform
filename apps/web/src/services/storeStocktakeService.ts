import type { ApiResponse } from '../types/api'
import type {
  ForecastCheck,
  ResolveStocktakeUnclaimed,
  StocktakeArea,
  StocktakeCountDetail,
  StocktakeCountPage,
  StocktakeCountQuery,
  StocktakeCountSummary,
  StocktakeLine,
  StocktakeOverview,
  StocktakeStatus,
  StocktakeThresholds,
  StocktakeUnclaimed,
  StocktakeUnclaimedPage,
  StocktakeUnclaimedStatus,
} from '../types/storeStocktake'
import request, { unwrapApiData } from '../utils/request'
import { arrayOf, getInventory, inventoryUrl, postInventory } from './storeInventoryService'

/** 盘点和预测校验接口。网页只看和管理，录数量在员工 App 里。报错约定同 storeInventoryService。 */

/** 盘点单、待认领的码一页最多几条（导出按它分页取）。 */
export const STOCKTAKE_PAGE_LIMIT = 200

// ---- 首页和区域 ----

export async function getStocktakeOverview(storeCode: string, signal?: AbortSignal): Promise<StocktakeOverview> {
  const raw = await getInventory<StocktakeOverview>('stocktake/overview', { storeCode }, signal)
  return { ...raw, areas: arrayOf(raw.areas) }
}

function areaPath(areaGuid: string) {
  return `stocktake/areas/${encodeURIComponent(areaGuid)}`
}

export function createStocktakeArea(storeCode: string, name: string): Promise<StocktakeArea> {
  return postInventory('stocktake/areas', { storeCode, name })
}

/** 改名、停用、重新启用；没写的不改。 */
export async function updateStocktakeArea(areaGuid: string, change: { name?: string; isActive?: boolean }): Promise<StocktakeArea> {
  return unwrapApiData(await request.put<ApiResponse<StocktakeArea>>(inventoryUrl(areaPath(areaGuid)), change))
}

/** 返回真删了没有：盘过的区域不删，改成停用，返回 false。 */
export async function removeStocktakeArea(areaGuid: string): Promise<boolean> {
  const result = unwrapApiData(await request.delete<ApiResponse<{ deleted: boolean }>>(inventoryUrl(areaPath(areaGuid))))
  return result.deleted === true
}

/** 按给的顺序排；没列出来的排在后面。 */
export async function sortStocktakeAreas(storeCode: string, areaGuids: readonly string[]): Promise<void> {
  await postInventory('stocktake/areas/sort', { storeCode, areaGuids })
}

// ---- 盘点单 ----

function countPath(countGuid: string) {
  return `stocktake/counts/${encodeURIComponent(countGuid)}`
}

export async function getStocktakeCounts(query: StocktakeCountQuery, signal?: AbortSignal): Promise<StocktakeCountPage> {
  const raw = await getInventory<StocktakeCountPage>('stocktake/counts', query, signal)
  return { ...raw, items: arrayOf(raw.items) }
}

function withOtherAreas(line: StocktakeLine): StocktakeLine {
  return line.result ? { ...line, result: { ...line.result, otherAreas: arrayOf(line.result.otherAreas) } } : line
}

export async function getStocktakeCount(countGuid: string, signal?: AbortSignal): Promise<StocktakeCountDetail> {
  const { count, lines, unclaimed } = await getInventory<StocktakeCountDetail>(countPath(countGuid), undefined, signal)
  return { count, lines: arrayOf(lines).map(withOtherAreas), unclaimed: arrayOf(unclaimed) }
}

/** 作废。status 是页面上看到的状态：确认的时候别人刚提交了，接口不作废，返回 COUNT_CHANGED。 */
export function voidStocktakeCount(countGuid: string, status: StocktakeStatus, reason?: string): Promise<StocktakeCountSummary> {
  return postInventory(`${countPath(countGuid)}/void`, { status, reason: reason?.trim() || undefined })
}

// ---- 待认领的码 ----

export async function getStocktakeUnclaimed(
  query: { storeCode: string; status?: StocktakeUnclaimedStatus; page?: number; pageSize?: number },
  signal?: AbortSignal,
): Promise<StocktakeUnclaimedPage> {
  const raw = await getInventory<StocktakeUnclaimedPage>('stocktake/unclaimed', query, signal)
  return { ...raw, items: arrayOf(raw.items) }
}

export function resolveStocktakeUnclaimed(unclaimedGuid: string, resolution: ResolveStocktakeUnclaimed): Promise<StocktakeUnclaimed> {
  return postInventory(`stocktake/unclaimed/${encodeURIComponent(unclaimedGuid)}/resolve`, resolution)
}

// ---- 「差得多」的门槛 ----

export function getStocktakeThresholds(storeCode: string, signal?: AbortSignal): Promise<StocktakeThresholds> {
  return getInventory('stocktake/thresholds', { storeCode }, signal)
}

/** 两个都不给 = 恢复默认；只给一个，另一个回到默认。 */
export async function saveStocktakeThresholds(
  storeCode: string,
  thresholds: { largeQuantity?: number; largeAmount?: number },
): Promise<StocktakeThresholds> {
  return unwrapApiData(
    await request.put<ApiResponse<StocktakeThresholds>>(inventoryUrl('stocktake/thresholds'), { storeCode, ...thresholds }),
  )
}

// ---- 预测校验 ----

export async function getForecastCheck(
  query: { storeCode: string; days: number; supplierCode?: string },
  signal?: AbortSignal,
): Promise<ForecastCheck> {
  const raw = await getInventory<ForecastCheck>('forecast-check', query, signal)
  return { ...raw, bands: arrayOf(raw.bands), suppliers: arrayOf(raw.suppliers), items: arrayOf(raw.items) }
}

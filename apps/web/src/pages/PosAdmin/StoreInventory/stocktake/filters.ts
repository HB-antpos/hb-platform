import type { StocktakeStatus } from '../../../../types/storeStocktake'

/** 盘点页签的筛选，写在地址栏里。 */

export const STOCKTAKE_STATUSES: readonly StocktakeStatus[] = ['in-progress', 'submitted', 'voided']
/** 按开始日期看最近几天；0 = 不限。 */
export const STOCKTAKE_RANGES = [7, 30, 90, 0] as const
export type StocktakeRange = (typeof STOCKTAKE_RANGES)[number]

export interface StocktakeFilters {
  /** 左边点中的区域 */
  areaGuid?: string
  status?: StocktakeStatus
  range: StocktakeRange
}

export const DEFAULT_STOCKTAKE_FILTERS: StocktakeFilters = { range: 90 }

export function parseStocktakeFilters(params: URLSearchParams): StocktakeFilters {
  return {
    areaGuid: params.get('area')?.trim() || undefined,
    status: STOCKTAKE_STATUSES.find((item) => item === params.get('status')),
    range: STOCKTAKE_RANGES.find((item) => String(item) === params.get('days')) ?? DEFAULT_STOCKTAKE_FILTERS.range,
  }
}

/** 写回地址栏的几项；默认值不写。 */
export function stocktakeParams({ areaGuid, status, range }: StocktakeFilters): Record<string, string | undefined> {
  return { area: areaGuid, status, days: range === DEFAULT_STOCKTAKE_FILTERS.range ? undefined : String(range) }
}

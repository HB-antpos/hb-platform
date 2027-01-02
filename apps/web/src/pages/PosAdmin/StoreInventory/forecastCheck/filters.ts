/** 「预测校验」页签的筛选，写在地址栏里。 */

/** 看最近几天的盘点。 */
export const FORECAST_RANGES = [30, 90, 180, 365] as const
export type ForecastRange = (typeof FORECAST_RANGES)[number]

export interface ForecastFilters {
  days: ForecastRange
  supplierCode?: string
}

export const DEFAULT_FORECAST_FILTERS: ForecastFilters = { days: 90 }

export function parseForecastFilters(params: URLSearchParams): ForecastFilters {
  return {
    days: FORECAST_RANGES.find((item) => String(item) === params.get('days')) ?? DEFAULT_FORECAST_FILTERS.days,
    supplierCode: params.get('supplier')?.trim() || undefined,
  }
}

/** 写回地址栏的几项；默认值不写。 */
export function forecastParams({ days, supplierCode }: ForecastFilters): Record<string, string | undefined> {
  return { days: days === DEFAULT_FORECAST_FILTERS.days ? undefined : String(days), supplier: supplierCode }
}

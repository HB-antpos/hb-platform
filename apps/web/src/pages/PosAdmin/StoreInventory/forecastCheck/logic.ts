import type { ForecastBand, ForecastReason, ForecastSupplier, ForecastVerdict } from '../../../../types/storeStocktake'
import { supplierLabel } from '../labels'
import { EMPTY_CELL } from '../logic'
import type { Tr } from '../stockText'

/** 五档从少估最多的排到多估最多的；接口没给的那档就是 0 个。 */
export const FORECAST_BANDS: readonly ForecastBand[] = ['under-30', 'under-10', 'within', 'over-10', 'over-30']

export interface BandBar {
  band: ForecastBand
  count: number
  /** 条有多长：最多的那一档是 1，其余按它的比例 */
  share: number
}

export function bandBars(bands: readonly { band: ForecastBand; count: number }[]): BandBar[] {
  const counts = FORECAST_BANDS.map((band) => ({ band, count: bands.find((item) => item.band === band)?.count ?? 0 }))
  const largest = Math.max(1, ...counts.map(({ count }) => count))
  return counts.map(({ band, count }) => ({ band, count, share: count / largest }))
}

export function bandLabel(band: ForecastBand, t: Tr): string {
  switch (band) {
    case 'under-30':
      return t('bands.under30')
    case 'under-10':
      return t('bands.under10')
    case 'within':
      return t('bands.within')
    case 'over-10':
      return t('bands.over10')
    case 'over-30':
      return t('bands.over30')
  }
}

export function verdictLabel(verdict: ForecastVerdict, t: Tr): string {
  switch (verdict) {
    case 'trusted':
      return t('suppliers.verdict.trusted')
    case 'high':
      return t('suppliers.verdict.high')
    case 'low':
      return t('suppliers.verdict.low')
    case 'few':
      return t('suppliers.verdict.few')
  }
}

export function reasonLabel(reason: ForecastReason, t: Tr): string {
  switch (reason) {
    case 'unrecorded-receipt':
      return t('items.reason.unrecordedReceipt')
    case 'older-stock':
      return t('items.reason.olderStock')
    case 'loss-or-use':
      return t('items.reason.lossOrUse')
  }
}

/** 供应商写名称；商品没填供应商的归在一起，单独一行。 */
export function forecastSupplierLabel({ supplierCode, supplierName }: Pick<ForecastSupplier, 'supplierCode' | 'supplierName'>, t: Tr, tr: Tr): string {
  const label = supplierLabel(supplierCode, supplierName, tr)
  return label === EMPTY_CELL && !supplierCode ? t('suppliers.unknown') : label
}

/** 平均偏差：+5%、−29%、0%。 */
export function deviationText(deviation: number): string {
  const rounded = Math.round(deviation)
  return `${rounded > 0 ? '+' : rounded < 0 ? '−' : ''}${Math.abs(rounded)}%`
}

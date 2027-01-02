import { useKeyedRequest } from '../../../../hooks/useKeyedRequest'
import { getForecastCheck } from '../../../../services/storeStocktakeService'
import type { ForecastFilters } from './filters'

/** 预测和实盘的对比。页签没显示时不取；换了期间或供应商、新的还没取到时 check 是空的，不拿原来那份当这一份看。 */
export function useForecastCheck({ storeCode, filters: { days, supplierCode }, version, active }: {
  storeCode: string
  filters: ForecastFilters
  version: number
  active: boolean
}) {
  const filterKey = JSON.stringify([storeCode, days, supplierCode])
  const request = useKeyedRequest(
    JSON.stringify([filterKey, version]),
    async (signal) => ({ filterKey, check: await getForecastCheck({ storeCode, days, supplierCode }, signal) }),
    active,
  )
  return {
    ...request,
    check: request.data?.filterKey === filterKey ? request.data.check : null,
    /** 供应商列表不跟着选中的供应商变，换供应商时先留着，下拉框和表格不闪 */
    suppliers: request.data?.check.storeCode === storeCode ? request.data.check.suppliers : [],
  }
}

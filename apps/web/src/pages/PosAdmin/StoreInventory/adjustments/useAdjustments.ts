import { useKeyedRequest } from '../../../../hooks/useKeyedRequest'
import { getStockAdjustments, getStockAdjustmentSummary } from '../../../../services/storeStockAdjustmentService'
import { usePagedRequest } from '../usePagedRequest'
import { rangeOf, type AdjustmentFilters } from './filters'
import { toAdjustmentQuery } from './logic'

/** 「自用和损耗」页签要的两份数：统计、登记记录。页签没显示时不取。 */
export function useAdjustments({ storeCode, today, filters, allStores, version, active }: {
  storeCode: string
  today: string
  filters: AdjustmentFilters
  /** 统计看全部分店；登记记录始终是这家店的 */
  allStores: boolean
  version: number
  active: boolean
}) {
  const range = rangeOf(filters, today)
  const scopeKey = JSON.stringify([allStores ? null : storeCode, range])
  const summaryRequest = useKeyedRequest(
    JSON.stringify([scopeKey, version]),
    async (signal) => ({
      scopeKey,
      rows: (await getStockAdjustmentSummary({ storeCode: allStores ? undefined : storeCode, ...range }, signal)).rows,
    }),
    active,
  )
  const query = toAdjustmentQuery(storeCode, filters, today)
  const list = usePagedRequest(
    JSON.stringify(query),
    version,
    (paging, signal) => getStockAdjustments({ ...query, ...paging }, signal),
    active,
  )
  return {
    summary: {
      ...summaryRequest,
      // 换了日期或分店范围、新的还没取到时，不拿原来那份当这一份看。
      rows: summaryRequest.data?.scopeKey === scopeKey ? summaryRequest.data.rows : null,
    },
    list,
  }
}

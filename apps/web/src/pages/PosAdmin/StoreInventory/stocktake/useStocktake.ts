import { useKeyedRequest } from '../../../../hooks/useKeyedRequest'
import { getStocktakeCounts, getStocktakeOverview } from '../../../../services/storeStocktakeService'
import { useOnReturn } from '../../Planogram/useOnReturn'
import { usePagedRequest } from '../usePagedRequest'
import type { StocktakeFilters } from './filters'
import { toCountQuery } from './logic'

/** 盘点页签要的两份数：区域和概况、盘点单列表。页签没显示时不取。 */
export function useStocktake({ storeCode, today, filters, version, active }: {
  storeCode: string
  today: string
  filters: StocktakeFilters
  version: number
  active: boolean
}) {
  const overview = useKeyedRequest(
    JSON.stringify([storeCode, today, version]),
    (signal) => getStocktakeOverview(storeCode, signal),
    active,
  )
  const counts = usePagedRequest(
    JSON.stringify([storeCode, today, filters]),
    version,
    (paging, signal) => getStocktakeCounts({ ...toCountQuery(storeCode, filters, today), ...paging }, signal),
    active,
  )
  // 提交过的单，差异以后还会变（两个区域一起盘，晚盘的先提交；较早的一张又作废了）：
  // 每次切回这个页签都重新取，不拿上次的数。
  useOnReturn(active, () => {
    overview.reload()
    counts.reload()
  })
  return { overview, counts }
}

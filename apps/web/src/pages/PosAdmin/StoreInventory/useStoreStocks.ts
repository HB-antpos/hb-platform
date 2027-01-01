import { useMemo } from 'react'

import { useKeyedRequest } from '../../../hooks/useKeyedRequest'
import { useStoreInventoryStores } from '../../../hooks/useStoreInventoryStores'
import { queryStocks } from '../../../services/storeInventoryService'
import type { StockItem } from '../../../types/storeInventory'
import { formatSydneyIsoDate } from '../../../utils/sydneyDate'
import { formatMoment } from './logic'

export interface StoreStocks {
  /** 这家店启用了库存。没启用时不请求，页面要和没有库存功能时完全一样 */
  inUse: boolean
  loading: boolean
  failed: boolean
  /** 库存算到几点（14:30，不是今天的带日期）；刚启用、还没算完时没有 */
  asOf?: string
  /** 没有库存数据的商品返回 undefined */
  find: (productCode: string | null | undefined) => StockItem | undefined
  reload: () => void
}

/**
 * 别的页面顺带显示一家店的库存：订货前台的商品卡、进货单销量分析。
 * 取不到时当作没有，不弹报错，不影响页面原来的事。
 * @param active 页面被保活隐藏时传 false，不发请求
 */
export function useStoreStocks(
  storeCode: string | null | undefined,
  productCodes: readonly string[],
  active = true,
): StoreStocks {
  const { isEnabled } = useStoreInventoryStores()
  const inUse = isEnabled(storeCode)
  const key = inUse && productCodes.length > 0 ? JSON.stringify([storeCode, productCodes]) : null
  const { data, error, loading, reload } = useKeyedRequest(key, (signal) => queryStocks(storeCode!, productCodes, signal), active)

  return useMemo(() => {
    // 换店后、新数据到之前，手上还是上一家店的，不能拿来显示。
    const current = inUse && data?.storeCode.toUpperCase() === storeCode!.trim().toUpperCase() ? data : null
    const items = new Map(current?.items.map((item) => [item.productCode.toUpperCase(), item]))
    return {
      inUse,
      loading,
      failed: error !== null,
      asOf: current?.salesSyncedAt && formatMoment(current.salesSyncedAt, formatSydneyIsoDate()),
      find: (productCode) => items.get(productCode?.trim().toUpperCase() ?? ''),
      reload,
    }
  }, [data, error, inUse, loading, reload, storeCode])
}

import { useCallback, useEffect, useRef, useState } from 'react'

import { lookupStockProduct } from '../../../../services/storeStockAdjustmentService'
import type { StockItem } from '../../../../types/storeInventory'
import type { StockLookup } from '../../../../types/storeStockAdjustment'

interface LookupState {
  /** 正在找、或者刚找过的码 */
  code: string
  loading: boolean
  error: unknown
  result: StockLookup | null
  /** 认定的商品；正在找下一个、没找到的时候是空的，不会拿上一个商品充数 */
  product: StockItem | null
}

const EMPTY: LookupState = { code: '', loading: false, error: null, result: null, product: null }

export interface ProductLookupState extends LookupState {
  search: (code: string) => Promise<void>
  /** 一个码对上几个商品时，由人选一个 */
  choose: (product: StockItem) => void
  clear: () => void
}

/**
 * 扫码或输货号找商品。登记自用损耗、认领不认识的码都用它。
 * @param onFound 认定了一个商品；第二个参数是扫到的那个子项，扫的是套装主码、不是套装的都没有
 */
export function useProductLookup(
  storeCode: string,
  onFound: (product: StockItem, setCodeId: string | undefined) => void,
): ProductLookupState {
  const [state, setState] = useState<LookupState>(EMPTY)
  const controllerRef = useRef<AbortController | null>(null)
  const onFoundRef = useRef(onFound)
  onFoundRef.current = onFound
  useEffect(() => () => controllerRef.current?.abort(), [])

  const search = useCallback(async (input: string) => {
    const code = input.trim()
    if (!code) return
    // 接连扫两个，只认后一个：前一个慢回来也不算。
    controllerRef.current?.abort()
    const controller = new AbortController()
    controllerRef.current = controller
    setState({ ...EMPTY, code, loading: true })
    try {
      const result = await lookupStockProduct(storeCode, code, controller.signal)
      if (controller.signal.aborted) return
      const isKnown = result.status === 'found' || result.status === 'choose-child'
      const product = isKnown ? result.product ?? null : null
      setState({ ...EMPTY, code, result, product })
      if (product) onFoundRef.current(product, result.setCodeId || undefined)
    } catch (error) {
      if (!controller.signal.aborted) setState({ ...EMPTY, code, error })
    }
  }, [storeCode])

  const choose = useCallback((product: StockItem) => {
    setState((current) => ({ ...current, product }))
    onFoundRef.current(product, undefined)
  }, [])
  const clear = useCallback(() => {
    controllerRef.current?.abort()
    setState(EMPTY)
  }, [])

  return { ...state, search, choose, clear }
}

import { useCallback, useEffect, useRef, useState } from 'react'

export interface KeyedRequestState<T> {
  data: T | null
  error: unknown
  loading: boolean
  reload: () => void
}

interface InternalState<T> {
  data: T | null
  error: unknown
  loading: boolean
}

/**
 * 按「查询键」取数：键变了才重新请求，旧请求中止、旧结果不会覆盖新结果。
 * - enabled 为 false（页面被保活隐藏或页签未激活）时不发请求，也不丢已有数据；
 *   重新激活时同一个键已取过就不重复请求，切回来不闪烁；
 * - 换键时保留上一份数据直到新数据到达（表格不清空，只显示加载中）；失败时清空数据并给出错误，
 *   避免旧数据被误当成新条件下的结果。
 * - 键为 null（没有可取的条件：没选分店、列表是空的、抽屉关着）时不发请求，loading 一定是 false，
 *   已有数据照样留着；取的途中键变空，在路上的那次中止。
 */
export function useKeyedRequest<T>(
  key: string | null,
  load: (signal: AbortSignal) => Promise<T>,
  enabled: boolean,
): KeyedRequestState<T> {
  const loadRef = useRef(load)
  loadRef.current = load
  const [nonce, setNonce] = useState(0)
  const [state, setState] = useState<InternalState<T>>({ data: null, error: null, loading: false })
  const doneRef = useRef<{ key: string; nonce: number } | null>(null)

  useEffect(() => {
    if (!enabled || key === null) return undefined
    if (doneRef.current?.key === key && doneRef.current.nonce === nonce) return undefined
    const controller = new AbortController()
    // 取过的那份到这里作废：换了键、没等到结果又换回来的，要重新取，不然会一直停在加载中。
    doneRef.current = null
    setState((current) => ({ ...current, loading: true, error: null }))
    loadRef.current(controller.signal).then(
      (data) => {
        if (controller.signal.aborted) return
        doneRef.current = { key, nonce }
        setState({ data, error: null, loading: false })
      },
      (error: unknown) => {
        if (controller.signal.aborted) return
        doneRef.current = { key, nonce }
        setState({ data: null, error, loading: false })
      },
    )
    return () => controller.abort()
  }, [enabled, key, nonce])

  const reload = useCallback(() => setNonce((value) => value + 1), [])
  // 取的途中键变空：上一轮的清理已经把请求中止，两个回调看到中止就直接返回，state.loading 没有人收，
  // 页面上会一直转圈。键为空就是「不取了」，这里当场报 false。
  // 不去改 state.loading 本身：它是 true 就说明上一次没取完，键重新有值时 effect 一定会重新取，
  // 留着它，重新有键的那一帧 loading 就已经是 true，不用等 effect 再置一次
  // （在 effect 里收的话，收和重新置上各晚一帧）。
  // 被停用（enabled 为 false）不在这里收：那是暂停，这个键的数还欠着，重新启用就接着取。
  // loading 一直是 true，表格的转圈就一直挂着，才做得到上面说的「切回来不闪烁」
  // （loading 从 false 变回 true 时，antd 的转圈自己还要晚一两帧才画出来）。
  // 被停用时界面一般是藏着的（页面被保活隐藏、抽屉关着），看不到它；
  // 要是被停用时界面还看得见，调用方自己用 loading && enabled。
  return { ...state, loading: state.loading && key !== null, reload }
}

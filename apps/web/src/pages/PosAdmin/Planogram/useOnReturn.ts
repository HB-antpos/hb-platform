import { useEffect, useRef } from 'react'

/**
 * 切到别的页签时本页只是藏起来，切回来不会重新加载，这期间在别处改过的内容要自己去取。
 * active 由 false 变成 true 时执行一次 callback；第一次打开不执行，打开时本来就会取数。
 */
export function useOnReturn(active: boolean, callback: () => void) {
  const latest = useRef(callback)
  latest.current = callback
  const wasActive = useRef(active)
  useEffect(() => {
    if (active && !wasActive.current) latest.current()
    wasActive.current = active
  }, [active])
}

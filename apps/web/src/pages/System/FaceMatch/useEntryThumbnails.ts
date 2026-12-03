import { useEffect, useMemo, useState } from 'react'

import { fetchFaceEntryThumbnails } from '../../../services/faceMatchService'
import { createEntryThumbnailSession, type HitThumbnailStates } from './imageLogic'

/**
 * 一页名单条目的缩略图（每个条目第 1 张参考照片）：entryIds 变化（换页 / 换筛选 / 刷新后可看照片的条目变了）时
 * 中止上一批、撤销旧 objectURL，再发一次批量请求；卸载时同样 dispose。entryIds 为空时不发请求。
 * 只刷新列表而编号没变（例如批准 / 续期后重新读取）不会重新取图，服务端也就不多记一条审计。
 * 返回 entryId → 缩略图状态（objectURL 只在内存里）。
 */
export function useEntryThumbnails(entryIds: readonly string[]): HitThumbnailStates {
  const key = entryIds.join(',')
  const ids = useMemo(() => (key ? key.split(',') : []), [key])
  const [states, setStates] = useState<HitThumbnailStates>(() => new Map())

  useEffect(() => {
    if (ids.length === 0) {
      setStates(new Map())
      return
    }
    const session = createEntryThumbnailSession({
      entryIds: ids,
      fetchBatch: (batch, signal) => fetchFaceEntryThumbnails(batch, signal),
      onChange: setStates,
    })
    void session.start()
    // 换页 / 卸载：中止在途请求并 revoke 全部 objectURL。
    return () => session.dispose()
  }, [ids])

  return states
}

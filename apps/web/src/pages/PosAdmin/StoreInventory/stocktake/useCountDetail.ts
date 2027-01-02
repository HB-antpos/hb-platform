import { useState } from 'react'

import { useKeyedRequest } from '../../../../hooks/useKeyedRequest'
import { getStocktakeCount, voidStocktakeCount } from '../../../../services/storeStocktakeService'
import type { StocktakeCountDetail } from '../../../../types/storeStocktake'
import { isChangedElsewhere } from '../logic'

export interface CountTarget {
  countGuid: string
}

export interface CountDetailState {
  /** 换了一张单，新的取到之前是空的，不显示上一张的 */
  detail: StocktakeCountDetail | null
  error: unknown
  reload: () => void
  voidCount: (detail: StocktakeCountDetail, reason: string) => Promise<void>
}

/**
 * 看一张盘点单、作废它。
 * @param target 为空 = 没打开
 * @param onChangedElsewhere 作废时发现单子在别处变过：这份自己会重新取，外面的列表和数字卡也要换成新的
 */
export function useCountDetail(target: CountTarget | null, onChangedElsewhere: () => void): CountDetailState {
  // 每打开一次算一次：上次打开之后可能又录了几个、也可能已经提交了，要重新取。关上之后留着，收起的动画里内容不会先空掉。
  const [opened, setOpened] = useState<{ target: CountTarget; times: number } | null>(null)
  if (target && target !== opened?.target) setOpened({ target, times: (opened?.times ?? 0) + 1 })

  const key = opened ? JSON.stringify([opened.target.countGuid, opened.times]) : null
  const { data, error, reload } = useKeyedRequest(
    key,
    async (signal) => ({ key, detail: await getStocktakeCount(opened!.target.countGuid, signal) }),
    true,
  )
  const detail = data?.key === key ? data?.detail ?? null : null

  const voidCount = async ({ count }: StocktakeCountDetail, reason: string) => {
    try {
      // 带上看到的状态：确认的时候店里刚好提交了，就不能按「还没提交」作废，要看过差异再决定。
      await voidStocktakeCount(count.countGuid, count.status, reason)
    } catch (voidError) {
      if (isChangedElsewhere(voidError)) {
        reload()
        onChangedElsewhere()
      }
      throw voidError
    }
  }

  return { detail, error, reload, voidCount }
}

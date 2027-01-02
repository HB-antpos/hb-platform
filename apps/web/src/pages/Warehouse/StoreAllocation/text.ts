import { useCallback } from 'react'
import { useTranslation } from 'react-i18next'

import { registerPageMessages } from '../../../i18n/registerPageMessages'
import { resolveAllocationError } from './logic'
import en from './storeAllocationMessages.en.json'
import zh from './storeAllocationMessages.zh.json'

// 文案随页面懒注册，不进首屏语言包（仓库管理各页同一个做法，键都在 warehouseUi.storeAllocation 下）。
registerPageMessages({ zh, en })

/** 报错文字：中文界面用接口给的说明，英文界面按错误码换成自己的；取消的请求返回 null。 */
export function useAllocationErrorText(): (error: unknown) => string | null {
  const { t, i18n } = useTranslation()
  return useCallback((error: unknown) => {
    const resolved = resolveAllocationError(error)
    if (resolved.kind === 'abort') return null
    return resolved.message && i18n.language.toLowerCase().startsWith('zh') ? resolved.message : (t(resolved.key) as string)
  }, [i18n.language, t])
}

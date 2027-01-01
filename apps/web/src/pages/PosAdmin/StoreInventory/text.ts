import { useCallback } from 'react'
import { useTranslation } from 'react-i18next'

import { registerPageMessages } from '../../../i18n/registerPageMessages'
import { resolveInventoryError } from './logic'
import en from './messages.en.json'
import zh from './messages.zh.json'

// 文案随用到它的页面懒注册，不进首屏语言包。进货单、仓库订单列表里的入库按钮也用这一份，所以不放在页面入口里。
registerPageMessages({ zh, en })

export { useStoreInventoryText, type Tr } from './stockText'

/** 报错文字：中文界面用接口给的说明，英文界面按错误码换成自己的；取消的请求返回 null。 */
export function useStoreInventoryErrorText(): (error: unknown) => string | null {
  const { t, i18n } = useTranslation()
  return useCallback((error: unknown) => {
    const resolved = resolveInventoryError(error)
    if (resolved.kind === 'abort') return null
    return resolved.message && i18n.language.toLowerCase().startsWith('zh')
      ? resolved.message
      : t(`storeInventory.${resolved.key}`) as string
  }, [i18n.language, t])
}

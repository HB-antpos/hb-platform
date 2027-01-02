import { useCallback } from 'react'
import { useTranslation } from 'react-i18next'

import { registerPageMessages } from '../../../i18n/registerPageMessages'
import { resolveReorderError } from './logic'
import en from './messages.en.json'
import zh from './messages.zh.json'

// 文案随页面懒注册，不进首屏语言包。
registerPageMessages({ zh, en })

export type Tr = (key: string, params?: Record<string, string | number>) => string

/**
 * 订货推荐页的文案，键都在 storeReorder.* 下，这里只是少写前缀。
 * 英文有单复数的句子写成 xxx_one / xxx_other，调用时带上 count（原始数字）；中文只有一种写法，键名不带后缀。
 */
export function useStoreReorderText(): Tr {
  const { t } = useTranslation()
  return useCallback<Tr>((key, params) => t(`storeReorder.${key}`, params) as string, [t])
}

/** 报错文字：中文界面用接口给的说明，英文界面按错误码换成自己的；取消的请求返回 null。 */
export function useStoreReorderErrorText(): (error: unknown) => string | null {
  const { t, i18n } = useTranslation()
  return useCallback((error: unknown) => {
    const resolved = resolveReorderError(error)
    if (resolved.kind === 'abort') return null
    return resolved.message && i18n.language.toLowerCase().startsWith('zh')
      ? resolved.message
      : t(`storeReorder.${resolved.key}`) as string
  }, [i18n.language, t])
}

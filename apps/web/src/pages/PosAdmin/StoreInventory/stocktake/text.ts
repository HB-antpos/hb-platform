import { useCallback } from 'react'
import { useTranslation } from 'react-i18next'

import { registerPageMessages } from '../../../../i18n/registerPageMessages'
import type { Tr } from '../stockText'
import en from './messages.en.json'
import zh from './messages.zh.json'

registerPageMessages({ zh, en })

/** 盘点页签的文案，键都在 storeStocktake.* 下；和别的页签共用的那些仍走 useStoreInventoryText。 */
export function useStocktakeText(): Tr {
  const { t } = useTranslation()
  return useCallback<Tr>((key, params) => t(`storeStocktake.${key}`, params) as string, [t])
}

/** 星期几：周一 / Mon。日期是分店当地的字面值，按 UTC 算，不受浏览器时区影响。 */
export function useWeekday(): (date: string) => string {
  const { i18n } = useTranslation()
  return useCallback((date: string) => {
    const format = new Intl.DateTimeFormat(i18n.language, { weekday: 'short', timeZone: 'UTC' })
    return format.format(new Date(`${date.slice(0, 10)}T00:00:00Z`))
  }, [i18n.language])
}

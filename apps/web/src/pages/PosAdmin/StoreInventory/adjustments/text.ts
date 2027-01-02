import { useCallback } from 'react'
import { useTranslation } from 'react-i18next'

import { registerPageMessages } from '../../../../i18n/registerPageMessages'
import type { Tr } from '../stockText'
import en from './messages.en.json'
import zh from './messages.zh.json'

registerPageMessages({ zh, en })

/** 「自用和损耗」页签的文案，键都在 storeStockAdjust.* 下；和别的页签共用的那些仍走 useStoreInventoryText。 */
export function useAdjustmentText(): Tr {
  const { t } = useTranslation()
  return useCallback<Tr>((key, params) => t(`storeStockAdjust.${key}`, params) as string, [t])
}

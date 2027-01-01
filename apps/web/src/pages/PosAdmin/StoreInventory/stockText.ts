import { useCallback } from 'react'
import { useTranslation } from 'react-i18next'

import { registerPageMessages } from '../../../i18n/registerPageMessages'
import en from './stockMessages.en.json'
import zh from './stockMessages.zh.json'

// 库存数字和来源标的文案。订货前台的商品卡、进货单销量分析只用得到这几句，单独一份，不用把整个分店库存页的文案也带上。
registerPageMessages({ zh, en })

export type Tr = (key: string, params?: Record<string, string | number>) => string

/**
 * 分店库存的文案，键都在 storeInventory.* 下，这里只是少写前缀。
 * 英文有单复数的句子写成 xxx_one / xxx_other，调用时带上 count（原始数字）；中文只有一种写法，键名不带后缀。
 */
export function useStoreInventoryText(): Tr {
  const { t } = useTranslation()
  return useCallback<Tr>((key, params) => t(`storeInventory.${key}`, params) as string, [t])
}

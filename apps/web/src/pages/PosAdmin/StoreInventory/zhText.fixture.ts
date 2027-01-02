import adjustments from './adjustments/messages.zh.json'
import forecastCheck from './forecastCheck/messages.zh.json'
import page from './messages.zh.json'
import stock from './stockMessages.zh.json'
import type { Tr } from './stockText'
import stocktake from './stocktake/messages.zh.json'

/** 测试用的取文案函数：真实的中文消息，键不存在、占位符没传都直接报错。 */
function textOf(...bundles: object[]): Tr {
  return (key, params = {}) => {
    const text = bundles
      .map((bundle) => key.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], bundle))
      .find((value) => typeof value === 'string') as string | undefined
    if (text === undefined) throw new Error(`missing message: ${key}`)
    return text.replace(/\{\{(\w+)\}\}/g, (_, name: string) => {
      if (!(name in params)) throw new Error(`missing parameter: ${key} ${name}`)
      return String(params[name])
    })
  }
}

export const zhPageText = textOf(page.storeInventory, stock.storeInventory)
export const zhStocktakeText = textOf(stocktake.storeStocktake)
export const zhAdjustmentText = textOf(adjustments.storeStockAdjust)
export const zhForecastText = textOf(forecastCheck.storeForecastCheck)

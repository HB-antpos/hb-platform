import type { TFunction } from 'i18next'
import { BASE_DECK_ROW } from '../engine/geometry'

/**
 * 层板商品的位置文字：「节 2 · 第 14 行层板 · 左起第 3 个」；第 0 行是底板。
 * 层板商品的 holeRow 是所在层板的行、holeCol 是这一层左起第几个，不能套用挂钩商品的「节 · 列 · 行」。
 * 键必须以带引号的字面量出现（pageMessagesContract 按字面量静态核对缺失键）。
 */
export function deckItemAt(t: TFunction, item: { bayIndex: number; holeRow: number; holeCol: number }): string {
  return item.holeRow === BASE_DECK_ROW
    ? t('planogram.designer.deck.atBase', { bay: item.bayIndex, order: item.holeCol })
    : t('planogram.designer.deck.at', { bay: item.bayIndex, row: item.holeRow, order: item.holeCol })
}

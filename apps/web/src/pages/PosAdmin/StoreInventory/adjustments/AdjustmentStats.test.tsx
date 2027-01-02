import assert from 'node:assert/strict'
import { renderToStaticMarkup } from 'react-dom/server'

import type { StockAdjustmentSummaryRow } from '../../../../types/storeStockAdjustment'
import { zhAdjustmentText, zhPageText } from '../zhText.fixture'
import { KindCards } from './AdjustmentStats'

// 统计卡上的金额：没录进货价的不能写成 $0.00，少算了几笔要写出来；没权限看金额的一个字都不提。

const row = (reason: StockAdjustmentSummaryRow['reason'], count: number, missingCostCount: number, amount?: number): StockAdjustmentSummaryRow =>
  ({ storeCode: '1013', storeName: '店 1013', kind: 'store-use', reason, count, quantity: count * 2, missingCostCount, ...(amount === undefined ? {} : { amount }) })
/** 「自用」那张卡上的字。 */
const card = (...rows: StockAdjustmentSummaryRow[]) => {
  const html = renderToStaticMarkup(<KindCards rows={rows} selected={[]} t={zhAdjustmentText} tr={zhPageText} onPick={() => {}} />)
  return html.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|').split('|自用|')[1].split('|损耗|')[0]
}

assert.equal(card(row('cleaning', 3, 0, 12.5)), '6 件|3 笔 · $12.50|清洁用|6 件 · 3 笔 · $12.50')
assert.equal(card(row('cleaning', 2, 2, 0)), '4 件|2 笔 · 没录进货价|清洁用|4 件 · 2 笔 · 没录进货价', '一笔都没录，不写 $0.00')
assert.equal(
  card(row('cleaning', 3, 1, 12.5), row('display', 1, 1, 0)),
  '8 件|4 笔 · $12.50|清洁用|6 件 · 3 笔 · $12.50|陈列用|2 件 · 1 笔 · 没录进货价|2 笔没录进货价，没算进金额',
  '录了一部分，写明少算了几笔',
)
assert.equal(card(row('cleaning', 3, 1)), '6 件|3 笔|清洁用|6 件 · 3 笔', '没权限看金额的，也不说有没有录进货价')

console.log('storeInventory adjustments/AdjustmentStats.test: ok')

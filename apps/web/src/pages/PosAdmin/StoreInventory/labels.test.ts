import assert from 'node:assert/strict'

import type { StockCountInfo, StockMovement } from '../../../types/storeInventory'
import { countStepLabel, forecastGapLabel, movementKindLabel, movementReason } from './labels'
import { zhPageText as tr } from './zhText.fixture'

// 盘点、自用和损耗接进库存明细之后的几句话：盘点那一步怎么加出来的、预测差多少、流水写什么类型和原因。

const TODAY = '2027-01-28'

// ---- 怎么算出来的 ----

const otherArea = (remaining: number) =>
  ({ areaGuid: `a${remaining}`, countedAt: '2027-01-12T10:00:00', countedQuantity: remaining, soldQuantity: 0, movedQuantity: 0, remaining })
const count: StockCountInfo = {
  countedAt: '2027-01-28T14:32:05', shelfQuantity: 10, boxQuantity: 24, otherAreas: [otherArea(2), otherArea(3)], countedQuantity: 39, soldBefore: 0,
}
assert.equal(countStepLabel(count, TODAY, tr), '14:32 盘点：货架 10 ＋ 存放的箱 24 ＋ 其它区域 5', '几个区域的合在一起写')
assert.equal(
  countStepLabel({ ...count, countedAt: '2027-01-25T09:05:00', shelfQuantity: 0, boxQuantity: 0, otherAreas: [] }, TODAY, tr),
  '01-25 09:05 盘点：货架 0',
  '没有的那几项不写；货架上没有要写 0，不能空着',
)
assert.equal(forecastGapLabel(38, 34, tr), '多估 4 · 差 12%')
assert.equal(forecastGapLabel(30, 34, tr), '少估 4 · 差 12%')
assert.equal(forecastGapLabel(11, 0, tr), '多估 11', '实盘是 0，不写百分比')
assert.equal(forecastGapLabel(34, 34, tr), '和实盘一样')

// ---- 流水 ----

const movement = (kind: StockMovement['kind'], more: Partial<StockMovement> = {}): StockMovement =>
  ({ id: kind, kind, at: '2027-01-28T10:00:00', quantity: 1, isReversal: false, isReversed: false, isBeforeEnabled: false, ...more })
const described = (kind: StockMovement['kind'], more?: Partial<StockMovement>) =>
  [movementKindLabel(movement(kind, more), tr), movementReason(movement(kind, more), tr)]

assert.deepEqual(described('count'), ['盘点', null])
assert.deepEqual(described('count', { isReversal: true, reason: 'other', note: '货架还没理完' }), ['作废盘点', '货架还没理完'], '作废没有原因可选，接口给的 other 不写成「其它」')
assert.deepEqual(described('store-use', { reason: 'cleaning', note: '拖地用' }), ['自用', '清洁用 · 拖地用'])
assert.deepEqual(described('store-use', { isReversal: true, reason: 'other' }), ['撤销自用', null])
assert.deepEqual(described('write-off', { reason: 'damaged' }), ['损耗', '破损'])
assert.deepEqual(described('other-in', { reason: 'no-document' }), ['其它入库', '没有单据的到货'])
assert.deepEqual(described('other-out', { reason: 'return-to-supplier' }), ['其它出库', '退给供应商'])
assert.deepEqual(described('other-out', { reason: 'other' }), ['其它出库', '其它'], '人选的「其它」要写出来')

// 单据的原因还是撤销原因；调货撤销发出、撤销签收时记的也认得。
assert.deepEqual(described('order', { isReversal: true, reason: 'wrong-quantity' }), ['撤销入库', '数量不对，要重录'])
assert.deepEqual(described('invoice', { isReversal: true, reason: 'transfer-dispatch-undone' }), ['撤销入库', '撤销发出'])
assert.deepEqual(described('invoice', { isReversal: true, reason: 'transfer-receive-undone' }), ['撤销入库', '撤销签收'])

console.log('storeInventory labels.test: ok')

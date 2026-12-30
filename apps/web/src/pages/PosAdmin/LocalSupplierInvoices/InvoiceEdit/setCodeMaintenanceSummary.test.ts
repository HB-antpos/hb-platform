import assert from 'node:assert/strict'

import {
  findBarcodeIndex,
  normalizeScannedBarcode,
  previewSetChildPurchaseAllocation,
  summarizeSetCodeChanges,
} from './setCodeMaintenanceSummary'

// ---- 进货价分摊预估：与后端 AllocateByRetailRatio 同算法 ----
const twoItems = previewSetChildPurchaseAllocation([
  { key: 'a', sortKey: 'CHILD-A', retailPrice: 8.99, isActive: true },
  { key: 'b', sortKey: 'CHILD-B', retailPrice: 7.49, isActive: true },
], 6.2)
assert.equal(twoItems.get('a'), 3.38, '6.20 × 8.99 / 16.48 = 3.382 → 3.38')
assert.equal(twoItems.get('b'), 2.82, '最后一项拿尾差：6.20 − 3.38 = 2.82')

const threeEqual = previewSetChildPurchaseAllocation([
  { key: 'c', sortKey: 'c', retailPrice: 1, isActive: true },
  { key: 'a', sortKey: 'A', retailPrice: 1, isActive: true },
  { key: 'b', sortKey: 'b', retailPrice: 1, isActive: true },
], 1)
assert.deepEqual(
  ['a', 'b', 'c'].map((key) => threeEqual.get(key)),
  [0.33, 0.33, 0.34],
  '按排序键（忽略大小写）升序分配，尾差归最后一项，合计等于主进货价',
)

const halfUp = previewSetChildPurchaseAllocation([
  { key: 'a', sortKey: 'A', retailPrice: 1, isActive: true },
  { key: 'b', sortKey: 'B', retailPrice: 1, isActive: true },
], 0.05)
assert.equal(halfUp.get('a'), 0.03, '0.025 远离零取整为 0.03（与 MidpointRounding.AwayFromZero 一致）')
assert.equal(halfUp.get('b'), 0.02)

const skipInactiveAndZero = previewSetChildPurchaseAllocation([
  { key: 'a', sortKey: 'A', retailPrice: 5, isActive: true },
  { key: 'off', sortKey: 'B', retailPrice: 5, isActive: false },
  { key: 'zero', sortKey: 'C', retailPrice: 0, isActive: true },
  { key: 'empty', sortKey: 'D', retailPrice: undefined, isActive: true },
], 4)
assert.equal(skipInactiveAndZero.get('a'), 4, '停用、零售价为空或 0 的子项不参与分摊')
assert.equal(skipInactiveAndZero.has('off'), false)
assert.equal(skipInactiveAndZero.has('zero'), false)
assert.equal(skipInactiveAndZero.has('empty'), false)

assert.equal(previewSetChildPurchaseAllocation([{ key: 'a', sortKey: 'A', retailPrice: 5, isActive: true }], 0).size, 0, '主进货价为 0 不分摊')
assert.equal(previewSetChildPurchaseAllocation([{ key: 'a', sortKey: 'A', retailPrice: 5, isActive: true }], null).size, 0, '没有主进货价不分摊')

const floatHeavy = previewSetChildPurchaseAllocation([
  { key: 'a', sortKey: 'A', retailPrice: 0.1, isActive: true },
  { key: 'b', sortKey: 'B', retailPrice: 0.2, isActive: true },
], 0.3)
assert.equal(floatHeavy.get('a'), 0.1, '用整数分计算，不受 0.1 + 0.2 浮点误差影响')
assert.equal(floatHeavy.get('b'), 0.2)

// ---- 未保存修改汇总 ----
const baseline = [
  { id: 's1', barcode: '111', retailPrice: 8.99, isActive: true },
  { id: 's2', barcode: '222', retailPrice: 6.99, isActive: true },
  { id: 's3', barcode: '333', retailPrice: 5, isActive: true },
]
const unchanged = summarizeSetCodeChanges(baseline, baseline.map((row) => ({ ...row, barcode: ` ${row.barcode} ` })))
assert.equal(unchanged.total, 0, '只多了首尾空白不算修改')

const changed = summarizeSetCodeChanges(baseline, [
  { id: 's1', barcode: '111', retailPrice: 8.990001, isActive: true },
  { id: 's2', barcode: '222', retailPrice: 7.49, isActive: true },
  { barcode: '444', retailPrice: 3, isActive: true },
])
assert.equal(changed.added.length, 1)
assert.equal(changed.added[0].barcode, '444')
assert.deepEqual(changed.deleted.map((row) => row.id), ['s3'])
assert.deepEqual(changed.modified.map((item) => item.after.id), ['s2'], '同一价格按分比较，8.99 与 8.990001 视为相同')
assert.equal(changed.total, 3)

const toggled = summarizeSetCodeChanges(baseline, baseline.map((row) => (row.id === 's3' ? { ...row, isActive: false } : row)))
assert.deepEqual(toggled.modified.map((item) => [item.before.isActive, item.after.isActive]), [[true, false]], '启用状态变化算修改')

// ---- 扫码规范化与查重 ----
assert.equal(normalizeScannedBarcode('  9333527857067\r\n'), '9333527857067', '去掉扫码枪带出的回车换行')
assert.equal(findBarcodeIndex(['111', ' ABC '], 'abc'), 1, '查重忽略首尾空白和大小写')
assert.equal(findBarcodeIndex(['111'], '  '), -1, '空条码不算重复')
assert.equal(findBarcodeIndex(['111'], '222'), -1)

import assert from 'node:assert/strict'

import type { StockAdjustment } from '../../../../types/storeStockAdjustment'
import { fakeInventoryApi, ok } from '../hookHarness.fixture'
import { savedXlsx } from '../savedXlsx.fixture'
import { zhAdjustmentText as t, zhPageText as tr } from '../zhText.fixture'
import { exportAdjustments } from './export'
import { DEFAULT_ADJUSTMENT_FILTERS } from './filters'

// 导出登记记录：数量带正负；撤销的也在、写明谁撤的；没权限看金额的没有金额列；不写内部编号。

const TODAY = '2027-01-28'
const store = { storeCode: '1013', storeName: 'Orion' }

const used: StockAdjustment = {
  adjustmentGuid: 'GUID-1', storeCode: '1013', kind: 'store-use', productCode: 'HB-INTERNAL-1', setCodeId: '', itemNumber: 'KI094402', barcode: '9300000000012',
  productName: '拖把头', quantity: 2, reason: 'cleaning', note: '拖地用', photoUrls: ['https://photos/1'], amount: 7.1, occurredAt: '2027-01-28T11:06:30', operatorName: 'Emma', isReversed: false,
}
const gift: StockAdjustment = {
  ...used, adjustmentGuid: 'GUID-2', kind: 'other-in', setCodeId: 'GUID-S1', childItemNumber: 'KI094402-02', quantity: 1.5, reason: 'gift', note: undefined, photoUrls: [], amount: undefined,
  operatorName: undefined, isReversed: true, reversedAt: '2027-01-28T12:00:00',
}
let items = [used, gift]
const api = fakeInventoryApi(() => ok({ items, total: items.length }))
const exportWith = (filters = DEFAULT_ADJUSTMENT_FILTERS) => savedXlsx((deps) => exportAdjustments({ store, filters, today: TODAY, t, tr }, deps))

try {
  const exported = await exportWith({ ...DEFAULT_ADJUSTMENT_FILTERS, kinds: ['store-use', 'other-in'], keyword: 'KI09' })
  assert.deepEqual([exported.count, exported.fileName], [2, '自用和损耗_1013 Orion_2027-01-01_2027-01-28.xlsx'])
  assert.deepEqual(api.sent[0].query, { storeCode: '1013', kinds: 'store-use,other-in', from: '2027-01-01', to: '2027-01-28', keyword: 'KI09', page: '1', pageSize: '500' }, '按正在看的筛选取')
  const [sheet] = exported.sheets
  assert.deepEqual([sheet.title, sheet.note], ['自用和损耗 · 1013 Orion', '2027-01-01 – 2027-01-28 · 自用 · 其它入库 · 搜索：KI09 · 共 2 条'])
  assert.deepEqual(sheet.header, ['时间', '类型', '货号', '子项货号', '商品名称', '条码', '数量', '原因', '备注', '照片数', '金额', '登记人', '撤销时间', '撤销人'])
  assert.deepEqual(sheet.rows, [
    ['2027-01-28 11:06', '自用', 'KI094402', null, '拖把头', '9300000000012', -2, '清洁用', '拖地用', 1, 7.1, 'Emma', null, null],
    ['2027-01-28 11:06', '其它入库', 'KI094402', 'KI094402-02', '拖把头', '9300000000012', 1.5, '赠品', null, 0, null, '系统', '2027-01-28 12:00', '系统'],
  ], '减库存的是负数；没有登记人、撤销人的是系统')
  assert.deepEqual([sheet.formatOf(0, '数量'), sheet.formatOf(1, '数量')], ['#,##0', '#,##0.##'])
  assert.ok(!/GUID|INTERNAL/.test(JSON.stringify(exported)), '不写内部编号')

  items = [{ ...used, amount: undefined }, gift]
  const withoutAmount = await exportWith({ ...DEFAULT_ADJUSTMENT_FILTERS, reason: 'other' })
  assert.ok(!withoutAmount.sheets[0].header.includes('金额'), '没权限看金额：不留一列空的')
  assert.equal(withoutAmount.sheets[0].note, '2027-01-01 – 2027-01-28 · 其它 · 共 2 条')

  items = []
  assert.deepEqual(await exportWith(), { count: 0, fileName: null, sheets: [] }, '没有数据就不生成文件')
} finally {
  api.restore()
}

console.log('storeInventory adjustments/export.test: ok')

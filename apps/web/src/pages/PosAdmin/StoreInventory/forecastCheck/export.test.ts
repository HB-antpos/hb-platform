import assert from 'node:assert/strict'

import type { ForecastCheck } from '../../../../types/storeStocktake'
import { fakeInventoryApi, ok } from '../hookHarness.fixture'
import { savedXlsx } from '../savedXlsx.fixture'
import { zhForecastText as t, zhPageText as tr } from '../zhText.fixture'
import { exportForecastCheck } from './export'

// 导出预测校验：一个文件两张表；选了一家供应商，两张都只有这一家；不写供应商编码和内部编号。

const TODAY = '2027-01-28'
const store = { storeCode: '1013', storeName: 'Orion' }

const check: ForecastCheck = {
  storeCode: '1013', from: '2026-10-31', comparedCount: 320, withinCount: 210, overCount: 60, underCount: 50, bands: [],
  suppliers: [
    { supplierCode: '200', comparedCount: 300, withinCount: 205, overCount: 55, underCount: 40, averageDeviation: 4.6, verdict: 'trusted' },
    { supplierCode: 'SP0001', supplierName: 'Brazco', comparedCount: 20, withinCount: 5, overCount: 5, underCount: 10, averageDeviation: -29.4, verdict: 'low' },
  ],
  items: [
    {
      productCode: 'HB-INTERNAL-1', setCodeId: '', itemNumber: 'MU072', barcode: '9412345678905', productName: '风铃', supplierCode: 'SP0001', supplierName: 'Brazco',
      countGuid: 'GUID-1', areaName: '过道 3', countedAt: '2027-01-25T11:20:00', predictedQuantity: 0, countedQuantity: 46, difference: -46, deviation: -100, likelyReason: 'unrecorded-receipt',
    },
    {
      productCode: 'HB-INTERNAL-2', setCodeId: 'GUID-S1', itemNumber: 'KI093120', childItemNumber: 'KI093120-02', productName: '彩笔', supplierCode: '200',
      countGuid: 'GUID-2', countedAt: '2027-01-24T09:00:00', predictedQuantity: 11.5, countedQuantity: 0, difference: 11.5,
    },
  ],
}
let reply = check
const api = fakeInventoryApi(() => ok(reply))

try {
  const all = await savedXlsx((deps) => exportForecastCheck({ store, filters: { days: 90 }, today: TODAY, t, tr }, deps))
  assert.deepEqual([all.count, all.fileName], [4, '预测校验_1013 Orion_2027-01-28.xlsx'])
  assert.deepEqual(api.sent[0].query, { storeCode: '1013', days: '90' })
  const [suppliers, items] = all.sheets
  assert.deepEqual([suppliers.name, suppliers.title, suppliers.note], ['按供应商', '预测校验 · 1013 Orion', '近 90 天的盘点 · 全部供应商'])
  assert.deepEqual(suppliers.header, ['供应商', '盘过的商品', '±10% 以内', '多估', '少估', '平均偏差（%）', '结论'])
  assert.deepEqual(suppliers.rows, [
    ['仓库', 300, '68%', '18%', '13%', 4.6, '可以信'],
    ['Brazco', 20, '25%', '25%', '50%', -29.4, '偏低：进货可能没录全，先盘再订'],
  ])
  assert.equal(items.name, '差得最多的商品')
  assert.deepEqual(items.header, ['货号', '子项货号', '商品名称', '条码', '供应商', '盘点时间', '区域', '盘点时预测', '实盘', '差（预测 − 实盘）', '差占实盘（%）', '可能的原因'])
  assert.deepEqual(items.rows, [
    ['MU072', null, '风铃', '9412345678905', 'Brazco', '2027-01-25 11:20', '过道 3', 0, 46, -46, -100, '有进货没录进系统'],
    ['KI093120', 'KI093120-02', '彩笔', null, '仓库', '2027-01-24 09:00', '单品盘点', 11.5, 0, 11.5, null, null],
  ], '实盘是 0 的算不出百分比，空着')
  assert.deepEqual([items.formatOf(0, '盘点时预测'), items.formatOf(1, '盘点时预测'), items.formatOf(1, '实盘')], ['"≈"#,##0', '"≈"#,##0.##', '#,##0'])
  assert.ok(!/GUID|INTERNAL|SP0001/.test(JSON.stringify(all)), '不写内部编号和供应商编码')

  // 选了一家：接口给的 items 已经只有它家，suppliers 始终是全部，要自己筛。
  api.sent.length = 0
  reply = { ...check, items: check.items.slice(0, 1) }
  const one = await savedXlsx((deps) => exportForecastCheck({ store, filters: { days: 30, supplierCode: 'SP0001' }, today: TODAY, t, tr }, deps))
  assert.deepEqual(api.sent[0].query, { storeCode: '1013', days: '30', supplierCode: 'SP0001' })
  assert.deepEqual([one.count, one.sheets[0].note, one.sheets[0].rows.map(([name]) => name)], [2, '近 30 天的盘点 · Brazco', ['Brazco']])

  reply = { ...check, comparedCount: 0, suppliers: [], items: [] }
  assert.deepEqual(await savedXlsx((deps) => exportForecastCheck({ store, filters: { days: 90 }, today: TODAY, t, tr }, deps)), { count: 0, fileName: null, sheets: [] })
} finally {
  api.restore()
}

console.log('storeInventory forecastCheck/export.test: ok')

import assert from 'node:assert/strict'

import type { StocktakeCountDetail, StocktakeCountSummary, StocktakeLine, StocktakeLineResult } from '../../../../types/storeStocktake'
import { fakeInventoryApi, ok } from '../hookHarness.fixture'
import { savedXlsx } from '../savedXlsx.fixture'
import { zhPageText as tr, zhStocktakeText as t } from '../zhText.fixture'
import { exportCountDetail, exportCounts } from './export'

// 导出盘点单和一张单的明细：没提交的不写系统数和差异；没权限看金额的没有金额列；不写内部编号。

const TODAY = '2027-01-28'
const store = { storeCode: '1013', storeName: 'Orion' }

const totals = { matchedCount: 380, overCount: 14, overQuantity: 46, shortCount: 18, shortQuantity: 57.5, noDataCount: 2, largeCount: 6 }
const submitted: StocktakeCountSummary = {
  countGuid: 'GUID-1', storeCode: '1013', areaGuid: 'GUID-A3', areaName: '过道 3', status: 'submitted', startedAt: '2027-01-28T13:50:20', counterName: 'Emma',
  submittedAt: '2027-01-28T14:45:00', submittedByName: 'Emma', lineCount: 412, totals,
}
const counting: StocktakeCountSummary = {
  countGuid: 'GUID-2', storeCode: '1013', areaGuid: 'GUID-A3', areaName: '过道 3', status: 'in-progress', startedAt: '2027-01-27T09:10:00', counterName: 'Tom', lineCount: 86,
}
const voided: StocktakeCountSummary = {
  ...submitted, countGuid: 'GUID-3', areaGuid: undefined, areaName: undefined, status: 'voided', voidedAt: '2027-01-28T16:02:00', voidedByName: 'Lisa', voidReason: '货架还没理完',
}

let total = 3
const api = fakeInventoryApi(({ query }) => {
  const all = total === 3 ? [submitted, counting, voided] : Array.from({ length: total }, (_, index) => ({ ...submitted, countGuid: `N${index}` }))
  const from = (Number(query.page) - 1) * Number(query.pageSize)
  return ok({ items: all.slice(from, from + Number(query.pageSize)), total: all.length })
})

const result: StocktakeLineResult = {
  otherAreaQuantity: 3,
  otherAreas: [{ areaGuid: 'GUID-A6', areaName: '过道 6', countedAt: '2027-01-12T10:00:00', countedQuantity: 5, soldQuantity: 2, movedQuantity: -4, remaining: 3 }],
  countedQuantity: 39, systemQuantity: 47, systemSource: 'predicted', difference: -8, isLarge: true,
  predictedQuantity: 47.5, predictedConfidence: 'credible', soldBefore: 2, soldAfter: 1, differenceAmount: -9.2,
}
const line: StocktakeLine = {
  lineGuid: 'GUID-L1', productCode: 'HB-INTERNAL-1', setCodeId: '', itemNumber: 'KI094402', barcode: '9300000000012', productName: '不锈钢保温杯',
  shelfQuantity: 12, boxQuantity: 24, boxCount: 1, countedAt: '2027-01-28T14:02:00', countedByName: 'Emma', isZeroFill: false, isInvalid: false, result,
}
const noData: StocktakeLine = {
  ...line, lineGuid: 'GUID-L2', productCode: 'HB-INTERNAL-2', setCodeId: 'GUID-S1', itemNumber: 'HB250-116', childItemNumber: 'HB250-116-02', shelfQuantity: 0, boxQuantity: 0, boxCount: 0, isZeroFill: true,
  result: { otherAreaQuantity: 0, otherAreas: [], countedQuantity: 0, systemSource: 'none', isLarge: false, soldBefore: 0, soldAfter: 0 },
}
const counted: StocktakeLine = {
  ...line, lineGuid: 'GUID-L3', itemNumber: 'MU072',
  result: { ...result, otherAreaQuantity: 0, otherAreas: [], systemQuantity: 39, systemSource: 'counted', systemCountedAt: '2027-01-12T10:00:00', difference: 0, isLarge: false, differenceAmount: undefined },
}
const detail: StocktakeCountDetail = { count: submitted, lines: [line, noData, counted], unclaimed: [] }

try {
  // ---- 盘点单列表 ----
  const counts = await savedXlsx((deps) => exportCounts({ store, filters: { areaGuid: 'GUID-A3', status: 'submitted', range: 30 }, today: TODAY, t, tr }, deps))
  assert.deepEqual([counts.count, counts.fileName], [3, '盘点单_1013 Orion_2027-01-28.xlsx'])
  assert.deepEqual(api.sent.map(({ query }) => query), [
    { storeCode: '1013', areaGuid: 'GUID-A3', status: 'submitted', from: '2026-12-30', page: '1', pageSize: '200' },
  ], '按正在看的筛选取')
  const [countSheet] = counts.sheets
  assert.deepEqual([countSheet.title, countSheet.note], ['盘点单 · 1013 Orion', '近 30 天 · 过道 3 · 已提交 · 共 3 条'])
  assert.deepEqual(countSheet.header, [
    '开始时间', '区域', '盘点人', '状态', '商品数', '一致', '盘盈商品数', '盘盈件数', '盘亏商品数', '盘亏件数',
    '原来没有库存数据', '差得多', '提交时间', '提交人', '作废时间', '作废人', '作废原因',
  ])
  assert.deepEqual(countSheet.rows, [
    ['2027-01-28 13:50', '过道 3', 'Emma', '已提交', 412, 380, 14, 46, 18, 57.5, 2, 6, '2027-01-28 14:45', 'Emma', null, null, null],
    ['2027-01-27 09:10', '过道 3', 'Tom', '进行中', 86, null, null, null, null, null, null, null, null, null, null, null, null],
    ['2027-01-28 13:50', '单品盘点', 'Emma', '已作废', 412, 380, 14, 46, 18, 57.5, 2, 6, '2027-01-28 14:45', 'Emma', '2027-01-28 16:02', 'Lisa', '货架还没理完'],
  ], '没提交的差异空着，不写成 0')
  assert.deepEqual([countSheet.formatOf(0, '盘盈件数'), countSheet.formatOf(0, '盘亏件数')], ['#,##0', '#,##0.##'])

  total = 201
  api.sent.length = 0
  const many = await savedXlsx((deps) => exportCounts({ store, filters: { range: 0 }, today: TODAY, t, tr }, deps))
  assert.deepEqual([many.count, many.sheets[0].note, api.sent.map(({ query }) => query.page)], [201, '不限日期 · 共 201 条', ['1', '2']], '超过一页接着取')
  total = 0
  assert.deepEqual(await savedXlsx((deps) => exportCounts({ store, filters: { range: 90 }, today: TODAY, t, tr }, deps)), { count: 0, fileName: null, sheets: [] })

  // ---- 一张单的明细 ----
  const exported = await savedXlsx((deps) => exportCountDetail({ store, detail, onlyLarge: false, today: TODAY, t, tr }, deps))
  assert.deepEqual([exported.count, exported.fileName], [3, '盘点明细_1013 Orion_过道 3_2027-01-28.xlsx'])
  const [sheet] = exported.sheets
  assert.deepEqual([sheet.title, sheet.note], ['盘点明细 · 1013 Orion · 过道 3 · 2027-01-28 13:50', '已提交 · 3 个商品'])
  assert.deepEqual(sheet.header, [
    '货号', '子项货号', '商品名称', '条码', '货架', '箱里件数', '箱数', '其它区域', '其它区域说明', '实盘库存',
    '盘点时系统', '系统数来源', '差异', '差异金额', '盘点时预测', '标记', '盘点时间', '盘点人',
  ])
  assert.deepEqual(sheet.rows[0], [
    'KI094402', null, '不锈钢保温杯', '9300000000012', 12, 24, 1, 3, '过道 6：01-12 盘到 5，之后卖了 2 · 其间另有 4 件进出没算进来，最好把那里也盘一下', 39,
    47, '预测 · 较可信', -8, -9.2, 47.5, '差得多', '2027-01-28 14:02', 'Emma',
  ])
  assert.deepEqual(sheet.rows[1], [
    'HB250-116', 'HB250-116-02', '不锈钢保温杯', '9300000000012', 0, 0, 0, 0, null, 0,
    null, '无库存数据', null, null, null, '没货，记 0', '2027-01-28 14:02', 'Emma',
  ], '原来没有库存数据的没得比，空着')
  assert.deepEqual(sheet.rows[2].slice(10, 15), [39, '实盘 01-12', 0, null, 47.5], '没录进货价的没有金额')
  assert.deepEqual(
    [sheet.formatOf(0, '盘点时系统'), sheet.formatOf(2, '盘点时系统'), sheet.formatOf(0, '盘点时预测'), sheet.formatOf(0, '差异金额')],
    ['"≈"#,##0', '#,##0', '"≈"#,##0.##', '$#,##0.00;-$#,##0.00'],
    '预测的数带「≈」，单元格里仍是数字',
  )
  assert.ok(!/GUID|INTERNAL/.test(JSON.stringify([exported, counts])), '不写内部编号')

  const large = await savedXlsx((deps) => exportCountDetail({ store, detail, onlyLarge: true, today: TODAY, t, tr }, deps))
  assert.deepEqual([large.count, large.sheets[0].note], [1, '已提交 · 只看差得多的 · 1 个商品'])

  // 没权限看金额：接口一个金额都不给，不能留一列空的、更不能写成 $0。
  const withoutAmount = { ...detail, lines: [{ ...line, result: { ...result, differenceAmount: undefined } }] }
  assert.ok(!(await savedXlsx((deps) => exportCountDetail({ store, detail: withoutAmount, onlyLarge: false, today: TODAY, t, tr }, deps))).sheets[0].header.includes('差异金额'))

  // 还在盘的：只有数量。
  const open = { count: counting, lines: [{ ...line, result: undefined }], unclaimed: [] }
  const openSheet = (await savedXlsx((deps) => exportCountDetail({ store, detail: open, onlyLarge: false, today: TODAY, t, tr }, deps))).sheets[0]
  assert.deepEqual(openSheet.header, ['货号', '子项货号', '商品名称', '条码', '货架', '箱里件数', '箱数', '标记', '盘点时间', '盘点人'])
  assert.equal(openSheet.note, '进行中 · 1 个商品')
  assert.equal((await savedXlsx((deps) => exportCountDetail({ store, detail: open, onlyLarge: true, today: TODAY, t, tr }, deps))).count, 0)
} finally {
  api.restore()
}

console.log('storeInventory stocktake/export.test: ok')

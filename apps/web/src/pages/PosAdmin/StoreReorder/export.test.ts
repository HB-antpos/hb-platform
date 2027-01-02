import assert from 'node:assert/strict'

import ExcelJS from 'exceljs'

import type { ReorderItem, ReorderOpportunity, ReorderSupplier } from '../../../types/storeReorder'
import zhStock from '../StoreInventory/stockMessages.zh.json'
import { exportReorderItems } from './export'
import zhPage from './messages.zh.json'

// 导出推荐表：一家供应商的，或者整家店的；改过的订货数量写进「本次订货」；预测的库存带「≈」但仍是数字；
// 库存没数的不写建议量；看不到进货价的没有进货价和金额两列；不写商品编码和供应商编码。
// 一家供应商的表带上「别店好卖」里已经加入订货的商品，和屏幕上的合计、复制的订货清单对得上。
// 文案用真实的中文消息：键不存在、占位符没传都会直接报错。

const TODAY = '2027-01-02'
const store = { storeCode: '9001', storeName: 'Test Store' }

function translator(messages: Record<string, unknown>) {
  return (key: string, params: Record<string, string | number> = {}): string => {
    const text = key.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], messages)
    assert.equal(typeof text, 'string', `缺少文案键 ${key}`)
    return (text as string).replace(/\{\{(\w+)\}\}/g, (_, name: string) => {
      assert.ok(name in params, `${key} 缺少参数 ${name}`)
      return String(params[name])
    })
  }
}
const tr = translator(zhPage.storeReorder)
const stockTr = translator(zhStock.storeInventory)

/** 存下「下载」的文件，再读回来看内容。 */
async function saved(run: (deps: { loadExcel: () => Promise<typeof ExcelJS>; download: (blob: Blob, fileName: string) => void }) => Promise<number>) {
  const files: { blob: Blob; fileName: string }[] = []
  const count = await run({ loadExcel: async () => ExcelJS, download: (blob, fileName) => files.push({ blob, fileName }) })
  if (files.length === 0) return { count, fileName: null, rows: [] as unknown[][], sheet: null }
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(await files[0].blob.arrayBuffer())
  const sheet = workbook.worksheets[0]
  const rows = Array.from({ length: sheet.rowCount }, (_, index) =>
    Array.from({ length: sheet.columnCount }, (__, column) => sheet.getRow(index + 1).getCell(column + 1).value))
  return { count, fileName: files[0].fileName, rows, sheet, sheetName: sheet.name }
}

function supplier(overrides: Partial<ReorderSupplier> & { supplierCode: string }): ReorderSupplier {
  return {
    isWarehouse: false,
    dueCount: 0,
    canWaitCount: 0,
    orderedCount: 0,
    noStockDataCount: 0,
    opportunityCount: 0,
    dueQuantity: 0,
    suggestedQuantity: 0,
    openPlacedOrderCount: 0,
    orderCycleDays: 14,
    leadTimeDays: 7,
    safetyDays: 7,
    coverDays: 28,
    hasStoreOverride: false,
    ...overrides,
  }
}
const acme = supplier({ supplierCode: 'SP-INTERNAL-1', supplierName: 'Acme / Supplies' })
const warehouse = supplier({ supplierCode: '200', supplierName: 'Internal warehouse name', isWarehouse: true })
const suppliers = [acme, warehouse]

const due: ReorderItem = {
  productCode: 'HB-INTERNAL-1',
  itemNumber: 'AB-100',
  barcode: '9300000000017',
  productName: '风铃',
  supplierCode: 'SP-INTERNAL-1',
  status: 'due',
  stockQuantity: 4,
  stockSource: 'predicted',
  stockConfidence: 'credible',
  childCount: 0,
  outOfStockChildCount: 0,
  sales28Days: 42,
  lastYearSales28Days: 35,
  recentDailySales: 1.5,
  lastYearDailySales: 1.25,
  yearOverYearRatio: 1.1,
  forecastDailySales: 1.44,
  coverDays: 28,
  daysOfCover: 2.8,
  onOrderQuantity: 0,
  targetQuantity: 40.32,
  minOrderQuantity: 6,
  suggestedQuantity: 42,
  purchasePrice: 2.5,
}
const wait: ReorderItem = {
  ...due,
  productCode: 'HB-INTERNAL-2',
  itemNumber: 'AB-200',
  barcode: null,
  productName: '彩笔',
  status: 'wait',
  stockQuantity: 30,
  stockSource: 'counted',
  stockConfidence: null,
  lastCountedAt: '2026-12-28T10:05:00',
  lastYearSales28Days: null,
  daysOfCover: 20.9,
  onOrderQuantity: 12,
  suggestedQuantity: 12,
  purchasePrice: 0.335,
}
const soldOut: ReorderItem = {
  ...due,
  productCode: 'HB-INTERNAL-3',
  itemNumber: 'AB-300',
  productName: '雨伞',
  supplierCode: '200',
  status: 'ordered',
  stockQuantity: 0,
  stockSource: 'accumulated',
  daysOfCover: 0,
  onOrderQuantity: 48,
  suggestedQuantity: 0,
  purchasePrice: null,
}
const noStock: ReorderItem = {
  ...due,
  productCode: 'HB-INTERNAL-4',
  itemNumber: 'AB-400',
  productName: '水壶',
  status: 'no-stock',
  stockQuantity: null,
  stockSource: 'none',
  stockConfidence: null,
  daysOfCover: null,
  suggestedQuantity: 0,
}

// ---- 一家供应商 ----
const one = await saved((deps) => exportReorderItems({
  store,
  supplier: acme,
  suppliers,
  items: [due, wait, noStock],
  // 可以等的那个改成订 24 个；库存没数的即使有改过的数量也不订。
  edits: { 'HB-INTERNAL-2': 24, 'HB-INTERNAL-4': 6 },
  calculatedAt: '2027-01-02T05:00:12',
  today: TODAY,
  canSeeCost: true,
  tr,
  stockTr,
}, deps))
assert.equal(one.count, 3)
assert.equal(one.fileName, '供应商订货推荐_9001 Test Store_Acme - Supplies_2027-01-02.xlsx', '名称里的斜杠不能进文件名')
assert.equal(one.sheetName, '订货推荐')
assert.equal(one.rows[0][0], '供应商订货推荐 · 9001 Test Store · Acme / Supplies')
assert.equal(one.rows[1][0], '2027-01-02 05:00 计算 · 共 3 个商品')
assert.deepEqual(one.rows[2], [
  '货号', '名称', '条码', '状态', '库存', '来源', '近 28 天销量', '去年同期往后 28 天', '预计日均', '还能卖（天）', '已订未到', '目标库存', '最小订货量',
  '建议订货', '本次订货', '进货价', '金额',
])
assert.deepEqual(one.rows[3], ['AB-100', '风铃', '9300000000017', '该订了', 4, '预测 · 较可信', 42, 35, 1.44, 2, 0, 40.32, 6, 42, 42, 2.5, 105])
assert.deepEqual(one.rows[4], ['AB-200', '彩笔', null, '可以等', 30, '实盘 12-28', 42, null, 1.44, 20, 12, 40.32, 6, 12, 24, 0.335, 8.04], '本次订货用改过的数量，金额跟着算')
assert.deepEqual(one.rows[5], ['AB-400', '水壶', '9300000000017', '库存没数', null, '无库存数据', 42, 35, 1.44, null, 0, 40.32, 6, null, null, 2.5, null], '库存没数的不写建议量、本次订货和金额')
assert.equal(one.sheet!.getCell(4, 5).numFmt, '"≈"#,##0', '预测的数带「≈」，单元格里仍是数字')
assert.equal(one.sheet!.getCell(5, 5).numFmt, '#,##0', '实数不带')
assert.equal(one.sheet!.getCell(4, 12).numFmt, '#,##0.##', '目标库存带小数的留小数')
assert.ok(!JSON.stringify(one.rows).includes('INTERNAL'), '不写商品编码和供应商编码')

// ---- 一家供应商：「别店好卖」里已经加入订货的跟在后面 ----
const added: ReorderOpportunity = {
  productCode: 'HB-INTERNAL-9',
  itemNumber: 'AB-900',
  barcode: '9300000000093',
  productName: '野餐垫',
  supplierCode: 'SP-INTERNAL-1',
  status: 'added',
  sellingStoreCount: 12,
  averageStoreSales28Days: 20,
  averageStoreDailySales: 0.71,
  storeScaleFactor: 1,
  coverDays: 28,
  minOrderQuantity: 6,
  firstOrderQuantity: 24,
  addedQuantity: 18,
  isNewProduct: false,
  purchasePrice: 3.2,
}
// 只是推荐、还没加入的不算这次订的；推荐表里已经有的商品（正常不会出现）只算推荐表那一行。
const notAdded: ReorderOpportunity = { ...added, productCode: 'HB-INTERNAL-10', itemNumber: 'AB-910', productName: '花盆', status: 'recommended', addedQuantity: null }
const duplicate: ReorderOpportunity = { ...added, productCode: 'HB-INTERNAL-1', itemNumber: 'AB-100' }
const withAdded = await saved((deps) => exportReorderItems({
  store,
  supplier: acme,
  suppliers,
  items: [due],
  opportunities: [added, notAdded, duplicate],
  edits: {},
  calculatedAt: '2027-01-02T05:00:12',
  today: TODAY,
  canSeeCost: true,
  tr,
  stockTr,
}, deps))
assert.equal(withAdded.count, 2)
assert.equal(withAdded.rows.length, 5, '没加入的、推荐表里已经有的都不另起一行')
assert.equal(withAdded.rows[1][0], '2027-01-02 05:00 计算 · 共 2 个商品 · 含别店好卖 1 个')
assert.deepEqual(
  withAdded.rows[4],
  ['AB-900', '野餐垫', '9300000000093', '别店好卖', null, null, null, null, null, null, null, null, 6, 24, 18, 3.2, 57.6],
  '本店没有这个商品：库存、销量那几列空着；建议量是首批建议，本次订货是加入时定的数，金额跟着算',
)
assert.ok(!JSON.stringify(withAdded.rows).includes('INTERNAL'))
// 推荐表是空的、只有加入订货的别店好卖：也能导出来。
const onlyAdded = await saved((deps) => exportReorderItems({
  store, supplier: acme, suppliers, items: [], opportunities: [added], edits: {}, calculatedAt: null, today: TODAY, canSeeCost: false, tr, stockTr,
}, deps))
assert.equal(onlyAdded.count, 1)
assert.deepEqual(onlyAdded.rows[3].slice(-3), [6, 24, 18], '看不到进货价的没有进货价和金额')
assert.equal(onlyAdded.rows[1][0], '共 1 个商品 · 含别店好卖 1 个')

// ---- 看不到进货价的账号 ----
const noCost = await saved((deps) => exportReorderItems({
  store, supplier: acme, suppliers, items: [due], edits: {}, calculatedAt: null, today: TODAY, canSeeCost: false, tr, stockTr,
}, deps))
assert.deepEqual(noCost.rows[2].slice(-2), ['建议订货', '本次订货'], '没有进货价和金额两列')
assert.equal(noCost.rows[3].length, 15)
assert.ok(!noCost.rows[3].includes(2.5) && !noCost.rows[3].includes(105))
assert.equal(noCost.rows[1][0], '共 1 个商品', '还没算过的不写计算时间')

// ---- 整家店：多一列供应商，写名称 ----
const all = await saved((deps) => exportReorderItems({
  store, suppliers, items: [due, soldOut], edits: {}, calculatedAt: '2027-01-02T05:00:12', today: TODAY, canSeeCost: true, tr, stockTr,
}, deps))
assert.equal(all.fileName, '供应商订货推荐_9001 Test Store_全部供应商_2027-01-02.xlsx')
assert.equal(all.rows[0][0], '供应商订货推荐 · 9001 Test Store · 全部供应商')
assert.equal(all.rows[1][0], '2027-01-02 05:00 计算 · 共 2 个商品 · 不含别店好卖里加入订货的商品', '整家店的表是推荐表，写明不含别店好卖里加入订货的')
assert.equal(all.rows[2][0], '供应商')
assert.deepEqual(all.rows.slice(3).map((row) => row[0]), ['Acme / Supplies', '仓库（中国货）'], '仓库的货不写内部的供应商名称')
assert.deepEqual(all.rows[4].slice(1), ['AB-300', '雨伞', '9300000000017', '已订够了', 0, '入库累计', 42, 35, 1.44, '没货', 48, 40.32, 6, 0, 0, null, null], '没货的写没货；没有进货价的金额留空')
assert.ok(!JSON.stringify(all.rows).includes('INTERNAL') && !JSON.stringify(all.rows).includes('Internal warehouse name'))

// ---- 没有数据：不生成文件 ----
const empty = await saved((deps) => exportReorderItems({
  store, supplier: acme, suppliers, items: [], edits: {}, calculatedAt: null, today: TODAY, canSeeCost: true, tr, stockTr,
}, deps))
assert.deepEqual([empty.count, empty.fileName], [0, null])

console.log('storeReorder export.test: ok')

import assert from 'node:assert/strict'

import ExcelJS from 'exceljs'

import type { ReceiptDocument, StockItem, StockSummary } from '../../../types/storeInventory'
import { exportReceipts, exportStocks } from './export'
import { DEFAULT_RECEIPT_FILTERS, DEFAULT_STOCK_FILTERS } from './logic'
import zhPage from './messages.zh.json'
import zhStock from './stockMessages.zh.json'

// 导出两张表：取完所有页、套装列出子项、预测的数带「≈」但仍是数字，不写商品编码和供应商编码。
// 文案用真实的中文消息：键不存在、占位符没传都会直接报错。

const TODAY = '2027-01-01'
const store = { storeCode: '1013', storeName: 'Orion' }

function tr(key: string, params: Record<string, string | number> = {}): string {
  const text = [zhPage, zhStock]
    .map((messages) => key.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], messages.storeInventory))
    .find((value) => typeof value === 'string') as string | undefined
  assert.ok(text, `缺少文案键 ${key}`)
  return text.replace(/\{\{(\w+)\}\}/g, (_, name: string) => {
    assert.ok(name in params, `${key} 缺少参数 ${name}`)
    return String(params[name])
  })
}

const requests: URL[] = []
let respond: (url: URL) => unknown = () => ({})
const originalFetch = globalThis.fetch
globalThis.fetch = (async (input: RequestInfo | URL) => {
  const url = new URL(String(input), 'http://localhost')
  requests.push(url)
  return new Response(JSON.stringify({ success: true, data: respond(url) }), { status: 200, headers: { 'content-type': 'application/json' } })
}) as typeof fetch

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
  return { count, fileName: files[0].fileName, rows, sheet }
}

const figures = { isOversold: false, unresolvedSalesQuantity: 0, salesToday: 0, sales28Days: 0, averageDailySales: 0 }
const plain: StockItem = {
  ...figures,
  productCode: 'HB-INTERNAL-1',
  itemNumber: 'MU072',
  barcode: '9412345678905',
  productName: '风铃',
  supplierCode: 'SP0001',
  supplierName: 'Brazco',
  source: 'predicted',
  confidence: 'credible',
  quantity: 16,
  sales28Days: 42,
  averageDailySales: 1.5,
  daysOfCover: 10.7,
  lastReceivedAt: '2026-12-20',
  lastReceivedQuantity: 24,
  barcodeCount: 3,
  outOfStockChildCount: 0,
  children: [],
}
const set: StockItem = {
  ...figures,
  productCode: 'HB-INTERNAL-2',
  itemNumber: 'KI093120',
  productName: '彩笔',
  supplierCode: '200',
  source: 'accumulated',
  quantity: 22,
  setQuantity: 11,
  unresolvedSalesQuantity: 2,
  lastReceivedAt: '2026-12-28T10:05:00',
  lastReceivedQuantity: 12,
  barcodeCount: 1,
  outOfStockChildCount: 1,
  children: [
    { ...figures, setCodeId: 'c1', itemNumber: 'KI093120-01', barcode: '9412345678912', isActive: true, source: 'accumulated', quantity: 22, lastReceivedQuantity: 12 },
    { ...figures, setCodeId: 'c2', itemNumber: 'KI093120-02', barcode: '9412345678929', isActive: true, source: 'accumulated', quantity: 0, isOversold: true },
  ],
}
const summary = {
  storeCode: '1013',
  salesSyncedAt: '2027-01-01T14:30:00',
  suppliers: [{ supplierCode: 'SP0001', supplierName: 'Brazco', productCount: 1 }],
} as unknown as StockSummary

try {
  // ---- 库存 ----
  respond = () => ({ storeCode: '1013', items: [plain, set], total: 2, page: 1, pageSize: 2000 })
  const stocks = await saved((deps) => exportStocks({
    store, filters: { ...DEFAULT_STOCK_FILTERS, supplierCode: 'SP0001', source: 'predicted', keyword: '风' }, summary, today: TODAY, tr,
  }, deps))
  assert.equal(stocks.count, 2)
  assert.equal(stocks.fileName, '分店库存_1013 Orion_2027-01-01.xlsx')
  assert.equal(requests.length, 1)
  assert.deepEqual(
    Object.fromEntries(requests[0].searchParams),
    { storeCode: '1013', supplierCode: 'SP0001', source: 'predicted', keyword: '风', sort: 'cover', descending: 'false', page: '1', pageSize: '2000' },
    '按正在看的筛选和排序取',
  )
  assert.equal(stocks.rows[0][0], '分店库存 · 1013 Orion')
  assert.equal(stocks.rows[1][0], '截至 2027-01-01 14:30 · Brazco · 预测 · 搜索：风 · 2 个商品')
  assert.deepEqual(stocks.rows[2], [
    '货号', '子项货号', '商品名称', '条码', '供应商', '当前库存', '来源', '说明', '最近入库', '入库数量', '近 28 天销量', '日均', '还能卖（天）',
  ])
  assert.deepEqual(stocks.rows[3], [
    'MU072', null, '风铃', '9412345678905', 'Brazco', 16, '预测 · 较可信', '3 个码共用一个库存', '2026-12-20', 24, 42, 1.5, 10,
  ])
  assert.deepEqual(stocks.rows[4], [
    'KI093120', null, '彩笔', null, '仓库', 22, '入库累计', '套装 2 个子项 · 2 件没分出子项', '2026-12-28', 12, 0, 0, null,
  ], '套装一行合计')
  assert.deepEqual(stocks.rows[5].slice(0, 6), ['KI093120', 'KI093120-01', '彩笔', '9412345678912', '仓库', 22], '页面上没点开也把子项列出来')
  assert.deepEqual([stocks.rows[6][1], stocks.rows[6][5], stocks.rows[6][7], stocks.rows[6][12]], ['KI093120-02', 0, '卖超', '没货'])
  assert.equal(stocks.sheet!.getCell(4, 6).numFmt, '"≈"#,##0', '预测的数带「≈」，单元格里仍是数字')
  assert.equal(stocks.sheet!.getCell(5, 6).numFmt, '#,##0', '实数不带')
  assert.equal(stocks.sheet!.getCell(5, 10).numFmt, '#,##0" 套"', '套装的入库数量写几套')
  assert.ok(!JSON.stringify(stocks.rows).includes('HB-INTERNAL'), '不写商品编码')
  assert.ok(!JSON.stringify(stocks.rows).includes('SP0001'), '不写供应商编码')

  // 没有库存数据的套装：接口不算各子项的销量，空着，不能写成 0。
  respond = () => ({
    items: [{
      ...set, source: 'none', quantity: undefined, sales28Days: 9, averageDailySales: 0.3, unresolvedSalesQuantity: 0,
      children: set.children.map((child) => ({ ...child, source: 'none', quantity: undefined, isOversold: false })),
    }],
    total: 1,
  })
  const noData = await saved((deps) => exportStocks({ store, filters: { ...DEFAULT_STOCK_FILTERS, source: 'none' }, summary, today: TODAY, tr }, deps))
  assert.deepEqual(noData.rows.slice(3).map((row) => [row[1], row[5], row[10], row[11]]), [
    [null, null, 9, 0.3], ['KI093120-01', null, null, null], ['KI093120-02', null, null, null],
  ])

  // 超过一页接着取；翻页时同一个商品换了位置，不重复写。
  requests.length = 0
  const many = Array.from({ length: 2001 }, (_, index) => ({ ...plain, productCode: `P${index}`, itemNumber: `N${index}` }))
  respond = (url) => (url.searchParams.get('page') === '1'
    ? { items: many.slice(0, 2000), total: 2001 }
    : { items: [many[1999], many[2000]], total: 2001 })
  const paged = await saved((deps) => exportStocks({ store, filters: DEFAULT_STOCK_FILTERS, summary, today: TODAY, tr }, deps))
  assert.deepEqual(requests.map((url) => url.searchParams.get('page')), ['1', '2'])
  assert.equal(paged.count, 2001)
  assert.equal(paged.rows.length, 3 + 2001)

  respond = () => ({ items: [], total: 0 })
  const none = await saved((deps) => exportStocks({ store, filters: DEFAULT_STOCK_FILTERS, summary: null, today: TODAY, tr }, deps))
  assert.deepEqual([none.count, none.fileName], [0, null], '没有数据就不生成文件')

  // ---- 入库单据 ----
  requests.length = 0
  const document: ReceiptDocument = {
    documentType: 'invoice',
    documentGuid: 'd1',
    documentNo: 'INV-1',
    supplierCode: 'SP0001',
    supplierName: 'Brazco',
    documentDate: '2026-12-30T00:00:00',
    status: 'partial',
    lineCount: 44,
    quantity: 576,
    unmatchedCount: 2,
    receivedLineCount: 42,
    receivedQuantity: 570.5,
    receivedAt: '2026-12-31T09:12:30',
    method: 'overdue',
    canReceive: true,
    canUndo: true,
  }
  respond = () => ({
    items: [
      document,
      {
        ...document, documentType: 'order', documentGuid: 'd2', documentNo: 'SO-2', supplierCode: undefined, supplierName: undefined, status: 'pending',
        receivedLineCount: 0, receivedQuantity: 0, receivedAt: undefined, method: undefined, undoneAt: '2026-12-31T16:40:00', undoReason: 'wrong-document',
      },
    ],
    total: 2,
  })
  const receipts = await saved((deps) => exportReceipts({ store, filters: { ...DEFAULT_RECEIPT_FILTERS, status: 'partial' }, today: TODAY, tr }, deps))
  assert.equal(receipts.fileName, '入库单据_1013 Orion_2027-01-01.xlsx')
  assert.deepEqual(Object.fromEntries(requests[0].searchParams), { storeCode: '1013', status: 'partial', from: '2026-12-03', page: '1', pageSize: '200' })
  assert.equal(receipts.rows[1][0], '近 30 天 · 部分入库 · 共 2 条')
  assert.deepEqual(receipts.rows[3], [
    '进货单', 'INV-1', 'Brazco', '2026-12-30', 44, 576, '部分入库', 42, 570.5, 2, '2026-12-31 09:12', '自动 · 超期没点', '系统', null,
  ], '自动入库的操作人写「系统」')
  assert.deepEqual(receipts.rows[4].slice(0, 3), ['仓库订单', 'SO-2', '仓库'])
  assert.deepEqual(receipts.rows[4].slice(10), [null, null, null, '2026-12-31 16:40 撤销过：点错单据'])
  assert.equal(receipts.sheet!.getCell(4, 9).numFmt, '#,##0.##', '带小数的才留小数')
} finally {
  globalThis.fetch = originalFetch
}

console.log('storeInventory export.test: ok')

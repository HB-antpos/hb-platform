import assert from 'node:assert/strict'

import ExcelJS from 'exceljs'

import type { AllocationItem, AllocationStore } from '../../../types/storeAllocation'
import { AllocationDraftStore } from './draftStore'
import { exportAllocation } from './export'
import zh from './storeAllocationMessages.zh.json'

// 导出：把正在看的筛选下的所有页取完，每个商品一行、每家店三列；预测的库存带「≈」但仍是数字；不写商品内部编码。
// 文案用真实的中文消息：键不存在、占位符没传都会直接报错。

const TODAY = '2027-01-01'

function t(key: string, params: Record<string, string | number> = {}): string {
  const text = key.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], zh)
  assert.ok(typeof text === 'string', `缺少文案键 ${key}`)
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

const stores: AllocationStore[] = [
  { storeCode: '1013', storeName: 'Orion', stockEnabled: true, isNewStore: false, stockDate: TODAY },
  { storeCode: '2001', storeName: 'Kotara', stockEnabled: false, isNewStore: false },
]
const first: AllocationItem = {
  productCode: 'HB-INTERNAL-1',
  itemNumber: 'KI091207',
  barcode: '9412345678905',
  productName: 'STORAGE BOX',
  minOrderQuantity: 12,
  arrival: { containerNumber: '*******8793', date: '2026-12-28', arrived: true, quantity: 960 },
  cells: [{ storeCode: '1013', source: 'predicted', quantity: 38.5, daysOfCover: 18.9, averageDailySales: 2 }],
}
const second: AllocationItem = {
  productCode: 'HB-INTERNAL-2',
  itemNumber: 'KI088417',
  productName: 'SPONGE',
  cells: [{ storeCode: '1013', source: 'counted', quantity: 14, averageDailySales: 0 }],
}

const filters = { categoryGuid: 'c1', arrival: 'days:30', keyword: 'KI', includePaused: false }

try {
  // 两页：第一页满 100 个，第二页 1 个；翻页期间同一个商品又出现一次，只算一个。
  const filler = Array.from({ length: 99 }, (_, index): AllocationItem => ({ productCode: `F${index}`, itemNumber: `F${index}`, cells: [] }))
  respond = (url) => (url.searchParams.get('page') === '1'
    ? { stores, items: [first, ...filler], total: 101, page: 1, pageSize: 100 }
    : { stores, items: [second, first], total: 101, page: 2, pageSize: 100 })
  const draft = new AllocationDraftStore()
  draft.set('HB-INTERNAL-1', '1013', 12)
  draft.set('HB-INTERNAL-1', '2001', 24)
  draft.set('HB-INTERNAL-2', '2001', 6)

  const file = await saved((deps) => exportAllocation({ filters, draft, today: TODAY, t }, deps))
  assert.equal(file.count, 101)
  assert.equal(file.fileName, '仓库配货_2027-01-01.xlsx')
  assert.deepEqual(requests.map((url) => [url.pathname, url.searchParams.get('page'), url.searchParams.get('pageSize')]), [
    ['/api/react/v1/store-allocation/matrix', '1', '100'],
    ['/api/react/v1/store-allocation/matrix', '2', '100'],
  ])
  // 带着页面上的筛选去取。
  assert.deepEqual(
    ['categoryGuid', 'arrivedWithinDays', 'keyword', 'includePaused'].map((name) => requests[0].searchParams.get(name)),
    ['c1', '30', 'KI', null],
  )

  const [title, , header, firstRow] = file.rows
  assert.equal(title[0], '仓库配货')
  assert.deepEqual(header, [
    '货号', '条码', '名称', '到仓日期', '到仓数量', '最小订货量',
    '1013 Orion 库存', '1013 Orion 可卖天数', '1013 Orion 配货',
    '2001 Kotara 库存', '2001 Kotara 可卖天数', '2001 Kotara 配货',
    '配货合计',
  ])
  // 库存是数字（能求和），预测的靠格式带「≈」；可卖天数往下取整；没有数据的店留空。
  assert.deepEqual(firstRow, ['KI091207', '9412345678905', 'STORAGE BOX', '2026-12-28', 960, 12, 38.5, 18, 12, null, null, 24, 36])
  assert.equal(file.sheet!.getRow(4).getCell(7).numFmt, '"≈"#,##0.##')
  const secondRow = file.rows[file.rows.length - 1]
  assert.deepEqual(secondRow, ['KI088417', null, 'SPONGE', null, null, null, 14, null, null, null, null, 6, 6])
  assert.equal(file.sheet!.getRow(file.rows.length).getCell(7).numFmt, '#,##0', '实盘的整数不带「≈」、不留小数点')
  assert.equal(file.rows.length, 3 + 101, '标题、说明、表头，再加每个商品一行')
  // 内部商品编码、货柜编号都不写进文件。
  const text = JSON.stringify(file.rows)
  assert.ok(!text.includes('HB-INTERNAL') && !text.includes('8793'))

  // 没有商品：不生成文件。
  requests.length = 0
  respond = () => ({ stores, items: [], total: 0, page: 1, pageSize: 100 })
  const empty = await saved((deps) => exportAllocation({ filters, draft, today: TODAY, t }, deps))
  assert.deepEqual([empty.count, empty.fileName, requests.length], [0, null, 1])

  console.log('storeAllocation export.test: ok')
} finally {
  globalThis.fetch = originalFetch
}

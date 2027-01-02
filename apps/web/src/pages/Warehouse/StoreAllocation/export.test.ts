import assert from 'node:assert/strict'

import ExcelJS from 'exceljs'

import type { AllocationItem, AllocationStore, AllocationSuggestions } from '../../../types/storeAllocation'
import { AllocationDraftStore } from './draftStore'
import { exportAllocation, type AllocationExportResult } from './export'
import zh from './storeAllocationMessages.zh.json'

// 导出：把正在看的筛选下的所有页取完，每个商品一行、每家店四列（库存、可卖天数、建议、配货）；
// 预测的库存带「≈」但仍是数字；不写商品内部编码，也不带任何价格。
// 建议量：页面上这一页的直接用页面手上那一份（和页面上看到的是同一次取的），别的页导出时现取；取不到不挡导出。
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

interface Captured { method: string; path: string; page: string | null; pageSize: string | null; codes?: string[]; url: URL }
const requests: Captured[] = []
let respond: (request: Captured) => unknown = () => ({})
/** 建议量接口的第几次调用失败（从 1 数，重取的那一次也算一次）；默认都不失败 */
let suggestionFails: (call: number) => boolean = () => false
const originalFetch = globalThis.fetch
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), 'http://localhost')
  const body = init?.body ? (JSON.parse(String(init.body)) as { productCodes?: string[] }) : undefined
  const captured: Captured = {
    method: init?.method ?? 'GET',
    path: url.pathname.replace('/api/react/v1/store-allocation/', ''),
    page: url.searchParams.get('page'),
    pageSize: url.searchParams.get('pageSize'),
    codes: body?.productCodes,
    url,
  }
  requests.push(captured)
  const suggestionCalls = requests.filter((request) => request.path === 'matrix/suggestions').length
  if (captured.path === 'matrix/suggestions' && suggestionFails(suggestionCalls)) {
    return new Response(JSON.stringify({ success: false, message: '算不出来' }), { status: 500, headers: { 'content-type': 'application/json' } })
  }
  return new Response(JSON.stringify({ success: true, data: respond(captured) }), { status: 200, headers: { 'content-type': 'application/json' } })
}) as typeof fetch

/** 存下「下载」的文件，再读回来看内容。 */
async function saved(run: (deps: { loadExcel: () => Promise<typeof ExcelJS>; download: (blob: Blob, fileName: string) => void }) => Promise<AllocationExportResult>) {
  const files: { blob: Blob; fileName: string }[] = []
  const result = await run({ loadExcel: async () => ExcelJS, download: (blob, fileName) => files.push({ blob, fileName }) })
  if (files.length === 0) return { result, fileName: null, rows: [] as unknown[][], sheet: null }
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(await files[0].blob.arrayBuffer())
  const sheet = workbook.worksheets[0]
  const rows = Array.from({ length: sheet.rowCount }, (_, index) =>
    Array.from({ length: sheet.columnCount }, (__, column) => sheet.getRow(index + 1).getCell(column + 1).value))
  return { result, fileName: files[0].fileName, rows, sheet }
}

const stores: AllocationStore[] = [
  { storeCode: '1013', storeName: 'Orion', stockEnabled: true, isNewStore: false, stockDate: TODAY },
  { storeCode: '1020', storeName: 'Tuggerah', stockEnabled: true, isNewStore: false, stockDate: TODAY },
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
// 两页：第一页满 100 个，第二页 1 个；翻页期间同一个商品又出现一次，只算一个。
const filler = Array.from({ length: 99 }, (_, index): AllocationItem => ({ productCode: `F${index}`, itemNumber: `F${index}`, cells: [] }))
const matrixPage = (request: Captured) => (request.page === '1'
  ? { stores, items: [first, ...filler], total: 101, page: 1, pageSize: 100 }
  : { stores, items: [second, first], total: 101, page: 2, pageSize: 100 })

const cover = (storeCode: string) => ({ storeCode, orderCycleDays: 14, leadTimeDays: 7, safetyDays: 7, coverDays: 28 })
/** 页面上这一页已经取到的建议量：这一页有第一个商品和 F0。 */
const onPage: AllocationSuggestions = {
  stores: [cover('1013'), cover('1020')],
  // 生效的最小订货量和仓库档案里的不一样：建议量是按生效的取整的。
  products: [{ productCode: 'HB-INTERNAL-1', minOrderQuantity: 24 }],
  suggestions: [
    { productCode: 'HB-INTERNAL-1', storeCode: '1013', quantity: 48, forecastDailySales: 3.1, onOrderQuantity: 12 },
    // 这家店没有这个商品、别的店好卖：首批量。
    { productCode: 'HB-INTERNAL-1', storeCode: '1020', quantity: 36, sellsElsewhere: true, sellingStoreCount: 8, averageStoreSales28Days: 42 },
  ],
}
/** 别的页导出时现取到的。 */
const fetched: AllocationSuggestions = {
  stores: [cover('1013'), cover('1020')],
  // 接口给回来的编码大小写可能不同；生效值是 1、档案里又没填的等于没有要求。
  products: [{ productCode: 'hb-internal-2', minOrderQuantity: 1 }],
  suggestions: [
    // 标着别店好卖，可是导出时这一格已经有库存了：以库存为准，不带首批的记号。
    { productCode: 'hb-internal-2', storeCode: '1013', quantity: 12, sellsElsewhere: true },
    // 不用配，只是有货在路上。
    { productCode: 'HB-INTERNAL-2', storeCode: '1020', quantity: 0, onOrderQuantity: 6 },
    // 页面上那一页的商品，这里又给了一个不一样的数：不能用，页面上那一份说了算。
    { productCode: 'HB-INTERNAL-1', storeCode: '1013', quantity: 999 },
  ],
}

const filters = { categoryGuid: 'c1', arrival: 'days:30', keyword: 'KI', includePaused: false }
const HEADER = [
  '货号', '条码', '名称', '到仓日期', '到仓数量', '最小订货量',
  '1013 Orion 库存', '1013 Orion 可卖天数', '1013 Orion 建议', '1013 Orion 配货',
  '1020 Tuggerah 库存', '1020 Tuggerah 可卖天数', '1020 Tuggerah 建议', '1020 Tuggerah 配货',
  '2001 Kotara 库存', '2001 Kotara 可卖天数', '2001 Kotara 建议', '2001 Kotara 配货',
  '建议合计', '配货合计',
]
const suggestionCalls = () => requests.filter((request) => request.path === 'matrix/suggestions')

try {
  const draft = new AllocationDraftStore()
  draft.set('HB-INTERNAL-1', '1013', 12)
  draft.set('HB-INTERNAL-1', '2001', 24)
  draft.set('HB-INTERNAL-2', '2001', 6)

  // ---- 页面上这一页的建议量已经到了 ----
  respond = (request) => (request.path === 'matrix' ? matrixPage(request) : fetched)
  const file = await saved((deps) => exportAllocation({
    filters, draft, today: TODAY, t, loaded: { productCodes: ['hb-internal-1 ', 'F0'], data: onPage },
  }, deps))
  assert.deepEqual(file.result, { count: 101, missingSuggestions: 0 })
  assert.equal(file.fileName, '仓库配货_2027-01-01.xlsx')
  assert.deepEqual(requests.map((request) => [request.method, request.path, request.page, request.pageSize]), [
    ['GET', 'matrix', '1', '100'],
    ['GET', 'matrix', '2', '100'],
    ['POST', 'matrix/suggestions', null, null],
  ])
  // 带着页面上的筛选去取。
  assert.deepEqual(
    ['categoryGuid', 'arrivedWithinDays', 'keyword', 'includePaused'].map((name) => requests[0].url.searchParams.get(name)),
    ['c1', '30', 'KI', null],
  )
  // 页面上那一页的商品不再去取（编码不分大小写、不看首尾空白）：文件里的数和页面上看到的是同一次取的。
  assert.deepEqual(suggestionCalls()[0].codes, [...filler.slice(1).map((item) => item.productCode), 'HB-INTERNAL-2'])

  const [title, note, header, firstRow] = file.rows
  assert.equal(title[0], '仓库配货')
  assert.ok(String(note[0]).includes('建议量') && String(note[0]).includes('*'), '说明里要讲清建议量是什么、带 * 的是什么')
  assert.deepEqual(header, HEADER)
  assert.ok(!/价|金额|成本|price|cost|amount/i.test(header.join('|')), '导出不带任何价格：看不到进货价的账号导出来的和别人一样')
  // 库存是数字（能求和），预测的靠格式带「≈」；可卖天数往下取整；没有数据的店留空。
  // 最小订货量写生效的那个（24），不是仓库档案里的（12）：建议量是按它取整的，和页面上「仓库参考」那一列一样。
  assert.deepEqual(firstRow, [
    'KI091207', '9412345678905', 'STORAGE BOX', '2026-12-28', 960, 24,
    38.5, 18, 48, 12,
    null, null, 36, null,
    null, null, null, 24,
    84, 36,
  ])
  assert.equal(file.sheet!.getRow(4).getCell(7).numFmt, '"≈"#,##0.##')
  assert.equal(file.sheet!.getRow(4).getCell(9).numFmt, '#,##0')
  assert.equal(file.sheet!.getRow(4).getCell(13).numFmt, '#,##0"*"', '这家店没有这个商品、别店好卖的首批量带 *，仍是数字')
  const lastRow = file.rows.length
  // 建议量是 0（只是有货在路上）的留空；生效的最小订货量是 1、档案里没填的不写。
  assert.deepEqual(file.rows[lastRow - 1], [
    'KI088417', null, 'SPONGE', null, null, null,
    14, null, 12, null,
    null, null, null, null,
    null, null, null, 6,
    12, 6,
  ])
  assert.equal(file.sheet!.getRow(lastRow).getCell(7).numFmt, '#,##0', '实盘的整数不带「≈」、不留小数点')
  assert.equal(file.sheet!.getRow(lastRow).getCell(9).numFmt, '#,##0', '这一格导出时已经有库存：不带首批的记号')
  assert.equal(file.rows.length, 3 + 101, '标题、说明、表头，再加每个商品一行')
  // 内部商品编码、货柜编号都不写进文件。
  const text = JSON.stringify(file.rows)
  assert.ok(!text.includes('HB-INTERNAL') && !text.includes('8793') && !text.includes('999'))

  // ---- 页面上的建议量还没到（还在算、没取到）：全部导出时现取，一次最多 100 个商品 ----
  requests.length = 0
  const unloaded = await saved((deps) => exportAllocation({ filters, draft, today: TODAY, t, loaded: null }, deps))
  assert.deepEqual(unloaded.result, { count: 101, missingSuggestions: 0 })
  assert.deepEqual(suggestionCalls().map((request) => request.codes?.length), [100, 1])
  assert.deepEqual(suggestionCalls()[1].codes, ['HB-INTERNAL-2'])
  assert.equal(unloaded.rows[3][8], 999, '页面上没有数的时候，用导出时取到的')

  // ---- 某一批偶然没取到（网络抖动、网关超时）：原样再取一次，取到了就和没出过事一样 ----
  // 几十批里偶然有一批失败，不该让后面所有商品都写「没取到」。
  requests.length = 0
  suggestionFails = (call) => call === 2
  const retried = await saved((deps) => exportAllocation({ filters, draft, today: TODAY, t, loaded: null }, deps))
  assert.deepEqual(retried.result, { count: 101, missingSuggestions: 0 })
  assert.deepEqual(suggestionCalls().map((request) => request.codes?.length), [100, 1, 1], '第 2 批失败后只多取了一次')
  assert.deepEqual(suggestionCalls()[2].codes, suggestionCalls()[1].codes, '重取的是同一批')
  assert.equal(retried.rows[0][0], '仓库配货')
  assert.deepEqual(retried.rows[retried.rows.length - 1].slice(6, 10).concat(retried.rows[retried.rows.length - 1].slice(18)), [14, null, 12, null, 12, 6])

  // ---- 建议量取不到（再取一次还是不行）：不挡导出，库存和配货量照常；文件最上面写明有多少个商品的建议量没取到 ----
  requests.length = 0
  suggestionFails = (call) => call >= 2
  const partial = await saved((deps) => exportAllocation({ filters, draft, today: TODAY, t, loaded: null }, deps))
  assert.deepEqual(partial.result, { count: 101, missingSuggestions: 1 })
  assert.equal(suggestionCalls().length, 3, '第 1 批、第 2 批、第 2 批再取一次')
  assert.equal(partial.rows.length, 3 + 101)
  assert.equal(partial.rows[0][0], '仓库配货（有 1 个商品的建议量没取到，「建议合计」那一列写着「没取到」，不代表不用配）')
  assert.deepEqual(partial.rows[partial.rows.length - 1].slice(6, 10), [14, null, null, null], '没取到的商品建议列留空，库存照常')
  // 哪几个没取到要分得出来：空着的建议列既可能是「不用配」也可能是「没取到」，所以在「建议合计」那一列写明。
  assert.deepEqual(partial.rows[partial.rows.length - 1].slice(18), ['没取到', 6])
  assert.deepEqual(partial.rows[3].slice(8, 9).concat(partial.rows[3].slice(18)), [999, 999, 36], '取到了的那一批照常写')
  assert.equal(partial.rows[4][18], null, '取到了、只是不用配的商品，合计照旧空着')

  // 一批连着两次都没取到，后面的不再一批一批去试（每一批都可能要等到超时）。
  requests.length = 0
  suggestionFails = () => true
  const none = await saved((deps) => exportAllocation({ filters, draft, today: TODAY, t, loaded: null }, deps))
  assert.deepEqual(none.result, { count: 101, missingSuggestions: 101 })
  assert.deepEqual(suggestionCalls().map((request) => request.codes?.length), [100, 100], '只试了第 1 批两次，第 2 批没有去取')
  assert.deepEqual(none.rows[3].slice(5, 10), [12, 38.5, 18, null, 12], '建议量没取到：最小订货量写仓库档案里的，配货量照常')
  assert.ok(none.rows.slice(3).every((row) => row[18] === '没取到'))
  // 页面上那一页的不受影响：用的是页面手上那一份，本来就不用取。
  requests.length = 0
  const pageOnly = await saved((deps) => exportAllocation({
    filters, draft, today: TODAY, t, loaded: { productCodes: ['HB-INTERNAL-1'], data: onPage },
  }, deps))
  assert.deepEqual(pageOnly.result, { count: 101, missingSuggestions: 100 })
  assert.deepEqual(pageOnly.rows[3].slice(5, 10), [24, 38.5, 18, 48, 12])
  assert.deepEqual([pageOnly.rows[3][18], pageOnly.rows[4][18]], [84, '没取到'])
  suggestionFails = () => false

  // ---- 没有商品：不生成文件，也不去取建议量 ----
  requests.length = 0
  respond = () => ({ stores, items: [], total: 0, page: 1, pageSize: 100 })
  const empty = await saved((deps) => exportAllocation({ filters, draft, today: TODAY, t, loaded: null }, deps))
  assert.deepEqual([empty.result, empty.fileName, requests.length], [{ count: 0, missingSuggestions: 0 }, null, 1])

  console.log('storeAllocation export.test: ok')
} finally {
  globalThis.fetch = originalFetch
}

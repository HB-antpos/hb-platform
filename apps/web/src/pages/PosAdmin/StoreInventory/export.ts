import { getReceipts, getStocks, RECEIPT_PAGE_LIMIT, STOCK_PAGE_LIMIT } from '../../../services/storeInventoryService'
import type { ReceiptDocument, StockSummary, StoreInventorySetting } from '../../../types/storeInventory'
import { exportXlsxTable, type XlsxColumn, type XlsxDeps } from '../../../utils/xlsxTable'
import {
  documentTypeLabel,
  methodLabel,
  receiptStatusLabel,
  sourceFilterLabel,
  sourceLabel,
  stockStatusLabel,
  structureLabel,
  supplierLabel,
  undoReasonLabel,
} from './labels'
import {
  APPROX,
  buildStockRows,
  coverOf,
  formatQuantity,
  toReceiptListQuery,
  type ReceiptFilters,
  type StockFilters,
  type StockRow,
} from './logic'
import type { Tr } from './text'

/**
 * 导出当前页签：按正在看的筛选和排序把所有页取完，写成 xlsx。返回导出了几个，0 = 没有数据、没有生成文件。
 * 商品写货号和名称、供应商写名称，不带内部编码；也不带进货价。
 */

export type ExportStore = Pick<StoreInventorySetting, 'storeCode' | 'storeName'>

/** 翻页期间后台可能刚好更新了库存，同一个商品会换到别的页：按编号去重。 */
export async function fetchAll<T>(
  pageSize: number,
  load: (page: number) => Promise<{ items: T[]; total: number }>,
  keyOf: (item: T) => string,
): Promise<T[]> {
  const found = new Map<string, T>()
  for (let page = 1; ; page += 1) {
    const { items, total } = await load(page)
    for (const item of items) found.set(keyOf(item), item)
    if (items.length < pageSize || page * pageSize >= total) return [...found.values()]
  }
}

export function joined(parts: (string | null | undefined | false)[]): string {
  return parts.filter(Boolean).join(' · ')
}

/** 2027-01-01T14:30:00 → 2027-01-01 14:30 */
export function minuteOf(value: string | undefined): string | undefined {
  return value?.slice(0, 16).replace('T', ' ')
}

/** 整数不留小数点；带小数的最多两位。 */
export function countFormat(value: number | undefined): string {
  return value === undefined || Number.isInteger(value) ? '#,##0' : '#,##0.##'
}

export async function exportStocks({ store, filters, summary, today, tr }: {
  store: ExportStore
  filters: StockFilters
  summary: StockSummary | null
  today: string
  tr: Tr
}, deps?: Partial<XlsxDeps>): Promise<number> {
  const { storeCode, storeName } = store
  const items = await fetchAll(
    STOCK_PAGE_LIMIT,
    (page) => getStocks({ storeCode, ...filters, page, pageSize: STOCK_PAGE_LIMIT }),
    (item) => item.productCode,
  )
  if (items.length === 0) return 0

  const figuresOf = ({ item, child }: StockRow) => child ?? item
  const isSetRow = ({ item, child }: StockRow) => !child && item.children.length > 0
  // 没有库存数据的套装，接口不算各子项的销量，给的 0 不是真的没卖。
  const salesOf = (row: StockRow) => (row.child?.source === 'none' ? null : figuresOf(row))
  const columns: XlsxColumn<StockRow>[] = [
    { title: tr('export.columns.itemNumber'), width: 16, value: ({ item }) => item.itemNumber },
    { title: tr('export.columns.childItemNumber'), width: 18, value: ({ child }) => child?.itemNumber },
    { title: tr('export.columns.name'), width: 40, value: ({ item }) => item.productName },
    { title: tr('export.columns.barcode'), width: 17, value: (row) => figuresOf(row).barcode },
    { title: tr('stocks.columns.supplier'), width: 24, value: ({ item }) => supplierLabel(item.supplierCode, item.supplierName, tr) },
    {
      title: tr('stocks.columns.quantity'),
      width: 12,
      value: (row) => figuresOf(row).quantity,
      // 预测的数在表格里也带「≈」，但单元格存的还是数字，能求和、能排序。
      format: (row) => {
        const { source, quantity } = figuresOf(row)
        return source === 'predicted' ? `"${APPROX}"${countFormat(quantity)}` : countFormat(quantity)
      },
    },
    { title: tr('stocks.columns.source'), width: 18, value: (row) => sourceLabel(figuresOf(row), today, tr) },
    {
      title: tr('export.columns.structure'),
      width: 34,
      value: (row) => {
        const { isOversold, unresolvedSalesQuantity } = figuresOf(row)
        return joined([
          row.child ? null : structureLabel(row.item, tr),
          isOversold && tr('source.oversold'),
          unresolvedSalesQuantity !== 0 && tr('stocks.unresolved', { quantity: formatQuantity(unresolvedSalesQuantity) }),
        ])
      },
    },
    { title: tr('stocks.columns.received'), width: 13, value: (row) => figuresOf(row).lastReceivedAt?.slice(0, 10) },
    {
      title: tr('export.columns.receivedQuantity'),
      width: 12,
      value: (row) => figuresOf(row).lastReceivedQuantity,
      format: (row) => {
        const quantity = figuresOf(row).lastReceivedQuantity
        const format = countFormat(quantity)
        return isSetRow(row) ? `${format}" ${tr('receive.sets', { count: quantity ?? 0 })}"` : format
      },
    },
    { title: tr('stocks.columns.sales'), width: 15, value: (row) => salesOf(row)?.sales28Days, format: (row) => countFormat(figuresOf(row).sales28Days) },
    { title: tr('stocks.columns.average'), width: 9, value: (row) => salesOf(row)?.averageDailySales, format: '0.0#' },
    {
      title: tr('export.columns.coverDays'),
      width: 13,
      value: (row) => {
        const cover = coverOf(figuresOf(row))
        return cover.kind === 'days' ? cover.days : cover.kind === 'out' ? tr('cover.out') : null
      },
      format: '#,##0',
    },
  ]

  const supplier = summary?.suppliers.find((option) => option.supplierCode === filters.supplierCode)
  await exportXlsxTable(`${tr('title')}_${storeCode} ${storeName}_${today}.xlsx`, {
    sheetName: tr('tabs.stocks'),
    title: joined([tr('title'), `${storeCode} ${storeName}`]),
    note: joined([
      summary?.salesSyncedAt && tr('export.asOf', { time: minuteOf(summary.salesSyncedAt)! }),
      filters.supplierCode ? supplierLabel(filters.supplierCode, supplier?.supplierName, tr) : tr('stocks.supplierAll'),
      filters.source && sourceFilterLabel(filters.source, tr),
      filters.status && stockStatusLabel(filters.status, tr),
      filters.keyword && tr('export.keyword', { keyword: filters.keyword }),
      tr('stocks.total', { count: items.length, total: formatQuantity(items.length) }),
    ]),
    columns,
    // 套装不管页面上点开没有，都把子项列出来。
    rows: buildStockRows(items, new Set(items.map((item) => item.productCode))),
    isSubRow: (row) => row.child !== undefined,
  }, deps)
  return items.length
}

export async function exportReceipts({ store, filters, today, tr }: {
  store: ExportStore
  filters: ReceiptFilters
  today: string
  tr: Tr
}, deps?: Partial<XlsxDeps>): Promise<number> {
  const { storeCode, storeName } = store
  const query = toReceiptListQuery(storeCode, filters, today)
  const documents = await fetchAll(
    RECEIPT_PAGE_LIMIT,
    (page) => getReceipts({ ...query, page, pageSize: RECEIPT_PAGE_LIMIT }),
    (document) => document.documentGuid,
  )
  if (documents.length === 0) return 0

  const columns: XlsxColumn<ReceiptDocument>[] = [
    { title: tr('receipts.columns.type'), width: 12, value: ({ documentType }) => documentTypeLabel(documentType, tr) },
    { title: tr('receipts.columns.no'), width: 22, value: ({ documentNo }) => documentNo },
    {
      title: tr('receipts.columns.supplier'),
      width: 26,
      value: ({ documentType, supplierCode, supplierName }) =>
        (documentType === 'order' ? tr('supplier.warehouse') : supplierLabel(supplierCode, supplierName, tr)),
    },
    { title: tr('receipts.columns.date'), width: 13, value: ({ documentDate }) => documentDate.slice(0, 10) },
    { title: tr('export.columns.lines'), width: 9, value: ({ lineCount }) => lineCount, format: '#,##0' },
    { title: tr('export.columns.pieces'), width: 11, value: ({ quantity }) => quantity, format: ({ quantity }) => countFormat(quantity) },
    { title: tr('receipts.columns.status'), width: 13, value: ({ status }) => receiptStatusLabel(status, tr) },
    { title: tr('export.columns.receivedLines'), width: 13, value: ({ receivedLineCount }) => receivedLineCount, format: '#,##0' },
    {
      title: tr('export.columns.receivedPieces'),
      width: 13,
      value: ({ receivedQuantity }) => receivedQuantity,
      format: ({ receivedQuantity }) => countFormat(receivedQuantity),
    },
    { title: tr('export.columns.unmatched'), width: 20, value: ({ unmatchedCount }) => unmatchedCount, format: '#,##0' },
    { title: tr('receipts.columns.receivedAt'), width: 18, value: ({ receivedAt }) => minuteOf(receivedAt) },
    { title: tr('receipts.columns.method'), width: 18, value: ({ method }) => method && methodLabel(method, tr) },
    { title: tr('receipts.columns.operator'), width: 18, value: ({ receivedAt, operatorName }) => receivedAt && (operatorName ?? tr('system')) },
    {
      title: tr('export.columns.undone'),
      width: 34,
      value: ({ undoneAt, undoReason }) => undoneAt && undoReason
        && tr('receipts.undone', { time: minuteOf(undoneAt)!, reason: undoReasonLabel(undoReason, tr) }),
    },
  ]
  await exportXlsxTable(`${tr('tabs.receipts')}_${storeCode} ${storeName}_${today}.xlsx`, {
    sheetName: tr('tabs.receipts'),
    title: joined([tr('tabs.receipts'), `${storeCode} ${storeName}`]),
    note: joined([
      filters.range === 0 ? tr('receipts.rangeAll') : tr('receipts.rangeDays', { days: filters.range }),
      filters.documentType && documentTypeLabel(filters.documentType, tr),
      filters.status && receiptStatusLabel(filters.status, tr),
      filters.keyword && tr('export.keyword', { keyword: filters.keyword }),
      tr('pagination.total', { total: formatQuantity(documents.length) }),
    ]),
    columns,
    rows: documents,
  }, deps)
  return documents.length
}

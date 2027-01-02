import type { ReorderItem, ReorderOpportunity, ReorderSupplier } from '../../../types/storeReorder'
import { exportXlsxTable, type XlsxColumn, type XlsxDeps } from '../../../utils/xlsxTable'
import { sourceLabel } from '../StoreInventory/labels'
import { APPROX, formatQuantity } from '../StoreInventory/logic'
import type { Tr as StockTr } from '../StoreInventory/stockText'
import { buildOrderLines, quantityOf, round2, type QuantityEdits } from './logic'
import { statusLabel, supplierTitle } from './parts'
import type { Tr } from './text'

/** 表里的一行：推荐表里的商品，或者「别店好卖」里已经加入订货的商品（本店没有，库存、销量那几列空着）。 */
type ExportRow =
  | { kind: 'item'; item: ReorderItem }
  | { kind: 'opportunity'; opportunity: ReorderOpportunity }

/** 整数不留小数点；带小数的最多两位。 */
function countFormat(value: number | null | undefined): string {
  return typeof value !== 'number' || Number.isInteger(value) ? '#,##0' : '#,##0.##'
}

function joined(parts: (string | null | undefined | false)[]): string {
  return parts.filter(Boolean).join(' · ')
}

/** 表头文案里的换行是给网页上两行的表头用的（近 28 天／销量），写进 Excel 要去掉；该留的空格在换行前面，去掉换行正好读得通。 */
function oneLine(text: string): string {
  return text.replace(/\n/g, '')
}

/** 2027-01-02T05:00:12 → 2027-01-02 05:00 */
function minuteOf(value: string): string {
  return value.slice(0, 16).replace('T', ' ')
}

/**
 * 把推荐表导出成 xlsx：一家供应商的，或者整家店所有供应商的。返回导出了几行，0 = 没有数据、没有生成文件。
 * 商品写货号和名称、供应商写名称，不带内部编码；进货价和金额只有看得到进货价的账号才有这两列。
 * 只导一家澳洲供应商时，「别店好卖」里已经加入订货的商品跟在后面，这样「本次订货」和屏幕上的合计、复制出去的订货清单对得上。
 */
export async function exportReorderItems({
  store,
  supplier,
  suppliers,
  items,
  opportunities = [],
  edits,
  calculatedAt,
  today,
  canSeeCost,
  tr,
  stockTr,
}: {
  store: { storeCode: string; storeName: string }
  /** 只导这一家；不传 = 整家店，表里多一列供应商 */
  supplier?: ReorderSupplier
  /** 查供应商名称用 */
  suppliers: readonly ReorderSupplier[]
  items: readonly ReorderItem[]
  /** 这家供应商的「别店好卖」：已经加入订货的跟在推荐表后面。整家店一起导、仓库的货（当时就进了购物车）不传。 */
  opportunities?: readonly ReorderOpportunity[]
  /** 页面上改过的订货数量 */
  edits: QuantityEdits
  calculatedAt?: string | null
  today: string
  canSeeCost: boolean
  tr: Tr
  stockTr: StockTr
}, deps?: Partial<XlsxDeps>): Promise<number> {
  // 「别店好卖」里哪些算进这次的订货，和屏幕上的合计、复制的订货清单用同一个口径挑。
  const addedCodes = new Set(
    buildOrderLines(items, edits, opportunities).filter((line) => line.isOpportunity).map((line) => line.productCode),
  )
  const rows: ExportRow[] = [
    ...items.map((item) => ({ kind: 'item' as const, item })),
    ...opportunities
      .filter((opportunity) => addedCodes.has(opportunity.productCode))
      .map((opportunity) => ({ kind: 'opportunity' as const, opportunity })),
  ]
  if (rows.length === 0) return 0
  const opportunityCount = rows.length - items.length

  const titles = new Map(suppliers.map((option) => [option.supplierCode, supplierTitle(option, tr)]))
  /** 两种行都有的：货号、名称、条码、供应商、最小订货量、进货价 */
  const product = (row: ExportRow) => (row.kind === 'item' ? row.item : row.opportunity)
  /** 只有推荐表的行才有的（库存、销量、预计日均…）：别店好卖的行留空 */
  const ofItem = <T,>(read: (item: ReorderItem) => T) => (row: ExportRow) => (row.kind === 'item' ? read(row.item) : null)
  const itemFormat = (read: (item: ReorderItem) => string) => (row: ExportRow) => (row.kind === 'item' ? read(row.item) : '#,##0')
  // 库存没数的不订：建议量和本次订货都留空，不写 0。别店好卖的行：建议量是首批建议，本次订货是加入时定的数。
  const orderingOf = (row: ExportRow): number | null => {
    if (row.kind === 'opportunity') return row.opportunity.addedQuantity ?? null
    return row.item.status === 'no-stock' ? null : quantityOf(row.item, edits)
  }
  // 没有进货价的算不出：金额留空，不写 0。
  const amountOf = (row: ExportRow) => {
    const quantity = orderingOf(row)
    const price = product(row).purchasePrice
    return quantity !== null && typeof price === 'number' ? round2(quantity * price) : null
  }
  const columns: XlsxColumn<ExportRow>[] = [
    ...(supplier ? [] : [{
      title: tr('export.columns.supplier'),
      width: 24,
      value: (row: ExportRow) => titles.get(product(row).supplierCode),
    }]),
    { title: tr('export.columns.itemNumber'), width: 16, value: (row) => product(row).itemNumber },
    { title: tr('export.columns.name'), width: 40, value: (row) => product(row).productName },
    { title: tr('export.columns.barcode'), width: 17, value: (row) => product(row).barcode },
    {
      title: tr('items.columns.status'),
      width: 12,
      value: (row) => (row.kind === 'item' ? statusLabel(row.item.status, tr) : tr('export.opportunityStatus')),
    },
    {
      title: tr('items.columns.stock'),
      width: 10,
      value: ofItem((item) => item.stockQuantity),
      // 预测的数在表格里也带「≈」，但单元格存的还是数字，能求和、能排序。
      format: itemFormat((item) => (item.stockSource === 'predicted'
        ? `"${APPROX}"${countFormat(item.stockQuantity)}`
        : countFormat(item.stockQuantity))),
    },
    {
      title: tr('items.columns.source'),
      width: 18,
      value: ofItem((item) => sourceLabel({
        source: item.stockSource,
        confidence: item.stockConfidence ?? undefined,
        lastCountedAt: item.lastCountedAt ?? undefined,
      }, today, stockTr)),
    },
    {
      title: tr('items.columns.sales28'),
      width: 13,
      value: ofItem((item) => item.sales28Days),
      format: itemFormat((item) => countFormat(item.sales28Days)),
    },
    {
      title: tr('items.columns.lastYear'),
      width: 17,
      value: ofItem((item) => item.lastYearSales28Days),
      format: itemFormat((item) => countFormat(item.lastYearSales28Days)),
    },
    { title: tr('items.columns.forecast'), width: 10, value: ofItem((item) => item.forecastDailySales), format: '0.0#' },
    {
      title: tr('export.columns.coverDays'),
      width: 13,
      value: ofItem((item) => {
        if (typeof item.stockQuantity !== 'number') return null
        if (item.stockQuantity <= 0) return tr('items.out')
        return typeof item.daysOfCover === 'number' ? Math.floor(item.daysOfCover) : null
      }),
      format: '#,##0',
    },
    {
      title: tr('items.columns.onOrder'),
      width: 11,
      value: ofItem((item) => item.onOrderQuantity),
      format: itemFormat((item) => countFormat(item.onOrderQuantity)),
    },
    {
      title: tr('items.columns.target'),
      width: 10,
      value: ofItem((item) => item.targetQuantity),
      format: itemFormat((item) => countFormat(item.targetQuantity)),
    },
    { title: tr('items.columns.inner'), width: 12, value: (row) => product(row).minOrderQuantity, format: '#,##0' },
    {
      title: tr('items.columns.suggested'),
      width: 11,
      value: (row) => {
        if (row.kind === 'opportunity') return row.opportunity.firstOrderQuantity
        return row.item.status === 'no-stock' ? null : row.item.suggestedQuantity
      },
      format: '#,##0',
    },
    { title: tr('export.columns.ordering'), width: 11, value: orderingOf, format: '#,##0' },
    ...(canSeeCost
      ? [
        { title: tr('export.columns.cost'), width: 10, value: (row: ExportRow) => product(row).purchasePrice, format: '#,##0.00' },
        { title: tr('export.columns.amount'), width: 12, value: amountOf, format: '#,##0.00' },
      ]
      : []),
  ]

  const storeLabel = `${store.storeCode} ${store.storeName}`
  const supplierLabel = supplier ? supplierTitle(supplier, tr) : tr('export.allSuppliers')
  await exportXlsxTable(`${tr('title')}_${storeLabel}_${supplierLabel}_${today}.xlsx`, {
    sheetName: tr('export.sheet'),
    title: joined([tr('title'), storeLabel, supplierLabel]),
    note: joined([
      calculatedAt && tr('export.asOf', { time: minuteOf(calculatedAt) }),
      tr('items.total', { count: rows.length, total: formatQuantity(rows.length) }),
      opportunityCount > 0 && tr('foot.withOpportunities', { count: opportunityCount, total: formatQuantity(opportunityCount) }),
      // 整家店一起导的是推荐表：各供应商「别店好卖」里加入订货的不在里面，写明白，免得当成完整的订货单。
      !supplier && tr('export.withoutOpportunities'),
    ]),
    columns: columns.map((column) => ({ ...column, title: oneLine(column.title) })),
    rows,
  }, deps)
  return rows.length
}

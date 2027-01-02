import { getForecastCheck } from '../../../../services/storeStocktakeService'
import type { ForecastItem, ForecastSupplier } from '../../../../types/storeStocktake'
import { addXlsxSheet, exportXlsxWorkbook, type XlsxColumn, type XlsxDeps } from '../../../../utils/xlsxTable'
import { countFormat, joined, minuteOf, type ExportStore } from '../export'
import { APPROX, percentOf } from '../logic'
import type { Tr } from '../stockText'
import type { ForecastFilters } from './filters'
import { forecastSupplierLabel, reasonLabel, verdictLabel } from './logic'

/** 导出预测校验：一个文件两张表，按供应商的和差得最多的商品。返回导出了几行，0 = 没有数据、没有生成文件。 */
export async function exportForecastCheck({ store, filters, today, t, tr }: {
  store: ExportStore
  filters: ForecastFilters
  today: string
  t: Tr
  tr: Tr
}, deps?: Partial<XlsxDeps>): Promise<number> {
  const { storeCode, storeName } = store
  const { days, supplierCode } = filters
  const { suppliers, items, comparedCount } = await getForecastCheck({ storeCode, days, supplierCode })
  if (comparedCount === 0) return 0

  const nameOf = (supplier: ForecastSupplier) => forecastSupplierLabel(supplier, t, tr)
  // 选了一家供应商，两张表都只导这一家的。
  const shown = supplierCode ? suppliers.filter((supplier) => supplier.supplierCode === supplierCode) : suppliers
  const title = joined([tr('tabs.forecast'), `${storeCode} ${storeName}`])
  const note = joined([t('filters.rangeDays', { days }), supplierCode && shown[0] ? nameOf(shown[0]) : tr('stocks.supplierAll')])
  const share = (columnTitle: string, pick: (supplier: ForecastSupplier) => number): XlsxColumn<ForecastSupplier> =>
    ({ title: columnTitle, width: 12, value: (supplier) => percentOf(pick(supplier), supplier.comparedCount) })

  const supplierColumns: XlsxColumn<ForecastSupplier>[] = [
    { title: tr('stocks.columns.supplier'), width: 28, value: nameOf },
    { title: t('suppliers.columns.counted'), width: 13, value: ({ comparedCount: count }) => count, format: '#,##0' },
    share(t('suppliers.columns.within'), ({ withinCount }) => withinCount),
    share(t('suppliers.columns.over'), ({ overCount }) => overCount),
    share(t('suppliers.columns.under'), ({ underCount }) => underCount),
    { title: t('export.averageDeviation'), width: 16, value: ({ averageDeviation }) => averageDeviation, format: '0' },
    { title: t('suppliers.columns.verdict'), width: 36, value: ({ verdict }) => verdictLabel(verdict, t) },
  ]
  const itemColumns: XlsxColumn<ForecastItem>[] = [
    { title: tr('export.columns.itemNumber'), width: 16, value: ({ itemNumber }) => itemNumber },
    { title: tr('export.columns.childItemNumber'), width: 18, value: ({ childItemNumber }) => childItemNumber },
    { title: tr('export.columns.name'), width: 40, value: ({ productName }) => productName },
    { title: tr('export.columns.barcode'), width: 17, value: ({ barcode }) => barcode },
    { title: tr('stocks.columns.supplier'), width: 24, value: (item) => forecastSupplierLabel(item, t, tr) },
    { title: t('export.countedAt'), width: 18, value: ({ countedAt }) => minuteOf(countedAt) },
    { title: t('export.area'), width: 18, value: ({ areaName }) => areaName || tr('movements.singleCount') },
    {
      title: t('items.columns.predicted'),
      width: 13,
      value: ({ predictedQuantity }) => predictedQuantity,
      format: ({ predictedQuantity }) => `"${APPROX}"${countFormat(predictedQuantity)}`,
    },
    {
      title: t('items.columns.actual'),
      width: 9,
      value: ({ countedQuantity }) => countedQuantity,
      format: ({ countedQuantity }) => countFormat(countedQuantity),
    },
    {
      title: t('export.difference'),
      width: 20,
      value: ({ difference }) => difference,
      format: ({ difference }) => countFormat(difference),
    },
    { title: t('export.deviation'), width: 15, value: ({ deviation }) => deviation, format: '0' },
    { title: t('items.columns.reason'), width: 46, value: ({ likelyReason }) => likelyReason && reasonLabel(likelyReason, t) },
  ]
  await exportXlsxWorkbook(`${tr('tabs.forecast')}_${storeCode} ${storeName}_${today}.xlsx`, (workbook) => {
    addXlsxSheet(workbook, { sheetName: t('suppliers.title'), title, note, columns: supplierColumns, rows: shown })
    addXlsxSheet(workbook, { sheetName: t('items.title'), title, note, columns: itemColumns, rows: items })
  }, deps)
  return shown.length + items.length
}

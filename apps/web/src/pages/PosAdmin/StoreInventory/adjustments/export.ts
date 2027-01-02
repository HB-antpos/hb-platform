import { ADJUSTMENT_PAGE_LIMIT, getStockAdjustments } from '../../../../services/storeStockAdjustmentService'
import type { StockAdjustment } from '../../../../types/storeStockAdjustment'
import { exportXlsxTable, type XlsxColumn, type XlsxDeps } from '../../../../utils/xlsxTable'
import { countFormat, fetchAll, joined, minuteOf, type ExportStore } from '../export'
import { adjustKindLabel, adjustReasonLabel } from '../labels'
import { formatQuantity } from '../logic'
import type { Tr } from '../stockText'
import { rangeOf, type AdjustmentFilters } from './filters'
import { signedQuantity, toAdjustmentQuery } from './logic'

/** 导出正在看的登记记录，所有页；数量带正负，加库存的是正数。返回导出了几行，0 = 没有数据、没有生成文件。 */
export async function exportAdjustments({ store, filters, today, t, tr }: {
  store: ExportStore
  filters: AdjustmentFilters
  today: string
  t: Tr
  tr: Tr
}, deps?: Partial<XlsxDeps>): Promise<number> {
  const { storeCode, storeName } = store
  const query = toAdjustmentQuery(storeCode, filters, today)
  const items = await fetchAll(
    ADJUSTMENT_PAGE_LIMIT,
    (page) => getStockAdjustments({ ...query, page, pageSize: ADJUSTMENT_PAGE_LIMIT }),
    (item) => item.adjustmentGuid,
  )
  if (items.length === 0) return 0

  const columns: XlsxColumn<StockAdjustment>[] = [
    { title: t('columns.at'), width: 18, value: ({ occurredAt }) => minuteOf(occurredAt) },
    { title: t('columns.kind'), width: 12, value: ({ kind }) => adjustKindLabel(kind, tr) },
    { title: tr('export.columns.itemNumber'), width: 16, value: ({ itemNumber }) => itemNumber },
    { title: tr('export.columns.childItemNumber'), width: 18, value: ({ childItemNumber }) => childItemNumber },
    { title: tr('export.columns.name'), width: 40, value: ({ productName }) => productName },
    { title: tr('export.columns.barcode'), width: 17, value: ({ barcode }) => barcode },
    { title: t('columns.quantity'), width: 9, value: signedQuantity, format: (item) => countFormat(signedQuantity(item)) },
    { title: t('columns.reason'), width: 18, value: ({ reason }) => adjustReasonLabel(reason, tr) },
    { title: t('columns.note'), width: 36, value: ({ note }) => note },
    { title: t('export.photoCount'), width: 9, value: ({ photoUrls }) => photoUrls.length, format: '#,##0' },
    // 没权限看金额的，接口一个金额都不给，这一列就不写。
    ...(items.some(({ amount }) => amount !== undefined)
      ? [{ title: t('columns.amount'), width: 12, value: ({ amount }: StockAdjustment) => amount, format: '$#,##0.00' }]
      : []),
    { title: t('columns.operator'), width: 18, value: ({ operatorName }) => operatorName ?? tr('system') },
    { title: t('export.reversedAt'), width: 18, value: ({ reversedAt }) => minuteOf(reversedAt) },
    { title: t('export.reversedBy'), width: 18, value: ({ isReversed, reversedByName }) => (isReversed ? reversedByName ?? tr('system') : null) },
  ]
  const { from, to } = rangeOf(filters, today)
  await exportXlsxTable(`${tr('tabs.adjustments')}_${storeCode} ${storeName}_${from}_${to}.xlsx`, {
    sheetName: tr('tabs.adjustments'),
    title: joined([tr('tabs.adjustments'), `${storeCode} ${storeName}`]),
    note: joined([
      `${from} – ${to}`,
      ...filters.kinds.map((kind) => adjustKindLabel(kind, tr)),
      filters.reason && adjustReasonLabel(filters.reason, tr),
      filters.keyword && tr('export.keyword', { keyword: filters.keyword }),
      tr('pagination.total', { total: formatQuantity(items.length) }),
    ]),
    columns,
    rows: items,
  }, deps)
  return items.length
}

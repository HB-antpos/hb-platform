import { getStocktakeCounts, STOCKTAKE_PAGE_LIMIT } from '../../../../services/storeStocktakeService'
import type { StocktakeCountDetail, StocktakeCountSummary, StocktakeLine, StocktakeLineResult } from '../../../../types/storeStocktake'
import { exportXlsxTable, type XlsxColumn, type XlsxDeps } from '../../../../utils/xlsxTable'
import { countFormat, fetchAll, joined, minuteOf, type ExportStore } from '../export'
import { sourceLabel } from '../labels'
import { APPROX, formatQuantity } from '../logic'
import type { Tr } from '../stockText'
import type { StocktakeFilters } from './filters'
import { countAreaLabel, countStatusLabel, hasAmounts, otherAreaText, otherAreaWarning, toCountQuery } from './logic'

/** 导出盘点：列表（正在看的筛选，所有页）和一张单的明细。返回导出了几行，0 = 没有数据、没有生成文件。 */

const COUNT_FORMAT = '#,##0'
const MONEY_FORMAT = '$#,##0.00;-$#,##0.00'

export async function exportCounts({ store, filters, today, t, tr }: {
  store: ExportStore
  filters: StocktakeFilters
  today: string
  t: Tr
  tr: Tr
}, deps?: Partial<XlsxDeps>): Promise<number> {
  const { storeCode, storeName } = store
  const query = toCountQuery(storeCode, filters, today)
  const counts = await fetchAll(
    STOCKTAKE_PAGE_LIMIT,
    (page) => getStocktakeCounts({ ...query, page, pageSize: STOCKTAKE_PAGE_LIMIT }),
    (count) => count.countGuid,
  )
  if (counts.length === 0) return 0

  const columns: XlsxColumn<StocktakeCountSummary>[] = [
    { title: t('counts.columns.startedAt'), width: 18, value: ({ startedAt }) => minuteOf(startedAt) },
    { title: t('counts.columns.area'), width: 20, value: (count) => countAreaLabel(count, tr) },
    { title: t('counts.columns.counter'), width: 18, value: ({ counterName }) => counterName },
    { title: t('counts.columns.status'), width: 10, value: ({ status }) => countStatusLabel(status, t) },
    { title: t('counts.columns.products'), width: 9, value: ({ lineCount }) => lineCount, format: COUNT_FORMAT },
    { title: t('counts.columns.matched'), width: 9, value: ({ totals }) => totals?.matchedCount, format: COUNT_FORMAT },
    { title: t('export.overProducts'), width: 13, value: ({ totals }) => totals?.overCount, format: COUNT_FORMAT },
    {
      title: t('export.overPieces'),
      width: 11,
      value: ({ totals }) => totals?.overQuantity,
      format: ({ totals }) => countFormat(totals?.overQuantity),
    },
    { title: t('export.shortProducts'), width: 13, value: ({ totals }) => totals?.shortCount, format: COUNT_FORMAT },
    {
      title: t('export.shortPieces'),
      width: 11,
      value: ({ totals }) => totals?.shortQuantity,
      format: ({ totals }) => countFormat(totals?.shortQuantity),
    },
    { title: t('detail.noData'), width: 20, value: ({ totals }) => totals?.noDataCount, format: COUNT_FORMAT },
    { title: t('detail.large'), width: 10, value: ({ totals }) => totals?.largeCount, format: COUNT_FORMAT },
    { title: t('export.submittedAt'), width: 18, value: ({ submittedAt }) => minuteOf(submittedAt) },
    { title: t('export.submittedBy'), width: 18, value: ({ submittedByName }) => submittedByName },
    { title: t('export.voidedAt'), width: 18, value: ({ voidedAt }) => minuteOf(voidedAt) },
    { title: t('export.voidedBy'), width: 18, value: ({ voidedByName }) => voidedByName },
    { title: t('export.voidReason'), width: 30, value: ({ voidReason }) => voidReason },
  ]
  await exportXlsxTable(`${t('counts.title')}_${storeCode} ${storeName}_${today}.xlsx`, {
    sheetName: t('counts.title'),
    title: joined([t('counts.title'), `${storeCode} ${storeName}`]),
    note: joined([
      filters.range === 0 ? tr('receipts.rangeAll') : tr('receipts.rangeDays', { days: filters.range }),
      filters.areaGuid && countAreaLabel(counts[0], tr),
      filters.status && countStatusLabel(filters.status, t),
      tr('pagination.total', { total: formatQuantity(counts.length) }),
    ]),
    columns,
    rows: counts,
  }, deps)
  return counts.length
}

/** 一张单的明细，和抽屉里看到的一样；没提交的只有数量，不写系统数和差异。 */
export async function exportCountDetail({ store, detail: { count, lines }, onlyLarge, today, t, tr }: {
  store: ExportStore
  detail: StocktakeCountDetail
  onlyLarge: boolean
  today: string
  t: Tr
  tr: Tr
}, deps?: Partial<XlsxDeps>): Promise<number> {
  const rows = onlyLarge ? lines.filter((line) => line.result?.isLarge) : lines
  if (rows.length === 0) return 0

  const quantityColumn = (title: string, width: number, pick: (line: StocktakeLine) => number | undefined): XlsxColumn<StocktakeLine> =>
    ({ title, width, value: pick, format: (line) => countFormat(pick(line)) })
  // 预测的数在单元格里也带「≈」，存的还是数字，能求和、能排序。
  const predictedFormat = (quantity: number | undefined) => `"${APPROX}"${countFormat(quantity)}`
  const otherAreaNotes = ({ otherAreas }: StocktakeLineResult) =>
    joined(otherAreas.flatMap((area) => [otherAreaText(area, today, t), otherAreaWarning(area, t)]))

  const columns: XlsxColumn<StocktakeLine>[] = [
    { title: tr('export.columns.itemNumber'), width: 16, value: ({ itemNumber }) => itemNumber },
    { title: tr('export.columns.childItemNumber'), width: 18, value: ({ childItemNumber }) => childItemNumber },
    { title: tr('export.columns.name'), width: 40, value: ({ productName }) => productName },
    { title: tr('export.columns.barcode'), width: 17, value: ({ barcode }) => barcode },
    quantityColumn(t('detail.columns.shelf'), 9, (line) => line.shelfQuantity),
    quantityColumn(t('export.boxPieces'), 12, (line) => line.boxQuantity),
    { title: t('export.boxCount'), width: 9, value: ({ boxCount }) => boxCount, format: COUNT_FORMAT },
    ...(count.totals ? [
      quantityColumn(t('detail.columns.otherAreas'), 12, ({ result }) => result?.otherAreaQuantity),
      { title: t('export.otherAreaNotes'), width: 42, value: ({ result }: StocktakeLine) => result && otherAreaNotes(result) },
      quantityColumn(t('detail.columns.counted'), 12, ({ result }) => result?.countedQuantity),
      {
        title: t('detail.columns.system'),
        width: 13,
        value: ({ result }: StocktakeLine) => result?.systemQuantity,
        format: ({ result }: StocktakeLine) =>
          (result?.systemSource === 'predicted' ? predictedFormat(result.systemQuantity) : countFormat(result?.systemQuantity)),
      },
      {
        title: t('export.systemSource'),
        width: 18,
        value: ({ result }: StocktakeLine) => result && sourceLabel({
          source: result.systemSource,
          confidence: result.predictedConfidence,
          lastCountedAt: result.systemCountedAt,
        }, today, tr),
      },
      quantityColumn(t('detail.columns.difference'), 10, ({ result }) => result?.difference),
      ...(hasAmounts(lines)
        ? [{ title: t('export.amount'), width: 13, value: ({ result }: StocktakeLine) => result?.differenceAmount, format: MONEY_FORMAT }]
        : []),
      {
        title: t('detail.columns.predicted'),
        width: 13,
        value: ({ result }: StocktakeLine) => result?.predictedQuantity,
        format: ({ result }: StocktakeLine) => predictedFormat(result?.predictedQuantity),
      },
    ] : []),
    {
      title: t('export.marks'),
      width: 22,
      value: ({ isZeroFill, result }) => joined([isZeroFill && t('detail.zeroFill'), result?.isLarge && t('detail.large')]),
    },
    { title: t('detail.columns.countedAt'), width: 18, value: ({ countedAt }) => minuteOf(countedAt) },
    { title: t('detail.columns.countedBy'), width: 18, value: ({ countedByName }) => countedByName },
  ]
  const title = joined([countAreaLabel(count, tr), minuteOf(count.startedAt)])
  await exportXlsxTable(`${t('export.detail')}_${store.storeCode} ${store.storeName}_${countAreaLabel(count, tr)}_${count.startedAt.slice(0, 10)}.xlsx`, {
    sheetName: t('export.detail'),
    title: joined([t('export.detail'), `${store.storeCode} ${store.storeName}`, title]),
    note: joined([
      countStatusLabel(count.status, t),
      onlyLarge && t('detail.onlyLarge'),
      tr('stocks.total', { count: rows.length, total: formatQuantity(rows.length) }),
    ]),
    columns,
    rows,
  }, deps)
  return rows.length
}

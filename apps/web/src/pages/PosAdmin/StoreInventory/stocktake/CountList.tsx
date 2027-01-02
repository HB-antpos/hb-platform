import { Select, Tag } from 'antd'
import type { ColumnsType } from 'antd/es/table'

import { MeasuredTable } from '../../../../components/MeasuredTable'
import type { StocktakeCountPage, StocktakeCountSummary, StocktakeStatus, StocktakeTotals } from '../../../../types/storeStocktake'
import { momentLabel } from '../labels'
import { formatQuantity, formatSigned } from '../logic'
import { LinkButton } from '../parts'
import { EmptyCell } from '../StockMarks'
import { emptyText, paginationOf, TabPanel } from '../tabParts'
import type { Tr } from '../text'
import type { PagedRequest } from '../usePagedRequest'
import { STOCKTAKE_RANGES, STOCKTAKE_STATUSES, type StocktakeFilters, type StocktakeRange } from './filters'
import { countAreaLabel, countStatusLabel } from './logic'
import { useStocktakeText } from './text'

const STATUS_COLORS: Record<StocktakeStatus, string | undefined> = {
  'in-progress': 'blue',
  submitted: 'green',
  voided: undefined,
}

export function CountStatusTag({ status, t }: { status: StocktakeStatus; t: Tr }) {
  return <Tag className="store-inventory-tag" color={STATUS_COLORS[status]}>{countStatusLabel(status, t)}</Tag>
}

/** 右边的盘点单列表，新的在前。没提交的还没有系统数可比，一致、盘盈、盘亏都空着。 */
export default function CountList({ list, filters, areaName, today, tr, onFiltersChange, onOpen }: {
  list: PagedRequest<StocktakeCountPage>
  filters: StocktakeFilters
  /** 左边点中的区域叫什么 */
  areaName?: string
  today: string
  tr: Tr
  onFiltersChange: (filters: StocktakeFilters) => void
  onOpen: (countGuid: string) => void
}) {
  const t = useStocktakeText()

  /** 几个商品，后面带上一共差几件。 */
  const differenceColumn = (title: string, pick: (totals: StocktakeTotals) => { count: number; quantity: number }) => ({
    title,
    key: title,
    className: 'store-tab-nowrap',
    align: 'right' as const,
    render: (_: unknown, { totals }: StocktakeCountSummary) => {
      if (!totals) return <EmptyCell />
      const { count, quantity } = pick(totals)
      return (
        <>
          {formatQuantity(count)}
          {quantity === 0 ? null : (
            <span className={quantity > 0 ? 'store-inventory-positive' : 'store-stocktake-short'}>
              {t('counts.pieces', { quantity: formatSigned(quantity) })}
            </span>
          )}
        </>
      )
    },
  })

  const columns: ColumnsType<StocktakeCountSummary> = [
    {
      title: t('counts.columns.startedAt'),
      key: 'startedAt',
      className: 'store-tab-nowrap',
      render: (_, { startedAt }) => momentLabel(startedAt, today, tr),
    },
    { title: t('counts.columns.area'), key: 'area', render: (_, count) => <b>{countAreaLabel(count, tr)}</b> },
    // 定个宽度：不然名字长的人会把旁边的区域挤成两行。
    { title: t('counts.columns.counter'), key: 'counter', width: 104, render: (_, { counterName }) => counterName },
    { title: t('counts.columns.products'), key: 'products', align: 'right', render: (_, { lineCount }) => formatQuantity(lineCount) },
    {
      title: t('counts.columns.matched'),
      key: 'matched',
      align: 'right',
      render: (_, { totals }) => (totals ? formatQuantity(totals.matchedCount) : <EmptyCell />),
    },
    differenceColumn(t('counts.columns.over'), ({ overCount, overQuantity }) => ({ count: overCount, quantity: overQuantity })),
    differenceColumn(t('counts.columns.short'), ({ shortCount, shortQuantity }) => ({ count: shortCount, quantity: -shortQuantity })),
    {
      title: t('counts.columns.status'),
      key: 'status',
      className: 'store-tab-nowrap',
      render: (_, { status }) => <CountStatusTag status={status} t={t} />,
    },
    {
      title: '',
      key: 'action',
      className: 'store-tab-nowrap',
      fixed: 'right',
      render: (_, { countGuid }) => <LinkButton onClick={() => onOpen(countGuid)}>{tr('receipts.view')}</LinkButton>,
    },
  ]

  return (
    <TabPanel
      title={t('counts.title')}
      note={areaName ? (
        <>
          {t('counts.ofArea', { area: areaName })}{' '}
          <LinkButton onClick={() => onFiltersChange({ ...filters, areaGuid: undefined })}>{t('counts.allAreas')}</LinkButton>
        </>
      ) : t('counts.note')}
      extra={(
        <>
          <Select<StocktakeStatus | 'all'>
            size="small"
            className="store-stocktake-status"
            aria-label={t('counts.columns.status')}
            value={filters.status ?? 'all'}
            options={[
              { value: 'all', label: tr('stocks.statusAll') },
              ...STOCKTAKE_STATUSES.map((status) => ({ value: status, label: countStatusLabel(status, t) })),
            ]}
            onChange={(value) => onFiltersChange({ ...filters, status: value === 'all' ? undefined : value })}
          />
          <Select<StocktakeRange>
            size="small"
            className="store-stocktake-status"
            aria-label={t('counts.range')}
            value={filters.range}
            options={STOCKTAKE_RANGES.map((value) => ({
              value,
              label: value === 0 ? tr('receipts.rangeAll') : tr('receipts.rangeDays', { days: value }),
            }))}
            onChange={(range) => onFiltersChange({ ...filters, range })}
          />
        </>
      )}
    >
      <MeasuredTable<StocktakeCountSummary>
        metricId="pos-admin.store-inventory.stocktake-counts-table"
        className="store-inventory-table store-tab-table store-tab-auto"
        tableLayout="auto"
        size="small"
        rowKey="countGuid"
        loading={list.loading}
        columns={columns}
        dataSource={list.data?.items ?? []}
        scroll={{ x: 700 }}
        locale={emptyText(t('counts.empty'))}
        pagination={paginationOf(list, tr)}
        rowClassName={({ status }) => (status === 'voided' ? 'store-inventory-row-undone' : '')}
      />
    </TabPanel>
  )
}

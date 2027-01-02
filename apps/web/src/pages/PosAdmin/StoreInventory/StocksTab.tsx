import { PictureOutlined } from '@ant-design/icons'
import { Empty, Input, Pagination, Segmented, Select } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import { useEffect, useMemo, useState } from 'react'

import { MeasuredTable } from '../../../components/MeasuredTable'
import ProductListImage from '../../../components/ProductListImage'
import { useKeyedRequest } from '../../../hooks/useKeyedRequest'
import { getStocks } from '../../../services/storeInventoryService'
import type {
  ReceiptDocumentType,
  StockItem,
  StockSort,
  StockSource,
  StockStatusFilter,
  StockSummary,
} from '../../../types/storeInventory'
import { sourceFilterLabel, stockStatusLabel, structureLabel, supplierLabel } from './labels'
import {
  barcodeTail,
  buildStockRows,
  clampPage,
  DEFAULT_STOCK_FILTERS,
  formatAverage,
  formatDay,
  formatQuantity,
  formatSigned,
  STOCK_STATUSES,
  type StockFilters,
  type StockRow,
} from './logic'
import { CoverText, KpiTile, LinkButton, LoadErrorAlert } from './parts'
import StockDetailPanel from './StockDetailPanel'
import { EmptyCell, Mark, OversoldMark, StockQuantity, StockSourceMark } from './StockMarks'
import type { Tr } from './text'

const DEFAULT_PAGE_SIZE = 20

function toggled(keys: ReadonlySet<string>, key: string): ReadonlySet<string> {
  const next = new Set(keys)
  if (!next.delete(key)) next.add(key)
  return next
}

/** 商品格：图、名称、货号；套装写几个子项，多码写几个码共用一个库存。 */
function ProductCell({ item, tr }: { item: StockItem; tr: Tr }) {
  return (
    <div className="store-inventory-product">
      <span className="store-inventory-thumb">
        {item.productImage
          ? <ProductListImage src={item.productImage} size={36} radius={6} previewMask="" />
          : <PictureOutlined aria-hidden="true" />}
      </span>
      <span className="store-inventory-product-main">
        <span className="store-inventory-name" title={item.productName}>{item.productName || item.itemNumber}</span>
        <span className="store-inventory-sub">{[item.itemNumber, structureLabel(item, tr)].filter(Boolean).join(' · ')}</span>
      </span>
    </div>
  )
}

/**
 * 「库存」页签：这家店有库存数据的商品，默认把还能卖得最短的排在前面。
 * 套装合成一行，点「展开子项」看各子项；点「流水」展开这个数怎么算出来的、每一笔进出。
 */
export default function StocksTab({
  storeCode,
  today,
  filters,
  summary,
  version,
  active,
  tr,
  errorText,
  onFiltersChange,
  onOpenReceipt,
  onOpenCount,
}: {
  storeCode: string
  today: string
  filters: StockFilters
  summary: StockSummary | null
  /** 入库、撤销、刷新之后加 1，按它重新取数 */
  version: number
  active: boolean
  tr: Tr
  errorText: (error: unknown) => string | null
  onFiltersChange: (filters: StockFilters) => void
  onOpenReceipt: (documentType: ReceiptDocumentType, documentGuid: string) => void
  onOpenCount: (countGuid: string) => void
}) {
  const filterKey = JSON.stringify([storeCode, filters])
  // 页码跟着筛选走：筛选一变就回第 1 页，不多发一次旧页码的请求。
  const [paging, setPaging] = useState({ filterKey, page: 1, pageSize: DEFAULT_PAGE_SIZE })
  const page = paging.filterKey === filterKey ? paging.page : 1
  const { pageSize } = paging
  const [openSets, setOpenSets] = useState<ReadonlySet<string>>(new Set())
  const [openRows, setOpenRows] = useState<ReadonlySet<string>>(new Set())
  const [keyword, setKeyword] = useState(filters.keyword)
  useEffect(() => setKeyword(filters.keyword), [filters.keyword])

  const request = useKeyedRequest(
    JSON.stringify([filterKey, page, pageSize, version]),
    (signal) => getStocks({ storeCode, ...filters, page, pageSize }, signal),
    active,
  )
  const loadError = request.error ? errorText(request.error) : null
  const total = request.data?.total ?? 0
  const shownPage = request.data && !request.loading ? clampPage(page, pageSize, total) : page
  useEffect(() => {
    if (shownPage !== page) setPaging({ filterKey, page: shownPage, pageSize })
  }, [filterKey, page, pageSize, shownPage])
  const rows = useMemo(() => buildStockRows(request.data?.items ?? [], openSets), [openSets, request.data?.items])

  const update = (patch: Partial<StockFilters>) => onFiltersChange({ ...filters, ...patch })
  // 卡片上的数是整家店的，点它就只留这一个条件，列表条数才和卡片对得上；再点一下取消。
  const selectOnly = (patch: Partial<StockFilters>, selected: boolean) =>
    onFiltersChange({ ...DEFAULT_STOCK_FILTERS, ...(selected ? {} : patch) })

  // 一个商品都没有的来源不放进来（还没盘点过的店没有「实盘」）；正按它筛着的要留着，不然看不出筛了什么。
  const sourceTotals: [StockSource, number | undefined][] = [
    ['counted', summary?.countedCount],
    ['accumulated', summary?.accumulatedCount],
    ['predicted', summary?.predictedCount],
    ['none', summary?.untrackedCount],
  ]
  const sourceOptions = [
    { value: 'all' as const, label: tr('stocks.sourceAll') },
    ...sourceTotals
      .filter(([source, total]) => Boolean(total) || source === filters.source)
      .map(([source]) => ({ value: source, label: sourceFilterLabel(source, tr) })),
  ]

  const sortOrder = (sort: StockSort) =>
    filters.sort === sort ? (filters.descending ? 'descend' as const : 'ascend' as const) : null

  const columns: ColumnsType<StockRow> = [
    {
      title: tr('stocks.columns.product'),
      key: 'product',
      width: 300,
      render: (_, { item, child }) => (child ? (
        <span className="store-inventory-child">
          <span className="store-inventory-child-arrow" aria-hidden="true">↳</span>
          {child.itemNumber || child.barcode}
          {barcodeTail(child.barcode)
            ? <small>{tr('stocks.barcodeTail', { digits: barcodeTail(child.barcode)! })}</small>
            : null}
        </span>
      ) : <ProductCell item={item} tr={tr} />),
    },
    {
      title: tr('stocks.columns.supplier'),
      key: 'supplier',
      width: 150,
      ellipsis: true,
      render: (_, { item, child }) => (child ? null : supplierLabel(item.supplierCode, item.supplierName, tr)),
    },
    {
      title: tr('stocks.columns.quantity'),
      key: 'quantity',
      width: 110,
      align: 'right',
      sorter: true,
      sortDirections: ['descend', 'ascend'],
      sortOrder: sortOrder('quantity'),
      render: (_, { item, child }) => <StockQuantity figures={child ?? item} />,
    },
    {
      title: tr('stocks.columns.source'),
      key: 'source',
      width: 230,
      render: (_, { item, child }) => {
        const figures = child ?? item
        return (
          <span className="store-inventory-marks">
            <OversoldMark figures={figures} tr={tr} />
            <StockSourceMark figures={figures} today={today} tr={tr} />
            {!child && item.outOfStockChildCount > 0
              ? <Mark tone="danger">{tr('stocks.childrenOut', { total: item.outOfStockChildCount })}</Mark>
              : null}
            {figures.unresolvedSalesQuantity !== 0 ? (
              <Mark tone="warning" title={tr('stocks.unresolvedHint')}>
                {tr('stocks.unresolved', { quantity: formatQuantity(figures.unresolvedSalesQuantity) })}
              </Mark>
            ) : null}
          </span>
        )
      },
    },
    {
      title: tr('stocks.columns.received'),
      key: 'received',
      width: 140,
      sorter: true,
      sortDirections: ['descend', 'ascend'],
      sortOrder: sortOrder('received'),
      render: (_, { item, child }) => {
        const { lastReceivedAt, lastReceivedQuantity } = child ?? item
        if (!lastReceivedAt) return <EmptyCell />
        const date = formatDay(lastReceivedAt, today)
        if (typeof lastReceivedQuantity !== 'number') return date
        const quantity = formatSigned(lastReceivedQuantity)
        return !child && item.children.length > 0
          ? tr('stocks.receivedSets', { count: lastReceivedQuantity, date, quantity })
          : `${date} · ${quantity}`
      },
    },
    {
      title: tr('stocks.columns.sales'),
      key: 'sales',
      width: 130,
      align: 'right',
      sorter: true,
      sortDirections: ['descend', 'ascend'],
      sortOrder: sortOrder('sales'),
      // 没有库存数据的套装，接口不算各子项的销量，给的 0 不是真的没卖。
      render: (_, { item, child }) => (child?.source === 'none' ? <EmptyCell /> : formatQuantity((child ?? item).sales28Days)),
    },
    {
      title: tr('stocks.columns.average'),
      key: 'average',
      width: 80,
      align: 'right',
      render: (_, { item, child }) => (child?.source === 'none' ? <EmptyCell /> : formatAverage((child ?? item).averageDailySales)),
    },
    {
      title: tr('stocks.columns.cover'),
      key: 'cover',
      width: 100,
      align: 'right',
      sorter: true,
      sortDirections: ['ascend', 'descend'],
      sortOrder: sortOrder('cover'),
      render: (_, { item, child }) => <CoverText figures={child ?? item} tr={tr} />,
    },
    {
      title: '',
      key: 'action',
      width: 96,
      fixed: 'right',
      render: (_, { key, item, child }) => {
        const isSet = !child && item.children.length > 0
        const open = (isSet ? openSets : openRows).has(key)
        const label = () => {
          if (isSet) return open ? tr('stocks.hideChildren') : tr('stocks.showChildren')
          return open ? tr('actions.collapse') : tr('stocks.movements')
        }
        return (
          <LinkButton aria-expanded={open} onClick={() => (isSet ? setOpenSets : setOpenRows)((keys) => toggled(keys, key))}>
            {label()}
          </LinkButton>
        )
      },
    },
  ]

  const trackedCount = summary?.productCount ?? 0
  const actualCount = summary ? summary.countedCount + summary.accumulatedCount : 0
  const actualLowCount = summary ? summary.lowStockCount - summary.lowStockPredictedCount : 0

  return (
    <div className="store-inventory-stack">
      <div className="store-inventory-kpis">
        <KpiTile
          label={tr('stocks.kpi.tracked')}
          value={summary && formatQuantity(trackedCount)}
          bar={trackedCount > 0 ? (
            <span className="store-inventory-split" aria-hidden="true">
              {actualCount > 0 ? <i style={{ flexGrow: actualCount }} /> : null}
              {summary!.predictedCount > 0 ? <i className="is-predicted" style={{ flexGrow: summary!.predictedCount }} /> : null}
            </span>
          ) : null}
          note={summary ? tr('stocks.kpi.split', {
            actual: formatQuantity(actualCount),
            predicted: formatQuantity(summary.predictedCount),
          }) : null}
        />
        <KpiTile
          label={tr('stocks.kpi.low')}
          value={summary && formatQuantity(summary.lowStockCount)}
          note={summary ? tr('stocks.kpi.split', {
            actual: formatQuantity(actualLowCount),
            predicted: formatQuantity(summary.lowStockPredictedCount),
          }) : null}
          selected={filters.status === 'low'}
          onClick={() => selectOnly({ status: 'low' }, filters.status === 'low')}
        />
        <KpiTile
          label={tr('stocks.kpi.attention')}
          value={summary && formatQuantity(summary.attentionCount)}
          note={tr('stocks.kpi.attentionNote')}
          tone={summary && summary.attentionCount > 0 ? 'danger' : undefined}
          selected={filters.status === 'attention'}
          onClick={() => selectOnly({ status: 'attention' }, filters.status === 'attention')}
        />
        <KpiTile
          label={tr('stocks.kpi.untracked')}
          value={summary && formatQuantity(summary.untrackedCount)}
          note={tr('stocks.kpi.untrackedNote')}
          selected={filters.source === 'none'}
          onClick={() => selectOnly({ source: 'none' }, filters.source === 'none')}
        />
      </div>

      <div className="store-inventory-toolbar">
        <Select
          className="store-inventory-supplier"
          aria-label={tr('stocks.columns.supplier')}
          placeholder={tr('stocks.supplierAll')}
          allowClear
          showSearch
          optionFilterProp="label"
          value={filters.supplierCode}
          options={(summary?.suppliers ?? []).map((supplier) => ({
            value: supplier.supplierCode,
            label: tr('stocks.supplierOption', {
              name: supplierLabel(supplier.supplierCode, supplier.supplierName, tr),
              total: formatQuantity(supplier.productCount),
            }),
          }))}
          onChange={(supplierCode?: string) => update({ supplierCode })}
        />
        <Segmented<StockSource | 'all'>
          aria-label={tr('stocks.columns.source')}
          value={filters.source ?? 'all'}
          options={sourceOptions}
          onChange={(value) => update({
            source: value === 'all' ? undefined : value,
            // 没有库存数据的商品谈不上低库存、卖超，留着状态会一个都筛不出来。
            status: value === 'none' ? undefined : filters.status,
          })}
        />
        <Select<StockStatusFilter | 'all'>
          className="store-inventory-status"
          aria-label={tr('stocks.status')}
          value={filters.status ?? 'all'}
          options={[
            { value: 'all', label: tr('stocks.statusAll') },
            ...STOCK_STATUSES.map((status) => ({ value: status, label: stockStatusLabel(status, tr) })),
          ]}
          onChange={(value) => update({
            status: value === 'all' ? undefined : value,
            source: filters.source === 'none' ? undefined : filters.source,
          })}
        />
        <Input.Search
          className="store-inventory-search"
          aria-label={tr('stocks.searchPlaceholder')}
          placeholder={tr('stocks.searchPlaceholder')}
          allowClear
          value={keyword}
          onChange={(event) => setKeyword(event.target.value)}
          onSearch={(value) => update({ keyword: value.trim() })}
        />
        <span className="store-inventory-total" aria-live="polite">
          {filters.sort === DEFAULT_STOCK_FILTERS.sort && !filters.descending
            ? tr('stocks.totalByCover', { count: total, total: formatQuantity(total) })
            : tr('stocks.total', { count: total, total: formatQuantity(total) })}
        </span>
      </div>

      {loadError ? <LoadErrorAlert message={loadError} tr={tr} onRetry={request.reload} /> : null}

      <section className="store-inventory-panel" aria-label={tr('tabs.stocks')}>
        <MeasuredTable<StockRow>
          metricId="pos-admin.store-inventory.stocks-table"
          className="store-inventory-table"
          size="small"
          rowKey="key"
          loading={request.loading}
          columns={columns}
          dataSource={rows}
          scroll={{ x: 1336 }}
          showSorterTooltip={false}
          // 插了子项行之后行数会超过每页条数，表格自带的分页会把多出来的切掉，所以分页条单独放。
          pagination={false}
          locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={tr('stocks.empty')} /> }}
          rowClassName={({ key, child }) =>
            [child && 'store-inventory-row-child', openRows.has(key) && 'store-inventory-row-open'].filter(Boolean).join(' ')}
          onChange={(_pagination, _filters, sorter, extra) => {
            if (extra.action !== 'sort') return
            const { columnKey, order } = Array.isArray(sorter) ? sorter[0] : sorter
            update(order
              ? { sort: columnKey as StockSort, descending: order === 'descend' }
              : { sort: DEFAULT_STOCK_FILTERS.sort, descending: DEFAULT_STOCK_FILTERS.descending })
          }}
          expandable={{
            showExpandColumn: false,
            expandedRowKeys: [...openRows],
            expandedRowRender: ({ item, child }) => (
              <StockDetailPanel
                storeCode={storeCode}
                productCode={item.productCode}
                setCodeId={child?.setCodeId}
                today={today}
                version={version}
                tr={tr}
                errorText={errorText}
                onOpenReceipt={onOpenReceipt}
                onOpenCount={onOpenCount}
              />
            ),
          }}
        />
        {total > 0 ? (
          <Pagination
            className="store-inventory-pager"
            size="small"
            current={page}
            pageSize={pageSize}
            total={total}
            showSizeChanger
            pageSizeOptions={[20, 50, 100]}
            showTotal={(value) => tr('pagination.total', { total: formatQuantity(value) })}
            onChange={(nextPage, nextPageSize) =>
              setPaging({ filterKey, page: nextPageSize === pageSize ? nextPage : 1, pageSize: nextPageSize })}
          />
        ) : null}
      </section>
    </div>
  )
}

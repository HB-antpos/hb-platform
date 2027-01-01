import { Alert, Empty, Input, Segmented, Select, Tag } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import { useEffect, useState } from 'react'

import { MeasuredTable } from '../../../components/MeasuredTable'
import { useKeyedRequest } from '../../../hooks/useKeyedRequest'
import { getReceipts } from '../../../services/storeInventoryService'
import type {
  ReceiptDocument,
  ReceiptDocumentType,
  ReceiptStatus,
  ReceiptSummary,
  UndoReason,
} from '../../../types/storeInventory'
import {
  documentTypeLabel,
  methodLabel,
  momentLabel,
  openReceiptLabel,
  receiptStatusLabel,
  supplierLabel,
  undoReasonLabel,
} from './labels'
import {
  clampPage,
  DEFAULT_RECEIPT_FILTERS,
  formatDay,
  formatQuantity,
  RECEIPT_RANGES,
  RECEIPT_STATUSES,
  toReceiptListQuery,
  type ReceiptFilters,
  type ReceiptRange,
} from './logic'
import { KpiTile, LinkButton, LoadErrorAlert, ReceiptStatusTag } from './parts'
import { EmptyCell } from './StockMarks'
import type { Tr } from './text'
import UndoReceiptButton from './UndoReceiptButton'

const DEFAULT_PAGE_SIZE = 20

/** 入库状态下面的小字：撤销过、还有几箱没签收、还有几行没匹配到商品。 */
function StatusNotes({ document, today, tr }: { document: ReceiptDocument; today: string; tr: Tr }) {
  const { undoneAt, undoReason, cartonCount, signedCartonCount = 0, unmatchedCount } = document
  return (
    <>
      {undoneAt && undoReason ? (
        <small>{tr('receipts.undone', { time: momentLabel(undoneAt, today, tr), reason: undoReasonLabel(undoReason, tr) })}</small>
      ) : null}
      {typeof cartonCount === 'number' && signedCartonCount < cartonCount ? (
        <small>{tr('receipts.cartons', { total: cartonCount, signed: signedCartonCount })}</small>
      ) : null}
      {unmatchedCount > 0 ? <small>{tr('receipts.unmatched', { count: unmatchedCount })}</small> : null}
    </>
  )
}

/** 「入库单据」页签：这家店的供应商进货单和仓库订单，能入库、撤销入库。 */
export default function ReceiptsTab({
  storeCode,
  storeName,
  today,
  filters,
  summary,
  version,
  active,
  tr,
  errorText,
  onFiltersChange,
  onOpenReceipt,
  onChanged,
}: {
  storeCode: string
  storeName: string
  today: string
  filters: ReceiptFilters
  summary: ReceiptSummary | null
  version: number
  active: boolean
  tr: Tr
  errorText: (error: unknown) => string | null
  onFiltersChange: (filters: ReceiptFilters) => void
  onOpenReceipt: (documentType: ReceiptDocumentType, documentGuid: string) => void
  onChanged: () => void
}) {
  const filterKey = JSON.stringify([storeCode, filters])
  const [paging, setPaging] = useState({ filterKey, page: 1, pageSize: DEFAULT_PAGE_SIZE })
  const page = paging.filterKey === filterKey ? paging.page : 1
  const { pageSize } = paging
  const [keyword, setKeyword] = useState(filters.keyword)
  useEffect(() => setKeyword(filters.keyword), [filters.keyword])

  const request = useKeyedRequest(
    JSON.stringify([filterKey, today, page, pageSize, version]),
    (signal) => getReceipts({ ...toReceiptListQuery(storeCode, filters, today), page, pageSize }, signal),
    active,
  )
  const loadError = request.error ? errorText(request.error) : null
  const shownPage = request.data && !request.loading ? clampPage(page, pageSize, request.data.total) : page
  useEffect(() => {
    if (shownPage !== page) setPaging({ filterKey, page: shownPage, pageSize })
  }, [filterKey, page, pageSize, shownPage])

  const update = (patch: Partial<ReceiptFilters>) => onFiltersChange({ ...filters, ...patch })
  // 卡片上的数不限日期，点它就把日期也放开，列表条数才对得上；再点一下取消。
  const toggleStatus = (status: ReceiptStatus) =>
    onFiltersChange(filters.status === status ? DEFAULT_RECEIPT_FILTERS : { ...DEFAULT_RECEIPT_FILTERS, status, range: 0 })

  const columns: ColumnsType<ReceiptDocument> = [
    {
      title: tr('receipts.columns.type'),
      key: 'type',
      // 英文的「Warehouse order」要 130 才放得下。
      width: 130,
      render: (_, { documentType }) => <Tag className="store-inventory-tag">{documentTypeLabel(documentType, tr)}</Tag>,
    },
    {
      title: tr('receipts.columns.no'),
      key: 'no',
      width: 170,
      ellipsis: true,
      render: (_, { documentNo }) => documentNo || <EmptyCell />,
    },
    {
      title: tr('receipts.columns.supplier'),
      key: 'supplier',
      width: 170,
      ellipsis: true,
      render: (_, document) => (document.documentType === 'order'
        ? tr('supplier.warehouse')
        : supplierLabel(document.supplierCode, document.supplierName, tr)),
    },
    {
      title: tr('receipts.columns.date'),
      key: 'date',
      width: 110,
      render: (_, { documentType, documentDate }) => (documentType === 'order'
        ? tr('receipts.dispatched', { date: formatDay(documentDate, today) })
        : formatDay(documentDate, today)),
    },
    {
      title: tr('receipts.columns.size'),
      key: 'size',
      width: 150,
      render: (_, { lineCount, quantity }) => tr('receipts.size', { count: lineCount, quantity: formatQuantity(quantity) }),
    },
    {
      title: tr('receipts.columns.status'),
      key: 'status',
      width: 200,
      render: (_, document) => (
        <>
          <ReceiptStatusTag status={document.status} tr={tr} />
          <StatusNotes document={document} today={today} tr={tr} />
        </>
      ),
    },
    {
      title: tr('receipts.columns.receivedAt'),
      key: 'receivedAt',
      width: 120,
      render: (_, { receivedAt }) => (receivedAt ? momentLabel(receivedAt, today, tr) : <EmptyCell />),
    },
    {
      title: tr('receipts.columns.method'),
      key: 'method',
      width: 130,
      render: (_, { method }) => (method ? methodLabel(method, tr) : <EmptyCell />),
    },
    {
      title: tr('receipts.columns.operator'),
      key: 'operator',
      width: 130,
      ellipsis: true,
      render: (_, { receivedAt, operatorName }) => (receivedAt ? operatorName ?? tr('system') : <EmptyCell />),
    },
    {
      title: '',
      key: 'action',
      width: 150,
      fixed: 'right',
      render: (_, document) => {
        const { documentType, documentGuid } = document
        return (
          <span className="store-inventory-actions">
            <LinkButton onClick={() => onOpenReceipt(documentType, documentGuid)}>
              {openReceiptLabel(documentType, document, tr)}
            </LinkButton>
            {document.canUndo ? (
              <UndoReceiptButton
                documentType={documentType}
                documentGuid={documentGuid}
                storeName={storeName}
                received={{ lineCount: document.receivedLineCount, quantity: document.receivedQuantity }}
                onChanged={onChanged}
              />
            ) : null}
          </span>
        )
      },
    },
  ]

  const pendingCount = summary ? summary.pendingInvoiceCount + summary.pendingOrderCount : null
  const undoneReasons = Object.entries(summary?.undoneLast30DaysByReason ?? {}) as [UndoReason, number][]

  return (
    <div className="store-inventory-stack">
      <Alert type="info" showIcon message={tr('receipts.hint')} />

      <div className="store-inventory-kpis">
        <KpiTile
          label={tr('receipts.kpi.pending')}
          value={pendingCount === null ? null : formatQuantity(pendingCount)}
          note={summary ? tr('receipts.kpi.byType', { invoices: summary.pendingInvoiceCount, orders: summary.pendingOrderCount }) : null}
          tone={pendingCount ? 'warning' : undefined}
          selected={filters.status === 'pending'}
          onClick={() => toggleStatus('pending')}
        />
        <KpiTile
          label={tr('receipts.kpi.partial')}
          value={summary && formatQuantity(summary.partialCount)}
          note={tr('receipts.kpi.partialNote')}
          selected={filters.status === 'partial'}
          onClick={() => toggleStatus('partial')}
        />
        <KpiTile
          label={tr('receipts.kpi.today')}
          value={summary && tr('receipts.kpi.pieces', { quantity: formatQuantity(summary.receivedTodayQuantity) })}
          note={summary
            ? tr('receipts.kpi.byType', { invoices: summary.receivedTodayInvoiceCount, orders: summary.receivedTodayOrderCount })
            : null}
        />
        <KpiTile
          label={tr('receipts.kpi.undone')}
          value={summary && tr('receipts.kpi.times', { total: formatQuantity(summary.undoneLast30DaysCount) })}
          note={undoneReasons.map(([reason, total]) => `${undoReasonLabel(reason, tr)} ${total}`).join(' · ')}
        />
      </div>

      <div className="store-inventory-toolbar">
        <Segmented<ReceiptDocumentType | 'all'>
          aria-label={tr('receipts.columns.type')}
          value={filters.documentType ?? 'all'}
          options={[
            { value: 'all', label: tr('receipts.typeAll') },
            { value: 'invoice', label: documentTypeLabel('invoice', tr) },
            { value: 'order', label: documentTypeLabel('order', tr) },
          ]}
          onChange={(value) => update({ documentType: value === 'all' ? undefined : value })}
        />
        <Select<ReceiptStatus | 'all'>
          className="store-inventory-status"
          aria-label={tr('receipts.columns.status')}
          value={filters.status ?? 'all'}
          options={[
            { value: 'all', label: tr('stocks.statusAll') },
            ...RECEIPT_STATUSES.map((status) => ({ value: status, label: receiptStatusLabel(status, tr) })),
          ]}
          onChange={(value) => update({ status: value === 'all' ? undefined : value })}
        />
        <Select<ReceiptRange>
          className="store-inventory-range"
          aria-label={tr('receipts.columns.date')}
          value={filters.range}
          options={RECEIPT_RANGES.map((value) => ({
            value,
            label: value === 0 ? tr('receipts.rangeAll') : tr('receipts.rangeDays', { days: value }),
          }))}
          onChange={(range) => update({ range })}
        />
        <Input.Search
          className="store-inventory-search"
          aria-label={tr('receipts.searchPlaceholder')}
          placeholder={tr('receipts.searchPlaceholder')}
          allowClear
          value={keyword}
          onChange={(event) => setKeyword(event.target.value)}
          onSearch={(value) => update({ keyword: value.trim() })}
        />
      </div>

      {loadError ? <LoadErrorAlert message={loadError} tr={tr} onRetry={request.reload} /> : null}

      <section className="store-inventory-panel" aria-label={tr('tabs.receipts')}>
        <MeasuredTable<ReceiptDocument>
          metricId="pos-admin.store-inventory.receipts-table"
          className="store-inventory-table"
          size="small"
          rowKey="documentGuid"
          loading={request.loading}
          columns={columns}
          dataSource={request.data?.items ?? []}
          scroll={{ x: 1460 }}
          locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={tr('receipts.empty')} /> }}
          pagination={{
            size: 'small',
            current: page,
            pageSize,
            total: request.data?.total ?? 0,
            showSizeChanger: true,
            pageSizeOptions: [20, 50, 100],
            showTotal: (total) => tr('pagination.total', { total: formatQuantity(total) }),
            onChange: (nextPage, nextPageSize) =>
              setPaging({ filterKey, page: nextPageSize === pageSize ? nextPage : 1, pageSize: nextPageSize }),
          }}
        />
      </section>
    </div>
  )
}

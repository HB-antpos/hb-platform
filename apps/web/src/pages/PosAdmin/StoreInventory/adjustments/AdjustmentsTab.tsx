import { PlusOutlined } from '@ant-design/icons'
import { Button, DatePicker, Image, Input, Segmented, Select } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import dayjs from 'dayjs'
import { useEffect, useState } from 'react'

import { MeasuredTable } from '../../../../components/MeasuredTable'
import { useIsMobile } from '../../../../hooks/useIsMobile'
import { ADJUSTMENT_SUMMARY_MAX_DAYS } from '../../../../services/storeStockAdjustmentService'
import type { StockAdjustmentKind, StockAdjustmentReason, StoreInventorySetting } from '../../../../types/storeInventory'
import type { StockAdjustment } from '../../../../types/storeStockAdjustment'
import { adjustKindLabel, adjustReasonLabel, momentLabel } from '../labels'
import { formatMoney, formatSigned } from '../logic'
import { LoadErrorAlert } from '../parts'
import { EmptyCell, Mark } from '../StockMarks'
import { emptyText, paginationOf, ProductInfo } from '../tabParts'
import type { Tr } from '../text'
import AdjustmentDrawer from './AdjustmentDrawer'
import { KindCards, StoreStats } from './AdjustmentStats'
import { ADJUSTMENT_KINDS, rangeOf, reasonsOf, withKinds, withRange, type AdjustmentFilters } from './filters'
import { signedQuantity } from './logic'
import { useAdjustmentText } from './text'
import UndoAdjustmentButton from './UndoAdjustmentButton'
import { useAdjustments } from './useAdjustments'
import './adjustments.css'

const DATE_FORMAT = 'YYYY-MM-DD'

/** 「自用和损耗」页签：自用、损耗、其它入库和出库的统计、登记和撤销。 */
export default function AdjustmentsTab({
  store,
  hasManyStores,
  today,
  filters,
  version,
  active,
  tr,
  errorText,
  onFiltersChange,
  onChanged,
}: {
  store: StoreInventorySetting
  /** 启用了库存的店不止一家，统计才能切「全部分店」 */
  hasManyStores: boolean
  today: string
  filters: AdjustmentFilters
  version: number
  active: boolean
  tr: Tr
  errorText: (error: unknown) => string | null
  onFiltersChange: (filters: AdjustmentFilters) => void
  onChanged: () => void
}) {
  const t = useAdjustmentText()
  const isMobile = useIsMobile()
  const { storeCode } = store
  const allStores = filters.allStores && hasManyStores
  const { summary, list } = useAdjustments({ storeCode, today, filters, allStores, version, active })
  const loadError = summary.error ?? list.error
  const loadErrorText = loadError ? errorText(loadError) : null
  const [keyword, setKeyword] = useState(filters.keyword)
  useEffect(() => setKeyword(filters.keyword), [filters.keyword])
  // 每次打开登记都换一个 key，重新开一份草稿；关上之后留着，收起的动画里内容不会先空掉。
  const [recording, setRecording] = useState({ times: 0, open: false })

  const range = rangeOf(filters, today)
  const items = list.data?.items ?? []
  // 没权限看金额的，接口一个金额都不给，这一列就不出现。
  const hasAmounts = [...summary.rows ?? [], ...items].some(({ amount }) => amount !== undefined)

  const columns: ColumnsType<StockAdjustment> = [
    { title: t('columns.at'), key: 'at', width: 102, render: (_, { occurredAt }) => momentLabel(occurredAt, today, tr) },
    { title: t('columns.kind'), key: 'kind', width: 80, render: (_, { kind }) => adjustKindLabel(kind, tr) },
    {
      title: tr('stocks.columns.product'),
      key: 'product',
      width: 240,
      render: (_, item) => <ProductInfo product={item} tr={tr} />,
    },
    {
      title: t('columns.quantity'),
      key: 'quantity',
      width: 58,
      align: 'right',
      render: (_, item) => {
        const quantity = signedQuantity(item)
        return <b className={quantity > 0 ? 'store-inventory-positive' : undefined}>{formatSigned(quantity)}</b>
      },
    },
    { title: t('columns.reason'), key: 'reason', width: 116, render: (_, { reason }) => adjustReasonLabel(reason, tr) },
    { title: t('columns.note'), key: 'note', width: 120, ellipsis: true, render: (_, { note }) => note || <EmptyCell /> },
    {
      title: t('columns.photos'),
      key: 'photos',
      width: 108,
      render: (_, item) => (item.photoUrls.length > 0 ? <Photos item={item} t={t} /> : <EmptyCell />),
    },
    ...(hasAmounts ? [{
      title: t('columns.amount'),
      key: 'amount',
      width: 84,
      align: 'right' as const,
      render: (_: unknown, { amount }: StockAdjustment) => (amount === undefined ? <EmptyCell /> : formatMoney(amount)),
    }] : []),
    {
      title: t('columns.operator'),
      key: 'operator',
      width: 102,
      ellipsis: true,
      render: (_, { operatorName }) => operatorName || tr('system'),
    },
    {
      // 撤过的写谁什么时候撤的，没撤的给按钮：两样不会同时有，合成一列，不用横滚就看得到。
      title: t('columns.undo'),
      key: 'undo',
      width: 128,
      fixed: isMobile ? undefined : 'right',
      render: (_, item) => {
        const { isReversed, reversedAt, reversedByName } = item
        if (isReversed) {
          return (
            <>
              <Mark tone="none">{t('reversed')}</Mark>
              {reversedAt ? (
                <small>{t('reversedBy', { time: momentLabel(reversedAt, today, tr), name: reversedByName || tr('system') })}</small>
              ) : null}
            </>
          )
        }
        return store.canAdjust
          ? <UndoAdjustmentButton item={item} tr={tr} errorText={errorText} onChanged={onChanged} />
          : <EmptyCell />
      },
    },
  ]

  return (
    <div className="store-inventory-stack">
      <div className="store-inventory-toolbar">
        <Select<StockAdjustmentKind[]>
          mode="multiple"
          className="store-adjust-kinds-filter"
          aria-label={t('columns.kind')}
          placeholder={t('filters.kinds')}
          maxTagCount="responsive"
          allowClear
          value={[...filters.kinds]}
          options={ADJUSTMENT_KINDS.map((kind) => ({ value: kind, label: adjustKindLabel(kind, tr) }))}
          onChange={(kinds) => onFiltersChange(withKinds(filters, kinds))}
        />
        <Select<StockAdjustmentReason | 'all'>
          className="store-inventory-status"
          aria-label={t('columns.reason')}
          value={filters.reason ?? 'all'}
          options={[
            { value: 'all', label: t('filters.reasonAll') },
            ...reasonsOf(filters.kinds).map((reason) => ({ value: reason, label: adjustReasonLabel(reason, tr) })),
          ]}
          onChange={(value) => onFiltersChange({ ...filters, reason: value === 'all' ? undefined : value })}
        />
        <DatePicker.RangePicker
          className="store-adjust-range"
          aria-label={t('filters.range')}
          allowClear={false}
          value={[dayjs(range.from), dayjs(range.to)]}
          // 统计一次最多看 400 天，再长接口不给。
          disabledDate={(date, { from }) => date.format(DATE_FORMAT) > today
            || Boolean(from && Math.abs(date.diff(from, 'day')) >= ADJUSTMENT_SUMMARY_MAX_DAYS)}
          onChange={(dates) => {
            if (!dates?.[0] || !dates[1]) return
            onFiltersChange(withRange(filters, { from: dates[0].format(DATE_FORMAT), to: dates[1].format(DATE_FORMAT) }, today))
          }}
        />
        <Input.Search
          className="store-inventory-search"
          aria-label={t('filters.search')}
          placeholder={t('filters.search')}
          allowClear
          value={keyword}
          onChange={(event) => setKeyword(event.target.value)}
          onSearch={(value) => onFiltersChange({ ...filters, keyword: value.trim() })}
        />
        {store.canAdjust ? (
          <Button
            type="primary"
            className="store-adjust-record"
            icon={<PlusOutlined />}
            onClick={() => setRecording(({ times }) => ({ times: times + 1, open: true }))}
          >
            {t('record')}
          </Button>
        ) : null}
      </div>

      {loadErrorText ? (
        <LoadErrorAlert
          message={loadErrorText}
          tr={tr}
          onRetry={() => {
            summary.reload()
            list.reload()
          }}
        />
      ) : null}

      <div className="store-tab-line">
        <p className="store-inventory-hint"><b>{t('summary.title')}</b> {t('summary.note')}</p>
        {hasManyStores ? (
          <Segmented<boolean>
            size="small"
            aria-label={t('summary.scope')}
            value={allStores}
            options={[{ value: false, label: t('summary.thisStore') }, { value: true, label: t('summary.allStores') }]}
            onChange={(value) => onFiltersChange({ ...filters, allStores: value })}
          />
        ) : null}
      </div>
      <KindCards
        rows={summary.rows}
        selected={filters.kinds}
        t={t}
        tr={tr}
        // 点一张只看这一种，再点一下取消。
        onPick={(kind) => onFiltersChange(withKinds(filters, filters.kinds.length === 1 && filters.kinds[0] === kind ? [] : [kind]))}
      />
      {allStores && summary.rows ? <StoreStats rows={summary.rows} loading={summary.loading} t={t} tr={tr} /> : null}

      <section className="store-inventory-panel" aria-label={tr('tabs.adjustments')}>
        <MeasuredTable<StockAdjustment>
          metricId="pos-admin.store-inventory.adjustments-table"
          className="store-inventory-table store-tab-table"
          size="small"
          rowKey="adjustmentGuid"
          loading={list.loading}
          columns={columns}
          dataSource={items}
          scroll={{ x: columns.reduce((width, column) => width + Number(column.width), 0) }}
          locale={emptyText(t('empty'))}
          pagination={paginationOf(list, tr)}
          rowClassName={({ isReversed }) => (isReversed ? 'store-inventory-row-undone' : '')}
        />
      </section>

      {store.canAdjust && recording.times > 0 ? (
        <AdjustmentDrawer
          key={recording.times}
          open={recording.open && active}
          storeCode={storeCode}
          today={today}
          tr={tr}
          errorText={errorText}
          onClose={() => setRecording((current) => ({ ...current, open: false }))}
          onChanged={onChanged}
        />
      ) : null}
    </div>
  )
}

/** 一笔登记的照片，最多三张，点开看大图、左右翻。 */
function Photos({ item, t }: { item: StockAdjustment; t: Tr }) {
  const product = item.productName || item.itemNumber || ''
  return (
    <Image.PreviewGroup>
      <span className="store-adjust-thumbs">
        {/* 照片地址带签名，不能走会换缩略图地址的商品图组件。 */}
        {item.photoUrls.map((url) => (
          <Image key={url} src={url} width={28} height={28} loading="lazy" preview={{ mask: '' }} alt={t('photoOf', { product })} />
        ))}
      </span>
    </Image.PreviewGroup>
  )
}

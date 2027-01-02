import { Empty, Select, Skeleton } from 'antd'
import type { ColumnsType } from 'antd/es/table'

import { MeasuredTable } from '../../../../components/MeasuredTable'
import type { ForecastBand, ForecastCheck, ForecastItem, ForecastSupplier, ForecastVerdict } from '../../../../types/storeStocktake'
import { forecastGapLabel } from '../labels'
import { formatDay, formatQuantity, percentOf } from '../logic'
import { KpiTile, LinkButton, LoadErrorAlert } from '../parts'
import { classNames, EmptyCell, OversoldMark, StockQuantity } from '../StockMarks'
import { emptyText, ProductInfo, TabPanel } from '../tabParts'
import type { Tr } from '../text'
import { FORECAST_RANGES, type ForecastFilters, type ForecastRange } from './filters'
import { bandBars, bandLabel, deviationText, forecastSupplierLabel, reasonLabel, verdictLabel } from './logic'
import { useForecastText } from './text'
import { useForecastCheck } from './useForecastCheck'
import './forecastCheck.css'

const BAND_CLASSES: Record<ForecastBand, string> = {
  'under-30': 'is-far',
  'under-10': 'is-near',
  within: 'is-within',
  'over-10': 'is-near',
  'over-30': 'is-far',
}

const VERDICT_CLASSES: Record<ForecastVerdict, string> = {
  trusted: 'is-trusted',
  high: 'is-high',
  low: 'is-low',
  few: 'is-few',
}

/** 「预测校验」页签：拿盘点那一刻的预测值和实盘比，看没盘过的商品预测能信几分。只有能管理分店库存的账号看得到。 */
export default function ForecastTab({ storeCode, today, filters, version, active, tr, errorText, onFiltersChange, onOpenCount }: {
  storeCode: string
  today: string
  filters: ForecastFilters
  version: number
  active: boolean
  tr: Tr
  errorText: (error: unknown) => string | null
  onFiltersChange: (filters: ForecastFilters) => void
  onOpenCount: (countGuid: string) => void
}) {
  const t = useForecastText()
  const { check, suppliers, error, loading, reload } = useForecastCheck({ storeCode, filters, version, active })
  const loadError = error ? errorText(error) : null
  const { days, supplierCode } = filters
  const nameOf = (supplier: ForecastSupplier) => forecastSupplierLabel(supplier, t, tr)
  const selected = suppliers.find((supplier) => supplier.supplierCode === supplierCode)
  const pick = (code: string | undefined) => onFiltersChange({ ...filters, supplierCode: code === supplierCode ? undefined : code })

  return (
    <div className="store-inventory-stack">
      <div className="store-inventory-toolbar">
        <Select<ForecastRange>
          className="store-forecast-range"
          aria-label={t('filters.range')}
          value={days}
          options={FORECAST_RANGES.map((value) => ({ value, label: t('filters.rangeDays', { days: value }) }))}
          onChange={(value) => onFiltersChange({ ...filters, days: value })}
        />
        <Select<string>
          className="store-inventory-supplier"
          aria-label={tr('stocks.columns.supplier')}
          showSearch
          optionFilterProp="label"
          value={supplierCode ?? ''}
          options={[
            { value: '', label: tr('stocks.supplierAll') },
            ...suppliers.flatMap((supplier) => (supplier.supplierCode
              ? [{
                value: supplier.supplierCode,
                label: tr('stocks.supplierOption', { name: nameOf(supplier), total: formatQuantity(supplier.comparedCount) }),
              }]
              : [])),
          ]}
          onChange={(value) => onFiltersChange({ ...filters, supplierCode: value || undefined })}
        />
      </div>

      {loadError ? <LoadErrorAlert message={loadError} tr={tr} onRetry={reload} /> : null}
      {!check && !loadError ? <Skeleton active paragraph={{ rows: 8 }} /> : null}
      {check && check.comparedCount === 0 ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={supplierCode ? t('empty.ofSupplier', { days }) : (
            <>
              <b>{t('empty.title', { days })}</b>
              <p className="store-inventory-hint">{t('empty.hint')}</p>
            </>
          )}
        />
      ) : null}
      {check && check.comparedCount > 0 ? <Kpis check={check} t={t} /> : null}
      {/* 选中的供应商一个都没有时，供应商表留着，好换一家看。 */}
      {check && suppliers.length > 0 ? (
        <div className="store-tab-columns">
          {check.comparedCount > 0 ? <Bands check={check} t={t} /> : null}
          <TabPanel
            title={t('suppliers.title')}
            note={supplierCode ? (
              <>
                {t('suppliers.only', { supplier: selected ? nameOf(selected) : supplierCode })}{' '}
                <LinkButton onClick={() => onFiltersChange({ ...filters, supplierCode: undefined })}>{t('suppliers.all')}</LinkButton>
              </>
            ) : t('suppliers.note')}
          >
            <MeasuredTable<ForecastSupplier>
              metricId="pos-admin.store-inventory.forecast-suppliers-table"
              className="store-inventory-table store-tab-table"
              size="small"
              rowKey={(supplier) => supplier.supplierCode ?? ''}
              loading={loading}
              columns={supplierColumns(t, tr, supplierCode)}
              dataSource={suppliers}
              scroll={{ x: 680, y: 480 }}
              pagination={false}
              rowClassName={(supplier) => classNames(
                supplier.supplierCode && 'store-tab-row-pick',
                supplierCode && supplier.supplierCode === supplierCode && 'store-tab-row-selected',
              )}
              // 没有供应商的那一行没有编码可以筛，不能点。
              onRow={(supplier) => ({ onClick: supplier.supplierCode ? () => pick(supplier.supplierCode) : undefined })}
            />
          </TabPanel>
        </div>
      ) : null}
      {check && check.comparedCount > 0 ? (
        <TabPanel title={t('items.title')} note={t('items.note')}>
          <MeasuredTable<ForecastItem>
            metricId="pos-admin.store-inventory.forecast-items-table"
            className="store-inventory-table store-tab-table"
            size="small"
            rowKey={({ countGuid, productCode, setCodeId }) => `${countGuid}/${productCode}/${setCodeId}`}
            loading={loading}
            columns={itemColumns(today, t, tr, onOpenCount)}
            dataSource={check.items}
            scroll={{ x: 1120 }}
            locale={emptyText(t('items.empty'))}
            pagination={false}
          />
        </TabPanel>
      ) : null}
    </div>
  )
}

function Kpis({ check, t }: { check: ForecastCheck; t: Tr }) {
  const { comparedCount, withinCount, overCount, underCount } = check
  return (
    <div className="store-inventory-kpis">
      <KpiTile label={t('kpi.compared')} value={formatQuantity(comparedCount)} note={t('kpi.comparedNote')} />
      <KpiTile
        label={t('kpi.within')}
        value={<span className="store-inventory-positive">{percentOf(withinCount, comparedCount)}</span>}
        note={t('kpi.withinNote')}
      />
      <KpiTile label={t('kpi.over')} value={percentOf(overCount, comparedCount)} note={t('kpi.overNote')} />
      <KpiTile label={t('kpi.under')} value={percentOf(underCount, comparedCount)} note={t('kpi.underNote')} />
    </div>
  )
}

/** 五档各有多少商品：一档一条，名称和个数都写出来，不只靠颜色认。 */
function Bands({ check: { bands, comparedCount }, t }: { check: ForecastCheck; t: Tr }) {
  return (
    <TabPanel title={t('bands.title')}>
      <ul className="store-forecast-bands">
        {bandBars(bands).map(({ band, count, share }) => (
          <li key={band}>
            <span>{bandLabel(band, t)}</span>
            <i aria-hidden="true"><em className={BAND_CLASSES[band]} style={{ width: `${share * 100}%` }} /></i>
            <b>{t('bands.value', { percent: percentOf(count, comparedCount) ?? '', total: formatQuantity(count) })}</b>
          </li>
        ))}
      </ul>
      <p className="store-inventory-hint store-forecast-note">{t('bands.note')}</p>
    </TabPanel>
  )
}

function supplierColumns(t: Tr, tr: Tr, selected: string | undefined): ColumnsType<ForecastSupplier> {
  const share = (title: string, width: number, pick: (supplier: ForecastSupplier) => number) => ({
    title,
    key: title,
    width,
    align: 'right' as const,
    render: (_: unknown, supplier: ForecastSupplier) => percentOf(pick(supplier), supplier.comparedCount) ?? <EmptyCell />,
  })
  return [
    {
      title: tr('stocks.columns.supplier'),
      key: 'supplier',
      width: 142,
      render: (_, supplier) => {
        const name = forecastSupplierLabel(supplier, t, tr)
        // 点击由整行处理；这里是按钮，只为键盘也能选。
        return supplier.supplierCode
          ? <button type="button" className="store-tab-pick" aria-pressed={supplier.supplierCode === selected}>{name}</button>
          : name
      },
    },
    {
      title: t('suppliers.columns.counted'),
      key: 'counted',
      width: 84,
      align: 'right',
      render: (_, { comparedCount }) => formatQuantity(comparedCount),
    },
    share(t('suppliers.columns.within'), 84, ({ withinCount }) => withinCount),
    share(t('suppliers.columns.over'), 52, ({ overCount }) => overCount),
    share(t('suppliers.columns.under'), 52, ({ underCount }) => underCount),
    {
      title: t('suppliers.columns.average'),
      key: 'average',
      width: 72,
      align: 'right',
      render: (_, { averageDeviation }) => (averageDeviation === undefined ? <EmptyCell /> : deviationText(averageDeviation)),
    },
    {
      title: t('suppliers.columns.verdict'),
      key: 'verdict',
      render: (_, { verdict }) => (
        <span className={`store-forecast-verdict ${VERDICT_CLASSES[verdict]}`}>{verdictLabel(verdict, t)}</span>
      ),
    },
  ]
}

function itemColumns(today: string, t: Tr, tr: Tr, onOpenCount: (countGuid: string) => void): ColumnsType<ForecastItem> {
  return [
    { title: tr('stocks.columns.product'), key: 'product', width: 280, render: (_, item) => <ProductInfo product={item} tr={tr} /> },
    {
      title: tr('stocks.columns.supplier'),
      key: 'supplier',
      width: 130,
      ellipsis: true,
      render: (_, item) => forecastSupplierLabel(item, t, tr),
    },
    {
      title: t('items.columns.counted'),
      key: 'counted',
      width: 136,
      render: (_, { countGuid, countedAt, areaName }) => (
        <LinkButton onClick={() => onOpenCount(countGuid)}>
          {formatDay(countedAt, today)} · {areaName || tr('movements.singleCount')}
        </LinkButton>
      ),
    },
    {
      title: t('items.columns.predicted'),
      key: 'predicted',
      width: 116,
      align: 'right',
      render: (_, { predictedQuantity, likelyReason }) => (
        <>
          <StockQuantity figures={{ source: 'predicted', quantity: predictedQuantity }} />{' '}
          {/* 进货没录进系统的，那一刻预测已经卖超，只能显示 0。 */}
          <OversoldMark figures={{ isOversold: likelyReason === 'unrecorded-receipt' }} tr={tr} />
        </>
      ),
    },
    {
      title: t('items.columns.actual'),
      key: 'actual',
      width: 62,
      align: 'right',
      render: (_, { countedQuantity }) => <b>{formatQuantity(countedQuantity)}</b>,
    },
    {
      title: t('items.columns.gap'),
      key: 'gap',
      width: 160,
      align: 'right',
      render: (_, { predictedQuantity, countedQuantity, difference }) => (
        <span className={difference > 0 ? 'store-forecast-over' : 'store-inventory-positive'}>
          {forecastGapLabel(predictedQuantity, countedQuantity, tr)}
        </span>
      ),
    },
    {
      title: t('items.columns.reason'),
      key: 'reason',
      width: 236,
      render: (_, { likelyReason }) => (likelyReason ? reasonLabel(likelyReason, t) : <EmptyCell />),
    },
  ]
}

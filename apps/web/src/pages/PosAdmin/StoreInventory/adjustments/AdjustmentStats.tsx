import type { ColumnsType } from 'antd/es/table'

import { MeasuredTable } from '../../../../components/MeasuredTable'
import type { StockAdjustmentKind } from '../../../../types/storeInventory'
import type { StockAdjustmentSummaryRow } from '../../../../types/storeStockAdjustment'
import { adjustKindLabel, adjustReasonLabel } from '../labels'
import { formatMoney, formatQuantity } from '../logic'
import { KpiTile } from '../parts'
import { EmptyCell } from '../StockMarks'
import { TabPanel } from '../tabParts'
import type { Tr } from '../text'
import { ADJUSTMENT_KINDS } from './filters'
import { statsByKind, statsByStore, type StatLine, type StoreStat } from './logic'

/** 3 笔 · $71.30；没权限看金额的只写几笔，一笔都没录进货价的不写成 $0.00。 */
function recordsText({ count, amount, missingCostCount }: StatLine, t: Tr): string {
  const money = amount === null ? null : missingCostCount === count ? t('summary.noCost') : formatMoney(amount)
  return [t('summary.records', { count }), money].filter(Boolean).join(' · ')
}

/** 金额里少算了几笔，写出来，不然看着像全部；一笔都没录的，recordsText 已经写了。 */
function MissingCost({ line: { count, amount, missingCostCount }, t }: { line: StatLine; t: Tr }) {
  if (amount === null || missingCostCount === 0 || missingCostCount === count) return null
  return <span className="store-adjust-stat-missing">{t('summary.missingCost', { count: missingCostCount })}</span>
}

/** 四种类型各一张卡：几件、几笔、按进货价多少钱，下面按原因分开。点一张，下面的记录只看这一种。 */
export function KindCards({ rows, selected, t, tr, onPick }: {
  /** 还没取到时是空的，显示骨架 */
  rows: readonly StockAdjustmentSummaryRow[] | null
  selected: readonly StockAdjustmentKind[]
  t: Tr
  tr: Tr
  onPick: (kind: StockAdjustmentKind) => void
}) {
  return (
    <div className="store-inventory-kpis">
      {statsByKind(rows ?? []).map((stat) => (
        <KpiTile
          key={stat.kind}
          label={adjustKindLabel(stat.kind, tr)}
          value={rows && t('summary.pieces', { quantity: formatQuantity(stat.quantity) })}
          note={rows ? <KindNote stat={stat} t={t} tr={tr} /> : null}
          selected={selected.includes(stat.kind)}
          onClick={() => onPick(stat.kind)}
        />
      ))}
    </div>
  )
}

function KindNote({ stat, t, tr }: { stat: ReturnType<typeof statsByKind>[number]; t: Tr; tr: Tr }) {
  if (stat.count === 0) return <>{t('summary.none')}</>
  return (
    <>
      <span className="store-adjust-stat-total">{recordsText(stat, t)}</span>
      {stat.reasons.map((line) => (
        <span key={line.reason} className="store-adjust-stat-line">
          <span>{adjustReasonLabel(line.reason, tr)}</span>
          <span>{t('summary.pieces', { quantity: formatQuantity(line.quantity) })} · {recordsText(line, t)}</span>
        </span>
      ))}
      <MissingCost line={stat} t={t} />
    </>
  )
}

/** 全部分店：一家店一行，最后一行合计。四种类型有加有减，分开列，不加在一起。 */
export function StoreStats({ rows, loading, t, tr }: {
  rows: readonly StockAdjustmentSummaryRow[]
  loading: boolean
  t: Tr
  tr: Tr
}) {
  const stores = statsByStore(rows)
  const totals = statsByKind(rows)
  const cell = (line: StatLine) => (line.count === 0 ? <EmptyCell /> : (
    <>
      {t('summary.pieces', { quantity: formatQuantity(line.quantity) })}
      <small>{recordsText(line, t)}</small>
      <MissingCost line={line} t={t} />
    </>
  ))
  const columns: ColumnsType<StoreStat> = [
    { title: tr('store'), key: 'store', width: 200, render: (_, { storeCode, storeName }) => <b>{storeCode} {storeName}</b> },
    ...ADJUSTMENT_KINDS.map((kind) => ({
      title: adjustKindLabel(kind, tr),
      key: kind,
      width: 150,
      render: (_: unknown, { kinds }: StoreStat) => cell(kinds[kind]),
    })),
  ]
  return (
    <TabPanel title={t('summary.allStores')} note={t('summary.note')}>
      <MeasuredTable<StoreStat>
        metricId="pos-admin.store-inventory.adjustment-stores-table"
        className="store-inventory-table store-tab-table"
        size="small"
        rowKey="storeCode"
        loading={loading}
        columns={columns}
        dataSource={stores}
        scroll={{ x: 800 }}
        pagination={false}
        locale={{ emptyText: t('summary.none') }}
        summary={() => (stores.length > 1 ? (
          <MeasuredTable.Summary.Row className="store-adjust-total-row">
            <MeasuredTable.Summary.Cell index={0}>{t('summary.total')}</MeasuredTable.Summary.Cell>
            {totals.map((stat, index) => (
              <MeasuredTable.Summary.Cell key={stat.kind} index={index + 1}>{cell(stat)}</MeasuredTable.Summary.Cell>
            ))}
          </MeasuredTable.Summary.Row>
        ) : null)}
      />
    </TabPanel>
  )
}

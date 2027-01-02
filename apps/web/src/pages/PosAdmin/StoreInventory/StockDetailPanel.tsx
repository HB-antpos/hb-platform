import { Empty, Skeleton } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import { useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'

import { MeasuredTable } from '../../../components/MeasuredTable'
import { useKeyedRequest } from '../../../hooks/useKeyedRequest'
import { getStockDetail, getStockMovements } from '../../../services/storeInventoryService'
import { useAuthStore } from '../../../store/auth'
import type { ReceiptDocumentType, StockFigures, StockMovement, StockSource, StockStep } from '../../../types/storeInventory'
import { countStepLabel, forecastGapLabel, methodLabel, movementKindLabel, movementReason, supplierLabel } from './labels'
import { APPROX, formatDay, formatQuantity, formatSigned, isSameDay, timeOf } from './logic'
import { LinkButton, LoadErrorAlert } from './parts'
import { EmptyCell, Mark, StockQuantity } from './StockMarks'
import type { Tr } from './text'
import TicketList from './TicketList'

const MOVEMENT_PAGE_SIZE = 10

type OpenReceipt = (documentType: ReceiptDocumentType, documentGuid: string) => void

/** 展开的一行：左边这个数怎么算出来的，右边每一笔进出。套装传子项编号，只看这个子项的。 */
export default function StockDetailPanel({ storeCode, productCode, setCodeId, today, version, tr, errorText, onOpenReceipt, onOpenCount }: {
  storeCode: string
  productCode: string
  setCodeId?: string
  today: string
  version: number
  tr: Tr
  errorText: (error: unknown) => string | null
  onOpenReceipt: OpenReceipt
  onOpenCount: (countGuid: string) => void
}) {
  return (
    <div className="store-inventory-detail">
      <section>
        <h3>{tr('calc.title')}</h3>
        <Calculation {...{ storeCode, productCode, setCodeId, today, version, tr, errorText }} />
      </section>
      <section>
        <h3>{tr('movements.title')}</h3>
        <Movements {...{ storeCode, productCode, setCodeId, today, version, tr, errorText, onOpenReceipt, onOpenCount }} />
      </section>
    </div>
  )
}

interface SlotProps {
  storeCode: string
  productCode: string
  setCodeId?: string
  today: string
  version: number
  tr: Tr
  errorText: (error: unknown) => string | null
}

// ---- 怎么算出来的 ----

function stepLabel(step: StockStep, today: string, tr: Tr): string {
  const date = formatDay(step.date, today)
  switch (step.kind) {
    case 'start':
      return tr('calc.start', { date })
    case 'count':
      return countStepLabel(step.count!, today, tr)
    case 'receipt':
      return tr('calc.receipt', { date })
    case 'out':
      return tr('calc.out', { date })
    case 'sales': {
      const through = step.through ?? step.date
      if (step.date === today) return tr('calc.soldToday')
      if (through === today) return tr('calc.soldUntilToday', { from: date })
      if (through === step.date) return tr('calc.soldOn', { date })
      return tr('calc.sold', { from: date, to: formatDay(through, today) })
    }
  }
}

/**
 * 结余写在卖出、减少的后面，方便接着往下看；卖超的那一段写明从 0 接着算。预测的结余也是估的，带「≈」。
 * 盘点那一步写的是当天盘之前卖掉的：不说清楚，会以为漏扣了。
 */
function stepNote(step: StockStep, isLast: boolean, source: StockSource, tr: Tr): string | null {
  if (step.count) {
    return step.count.soldBefore === 0 ? null : tr('calc.soldBefore', { quantity: formatQuantity(step.count.soldBefore) })
  }
  const balance = `${source === 'predicted' ? APPROX : ''}${formatQuantity(step.balance)}`
  if (step.resetToZero) return tr('calc.reset', { balance })
  return isLast || step.kind === 'start' || step.kind === 'receipt' ? null : tr('calc.balance', { balance })
}

function totalNote(figures: StockFigures, receiptCount: number, tr: Tr): string | null {
  if (figures.source === 'accumulated') return tr('calc.accumulatedNote')
  if (figures.source !== 'predicted') return null
  return figures.confidence === 'credible' ? tr('calc.credibleNote', { total: receiptCount }) : tr('calc.referenceNote')
}

function Calculation({ storeCode, productCode, setCodeId, today, version, tr, errorText }: SlotProps) {
  const request = useKeyedRequest(
    JSON.stringify([storeCode, productCode, version]),
    (signal) => getStockDetail(storeCode, productCode, signal),
    true,
  )
  const error = request.error ? errorText(request.error) : null
  if (error) return <LoadErrorAlert message={error} tr={tr} onRetry={request.reload} />
  if (!request.data) return <Skeleton active title={false} paragraph={{ rows: 4 }} />

  const { item, explanations } = request.data
  const figures = setCodeId ? item.children.find((child) => child.setCodeId === setCodeId) : item
  const steps = explanations.find((explanation) => explanation.setCodeId === (setCodeId ?? ''))?.steps ?? []
  const retired = item.children.filter((child) => !child.isActive)
  return (
    <>
      {figures && figures.source !== 'none' && steps.length > 0
        ? (
          <>
            <CalculationSteps figures={figures} steps={steps} today={today} tr={tr} />
            <ForecastComparison steps={steps} tr={tr} />
          </>
        )
        : <p className="store-inventory-hint">{tr('calc.none')}</p>}
      {retired.length > 0 ? (
        <p className="store-inventory-hint">
          {tr('calc.retired', {
            items: retired
              .map((child) => `${child.itemNumber || child.barcode || ''} ${child.source === 'predicted' ? APPROX : ''}${formatQuantity(child.quantity)}`)
              .join(' · '),
          })}
        </p>
      ) : null}
    </>
  )
}

function CalculationSteps({ figures, steps, today, tr }: { figures: StockFigures; steps: StockStep[]; today: string; tr: Tr }) {
  const note = totalNote(figures, steps.filter((step) => step.kind === 'receipt').length, tr)
  return (
    <dl className="store-inventory-calc">
      {steps.map((step, index) => {
        const stepText = stepNote(step, index === steps.length - 1, figures.source, tr)
        return (
          <div key={`${step.kind}-${step.date}-${index}`}>
            <dt>
              {stepLabel(step, today, tr)}
              {stepText ? <small>{stepText}</small> : null}
            </dt>
            <dd className={step.quantity > 0 && !step.count ? 'is-positive' : undefined}>
              {/* 开头那一步（新店从 0、盘点的实盘数）是起点，不是加减，不带符号 */}
              {step.kind === 'start' || step.count ? formatQuantity(step.balance) : formatSigned(step.quantity)}
            </dd>
          </div>
        )
      })}
      <div className="is-total">
        <dt>
          {figures.source === 'predicted' ? tr('calc.predictedTotal') : tr('calc.total')}
          {note ? <small>{note}</small> : null}
          {figures.isOversold && figures.source === 'predicted' ? <small>{tr('calc.oversoldNote')}</small> : null}
        </dt>
        <dd><StockQuantity figures={figures} /></dd>
      </div>
    </dl>
  )
}

/** 盘点那一刻的预测和实盘比一下：同一家供应商没盘过的商品，预测能信几分，心里有个数。 */
function ForecastComparison({ steps, tr }: { steps: StockStep[]; tr: Tr }) {
  const { predictedQuantity, countedQuantity } = steps.find((step) => step.count)?.count ?? {}
  if (predictedQuantity === undefined || countedQuantity === undefined) return null
  return (
    <p className="store-inventory-hint store-inventory-comparison">
      <b>{tr('calc.comparison')}</b>
      <span>{tr('calc.predictedThen', { quantity: `${APPROX}${formatQuantity(predictedQuantity)}` })}</span>
      <span>{tr('calc.countedQuantity', { quantity: formatQuantity(countedQuantity) })}</span>
      <span>{forecastGapLabel(predictedQuantity, countedQuantity, tr)}</span>
    </p>
  )
}

// ---- 流水 ----

function isSale(movement: StockMovement) {
  return movement.kind === 'sale' || movement.kind === 'unresolved-sale'
}

function Movements({ storeCode, productCode, setCodeId, today, version, tr, errorText, onOpenReceipt, onOpenCount }: SlotProps & {
  onOpenReceipt: OpenReceipt
  onOpenCount: (countGuid: string) => void
}) {
  const [page, setPage] = useState(1)
  const [openDays, setOpenDays] = useState<readonly string[]>([])
  const canOpenInvoice = useAuthStore((state) => state.access.canManageLocalPurchase)
  const canOpenOrder = useAuthStore((state) => state.access.canManageWarehouseOrders)
  const request = useKeyedRequest(
    JSON.stringify([storeCode, productCode, setCodeId, page, version]),
    (signal) => getStockMovements({ storeCode, productCode, setCodeId, page, pageSize: MOVEMENT_PAGE_SIZE }, signal),
    true,
  )
  const error = request.error ? errorText(request.error) : null
  if (error) return <LoadErrorAlert message={error} tr={tr} onRetry={request.reload} />

  const documentCell = (movement: StockMovement): ReactNode => {
    const { documentType, documentGuid, documentNo, supplierName } = movement
    if (movement.kind === 'count') {
      const area = documentNo || tr('movements.singleCount')
      return documentGuid ? <LinkButton onClick={() => onOpenCount(documentGuid)}>{area}</LinkButton> : area
    }
    if (!documentType) return <EmptyCell />
    const text = documentType === 'invoice'
      ? tr('movements.invoiceNo', { supplier: supplierLabel(undefined, supplierName, tr), no: documentNo ?? '' })
      : tr('movements.orderNo', { no: documentNo ?? '' })
    // 单据后来删了就没有编号，只写当时的单据号。
    if (!documentGuid) return text
    // 启用前的单据没有入库，没有「核对实收」可看，有权限的直接去单据页。
    if (!movement.isBeforeEnabled) return <LinkButton onClick={() => onOpenReceipt(documentType, documentGuid)}>{text}</LinkButton>
    if (documentType === 'invoice') {
      return canOpenInvoice ? <Link to={`/pos-admin/local-supplier-invoices/${documentGuid}`}>{text}</Link> : text
    }
    return canOpenOrder ? <Link to={`/warehouse/store-order/detail/${documentGuid}`}>{text}</Link> : text
  }

  const columns: ColumnsType<StockMovement> = [
    {
      title: tr('movements.columns.at'),
      key: 'at',
      width: 118,
      render: (_, movement) => {
        const day = isSameDay(movement.at, today) ? tr('today') : formatDay(movement.at, today)
        return (
          <>
            {isSale(movement) || movement.isBeforeEnabled ? day : `${day} ${timeOf(movement.at)}`}
            {movement.effectiveDate
              ? <small>{tr('movements.effectiveFrom', { date: formatDay(movement.effectiveDate, today) })}</small>
              : null}
          </>
        )
      },
    },
    {
      title: tr('movements.columns.kind'),
      key: 'kind',
      width: 150,
      render: (_, movement) => (
        <>
          {movementKindLabel(movement, tr)}{' '}
          {movement.isBeforeEnabled ? <Mark tone="none">{tr('movements.beforeEnabled')}</Mark> : null}
          {movement.isReversed ? <small>{tr('movements.reversed')}</small> : null}
          {movementReason(movement, tr) ? <small>{movementReason(movement, tr)}</small> : null}
        </>
      ),
    },
    {
      title: tr('movements.columns.document'),
      key: 'document',
      render: (_, movement) => (isSale(movement) ? (
        <LinkButton
          aria-expanded={openDays.includes(movement.id)}
          onClick={() => setOpenDays((days) =>
            (days.includes(movement.id) ? days.filter((id) => id !== movement.id) : [...days, movement.id]))}
        >
          {openDays.includes(movement.id) ? tr('movements.hideTickets') : tr('movements.showTickets')}
        </LinkButton>
      ) : documentCell(movement)),
    },
    {
      title: tr('movements.columns.operator'),
      key: 'operator',
      width: 130,
      render: (_, movement) => {
        if (!movement.operatorName && !movement.method) return <EmptyCell />
        return (
          <>
            {movement.operatorName ?? tr('system')}
            {movement.method && movement.method !== 'manual' ? <small>{methodLabel(movement.method, tr)}</small> : null}
          </>
        )
      },
    },
    {
      title: tr('movements.columns.quantity'),
      key: 'quantity',
      width: 84,
      align: 'right',
      render: (_, movement) => (
        <b className={movement.quantity > 0 ? 'store-inventory-positive' : undefined}>{formatSigned(movement.quantity)}</b>
      ),
    },
  ]

  return (
    <MeasuredTable<StockMovement>
      metricId="pos-admin.store-inventory.movements-table"
      className="store-inventory-movements"
      size="small"
      rowKey="id"
      loading={request.loading}
      columns={columns}
      dataSource={request.data?.items ?? []}
      scroll={{ x: 620 }}
      locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={tr('movements.empty')} /> }}
      rowClassName={(movement) => (movement.isReversed || movement.isReversal ? 'store-inventory-row-undone' : '')}
      pagination={{
        size: 'small',
        current: page,
        pageSize: MOVEMENT_PAGE_SIZE,
        total: request.data?.total ?? 0,
        showSizeChanger: false,
        hideOnSinglePage: true,
        onChange: setPage,
      }}
      expandable={{
        showExpandColumn: false,
        expandedRowKeys: openDays,
        expandedRowRender: (movement) => (
          <TicketList
            storeCode={storeCode}
            productCode={productCode}
            setCodeId={setCodeId}
            date={movement.at.slice(0, 10)}
            tr={tr}
            errorText={errorText}
          />
        ),
      }}
    />
  )
}

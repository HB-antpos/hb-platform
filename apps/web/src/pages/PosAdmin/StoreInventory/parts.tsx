import { ReloadOutlined } from '@ant-design/icons'
import { Alert, Button, Tag, Tooltip } from 'antd'
import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react'

import type { ReceiptStatusInfo, StockFigures } from '../../../types/storeInventory'
import { receiptStatusLabel } from './labels'
import { coverOf } from './logic'
import { classNames, EmptyCell } from './StockMarks'
import type { Tr } from './text'
import './storeInventory.css'

/** 还能卖几天：不到 7 天和没货标红。 */
export function CoverText({ figures, tr }: { figures: Pick<StockFigures, 'quantity' | 'daysOfCover'>; tr: Tr }) {
  const cover = coverOf(figures)
  switch (cover.kind) {
    case 'unknown':
      return <EmptyCell />
    case 'out':
      return <span className="store-inventory-low">{tr('cover.out')}</span>
    case 'days':
      return <span className={cover.isLow ? 'store-inventory-low' : undefined}>{tr('cover.days', { count: cover.days })}</span>
  }
}

const STATUS_COLORS: Record<ReceiptStatusInfo['status'], string | undefined> = {
  pending: 'orange',
  partial: 'blue',
  received: 'green',
  'before-enabled': undefined,
}

/** 单据的入库状态：方角标签，和圆角的库存来源小标分开。 */
export function ReceiptStatusTag({ status, tr }: { status: ReceiptStatusInfo['status']; tr: Tr }) {
  return (
    <Tag
      className="store-inventory-tag"
      color={STATUS_COLORS[status]}
      title={status === 'before-enabled' ? tr('receiptStatus.beforeEnabledHint') : undefined}
    >
      {receiptStatusLabel(status, tr)}
    </Tag>
  )
}

/** 顶上的指标卡；给了 onClick 就是按钮，点一下按它筛选，再点一下取消。 */
export function KpiTile({ label, value, note, bar, tone, selected = false, onClick }: {
  label: string
  /** 还没取到时为空，显示骨架 */
  value: ReactNode
  note?: ReactNode
  bar?: ReactNode
  tone?: 'warning' | 'danger'
  selected?: boolean
  onClick?: () => void
}) {
  const className = classNames('store-inventory-kpi', tone && `is-${tone}`, selected && 'is-selected')
  const content = (
    <>
      <span className="store-inventory-kpi-label">{label}</span>
      <span className="store-inventory-kpi-value">
        {value ?? <span className="store-inventory-skeleton" aria-hidden="true" />}
      </span>
      {bar}
      {note ? <span className="store-inventory-kpi-note">{note}</span> : null}
    </>
  )
  return onClick
    ? <button type="button" className={className} aria-pressed={selected} onClick={onClick}>{content}</button>
    : <div className={className}>{content}</div>
}

/** 表格里的文字按钮。外面包气泡确认时，点击、ref 这些都由气泡往它身上挂，所以其余属性原样传下去。 */
export const LinkButton = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & { danger?: boolean }>(
  function LinkButton({ danger = false, className, ...rest }, ref) {
    return (
      <button ref={ref} type="button" {...rest} className={classNames('store-inventory-link', danger && 'is-danger', className)} />
    )
  },
)

export function RefreshButton({ loading, tr, onClick }: { loading: boolean; tr: Tr; onClick: () => void }) {
  return (
    <Tooltip title={tr('actions.refresh')}>
      <Button icon={<ReloadOutlined />} aria-label={tr('actions.refresh')} loading={loading} onClick={onClick} />
    </Tooltip>
  )
}

export function LoadErrorAlert({ message, tr, onRetry }: { message: string; tr: Tr; onRetry: () => void }) {
  return (
    <Alert
      type="error"
      showIcon
      message={message}
      action={<Button size="small" onClick={onRetry}>{tr('actions.retry')}</Button>}
    />
  )
}

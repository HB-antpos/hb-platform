import { Drawer, Empty, message, Popconfirm, Skeleton, Tag } from 'antd'
import { useRef, useState } from 'react'

import { useKeyedRequest } from '../../../hooks/useKeyedRequest'
import { cancelReorderPlacedOrder, getReorderPlacedOrders } from '../../../services/storeReorderService'
import type { ReorderPlacedOrder, ReorderPlacedOrderStatus, ReorderSupplier } from '../../../types/storeReorder'
import { formatDay, formatQuantity } from '../StoreInventory/logic'
import { isStale } from './logic'
import { LinkButton, LoadErrorAlert, supplierTitle } from './parts'
import type { Tr } from './text'

function placedStatusLabel(status: ReorderPlacedOrderStatus, tr: Tr): string {
  switch (status) {
    case 'open':
      return tr('placed.status.open')
    case 'arrived':
      return tr('placed.status.arrived')
    case 'expired':
      return tr('placed.status.expired')
    case 'cancelled':
      return tr('placed.status.cancelled')
  }
}

const STATUS_COLORS: Record<ReorderPlacedOrderStatus, string | undefined> = {
  open: 'orange',
  arrived: 'green',
  expired: undefined,
  cancelled: undefined,
}

function OrderCard({ order, today, busy, tr, onCancel }: {
  order: ReorderPlacedOrder
  today: string
  busy: boolean
  tr: Tr
  onCancel: (order: ReorderPlacedOrder) => Promise<void>
}) {
  return (
    <div className="store-reorder-order">
      <div className="store-reorder-order-head">
        <Tag className="store-reorder-tag" color={STATUS_COLORS[order.status]}>{placedStatusLabel(order.status, tr)}</Tag>
        <span className="store-reorder-name">{tr('placed.placedOn', { date: formatDay(order.placedDate, today) })}</span>
        <span className="store-reorder-sub">
          {tr('placed.summary', {
            count: order.lineCount,
            lines: formatQuantity(order.lineCount),
            quantity: formatQuantity(order.totalQuantity),
            name: order.createdByName,
          })}
        </span>
        {order.status === 'open' ? (
          <Popconfirm
            title={tr('placed.cancelTitle')}
            description={tr('placed.cancelHint')}
            okText={tr('placed.cancel')}
            // 不用通用的「取消」：和「取消这笔」摆在一起分不清哪个是不做。
            cancelText={tr('placed.keep')}
            disabled={busy}
            onConfirm={() => onCancel(order)}
          >
            <LinkButton danger disabled={busy}>{tr('placed.cancel')}</LinkButton>
          </Popconfirm>
        ) : null}
      </div>
      {order.status === 'open'
        ? <div className="store-reorder-sub">{tr('placed.expires', { date: formatDay(order.expiresDate, today) })}</div>
        : null}
      {order.note ? <div className="store-reorder-sub">{order.note}</div> : null}
      <details>
        <summary className="store-reorder-sub">{tr('placed.showLines')}</summary>
        <ul className="store-reorder-order-lines">
          {order.lines.map((line) => (
            <li key={line.productCode}>
              {[line.itemNumber, line.productName].filter(Boolean).join('  ')}
              {' × '}
              {formatQuantity(line.quantity)}
              {line.arrivedQuantity > 0 ? tr('placed.arrived', { quantity: formatQuantity(line.arrivedQuantity) }) : null}
            </li>
          ))}
        </ul>
      </details>
    </div>
  )
}

/**
 * 这家店给这个供应商点过的「已下单」：等到货的、近期到了的、失效的、取消的。
 * 澳洲供应商在系统里没有订货单，点「标记已下单」时存一份；对应的进货单入库后自动冲掉，30 天没到货自动失效。
 */
export default function PlacedOrdersDrawer({ storeCode, supplier, open, version, today, tr, errorText, onClose, onChanged }: {
  storeCode: string
  supplier: ReorderSupplier
  open: boolean
  /** 刚点过「标记已下单」、重新计算之后加 1：再打开要重新取 */
  version: number
  today: string
  tr: Tr
  errorText: (error: unknown) => string | null
  onClose: () => void
  /** 取消了一笔之后：推荐表里的已订未到要重新取 */
  onChanged: () => void
}) {
  const request = useKeyedRequest(
    JSON.stringify([storeCode, supplier.supplierCode, version]),
    (signal) => getReorderPlacedOrders(storeCode, supplier.supplierCode, signal),
    open,
  )
  const [busy, setBusy] = useState(false)
  const loadError = request.error ? errorText(request.error) : null
  const listRef = useRef<HTMLDivElement>(null)

  const cancel = async (order: ReorderPlacedOrder) => {
    // 取消之后「取消这笔」的按钮就没了，焦点会掉到页面上、按 Esc 关不掉抽屉：先把焦点放到清单上。
    listRef.current?.focus()
    setBusy(true)
    try {
      await cancelReorderPlacedOrder(order.placedOrderGuid)
      message.success(tr('placed.cancelled'))
      request.reload()
      onChanged()
    } catch (error) {
      const text = errorText(error)
      if (text) message.error(text)
      // 这一笔已经到货、失效或被别人取消了：重新取。
      if (isStale(error)) request.reload()
    } finally {
      setBusy(false)
    }
  }

  return (
    <Drawer
      title={tr('placed.title', { supplier: supplierTitle(supplier, tr) })}
      width={560}
      open={open}
      onClose={onClose}
      destroyOnClose
    >
      <div className="store-reorder-drawer-section">
        <div className="store-reorder-sub">{tr('placed.hint')}</div>
      </div>
      {loadError ? <LoadErrorAlert message={loadError} tr={tr} onRetry={request.reload} /> : null}
      {!request.data && !loadError ? <Skeleton active paragraph={{ rows: 4 }} /> : null}
      {request.data?.length === 0 ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={tr('placed.empty')} /> : null}
      <div ref={listRef} tabIndex={-1} className="store-reorder-focus-target">
        {request.data?.map((order) => (
          <OrderCard key={order.placedOrderGuid} order={order} today={today} busy={busy} tr={tr} onCancel={cancel} />
        ))}
      </div>
    </Drawer>
  )
}

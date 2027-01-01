import { Skeleton } from 'antd'
import { useKeepAliveContext } from 'keepalive-for-react'
import { useState } from 'react'

import { useKeyedRequest } from '../../../hooks/useKeyedRequest'
import { getSalesOrderDetail } from '../../../services/posmSalesOrderService'
import { getStockTickets } from '../../../services/storeInventoryService'
import { useAuthStore } from '../../../store/auth'
import type { StockTicket } from '../../../types/storeInventory'
import OrderDetailDrawer from '../../PosmSalesOrders/OrderDetailDrawer'
import '../../PosmSalesOrders/posmSalesOrders.css'
import { barcodeTail, formatSigned, timeOf } from './logic'
import { LinkButton, LoadErrorAlert } from './parts'
import type { Tr } from './text'

function ticketKind(ticket: StockTicket, tr: Tr): string | null {
  switch (ticket.kind) {
    case 'child':
      return tr('tickets.child', { itemNumber: ticket.itemNumber ?? '' })
    case 'whole':
      return tr('tickets.whole')
    case 'unresolved':
      return tr('tickets.unresolved')
    default:
      return null
  }
}

/** 某一天卖这个商品的小票，一行一条；有收银记录权限的可以点开整张小票。 */
export default function TicketList({ storeCode, productCode, setCodeId, date, tr, errorText }: {
  storeCode: string
  productCode: string
  setCodeId?: string
  date: string
  tr: Tr
  errorText: (error: unknown) => string | null
}) {
  const canOpenOrder = useAuthStore((state) => state.access.canReadOrder)
  const [orderGuid, setOrderGuid] = useState<string | null>(null)
  const request = useKeyedRequest(
    JSON.stringify([storeCode, productCode, setCodeId, date]),
    (signal) => getStockTickets({ storeCode, productCode, setCodeId, date }, signal),
    true,
  )
  const error = request.error ? errorText(request.error) : null
  if (error) return <LoadErrorAlert message={error} tr={tr} onRetry={request.reload} />
  if (!request.data) return <Skeleton active title={false} paragraph={{ rows: 1 }} />
  if (request.data.length === 0) return <p className="store-inventory-hint">{tr('tickets.empty')}</p>

  return (
    <>
      <ul className="store-inventory-tickets">
        {request.data.map((ticket, index) => {
          const details = [
            ticketKind(ticket, tr),
            barcodeTail(ticket.barcode) ? tr('stocks.barcodeTail', { digits: barcodeTail(ticket.barcode)! }) : null,
          ].filter(Boolean)
          return (
            <li key={`${ticket.orderGuid}-${index}`}>
              <span>{timeOf(ticket.soldAt)}</span>
              <b>{formatSigned(-ticket.quantity)}</b>
              {details.length > 0 ? <span className="store-inventory-sub">{details.join(' · ')}</span> : null}
              {canOpenOrder ? <LinkButton onClick={() => setOrderGuid(ticket.orderGuid)}>{tr('tickets.open')}</LinkButton> : null}
            </li>
          )
        })}
      </ul>
      {canOpenOrder ? <TicketOrderDrawer orderGuid={orderGuid} errorText={errorText} onClose={() => setOrderGuid(null)} /> : null}
    </>
  )
}

/** 直接用「收银记录」页的订单抽屉；这里只看这一张，没有上一单、下一单，也不放发票按钮。 */
function TicketOrderDrawer({ orderGuid, errorText, onClose }: {
  orderGuid: string | null
  errorText: (error: unknown) => string | null
  onClose: () => void
}) {
  const { active } = useKeepAliveContext()
  const request = useKeyedRequest(orderGuid, () => getSalesOrderDetail(orderGuid as string), true)
  // 换一张小票时，新的取到之前不显示上一张的。
  const detail = request.data?.order?.orderGuid?.toUpperCase() === orderGuid?.toUpperCase() ? request.data : null
  return (
    <OrderDetailDrawer
      // 页面被切走时跟着收起来，不盖在别的页面上。
      open={orderGuid !== null && active}
      order={detail?.order ?? (orderGuid ? { orderGuid } : null)}
      detail={detail}
      loading={request.loading}
      detailError={request.error ? errorText(request.error) : null}
      onRetryDetail={request.reload}
      hasPrev={false}
      hasNext={false}
      onPrev={() => undefined}
      onNext={() => undefined}
      onClose={onClose}
    />
  )
}

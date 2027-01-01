import type { TFunction } from 'i18next'

import {
  SetSaleKind,
  type PosmSalesOrder,
  type PosmSalesOrderDetail,
  type PosmSalesOrderDetailResponse,
  type PosmSalesOrderReturnDetail,
} from '../../types/posmSalesOrder'
import { exportXlsxTable, type XlsxColumn, type XlsxDeps } from '../../utils/xlsxTable'
import { statusLabelKey } from './OrderStatusTag'
import { orderActualAmount } from './posmSalesOrdersLogic'
import { formatPosmSalesOrderTime } from './time'

/** 一行商品一行；没有明细的订单（个别旧单）也占一行，只写整单金额，免得合计对不上。 */
interface ExportRow {
  order: PosmSalesOrder
  line?: PosmSalesOrderDetail
  returned?: PosmSalesOrderReturnDetail
}

const MONEY = '#,##0.00;[Red]-#,##0.00'

function toRows({ order = {}, orderDetails = [], returnDetails = [] }: PosmSalesOrderDetailResponse): ExportRow[] {
  const rows: ExportRow[] = [
    ...orderDetails.map((line) => ({ order, line })),
    ...returnDetails.map((line) => ({ order, line, returned: line })),
  ]
  return rows.length > 0 ? rows : [{ order }]
}

function setKindLabel(kind: SetSaleKind | undefined, t: TFunction): string | null {
  switch (kind) {
    case SetSaleKind.Child:
      return t('posmSetSale.child', '子项')
    case SetSaleKind.WholeSet:
      return t('posmSetSale.whole', '整套')
    case SetSaleKind.Unresolved:
      return t('posmSetSale.unresolved', '没分出子项')
    default:
      return null
  }
}

function minuteOf(value: string | undefined): string | null {
  return value ? formatPosmSalesOrderTime(value, 'YYYY-MM-DD HH:mm') : null
}

/** 把查到的订单写成 xlsx：一行商品一行，套装行带子项货号，退货行数量和金额是负数。 */
export async function exportSalesOrders({ orders, storeName, startDate, endDate, conditions, t }: {
  orders: PosmSalesOrderDetailResponse[]
  storeName: string
  startDate: string
  endDate: string
  /** 除日期、分店以外正在用的筛选，写在标题下面 */
  conditions: string[]
  t: TFunction
}, deps?: Partial<XlsxDeps>): Promise<void> {
  const columns: XlsxColumn<ExportRow>[] = [
    { title: t('posmOrders.columns.time', '时间'), width: 18, value: ({ order }) => minuteOf(order.orderTime) },
    { title: t('posmOrders.columns.branch', '分店'), width: 18, value: ({ order }) => order.branchName || order.branchCode },
    { title: t('posmOrders.columns.device', '收银机'), width: 17, value: ({ order }) => order.deviceCode },
    { title: t('posmOrders.columns.orderNo', '订单号'), width: 38, value: ({ order }) => order.orderGuid },
    { title: t('posmOrders.columns.status', '状态'), width: 10, value: ({ order }) => t(statusLabelKey(order.status)) },
    {
      title: t('posmSetSale.columns.kind', '类型'),
      width: 8,
      value: ({ line, returned }) => line && (returned || (line.quantity ?? 0) < 0 ? t('posmSetSale.return', '退货') : t('posmSetSale.sale', '销售')),
    },
    { title: t('posmSetSale.columns.itemNumber', '货号'), width: 16, value: ({ line }) => line?.itemNumber },
    { title: t('posmSetSale.columns.setItemNumber', '子项货号'), width: 18, value: ({ line }) => line?.setItemNumber },
    { title: t('posmSetSale.columns.setKind', '套装'), width: 13, value: ({ line }) => setKindLabel(line?.setSaleKind, t) },
    {
      title: t('posmSetSale.columns.productName', '商品名称'),
      width: 38,
      value: ({ line }) => (line ? line.productName : t('posmSetSale.noLines', '这单没有商品明细')),
    },
    { title: t('posmSetSale.columns.barcode', '条码'), width: 17, value: ({ line }) => line?.barcode },
    { title: t('posmSetSale.columns.quantity', '数量'), width: 8, value: ({ line }) => line?.quantity, format: '#,##0' },
    { title: t('posmSetSale.columns.unitPrice', '单价'), width: 10, value: ({ line }) => line?.unitPrice, format: MONEY },
    { title: t('posmOrders.columns.discount', '折扣'), width: 10, value: ({ line }) => line?.discountAmount, format: MONEY },
    {
      title: t('posmOrders.columns.actualPay', '实收'),
      width: 11,
      value: ({ order, line }) => (line ? line.actualAmount : orderActualAmount(order.totalAmount, order.discountAmount)),
      format: MONEY,
    },
    {
      title: t('posmSetSale.columns.originalReceipt', '退的是哪张小票'),
      width: 46,
      value: ({ returned }) => [minuteOf(returned?.originalOrderTime), returned?.originalOrderGuid].filter(Boolean).join(' '),
    },
  ]
  const title = t('posmOrders.cashierRecords', '收银记录')
  const range = startDate === endDate
    ? startDate
    : t('posmSetSale.dateRange', { from: startDate, to: endDate, defaultValue: '{{from}} 至 {{to}}' })
  await exportXlsxTable(`${title}_${storeName}_${[...new Set([startDate, endDate])].join('_')}.xlsx`, {
    sheetName: title,
    title: `${title} · ${storeName}`,
    note: [
      range,
      ...conditions,
      t('posmOrders.orderCount', { value: orders.length.toLocaleString('en-AU'), defaultValue: '{{value}} 单' }),
    ].filter(Boolean).join(' · '),
    columns,
    rows: orders.flatMap(toRows),
  }, deps)
}

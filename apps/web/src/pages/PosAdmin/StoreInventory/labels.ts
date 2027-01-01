import type {
  ReceiptDocumentType,
  ReceiptStatusInfo,
  ReceiveMethod,
  StockFigures,
  StockItem,
  StockSource,
  StockStatusFilter,
  UndoReason,
} from '../../../types/storeInventory'
import { EMPTY_CELL, formatDay, formatMoment, isSameDay, WAREHOUSE_SUPPLIER_CODE } from './logic'
import type { Tr } from './stockText'

/** 代码 → 界面文字。页面和导出的表格用同一份，两边叫法一致。 */

/** 今天 11:06 / 12-28 11:06。 */
export function momentLabel(value: string, today: string, tr: Tr): string {
  const text = formatMoment(value, today)
  return isSameDay(value, today) ? `${tr('today')} ${text}` : text
}

/** 套装写几个子项，多码商品写几个码共用一个库存；普通商品为空。 */
export function structureLabel(item: Pick<StockItem, 'children' | 'barcodeCount'>, tr: Tr): string | null {
  if (item.children.length > 0) return tr('stocks.setChildren', { total: item.children.length })
  return item.barcodeCount > 1 ? tr('stocks.sharedBarcodes', { total: item.barcodeCount }) : null
}

/** 供应商只写名称，不写编码；编码 200 是自家仓库的货。 */
export function supplierLabel(code: string | undefined, name: string | undefined, tr: Tr): string {
  return code === WAREHOUSE_SUPPLIER_CODE ? tr('supplier.warehouse') : name || EMPTY_CELL
}

export function sourceLabel(
  { source, confidence, lastCountedAt }: Pick<StockFigures, 'source' | 'confidence' | 'lastCountedAt'>,
  today: string,
  tr: Tr,
): string {
  switch (source) {
    case 'counted':
      return lastCountedAt ? tr('source.countedOn', { date: formatDay(lastCountedAt, today) }) : tr('source.counted')
    case 'accumulated':
      return tr('source.accumulated')
    case 'predicted':
      return confidence === 'credible' ? tr('source.credible') : tr('source.reference')
    case 'none':
      return tr('source.none')
  }
}

/** 筛选条件里的来源、状态。 */
export function sourceFilterLabel(source: StockSource, tr: Tr): string {
  switch (source) {
    case 'counted':
      return tr('source.counted')
    case 'accumulated':
      return tr('source.accumulated')
    case 'predicted':
      return tr('source.predicted')
    case 'none':
      return tr('source.none')
  }
}

export function stockStatusLabel(status: StockStatusFilter, tr: Tr): string {
  switch (status) {
    case 'low':
      return tr('stocks.statusLow')
    case 'attention':
      return tr('stocks.statusAttention')
    case 'out':
      return tr('stocks.statusOut')
  }
}

export function documentTypeLabel(type: ReceiptDocumentType, tr: Tr): string {
  return type === 'invoice' ? tr('documentType.invoice') : tr('documentType.order')
}

export function receiptStatusLabel(status: ReceiptStatusInfo['status'], tr: Tr): string {
  switch (status) {
    case 'pending':
      return tr('receiptStatus.pending')
    case 'partial':
      return tr('receiptStatus.partial')
    case 'received':
      return tr('receiptStatus.received')
    case 'before-enabled':
      return tr('receiptStatus.beforeEnabled')
  }
}

/**
 * 点进核对实收的那个按钮写什么。仓库订单部分入库多半是还有箱没签收，签了会自动补，所以只写「查看」；
 * 真要手动补，点进去也能入库。
 */
export function openReceiptLabel(
  documentType: ReceiptDocumentType,
  { status, canReceive }: Pick<ReceiptStatusInfo, 'status' | 'canReceive'>,
  tr: Tr,
): string {
  if (!canReceive || (status === 'partial' && documentType === 'order')) return tr('receipts.view')
  return status === 'partial' ? tr('receipts.receiveRest') : tr('receipts.receive')
}

export function methodLabel(method: ReceiveMethod, tr: Tr): string {
  switch (method) {
    case 'manual':
      return tr('method.manual')
    case 'on-sign':
      return tr('method.onSign')
    case 'overdue':
      return tr('method.overdue')
  }
}

export function undoReasonLabel(reason: UndoReason, tr: Tr): string {
  switch (reason) {
    case 'wrong-document':
      return tr('undoReason.wrongDocument')
    case 'wrong-quantity':
      return tr('undoReason.wrongQuantity')
    case 'goods-returned':
      return tr('undoReason.goodsReturned')
    case 'document-removed':
      return tr('undoReason.documentRemoved')
    case 'other':
      return tr('undoReason.other')
  }
}

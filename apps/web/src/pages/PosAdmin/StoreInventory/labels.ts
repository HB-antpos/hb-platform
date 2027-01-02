import type {
  ReceiptDocumentType,
  ReceiptStatusInfo,
  ReceiveMethod,
  StockAdjustmentKind,
  StockAdjustmentReason,
  StockCountInfo,
  StockFigures,
  StockItem,
  StockMovement,
  StockMovementKind,
  StockSource,
  StockStatusFilter,
  UndoReason,
} from '../../../types/storeInventory'
import { ADJUSTMENT_KINDS } from './adjustments/filters'
import { EMPTY_CELL, forecastGapOf, formatDay, formatMoment, formatQuantity, isSameDay, WAREHOUSE_SUPPLIER_CODE } from './logic'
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
    case 'transfer-dispatch-undone':
      return tr('undoReason.transferDispatchUndone')
    case 'transfer-receive-undone':
      return tr('undoReason.transferReceiveUndone')
    case 'other':
      return tr('undoReason.other')
  }
}

// ---- 盘点、自用和损耗 ----

export function adjustKindLabel(kind: StockAdjustmentKind, tr: Tr): string {
  switch (kind) {
    case 'store-use':
      return tr('adjustKind.storeUse')
    case 'write-off':
      return tr('adjustKind.writeOff')
    case 'other-in':
      return tr('adjustKind.otherIn')
    case 'other-out':
      return tr('adjustKind.otherOut')
  }
}

export function adjustReasonLabel(reason: StockAdjustmentReason, tr: Tr): string {
  switch (reason) {
    case 'cleaning':
      return tr('adjustReason.cleaning')
    case 'display':
      return tr('adjustReason.display')
    case 'office':
      return tr('adjustReason.office')
    case 'damaged':
      return tr('adjustReason.damaged')
    case 'expired':
      return tr('adjustReason.expired')
    case 'stolen':
      return tr('adjustReason.stolen')
    case 'gift':
      return tr('adjustReason.gift')
    case 'no-document':
      return tr('adjustReason.noDocument')
    case 'return-to-supplier':
      return tr('adjustReason.returnToSupplier')
    case 'other':
      return tr('adjustReason.other')
  }
}

/** 盘点那一步：14:32 盘点：货架 10 ＋ 存放的箱 24 ＋ 其它区域 5。没有的那几项不写。 */
export function countStepLabel(count: StockCountInfo, today: string, tr: Tr): string {
  const other = count.otherAreas.reduce((sum, area) => sum + area.remaining, 0)
  const parts = [
    tr('calc.shelf', { quantity: formatQuantity(count.shelfQuantity) }),
    count.boxQuantity !== 0 && tr('calc.boxes', { quantity: formatQuantity(count.boxQuantity) }),
    other !== 0 && tr('calc.otherAreas', { quantity: formatQuantity(other) }),
  ]
  return tr('calc.counted', { time: formatMoment(count.countedAt, today), parts: parts.filter(Boolean).join(tr('calc.plus')) })
}

/** 多估 4 · 差 12%。实盘是 0 的没有百分比。 */
export function forecastGapLabel(predicted: number, counted: number, tr: Tr): string {
  const { kind, quantity, percent } = forecastGapOf(predicted, counted)
  if (kind === 'same') return tr('calc.sameAsCounted')
  const text = kind === 'over'
    ? tr('calc.overestimated', { quantity: formatQuantity(quantity) })
    : tr('calc.underestimated', { quantity: formatQuantity(quantity) })
  return percent === null ? text : `${text} · ${tr('calc.gapPercent', { percent })}`
}

// ---- 流水 ----

function isAdjustment(kind: StockMovementKind): kind is StockAdjustmentKind {
  return (ADJUSTMENT_KINDS as readonly StockMovementKind[]).includes(kind)
}

export function movementKindLabel({ kind, isReversal, isBeforeEnabled }: StockMovement, tr: Tr): string {
  if (isAdjustment(kind)) {
    const text = adjustKindLabel(kind, tr)
    return isReversal ? tr('movements.kind.undoAdjustment', { kind: text }) : text
  }
  switch (kind) {
    case 'invoice':
    case 'order':
      if (isReversal) return tr('movements.kind.undo')
      if (isBeforeEnabled) return documentTypeLabel(kind, tr)
      return kind === 'invoice' ? tr('movements.kind.invoice') : tr('movements.kind.order')
    case 'sale':
      return tr('movements.kind.sale')
    case 'unresolved-sale':
      return tr('movements.kind.unresolvedSale')
    case 'count':
      return isReversal ? tr('movements.kind.voidCount') : tr('movements.kind.count')
    default:
      return tr('movements.kind.other')
  }
}

/**
 * 类型下面那行小字：原因和备注。同一个代码在不同类型里意思不一样，按类型选文案；
 * 作废盘点、撤销自用损耗时没有原因可选，接口一律给 other，不写出来。
 */
export function movementReason({ kind, isReversal, reason, note }: StockMovement, tr: Tr): string | null {
  const reasonText = () => {
    if (!reason || (isReversal && (kind === 'count' || isAdjustment(kind)))) return null
    return isAdjustment(kind)
      ? adjustReasonLabel(reason as StockAdjustmentReason, tr)
      : undoReasonLabel(reason as UndoReason, tr)
  }
  return [reasonText(), note].filter(Boolean).join(' · ') || null
}

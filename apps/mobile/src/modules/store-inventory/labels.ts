import {
  coverOf,
  EMPTY_CELL,
  forecastGapOf,
  formatAverage,
  formatQuantity,
  formatStock,
  isAdjustmentKind,
  isAutoReceived,
  isOpeningStep,
  isReceivedOnSign,
  isSameDay,
  needsYear,
  timeOf,
  WAREHOUSE_SUPPLIER_CODE,
  type ReceiptAction,
  type StockListFilter,
} from "./logic";
import type { PhotoProblem } from "./photos";
import type {
  AdjustmentKind,
  AdjustmentReason,
  InventoryStore,
  ReceiptDocument,
  ReceiptDocumentType,
  ReceiptStatus,
  ReceiveMethod,
  StockChild,
  StockCountInfo,
  StockFigures,
  StockItem,
  StockMovement,
  StockSort,
  StockSource,
  StockStep,
  StockTicket,
  UndoReason,
} from "./types";

/** 代码 → 界面文字。文案键和网页端分店库存页同名，两边叫法一致。 */
export type Tr = (key: string, options?: Record<string, unknown>) => string;

/** 几段信息排成一行，中间用「·」隔开；没有的跳过。 */
export function joinParts(...parts: (string | null | undefined | false)[]): string {
  return parts.filter(Boolean).join(" · ");
}

/** 12-28；英文写 28 Dec：澳洲习惯日在前，01-05 会当成 5 月 1 日。离今天快一年的才带年份。 */
export function dateLabel(value: string | undefined, today: string, tr: Tr): string {
  if (!value) return EMPTY_CELL;
  const [year, month, day] = value.slice(0, 10).split("-");
  const parts = { year, month, day, dayOfMonth: Number(day), monthName: tr(`common:dateWheel.months.${Number(month)}`) };
  return needsYear(value, today) ? tr("date.withYear", parts) : tr("date.short", parts);
}

/** 今天 / 12-28。 */
export function dayLabel(value: string, today: string, tr: Tr): string {
  return isSameDay(value, today) ? tr("today") : dateLabel(value, today, tr);
}

/** 今天 11:06 / 12-28 11:06。 */
export function momentLabel(value: string, today: string, tr: Tr): string {
  return `${dayLabel(value, today, tr)} ${timeOf(value)}`;
}

/** 14:30 / 12-28 14:30：今天的只写几点。 */
export function timeLabel(value: string, today: string, tr: Tr): string {
  return isSameDay(value, today) ? timeOf(value) : momentLabel(value, today, tr);
}

/** 截至 14:30：销量统计到几点。刚启用、还没算完时为空。 */
export function asOfLabel(salesSyncedAt: string | undefined, today: string, tr: Tr): string | null {
  return salesSyncedAt ? tr("asOf", { time: timeLabel(salesSyncedAt, today, tr) }) : null;
}

// ---- 商品 ----

/** 供应商只写名称，不写编码；编码 200 是自家仓库的货。 */
export function supplierLabel(code: string | undefined, name: string | undefined, tr: Tr): string | null {
  return code === WAREHOUSE_SUPPLIER_CODE ? tr("supplier.warehouse") : name || null;
}

/** 套装写几个子项（已停用的不算），多码商品写几个码共用一个库存；普通商品为空。 */
export function structureLabel(item: Pick<StockItem, "children" | "barcodeCount">, tr: Tr): string | null {
  const childCount = item.children.filter((child) => child.isActive).length;
  if (childCount > 0) return tr("stocks.setChildren", { count: childCount });
  return item.barcodeCount > 1 ? tr("stocks.sharedBarcodes", { count: item.barcodeCount }) : null;
}

/** 列表里第二行：货号 · 套装几个子项 · 供应商。只有一行，放不下时截掉的是最后的供应商名。 */
export function itemLine(item: StockItem, tr: Tr): string {
  return joinParts(
    item.itemNumber || item.barcode,
    structureLabel(item, tr),
    supplierLabel(item.supplierCode, item.supplierName, tr),
  );
}

export function sourceLabel(
  { source, confidence, lastCountedAt }: Pick<StockFigures, "source" | "confidence" | "lastCountedAt">,
  today: string,
  tr: Tr,
): string {
  switch (source) {
    case "counted":
      return lastCountedAt ? tr("source.countedOn", { date: dateLabel(lastCountedAt, today, tr) }) : tr("source.counted");
    case "accumulated":
      return tr("source.accumulated");
    case "predicted":
      return confidence === "credible" ? tr("source.credible") : tr("source.reference");
    case "none":
      return tr("source.none");
  }
}

/** 还能卖几天 / 没货；算不出来为空。 */
export function coverLabel(figures: Pick<StockFigures, "quantity" | "daysOfCover">, tr: Tr): string | null {
  const cover = coverOf(figures);
  if (cover.kind === "unknown") return null;
  return cover.kind === "out" ? tr("cover.out") : tr("cover.lasts", { count: cover.days });
}

/**
 * 列表里第三行：日均、还能卖几天。没有库存数据的商品只有销量；
 * 库存已经是负数的不写「没货」，右边有「卖超」。
 */
export function paceLine(item: StockItem, tr: Tr): string {
  if (item.source === "none") {
    return joinParts(
      tr("stocks.sold28", { count: item.sales28Days, quantity: formatQuantity(item.sales28Days) }),
      tr("stocks.average", { value: formatAverage(item.averageDailySales) }),
    );
  }
  return joinParts(
    item.averageDailySales > 0
      ? tr("stocks.average", { value: formatAverage(item.averageDailySales) })
      : tr("stocks.notSelling"),
    item.isOversold ? null : coverLabel(item, tr),
  );
}

export function stockFilterLabel(filter: StockListFilter, tr: Tr): string {
  switch (filter) {
    case "all":
      return tr("stocks.filter.all");
    case "low":
      return tr("stocks.filter.low");
    case "attention":
      return tr("stocks.filter.attention");
    case "counted":
      return tr("source.counted");
    case "accumulated":
      return tr("source.accumulated");
    case "predicted":
      return tr("source.predicted");
    case "none":
      return tr("stocks.filter.none");
  }
}

export function stockSortLabel(sort: StockSort, tr: Tr): string {
  switch (sort) {
    case "cover":
      return tr("stocks.sort.cover");
    case "quantity":
      return tr("stocks.sort.quantity");
    case "sales":
      return tr("stocks.sort.sales");
    case "received":
      return tr("stocks.sort.received");
  }
}

/** 子项没有名称，用子项货号区分；没录货号的用条码。 */
export function childName(child: Pick<StockChild, "itemNumber" | "barcode">): string {
  return child.itemNumber || child.barcode || EMPTY_CELL;
}

// ---- 怎么算出来的 ----

export function stepLabel(step: StockStep, today: string, tr: Tr): string {
  const date = dateLabel(step.date, today, tr);
  switch (step.kind) {
    case "start":
      return tr("calc.start", { date });
    case "count":
      // 这一步接口一定带着盘点的明细。
      return countStepLabel(step.count as StockCountInfo, today, tr);
    case "receipt":
      return tr("calc.receipt", { date });
    case "out":
      // 进货、销售之外的都合在这一步，多数是减；其它入库多的那天是加。
      return step.quantity > 0 ? tr("calc.in", { date }) : tr("calc.out", { date });
    case "sales": {
      const through = step.through ?? step.date;
      if (step.date === today) return tr("calc.soldToday");
      if (through === today) return tr("calc.soldUntilToday", { from: date });
      if (through === step.date) return tr("calc.soldOn", { date });
      return tr("calc.sold", { from: date, to: dateLabel(through, today, tr) });
    }
  }
}

/** 14:32 盘点：货架 10 ＋ 存放的箱 24 ＋ 其它区域 5。没有的那几项不写。 */
function countStepLabel(count: StockCountInfo, today: string, tr: Tr): string {
  const other = count.otherAreas.reduce((sum, area) => sum + area.remaining, 0);
  const parts = [
    tr("calc.shelf", { quantity: formatQuantity(count.shelfQuantity) }),
    count.boxQuantity !== 0 && tr("calc.boxes", { quantity: formatQuantity(count.boxQuantity) }),
    other !== 0 && tr("calc.otherAreas", { quantity: formatQuantity(other) }),
  ];
  return tr("calc.counted", { time: timeLabel(count.countedAt, today, tr), parts: parts.filter(Boolean).join(tr("calc.plus")) });
}

/** 结余写在卖出、减少的后面，方便接着往下看；卖超的那一段写明从 0 接着算。预测的结余也是估的，一样带「≈」。 */
export function stepNote(step: StockStep, isLast: boolean, source: StockSource, tr: Tr): string | null {
  const balance = formatStock(source, step.balance);
  if (step.resetToZero) return tr("calc.reset", { balance });
  // 开头那一步右边写的就是结余。
  return isLast || isOpeningStep(step) || step.kind === "receipt" ? null : tr("calc.balance", { balance });
}

/** 合计下面那句话：这个数有多可信；盘过的说清楚盘点之前卖掉的为什么没扣，不然会以为漏了。 */
export function totalNote(figures: StockFigures, steps: readonly StockStep[], tr: Tr): string | null {
  if (figures.source === "counted") {
    const soldBefore = steps.find((step) => step.count)?.count?.soldBefore;
    return soldBefore ? tr("calc.soldBefore", { quantity: formatQuantity(soldBefore) }) : null;
  }
  if (figures.source === "accumulated") return tr("calc.accumulatedNote");
  if (figures.source !== "predicted") return null;
  return figures.confidence === "credible"
    ? tr("calc.credibleNote", { total: steps.filter((step) => step.kind === "receipt").length })
    : tr("calc.referenceNote");
}

/** 多估 4 / 少估 2 / 和实盘一样。 */
export function forecastGapLabel(predicted: number, counted: number, tr: Tr): string {
  const { difference } = forecastGapOf(predicted, counted);
  if (difference === 0) return tr("calc.sameAsCounted");
  return difference > 0
    ? tr("calc.overestimated", { quantity: formatQuantity(difference) })
    : tr("calc.underestimated", { quantity: formatQuantity(-difference) });
}

/** 已停用的子项：库存留着、不再计算，只列出来。 */
export function retiredLabel(children: readonly StockChild[], tr: Tr): string | null {
  const retired = children.filter((child) => !child.isActive);
  if (retired.length === 0) return null;
  return tr("calc.retired", {
    items: joinParts(...retired.map((child) => `${childName(child)} ${formatStock(child.source, child.quantity)}`)),
  });
}

// ---- 自用、损耗、其它出入库 ----

export function adjustKindLabel(kind: AdjustmentKind, tr: Tr): string {
  switch (kind) {
    case "store-use":
      return tr("adjustKind.storeUse");
    case "write-off":
      return tr("adjustKind.writeOff");
    case "other-in":
      return tr("adjustKind.otherIn");
    case "other-out":
      return tr("adjustKind.otherOut");
  }
}

export function adjustReasonLabel(reason: AdjustmentReason, tr: Tr): string {
  switch (reason) {
    case "cleaning":
      return tr("adjustReason.cleaning");
    case "display":
      return tr("adjustReason.display");
    case "office":
      return tr("adjustReason.office");
    case "damaged":
      return tr("adjustReason.damaged");
    case "expired":
      return tr("adjustReason.expired");
    case "stolen":
      return tr("adjustReason.stolen");
    case "gift":
      return tr("adjustReason.gift");
    case "no-document":
      return tr("adjustReason.noDocument");
    case "return-to-supplier":
      return tr("adjustReason.returnToSupplier");
    case "other":
      return tr("adjustReason.other");
  }
}

/** 照片没拿到是因为什么。 */
export function photoProblemLabel(problem: PhotoProblem, tr: Tr): string {
  switch (problem) {
    case "camera-permission":
      return tr("photo.cameraPermission");
    case "library-permission":
      return tr("photo.libraryPermission");
    case "failed":
      return tr("photo.failed");
  }
}

// ---- 流水 ----

export function movementLabel({ kind, isReversal, isBeforeEnabled }: StockMovement, tr: Tr): string {
  if (isAdjustmentKind(kind)) {
    const label = adjustKindLabel(kind, tr);
    return isReversal ? tr("movements.kind.undoAdjustment", { kind: label }) : label;
  }
  switch (kind) {
    case "invoice":
    case "order":
      if (isReversal) return tr("movements.kind.undo");
      if (isBeforeEnabled) return documentTypeLabel(kind, tr);
      return kind === "invoice" ? tr("movements.kind.invoice") : tr("movements.kind.order");
    case "sale":
      return tr("movements.kind.sale");
    case "unresolved-sale":
      return tr("movements.kind.unresolvedSale");
    case "count":
      return isReversal ? tr("movements.kind.voidCount") : tr("movements.kind.count");
    default:
      return tr("movements.kind.other");
  }
}

/** 后来撤掉了的，原来那条跟着标一下；盘点单是作废，别的是撤销。 */
export function reversedLabel({ kind, isReversed }: StockMovement, tr: Tr): string | null {
  if (!isReversed) return null;
  return kind === "count" ? tr("movements.voided") : tr("movements.reversed");
}

/** 进货单写供应商和单据号，仓库订单只写单据号，盘点写哪个区域。 */
export function movementDocumentLabel(movement: StockMovement, tr: Tr): string | null {
  if (movement.kind === "count") return movement.documentNo || tr("movements.singleCount");
  return joinParts(movement.documentType === "invoice" && movement.supplierName, movement.documentNo) || null;
}

/**
 * 原因和备注。同一个代码在不同类型里意思不一样，按类型选文案；
 * 作废盘点、撤销登记的时候没有原因可选，接口一律给 other，不写出来。
 */
export function movementReasonLabel({ kind, isReversal, reason, note }: StockMovement, tr: Tr): string | null {
  const isAdjustment = isAdjustmentKind(kind);
  const isUnexplained = !reason || (isReversal && (isAdjustment || kind === "count"));
  return joinParts(
    !isUnexplained && (isAdjustment ? adjustReasonLabel(reason as AdjustmentReason, tr) : undoReasonLabel(reason as UndoReason, tr)),
    note,
  ) || null;
}

/** 谁、怎么入的：Emma / 系统 · 签收时自动。销售和启用前的单据没有操作人。 */
export function movementOperatorLabel(movement: StockMovement, tr: Tr): string | null {
  if (!movement.operatorName && !movement.method) return null;
  return joinParts(
    movement.operatorName ?? tr("system"),
    movement.method && movement.method !== "manual" && methodLabel(movement.method, tr),
  );
}

/** 小票上卖的是哪一个：子项、整套、分不出来。不是套装为空。 */
export function ticketLabel(ticket: StockTicket, tr: Tr): string | null {
  switch (ticket.kind) {
    case "child":
      return tr("tickets.child", { itemNumber: ticket.itemNumber ?? "" }).trim();
    case "whole":
      return tr("tickets.whole");
    case "unresolved":
      return tr("tickets.unresolved");
    default:
      return null;
  }
}

// ---- 入库单据 ----

export function documentTypeLabel(type: ReceiptDocumentType, tr: Tr): string {
  return type === "invoice" ? tr("documentType.invoice") : tr("documentType.order");
}

/** 单据卡和核对页的标题：进货单是供应商，仓库订单是订单号。 */
export function documentTitle(document: ReceiptDocument, tr: Tr): string {
  if (document.documentType === "order") return document.documentNo || tr("documentType.order");
  return supplierLabel(document.supplierCode, document.supplierName, tr) ?? tr("documentType.invoice");
}

export function receiptStatusLabel(status: ReceiptStatus, tr: Tr): string {
  switch (status) {
    case "pending":
      return tr("receiptStatus.pending");
    case "partial":
      return tr("receiptStatus.partial");
    case "received":
      return tr("receiptStatus.received");
  }
}

export function methodLabel(method: ReceiveMethod, tr: Tr): string {
  switch (method) {
    case "manual":
      return tr("method.manual");
    case "on-sign":
      return tr("method.onSign");
    case "overdue":
      return tr("method.overdue");
  }
}

export function undoReasonLabel(reason: UndoReason, tr: Tr): string {
  switch (reason) {
    case "wrong-document":
      return tr("undoReason.wrongDocument");
    case "wrong-quantity":
      return tr("undoReason.wrongQuantity");
    case "goods-returned":
      return tr("undoReason.goodsReturned");
    case "document-removed":
      return tr("undoReason.documentRemoved");
    case "transfer-dispatch-undone":
      return tr("undoReason.transferDispatchUndone");
    case "transfer-receive-undone":
      return tr("undoReason.transferReceiveUndone");
    case "other":
      return tr("undoReason.other");
  }
}

export function sizeLabel(lineCount: number, quantity: number, tr: Tr): string {
  return tr("receipts.size", { count: lineCount, quantity: formatQuantity(quantity) });
}

/** 进货单的发票号；仓库订单的单号已经在标题上，为空。 */
function invoiceNoLabel(document: ReceiptDocument, tr: Tr): string | null {
  return document.documentType === "invoice" && document.documentNo ? tr("receipts.invoiceNo", { no: document.documentNo }) : null;
}

/** 5 箱已签收 2 箱；没有装箱的单据为空。 */
export function cartonsLabel(document: ReceiptDocument, tr: Tr): string | null {
  return typeof document.cartonCount === "number"
    ? tr("receipts.cartons", { total: document.cartonCount, signed: document.signedCartonCount ?? 0 })
    : null;
}

/** 发票 B-271845 · 46 行 · 612 件 · 5 箱已签收 2 箱。 */
export function documentLine(document: ReceiptDocument, tr: Tr): string {
  return joinParts(
    invoiceNoLabel(document, tr),
    sizeLabel(document.lineCount, document.quantity, tr),
    cartonsLabel(document, tr),
  );
}

/** 单据卡最下面那句：这张单接下来怎么进库存。只能看的账号没有。 */
export function receiptHint(document: ReceiptDocument, store: Pick<InventoryStore, "autoReceiveOnSign">, tr: Tr): string | null {
  if (!document.canReceive) return null;
  if (isReceivedOnSign(document, store)) return tr("receipts.signHint");
  if (document.status === "partial") return tr("receipts.restHint");
  // 箱都签收了、但签的时候订单还没完成：后台每小时补一次，不想等也可以自己点。
  return isAutoReceived(document, store) ? tr("receipts.signedHint") : tr("receipts.receiveHint");
}

/** 单据右上角的日期；订单写的是出库日期。 */
export function documentDateLabel(document: ReceiptDocument, today: string, tr: Tr): string {
  const date = dateLabel(document.documentDate, today, tr);
  return document.documentType === "order" ? tr("receipts.dispatched", { date }) : date;
}

/** 什么时候、谁、入了多少：今天 09:52 · Emma · 44 行 · 570 件。 */
export function receivedLine(document: ReceiptDocument, today: string, tr: Tr): string {
  const { receivedAt, method, operatorName, receivedLineCount, receivedQuantity } = document;
  return joinParts(
    receivedAt && momentLabel(receivedAt, today, tr),
    method && method !== "manual" ? methodLabel(method, tr) : receivedAt && (operatorName ?? tr("system")),
    sizeLabel(receivedLineCount, receivedQuantity, tr),
  );
}

export function receiptActionLabel(action: ReceiptAction, tr: Tr): string {
  switch (action) {
    case "sign":
      return tr("receipts.sign");
    case "receive":
      return tr("receipts.receive");
    case "receiveRest":
      return tr("receipts.receiveRest");
    case "view":
      return tr("receipts.view");
  }
}

/** 已入库的单据卡：发票号在前，后面和 receivedLine 一样。 */
export function receivedCardLine(document: ReceiptDocument, today: string, tr: Tr): string {
  return joinParts(invoiceNoLabel(document, tr), receivedLine(document, today, tr));
}

/** 12-30 11:06 撤销过：点错单据。入过又撤、现在还没重新入的单据才有。 */
export function undoneLabel(document: ReceiptDocument, today: string, tr: Tr): string | null {
  const { undoneAt, undoReason } = document;
  return undoneAt && undoReason
    ? tr("receipts.undone", { time: momentLabel(undoneAt, today, tr), reason: undoReasonLabel(undoReason, tr) })
    : null;
}

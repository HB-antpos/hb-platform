// 审核模式里「库存管理」的演示数据。只有 Demo Brisbane 启用了库存；入库、撤销会真的改这里的数字，退出审核后复原。
// 库存不写死，按进货、盘点、登记和每天卖多少往后算：「怎么算的」、流水、小票各页的数字才对得上。
// 盘点（store-stocktake-routes.ts）和自用损耗（store-adjustment-routes.ts）用的是同一份商品和库存。
import type {
  AdjustmentKind,
  AdjustmentReason,
  InventoryStores,
  ReceiptDetail,
  ReceiptDocument,
  ReceiptDocumentType,
  ReceiptLine,
  ReceiptOutcome,
  ReceiptStatus,
  ReceiptSummary,
  ReceiveLineInput,
  ReceiveMethod,
  StockCountInfo,
  StockDetail,
  StockFigures,
  StockItem,
  StockMovement,
  StockQueryResult,
  StockSource,
  StockStep,
  StockSummary,
  StockTicket,
  UndoReason,
} from "../store-inventory/types";
import { IOS_REVIEW_SAMPLE_BARCODE } from "./helpers";
import { IOS_REVIEW_STORES } from "./identity";
import type { ReviewTransport, ReviewTransportRequest } from "./transport";

export const BASE_PATH = "/react/v1/store-inventory";
export const STORE_CODE = "REV001";
export const STORE_NAME = "Demo Brisbane";
export const OPERATOR = "App Review Demo";
const LOCAL_SUPPLIER = { supplierCode: "REV-SUP-001", supplierName: "Demo Local Supplier" };
const WAREHOUSE = { supplierCode: "200", supplierName: "Demo Warehouse" };
const DAY_MS = 86_400_000;
/** Demo Brisbane 在昆士兰，全年 UTC+10，没有夏令时。 */
const STORE_OFFSET_MS = 10 * 3_600_000;
const HISTORY_DAYS = 55;
const ENABLED_DAYS_AGO = 45;

/** 库存上发生的一件事。先按哪天，同一天里按 order：演示的时间不走，同一刻的也要分得出先后。 */
export interface StockEvent {
  daysAgo: number;
  at: string;
  order: number;
}

/** 一次进货。 */
interface Delivery extends StockEvent {
  quantity: number;
  documentType: ReceiptDocumentType;
  /** 演示里能点开的单据才有 */
  documentGuid?: string;
  documentNo: string;
  supplierName?: string;
  method?: ReceiveMethod;
}

/** 一次盘点盘到的：从这一刻起以实盘数为准。作废了的只留在流水里。 */
export interface UnitCount extends StockEvent {
  countGuid: string;
  areaGuid?: string;
  info: StockCountInfo;
  /** 比当时系统里的多几件；原来没有库存数据的没有 */
  difference?: number;
  voided?: { at: string; note?: string };
}

/** 自用、损耗、其它出入库；quantity 是加进库存的件数，减少的是负数。 */
export interface UnitAdjustment extends StockEvent {
  adjustmentGuid: string;
  requestId: string;
  kind: AdjustmentKind;
  quantity: number;
  reason: AdjustmentReason;
  note?: string;
  photoUrls: string[];
  undoneAt?: string;
}

/** 单独管库存的最小单位：普通商品一个，套装一个子项一个。每隔 every 天卖 each 件。 */
export interface Unit {
  setCodeId: string;
  itemNumber: string;
  barcode: string;
  every: number;
  each: number;
  deliveries: Delivery[];
  undone: { delivery: Delivery; at: string; reason: UndoReason; note?: string }[];
  counts: UnitCount[];
  adjustments: UnitAdjustment[];
}

export interface Product {
  productCode: string;
  itemNumber: string;
  barcode: string;
  productName: string;
  supplierCode: string;
  supplierName: string;
  /** 没盘过时库存是怎么来的 */
  source: StockSource;
  /** 主条码以外的码，都算这一个库存 */
  otherBarcodes: string[];
  units: Unit[];
}

interface ReviewReceiptLine {
  lineGuid: string;
  /** 空 = 没匹配到商品 */
  product?: Product;
  itemNumber: string;
  productName: string;
  /** 套装是几套 */
  quantity: number;
  /** 子项编号 → 已经入了几件；普通商品的编号是空串 */
  received: Record<string, number>;
  isDone: boolean;
}

interface ReviewReceipt {
  documentType: ReceiptDocumentType;
  documentGuid: string;
  documentNo: string;
  supplierCode: string;
  supplierName: string;
  daysAgo: number;
  cartonCount?: number;
  signedCartonCount?: number;
  lines: ReviewReceiptLine[];
  receivedAt?: string;
  method?: ReceiveMethod;
  undoneAt?: string;
  undoReason?: UndoReason;
}

export function sum<T>(items: readonly T[], value: (item: T) => number): number {
  return items.reduce((total, item) => total + value(item), 0);
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export function soldOn(unit: Unit, daysAgo: number): number {
  return daysAgo % unit.every === 0 ? unit.each : 0;
}

/** 从 from 天前到 to 天前一共卖了几件，含两头。 */
export function soldBetween(unit: Unit, from: number, to: number): number {
  let total = 0;
  for (let daysAgo = from; daysAgo >= to; daysAgo -= 1) total += soldOn(unit, daysAgo);
  return total;
}

function createState(now: Date) {
  const local = (daysAgo: number) => new Date(now.getTime() + STORE_OFFSET_MS - daysAgo * DAY_MS).toISOString();
  const day = (daysAgo: number) => local(daysAgo).slice(0, 10);
  const nowText = local(0).slice(0, 19);
  let order = 0;
  /** 那天发生了一件事；今天的就是现在。 */
  const happen = (daysAgo: number): StockEvent =>
    ({ daysAgo, at: daysAgo === 0 ? nowText : `${day(daysAgo)}T10:15:00`, order: (order += 1) });

  const unit = (setCodeId: string, itemNumber: string, barcode: string, every: number, each: number): Unit =>
    ({ setCodeId, itemNumber, barcode, every, each, deliveries: [], undone: [], counts: [], adjustments: [] });
  /** 已经发生过的进货：[几天前, 几件]。启用库存之前的只有日期。 */
  const stocked = (item: Product, ...history: [number, number][]): Product => {
    history.forEach(([daysAgo, quantity], index) => item.units.forEach((target) => target.deliveries.push({
      ...happen(daysAgo),
      ...(daysAgo > ENABLED_DAYS_AGO ? { at: `${day(daysAgo)}T00:00:00` } : {}),
      quantity,
      documentType: item.supplierCode === WAREHOUSE.supplierCode ? "order" : "invoice",
      documentNo: `REV-PAST-${item.productCode.slice(-3)}${index + 1}`,
      supplierName: item.supplierCode === WAREHOUSE.supplierCode ? undefined : item.supplierName,
      method: daysAgo > ENABLED_DAYS_AGO ? undefined : "manual",
    })));
    return item;
  };
  const product = (
    number: string, itemNumber: string, barcode: string, productName: string,
    supplier: typeof LOCAL_SUPPLIER, source: StockSource, [every, each]: [number, number],
  ): Product => ({
    productCode: `REV-PROD-${number}`, itemNumber, barcode, productName, ...supplier, source, otherBarcodes: [],
    units: [unit("", itemNumber, barcode, every, each)],
  });

  // 前两个就是商品查询里的演示商品。后面几个把套装、多码、预测、低库存、卖超、没有库存数据各放一个。
  const mug = stocked(
    product("001", "REV-MUG-001", IOS_REVIEW_SAMPLE_BARCODE, "Demo Ceramic Mug", LOCAL_SUPPLIER, "accumulated", [1, 1]),
    [40, 36], [12, 36]);
  const towel = stocked(
    product("002", "REV-TOWEL-002", "9330000000024", "Demo Cotton Towel", LOCAL_SUPPLIER, "predicted", [3, 2]),
    [50, 12], [20, 30]);
  const candles = stocked({
    ...product("003", "REV-CANDLE-003", "9330000000031", "Demo Scented Candle Set", LOCAL_SUPPLIER, "accumulated", [1, 1]),
    units: [
      unit("review-set-003-1", "REV-CANDLE-003-01", "9330000000130", 2, 1),
      unit("review-set-003-2", "REV-CANDLE-003-02", "9330000000147", 1, 1),
      unit("review-set-003-3", "REV-CANDLE-003-03", "9330000000154", 5, 2),
    ],
  }, [25, 26]);
  const vase = stocked(
    product("004", "REV-VASE-004", "9330000000048", "Demo Glass Vase", WAREHOUSE, "predicted", [1, 1]), [30, 36]);
  const party = stocked(
    product("005", "REV-PARTY-005", "9330000000055", "Demo Party Balloon Pack", WAREHOUSE, "accumulated", [3, 2]), [20, 12]);
  const card = stocked({
    ...product("006", "REV-CARD-006", "9330000000062", "Demo Greeting Card", LOCAL_SUPPLIER, "accumulated", [1, 2]),
    otherBarcodes: ["9330000000161", "9330000000178"],
  }, [10, 60]);
  const box = product("007", "REV-BOX-007", "9330000000079", "Demo Storage Box", WAREHOUSE, "none", [4, 1]);

  const line = (documentNo: string, index: number, item: Product, quantity: number): ReviewReceiptLine => ({
    lineGuid: `${documentNo}-line-${index}`, product: item, itemNumber: item.itemNumber, productName: item.productName,
    quantity, received: {}, isDone: false,
  });
  const receipts: ReviewReceipt[] = [
    {
      // 和「本地供应商进货单」里的演示单据是同一张。
      documentType: "invoice", documentGuid: "review-invoice-001", documentNo: "REV-INV-0001", ...LOCAL_SUPPLIER, daysAgo: 0,
      lines: [line("REV-INV-0001", 1, mug, 2), line("REV-INV-0001", 2, towel, 3)],
    },
    {
      documentType: "invoice", documentGuid: "review-invoice-002", documentNo: "REV-INV-0002", ...LOCAL_SUPPLIER, daysAgo: 2,
      lines: [line("REV-INV-0002", 1, mug, 24), line("REV-INV-0002", 2, candles, 12), line("REV-INV-0002", 3, card, 60)],
    },
    {
      documentType: "invoice", documentGuid: "review-invoice-003", documentNo: "REV-INV-0003", ...LOCAL_SUPPLIER, daysAgo: 5,
      lines: [
        line("REV-INV-0003", 1, card, 6),
        { lineGuid: "REV-INV-0003-line-2", itemNumber: "REV-BAG-NEW", productName: "Demo Gift Bag", quantity: 10, received: {}, isDone: false },
      ],
    },
    {
      documentType: "order", documentGuid: "review-order-001", documentNo: "REV-ORDER-0001", ...WAREHOUSE, daysAgo: 1,
      cartonCount: 1, signedCartonCount: 1,
      lines: [line("REV-ORDER-0001", 1, mug, 2)],
    },
    {
      documentType: "order", documentGuid: "review-order-002", documentNo: "REV-ORDER-0002", ...WAREHOUSE, daysAgo: 1,
      cartonCount: 3, signedCartonCount: 1,
      lines: [line("REV-ORDER-0002", 1, mug, 24), line("REV-ORDER-0002", 2, vase, 36), line("REV-ORDER-0002", 3, party, 24)],
    },
  ];

  /** 把一行（或它的一个子项）的实收记进库存。 */
  const book = (receipt: ReviewReceipt, target: ReviewReceiptLine, stockUnit: Unit, quantity: number, method: ReceiveMethod, daysAgo: number) => {
    const event = happen(daysAgo);
    target.received[stockUnit.setCodeId] = (target.received[stockUnit.setCodeId] ?? 0) + quantity;
    receipt.receivedAt = event.at;
    receipt.method = method;
    if (quantity !== 0) {
      stockUnit.deliveries.push({
        ...event, quantity, method,
        documentType: receipt.documentType, documentGuid: receipt.documentGuid, documentNo: receipt.documentNo,
        supplierName: receipt.documentType === "invoice" ? receipt.supplierName : undefined,
      });
    }
  };
  const [partInvoice, , unmatchedInvoice, signedOrder, partOrder] = receipts;
  book(partInvoice, partInvoice.lines[0], mug.units[0], 2, "manual", 0);
  partInvoice.lines[0].isDone = true;
  book(unmatchedInvoice, unmatchedInvoice.lines[0], card.units[0], 6, "manual", 4);
  unmatchedInvoice.lines[0].isDone = true;
  book(signedOrder, signedOrder.lines[0], mug.units[0], 2, "on-sign", 0);
  book(partOrder, partOrder.lines[0], mug.units[0], 8, "on-sign", 0);

  return { day, nowText, happen, products: [mug, towel, candles, vase, party, card, box], receipts, book };
}

export type ReviewState = ReturnType<typeof createState>;

// ---- 库存 ----

type Moment = Pick<StockEvent, "daysAgo" | "order">;

const NOW: Moment = { daysAgo: 0, order: Infinity };

export function isBefore(left: Moment, right: Moment): boolean {
  return left.daysAgo === right.daysAgo ? left.order < right.order : left.daysAgo > right.daysAgo;
}

/** 到 at 为止还算数的盘点，新的在前。 */
export function countsBefore(unit: Unit, at: Moment = NOW): UnitCount[] {
  return unit.counts.filter((count) => !count.voided && isBefore(count, at)).sort((a, b) => (isBefore(a, b) ? 1 : -1));
}

/** 没盘过的一格库存是怎么来的。原来没有库存数据的，登记过「其它入库」就从那批货开始估。 */
export function sourceOf(product: Product, unit: Unit): StockSource {
  const isStarted = unit.adjustments.some(({ kind, undoneAt }) => kind === "other-in" && !undoneAt);
  return product.source === "none" && isStarted ? "predicted" : product.source;
}

/**
 * 推算到 at 那一刻的库存。盘过的从最近一次盘点算起，没盘过的从最早一次进货算起；count 传空是只看预测。
 * 预测的卖超归零，其余的照实写成负数。
 */
export function rollForward(
  state: ReviewState,
  product: Product,
  unit: Unit,
  at: Moment = NOW,
  count: UnitCount | null = countsBefore(unit, at)[0] ?? null,
): { steps: StockStep[]; quantity: number } {
  const source = sourceOf(product, unit);
  const flows = [
    ...unit.deliveries.map((delivery) => ({ ...delivery, step: "receipt" as const })),
    ...unit.adjustments
      .filter((adjustment) => !adjustment.undoneAt)
      .map((adjustment) => ({ ...adjustment, step: adjustment.kind === "other-in" ? "receipt" as const : "out" as const })),
  ]
    .filter((flow) => isBefore(flow, at) && (!count || isBefore(count, flow)))
    .sort((a, b) => (isBefore(a, b) ? -1 : 1));
  const first = flows.findIndex((flow) => flow.step === "receipt");
  const steps: StockStep[] = [];
  if (!count && first < 0) return { steps, quantity: 0 };
  // 没盘过的从第一次进货算起：在那之前登记的损耗发生在有数之前，不扣。
  const counted = count ? flows : flows.slice(first);

  let balance = count?.info.countedQuantity ?? 0;
  // 从哪天起的销量还没扣。盘点当天卖的都在盘点之前，已经不在货架上了。
  let unsold = count ? count.daysAgo - 1 : counted[0].daysAgo;
  if (count) {
    steps.push({ kind: "count", date: state.day(count.daysAgo), quantity: balance, balance, resetToZero: false, count: count.info });
  }
  const sell = (until: number) => {
    const sold = soldBetween(unit, unsold, until);
    if (sold > 0) {
      balance -= sold;
      const resetToZero = !count && source === "predicted" && balance < 0;
      steps.push({ kind: "sales", date: state.day(unsold), through: state.day(until), quantity: -sold, balance, resetToZero });
      if (resetToZero) balance = 0;
    }
    unsold = Math.min(unsold, until - 1);
  };
  counted.forEach(({ step, daysAgo, quantity }) => {
    sell(daysAgo + 1);
    balance += quantity;
    steps.push({ kind: step, date: state.day(daysAgo), quantity, balance, resetToZero: false });
  });
  sell(at.daysAgo);
  return { steps, quantity: balance };
}

/** 越往后越不可信：只要有一个子项是预测的，合计就只能当预测看。 */
const SOURCES: readonly StockSource[] = ["counted", "accumulated", "predicted", "none"];

function figuresOf(state: ReviewState, product: Product, units: readonly Unit[]): StockFigures {
  const sales28Days = sum(units, (unit) => soldBetween(unit, 28, 1));
  const averageDailySales = sales28Days / 28;
  const counts = units.map((unit) => countsBefore(unit)[0]);
  const source = SOURCES[Math.max(...counts.map((count, index) => SOURCES.indexOf(count ? "counted" : sourceOf(product, units[index]))))];
  const figures = {
    source, isOversold: false, unresolvedSalesQuantity: 0,
    salesToday: sum(units, (unit) => soldOn(unit, 0)), sales28Days, averageDailySales,
  };
  if (source === "none") return figures;
  const quantities = units.map((unit) => rollForward(state, product, unit).quantity);
  const quantity = sum(quantities, (value) => value);
  const last = units.flatMap((unit) => unit.deliveries).sort((a, b) => b.at.localeCompare(a.at))[0];
  return {
    ...figures,
    confidence: source === "predicted" ? (units.every((unit) => unit.deliveries.length > 1) ? "credible" : "reference") : undefined,
    quantity,
    isOversold: quantities.some((value) => value < 0),
    daysOfCover: averageDailySales > 0 ? Math.max(0, quantity) / averageDailySales : undefined,
    lastCountedAt: counts.map((count) => count?.at ?? "").sort().pop() || undefined,
    lastReceivedAt: last?.at,
    lastReceivedQuantity: last?.quantity,
  };
}

export function itemOf(state: ReviewState, product: Product): StockItem {
  const { productCode, itemNumber, barcode, productName, supplierCode, supplierName, otherBarcodes, units } = product;
  const children = units.length > 1
    ? units.map((unit) => ({
      ...figuresOf(state, product, [unit]),
      setCodeId: unit.setCodeId, itemNumber: unit.itemNumber, barcode: unit.barcode, isActive: true,
    }))
    : [];
  const figures = figuresOf(state, product, units);
  return {
    ...figures, productCode, itemNumber, barcode, productName, supplierCode, supplierName, children,
    barcodeCount: otherBarcodes.length + 1,
    setQuantity: children.length > 0 ? round2((figures.quantity ?? 0) / children.length) : undefined,
    outOfStockChildCount: children.filter((child) => (child.quantity ?? 0) <= 0).length,
  };
}

function listStocks(state: ReviewState, query: URLSearchParams): StockItem[] {
  const source = query.get("source");
  const status = query.get("status");
  const keyword = (query.get("keyword") ?? "").trim().toLowerCase();
  const sortValue = {
    cover: (item: StockItem) => item.daysOfCover,
    quantity: (item: StockItem) => item.quantity,
    sales: (item: StockItem) => item.sales28Days,
    received: (item: StockItem) => (item.lastReceivedAt ? Date.parse(item.lastReceivedAt) : undefined),
  }[query.get("sort") ?? "cover"];
  const direction = query.get("descending") === "true" ? -1 : 1;
  return state.products
    .map((product) => itemOf(state, product))
    .filter((item) => (source ? item.source === source : item.source !== "none"))
    .filter((item) => status !== "low" || (item.daysOfCover ?? Infinity) < 7)
    .filter((item) => status !== "attention" || item.isOversold)
    .filter((item) => [item.itemNumber, item.barcode, item.productName, ...item.children.flatMap((child) => [child.itemNumber, child.barcode])]
      .some((text) => text?.toLowerCase().includes(keyword)))
    .sort((a, b) => ((sortValue?.(a) ?? Infinity * direction) - (sortValue?.(b) ?? Infinity * direction)) * direction);
}

function summaryOf(state: ReviewState): StockSummary {
  const items = state.products.map((product) => itemOf(state, product));
  const count = (matches: (item: StockItem) => boolean) => items.filter(matches).length;
  return {
    storeCode: STORE_CODE, stockDate: state.day(0), salesSyncedAt: state.nowText,
    productCount: count((item) => item.source !== "none"),
    countedCount: count((item) => item.source === "counted"),
    accumulatedCount: count((item) => item.source === "accumulated"),
    predictedCount: count((item) => item.source === "predicted"),
    lowStockCount: count((item) => (item.daysOfCover ?? Infinity) < 7),
    attentionCount: count((item) => item.isOversold),
    untrackedCount: count((item) => item.source === "none"),
  };
}

function unitsOf(product: Product, setCodeId: string | null): Unit[] {
  return setCodeId ? product.units.filter((unit) => unit.setCodeId === setCodeId) : product.units;
}

/** 新的在前；同一天里当天的销售合计排最上面。套装看整套时，同一张单据的各子项合成一行。 */
function movementsOf(state: ReviewState, units: readonly Unit[]): StockMovement[] {
  const entries = new Map<string, StockMovement>();
  const add = (movement: StockMovement) => {
    const existing = entries.get(movement.id);
    entries.set(movement.id, existing ? { ...existing, quantity: existing.quantity + movement.quantity } : movement);
  };
  const receiptMovement = (delivery: Delivery): StockMovement => ({
    id: `${delivery.documentNo}-${delivery.at}`, kind: delivery.documentType, at: delivery.at, quantity: delivery.quantity,
    documentType: delivery.documentType, documentGuid: delivery.documentGuid, documentNo: delivery.documentNo,
    supplierName: delivery.supplierName, method: delivery.method,
    operatorName: delivery.method === "manual" ? OPERATOR : undefined,
    isReversal: false, isReversed: false, isBeforeEnabled: delivery.daysAgo > ENABLED_DAYS_AGO,
  });
  const addWithReversal = (original: StockMovement, reversal?: Pick<StockMovement, "at" | "reason" | "note">) => {
    add({ ...original, isReversed: reversal !== undefined });
    if (reversal) {
      add({ ...original, ...reversal, id: `${original.id}-reversal`, quantity: -original.quantity, method: "manual", operatorName: OPERATOR,
        isReversal: true });
    }
  };
  units.forEach((unit) => {
    unit.deliveries.forEach((delivery) => add(receiptMovement(delivery)));
    unit.undone.forEach(({ delivery, at, reason, note }, index) =>
      addWithReversal({ ...receiptMovement(delivery), id: `${delivery.documentNo}-undone-${index}` }, { at, reason, note }));
    unit.counts.forEach(({ countGuid, at, info, difference, voided }) => addWithReversal({
      id: countGuid, kind: "count", at, quantity: difference ?? info.countedQuantity,
      documentGuid: countGuid, documentNo: info.areaName, method: "manual", operatorName: info.countedByName,
      isReversal: false, isReversed: false, isBeforeEnabled: false,
    }, voided && { ...voided, reason: "other" }));
    unit.adjustments.forEach(({ adjustmentGuid, kind, at, quantity, reason, note, undoneAt }) => addWithReversal({
      id: adjustmentGuid, kind, at, quantity, reason, note, method: "manual", operatorName: OPERATOR,
      isReversal: false, isReversed: false, isBeforeEnabled: false,
    }, undoneAt ? { at: undoneAt, reason: "other" } : undefined));
  });
  for (let daysAgo = 0; daysAgo <= HISTORY_DAYS; daysAgo += 1) {
    const sold = sum(units, (unit) => soldOn(unit, daysAgo));
    if (sold > 0) {
      add({ id: `sale-${daysAgo}`, kind: "sale", at: `${state.day(daysAgo)}T00:00:00`, quantity: -sold,
        isReversal: false, isReversed: false, isBeforeEnabled: false });
    }
  }
  const order = (movement: StockMovement) => `${movement.at.slice(0, 10)}${movement.kind === "sale" ? "~" : movement.at.slice(10)}`;
  return [...entries.values()].sort((a, b) => (order(a) < order(b) ? 1 : -1));
}

/** 某一天的小票，新的在前。今天的都在现在之前。 */
export function ticketsOf(state: ReviewState, product: Product, units: readonly Unit[], date: string): StockTicket[] {
  const daysAgo = Array.from({ length: HISTORY_DAYS + 1 }, (_, index) => index).find((index) => state.day(index) === date);
  if (daysAgo === undefined) return [];
  const lastHour = daysAgo === 0 ? Number(state.nowText.slice(11, 13)) - 1 : 16;
  return units
    .flatMap((unit) => Array.from({ length: soldOn(unit, daysAgo) }, () => unit))
    .map((unit, index): StockTicket => ({
      orderGuid: `review-ticket-${date}-${unit.itemNumber}-${index}`,
      soldAt: `${date}T${String(Math.max(0, lastHour - index)).padStart(2, "0")}:2${index % 10}:00`,
      quantity: 1,
      barcode: unit.barcode,
      ...(product.units.length > 1 ? { kind: "child", setCodeId: unit.setCodeId, itemNumber: unit.itemNumber } : {}),
    }));
}

// ---- 入库单据 ----

function lineOf(line: ReviewReceiptLine): ReceiptLine {
  const units = line.product?.units ?? [];
  const slots = units.map((unit) => {
    const received = line.received[unit.setCodeId] ?? 0;
    return {
      setCodeId: unit.setCodeId, itemNumber: unit.itemNumber, barcode: unit.barcode,
      documentQuantity: line.quantity, receivedQuantity: received, remainingQuantity: line.isDone ? 0 : line.quantity - received,
    };
  });
  const isOpen = slots.some((slot) => slot.remainingQuantity !== 0);
  return {
    lineGuid: line.lineGuid,
    state: !line.product ? "unmatched" : isOpen ? "ready" : "received",
    productCode: line.product?.productCode, itemNumber: line.itemNumber, barcode: line.product?.barcode, productName: line.productName,
    documentQuantity: line.quantity,
    receivedQuantity: slots.length > 0 ? round2(sum(slots, (slot) => slot.receivedQuantity) / slots.length) : 0,
    remainingQuantity: slots[0]?.remainingQuantity ?? 0,
    children: slots.length > 1 ? slots : [],
  };
}

/** 单据要入的内容是哪一版：核对之后有人入过、撤过，就和原来的不一样。 */
function versionOf(receipt: ReviewReceipt): string {
  return receipt.lines
    .map(lineOf)
    .map((line) => [line.lineGuid, line.state, line.remainingQuantity, ...line.children.map((child) => child.remainingQuantity)].join("/"))
    .join("|");
}

function receivedPieces(line: ReviewReceiptLine): number {
  return sum(Object.values(line.received), (quantity) => quantity);
}

function documentOf(state: ReviewState, receipt: ReviewReceipt): ReceiptDocument {
  const lines = receipt.lines.map(lineOf);
  const touched = receipt.lines.filter((line) => line.isDone || receivedPieces(line) !== 0);
  const isComplete = lines.every((line) => line.state === "received");
  const status: ReceiptStatus = isComplete ? "received" : touched.length > 0 ? "partial" : "pending";
  return {
    documentType: receipt.documentType, documentGuid: receipt.documentGuid, documentNo: receipt.documentNo,
    supplierCode: receipt.supplierCode, supplierName: receipt.supplierName, documentDate: state.day(receipt.daysAgo), status,
    lineCount: lines.length,
    quantity: sum(lines, (line) => line.documentQuantity),
    unmatchedCount: lines.filter((line) => line.state === "unmatched").length,
    receivedLineCount: touched.length,
    receivedQuantity: sum(touched, receivedPieces),
    cartonCount: receipt.cartonCount, signedCartonCount: receipt.signedCartonCount,
    receivedAt: receipt.receivedAt, method: receipt.method, operatorName: receipt.method === "manual" ? OPERATOR : undefined,
    undoneAt: receipt.undoneAt, undoReason: receipt.undoReason,
    canReceive: status !== "received",
    canUndo: touched.length > 0,
  };
}

function isReceivedToday(state: ReviewState, document: ReceiptDocument): boolean {
  return document.receivedAt?.slice(0, 10) === state.day(0);
}

function outcomeOf(document: ReceiptDocument, lineCount: number, quantity: number): ReceiptOutcome {
  const { documentType, documentGuid, status, unmatchedCount } = document;
  return { documentType, documentGuid, status, lineCount, quantity, unmatchedCount };
}

function receive(state: ReviewState, receipt: ReviewReceipt, edits: readonly ReceiveLineInput[]): ReceiptOutcome {
  const open = receipt.lines.filter((line) => lineOf(line).state === "ready");
  let total = 0;
  open.forEach((line) => {
    const edit = edits.find((item) => item.lineGuid === line.lineGuid);
    line.product?.units.forEach((unit) => {
      const quantity = edit?.children?.find((child) => child.setCodeId === unit.setCodeId)?.quantity
        ?? edit?.quantity
        ?? line.quantity - (line.received[unit.setCodeId] ?? 0);
      state.book(receipt, line, unit, quantity, "manual", 0);
      total += quantity;
    });
    line.isDone = true;
  });
  receipt.undoneAt = undefined;
  receipt.undoReason = undefined;
  return outcomeOf(documentOf(state, receipt), open.length, total);
}

function undo(state: ReviewState, receipt: ReviewReceipt, reason: UndoReason, note?: string): ReceiptOutcome {
  const { receivedLineCount, receivedQuantity } = documentOf(state, receipt);
  state.products.flatMap((product) => product.units).forEach((unit) => {
    unit.deliveries
      .filter((delivery) => delivery.documentGuid === receipt.documentGuid)
      .forEach((delivery) => unit.undone.push({ delivery, at: state.nowText, reason, note }));
    unit.deliveries = unit.deliveries.filter((delivery) => delivery.documentGuid !== receipt.documentGuid);
  });
  receipt.lines.forEach((line) => {
    line.received = {};
    line.isDone = false;
  });
  receipt.receivedAt = undefined;
  receipt.method = undefined;
  receipt.undoneAt = state.nowText;
  receipt.undoReason = reason;
  return outcomeOf(documentOf(state, receipt), receivedLineCount, -receivedQuantity);
}

// ---- 登记 ----

export function paged<T>(items: readonly T[], query: URLSearchParams) {
  const page = Math.max(1, Number(query.get("page")) || 1);
  const pageSize = Math.max(1, Number(query.get("pageSize")) || 20);
  return { items: items.slice((page - 1) * pageSize, page * pageSize), total: items.length, page, pageSize };
}

/** 后端不收这个操作时的答复。 */
export class ReviewRejection extends Error {
  constructor(readonly errorCode: string, message: string) {
    super(message);
  }
}

export type InventoryRoute = (
  method: "GET" | "POST" | "PUT" | "DELETE",
  path: string | RegExp,
  handle: (state: ReviewState, request: ReviewTransportRequest) => unknown,
) => void;

/**
 * owner 是审核模式当前那份状态：退出、重新登录会换一份，这里的演示数据跟着重来。
 * seed 在数据刚建好时往里放已经盘过的单子；返回的 route 给盘点和登记的接口用，它们和这里共用一份数据。
 */
export function registerStoreInventoryRoutes(
  transport: ReviewTransport,
  owner: () => object,
  getNow: () => Date,
  seed: (state: ReviewState) => void,
): InventoryRoute {
  const states = new WeakMap<object, ReviewState>();
  const current = (): ReviewState => {
    const key = owner();
    const existing = states.get(key);
    if (existing) return existing;
    const state = createState(getNow());
    seed(state);
    states.set(key, state);
    return state;
  };
  const route: InventoryRoute = (method, path, handle) => transport.register({
    method,
    path: typeof path === "string" ? `${BASE_PATH}/${path}` : path,
    handle: (request) => {
      try {
        return { data: handle(current(), request) };
      } catch (error) {
        if (!(error instanceof ReviewRejection)) throw error;
        return { data: { success: false, errorCode: error.errorCode, message: error.message } };
      }
    },
  });
  const findProduct = (state: ReviewState, query: URLSearchParams) => {
    const productCode = query.get("productCode");
    const product = state.products.find((item) => item.productCode === productCode);
    if (!product) throw new Error(`IOS_REVIEW_PRODUCT_NOT_FOUND: ${productCode}`);
    return product;
  };
  const findReceipt = (state: ReviewState, match: RegExpMatchArray | null) => {
    const documentGuid = decodeURIComponent(match?.[2] ?? "");
    const receipt = state.receipts.find((item) => item.documentType === match?.[1] && item.documentGuid === documentGuid);
    if (!receipt) throw new Error(`IOS_REVIEW_RECEIPT_NOT_FOUND: ${documentGuid}`);
    return receipt;
  };
  const header = (state: ReviewState) => ({ storeCode: STORE_CODE, stockDate: state.day(0), salesSyncedAt: state.nowText });

  route("GET", "settings/stores", (state): InventoryStores => ({
    canManage: true,
    stores: IOS_REVIEW_STORES.map(({ storeCode, storeName }) => {
      const isEnabled = storeCode === STORE_CODE;
      return {
        storeCode: storeCode ?? "", storeName: storeName ?? "", canReceive: true, canCount: true, canAdjust: true,
        isEnabled, autoReceiveOnSign: true, stockDate: isEnabled ? state.day(0) : undefined, today: state.day(0),
      };
    }),
  }));

  route("GET", "stocks", (state, { query }) => ({ ...header(state), ...paged(listStocks(state, query), query) }));
  route("GET", "stocks/summary", (state) => summaryOf(state));
  route("GET", "stocks/detail", (state, { query }): StockDetail => {
    const product = findProduct(state, query);
    return {
      ...header(state), storeName: STORE_NAME, enabledDate: state.day(ENABLED_DAYS_AGO), isNewStoreMode: false,
      item: itemOf(state, product),
      explanations: product.units.map((unit) => ({ setCodeId: unit.setCodeId, steps: rollForward(state, product, unit).steps })),
    };
  });
  route("GET", "stocks/movements", (state, { query }) =>
    paged(movementsOf(state, unitsOf(findProduct(state, query), query.get("setCodeId"))), query));
  route("GET", "stocks/tickets", (state, { query }) => {
    const product = findProduct(state, query);
    return ticketsOf(state, product, unitsOf(product, query.get("setCodeId")), query.get("date") ?? "");
  });
  route("POST", "stocks/query", (state, { body }): StockQueryResult => {
    const { storeCode, productCodes = [] } = body as { storeCode?: string; productCodes?: string[] };
    const enabled = storeCode === STORE_CODE;
    return {
      ...header(state), storeCode: storeCode ?? "", enabled,
      items: enabled
        ? state.products
          .filter((item) => productCodes.includes(item.productCode))
          .map((item) => itemOf(state, item))
          .filter((item) => item.source !== "none")
        : [],
    };
  });

  route("GET", "receipts", (state, { query }) => {
    const status = query.get("status");
    const keyword = (query.get("keyword") ?? "").trim().toLowerCase();
    const documents = state.receipts
      .map((receipt) => documentOf(state, receipt))
      .filter((item) => !status || (status === "open" ? item.status !== "received" : item.status === status))
      .filter((item) => query.get("receivedToday") !== "true" || isReceivedToday(state, item))
      .filter((item) => `${item.documentNo} ${item.supplierName}`.toLowerCase().includes(keyword))
      .sort((a, b) => b.documentDate.localeCompare(a.documentDate));
    return paged(documents, query);
  });
  route("GET", "receipts/summary", (state): ReceiptSummary => {
    const documents = state.receipts.map((receipt) => documentOf(state, receipt));
    const count = (documentType: ReceiptDocumentType, items: readonly ReceiptDocument[]) =>
      items.filter((item) => item.documentType === documentType).length;
    const pending = documents.filter((item) => item.status === "pending");
    const today = documents.filter((item) => isReceivedToday(state, item));
    return {
      pendingInvoiceCount: count("invoice", pending), pendingOrderCount: count("order", pending),
      partialCount: documents.filter((item) => item.status === "partial").length,
      receivedTodayQuantity: sum(today, (item) => item.receivedQuantity),
      receivedTodayInvoiceCount: count("invoice", today), receivedTodayOrderCount: count("order", today),
    };
  });
  route("GET", /^\/react\/v1\/store-inventory\/receipts\/(invoice|order)\/([^/]+)$/, (state, { match }): ReceiptDetail => {
    const receipt = findReceipt(state, match);
    return {
      document: documentOf(state, receipt), storeCode: STORE_CODE, version: versionOf(receipt), lines: receipt.lines.map(lineOf),
    };
  });
  route("POST", /^\/react\/v1\/store-inventory\/receipts\/(invoice|order)\/([^/]+)\/receive$/, (state, { match, body }) => {
    const receipt = findReceipt(state, match);
    const { version, lines = [] } = body as { version?: string; lines?: ReceiveLineInput[] };
    if (version !== versionOf(receipt)) throw new ReviewRejection("DOCUMENT_CHANGED", "核对之后这张单有变化，请再核对一遍");
    return receive(state, receipt, lines);
  });
  route("POST", /^\/react\/v1\/store-inventory\/receipts\/(invoice|order)\/([^/]+)\/undo$/, (state, { match, body }) => {
    const { reason, note } = body as { reason: UndoReason; note?: string };
    return undo(state, findReceipt(state, match), reason, note);
  });

  return route;
}

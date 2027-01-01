// 审核模式里「库存管理」的演示数据。只有 Demo Brisbane 启用了库存；入库、撤销会真的改这里的数字，退出审核后复原。
// 库存不写死，按进货和每天卖多少往后算：「怎么算的」、流水、小票各页的数字才对得上。
import type {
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

const BASE_PATH = "/react/v1/store-inventory";
const STORE_CODE = "REV001";
const STORE_NAME = "Demo Brisbane";
const OPERATOR = "App Review Demo";
const LOCAL_SUPPLIER = { supplierCode: "REV-SUP-001", supplierName: "Demo Local Supplier" };
const WAREHOUSE = { supplierCode: "200", supplierName: "Demo Warehouse" };
const DAY_MS = 86_400_000;
/** Demo Brisbane 在昆士兰，全年 UTC+10，没有夏令时。 */
const STORE_OFFSET_MS = 10 * 3_600_000;
const HISTORY_DAYS = 55;
const ENABLED_DAYS_AGO = 45;

/** 一次进货。 */
interface Delivery {
  daysAgo: number;
  at: string;
  quantity: number;
  documentType: ReceiptDocumentType;
  /** 演示里能点开的单据才有 */
  documentGuid?: string;
  documentNo: string;
  supplierName?: string;
  method?: ReceiveMethod;
}

/** 单独管库存的最小单位：普通商品一个，套装一个子项一个。每隔 every 天卖 each 件。 */
interface Unit {
  setCodeId: string;
  itemNumber: string;
  barcode: string;
  every: number;
  each: number;
  deliveries: Delivery[];
  undone: { delivery: Delivery; at: string; reason: UndoReason; note?: string }[];
}

interface Product {
  productCode: string;
  itemNumber: string;
  barcode: string;
  productName: string;
  supplierCode: string;
  supplierName: string;
  source: StockSource;
  barcodeCount: number;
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

function sum<T>(items: readonly T[], value: (item: T) => number): number {
  return items.reduce((total, item) => total + value(item), 0);
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function soldOn(unit: Unit, daysAgo: number): number {
  return daysAgo % unit.every === 0 ? unit.each : 0;
}

/** 从 from 天前到 to 天前一共卖了几件，含两头。 */
function soldBetween(unit: Unit, from: number, to: number): number {
  let total = 0;
  for (let daysAgo = from; daysAgo >= to; daysAgo -= 1) total += soldOn(unit, daysAgo);
  return total;
}

function createState(now: Date) {
  const local = (daysAgo: number) => new Date(now.getTime() + STORE_OFFSET_MS - daysAgo * DAY_MS).toISOString();
  const day = (daysAgo: number) => local(daysAgo).slice(0, 10);
  const nowText = local(0).slice(0, 19);
  const stamp = (daysAgo: number) => (daysAgo === 0 ? nowText : `${day(daysAgo)}T10:15:00`);

  const unit = (setCodeId: string, itemNumber: string, barcode: string, every: number, each: number): Unit =>
    ({ setCodeId, itemNumber, barcode, every, each, deliveries: [], undone: [] });
  /** 已经发生过的进货：[几天前, 几件]。启用库存之前的只有日期。 */
  const stocked = (item: Product, ...history: [number, number][]): Product => {
    history.forEach(([daysAgo, quantity], index) => item.units.forEach((target) => target.deliveries.push({
      daysAgo,
      at: daysAgo > ENABLED_DAYS_AGO ? `${day(daysAgo)}T00:00:00` : stamp(daysAgo),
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
    productCode: `REV-PROD-${number}`, itemNumber, barcode, productName, ...supplier, source, barcodeCount: 1,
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
    barcodeCount: 3,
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
    target.received[stockUnit.setCodeId] = (target.received[stockUnit.setCodeId] ?? 0) + quantity;
    receipt.receivedAt = stamp(daysAgo);
    receipt.method = method;
    if (quantity !== 0) {
      stockUnit.deliveries.push({
        daysAgo, at: stamp(daysAgo), quantity, method,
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

  return { day, nowText, products: [mug, towel, candles, vase, party, card, box], receipts, book };
}

type ReviewState = ReturnType<typeof createState>;

// ---- 库存 ----

/** 从最早一次进货往后滚着算；预测的卖超归零，入库累计的照实写成负数。 */
function rollForward(state: ReviewState, source: StockSource, unit: Unit): { steps: StockStep[]; quantity: number } {
  const deliveries = [...unit.deliveries].sort((a, b) => b.daysAgo - a.daysAgo);
  const steps: StockStep[] = [];
  let balance = 0;
  deliveries.forEach((delivery, index) => {
    balance += delivery.quantity;
    const date = state.day(delivery.daysAgo);
    steps.push({ kind: "receipt", date, quantity: delivery.quantity, balance, resetToZero: false });
    const until = index + 1 < deliveries.length ? deliveries[index + 1].daysAgo + 1 : 0;
    const sold = soldBetween(unit, delivery.daysAgo, until);
    if (sold === 0) return;
    balance -= sold;
    const resetToZero = source === "predicted" && balance < 0;
    steps.push({ kind: "sales", date, through: state.day(until), quantity: -sold, balance, resetToZero });
    if (resetToZero) balance = 0;
  });
  return { steps, quantity: balance };
}

function figuresOf(state: ReviewState, { source }: Product, units: readonly Unit[]): StockFigures {
  const sales28Days = sum(units, (unit) => soldBetween(unit, 28, 1));
  const averageDailySales = sales28Days / 28;
  const figures = {
    source, isOversold: false, unresolvedSalesQuantity: 0,
    salesToday: sum(units, (unit) => soldOn(unit, 0)), sales28Days, averageDailySales,
  };
  if (source === "none") return figures;
  const quantities = units.map((unit) => rollForward(state, source, unit).quantity);
  const quantity = sum(quantities, (value) => value);
  const last = units.flatMap((unit) => unit.deliveries).reduce((latest, item) => (item.at > latest.at ? item : latest));
  return {
    ...figures,
    confidence: source === "predicted" ? (units.every((unit) => unit.deliveries.length > 1) ? "credible" : "reference") : undefined,
    quantity,
    isOversold: quantities.some((value) => value < 0),
    daysOfCover: averageDailySales > 0 ? Math.max(0, quantity) / averageDailySales : undefined,
    lastReceivedAt: last.at,
    lastReceivedQuantity: last.quantity,
  };
}

function itemOf(state: ReviewState, product: Product): StockItem {
  const { productCode, itemNumber, barcode, productName, supplierCode, supplierName, barcodeCount, units } = product;
  const children = units.length > 1
    ? units.map((unit) => ({
      ...figuresOf(state, product, [unit]),
      setCodeId: unit.setCodeId, itemNumber: unit.itemNumber, barcode: unit.barcode, isActive: true,
    }))
    : [];
  const figures = figuresOf(state, product, units);
  return {
    ...figures, productCode, itemNumber, barcode, productName, supplierCode, supplierName, barcodeCount, children,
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
  units.forEach((unit) => {
    unit.deliveries.forEach((delivery) => add(receiptMovement(delivery)));
    unit.undone.forEach(({ delivery, at, reason, note }, index) => {
      const original = { ...receiptMovement(delivery), id: `${delivery.documentNo}-undone-${index}`, isReversed: true };
      add(original);
      add({ ...original, id: `${original.id}-reversal`, at, quantity: -delivery.quantity, method: "manual", operatorName: OPERATOR,
        isReversal: true, isReversed: false, reason, note });
    });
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

function ticketsOf(state: ReviewState, product: Product, units: readonly Unit[], date: string): StockTicket[] {
  const daysAgo = Array.from({ length: HISTORY_DAYS + 1 }, (_, index) => index).find((index) => state.day(index) === date);
  if (daysAgo === undefined) return [];
  return units
    .flatMap((unit) => Array.from({ length: soldOn(unit, daysAgo) }, () => unit))
    .map((unit, index): StockTicket => ({
      orderGuid: `review-ticket-${date}-${unit.itemNumber}-${index}`,
      soldAt: `${date}T${String(16 - index).padStart(2, "0")}:2${index % 10}:00`,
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

function paged<T>(items: readonly T[], query: URLSearchParams) {
  const page = Math.max(1, Number(query.get("page")) || 1);
  const pageSize = Math.max(1, Number(query.get("pageSize")) || 20);
  return { items: items.slice((page - 1) * pageSize, page * pageSize), total: items.length, page, pageSize };
}

/** owner 是审核模式当前那份状态：退出、重新登录会换一份，这里的演示数据跟着重来。 */
export function registerStoreInventoryRoutes(transport: ReviewTransport, owner: () => object, getNow: () => Date) {
  const states = new WeakMap<object, ReviewState>();
  const current = (): ReviewState => {
    const key = owner();
    const state = states.get(key) ?? createState(getNow());
    states.set(key, state);
    return state;
  };
  const route = (
    method: "GET" | "POST",
    path: string | RegExp,
    handle: (state: ReviewState, request: ReviewTransportRequest) => unknown,
  ) => transport.register({
    method,
    path: typeof path === "string" ? `${BASE_PATH}/${path}` : path,
    handle: (request) => ({ data: handle(current(), request) }),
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
        storeCode: storeCode ?? "", storeName: storeName ?? "", canReceive: true, isEnabled, autoReceiveOnSign: true,
        stockDate: isEnabled ? state.day(0) : undefined, today: state.day(0),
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
      explanations: product.units.map((unit) => ({ setCodeId: unit.setCodeId, steps: rollForward(state, product.source, unit).steps })),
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
        ? state.products.filter((item) => item.source !== "none" && productCodes.includes(item.productCode)).map((item) => itemOf(state, item))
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
    return version === versionOf(receipt)
      ? receive(state, receipt, lines)
      : { success: false, errorCode: "DOCUMENT_CHANGED", message: "核对之后这张单有变化，请再核对一遍" };
  });
  route("POST", /^\/react\/v1\/store-inventory\/receipts\/(invoice|order)\/([^/]+)\/undo$/, (state, { match, body }) => {
    const { reason, note } = body as { reason: UndoReason; note?: string };
    return undo(state, findReceipt(state, match), reason, note);
  });
}

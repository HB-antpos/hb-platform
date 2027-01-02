// 审核模式里「订货推荐」的演示数据。和库存管理一样，只有 Demo Brisbane 启用了库存。
// 数字都是为演示各种情况编的，不对应任何真实的分店、销量和金额。建议量照后端的口径现算，
// 「为什么是 N」里的每一步才对得上；标已下单、取消、加入订货、不要会真的改这里的状态，退出审核后复原。
//
// 商品沿用库存管理演示里的那几个，库存数和来源和那边一致：
// - Demo Local Supplier：蜡烛套装（该订了：有一个子项没货，已订的还不够）、贺卡（已订够了），
//   配一笔在等货的「已下单」；另有三个别店好卖、这家店没有的商品。
// - 仓库：毛巾（该订了，库存是预测的）、马克杯（可以等，购物车里已经有）、收纳盒（库存没数）。
//   审核模式的订货购物车只认马克杯和毛巾，所以仓库这边能加数量的只放这两个，也不放别店好卖。
import type { StockConfidence, StockSource } from "../store-inventory/types";
import type {
  OpportunityStatus,
  PlacedOrder,
  PlacedOrderStatus,
  ReorderItem,
  ReorderItemPage,
  ReorderOpportunity,
  ReorderOpportunityList,
  ReorderOverview,
  ReorderStatus,
  ReorderStores,
  ReorderSupplier,
} from "../store-reorder/types";
import { IOS_REVIEW_SAMPLE_BARCODE } from "./helpers";
import { IOS_REVIEW_STORES } from "./identity";
import type { ReviewTransport, ReviewTransportRequest } from "./transport";

const BASE_PATH = "/react/v1/store-inventory/reorder";
const STORE_CODE = "REV001";
const STORE_NAME = "Demo Brisbane";
const OPERATOR = "App Review Demo";
const LOCAL_SUPPLIER_CODE = "REV-SUP-001";
/** 仓库（中国货）在主档里的本地供应商编码。 */
const WAREHOUSE_SUPPLIER_CODE = "200";
const DAY_MS = 86_400_000;
/** Demo Brisbane 在昆士兰，全年 UTC+10，没有夏令时。 */
const STORE_OFFSET_MS = 10 * 3_600_000;
const SALES_WINDOW_DAYS = 28;
/** 每天早上这个时候自动算一次。 */
const DAILY_RUN_TIME = "05:00";
/** 「已下单」这么多天没到货自动失效。 */
const PLACED_ORDER_EXPIRY_DAYS = 30;
/** 点了「不要」之后这么多天不再推荐。 */
const DISMISS_DAYS = 90;
const DEFAULT_OPPORTUNITY_LIMIT = 30;
const MAX_OPPORTUNITIES = 200;
const MAX_LINE_QUANTITY = 100_000;

interface Supplier {
  supplierCode: string;
  supplierName: string;
  orderCycleDays: number;
  leadTimeDays: number;
  safetyDays: number;
  minOrderAmount?: number;
  /** 今年同比：这家店这个供应商近 28 天的销量是去年同期的几倍。一个供应商只有一个，各商品共用 */
  yearOverYearRatio: number;
  /** 上次进货是几天前：和库存管理演示里最近一张进货单、仓库订单的日期一致 */
  lastReceivedDaysAgo: number;
}

const SUPPLIERS: readonly Supplier[] = [
  {
    supplierCode: LOCAL_SUPPLIER_CODE, supplierName: "Demo Local Supplier",
    orderCycleDays: 14, leadTimeDays: 7, safetyDays: 7, minOrderAmount: 300, yearOverYearRatio: 1.2, lastReceivedDaysAgo: 0,
  },
  {
    supplierCode: WAREHOUSE_SUPPLIER_CODE, supplierName: "Demo Warehouse",
    orderCycleDays: 14, leadTimeDays: 7, safetyDays: 7, yearOverYearRatio: 1.2, lastReceivedDaysAgo: 1,
  },
];

interface Product {
  productCode: string;
  itemNumber: string;
  barcode: string;
  productName: string;
  supplierCode: string;
  minOrderQuantity: number;
  purchasePrice: number;
  retailPrice: number;
}

/** 一行推荐的底数：库存和销量。状态、目标库存、建议量都由它们现算。 */
interface Suggestion extends Product {
  /** 空 = 没有库存数据 */
  stockQuantity?: number;
  stockSource: StockSource;
  stockConfidence?: StockConfidence;
  /** 上次盘点是几天前：和库存管理演示里的盘点记录是同一天；没盘过不写 */
  lastCountedDaysAgo?: number;
  childCount: number;
  outOfStockChildCount: number;
  /** 近 28 天的销量，按订货单位：套装是各子项合计的件数 ÷ 子项个数，可以不是整数 */
  sales28Days: number;
  /** 去年同期往后 28 天的销量；没有 = 去年没卖过，只用近 28 天 */
  lastYearSales28Days?: number;
}

/** 别店好卖、这家店没有的商品。 */
interface Opportunity extends Product {
  sellingStoreCount: number;
  averageStoreSales28Days: number;
  storeScaleFactor: number;
  isNewProduct: boolean;
  lastYearForwardRatio?: number;
  status: OpportunityStatus;
  addedQuantity?: number;
}

interface PlacedLine {
  productCode: string;
  itemNumber: string;
  barcode: string;
  productName: string;
  quantity: number;
  arrivedQuantity: number;
}

interface Placed {
  placedOrderGuid: string;
  supplierCode: string;
  placedDate: string;
  expiresDate: string;
  createdAt: string;
  status: PlacedOrderStatus;
  lines: PlacedLine[];
}

type Failure = { success: false; errorCode: string; message: string };

/** 业务上的拒绝：和真的后端一样带错误码和中文说明。 */
function failure(errorCode: string, message: string): Failure {
  return { success: false, errorCode, message };
}

function sum<T>(items: readonly T[], value: (item: T) => number): number {
  return items.reduce((total, item) => total + value(item), 0);
}

function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

// ---- 口径：和后端 StoreReorderRules 一样 ----

/** 按最小订货量向上取整。 */
function roundUp(quantity: number, minOrderQuantity: number): number {
  const inner = Math.max(1, minOrderQuantity);
  return quantity <= 0 ? 0 : Math.ceil(quantity / inner) * inner;
}

/** 预计日均 = 近 28 天日均 和「去年同期往后 28 天日均 × 今年同比」各占一半；没有去年的数只用近 28 天。 */
function forecastOf(row: Suggestion, supplier: Supplier) {
  const recentDailySales = round(Math.max(0, row.sales28Days) / SALES_WINDOW_DAYS, 4);
  if (row.lastYearSales28Days === undefined) {
    return { recentDailySales, forecastDailySales: recentDailySales };
  }
  const lastYearDailySales = round(Math.max(0, row.lastYearSales28Days) / SALES_WINDOW_DAYS, 4);
  return {
    recentDailySales,
    lastYearDailySales,
    yearOverYearRatio: supplier.yearOverYearRatio,
    forecastDailySales: round((recentDailySales + lastYearDailySales * supplier.yearOverYearRatio) / 2, 4),
  };
}

/**
 * 目标库存 = 预计日均 × 覆盖天数；建议量 = 目标库存 − 当前库存 − 已订未到，按最小订货量向上取整。
 * 库存撑不到「到货 + 安全」天数的是该订了，否则可以等；光看库存是缺的、已订的把它补够了是已订够了。
 * 返回空 = 库存够卖，不用列出来。
 */
function decide(row: Suggestion, supplier: Supplier, onOrderQuantity: number) {
  const { forecastDailySales } = forecastOf(row, supplier);
  const coverDays = supplier.orderCycleDays + supplier.leadTimeDays + supplier.safetyDays;
  const targetQuantity = round(forecastDailySales * coverDays, 2);
  if (row.stockQuantity === undefined) {
    return { status: "no-stock" as ReorderStatus, targetQuantity, suggestedQuantity: 0, daysOfCover: undefined };
  }
  // 卖超了库存是负数：按 0 算，不为了补这个负数多订。
  const onHand = Math.max(0, row.stockQuantity);
  const daysOfCover = forecastDailySales > 0 ? round(onHand / forecastDailySales, 2) : undefined;
  const shortage = round(targetQuantity - onHand, 2);
  const need = round(shortage - onOrderQuantity, 2);
  if (need > 0) {
    const isDue = daysOfCover !== undefined && daysOfCover < supplier.leadTimeDays + supplier.safetyDays;
    const status: ReorderStatus = isDue ? "due" : "wait";
    return { status, targetQuantity, suggestedQuantity: roundUp(need, row.minOrderQuantity), daysOfCover };
  }
  return shortage > 0 ? { status: "ordered" as ReorderStatus, targetQuantity, suggestedQuantity: 0, daysOfCover } : null;
}

/** 首批建议量 = 在卖的店的店均日销 × 本店规模系数 × 覆盖天数，按最小订货量向上取整。 */
function firstOrderOf(opportunity: Opportunity, coverDays: number): number {
  return roundUp(
    round(opportunity.averageStoreSales28Days * opportunity.storeScaleFactor * coverDays / SALES_WINDOW_DAYS, 2),
    opportunity.minOrderQuantity,
  );
}

// ---- 演示数据 ----

function createState(now: Date) {
  const local = (daysAgo: number) => new Date(now.getTime() + STORE_OFFSET_MS - daysAgo * DAY_MS).toISOString();
  const day = (daysAgo: number) => local(daysAgo).slice(0, 10);
  const nowText = local(0).slice(0, 19);
  // 早上五点之前打开，看到的还是昨天早上算的那一版。
  const runDate = day(nowText.slice(11, 16) >= DAILY_RUN_TIME ? 0 : 1);

  const suggestions: Suggestion[] = [
    {
      productCode: "REV-PROD-003", itemNumber: "REV-CANDLE-003", barcode: "9330000000031", productName: "Demo Scented Candle Set",
      supplierCode: LOCAL_SUPPLIER_CODE, minOrderQuantity: 6, purchasePrice: 9.5, retailPrice: 24.99,
      // 20 天前盘过其中两个子项，第三个还是入库累计的：整套按最没把握的那个算。
      stockQuantity: 9, stockSource: "accumulated", lastCountedDaysAgo: 20, childCount: 3, outOfStockChildCount: 1,
      // 三个子项近 28 天一共卖了 52 件，折成套。
      sales28Days: 52 / 3, lastYearSales28Days: 48,
    },
    {
      productCode: "REV-PROD-006", itemNumber: "REV-CARD-006", barcode: "9330000000062", productName: "Demo Greeting Card",
      supplierCode: LOCAL_SUPPLIER_CODE, minOrderQuantity: 12, purchasePrice: 1.1, retailPrice: 3.99,
      // 三天前盘过。
      stockQuantity: 46, stockSource: "counted", lastCountedDaysAgo: 3, childCount: 0, outOfStockChildCount: 0,
      sales28Days: 56,
    },
    {
      productCode: "REV-PROD-002", itemNumber: "REV-TOWEL-002", barcode: "9330000000024", productName: "Demo Cotton Towel",
      supplierCode: WAREHOUSE_SUPPLIER_CODE, minOrderQuantity: 12, purchasePrice: 3.4, retailPrice: 8.5,
      stockQuantity: 16, stockSource: "predicted", stockConfidence: "credible", childCount: 0, outOfStockChildCount: 0,
      sales28Days: 18, lastYearSales28Days: 55,
    },
    {
      productCode: "REV-PROD-001", itemNumber: "REV-MUG-001", barcode: IOS_REVIEW_SAMPLE_BARCODE, productName: "Demo Ceramic Mug",
      supplierCode: WAREHOUSE_SUPPLIER_CODE, minOrderQuantity: 6, purchasePrice: 5.2, retailPrice: 12.95,
      // 三天前盘过。去年这时候往后卖得多：现在的库存还能撑一阵，但盖不住整个周期，所以是「可以等」。
      stockQuantity: 57, stockSource: "counted", lastCountedDaysAgo: 3, childCount: 0, outOfStockChildCount: 0,
      sales28Days: 28, lastYearSales28Days: 80,
    },
    {
      productCode: "REV-PROD-007", itemNumber: "REV-BOX-007", barcode: "9330000000079", productName: "Demo Storage Box",
      supplierCode: WAREHOUSE_SUPPLIER_CODE, minOrderQuantity: 6, purchasePrice: 4.8, retailPrice: 11.99,
      stockSource: "none", childCount: 0, outOfStockChildCount: 0,
      sales28Days: 7,
    },
  ];

  // 排在前面的先推荐。
  const opportunities: Opportunity[] = [
    {
      productCode: "REV-PROD-021", itemNumber: "REV-COASTER-021", barcode: "9330000000215", productName: "Demo Bamboo Coaster Set",
      supplierCode: LOCAL_SUPPLIER_CODE, minOrderQuantity: 12, purchasePrice: 2.1, retailPrice: 4.99,
      sellingStoreCount: 12, averageStoreSales28Days: 42, storeScaleFactor: 1.2, isNewProduct: false, lastYearForwardRatio: 0.86,
      status: "recommended",
    },
    {
      productCode: "REV-PROD-022", itemNumber: "REV-MAT-022", barcode: "9330000000222", productName: "Demo Picnic Mat",
      supplierCode: LOCAL_SUPPLIER_CODE, minOrderQuantity: 6, purchasePrice: 6.4, retailPrice: 14.99,
      sellingStoreCount: 9, averageStoreSales28Days: 21, storeScaleFactor: 1.2, isNewProduct: true,
      status: "recommended",
    },
    {
      productCode: "REV-PROD-023", itemNumber: "REV-LUNCH-023", barcode: "9330000000239", productName: "Demo Lunch Box",
      supplierCode: LOCAL_SUPPLIER_CODE, minOrderQuantity: 8, purchasePrice: 4.25, retailPrice: 9.99,
      sellingStoreCount: 15, averageStoreSales28Days: 30, storeScaleFactor: 1.2, isNewProduct: false, lastYearForwardRatio: 1.1,
      status: "recommended",
    },
  ];

  const lineOf = (productCode: string, quantity: number, arrivedQuantity = 0): PlacedLine => {
    const product = [...suggestions, ...opportunities].find((item) => item.productCode === productCode);
    if (!product) throw new Error(`IOS_REVIEW_PRODUCT_NOT_FOUND: ${productCode}`);
    const { itemNumber, barcode, productName } = product;
    return { productCode, itemNumber, barcode, productName, quantity, arrivedQuantity };
  };
  const placedOf = (placedOrderGuid: string, supplierCode: string, daysAgo: number, status: PlacedOrderStatus, lines: PlacedLine[]): Placed => ({
    placedOrderGuid, supplierCode, status, lines,
    placedDate: day(daysAgo),
    expiresDate: day(daysAgo - PLACED_ORDER_EXPIRY_DAYS),
    createdAt: daysAgo === 0 ? nowText : `${day(daysAgo)}T10:15:00`,
  });
  const placedOrders: Placed[] = [
    // 两天前订的，货还没到：贺卡订够了，蜡烛套装订的不够。
    placedOf("review-placed-002", LOCAL_SUPPLIER_CODE, 2, "open", [lineOf("REV-PROD-003", 12), lineOf("REV-PROD-006", 60)]),
    // 上一笔已经到货结清了：接口照样会带上，页面只列还在等货的。
    placedOf("review-placed-001", LOCAL_SUPPLIER_CODE, 26, "arrived", [lineOf("REV-PROD-003", 26, 26)]),
  ];

  return { day, nowText, runDate, suggestions, opportunities, placedOrders, placedOf, lineOf, sequence: placedOrders.length };
}

type ReviewState = ReturnType<typeof createState>;

function supplierOf(supplierCode: string): Supplier | undefined {
  return SUPPLIERS.find((supplier) => supplier.supplierCode === supplierCode);
}

function coverDaysOf(supplier: Supplier): number {
  return supplier.orderCycleDays + supplier.leadTimeDays + supplier.safetyDays;
}

/** 已订未到：还在等货的「已下单」里这个商品一共订了几个，最早那一笔是哪天。 */
function onOrderOf(state: ReviewState, productCode: string): { quantity: number; date?: string } {
  const lines = state.placedOrders
    .filter((order) => order.status === "open")
    .flatMap((order) => order.lines.filter((line) => line.productCode === productCode).map((line) => ({ ...line, date: order.placedDate })));
  return { quantity: sum(lines, (line) => line.quantity), date: lines.map((line) => line.date).sort()[0] };
}

function itemOf(state: ReviewState, row: Suggestion): ReorderItem | null {
  const supplier = supplierOf(row.supplierCode);
  if (!supplier) return null;
  const onOrder = onOrderOf(state, row.productCode);
  const decision = decide(row, supplier, onOrder.quantity);
  if (!decision) return null;
  const { productCode, itemNumber, barcode, productName, supplierCode } = row;
  return {
    productCode, itemNumber, barcode, productName, supplierCode,
    status: decision.status,
    stockQuantity: row.stockQuantity,
    stockSource: row.stockSource,
    stockConfidence: row.stockConfidence,
    // 和库存管理演示里记盘点的时间是同一个写法：那天上午 10:15。
    lastCountedAt: row.lastCountedDaysAgo === undefined ? undefined : `${state.day(row.lastCountedDaysAgo)}T10:15:00`,
    childCount: row.childCount,
    outOfStockChildCount: row.outOfStockChildCount,
    sales28Days: round(row.sales28Days, 2),
    lastYearSales28Days: row.lastYearSales28Days === undefined ? undefined : round(row.lastYearSales28Days, 2),
    ...forecastOf(row, supplier),
    coverDays: coverDaysOf(supplier),
    daysOfCover: decision.daysOfCover,
    onOrderQuantity: onOrder.quantity,
    onOrderDate: onOrder.quantity > 0 ? onOrder.date : undefined,
    targetQuantity: decision.targetQuantity,
    minOrderQuantity: row.minOrderQuantity,
    suggestedQuantity: decision.suggestedQuantity,
    purchasePrice: row.purchasePrice,
    suggestedAmount: round(decision.suggestedQuantity * row.purchasePrice, 2),
    retailPrice: row.retailPrice,
  };
}

const STATUS_ORDER: Record<ReorderStatus, number> = { due: 0, ordered: 1, wait: 2, "no-stock": 3 };

/** 该订了的在最前、最紧的排第一；已订够了的跟在后面，然后是可以等、库存没数。 */
function listItems(state: ReviewState, supplierCode: string | null): ReorderItem[] {
  return state.suggestions
    .filter((row) => !supplierCode || row.supplierCode === supplierCode)
    .map((row) => itemOf(state, row))
    .filter((item): item is ReorderItem => item !== null)
    .sort((a, b) =>
      STATUS_ORDER[a.status] - STATUS_ORDER[b.status]
      || (a.daysOfCover ?? Infinity) - (b.daysOfCover ?? Infinity)
      || b.forecastDailySales - a.forecastDailySales
      || a.productCode.localeCompare(b.productCode));
}

function opportunityOf(opportunity: Opportunity): ReorderOpportunity {
  const supplier = supplierOf(opportunity.supplierCode);
  const coverDays = supplier ? coverDaysOf(supplier) : SALES_WINDOW_DAYS;
  const firstOrderQuantity = firstOrderOf(opportunity, coverDays);
  const { productCode, itemNumber, barcode, productName, supplierCode, status } = opportunity;
  return {
    productCode, itemNumber, barcode, productName, supplierCode, status,
    sellingStoreCount: opportunity.sellingStoreCount,
    averageStoreSales28Days: opportunity.averageStoreSales28Days,
    averageStoreDailySales: round(opportunity.averageStoreSales28Days / SALES_WINDOW_DAYS, 4),
    storeScaleFactor: opportunity.storeScaleFactor,
    coverDays,
    minOrderQuantity: opportunity.minOrderQuantity,
    firstOrderQuantity,
    addedQuantity: opportunity.addedQuantity,
    isNewProduct: opportunity.isNewProduct,
    lastYearForwardRatio: opportunity.lastYearForwardRatio,
    purchasePrice: opportunity.purchasePrice,
    firstOrderAmount: round(firstOrderQuantity * opportunity.purchasePrice, 2),
    retailPrice: opportunity.retailPrice,
  };
}

function placedOrderOf(order: Placed): PlacedOrder {
  const { placedOrderGuid, supplierCode, placedDate, expiresDate, status, createdAt } = order;
  return {
    placedOrderGuid, supplierCode, placedDate, expiresDate, status, createdAt,
    supplierName: supplierOf(supplierCode)?.supplierName,
    lineCount: order.lines.length,
    totalQuantity: sum(order.lines, (line) => line.quantity),
    createdByName: OPERATOR,
    lines: [...order.lines]
      .sort((a, b) => a.productCode.localeCompare(b.productCode))
      .map((line) => ({ ...line, isOpen: status === "open" })),
  };
}

function supplierSummaryOf(state: ReviewState, supplier: Supplier): ReorderSupplier | null {
  const { supplierCode } = supplier;
  const items = listItems(state, supplierCode);
  const opportunityCount = state.opportunities.filter((item) => item.supplierCode === supplierCode).length;
  const waiting = state.placedOrders.filter((order) => order.supplierCode === supplierCode && order.status === "open");
  // 推荐行、别店好卖、在等货的已下单都没有的供应商不出现。
  if (items.length + opportunityCount + waiting.length === 0) return null;
  const due = items.filter((item) => item.status === "due");
  const orderable = items.filter((item) => item.status === "due" || item.status === "wait");
  const covers = orderable.map((item) => item.daysOfCover).filter((days): days is number => days !== undefined);
  return {
    supplierCode,
    supplierName: supplier.supplierName,
    isWarehouse: supplierCode === WAREHOUSE_SUPPLIER_CODE,
    dueCount: due.length,
    canWaitCount: orderable.length - due.length,
    orderedCount: items.filter((item) => item.status === "ordered").length,
    noStockDataCount: items.filter((item) => item.status === "no-stock").length,
    opportunityCount,
    dueQuantity: sum(due, (item) => item.suggestedQuantity),
    dueAmount: round(sum(due, (item) => item.suggestedAmount ?? 0), 2),
    suggestedQuantity: sum(orderable, (item) => item.suggestedQuantity),
    suggestedAmount: round(sum(orderable, (item) => item.suggestedAmount ?? 0), 2),
    minDaysOfCover: covers.length > 0 ? Math.min(...covers) : undefined,
    lastReceivedDate: state.day(supplier.lastReceivedDaysAgo),
    openPlacedOrderCount: waiting.length,
    openPlacedOrderDate: waiting.map((order) => order.placedDate).sort().pop(),
    orderCycleDays: supplier.orderCycleDays,
    leadTimeDays: supplier.leadTimeDays,
    safetyDays: supplier.safetyDays,
    coverDays: coverDaysOf(supplier),
    minOrderAmount: supplier.minOrderAmount,
    hasStoreOverride: false,
  };
}

function overviewOf(state: ReviewState): ReorderOverview {
  const suppliers = SUPPLIERS
    .map((supplier) => supplierSummaryOf(state, supplier))
    .filter((supplier): supplier is ReorderSupplier => supplier !== null)
    // 有「该订了」的在前，其中最紧的在最前。
    .sort((a, b) =>
      Number(b.dueCount > 0) - Number(a.dueCount > 0)
      || (a.minDaysOfCover ?? Infinity) - (b.minDaysOfCover ?? Infinity)
      || (a.supplierName ?? a.supplierCode).localeCompare(b.supplierName ?? b.supplierCode));
  return {
    storeCode: STORE_CODE,
    storeName: STORE_NAME,
    runDate: state.runDate,
    calculatedAt: `${state.runDate}T${DAILY_RUN_TIME}:00`,
    today: state.day(0),
    canSeeCost: true,
    canManage: true,
    dueCount: sum(suppliers, (supplier) => supplier.dueCount),
    canWaitCount: sum(suppliers, (supplier) => supplier.canWaitCount),
    orderedCount: sum(suppliers, (supplier) => supplier.orderedCount),
    noStockDataCount: sum(suppliers, (supplier) => supplier.noStockDataCount),
    opportunityCount: sum(suppliers, (supplier) => supplier.opportunityCount),
    suppliers,
  };
}

// ---- 标已下单、取消 ----

function placeOrder(state: ReviewState, supplierCode: string, lines: readonly { productCode?: string; quantity?: number }[]): PlacedOrder | Failure {
  if (supplierCode === WAREHOUSE_SUPPLIER_CODE) {
    return failure("REORDER_WAREHOUSE_SUPPLIER", "仓库商品请加进订货购物车：提交的订单会自动算进已订未到");
  }
  if (!supplierOf(supplierCode)) return failure("INVALID_REQUEST", "没有找到这个供应商");
  if (lines.length === 0) return failure("INVALID_REQUEST", "请至少选一个商品");
  // 同一个商品填了两行的合成一行。
  const quantities = new Map<string, number>();
  for (const line of lines) {
    const productCode = String(line.productCode ?? "").trim();
    const quantity = Number(line.quantity);
    const total = (quantities.get(productCode) ?? 0) + quantity;
    if (!productCode || !(quantity > 0) || round(quantity, 2) !== quantity || total > MAX_LINE_QUANTITY) {
      return failure("INVALID_REQUEST", "订货数量要大于 0，最多两位小数");
    }
    quantities.set(productCode, total);
  }
  const known = new Set([...state.suggestions, ...state.opportunities].map((item) => item.productCode));
  const missing = [...quantities.keys()].find((productCode) => !known.has(productCode));
  if (missing) return failure("PRODUCT_NOT_FOUND", `没有找到商品 ${missing}`);

  state.sequence += 1;
  const order = state.placedOf(
    `review-placed-${String(state.sequence).padStart(3, "0")}`, supplierCode, 0, "open",
    [...quantities].map(([productCode, quantity]) => state.lineOf(productCode, quantity)),
  );
  state.placedOrders.unshift(order);
  // 在等货的商品已经算「本店有」，别店好卖里不再列。
  state.opportunities = state.opportunities.filter((item) => !quantities.has(item.productCode));
  return placedOrderOf(order);
}

function cancelOrder(state: ReviewState, placedOrderGuid: string): PlacedOrder | Failure {
  const order = state.placedOrders.find((item) => item.placedOrderGuid === placedOrderGuid);
  if (!order) return failure("REORDER_ORDER_NOT_FOUND", "没有找到这笔订货记录");
  if (order.status !== "open") return failure("REORDER_ORDER_CLOSED", "这笔订货已经到货、失效或取消了");
  order.status = "cancelled";
  return placedOrderOf(order);
}

// ---- 登记 ----

/** owner 是审核模式当前那份状态：退出、重新登录会换一份，这里的演示数据跟着重来。 */
export function registerStoreReorderRoutes(transport: ReviewTransport, owner: () => object, getNow: () => Date) {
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
  /** 只有 Demo Brisbane 启用了库存；别的店和真的后端一样，说还没有启用。 */
  const forStore = <T>(storeCode: unknown, build: () => T): T | Failure =>
    (storeCode === STORE_CODE ? build() : failure("INVENTORY_NOT_ENABLED", "这家店还没有启用库存"));
  type OpportunityBody = { storeCode?: string; productCode?: string; quantity?: number; reason?: string };
  /** 加入订货、撤回：找到这个商品再改；已经不在推荐里的（点过「不要」、标过已下单）说清楚。 */
  const changeOpportunity = (state: ReviewState, body: unknown, change: (opportunity: Opportunity, request: OpportunityBody) => Failure | null) => {
    const request = (body ?? {}) as OpportunityBody;
    return forStore(request.storeCode, () => {
      const opportunity = state.opportunities.find((item) => item.productCode === request.productCode);
      if (!opportunity) return failure("REORDER_OPPORTUNITY_NOT_FOUND", "这个商品已经不在推荐里了，刷新后再看");
      return change(opportunity, request) ?? opportunityOf(opportunity);
    });
  };

  route("GET", "stores", (): ReorderStores => ({
    canManage: true,
    canSeeCost: true,
    stores: IOS_REVIEW_STORES.map(({ storeCode, storeName }) => ({
      storeCode: storeCode ?? "", storeName: storeName ?? "", isEnabled: storeCode === STORE_CODE,
    })),
  }));

  route("GET", "overview", (state, { query }) => forStore(query.get("storeCode"), () => overviewOf(state)));

  route("GET", "items", (state, { query }) => forStore(query.get("storeCode"), (): ReorderItemPage => {
    const supplierCode = query.get("supplierCode");
    const status = query.get("status");
    const items = listItems(state, supplierCode)
      .filter((item) => !status || item.status === status)
      .filter((item) => query.get("orderableOnly") !== "true" || item.suggestedQuantity > 0);
    // all=true：不分页，整张表一次给。
    const isAll = query.get("all") === "true";
    const page = isAll ? 1 : Math.max(1, Number(query.get("page")) || 1);
    const pageSize = isAll ? Math.max(1, items.length) : Math.max(1, Number(query.get("pageSize")) || 50);
    return {
      storeCode: STORE_CODE,
      supplierCode: supplierCode ?? undefined,
      supplierName: supplierCode ? supplierOf(supplierCode)?.supplierName : undefined,
      items: items.slice((page - 1) * pageSize, page * pageSize),
      total: items.length,
      page,
      pageSize,
    };
  }));

  route("GET", "opportunities", (state, { query }) => forStore(query.get("storeCode"), (): ReorderOpportunityList | Failure => {
    const supplierCode = query.get("supplierCode");
    if (!supplierCode) return failure("INVALID_REQUEST", "请选择供应商");
    const rows = state.opportunities.filter((item) => item.supplierCode === supplierCode);
    const take = Math.min(MAX_OPPORTUNITIES, Math.max(1, Number(query.get("limit")) || DEFAULT_OPPORTUNITY_LIMIT));
    return {
      storeCode: STORE_CODE,
      supplierCode,
      // 已加入订货的一定带上：不然排在后面的看不到、也撤不回来。
      items: rows.filter((item, index) => index < take || item.status === "added").map(opportunityOf),
      total: rows.length,
    };
  }));

  route("POST", "opportunities/add", (state, { body }) => changeOpportunity(state, body, (opportunity, request) => {
    const quantity = request.quantity ?? opportunityOf(opportunity).firstOrderQuantity;
    if (!(quantity >= 1) || quantity > MAX_LINE_QUANTITY) return failure("INVALID_REQUEST", "订货数量要大于 0");
    opportunity.status = "added";
    opportunity.addedQuantity = quantity;
    return null;
  }));

  route("POST", "opportunities/remove", (state, { body }) => changeOpportunity(state, body, (opportunity) => {
    opportunity.status = "recommended";
    opportunity.addedQuantity = undefined;
    return null;
  }));

  route("POST", "opportunities/dismiss", (state, { body }) => {
    const { storeCode, productCode, reason } = (body ?? {}) as OpportunityBody;
    return forStore(storeCode, () => {
      const product = [...state.opportunities, ...state.suggestions].find((item) => item.productCode === productCode);
      if (!product) return failure("PRODUCT_NOT_FOUND", "没有找到这个商品");
      state.opportunities = state.opportunities.filter((item) => item.productCode !== productCode);
      return {
        exclusionGuid: `review-dismissal-${product.productCode}`,
        storeCode: STORE_CODE,
        productCode: product.productCode,
        itemNumber: product.itemNumber,
        barcode: product.barcode,
        productName: product.productName,
        reason: reason?.trim() || undefined,
        expiresDate: state.day(-DISMISS_DAYS),
        createdByName: OPERATOR,
        createdAt: state.nowText,
      };
    });
  });

  route("GET", "placed-orders", (state, { query }) => forStore(query.get("storeCode"), (): PlacedOrder[] => {
    const supplierCode = query.get("supplierCode");
    return state.placedOrders
      .filter((order) => !supplierCode || order.supplierCode === supplierCode)
      .sort((a, b) => b.placedDate.localeCompare(a.placedDate) || b.createdAt.localeCompare(a.createdAt))
      .map(placedOrderOf);
  }));

  route("POST", "placed-orders", (state, { body }) => {
    const { storeCode, supplierCode, lines } = (body ?? {}) as {
      storeCode?: string;
      supplierCode?: string;
      lines?: { productCode?: string; quantity?: number }[];
    };
    return forStore(storeCode, () => placeOrder(state, String(supplierCode ?? "").trim(), Array.isArray(lines) ? lines : []));
  });

  route("POST", /^\/react\/v1\/store-inventory\/reorder\/placed-orders\/([^/]+)\/cancel$/, (state, { match }) =>
    cancelOrder(state, decodeURIComponent(match?.[1] ?? "")));
}

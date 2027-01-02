import { round2 } from "@/modules/store-inventory/logic";
import type { OrderLineInput, ReorderItem, ReorderOpportunity, ReorderStatus, ReorderStore, ReorderSupplier } from "./types";

/**
 * 订货推荐各页的纯逻辑：供应商怎么筛、明细怎么分页签、数量怎么加减、订货清单怎么拼。
 * 不依赖 React Native 和 i18n，方便单测。预计日均、目标库存、建议量这些数字都用接口给的，这里不重算；
 * 这里只算「改过的数量 × 进货价」的合计。
 */

// ---- 分店 ----

/** 首页打开哪家店：在这页切换过的 → App 当前选的分店 → 第一家。只在已启用库存的店里挑。 */
export function pickReorderStore(
  stores: readonly ReorderStore[],
  requested: string | null,
  selected: string | undefined,
): ReorderStore | null {
  const find = (storeCode: string | null | undefined) => stores.find((store) => store.storeCode === storeCode);
  return find(requested) ?? find(selected) ?? stores[0] ?? null;
}

// ---- 首页：按供应商筛 ----

export const SUPPLIER_FILTERS = ["due", "wait", "all"] as const;
/** due 该订了 / wait 可以等 / all 全部 */
export type SupplierFilter = (typeof SUPPLIER_FILTERS)[number];

/**
 * 一家供应商算哪一类：有「该订了」的商品就是该订了；没有、但还有别的推荐行的算可以等。
 * 只有「别店好卖」或只有在等货的「已下单」的供应商两类都不算，只在「全部」里。
 */
export function supplierGroup(supplier: ReorderSupplier): "due" | "wait" | null {
  if (supplier.dueCount > 0) return "due";
  return supplier.canWaitCount + supplier.orderedCount + supplier.noStockDataCount > 0 ? "wait" : null;
}

export function filterSuppliers(suppliers: readonly ReorderSupplier[], filter: SupplierFilter): ReorderSupplier[] {
  return suppliers.filter((supplier) => filter === "all" || supplierGroup(supplier) === filter);
}

export function countSuppliers(suppliers: readonly ReorderSupplier[]): Record<SupplierFilter, number> {
  return {
    due: filterSuppliers(suppliers, "due").length,
    wait: filterSuppliers(suppliers, "wait").length,
    all: suppliers.length,
  };
}

/** 一打开先看该订了的；今天没有该订的就直接列全部，不让人对着一个空页。 */
export function defaultSupplierFilter(suppliers: readonly ReorderSupplier[]): SupplierFilter {
  return suppliers.some((supplier) => supplier.dueCount > 0) ? "due" : "all";
}

// ---- 明细：四个页签 ----

export const REORDER_TABS = ["order", "no-stock", "wait", "opportunity"] as const;
/** order 建议订 / no-stock 库存没数 / wait 可以等 / opportunity 别店好卖 */
export type ReorderTab = (typeof REORDER_TABS)[number];
export type ItemTab = Exclude<ReorderTab, "opportunity">;

/** 「已订够了」也是缺货、只是货在路上，和「该订了」放在一起看。认不出的状态当可以等：不替人默认订。 */
export function tabOf(status: ReorderStatus): ItemTab {
  if (status === "due" || status === "ordered") return "order";
  return status === "no-stock" ? "no-stock" : "wait";
}

/** 接口一次给全部行，本机按状态分到三个页签；行的先后照接口给的（最紧的在前）。 */
export function splitItems(items: readonly ReorderItem[]): Record<ItemTab, ReorderItem[]> {
  const tabs: Record<ItemTab, ReorderItem[]> = { order: [], "no-stock": [], wait: [] };
  for (const item of items) tabs[tabOf(item.status)].push(item);
  return tabs;
}

/** 一进来停在哪个页签：第一个有东西的；都没有就是「建议订」。 */
export function firstTab(counts: Record<ReorderTab, number>): ReorderTab {
  return REORDER_TABS.find((tab) => counts[tab] > 0) ?? "order";
}

// ---- 怎么订 ----

/**
 * 这家供应商的货怎么订：
 * local 澳洲供应商，自己向供应商下单，订完在这里标「已下单」；
 * warehouse-cart 仓库的货，加进订货购物车（提交订单后后端自动算进已订未到，所以没有「已下单」）；
 * warehouse-copy 仓库的货，但这个账号用不了购物车，只能把清单复制给负责订货的同事。
 */
export type OrderMode = "local" | "warehouse-cart" | "warehouse-copy";

export function orderModeOf(isWarehouse: boolean, canUseCart: boolean): OrderMode {
  if (!isWarehouse) return "local";
  return canUseCart ? "warehouse-cart" : "warehouse-copy";
}

// ---- 数量 ----

/** 后端一行最多这么多。 */
export const MAX_ORDER_QUANTITY = 100_000;
/** 「别店好卖」先列几个，和后端的默认一样；点「还有 N 个」再按总数取全。 */
export const OPPORTUNITY_PAGE_SIZE = 30;
export const MAX_DISMISS_REASON_LENGTH = 200;

/** 「别店好卖」还有几个没列出来。已加入订货的不受「先列几个」限制，所以用总数减去已经拿到的。 */
export function hiddenOpportunityCount(list: { items: readonly unknown[]; total: number }): number {
  return Math.max(0, list.total - list.items.length);
}

/**
 * 点「还有 N 个」下一次要几个：按总数要（接口只有「先列几个」，没有翻页）。没有更多了就不再要。
 * limit 是这一份当时要的个数：已经按总数要过的不再给「还有 N 个」，后端每个供应商留的个数有上限，再要也是那么多，点了没反应。
 */
export function nextOpportunityLimit(list: { items: readonly unknown[]; total: number }, limit: number): number | undefined {
  return limit < list.total && hiddenOpportunityCount(list) > 0 ? list.total : undefined;
}

/** 加减一次走多少：最小订货量；没有的按 1。 */
export function stepOf(minOrderQuantity: number): number {
  return Number.isFinite(minOrderQuantity) && minOrderQuantity >= 1 ? Math.floor(minOrderQuantity) : 1;
}

/**
 * 加减器。总是落在最小订货量的整倍数上：正好是整倍数时加减一个最小订货量，不是的先靠到最近的整倍数。
 * minimum：建议行可以减到 0（这个不订），「别店好卖」最少一个最小订货量。
 */
export function stepQuantity(quantity: number, minOrderQuantity: number, direction: 1 | -1, minimum = 0): number {
  const step = stepOf(minOrderQuantity);
  const next = direction > 0 ? (Math.floor(quantity / step) + 1) * step : (Math.ceil(quantity / step) - 1) * step;
  return Math.min(MAX_ORDER_QUANTITY, Math.max(minimum, next));
}

/** 商品编码 → 订货购物车里现在有几个；编码统一成大写，和后端一样不分大小写。 */
export type CartQuantities = Readonly<Record<string, number>>;

export const EMPTY_CART: CartQuantities = {};

function cartKey(productCode: string): string {
  return productCode.trim().toUpperCase();
}

function numberOf(value: unknown): number {
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(parsed) ? parsed : 0;
}

/** 从购物车接口的返回里只取「哪个商品几个」。字段大小写两种都有，照现有购物车页的读法。 */
export function cartQuantitiesOf(cart: unknown): CartQuantities {
  const record = (typeof cart === "object" && cart !== null ? cart : {}) as Record<string, unknown>;
  const items = record.items ?? record.Items;
  const quantities: Record<string, number> = {};
  for (const raw of Array.isArray(items) ? items : []) {
    const item = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
    const productCode = item.productCode ?? item.ProductCode;
    const quantity = numberOf(item.quantity ?? item.Quantity);
    if (typeof productCode !== "string" || !productCode.trim() || quantity <= 0) continue;
    quantities[cartKey(productCode)] = (quantities[cartKey(productCode)] ?? 0) + quantity;
  }
  return quantities;
}

export function cartQuantityOf(cart: CartQuantities, productCode: string): number {
  return cart[cartKey(productCode)] ?? 0;
}

/**
 * 一行默认订多少：该订了的是建议量，其余是 0（已订够了、可以等的想订自己加）。
 * 已经在购物车里的一律从 0 开始：购物车接口是累加的，建议量在订单提交之前又不会变，
 * 照建议量再加一遍就订了两份。
 */
export function defaultQuantity(item: ReorderItem, inCart = 0): number {
  if (inCart > 0) return 0;
  return item.status === "due" ? Math.max(0, item.suggestedQuantity) : 0;
}

/** 商品编码 → 在这页改过的数量。只留在本机，离开页面就丢。 */
export type QuantityEdits = Readonly<Record<string, number>>;

export function quantityOf(item: ReorderItem, edits: QuantityEdits, inCart = 0): number {
  return edits[item.productCode] ?? defaultQuantity(item, inCart);
}

/** 「别店好卖」的首批数量：改过的 → 首批建议量，最少一个最小订货量。 */
export function opportunityQuantityOf(opportunity: ReorderOpportunity, edits: QuantityEdits): number {
  return edits[opportunity.productCode] ?? Math.max(stepOf(opportunity.minOrderQuantity), opportunity.firstOrderQuantity);
}

// ---- 订货清单 ----

export interface OrderLine {
  productCode: string;
  itemNumber?: string;
  barcode?: string;
  productName?: string;
  quantity: number;
  /** 看不到进货价的账号没有 */
  purchasePrice?: number;
}

/**
 * 订货清单 = 数量大于 0 的推荐行 + 「别店好卖」里已加入订货的（用加入时定的数量）。
 * 库存没数的行不给数量，不进清单。仓库供应商不传 opportunities：那边是加一个进一个购物车，不等这里一起提交。
 */
export function buildOrderLines(
  items: readonly ReorderItem[],
  edits: QuantityEdits,
  cart: CartQuantities,
  opportunities: readonly ReorderOpportunity[] = [],
): OrderLine[] {
  const lineOf = (source: ReorderItem | ReorderOpportunity, quantity: number): OrderLine => ({
    productCode: source.productCode,
    itemNumber: source.itemNumber,
    barcode: source.barcode,
    productName: source.productName,
    quantity,
    purchasePrice: source.purchasePrice,
  });
  const itemLines = items
    .filter((item) => item.status !== "no-stock")
    .map((item) => lineOf(item, quantityOf(item, edits, cartQuantityOf(cart, item.productCode))))
    .filter((line) => line.quantity > 0);
  // 「别店好卖」本来是这家店没有的商品；万一同一个商品两边都有，以推荐行上定的数量为准，一个商品只出一行。
  const listed = new Set(itemLines.map((line) => line.productCode));
  const addedLines = opportunities
    .filter((opportunity) => opportunity.status === "added" && !listed.has(opportunity.productCode))
    .map((opportunity) => lineOf(opportunity, opportunity.addedQuantity ?? 0))
    .filter((line) => line.quantity > 0);
  return [...itemLines, ...addedLines];
}

// ---- 加进购物车 ----

/** 定数量的那一刻，页面上看到购物车里有几个。商品编码 → 数量；没改过数量的行不在里面，当 0。 */
export type CartBases = Readonly<Record<string, number>>;

export interface CartAdd {
  line: OrderLine;
  /** 这次实际往购物车里补几个 */
  quantity: number;
  /** 补进去以后购物车里该有几个：没收到回应时拿它对一下购物车，就知道其实加进去了没有 */
  cartAfter: number;
}

export interface CartPlan {
  /** 要补的，顺序同清单 */
  adds: CartAdd[];
  /** 购物车里已经有这么多了、不用再加的 */
  enough: OrderLine[];
}

/**
 * 加购物车之前先读一次购物车，只补差额。购物车接口是累加的、整家店共用：
 * 上一次其实加进去了只是没收到回应，或者同事刚加过同一个商品，照原数再加一遍就订了两份。
 * 每一行要补到的数 = 定这个数量时页面上看到购物车里有的（bases）+ 这次要加的；
 * 基准是定数量那一刻的，之后购物车怎么刷新都不变，所以同一行再点多少次都补到同一个数。
 * 购物车里比那时还少（同事删过）也最多加这次要加的数量，不替别人补回去。
 */
export function planCartAdds(lines: readonly OrderLine[], bases: CartBases, cartNow: CartQuantities): CartPlan {
  const adds: CartAdd[] = [];
  const enough: OrderLine[] = [];
  for (const line of lines) {
    const target = (bases[line.productCode] ?? 0) + line.quantity;
    const inCart = cartQuantityOf(cartNow, line.productCode);
    const quantity = Math.min(line.quantity, target - inCart);
    if (quantity > 0) adds.push({ line, quantity, cartAfter: inCart + quantity });
    else enough.push(line);
  }
  return { adds, enough };
}

export interface OrderTotals {
  lineCount: number;
  quantity: number;
  /** 按进货价算的金额；没有进货价的行不算。看不到进货价的账号一定是 0 */
  amount: number;
}

export function orderTotals(lines: readonly OrderLine[]): OrderTotals {
  return {
    lineCount: lines.length,
    quantity: lines.reduce((sum, line) => sum + line.quantity, 0),
    amount: round2(lines.reduce((sum, line) => sum + line.quantity * (line.purchasePrice ?? 0), 0)),
  };
}

/** 整单起订金额够了没有。没设起订金额（或看不到进货价）的返回 null，页面上不写这一句。 */
export function minOrderGap(amount: number, minOrderAmount: number | null | undefined): { isMet: boolean; gap: number } | null {
  if (typeof minOrderAmount !== "number" || !(minOrderAmount > 0)) return null;
  const gap = round2(minOrderAmount - amount);
  return { isMet: gap <= 0, gap: Math.max(0, gap) };
}

export function toOrderLineInputs(lines: readonly OrderLine[]): OrderLineInput[] {
  return lines.map(({ productCode, quantity }) => ({ productCode, quantity }));
}

/** 清单上怎么叫这个商品：货号（没有就条码、编码）加名称。 */
export function orderLineName(line: Pick<OrderLine, "productCode" | "itemNumber" | "barcode" | "productName">): string {
  return [line.itemNumber || line.barcode || line.productCode, line.productName].filter(Boolean).join(" ");
}

/**
 * 复制出去的订货清单：供应商、分店和日期，下面每行「货号 名称 × 数量」。
 * 是发给供应商或订货同事看的，永远不带进货价；日期用 yyyy-MM-dd，中英文都不会看错。
 */
export function buildOrderListText(input: {
  supplierName: string;
  storeName: string;
  date: string;
  lines: readonly OrderLine[];
}): string {
  return [
    input.supplierName,
    `${input.storeName} · ${input.date}`,
    ...input.lines.map((line) => `${orderLineName(line)} × ${line.quantity}`),
  ].join("\n");
}

// ---- 显示 ----

/** $1,234.50 */
export function formatMoney(value: number): string {
  return `$${value.toLocaleString("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** 金额有值、而且大于 0 才显示：看不到进货价的账号拿到的是空，不能显示成 $0。 */
export function hasAmount(value: number | null | undefined): value is number {
  return typeof value === "number" && value > 0;
}

/** 0.86 → 86（%）。 */
export function percentOf(ratio: number): number {
  return Math.round(ratio * 100);
}

/** 同比这类倍数：最多两位小数，去掉末尾的 0。 */
export function formatRatio(value: number): string {
  return String(Number(value.toFixed(2)));
}

import { coverLabel, dateLabel, joinParts, sourceLabel, supplierLabel, type Tr } from "@/modules/store-inventory/labels";
import {
  coverOf,
  formatAverage,
  formatQuantity,
  formatStock,
  isSameDay,
  LOW_COVER_DAYS,
  timeOf,
} from "@/modules/store-inventory/logic";
import {
  formatMoney,
  formatRatio,
  hasAmount,
  minOrderGap,
  percentOf,
  stepOf,
  type OrderTotals,
  type ReorderTab,
  type SupplierFilter,
} from "./logic";
import type { PlacedOrder, ReorderItem, ReorderOpportunity, ReorderOverview, ReorderSupplier } from "./types";

/**
 * 代码 → 界面文字。文案键都写成字面量，文案核对（source-contract.test.ts）才扫得到；所以按代码分支的地方用 switch，不拼键名。
 * tr 不带前缀的键在 storeReorder 里找（见 ui.tsx 的 useReorderText）。
 */

/**
 * 日期、「仓库」、库存来源、还能卖几天直接用库存页的说法（库存的 dateLabel、supplierLabel、sourceLabel、coverLabel），
 * 两边叫法一致。那几个函数里的文案键不带命名空间、是库存自己的，所以替它们补上 storeInventory 前缀。
 */
function inventoryTr(tr: Tr): Tr {
  return (key, options) => tr(key.includes(":") ? key : `storeInventory:${key}`, options);
}

/** 12-28；英文写 28 Dec。离今天快一年的才带年份。 */
export function dateText(value: string | undefined, today: string, tr: Tr): string {
  return dateLabel(value, today, inventoryTr(tr));
}

export type DismissReason = "noSpace" | "notOurRange" | "similar" | "soldBadly" | "other";
export const DISMISS_REASONS: readonly DismissReason[] = ["noSpace", "notOurRange", "similar", "soldBadly", "other"];

/** 供应商只写名称；编码 200 是自家仓库。名称没录的才退回编码，不留空。 */
export function supplierTitle(supplier: Pick<ReorderSupplier, "supplierCode" | "supplierName">, tr: Tr): string {
  return supplierLabel(supplier.supplierCode, supplier.supplierName, inventoryTr(tr)) ?? supplier.supplierCode;
}

// ---- 首页 ----

/** 今天 05:00 更新 / 12-30 05:00 更新；还没算过的说什么时候会算。 */
export function updatedLabel(overview: Pick<ReorderOverview, "runDate" | "calculatedAt" | "today">, tr: Tr): string {
  const { runDate, calculatedAt, today } = overview;
  if (!runDate) return tr("home.notCalculated");
  if (!calculatedAt) return tr("home.updatedDate", { date: dateText(runDate, today, tr) });
  return isSameDay(calculatedAt, today)
    ? tr("home.updatedToday", { time: timeOf(calculatedAt) })
    : tr("home.updatedOn", { date: dateText(calculatedAt, today, tr), time: timeOf(calculatedAt) });
}

export function supplierFilterLabel(filter: SupplierFilter, total: number, tr: Tr): string {
  switch (filter) {
    case "due":
      return tr("filter.due", { total });
    case "wait":
      return tr("filter.wait", { total });
    case "all":
      return tr("filter.all", { total });
  }
}

/** 这个筛选下一家都没有时说什么。 */
export function emptyFilterLabel(filter: SupplierFilter, tr: Tr): string {
  switch (filter) {
    case "due":
      return tr("home.noneDue");
    case "wait":
      return tr("home.noneWait");
    case "all":
      return tr("home.empty");
  }
}

/** 建议订 3 个商品 · 约 $412.80。金额只在看得到进货价时有；没有该订的写「暂时不用订」。 */
export function dueLine(supplier: Pick<ReorderSupplier, "dueCount" | "dueAmount">, tr: Tr): string {
  if (supplier.dueCount <= 0) return tr("card.nothingDue");
  return joinParts(
    tr("card.due", { count: supplier.dueCount }),
    hasAmount(supplier.dueAmount) && tr("approx", { amount: formatMoney(supplier.dueAmount) }),
  );
}

export interface ToneText {
  text: string;
  /** 紧了：页面上标红 */
  isLow: boolean;
}

/**
 * 最紧的还能卖 5 天；一点库存都没有了才说没货。和库存页一样，不到 7 天算紧。
 * 不到一天的写「还能卖 0 天」，和点进去那一行（库存页的算法）说法一样：还有货的不说成没货。
 */
export function tightestLabel(supplier: Pick<ReorderSupplier, "minDaysOfCover">, tr: Tr): ToneText | null {
  const days = supplier.minDaysOfCover;
  if (typeof days !== "number") return null;
  return days <= 0
    ? { text: tr("card.tightestOut"), isLow: true }
    : { text: tr("card.tightest", { count: Math.floor(days) }), isLow: days < LOW_COVER_DAYS };
}

export function noStockLabel(supplier: Pick<ReorderSupplier, "noStockDataCount">, tr: Tr): string | null {
  return supplier.noStockDataCount > 0 ? tr("card.noStock", { count: supplier.noStockDataCount }) : null;
}

export function lastReceivedLabel(supplier: Pick<ReorderSupplier, "lastReceivedDate">, today: string, tr: Tr): string | null {
  return supplier.lastReceivedDate
    ? tr("card.lastReceived", { date: dateText(supplier.lastReceivedDate, today, tr) })
    : null;
}

/** 已下单 1 笔，在等货 · 最近 12-31。 */
export function openPlacedLabel(
  supplier: Pick<ReorderSupplier, "openPlacedOrderCount" | "openPlacedOrderDate">,
  today: string,
  tr: Tr,
): string | null {
  if (supplier.openPlacedOrderCount <= 0) return null;
  return joinParts(
    tr("card.placed", { count: supplier.openPlacedOrderCount }),
    supplier.openPlacedOrderDate && tr("card.placedLatest", { date: dateText(supplier.openPlacedOrderDate, today, tr) }),
  );
}

// ---- 供应商明细 ----

/** 订货周期 14 天 · 到货 7 天 · 安全 7 天。 */
export function parametersLabel(
  supplier: Pick<ReorderSupplier, "orderCycleDays" | "leadTimeDays" | "safetyDays">,
  tr: Tr,
): string {
  return joinParts(
    tr("detail.cycle", { count: supplier.orderCycleDays }),
    tr("detail.lead", { count: supplier.leadTimeDays }),
    tr("detail.safety", { count: supplier.safetyDays }),
  );
}

export function tabLabel(tab: ReorderTab, total: number, tr: Tr): string {
  switch (tab) {
    case "order":
      return tr("tab.order", { total });
    case "no-stock":
      return tr("tab.noStock", { total });
    case "wait":
      return tr("tab.wait", { total });
    case "opportunity":
      return tr("tab.opportunity", { total });
  }
}

/** 这个页签里一行都没有时说什么。 */
export function emptyTabLabel(tab: ReorderTab, tr: Tr): string {
  switch (tab) {
    case "order":
      return tr("detail.noneOrder");
    case "no-stock":
      return tr("detail.noneNoStock");
    case "wait":
      return tr("detail.noneWait");
    case "opportunity":
      return tr("detail.noneOpportunity");
  }
}

/** 卡片标题：商品名称；没录名称的退回货号、条码，最后是编码。 */
export function productTitle(product: { productName?: string; itemNumber?: string; barcode?: string; productCode: string }): string {
  return product.productName || product.itemNumber || product.barcode || product.productCode;
}

export function minOrderLabel(minOrderQuantity: number, tr: Tr): string {
  return tr("item.minOrder", { quantity: formatQuantity(stepOf(minOrderQuantity)) });
}

/** 商品卡第二行：货号 · 最小订货量 12 · 3 个子项。 */
export function itemLine(item: Pick<ReorderItem, "itemNumber" | "barcode" | "minOrderQuantity" | "childCount">, tr: Tr): string {
  return joinParts(
    item.itemNumber || item.barcode,
    minOrderLabel(item.minOrderQuantity, tr),
    item.childCount > 0 && tr("item.children", { count: item.childCount }),
  );
}

export function outOfStockChildrenLabel(item: Pick<ReorderItem, "outOfStockChildCount">, tr: Tr): string | null {
  return item.outOfStockChildCount > 0 ? tr("item.childrenOut", { count: item.outOfStockChildCount }) : null;
}

/** 库存 ≈4 · 预计日均 1.5（预测的库存带「≈」）。库存没数的没有库存可写，写近 28 天卖了几个。 */
export function stockLine(
  item: Pick<ReorderItem, "stockQuantity" | "stockSource" | "sales28Days" | "forecastDailySales">,
  tr: Tr,
): string {
  const forecast = tr("item.forecast", { value: formatAverage(item.forecastDailySales) });
  return typeof item.stockQuantity === "number"
    ? joinParts(tr("item.stock", { quantity: formatStock(item.stockSource, item.stockQuantity) }), forecast)
    : joinParts(tr("item.sold28", { quantity: formatQuantity(item.sales28Days) }), forecast);
}

/** 还能卖 3 天 / 没货；算不出来为空。 */
export function itemCoverLabel(item: Pick<ReorderItem, "stockQuantity" | "daysOfCover">, tr: Tr): ToneText | null {
  const figures = { quantity: item.stockQuantity, daysOfCover: item.daysOfCover };
  const text = coverLabel(figures, inventoryTr(tr));
  const cover = coverOf(figures);
  return text ? { text, isLow: cover.kind === "out" || (cover.kind === "days" && cover.isLow) } : null;
}

/** 这个库存数是哪来的：实盘 12-28 / 入库累计 / 预测 · 较可信 / 预测 · 参考。库存没数的不写，页签已经说了。 */
export function stockSourceLabel(
  item: Pick<ReorderItem, "stockSource" | "stockConfidence" | "lastCountedAt">,
  today: string,
  tr: Tr,
): string | null {
  if (item.stockSource === "none") return null;
  return sourceLabel(
    { source: item.stockSource, confidence: item.stockConfidence, lastCountedAt: item.lastCountedAt },
    today,
    inventoryTr(tr),
  );
}

export function lastYearLabel(item: Pick<ReorderItem, "lastYearSales28Days">, tr: Tr): string | null {
  return typeof item.lastYearSales28Days === "number"
    ? tr("item.lastYear", { quantity: formatQuantity(item.lastYearSales28Days) })
    : null;
}

/** 已订 24 · 12-30 下单。 */
export function onOrderLabel(item: Pick<ReorderItem, "onOrderQuantity" | "onOrderDate">, today: string, tr: Tr): string | null {
  if (!(item.onOrderQuantity > 0)) return null;
  return joinParts(
    tr("item.onOrder", { quantity: formatQuantity(item.onOrderQuantity) }),
    item.onOrderDate && tr("item.orderedOn", { date: dateText(item.onOrderDate, today, tr) }),
  );
}

export function inCartLabel(inCart: number, tr: Tr): string | null {
  return inCart > 0 ? tr("item.inCart", { quantity: formatQuantity(inCart) }) : null;
}

/** 为什么是 48 ›；这次不用订的（已订够了）问的是为什么不用订。 */
export function whyLabel(item: Pick<ReorderItem, "suggestedQuantity">, tr: Tr): string {
  return item.suggestedQuantity > 0
    ? tr("item.why", { quantity: formatQuantity(item.suggestedQuantity) })
    : tr("item.whyNone");
}

// ---- 为什么建议订 N ----

export interface WhyStep {
  key: "forecast" | "cover" | "target" | "stock" | "onOrder" | "result";
  title: string;
  value: string;
  notes: string[];
}

/**
 * 建议量是怎么一步步来的。每一步的数字都是接口给的，这里只排版，不重算。
 * 覆盖天数的三段来自总览里这家供应商现在的参数；参数在上次计算之后改过、加起来对不上这一行的覆盖天数时，不写三段。
 */
export function whySteps(
  item: ReorderItem,
  supplier: Pick<ReorderSupplier, "orderCycleDays" | "leadTimeDays" | "safetyDays"> | null,
  today: string,
  tr: Tr,
): WhyStep[] {
  const recent = tr("why.recent", { quantity: formatQuantity(item.sales28Days), value: formatAverage(item.recentDailySales) });
  const usesLastYear = typeof item.lastYearDailySales === "number" && typeof item.yearOverYearRatio === "number";
  const partsMatch = supplier !== null
    && supplier.orderCycleDays + supplier.leadTimeDays + supplier.safetyDays === item.coverDays;
  return [
    {
      key: "forecast",
      title: tr("why.forecast"),
      value: formatAverage(item.forecastDailySales),
      notes: usesLastYear
        ? [
          recent,
          tr("why.lastYear", {
            value: formatAverage(item.lastYearDailySales ?? 0),
            ratio: formatRatio(item.yearOverYearRatio ?? 1),
          }),
          tr("why.half"),
        ]
        : [recent, tr("why.recentOnly")],
    },
    {
      key: "cover",
      title: tr("why.cover"),
      value: tr("why.days", { count: item.coverDays }),
      notes: [
        partsMatch
          ? tr("why.coverParts", { cycle: supplier.orderCycleDays, lead: supplier.leadTimeDays, safety: supplier.safetyDays })
          : tr("why.coverNote"),
      ],
    },
    { key: "target", title: tr("why.target"), value: formatQuantity(item.targetQuantity), notes: [tr("why.targetNote")] },
    {
      key: "stock",
      title: tr("why.stock"),
      value: formatStock(item.stockSource, item.stockQuantity),
      // 盘过的商品卖超了库存是负数；后端按 0 算，不为了补这个负数多订。
      notes: typeof item.stockQuantity === "number" && item.stockQuantity < 0 ? [tr("why.oversold")] : [],
    },
    {
      key: "onOrder",
      title: tr("why.onOrder"),
      value: formatQuantity(item.onOrderQuantity),
      notes: item.onOrderQuantity > 0 && item.onOrderDate
        ? [tr("placed.date", { date: dateText(item.onOrderDate, today, tr) })]
        : [],
    },
    item.suggestedQuantity > 0
      ? {
        key: "result",
        title: tr("why.roundUp", { quantity: formatQuantity(stepOf(item.minOrderQuantity)) }),
        value: formatQuantity(item.suggestedQuantity),
        notes: [],
      }
      : { key: "result", title: tr("why.enough"), value: formatQuantity(0), notes: [] },
  ];
}

// ---- 别店好卖 ----

/** 12 家店在卖 · 店均近 28 天 18。 */
export function sellingLine(opportunity: Pick<ReorderOpportunity, "sellingStoreCount" | "averageStoreSales28Days">, tr: Tr): string {
  return joinParts(
    tr("opportunity.stores", { count: opportunity.sellingStoreCount }),
    tr("opportunity.average", { quantity: formatQuantity(opportunity.averageStoreSales28Days) }),
  );
}

/** 去年同期往后 28 天是近 28 天的 86%。新品没有去年的数，卡片上标「新品」，这里为空。 */
export function seasonLabel(opportunity: Pick<ReorderOpportunity, "isNewProduct" | "lastYearForwardRatio">, tr: Tr): string | null {
  return !opportunity.isNewProduct && typeof opportunity.lastYearForwardRatio === "number"
    ? tr("opportunity.lastYear", { percent: percentOf(opportunity.lastYearForwardRatio) })
    : null;
}

/** 标价 $4.99 · 进货价 $2.10 · 最小订货量 12。进货价只在有值时写。 */
export function priceLine(
  opportunity: Pick<ReorderOpportunity, "retailPrice" | "purchasePrice" | "minOrderQuantity">,
  tr: Tr,
): string {
  return joinParts(
    hasAmount(opportunity.retailPrice) && tr("opportunity.retail", { price: formatMoney(opportunity.retailPrice) }),
    hasAmount(opportunity.purchasePrice) && tr("opportunity.cost", { price: formatMoney(opportunity.purchasePrice) }),
    minOrderLabel(opportunity.minOrderQuantity, tr),
  );
}

export function dismissReasonLabel(reason: DismissReason, tr: Tr): string {
  switch (reason) {
    case "noSpace":
      return tr("dismiss.reasons.noSpace");
    case "notOurRange":
      return tr("dismiss.reasons.notOurRange");
    case "similar":
      return tr("dismiss.reasons.similar");
    case "soldBadly":
      return tr("dismiss.reasons.soldBadly");
    case "other":
      return tr("dismiss.reasons.other");
  }
}

// ---- 已下单 ----

/** 12-30 下单 · 3 个商品 · Emma · 01-29 还没到就失效。 */
export function placedOrderLine(order: PlacedOrder, today: string, tr: Tr): string {
  return joinParts(
    tr("placed.date", { date: dateText(order.placedDate, today, tr) }),
    tr("placed.lines", { count: order.lineCount }),
    order.createdByName,
    tr("placed.expires", { date: dateText(order.expiresDate, today, tr) }),
  );
}

// ---- 底部栏 ----

/** 合计 5 个商品 · 约 $412.80。金额只在看得到进货价时有。 */
export function totalLabel(totals: OrderTotals, tr: Tr): string {
  return joinParts(
    tr("bar.total", { count: totals.lineCount }),
    hasAmount(totals.amount) && tr("approx", { amount: formatMoney(totals.amount) }),
  );
}

/** 已够起订金额 $300.00 / 起订 $300.00，还差 $52.40；没设起订金额的为空。 */
export function minOrderAmountLabel(amount: number, minOrderAmount: number | null | undefined, tr: Tr): ToneText | null {
  const gap = minOrderGap(amount, minOrderAmount);
  if (!gap || typeof minOrderAmount !== "number") return null;
  return gap.isMet
    ? { text: tr("bar.minMet", { amount: formatMoney(minOrderAmount) }), isLow: false }
    : { text: tr("bar.minShort", { amount: formatMoney(minOrderAmount), gap: formatMoney(gap.gap) }), isLow: true };
}

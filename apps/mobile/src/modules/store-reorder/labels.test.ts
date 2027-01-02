// 界面上的句子：用真正的 i18next 加中英文案跑，单复数、漏传的参数、借用库存页说法时的命名空间都测得到。
import assert from "node:assert/strict";
import test from "node:test";
import { createInstance } from "i18next";
import commonEn from "@/locales/en/common.json";
import inventoryEn from "@/locales/en/screens/storeInventory.json";
import en from "@/locales/en/screens/storeReorder.json";
import commonZh from "@/locales/zh/common.json";
import inventoryZh from "@/locales/zh/screens/storeInventory.json";
import zh from "@/locales/zh/screens/storeReorder.json";
import type { Tr } from "@/modules/store-inventory/labels";
import {
  dateText,
  DISMISS_REASONS,
  dismissReasonLabel,
  dueLine,
  emptyFilterLabel,
  emptyTabLabel,
  inCartLabel,
  itemCoverLabel,
  itemLine,
  lastReceivedLabel,
  lastYearLabel,
  minOrderAmountLabel,
  minOrderLabel,
  noStockLabel,
  onOrderLabel,
  openPlacedLabel,
  outOfStockChildrenLabel,
  parametersLabel,
  placedOrderLine,
  priceLine,
  productTitle,
  seasonLabel,
  sellingLine,
  stockLine,
  stockSourceLabel,
  supplierFilterLabel,
  supplierTitle,
  tabLabel,
  tightestLabel,
  totalLabel,
  updatedLabel,
  whyLabel,
  whySteps,
} from "./labels";
import { REORDER_TABS, SUPPLIER_FILTERS } from "./logic";
import { itemOf, opportunityOf, placedOf, supplierOf, TODAY } from "./test-data";

/** 和页面里一样：不带前缀的键在 storeReorder 里找，库存和公用的要带前缀（useTranslation 只认第一个命名空间）。 */
function translateOf(lng: "zh" | "en"): Tr {
  const i18n = createInstance();
  void i18n.init({
    lng,
    resources: {
      zh: { storeReorder: zh, storeInventory: inventoryZh, common: commonZh },
      en: { storeReorder: en, storeInventory: inventoryEn, common: commonEn },
    },
    ns: ["storeReorder", "storeInventory", "common"],
    defaultNS: "storeReorder",
    interpolation: { escapeValue: false },
  });
  return (key, options) => i18n.t(key, options) as string;
}
const t = translateOf("zh");
const tEn = translateOf("en");

test("日期和供应商名称照库存页的说法：英文日在前，离今天快一年的带年份，编码 200 写「仓库」", () => {
  assert.deepEqual([dateText("2026-12-30", TODAY, t), dateText("2026-12-30", TODAY, tEn)], ["12-30", "30 Dec"]);
  assert.deepEqual([dateText("2026-01-05", TODAY, t), dateText("2026-01-05", TODAY, tEn)], ["2026-01-05", "5 Jan 2026"]);
  assert.deepEqual(
    [supplierTitle(supplierOf("200", { supplierName: "Demo Warehouse" }), t), supplierTitle(supplierOf("200", { supplierName: "Demo Warehouse" }), tEn)],
    ["仓库", "Warehouse"],
  );
  assert.equal(supplierTitle(supplierOf("S1"), t), "Demo Supplier S1");
  assert.equal(supplierTitle({ supplierCode: "S9" }, t), "S9", "名称没录的退回编码，不留空");
});

test("首页说明条：今天算的写「今天」，不是今天的带日期，还没算过的说什么时候会算", () => {
  const today = { runDate: TODAY, calculatedAt: `${TODAY}T05:00:12`, today: TODAY };
  const yesterday = { runDate: "2027-01-01", calculatedAt: "2027-01-01T05:00:12", today: TODAY };
  assert.deepEqual([updatedLabel(today, t), updatedLabel(today, tEn)], ["今天 05:00 更新", "Updated today 05:00"]);
  assert.deepEqual([updatedLabel(yesterday, t), updatedLabel(yesterday, tEn)], ["01-01 05:00 更新", "Updated 1 Jan 05:00"]);
  assert.deepEqual(
    [updatedLabel({ runDate: "2027-01-01", today: TODAY }, t), updatedLabel({ runDate: "2027-01-01", today: TODAY }, tEn)],
    ["01-01 更新", "Updated 1 Jan"],
  );
  assert.deepEqual(
    [updatedLabel({ today: TODAY }, t), updatedLabel({ today: TODAY }, tEn)],
    ["今天还没有算过，05:00 之后会自动算", "Not worked out yet today. It runs by itself after 05:00."],
  );
});

test("首页筛选和空状态：三个筛选各有说法", () => {
  assert.deepEqual(SUPPLIER_FILTERS.map((filter) => supplierFilterLabel(filter, 2, t)), ["该订了 2", "可以等 2", "全部 2"]);
  assert.deepEqual(SUPPLIER_FILTERS.map((filter) => supplierFilterLabel(filter, 2, tEn)), ["Order now 2", "Can wait 2", "All 2"]);
  assert.deepEqual(SUPPLIER_FILTERS.map((filter) => emptyFilterLabel(filter, t)), ["今天没有该订的供应商。", "没有可以等的供应商。", "这家店现在没有订货推荐。"]);
  assert.equal(new Set(SUPPLIER_FILTERS.map((filter) => emptyFilterLabel(filter, tEn))).size, 3);
});

test("供应商卡片：建议订几个商品，金额有值才写；没有该订的写「暂时不用订」", () => {
  assert.equal(dueLine({ dueCount: 3, dueAmount: 412.8 }, t), "建议订 3 个商品 · 约 $412.80");
  assert.equal(dueLine({ dueCount: 3, dueAmount: 412.8 }, tEn), "3 products to order · about $412.80");
  assert.equal(dueLine({ dueCount: 1, dueAmount: 1234.5 }, tEn), "1 product to order · about $1,234.50");
  // 看不到进货价的账号拿到的是空：不写金额，也不写 $0。
  assert.equal(dueLine({ dueCount: 3 }, t), "建议订 3 个商品");
  assert.equal(dueLine({ dueCount: 3, dueAmount: 0 }, t), "建议订 3 个商品");
  assert.deepEqual([dueLine({ dueCount: 0, dueAmount: 50 }, t), dueLine({ dueCount: 0 }, tEn)], ["暂时不用订", "Nothing to order yet"]);
});

test("供应商卡片：最紧的还能卖几天，不到 7 天标红，一点库存都没有了才说没货", () => {
  assert.deepEqual(tightestLabel({ minDaysOfCover: 2.67 }, t), { text: "最紧的还能卖 2 天", isLow: true });
  assert.deepEqual(tightestLabel({ minDaysOfCover: 12.3 }, t), { text: "最紧的还能卖 12 天", isLow: false });
  // 还有货、只是不到一天：和点进去那一行一样写「还能卖 0 天」，不说成没货。
  assert.deepEqual(tightestLabel({ minDaysOfCover: 0.4 }, t), { text: "最紧的还能卖 0 天", isLow: true });
  assert.deepEqual(tightestLabel({ minDaysOfCover: 0 }, t), { text: "最紧的已经没货", isLow: true });
  assert.equal(tightestLabel({}, t), null);
  assert.deepEqual(
    [tightestLabel({ minDaysOfCover: 1.5 }, tEn)?.text, tightestLabel({ minDaysOfCover: 6.9 }, tEn)?.text, tightestLabel({ minDaysOfCover: 0 }, tEn)?.text],
    ["Tightest has 1 day left", "Tightest has 6 days left", "Tightest is out of stock"],
  );
});

test("供应商卡片：库存没数、上次进货、在等货的已下单，没有的不写", () => {
  assert.deepEqual([noStockLabel({ noStockDataCount: 2 }, t), noStockLabel({ noStockDataCount: 0 }, t)], ["另有 2 个库存没数，先盘点", null]);
  assert.deepEqual(
    [noStockLabel({ noStockDataCount: 1 }, tEn), noStockLabel({ noStockDataCount: 2 }, tEn)],
    ["1 more has no stock data. Count it first.", "2 more have no stock data. Count them first."],
  );
  assert.deepEqual(
    [lastReceivedLabel({ lastReceivedDate: "2026-12-28" }, TODAY, t), lastReceivedLabel({ lastReceivedDate: "2026-12-28" }, TODAY, tEn), lastReceivedLabel({}, TODAY, t)],
    ["上次进货 12-28", "Last delivery 28 Dec", null],
  );
  const placed = { openPlacedOrderCount: 1, openPlacedOrderDate: "2026-12-31" };
  assert.deepEqual([openPlacedLabel(placed, TODAY, t), openPlacedLabel(placed, TODAY, tEn)], ["已下单 1 笔，在等货 · 最近 12-31", "1 order placed, waiting for delivery · latest 31 Dec"]);
  assert.equal(openPlacedLabel({ openPlacedOrderCount: 2 }, TODAY, tEn), "2 orders placed, waiting for delivery");
  assert.equal(openPlacedLabel({ openPlacedOrderCount: 0, openPlacedOrderDate: "2026-12-31" }, TODAY, t), null);
});

test("供应商明细顶上：订货周期、到货、安全各几天；四个页签带数量", () => {
  assert.equal(parametersLabel(supplierOf("S1"), t), "订货周期 14 天 · 到货 7 天 · 安全 7 天");
  assert.equal(parametersLabel(supplierOf("S1"), tEn), "Order every 14 days · 7 days to arrive · 7 days buffer");
  assert.equal(parametersLabel({ orderCycleDays: 1, leadTimeDays: 1, safetyDays: 1 }, tEn), "Order every 1 day · 1 day to arrive · 1 day buffer");
  assert.deepEqual(REORDER_TABS.map((tab) => tabLabel(tab, 3, t)), ["建议订 3", "库存没数 3", "可以等 3", "别店好卖 3"]);
  assert.deepEqual(REORDER_TABS.map((tab) => tabLabel(tab, 3, tEn)), ["To order 3", "No stock data 3", "Can wait 3", "Selling well in other stores 3"]);
  assert.deepEqual(REORDER_TABS.map((tab) => emptyTabLabel(tab, t)), ["没有该订的商品。", "没有库存没数的商品。", "没有可以等的商品。", "没有别店好卖、这家店还没有的商品。"]);
  assert.equal(new Set(REORDER_TABS.map((tab) => emptyTabLabel(tab, tEn))).size, 4);
});

test("商品卡：名称、货号、最小订货量，套装写几个子项、几个子项没货", () => {
  assert.equal(productTitle({ productCode: "P1", productName: "Demo Mug", itemNumber: "A-001" }), "Demo Mug");
  assert.deepEqual([productTitle({ productCode: "P1", itemNumber: "A-001", barcode: "933" }), productTitle({ productCode: "P1", barcode: "933" }), productTitle({ productCode: "P1" })], ["A-001", "933", "P1"]);
  assert.deepEqual([minOrderLabel(12, t), minOrderLabel(0, t), minOrderLabel(12, tEn)], ["最小订货量 12", "最小订货量 1", "Min order qty 12"]);
  assert.equal(itemLine(itemOf("P1", { itemNumber: "A-001" }), t), "A-001 · 最小订货量 12");
  assert.equal(itemLine(itemOf("P1", { barcode: "9330000000031", minOrderQuantity: 6, childCount: 3 }), t), "9330000000031 · 最小订货量 6 · 3 个子项");
  assert.equal(itemLine(itemOf("P1", { itemNumber: "A-001", minOrderQuantity: 6, childCount: 3 }), tEn), "A-001 · Min order qty 6 · 3 items in set");
  assert.equal(itemLine(itemOf("P1"), t), "最小订货量 12", "货号、条码都没有的只写最小订货量");
  assert.deepEqual(
    [outOfStockChildrenLabel({ outOfStockChildCount: 1 }, t), outOfStockChildrenLabel({ outOfStockChildCount: 1 }, tEn), outOfStockChildrenLabel({ outOfStockChildCount: 2 }, tEn), outOfStockChildrenLabel({ outOfStockChildCount: 0 }, t)],
    ["1 个子项没货", "1 set item out of stock", "2 set items out of stock", null],
  );
});

test("商品卡：库存、预计日均、还能卖几天；预测的库存带「≈」，紧的标红，库存没数的写近 28 天卖了几个", () => {
  // 验收例子：库存 ≈4 · 预计日均 1.5 · 还能卖 2 天。
  assert.equal(stockLine(itemOf("P1"), t), "库存 ≈4 · 预计日均 1.5");
  assert.equal(stockLine(itemOf("P1"), tEn), "Stock ≈4 · Forecast 1.5 a day");
  assert.equal(stockLine(itemOf("P1", { stockSource: "accumulated", stockQuantity: 1043, forecastDailySales: 1.4286 }), t), "库存 1,043 · 预计日均 1.4");
  assert.equal(stockLine(itemOf("P1", { stockSource: "counted", stockQuantity: -2 }), t), "库存 −2 · 预计日均 1.5");
  assert.equal(stockLine(itemOf("P1", { status: "no-stock", stockSource: "none", stockQuantity: undefined, sales28Days: 7, forecastDailySales: 0.25 }), t), "近 28 天卖了 7 · 预计日均 0.3");
  assert.equal(stockLine(itemOf("P1", { stockSource: "none", stockQuantity: undefined, sales28Days: 7, forecastDailySales: 0.25 }), tEn), "Sold 7 in 28 days · Forecast 0.3 a day");

  assert.deepEqual(itemCoverLabel(itemOf("P1"), t), { text: "还能卖 2 天", isLow: true });
  assert.deepEqual(itemCoverLabel(itemOf("P1", { stockQuantity: 43, daysOfCover: 26.88 }), t), { text: "还能卖 26 天", isLow: false });
  assert.deepEqual(itemCoverLabel(itemOf("P1", { stockQuantity: 0, daysOfCover: 0 }), t), { text: "没货", isLow: true });
  assert.deepEqual(itemCoverLabel(itemOf("P1", { stockQuantity: -2, daysOfCover: 0 }), tEn), { text: "Out of stock", isLow: true });
  assert.equal(itemCoverLabel(itemOf("P1", { stockQuantity: undefined, daysOfCover: undefined }), t), null, "库存没数的算不出");
  assert.equal(itemCoverLabel(itemOf("P1", { daysOfCover: undefined }), t), null, "近 28 天没卖过的算不出");
  assert.deepEqual(itemCoverLabel(itemOf("P1", { daysOfCover: 1.2 }), tEn), { text: "1 day left", isLow: true });
});

test("商品卡：库存来源和可信度照库存页的说法；库存没数的不写", () => {
  assert.deepEqual(
    [
      stockSourceLabel(itemOf("P1"), TODAY, t),
      stockSourceLabel(itemOf("P1", { stockConfidence: "credible" }), TODAY, t),
      stockSourceLabel(itemOf("P1", { stockSource: "accumulated", stockConfidence: undefined }), TODAY, t),
      stockSourceLabel(itemOf("P1", { stockSource: "counted", lastCountedAt: "2026-12-28T09:10:00" }), TODAY, t),
      stockSourceLabel(itemOf("P1", { stockSource: "counted" }), TODAY, t),
      stockSourceLabel(itemOf("P1", { stockSource: "none" }), TODAY, t),
    ],
    ["预测 · 参考", "预测 · 较可信", "入库累计", "实盘 12-28", "实盘", null],
  );
  assert.deepEqual(
    [
      stockSourceLabel(itemOf("P1"), TODAY, tEn),
      stockSourceLabel(itemOf("P1", { stockConfidence: "credible" }), TODAY, tEn),
      stockSourceLabel(itemOf("P1", { stockSource: "accumulated" }), TODAY, tEn),
      stockSourceLabel(itemOf("P1", { stockSource: "counted", lastCountedAt: "2026-12-28T09:10:00" }), TODAY, tEn),
    ],
    ["Estimate · rough", "Estimate · reliable", "Tracked", "Counted 28 Dec"],
  );
});

test("商品卡：去年同期、已订未到、购物车里已有，没有的不写；为什么是 N", () => {
  assert.deepEqual([lastYearLabel({ lastYearSales28Days: 28 }, t), lastYearLabel({ lastYearSales28Days: 0 }, t), lastYearLabel({}, t)], ["去年同期往后 28 天卖了 28", "去年同期往后 28 天卖了 0", null]);
  assert.equal(lastYearLabel({ lastYearSales28Days: 17.33 }, tEn), "Sold 17.33 in the next 28 days last year");
  assert.deepEqual(
    [onOrderLabel({ onOrderQuantity: 24, onOrderDate: "2026-12-30" }, TODAY, t), onOrderLabel({ onOrderQuantity: 24 }, TODAY, t), onOrderLabel({ onOrderQuantity: 0, onOrderDate: "2026-12-30" }, TODAY, t)],
    ["已订 24 · 12-30 下单", "已订 24", null],
  );
  assert.equal(onOrderLabel({ onOrderQuantity: 24, onOrderDate: "2026-12-30" }, TODAY, tEn), "24 on order · ordered 30 Dec");
  assert.deepEqual([inCartLabel(2, t), inCartLabel(2, tEn), inCartLabel(0, t)], ["购物车里已有 2", "2 already in the cart", null]);
  assert.deepEqual([whyLabel({ suggestedQuantity: 48 }, t), whyLabel({ suggestedQuantity: 0 }, t)], ["为什么是 48", "为什么不用订"]);
  assert.deepEqual([whyLabel({ suggestedQuantity: 48 }, tEn), whyLabel({ suggestedQuantity: 0 }, tEn)], ["Why 48?", "Why nothing to order?"]);
});

test("为什么建议订 48：一步一步列出来，数字都是接口给的", () => {
  // 验收例子：库存 4、预计日均 1.5、覆盖 28 天、最小订货量 12 → 目标库存 42，建议订 48。
  assert.deepEqual(whySteps(itemOf("P1"), supplierOf("S1"), TODAY, t), [
    { key: "forecast", title: "预计日均", value: "1.5", notes: ["近 28 天卖了 42，日均 1.5", "没有去年的数据，只用近 28 天"] },
    { key: "cover", title: "要覆盖的天数", value: "28 天", notes: ["订货周期 14 + 到货 7 + 安全 7"] },
    { key: "target", title: "目标库存", value: "42", notes: ["预计日均 × 要覆盖的天数"] },
    { key: "stock", title: "减 当前库存", value: "≈4", notes: [] },
    { key: "onOrder", title: "减 已订未到", value: "0", notes: [] },
    { key: "result", title: "按最小订货量 12 向上取整", value: "48", notes: [] },
  ]);
  assert.deepEqual(whySteps(itemOf("P1"), supplierOf("S1"), TODAY, tEn), [
    { key: "forecast", title: "Forecast daily sales", value: "1.5", notes: ["Sold 42 in the last 28 days, 1.5 a day", "No sales from last year, so only the last 28 days are used"] },
    { key: "cover", title: "Days to cover", value: "28 days", notes: ["Order cycle 14 + delivery 7 + buffer 7"] },
    { key: "target", title: "Target stock", value: "42", notes: ["Forecast daily sales × days to cover"] },
    { key: "stock", title: "Less stock on hand", value: "≈4", notes: [] },
    { key: "onOrder", title: "Less on order", value: "0", notes: [] },
    { key: "result", title: "Rounded up to the min order qty of 12", value: "48", notes: [] },
  ]);
});

test("为什么：有去年数据的写两个数各占一半；已订未到写哪天下的单；卖超的库存按 0；已订够了的说不用订", () => {
  const withLastYear = itemOf("P1", {
    stockSource: "accumulated", stockQuantity: 9, sales28Days: 28, recentDailySales: 1, lastYearSales28Days: 56, lastYearDailySales: 2,
    yearOverYearRatio: 0.9, forecastDailySales: 1.4, targetQuantity: 39.2, onOrderQuantity: 12, onOrderDate: "2026-12-30", minOrderQuantity: 6, suggestedQuantity: 24,
  });
  const steps = whySteps(withLastYear, supplierOf("S1"), TODAY, t);
  assert.deepEqual(steps[0], {
    key: "forecast", title: "预计日均", value: "1.4",
    notes: ["近 28 天卖了 28，日均 1", "去年同期往后 28 天日均 2 × 今年同比 0.9", "两个数各占一半"],
  });
  assert.deepEqual(steps.slice(2).map((step) => [step.title, step.value, step.notes]), [
    ["目标库存", "39.2", ["预计日均 × 要覆盖的天数"]],
    ["减 当前库存", "9", []],
    ["减 已订未到", "12", ["12-30 下单"]],
    ["按最小订货量 6 向上取整", "24", []],
  ]);
  assert.deepEqual(whySteps(withLastYear, supplierOf("S1"), TODAY, tEn)[0].notes, [
    "Sold 28 in the last 28 days, 1 a day",
    "The next 28 days last year: 2 a day × this year's trend 0.9",
    "Each counts for half",
  ]);
  assert.deepEqual(whySteps(withLastYear, supplierOf("S1"), TODAY, tEn)[4].notes, ["Ordered 30 Dec"]);

  // 参数在上次计算之后改过、加起来对不上这一行的覆盖天数：不写三段，免得写出一个对不上的算式。
  assert.deepEqual(whySteps(itemOf("P1"), supplierOf("S1", { orderCycleDays: 21 }), TODAY, t)[1].notes, ["订货周期 + 到货 + 安全"]);
  assert.deepEqual(whySteps(itemOf("P1"), null, TODAY, tEn)[1], { key: "cover", title: "Days to cover", value: "28 days", notes: ["Order cycle + delivery + buffer"] });

  const oversold = whySteps(itemOf("P1", { stockSource: "counted", stockQuantity: -2 }), supplierOf("S1"), TODAY, t)[3];
  assert.deepEqual(oversold, { key: "stock", title: "减 当前库存", value: "−2", notes: ["库存是负数，按 0 算"] });

  const ordered = itemOf("P1", { status: "ordered", onOrderQuantity: 60, suggestedQuantity: 0 });
  assert.deepEqual(whySteps(ordered, supplierOf("S1"), TODAY, t)[5], { key: "result", title: "库存加上已订的够了，这次不用订", value: "0", notes: [] });
  assert.equal(whySteps(ordered, supplierOf("S1"), TODAY, tEn)[5].title, "Stock plus what is on order is enough, so nothing to order");
});

test("别店好卖：几家店在卖、店均销量；去年同期只在不是新品时写；进货价有值才写", () => {
  assert.equal(sellingLine(opportunityOf("N1"), t), "12 家店在卖 · 店均近 28 天 42");
  assert.equal(sellingLine(opportunityOf("N1"), tEn), "Sold in 12 stores · 42 per store in 28 days");
  assert.equal(sellingLine(opportunityOf("N1", { sellingStoreCount: 1, averageStoreSales28Days: 17.5 }), tEn), "Sold in 1 store · 17.5 per store in 28 days");
  assert.deepEqual(
    [
      seasonLabel({ isNewProduct: false, lastYearForwardRatio: 0.86 }, t),
      seasonLabel({ isNewProduct: false, lastYearForwardRatio: 1.1 }, tEn),
      seasonLabel({ isNewProduct: true, lastYearForwardRatio: 0.86 }, t),
      seasonLabel({ isNewProduct: false }, t),
    ],
    ["去年同期往后 28 天是近 28 天的 86%", "Last year, the next 28 days sold 110% of the last 28 days", null, null],
  );
  const priced = opportunityOf("N1", { retailPrice: 4.99, purchasePrice: 2.1 });
  assert.deepEqual([priceLine(priced, t), priceLine(priced, tEn)], ["标价 $4.99 · 进货价 $2.10 · 最小订货量 12", "Price $4.99 · Cost $2.10 · Min order qty 12"]);
  // 看不到进货价的账号：只有标价。
  assert.equal(priceLine(opportunityOf("N1", { retailPrice: 4.99 }), t), "标价 $4.99 · 最小订货量 12");
  assert.equal(priceLine(opportunityOf("N1"), t), "最小订货量 12");
});

test("不要的原因：预设的几个中英文都有，互不相同", () => {
  assert.deepEqual(DISMISS_REASONS.map((reason) => dismissReasonLabel(reason, t)), ["店里放不下", "不适合这家店的客人", "已经有类似的商品", "以前卖过，不好卖", "其它"]);
  const english = DISMISS_REASONS.map((reason) => dismissReasonLabel(reason, tEn));
  assert.equal(new Set(english).size, DISMISS_REASONS.length);
  assert.deepEqual([english[0], english[4]], ["No room in store", "Other"]);
});

test("已下单的一笔：哪天下的、几个商品、谁点的、哪天失效", () => {
  assert.equal(placedOrderLine(placedOf("g1"), TODAY, t), "12-30 下单 · 3 个商品 · Emma · 01-29 还没到货就失效");
  assert.equal(placedOrderLine(placedOf("g1"), TODAY, tEn), "Ordered 30 Dec · 3 products · Emma · lapses 29 Jan if not delivered");
  assert.equal(placedOrderLine(placedOf("g1", { lineCount: 1 }), TODAY, tEn), "Ordered 30 Dec · 1 product · Emma · lapses 29 Jan if not delivered");
});

test("底部栏：合计几个商品，金额有值才写；起订金额够了还是还差多少", () => {
  assert.equal(totalLabel({ lineCount: 5, quantity: 180, amount: 412.8 }, t), "合计 5 个商品 · 约 $412.80");
  assert.equal(totalLabel({ lineCount: 5, quantity: 180, amount: 412.8 }, tEn), "5 products in total · about $412.80");
  assert.deepEqual([totalLabel({ lineCount: 5, quantity: 180, amount: 0 }, t), totalLabel({ lineCount: 1, quantity: 12, amount: 0 }, tEn)], ["合计 5 个商品", "1 product in total"]);
  assert.equal(totalLabel({ lineCount: 0, quantity: 0, amount: 0 }, t), "合计 0 个商品");

  assert.deepEqual(minOrderAmountLabel(247.6, 300, t), { text: "起订金额 $300.00，还差 $52.40", isLow: true });
  assert.deepEqual(minOrderAmountLabel(412.8, 300, t), { text: "已够起订金额 $300.00", isLow: false });
  assert.deepEqual(minOrderAmountLabel(247.6, 300, tEn), { text: "Minimum order $300.00, $52.40 short", isLow: true });
  assert.deepEqual(minOrderAmountLabel(300, 300, tEn), { text: "Minimum order of $300.00 reached", isLow: false });
  assert.deepEqual([minOrderAmountLabel(100, undefined, t), minOrderAmountLabel(100, null, t), minOrderAmountLabel(100, 0, t)], [null, null, null]);
});

test("英文文案里没有中文和中文标点；带数量的句子单复数都有", () => {
  type Tree = { [key: string]: string | Tree };
  const flatten = (tree: Tree, prefix = ""): [string, string][] =>
    Object.entries(tree).flatMap(([key, value]) => (typeof value === "string" ? [[prefix + key, value] as [string, string]] : flatten(value, `${prefix}${key}.`)));
  const english = flatten(en as Tree);
  for (const [key, value] of english) {
    assert.doesNotMatch(value, /[\u3000-\u303f\u3400-\u9fff\uff00-\uffef]/, `en ${key}`);
    // 用 branch、item number 这些词就不是约定的叫法了：分店 = store，货号 = Item no.。
    assert.doesNotMatch(value, /\bbranch(es)?\b|\bitem number\b/i, `en ${key}`);
  }
  const keys = new Set(english.map(([key]) => key));
  for (const [key, value] of english) {
    if (!value.includes("{{count}}")) continue;
    assert.match(key, /_(one|other)$/, `en ${key} 带数量，要分单复数`);
    assert.ok(keys.has(key.replace(/_(one|other)$/, "_one")) && keys.has(key.replace(/_(one|other)$/, "_other")), `en ${key}`);
  }
});

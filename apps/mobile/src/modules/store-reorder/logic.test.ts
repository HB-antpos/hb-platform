// 订货推荐的纯逻辑：供应商怎么筛、明细怎么分页签、数量怎么加减和默认、订货清单和合计怎么拼。
import assert from "node:assert/strict";
import test from "node:test";
import {
  buildOrderLines,
  buildOrderListText,
  cartQuantitiesOf,
  cartQuantityOf,
  countSuppliers,
  defaultQuantity,
  defaultSupplierFilter,
  EMPTY_CART,
  filterSuppliers,
  firstTab,
  formatMoney,
  formatRatio,
  hasAmount,
  hiddenOpportunityCount,
  MAX_ORDER_QUANTITY,
  minOrderGap,
  nextOpportunityLimit,
  opportunityQuantityOf,
  orderLineName,
  orderModeOf,
  orderTotals,
  percentOf,
  pickReorderStore,
  planCartAdds,
  quantityOf,
  splitItems,
  stepOf,
  stepQuantity,
  supplierGroup,
  tabOf,
  toOrderLineInputs,
} from "./logic";
import { itemOf, opportunityOf, storeOf, supplierOf } from "./test-data";

test("首页打开哪家店：这页切换过的 → App 当前选的 → 第一家", () => {
  const stores = [storeOf("1013"), storeOf("1042")];
  assert.equal(pickReorderStore(stores, "1042", "1013")?.storeCode, "1042");
  assert.equal(pickReorderStore(stores, null, "1042")?.storeCode, "1042");
  assert.equal(pickReorderStore(stores, null, "9999")?.storeCode, "1013", "App 选的店没启用库存：用第一家");
  assert.equal(pickReorderStore(stores, "9999", undefined)?.storeCode, "1013");
  assert.equal(pickReorderStore([], null, "1013"), null);
});

test("供应商：有该订的算「该订了」，只有别的推荐行算「可以等」，只有别店好卖或已下单的只在「全部」里", () => {
  const due = supplierOf("A", { dueCount: 2, canWaitCount: 5 });
  const wait = supplierOf("B", { canWaitCount: 1 });
  const ordered = supplierOf("C", { orderedCount: 1 });
  const noStock = supplierOf("D", { noStockDataCount: 3 });
  const opportunityOnly = supplierOf("E", { opportunityCount: 4 });
  const placedOnly = supplierOf("F", { openPlacedOrderCount: 1 });
  const all = [due, wait, ordered, noStock, opportunityOnly, placedOnly];
  assert.deepEqual(all.map(supplierGroup), ["due", "wait", "wait", "wait", null, null]);
  assert.deepEqual(filterSuppliers(all, "due").map((item) => item.supplierCode), ["A"]);
  assert.deepEqual(filterSuppliers(all, "wait").map((item) => item.supplierCode), ["B", "C", "D"]);
  assert.deepEqual(filterSuppliers(all, "all"), all);
  assert.deepEqual(countSuppliers(all), { due: 1, wait: 3, all: 6 });
  assert.equal(defaultSupplierFilter(all), "due");
  assert.equal(defaultSupplierFilter([wait, opportunityOnly]), "all", "今天没有该订的：直接列全部，不对着一个空页");
  assert.equal(defaultSupplierFilter([]), "all");
});

test("明细：该订了和已订够了进「建议订」，库存没数、可以等各一页，行的先后照接口给的", () => {
  assert.deepEqual(["due", "ordered", "no-stock", "wait"].map((status) => tabOf(status as never)), ["order", "order", "no-stock", "wait"]);
  assert.equal(tabOf("later" as never), "wait", "认不出的状态当可以等，不替人默认订");
  const items = [
    itemOf("P1"),
    itemOf("P2", { status: "ordered" }),
    itemOf("P3", { status: "wait" }),
    itemOf("P4", { status: "no-stock" }),
    itemOf("P5"),
  ];
  const tabs = splitItems(items);
  assert.deepEqual(tabs.order.map((item) => item.productCode), ["P1", "P2", "P5"]);
  assert.deepEqual(tabs.wait.map((item) => item.productCode), ["P3"]);
  assert.deepEqual(tabs["no-stock"].map((item) => item.productCode), ["P4"]);
});

test("一进来停在第一个有东西的页签；都没有就是「建议订」", () => {
  assert.equal(firstTab({ order: 2, "no-stock": 1, wait: 1, opportunity: 3 }), "order");
  assert.equal(firstTab({ order: 0, "no-stock": 0, wait: 4, opportunity: 3 }), "wait");
  assert.equal(firstTab({ order: 0, "no-stock": 0, wait: 0, opportunity: 3 }), "opportunity");
  assert.equal(firstTab({ order: 0, "no-stock": 0, wait: 0, opportunity: 0 }), "order");
});

test("怎么订：澳洲供应商标已下单；仓库的货加进购物车，用不了购物车的只能复制清单", () => {
  assert.equal(orderModeOf(false, true), "local");
  assert.equal(orderModeOf(false, false), "local");
  assert.equal(orderModeOf(true, true), "warehouse-cart");
  assert.equal(orderModeOf(true, false), "warehouse-copy");
});

test("加减器：步长是最小订货量，落在整倍数上，建议行最小 0，别店好卖最小一个最小订货量", () => {
  assert.deepEqual([stepOf(12), stepOf(0), stepOf(-3), stepOf(Number.NaN), stepOf(2.9)], [12, 1, 1, 1, 2]);
  // 验收例子：建议 48、最小订货量 12。
  assert.equal(stepQuantity(48, 12, 1), 60);
  assert.equal(stepQuantity(48, 12, -1), 36);
  assert.equal(stepQuantity(12, 12, -1), 0);
  assert.equal(stepQuantity(0, 12, -1), 0, "不会减成负数");
  assert.equal(stepQuantity(0, 12, 1), 12);
  // 不是整倍数的先靠到最近的整倍数。
  assert.equal(stepQuantity(50, 12, 1), 60);
  assert.equal(stepQuantity(50, 12, -1), 48);
  assert.equal(stepQuantity(5, 1, 1), 6);
  assert.equal(stepQuantity(5, 0, -1), 4, "没有最小订货量的按 1");
  // 别店好卖：首批 60，最少一个最小订货量。
  assert.equal(stepQuantity(60, 12, -1, 12), 48);
  assert.equal(stepQuantity(12, 12, -1, 12), 12);
  assert.equal(stepQuantity(MAX_ORDER_QUANTITY, 12, 1), MAX_ORDER_QUANTITY, "不超过后端一行的上限");
});

test("购物车里各商品的数量：字段大小写两种都认，编码不分大小写，同一个商品的几行加起来", () => {
  const cart = cartQuantitiesOf({
    items: [
      { productCode: "p1", quantity: 2 },
      { ProductCode: "P1 ", Quantity: "3" },
      { productCode: "P2", quantity: 0 },
      { productCode: "", quantity: 5 },
      { productCode: "P3", quantity: "x" },
      null,
    ],
  });
  assert.deepEqual(cart, { P1: 5 });
  assert.deepEqual(cartQuantitiesOf({ Items: [{ productCode: "P9", quantity: 1 }] }), { P9: 1 });
  assert.deepEqual([cartQuantitiesOf(null), cartQuantitiesOf({}), cartQuantitiesOf({ items: "x" })], [{}, {}, {}]);
  assert.deepEqual([cartQuantityOf(cart, "p1"), cartQuantityOf(cart, " P1"), cartQuantityOf(cart, "P2")], [5, 5, 0]);
});

test("默认订多少：该订了的是建议量，其余是 0；已经在购物车里的一律从 0 开始；改过的用改的", () => {
  const due = itemOf("P1");
  assert.equal(defaultQuantity(due), 48);
  assert.equal(defaultQuantity(due, 12), 0, "购物车接口是累加的，照建议量再加一遍就订了两份");
  assert.equal(defaultQuantity(itemOf("P2", { status: "wait", suggestedQuantity: 12 })), 0);
  assert.equal(defaultQuantity(itemOf("P3", { status: "ordered", suggestedQuantity: 0 })), 0);
  assert.equal(defaultQuantity(itemOf("P4", { status: "no-stock", suggestedQuantity: 0 })), 0);
  assert.equal(defaultQuantity(itemOf("P5", { suggestedQuantity: -3 })), 0);
  assert.equal(quantityOf(due, {}), 48);
  assert.equal(quantityOf(due, { P1: 0 }), 0, "改成 0 就是这个不订");
  assert.equal(quantityOf(due, { P1: 60 }, 12), 60, "改过的数量不受购物车影响");
  assert.equal(quantityOf(due, { P9: 60 }, 12), 0);
});

test("别店好卖的首批数量：首批建议量，最少一个最小订货量；改过的用改的", () => {
  assert.equal(opportunityQuantityOf(opportunityOf("N1"), {}), 60);
  assert.equal(opportunityQuantityOf(opportunityOf("N1", { firstOrderQuantity: 0 }), {}), 12);
  assert.equal(opportunityQuantityOf(opportunityOf("N1", { firstOrderQuantity: 0, minOrderQuantity: 0 }), {}), 1);
  assert.equal(opportunityQuantityOf(opportunityOf("N1"), { N1: 24 }), 24);
});

test("订货清单：数量大于 0 的推荐行，加上别店好卖里已加入订货的；库存没数的不进", () => {
  const items = [
    itemOf("P1", { itemNumber: "A-001", productName: "Demo Mug", purchasePrice: 2.5 }),
    itemOf("P2", { status: "wait", suggestedQuantity: 12 }),
    itemOf("P3", { status: "ordered", suggestedQuantity: 0 }),
    itemOf("P4", { status: "no-stock", suggestedQuantity: 0 }),
    itemOf("P5", { suggestedQuantity: 24 }),
  ];
  const opportunities = [
    opportunityOf("N1", { status: "added", addedQuantity: 36, itemNumber: "N-001", productName: "Demo Coaster", purchasePrice: 2 }),
    opportunityOf("N2"),
    opportunityOf("N3", { status: "added" }),
    opportunityOf("P1", { status: "added", addedQuantity: 99 }),
  ];
  const lines = buildOrderLines(items, { P2: 12, P4: 24, P5: 0 }, EMPTY_CART, opportunities);
  assert.deepEqual(lines.map((line) => [line.productCode, line.quantity]), [["P1", 48], ["P2", 12], ["N1", 36]]);
  assert.deepEqual(lines[0], { productCode: "P1", itemNumber: "A-001", barcode: undefined, productName: "Demo Mug", quantity: 48, purchasePrice: 2.5 });
  // 同一个商品两边都有：以推荐行上定的数量为准，只出一行。
  assert.equal(lines.filter((line) => line.productCode === "P1").length, 1);
  // 仓库供应商不传别店好卖（那边加一个进一个购物车）；已经在购物车里的默认不再加。
  assert.deepEqual(buildOrderLines(items, {}, { P1: 6 }).map((line) => [line.productCode, line.quantity]), [["P5", 24]]);
  assert.deepEqual(buildOrderLines([], {}, EMPTY_CART), []);
});

test("加进购物车只补差额：购物车是累加的、整家店共用，要补到「定数量时看到的 + 这次要加的」", () => {
  const line = (productCode: string, quantity: number) => ({ productCode, quantity });
  const plan = (lines: { productCode: string; quantity: number }[], bases: Record<string, number>, cartNow: Record<string, number>) => {
    const { adds, enough } = planCartAdds(lines, bases, cartNow);
    return { adds: adds.map((add) => [add.line.productCode, add.quantity, add.cartAfter]), enough: enough.map((item) => item.productCode) };
  };
  // 购物车没动过：要加几个就加几个；没改过数量的行基准当 0。
  assert.deepEqual(plan([line("P1", 36), line("P2", 6)], { P2: 2 }, { P2: 2 }), { adds: [["P1", 36, 36], ["P2", 6, 8]], enough: [] });
  // 上一次其实加进去了只是没收到回应：再点一次不加第二遍。
  assert.deepEqual(plan([line("P1", 36), line("P2", 6)], { P2: 2 }, { P1: 36, P2: 8 }), { adds: [], enough: ["P1", "P2"] });
  // 同事刚加过同一个商品：加够了的不再加，只加了一部分的补到要的数。
  assert.deepEqual(plan([line("P1", 36), line("P2", 6)], { P2: 2 }, { P1: 48, P2: 5 }), { adds: [["P2", 3, 8]], enough: ["P1"] });
  // 购物车里比定数量时还少（同事删过）：最多加这次要加的数量，不替别人补回去。
  assert.deepEqual(plan([line("P2", 6)], { P2: 12 }, {}), { adds: [["P2", 6, 6]], enough: [] });
  // 购物车里的编码大小写、前后空格不一样也认得。
  assert.deepEqual(plan([line("p1", 36)], {}, cartQuantitiesOf({ items: [{ productCode: " P1 ", quantity: 36 }] })), { adds: [], enough: ["p1"] });
  assert.deepEqual(planCartAdds([], {}, EMPTY_CART), { adds: [], enough: [] });
});

test("合计：按改过的数量 × 进货价现算；没有进货价的行不算钱", () => {
  const lines = buildOrderLines(
    [itemOf("P1", { purchasePrice: 2.1 }), itemOf("P2", { suggestedQuantity: 24 }), itemOf("P3", { purchasePrice: 0.335, suggestedQuantity: 12 })],
    { P1: 60 },
    EMPTY_CART,
  );
  assert.deepEqual(orderTotals(lines), { lineCount: 3, quantity: 96, amount: 130.02 });
  assert.deepEqual(orderTotals([]), { lineCount: 0, quantity: 0, amount: 0 });
  // 看不到进货价的账号：每一行都没有进货价，金额是 0，页面上不显示。
  assert.equal(orderTotals(buildOrderLines([itemOf("P1"), itemOf("P2")], {}, EMPTY_CART)).amount, 0);
  assert.deepEqual(toOrderLineInputs(lines), [
    { productCode: "P1", quantity: 60 },
    { productCode: "P2", quantity: 24 },
    { productCode: "P3", quantity: 12 },
  ]);
});

test("起订金额：够了还是还差多少；没设的不写", () => {
  assert.deepEqual(minOrderGap(247.6, 300), { isMet: false, gap: 52.4 });
  assert.deepEqual(minOrderGap(300, 300), { isMet: true, gap: 0 });
  assert.deepEqual(minOrderGap(412.8, 300), { isMet: true, gap: 0 });
  assert.equal(minOrderGap(100, undefined), null);
  assert.equal(minOrderGap(100, null), null);
  assert.equal(minOrderGap(100, 0), null);
});

test("复制的订货清单：供应商、分店和日期，每行「货号 名称 × 数量」，永远不带进货价", () => {
  const lines = buildOrderLines(
    [
      itemOf("P1", { itemNumber: "A-001", productName: "Demo Mug", purchasePrice: 2.5, suggestedAmount: 120 }),
      itemOf("P2", { barcode: "9330000000024", productName: "Demo Towel", purchasePrice: 3.4, suggestedQuantity: 36 }),
      itemOf("P3", { suggestedQuantity: 12 }),
    ],
    {},
    EMPTY_CART,
    [opportunityOf("N1", { status: "added", addedQuantity: 60, itemNumber: "N-001", productName: "Demo Coaster", purchasePrice: 2.1 })],
  );
  const text = buildOrderListText({ supplierName: "Demo Supplier", storeName: "Orion", date: "2027-01-02", lines });
  assert.equal(text, [
    "Demo Supplier",
    "Orion · 2027-01-02",
    "A-001 Demo Mug × 48",
    "9330000000024 Demo Towel × 36",
    "P3 × 12",
    "N-001 Demo Coaster × 60",
  ].join("\n"));
  for (const secret of ["2.5", "3.4", "2.1", "120", "$"]) assert.equal(text.includes(secret), false, `清单里不能有 ${secret}`);
  assert.equal(orderLineName({ productCode: "P9" }), "P9");
  assert.equal(orderLineName({ productCode: "P9", itemNumber: "A-9", barcode: "933", productName: "Demo" }), "A-9 Demo");
});

test("金额有值才显示；倍数和百分比的写法", () => {
  assert.equal(formatMoney(1234.5), "$1,234.50");
  assert.equal(formatMoney(412.8), "$412.80");
  assert.deepEqual([hasAmount(0.01), hasAmount(0), hasAmount(null), hasAmount(undefined), hasAmount(Number.NaN)], [true, false, false, false, false]);
  assert.deepEqual([percentOf(0.86), percentOf(1.104), percentOf(0.296)], [86, 110, 30]);
  assert.deepEqual([formatRatio(1.2), formatRatio(1), formatRatio(0.8642), formatRatio(2)], ["1.2", "1", "0.86", "2"]);
});

test("别店好卖还有几个没列出来（总数减去已经拿到的，不会是负数）；点「还有 N 个」下一次要几个", () => {
  assert.equal(hiddenOpportunityCount({ items: new Array(30).fill(0), total: 47 }), 17);
  assert.equal(hiddenOpportunityCount({ items: new Array(3).fill(0), total: 3 }), 0);
  // 已加入订货的不受「先列几个」限制，拿到的可以比要的多。
  assert.equal(hiddenOpportunityCount({ items: new Array(32).fill(0), total: 31 }), 0);
  // 「还有 N 个」按总数再要一次；都列出来了、或者已经按总数要过的，不再要。
  assert.equal(nextOpportunityLimit({ items: new Array(30).fill(0), total: 47 }, 30), 47);
  assert.equal(nextOpportunityLimit({ items: new Array(3).fill(0), total: 3 }, 30), undefined);
  assert.equal(nextOpportunityLimit({ items: new Array(32).fill(0), total: 31 }, 30), undefined);
  assert.equal(nextOpportunityLimit({ items: new Array(47).fill(0), total: 47 }, 47), undefined);
  assert.equal(nextOpportunityLimit({ items: new Array(40).fill(0), total: 47 }, 47), undefined);
  // 按总数要过之后总数又多了（别的店刚开始卖的）：可以再要。
  assert.equal(nextOpportunityLimit({ items: new Array(47).fill(0), total: 50 }, 47), 50);
});

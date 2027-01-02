// 审核模式的订货推荐演示数据：用真正的接口函数去请求，页面会发的每个请求都要登记过；
// 总览、明细、别店好卖、已下单的数字要互相对得上，也要和库存管理那边的演示数据对得上；
// 标已下单、取消、加入订货、不要之后一起变，退出审核后复原。
import assert from "node:assert/strict";
import Module from "node:module";
import axios from "axios";
import { resetIosReviewAppRouteState } from "./app-routes";
import { createIosReviewDataStore } from "./data-store";
import { createIosReviewAxiosAdapter, createIosReviewTransport } from "./transport";
import { unwrapApiEnvelope } from "../../shared/api/api-envelope";
import type { ReorderItem, ReorderStatus } from "../store-reorder/types";

// 布里斯班 2027-01-02 00:30，UTC 还是前一天：日期必须按分店当地算。
const NOW = new Date("2027-01-01T14:30:00Z");
const TODAY = "2027-01-02";
const STORE = "REV001";
const LOCAL = "REV-SUP-001";
const WAREHOUSE = "200";

const round = (value: number, digits: number) => Math.round(value * 10 ** digits) / 10 ** digits;
const sum = <T>(items: readonly T[], value: (item: T) => number) => items.reduce((total, item) => total + value(item), 0);

async function run() {
  const dataStore = createIosReviewDataStore(NOW);
  const client = axios.create({ adapter: createIosReviewAxiosAdapter(createIosReviewTransport(dataStore)) });
  client.interceptors.response.use((response) => ({ ...response, data: unwrapApiEnvelope(response.data) }));
  const filename = require.resolve("../../shared/api/client");
  const clientModule = new Module(filename);
  Object.assign(clientModule, { filename, loaded: true, exports: { apiClient: client } });
  require.cache[filename] = clientModule;
  const api = await import("../store-reorder/api");
  const inventory = await import("../store-inventory/api");

  const itemsOf = async (supplierCode: string) => (await api.fetchReorderItems(STORE, supplierCode)).items;
  const itemOf = async (supplierCode: string, productCode: string) => {
    const item = (await itemsOf(supplierCode)).find((row) => row.productCode === productCode);
    assert.ok(item, `${productCode} 在推荐里`);
    return item;
  };
  const supplierOf = async (supplierCode: string) => {
    const supplier = (await api.fetchReorderOverview(STORE)).suppliers.find((row) => row.supplierCode === supplierCode);
    assert.ok(supplier, `${supplierCode} 在总览里`);
    return supplier;
  };
  const opportunitiesOf = (limit = 30) => api.fetchReorderOpportunities(STORE, LOCAL, limit);

  // ───────── 分店 ─────────
  const { canManage, canSeeCost, stores } = await api.fetchReorderStores();
  assert.deepEqual([canManage, canSeeCost], [true, true]);
  assert.equal(stores.length, 28);
  assert.deepEqual(stores.filter((store) => store.isEnabled).map((store) => store.storeCode), [STORE], "只有一家启用了库存，其余保持原来的样子");
  await assert.rejects(api.fetchReorderOverview("REV002"), { code: "INVENTORY_NOT_ENABLED" });
  await assert.rejects(api.fetchReorderItems("REV002", LOCAL), { code: "INVENTORY_NOT_ENABLED" });

  // ───────── 总览 ─────────
  const overview = await api.fetchReorderOverview(STORE);
  assert.deepEqual([overview.storeCode, overview.storeName, overview.today], [STORE, "Demo Brisbane", TODAY]);
  // 还没到早上五点：看到的是昨天早上算的那一版。
  assert.deepEqual([overview.runDate, overview.calculatedAt], ["2027-01-01", "2027-01-01T05:00:00"]);
  assert.deepEqual(overview.suppliers.map((supplier) => [supplier.supplierCode, supplier.isWarehouse]), [[LOCAL, false], [WAREHOUSE, true]], "最紧的供应商在前");
  for (const key of ["dueCount", "canWaitCount", "orderedCount", "noStockDataCount", "opportunityCount"] as const) {
    assert.equal(overview[key], sum(overview.suppliers, (supplier) => supplier[key]), `${key} 是各供应商相加`);
  }

  // ───────── 每家供应商：总览上的数和明细对得上 ─────────
  const everyItem: ReorderItem[] = [];
  for (const supplier of overview.suppliers) {
    const page = await api.fetchReorderItems(STORE, supplier.supplierCode);
    const items = page.items;
    everyItem.push(...items);
    assert.deepEqual([page.total, page.supplierName], [items.length, supplier.supplierName]);
    const count = (status: ReorderStatus) => items.filter((item) => item.status === status).length;
    assert.deepEqual(
      [supplier.dueCount, supplier.canWaitCount, supplier.orderedCount, supplier.noStockDataCount],
      [count("due"), count("wait"), count("ordered"), count("no-stock")],
    );
    const due = items.filter((item) => item.status === "due");
    assert.equal(supplier.dueQuantity, sum(due, (item) => item.suggestedQuantity));
    assert.equal(supplier.dueAmount, round(sum(due, (item) => item.suggestedAmount ?? 0), 2));
    const covers = items.filter((item) => item.status === "due" || item.status === "wait").map((item) => item.daysOfCover ?? Infinity);
    assert.equal(supplier.minDaysOfCover, Math.min(...covers), "最紧的那个商品还能卖几天");
    assert.deepEqual(items.map((item) => item.status), [...items.map((item) => item.status)].sort(
      (a, b) => ["due", "ordered", "wait", "no-stock"].indexOf(a) - ["due", "ordered", "wait", "no-stock"].indexOf(b),
    ), "该订了 → 已订够了 → 可以等 → 库存没数");
    assert.equal(supplier.coverDays, supplier.orderCycleDays + supplier.leadTimeDays + supplier.safetyDays);
    assert.equal(supplier.opportunityCount, (await api.fetchReorderOpportunities(STORE, supplier.supplierCode, 30)).total);
    const placed = await api.fetchPlacedOrders(STORE, supplier.supplierCode);
    const waiting = placed.filter((order) => order.status === "open");
    assert.equal(supplier.openPlacedOrderCount, waiting.length);
    assert.equal(supplier.openPlacedOrderDate, waiting[0]?.placedDate);

    // 「为什么是 N」的每一步都对得上：预计日均 → 目标库存 → 减库存、减已订未到 → 按最小订货量向上取整。
    for (const item of items) {
      const label = `${item.productCode} ${item.status}`;
      // 套装的销量折成套以后不是整数，日均是按没取整的数算的，和拿两位小数的销量再除差一点点。
      assert.ok(Math.abs(item.recentDailySales - item.sales28Days / 28) < 0.001, label);
      assert.equal(
        item.forecastDailySales,
        item.lastYearDailySales === undefined
          ? item.recentDailySales
          : round((item.recentDailySales + item.lastYearDailySales * (item.yearOverYearRatio ?? 0)) / 2, 4),
        label,
      );
      assert.equal(item.coverDays, supplier.coverDays, label);
      assert.equal(item.targetQuantity, round(item.forecastDailySales * item.coverDays, 2), label);
      assert.equal(item.suggestedAmount, round(item.suggestedQuantity * (item.purchasePrice ?? 0), 2), label);
      if (item.status === "no-stock") {
        assert.deepEqual([item.stockQuantity, item.daysOfCover, item.suggestedQuantity], [undefined, undefined, 0], label);
        continue;
      }
      const stock = item.stockQuantity ?? 0;
      const need = round(item.targetQuantity - stock - item.onOrderQuantity, 2);
      assert.equal(item.daysOfCover, round(stock / item.forecastDailySales, 2), label);
      if (item.status === "ordered") {
        assert.ok(item.targetQuantity > stock && need <= 0 && item.onOrderQuantity > 0, `${label}：光看库存是缺的，已订的把它补够了`);
        assert.equal(item.suggestedQuantity, 0, label);
        continue;
      }
      assert.ok(need > 0, label);
      assert.equal(item.suggestedQuantity, Math.ceil(need / item.minOrderQuantity) * item.minOrderQuantity, label);
      const isTight = (item.daysOfCover ?? Infinity) < supplier.leadTimeDays + supplier.safetyDays;
      assert.equal(item.status, isTight ? "due" : "wait", `${label}：撑不到「到货 + 安全」天数才是该订了`);
    }
  }
  for (const status of ["due", "wait", "ordered", "no-stock"] as const) {
    assert.ok(everyItem.some((item) => item.status === status), `${status} 至少有一个能看`);
  }
  assert.ok(everyItem.some((item) => item.stockSource === "predicted"), "要有一个库存是预测的：弹层里才有「盘一次会更准」");
  assert.ok(everyItem.some((item) => item.stockSource === "counted" && item.lastCountedAt), "要有一个盘点过的：标签上写是哪天盘的");
  assert.ok(everyItem.some((item) => item.childCount > 0 && item.outOfStockChildCount > 0), "要有一个子项没货的套装");
  assert.ok(everyItem.some((item) => (item.daysOfCover ?? Infinity) < 7), "要有一个紧的（标红）");
  assert.ok(everyItem.some((item) => item.lastYearSales28Days === undefined) && everyItem.some((item) => item.lastYearSales28Days !== undefined), "有去年数据、没有去年数据的各有一个");

  // ───────── 和库存管理演示里的同一个商品对得上 ─────────
  for (const item of everyItem) {
    const stock = (await inventory.fetchStockDetail(STORE, item.productCode)).item;
    const label = `${item.productCode} 和库存页一致`;
    const setSize = Math.max(1, stock.children.length);
    assert.deepEqual([item.itemNumber, item.barcode, item.productName], [stock.itemNumber, stock.barcode, stock.productName], label);
    assert.deepEqual([item.stockSource, item.stockConfidence, item.lastCountedAt], [stock.source, stock.confidence, stock.lastCountedAt], label);
    // 套装按套：库存页上「折合几套」的那个数；销量是各子项合计的件数折成套。
    assert.equal(item.stockQuantity, stock.children.length > 0 ? stock.setQuantity : stock.quantity, label);
    assert.deepEqual([item.childCount, item.outOfStockChildCount], [stock.children.length, stock.outOfStockChildCount], label);
    assert.equal(item.sales28Days, round(stock.sales28Days / setSize, 2), label);
  }

  // ───────── 仓库的货走购物车：审核模式的购物车认得的商品才给数量 ─────────
  assert.deepEqual(await api.fetchOrderCartQuantities(STORE), { "REV-PROD-001": 2 });
  for (const item of await itemsOf(WAREHOUSE)) {
    if (item.status === "no-stock") {
      await assert.rejects(api.addToOrderCart(STORE, item.productCode, item.minOrderQuantity), "库存没数的不给数量，购物车里也没有它");
      continue;
    }
    await api.addToOrderCart(STORE, item.productCode, item.minOrderQuantity);
    assert.equal((await api.fetchOrderCartQuantities(STORE))[item.productCode], item.minOrderQuantity);
  }
  assert.equal((await api.fetchReorderOpportunities(STORE, WAREHOUSE, 30)).total, 0, "仓库这边不放别店好卖");
  await assert.rejects(api.placeReorder(STORE, WAREHOUSE, [{ productCode: "REV-PROD-002", quantity: 36 }]), { code: "REORDER_WAREHOUSE_SUPPLIER" });

  // ───────── 别店好卖 ─────────
  const opportunities = await opportunitiesOf();
  assert.deepEqual([opportunities.total, opportunities.items.length], [3, 3]);
  const stocked = new Set([
    ...(await inventory.fetchStocks({ storeCode: STORE, page: 1, pageSize: 50 })).items,
    ...(await inventory.fetchStocks({ storeCode: STORE, source: "none", page: 1, pageSize: 50 })).items,
  ].map((item) => item.productCode));
  for (const item of opportunities.items) {
    assert.equal(stocked.has(item.productCode), false, `${item.productCode} 是这家店没有的商品`);
    assert.equal(item.status, "recommended");
    const estimate = round(item.averageStoreSales28Days * item.storeScaleFactor * item.coverDays / 28, 2);
    assert.equal(item.firstOrderQuantity, Math.ceil(estimate / item.minOrderQuantity) * item.minOrderQuantity, `${item.productCode} 首批建议量`);
    assert.equal(item.firstOrderAmount, round(item.firstOrderQuantity * (item.purchasePrice ?? 0), 2));
  }
  assert.ok(opportunities.items.some((item) => item.isNewProduct) && opportunities.items.some((item) => item.lastYearForwardRatio !== undefined), "新品、有去年同期的各有一个");
  const [first, second, third] = opportunities.items;

  // 先列几个由 limit 定；已加入订货的不管排第几都带上。
  assert.deepEqual((await opportunitiesOf(1)).items.map((item) => item.productCode), [first.productCode]);
  const added = await api.addReorderOpportunity(STORE, third.productCode, third.firstOrderQuantity + third.minOrderQuantity);
  assert.deepEqual([added.status, added.addedQuantity], ["added", third.firstOrderQuantity + third.minOrderQuantity]);
  const limited = await opportunitiesOf(1);
  assert.deepEqual([limited.items.map((item) => item.productCode), limited.total], [[first.productCode, third.productCode], 3]);
  const removed = await api.removeReorderOpportunity(STORE, third.productCode);
  assert.deepEqual([removed.status, removed.addedQuantity], ["recommended", undefined]);
  await assert.rejects(api.addReorderOpportunity(STORE, first.productCode, 0), { code: "INVALID_REQUEST" });
  await assert.rejects(api.addReorderOpportunity(STORE, "REV-PROD-999", 12), { code: "REORDER_OPPORTUNITY_NOT_FOUND" });

  // 不要：从列表里去掉，告诉人到哪天为止不再推荐。
  const dismissed = await api.dismissReorderOpportunity(STORE, second.productCode, " No room in store ");
  assert.equal(dismissed.expiresDate, "2027-04-02", "今天起 90 天");
  assert.deepEqual((await opportunitiesOf()).items.map((item) => item.productCode), [first.productCode, third.productCode]);
  assert.equal((await supplierOf(LOCAL)).opportunityCount, 2);
  await assert.rejects(api.removeReorderOpportunity(STORE, second.productCode), { code: "REORDER_OPPORTUNITY_NOT_FOUND" });

  // ───────── 已下单 ─────────
  const placedBefore = await api.fetchPlacedOrders(STORE, LOCAL);
  assert.deepEqual(placedBefore.map((order) => order.status), ["open", "arrived"], "新的在前；已经结了的也带上，页面只列还在等货的");
  const [waitingOrder, arrivedOrder] = placedBefore;
  assert.deepEqual([waitingOrder.placedDate, waitingOrder.expiresDate, waitingOrder.lineCount, waitingOrder.totalQuantity], ["2026-12-31", "2027-01-30", 2, 72]);
  for (const line of waitingOrder.lines) {
    const item = await itemOf(LOCAL, line.productCode);
    assert.deepEqual([item.onOrderQuantity, item.onOrderDate], [line.quantity, waitingOrder.placedDate], `${line.productCode} 的已订未到就是这一笔`);
  }
  assert.deepEqual(await api.fetchPlacedOrders(STORE, WAREHOUSE), []);

  await assert.rejects(api.placeReorder(STORE, LOCAL, []), { code: "INVALID_REQUEST" });
  await assert.rejects(api.placeReorder(STORE, LOCAL, [{ productCode: "REV-PROD-003", quantity: 0 }]), { code: "INVALID_REQUEST" });
  await assert.rejects(api.placeReorder(STORE, LOCAL, [{ productCode: "REV-PROD-999", quantity: 6 }]), { code: "PRODUCT_NOT_FOUND" });
  assert.equal((await api.fetchPlacedOrders(STORE, LOCAL)).length, 2, "被拒绝的不留记录");

  // 标已下单：该订了的变成已订够了，订单里的别店好卖不再列，总览跟着变。
  const candlesBefore = await itemOf(LOCAL, "REV-PROD-003");
  assert.equal(candlesBefore.status, "due");
  await api.addReorderOpportunity(STORE, first.productCode, first.firstOrderQuantity);
  const order = await api.placeReorder(STORE, LOCAL, [
    { productCode: candlesBefore.productCode, quantity: candlesBefore.suggestedQuantity },
    { productCode: first.productCode, quantity: first.firstOrderQuantity },
  ]);
  assert.deepEqual(
    [order.status, order.placedDate, order.expiresDate, order.lineCount, order.totalQuantity, order.createdByName],
    ["open", TODAY, "2027-02-01", 2, candlesBefore.suggestedQuantity + first.firstOrderQuantity, "App Review Demo"],
  );
  const candlesPlaced = await itemOf(LOCAL, "REV-PROD-003");
  assert.deepEqual(
    [candlesPlaced.status, candlesPlaced.suggestedQuantity, candlesPlaced.onOrderQuantity, candlesPlaced.onOrderDate],
    ["ordered", 0, candlesBefore.onOrderQuantity + candlesBefore.suggestedQuantity, waitingOrder.placedDate],
  );
  assert.deepEqual((await opportunitiesOf()).items.map((item) => item.productCode), [third.productCode], "在等货的商品不再算别店好卖");
  const afterPlace = await api.fetchReorderOverview(STORE);
  assert.deepEqual(afterPlace.suppliers.map((supplier) => supplier.supplierCode), [WAREHOUSE, LOCAL], "这家没有该订的了，排到后面");
  const localPlaced = afterPlace.suppliers[1];
  assert.deepEqual(
    [localPlaced.dueCount, localPlaced.orderedCount, localPlaced.dueAmount, localPlaced.minDaysOfCover, localPlaced.openPlacedOrderCount, localPlaced.openPlacedOrderDate],
    [0, 2, 0, undefined, 2, TODAY],
  );

  // 取消：已订未到减回去，重新变成该订了；别店好卖不会回来（要等下一次每天的重算）。
  const cancelled = await api.cancelPlacedOrder(order.placedOrderGuid);
  assert.deepEqual([cancelled.status, cancelled.lines.every((line) => !line.isOpen)], ["cancelled", true]);
  assert.deepEqual(await itemOf(LOCAL, "REV-PROD-003"), candlesBefore);
  assert.deepEqual((await opportunitiesOf()).items.map((item) => item.productCode), [third.productCode]);
  await assert.rejects(api.cancelPlacedOrder(order.placedOrderGuid), { code: "REORDER_ORDER_CLOSED" });
  await assert.rejects(api.cancelPlacedOrder(arrivedOrder.placedOrderGuid), { code: "REORDER_ORDER_CLOSED" });
  await assert.rejects(api.cancelPlacedOrder("review-placed-999"), { code: "REORDER_ORDER_NOT_FOUND" });

  // 取消原来那一笔：贺卡不再是已订够了，蜡烛套装要订得更多。
  await api.cancelPlacedOrder(waitingOrder.placedOrderGuid);
  const card = await itemOf(LOCAL, "REV-PROD-006");
  assert.deepEqual([card.status, card.onOrderQuantity, card.onOrderDate, card.suggestedQuantity], ["wait", 0, undefined, 12]);
  const candlesAlone = await itemOf(LOCAL, "REV-PROD-003");
  assert.ok(candlesAlone.status === "due" && candlesAlone.suggestedQuantity > candlesBefore.suggestedQuantity);
  assert.deepEqual([(await supplierOf(LOCAL)).openPlacedOrderCount, (await supplierOf(LOCAL)).openPlacedOrderDate], [0, undefined]);

  // ───────── 退出审核后复原 ─────────
  resetIosReviewAppRouteState(dataStore);
  assert.deepEqual(await api.fetchReorderOverview(STORE), overview);
  assert.deepEqual(await opportunitiesOf(), opportunities);
  assert.deepEqual(await api.fetchPlacedOrders(STORE, LOCAL), placedBefore);

  console.log("store-reorder-routes.test.ts: ok");
}

void run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

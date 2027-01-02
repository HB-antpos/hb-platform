// 订货推荐接口：地址、参数和提交内容；后端省略了空数组字段时页面不能崩；数字原样用，不在这里改。
import assert from "node:assert/strict";
import Module from "node:module";
import { itemOf, opportunityOf, overviewOf, placedOf, storeOf, supplierOf } from "./test-data";

async function run() {
  const calls: unknown[][] = [];
  const signals: unknown[] = [];
  let data: unknown;
  const filename = require.resolve("../../shared/api/client");
  const clientModule = new Module(filename);
  Object.assign(clientModule, {
    filename,
    loaded: true,
    exports: {
      apiClient: {
        get: async (path: string, config: { params?: object; signal?: AbortSignal }) => {
          calls.push(["GET", path, config.params]);
          signals.push(config.signal);
          return { data };
        },
        post: async (path: string, body: unknown) => {
          // 和真实请求一样过一遍 JSON：值是 undefined 的字段不会发出去。
          calls.push(["POST", path, JSON.parse(JSON.stringify(body))]);
          return { data };
        },
      },
    },
  });
  require.cache[filename] = clientModule;
  const api = await import("./api");
  const BASE = "/react/v1/store-inventory/reorder";
  const CART = "/react/v1/store-order/cart";
  const { signal } = new AbortController();

  // ───────── 缺数组字段时补空数组 ─────────
  data = {};
  assert.deepEqual(await api.fetchReorderStores(signal), { canManage: false, canSeeCost: false, stores: [] });
  data = { storeCode: "1013", today: "2027-01-02" };
  assert.deepEqual(await api.fetchReorderOverview("1013", signal), { storeCode: "1013", today: "2027-01-02", suppliers: [] });
  data = { total: 0 };
  assert.deepEqual((await api.fetchReorderItems("1013", "S1", signal)).items, []);
  data = { storeCode: "1013", supplierCode: "S1" };
  assert.deepEqual(await api.fetchReorderOpportunities("1013", "S1", 30, signal), { storeCode: "1013", supplierCode: "S1", items: [], total: 0 });
  data = null;
  assert.deepEqual(await api.fetchPlacedOrders("1013", "S1", signal), []);
  const { lines, ...withoutLines } = placedOf("g1");
  assert.deepEqual(lines, []);
  data = [withoutLines];
  assert.deepEqual(await api.fetchPlacedOrders("1013", "S 1"), [placedOf("g1")]);
  assert.deepEqual(signals.splice(0), [signal, signal, signal, signal, signal, undefined], "取数的请求都带着取消信号");

  assert.deepEqual(calls.splice(0), [
    ["GET", `${BASE}/stores`, undefined],
    ["GET", `${BASE}/overview`, { storeCode: "1013" }],
    // all=true：一家供应商的行一次取完，四个页签在本机分。
    ["GET", `${BASE}/items`, { storeCode: "1013", supplierCode: "S1", all: true }],
    ["GET", `${BASE}/opportunities`, { storeCode: "1013", supplierCode: "S1", limit: 30 }],
    ["GET", `${BASE}/placed-orders`, { storeCode: "1013", supplierCode: "S1" }],
    ["GET", `${BASE}/placed-orders`, { storeCode: "1013", supplierCode: "S 1" }],
  ]);

  // ───────── 接口给什么就是什么：数字、金额不在这里改 ─────────
  const stores = { canManage: true, canSeeCost: true, stores: [storeOf("1013"), storeOf("1042", { isEnabled: false })] };
  data = stores;
  assert.deepEqual(await api.fetchReorderStores(), stores);
  const overview = overviewOf([supplierOf("S1", { dueCount: 2, dueAmount: 412.8, minDaysOfCover: 2.67 })]);
  data = overview;
  assert.deepEqual(await api.fetchReorderOverview("1013"), overview);
  const page = { storeCode: "1013", supplierCode: "S1", items: [itemOf("P1", { purchasePrice: 2.5, suggestedAmount: 120 })], total: 1, page: 1, pageSize: 1 };
  data = page;
  assert.deepEqual(await api.fetchReorderItems("1013", "S1"), page);
  const list = { storeCode: "1013", supplierCode: "S1", items: [opportunityOf("N1")], total: 47 };
  data = list;
  assert.deepEqual(await api.fetchReorderOpportunities("1013", "S1", 47), list);
  calls.splice(0);

  // ───────── 别店好卖：加入订货、撤回、不要 ─────────
  data = opportunityOf("N1", { status: "added", addedQuantity: 60 });
  assert.deepEqual(await api.addReorderOpportunity("1013", "N1", 60), data);
  await api.removeReorderOpportunity("1013", "N1");
  data = { expiresDate: "2027-04-02" };
  assert.deepEqual(await api.dismissReorderOpportunity("1013", "N1", "  No room in store "), { expiresDate: "2027-04-02" });
  await api.dismissReorderOpportunity("1013", "N1", "   ");

  // ───────── 标已下单、取消 ─────────
  data = withoutLines;
  assert.deepEqual(await api.placeReorder("1013", "S1", [{ productCode: "P1", quantity: 48 }, { productCode: "N1", quantity: 60 }]), placedOf("g1"));
  assert.deepEqual(await api.cancelPlacedOrder("a/b"), placedOf("g1"));

  // ───────── 订货购物车：只读各商品的数量，往里加 ─────────
  data = { items: [{ productCode: "p1", quantity: 2 }, { productCode: "P2", quantity: 0 }], summary: { totalAmount: 10.4 } };
  assert.deepEqual(await api.fetchOrderCartQuantities("10/13", signal), { P1: 2 });
  assert.equal(await api.addToOrderCart("1013", "P1", 36), undefined);

  assert.deepEqual(calls, [
    ["POST", `${BASE}/opportunities/add`, { storeCode: "1013", productCode: "N1", quantity: 60 }],
    ["POST", `${BASE}/opportunities/remove`, { storeCode: "1013", productCode: "N1" }],
    ["POST", `${BASE}/opportunities/dismiss`, { storeCode: "1013", productCode: "N1", reason: "No room in store" }],
    ["POST", `${BASE}/opportunities/dismiss`, { storeCode: "1013", productCode: "N1" }],
    ["POST", `${BASE}/placed-orders`, { storeCode: "1013", supplierCode: "S1", lines: [{ productCode: "P1", quantity: 48 }, { productCode: "N1", quantity: 60 }] }],
    ["POST", `${BASE}/placed-orders/a%2Fb/cancel`, {}],
    ["GET", `${CART}/10%2F13`, undefined],
    ["POST", `${CART}/add`, { storeCode: "1013", productCode: "P1", quantity: 36 }],
  ]);

  // App 里不做「重新计算」：没有往 refresh 发请求的函数。
  assert.deepEqual(Object.keys(api).filter((name) => /refresh|recalculate/i.test(name)), []);

  console.log("api.test.ts: ok");
}

void run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

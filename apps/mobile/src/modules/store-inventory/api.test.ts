// 库存、盘点、登记的接口：地址、参数和提交内容；后端省略了空数组字段时页面不能崩。
import assert from "node:assert/strict";
import Module from "node:module";
import { countLineOf, countOf } from "./stocktake/test-data";
import { itemOf } from "./test-data";

async function run() {
  const calls: unknown[][] = [];
  let data: unknown;
  const filename = require.resolve("../../shared/api/client");
  const clientModule = new Module(filename);
  Object.assign(clientModule, {
    filename,
    loaded: true,
    exports: {
      apiClient: {
        get: async (path: string, config: { params?: object }) => {
          calls.push(["GET", path, config.params]);
          return { data };
        },
        post: async (path: string, body: unknown, config: { params?: object }) => {
          // 和真实请求一样过一遍 JSON：值是 undefined 的字段不会发出去。图片是原样发的。
          const sent = body instanceof ArrayBuffer ? [body, config] : body === undefined ? [] : [JSON.parse(JSON.stringify(body))];
          calls.push(["POST", path, ...sent]);
          return { data };
        },
        put: async (path: string, body: unknown) => {
          calls.push(["PUT", path, JSON.parse(JSON.stringify(body))]);
          return { data };
        },
        delete: async (path: string) => {
          calls.push(["DELETE", path]);
          return { data };
        },
      },
    },
  });
  require.cache[filename] = clientModule;
  const api = await import("./api");
  const stocktake = await import("./stocktake/api");
  const adjustments = await import("./adjustments/api");
  const BASE = "/react/v1/store-inventory";
  const { children, ...withoutChildren } = itemOf("P1");
  assert.deepEqual(children, []);

  // ───────── 缺数组字段时补空数组 ─────────
  data = {};
  assert.deepEqual(await api.fetchInventoryStores(), { canManage: false, stores: [] });
  data = { total: 1, items: [withoutChildren] };
  assert.deepEqual((await api.fetchStocks({ storeCode: "1013", page: 1, pageSize: 30 })).items, [itemOf("P1")]);
  data = { item: withoutChildren, explanations: [{ setCodeId: "" }] };
  const detail = await api.fetchStockDetail("1013", "P1");
  assert.deepEqual([detail.item.children, detail.explanations], [[], [{ setCodeId: "", steps: [] }]]);
  data = { enabled: false };
  assert.deepEqual((await api.fetchProductStock("1013", "P1")).items, []);
  data = { total: 0 };
  assert.deepEqual((await api.fetchStockMovements({ storeCode: "1013", productCode: "P1", page: 1, pageSize: 30 })).items, []);
  assert.deepEqual((await api.fetchReceipts({ storeCode: "1013", page: 1, pageSize: 30 })).items, []);
  data = null;
  assert.deepEqual(await api.fetchStockTickets({ storeCode: "1013", productCode: "P1", date: "2027-01-01" }), []);
  data = { lines: [{ lineGuid: "l1" }] };
  assert.deepEqual((await api.fetchReceipt("invoice", "g1")).lines, [{ lineGuid: "l1", children: [] }]);

  assert.deepEqual(calls.splice(0), [
    ["GET", `${BASE}/settings/stores`, undefined],
    ["GET", `${BASE}/stocks`, { storeCode: "1013", page: 1, pageSize: 30 }],
    ["GET", `${BASE}/stocks/detail`, { storeCode: "1013", productCode: "P1" }],
    ["POST", `${BASE}/stocks/query`, { storeCode: "1013", productCodes: ["P1"] }],
    ["GET", `${BASE}/stocks/movements`, { storeCode: "1013", productCode: "P1", page: 1, pageSize: 30 }],
    ["GET", `${BASE}/receipts`, { storeCode: "1013", page: 1, pageSize: 30 }],
    ["GET", `${BASE}/stocks/tickets`, { storeCode: "1013", productCode: "P1", date: "2027-01-01" }],
    ["GET", `${BASE}/receipts/invoice/g1`, undefined],
  ]);

  // ───────── 入库、撤销 ─────────
  data = {};
  await api.fetchStockSummary("1013");
  await api.fetchReceiptSummary("1013");
  await api.receiveReceipt("order", "a/b", "v1", [{ lineGuid: "l1", quantity: 3 }]);
  await api.undoReceipt("invoice", "g1", "other", "  到货时漏数了 ");
  await api.undoReceipt("invoice", "g1", "wrong-document", "   ");
  assert.deepEqual(calls.splice(0), [
    ["GET", `${BASE}/stocks/summary`, { storeCode: "1013" }],
    ["GET", `${BASE}/receipts/summary`, { storeCode: "1013" }],
    ["POST", `${BASE}/receipts/order/a%2Fb/receive`, { version: "v1", lines: [{ lineGuid: "l1", quantity: 3 }] }],
    ["POST", `${BASE}/receipts/invoice/g1/undo`, { reason: "other", note: "到货时漏数了" }],
    ["POST", `${BASE}/receipts/invoice/g1/undo`, { reason: "wrong-document" }],
  ]);

  // ───────── 照片：正文就是图片，原样发，不能让默认转换改掉 ─────────
  data = { photoKey: "k1" };
  const image = new Uint8Array([1, 2, 3]).buffer;
  assert.deepEqual(await api.uploadPhoto("1013", image), { photoKey: "k1" });
  const [, path, sent, config] = calls.splice(0)[0] as [string, string, ArrayBuffer, { params: object; headers: object; transformRequest: ((value: unknown) => unknown)[] }];
  assert.deepEqual([path, sent, config.params, config.headers], [`${BASE}/photos`, image, { storeCode: "1013" }, { "Content-Type": "image/jpeg" }]);
  assert.equal(config.transformRequest.reduce((value: unknown, transform) => transform(value), image), image);

  // ───────── 盘点：缺数组字段时补空数组 ─────────
  data = {};
  assert.deepEqual(await stocktake.fetchOverview("1013"), { areas: [] });
  assert.deepEqual(await stocktake.fetchCounts({ storeCode: "1013", status: "submitted", page: 1, pageSize: 30 }), { items: [] });
  assert.deepEqual(await stocktake.startCount("1013"), { lines: [], expected: [], unclaimed: [] });
  assert.deepEqual(await stocktake.fetchReview("c/1"), { lines: [], missing: [] });
  const line = countLineOf("P1", 3);
  const result = { otherAreaQuantity: 0, countedQuantity: 3, systemSource: "none" as const, isLarge: false };
  data = { count: countOf(), lines: [line, { ...line, result }], expected: [{ product: { productCode: "P1", children: [{ setCodeId: "c1" }] } }] };
  const product = { productCode: "P1", codes: [], children: [{ setCodeId: "c1", codes: [] }] };
  assert.deepEqual(await stocktake.fetchCount("c/1"), {
    count: countOf(),
    lines: [line, { ...line, result: { ...result, otherAreas: [] } }],
    expected: [{ product, setCodeIds: [] }],
    unclaimed: [],
  });
  data = { status: "found", product: { productCode: "P1", children: [{ setCodeId: "c1" }] } };
  assert.deepEqual(await stocktake.lookupCode("c1", "A&1"), { status: "found", product, lines: undefined, candidates: [] });
  data = { results: [{ entryId: "e1", status: "saved" }, { entryId: "e2", status: "choose-product", candidates: [{ productCode: "P1" }] }] };
  const entry = { entryId: "e1", code: "931", mode: "add" as const, quantity: 2, secondsAgo: 5 };
  assert.deepEqual((await stocktake.saveEntries("c1", [entry])).results, [
    { entryId: "e1", status: "saved", line: undefined, product: undefined, candidates: [] },
    { entryId: "e2", status: "choose-product", line: undefined, product: undefined, candidates: [{ productCode: "P1", codes: [], children: [] }] },
  ]);
  const COUNTS = `${BASE}/stocktake/counts`;
  assert.deepEqual(calls.splice(0), [
    ["GET", `${BASE}/stocktake/overview`, { storeCode: "1013" }],
    ["GET", COUNTS, { storeCode: "1013", status: "submitted", page: 1, pageSize: 30 }],
    ["POST", COUNTS, { storeCode: "1013" }],
    ["GET", `${COUNTS}/c%2F1/review`, undefined],
    ["GET", `${COUNTS}/c%2F1`, undefined],
    ["GET", `${COUNTS}/c1/lookup`, { code: "A&1" }],
    ["POST", `${COUNTS}/c1/entries`, { entries: [entry] }],
  ]);

  // ───────── 盘点：区域、提交、作废、待认领 ─────────
  data = {};
  await stocktake.startCount("1013", "a1");
  await stocktake.createArea("1013", "过道 1");
  await stocktake.updateArea("a/1", { isActive: false });
  await stocktake.deleteArea("a/1");
  await stocktake.sortAreas("1013", ["a2", "a1"]);
  await stocktake.fetchSalesToday({ storeCode: "1013", productCode: "P1", setCodeId: "" });
  await stocktake.submitCount("c1", "v1", [{ productCode: "P1", setCodeId: "", action: "zero" }]);
  await stocktake.voidCount("c1", "in-progress", "  点错了 ");
  await stocktake.voidCount("c1", "submitted", " ");
  await stocktake.saveUnclaimed("c1", { entryId: "e1", code: "931", photoKey: "k1" });
  assert.deepEqual(calls.splice(0), [
    ["POST", COUNTS, { storeCode: "1013", areaGuid: "a1" }],
    ["POST", `${BASE}/stocktake/areas`, { storeCode: "1013", name: "过道 1" }],
    ["PUT", `${BASE}/stocktake/areas/a%2F1`, { isActive: false }],
    ["DELETE", `${BASE}/stocktake/areas/a%2F1`],
    ["POST", `${BASE}/stocktake/areas/sort`, { storeCode: "1013", areaGuids: ["a2", "a1"] }],
    ["GET", `${BASE}/stocktake/sales-today`, { storeCode: "1013", productCode: "P1", setCodeId: "" }],
    ["POST", `${COUNTS}/c1/submit`, { version: "v1", missing: [{ productCode: "P1", setCodeId: "", action: "zero" }] }],
    ["POST", `${COUNTS}/c1/void`, { status: "in-progress", reason: "点错了" }],
    ["POST", `${COUNTS}/c1/void`, { status: "submitted" }],
    ["POST", `${COUNTS}/c1/unclaimed`, { entryId: "e1", code: "931", photoKey: "k1" }],
  ]);

  // ───────── 自用、损耗、其它出入库 ─────────
  const booking = { adjustmentGuid: "j1", kind: "write-off", quantity: 2 };
  data = { adjustments: [booking], stock: withoutChildren };
  const input = {
    storeCode: "1013", requestId: "r1", kind: "write-off" as const, productCode: "P1",
    items: [{ setCodeId: "", quantity: 2 }], reason: "damaged" as const, photoKeys: [],
  };
  const booked = { adjustments: [{ ...booking, photoUrls: [] }], stock: itemOf("P1") };
  assert.deepEqual(await adjustments.createAdjustment(input), booked);
  assert.deepEqual(await adjustments.undoAdjustment("j/1"), booked);
  data = { status: "found", product: withoutChildren };
  assert.deepEqual(await adjustments.lookupAdjustmentProduct({ storeCode: "1013", code: "931" }), { status: "found", product: itemOf("P1"), candidates: [] });
  data = { total: 1, items: [booking] };
  const listed = await adjustments.fetchAdjustments({ storeCode: "1013", kinds: ["store-use", "write-off"], date: "2027-01-01", page: 1, pageSize: 30 });
  assert.deepEqual(listed.items, booked.adjustments);
  assert.deepEqual(calls.splice(0), [
    ["POST", `${BASE}/adjustments`, input],
    ["POST", `${BASE}/adjustments/j%2F1/undo`],
    ["GET", `${BASE}/adjustments/lookup`, { storeCode: "1013", code: "931" }],
    ["GET", `${BASE}/adjustments`, { storeCode: "1013", kinds: "store-use,write-off", from: "2027-01-01", to: "2027-01-01", page: 1, pageSize: 30 }],
  ]);

  console.log("api.test.ts: ok");
}

void run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

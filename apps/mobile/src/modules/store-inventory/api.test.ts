// 库存接口：地址、参数和提交内容；后端省略了空数组字段时页面不能崩。
import assert from "node:assert/strict";
import Module from "node:module";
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
  assert.deepEqual(calls, [
    ["GET", `${BASE}/stocks/summary`, { storeCode: "1013" }],
    ["GET", `${BASE}/receipts/summary`, { storeCode: "1013" }],
    ["POST", `${BASE}/receipts/order/a%2Fb/receive`, { version: "v1", lines: [{ lineGuid: "l1", quantity: 3 }] }],
    ["POST", `${BASE}/receipts/invoice/g1/undo`, { reason: "other", note: "到货时漏数了" }],
    ["POST", `${BASE}/receipts/invoice/g1/undo`, { reason: "wrong-document" }],
  ]);

  console.log("api.test.ts: ok");
}

void run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

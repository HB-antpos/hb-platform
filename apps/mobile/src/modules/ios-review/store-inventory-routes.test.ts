// 审核模式的库存演示数据：用真正的接口函数去请求，页面会发的每个请求都要登记过；
// 各页的数字要互相对得上，入库、撤销之后一起变，退出审核后复原。
import assert from "node:assert/strict";
import Module from "node:module";
import axios from "axios";
import { resetIosReviewAppRouteState } from "./app-routes";
import { createIosReviewDataStore } from "./data-store";
import { IOS_REVIEW_SAMPLE_BARCODE } from "./helpers";
import { createIosReviewAxiosAdapter, createIosReviewTransport } from "./transport";
import { unwrapApiEnvelope } from "../../shared/api/api-envelope";
import type { StockFigures } from "../store-inventory/types";

// 布里斯班 2027-01-02 00:30，UTC 还是前一天：日期必须按分店当地算。
const NOW = new Date("2027-01-01T14:30:00Z");
const TODAY = "2027-01-02";
const STORE = "REV001";

async function run() {
  const dataStore = createIosReviewDataStore(NOW);
  const client = axios.create({ adapter: createIosReviewAxiosAdapter(createIosReviewTransport(dataStore)) });
  client.interceptors.response.use((response) => ({ ...response, data: unwrapApiEnvelope(response.data) }));
  const filename = require.resolve("../../shared/api/client");
  const clientModule = new Module(filename);
  Object.assign(clientModule, { filename, loaded: true, exports: { apiClient: client } });
  require.cache[filename] = clientModule;
  const api = await import("../store-inventory/api");
  const { lookupStock, openReceiptCount, toReceiptListQuery, toStockListQuery } = await import("../store-inventory/logic");

  const list = (filter: Parameters<typeof toStockListQuery>[1]["filter"], keyword = "", sort: Parameters<typeof toStockListQuery>[1]["sort"] = "cover") =>
    api.fetchStocks(toStockListQuery(STORE, { filter, keyword, sort }, 1));

  // ───────── 分店 ─────────
  const { canManage, stores } = await api.fetchInventoryStores();
  assert.equal(canManage, true);
  assert.equal(stores.length, 28);
  assert.deepEqual(stores.filter((store) => store.isEnabled).map((store) => store.storeCode), [STORE], "只有一家启用了库存，其余保持原来的样子");
  assert.equal(stores[0].today, TODAY);

  // ───────── 列表、汇总、商品页的数字对得上 ─────────
  const all = (await list("all")).items;
  const untracked = (await list("none")).items;
  const summary = await api.fetchStockSummary(STORE);
  assert.equal(summary.productCount, all.length);
  assert.equal(summary.untrackedCount, untracked.length);
  assert.equal(summary.accumulatedCount + summary.predictedCount + summary.countedCount, summary.productCount);
  assert.equal(summary.lowStockCount, (await list("low")).total);
  assert.equal(summary.attentionCount, (await list("attention")).total);
  assert.ok(summary.lowStockCount > 0 && summary.attentionCount > 0 && summary.predictedCount > 0 && summary.untrackedCount > 0, "每种情况至少有一个能看");
  assert.ok(all.some((item) => item.confidence === "credible") && all.some((item) => item.confidence === "reference"), "两种可信度都有");
  const covers = all.map((item) => item.daysOfCover ?? Infinity);
  assert.deepEqual(covers, [...covers].sort((a, b) => a - b), "能卖天数少的在前");
  const sales = (await list("all", "", "sales")).items.map((item) => item.sales28Days);
  assert.deepEqual(sales, [...sales].sort((a, b) => b - a), "销量多的在前");

  for (const item of [...all, ...untracked]) {
    const detail = await api.fetchStockDetail(STORE, item.productCode);
    assert.deepEqual(detail.item, item, `${item.productCode} 商品页和列表一致`);
    const parts: readonly (StockFigures & { setCodeId: string })[] = item.children.length > 0 ? item.children : [{ ...item, setCodeId: "" }];
    for (const part of parts) {
      const steps = detail.explanations.find((explanation) => explanation.setCodeId === part.setCodeId)?.steps ?? [];
      if (item.source === "none") {
        assert.deepEqual(steps, []);
        assert.equal(part.quantity, undefined);
        continue;
      }
      const last = steps[steps.length - 1];
      assert.equal(part.quantity, last.resetToZero ? 0 : last.balance, `${item.productCode} 一步步算下来等于当前库存`);
    }
    if (item.children.length > 0) {
      assert.equal(item.quantity, item.children.reduce((total, child) => total + (child.quantity ?? 0), 0), "套装合计是各子项相加");
    }
    // 翻到底，全部流水加起来。
    const movements = [];
    for (let page = 1; ; page += 1) {
      const result = await api.fetchStockMovements({ storeCode: STORE, productCode: item.productCode, page, pageSize: 30 });
      movements.push(...result.items);
      if (movements.length >= result.total) break;
    }
    assert.equal(new Set(movements.map((movement) => movement.id)).size, movements.length, "流水编号不重复，列表要拿它当键");
    const days = movements.map((movement) => movement.at.slice(0, 10));
    assert.deepEqual(days, [...days].sort().reverse(), "新的在前");
    // 某一天的小票和那天的销售合计一样多。
    const sale = movements.find((movement) => movement.kind === "sale");
    assert.ok(sale);
    const tickets = await api.fetchStockTickets({ storeCode: STORE, productCode: item.productCode, date: sale.at.slice(0, 10) });
    assert.equal(tickets.reduce((total, ticket) => total + ticket.quantity, 0), -sale.quantity);
  }

  // ───────── 扫码 ─────────
  const search = async (filter: "all" | "none", keyword: string) => (await list(filter, keyword)).items;
  assert.deepEqual(await lookupStock(IOS_REVIEW_SAMPLE_BARCODE, search), { kind: "open", target: { productCode: "REV-PROD-001" } });
  const set = all.find((item) => item.children.length > 0);
  assert.ok(set);
  const child = set.children[1];
  assert.deepEqual(await lookupStock(child.barcode ?? "", search), { kind: "open", target: { productCode: set.productCode, setCodeId: child.setCodeId } });
  const childMovements = (await api.fetchStockMovements({ storeCode: STORE, productCode: set.productCode, setCodeId: child.setCodeId, page: 1, pageSize: 200 })).items;
  const firstReceipt = childMovements.filter((movement) => movement.quantity > 0).map((movement) => movement.at.slice(0, 10)).sort()[0];
  assert.equal(
    childMovements.filter((movement) => movement.at.slice(0, 10) >= firstReceipt).reduce((total, movement) => total + movement.quantity, 0),
    child.quantity,
    "从第一次进货起，子项自己的流水加起来就是它的库存",
  );

  // ───────── 商品查询页的库存卡片 ─────────
  const brief = await api.fetchProductStock(STORE, set.productCode);
  assert.deepEqual([brief.enabled, brief.items[0]], [true, set]);
  assert.deepEqual((await api.fetchProductStock(STORE, untracked[0].productCode)).items, [], "没有库存数据的不返回");
  const elsewhere = await api.fetchProductStock("REV002", set.productCode);
  assert.deepEqual([elsewhere.enabled, elsewhere.items], [false, []], "没启用的店什么都不显示");

  // ───────── 单据 ─────────
  const documents = async (kind: "open" | "today" | "received") => (await api.fetchReceipts(toReceiptListQuery(STORE, kind, "", 1))).items;
  const open = await documents("open");
  assert.equal(openReceiptCount(await api.fetchReceiptSummary(STORE)), open.length, "角标上的张数就是待入库列表的张数");
  for (const document of [...open, ...await documents("received")]) {
    const detail = await api.fetchReceipt(document.documentType, document.documentGuid);
    assert.deepEqual(detail.document, document);
    assert.equal(detail.lines.length, document.lineCount);
    assert.equal(detail.lines.filter((line) => line.state === "unmatched").length, document.unmatchedCount);
  }

  // ───────── 入库：改过的按改的，没改的按单据；库存、汇总、流水一起变 ─────────
  const target = open.find((document) => document.status === "pending" && document.documentType === "invoice");
  assert.ok(target, "要有一张待入库的进货单能演示");
  const detail = await api.fetchReceipt("invoice", target.documentGuid);
  const setLine = detail.lines.find((line) => line.children.length > 0);
  const plainLine = detail.lines.find((line) => line.children.length === 0);
  assert.ok(setLine && plainLine, "这张单要同时有套装和普通商品");
  const stockOf = async (productCode: string | undefined) => (await api.fetchStockDetail(STORE, productCode ?? "")).item;
  const before = { set: await stockOf(setLine.productCode), plain: await stockOf(plainLine.productCode), summary: await api.fetchReceiptSummary(STORE) };
  const receiveAsListed = async () =>
    api.receiveReceipt("invoice", target.documentGuid, (await api.fetchReceipt("invoice", target.documentGuid)).version, []);
  const outcome = await api.receiveReceipt("invoice", target.documentGuid, detail.version, [
    { lineGuid: plainLine.lineGuid, quantity: 20 },
    { lineGuid: setLine.lineGuid, children: setLine.children.map((part, index) => ({ setCodeId: part.setCodeId, quantity: index === 0 ? 10 : 12 })) },
  ]);
  assert.deepEqual([outcome.status, outcome.lineCount], ["received", detail.lines.length]);
  const after = { set: await stockOf(setLine.productCode), plain: await stockOf(plainLine.productCode), summary: await api.fetchReceiptSummary(STORE) };
  assert.equal(after.plain.quantity, (before.plain.quantity ?? 0) + 20);
  assert.deepEqual(after.set.children.map((part, index) => (part.quantity ?? 0) - (before.set.children[index].quantity ?? 0)), [10, 12, 12]);
  assert.equal(openReceiptCount(after.summary), openReceiptCount(before.summary) - 1);
  assert.equal(after.summary.receivedTodayQuantity, before.summary.receivedTodayQuantity + outcome.quantity);
  const received = (await documents("today")).find((document) => document.documentGuid === target.documentGuid);
  assert.ok(received?.canUndo && !received.canReceive);
  assert.equal(received.receivedQuantity, outcome.quantity);

  // 拿着入库之前的那一版再来入：不入，要重新核对。
  await assert.rejects(api.receiveReceipt("invoice", target.documentGuid, detail.version, []), { code: "DOCUMENT_CHANGED" });
  assert.equal((await stockOf(plainLine.productCode)).quantity, after.plain.quantity);

  // ───────── 撤销：库存减回去，流水留一正一反两条，单据回到待入库 ─────────
  const undone = await api.undoReceipt("invoice", target.documentGuid, "wrong-quantity", "");
  assert.deepEqual([undone.status, undone.quantity], ["pending", -outcome.quantity]);
  assert.equal((await stockOf(plainLine.productCode)).quantity, before.plain.quantity);
  assert.equal(openReceiptCount(await api.fetchReceiptSummary(STORE)), openReceiptCount(before.summary));
  const again = (await api.fetchReceipt("invoice", target.documentGuid)).document;
  assert.deepEqual([again.undoReason, again.canReceive, again.canUndo, again.receivedAt], ["wrong-quantity", true, false, undefined]);
  const history = (await api.fetchStockMovements({ storeCode: STORE, productCode: plainLine.productCode ?? "", page: 1, pageSize: 200 })).items
    .filter((movement) => movement.documentGuid === target.documentGuid);
  assert.deepEqual(history.map((movement) => [movement.quantity, movement.isReversal, movement.isReversed]).sort(), [[-20, true, false], [20, false, true]]);
  assert.equal(new Set(history.map((movement) => movement.id)).size, 2);

  // 再入一次、再撤一次，流水编号仍然不重复。
  await receiveAsListed();
  assert.equal((await stockOf(plainLine.productCode)).quantity, (before.plain.quantity ?? 0) + plainLine.documentQuantity, "不改实收就按单据数量入");
  await api.undoReceipt("invoice", target.documentGuid, "other", "演示");
  const twice = (await api.fetchStockMovements({ storeCode: STORE, productCode: plainLine.productCode ?? "", page: 1, pageSize: 200 })).items;
  assert.equal(new Set(twice.map((movement) => movement.id)).size, twice.length);
  assert.equal(twice.find((movement) => movement.reason === "other")?.note, "演示");

  // ───────── 退出审核后复原 ─────────
  await receiveAsListed();
  resetIosReviewAppRouteState(dataStore);
  assert.deepEqual(await api.fetchReceipt("invoice", target.documentGuid), detail);

  console.log("store-inventory-routes.test.ts: ok");
}

void run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

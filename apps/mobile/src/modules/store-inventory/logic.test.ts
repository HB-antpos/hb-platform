// 库存各页的纯逻辑：选哪家店、数字和日期怎么显示、列表筛选、扫码定位、核对实收。口径和网页端同名文件一致。
import assert from "node:assert/strict";
import test from "node:test";
import {
  barcodeTail,
  buildReceiveLines,
  buildReceiveRows,
  coverOf,
  createReceiveDraft,
  draftOf,
  effectiveSort,
  forecastGapOf,
  formatAverage,
  formatQuantity,
  formatSigned,
  isDraftChanged,
  isReceivedOnSign,
  isSameStockView,
  keepFirstPage,
  lookupStock,
  matchStockCode,
  mergePages,
  needsYear,
  nextPageOf,
  openReceiptCount,
  parseReceived,
  parseStockFilter,
  pickInventoryStore,
  receiptAction,
  receivedSetsText,
  shortfallOf,
  slotsOf,
  summarizeReceive,
  toReceiptListQuery,
  toStockListQuery,
  visibleStockFilters,
} from "./logic";
import { storeInventoryKeys } from "./query-keys";
import { childOf, detailOf, documentOf, itemOf, lineOf, partOf, storeOf, TODAY } from "./test-data";
import type { ReceiptSummary, StockItem, StockSummary } from "./types";

test("打开哪家店：这页切换过的 → App 当前选的 → 第一家；选的店没启用就不用它", () => {
  const stores = [storeOf("1002"), storeOf("1013")];
  assert.equal(pickInventoryStore(stores, "1013", "1002")?.storeCode, "1013");
  assert.equal(pickInventoryStore(stores, null, "1013")?.storeCode, "1013");
  assert.equal(pickInventoryStore(stores, null, "1099")?.storeCode, "1002");
  assert.equal(pickInventoryStore(stores, null, undefined)?.storeCode, "1002");
  assert.equal(pickInventoryStore([], "1013", "1013"), null);
});

test("数字：千分位、负号、没有数据不显示成 0", () => {
  assert.equal(formatQuantity(1234.5), "1,234.5");
  assert.equal(formatQuantity(-3), "−3");
  assert.equal(formatQuantity(0), "0");
  assert.equal(formatQuantity(undefined), "—");
  assert.equal(formatSigned(24), "+24");
  assert.equal(formatSigned(-20), "−20");
  assert.equal(formatSigned(0), "0");
  assert.deepEqual([0, 0.04, 1.26, 12].map(formatAverage), ["0", "0.04", "1.3", "12"]);
});

test("还能卖几天：满 7 天不算低库存，和接口同一条线", () => {
  assert.deepEqual(coverOf({}), { kind: "unknown" }, "没有库存数据");
  assert.deepEqual(coverOf({ quantity: 0, daysOfCover: 0 }), { kind: "out" });
  assert.deepEqual(coverOf({ quantity: -2 }), { kind: "out" });
  assert.deepEqual(coverOf({ quantity: 9 }), { kind: "unknown" }, "近 28 天没卖过，算不出天数");
  assert.deepEqual(coverOf({ quantity: 9, daysOfCover: 6.8 }), { kind: "days", days: 6, isLow: true });
  assert.deepEqual(coverOf({ quantity: 9, daysOfCover: 7 }), { kind: "days", days: 7, isLow: false });
});

test("预测差多少：按实盘算百分比；实盘是 0 的没有百分比", () => {
  assert.deepEqual(forecastGapOf(38, 34), { difference: 4, percent: 12 });
  assert.deepEqual(forecastGapOf(30.1, 34.4), { difference: -4.3, percent: 13 });
  assert.deepEqual(forecastGapOf(5, 0), { difference: 5, percent: null });
});

test("离今天快一年的日期要带年份", () => {
  assert.equal(needsYear("2026-12-28T09:00:00", TODAY), false, "刚跨年的不用");
  assert.equal(needsYear("2026-01-05", TODAY), true);
});

test("翻页：没取完才有下一页；空的一页也停，免得总数偏大时一直翻", () => {
  const page = (size: number, number: number, total: number) => ({ items: new Array(size).fill(0), total, page: number });
  assert.equal(nextPageOf(page(50, 1, 120), [page(50, 1, 120)]), 2);
  assert.equal(nextPageOf(page(20, 3, 120), [page(50, 1, 120), page(50, 2, 120), page(20, 3, 120)]), undefined);
  assert.equal(nextPageOf(page(0, 2, 120), [page(50, 1, 120), page(0, 2, 120)]), undefined);
});

test("接起各页：翻页时前面多了一条，同一条会在两页里都出现，只留第一次的", () => {
  const pages = [{ items: [{ id: "a", at: 1 }, { id: "b", at: 1 }] }, { items: [{ id: "b", at: 2 }, { id: "c", at: 2 }] }];
  assert.deepEqual(mergePages({ pages }, (item) => item.id), [{ id: "a", at: 1 }, { id: "b", at: 1 }, { id: "c", at: 2 }]);
  assert.deepEqual(mergePages(undefined, String), []);
});

test("下拉刷新：列表缓存只留第一页，别的缓存原样", () => {
  assert.deepEqual(keepFirstPage({ pages: [1, 2, 3], pageParams: [1, 2, 3], extra: true }), { pages: [1], pageParams: [1], extra: true });
  const single = { productCount: 3 };
  assert.equal(keepFirstPage(single), single);
  assert.equal(keepFirstPage(undefined), undefined);
});

// ---- 库存列表 ----

const summary: StockSummary = {
  storeCode: "1013", productCount: 30, countedCount: 0, accumulatedCount: 10, predictedCount: 20,
  lowStockCount: 0, attentionCount: 0, untrackedCount: 5,
};

test("筛选胶囊：没有这种商品的不放；正按它看着的要留着", () => {
  assert.deepEqual(visibleStockFilters(summary, "all"), ["all", "accumulated", "predicted", "low", "attention", "none"]);
  assert.deepEqual(visibleStockFilters(summary, "counted"), ["all", "counted", "accumulated", "predicted", "low", "attention", "none"]);
  assert.deepEqual(visibleStockFilters(undefined, "none"), ["all", "low", "attention", "none"], "汇总还没取到时先放固定的几个");
  assert.equal(parseStockFilter("attention"), "attention");
  assert.equal(parseStockFilter("whatever"), "all");
});

test("筛选换成接口参数：状态和来源二选一，各种排序的方向", () => {
  const query = (filter: Parameters<typeof parseStockFilter>[0], sort: "cover" | "quantity" | "sales" | "received" = "cover", keyword = "") =>
    toStockListQuery("1013", { filter: parseStockFilter(filter), sort, keyword }, 2);
  assert.deepEqual(query("all"), {
    storeCode: "1013", source: undefined, status: undefined, keyword: undefined, sort: "cover", descending: false, page: 2, pageSize: 50,
  });
  assert.deepEqual([query("low").status, query("low").source], ["low", undefined]);
  assert.deepEqual([query("attention").status, query("attention").source], ["attention", undefined]);
  assert.deepEqual([query("predicted").status, query("predicted").source], [undefined, "predicted"]);
  assert.deepEqual([query("none").source, query("none").sort, query("none").descending], ["none", "sales", true], "没有库存数据的只有销量可排");
  assert.equal(query("all", "quantity").descending, false);
  assert.equal(query("all", "sales").descending, true);
  assert.equal(query("all", "received").descending, true);
  assert.equal(query("all", "cover", "KI09").keyword, "KI09");
  assert.equal(effectiveSort({ filter: "low", sort: "received" }), "received");
});

test("打字搜索时先留着上一次的结果；换了分店、筛选或排序不能留", () => {
  const filters = { filter: "all", keyword: "", sort: "cover" } as const;
  const current = storeInventoryKeys.stocks("1013", { ...filters, keyword: "mug" });
  assert.equal(isSameStockView(storeInventoryKeys.stocks("1013", filters), current), true);
  assert.equal(isSameStockView(storeInventoryKeys.stocks("1002", filters), current), false);
  assert.equal(isSameStockView(storeInventoryKeys.stocks("1013", { ...filters, filter: "low" }), current), false);
  assert.equal(isSameStockView(storeInventoryKeys.stocks("1013", { ...filters, sort: "sales" }), current), false);
  assert.equal(isSameStockView(undefined, current), false);
});

// ---- 扫码定位 ----

const mug = itemOf("MUG", { itemNumber: "MG-1", barcode: "9412345678905" });
const giftSet = itemOf("SET", {
  itemNumber: "KI093120",
  barcode: "9400000000017",
  children: [
    childOf("c1", { itemNumber: "KI093120-01", barcode: "9400000000024" }),
    childOf("c2", { itemNumber: "KI093120-02", barcode: "9400000000031" }),
    childOf("c3", { itemNumber: "KI093120-03", barcode: "9400000000031" }),
  ],
});

test("扫到的码：主码打开商品，子项码直接打开那个子项，几个子项共用一个码打开整个套装", () => {
  const items = [mug, giftSet];
  assert.deepEqual(matchStockCode(items, "9412345678905"), { productCode: "MUG" });
  assert.deepEqual(matchStockCode(items, " ki093120-01 "), { productCode: "SET", setCodeId: "c1" }, "货号不分大小写");
  assert.deepEqual(matchStockCode(items, "9400000000031"), { productCode: "SET" }, "两个子项共用的码分不出是哪个");
  assert.equal(matchStockCode(items, "94"), null, "只是包含的不算，列出来让人选");
  assert.deepEqual(matchStockCode([mug], "一品多码的副码"), { productCode: "MUG" }, "只搜到一个就是它");
  const twin = itemOf("MUG2", { barcode: "9412345678905" });
  assert.equal(matchStockCode([mug, twin], "9412345678905"), null, "两个商品同一个条码，不替人选");
});

test("扫码查找：有库存数据的和没有的一起找，再依次试前导 0 的写法", async () => {
  const searched: string[] = [];
  const searchIn = (stock: { all?: Record<string, StockItem[]>; none?: Record<string, StockItem[]> }) =>
    async (filter: "all" | "none", keyword: string) => {
      searched.push(`${filter}:${keyword}`);
      return stock[filter]?.[keyword] ?? [];
    };
  assert.deepEqual(await lookupStock("MG-1", searchIn({ all: { "MG-1": [mug] } })), { kind: "open", target: { productCode: "MUG" } });
  assert.deepEqual(searched.splice(0), ["all:MG-1", "none:MG-1"]);
  assert.deepEqual(
    await lookupStock("MG-1", searchIn({ none: { "MG-1": [mug] } })),
    { kind: "open", target: { productCode: "MUG" } },
    "没有库存数据的也打得开",
  );
  searched.length = 0;
  const padded = itemOf("PAD", { barcode: "0412345678905" });
  assert.deepEqual(
    await lookupStock("412345678905", searchIn({ all: { "0412345678905": [padded] } })),
    { kind: "open", target: { productCode: "PAD" } },
    "iPhone 相机会去掉条码的前导 0",
  );
  assert.deepEqual(searched, ["all:412345678905", "none:412345678905", "all:0412345678905", "none:0412345678905"]);
  const two = [mug, giftSet];
  assert.deepEqual(await lookupStock("94", searchIn({ all: { "94": two } })), { kind: "list", filter: "all", keyword: "94" });
  assert.deepEqual(await lookupStock("94", searchIn({ none: { "94": two } })), { kind: "list", filter: "none", keyword: "94" });
  assert.equal(await lookupStock("nothing", searchIn({})), null);
});

test("条码尾号只在够长的时候写", () => {
  assert.equal(barcodeTail("9412345678905"), "8905");
  assert.equal(barcodeTail("123"), null);
  assert.equal(barcodeTail(undefined), null);
});

// ---- 入库单据 ----

test("三种单据列表的接口参数", () => {
  assert.deepEqual(toReceiptListQuery("1013", "open", "", 1), {
    storeCode: "1013", status: "open", receivedToday: undefined, keyword: undefined, page: 1, pageSize: 30,
  });
  const today = toReceiptListQuery("1013", "today", "", 1);
  assert.deepEqual([today.status, today.receivedToday], [undefined, true], "今天只入了一部分的也要在，不能限定已入库");
  const received = toReceiptListQuery("1013", "received", "B-27", 3);
  assert.deepEqual([received.status, received.receivedToday, received.keyword, received.page], ["received", undefined, "B-27", 3]);
});

test("待入库的张数：待入库加入了一部分的；没取到当 0", () => {
  const receipts: ReceiptSummary = {
    pendingInvoiceCount: 4, pendingOrderCount: 2, partialCount: 1,
    receivedTodayQuantity: 0, receivedTodayInvoiceCount: 9, receivedTodayOrderCount: 9,
  };
  assert.equal(openReceiptCount(receipts), 7);
  assert.equal(openReceiptCount(undefined), 0);
});

test("单据卡的按钮：签收会自动入库的让人去签收，不能入库的只能看", () => {
  const store = { autoReceiveOnSign: true };
  const order = documentOf({ documentType: "order", cartonCount: 5, signedCartonCount: 2, status: "partial" });
  assert.equal(receiptAction(order, store, true), "sign");
  assert.equal(receiptAction(order, store, false), "view", "没有签收入口的账号只能看");
  assert.equal(receiptAction(order, { autoReceiveOnSign: false }, true), "receiveRest", "这家店关掉了签收自动入库");
  assert.equal(receiptAction({ ...order, signedCartonCount: 5 }, store, true), "receiveRest", "箱都签收了还差一些，补入库");
  assert.equal(receiptAction(documentOf(), store, true), "receive");
  assert.equal(receiptAction(documentOf({ documentType: "order" }), store, true), "receive", "没有装箱的订单没东西可签");
  assert.equal(receiptAction(documentOf({ canReceive: false }), store, true), "view");
  assert.equal(isReceivedOnSign(documentOf({ documentType: "order", cartonCount: 3 }), store), true, "一箱都没签收");
  // 后台不再自动入的，不能还叫人去签收。
  const undone = { ...order, status: "pending", undoneAt: "2026-12-31T10:00:00" } as const;
  assert.equal(receiptAction(undone, store, true), "receive", "撤销过的，签收也不会再自动入");
  assert.equal(receiptAction({ ...order, method: "manual" }, store, true), "receiveRest", "有人手动入过的也一样");
  assert.equal(receiptAction({ ...order, method: "on-sign" }, store, true), "sign", "前几箱是签收时自动入的，后面的照旧");
});

// ---- 核对实收 ----

const mixed = detailOf([
  lineOf("plain"),
  lineOf("set", { documentQuantity: 12, remainingQuantity: 12, children: [partOf("a", 12), partOf("b", 12), partOf("c", 12)] }),
  lineOf("unmatched", { state: "unmatched" }),
  lineOf("done", { state: "received", receivedQuantity: 24, remainingQuantity: 0 }),
  lineOf("ignored", { state: "ignored", documentQuantity: 0, remainingQuantity: 0 }),
]);
const draft = createReceiveDraft(mixed);

test("一开始按单据上的数填好；没匹配、入过的没有格子；没改过的行不交给接口", () => {
  assert.deepEqual(draft, { plain: "24", "set/a": "12", "set/b": "12", "set/c": "12" });
  assert.deepEqual(summarizeReceive(mixed, draft), {
    lineCount: 2, quantity: 60, short: 0, over: 0, blankCount: 0, unmatchedCount: 1, hasSets: true,
  });
  assert.deepEqual(buildReceiveLines(mixed, draft), []);
  assert.equal(isDraftChanged(draft, { ...draft }), false);
  assert.deepEqual(buildReceiveRows(mixed.lines).map((row) => row.key), ["plain", "set", "set/a", "set/b", "set/c", "unmatched", "done", "ignored"]);
});

test("改过实收：只交改过的行；套装改了一个子项，整行的子项一起交", () => {
  const changed = { ...draft, plain: "18", "set/b": "10" };
  assert.deepEqual(summarizeReceive(mixed, changed), {
    lineCount: 2, quantity: 52, short: 8, over: 0, blankCount: 0, unmatchedCount: 1, hasSets: true,
  });
  assert.deepEqual(buildReceiveLines(mixed, changed), [
    { lineGuid: "plain", quantity: 18 },
    {
      lineGuid: "set",
      children: [{ setCodeId: "a", quantity: 12 }, { setCodeId: "b", quantity: 10 }, { setCodeId: "c", quantity: 12 }],
    },
  ]);
  assert.equal(isDraftChanged(draft, changed), true);
  const slots = slotsOf(mixed.lines[1]);
  assert.equal(receivedSetsText(slots, draft), "12", "各子项一样就是收到几套");
  assert.equal(receivedSetsText(slots, changed), "", "不一样就空着");
  assert.deepEqual(buildReceiveLines(mixed, { ...draft, plain: "0" }), [{ lineGuid: "plain", quantity: 0 }], "一件都没到");
  assert.equal(summarizeReceive(mixed, { ...draft, plain: "" }).blankCount, 1, "清空的算没填，不能当成按单据全收");
});

test("少收和多收各算各的：抵消了也不能说成和单据一样", () => {
  const { quantity, short, over } = summarizeReceive(mixed, { ...draft, plain: "30", "set/a": "6" });
  assert.deepEqual([quantity, short, over], [60, 6, 6]);
});

test("单据写的就是某一个子项的码：只进那一个，一行就够，不按整套算", () => {
  const single = detailOf([lineOf("one", { documentQuantity: 12, remainingQuantity: 12, children: [partOf("b", 12)] })]);
  const rows = buildReceiveRows(single.lines);
  assert.deepEqual(rows.map((row) => [row.key, row.child?.setCodeId, row.isNested]), [["one/b", "b", false]]);
  const initial = createReceiveDraft(single);
  assert.deepEqual(initial, { "one/b": "12" });
  assert.deepEqual([summarizeReceive(single, initial).quantity, summarizeReceive(single, initial).hasSets], [12, false]);
  assert.deepEqual(buildReceiveLines(single, { "one/b": "10" }), [{ lineGuid: "one", children: [{ setCodeId: "b", quantity: 10 }] }]);
});

test("核对到一半单据变过：没变的格子留着填过的，变了的从新单据上的数重新开始", () => {
  const before = detailOf([
    lineOf("same", { productCode: "P1" }),
    lineOf("more", { productCode: "P2" }),
    lineOf("rematched", { productCode: "P3" }),
    lineOf("gone", { productCode: "P4" }),
    lineOf("set", { productCode: "S", children: [partOf("a", 12), partOf("b", 12)] }),
  ]);
  const filled = { ...createReceiveDraft(before), same: "20", more: "20", rematched: "20", gone: "20", "set/a": "10", "set/b": "11" };
  const edited = { detail: before, draft: filled };
  assert.equal(draftOf(before, null).same, "24", "没填过就是单据上的数");
  assert.equal(draftOf(before, edited), filled, "还是那一份，填什么就是什么");
  const now = detailOf([
    lineOf("same", { productCode: "P1" }),
    lineOf("more", { productCode: "P2", documentQuantity: 30, remainingQuantity: 30 }),
    lineOf("rematched", { productCode: "P9" }),
    lineOf("added", { productCode: "P5" }),
    lineOf("set", { productCode: "S", children: [partOf("a", 12), partOf("b", 4)] }),
  ]);
  assert.deepEqual(draftOf(now, edited), {
    same: "20",
    more: "30",
    rematched: "24",
    added: "24",
    "set/a": "10",
    "set/b": "4",
  }, "改了数、换了商品、签收进来一部分的，都不能拿旧数去入");
});

test("入过一部分的套装：只剩没入够的子项能填", () => {
  const rest = detailOf([lineOf("set", { documentQuantity: 12, receivedQuantity: 6.67, remainingQuantity: 5.33, children: [partOf("a", 0), partOf("b", 12), partOf("c", 4)] })]);
  assert.deepEqual(createReceiveDraft(rest), { "set/b": "12", "set/c": "4" });
});

test("退货行：只填退了几件，交给接口时带上负号", () => {
  const returned = detailOf([lineOf("return", { documentQuantity: -3, remainingQuantity: -3 })]);
  assert.deepEqual(createReceiveDraft(returned), { return: "3" });
  assert.equal(summarizeReceive(returned, { return: "3" }).quantity, -3);
  assert.deepEqual(buildReceiveLines(returned, { return: "2" }), [{ lineGuid: "return", quantity: -2 }]);
  assert.equal(shortfallOf(-3, "2"), -1, "少退一件");
  const { short, over } = summarizeReceive(returned, { return: "2" });
  assert.deepEqual([short, over], [1, 0], "库存多了一件，但说的是少退");
});

test("填的字换成件数：改好之前不能入库的都返回空", () => {
  assert.deepEqual(["12", " 12.5 ", "12,5", "12.", "0"].map((text) => parseReceived(text)), [12, 12.5, 12.5, 12, 0]);
  assert.deepEqual(["", "  ", "abc", "-3", "1.234", "1e3", "1000001"].map((text) => parseReceived(text)), [null, null, null, null, null, null, null]);
  assert.equal(parseReceived(undefined), null);
  assert.equal(shortfallOf(24, "18"), -6);
  assert.equal(shortfallOf(24, ""), 0, "没填好的不算少");
});

test("小数相加不留尾巴", () => {
  const decimals = detailOf([lineOf("x", { remainingQuantity: 0.1 }), lineOf("y", { remainingQuantity: 0.2 })]);
  assert.equal(summarizeReceive(decimals, createReceiveDraft(decimals)).quantity, 0.3);
});

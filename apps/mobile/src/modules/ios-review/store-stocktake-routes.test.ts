// 审核模式的盘点和自用损耗：用真正的接口函数去请求。盘完、登记完，商品页、列表、流水的数字要一起变，还要互相对得上。
import assert from "node:assert/strict";
import Module from "node:module";
import test from "node:test";
import axios from "axios";
import { resetIosReviewAppRouteState } from "./app-routes";
import { createIosReviewDataStore } from "./data-store";
import { createIosReviewAxiosAdapter, createIosReviewTransport } from "./transport";
import { unwrapApiEnvelope } from "../../shared/api/api-envelope";
import type { EntryInput } from "../store-inventory/stocktake/types";

// 布里斯班 2027-01-22 15:30；20 天前盘的区域是这个月，3 天前的也是。
const NOW = new Date("2027-01-22T05:30:00Z");
const TODAY = "2027-01-22";
const STORE = "REV001";
const MUG = "REV-PROD-001";
const SET = "REV-PROD-003";
const CARD = "REV-PROD-006";
const BOX = "REV-PROD-007";

const dataStore = createIosReviewDataStore(NOW);
const client = axios.create({ adapter: createIosReviewAxiosAdapter(createIosReviewTransport(dataStore)) });
client.interceptors.response.use((response) => ({ ...response, data: unwrapApiEnvelope(response.data) }));
const filename = require.resolve("../../shared/api/client");
const clientModule = new Module(filename);
Object.assign(clientModule, { filename, loaded: true, exports: { apiClient: client } });
require.cache[filename] = clientModule;

/** 每个用例从头开始：相当于退出审核模式再进来。 */
async function setup() {
  resetIosReviewAppRouteState(dataStore);
  const inventory = await import("../store-inventory/api");
  const stocktake = await import("../store-inventory/stocktake/api");
  const adjustments = await import("../store-inventory/adjustments/api");
  const stockOf = async (productCode: string) => (await inventory.fetchStockDetail(STORE, productCode)).item;
  const movementsOf = async (productCode: string) =>
    (await inventory.fetchStockMovements({ storeCode: STORE, productCode, page: 1, pageSize: 500 })).items;
  const areaNamed = async (name: string) => {
    const area = (await stocktake.fetchOverview(STORE)).areas.find((item) => item.name === name);
    assert.ok(area, name);
    return area;
  };
  return { inventory, stocktake, adjustments, stockOf, movementsOf, areaNamed };
}

let sequence = 0;
const entryOf = (patch: Partial<EntryInput>): EntryInput => ({ entryId: `e${++sequence}`, mode: "add", quantity: 1, secondsAgo: 0, ...patch });

test("区域各有各的样子：刚盘过、别人正在盘、很久没盘、没盘过、停用的排最后", async () => {
  const { stocktake } = await setup();
  const overview = await stocktake.fetchOverview(STORE);
  assert.deepEqual(overview.areas.map(({ name, isActive, daysSinceCounted, openCount }) => [name, isActive, daysSinceCounted, openCount?.counterName]), [
    ["Aisle 1", true, 3, undefined],
    ["Aisle 2", true, undefined, "Emma"],
    ["Aisle 3", true, 20, undefined],
    ["Checkout", true, undefined, undefined],
    ["Window display", false, undefined, undefined],
  ]);
  assert.deepEqual([overview.areaCount, overview.countedAreaCountThisMonth, overview.untrackedProductCount], [4, 2, 1]);
});

test("盘过的商品从盘点那一刻起算，流水加起来等于现在的库存", async () => {
  const { inventory, stockOf, movementsOf } = await setup();
  const { item, explanations } = await inventory.fetchStockDetail(STORE, MUG);
  const [count, ...later] = explanations[0].steps;
  assert.equal(item.source, "counted");
  assert.equal(item.lastCountedAt, count.count?.countedAt);
  assert.equal(count.count?.areaName, "Aisle 1");
  assert.equal(count.balance, 21 + 24 + 3, "货架、存放的箱，加上另一个区域那 20 件卖剩的 3 件");
  assert.equal(later[later.length - 1].balance, item.quantity);
  const movements = await movementsOf(MUG);
  const firstReceipt = movements.filter((movement) => movement.quantity > 0).map((movement) => movement.at.slice(0, 10)).sort()[0];
  assert.equal(
    movements.filter((movement) => movement.at.slice(0, 10) >= firstReceipt).reduce((total, movement) => total + movement.quantity, 0),
    item.quantity,
  );
  const set = await stockOf(SET);
  assert.deepEqual([set.source, set.children.map((child) => child.source)], ["accumulated", ["counted", "counted", "accumulated"]], "有一个子项没盘，整套还不能算实盘");
});

test("开单 → 录数量 → 核对 → 提交：库存变成盘到的数；作废再退回去", async () => {
  const { inventory, stocktake, stockOf, movementsOf, areaNamed } = await setup();
  const area = await areaNamed("Aisle 1");
  const before = await stockOf(CARD);
  const detail = await stocktake.startCount(STORE, area.areaGuid);
  const { countGuid } = detail.count;
  assert.deepEqual(detail.expected.map((item) => [item.product.productCode, item.setCodeIds]), [[MUG, [""]], [CARD, [""]]]);
  assert.equal((await stocktake.startCount(STORE, area.areaGuid)).count.countGuid, countGuid, "没提交的接着盘，不另开一张");

  // 贺卡有三个码，扫哪个都算一个商品；同一条传两遍只记一次。
  const first = entryOf({ code: "9330000000062", quantity: 10 });
  const { results } = await stocktake.saveEntries(countGuid, [first, entryOf({ code: "9330000000178", quantity: 8 }), first]);
  assert.deepEqual(results.map((result) => [result.status, result.line?.shelfQuantity]), [["saved", 10], ["saved", 18], ["duplicate", 18]]);
  const answers = await stocktake.saveEntries(countGuid, [
    entryOf({ code: "9330000000031" }),
    entryOf({ code: "9330000000147", quantity: 5 }),
    entryOf({ productCode: BOX, setCodeId: "", quantity: 4, secondsAgo: 600 }),
    entryOf({ code: "000" }),
    entryOf({ code: "9330000000994" }),
    entryOf({ productCode: SET, setCodeId: "review-set-003-2", mode: "remove", quantity: 0 }),
  ]);
  assert.deepEqual(answers.results.map((result) => result.status), ["choose-child", "saved", "saved", "not-found", "not-tracked", "saved"]);
  assert.equal(answers.results[5].line, undefined, "删掉之后没有这一行");
  assert.equal(answers.count.lineCount, 2);
  assert.deepEqual((await stocktake.lookupCode(countGuid, "REV-CARD-006")).lines?.map((line) => line.shelfQuantity), [18]);
  assert.equal((await stocktake.fetchCount(countGuid)).lines.some((line) => line.result), false, "没提交之前不给看系统里的数");

  const review = await stocktake.fetchReview(countGuid);
  assert.deepEqual(review.missing.map((item) => [item.productCode, item.lastQuantity]), [[MUG, 21]]);
  assert.deepEqual([review.totals.noDataCount, review.totals.shortCount, review.totals.shortQuantity], [1, 1, (before.quantity ?? 0) - 18]);
  await assert.rejects(stocktake.submitCount(countGuid, review.version, []), { code: "COUNT_MISSING_UNDECIDED" });
  await stocktake.saveEntries(countGuid, [entryOf({ productCode: CARD, setCodeId: "", quantity: 2 })]);
  const keep = [{ productCode: MUG, setCodeId: "", action: "keep" as const }];
  await assert.rejects(stocktake.submitCount(countGuid, review.version, keep), { code: "COUNT_CHANGED" });
  await stocktake.submitCount(countGuid, (await stocktake.fetchReview(countGuid)).version, keep);

  const after = await stockOf(CARD);
  assert.deepEqual([after.source, after.quantity], ["counted", 20]);
  assert.deepEqual([(await stockOf(BOX)).source, (await stockOf(BOX)).quantity], ["counted", 4], "原来没有库存数据的也有了");
  const movement = (await movementsOf(CARD)).find((item) => item.documentGuid === countGuid);
  assert.deepEqual([movement?.kind, movement?.documentNo, movement?.quantity], ["count", "Aisle 1", 20 - (before.quantity ?? 0)]);
  assert.deepEqual((await stocktake.saveEntries(countGuid, [entryOf({ code: "111" }), entryOf({ productCode: CARD, setCodeId: "" })])).results.map((result) => result.status), ["not-found", "closed"]);
  await assert.rejects(stocktake.fetchReview(countGuid), { code: "COUNT_NOT_OPEN" });
  const submitted = await stocktake.fetchCount(countGuid);
  assert.deepEqual([submitted.count.status, submitted.expected, submitted.lines.every((line) => line.result)], ["submitted", [], true]);
  assert.equal((await inventory.fetchStockSummary(STORE)).untrackedCount, 0);

  await assert.rejects(stocktake.voidCount(countGuid, "in-progress", ""), { code: "COUNT_CHANGED" });
  const voided = await stocktake.voidCount(countGuid, "submitted", "数错了");
  assert.deepEqual([voided.status, voided.voidReason], ["voided", "数错了"]);
  assert.deepEqual(await stockOf(CARD), before);
  const history = (await movementsOf(CARD)).filter((item) => item.documentGuid === countGuid);
  assert.deepEqual(history.map((item) => [item.isReversal, item.isReversed]).sort(), [[false, true], [true, false]]);
  assert.equal((await areaNamed("Aisle 1")).daysSinceCounted, 3, "上次盘点退回到再上一次");
});

test("选「没货了，记 0」：提交时补一行 0，库存归零；单品盘点没有上次盘到的", async () => {
  const { stocktake, stockOf, areaNamed } = await setup();
  const { count } = await stocktake.startCount(STORE, (await areaNamed("Aisle 1")).areaGuid);
  await stocktake.saveEntries(count.countGuid, [entryOf({ productCode: MUG, setCodeId: "", quantity: 3, boxQuantity: 0 })]);
  const review = await stocktake.fetchReview(count.countGuid);
  await stocktake.submitCount(count.countGuid, review.version, [{ productCode: CARD, setCodeId: "", action: "zero" }]);
  assert.deepEqual([(await stockOf(CARD)).quantity, (await stockOf(CARD)).source], [0, "counted"]);
  const { lines } = await stocktake.fetchCount(count.countGuid);
  assert.equal(lines.find((line) => line.productCode === CARD)?.isZeroFill, true);
  const mug = lines.find((line) => line.productCode === MUG);
  assert.deepEqual([mug?.boxQuantity, mug?.result?.otherAreas.map((other) => [other.areaName, other.countedQuantity, other.remaining])], [0, [["Aisle 3", 20, 0]]]);

  const single = await stocktake.startCount(STORE);
  assert.deepEqual([single.count.areaGuid, single.expected], [undefined, []]);
  assert.equal((await stocktake.fetchOverview(STORE)).openProductCount?.countGuid, single.count.countGuid);
});

test("待认领按编号只记一次；单子作废了就不收", async () => {
  const { stocktake, areaNamed } = await setup();
  const { count } = await stocktake.startCount(STORE, (await areaNamed("Checkout")).areaGuid);
  const input = { entryId: "u1", code: "955", quantity: 3 };
  const saved = await stocktake.saveUnclaimed(count.countGuid, input);
  assert.deepEqual(await stocktake.saveUnclaimed(count.countGuid, input), saved);
  assert.deepEqual((await stocktake.fetchCount(count.countGuid)).unclaimed, [saved]);
  await stocktake.voidCount(count.countGuid, "in-progress", "");
  await assert.rejects(stocktake.saveUnclaimed(count.countGuid, { ...input, entryId: "u2" }), { code: "COUNT_NOT_OPEN" });
  assert.deepEqual((await stocktake.fetchCounts({ storeCode: STORE, status: "voided", page: 1, pageSize: 20 })).items.map((item) => item.countGuid), [count.countGuid]);
});

test("区域管理：重名不行；盘过的删不掉、改成停用；正在盘的不能动；排序", async () => {
  const { stocktake, areaNamed } = await setup();
  const names = async () => (await stocktake.fetchOverview(STORE)).areas.filter((area) => area.isActive).map((area) => area.name);
  await assert.rejects(stocktake.createArea(STORE, "aisle 1"), { code: "COUNT_AREA_NAME_EXISTS" });
  const created = await stocktake.createArea(STORE, "Back room");
  assert.deepEqual(await stocktake.deleteArea(created.areaGuid), { deleted: true });
  assert.deepEqual(await stocktake.deleteArea((await areaNamed("Aisle 3")).areaGuid), { deleted: false });
  await assert.rejects(stocktake.deleteArea((await areaNamed("Aisle 2")).areaGuid), { code: "COUNT_AREA_IN_USE" });
  await assert.rejects(stocktake.startCount(STORE, (await areaNamed("Aisle 3")).areaGuid), { code: "COUNT_AREA_NOT_FOUND" }, "停用了的不能开始盘");
  await stocktake.updateArea((await areaNamed("Checkout")).areaGuid, { name: "Front counter" });
  await stocktake.updateArea((await areaNamed("Window display")).areaGuid, { isActive: true });
  assert.deepEqual(await names(), ["Aisle 1", "Aisle 2", "Front counter", "Window display"]);
  const { areas } = await stocktake.fetchOverview(STORE);
  await stocktake.sortAreas(STORE, [...areas].reverse().map((area) => area.areaGuid));
  assert.deepEqual(await names(), ["Window display", "Front counter", "Aisle 2", "Aisle 1"]);
});

test("登记损耗：库存立刻减，重试不重复；撤销加回来；统计不算撤销的", async () => {
  const { inventory, adjustments, stockOf, movementsOf } = await setup();
  const before = await stockOf(MUG);
  const input = { storeCode: STORE, requestId: "r1", kind: "write-off" as const, productCode: MUG, items: [{ setCodeId: "", quantity: 2 }], reason: "damaged" as const, photoKeys: [] };
  const result = await adjustments.createAdjustment(input);
  assert.deepEqual([result.stock?.quantity, result.adjustments[0].quantity], [(before.quantity ?? 0) - 2, 2]);
  assert.deepEqual(await adjustments.createAdjustment(input), result);
  await adjustments.createAdjustment({ ...input, requestId: "r2", kind: "other-in", reason: "gift", items: [{ setCodeId: "", quantity: 5 }] });
  assert.equal((await stockOf(MUG)).quantity, (before.quantity ?? 0) + 3);
  const set = await adjustments.lookupAdjustmentProduct({ storeCode: STORE, code: "9330000000147" });
  assert.deepEqual([set.status, set.setCodeId, set.product], ["found", "review-set-003-2", await stockOf(SET)]);

  const query = { storeCode: STORE, kinds: ["store-use", "write-off"] as const, date: TODAY, page: 1, pageSize: 20 };
  assert.deepEqual((await adjustments.fetchAdjustments(query)).items.map((item) => item.adjustmentGuid), [result.adjustments[0].adjustmentGuid]);
  const undone = await adjustments.undoAdjustment(result.adjustments[0].adjustmentGuid);
  assert.deepEqual([undone.stock?.quantity, undone.adjustments[0].isReversed], [(before.quantity ?? 0) + 5, true]);
  assert.deepEqual((await adjustments.fetchAdjustments(query)).items.map((item) => item.isReversed), [true], "撤销了的也列着");
  const reasons = (await movementsOf(MUG)).filter((movement) => movement.kind === "write-off").map((movement) => [movement.quantity, movement.reason, movement.isReversal]);
  assert.deepEqual(reasons.sort(), [[-2, "damaged", false], [2, "other", true]]);
  assert.deepEqual((await client.get("/react/v1/store-inventory/adjustments/summary", { params: { storeCode: STORE } })).data.rows.map((row: { kind: string; quantity: number }) => [row.kind, row.quantity]), [["other-in", 5]]);

  const untracked = await adjustments.createAdjustment({ ...input, requestId: "r3", productCode: BOX });
  assert.equal(untracked.stock?.source, "none", "没有库存数据的只记下来");
  const received = await adjustments.createAdjustment({ ...input, requestId: "r4", kind: "other-in", reason: "gift", productCode: BOX, items: [{ setCodeId: "", quantity: 5 }] });
  assert.deepEqual([received.stock?.source, received.stock?.quantity], ["predicted", 4], "入库的从这批货开始就有数了：扣掉当天卖的 1 件，之前那笔损耗不扣");
  assert.equal((await adjustments.undoAdjustment(received.adjustments[0].adjustmentGuid)).stock?.source, "none", "撤销了又没有了");
  assert.ok((await inventory.uploadPhoto(STORE, new ArrayBuffer(8))).photoKey);
});

test("退出审核之后全部复原", async () => {
  const { stocktake, stockOf, areaNamed } = await setup();
  const [overview, mug] = [await stocktake.fetchOverview(STORE), await stockOf(MUG)];
  const { count } = await stocktake.startCount(STORE, (await areaNamed("Checkout")).areaGuid);
  await stocktake.saveEntries(count.countGuid, [entryOf({ productCode: MUG, setCodeId: "", quantity: 1 })]);
  await stocktake.submitCount(count.countGuid, (await stocktake.fetchReview(count.countGuid)).version, []);
  assert.notDeepEqual(await stockOf(MUG), mug);
  resetIosReviewAppRouteState(dataStore);
  assert.deepEqual(await stocktake.fetchOverview(STORE), overview);
  assert.deepEqual(await stockOf(MUG), mug);
});

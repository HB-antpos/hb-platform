// 盘点各页的小算法：区域是什么状态、换顺序、手机上还有哪些没盘完、没盘到的各选了什么。
import assert from "node:assert/strict";
import test from "node:test";
import { TODAY } from "../test-data";
import { EMPTY_DRAFT, type PendingEntry } from "./draft";
import { areaStateOf, countsOnPhone, decisionsFor, movedOrder, offlineStoreOf } from "./logic";
import type { CountState } from "./session";
import { countDetailOf, countOf } from "./test-data";
import type { CountStatus, MissingProduct, StockArea, StocktakeOverview } from "./types";

function areaOf(areaGuid: string, patch: Partial<StockArea> = {}): StockArea {
  return { areaGuid, name: areaGuid, sortOrder: 0, isActive: true, ...patch };
}

const openOf = (countGuid: string) => ({ countGuid, startedAt: `${TODAY}T09:00:00`, counterName: "Emma", lineCount: 1 });

test("区域状态：正在盘的最优先；超过 14 天才算太久，正好 14 天不算", () => {
  const counted = (lastCountedAt: string, daysSinceCounted: number) => areaOf("a", { lastCountedAt, daysSinceCounted });
  assert.equal(areaStateOf(areaOf("a"), TODAY), "never");
  assert.equal(areaStateOf(areaOf("a", { openCount: openOf("c1") }), TODAY), "counting", "没盘过的正在盘，也是正在盘");
  assert.equal(areaStateOf(counted("2027-01-01T08:00:00", 0), TODAY), "this-month");
  assert.equal(areaStateOf(counted("2026-12-31T20:00:00", 1), TODAY), "earlier", "昨天盘的，但是上个月的");
  assert.equal(areaStateOf(counted("2026-12-18T20:00:00", 14), TODAY), "earlier");
  assert.equal(areaStateOf(counted("2026-12-17T20:00:00", 15), TODAY), "overdue");
});

test("换顺序：只和挨着的换，停用的不参与，到头了就不动", () => {
  const areas = [areaOf("a"), areaOf("b"), areaOf("c"), areaOf("off", { isActive: false })];
  assert.deepEqual(movedOrder(areas, "c", -1), ["a", "c", "b"]);
  assert.deepEqual(movedOrder(areas, "a", 1), ["b", "a", "c"]);
  assert.equal(movedOrder(areas, "a", -1), null);
  assert.equal(movedOrder(areas, "c", 1), null, "下面只剩停用的");
  assert.equal(movedOrder(areas, "off", -1), null);
});

test("手机上没盘完的：服务器上列着的不重复；已经提交、手机上又没剩下的不再列", () => {
  const entry: PendingEntry = { entryId: "e1", draftId: "d1", sequence: 1, enteredAt: 0, mode: "add", quantity: 1, code: "931" };
  const stateOf = (countGuid: string, storeCode: string, status: CountStatus, entries: PendingEntry[] = []): CountState => ({
    local: { countGuid, storeCode, startedAt: `${TODAY}T09:00:00` },
    sheet: { ...countDetailOf({ count: countOf({ countGuid, status }) }), products: [] },
    draft: { ...EMPTY_DRAFT, entries },
    isSending: false,
    failure: null,
  });
  const counts = Object.fromEntries([
    stateOf("area", "1013", "in-progress"),
    stateOf("single", "1013", "in-progress"),
    stateOf("lost", "1013", "submitted", [entry]),
    stateOf("done", "1013", "submitted"),
    stateOf("elsewhere", "1020", "in-progress"),
    { ...stateOf("unread", "1013", "in-progress"), sheet: null },
  ].map((count) => [count.local.countGuid, count]));
  const listed = (...args: [storeCode: string | null, overview?: StocktakeOverview]) =>
    countsOnPhone({ isLoaded: true, counts }, ...args).map((count) => count.local.countGuid);

  assert.deepEqual(listed("1013"), ["area", "single", "lost", "unread"], "取不到区域列表：这家店的全列出来");
  assert.deepEqual(listed(null), ["area", "single", "lost", "elsewhere", "unread"], "连分店都取不到：哪家店的都列");
  const overview = { areas: [areaOf("a", { openCount: openOf("area") }), areaOf("b")], openProductCount: openOf("single") } as StocktakeOverview;
  assert.deepEqual(listed("1013", overview), ["lost", "unread"]);
});

test("没盘到的选了什么：按商品加子项对上；清单里已经没有的旧选择不带上去", () => {
  const missingOf = (productCode: string, setCodeId = ""): MissingProduct => ({ productCode, setCodeId, lastCountedAt: "2026-12-29T14:00:00", lastQuantity: 3 });
  const zero = { productCode: "P1", setCodeId: "c2", action: "zero" } as const;
  const gone = { productCode: "P9", setCodeId: "", action: "keep" } as const;
  assert.deepEqual(decisionsFor([missingOf("P1", "c1"), missingOf("P1", "c2")], [gone, zero]), [null, zero]);
});

test("断网顶着用的分店只够接着录", () => {
  const { storeCode, isEnabled, canCount, canReceive, canAdjust } = offlineStoreOf("1013");
  assert.deepEqual([storeCode, isEnabled, canCount, canReceive, canAdjust], ["1013", true, true, false, false]);
});

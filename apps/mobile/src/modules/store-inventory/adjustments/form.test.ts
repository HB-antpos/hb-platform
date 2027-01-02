// 登记页填的东西：扫到先填 1 件、换商品和换种类、还缺什么、提交后剩几件。
import assert from "node:assert/strict";
import test from "node:test";
import { childOf, itemOf } from "../test-data";
import {
  EMPTY_DRAFT,
  isFilled,
  itemsOf,
  missingOf,
  outcomeOf,
  parseKind,
  signOf,
  stepped,
  stockAfter,
  unitsOf,
  withKind,
  withProduct,
  type AdjustDraft,
} from "./form";
import type { Adjustment } from "./types";

const MUG = itemOf("P1", { quantity: 14 });
const SET = itemOf("P2", {
  children: [
    childOf("s1", { itemNumber: "S-R", quantity: 3 }),
    childOf("s2", { itemNumber: "S-B", quantity: 5 }),
    childOf("s3", { itemNumber: "S-OLD", isActive: false }),
  ],
});
const draftOf = (patch: Partial<AdjustDraft> = {}): AdjustDraft => ({ ...EMPTY_DRAFT, ...patch });

test("地址里写的哪一种决定页面上能切的两种；写错了当自用", () => {
  assert.deepEqual(parseKind("write-off"), { kind: "write-off", kinds: ["store-use", "write-off"] });
  assert.deepEqual(parseKind("other-in"), { kind: "other-in", kinds: ["other-in", "other-out"] });
  assert.deepEqual(parseKind("sale"), { kind: "store-use", kinds: ["store-use", "write-off"] });
});

test("扫到先填 1 件，同一个再扫加 1；套装只填扫到的子项，扫主码的不替人猜", () => {
  const once = withProduct(draftOf(), MUG, "");
  assert.deepEqual(itemsOf(once), [{ setCodeId: "", quantity: 1 }]);
  assert.deepEqual(itemsOf(withProduct(once, MUG, "")), [{ setCodeId: "", quantity: 2 }]);
  assert.deepEqual(itemsOf(withProduct(draftOf(), SET, "")), []);
  const child = withProduct(withProduct(draftOf(), SET, "s2"), SET, "s1");
  assert.deepEqual(itemsOf(child), [{ setCodeId: "s2", quantity: 1 }, { setCodeId: "s1", quantity: 1 }]);
  assert.deepEqual(unitsOf(SET).map((unit) => [unit.setCodeId, unit.name]), [["s1", "S-R"], ["s2", "S-B"]], "停用的子项不列");
  assert.deepEqual(unitsOf(MUG).map((unit) => [unit.setCodeId, unit.name]), [["", null]]);
});

test("换了商品，原因留着，数量、备注、照片都重新来", () => {
  const draft = { ...withProduct(draftOf({ reason: "damaged" }), MUG, ""), note: "漏水", photos: [{ uri: "a", photoKey: "k" }] };
  assert.deepEqual(withProduct(draft, SET, ""), draftOf({ product: SET, reason: "damaged" }));
  assert.equal(withProduct(draft, MUG, "").note, "漏水");
});

test("加减不会小于 0；加减之前手打的也算数", () => {
  const draft = withProduct(draftOf(), MUG, "");
  assert.equal(stepped(stepped(draft, "", -1), "", -1).quantities[""], "0");
  assert.equal(stepped({ ...draft, quantities: { "": "50" } }, "", 1).quantities[""], "51");
  assert.equal(stepped({ ...draft, quantities: { "": "" } }, "", 1).quantities[""], "1");
});

test("换成另一种：那边没有的原因去掉，都有的留着", () => {
  assert.equal(withKind(draftOf({ reason: "cleaning" }), "write-off").reason, null);
  assert.equal(withKind(draftOf({ reason: "other" }), "write-off").reason, "other");
});

test("还缺什么：按填的顺序一样一样说；照片没传完、没传上的都不能提交", () => {
  const picked = withProduct(draftOf(), MUG, "");
  assert.equal(missingOf(draftOf()), "product");
  assert.equal(missingOf(stepped(picked, "", -1)), "quantity");
  assert.equal(missingOf({ ...picked, quantities: { "": "1.234" } }), "quantity");
  assert.equal(missingOf({ ...withProduct(draftOf({ reason: "other" }), SET, "s1"), quantities: { s1: "2", s2: "x" } }), "quantity", "有一格看不懂就不能交");
  assert.equal(missingOf(picked), "reason");
  const ready = { ...picked, reason: "damaged" as const };
  assert.equal(missingOf(ready), null);
  assert.equal(missingOf({ ...ready, photos: [{ uri: "a" }] }), "photos");
  assert.equal(missingOf({ ...ready, photos: [{ uri: "a" }, { uri: "b", isFailed: true }] }), "failed-photos");
  assert.equal(missingOf({ ...ready, photos: [{ uri: "a", photoKey: "k" }] }), null);
});

test("只有上一笔留下的原因不算填过；有数量、备注、照片才算", () => {
  assert.equal(isFilled(draftOf({ reason: "damaged" })), false);
  assert.equal(isFilled(draftOf({ note: " " })), false);
  assert.equal(isFilled(withProduct(draftOf(), SET, "")), false);
  assert.equal(isFilled(withProduct(draftOf(), MUG, "")), true);
  assert.equal(isFilled(draftOf({ note: "漏水" })), true);
  assert.equal(isFilled(draftOf({ photos: [{ uri: "a" }] })), true);
});

test("提交后剩几件：入库加、其它都减，可以减成负数；没有库存数据的算不出", () => {
  assert.equal(stockAfter(MUG, "2", "write-off"), 12);
  assert.equal(stockAfter(MUG, "2", "other-in"), 16);
  assert.equal(stockAfter(MUG, "", "store-use"), 14);
  assert.equal(stockAfter(MUG, "20", "other-out"), -6);
  assert.equal(stockAfter(itemOf("P3", { source: "none" }), "2", "write-off"), null);
  assert.deepEqual((["store-use", "write-off", "other-in", "other-out"] as const).map(signOf), [-1, -1, 1, -1]);
});

test("同一个编号返回的是早先那笔：件数、子项、原因、备注、照片张数有一样对不上就要说清楚", () => {
  const savedOf = (setCodeId: string, quantity: number): Adjustment => ({
    adjustmentGuid: setCodeId, kind: "write-off", productCode: "P2", setCodeId, quantity, reason: "damaged", photoUrls: [], occurredAt: "2027-01-01T14:30:00", isReversed: false,
  });
  const saved = [savedOf("s2", 3), savedOf("s1", 2)];
  const items = [{ setCodeId: "s1", quantity: 2 }, { setCodeId: "s2", quantity: 3 }];
  const input = { items, reason: "damaged" as const, photoKeys: [] };
  assert.equal(outcomeOf(saved, input), "recorded", "顺序不要紧");
  assert.equal(outcomeOf(saved, { ...input, reason: "expired" }), "earlier");
  assert.equal(outcomeOf(saved, { ...input, items: [{ setCodeId: "s1", quantity: 3 }, { setCodeId: "s2", quantity: 2 }] }), "earlier", "合计一样也不算");
  assert.equal(outcomeOf(saved, { ...input, items: items.slice(1) }), "earlier");
  assert.equal(outcomeOf(saved, { ...input, note: "漏水" }), "earlier", "后来才补的备注没记上");
  assert.equal(outcomeOf(saved.map((item) => ({ ...item, note: "漏水" })), { ...input, note: "漏水" }), "recorded");
  assert.equal(outcomeOf(saved, { ...input, photoKeys: ["k1"] }), "earlier", "后来才补拍的照片没记上");
  assert.equal(outcomeOf(saved.map((item) => ({ ...item, photoUrls: ["u1"] })), { ...input, photoKeys: ["k1"] }), "recorded");

  const undone = saved.map((item) => ({ ...item, isReversed: true }));
  assert.equal(outcomeOf(undone, input), "undone", "早先那笔后来撤销了：这次什么也没记，不能说已登记");
  assert.equal(outcomeOf([undone[0], saved[1]], input), "earlier", "只撤了其中一个子项的，剩下的还记着");
});

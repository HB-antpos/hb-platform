// 录数量那张卡片：键盘按出来的数、存放的箱、合计，和最后存成什么样的一条。
import assert from "node:assert/strict";
import test from "node:test";
import { countFormOf, entryOf, eraseDigit, pressDigit, startInput, type CountInput, type CountTarget } from "./count-input";
import { replay, slotOf, slotOfLine, type DraftLine } from "./draft";
import { childOf, countLineOf, productOf } from "./test-data";

const MUG = productOf("P1", { storedCartonCount: 2, storedQuantity: 24 });
const SET = productOf("P2", {
  storedCartonCount: 1,
  storedQuantity: 6,
  children: [childOf("s1", { itemNumber: "S-R", storedCartonCount: 1, storedQuantity: 12 }), childOf("s2", { itemNumber: "S-B" })],
});
const mug: CountTarget = { slot: slotOf(MUG, ""), product: MUG };

const typed = (digits: string, input: CountInput = startInput()) => [...digits].reduce((current, digit) => pressDigit(current, Number(digit)), input);
/** 这张单里已经录过的那一格。 */
const lineOf = (shelf: number, boxQuantity: number, productCode = "P1"): DraftLine => replay([countLineOf(productCode, shelf, { boxQuantity })], [])[0];

test("键盘：最多五位，开头的 0 会被换掉；0 也是数；没按过的不能存", () => {
  assert.equal(typed("10").shelf, "10");
  assert.equal(typed("07").shelf, "7");
  assert.equal(typed("1234567").shelf, "12345");
  assert.equal(eraseDigit(typed("10")).shelf, "1");
  assert.equal(eraseDigit(startInput()).shelf, "");
  assert.equal(entryOf(mug, undefined, startInput()), null);
  assert.deepEqual(entryOf(mug, undefined, typed("0")), { mode: "add", quantity: 0, slot: mug.slot });
});

test("存放的箱自动算进合计；没动过就不带箱数，让服务器按打包记录算", () => {
  assert.deepEqual(countFormOf(mug, undefined, startInput()), {
    recorded: null, boxes: 24, cartons: 2, isUnpacked: false, boxQuantity: 24, total: null,
  });
  assert.equal(countFormOf(mug, undefined, typed("10")).total, 34);
  assert.deepEqual(entryOf(mug, undefined, typed("10")), { mode: "add", quantity: 10, slot: mug.slot });
});

test("点了「箱已拆」按 0 件算，再点恢复；记成 0 的下次打开还是「箱已拆」", () => {
  const unpacked = { ...typed("30"), isUnpacked: true };
  const form = countFormOf(mug, undefined, unpacked);
  assert.deepEqual([form.isUnpacked, form.boxes, form.boxQuantity, form.total], [true, 24, 0, 30], "划掉的还是原来那个数");
  assert.equal(entryOf(mug, undefined, unpacked)?.boxQuantity, 0);

  const before = lineOf(30, 0);
  const again = countFormOf(mug, before, typed("2"));
  assert.deepEqual([again.isUnpacked, again.total], [true, 32]);
  assert.equal(entryOf(mug, before, typed("2"))?.boxQuantity, undefined, "已经是 0 了，不用再说一遍");
  const restored = { ...typed("2"), isUnpacked: false };
  assert.deepEqual([countFormOf(mug, before, restored).total, entryOf(mug, before, restored)?.boxQuantity], [56, 24]);
});

test("再加是在原来的上面加，重数以这次为准；箱里的都照旧", () => {
  const before = lineOf(10, 24);
  assert.deepEqual([countFormOf(mug, before, typed("8")).recorded, countFormOf(mug, before, typed("8")).total], [10, 42]);
  assert.equal(countFormOf(mug, before, typed("8", startInput("set"))).total, 32);
  assert.deepEqual(entryOf(mug, before, typed("8", startInput("set"))), { mode: "set", quantity: 8, slot: mug.slot });
});

test("别处改过箱内件数的：照那个数显示、沿用，不当成箱已拆", () => {
  const before = lineOf(10, 2);
  const form = countFormOf(mug, before, typed("1"));
  assert.deepEqual([form.isUnpacked, form.boxes, form.cartons, form.total], [false, 2, 0, 13], "和打包记录对不上，就不写是几箱");
  assert.equal(entryOf(mug, before, typed("1"))?.boxQuantity, undefined);
});

test("套装按选的那个子项算；它在箱里没有的就没有箱这一行", () => {
  const first = countFormOf({ slot: slotOf(SET, "s1"), product: SET }, undefined, typed("3"));
  assert.deepEqual([first.boxes, first.cartons, first.total], [12, 1, 15]);
  const second = countFormOf({ slot: slotOf(SET, "s2"), product: SET }, undefined, typed("3"));
  assert.deepEqual([second.boxes, second.total], [0, 3]);
});

test("手机上没有这个商品、只有单子上的行：照行上的箱数；只有条码的没有箱", () => {
  const before = lineOf(10, 24);
  const target = { slot: slotOfLine(countLineOf("P1", 10, { boxQuantity: 24 })) };
  assert.deepEqual([countFormOf(target, before, typed("4")).total, countFormOf(target, before, typed("4")).cartons], [38, 0]);
  const unrecognised = { code: "999" };
  assert.equal(countFormOf(unrecognised, undefined, typed("4")).total, 4);
  assert.deepEqual(entryOf(unrecognised, undefined, typed("4")), { mode: "add", quantity: 4, code: "999" });
});

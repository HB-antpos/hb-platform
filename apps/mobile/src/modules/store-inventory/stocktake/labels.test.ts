// 盘点各页的句子：用真正的 i18next 加中英文案跑，单复数、漏传的参数都测得到。
import assert from "node:assert/strict";
import test from "node:test";
import { createInstance } from "i18next";
import commonEn from "@/locales/en/common.json";
import inventoryEn from "@/locales/en/screens/storeInventory.json";
import en from "@/locales/en/screens/storeStocktake.json";
import commonZh from "@/locales/zh/common.json";
import inventoryZh from "@/locales/zh/screens/storeInventory.json";
import zh from "@/locales/zh/screens/storeStocktake.json";
import type { Tr } from "../labels";
import { TODAY } from "../test-data";
import type { OtherAreaCount } from "../types";
import type { EntryProblem } from "./draft";
import {
  countedTime,
  countHistory,
  countName,
  lastCountedLabel,
  otherAreaNotes,
  problemLabel,
  slotCode,
  slotName,
  unclaimedLabel,
} from "./labels";
import { countOf } from "./test-data";
import type { StockArea, Unclaimed } from "./types";

function textOf(language: "zh" | "en"): { t: Tr; tr: Tr } {
  const i18n = createInstance();
  void i18n.init({
    lng: language,
    resources: {
      zh: { storeStocktake: zh, storeInventory: inventoryZh, common: commonZh },
      en: { storeStocktake: en, storeInventory: inventoryEn, common: commonEn },
    },
    ns: ["storeStocktake", "storeInventory", "common"],
    defaultNS: "storeStocktake",
    interpolation: { escapeValue: false },
  });
  return {
    t: (key, options) => i18n.t(key, options) as string,
    tr: (key, options) => i18n.t(key.includes(":") ? key : `storeInventory:${key}`, options) as string,
  };
}
const { t, tr } = textOf("zh");
const english = textOf("en");

test("单子叫什么：区域名；区域删了说明删了；没有区域的是单品盘点", () => {
  assert.equal(countName({ areaGuid: "a1", areaName: "过道 3" }, t, tr), "过道 3");
  assert.equal(countName({ areaGuid: "a1" }, t, tr), "已删除的区域");
  assert.equal(countName({}, t, tr), "单品盘点");
});

test("上次盘点：今天的写几点，一周内的带星期几，更早的只写日期", () => {
  const area = (lastCountedAt: string | undefined, daysSinceCounted: number, lastLineCount?: number): StockArea =>
    ({ areaGuid: "a", name: "a", sortOrder: 0, isActive: true, lastCountedAt, daysSinceCounted, lastLineCount });
  const label = (...args: Parameters<typeof area>) => lastCountedLabel(area(...args), TODAY, t, tr);
  assert.equal(label(undefined, 0), "还没盘过");
  assert.equal(label("2027-01-01T09:05:00.1234567", 0, 31), "今天 09:05 盘过 · 31 个商品");
  assert.equal(label("2026-12-28T23:59:00", 4, 226), "12-28 周一盘过 · 226 个商品");
  assert.equal(label("2026-12-25T10:00:00", 7), "12-25 盘过", "满一周的不写星期几，容易看成这周的");
  assert.equal(lastCountedLabel(area("2026-12-28T23:59:00", 4, 1), TODAY, english.t, english.tr), "Counted Mon 28 Dec · 1 product");
});

test("谁开始、提交、作废的：各一行，没写原因就不留冒号", () => {
  const count = countOf({
    submittedAt: "2027-01-01T14:20:00", submittedByName: "Kim", voidedAt: "2027-01-01T16:00:00", voidedByName: "Alex", voidReason: "数错区域了",
  });
  assert.deepEqual(countHistory(count, TODAY, t, tr), ["今天 13:50 Emma 开始", "今天 14:20 Kim 提交", "今天 16:00 Alex 作废：数错区域了"]);
  assert.deepEqual(countHistory({ ...count, submittedAt: undefined, voidReason: undefined }, TODAY, t, tr).slice(1), ["今天 16:00 Alex 作废"]);
});

test("商品名和货号：没有名称的写货号，货号就不再重复一行；套装写明是哪个子项", () => {
  const product = { productName: "香薰蜡烛", itemNumber: "KI-1" };
  assert.deepEqual([slotName(product), slotCode(product, tr)], ["香薰蜡烛", "KI-1"]);
  assert.equal(slotCode({ ...product, childItemNumber: "KI-1-02" }, tr), "KI-1 · 子项 KI-1-02");
  assert.deepEqual([slotName({ itemNumber: "KI-1" }), slotCode({ itemNumber: "KI-1" }, tr)], ["KI-1", null]);
  assert.equal(slotName({}), "—");
});

test("几点盘的：还没传上去的按手机时间，传上去的按服务器记的", () => {
  const entered = new Date(2027, 0, 1, 9, 7).getTime();
  assert.equal(countedTime({ pendingAt: entered, countedAt: "2026-12-31T20:00:00" }, TODAY, tr), "09:07");
  assert.equal(countedTime({ countedAt: "2026-12-31T20:00:00" }, TODAY, tr), "12-31 20:00", "昨晚没盘完的，带上日期");
  assert.equal(countedTime({}, TODAY, tr), "");
});

test("别的区域：之后卖过的写卖了几件；另有进出的提醒去盘一下", () => {
  const other = (patch: Partial<OtherAreaCount>): OtherAreaCount =>
    ({ areaGuid: "a6", areaName: "过道 6", countedAt: "2026-11-26T10:00:00", countedQuantity: 5, soldQuantity: 0, movedQuantity: 0, remaining: 5, ...patch });
  assert.deepEqual(otherAreaNotes([other({}), other({ areaName: undefined, soldQuantity: 2, movedQuantity: 24 })], TODAY, t, tr), [
    "过道 6：11-26 盘到 5",
    "已删除的区域：11-26 盘到 5，之后卖了 2",
    "其间另有 24 件进出没算进来，最好把那里也盘一下",
  ]);
});

test("要处理的、待认领的：不认识的情况照服务器的话说，没有话就说没收下", () => {
  const problem = (status: EntryProblem["status"], message?: string) =>
    problemLabel({ entryId: "e", draftId: "d", sequence: 1, enteredAt: 0, mode: "add", quantity: 1, problem: { status, message, candidates: [] } }, t);
  assert.equal(problem("choose-child"), "是套装，还没选是哪个子项");
  assert.equal(problem("choose-product"), "对上了几个商品，还没选");
  assert.equal(problem("not-found"), "系统不认识这个码");
  assert.equal(problem("not-tracked"), "是无码商品，不管库存");
  assert.equal(problem("invalid", "数量不能是负数"), "数量不能是负数");
  assert.equal(problem("invalid"), "系统没收下");

  const unclaimed = (patch: Partial<Unclaimed>) =>
    unclaimedLabel({ unclaimedGuid: "u", countGuid: "c", code: "931", status: "claimed", createdAt: TODAY, ...patch }, t);
  assert.equal(unclaimed({ status: "pending" }), "待认领");
  assert.equal(unclaimed({ claimedProductName: "香薰蜡烛", claimedItemNumber: "KI-1" }), "已认领：香薰蜡烛");
  assert.equal(unclaimed({ claimedItemNumber: "KI-1" }), "已认领：KI-1");
  assert.equal(unclaimed({ status: "dismissed" }), "不用处理");
});

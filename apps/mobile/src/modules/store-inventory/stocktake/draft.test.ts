// 手机上的一张单：没传上去的录入怎么叠在服务器的行上，服务器的答复怎么并进来。
import assert from "node:assert/strict";
import test from "node:test";
import {
  appendEntry,
  applyResults,
  EMPTY_DRAFT,
  knownProducts,
  learnProducts,
  mergeChoices,
  nextBatch,
  problemEntries,
  remainingExpected,
  replay,
  slotOf,
  toEntryInput,
  waitingCount,
  type CountDraft,
  type CountSheet,
  type PendingEntry,
} from "./draft";
import { childOf, countDetailOf, countLineOf, countOf, productOf } from "./test-data";
import type { EntryResult } from "./types";

const MUG = productOf("P1", { storedCartonCount: 2, storedQuantity: 24 });
const SET = productOf("P2", { storedQuantity: 6, children: [childOf("s1", { itemNumber: "S-R", storedQuantity: 12 }), childOf("s2", { barcode: "777", storedQuantity: 6 })] });

let sequence = 0;
/** at：几秒的时候录的。 */
const entryOf = (at: number, patch: Partial<PendingEntry> = {}): PendingEntry => ({
  entryId: `e${++sequence}`,
  draftId: "d1",
  sequence,
  enteredAt: at * 1000,
  mode: "add",
  quantity: 1,
  slot: slotOf(MUG, ""),
  ...patch,
});
const sheetOf = (patch: Partial<CountSheet> = {}): CountSheet => ({ ...countDetailOf(), products: [], ...patch });
const draftOf = (...entries: PendingEntry[]): CountDraft => ({ ...EMPTY_DRAFT, entries });
/** 每一行的货架数和箱里的数。 */
const numbers = (rows: ReturnType<typeof replay>) => Object.fromEntries(rows.map((row) => [row.key, [row.shelfQuantity, row.boxQuantity]]));

test("没传上去的按先后叠在服务器的行上：再加累加，重数覆盖，删掉之后再录从 0 开始", () => {
  const server = [countLineOf("P1", 10, { boxQuantity: 24 })];
  assert.deepEqual(numbers(replay(server, [entryOf(1, { quantity: 8 })])), { "P1/": [18, 24] });
  assert.deepEqual(numbers(replay(server, [entryOf(1, { quantity: 8 }), entryOf(2, { mode: "set", quantity: 7 })])), { "P1/": [7, 24] });
  assert.deepEqual(numbers(replay(server, [entryOf(1, { mode: "remove", quantity: 0 })])), {});
  assert.deepEqual(
    numbers(replay([countLineOf("P1", 10, { boxQuantity: 0 })], [entryOf(1, { mode: "remove", quantity: 0 }), entryOf(2, { quantity: 3 })])),
    { "P1/": [3, 24] },
    "删掉再录：从 0 开始，箱里的数也回到按打包记录算",
  );
});

test("箱里的数：没填过的按打包记录自动算，人填过的一直算数；套装按这个子项自己的件数", () => {
  assert.deepEqual(numbers(replay([], [entryOf(1, { quantity: 10 })])), { "P1/": [10, 24] });
  assert.deepEqual(numbers(replay([], [entryOf(1, { quantity: 10, boxQuantity: 0 }), entryOf(2, { quantity: 2 })])), { "P1/": [12, 0] });
  assert.deepEqual(slotOf(SET, "s1"), {
    productCode: "P2", setCodeId: "s1", itemNumber: "KI-P2", childItemNumber: "S-R", productName: "商品 P2", productImage: undefined, storedQuantity: 12,
  });
  assert.deepEqual([slotOf(SET, "s2").storedQuantity, slotOf(SET, "s2").childItemNumber], [6, "777"]);
});

test("按录的先后重放，不按时刻：手机的钟往回拨过，后录的还是接在先录的后面", () => {
  const recount = entryOf(60, { mode: "set", quantity: 4 });
  assert.deepEqual(numbers(replay([], [recount, entryOf(5, { quantity: 2 })])), { "P1/": [6, 24] });
});

test("只有原始条码的单独成行；要人处理的不算进数里；没传上去的排最前面，新的在前", () => {
  const rows = replay(
    [countLineOf("P8", 1, { countedAt: "2027-01-01T14:10:00" }), countLineOf("P9", 2, { countedAt: "2027-01-01T14:20:00.1234567" })],
    [
      entryOf(1, { slot: undefined, code: "955", quantity: 3 }),
      entryOf(2, { slot: undefined, code: "955", quantity: 2 }),
      entryOf(3),
      entryOf(4, { problem: { status: "not-found", candidates: [] }, slot: undefined, code: "000" }),
    ],
  );
  assert.deepEqual(rows.map((row) => [row.key, row.shelfQuantity, row.pendingAt !== undefined]), [
    ["P1/", 1, true],
    ["code:955", 5, true],
    ["P9/", 2, false],
    ["P8/", 1, false],
  ]);
});

test("上次在这里盘到、还没盘的：录了一条就少一个，套装按子项算", () => {
  const sheet = sheetOf({ expected: [{ product: MUG, setCodeIds: [""] }, { product: SET, setCodeIds: ["s1", "s2"] }] });
  const rest = (entries: PendingEntry[]) => remainingExpected(sheet, replay(sheet.lines, entries)).map(({ slot }) => `${slot.productCode}/${slot.setCodeId}`);
  assert.deepEqual(rest([]), ["P1/", "P2/s1", "P2/s2"]);
  assert.deepEqual(rest([entryOf(1), entryOf(2, { slot: slotOf(SET, "s2") })]), ["P2/s1"]);
  assert.deepEqual(remainingExpected(null, []), []);
});

test("带上是哪份草稿的第几条；发出去的那一刻才算隔了几秒，也不会是负的；认出来的带商品，认不出的只带码", () => {
  const known = entryOf(10, { quantity: 8, boxQuantity: 0 });
  const order = { entryId: known.entryId, draftId: "d1", sequence: known.sequence };
  assert.deepEqual(
    JSON.parse(JSON.stringify(toEntryInput(known, 15_900))),
    { ...order, productCode: "P1", setCodeId: "", mode: "add", quantity: 8, boxQuantity: 0, secondsAgo: 5 },
  );
  const raw = { ...known, slot: undefined, code: "955", quantity: 1, boxQuantity: undefined };
  assert.deepEqual(JSON.parse(JSON.stringify(toEntryInput(raw, 9_000))), { ...order, code: "955", mode: "add", quantity: 1, secondsAgo: 0 });
});

test("每录一条编一个号，越录越大：跟着钟走，钟往回拨了接着加一，传完了也接着往下编；草稿没了再录，是另一份", () => {
  const record = (draft: CountDraft, entryId: string, seconds: number) =>
    appendEntry(draft, { entryId, enteredAt: Date.UTC(2026, 0, 1) + seconds * 1000, mode: "add", quantity: 1, slot: slotOf(MUG, "") });
  const ordersOf = (draft: CountDraft) => draft.entries.map((entry) => [entry.entryId, entry.draftId, entry.sequence]);
  const draft = record(record(record(EMPTY_DRAFT, "a", 60.2), "b", 60.9), "c", 5);
  assert.deepEqual(ordersOf(draft), [["a", "a", 60], ["b", "a", 61], ["c", "a", 62]]);
  const sent = applyResults(null, draft, countOf(), ["a", "b", "c"].map((entryId) => ({ entryId, status: "saved", candidates: [] })));
  assert.deepEqual([ordersOf(record(sent.draft, "d", 6)), ordersOf(record(sent.draft, "d", 90))], [[["d", "a", 63]], [["d", "a", 90]]]);
  assert.deepEqual(ordersOf(record(EMPTY_DRAFT, "e", -9)), [["e", "e", 1]], "钟慢到那一天之前，从 1 数起");
});

test("认出来是哪一格的都一起传，同一格录了几次也一起；一次最多 100 条", () => {
  const entries = [
    entryOf(0, { quantity: 10 }), entryOf(3, { mode: "set", quantity: 8 }), entryOf(4, { mode: "remove", quantity: 0 }), entryOf(5),
    entryOf(6, { mode: "set", slot: slotOf(SET, "s1") }), entryOf(7, { mode: "set", slot: slotOf(SET, "s2") }),
  ];
  assert.deepEqual(nextBatch(draftOf(...entries)), entries);
  assert.equal(nextBatch(draftOf(...Array.from({ length: 130 }, (_, index) => entryOf(index)))).length, 100);
});

test("只有条码的、还没选子项的，说不准是不是同一格：都是累加就一起传；有重数或删除的，等前面那条有了结果才传", () => {
  const unknown = (code: string, problem?: PendingEntry["problem"]) => entryOf(1, { slot: undefined, code, problem });
  const raw = unknown("955");
  const chooseChild = unknown("500", { status: "choose-child", product: SET, candidates: [] });
  const chooseProduct = unknown("700", { status: "choose-product", candidates: [MUG, SET] });
  const notFound = unknown("000", { status: "not-found", candidates: [] });
  const [mug, child] = [slotOf(MUG, ""), slotOf(SET, "s1")];
  const cases: [PendingEntry, Partial<PendingEntry>, boolean][] = [
    [raw, { slot: undefined, code: "955" }, true],
    [raw, { slot: undefined, code: "955", mode: "set" }, false],
    [raw, { slot: mug }, true],
    [raw, { slot: mug, mode: "set" }, false],
    [raw, { slot: undefined, code: "000", mode: "set" }, false],
    [chooseChild, { slot: child }, true],
    [chooseChild, { slot: child, mode: "set" }, false],
    [chooseChild, { slot: child, mode: "remove", quantity: 0 }, false],
    [chooseChild, { slot: undefined, code: "500", mode: "set" }, false],
    [chooseChild, { slot: mug, mode: "set" }, true],
    [chooseProduct, { slot: mug, mode: "set" }, false],
    // 认不出来的只能转成待认领或删掉，不会再记进这张单：不用等人处理它。
    [notFound, { slot: mug, mode: "set" }, true],
    [notFound, { slot: undefined, code: "955", mode: "set" }, true],
  ];
  for (const [before, patch, isSent] of cases) {
    const after = entryOf(2, patch);
    assert.equal(nextBatch(draftOf(before, after)).includes(after), isSent, `${before.code} 后面的 ${after.slot?.productCode ?? after.code} ${after.mode}`);
  }
  // 在等的那条重数也挡着它后面的：先传了「再加 3」，屏幕上就成了「加 3、重数成 8」，少算了 3。
  const [recount, more, other] = [entryOf(2, { mode: "set", quantity: 8 }), entryOf(3, { quantity: 3 }), entryOf(4, { slot: child })];
  assert.deepEqual(nextBatch(draftOf(raw, recount, more, other)), [raw, other]);
});

test("服务器的答复：存上的移出队列、行换成最新的，没存上的写明原因留着，没答复到的原样留着", () => {
  const [saved, duplicate, unknown, closed, silent] = [entryOf(1), entryOf(2), entryOf(3, { slot: undefined, code: "000" }), entryOf(4), entryOf(5)];
  const results: EntryResult[] = [
    { entryId: saved.entryId, status: "saved", line: countLineOf("P1", 10), candidates: [] },
    { entryId: duplicate.entryId, status: "duplicate", line: countLineOf("P1", 18), candidates: [] },
    { entryId: unknown.entryId, status: "not-found", candidates: [] },
    { entryId: closed.entryId, status: "closed", message: "这张盘点单已经提交", candidates: [] },
  ];
  const next = applyResults(sheetOf({ lines: [countLineOf("P1", 1), countLineOf("P9", 2)] }), draftOf(saved, duplicate, unknown, closed, silent), countOf({ lineCount: 2 }), results);
  assert.deepEqual(next.sheet.lines.map((line) => [line.productCode, line.shelfQuantity]), [["P9", 2], ["P1", 18]]);
  assert.equal(next.sheet.count.lineCount, 2);
  assert.deepEqual(next.draft.entries.map((entry) => entry.problem?.status), ["not-found", "closed", undefined]);
  assert.deepEqual([waitingCount(next.draft), problemEntries(next.draft).length], [1, 2]);
});

test("存上了却没有行 = 现在是删掉的，手机上也去掉；底稿读不出来时靠答复重新建起来", () => {
  const removed = entryOf(1, { mode: "remove", quantity: 0 });
  const answer: EntryResult[] = [{ entryId: removed.entryId, status: "saved", candidates: [] }];
  assert.deepEqual(applyResults(sheetOf({ lines: [countLineOf("P1", 10)] }), draftOf(removed), countOf(), answer).sheet.lines, []);
  const added = entryOf(1);
  const rebuilt = applyResults(null, draftOf(added), countOf(), [{ entryId: added.entryId, status: "saved", line: countLineOf("P1", 1), candidates: [] }]);
  assert.deepEqual([rebuilt.sheet.lines.length, rebuilt.sheet.expected, rebuilt.sheet.count.countGuid], [1, [], "c1"]);
});

test("联网认过的商品记下来，优先用新的；别人录过的行一起更新，自己还有没答复的先不动", () => {
  const stale = productOf("P1", { productName: "旧名字" });
  const sheet = sheetOf({ expected: [{ product: stale, setCodeIds: [""] }], lines: [countLineOf("P1", 1)] });
  const learned = learnProducts(sheet, EMPTY_DRAFT, [MUG], [countLineOf("P1", 10)]);
  assert.deepEqual(knownProducts(learned).map((product) => product.productName), ["商品 P1"]);
  assert.deepEqual(learned.lines.map((line) => line.shelfQuantity), [10]);
  assert.deepEqual(learnProducts(sheet, draftOf(entryOf(1)), [MUG], [countLineOf("P1", 10)]).lines.map((line) => line.shelfQuantity), [1]);
  assert.deepEqual(learnProducts(sheet, EMPTY_DRAFT, [MUG, SET]).lines, sheet.lines, "列出来让人选的没带行，不能把行清掉");
  assert.deepEqual(knownProducts(null), []);
});

test("核对时选过的：再选换成新的，没选过的加进去", () => {
  const choices = mergeChoices([{ productCode: "P1", setCodeId: "", action: "zero" }], [
    { productCode: "P1", setCodeId: "", action: "keep" },
    { productCode: "P2", setCodeId: "s1", action: "keep" },
  ]);
  assert.deepEqual(choices.map((choice) => `${choice.productCode}/${choice.setCodeId}:${choice.action}`), ["P1/:keep", "P2/s1:keep"]);
});

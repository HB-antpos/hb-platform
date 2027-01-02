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
  settleAttempt,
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

test("按录的先后重放，不按时刻：先录的重数往后挪过了，后录的还是接在它后面", () => {
  const recount = entryOf(1, { mode: "set", quantity: 4, notBefore: 60_000 });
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

test("发出去的那一刻才算隔了几秒，只舍不入，也不会是负的；认出来的带商品，认不出的只带码", () => {
  const input = toEntryInput(entryOf(10, { quantity: 8, boxQuantity: 0 }), 15_900);
  assert.deepEqual(JSON.parse(JSON.stringify(input)), { entryId: input.entryId, productCode: "P1", setCodeId: "", mode: "add", quantity: 8, boxQuantity: 0, secondsAgo: 5 });
  const raw = toEntryInput(entryOf(10, { slot: undefined, code: "955" }), 9_000);
  assert.deepEqual(JSON.parse(JSON.stringify(raw)), { entryId: raw.entryId, code: "955", mode: "add", quantity: 1, secondsAgo: 0 });
});

test("同一格一次只传最前面的一条，别的商品照样一起传；一次最多 100 条", () => {
  const [first, recount, other] = [entryOf(0), entryOf(3, { mode: "set", quantity: 8 }), entryOf(4, { slot: slotOf(SET, "s1") })];
  const idsOf = (...entries: PendingEntry[]) => nextBatch(draftOf(...entries)).map((entry) => entry.entryId);
  assert.deepEqual(idsOf(first, recount, other, entryOf(5, { slot: slotOf(SET, "s2") })).slice(0, 2), [first.entryId, other.entryId]);
  assert.equal(idsOf(first, recount, other, entryOf(5, { slot: slotOf(SET, "s2") })).length, 3, "套装的每个子项各算一格");
  const recounts = ["s1", "s2"].map((setCodeId) => entryOf(6, { mode: "set", slot: slotOf(SET, setCodeId) }));
  assert.equal(idsOf(...recounts).length, 2, "两个子项各自重数，也不用互相等");
  const [code, sameCode] = [entryOf(1, { slot: undefined, code: "955" }), entryOf(2, { slot: undefined, code: "955" })];
  assert.deepEqual(idsOf(code, sameCode, first), [code.entryId, first.entryId], "只有条码的按条码算一格");
  assert.equal(idsOf(...Array.from({ length: 130 }, (_, index) => entryOf(index, { slot: undefined, code: `${index}` }))).length, 100);
});

test("只有条码的、还没选子项的，说不准是不是同一格：都是累加就一起传；有重数或删除的，等前面那条有了结果才传", () => {
  const unknown = (code: string, problem?: PendingEntry["problem"]) => entryOf(1, { slot: undefined, code, problem });
  const raw = unknown("955");
  const chooseChild = unknown("500", { status: "choose-child", product: SET, candidates: [] });
  const chooseProduct = unknown("700", { status: "choose-product", candidates: [MUG, SET] });
  const notFound = unknown("000", { status: "not-found", candidates: [] });
  const [mug, child] = [slotOf(MUG, ""), slotOf(SET, "s1")];
  const cases: [PendingEntry, Partial<PendingEntry>, boolean][] = [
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
});

test("得到答复以后，后录的同一格往后挪到一定排在它后面；别的商品、更早录的不动", () => {
  const sent = entryOf(0, { quantity: 10 });
  const recount = entryOf(3, { mode: "set", quantity: 8 });
  const other = entryOf(3, { slot: slotOf(SET, "s1") });
  const old = entryOf(-600);
  const answer = (status: EntryResult["status"]): EntryResult[] => [{ entryId: sent.entryId, status, candidates: [] }];
  const settled = settleAttempt(draftOf(old, sent, recount, other), answer("saved"), 0, 5_000);
  // 前一条最晚可能被算到收到答复的那一刻，第 5 秒。
  assert.deepEqual(settled.entries.map((entry) => entry.notBefore), [undefined, undefined, 5_000, undefined]);
  assert.equal(toEntryInput(settled.entries[2], 9_000).secondsAgo, 4);

  const notBefore = (status: EntryResult["status"], sentAt: number, endedAt: number, first = sent) =>
    settleAttempt(draftOf(first, recount), answer(status), sentAt, endedAt).entries[1].notBefore;
  assert.equal(notBefore("saved", 0, 300), undefined, "平时请求很快，不用挪");
  // 断网时录的、十分钟后才传：只会被算晚一个请求的时长（加上舍掉的不到 1 秒）。
  assert.equal(notBefore("saved", 600_000, 605_000), 6_000);
  // 录完就锁屏，半小时后打开才收到答复：前一条可能是刚刚才发出去的，挪少了会排反。
  assert.equal(notBefore("saved", 0, 1_800_000), 1_800_000);
  // 以前哪一次传的记下的，可能刚刚才迟到。
  assert.equal(notBefore("duplicate", 600_000, 605_000), 605_000);
  assert.equal(notBefore("not-found", 0, 5_000), undefined, "没记下的不用管");
  // 前一条自己挪过，看起来比后录的还晚：后录的跟着挪。
  assert.equal(notBefore("saved", 90_000, 90_300, { ...sent, notBefore: 60_000 }), 61_300);
});

test("只有条码的得到答复，就知道记到了哪个商品：只有这个商品的、还没认出来的跟着挪，别的商品照原来录的时刻", () => {
  const sent = entryOf(0, { slot: undefined, code: "111" });
  const later = [entryOf(3, { mode: "set" }), entryOf(3, { mode: "set", slot: slotOf(SET, "s1") }), entryOf(3, { mode: "set", slot: undefined, code: "955" })];
  const results: EntryResult[] = [{ entryId: sent.entryId, status: "duplicate", line: countLineOf("P1", 1), candidates: [] }];
  const settled = settleAttempt(draftOf(sent, ...later), results, 600_000, 605_000);
  assert.deepEqual(settled.entries.map((entry) => entry.notBefore), [undefined, 605_000, undefined, 605_000]);
});

test("手机的钟往回拨了一小时：同一格后录的还是排在先录的后面，别的商品不受影响", () => {
  const before = draftOf(entryOf(3_600, { quantity: 10 }));
  const draft = appendEntry(before, entryOf(5, { mode: "set", quantity: 8 }));
  assert.deepEqual(numbers(replay([], draft.entries)), { "P1/": [8, 24] });
  assert.deepEqual(draft.entries.map((entry) => toEntryInput(entry, 60_000).secondsAgo), [0, 0], "都报成刚录的，服务器按到达先后");
  assert.equal(appendEntry(before, entryOf(5, { slot: slotOf(SET, "s1") })).entries[1].notBefore, undefined);
  assert.equal(appendEntry(before, entryOf(3_700)).entries[1].notBefore, undefined, "钟没往回拨的照原样");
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

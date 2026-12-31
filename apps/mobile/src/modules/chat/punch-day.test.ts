// 同一个人一天的打卡合成一张：每种情况两格写什么、什么时候自己变，以及聊天页里只留最新一条。
import assert from "node:assert/strict";
import test from "node:test";
import { createInstance } from "i18next";
import en from "@/locales/en/screens/chat.json";
import zh from "@/locales/zh/screens/chat.json";
import { describeLastMessage } from "./display";
import { describePunchDay, isWithdrawnPunch, punchDayKey, type PunchCell } from "./punch-day";
import { buildRoomRows, loadedRowsOf, stalledSide } from "./room-rows";
import { BEN, ME, messageOf } from "./test-data";

function translateOf(lng: "zh" | "en") {
  const i18n = createInstance();
  void i18n.init({ lng, resources: { zh: { chat: zh }, en: { chat: en } }, ns: ["chat"], defaultNS: "chat", interpolation: { escapeValue: false } });
  return (key: string, options?: Record<string, unknown>) => i18n.t(key, options) as string;
}
const t = translateOf("zh");

type Seg = [string | null, string | null, string | null, string | null];
const shift = (roster: [string, string] | null, ...segments: Seg[]) => ({
  rosterStart: roster?.[0] ?? null,
  rosterEnd: roster?.[1] ?? null,
  segments: segments.map(([clockIn, inTone, out, outTone]) => ({ in: clockIn, inTone, out, outTone })),
});
const DAY: [string, string] = ["09:00", "17:30"];
const dayOf = (shifts: unknown[], change: Record<string, unknown> = {}) =>
  ({ key: "1042|b|2026-12-26", workDate: "2026-12-26", utcOffsetMinutes: 600, shifts, meals: [], ...change });
const punchOf = (seq: number, day: unknown, change: Parameters<typeof messageOf>[1] = {}) =>
  messageOf(seq, { kind: "punch", sender: null, body: null, payload: { event: "clock_in", tone: "on_time", time: "08:58", person: BEN, day }, ...change });
/** 门店（UTC+10）当地 12 月 26 日几点。 */
const at = (clock: string, day = 26) => Date.parse(`2026-12-${day}T${clock}:00+10:00`);
const write = (cell: PunchCell) => [cell.tone, [cell.label, cell.value, cell.note].filter(Boolean).join(" ")].join(":");
const show = (shifts: unknown[], now: number, { partial = false, meals = [] as unknown[], translate = t } = {}) => {
  const card = describePunchDay(translate, punchOf(1, dayOf(shifts, { meals })), now, partial)!;
  return { ...card, cells: card.shifts.map((item) => [write(item.clockIn), write(item.clockOut)]) };
};

test("上班、下班各一格：只写时间，迟到不写字、只换颜色", () => {
  const working = show([shift(DAY, ["08:58", "on_time", null, null])], at("10:00"));
  assert.deepEqual(working.cells, [["onTime:上班 08:58", "working:上班中"]]);
  assert.equal(working.name, "Ben");
  assert.equal(working.shifts[0].roster, "排班 09:00–17:30");
  const right = (segment: Seg) => show([shift(DAY, segment)], at("18:00")).cells[0];
  assert.deepEqual(right(["08:58", "on_time", "17:47", "on_time"]), ["onTime:上班 08:58", "onTime:下班 17:47"]);
  assert.deepEqual(right(["09:12", "late", "17:31", "on_time"]), ["late:上班 09:12", "onTime:下班 17:31"]);
  assert.deepEqual(right(["09:31", "very_late", "17:31", "on_time"]), ["veryLate:上班 09:31", "onTime:下班 17:31"]);
});

test("提前下班：排班结束前是灰色，到点还没回来自己变成橘色，不写早退", () => {
  const shifts = [shift(DAY, ["08:55", "on_time", "16:00", "early"])];
  const before = show(shifts, at("17:29"));
  assert.deepEqual([before.cells[0][1], before.changesAt], ["neutral:下班 16:00", at("17:30")]);
  const after = show(shifts, at("17:30"));
  assert.deepEqual([after.cells[0][1], after.changesAt], ["late:下班 16:00", null]);
  // 又回来上班了，就不是早退。
  const back = show([shift(DAY, ["08:55", "on_time", "12:30", "early"], ["13:05", "neutral", null, null])], at("14:00"));
  assert.deepEqual([back.cells[0], back.extras], [["onTime:上班 08:55", "working:上班中"], ["中途离开 12:30–13:05"]]);
});

test("漏打下班卡：过了门店当地 24:00 才写未打卡，和手机在哪个时区无关", () => {
  const shifts = [shift(DAY, ["09:01", "on_time", null, null])];
  const before = show(shifts, at("23:59"));
  assert.deepEqual([before.cells[0][1], before.changesAt], ["working:上班中", at("00:00", 27)]);
  assert.equal(show(shifts, at("00:00", 27)).cells[0][1], "missing:下班 未打卡");
});

test("没来、店长补过上班卡、没有排班", () => {
  assert.deepEqual(show([shift(DAY)], at("09:20")).cells, [["missing:上班 未打卡", "none:下班 –"]]);
  assert.deepEqual(show([shift(DAY, [null, null, "17:30", "on_time"])], at("18:00")).cells, [["missing:上班 未打卡", "onTime:下班 17:30"]]);
  const loose = show([shift(null, ["09:26", "neutral", "14:03", "neutral"])], at("18:00"));
  assert.deepEqual([loose.cells, loose.shifts[0].roster], [[["neutral:上班 09:26", "neutral:下班 14:03"]], "没有排班"]);
});

test("用餐：进行中写从几点开始，吃完写在后面；下了班或过了 24:00 不再写用餐中", () => {
  const shifts = [shift(DAY, ["09:00", "on_time", null, null])];
  const meals = [{ start: "12:31", end: null }];
  assert.equal(show(shifts, at("12:40"), { meals }).cells[0][1], "meal:用餐中 12:31 起");
  assert.equal(show(shifts, at("00:10", 27), { meals }).cells[0][1], "missing:下班 未打卡");
  const done = show(shifts, at("13:10"), { meals: [{ start: "12:31", end: "13:02" }] });
  assert.deepEqual([done.cells[0][1], done.extras], ["working:上班中", ["用餐 12:31–13:02"]]);
});

test("一天两个班：各写各的；前一个班没打下班卡、后一个班已经打了，不用等到半夜就知道漏了", () => {
  const early: [string, string] = ["08:00", "12:00"];
  const late: [string, string] = ["17:00", "21:00"];
  assert.deepEqual(show([shift(early, ["07:58", "on_time", "12:01", "on_time"]), shift(late, ["16:59", "on_time", null, null])], at("18:00")).cells, [
    ["onTime:上班 07:58", "onTime:下班 12:01"],
    ["onTime:上班 16:59", "working:上班中"],
  ]);
  assert.deepEqual(show([shift(early, ["07:58", "on_time", null, null]), shift(late, ["16:59", "on_time", null, null])], at("18:00")).cells, [
    ["onTime:上班 07:58", "missing:下班 未打卡"],
    ["onTime:上班 16:59", "working:上班中"],
  ]);
});

test("后面还有没加载的消息：不标早退、不说未打卡，也不定时重画", () => {
  const open = show([shift(DAY, ["09:01", "on_time", null, null])], at("10:00", 28), { partial: true });
  assert.deepEqual([open.cells[0][1], open.changesAt], ["none:下班 –", null]);
  assert.equal(show([shift(DAY, ["09:01", "on_time", "16:00", "early"])], at("10:00", 28), { partial: true }).cells[0][1], "neutral:下班 16:00");
});

test("英文；以后新加的颜色先用灰色；没有当天内容或内容坏了，退回一次一张", () => {
  const card = show([shift(DAY, ["09:12", "late", "16:00", "early"])], at("18:00"), { translate: translateOf("en") });
  assert.deepEqual([card.cells, card.shifts[0].roster], [[["late:In 09:12", "late:Out 16:00"]], "Roster 09:00–17:30"]);
  assert.equal(show([shift(DAY, ["09:12", "以后新加的", null, null])], at("10:00")).cells[0][0], "neutral:上班 09:12");
  for (const bad of [undefined, null, {}, dayOf([], { shifts: "坏的" }), dayOf([shift(DAY)], { key: "" }), dayOf([shift(DAY)], { workDate: "坏的" })]) {
    assert.equal(punchDayKey(punchOf(1, bad)), null);
    assert.equal(isWithdrawnPunch(punchOf(1, bad)), false);
    assert.equal(describePunchDay(t, punchOf(1, bad), at("10:00"), false), null);
  }
});

const createdAt = (minute: number) => new Date(Date.UTC(2026, 11, 26, 1, minute)).toISOString();
const samePerson = dayOf([shift(DAY)]);
const other = dayOf([shift(DAY)], { key: "1042|c|2026-12-26" });

test("聊天页：同一个人一天只留最新一条，收起来的不占行，也不拆开前后的消息", () => {
  const rows = buildRoomRows(
    [
      messageOf(1, { createdAt: createdAt(0) }),
      punchOf(2, samePerson, { createdAt: createdAt(1) }),
      messageOf(3, { createdAt: createdAt(2) }),
      punchOf(4, other, { createdAt: createdAt(3) }),
      punchOf(5, samePerson, { createdAt: createdAt(4) }),
      punchOf(6, undefined, { createdAt: createdAt(5) }),
      punchOf(7, undefined, { createdAt: createdAt(6) }),
    ],
    [],
    ME.userGuid,
  );
  assert.deepEqual(rows.map((row) => ("message" in row ? `${row.type}${row.message.seq}` : row.type)), [
    "time", "message1", "message3", "punch4", "punch5", "punch6", "punch7",
  ], "以前的消息没有当天内容，照旧一条一张");
  assert.deepEqual(rows.flatMap((row) => (row.type === "message" ? [row.showSender] : [])), [true, false]);
  assert.deepEqual(rows.flatMap((row) => (row.type === "punch" ? [row.joined] : [])), [false, true, true, true]);
  assert.equal(new Set(rows.map((row) => row.key)).size, rows.length, "键不重复");
});

test("改排班后没有班可写：这张不显示，也不露出同一天更早的；列表不再说谁没打卡；后来打了卡照常显示", () => {
  const withdrawn = punchOf(3, dayOf([]), { createdAt: createdAt(2) });
  withdrawn.payload = { ...withdrawn.payload, event: "not_clocked_in", rosterStart: "09:00", rosterEnd: "17:30" };
  const earlier = [messageOf(1, { createdAt: createdAt(0) }), punchOf(2, samePerson, { createdAt: createdAt(1) })];
  const seqsOf = (messages: Parameters<typeof buildRoomRows>[0]) =>
    buildRoomRows(messages, [], ME.userGuid).flatMap((row) => ("message" in row ? [row.message.seq] : []));
  assert.deepEqual(seqsOf([...earlier, withdrawn]), [1]);
  assert.deepEqual(seqsOf([...earlier, withdrawn, punchOf(4, samePerson, { createdAt: createdAt(3) })]), [1, 4]);
  assert.equal(describeLastMessage(t, withdrawn, ME.userGuid), "[打卡]");
  assert.equal(describePunchDay(t, withdrawn, at("10:00"), false), null);
});

test("翻出来的一页全是收起来的：接着往那一头翻；多出了行、刚打开时不翻", () => {
  const load = (seqs: number[], visible: number[] = []) => {
    const messages = seqs.map((seq) => (visible.includes(seq) ? messageOf(seq) : punchOf(seq, samePerson)));
    return loadedRowsOf(messages, buildRoomRows(messages, [], ME.userGuid));
  };
  const opened = load([5, 6]);
  assert.equal(stalledSide(null, opened), null);
  assert.equal(stalledSide(opened, load([3, 4, 5, 6])), "older");
  assert.equal(stalledSide(opened, load([3, 4, 5, 6], [3])), null);
  assert.equal(stalledSide(opened, load([5, 6, 7])), "newer");
  assert.equal(stalledSide(opened, opened), null);
});

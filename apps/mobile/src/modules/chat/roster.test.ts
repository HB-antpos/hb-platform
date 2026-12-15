// 门店群顶上的排班：那一行写什么、和上次看过的比哪几天变了、弹层里每天的内容。用真实的语言包。
import assert from "node:assert/strict";
import test from "node:test";
import { createInstance } from "i18next";
import en from "@/locales/en/screens/chat.json";
import zh from "@/locales/zh/screens/chat.json";
import {
  addDays,
  describeRosterLine,
  initialSelectionOf,
  myRangeOn,
  normalizeRoster,
  seenOf,
  sheetWeeksOf,
  shiftKeyOf,
  shiftsOn,
  unseenChanges,
  weekStartOf,
  weekdayOf,
  type RosterShift,
  type RosterView,
  type RosterWeek,
} from "./roster";

function translateOf(lng: "zh" | "en") {
  const i18n = createInstance();
  void i18n.init({ lng, resources: { zh: { chat: zh }, en: { chat: en } }, ns: ["chat"], defaultNS: "chat", interpolation: { escapeValue: false } });
  return (key: string, options?: Record<string, unknown>) => i18n.t(key, options) as string;
}
const t = translateOf("zh");
const tEn = translateOf("en");

/** 2026-12-14 是周一，「今天」是周四 12-17。我是 Liam，账号大小写和服务端给的不一样。 */
const MONDAY = "2026-12-14";
const TODAY = "2026-12-17";
const ME = "LIAM-1";
const shift = (userGuid: string, day: number, start = "09:00", end = "17:30", weekStart = MONDAY): RosterShift => ({
  userGuid,
  displayName: userGuid.charAt(0).toUpperCase() + userGuid.slice(1, 4),
  date: addDays(weekStart, day),
  start,
  end,
});
const weekOf = (shifts: RosterShift[], change: Partial<RosterWeek> = {}): RosterWeek => ({
  weekStart: MONDAY,
  published: true,
  version: 1,
  changedAt: "2026-12-17T00:02:00Z",
  changedBy: { userGuid: "mia-1", displayName: "Mia" },
  shifts,
  ...change,
});
const viewOf = (...weeks: RosterWeek[]): RosterView => ({ today: TODAY, weeks });
const line = (view: RosterView, seen = seenOf(view, ME), translate = t) =>
  describeRosterLine(translate, view, unseenChanges(view, seen, ME), ME);

test("日期：按字面加减，不受手机时区影响", () => {
  assert.equal(addDays("2026-12-28", 7), "2027-01-04");
  assert.equal(addDays("2026-03-01", -1), "2026-02-28");
  assert.deepEqual([weekdayOf(MONDAY), weekdayOf("2026-12-20")], [1, 0]);
  // 周日还属于周一开头的那一周。
  assert.deepEqual([weekStartOf("2026-12-20"), weekStartOf(MONDAY), weekStartOf(TODAY)], [MONDAY, MONDAY, MONDAY]);
});

test("服务端数据：格式不对的班和周丢掉，没有可显示的就是空", () => {
  const view = normalizeRoster({
    today: TODAY,
    weeks: [
      {
        weekStart: MONDAY, published: true, version: 3, changedAt: "2026-12-17T00:02:00Z", changedBy: { userGuid: "mia-1", displayName: "Mia" },
        shifts: [
          { userGuid: "liam-1", displayName: "Liam", date: TODAY, start: "09:00", end: "17:30" },
          { userGuid: "ava-1", displayName: "Ava", date: "17/12/2026", start: "09:00", end: "17:30" },
          { userGuid: "", displayName: "Nobody", date: TODAY, start: "09:00", end: "17:30" },
          { userGuid: "noah-1", date: TODAY, start: "9am", end: "17:30" },
          null,
        ],
      },
      { weekStart: "next", published: true, version: 1, shifts: [] },
      { weekStart: "2026-12-21", published: "yes", version: 1, changedBy: null },
    ],
  });
  assert.equal(view.today, TODAY);
  assert.deepEqual(view.weeks.map((week) => [week.weekStart, week.published, week.version, week.shifts.length]), [[MONDAY, true, 3, 1], ["2026-12-21", false, 1, 0]]);
  assert.deepEqual(view.weeks[0].changedBy, { userGuid: "mia-1", displayName: "Mia" });
  assert.equal(view.weeks[1].changedBy, null);

  for (const empty of [null, {}, { today: TODAY, weeks: [] }, { today: null, weeks: [{ weekStart: MONDAY, published: true, version: 1, shifts: [] }] }]) {
    assert.deepEqual(normalizeRoster(empty), { today: null, weeks: [] });
  }
});

test("那一行：今天几人上班、我几点；我今天没班；我不在这家店的排班里；都没发布；没有数据", () => {
  const shifts = [shift("liam-1", 3), shift("ava-1", 3, "12:00", "20:00"), shift("noah-1", 3), shift("noah-1", 3, "18:00", "21:00"), shift("liam-1", 0)];
  assert.deepEqual(line(viewOf(weekOf(shifts))), { text: "今天 3 人上班 · 我 09:00–17:30", tone: "normal", mine: false });
  assert.equal(line(viewOf(weekOf(shifts)), undefined, tEn)?.text, "3 on today · You 09:00–17:30");
  // 一天两个班。
  assert.equal(line(viewOf(weekOf([...shifts, shift("liam-1", 3, "18:00", "21:00")])))?.text, "今天 3 人上班 · 我 09:00–17:30、18:00–21:00");
  // 这周有我的班，但今天没有。
  assert.equal(line(viewOf(weekOf([shift("liam-1", 0), shift("ava-1", 3)])))?.text, "今天 1 人上班 · 我今天休息");
  // 我只在下周有班，今天也算休息；两周都没有我（总部的人）就只写前半句。
  const nextWeek = weekOf([shift("liam-1", 1, "09:00", "17:30", addDays(MONDAY, 7))], { weekStart: addDays(MONDAY, 7) });
  assert.equal(line(viewOf(weekOf([shift("ava-1", 3)]), nextWeek))?.text, "今天 1 人上班 · 我今天休息");
  assert.equal(line(viewOf(weekOf([shift("ava-1", 3)])))?.text, "今天 1 人上班");
  assert.equal(line(viewOf(weekOf([])))?.text, "今天 0 人上班");

  // 本周没发布：下周发布了说下周；都没发布是灰的。
  const unpublished = weekOf([], { published: false });
  assert.deepEqual(line(viewOf(unpublished, nextWeek)), { text: "下周排班已发布", tone: "normal", mine: false });
  assert.deepEqual(line(viewOf(nextWeek)), { text: "下周排班已发布", tone: "normal", mine: false });
  assert.deepEqual(line(viewOf(unpublished)), { text: "本周排班还没发布", tone: "muted", mine: false });
  assert.equal(line(viewOf(unpublished), undefined, tEn)?.text, "This week's roster isn't out yet");

  // 不是门店群、这家店没同步、太久没对上账：没有这一行。
  assert.equal(line({ today: null, weeks: [] }), null);
});

test("没看过的变化：改了哪几天、有没有改到我的班；看过就恢复；只改名字不算", () => {
  const before = viewOf(weekOf([shift("liam-1", 3), shift("ava-1", 3), shift("noah-1", 5), shift("ava-1", 1)]));
  const seen = seenOf(before, ME);
  assert.deepEqual(unseenChanges(before, seen, ME), []);

  // 我周四的班改了时间、Noah 周六的班没了、Ava 周日加了一个班；Ava 周二的没动。
  const afterShifts = [shift("liam-1", 3, "10:00", "18:30"), shift("ava-1", 3), shift("ava-1", 6), shift("ava-1", 1)];
  const after = viewOf(weekOf(afterShifts, { version: 2 }));
  const [change, ...rest] = unseenChanges(after, seen, ME);
  assert.equal(rest.length, 0);
  assert.deepEqual(
    [change.kind, change.days, change.mine],
    ["updated", [addDays(MONDAY, 3), addDays(MONDAY, 5), addDays(MONDAY, 6)], true],
  );
  // 「已改」只标在变了的班上：同一天没动的 Ava 不标。
  assert.deepEqual([...change.shiftKeys].sort(), [shiftKeyOf(afterShifts[0]), shiftKeyOf(afterShifts[2])].sort());
  assert.deepEqual(line(after, seen), { text: "排班有更新：周四、周六、周日", tone: "update", mine: true });
  assert.equal(line(after, seen, tEn)?.text, "Updated: Thu, Sat, Sun");
  // 点开看过：恢复成平时的样子。
  assert.equal(line(after)?.text, "今天 2 人上班 · 我 10:00–18:30");

  // 只改到别人的班：没有「含你的班」。我的班被删掉也算改到我。
  const others = viewOf(weekOf([shift("liam-1", 3), shift("ava-1", 3, "12:00", "20:00"), shift("noah-1", 5), shift("ava-1", 1)], { version: 2 }));
  assert.deepEqual([unseenChanges(others, seen, ME)[0].days, unseenChanges(others, seen, ME)[0].mine], [[addDays(MONDAY, 3)], false]);
  const removed = viewOf(weekOf([shift("ava-1", 3), shift("noah-1", 5), shift("ava-1", 1)], { version: 2 }));
  assert.equal(unseenChanges(removed, seen, ME)[0].mine, true);

  // 版本变了但班没变（同事改了名字）：不提示。
  const renamed = viewOf(weekOf(before.weeks[0].shifts.map((item) => ({ ...item, displayName: `${item.displayName} B` })), { version: 2 }));
  assert.deepEqual(unseenChanges(renamed, seen, ME), []);
  // 发布以后把班全删了（变成没发布）：照样说哪几天变了。
  const cleared = viewOf(weekOf([], { version: 2, published: false }));
  assert.deepEqual(unseenChanges(cleared, seen, ME)[0].days, [addDays(MONDAY, 1), addDays(MONDAY, 3), addDays(MONDAY, 5)]);
});

test("没看过的变化：新发布的一周；本机没有记录也算新发布；本周和下周都变了先说本周", () => {
  const nextStart = addDays(MONDAY, 7);
  const thisWeek = weekOf([shift("liam-1", 3)]);
  const nextDraft = weekOf([], { weekStart: nextStart, published: false });
  const seen = seenOf(viewOf(thisWeek, nextDraft), ME);

  const nextPublished = weekOf([shift("liam-1", 1, "09:00", "17:30", nextStart)], { weekStart: nextStart, version: 2 });
  const view = viewOf(thisWeek, nextPublished);
  assert.deepEqual(unseenChanges(view, seen, ME).map((item) => [item.weekStart, item.kind, item.days]), [[nextStart, "published", []]]);
  assert.deepEqual(line(view, seen), { text: "下周排班已发布", tone: "update", mine: false });
  assert.equal(line(view, seen, tEn)?.text, "Next week's roster is out");

  // 换了手机、或者第一次用：已发布的周都提示一次；没发布的不提示。
  assert.deepEqual(unseenChanges(viewOf(thisWeek, nextDraft), {}, ME).map((item) => item.kind), ["published"]);
  assert.equal(line(viewOf(thisWeek, nextDraft), {})?.text, "本周排班已发布");

  // 下周发布以后又改了：写明是下周。两周都有变化时先说本周。
  const seenNext = seenOf(view, ME);
  const nextChanged = weekOf([shift("liam-1", 2, "09:00", "17:30", nextStart)], { weekStart: nextStart, version: 3 });
  assert.equal(line(viewOf(thisWeek, nextChanged), seenNext)?.text, "下周排班有更新：周二、周三");
  const bothChanged = viewOf(weekOf([shift("liam-1", 4)], { version: 2 }), nextChanged);
  assert.equal(line(bothChanged, seenNext)?.text, "排班有更新：周四、周五");
  assert.equal(unseenChanges(bothChanged, seenNext, ME).length, 2);
});

test("本机只记摘要，不记谁几点上班；过去的周不留", () => {
  const view = viewOf(weekOf([shift("liam-1", 3), shift("ava-1", 3)]));
  const stored = JSON.stringify(seenOf(view, ME));
  for (const secret of ["liam", "ava", "Liam", "09:00", "17:30"]) assert.equal(stored.includes(secret), false, secret);
  // 我自己的班带记号。
  assert.equal(seenOf(view, ME)[MONDAY].days[TODAY].filter((mark) => mark.startsWith("*")).length, 1);
  // 换周以后服务端不再给上周，上周的记录跟着丢。
  const next = { today: addDays(TODAY, 7), weeks: [weekOf([], { weekStart: addDays(MONDAY, 7) })] };
  assert.deepEqual(Object.keys(seenOf(next, ME)), [addDays(MONDAY, 7)]);
});

test("弹层：本周和下周各七天，格子里是我自己的班；下周没数据写还没发布；先看有变化的那天", () => {
  const shifts = [shift("liam-1", 3), shift("ava-1", 3, "08:30", "17:00"), shift("noah-1", 3), shift("liam-1", 0)];
  const before = viewOf(weekOf(shifts));
  const [thisWeek, nextWeek] = sheetWeeksOf(before, [], ME);
  assert.deepEqual([thisWeek.weekStart, thisWeek.published, nextWeek.weekStart, nextWeek.published, nextWeek.week], [MONDAY, true, addDays(MONDAY, 7), false, undefined]);
  assert.deepEqual(thisWeek.days.map((day) => day.weekday), [1, 2, 3, 4, 5, 6, 0]);
  assert.deepEqual(thisWeek.days.map((day) => day.mine.length), [1, 0, 0, 1, 0, 0, 0]);
  assert.deepEqual(thisWeek.days.filter((day) => day.isToday).map((day) => day.date), [TODAY]);
  assert.equal(nextWeek.days.some((day) => day.isToday), false);
  // 一天里按上班时间排，同一时间按名字。
  assert.deepEqual(shiftsOn(thisWeek.week, TODAY).map((item) => item.userGuid), ["ava-1", "liam-1", "noah-1"]);
  assert.equal(myRangeOn(thisWeek.week, TODAY, ME, "、"), "09:00–17:30");
  assert.equal(myRangeOn(thisWeek.week, addDays(MONDAY, 1), ME, "、"), "");
  // 没有没看过的变化：停在今天。
  assert.deepEqual(initialSelectionOf(before, []), { weekStart: MONDAY, date: TODAY });

  // 周六改了：周六带红点，点开先看周六。
  const after = viewOf(weekOf([...shifts, shift("liam-1", 5)], { version: 2 }));
  const changes = unseenChanges(after, seenOf(before, ME), ME);
  assert.deepEqual(sheetWeeksOf(after, changes, ME)[0].days.filter((day) => day.changed).map((day) => day.date), [addDays(MONDAY, 5)]);
  assert.deepEqual(initialSelectionOf(after, changes), { weekStart: MONDAY, date: addDays(MONDAY, 5) });
  // 下周新发布：先看下周，停在周一。
  const published = unseenChanges(viewOf(weekOf(shifts), weekOf([], { weekStart: addDays(MONDAY, 7) })), seenOf(before, ME), ME);
  assert.deepEqual(initialSelectionOf(before, published), { weekStart: addDays(MONDAY, 7), date: addDays(MONDAY, 7) });
  assert.equal(initialSelectionOf({ today: null, weeks: [] }, []), null);
});

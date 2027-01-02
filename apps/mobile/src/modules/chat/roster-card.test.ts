// 排班的两张卡片：顶上那张显示哪一周、写什么；群里那张写什么；同一周只有最新的一条画成卡片。用真实的语言包。
import assert from "node:assert/strict";
import test from "node:test";
import { createInstance } from "i18next";
import en from "@/locales/en/screens/chat.json";
import zh from "@/locales/zh/screens/chat.json";
import { buildRoomRows } from "./room-rows";
import { addDays, initialSelectionOf, seenOf, unseenChanges, type RosterShift, type RosterView, type RosterWeek } from "./roster";
import { describeRosterMessageCard, describeRosterPin, rosterCardOf, rosterStampOf, showsRosterCard } from "./roster-card";
import { messageOf } from "./test-data";

function translateOf(lng: "zh" | "en") {
  const i18n = createInstance();
  void i18n.init({ lng, resources: { zh: { chat: zh }, en: { chat: en } }, ns: ["chat"], defaultNS: "chat", interpolation: { escapeValue: false } });
  return (key: string, options?: Record<string, unknown>) => i18n.t(key, options) as string;
}
const t = translateOf("zh");
const tEn = translateOf("en");

/** 2026-12-14 是周一，「今天」是周四 12-17。我是 Liam，账号大小写和服务端给的不一样。 */
const MONDAY = "2026-12-14";
const NEXT = "2026-12-21";
const TODAY = "2026-12-17";
const ME = "LIAM-1";
/** 手机上现在是 12-17 当天：卡片上的时间写「今天」。 */
const NOW = new Date(2026, 11, 17, 15, 0);
const CHANGED_AT = new Date(2026, 11, 17, 10, 2).toISOString();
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
  changedAt: CHANGED_AT,
  changedBy: { userGuid: "mia-1", displayName: "Mia" },
  shifts,
  ...change,
});
const viewOf = (...weeks: RosterWeek[]): RosterView => ({ today: TODAY, weeks });
const pin = (view: RosterView, seen = seenOf(view, ME), picked: string | null = null, translate = t, me = ME) =>
  describeRosterPin(translate, view, unseenChanges(view, seen, me), me, picked, NOW);

const THIS_WEEK = weekOf([shift("liam-1", 0), shift("liam-1", 3), shift("ava-1", 3, "12:00", "20:30"), shift("noah-1", 5)]);
const NEXT_WEEK = weekOf([shift("liam-1", 0, "09:00", "17:30", NEXT), shift("ava-1", 1, "09:00", "13:00", NEXT)], { weekStart: NEXT });

test("顶上的卡片：平时显示本周，格子里是我每天的班，今天标出来", () => {
  const card = pin(viewOf(THIS_WEEK));
  assert.ok(card);
  assert.deepEqual([card.weekStart, card.which, card.switchable, card.badge, card.mine, card.rostered], [MONDAY, "this", false, null, false, true]);
  assert.deepEqual(card.cells.map((cell) => cell.mine.map((item) => `${item.start}–${item.end}`).join()), ["09:00–17:30", "", "", "09:00–17:30", "", "", ""]);
  assert.deepEqual(card.cells.map((cell) => cell.count), [1, 0, 0, 2, 0, 1, 0]);
  assert.deepEqual(card.cells.map((cell) => cell.isToday), [false, false, false, true, false, false, false]);
  assert.equal(card.footer, "今天 2 人上班 · Mia 今天 10:02 更新");
  assert.equal(pin(viewOf(THIS_WEEK), undefined, null, tEn)?.footer, "2 on today · Updated by Mia · Today 10:02");
});

test("顶上的卡片：两周都没发布不摆空卡片；本周没发布就显示下周", () => {
  assert.equal(pin(viewOf(weekOf([], { published: false }))), null);
  assert.equal(describeRosterPin(t, { today: null, weeks: [] }, [], ME, null, NOW), null);
  const card = pin(viewOf(weekOf([], { published: false }), NEXT_WEEK));
  assert.deepEqual([card?.weekStart, card?.which, card?.switchable], [NEXT, "next", false]);
  assert.equal(card?.footer, "下周一开始 · Mia 今天 10:02 更新");
});

test("顶上的卡片：刚发布的下周排最前，写「新发布」；看过以后回到本周", () => {
  const before = viewOf(THIS_WEEK);
  const after = viewOf(THIS_WEEK, NEXT_WEEK);
  const fresh = pin(after, seenOf(before, ME));
  assert.deepEqual([fresh?.weekStart, fresh?.which, fresh?.badge, fresh?.switchable], [NEXT, "next", "published", true]);
  assert.equal(fresh?.footer, "下周一开始 · Mia 今天 10:02 发布");
  assert.equal(pin(after, seenOf(before, ME), null, tEn)?.footer, "Starts Monday · Published by Mia · Today 10:02");
  // 看过了：回到本周，两周都发布了可以切。
  assert.deepEqual([pin(after)?.weekStart, pin(after)?.badge, pin(after)?.switchable], [MONDAY, null, true]);
});

test("顶上的卡片：改过的那几天带红点，改到我的班多一个标记；两周都有变化先看本周", () => {
  const before = viewOf(THIS_WEEK, NEXT_WEEK);
  const changed = weekOf(
    [shift("liam-1", 0), shift("liam-1", 3), shift("ava-1", 3, "12:00", "20:30"), shift("liam-1", 5, "12:00", "20:30"), shift("ruby-1", 6, "10:00", "16:00")],
    { version: 2 },
  );
  const nextChanged = { ...NEXT_WEEK, version: 2, shifts: [...NEXT_WEEK.shifts, shift("noah-1", 2, "09:00", "17:30", NEXT)] };
  const card = pin(viewOf(changed, nextChanged), seenOf(before, ME));
  assert.deepEqual([card?.weekStart, card?.badge, card?.mine], [MONDAY, "updated", true]);
  assert.deepEqual(card?.cells.map((cell) => cell.changed), [false, false, false, false, false, true, true]);
  // 只改了别人的班：有更新，但不带「含你的班」。
  const others = pin(viewOf(THIS_WEEK, nextChanged), seenOf(before, ME));
  assert.deepEqual([others?.weekStart, others?.badge, others?.mine], [NEXT, "updated", false]);
});

test("顶上的卡片：自己切到哪一周就显示哪一周；切到没发布的不算", () => {
  const view = viewOf(THIS_WEEK, NEXT_WEEK);
  assert.equal(pin(view, undefined, NEXT)?.weekStart, NEXT);
  assert.equal(pin(view, undefined, MONDAY)?.weekStart, MONDAY);
  assert.equal(pin(viewOf(THIS_WEEK, { ...NEXT_WEEK, published: false }), undefined, NEXT)?.weekStart, MONDAY);
  // 排班一变，版本就不一样：聊天页靠它让「切到哪一周」「收起」失效。
  assert.notEqual(rosterStampOf(view), rosterStampOf(viewOf({ ...THIS_WEEK, version: 2 }, NEXT_WEEK)));
  assert.equal(rosterStampOf(view), rosterStampOf(viewOf({ ...THIS_WEEK }, { ...NEXT_WEEK })));
});

test("顶上的卡片：自己在这家店没有班的人，格子里是每天几人上班", () => {
  const card = pin(viewOf(THIS_WEEK), seenOf(viewOf(THIS_WEEK), "hq-9"), null, t, "hq-9");
  assert.equal(card?.rostered, false);
  assert.deepEqual(card?.cells.map((cell) => cell.count), [1, 0, 0, 2, 0, 1, 0]);
});

test("点卡片进弹层：停在点的那一天；只指定了周，有今天看今天，否则看有变化的那天，再不然是周一", () => {
  const view = viewOf(THIS_WEEK, NEXT_WEEK);
  assert.deepEqual(initialSelectionOf(view, [], { weekStart: MONDAY, date: addDays(MONDAY, 5) }), { weekStart: MONDAY, date: addDays(MONDAY, 5) });
  assert.deepEqual(initialSelectionOf(view, [], { weekStart: MONDAY }), { weekStart: MONDAY, date: TODAY });
  assert.deepEqual(initialSelectionOf(view, [], { weekStart: NEXT }), { weekStart: NEXT, date: NEXT });
  const changes = [{ weekStart: NEXT, kind: "updated" as const, days: [addDays(NEXT, 2)], mine: false, shiftKeys: new Set<string>() }];
  assert.deepEqual(initialSelectionOf(view, changes, { weekStart: NEXT }), { weekStart: NEXT, date: addDays(NEXT, 2) });
  // 卡片说的那一周已经过去了：按原来的规则，看今天。
  assert.deepEqual(initialSelectionOf(view, [], { weekStart: addDays(MONDAY, -7) }), { weekStart: MONDAY, date: TODAY });
});

// ---- 群里的那一张。

const MIA = { userGuid: "mia-1", displayName: "Mia" };
const cardMessage = (seq: number, event: "roster_published" | "roster_updated", weekStart: string, card: unknown) =>
  messageOf(seq, {
    kind: "system",
    sender: null,
    body: null,
    createdAt: new Date(2026, 11, 17, 15, 40).toISOString(),
    payload: { event, actor: MIA, targets: [], name: null, weekStart, ...(card === undefined ? {} : { card }) },
  });
const change = (userGuid: string, name: string, day: number, before: string[], after: string[], weekStart = MONDAY) =>
  ({ person: { userGuid, displayName: name }, date: addDays(weekStart, day), before, after });
const COUNTS = [9, 10, 8, 10, 10, 12, 8];

test("群里的卡片：读不出卡片内容的仍然是一行灰字", () => {
  assert.equal(rosterCardOf(cardMessage(1, "roster_published", NEXT, undefined)), null, "旧版群聊服务发的没有 card");
  assert.equal(rosterCardOf(cardMessage(1, "roster_published", NEXT, { published: true, counts: [1, 2], changes: [], changeCount: 0 })), null);
  assert.equal(rosterCardOf(cardMessage(1, "roster_published", NEXT, { published: true, counts: COUNTS, changes: "x", changeCount: 0 })), null);
  assert.equal(rosterCardOf(messageOf(1, { payload: { card: { published: true, counts: COUNTS, changes: [], changeCount: 0 } } })), null, "不是排班提示");
  // 格式不对的一处改动丢掉，其余照常；总数不会比列出来的少。
  const card = rosterCardOf(cardMessage(1, "roster_updated", MONDAY, {
    published: true, counts: COUNTS, changeCount: 1,
    changes: [change("liam-1", "Liam", 5, ["10:00–18:00"], ["12:00–20:30"]), { person: { userGuid: "" }, date: "x" }, change("ava-1", "Ava", 6, [], ["10:00–16:00"])],
  }));
  assert.deepEqual([card?.kind, card?.weekStart, card?.changes.length, card?.changeCount], ["updated", MONDAY, 2, 2]);
});

test("群里的卡片：发布的那张写每天几人、我这周几天班，这一周挂在顶上就写已置顶", () => {
  const message = cardMessage(7, "roster_published", NEXT, { published: true, counts: COUNTS, changes: [], changeCount: 0 });
  const content = rosterCardOf(message);
  assert.ok(showsRosterCard(content));
  const next = weekOf(
    [0, 1, 2, 4, 6].map((day) => shift("liam-1", day, "09:00", "17:30", NEXT)).concat(shift("ava-1", 0, "09:00", "13:00", NEXT)),
    { weekStart: NEXT },
  );
  const card = describeRosterMessageCard(t, message, content, viewOf(THIS_WEEK, next), ME, NOW);
  assert.deepEqual(
    [card.title, card.subtitle, card.myLine, card.pinned, card.canOpen, card.mine, card.more],
    ["下周排班已发布", "12/21–12/27 · Mia 今天 15:40 发布", "5 天 · 周四、周六休", true, true, false, 0],
  );
  // 每天几人用现在的排班，和顶上那张一致。
  assert.deepEqual(card.counts?.map((day) => day.count), [2, 1, 1, 0, 1, 0, 1]);
  assert.deepEqual(card.counts?.map((day) => day.weekday), [1, 2, 3, 4, 5, 6, 0]);

  const english = describeRosterMessageCard(tEn, message, content, viewOf(THIS_WEEK, next), ME, NOW);
  assert.deepEqual(
    [english.title, english.subtitle, english.myLine],
    ["Next week's roster is out", "21/12–27/12 · Published by Mia · Today 15:40", "5 of 7 days · off Thu, Sat"],
  );

  // 这一周没有排我的班；我在这家店根本没有班（总部的人）就不写这一行。
  const without = weekOf([shift("ava-1", 0, "09:00", "13:00", NEXT)], { weekStart: NEXT });
  assert.equal(describeRosterMessageCard(t, message, content, viewOf(THIS_WEEK, without), ME, NOW).myLine, "这一周没有排你的班");
  assert.equal(describeRosterMessageCard(t, message, content, viewOf(THIS_WEEK, next), "hq-9", NOW).myLine, null);

  // 这一周已经过去、顶上看不到了：每天几人用卡片里当时存的，不给「查看排班」，也不写已置顶。
  const later: RosterView = { today: addDays(NEXT, 14), weeks: [weekOf([], { weekStart: addDays(NEXT, 14) })] };
  const past = describeRosterMessageCard(t, message, content, later, ME, NOW);
  assert.deepEqual([past.title, past.pinned, past.canOpen, past.myLine], ["排班已发布", false, false, null]);
  assert.deepEqual(past.counts?.map((day) => day.count), COUNTS);
  assert.equal(describeRosterMessageCard(t, message, content, undefined, ME, NOW).title, "排班已发布", "还没取到排班");
});

test("群里的卡片：更新的那张列出改了谁、哪天、从几点到几点，我的排最前，最多三行", () => {
  const message = cardMessage(9, "roster_updated", MONDAY, {
    published: true, counts: COUNTS, changeCount: 4,
    changes: [
      change("jack-1", "Jack", 5, ["12:00–20:30"], ["12:00–21:00"]),
      change("liam-1", "Liam", 5, ["10:00–18:00"], ["12:00–20:30"]),
      change("ruby-1", "Ruby", 6, [], ["10:00–16:00"]),
      change("noah-1", "Noah", 6, ["09:00–13:00"], []),
    ],
  });
  const content = rosterCardOf(message);
  assert.ok(showsRosterCard(content));
  const card = describeRosterMessageCard(t, message, content, viewOf(THIS_WEEK), ME, NOW);
  assert.deepEqual([card.title, card.subtitle, card.mine, card.more, card.counts, card.myLine, card.pinned], [
    "本周排班有更新", "12/14–12/20 · Mia 今天 15:40 更新", true, 1, null, null, false,
  ]);
  assert.deepEqual(card.rows.map((row) => [row.day, row.name, row.mine, row.now, row.was, row.note]), [
    ["周六 12/19", "Liam（我）", true, "12:00–20:30", "10:00–18:00", null],
    ["周六 12/19", "Jack", false, "12:00–21:00", "12:00–20:30", null],
    ["周日 12/20", "Ruby", false, "10:00–16:00", null, "新排的班"],
  ]);
  // 班没了：写「班取消了」，原来的时间划掉。
  const gone = cardMessage(10, "roster_updated", MONDAY, {
    published: true, counts: COUNTS, changeCount: 1, changes: [change("noah-1", "Noah", 6, ["09:00–13:00"], [])],
  });
  const removed = describeRosterMessageCard(t, gone, rosterCardOf(gone)!, viewOf(THIS_WEEK), ME, NOW);
  assert.deepEqual(removed.rows.map((row) => [row.now, row.was, row.note]), [["班取消了", "09:00–13:00", null]]);
  assert.deepEqual([removed.mine, removed.more], [false, 0]);
});

test("群里的卡片：发布以后班又被删光、改动又改回去的，不画成卡片", () => {
  const unpublished = rosterCardOf(cardMessage(1, "roster_published", NEXT, { published: false, counts: [0, 0, 0, 0, 0, 0, 0], changes: [], changeCount: 0 }));
  assert.equal(showsRosterCard(unpublished), false);
  const reverted = rosterCardOf(cardMessage(1, "roster_updated", MONDAY, { published: true, counts: COUNTS, changes: [], changeCount: 0 }));
  assert.equal(showsRosterCard(reverted), false);
  assert.equal(showsRosterCard(null), false);
});

test("行的排列：同一周的排班提示只有最新一条画成卡片，前面的收成一行灰字并写上已更新", () => {
  const published = { published: true, counts: COUNTS, changes: [], changeCount: 0 };
  const updated = { published: true, counts: COUNTS, changeCount: 1, changes: [change("liam-1", "Liam", 5, ["10:00–18:00"], ["12:00–20:30"])] };
  const rows = buildRoomRows(
    [
      cardMessage(1, "roster_published", MONDAY, published),
      cardMessage(2, "roster_published", NEXT, published),
      cardMessage(3, "roster_updated", MONDAY, updated),
      // 旧版发的没有卡片内容：一行灰字，不算「已更新」。
      cardMessage(4, "roster_updated", addDays(NEXT, 7), undefined),
    ],
    [],
    ME,
  ).filter((row) => row.type !== "time");
  assert.deepEqual(
    rows.map((row) => [row.type, row.type === "notice" ? row.superseded : null]),
    [["notice", true], ["roster", null], ["roster", null], ["notice", false]],
  );
  // 不是排班提示的系统消息、撤回的消息不受影响。
  const others = buildRoomRows([messageOf(1, { kind: "system", sender: null, payload: { event: "renamed" } }), messageOf(2, { recalledAt: "2026-12-14T01:00:03Z" })], [], ME);
  assert.deepEqual(others.flatMap((row) => (row.type === "notice" ? [row.superseded] : [])), [false, false]);
});

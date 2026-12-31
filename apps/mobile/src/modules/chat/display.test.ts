// 界面文字、行的排列、@成员。用真实的语言包，文案键写错会直接露出来。
import assert from "node:assert/strict";
import test from "node:test";
import { createInstance } from "i18next";
import en from "@/locales/en/screens/chat.json";
import zh from "@/locales/zh/screens/chat.json";
import {
  describeFutureTime,
  describeLastMessage,
  describeListTime,
  describeRecalled,
  describeReply,
  describeRoomTime,
  describeSystemMessage,
  initialOf,
  isAnnouncementMatch,
  pinnedSeqOf,
  rosterWeekOf,
  titleOf,
} from "./display";
import { activeMentions, findMentionTrigger, insertMention, splitMentions } from "./mentions";
import { describePunchCard } from "./punch";
import { buildRoomRows, findRowIndex } from "./room-rows";
import { BEN, conversationOf, ME, messageOf, pendingOf } from "./test-data";

function translateOf(lng: "zh" | "en") {
  const i18n = createInstance();
  void i18n.init({ lng, resources: { zh: { chat: zh }, en: { chat: en } }, ns: ["chat"], defaultNS: "chat", interpolation: { escapeValue: false } });
  return (key: string, options?: Record<string, unknown>) => i18n.t(key, options) as string;
}
const t = translateOf("zh");
const tEn = translateOf("en");
const CARA = { userGuid: "c", displayName: "Cara" };
const punchOf = (seq: number, payload: Record<string, unknown>, createdAt?: string) =>
  messageOf(seq, { kind: "punch", sender: null, body: null, payload: { person: BEN, ...payload }, ...(createdAt ? { createdAt } : {}) });
const ROSTER = { rosterStart: "09:00", rosterEnd: "17:30" };
/** 按手机所在时区写，换时区跑也一样。 */
const local = (year: number, month: number, day: number, hour = 9, minute = 5) => new Date(year, month - 1, day, hour, minute);

test("列表时间：今天写几点，其余写哪天", () => {
  const now = local(2026, 12, 14, 15);
  const at = (date: Date) => describeListTime(t, date.toISOString(), now);
  assert.equal(at(local(2026, 12, 14)), "09:05");
  assert.equal(at(local(2026, 12, 13, 23, 59)), "昨天");
  assert.equal(at(local(2026, 12, 9)), "周三");
  assert.equal(at(local(2026, 12, 7)), "12-07", "满 7 天改写日期，不和本周的同一天混淆");
  assert.equal(at(local(2025, 12, 31)), "2025-12-31");
  assert.equal(at(local(2026, 12, 14, 15, 2)), "15:02", "手机时间慢一点时不算未来");
  assert.equal(describeListTime(t, "", now), "");
  assert.equal(describeRoomTime(t, local(2026, 12, 14).toISOString(), now), "今天 09:05");
  assert.equal(describeRoomTime(tEn, local(2026, 12, 13).toISOString(), now), "Yesterday 09:05");
});

test("系统消息", () => {
  const of = (payload: Record<string, unknown>, translate = t) =>
    describeSystemMessage(translate, messageOf(1, { kind: "system", sender: null, payload }), ME.userGuid);
  assert.equal(of({ event: "members_added", actor: BEN, targets: [ME, CARA] }), "Ben 把你、Cara 拉进了群聊");
  assert.equal(of({ event: "members_added", actor: ME, targets: [CARA] }), "你把 Cara 拉进了群聊");
  assert.equal(of({ event: "members_added", actor: BEN, targets: [ME, CARA] }, tEn), "Ben added you, Cara");
  assert.equal(of({ event: "renamed", actor: BEN, name: "圣诞排班" }), "Ben 把群名改成了「圣诞排班」");
  assert.equal(of({ event: "以后新加的" }), "群信息有变化");
  assert.equal(of({ event: "member_left" }), "已离职员工 退出了群聊");
  assert.equal(of({ event: "message_pinned", actor: BEN, seq: 3 }), "Ben 置顶了一条消息");
  assert.equal(of({ event: "message_pinned", actor: ME, seq: 3 }, tEn), "You pinned a message");
  // 排班提示带上是哪一周；英文日期是日在前。
  assert.equal(of({ event: "roster_published", actor: BEN, weekStart: "2026-12-14" }), "Ben 发布了排班 12/14–12/20");
  assert.equal(of({ event: "roster_updated", actor: ME, weekStart: "2026-12-28" }), "你更新了排班 12/28–1/3");
  assert.equal(of({ event: "roster_updated", actor: BEN, weekStart: "2026-12-14" }, tEn), "Ben updated the roster 14/12–20/12");
  assert.equal(of({ event: "roster_published", actor: BEN }), "Ben 发布了排班", "没带日期也读得通");
});

test("排班提示说的是哪一周：带了日期才给「查看」", () => {
  const of = (payload: Record<string, unknown> | null, kind: "system" | "text" = "system") =>
    rosterWeekOf(messageOf(9, { kind, sender: null, payload }));
  assert.equal(of({ event: "roster_published", weekStart: "2026-12-14" }), "2026-12-14");
  assert.equal(of({ event: "roster_updated", weekStart: "2026-12-14" }), "2026-12-14");
  for (const weekStart of [undefined, null, 20261214, "12/14", ""]) {
    assert.equal(of({ event: "roster_published", weekStart }), null, String(weekStart));
  }
  assert.equal(of({ event: "renamed", weekStart: "2026-12-14" }), null, "别的群提示不算");
  assert.equal(of({ event: "roster_published", weekStart: "2026-12-14" }, "text"), null);
  assert.equal(of(null), null);
});

test("「某某置顶了一条消息」指的是哪条：带了序号才能点过去", () => {
  const of = (payload: Record<string, unknown> | null, kind: "system" | "text" = "system") =>
    pinnedSeqOf(messageOf(9, { kind, sender: null, payload }));
  assert.equal(of({ event: "message_pinned", actor: BEN, seq: 3 }), 3);
  for (const seq of [undefined, null, "3", 0, -1, 1.5]) assert.equal(of({ event: "message_pinned", seq }), null, String(seq));
  assert.equal(of({ event: "renamed", seq: 3 }), null, "别的群提示不能点");
  assert.equal(of({ event: "message_pinned", seq: 3 }, "text"), null);
  assert.equal(of(null), null);
});

test("还没到的时间：当天只写几点，明天、更远的带上哪天", () => {
  const now = local(2026, 12, 15, 9, 45);
  const at = (date: Date, translate = t) => describeFutureTime(translate, date.toISOString(), now);
  assert.equal(at(local(2026, 12, 15, 10, 45)), "10:45");
  assert.equal(at(local(2026, 12, 15, 23, 59)), "23:59");
  assert.equal(at(local(2026, 12, 16, 0, 5)), "明天 00:05");
  assert.equal(at(local(2026, 12, 16, 9, 45), tEn), "tomorrow 09:45");
  assert.equal(at(local(2026, 12, 17, 9, 45)), "12-17 09:45");
  assert.equal(at(local(2027, 1, 1, 0, 0)), "2027-01-01 00:00");
  // 已经过了的（手机的钟快了）：带上哪天，不把昨天的点数当成今天的。
  assert.equal(at(local(2026, 12, 15, 9, 0)), "09:00");
  assert.equal(at(local(2026, 12, 14, 23, 30)), "昨天 23:30");
  assert.equal(describeFutureTime(t, "乱写的", now), "");
});

test("撤回：自己撤回和店长撤回分开写", () => {
  const recalledAt = "2026-12-14T01:01:00Z";
  assert.equal(describeRecalled(t, messageOf(1, { recalledAt, recalledBy: BEN }), ME.userGuid), "Ben 撤回了一条消息");
  assert.equal(describeRecalled(t, messageOf(1, { recalledAt, recalledBy: ME }), ME.userGuid), "你撤回了 Ben 的一条消息");
  assert.equal(describeRecalled(tEn, messageOf(1, { sender: ME, recalledAt, recalledBy: BEN }), ME.userGuid), "Ben recalled a message from you");
});

test("列表第二行", () => {
  const last = (change: Parameters<typeof messageOf>[1]) => describeLastMessage(t, messageOf(1, change), ME.userGuid);
  assert.equal(last({ body: "第一行\n第二行" }), "Ben：第一行 第二行");
  assert.equal(last({ sender: ME, kind: "image", body: null }), "你：[图片]");
  assert.equal(last({ kind: "product", body: null, payload: { name: "圣诞袜" } }), "Ben：[商品] 圣诞袜");
  assert.equal(last({ kind: "file", body: null, payload: { name: "排班表.xlsx", sizeBytes: 9 } }), "Ben：[文件] 排班表.xlsx");
  assert.equal(last({ kind: "unsupported", body: null }), "Ben：[这个版本看不了，请更新 App]");
  assert.equal(last({ body: null, recalledAt: "2026-12-14T01:01:00Z", recalledBy: BEN }), "Ben 撤回了一条消息");
  assert.equal(describeLastMessage(t, null, ME.userGuid), "");
  assert.equal(describeReply(t, { seq: 1, kind: "text", sender: BEN, text: "到货了", recalled: false }, ME.userGuid), "Ben：到货了");
  assert.equal(describeReply(t, { seq: 1, kind: "text", sender: BEN, text: null, recalled: true }, ME.userGuid), "原消息已撤回");
});

test("打卡卡片：只有谁、打卡时间、排班时间；颜色照主后台给的；看不懂的不显示", () => {
  const card = (payload: Record<string, unknown>, translate = t) => describePunchCard(translate, punchOf(1, payload));
  assert.deepEqual(card({ event: "clock_in", tone: "late", time: "09:08", ...ROSTER }), {
    userGuid: BEN.userGuid, name: "Ben", action: "上班", detail: "排班 09:00–17:30", value: "09:08", isTime: true, tone: "late",
  });
  assert.deepEqual(card({ event: "clock_out", tone: "neutral", time: "12:40", rosterStart: null, rosterEnd: null }), {
    userGuid: BEN.userGuid, name: "Ben", action: "下班", detail: null, value: "12:40", isTime: true, tone: "neutral",
  });
  assert.deepEqual(card({ event: "not_clocked_in", ...ROSTER }), {
    userGuid: BEN.userGuid, name: "Ben", action: null, detail: "排班 09:00–17:30", value: "未打卡", isTime: false, tone: "missing",
  });
  assert.deepEqual(card({ event: "meal_started", time: "12:31" }), {
    userGuid: BEN.userGuid, name: "Ben", action: null, detail: "12:31 开始", value: "用餐中", isTime: false, tone: "meal",
  });
  assert.deepEqual(card({ event: "meal_ended", time: "12:31", endTime: "13:02" }), {
    userGuid: BEN.userGuid, name: "Ben", action: null, detail: "12:31–13:02", value: "用餐结束", isTime: false, tone: "neutral",
  });
  assert.equal(card({ event: "clock_in", tone: "very_late", time: "09:40", ...ROSTER }, tEn)?.detail, "Roster 09:00–17:30");
  assert.equal(card({ event: "以后新加的", time: "09:00" }), null);
  assert.equal(card({ event: "clock_in", tone: "以后新加的", time: "09:00" }), null);
  assert.equal(card({ event: "clock_in", tone: "late", time: "09:08", person: null })?.name, "已离职员工");
});

test("列表第二行：打卡卡片不写「你」，人人看到一样", () => {
  const line = (payload: Record<string, unknown>, translate = t) =>
    describeLastMessage(translate, punchOf(1, { person: ME, ...payload }), ME.userGuid);
  const out = { event: "clock_out", tone: "on_time", time: "17:52" };
  assert.equal(line(out), "[打卡] Amy 下班 17:52");
  assert.equal(line(out, tEn), "[Punch] Amy clock out 17:52");
  assert.equal(line({ event: "not_clocked_in", ...ROSTER }), "[打卡] Amy 未打卡");
  assert.equal(line({ event: "not_clocked_in", ...ROSTER }, tEn), "[Punch] Amy not clocked in");
  assert.equal(line({ event: "meal_started", time: "12:31" }, tEn), "[Punch] Amy on meal break");
  assert.equal(line({ event: "以后新加的" }), "[打卡]");
});

test("群名：公司公告群跟界面语言走，其余群名原样显示", () => {
  const announcement = conversationOf({ kind: "announcement", name: "公司公告" });
  assert.equal(titleOf(t, announcement), "公司公告");
  assert.equal(titleOf(tEn, announcement), "Company notices");
  assert.equal(titleOf(tEn, conversationOf({ name: "周末排班" })), "周末排班");
  assert.equal(titleOf(tEn, conversationOf({ kind: "store", name: "Kotara 门店群" })), "Kotara 门店群");
  assert.equal(isAnnouncementMatch(tEn, announcement, "NOTICE"), true, "英文界面按英文名也搜得到");
  assert.equal(isAnnouncementMatch(tEn, announcement, "Kotara"), false);
  assert.equal(isAnnouncementMatch(tEn, conversationOf({ name: "Company notices" }), "notice"), false, "其余群只认服务端的搜索结果");
});

test("头像首字", () => {
  assert.equal(initialOf(" amy"), "A");
  assert.equal(initialOf("王店长"), "王");
  assert.equal(initialOf(""), "?");
});

test("行的排列：头像只在每段第一条，已读人数只在自己连续几条的最后一条", () => {
  const rows = buildRoomRows(
    [messageOf(1), messageOf(2), messageOf(3, { sender: ME, readCount: 1 }), messageOf(4, { sender: ME, readCount: 0 })],
    [],
    ME.userGuid,
  );
  assert.deepEqual(rows.map((row) => row.type), ["time", "message", "message", "message", "message"]);
  const messages = rows.flatMap((row) => (row.type === "message" ? [row] : []));
  assert.deepEqual(messages.map((row) => row.showSender), [true, false, true, false]);
  assert.deepEqual(messages.map((row) => row.showReadCount), [false, false, false, true]);
});

test("行的排列：隔 5 分钟插时间；撤回和系统消息居中，后面重新显示头像", () => {
  const later = "2026-12-14T01:10:00Z";
  const rows = buildRoomRows(
    [messageOf(1), messageOf(2, { recalledAt: later }), messageOf(3), messageOf(4, { createdAt: later })],
    [],
    ME.userGuid,
  );
  assert.deepEqual(rows.map((row) => row.type), ["time", "message", "notice", "message", "time", "message"]);
  assert.deepEqual(rows.flatMap((row) => (row.type === "message" ? [row.showSender] : [])), [true, true, true]);
});

test("行的排列：连着的打卡卡片排成一组，中间不插时间，隔天才插；后面的消息重新显示头像", () => {
  const at = (day: number, hour: number, minute: number) => local(2026, 12, day, hour, minute).toISOString();
  const rows = buildRoomRows(
    [
      messageOf(1, { createdAt: at(13, 17, 50) }),
      punchOf(2, {}, at(13, 17, 52)),
      punchOf(3, {}, at(13, 18, 30)),
      punchOf(4, {}, at(14, 8, 55)),
      punchOf(5, {}, at(14, 9, 8)),
      messageOf(6, { createdAt: at(14, 9, 10) }),
      messageOf(7, { createdAt: at(14, 9, 20) }),
    ],
    [],
    ME.userGuid,
  );
  assert.deepEqual(
    rows.map((row) => (row.type === "punch" ? `punch${row.joined ? "+" : ""}` : row.type)),
    ["time", "message", "punch", "punch+", "time", "punch", "punch+", "message", "time", "message"],
  );
  assert.deepEqual(rows.flatMap((row) => (row.type === "message" ? [row.showSender] : [])), [true, true, true]);
});

test("行的排列：发送中的排在最后，变成正式消息后还是同一行", () => {
  const mine = messageOf(2, { sender: ME, clientMessageId: "c1", readCount: 0 });
  const before = buildRoomRows([messageOf(1)], [pendingOf("c1"), pendingOf("c2")], ME.userGuid);
  const after = buildRoomRows([messageOf(1), mine], [pendingOf("c1"), pendingOf("c2")], ME.userGuid);
  assert.deepEqual(before.map((row) => row.key).slice(-2), ["c1", "c2"]);
  assert.deepEqual(after.map((row) => `${row.type}:${row.key}`).slice(-2), ["message:c1", "pending:c2"]);
  assert.equal(new Set(after.map((row) => row.key)).size, after.length, "键不重复");
});

test("@：只有刚打出 @ 才弹选人，打邮箱不弹", () => {
  assert.equal(findMentionTrigger("", "@"), 0);
  assert.equal(findMentionTrigger("你好 ", "你好 @"), 3);
  assert.equal(findMentionTrigger("你好", "你好@"), 2, "中文后面不用空格");
  assert.equal(findMentionTrigger("amy", "amy@"), null);
  assert.equal(findMentionTrigger("ab cd", "ab @cd"), 3, "插在中间");
  assert.equal(findMentionTrigger("", "你好@"), null, "粘贴进来的不弹");
  assert.equal(findMentionTrigger("@", ""), null);
});

test("@：插入名字、发出时只带还留着的人、正文里高亮", () => {
  assert.equal(insertMention("你好@，来一下", 2, BEN), "你好@Ben ，来一下");
  assert.equal(insertMention("你好", null, BEN), "你好 @Ben ");
  assert.equal(insertMention("", null, BEN), "@Ben ");
  assert.deepEqual(activeMentions("@Ben 来一下", [BEN, CARA, BEN]), [BEN]);
  const li = { userGuid: "l1", displayName: "Li (AM)" };
  const liam = { userGuid: "l2", displayName: "Li (AM)am" };
  assert.deepEqual(splitMentions("叫 @Li (AM)am 和 @Li (AM)。", [li, liam]), [
    { text: "叫 ", mention: false },
    { text: "@Li (AM)am", mention: true },
    { text: " 和 ", mention: false },
    { text: "@Li (AM)", mention: true },
    { text: "。", mention: false },
  ]);
  assert.deepEqual(splitMentions("@所有人", []), [{ text: "@所有人", mention: false }]);
});

test("跳到某条消息：找它排在第几行，时间行和发送中的不算", () => {
  const later = "2026-12-14T01:10:00Z";
  const rows = buildRoomRows(
    [messageOf(1), messageOf(2, { recalledAt: later }), messageOf(3, { kind: "system", sender: null }), messageOf(4, { createdAt: later })],
    [pendingOf("p1")],
    ME.userGuid,
  ).reverse();
  // 倒序：第一行在最下面，是发送中的那条。
  assert.deepEqual(rows.map((row) => row.type), ["pending", "message", "time", "notice", "notice", "message", "time"]);
  assert.deepEqual([1, 2, 3, 4].map((seq) => findRowIndex(rows, seq)), [5, 4, 3, 1]);
  assert.equal(findRowIndex(rows, 5), -1, "这一段里没有");
  assert.equal(findRowIndex([], 1), -1);
});

// 界面文字、行的排列、@成员。用真实的语言包，文案键写错会直接露出来。
import assert from "node:assert/strict";
import test from "node:test";
import { createInstance } from "i18next";
import en from "@/locales/en/screens/chat.json";
import zh from "@/locales/zh/screens/chat.json";
import {
  describeLastMessage,
  describeListTime,
  describeRecalled,
  describeReply,
  describeRoomTime,
  describeSystemMessage,
  initialOf,
  isAnnouncementMatch,
  titleOf,
} from "./display";
import { activeMentions, findMentionTrigger, insertMention, splitMentions } from "./mentions";
import { buildRoomRows } from "./room-rows";
import { BEN, conversationOf, ME, messageOf, pendingOf } from "./test-data";

function translateOf(lng: "zh" | "en") {
  const i18n = createInstance();
  void i18n.init({ lng, resources: { zh: { chat: zh }, en: { chat: en } }, ns: ["chat"], defaultNS: "chat", interpolation: { escapeValue: false } });
  return (key: string, options?: Record<string, unknown>) => i18n.t(key, options) as string;
}
const t = translateOf("zh");
const tEn = translateOf("en");
const CARA = { userGuid: "c", displayName: "Cara" };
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
  assert.equal(last({ kind: "unsupported", body: null }), "Ben：[这个版本看不了，请更新 App]");
  assert.equal(last({ body: null, recalledAt: "2026-12-14T01:01:00Z", recalledBy: BEN }), "Ben 撤回了一条消息");
  assert.equal(describeLastMessage(t, null, ME.userGuid), "");
  assert.equal(describeReply(t, { seq: 1, kind: "text", sender: BEN, text: "到货了", recalled: false }, ME.userGuid), "Ben：到货了");
  assert.equal(describeReply(t, { seq: 1, kind: "text", sender: BEN, text: null, recalled: true }, ME.userGuid), "原消息已撤回");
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

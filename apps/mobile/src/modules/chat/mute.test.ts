// 按人禁言：选多久、被禁言的人看到什么、到点什么时候重取、成员页和长按消息各有哪些操作、旧版服务端不带这些字段时怎么办。
import assert from "node:assert/strict";
import test from "node:test";
import { createInstance } from "i18next";
import en from "@/locales/en/screens/chat.json";
import zh from "@/locales/zh/screens/chat.json";
import { talkRejectKey } from "./intercom";
import {
  DEFAULT_MUTE_DURATION,
  describeMuteConfirm,
  describeMuteStatus,
  describeMuteUntil,
  describeMyMute,
  isMuteActive,
  listMemberActions,
  listMessageActions,
  MUTE_DURATIONS,
  muteRefreshDelay,
} from "./mute";
import { normalizeConversationDetail } from "./normalize";
import { BEN, conversationOf, detailOf, ME, memberOf, messageOf, pinOf } from "./test-data";
import type { MemberMute } from "./types";

function translateOf(lng: "zh" | "en") {
  const i18n = createInstance();
  void i18n.init({ lng, resources: { zh: { chat: zh }, en: { chat: en } }, ns: ["chat"], defaultNS: "chat", interpolation: { escapeValue: false } });
  return (key: string, options?: Record<string, unknown>) => i18n.t(key, options) as string;
}
const t = translateOf("zh");
const tEn = translateOf("en");
const local = (year: number, month: number, day: number, hour = 9, minute = 5) => new Date(year, month - 1, day, hour, minute);
const NOW = local(2026, 12, 15, 9, 45);
const at = (day: number, hour: number, minute: number) => local(2026, 12, day, hour, minute).toISOString();
const GRACE = { userGuid: "gggg-7", displayName: "Grace" };
const muteOf = (change: Partial<MemberMute> = {}): MemberMute => ({
  until: at(15, 10, 45),
  intercom: false,
  by: GRACE,
  at: at(15, 9, 45),
  canLift: true,
  ...change,
});

test("选时长：四档、默认 1 小时，主按钮跟着选的变", () => {
  assert.deepEqual(MUTE_DURATIONS.map((item) => item.value), ["10m", "1h", "24h", "forever"]);
  assert.deepEqual(MUTE_DURATIONS.map((item) => t(item.labelKey)), ["10 分钟", "1 小时", "24 小时", "直到我解除"]);
  assert.equal(DEFAULT_MUTE_DURATION, "1h");
  assert.equal(describeMuteConfirm(t, "1h"), "禁言 1 小时");
  assert.equal(describeMuteConfirm(t, "forever"), "禁言，直到我解除");
  assert.equal(describeMuteConfirm(tEn, "10m"), "Mute for 10 minutes");
  assert.equal(describeMuteConfirm(tEn, "forever"), "Mute until I unmute");
});

test("被禁言的人看到的那行字：当天只写几点，跨天带日期，没有期限不写时间", () => {
  const mine = (until: string | null, translate = t) => describeMyMute(translate, { until, intercom: false }, NOW, "composer");
  assert.equal(mine(at(15, 10, 45)), "你已被禁言，10:45 解除");
  assert.equal(mine(at(16, 9, 45)), "你已被禁言，明天 09:45 解除");
  assert.equal(mine(at(18, 9, 45)), "你已被禁言，12-18 09:45 解除");
  assert.equal(mine(local(2027, 1, 2, 9, 45).toISOString()), "你已被禁言，2027-01-02 09:45 解除");
  assert.equal(mine(null), "你已被禁言");
  assert.equal(mine(at(15, 10, 45), tEn), "You're muted until 10:45");
  assert.equal(mine(at(16, 9, 45), tEn), "You're muted until tomorrow 09:45");
  // 手机的钟比服务端快，过了点还没解除：带上哪天，不把昨天的点数当成今天的。
  assert.equal(mine(at(14, 23, 30)), "你已被禁言，昨天 23:30 解除");
});

test("对讲面板上那行字：对讲也禁了要写明白，没禁对讲只说禁言", () => {
  const until = at(15, 10, 45);
  assert.equal(describeMyMute(t, { until, intercom: true }, NOW, "intercom"), "你已被禁言，对讲也不能说 · 10:45 解除");
  assert.equal(describeMyMute(t, { until: null, intercom: true }, NOW, "intercom"), "你已被禁言，对讲也不能说");
  assert.equal(describeMyMute(t, { until, intercom: false }, NOW, "intercom"), "你已被禁言，10:45 解除");
  assert.equal(describeMyMute(t, { until, intercom: true }, NOW, "composer"), "你已被禁言，10:45 解除", "输入栏上只说禁言");
  assert.equal(describeMyMute(tEn, { until, intercom: true }, NOW, "intercom"), "Muted, intercom too · until 10:45");
  assert.equal(t("mute.canListen"), "别人说的照样听得到");
  // 锁屏、通知栏上按了说话被服务端拒绝（原生层原样交过来的错误码）。
  assert.equal(talkRejectKey("CHAT_INTERCOM_MUTED"), "mute.mineIntercom");
});

test("到点自己恢复：到点晚 1 秒重取；过了点还是禁言中就隔一会儿再取；没有期限不定时", () => {
  const now = Date.parse("2026-12-15T00:00:00Z");
  assert.equal(muteRefreshDelay("2026-12-15T00:10:00Z", now), 601_000);
  assert.equal(muteRefreshDelay("2026-12-15T00:00:00Z", now), 1_000);
  assert.equal(muteRefreshDelay("2026-12-14T23:59:59Z", now), 15_000, "刚好该取的那一刻不能返回 0，否则取回来还是禁言中会连着取");
  assert.equal(muteRefreshDelay("2026-12-14T20:00:00Z", now), 15_000);
  assert.equal(muteRefreshDelay("2026-12-20T00:00:00Z", now), 6 * 3_600_000, "太久的分几次等");
  for (const until of [null, undefined, "", "乱写的"]) assert.equal(muteRefreshDelay(until, now), null, String(until));
});

test("成员行：禁言中写到几点；过了点的不再算禁言中", () => {
  assert.equal(describeMuteUntil(t, muteOf(), NOW), "到 10:45");
  assert.equal(describeMuteUntil(t, muteOf({ until: null }), NOW), "直到解除");
  assert.equal(describeMuteUntil(tEn, muteOf({ until: at(16, 9, 45) }), NOW), "until tomorrow 09:45");
  assert.equal(describeMuteStatus(t, muteOf(), NOW), "禁言中 · 10:45 解除 · Grace 今天 09:45 设置");
  assert.equal(describeMuteStatus(t, muteOf({ until: null, by: null, at: at(14, 18, 0) }), NOW), "禁言中 · 直到解除 · 已离职员工 昨天 18:00 设置");
  assert.equal(describeMuteStatus(t, muteOf({ at: null }), NOW), "禁言中 · 10:45 解除", "没给是什么时候禁的就不写谁设置");
  assert.equal(describeMuteStatus(tEn, muteOf(), NOW), "Muted · until 10:45 · set by Grace · Today 09:45");

  assert.equal(isMuteActive(muteOf(), NOW), true);
  assert.equal(isMuteActive(muteOf({ until: null }), NOW), true);
  assert.equal(isMuteActive(muteOf({ until: at(15, 9, 45) }), NOW), false, "正好到点");
  assert.equal(isMuteActive(muteOf({ until: at(15, 9, 0) }), NOW), false);
  assert.equal(isMuteActive(muteOf({ until: "乱写的" }), NOW), true, "看不懂的时间：服务端说在禁言就当在禁言");
  assert.equal(isMuteActive(null, NOW), false);
});

test("成员页点「⋯」：没禁言给禁言、移出；已禁言给解除、改时长、移出；解除不了的只剩移出", () => {
  const actions = (change: Parameters<typeof memberOf>[1]) => listMemberActions(memberOf(BEN, change), NOW);
  assert.deepEqual(actions({}), [], "什么都做不了的人不显示「⋯」");
  assert.deepEqual(actions({ canRemove: true }), ["remove"]);
  assert.deepEqual(actions({ canMute: true }), ["mute"]);
  assert.deepEqual(actions({ canMute: true, canRemove: true }), ["mute", "remove"]);
  assert.deepEqual(actions({ canMute: true, canRemove: true, mute: muteOf() }), ["unmute", "changeMute", "remove"]);
  // 总部禁的人，店长解除不了。
  assert.deepEqual(actions({ canMute: false, canRemove: true, mute: muteOf({ canLift: false }) }), ["remove"]);
  assert.deepEqual(actions({ canMute: false, mute: muteOf({ canLift: false }) }), []);
  // 禁言已经过了点、群信息还没重取：按没禁言算，可以再禁。
  assert.deepEqual(actions({ canMute: true, canRemove: true, mute: muteOf({ until: at(15, 9, 0) }) }), ["mute", "remove"]);
});

test("长按消息：能置顶的多一项置顶，已置顶的是取消置顶；能禁言的人多一项禁言", () => {
  const recent = (seq: number, change = {}) => messageOf(seq, { createdAt: new Date(NOW.getTime() - 60_000).toISOString(), ...change });
  const old = (seq: number, change = {}) => messageOf(seq, { createdAt: at(15, 9, 0), ...change });
  const actions = (message: ReturnType<typeof messageOf>, detail: ReturnType<typeof detailOf> | undefined) =>
    listMessageActions(message, detail, ME.userGuid, NOW);

  // 普通成员：和以前一样。
  const member = detailOf();
  assert.deepEqual(actions(old(1), member), ["reply", "mention", "copy"]);
  assert.deepEqual(actions(recent(2, { sender: ME }), member), ["reply", "copy", "recall"]);
  // 自己的消息 30 分钟内能撤回，到点就没有了。
  const sentAgo = (ms: number) => old(2, { sender: ME, createdAt: new Date(NOW.getTime() - ms).toISOString() });
  assert.deepEqual(actions(sentAgo(30 * 60_000 - 1), member), ["reply", "copy", "recall"], "差一点到 30 分钟");
  assert.deepEqual(actions(sentAgo(30 * 60_000), member), ["reply", "copy"], "到了 30 分钟");
  assert.deepEqual(actions(old(3, { kind: "image", body: null }), member), ["reply", "mention"]);
  assert.deepEqual(actions(old(1), undefined), ["copy"], "群信息还没取回来");

  // 店长：能置顶、能禁言店员。
  const manager = detailOf({
    permissions: { ...member.permissions, canManage: true, canPin: true },
    members: [memberOf(ME, { isManager: true }), memberOf(BEN, { canMute: true, canRemove: true })],
    pins: [pinOf(4)],
  });
  assert.deepEqual(actions(old(1), manager), ["reply", "mention", "copy", "pin", "mute", "recall"]);
  assert.deepEqual(actions(old(4), manager), ["reply", "mention", "copy", "unpin", "mute", "recall"]);
  assert.deepEqual(actions(old(5, { kind: "voice", body: null }), manager), ["reply", "mention", "mute", "recall"], "语音不能置顶");
  assert.deepEqual(actions(old(6, { sender: ME }), manager), ["reply", "copy", "pin", "recall"], "不能禁言自己");

  // 已经在禁言中的不再给「禁言」，要改去成员页；过了点的可以再禁。
  const muted = (until: string | null) => ({ ...manager, members: [memberOf(BEN, { canMute: true, mute: muteOf({ until }) })] });
  assert.deepEqual(actions(old(1), muted(at(15, 10, 45))), ["reply", "mention", "copy", "pin", "recall"]);
  assert.deepEqual(actions(old(1), muted(at(15, 9, 0))), ["reply", "mention", "copy", "pin", "mute", "recall"]);
  // 发消息的人已经不在群里、或者服务端说不能禁（同级、总部）。
  assert.deepEqual(actions(old(1), { ...manager, members: [memberOf(ME)] }), ["reply", "mention", "copy", "pin", "recall"]);
  assert.deepEqual(actions(old(1), { ...manager, members: [memberOf(BEN)] }), ["reply", "mention", "copy", "pin", "recall"]);

  // 自己被禁言：不能发言、不能置顶（服务端给的权限就是这样），菜单里只剩复制。
  const mutedMe = detailOf({ permissions: { ...member.permissions, canSend: false }, myMute: { until: null, intercom: false } });
  assert.deepEqual(actions(old(1), mutedMe), ["copy"]);
});

test("解析：成员的禁言、我自己的禁言", () => {
  const detail = normalizeConversationDetail({
    conversation: conversationOf(),
    members: [
      { ...BEN, canMute: true, mute: { until: "2026-12-15T00:45:00Z", intercom: true, by: GRACE, at: "2026-12-14T23:45:00Z", canLift: true } },
      { ...ME, mute: { until: null } },
      { ...GRACE, canMute: "yes", mute: "乱写的" },
    ],
    myMute: { until: "2026-12-15T00:45:00Z", intercom: true },
  });
  assert.deepEqual(detail.members[0].mute, {
    until: "2026-12-15T00:45:00Z",
    intercom: true,
    by: GRACE,
    at: "2026-12-14T23:45:00Z",
    canLift: true,
  });
  assert.equal(detail.members[0].canMute, true);
  // 没给的一律按「不行」算：没说能解除就不给解除。
  assert.deepEqual(detail.members[1].mute, { until: null, intercom: false, by: null, at: null, canLift: false });
  assert.deepEqual([detail.members[2].canMute, detail.members[2].mute], [false, null]);
  assert.deepEqual(detail.myMute, { until: "2026-12-15T00:45:00Z", intercom: true });
});

test("旧版服务端不带禁言：当作没有这个功能，不报错", () => {
  const detail = normalizeConversationDetail({
    conversation: conversationOf(),
    notice: null,
    members: [{ ...BEN, isManager: false, notInStore: false, canRemove: true }, { ...ME }],
    permissions: { canSend: true, canManage: true },
  });
  assert.equal(detail.myMute, null);
  assert.deepEqual(detail.members.map((member) => [member.canMute, member.mute]), [[false, null], [false, null]]);
  // 成员页：能移出的人「⋯」里只有移出；长按消息没有禁言、置顶。
  assert.deepEqual(listMemberActions(detail.members[0], NOW), ["remove"]);
  assert.deepEqual(listMessageActions(messageOf(1, { createdAt: at(15, 9, 0) }), detail, ME.userGuid, NOW), ["reply", "mention", "copy", "recall"]);
});

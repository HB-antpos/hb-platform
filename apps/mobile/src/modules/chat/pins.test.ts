// 置顶消息：哪些能置顶、聊天页顶上那一条显示什么、一共几条、列表里怎么写、旧版服务端不带这些字段时怎么办。
import assert from "node:assert/strict";
import test from "node:test";
import { createInstance } from "i18next";
import en from "@/locales/en/screens/chat.json";
import zh from "@/locales/zh/screens/chat.json";
import { ChatError, isPinLimit } from "./errors";
import { normalizeConversationDetail } from "./normalize";
import { canPinMessage, describePinBar, describePinnedBy, describePinSummary, isPinFull, isPinned, removePin } from "./pins";
import { BEN, conversationOf, detailOf, ME, messageOf, pinOf } from "./test-data";

function translateOf(lng: "zh" | "en") {
  const i18n = createInstance();
  void i18n.init({ lng, resources: { zh: { chat: zh }, en: { chat: en } }, ns: ["chat"], defaultNS: "chat", interpolation: { escapeValue: false } });
  return (key: string, options?: Record<string, unknown>) => i18n.t(key, options) as string;
}
const t = translateOf("zh");
const tEn = translateOf("en");
const local = (year: number, month: number, day: number, hour = 9, minute = 5) => new Date(year, month - 1, day, hour, minute);

test("哪些消息能置顶：文字、图片、商品、订货单；语音、群提示、打卡卡片、撤回了的不行", () => {
  for (const kind of ["text", "image", "file", "product", "order"] as const) assert.equal(canPinMessage(messageOf(1, { kind })), true, kind);
  for (const kind of ["voice", "system", "punch", "unsupported"] as const) assert.equal(canPinMessage(messageOf(1, { kind })), false, kind);
  assert.equal(canPinMessage(messageOf(1, { recalledAt: "2026-12-14T01:01:00Z" })), false);
});

test("顶上那一条：有置顶显示最新置顶的，没有才显示群公告；群公告也算一条", () => {
  assert.equal(describePinBar(t, undefined, ME.userGuid), null, "群信息还没取回来");
  assert.equal(describePinBar(t, detailOf(), ME.userGuid), null, "都没有就不显示");
  assert.deepEqual(describePinBar(t, detailOf({ notice: "周五 18:00\n全店盘点" }), ME.userGuid), {
    kind: "notice",
    text: "群公告：周五 18:00 全店盘点",
    total: 1,
  });

  // 服务端给的顺序：新置顶的在前。
  const pins = [pinOf(7, { body: "交接本放左边抽屉" }), pinOf(3, { kind: "image", body: null, sender: ME })];
  assert.deepEqual(describePinBar(t, detailOf({ pins }), ME.userGuid), { kind: "pin", text: "Ben：交接本放左边抽屉", seq: 7, total: 2 });
  assert.deepEqual(describePinBar(t, detailOf({ pins, notice: "周五盘点" }), ME.userGuid), {
    kind: "pin",
    text: "Ben：交接本放左边抽屉",
    seq: 7,
    total: 3,
  });
  assert.equal(describePinBar(t, detailOf({ pins: [pins[1]] }), ME.userGuid)?.text, "你：[图片]");
  assert.equal(describePinBar(tEn, detailOf({ pins: [pins[1]] }), ME.userGuid)?.text, "You: [Photo]");
  assert.equal(describePinBar(tEn, detailOf({ notice: "Stocktake Friday" }), ME.userGuid)?.text, "Notice: Stocktake Friday");
});

test("列表：一共几条、谁什么时候置顶的", () => {
  const pins = [pinOf(7), pinOf(3)];
  assert.equal(describePinSummary(t, detailOf({ pins })), "置顶消息 2 条（最多 5 条）");
  assert.equal(describePinSummary(t, detailOf({ pins, notice: "周五盘点" })), "群公告 1 条，置顶消息 2 条（最多 5 条）");
  assert.equal(describePinSummary(tEn, detailOf({ pins, pinLimit: 3 })), "Pinned messages: 2 (up to 3)");
  assert.equal(t("pins.count", { count: 3 }), "共 3 条");
  assert.equal(t("pins.title", { count: 3 }), "置顶 · 3 条");

  const now = local(2026, 12, 15, 12, 0);
  const pin = { ...pinOf(7), pinnedBy: BEN, pinnedAt: local(2026, 12, 15, 9, 20).toISOString() };
  assert.equal(describePinnedBy(t, pin, now), "Ben 置顶 · 今天 09:20");
  assert.equal(describePinnedBy(tEn, { ...pin, pinnedAt: local(2026, 12, 14, 9, 20).toISOString() }, now), "Pinned by Ben · Yesterday 09:20");
  assert.equal(describePinnedBy(t, { ...pin, pinnedBy: null, pinnedAt: "" }, now), "已离职员工", "没给时间就只写人");
});

test("满没满：本机先看一眼；服务端说满了认得出来", () => {
  const pins = [pinOf(5), pinOf(4), pinOf(3), pinOf(2), pinOf(1)];
  assert.equal(isPinFull(detailOf({ pins })), true);
  assert.equal(isPinFull(detailOf({ pins: pins.slice(1) })), false);
  assert.equal(isPinFull(detailOf({ pins: pins.slice(0, 3), pinLimit: 3 })), true);
  assert.equal(t("pins.limit", { limit: 5 }), "最多置顶 5 条，先取消一条");
  assert.equal(tEn("pins.limit", { limit: 5 }), "Up to 5 pins. Unpin one first.");
  assert.equal(isPinLimit(new ChatError("CHAT_PIN_LIMIT", 409)), true);
  assert.equal(isPinLimit(new ChatError("CHAT_FORBIDDEN", 403)), false);
  assert.equal(isPinLimit(new Error("CHAT_PIN_LIMIT")), false);
});

test("置顶的消息被撤回：从置顶里去掉；本来就不在的不动", () => {
  const detail = detailOf({ pins: [pinOf(7), pinOf(3)] });
  assert.equal(isPinned(detail.pins, 3), true);
  assert.deepEqual(removePin(detail, 3).pins.map((pin) => pin.message.seq), [7]);
  assert.equal(removePin(detail, 4), detail, "不在置顶里：原样返回，界面不用重画");
});

test("解析：置顶新的在前，撤回了的、看不懂的不要；能不能置顶、最多几条", () => {
  const detail = normalizeConversationDetail({
    conversation: conversationOf(),
    notice: null,
    members: [],
    permissions: { canSend: true, canPin: true },
    pinLimit: 3,
    pins: [
      { message: messageOf(7), pinnedBy: ME, pinnedAt: "2026-12-14T01:05:00Z" },
      { message: messageOf(5, { recalledAt: "2026-12-14T01:06:00Z" }), pinnedBy: ME, pinnedAt: "2026-12-14T01:04:00Z" },
      { message: null, pinnedBy: ME, pinnedAt: "2026-12-14T01:03:00Z" },
      { message: messageOf(3), pinnedAt: "2026-12-14T01:02:00Z" },
      "乱写的",
    ],
  });
  assert.equal(detail.permissions.canPin, true);
  assert.equal(detail.pinLimit, 3);
  assert.deepEqual(detail.pins.map((pin) => [pin.message.seq, pin.pinnedBy?.displayName ?? null]), [[7, "Amy"], [3, null]]);
});

test("旧版服务端不带置顶：当作没有这个功能，不报错", () => {
  const detail = normalizeConversationDetail({
    conversation: conversationOf(),
    notice: "周五盘点",
    members: [{ ...BEN }],
    permissions: { canSend: true, canManage: true },
  });
  assert.deepEqual(detail.pins, []);
  assert.equal(detail.permissions.canPin, false, "能管群也不给置顶入口：服务端还没有这个接口");
  assert.equal(detail.pinLimit, 5);
  for (const pinLimit of [0, -1, "5", null]) {
    assert.equal(normalizeConversationDetail({ conversation: conversationOf(), pins: {}, pinLimit }).pinLimit, 5, String(pinLimit));
  }
  // 群公告照常显示在顶上。
  assert.deepEqual(describePinBar(t, detail, ME.userGuid), { kind: "notice", text: "群公告：周五盘点", total: 1 });
});

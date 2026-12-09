import assert from "node:assert/strict";
import {
  buildPosMessageDetailChips,
  buildPosMessageFormFromMessage,
  buildPosMessageListTags,
  buildPosMessageSendRequest,
  getPosMessageSendSignature,
  describePosMessageClock,
  describePosMessageDeviceRow,
  describePosMessageDuration,
  describePosMessageMoment,
  describePosMessageReceipt,
  describePosMessageSubtitle,
  describePosMessageSystem,
  describePosMessageTarget,
  EMPTY_POS_MESSAGE_FORM,
  findPosMessagePeerAckTime,
  formatPosMessageBodyCount,
  getPosMessageAge,
  getPosMessageDeviceIcon,
  getPosMessageReceiptSummaryTag,
  getPosMessageSendLabel,
  inferPosMessageExpiry,
  isPosMessageActive,
  isPosMessageFormDirty,
  POS_MESSAGE_BODY_MAX,
  POS_MESSAGE_MAX_DEVICES,
  renderPosMessageText,
  resolvePosMessageDefaultStore,
  resolvePosMessageTargets,
  sortPosMessageDevices,
  togglePosMessageDevice,
  validatePosMessageForm,
  type PosMessageForm,
  type PosMessageText,
} from "./logic";
import type { PosMessageDevice, PosMessageReceipt, PosMessageSummary } from "./types";

// 时间都用「本地时间」构造再转 ISO：断言里的「今天 / 昨天 / HH:mm」不依赖跑测试的机器在哪个时区。
const local = (y: number, m: number, d: number, hh = 0, mm = 0) => new Date(y, m - 1, d, hh, mm).toISOString();
const NOW = new Date(2026, 11, 9, 14, 17);

/** 假翻译：把键和参数原样拼出来，断言时能同时看到用了哪个键、带了什么参数。 */
const t = (key: string, options?: Record<string, unknown>) =>
  options && Object.keys(options).length > 0
    ? `${key}(${Object.entries(options).map(([name, value]) => `${name}=${String(value)}`).join(",")})`
    : key;
const render = (text: PosMessageText) => renderPosMessageText(t, text);

const message = (patch: Partial<PosMessageSummary> = {}): PosMessageSummary => ({
  id: "0f8fad5b-d9cb-469f-a165-70867728950e",
  storeCode: "1013",
  storeName: "Kotara",
  targetAllDevices: true,
  deviceCodes: [],
  body: "下午 2 点 Toll 送货 3 板",
  isUrgent: false,
  ackMode: "any",
  senderName: "Sean",
  createdAtUtc: local(2026, 12, 9, 14, 5),
  expiresAtUtc: local(2026, 12, 9, 23, 59),
  revokedAtUtc: null,
  status: "active",
  images: [],
  counts: { total: 3, acked: 0, showing: 0, undelivered: 0 },
  ...patch,
});

const device = (patch: Partial<PosMessageDevice> = {}): PosMessageDevice => ({
  deviceCode: "POS_1013_0256",
  deviceSystem: "AndroidTablet",
  isOnline: true,
  lastHeartbeatAt: local(2026, 12, 9, 14, 16),
  currentCashierName: "Amy",
  appVersion: "1.0.14",
  supported: true,
  ...patch,
});

const receipt = (patch: Partial<PosMessageReceipt> = {}): PosMessageReceipt => ({
  deviceCode: "POS_1013_0256",
  deviceSystem: "AndroidTablet",
  state: "showing",
  deliveredAtUtc: local(2026, 12, 9, 14, 5),
  ackedAtUtc: null,
  ackedByCashierName: null,
  minimizeCount: 0,
  isOnline: true,
  lastHeartbeatAt: local(2026, 12, 9, 14, 16),
  supported: true,
  ...patch,
});

// ───────── 翻译：嵌套参数先翻译 ─────────
assert.equal(render({ key: "a" }), "a");
assert.equal(render({ key: "a", params: { n: 2, s: "x" } }), "a(n=2,s=x)");
assert.equal(
  render({ key: "tags.expires", params: { when: { key: "time.today", params: { time: "21:00" } } } }),
  "tags.expires(when=time.today(time=21:00))",
);

// ───────── 时间：今天 / 昨天 / 明天 / 日期（跨年带年份）；无效返回 null ─────────
assert.deepEqual(describePosMessageMoment(local(2026, 12, 9, 14, 5), NOW), { key: "time.today", params: { time: "14:05" } });
assert.deepEqual(describePosMessageMoment(local(2026, 12, 8, 9, 3), NOW), { key: "time.yesterday", params: { time: "09:03" } });
assert.deepEqual(describePosMessageMoment(local(2026, 12, 10, 0, 0), NOW), { key: "time.tomorrow", params: { time: "00:00" } });
assert.deepEqual(describePosMessageMoment(local(2026, 12, 1, 11, 32), NOW), { key: "time.date", params: { date: "12-01", time: "11:32" } });
assert.deepEqual(describePosMessageMoment(local(2025, 12, 31, 23, 59), NOW), { key: "time.date", params: { date: "2025-12-31", time: "23:59" } });
for (const bad of [null, undefined, "", "not-a-date"]) assert.equal(describePosMessageMoment(bad, NOW), null);

// 回执行里的时间：当天只写 HH:mm
assert.equal(describePosMessageClock(local(2026, 12, 9, 12, 3), NOW), "12:03");
assert.deepEqual(describePosMessageClock(local(2026, 12, 8, 12, 3), NOW), { key: "time.date", params: { date: "12-08", time: "12:03" } });
assert.equal(describePosMessageClock(null, NOW), null);

// ───────── 多久之前 ─────────
assert.deepEqual(getPosMessageAge(local(2026, 12, 9, 14, 17), NOW), { unit: "justNow" });
assert.deepEqual(getPosMessageAge(local(2026, 12, 9, 14, 5), NOW), { unit: "minutes", count: 12 });
assert.deepEqual(getPosMessageAge(local(2026, 12, 9, 12, 3), NOW), { unit: "hours", count: 2 });
assert.deepEqual(getPosMessageAge(local(2026, 12, 6, 14, 17), NOW), { unit: "days", count: 3 });
assert.equal(getPosMessageAge(local(2026, 12, 9, 14, 30), NOW), null, "未来的时间（时钟不准）不显示");
assert.equal(getPosMessageAge(null, NOW), null);
assert.deepEqual(describePosMessageDuration({ unit: "hours", count: 2 }), { key: "age.hours", params: { count: 2 } });
assert.equal(describePosMessageDuration({ unit: "justNow" }), null);
assert.equal(describePosMessageDuration(null), null);

// ───────── 「显示到」按时长反推 ─────────
assert.equal(inferPosMessageExpiry("2026-12-09T04:05:00Z", "2026-12-09T12:59:59Z"), "today");
assert.equal(inferPosMessageExpiry("2026-12-09T04:05:00Z", "2026-12-10T04:05:00Z"), "24h");
assert.equal(inferPosMessageExpiry("2026-12-09T04:05:00Z", "2026-12-10T04:07:30Z"), "24h", "容忍几分钟的服务端时钟差");
assert.equal(inferPosMessageExpiry("2026-12-09T04:05:00Z", "2026-12-16T04:05:00Z"), "untilRevoked");
assert.equal(inferPosMessageExpiry("", "2026-12-16T04:05:00Z"), "today", "时间缺失按默认项");

// ───────── 发给谁 ─────────
assert.deepEqual(describePosMessageTarget(message()), { key: "target.all" });
assert.equal(describePosMessageTarget(message({ targetAllDevices: false, deviceCodes: ["POS_1009_0609"] })), "POS_1009_0609");
assert.deepEqual(
  describePosMessageTarget(message({ targetAllDevices: false, deviceCodes: ["A", "B"] })),
  { key: "target.devices", params: { count: 2 } },
);

// ───────── 列表卡片的标签 ─────────
{
  // 设计图第一张卡片：紧急 · 已确认 1 / 3 · 显示中 1 · 未送达 1（再加何时到期）
  const tags = buildPosMessageListTags(message({ isUrgent: true, counts: { total: 3, acked: 1, showing: 1, undelivered: 1 } }), NOW);
  assert.deepEqual(tags.map((tag) => [tag.id, tag.tone, render(tag.text)]), [
    ["urgent", "danger", "tags.urgent"],
    ["acked", "ok", "tags.acked(acked=1,total=3)"],
    ["showing", "warn", "tags.showing(count=1)"],
    ["undelivered", "muted", "tags.undelivered(count=1)"],
    ["expires", "muted", "tags.expires(when=time.today(time=23:59))"],
  ]);
  assert.equal(tags[0].icon, "bell-ring-outline");
  assert.equal(tags[1].icon, "check");
  assert.equal(new Set(tags.map((tag) => tag.id)).size, tags.length, "标签 id 不重复（用作列表 key）");
}
// 数字为 0 的不出现
assert.deepEqual(
  buildPosMessageListTags(message({ counts: { total: 1, acked: 0, showing: 1, undelivered: 0 } }), NOW).map((tag) => tag.id),
  ["showing", "expires"],
);
// 已结束：不再写显示中 / 未送达 / 何时到期
assert.deepEqual(
  buildPosMessageListTags(message({ status: "acked", counts: { total: 3, acked: 1, showing: 0, undelivered: 1 } }), NOW).map((tag) => render(tag.text)),
  ["tags.acked(acked=1,total=3)"],
);
assert.deepEqual(
  buildPosMessageListTags(message({ status: "revoked", isUrgent: true, counts: { total: 3, acked: 0, showing: 2, undelivered: 1 } }), NOW).map((tag) => render(tag.text)),
  ["tags.urgent", "tags.revoked"],
);
assert.deepEqual(
  buildPosMessageListTags(message({ status: "expired", counts: { total: 2, acked: 1, showing: 1, undelivered: 0 } }), NOW).map((tag) => render(tag.text)),
  ["tags.expired", "tags.acked(acked=1,total=2)"],
);

// ───────── 详情：标签、总结、是否还在显示 ─────────
assert.deepEqual(
  buildPosMessageDetailChips(message({ isUrgent: true }), NOW).map((chip) => render(chip.text)),
  ["tags.urgent", "chips.expiry.today", "ackMode.any"],
);
assert.deepEqual(
  buildPosMessageDetailChips(message({ createdAtUtc: local(2026, 12, 8, 10, 0), expiresAtUtc: local(2026, 12, 8, 23, 59), ackMode: "each" }), NOW).map((chip) => render(chip.text)),
  ["chips.expiry.thatDay", "ackMode.each"],
  "不是今天发的写「当天闭店」",
);
assert.deepEqual(
  buildPosMessageDetailChips(message({ createdAtUtc: "2026-12-09T04:05:00Z", expiresAtUtc: "2026-12-10T04:05:00Z" }), NOW).map((chip) => render(chip.text)),
  ["chips.expiry.24h", "ackMode.any"],
);
assert.deepEqual(
  buildPosMessageDetailChips(message({ createdAtUtc: "2026-12-09T04:05:00Z", expiresAtUtc: "2026-12-16T04:05:00Z" }), NOW).map((chip) => render(chip.text)),
  ["chips.expiry.untilRevoked", "ackMode.any"],
);

const summaryOf = (patch: Partial<PosMessageSummary>) => {
  const tag = getPosMessageReceiptSummaryTag(message(patch));
  return [tag.tone, render(tag.text)];
};
assert.deepEqual(summaryOf({ status: "acked", ackMode: "any" }), ["ok", "summary.someoneAcked"]);
assert.deepEqual(summaryOf({ status: "acked", ackMode: "each" }), ["ok", "summary.allAcked"]);
assert.deepEqual(summaryOf({ status: "active" }), ["warn", "summary.noneAcked"]);
assert.deepEqual(
  summaryOf({ status: "active", ackMode: "each", counts: { total: 3, acked: 1, showing: 2, undelivered: 0 } }),
  ["warn", "tags.acked(acked=1,total=3)"],
);
assert.deepEqual(summaryOf({ status: "expired" }), ["muted", "tags.expired"]);
assert.deepEqual(summaryOf({ status: "revoked" }), ["muted", "tags.revoked"]);

assert.equal(isPosMessageActive(message()), true);
for (const status of ["acked", "expired", "revoked"] as const) assert.equal(isPosMessageActive(message({ status })), false);
assert.equal(isPosMessageActive(null), false);
assert.equal(isPosMessageActive(undefined), false);

assert.deepEqual(describePosMessageSubtitle(message(), NOW), { key: "detail.subtitle", params: { store: "Kotara", time: { key: "time.today", params: { time: "14:05" } } } });
assert.equal(describePosMessageSubtitle(message({ createdAtUtc: "" }), NOW), "Kotara");

// ───────── 设备系统 ─────────
assert.deepEqual(describePosMessageSystem("AndroidTablet"), { key: "systems.androidTablet" });
assert.equal(describePosMessageSystem("iPadOS"), "iPad");
assert.equal(describePosMessageSystem("Windows"), "Windows");
assert.equal(describePosMessageSystem("  "), null);
assert.equal(describePosMessageSystem(null), null);
assert.equal(getPosMessageDeviceIcon("Windows"), "microsoft-windows");
assert.equal(getPosMessageDeviceIcon("AndroidTablet"), "tablet");
assert.equal(getPosMessageDeviceIcon("iPadOS"), "tablet");
assert.equal(getPosMessageDeviceIcon(null), "tablet");

// ───────── 回执行文案 ─────────
const view = (item: PosMessageReceipt, status: PosMessageSummary["status"] = "acked", peerAckedAtUtc: string | null = local(2026, 12, 9, 14, 12)) => {
  const result = describePosMessageReceipt(item, { status, peerAckedAtUtc }, NOW);
  return { tone: result.tone, icon: result.icon, headlineTone: result.headlineTone, headline: render(result.headline), details: result.details.map(render) };
};
// 设计图第 1 行：已确认 · Amy · 14:12 / 14:05 送达，中途收起过 1 次
assert.deepEqual(
  view(receipt({ state: "acked", ackedAtUtc: local(2026, 12, 9, 14, 12), ackedByCashierName: "Amy", minimizeCount: 1 })),
  {
    tone: "ok",
    icon: "check-bold",
    headlineTone: "ok",
    headline: "receipt.acked.byAt(name=Amy,time=14:12)",
    details: ["receipt.parts.delivered(time=14:05)", "receipt.parts.minimized(count=1)"],
  },
);
// 没人登录时确认：不写确认人；没收起过：不写次数
assert.deepEqual(
  view(receipt({ state: "acked", ackedAtUtc: local(2026, 12, 9, 14, 12) })),
  { tone: "ok", icon: "check-bold", headlineTone: "ok", headline: "receipt.acked.at(time=14:12)", details: ["receipt.parts.delivered(time=14:05)"] },
);
assert.equal(view(receipt({ state: "acked", ackedByCashierName: "Amy" })).headline, "receipt.acked.by(name=Amy)");
assert.equal(view(receipt({ state: "acked" })).headline, "receipt.acked.plain");
// 设计图第 2 行：已随同店确认收起 · 14:12 / 14:05 送达，这台没人按确认
assert.deepEqual(
  view(receipt({ state: "dismissedByPeer", deviceCode: "POS_1013_0931" })),
  {
    tone: "ok",
    icon: "check",
    headlineTone: "muted",
    headline: "receipt.dismissed.at(time=14:12)",
    details: ["receipt.parts.delivered(time=14:05)", "receipt.parts.noAck"],
  },
);
assert.deepEqual(
  view(receipt({ state: "dismissedByPeer", deliveredAtUtc: null }), "acked", null),
  { tone: "ok", icon: "check", headlineTone: "muted", headline: "receipt.dismissed.plain", details: ["receipt.parts.noAckOnly"] },
);
// 还在屏幕上：写已显示多久和收起次数
assert.deepEqual(
  view(receipt({ state: "showing", minimizeCount: 2 }), "active", null),
  {
    tone: "warn",
    icon: "monitor-eye",
    headlineTone: "warn",
    headline: "receipt.showing.active",
    details: ["receipt.parts.delivered(time=14:05)", "receipt.parts.shownFor(age=age.minutes(count=12))", "receipt.parts.minimized(count=2)"],
  },
);
// 消息过期 / 撤回后这台其实已经撤掉：不再写「显示中」和「已显示多久」
assert.deepEqual(
  view(receipt({ state: "showing" }), "expired", null),
  { tone: "warn", icon: "monitor-eye", headlineTone: "muted", headline: "receipt.showing.ended", details: ["receipt.parts.delivered(time=14:05)"] },
);
// 设计图第 3 行：未送达 · 设备离线 / 上次心跳 12:03；已有人确认，上线后不再显示
assert.deepEqual(
  view(receipt({ state: "undelivered", deliveredAtUtc: null, isOnline: false, lastHeartbeatAt: local(2026, 12, 9, 12, 3) })),
  {
    tone: "muted",
    icon: "cloud-off-outline",
    headlineTone: "muted",
    headline: "receipt.undelivered.offline",
    details: ["receipt.parts.ended.acked(heartbeat=receipt.parts.heartbeat(time=12:03))"],
  },
);
// 消息还在显示时：只写上次心跳；版本太旧优先于离线；在线又支持 = 稍后会显示
assert.deepEqual(
  view(receipt({ state: "undelivered", deliveredAtUtc: null, isOnline: false, lastHeartbeatAt: null }), "active", null).details,
  ["receipt.parts.noHeartbeat"],
);
assert.equal(view(receipt({ state: "undelivered", deliveredAtUtc: null, isOnline: false, supported: false }), "active", null).headline, "receipt.undelivered.unsupported");
assert.equal(view(receipt({ state: "undelivered", deliveredAtUtc: null }), "active", null).headline, "receipt.undelivered.pending");
assert.equal(view(receipt({ state: "undelivered", deliveredAtUtc: null }), "active", null).icon, "timer-sand");
assert.equal(view(receipt({ state: "undelivered", deliveredAtUtc: null }), "revoked", null).headline, "receipt.undelivered.plain");
assert.deepEqual(
  view(receipt({ state: "undelivered", deliveredAtUtc: null }), "revoked", null).details,
  ["receipt.parts.ended.revoked(heartbeat=receipt.parts.heartbeat(time=14:16))"],
);

assert.equal(
  findPosMessagePeerAckTime([{ ackedAtUtc: null }, { ackedAtUtc: "2026-12-09T03:20:00Z" }, { ackedAtUtc: "2026-12-09T03:12:00Z" }, { ackedAtUtc: "bad" }]),
  "2026-12-09T03:12:00Z",
  "取最早的那次确认",
);
assert.equal(findPosMessagePeerAckTime([{ ackedAtUtc: null }]), null);

// ───────── 写消息：默认分店 ─────────
const stores = [{ storeCode: "1013", storeName: "Kotara" }, { storeCode: "1009", storeName: "Glendale" }];
assert.equal(resolvePosMessageDefaultStore(undefined, null, "1013"), "", "分店还没读到");
assert.equal(resolvePosMessageDefaultStore(stores, "", "1013"), "1013", "默认是 App 当前所在门店");
assert.equal(resolvePosMessageDefaultStore(stores, "1009", "1013"), "1009", "用户选过以用户选的为准");
assert.equal(resolvePosMessageDefaultStore(stores, "9999", "1013"), "1013", "选的不在可选列表里就退回当前门店");
assert.equal(resolvePosMessageDefaultStore(stores, "", "2015"), "", "当前门店不在可选列表里：不替用户选");
assert.equal(resolvePosMessageDefaultStore([stores[0]], "", null), "1013", "只有一家可选时就是它");

// ───────── 写消息：设备排序与目标 ─────────
const devices = [
  device({ deviceCode: "POS_1013_1120", deviceSystem: "iPadOS", isOnline: false, lastHeartbeatAt: local(2026, 12, 9, 12, 3), currentCashierName: null }),
  device({ deviceCode: "POS_1013_0931", deviceSystem: "Windows", currentCashierName: null }),
  device(),
];
assert.deepEqual(sortPosMessageDevices(devices).map((item) => item.deviceCode), ["POS_1013_0256", "POS_1013_0931", "POS_1013_1120"], "在线的在前，同组按编号");
assert.equal(devices[0].deviceCode, "POS_1013_1120", "排序不改原数组");

const form = (patch: Partial<PosMessageForm> = {}): PosMessageForm => ({ ...EMPTY_POS_MESSAGE_FORM, storeCode: "1013", body: "请留一个人在后门收货", ...patch });
assert.equal(resolvePosMessageTargets(form(), null), null, "设备没读到");
assert.deepEqual(resolvePosMessageTargets(form(), devices), ["POS_1013_1120", "POS_1013_0931", "POS_1013_0256"], "全店 = 全部收银设备，含离线的");
assert.deepEqual(
  resolvePosMessageTargets(form({ targetAllDevices: false, deviceCodes: ["POS_1013_0256", "POS_9999_0001"] }), devices),
  ["POS_1013_0256"],
  "不在该店设备列表里的勾选自动剔除",
);
assert.deepEqual(togglePosMessageDevice(["A"], "B"), ["A", "B"]);
assert.deepEqual(togglePosMessageDevice(["A", "B"], "A"), ["B"]);

// ───────── 写消息：校验（按页面从上到下的顺序报第一个问题） ─────────
assert.equal(validatePosMessageForm(form({ storeCode: "" }), devices), "storeRequired");
assert.equal(validatePosMessageForm(form(), null), "devicesNotReady");
assert.equal(validatePosMessageForm(form(), []), "noDevices");
assert.equal(validatePosMessageForm(form({ targetAllDevices: false }), devices), "devicesRequired");
assert.equal(validatePosMessageForm(form({ body: "   \n " }), devices), "bodyRequired");
assert.equal(validatePosMessageForm(form({ body: "字".repeat(POS_MESSAGE_BODY_MAX + 1) }), devices), "bodyTooLong");
assert.equal(validatePosMessageForm(form({ body: `  ${"字".repeat(POS_MESSAGE_BODY_MAX)}  ` }), devices), null, "首尾空白不计入字数");
assert.equal(validatePosMessageForm(form(), devices), null);
assert.equal(validatePosMessageForm(form({ targetAllDevices: false, deviceCodes: ["POS_1013_1120"] }), devices), null, "离线设备照常可选");
{
  const many = Array.from({ length: POS_MESSAGE_MAX_DEVICES + 1 }, (_, index) => device({ deviceCode: `POS_1013_${String(index).padStart(4, "0")}` }));
  const codes = many.map((item) => item.deviceCode);
  assert.equal(validatePosMessageForm(form({ targetAllDevices: false, deviceCodes: codes }), many), "tooManyDevices");
  assert.equal(validatePosMessageForm(form({ targetAllDevices: false, deviceCodes: codes.slice(0, POS_MESSAGE_MAX_DEVICES) }), many), null);
  assert.equal(validatePosMessageForm(form(), many), null, "全店收银设备不受 50 台限制");
}

// ───────── 写消息：内容指纹（决定失败重试时要不要换请求号） ─────────
{
  const first = buildPosMessageSendRequest(form({ body: "请回电总部" }), devices, "req-1", ["img-1"]);
  assert.equal(
    getPosMessageSendSignature(first),
    getPosMessageSendSignature({ ...first, clientRequestId: "req-2" }),
    "指纹不含请求号：内容没变就是同一次发送",
  );
  assert.notEqual(
    getPosMessageSendSignature(first),
    getPosMessageSendSignature(buildPosMessageSendRequest(form({ body: "请回电总部，急" }), devices, "req-1", ["img-1"])),
    "改了正文指纹就变",
  );
  assert.notEqual(
    getPosMessageSendSignature(first),
    getPosMessageSendSignature({ ...first, imageIds: [] }),
    "换了图片指纹就变",
  );
}

// ───────── 写消息：请求体 ─────────
assert.deepEqual(
  buildPosMessageSendRequest(form({ body: "  请回电总部  ", isUrgent: true, ackMode: "each", expiry: "24h", deviceCodes: ["POS_1013_0256"] }), devices, "req-1", ["img-1", "img-2"]),
  {
    clientRequestId: "req-1",
    storeCode: "1013",
    targetAllDevices: true,
    deviceCodes: [],
    body: "请回电总部",
    isUrgent: true,
    ackMode: "each",
    expiry: "24h",
    imageIds: ["img-1", "img-2"],
  },
  "全店时不带设备编号；正文去掉首尾空白",
);
assert.deepEqual(
  buildPosMessageSendRequest(form({ targetAllDevices: false, deviceCodes: ["POS_1013_0931", "POS_9999_0001"] }), devices, "req-2", []).deviceCodes,
  ["POS_1013_0931"],
);

// ───────── 发送按钮、字数、是否有内容 ─────────
assert.equal(render(getPosMessageSendLabel(3)), "compose.sendTo(count=3)");
assert.equal(render(getPosMessageSendLabel(1)), "compose.sendTo(count=1)");
assert.equal(render(getPosMessageSendLabel(0)), "compose.send");
assert.equal(render(getPosMessageSendLabel(null)), "compose.send");
assert.equal(formatPosMessageBodyCount("  abc  "), "3 / 300");
assert.equal(formatPosMessageBodyCount(""), "0 / 300");
assert.equal(isPosMessageFormDirty({ body: "  " }), false);
assert.equal(isPosMessageFormDirty({ body: "a" }), true);

// ───────── 再发一次：带原内容，图片不带 ─────────
assert.deepEqual(
  buildPosMessageFormFromMessage(
    message({
      targetAllDevices: false,
      deviceCodes: ["POS_1009_0609"],
      storeCode: "1009",
      isUrgent: true,
      ackMode: "each",
      createdAtUtc: "2026-12-09T04:05:00Z",
      expiresAtUtc: "2026-12-10T04:05:00Z",
      images: [{ id: "img-1", url: "https://x/1.jpg", width: 10, height: 10 }],
    }),
  ),
  {
    storeCode: "1009",
    targetAllDevices: false,
    deviceCodes: ["POS_1009_0609"],
    body: "下午 2 点 Toll 送货 3 板",
    isUrgent: true,
    ackMode: "each",
    expiry: "24h",
  },
);
assert.equal("imageIds" in buildPosMessageFormFromMessage(message()), false, "表单里没有图片：再发要重新选");

// ───────── 写消息页的设备行 ─────────
const row = (item: PosMessageDevice) => {
  const result = describePosMessageDeviceRow(item, NOW);
  return { subtitle: result.subtitle.map((part) => (typeof part === "string" ? part : render(part))), tone: result.tag.tone, tag: render(result.tag.text) };
};
assert.deepEqual(row(device()), { subtitle: ["systems.androidTablet", "devices.cashier(name=Amy)"], tone: "ok", tag: "devices.online" });
assert.deepEqual(row(devices[1]), { subtitle: ["Windows", "devices.noCashier"], tone: "ok", tag: "devices.online" });
assert.deepEqual(row(devices[0]), { subtitle: ["iPad", "devices.offlineHint"], tone: "muted", tag: "devices.offlineFor(age=age.hours(count=2))" });
assert.deepEqual(
  row(device({ isOnline: false, lastHeartbeatAt: null })),
  { subtitle: ["systems.androidTablet", "devices.offlineHint"], tone: "muted", tag: "devices.offline" },
);
assert.deepEqual(
  row(device({ supported: false })),
  { subtitle: ["systems.androidTablet", "devices.unsupported"], tone: "ok", tag: "devices.online" },
  "版本太旧写明原因（优先于收银员 / 离线提示）",
);

console.log("logic.test.ts: ok");

// 收银屏消息的纯逻辑：状态标签、计数文案、回执行文案、「多久之前」、表单校验、发送按钮文案。
// 不依赖 React Native，可在 Node 下测试。文案一律返回「键 + 参数」（PosMessageText），由页面用 posMessages 命名空间翻译。
import type {
  PosMessageAckMode,
  PosMessageDetail,
  PosMessageDevice,
  PosMessageExpiry,
  PosMessageReceipt,
  PosMessageSendRequest,
  PosMessageStatus,
  PosMessageStore,
  PosMessageSummary,
} from "./types";

export const POS_MESSAGE_BODY_MAX = 300;
export const POS_MESSAGE_MAX_IMAGES = 3;
export const POS_MESSAGE_MAX_DEVICES = 50;
/** 详情页自动刷新间隔：消息没结束、页面聚焦时才刷。 */
export const POS_MESSAGE_DETAIL_REFRESH_MS = 15_000;

/** 色调与设备管理页的 StatusTag（TONE_COLORS）同一组。 */
export type PosMessageTone = "ok" | "warn" | "info" | "muted" | "danger";

/** 一段待翻译的文案；参数本身也可以是一段待翻译的文案（如「{{when}} 到期」里的「今天 21:00」）。 */
export interface PosMessageText {
  key: string;
  params?: Record<string, string | number | PosMessageText>;
}

export interface PosMessageTag {
  /** 列表 key，同一条消息里不重复。 */
  id: string;
  tone: PosMessageTone;
  text: PosMessageText;
  icon?: string;
}

type TranslateFn = (key: string, options?: Record<string, unknown>) => string;

/** 把 PosMessageText 翻译成字符串：先翻译嵌套的参数，再翻译自己。 */
export function renderPosMessageText(t: TranslateFn, text: PosMessageText): string {
  if (!text.params) return t(text.key);
  const params: Record<string, string | number> = {};
  for (const [name, value] of Object.entries(text.params)) {
    params[name] = typeof value === "object" ? renderPosMessageText(t, value) : value;
  }
  return t(text.key, params);
}

// ───────────────────────── 时间 ─────────────────────────

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function parseTime(iso: string | null | undefined): Date | null {
  if (!iso) return null;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date;
}

function dayStart(value: Date): number {
  return new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
}

/** 两个时刻相差几个自然日（手机本地时区）：0 = 同一天，1 = now 的前一天，-1 = now 的后一天。 */
function dayDiff(date: Date, now: Date): number {
  return Math.round((dayStart(now) - dayStart(date)) / 86_400_000);
}

function clockOf(date: Date): string {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function dateOf(date: Date, now: Date): string {
  const monthDay = `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
  return date.getFullYear() === now.getFullYear() ? monthDay : `${date.getFullYear()}-${monthDay}`;
}

/**
 * 带「哪一天」的时间（手机本地时区）：今天 14:05 / 昨天 14:05 / 明天 09:00 / 12-08 14:05（跨年带年份）。
 * 时间缺失或无法解析返回 null，调用方自行省略。
 */
export function describePosMessageMoment(iso: string | null | undefined, now: Date): PosMessageText | null {
  const date = parseTime(iso);
  if (!date) return null;
  const time = clockOf(date);
  const diff = dayDiff(date, now);
  if (diff === 0) return { key: "time.today", params: { time } };
  if (diff === 1) return { key: "time.yesterday", params: { time } };
  if (diff === -1) return { key: "time.tomorrow", params: { time } };
  return { key: "time.date", params: { date: dateOf(date, now), time } };
}

/** 回执行里的时间：当天只写 HH:mm，其它日期带上日期；无效返回 null。 */
export function describePosMessageClock(iso: string | null | undefined, now: Date): string | PosMessageText | null {
  const date = parseTime(iso);
  if (!date) return null;
  const time = clockOf(date);
  return dayDiff(date, now) === 0 ? time : { key: "time.date", params: { date: dateOf(date, now), time } };
}

export type PosMessageAge = { unit: "justNow" } | { unit: "minutes" | "hours" | "days"; count: number };

/** 多久之前：1 分钟内「刚刚」，之后按分钟 / 小时 / 天；时间无法解析或在未来返回 null。 */
export function getPosMessageAge(iso: string | null | undefined, now: Date): PosMessageAge | null {
  const date = parseTime(iso);
  if (!date) return null;
  const minutes = Math.floor((now.getTime() - date.getTime()) / 60_000);
  if (minutes < 0) return null;
  if (minutes < 1) return { unit: "justNow" };
  if (minutes < 60) return { unit: "minutes", count: minutes };
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return { unit: "hours", count: hours };
  return { unit: "days", count: Math.floor(hours / 24) };
}

/** 「多久」的文案（「12 分钟」「2 小时」「3 天」，用在「离线 2 小时」「已显示 12 分钟」里）；不足 1 分钟返回 null，调用方换一种说法。 */
export function describePosMessageDuration(age: PosMessageAge | null): PosMessageText | null {
  if (!age || age.unit === "justNow") return null;
  return { key: `age.${age.unit}`, params: { count: age.count } };
}

/**
 * 「显示到」选的是哪一项。接口的消息里只有截止时间，没有当时选的选项，这里按「截止 − 发送」的时长反推：
 * 约 24 小时 = 24h；约 7 天 = untilRevoked；其余（不满 24 小时）= today（分店当地当天 23:59:59）。
 * 按时长而不是按日期推，是因为分店和手机可能不在同一个时区。
 */
export function inferPosMessageExpiry(createdAtUtc: string, expiresAtUtc: string): PosMessageExpiry {
  const created = parseTime(createdAtUtc);
  const expires = parseTime(expiresAtUtc);
  if (!created || !expires) return "today";
  const span = expires.getTime() - created.getTime();
  const near = (target: number) => Math.abs(span - target) <= 5 * 60_000;
  if (near(24 * 3_600_000)) return "24h";
  if (near(7 * 24 * 3_600_000)) return "untilRevoked";
  return "today";
}

// ───────────────────────── 列表卡片 ─────────────────────────

/** 发给谁：全部收银设备 / 单台写设备编号 / 多台写台数。 */
export function describePosMessageTarget(message: Pick<PosMessageSummary, "targetAllDevices" | "deviceCodes" | "counts">): PosMessageText | string {
  if (message.targetAllDevices) return { key: "target.all" };
  if (message.deviceCodes.length === 1) return message.deviceCodes[0];
  return { key: "target.devices", params: { count: message.deviceCodes.length || message.counts.total } };
}

const ENDED_STATUS_TAGS: Partial<Record<PosMessageStatus, PosMessageTag>> = {
  expired: { id: "status", tone: "muted", text: { key: "tags.expired" } },
  revoked: { id: "status", tone: "muted", text: { key: "tags.revoked" } },
};

/**
 * 消息记录卡片底部的标签，按这个顺序：紧急 → 已撤回 / 已过期 → 已确认 a / n → 显示中 n → 未送达 n → 何时到期。
 * 「显示中」「未送达」「何时到期」只在消息还没结束时出现；数字为 0 的不出现。
 */
export function buildPosMessageListTags(
  message: Pick<PosMessageSummary, "isUrgent" | "status" | "counts" | "expiresAtUtc">,
  now: Date,
): PosMessageTag[] {
  const tags: PosMessageTag[] = [];
  const { counts } = message;
  if (message.isUrgent) tags.push({ id: "urgent", tone: "danger", text: { key: "tags.urgent" }, icon: "bell-ring-outline" });
  const ended = ENDED_STATUS_TAGS[message.status];
  if (ended) tags.push(ended);
  if (counts.acked > 0) {
    tags.push({ id: "acked", tone: "ok", text: { key: "tags.acked", params: { acked: counts.acked, total: counts.total } }, icon: "check" });
  }
  if (message.status !== "active") return tags;
  if (counts.showing > 0) tags.push({ id: "showing", tone: "warn", text: { key: "tags.showing", params: { count: counts.showing } } });
  if (counts.undelivered > 0) tags.push({ id: "undelivered", tone: "muted", text: { key: "tags.undelivered", params: { count: counts.undelivered } } });
  const expires = describePosMessageMoment(message.expiresAtUtc, now);
  if (expires) tags.push({ id: "expires", tone: "muted", text: { key: "tags.expires", params: { when: expires } } });
  return tags;
}

// ───────────────────────── 详情 ─────────────────────────

/** 详情正文上方的标签：紧急 → 显示到何时 → 谁确认算数。 */
export function buildPosMessageDetailChips(
  message: Pick<PosMessageSummary, "isUrgent" | "ackMode" | "createdAtUtc" | "expiresAtUtc">,
  now: Date,
): PosMessageTag[] {
  const chips: PosMessageTag[] = [];
  if (message.isUrgent) chips.push({ id: "urgent", tone: "danger", text: { key: "tags.urgent" }, icon: "bell-ring-outline" });
  const expiry = inferPosMessageExpiry(message.createdAtUtc, message.expiresAtUtc);
  if (expiry === "today") {
    // 「今天闭店」只对今天发的消息成立；翻看以前的消息时写「当天闭店」。
    const created = parseTime(message.createdAtUtc);
    const sentToday = created ? dayDiff(created, now) === 0 : false;
    chips.push({ id: "expiry", tone: "muted", text: { key: sentToday ? "chips.expiry.today" : "chips.expiry.thatDay" } });
  } else {
    chips.push({ id: "expiry", tone: "muted", text: { key: `chips.expiry.${expiry}` } });
  }
  chips.push({ id: "ackMode", tone: "muted", text: { key: `ackMode.${message.ackMode}` } });
  return chips;
}

/** 「设备回执」标题右边的总结标签。 */
export function getPosMessageReceiptSummaryTag(message: Pick<PosMessageSummary, "status" | "ackMode" | "counts">): PosMessageTag {
  if (message.status === "revoked") return { id: "summary", tone: "muted", text: { key: "tags.revoked" } };
  if (message.status === "expired") return { id: "summary", tone: "muted", text: { key: "tags.expired" } };
  if (message.status === "acked") {
    return { id: "summary", tone: "ok", text: { key: message.ackMode === "each" ? "summary.allAcked" : "summary.someoneAcked" }, icon: "check" };
  }
  if (message.counts.acked > 0) {
    // 「每台都要确认」确认到一半。
    return { id: "summary", tone: "warn", text: { key: "tags.acked", params: { acked: message.counts.acked, total: message.counts.total } } };
  }
  return { id: "summary", tone: "warn", text: { key: "summary.noneAcked" } };
}

/** 消息还没结束（没撤回、没过期、没完成确认）：详情页据此决定要不要自动刷新。 */
export function isPosMessageActive(message: Pick<PosMessageSummary, "status"> | null | undefined): boolean {
  return message?.status === "active";
}

/** 设备系统的展示名：安卓平板用本地化名称，iPadOS 写成 iPad，其余（Windows 等）原样；没有值返回 null。 */
export function describePosMessageSystem(deviceSystem: string | null | undefined): PosMessageText | string | null {
  const value = deviceSystem?.trim();
  if (!value) return null;
  const normalized = value.toLowerCase();
  if (normalized === "androidtablet") return { key: "systems.androidTablet" };
  if (normalized === "ipados") return "iPad";
  return value;
}

/** 设备图标：Windows 收银机用 Windows 图标，平板（安卓 / iPad）用平板图标。 */
export function getPosMessageDeviceIcon(deviceSystem: string | null | undefined): string {
  return deviceSystem?.trim().toLowerCase() === "windows" ? "microsoft-windows" : "tablet";
}

export interface PosMessageReceiptView {
  /** 左侧圆形图标与底色。 */
  tone: "ok" | "warn" | "muted";
  icon: string;
  /** 第一行（粗体）：状态 · 确认人 · 时间。 */
  headline: PosMessageText;
  /** 第一行是否用绿色（只有「这台有人确认」用）；其余用次要文字色。 */
  headlineTone: "ok" | "warn" | "muted";
  /** 第二行（灰色）的各个短句，页面按界面语言用逗号连起来。 */
  details: PosMessageText[];
}

/** 同店别的设备最早的确认时间：「已随同店确认收起」那一行写的就是它。 */
export function findPosMessagePeerAckTime(receipts: readonly Pick<PosMessageReceipt, "ackedAtUtc">[]): string | null {
  let earliest: string | null = null;
  for (const receipt of receipts) {
    if (!receipt.ackedAtUtc || !parseTime(receipt.ackedAtUtc)) continue;
    if (!earliest || new Date(receipt.ackedAtUtc).getTime() < new Date(earliest).getTime()) earliest = receipt.ackedAtUtc;
  }
  return earliest;
}

function deliveredParts(receipt: PosMessageReceipt, now: Date): PosMessageText[] {
  const parts: PosMessageText[] = [];
  const delivered = describePosMessageClock(receipt.deliveredAtUtc, now);
  if (delivered) parts.push({ key: "receipt.parts.delivered", params: { time: delivered } });
  return parts;
}

/**
 * 一台设备的回执怎么写（两行）：
 * - 这台有人确认：「已确认 · Amy · 14:12」+「14:05 送达，中途收起过 1 次」；
 * - 随同店确认收起：「已随同店确认收起 · 14:12」+「14:05 送达，这台没人按确认」；
 * - 还在屏幕上：「显示中 · 还没人确认」+「14:05 送达，已显示 12 分钟，中途收起过 1 次」；
 * - 没送达：「未送达 · 设备离线 / 版本太旧 / 稍后会显示」+「上次心跳 12:03」，消息已结束时补一句「上线后不再显示」。
 */
export function describePosMessageReceipt(
  receipt: PosMessageReceipt,
  message: { status: PosMessageStatus; peerAckedAtUtc: string | null },
  now: Date,
): PosMessageReceiptView {
  if (receipt.state === "acked") {
    const time = describePosMessageClock(receipt.ackedAtUtc, now);
    const name = receipt.ackedByCashierName;
    const headline: PosMessageText = time
      ? name
        ? { key: "receipt.acked.byAt", params: { name, time } }
        : { key: "receipt.acked.at", params: { time } }
      : name
        ? { key: "receipt.acked.by", params: { name } }
        : { key: "receipt.acked.plain" };
    const details = deliveredParts(receipt, now);
    if (receipt.minimizeCount > 0) details.push({ key: "receipt.parts.minimized", params: { count: receipt.minimizeCount } });
    return { tone: "ok", icon: "check-bold", headline, headlineTone: "ok", details };
  }

  if (receipt.state === "dismissedByPeer") {
    const time = describePosMessageClock(message.peerAckedAtUtc, now);
    const delivered = deliveredParts(receipt, now);
    return {
      tone: "ok",
      icon: "check",
      headline: time ? { key: "receipt.dismissed.at", params: { time } } : { key: "receipt.dismissed.plain" },
      headlineTone: "muted",
      // 英文里跟在别的短句后面是小写开头，单独成句时是大写开头，所以分两个键。
      details: delivered.length > 0 ? [...delivered, { key: "receipt.parts.noAck" }] : [{ key: "receipt.parts.noAckOnly" }],
    };
  }

  if (receipt.state === "showing") {
    const details = deliveredParts(receipt, now);
    const shownFor = describePosMessageDuration(getPosMessageAge(receipt.deliveredAtUtc, now));
    // 「已显示多久」只在消息还在显示时有意义；过期 / 撤回后这台其实已经撤掉了。
    if (shownFor && message.status === "active") details.push({ key: "receipt.parts.shownFor", params: { age: shownFor } });
    if (receipt.minimizeCount > 0) details.push({ key: "receipt.parts.minimized", params: { count: receipt.minimizeCount } });
    return {
      tone: "warn",
      icon: "monitor-eye",
      headline: { key: message.status === "active" ? "receipt.showing.active" : "receipt.showing.ended" },
      headlineTone: message.status === "active" ? "warn" : "muted",
      details,
    };
  }

  // 没送达：先说版本太旧（更新前上线也收不到），再说离线，都不是就是在线、等下一次同步。
  const reason = !receipt.supported ? "unsupported" : !receipt.isOnline ? "offline" : message.status === "active" ? "pending" : "plain";
  const heartbeatTime = describePosMessageClock(receipt.lastHeartbeatAt, now);
  const heartbeat: PosMessageText = heartbeatTime
    ? { key: "receipt.parts.heartbeat", params: { time: heartbeatTime } }
    : { key: "receipt.parts.noHeartbeat" };
  return {
    tone: "muted",
    icon: receipt.isOnline ? "timer-sand" : "cloud-off-outline",
    headline: { key: `receipt.undelivered.${reason}` },
    headlineTone: "muted",
    details: [message.status === "active" ? heartbeat : { key: `receipt.parts.ended.${message.status}`, params: { heartbeat } }],
  };
}

// ───────────────────────── 写消息 ─────────────────────────

export interface PosMessageForm {
  storeCode: string;
  targetAllDevices: boolean;
  /** 「指定设备」时勾选的设备编号。 */
  deviceCodes: string[];
  body: string;
  isUrgent: boolean;
  ackMode: PosMessageAckMode;
  expiry: PosMessageExpiry;
}

export const EMPTY_POS_MESSAGE_FORM: PosMessageForm = {
  storeCode: "",
  targetAllDevices: true,
  deviceCodes: [],
  body: "",
  isUrgent: false,
  ackMode: "any",
  expiry: "today",
};

export const POS_MESSAGE_EXPIRY_OPTIONS: readonly PosMessageExpiry[] = ["today", "24h", "untilRevoked"];
export const POS_MESSAGE_ACK_MODE_OPTIONS: readonly PosMessageAckMode[] = ["any", "each"];

/**
 * 默认分店：用户选过的 → App 当前所在门店（在可选列表里才算）→ 只有一家可选时就是它 → 不选。
 */
export function resolvePosMessageDefaultStore(
  stores: readonly PosMessageStore[] | undefined,
  pickedStoreCode: string | null | undefined,
  currentStoreCode: string | null | undefined,
): string {
  if (!stores) return "";
  const has = (code: string | null | undefined): code is string => Boolean(code) && stores.some((store) => store.storeCode === code);
  if (has(pickedStoreCode)) return pickedStoreCode;
  if (has(currentStoreCode)) return currentStoreCode;
  return stores.length === 1 ? stores[0].storeCode : "";
}

/** 设备列表排序：在线的在前，同组按设备编号。离线、版本太旧的照常列出、照常可选。 */
export function sortPosMessageDevices(devices: readonly PosMessageDevice[]): PosMessageDevice[] {
  return [...devices].sort((a, b) => Number(b.isOnline) - Number(a.isOnline) || a.deviceCode.localeCompare(b.deviceCode));
}

/**
 * 这次会发给哪些设备：全店 = 该店全部收银设备；指定 = 勾选的里面仍在该店设备列表里的（换了分店、设备被停用的自动剔除）。
 * 设备列表还没读到（null）时返回 null。
 */
export function resolvePosMessageTargets(
  form: Pick<PosMessageForm, "targetAllDevices" | "deviceCodes">,
  devices: readonly PosMessageDevice[] | null | undefined,
): string[] | null {
  if (!devices) return null;
  const known = devices.map((device) => device.deviceCode);
  if (form.targetAllDevices) return known;
  const picked = new Set(form.deviceCodes);
  return known.filter((code) => picked.has(code));
}

/** 勾选 / 取消一台设备。 */
export function togglePosMessageDevice(deviceCodes: readonly string[], deviceCode: string): string[] {
  return deviceCodes.includes(deviceCode) ? deviceCodes.filter((code) => code !== deviceCode) : [...deviceCodes, deviceCode];
}

export type PosMessageFormError =
  | "storeRequired"
  | "devicesNotReady"
  | "noDevices"
  | "devicesRequired"
  | "tooManyDevices"
  | "bodyRequired"
  | "bodyTooLong";

/** 发送前校验，返回第一个问题（没有问题返回 null）。顺序就是页面从上到下的顺序。 */
export function validatePosMessageForm(form: PosMessageForm, devices: readonly PosMessageDevice[] | null | undefined): PosMessageFormError | null {
  if (!form.storeCode) return "storeRequired";
  const targets = resolvePosMessageTargets(form, devices);
  if (!targets) return "devicesNotReady";
  if ((devices ?? []).length === 0) return "noDevices";
  if (targets.length === 0) return "devicesRequired";
  if (!form.targetAllDevices && targets.length > POS_MESSAGE_MAX_DEVICES) return "tooManyDevices";
  const body = form.body.trim();
  if (!body) return "bodyRequired";
  if (body.length > POS_MESSAGE_BODY_MAX) return "bodyTooLong";
  return null;
}

/** 发送请求体：正文去掉首尾空白；全店时不带设备编号。clientRequestId 由调用方持有，失败重试沿用同一个。 */
export function buildPosMessageSendRequest(
  form: PosMessageForm,
  devices: readonly PosMessageDevice[],
  clientRequestId: string,
  imageIds: readonly string[],
): PosMessageSendRequest {
  return {
    clientRequestId,
    storeCode: form.storeCode,
    targetAllDevices: form.targetAllDevices,
    deviceCodes: form.targetAllDevices ? [] : resolvePosMessageTargets(form, devices) ?? [],
    body: form.body.trim(),
    isUrgent: form.isUrgent,
    ackMode: form.ackMode,
    expiry: form.expiry,
    imageIds: [...imageIds],
  };
}

/**
 * 发送内容的指纹（不含 clientRequestId）：用来判断「失败后重试」时内容有没有改过。
 * 没改 → 沿用同一个请求号，服务端认出是同一次发送，不会重复发；
 * 改过 → 必须换新请求号，否则上一次如果其实已经发出去了，服务端会原样返回旧消息，改过的内容就丢了。
 */
export function getPosMessageSendSignature(request: PosMessageSendRequest): string {
  return JSON.stringify({ ...request, clientRequestId: "" });
}

/** 发送按钮文案：「发送到 N 台设备」；台数还不知道（没选分店、设备没读到）时只写「发送」。 */
export function getPosMessageSendLabel(targetCount: number | null): PosMessageText {
  return targetCount && targetCount > 0 ? { key: "compose.sendTo", params: { count: targetCount } } : { key: "compose.send" };
}

/** 字数：「62 / 300」。按去掉首尾空白后的长度算，和服务端口径一致。 */
export function formatPosMessageBodyCount(body: string): string {
  return `${body.trim().length} / ${POS_MESSAGE_BODY_MAX}`;
}

/** 写了字就算有内容：离开前要确认（选分店、改选项不算，重选很快）。照片另由页面判断。 */
export function isPosMessageFormDirty(form: Pick<PosMessageForm, "body">): boolean {
  return form.body.trim().length > 0;
}

/**
 * 「再发一次」：带上原消息的分店、目标、正文、紧急、确认方式和「显示到」（按时长反推）。图片不带——
 * 原图的签名地址是短时效的、图片编号也已经用过，要再发得重新选。
 */
export function buildPosMessageFormFromMessage(message: PosMessageSummary): PosMessageForm {
  return {
    storeCode: message.storeCode,
    targetAllDevices: message.targetAllDevices,
    deviceCodes: message.targetAllDevices ? [] : [...message.deviceCodes],
    body: message.body,
    isUrgent: message.isUrgent,
    ackMode: message.ackMode,
    expiry: inferPosMessageExpiry(message.createdAtUtc, message.expiresAtUtc),
  };
}

// ───────────────────────── 写消息页的设备行 ─────────────────────────

export interface PosMessageDeviceRowView {
  /** 第二行的各段，页面用「 · 」连起来。字符串是不用翻译的原文（如 Windows）。 */
  subtitle: (PosMessageText | string)[];
  tag: { tone: PosMessageTone; text: PosMessageText };
}

/**
 * 设备行：「安卓平板 · 收银员 Amy」+ 在线；离线写「上线后才会显示」+ 离线多久；
 * 版本太旧写「版本太旧，暂时收不到」（优先于离线：更新前上线也收不到）。这些设备照常可选。
 */
export function describePosMessageDeviceRow(device: PosMessageDevice, now: Date): PosMessageDeviceRowView {
  const subtitle: (PosMessageText | string)[] = [];
  const system = describePosMessageSystem(device.deviceSystem);
  if (system) subtitle.push(system);
  if (!device.supported) subtitle.push({ key: "devices.unsupported" });
  else if (!device.isOnline) subtitle.push({ key: "devices.offlineHint" });
  else if (device.currentCashierName) subtitle.push({ key: "devices.cashier", params: { name: device.currentCashierName } });
  else subtitle.push({ key: "devices.noCashier" });

  if (device.isOnline) return { subtitle, tag: { tone: "ok", text: { key: "devices.online" } } };
  const offlineFor = describePosMessageDuration(getPosMessageAge(device.lastHeartbeatAt, now));
  return {
    subtitle,
    tag: { tone: "muted", text: offlineFor ? { key: "devices.offlineFor", params: { age: offlineFor } } : { key: "devices.offline" } },
  };
}

/** 详情顶栏副标题用：「Kotara · 今天 14:05 发出」；时间无效时只写分店名。 */
export function describePosMessageSubtitle(message: Pick<PosMessageDetail, "storeName" | "createdAtUtc">, now: Date): PosMessageText | string {
  const sentAt = describePosMessageMoment(message.createdAtUtc, now);
  return sentAt ? { key: "detail.subtitle", params: { store: message.storeName, time: sentAt } } : message.storeName;
}

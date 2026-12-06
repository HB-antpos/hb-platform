import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeDeviceAgentDevice, normalizeDeviceAgentLostCaseDetail } from "./api";
import {
  countDeviceAgentListFilters,
  filterDeviceAgentDevices,
  getDeviceAgentDeviceStatus,
  getDeviceAgentLockResetBlocker,
  isDeviceAgentKioskPausedByLostMode,
  isDeviceAgentLostReconnectAlert,
  parseDeviceAgentListFilter,
} from "./logic";
import {
  applyDeviceAgentLostCase,
  buildDeviceAgentEditLostCaseRequest,
  buildDeviceAgentLostForceCloseRequest,
  buildDeviceAgentLostFoundRequest,
  buildDeviceAgentMarkLostRequest,
  canExtendDeviceAgentLostAutoPhoto,
  cleanDeviceAgentLostPhone,
  createDeviceAgentLostPinViewer,
  DEVICE_AGENT_LOST_EVENT_TYPES,
  DEVICE_AGENT_LOST_MESSAGE_MAX_LENGTH,
  DEVICE_AGENT_LOST_MESSAGE_TEMPLATE,
  DEVICE_AGENT_LOST_NOTIFIED_TYPES,
  DEVICE_AGENT_LOST_PHOTO_SKIP_REASONS,
  DEVICE_AGENT_LOST_PIN_ERRORS,
  DEVICE_AGENT_LOST_REASON_CODES,
  DEVICE_AGENT_LOST_SERVICE_STATES,
  DEVICE_AGENT_LOST_UNAVAILABLE_REASONS,
  getDeviceAgentLostAutoPhotoBlocker,
  getDeviceAgentLostAutoPhotoState,
  getDeviceAgentLostConfirmCode,
  getDeviceAgentLostPhase,
  getDeviceAgentLostUnavailableReason,
  isDeviceAgentLostPhone,
  isDeviceAgentLostReportCurrent,
  parseDeviceAgentLostEventDetail,
  type DeviceAgentLostPinState,
  type DeviceAgentMarkLostFormInput,
} from "./lost-logic";
import {
  describeDeviceAgentLostAgent,
  describeDeviceAgentLostEvent,
  formatDeviceAgentLostAutoPhoto,
  formatDeviceAgentPhotoReason,
  formatDeviceAgentPhotoRequester,
  getDeviceAgentLostCard,
} from "./lost-presentation";
import { getDeviceAgentKioskTag } from "./presentation";
import type { DeviceAgentDevice, DeviceAgentLostCaseDetail, DeviceAgentLostPin, DeviceAgentLostPrecheck } from "./types";

const NOW = Date.parse("2026-12-07T08:00:00Z");
const minutesAgo = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const DEVICE_ID = "0123456789abcdef0123456789abcdef";
const here = dirname(fileURLToPath(import.meta.url));
const messages = (language: "zh" | "en") =>
  JSON.parse(readFileSync(resolve(here, `../../locales/${language}/screens/deviceAgent.json`), "utf8")) as Record<string, unknown>;

// 用真实文案表翻译：少一个键直接失败，等于顺带校验展示规则用到的每个键都在。
function translator(language: "zh" | "en") {
  const table = messages(language);
  return (key: string, options: Record<string, unknown> = {}): string => {
    const value = key.replace(/^deviceAgent:/, "").split(".").reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], table);
    assert.equal(typeof value, "string", `${language} 缺少文案 ${key}`);
    return (value as string).replace(/\{\{(\w+)\}\}/g, (_, name: string) => {
      assert.notEqual(options[name], undefined, `${key} 没有传 ${name}`);
      return String(options[name]);
    });
  };
}
const zh = translator("zh");
const en = translator("en");

function device(overrides: Record<string, unknown> = {}): DeviceAgentDevice {
  return normalizeDeviceAgentDevice({ deviceId: DEVICE_ID, storeCode: "1042", serialNumber: "HA2PLL59", lastHeartbeatAtUtc: minutesAgo(1), canMarkLost: true, ...overrides });
}
const caseRow = (overrides: Record<string, unknown> = {}) => ({
  caseId: 42,
  status: "OPEN",
  reasonCode: "STOLEN",
  markedAtUtc: minutesAgo(120),
  pinAppliedAtUtc: null,
  lockedAtUtc: null,
  lastContactAtUtc: minutesAgo(3),
  lastReconnectAtUtc: minutesAgo(5),
  reconnectUnacknowledged: false,
  autoPhoto: false,
  autoPhotoUntilUtc: null,
  ...overrides,
});
function detail(overrides: Record<string, unknown> = {}): DeviceAgentLostCaseDetail {
  const value = normalizeDeviceAgentLostCaseDetail({ ...caseRow(), deviceId: DEVICE_ID, storeCode: "1042", rev: 2, trackLocation: true, contactPhone: "02 9000 0000", message: "m", events: [], ...overrides });
  assert.ok(value);
  return value;
}

// ───────── 电话：与主后台同一条规则 ─────────
for (const phone of ["02 9000 0000", "(02) 9000-0000", "0412 345 678", "+61 412 345 678", "+61290000000", "1300 123 456", "1800123456", "13 12 34", "  0298765432  "]) {
  assert.equal(isDeviceAgentLostPhone(phone), true, `${phone} 应通过`);
}
for (const phone of ["", "123", "9000 0000", "05 9000 0000", "01 9000 0000", "+64 21 123 456", "+610412345678", "1400 123 456", "0412 345 6789", "0412345678a", "1".repeat(31)]) {
  assert.equal(isDeviceAgentLostPhone(phone), false, `${phone} 应不通过`);
}
// 从通讯录复制来的不换行空格、方向符：换成主后台认得的普通空格
assert.equal(cleanDeviceAgentLostPhone("‪+61 412 345 678‬"), "+61 412 345 678");
assert.equal(isDeviceAgentLostPhone("‪+61 412 345 678‬"), true);

// ───────── 标记丢失的表单 ─────────
const PRECHECK: DeviceAgentLostPrecheck = {
  canMarkLost: true,
  unavailableReason: null,
  canSetPin: true,
  lastContactAtUtc: minutesAgo(3),
  network: "AWAY",
  likelyInUse: false,
  autoPhotoAvailable: true,
  confirmCodeSource: "SERIAL",
};
const FORM: DeviceAgentMarkLostFormInput = {
  reasonCode: "STOLEN",
  reasonNote: "",
  contactPhone: " 02 9000 0000 ",
  message: ` ${DEVICE_AGENT_LOST_MESSAGE_TEMPLATE} `,
  autoPhoto: false,
  acknowledgedAutoPhoto: false,
  confirmCode: "ll59",
  acknowledged: true,
  acknowledgedInStore: false,
};
const CONTEXT = { device: device(), precheck: PRECHECK, canTakePhoto: true };
assert.ok(DEVICE_AGENT_LOST_MESSAGE_TEMPLATE.length <= DEVICE_AGENT_LOST_MESSAGE_MAX_LENGTH, "预填的留言不能超过上限");
assert.equal(
  DEVICE_AGENT_LOST_MESSAGE_TEMPLATE,
  "This tablet has been reported lost. Please call the number below. 此平板已报失，请拨打下方电话。",
  "与网页端同一句",
);
assert.deepEqual(buildDeviceAgentMarkLostRequest(FORM, CONTEXT), {
  ok: true,
  request: {
    reasonCode: "STOLEN",
    reasonNote: null,
    contactPhone: "02 9000 0000",
    message: DEVICE_AGENT_LOST_MESSAGE_TEMPLATE,
    autoPhoto: false,
    acknowledgedAutoPhoto: false,
    serialLast4: "LL59",
    acknowledged: true,
    acknowledgedInStore: false,
  },
}, "去首尾空格；后 4 位不分大小写，发编号原样");
{
  const errorsOf = (input: Partial<DeviceAgentMarkLostFormInput>, context: Partial<typeof CONTEXT> = {}) => {
    const result = buildDeviceAgentMarkLostRequest({ ...FORM, ...input }, { ...CONTEXT, ...context });
    return result.ok ? [] : result.errors;
  };
  assert.deepEqual(
    errorsOf({ reasonCode: null, contactPhone: "", message: "  ", confirmCode: "", acknowledged: false }),
    ["reasonRequired", "phoneRequired", "messageRequired", "confirmCodeInvalid", "acknowledgeRequired"],
    "一次把缺的都指出来，顺序同表单",
  );
  assert.deepEqual(errorsOf({ reasonCode: "OTHER", reasonNote: "  太短了  " }), ["noteTooShort"]);
  assert.deepEqual(errorsOf({ reasonCode: "OTHER", reasonNote: "一二三四五六七八九十" }), []);
  assert.deepEqual(errorsOf({ reasonNote: "短" }), [], "别的理由说明选填，不限最少字数");
  assert.deepEqual(errorsOf({ reasonNote: "长".repeat(201) }), ["noteTooLong"]);
  assert.deepEqual(errorsOf({ contactPhone: "12345" }), ["phoneInvalid"]);
  assert.deepEqual(errorsOf({ message: "长".repeat(121) }), ["messageTooLong"]);
  assert.deepEqual(errorsOf({ confirmCode: "LL58" }), ["confirmCodeInvalid"], "后 4 位要对得上这台平板");

  // 很可能正在使用：多勾一项
  const inUse = { ...PRECHECK, likelyInUse: true };
  assert.deepEqual(errorsOf({}, { precheck: inUse }), ["inStoreAcknowledgeRequired"]);
  const inUseResult = buildDeviceAgentMarkLostRequest({ ...FORM, acknowledgedInStore: true }, { ...CONTEXT, precheck: inUse });
  assert.ok(inUseResult.ok && inUseResult.request.acknowledgedInStore);

  // 没有序列号：改输设备编号后 4 位
  const byId = { ...PRECHECK, confirmCodeSource: "DEVICE_ID" as const };
  assert.deepEqual(errorsOf({}, { precheck: byId }), ["confirmCodeInvalid"], "这时输序列号不算");
  assert.deepEqual(errorsOf({ confirmCode: "CDEF" }, { precheck: byId }), []);
  assert.equal(getDeviceAgentLostConfirmCode({ deviceId: DEVICE_ID, serialNumber: " AB " }, "SERIAL"), null, "序列号太短，本机校验不了");
  // 本机手上没有序列号（列表旧了）：只看位数，由主后台把关
  assert.deepEqual(errorsOf({ confirmCode: "1234" }, { device: device({ serialNumber: null }) }), []);
  assert.deepEqual(errorsOf({ confirmCode: "123" }, { device: device({ serialNumber: null }) }), ["confirmCodeInvalid"]);

  // 设不了 PIN 仍可标记
  assert.deepEqual(errorsOf({}, { precheck: { ...PRECHECK, canSetPin: false } }), []);

  // 自动拍照：默认不勾；勾了要再确认；没权限 / 门店不在范围 / 员工未归还都当没勾
  assert.deepEqual(errorsOf({ autoPhoto: true }), ["autoPhotoAcknowledgeRequired"]);
  const withPhoto = buildDeviceAgentMarkLostRequest({ ...FORM, autoPhoto: true, acknowledgedAutoPhoto: true }, CONTEXT);
  assert.ok(withPhoto.ok && withPhoto.request.autoPhoto && withPhoto.request.acknowledgedAutoPhoto);
  for (const [input, context] of [
    [{ reasonCode: "NOT_RETURNED" }, {}],
    [{}, { canTakePhoto: false }],
    [{}, { precheck: { ...PRECHECK, autoPhotoAvailable: false } }],
  ] as const) {
    const result = buildDeviceAgentMarkLostRequest({ ...FORM, autoPhoto: true, acknowledgedAutoPhoto: true, ...input }, { ...CONTEXT, ...context });
    assert.ok(result.ok && !result.request.autoPhoto && !result.request.acknowledgedAutoPhoto, "勾不了的情况下不能把勾着的旧状态发出去");
  }
}
assert.equal(getDeviceAgentLostAutoPhotoBlocker({ canTakePhoto: false, reasonCode: "NOT_RETURNED", precheck: null }), "noPermission");
assert.equal(getDeviceAgentLostAutoPhotoBlocker({ canTakePhoto: true, reasonCode: "NOT_RETURNED", precheck: PRECHECK }), "notReturned");
assert.equal(getDeviceAgentLostAutoPhotoBlocker({ canTakePhoto: true, reasonCode: null, precheck: null }), "checking");
assert.equal(getDeviceAgentLostAutoPhotoBlocker({ canTakePhoto: true, reasonCode: null, precheck: { autoPhotoAvailable: false } }), "unavailable");
assert.equal(getDeviceAgentLostAutoPhotoBlocker({ canTakePhoto: true, reasonCode: null, precheck: PRECHECK }), null);
assert.equal(getDeviceAgentLostUnavailableReason("NOT_SUPPORTED"), "NOT_SUPPORTED");
assert.equal(getDeviceAgentLostUnavailableReason("SOMETHING"), "other");
assert.equal(getDeviceAgentLostUnavailableReason(null), "other");

// ───────── 改留言 / 已找回 ─────────
{
  const current = { contactPhone: "02 9000 0000", message: "旧留言" };
  assert.deepEqual(buildDeviceAgentEditLostCaseRequest({ contactPhone: "02 9000 0000 ", message: " 旧留言" }, current), { ok: true, request: current, changed: false });
  assert.deepEqual(buildDeviceAgentEditLostCaseRequest({ contactPhone: "0412 345 678", message: "新留言" }, current), {
    ok: true,
    request: { contactPhone: "0412 345 678", message: "新留言" },
    changed: true,
  });
  assert.deepEqual(buildDeviceAgentEditLostCaseRequest({ contactPhone: "1", message: "" }, current), { ok: false, errors: ["phoneInvalid", "messageRequired"] });
  assert.deepEqual(buildDeviceAgentLostFoundRequest({ reasonCode: "FOUND", note: "  " }), { ok: true, request: { reasonCode: "FOUND", note: null } });
  assert.deepEqual(buildDeviceAgentLostFoundRequest({ reasonCode: "MISTAKEN", note: " 标错了 " }), { ok: true, request: { reasonCode: "MISTAKEN", note: "标错了" } });
  assert.deepEqual(buildDeviceAgentLostFoundRequest({ reasonCode: null, note: "长".repeat(201) }), { ok: false, errors: ["reasonRequired", "noteTooLong"] });

  // 强制结案：原因必填，还要再确认一次
  assert.deepEqual(buildDeviceAgentLostForceCloseRequest({ note: " 已吊销 ", acknowledged: true }), { ok: true, request: { note: "已吊销", acknowledged: true } });
  assert.deepEqual(buildDeviceAgentLostForceCloseRequest({ note: "  ", acknowledged: false }), { ok: false, errors: ["noteRequired", "acknowledgeRequired"] });
  assert.deepEqual(buildDeviceAgentLostForceCloseRequest({ note: "长".repeat(201), acknowledged: true }), { ok: false, errors: ["noteTooLong"] });
}

// ───────── 案件阶段与自动拍照 ─────────
assert.equal(getDeviceAgentLostPhase(detail()), "waiting");
assert.equal(getDeviceAgentLostPhase(detail({ pinAppliedAtUtc: minutesAgo(1) })), "pinSet");
assert.equal(getDeviceAgentLostPhase(detail({ pinAppliedAtUtc: minutesAgo(1), lockedAtUtc: minutesAgo(1) })), "locked");
assert.equal(getDeviceAgentLostPhase(detail({ status: "RELEASING", lockedAtUtc: minutesAgo(1) })), "releasing");
assert.equal(getDeviceAgentLostPhase(detail({ status: "CLOSED" })), "closed");
{
  const until = new Date(NOW + 3_600_000).toISOString();
  const state = (overrides: Record<string, unknown>) => getDeviceAgentLostAutoPhotoState(detail(overrides), NOW);
  assert.equal(state({}), "off", "标记时没勾");
  assert.equal(state({ autoPhoto: true, autoPhotoUntilUtc: until }), "active");
  assert.equal(state({ autoPhoto: true, autoPhotoUntilUtc: new Date(NOW).toISOString() }), "expired");
  assert.equal(state({ autoPhoto: true, autoPhotoUntilUtc: "not-a-date" }), "expired", "时间读不懂不能当成还在拍");
  assert.equal(state({ autoPhoto: false, autoPhotoUntilUtc: until }), "stopped");
  assert.equal(state({ status: "RELEASING", autoPhoto: true, autoPhotoUntilUtc: until }), "closed", "已点「已找回」不再拍");
  assert.deepEqual((["off", "active", "expired", "stopped", "closed"] as const).map(canExtendDeviceAgentLostAutoPhoto), [false, true, true, true, false]);
  assert.match(formatDeviceAgentLostAutoPhoto(detail({ autoPhoto: true, autoPhotoUntilUtc: until, lastAutoPhotoAtUtc: minutesAgo(30) }), zh, NOW), /^开着，.+ 自动停 · 最近一次 /);
  assert.equal(formatDeviceAgentLostAutoPhoto(detail(), zh, NOW), "没开");
}

// ───────── 列表：排序、筛选、标签、标红 ─────────
{
  const plain = device({ deviceId: "a" });
  const revoked = device({ deviceId: "b", revokedAtUtc: minutesAgo(5) });
  const releasing = device({ deviceId: "c", lostCase: caseRow({ status: "RELEASING", reconnectUnacknowledged: true }) });
  const lost = device({ deviceId: "d", lostCase: caseRow() });
  const alert = device({ deviceId: "e", lostCase: caseRow({ reconnectUnacknowledged: true }) });
  const revokedLost = device({ deviceId: "f", revokedAtUtc: minutesAgo(5), lostCase: caseRow() });
  const list = [plain, revoked, releasing, lost, alert, revokedLost];
  const order = (filter: "all" | "lost") =>
    filterDeviceAgentDevices(list, { filter, storeCode: null, serialKeyword: "" }, NOW).map((item) => item.deviceId);
  assert.deepEqual(order("all"), ["e", "d", "f", "c", "a", "b"], "重新联网没处理 > 丢失中（吊销了也算）> 等平板解除 > 其余 > 已吊销");
  assert.deepEqual(order("lost"), ["e", "d", "f", "c"]);
  assert.equal(countDeviceAgentListFilters(list, NOW).lost, 4);
  assert.equal(parseDeviceAgentListFilter("lost"), "lost");
  assert.equal(isDeviceAgentLostReconnectAlert(releasing), false, "已点「已找回」的不再提醒");

  assert.equal(getDeviceAgentLostCard(plain, zh, NOW), null);
  assert.deepEqual(getDeviceAgentLostCard(alert, zh, NOW), {
    tag: { tone: "danger", label: "丢失", icon: "map-marker-alert-outline" },
    line: "重新联网了（5 分钟前），还没人处理",
    alert: true,
  });
  assert.equal(getDeviceAgentLostCard(lost, zh, NOW)?.line, "最近联系 3 分钟前");
  assert.equal(getDeviceAgentLostCard(lost, zh, NOW)?.alert, false);
  assert.equal(getDeviceAgentLostCard(releasing, en, NOW)?.tag.label, "Ending lost mode");

  // 案件开着：重置锁屏密码不可用，且优先于「已经下达过」（「已找回」本身会下一条清密码指令）
  const pending = { commandId: 1, status: "Pending" };
  assert.equal(getDeviceAgentLockResetBlocker(device({ canResetLockPassword: true, lostCase: caseRow() })), "lostMode");
  assert.equal(getDeviceAgentLockResetBlocker(device({ lostCase: caseRow({ status: "RELEASING" }), latestLockResetCommand: pending })), "lostMode");
  assert.equal(getDeviceAgentLockResetBlocker(device({ latestLockResetCommand: pending })), "pending");
  for (const t of [zh, en]) assert.ok(t("lockReset.blocked.lostMode"));
}

// ───────── 丢失期间故意不进锁机（BLOCKED +「丢失模式中」）不是故障 ─────────
{
  const blocked = (detailText: string | null, overrides: Record<string, unknown> = {}) =>
    device({ lostCase: caseRow(), isDeviceOwner: true, kioskState: "BLOCKED", kioskNeedsAttention: true, kioskAttentionReason: "STATE", lastHeartbeat: { kiosk: { state: "BLOCKED", detail: detailText } }, ...overrides });
  const paused = blocked("丢失模式中");
  assert.equal(isDeviceAgentKioskPausedByLostMode(paused), true);
  assert.deepEqual(getDeviceAgentKioskTag(paused, zh), { tone: "muted", label: "丢失中，不锁机", icon: "lock-open-variant-outline" });
  assert.equal(getDeviceAgentDeviceStatus(paused, NOW), "healthy", "不算需处理");
  for (const detailText of ["收银 App 没装上", "丢失模式中，保留锁屏 PIN", null]) {
    const failed = blocked(detailText);
    assert.equal(getDeviceAgentKioskTag(failed, zh)?.tone, "danger", `${detailText}：别的原因锁不上照样标红`);
    assert.equal(getDeviceAgentDeviceStatus(failed, NOW), "attention");
  }
  assert.equal(isDeviceAgentKioskPausedByLostMode(blocked("丢失模式中", { kioskState: "FAILED" })), false, "只认 BLOCKED");
  // 与管家写的那一句逐字一致（改了要同步）
  const agentSource = readFileSync(resolve(here, "../../../../device-agent-android/app/src/main/java/com/hbweb/deviceagent/core/KioskState.kt"), "utf8");
  assert.ok(agentSource.includes('LOST_MODE_DETAIL = "丢失模式中"'));
  for (const t of [zh, en]) assert.ok(t("kiosk.lostPausedHint"));
}

// ───────── 操作后把案件写回设备行 ─────────
{
  const marked = applyDeviceAgentLostCase(device(), detail({ reconnectUnacknowledged: false }));
  assert.equal(marked.lostCase?.caseId, 42);
  assert.equal(marked.canMarkLost, false);
  assert.deepEqual(Object.keys(marked.lostCase ?? {}).sort(), Object.keys(device({ lostCase: caseRow() }).lostCase ?? {}).sort(), "只带摘要字段，留言、电话不进设备行");
  assert.equal(applyDeviceAgentLostCase(marked, detail({ status: "CLOSED" })).lostCase, null, "结案后设备行不再带案件");
}

// ───────── 平板执行情况：只认这个案件的上报 ─────────
{
  const agent = {
    state: "ACTIVE", caseId: 42, rev: 2, userUnlocked: true, pinApplied: true, pinError: null, lockInfoApplied: true, keyguardInLockTask: true,
    service: "RUNNING", intervalSeconds: 120, queued: 37, oldestQueuedAtUtc: minutesAgo(60), lastFixAtUtc: minutesAgo(2), pinCleared: null, reportedAtUtc: minutesAgo(1),
  };
  const describe = (overrides: Record<string, unknown>, agentOverrides: Record<string, unknown> | null = {}, row: DeviceAgentDevice = device(), t = zh) => {
    const model = describeDeviceAgentLostAgent(detail({ ...overrides, agent: agentOverrides && { ...agent, ...agentOverrides } }), row, t, NOW);
    return { ...model, value: (label: string) => model.rows.find((item) => item.label === label)?.value };
  };
  const normal = describe({ lockedAtUtc: minutesAgo(1) });
  assert.deepEqual(normal.warnings, []);
  assert.equal(normal.value("平板回报"), "1 分钟前");
  assert.equal(normal.value("解锁 PIN"), "已设上");
  assert.match(normal.value("锁屏") ?? "", /^已锁（/);
  assert.equal(normal.value("锁屏留言"), "已显示");
  assert.equal(normal.value("定位服务"), "正在运行 · 约每 2 分钟一次");
  assert.match(normal.value("待传位置") ?? "", /^37 条，最早 /);

  assert.deepEqual(describe({}, null).rows, [], "没回报过");
  assert.deepEqual(describe({}, { caseId: 41 }).rows, [], "上一个案件的上报不能当成这个案件的");
  assert.deepEqual(describe({}, { state: "NONE" }).rows, [], "平板还不知道自己丢了");
  assert.equal(isDeviceAgentLostReportCurrent(null, 42), false);

  assert.equal(describe({}, { pinApplied: false, pinError: "TOKEN_NOT_ACTIVE" }).value("解锁 PIN"), "没设上：重置令牌还没生效（要先有人用现有密码解锁一次）");
  assert.equal(describe({}, { pinApplied: false, pinError: "NEW_CODE" }).value("解锁 PIN"), "没设上：NEW_CODE", "不认识的原因原样显示");
  assert.equal(describe({}, { pinApplied: null }).value("解锁 PIN"), "还没设上");
  assert.equal(describe({}, {}).value("锁屏"), "还没锁上");
  assert.equal(describe({ rev: 3 }).value("锁屏留言"), "还是旧的，联网后更换", "平板上的版本比总部旧");
  assert.equal(describe({}, { lockInfoApplied: false }).value("锁屏留言"), "没显示上");
  assert.equal(describe({}, { service: "LOCATION_OFF" }).value("定位服务"), "平板的系统定位关着");
  assert.equal(describe({}, { service: "SOMETHING" }).value("定位服务"), "SOMETHING");
  assert.equal(describe({}, { queued: 0 }).value("待传位置"), "没有");
  assert.equal(describe({}, { service: "RUNNING", intervalSeconds: 30 }).value("定位服务"), "正在运行 · 约每 30 秒一次");
  {
    const notReturned = describe({ reasonCode: "NOT_RETURNED", trackLocation: false }, { service: "DISABLED" });
    assert.equal(notReturned.value("定位服务"), "不定位（员工未归还）");
    assert.equal(notReturned.value("最近定位"), undefined);
  }
  assert.equal(describe({}, { userUnlocked: false }).warnings.length, 1, "重启后没解锁要提醒");
  assert.equal(describe({}, { keyguardInLockTask: false }).warnings.length, 0, "没在锁机，锁屏不受影响");
  assert.equal(describe({}, { keyguardInLockTask: false }, device({ kioskState: "LOCKED" })).warnings.length, 1);
  assert.deepEqual(describe({ status: "RELEASING" }, { pinCleared: false, pinError: "REJECTED_BY_SYSTEM" }).warnings, ["平板没能清掉解锁 PIN（安卓系统拒绝了），会自己重试。"]);
  assert.deepEqual(describe({ status: "RELEASING" }, { pinCleared: false }).warnings, ["平板没能清掉解锁 PIN（原因不明），会自己重试。"]);
  // null 是「不适用」：没在锁机、这个案件不定位。不能显示成「否」或 0。
  {
    const unknown = describe({}, { keyguardInLockTask: null, intervalSeconds: null }, device({ kioskState: "LOCKED" }));
    assert.deepEqual(unknown.warnings, [], "keyguardInLockTask 为 null 不提示");
    assert.equal(unknown.value("定位服务"), "正在运行", "intervalSeconds 为 null 不写频率");
    assert.equal(unknown.rows.some((row) => /约每 0|null|否/.test(row.value)), false);
  }
  for (const t of [zh, en]) {
    for (const service of DEVICE_AGENT_LOST_SERVICE_STATES) describe({}, { service }, device(), t);
    for (const pinError of DEVICE_AGENT_LOST_PIN_ERRORS) describe({}, { pinApplied: false, pinError }, device(), t);
  }
}

// ───────── 时间线 ─────────
{
  const event = (eventType: string, detailText: string | null = null, actor: string | null = "sean") =>
    describeDeviceAgentLostEvent({ id: 1, eventType, actor, detail: detailText, atUtc: minutesAgo(10) }, zh);
  for (const t of [zh, en]) {
    for (const eventType of DEVICE_AGENT_LOST_EVENT_TYPES) describeDeviceAgentLostEvent({ id: 1, eventType, actor: "system", detail: null, atUtc: null }, t);
    for (const code of DEVICE_AGENT_LOST_PHOTO_SKIP_REASONS) {
      const text = describeDeviceAgentLostEvent({ id: 1, eventType: "AUTO_PHOTO_SKIPPED", actor: "system", detail: code, atUtc: null }, t).detail;
      assert.notEqual(text, code, `${code} 要翻成人话`);
    }
    for (const reason of DEVICE_AGENT_LOST_REASON_CODES) assert.ok(t(`lost.reasons.${reason}`));
    for (const reason of [...DEVICE_AGENT_LOST_UNAVAILABLE_REASONS, "other"]) assert.ok(t(`lost.unavailable.${reason}`));
  }
  assert.match(event("LOCKED", null, "device-agent").line, /^平板 · /);
  assert.match(event("NOTIFIED", null, "system").line, /^系统 · /);
  assert.match(event("PIN_VIEWED").line, /^sean · /);
  assert.equal(event("SOMETHING_NEW", "x").title, "SOMETHING_NEW", "不认识的事件按原文");
  assert.equal(event("AUTO_PHOTO_SKIPPED", "IN_STORE").detail, "平板在门店网络上");
  assert.equal(event("AUTO_PHOTO_SKIPPED", "UNAVAILABLE:NO_CAMERA").detail, "这台平板没有摄像头。", "沿用远程拍照的不可用原因");
  assert.equal(event("AUTO_PHOTO_SKIPPED", "UNAVAILABLE:WHATEVER").detail, "WHATEVER");
  assert.equal(event("PIN_FAILED", "NO_TOKEN").detail, "平板上没有重置令牌");
  assert.equal(event("FOUND", "MISTAKEN").detail, "误标");
  assert.equal(event("FOUND", "FOUND：在仓库：第二排").detail, "已找回：在仓库：第二排", "只按第一个冒号拆");
  assert.equal(event("EDITED", "  ").detail, null);
  // 主后台写给程序看的格式翻成人话；格式对不上按原文
  assert.equal(event("MARKED", "STOLEN").detail, "疑似被盗");
  assert.equal(event("MARKED", "OTHER：昨晚：关店后不见了；自动拍照 72 小时").detail, "其它：昨晚：关店后不见了 · 自动拍照 72 小时");
  assert.equal(event("EDITED", "电话：0412 345 678；留言：请联系；谢谢").detail, "电话：0412 345 678；留言：请联系；谢谢");
  assert.equal(event("RECONNECTED", "OFFLINE_MINUTES:95").detail, "断开了 95 分钟");
  assert.equal(event("RECONNECTED", "OFFLINE_MINUTES:x").detail, "OFFLINE_MINUTES:x");
  assert.equal(event("NOTIFIED", "device-agent.lost-reconnected:3").detail, "平板重新联网，发给 3 人");
  assert.equal(event("NOTIFIED", "device-agent.something:3").detail, "device-agent.something:3", "不认识的通知类型不拿去拼文案键");
  assert.match(event("AUTO_PHOTO_EXTENDED", "2026-12-10T01:00:00Z").detail ?? "", /^到 \S/);
  assert.equal(event("AUTO_PHOTO_EXTENDED", "later").detail, "later");
  for (const [eventType, text] of [["EDITED", "电话：1；留言：x"], ["RECONNECTED", "OFFLINE_MINUTES:1"], ["MARKED", "STOLEN；自动拍照 72 小时"], ["AUTO_PHOTO_EXTENDED", "2026-12-10T01:00:00Z"],
    ...DEVICE_AGENT_LOST_NOTIFIED_TYPES.map((type) => ["NOTIFIED", `device-agent.${type}:2`])]) {
    const english = describeDeviceAgentLostEvent({ id: 1, eventType, actor: "system", detail: text, atUtc: null }, en).detail ?? "";
    assert.ok(english && !/[\u4e00-\u9fff]/.test(english), `英文界面不该出现中文：${english}`);
  }
  assert.deepEqual(parseDeviceAgentLostEventDetail("LOCKED", "原文"), { kind: "text", text: "原文" });
}

// ───────── 自动拍的照片：下达人与理由不显示常量原文 ─────────
assert.equal(formatDeviceAgentPhotoRequester("lost-mode", zh), "系统（丢失模式）");
assert.equal(formatDeviceAgentPhotoRequester("sean", zh), "sean");
assert.equal(formatDeviceAgentPhotoRequester(null, zh), "—");
assert.equal(formatDeviceAgentPhotoReason("LOST_MODE_AUTO", zh), "丢失模式自动拍照");
assert.equal(formatDeviceAgentPhotoReason("OTHER", zh), "其它");
assert.equal(formatDeviceAgentPhotoReason("SOMETHING", zh), "SOMETHING");
assert.equal(formatDeviceAgentPhotoReason(null, zh), null);

// ───────── 解锁 PIN：30 秒清、隐藏 / 进后台 / 离开即清、晚到的结果丢掉 ─────────
function pinHarness() {
  const timers: { callback: () => void; delayMs: number; cleared: boolean }[] = [];
  const requests: { resolve: (value: DeviceAgentLostPin) => void; reject: (error: unknown) => void; signal: AbortSignal }[] = [];
  const states: DeviceAgentLostPinState[] = [];
  const viewer = createDeviceAgentLostPinViewer({
    fetchPin: (signal) => new Promise((resolvePin, reject) => requests.push({ resolve: resolvePin, reject, signal })),
    onChange: (state) => states.push(state),
    now: () => NOW,
    setTimer: (callback, delayMs) => {
      const timer = { callback, delayMs, cleared: false };
      timers.push(timer);
      return timer;
    },
    clearTimer: (handle) => {
      (handle as { cleared: boolean }).cleared = true;
    },
  });
  return { viewer, timers, requests, states };
}
const PIN: DeviceAgentLostPin = { pin: "48302917", pinAppliedAtUtc: null };

async function verifyPinViewer() {
  {
    const { viewer, timers, requests, states } = pinHarness();
    assert.equal(requests.length, 0, "不点不请求（每看一次主后台都记录）");
    const revealing = viewer.reveal();
    void viewer.reveal();
    assert.equal(requests.length, 1, "正在取时再点不重复请求");
    requests[0].resolve(PIN);
    await revealing;
    assert.deepEqual(viewer.getState(), { status: "visible", pin: "48302917", pinAppliedAtUtc: null, hideAtMs: NOW + 30_000 });
    assert.equal(timers[0].delayMs, 30_000);
    timers[0].callback();
    assert.deepEqual(viewer.getState(), { status: "hidden" }, "到时间清掉，状态里不留 PIN");
    assert.deepEqual(states.map((state) => state.status), ["loading", "visible", "hidden"]);
    const again = viewer.reveal();
    assert.equal(requests.length, 2, "再看一次重新请求，不用旧的");
    requests[1].resolve(PIN);
    await again;
    viewer.hide();
    assert.equal(timers[1].cleared, true);
    assert.deepEqual(viewer.getState(), { status: "hidden" }, "进后台 / 手动隐藏立刻清");
  }
  {
    // 取的途中进了后台：请求取消，晚到的 PIN 丢掉
    const { viewer, timers, requests } = pinHarness();
    const revealing = viewer.reveal();
    viewer.hide();
    assert.equal(requests[0].signal.aborted, true);
    requests[0].resolve(PIN);
    await revealing;
    assert.deepEqual(viewer.getState(), { status: "hidden" });
    assert.equal(timers.length, 0);
  }
  {
    // 途中离开页面：不再通知组件，也不留 PIN；之后点不动
    const { viewer, requests, states } = pinHarness();
    const revealing = viewer.reveal();
    viewer.dispose();
    requests[0].resolve(PIN);
    await revealing;
    assert.deepEqual(states.map((state) => state.status), ["loading"]);
    assert.deepEqual(viewer.getState(), { status: "hidden" });
    await viewer.reveal();
    assert.equal(requests.length, 1);
  }
  {
    // 显示中离开页面：计时器清掉、PIN 清掉
    const { viewer, timers, requests } = pinHarness();
    const revealing = viewer.reveal();
    requests[0].resolve(PIN);
    await revealing;
    viewer.dispose();
    assert.equal(timers[0].cleared, true);
    assert.equal(JSON.stringify(viewer.getState()).includes("48302917"), false);
  }
  {
    // 失败：留下错误给界面翻译；取消造成的失败不显示
    const { viewer, requests } = pinHarness();
    const failing = viewer.reveal();
    const error = new Error("DEVICE_AGENT_LOST_PIN_UNAVAILABLE");
    requests[0].reject(error);
    await failing;
    assert.deepEqual(viewer.getState(), { status: "failed", error });
    viewer.hide();
    assert.equal(viewer.getState().status, "failed", "没有 PIN 可清，错误提示留着");
    const cancelled = viewer.reveal();
    viewer.hide();
    requests[1].reject(new Error("canceled"));
    await cancelled;
    assert.equal(viewer.getState().status, "hidden");
  }
}

// ───────── 界面里写死的文案键都在（中英） ─────────
{
  const files = ["lost-section.tsx", "lost-mark-sheet.tsx", "lost-case-sheets.tsx", "lost-pin-sheet.tsx", "lost-form.tsx", "list-screen.tsx"];
  const keys = new Set(files.flatMap((file) => [...readFileSync(resolve(here, file), "utf8").matchAll(/"(?:deviceAgent:)?(lost\.[A-Za-z.]+)"/g)].map((match) => match[1])));
  assert.ok(keys.size > 60, `应扫到界面用到的键，实际 ${keys.size}`);
  for (const language of ["zh", "en"] as const) {
    for (const key of keys) {
      const value = key.split(".").reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], messages(language));
      assert.equal(typeof value, "string", `${language} 缺少文案 ${key}`);
    }
  }
}

void verifyPinViewer().then(
  () => console.log("device-agent lost-logic ok"),
  (error) => {
    console.error(error);
    process.exitCode = 1;
  },
);

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  formatDeviceAgentBatteryTemperature,
  getDeviceAgentBatteryCellState,
  getDeviceAgentBatteryFieldState,
  getDeviceAgentBatteryMaxSeverity,
  getDeviceAgentOpenBatteryAlerts,
  getDeviceAgentPlugSources,
  isDeviceAgentBatteryAbnormal,
  isDeviceAgentBatteryPlugged,
} from "./battery-logic";
import {
  buildDeviceAgentKioskOverrideRequest,
  buildDeviceAgentMapLinks,
  buildOsmMosaic,
  DEVICE_AGENT_KIOSK_OVERRIDE_MODES,
  DEVICE_AGENT_KIOSK_OVERRIDE_NOTE_MAX_LENGTH,
  countDeviceAgentListFilters,
  filterDeviceAgentDevices,
  getDeviceAgentConnectivity,
  getDeviceAgentErrorCode,
  buildDeviceAgentPhotoRequest,
  getDeviceAgentFindActionBlocker,
  getDeviceAgentLatestPhotoCommand,
  getDeviceAgentLockResetBlocker,
  getDeviceAgentMediaVolume,
  getDeviceAgentPhotoBlocker,
  getDeviceAgentPhotoCommandState,
  getDeviceAgentPhotoPrecheckBlocker,
  getDeviceAgentPhotoUnavailableReason,
  getDeviceAgentDeviceStatus,
  getDeviceAgentRegisterView,
  isDeviceAgentPhotoViewable,
  parseDeviceAgentPhotoResultDetail,
  sortDeviceAgentPhotos,
  isDeviceAgentKioskEngaged,
  isDeviceAgentKioskOverrideInactive,
  isDeviceAgentPolicyBehind,
  listDeviceAgentStoreCodes,
  normalizeDeviceAgentKioskChallenge,
  OSM_TILE_SIZE,
  parseDeviceAgentListFilter,
  pickOsmZoom,
  resolveDeviceAgentErrorKey,
} from "./logic";
import {
  DEVICE_AGENT_ERROR_KEYS,
  describeDeviceAgentPhotoState,
  formatDeviceAgentBatteryAlertType,
  formatDeviceAgentBatteryCode,
  formatDeviceAgentDateTime,
  formatDeviceAgentPlugType,
  getDeviceAgentBatteryAlertTag,
  getDeviceAgentBatteryLine,
  formatDeviceAgentKioskEffective,
  getDeviceAgentConnectivityTag,
  getDeviceAgentFindTag,
  getDeviceAgentKioskOverrideModeTag,
  getDeviceAgentKioskOverrideTag,
  getDeviceAgentKioskTag,
  getDeviceAgentRegisterCard,
  getDeviceAgentRegisterDetail,
} from "./presentation";
import type { DeviceAgentBatteryAlert, DeviceAgentBatteryCurrent, DeviceAgentCashierRegister, DeviceAgentCommand, DeviceAgentDevice, DeviceAgentHeartbeat, DeviceAgentHeartbeatMedia, DeviceAgentPhotoPrecheck } from "./types";

const NOW = Date.parse("2026-12-06T08:00:00Z");
const minutesAgo = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

function device(overrides: Partial<DeviceAgentDevice> = {}): DeviceAgentDevice {
  return {
    deviceId: "d",
    storeCode: "1042",
    serialNumber: "LNV-7Q2K",
    manufacturer: "Lenovo",
    model: "TB-X",
    androidRelease: "15",
    securityPatch: null,
    agentVersionCode: 4,
    agentVersionName: "0.1.3",
    isDeviceOwner: true,
    appliedPolicyVersion: 18,
    enrolledAtUtc: minutesAgo(600),
    lastHeartbeatAtUtc: minutesAgo(1),
    lastHeartbeat: null,
    revokedAtUtc: null,
    revokedBy: null,
    canResetLockPassword: false,
    latestLockResetCommand: null,
    kioskState: null,
    kioskNeedsAttention: false,
    kioskAttentionReason: null,
    kioskOverride: "follow",
    kioskOverrideNote: null,
    kioskOverrideChangedAtUtc: null,
    kioskOverrideChangedBy: null,
    kioskEffectiveLocked: false,
    kioskEffectiveSource: "store",
    findDeviceInScope: false,
    findDeviceReporting: false,
    canFindDevice: false,
    latestFindCommand: null,
    photoInScope: false,
    photoReporting: false,
    canTakePhoto: false,
    photoUnavailableReason: null,
    latestPhotoCommand: null,
    latestPhotoUploadedCount: 0,
    batteryReporting: false,
    batteryAlerts: [],
    batteryHealth: null,
    lostCase: null,
    canMarkLost: false,
    lostUnavailableReason: null,
    cashierRegister: null,
    ...overrides,
  };
}

function command(overrides: Partial<DeviceAgentCommand> = {}): DeviceAgentCommand {
  return {
    commandId: 9,
    type: "photo",
    status: "Pending",
    requestedBy: "SeanPan",
    requestedAtUtc: minutesAgo(2),
    expiresAtUtc: minutesAgo(-28),
    deliveredAtUtc: null,
    finishedAtUtc: null,
    resultDetail: null,
    ...overrides,
  };
}

function heartbeat(overrides: Partial<DeviceAgentHeartbeat> = {}): DeviceAgentHeartbeat {
  return { apps: [], policyProblems: [], cashier: null, lockReset: null, kiosk: null, sound: null, wakeChannel: null, battery: null, ...overrides };
}

function batteryCurrent(overrides: Partial<DeviceAgentBatteryCurrent> = {}): DeviceAgentBatteryCurrent {
  return {
    atMs: Date.parse("2026-12-06T07:58:00Z"),
    level: 87,
    status: 2,
    plugged: 1,
    health: 2,
    temperatureDeciC: 345,
    voltageMv: 4310,
    technology: "Li-poly",
    present: true,
    cycleCount: null,
    chargingState: null,
    capacityLevel: null,
    chargeCounterUah: null,
    currentNowUa: null,
    thermalStatus: 0,
    skinTemperatureC: null,
    stateOfHealthPercent: null,
    ...overrides,
  };
}

function alert(id: number, overrides: Partial<DeviceAgentBatteryAlert> = {}): DeviceAgentBatteryAlert {
  return {
    id,
    alertType: "OVERHEAT",
    severity: 1,
    openedAtUtc: minutesAgo(60),
    lastSeenAtUtc: minutesAgo(5),
    closedAtUtc: null,
    detail: null,
    ...overrides,
  };
}

// 假的 t：返回「键 + 参数」，方便断言用了哪个文案键。
const t = (key: string, options?: Record<string, unknown>) => (options ? `${key}${JSON.stringify(options)}` : key);

// ───────── 在线判定：20 分钟内在线；离线 1 小时内灰、超过 1 小时黄 ─────────
assert.equal(getDeviceAgentConnectivity(device({ lastHeartbeatAtUtc: minutesAgo(19) }), NOW), "online");
assert.equal(getDeviceAgentConnectivity(device({ lastHeartbeatAtUtc: minutesAgo(30) }), NOW), "offline");
assert.equal(getDeviceAgentConnectivity(device({ lastHeartbeatAtUtc: minutesAgo(61) }), NOW), "offlineLong");
assert.equal(getDeviceAgentConnectivity(device({ lastHeartbeatAtUtc: null }), NOW), "neverReported");
assert.equal(getDeviceAgentConnectivity(device({ revokedAtUtc: minutesAgo(5) }), NOW), "revoked");
assert.equal(getDeviceAgentConnectivityTag(device({ lastHeartbeatAtUtc: minutesAgo(30) }), t, NOW).tone, "muted");
assert.equal(getDeviceAgentConnectivityTag(device({ lastHeartbeatAtUtc: minutesAgo(180) }), t, NOW).tone, "warn", "离线超过 1 小时标黄");
assert.equal(getDeviceAgentConnectivityTag(device(), t, NOW).tone, "ok");
assert.equal(
  getDeviceAgentConnectivityTag(device({ lastHeartbeatAtUtc: minutesAgo(180) }), t, NOW).label,
  'deviceAgent:connectivity.offline{"age":"deviceAgent:age.hours{\\"count\\":3}"}',
);

// ───────── 计数与筛选 ─────────
{
  const list = [
    device({ deviceId: "online-locked", kioskState: "LOCKED" }),
    device({ deviceId: "offline", storeCode: "1013", lastHeartbeatAtUtc: minutesAgo(180), serialNumber: "SMS-R52X" }),
    device({ deviceId: "never", storeCode: "1013", lastHeartbeatAtUtc: null, kioskState: "MAINTENANCE" }),
    device({ deviceId: "revoked", revokedAtUtc: minutesAgo(60), kioskState: "LOCKED" }),
  ];
  assert.deepEqual(countDeviceAgentListFilters(list, NOW), { all: 4, lost: 0, online: 1, offline: 2, locked: 2, battery: 0 });
  assert.equal(isDeviceAgentKioskEngaged(list[3]), false, "已吊销的锁机状态是旧的，不算锁机中");
  assert.deepEqual(
    filterDeviceAgentDevices(list, { filter: "all", storeCode: null, keyword: "" }, NOW).map((item) => item.deviceId),
    ["online-locked", "offline", "never", "revoked"],
  );
  assert.deepEqual(
    filterDeviceAgentDevices([list[3], list[0]], { filter: "all", storeCode: null, keyword: "" }, NOW).map((item) => item.deviceId),
    ["online-locked", "revoked"],
    "已吊销的沉到最后",
  );
  assert.deepEqual(
    filterDeviceAgentDevices(list, { filter: "offline", storeCode: "1013", keyword: "" }, NOW).map((item) => item.deviceId),
    ["offline", "never"],
  );
  assert.deepEqual(
    filterDeviceAgentDevices(list, { filter: "all", storeCode: null, keyword: " sms-R5 " }, NOW).map((item) => item.deviceId),
    ["offline"],
    "序列号搜索忽略大小写与空白",
  );
  assert.deepEqual(listDeviceAgentStoreCodes([device({ storeCode: "1042" }), device({ storeCode: "201" }), device({ storeCode: "1042" })]), ["201", "1042"]);
}

// ───────── 电池：插电位掩码、格式、卡片一行与告警标签 ─────────
{
  assert.deepEqual(getDeviceAgentPlugSources(0), [], "0 = 没插电");
  assert.deepEqual(getDeviceAgentPlugSources(1 | 4), ["ac", "wireless"]);
  assert.deepEqual(getDeviceAgentPlugSources(16 | 2), ["usb", "other"], "认不出的位归成 other");
  assert.equal(getDeviceAgentPlugSources(-1), null);
  assert.equal(getDeviceAgentPlugSources(1.5), null);
  assert.equal(isDeviceAgentBatteryPlugged(null), null, "读不到不能当没插电");
  assert.equal(formatDeviceAgentBatteryTemperature(345), "34.5 ℃");
  assert.equal(formatDeviceAgentPlugType(2 | 8, t), "deviceAgent:battery.plugSource.usb + deviceAgent:battery.plugSource.dock");
  assert.equal(formatDeviceAgentPlugType(0, t), "deviceAgent:battery.plugSource.none");
  assert.equal(formatDeviceAgentPlugType(null, t), null);
  assert.equal(formatDeviceAgentBatteryCode("health", 3, t), "deviceAgent:battery.values.health.3");
  assert.equal(formatDeviceAgentBatteryCode("health", 99, t), 'deviceAgent:battery.unknownCode{"value":99}', "认不出的数字不当文案键用");
  assert.equal(formatDeviceAgentBatteryAlertType("OVERHEAT", t), "deviceAgent:battery.alertType.OVERHEAT");
  assert.equal(formatDeviceAgentBatteryAlertType("NEW_TYPE", t), "NEW_TYPE", "新类型按原文显示");

  // 卡片一行：从未上报 / 已吊销不显示；管家过旧、读不懂灰字；有数据「87% · 插电 · 34.5 ℃」
  assert.equal(getDeviceAgentBatteryCellState(device({ lastHeartbeatAtUtc: null })), "neverReported");
  assert.equal(getDeviceAgentBatteryLine(device({ lastHeartbeatAtUtc: null }), t), null);
  assert.equal(getDeviceAgentBatteryCellState(device({ lastHeartbeat: heartbeat() })), "notReporting");
  assert.deepEqual(getDeviceAgentBatteryLine(device({ lastHeartbeat: heartbeat() }), t), {
    text: "deviceAgent:battery.notReported",
    icon: "battery-unknown",
    muted: true,
  });
  assert.equal(
    getDeviceAgentBatteryCellState(device({ batteryReporting: true, lastHeartbeat: heartbeat({ battery: { current: null, unavailable: {} } }) })),
    "unreadable",
  );
  const withBattery = device({ batteryReporting: true, lastHeartbeat: heartbeat({ battery: { current: batteryCurrent(), unavailable: {} } }) });
  assert.equal(getDeviceAgentBatteryCellState(withBattery), "ok");
  assert.deepEqual(getDeviceAgentBatteryLine(withBattery, t), {
    text: "87% · deviceAgent:battery.plugged.yes · 34.5 ℃",
    icon: "battery-charging-outline",
    muted: false,
  });
  assert.equal(
    getDeviceAgentBatteryLine(device({ lastHeartbeat: heartbeat({ battery: { current: batteryCurrent({ plugged: 0, temperatureDeciC: null }), unavailable: {} } }) }), t)?.text,
    "87% · deviceAgent:battery.plugged.no",
    "读不到的段跳过；主后台没带 batteryReporting 但心跳里有数据照样显示",
  );
  assert.equal(getDeviceAgentBatteryLine(device({ ...withBattery, revokedAtUtc: minutesAgo(1) }), t), null, "已吊销不显示电池");

  // 逐项：有值优先；没值看原因，没写原因按「本机型不提供」
  const battery = { current: batteryCurrent({ cycleCount: 12 }), unavailable: { cycleCount: "UNSUPPORTED_SDK" as const, chargingState: "PERMISSION_DENIED" as const } };
  assert.deepEqual(getDeviceAgentBatteryFieldState(battery, "cycleCount"), { kind: "value", value: 12 });
  assert.deepEqual(getDeviceAgentBatteryFieldState(battery, "chargingState"), { kind: "unavailable", reason: "PERMISSION_DENIED" });
  assert.deepEqual(getDeviceAgentBatteryFieldState(battery, "voltageMv"), { kind: "value", value: 4310 });
  assert.deepEqual(getDeviceAgentBatteryFieldState(battery, "skinTemperatureC"), { kind: "unavailable", reason: "NOT_REPORTED" });

  // 告警：只取未结的，级别降序、开始时间降序；标签取最严重的一条，多条写「+N」
  const alerts = [
    alert(1, { alertType: "CHRONIC_HEAT", severity: 1, openedAtUtc: minutesAgo(600) }),
    alert(2, { alertType: "PLUGGED_DRAIN", severity: 2, openedAtUtc: minutesAgo(30) }),
    alert(3, { alertType: "OVERHEAT", severity: 2, openedAtUtc: minutesAgo(10) }),
    alert(4, { alertType: "LOW_BATTERY", severity: 2, closedAtUtc: minutesAgo(1) }),
  ];
  const alerting = device({ batteryAlerts: alerts });
  assert.deepEqual(getDeviceAgentOpenBatteryAlerts(alerting).map((item) => item.id), [3, 2, 1]);
  assert.equal(getDeviceAgentBatteryMaxSeverity(alerting), 2);
  assert.equal(getDeviceAgentBatteryMaxSeverity(device()), 0);
  assert.deepEqual(getDeviceAgentBatteryAlertTag(alerting, t), {
    tone: "danger",
    label: "deviceAgent:battery.alertType.OVERHEAT +2",
    icon: "battery-alert-variant-outline",
  });
  assert.deepEqual(getDeviceAgentBatteryAlertTag(device({ batteryAlerts: [alert(9, { alertType: "CHRONIC_HEAT" })] }), t), {
    tone: "warn",
    label: "deviceAgent:battery.alertType.CHRONIC_HEAT",
    icon: "battery-alert-variant-outline",
  }, "只有一条：不写 +N；关注级橙色");
  assert.equal(getDeviceAgentBatteryAlertTag(device(), t), null);
  assert.equal(getDeviceAgentBatteryAlertTag(device({ batteryAlerts: alerts, revokedAtUtc: minutesAgo(1) }), t), null);
  assert.equal(isDeviceAgentBatteryAbnormal(device({ batteryAlerts: [alerts[3]] })), false, "只有已结案的不算异常");
  assert.equal(isDeviceAgentBatteryAbnormal(device({ batteryAlerts: alerts, revokedAtUtc: minutesAgo(1) })), false, "已吊销的不算");

  // 「电池异常」筛选：计数、按最高级别排序（告警在前），与门店 / 序列号筛选叠加
  const list = [
    device({ deviceId: "healthy" }),
    device({ deviceId: "watch", batteryAlerts: [alert(11, { severity: 1 })] }),
    device({ deviceId: "alert", storeCode: "1013", batteryAlerts: [alert(12, { severity: 2 })] }),
    device({ deviceId: "watch-2", batteryAlerts: [alert(13, { severity: 1 })] }),
    device({ deviceId: "revoked", revokedAtUtc: minutesAgo(5), batteryAlerts: [alert(14, { severity: 2 })] }),
  ];
  assert.equal(countDeviceAgentListFilters(list, NOW).battery, 3);
  assert.deepEqual(
    filterDeviceAgentDevices(list, { filter: "battery", storeCode: null, keyword: "" }, NOW).map((item) => item.deviceId),
    ["alert", "watch", "watch-2"],
  );
  assert.deepEqual(
    filterDeviceAgentDevices(list, { filter: "battery", storeCode: "1042", keyword: "" }, NOW).map((item) => item.deviceId),
    ["watch", "watch-2"],
  );
  assert.equal(parseDeviceAgentListFilter("battery"), "battery");
  assert.equal(parseDeviceAgentListFilter("locked"), "locked");
  assert.equal(parseDeviceAgentListFilter("BATTERY"), null);
  assert.equal(parseDeviceAgentListFilter(""), null);
  assert.equal(parseDeviceAgentListFilter(undefined), null);
}

// ───────── 收银端 ─────────
{
  const register = (overrides: Partial<DeviceAgentCashierRegister> = {}): DeviceAgentCashierRegister => ({
    deviceCode: "POS_1042_0713", state: "OK", needsAttention: false, storeCode: "1042", online: false, lastSeenAtUtc: null, reportedAtUtc: null,
    installedAppVersionCode: 22, minimumAppVersionCode: 22, ...overrides,
  });
  const view = (overrides: Partial<DeviceAgentCashierRegister>) => getDeviceAgentRegisterView(device({ cashierRegister: register(overrides) }));

  assert.equal(getDeviceAgentRegisterView(device()), null, "旧版主后台没有这一项");
  assert.equal(view({ state: "REVOKED", deviceCode: null }), null, "吊销前就没报过：没什么可说");
  assert.deepEqual(view({ online: true }), { deviceCode: "POS_1042_0713", linkable: true, tone: "online", textKey: "ONLINE" });
  assert.equal(view({ lastSeenAtUtc: minutesAgo(180) })?.textKey, "OFFLINE");
  assert.deepEqual([view({})?.textKey, view({})?.tone], ["NEVER_ONLINE", "muted"]);
  assert.deepEqual([view({ state: "DISABLED", needsAttention: true })?.tone, view({ state: "DISABLED", needsAttention: true })?.linkable], ["warning", true]);
  assert.equal(view({ state: "SUPERSEDED" })?.tone, "warning", "不算需处理，但要看得出这条是旧的");
  assert.equal(view({ state: "UNKNOWN" })?.tone, "muted", "查不到不等于有问题");
  assert.equal(view({ state: "NOT_REGISTERED", needsAttention: true })?.linkable, false, "登记表里没有，点进去是空的");
  assert.equal(view({ state: "REVOKED" })?.linkable, false);
  assert.equal(view({ state: "NOT_REPORTED", deviceCode: null })?.linkable, false);

  // 需处理：只看主后台的判断；失联、已吊销仍然优先
  const bad = register({ state: "STORE_MISMATCH", needsAttention: true });
  assert.equal(getDeviceAgentDeviceStatus(device({ cashierRegister: register() }), NOW), "healthy");
  assert.equal(getDeviceAgentDeviceStatus(device({ cashierRegister: bad }), NOW), "attention");
  assert.equal(getDeviceAgentDeviceStatus(device({ cashierRegister: register({ state: "SUPERSEDED" }) }), NOW), "healthy");
  assert.equal(getDeviceAgentDeviceStatus(device({ cashierRegister: bad, lastHeartbeatAtUtc: minutesAgo(60 * 25) }), NOW), "stale");

  // 搜索：收银端 ID 或序列号，忽略大小写与空白；没有 ID 的不误中
  const list = [device({ deviceId: "with-id", cashierRegister: register() }), device({ deviceId: "no-id", cashierRegister: register({ deviceCode: null, state: "NOT_REPORTED" }) }), device({ deviceId: "old" })];
  const search = (keyword: string) => filterDeviceAgentDevices(list, { filter: "all", storeCode: null, keyword }, NOW).map((item) => item.deviceId);
  assert.deepEqual(search(" pos_1042 _0713"), ["with-id"]);
  assert.deepEqual(search("0713"), ["with-id"]);
  assert.deepEqual(search("7q2k"), ["with-id", "no-id", "old"]);

  // 文案：每种状态的短句、整句中英文都有，占位都填得上
  const cardKeys = ["ONLINE", "OFFLINE", "NEVER_ONLINE", "STORE_MISMATCH", "DISABLED", "LOCKED", "PENDING", "NOT_REGISTERED", "SUPERSEDED", "UNKNOWN", "REVOKED"];
  const detailKeys = [...cardKeys, "NO_HEARTBEAT", "APP_MISSING", "APP_TOO_OLD", "NOT_REPORTED"];
  for (const language of ["zh", "en"]) {
    const messages = JSON.parse(readFileSync(new URL(`../../locales/${language}/screens/deviceAgent.json`, import.meta.url), "utf8")).register;
    assert.deepEqual(Object.keys(messages.card).sort(), [...cardKeys].sort(), language);
    assert.deepEqual(Object.keys(messages.detail).sort(), [...detailKeys].sort(), language);
    const placeholders = new Set([...JSON.stringify(messages).matchAll(/\{\{(\w+)\}\}/g)].map((match) => match[1]));
    assert.deepEqual([...placeholders].sort(), ["age", "deviceStore", "installed", "minimum", "registerStore", "time"], language);
  }
  assert.deepEqual(getDeviceAgentRegisterCard(device({ cashierRegister: register({ lastSeenAtUtc: minutesAgo(180) }) }), t, NOW), {
    deviceCode: "POS_1042_0713",
    tone: "muted",
    text: 'deviceAgent:register.card.OFFLINE{"age":"deviceAgent:age.hours{\\"count\\":3}"}',
  });
  assert.deepEqual(getDeviceAgentRegisterCard(device({ cashierRegister: register({ deviceCode: null, state: "APP_MISSING" }) }), t, NOW), {
    deviceCode: null,
    tone: "muted",
    text: "deviceAgent:register.notReported",
  });
  assert.equal(getDeviceAgentRegisterDetail(device({ cashierRegister: register() }), t, NOW)?.reportedAt, null, "没有上报时间就不写那一行");
  assert.match(getDeviceAgentRegisterDetail(device({ storeCode: "1028", cashierRegister: bad }), t, NOW)?.text ?? "", /"registerStore":"1042","deviceStore":"1028"/);
}

// ───────── 卡片标签 ─────────
assert.equal(getDeviceAgentKioskTag(device(), t), null, "没上报锁机状态");
assert.equal(getDeviceAgentKioskTag(device({ kioskState: "LOCKED" }), t)?.tone, "info");
assert.equal(getDeviceAgentKioskTag(device({ kioskState: "LOCKED", kioskNeedsAttention: true }), t)?.tone, "danger", "需处理一律红");
assert.equal(getDeviceAgentFindTag(device({ revokedAtUtc: minutesAgo(1) }), t), null);
assert.equal(getDeviceAgentFindTag(device(), t)?.label, "deviceAgent:card.findOff");
assert.equal(getDeviceAgentFindTag(device({ findDeviceInScope: true }), t)?.label, "deviceAgent:card.findWaiting");
assert.equal(
  getDeviceAgentFindTag(device({
    findDeviceInScope: true,
    findDeviceReporting: true,
    canFindDevice: true,
    lastHeartbeat: heartbeat({ wakeChannel: { state: "CONNECTED", lastOkAtMs: 1 } }),
  }), t)?.label,
  "deviceAgent:card.findInstant",
);
assert.equal(isDeviceAgentPolicyBehind(device({ appliedPolicyVersion: 17 }), 18), true);
assert.equal(isDeviceAgentPolicyBehind(device({ appliedPolicyVersion: 17, revokedAtUtc: minutesAgo(1) }), 18), false);
assert.equal(isDeviceAgentPolicyBehind(device({ appliedPolicyVersion: 18 }), null), false);

// ───────── 前置检查（照网页端） ─────────
assert.equal(getDeviceAgentLockResetBlocker(device()), "agentTooOld");
assert.equal(getDeviceAgentLockResetBlocker(device({ canResetLockPassword: true })), null);
assert.equal(getDeviceAgentFindActionBlocker(device(), "locate"), "unavailable");
assert.equal(
  getDeviceAgentFindActionBlocker(device({
    canFindDevice: true,
    latestFindCommand: { commandId: 1, type: "ring", status: "Pending", requestedBy: null, requestedAtUtc: null, expiresAtUtc: null, deliveredAtUtc: null, finishedAtUtc: null, resultDetail: null },
  }), "ring"),
  "pending",
);
assert.equal(normalizeDeviceAgentKioskChallenge(" abcd-2345 "), "ABCD2345");
assert.equal(normalizeDeviceAgentKioskChallenge("ABCD0345"), null, "口令字母表不含 0");

// ───────── 时间：今天只写时分 ─────────
{
  const now = new Date(2026, 11, 6, 18, 45);
  assert.equal(formatDeviceAgentDateTime(new Date(2026, 11, 6, 18, 42).getTime(), now), "18:42");
  assert.equal(formatDeviceAgentDateTime(new Date(2026, 11, 5, 9, 3).getTime(), now), "12-05 09:03");
  assert.equal(formatDeviceAgentDateTime(null, now), "—");
}

// ───────── OSM 瓦片拼图 ─────────
{
  assert.equal(pickOsmZoom(35), 17);
  assert.equal(pickOsmZoom(5000), 12);
  assert.equal(pickOsmZoom(null), 16);
  const mosaic = buildOsmMosaic({ latitude: -33.8688, longitude: 151.2093, accuracyMeters: 35, viewportWidth: 366, viewportHeight: 200 });
  assert.equal(mosaic.zoom, 17);
  assert.equal(mosaic.tiles.length, 9);
  assert.equal(mosaic.tileSize, OSM_TILE_SIZE);
  assert.ok(mosaic.tiles.every((tile) => tile.url.startsWith("https://tile.openstreetmap.org/17/")));
  // 定位点落在视口中心：中心瓦片（第 2 行第 2 列）覆盖视口中心。
  const center = mosaic.tiles[4];
  const centerX = 366 / 2 - mosaic.offsetLeft;
  const centerY = 200 / 2 - mosaic.offsetTop;
  assert.ok(centerX >= center.left && centerX < center.left + mosaic.tileSize);
  assert.ok(centerY >= center.top && centerY < center.top + mosaic.tileSize);
  // 3×3 拼图盖满视口
  assert.ok(mosaic.offsetLeft <= 0 && mosaic.offsetLeft + mosaic.tileSize * 3 >= 366);
  assert.ok(mosaic.offsetTop <= 0 && mosaic.offsetTop + mosaic.tileSize * 3 >= 200);
  assert.ok(mosaic.accuracyRadius > 20 && mosaic.accuracyRadius < 60, `35 米在 17 级约 47 像素，实际 ${mosaic.accuracyRadius}`);
  // 宽屏：瓦片放大到视口一半以上
  assert.ok(buildOsmMosaic({ latitude: 0, longitude: 0, accuracyMeters: null, viewportWidth: 800, viewportHeight: 200 }).tileSize >= 400);
  // 越过 180° 经线回绕
  const wrap = buildOsmMosaic({ latitude: 0, longitude: 179.9999, accuracyMeters: null, viewportWidth: 300, viewportHeight: 200, zoom: 2 });
  assert.ok(wrap.tiles.every((tile) => /\/2\/[0-3]\/\d+\.png$/.test(tile.url)));
}

// ───────── 地图 App 链接：只带坐标 ─────────
assert.deepEqual(buildDeviceAgentMapLinks("ios", -33.8688, 151.2093), {
  primary: "http://maps.apple.com/?ll=-33.868800,151.209300&q=-33.868800,151.209300",
  fallback: "https://www.google.com/maps/search/?api=1&query=-33.868800,151.209300",
});
assert.equal(buildDeviceAgentMapLinks("android", 1, 2).primary, "geo:1.000000,2.000000?q=1.000000,2.000000");

// ───────── 错误码：信封解包（error.code）与 HTTP 4xx（response.data.errorCode） ─────────
assert.equal(getDeviceAgentErrorCode({ code: "DEVICE_AGENT_COMMAND_PENDING" }), "DEVICE_AGENT_COMMAND_PENDING");
assert.equal(getDeviceAgentErrorCode({ code: "ERR_BAD_REQUEST", response: { data: { errorCode: "DEVICE_AGENT_DEVICE_REVOKED" } } }), "DEVICE_AGENT_DEVICE_REVOKED");
assert.equal(getDeviceAgentErrorCode(new Error("x")), null);
assert.equal(
  resolveDeviceAgentErrorKey({ code: "DEVICE_AGENT_FIND_DEVICE_UNAVAILABLE" }, "fallback", DEVICE_AGENT_ERROR_KEYS),
  "deviceAgent:errors.DEVICE_AGENT_FIND_DEVICE_UNAVAILABLE",
);
assert.equal(resolveDeviceAgentErrorKey({ code: "SOMETHING_ELSE" }, "fallback", DEVICE_AGENT_ERROR_KEYS), "fallback", "不透传服务端文案与错误码");

// ───────── 远程拍照：按钮前置检查（照网页端） ─────────
{
  const ready = device({ photoInScope: true, photoReporting: true, canTakePhoto: true });
  assert.equal(getDeviceAgentPhotoBlocker(ready), null);
  assert.equal(getDeviceAgentPhotoBlocker({ ...ready, revokedAtUtc: minutesAgo(1) }), "REVOKED", "已吊销优先");
  assert.equal(getDeviceAgentPhotoBlocker({ ...ready, latestPhotoCommand: command() }), "pending", "上一条还在等");
  assert.equal(
    getDeviceAgentPhotoBlocker({ ...ready, latestPhotoCommand: command({ status: "Done" }) }),
    null,
    "上一条已结束可以再拍",
  );
  assert.equal(getDeviceAgentPhotoBlocker(device({ photoUnavailableReason: "PERMISSION_NOT_GRANTED" })), "PERMISSION_NOT_GRANTED");
  assert.equal(getDeviceAgentPhotoBlocker(device()), "other", "旧版主后台不返回原因：按「现在不能拍」");
  assert.equal(getDeviceAgentPhotoBlocker(device({ photoUnavailableReason: "SOMETHING_NEW" })), "other", "认不出的原因不当文案键用");
  assert.equal(getDeviceAgentPhotoUnavailableReason("NOT_IN_SCOPE"), "NOT_IN_SCOPE");
  assert.equal(getDeviceAgentPhotoUnavailableReason(null), "other");
  // 最近一条拍照指令按类型收：不是 photo 的不认
  assert.equal(getDeviceAgentLatestPhotoCommand(device({ latestPhotoCommand: command({ type: "locate" }) })), null);
  assert.equal(getDeviceAgentPhotoBlocker({ ...ready, latestPhotoCommand: command({ type: "locate" }) }), null);
}

// ───────── 远程拍照：拍照前检查之后能不能提交 ─────────
{
  const precheck = (overrides: Partial<DeviceAgentPhotoPrecheck> = {}): DeviceAgentPhotoPrecheck => ({
    canTakePhoto: true,
    unavailableReason: null,
    quotaLimit: 3,
    quotaRemaining: 2,
    quotaNextSlotAtUtc: null,
    commandPending: false,
    network: "STORE",
    networkObservedAtUtc: null,
    ...overrides,
  });
  assert.equal(getDeviceAgentPhotoPrecheckBlocker(precheck()), null);
  assert.equal(getDeviceAgentPhotoPrecheckBlocker(precheck({ network: "AWAY" })), null, "不在门店只提醒，不拦");
  assert.equal(getDeviceAgentPhotoPrecheckBlocker(precheck({ quotaRemaining: 0 })), "quota");
  assert.equal(getDeviceAgentPhotoPrecheckBlocker(precheck({ commandPending: true, quotaRemaining: 0 })), "pending");
  assert.equal(
    getDeviceAgentPhotoPrecheckBlocker(precheck({ canTakePhoto: false, commandPending: true, quotaRemaining: 0 })),
    "unavailable",
  );
}

// ───────── 远程拍照：理由、说明、知情确认（与主后台同一口径） ─────────
{
  assert.deepEqual(buildDeviceAgentPhotoRequest({ reasonCode: null, reasonNote: "", acknowledged: false }), {
    ok: false,
    errors: ["reasonRequired", "acknowledgeRequired"],
  });
  assert.deepEqual(buildDeviceAgentPhotoRequest({ reasonCode: "NOT_FOUND_IN_STORE", reasonNote: "   ", acknowledged: true }), {
    ok: true,
    request: { reasonCode: "NOT_FOUND_IN_STORE", reasonNote: null, acknowledged: true },
  }, "不是「其它」时说明选填，没填提交 null");
  assert.deepEqual(buildDeviceAgentPhotoRequest({ reasonCode: "SUSPECTED_STOLEN", reasonNote: " 已报警 ", acknowledged: true }), {
    ok: true,
    request: { reasonCode: "SUSPECTED_STOLEN", reasonNote: "已报警", acknowledged: true },
  }, "选填的说明短也可以，去首尾空格后提交");
  assert.deepEqual(buildDeviceAgentPhotoRequest({ reasonCode: "SUSPECTED_STOLEN", reasonNote: "长".repeat(201), acknowledged: true }), {
    ok: false,
    errors: ["noteTooLong"],
  }, "任何时候最多 200 字");
  assert.deepEqual(
    buildDeviceAgentPhotoRequest({ reasonCode: "OTHER", reasonNote: "  一二三四五六七八九十 ", acknowledged: true }),
    { ok: true, request: { reasonCode: "OTHER", reasonNote: "一二三四五六七八九十", acknowledged: true } },
    "去首尾空格后正好 10 个字可以",
  );
  assert.deepEqual(buildDeviceAgentPhotoRequest({ reasonCode: "OTHER", reasonNote: "  一二三四五六七八九 ", acknowledged: true }), {
    ok: false,
    errors: ["noteTooShort"],
  }, "去首尾空格后不满 10 个字");
  assert.deepEqual(buildDeviceAgentPhotoRequest({ reasonCode: "OTHER", reasonNote: "长".repeat(201), acknowledged: true }), {
    ok: false,
    errors: ["noteTooLong"],
  });
  assert.equal(buildDeviceAgentPhotoRequest({ reasonCode: "OTHER", reasonNote: "长".repeat(200), acknowledged: true }).ok, true);
  assert.deepEqual(buildDeviceAgentPhotoRequest({ reasonCode: "SUSPECTED_STOLEN", reasonNote: "", acknowledged: false }), {
    ok: false,
    errors: ["acknowledgeRequired"],
  }, "没勾知情确认不能下");
  assert.deepEqual(
    buildDeviceAgentPhotoRequest({ reasonCode: "WHATEVER" as never, reasonNote: "", acknowledged: true }),
    { ok: false, errors: ["reasonRequired"] },
    "认不出的理由当没选",
  );
}

// ───────── 远程拍照：结果原文解析 ─────────
{
  assert.deepEqual(parseDeviceAgentPhotoResultDetail("front:OK back:OK"), {
    kind: "lenses",
    lenses: [{ lens: "front", status: "OK", dark: false }, { lens: "back", status: "OK", dark: false }],
  });
  assert.deepEqual(parseDeviceAgentPhotoResultDetail(" back:CAMERA_IN_USE  front:OK,dark "), {
    kind: "lenses",
    lenses: [{ lens: "front", status: "OK", dark: true }, { lens: "back", status: "CAMERA_IN_USE", dark: false }],
  }, "前摄排在前面");
  assert.deepEqual(parseDeviceAgentPhotoResultDetail("FGS_NOT_ALLOWED"), { kind: "code", code: "FGS_NOT_ALLOWED" });
  assert.equal(parseDeviceAgentPhotoResultDetail("front:OK front:OK"), null, "同一只镜头出现两次读不懂");
  assert.equal(parseDeviceAgentPhotoResultDetail("front:OK garbage"), null);
  assert.equal(parseDeviceAgentPhotoResultDetail("side:OK"), null);
  assert.equal(parseDeviceAgentPhotoResultDetail("   "), null);
  assert.equal(parseDeviceAgentPhotoResultDetail(null), null);
}

// ───────── 远程拍照：指令到哪一步 + 结论文案 ─────────
{
  const state = (overrides: Partial<DeviceAgentCommand>, uploaded: number) => getDeviceAgentPhotoCommandState(command(overrides), uploaded);
  const label = (overrides: Partial<DeviceAgentCommand>, uploaded: number) => describeDeviceAgentPhotoState(state(overrides, uploaded), t);

  assert.equal(state({}, 0).phase, "waiting");
  assert.equal(state({ deliveredAtUtc: minutesAgo(1) }, 0).phase, "delivered");

  // 已拍到 2 张：两张都传上来了
  const done = state({ status: "Done", resultDetail: "front:OK back:OK" }, 2);
  assert.equal(done.phase, "uploaded");
  assert.equal(done.capturedCount, 2);
  assert.deepEqual(describeDeviceAgentPhotoState(done, t), {
    tone: "ok",
    label: 'deviceAgent:photo.phase.uploaded{"count":2}',
    lines: [],
  });
  // 已拍到，等平板上传
  assert.equal(state({ status: "Done", resultDetail: "front:OK back:OK" }, 0).phase, "waitingUpload");
  assert.equal(label({ status: "Done", resultDetail: "front:OK back:OK" }, 0).label, "deviceAgent:photo.phase.waitingUpload");
  assert.equal(
    label({ status: "Done", resultDetail: "front:OK back:OK" }, 1).label,
    'deviceAgent:photo.phase.partialUpload{"uploaded":1,"captured":2}',
  );
  // 只拍到一张：一张到了就算齐；没拍到的那只镜头与黑图写在补充说明里
  const partial = label({ status: "Done", resultDetail: "front:OK,dark back:CAMERA_IN_USE" }, 1);
  assert.equal(partial.label, 'deviceAgent:photo.phase.uploaded{"count":1}');
  assert.deepEqual(partial.lines, [
    'deviceAgent:photo.missedLine{"lens":"deviceAgent:photo.lens.back","status":"deviceAgent:photo.lensStatus.CAMERA_IN_USE"}',
    'deviceAgent:photo.darkLine{"lenses":"deviceAgent:photo.lens.front"}',
  ]);
  assert.deepEqual(
    label({ status: "Done", resultDetail: "front:OK,dark back:OK,dark" }, 2).lines,
    ['deviceAgent:photo.darkLine{"lenses":"deviceAgent:photo.lens.frontdeviceAgent:photo.lensJoinerdeviceAgent:photo.lens.back"}'],
    "两张都暗：合成一行",
  );
  // 结果原文读不懂：有照片到了就算「已拍到」，原文照样显示
  const odd = state({ status: "Done", resultDetail: "front=ok" }, 1);
  assert.equal(odd.phase, "uploaded");
  assert.equal(odd.capturedCount, null);
  assert.deepEqual(describeDeviceAgentPhotoState(odd, t).lines, ['deviceAgent:photo.rawLine{"detail":"front=ok"}']);
  assert.equal(state({ status: "Done", resultDetail: null }, 0).phase, "waitingUpload");

  // 拍照失败：整体原因码 / 每只镜头的原因 / 认不出的原文
  assert.deepEqual(label({ status: "Failed", resultDetail: "NOT_UNLOCKED" }, 0), {
    tone: "danger",
    label: 'deviceAgent:photo.phase.failed{"reason":"deviceAgent:photo.failure.NOT_UNLOCKED"}',
    lines: [],
  });
  {
    const lensLine = (lens: string, status: string) =>
      t("deviceAgent:photo.lensLine", { lens: t(`deviceAgent:photo.lens.${lens}`), status: t(`deviceAgent:photo.lensStatus.${status}`) });
    assert.equal(
      label({ status: "Failed", resultDetail: "front:CAMERA_IN_USE back:TIMEOUT" }, 0).label,
      t("deviceAgent:photo.phase.failed", {
        reason: `${lensLine("front", "CAMERA_IN_USE")}${t("deviceAgent:photo.listSeparator")}${lensLine("back", "TIMEOUT")}`,
      }),
      "两只镜头都失败：逐只写原因",
    );
  }
  assert.equal(
    label({ status: "Failed", resultDetail: "NEW_CODE" }, 0).label,
    'deviceAgent:photo.phase.failed{"reason":"NEW_CODE"}',
    "认不出的原因码按原文显示",
  );
  assert.equal(
    label({ status: "Failed", resultDetail: null }, 0).label,
    'deviceAgent:photo.phase.failed{"reason":"deviceAgent:photo.unknownReason"}',
  );
  assert.equal(state({ status: "Unsupported" }, 0).phase, "unsupported");
  assert.equal(state({ status: "Expired" }, 0).phase, "expired");
  assert.equal(label({ status: "Unknown", resultDetail: "RESULT_NOT_REPORTED" }, 0).tone, "warn");
  assert.deepEqual(label({ status: "Unknown", resultDetail: "RESULT_NOT_REPORTED" }, 0).lines, [
    'deviceAgent:photo.rawLine{"detail":"deviceAgent:photo.failure.RESULT_NOT_REPORTED"}',
  ]);
}

// ───────── 远程照片：能不能看、排序 ─────────
assert.equal(isDeviceAgentPhotoViewable({ state: "AVAILABLE" }), true);
assert.equal(isDeviceAgentPhotoViewable({ state: "DELETED" }), false);
assert.equal(isDeviceAgentPhotoViewable({ state: "UNKNOWN" }), false);
assert.deepEqual(
  sortDeviceAgentPhotos([{ lens: "side" }, { lens: "back" }, { lens: "front" }]).map((item) => item.lens),
  ["front", "back", "side"],
);

// ───────── 错误码：拍照的错误提示与网页端同在 errors.* ─────────
assert.equal(
  resolveDeviceAgentErrorKey({ code: "DEVICE_AGENT_PHOTO_QUOTA_EXCEEDED" }, "fallback", DEVICE_AGENT_ERROR_KEYS),
  "deviceAgent:errors.DEVICE_AGENT_PHOTO_QUOTA_EXCEEDED",
);
for (const code of ["DEVICE_AGENT_PHOTO_UNAVAILABLE", "DEVICE_AGENT_PHOTO_STORAGE_UNAVAILABLE", "DEVICE_AGENT_PHOTO_NOT_FOUND"]) {
  assert.equal(DEVICE_AGENT_ERROR_KEYS[code], `deviceAgent:errors.${code}`);
}
assert.equal(
  resolveDeviceAgentErrorKey(
    { code: "ERR_BAD_REQUEST", response: { data: { errorCode: "DEVICE_AGENT_COMMAND_PENDING" } } },
    "fallback",
    DEVICE_AGENT_ERROR_KEYS,
  ),
  "deviceAgent:errors.DEVICE_AGENT_COMMAND_PENDING",
);
assert.equal(
  resolveDeviceAgentErrorKey({ code: "DEVICE_AGENT_PHOTO_UNSUPPORTED" }, "fallback", DEVICE_AGENT_ERROR_KEYS),
  "fallback",
  "取到的不是 JPEG：按通用的加载失败",
);

// ───────── 本机锁机设置：总开关关着不起作用、标签、实际生效（与网页端同一口径） ─────────
{
  assert.deepEqual(DEVICE_AGENT_KIOSK_OVERRIDE_MODES, ["follow", "lock", "unlock"]);
  assert.equal(DEVICE_AGENT_KIOSK_OVERRIDE_NOTE_MAX_LENGTH, 200, "与主后台 MaxKioskOverrideNoteLength 一致");
  assert.equal(isDeviceAgentKioskOverrideInactive(device({ kioskOverride: "lock", kioskEffectiveSource: "policyOff" })), true);
  assert.equal(isDeviceAgentKioskOverrideInactive(device({ kioskOverride: "unlock", kioskEffectiveSource: "policyOff" })), true);
  assert.equal(isDeviceAgentKioskOverrideInactive(device({ kioskOverride: "follow", kioskEffectiveSource: "policyOff" })), false, "跟随策略谈不上本机设置不起作用");
  assert.equal(isDeviceAgentKioskOverrideInactive(device({ kioskOverride: "lock", kioskEffectiveLocked: true, kioskEffectiveSource: "device" })), false);

  // 列表卡片：只有强制锁机 / 强制不锁才在锁机状态旁标出来；已吊销不标；总开关关着时置灰
  assert.equal(getDeviceAgentKioskOverrideTag(device(), t), null, "跟随策略不标");
  assert.deepEqual(
    getDeviceAgentKioskOverrideTag(device({ kioskOverride: "lock", kioskEffectiveLocked: true, kioskEffectiveSource: "device" }), t),
    { tone: "info", label: "deviceAgent:kioskOverride.tag.lock", icon: "cellphone-cog" },
  );
  assert.equal(getDeviceAgentKioskOverrideTag(device({ kioskOverride: "unlock", kioskEffectiveSource: "device" }), t)?.tone, "warn", "强制不锁是例外，标黄");
  assert.equal(getDeviceAgentKioskOverrideTag(device({ kioskOverride: "lock", kioskEffectiveSource: "policyOff" }), t)?.tone, "muted", "总开关关着：不起作用，置灰");
  assert.equal(getDeviceAgentKioskOverrideTag(device({ kioskOverride: "lock", revokedAtUtc: minutesAgo(1) }), t), null, "已吊销不标");

  // 锁机页：当前设置的标签与「实际生效」一行
  assert.deepEqual(getDeviceAgentKioskOverrideModeTag(device(), t), {
    tone: "muted",
    label: "deviceAgent:kioskOverride.mode.follow",
    icon: "file-cog-outline",
  });
  assert.equal(getDeviceAgentKioskOverrideModeTag(device({ kioskOverride: "lock", kioskEffectiveSource: "device" }), t).tone, "info");
  assert.equal(getDeviceAgentKioskOverrideModeTag(device({ kioskOverride: "unlock", kioskEffectiveSource: "device" }), t).tone, "warn");
  assert.equal(getDeviceAgentKioskOverrideModeTag(device({ kioskOverride: "unlock", kioskEffectiveSource: "policyOff" }), t).tone, "muted");
  assert.equal(
    formatDeviceAgentKioskEffective(device({ kioskOverride: "lock", kioskEffectiveLocked: true, kioskEffectiveSource: "device" }), t),
    'deviceAgent:kioskOverride.effectiveLine{"value":"deviceAgent:kioskOverride.effectiveValue.locked","source":"deviceAgent:kioskOverride.source.device"}',
  );
  assert.equal(
    formatDeviceAgentKioskEffective(device({ kioskEffectiveSource: "policyOff" }), t),
    'deviceAgent:kioskOverride.effectiveLine{"value":"deviceAgent:kioskOverride.effectiveValue.unlocked","source":"deviceAgent:kioskOverride.source.policyOff"}',
  );
  assert.equal(isDeviceAgentKioskEngaged(device({ kioskOverride: "lock", kioskEffectiveLocked: true, kioskState: "OFF" })), false, "「锁机中」只看平板实际上报，不看总部要求");
}

// ───────── 本机锁机设置：保存前的改动判断与请求体（备注每次从空开始，与网页端同一口径） ─────────
{
  const current = { kioskOverride: "lock" as const, kioskOverrideNote: "测试机" };
  assert.deepEqual(
    buildDeviceAgentKioskOverrideRequest(current, { mode: "lock", note: "" }),
    { ok: true, request: { mode: "lock", note: null }, changed: false, modeChanged: false },
    "什么都没改不能保存：模式没换时空备注不算改动（免得误把现有备注清掉）",
  );
  assert.deepEqual(
    buildDeviceAgentKioskOverrideRequest(current, { mode: "lock", note: "  测试机 " }),
    { ok: true, request: { mode: "lock", note: "测试机" }, changed: false, modeChanged: false },
    "和现有备注一样（去首尾空格后）不算改动",
  );
  assert.deepEqual(
    buildDeviceAgentKioskOverrideRequest(current, { mode: "lock", note: " 屏幕坏了待修 " }),
    { ok: true, request: { mode: "lock", note: "屏幕坏了待修" }, changed: true, modeChanged: false },
    "只改备注也算改动",
  );
  assert.deepEqual(
    buildDeviceAgentKioskOverrideRequest(current, { mode: "follow", note: "   " }),
    { ok: true, request: { mode: "follow", note: null }, changed: true, modeChanged: true },
    "换了模式就算改动；备注空着提交 null（旧备注随之清掉）",
  );
  assert.deepEqual(buildDeviceAgentKioskOverrideRequest(current, { mode: "lock", note: "x".repeat(201) }), { ok: false, error: "noteTooLong" });
  assert.equal(buildDeviceAgentKioskOverrideRequest(current, { mode: "unlock", note: ` ${"x".repeat(200)} ` }).ok, true, "按去首尾空格后的长度算");
  assert.deepEqual(
    buildDeviceAgentKioskOverrideRequest({ kioskOverride: "follow", kioskOverrideNote: null }, { mode: "follow", note: "  " }),
    { ok: true, request: { mode: "follow", note: null }, changed: false, modeChanged: false },
    "默认状态打开面板直接保存：没有改动",
  );
}

// ───────── 错误码：本机锁机设置（保存失败可重试；吊销、找不到用通用提示） ─────────
for (const code of ["DEVICE_AGENT_KIOSK_OVERRIDE_SAVE_FAILED", "DEVICE_AGENT_DEVICE_REVOKED", "DEVICE_AGENT_DEVICE_NOT_FOUND", "DEVICE_AGENT_INVALID_REQUEST"]) {
  assert.equal(
    resolveDeviceAgentErrorKey({ code: "ERR_BAD_REQUEST", response: { data: { errorCode: code } } }, "deviceAgent:kioskOverride.failed", DEVICE_AGENT_ERROR_KEYS),
    `deviceAgent:errors.${code}`,
  );
}
assert.equal(
  resolveDeviceAgentErrorKey(new Error("Network Error"), "deviceAgent:kioskOverride.failed", DEVICE_AGENT_ERROR_KEYS),
  "deviceAgent:kioskOverride.failed",
  "没有错误码（断网等）回退到通用的保存失败",
);

// ───────── 媒体音量（收银提示音走这一路；与网页端同规则） ─────────
{
  const media = (overrides: Partial<DeviceAgentHeartbeatMedia> = {}) =>
    getDeviceAgentMediaVolume({
      dnd: "OFF",
      ringing: false,
      lastRing: null,
      media: { volume: 7, maxVolume: 15, muted: false, masterMuted: null, outputs: null, ...overrides },
    });
  assert.deepEqual(getDeviceAgentMediaVolume(null), { state: "notReported" });
  assert.deepEqual(getDeviceAgentMediaVolume({ dnd: "OFF", ringing: false, lastRing: null, media: null }), { state: "notReported" }, "旧版管家不报");
  assert.deepEqual(media(), { state: "audible", percent: 47 });
  assert.deepEqual(media({ volume: 0 }), { state: "silent" }, "音量调到 0");
  assert.deepEqual(media({ muted: true }), { state: "silent" }, "媒体静音");
  assert.deepEqual(media({ masterMuted: true }), { state: "silent" }, "整机静音");
  assert.deepEqual(media({ maxVolume: 0 }), { state: "notReported" }, "最大档不对，当没上报");
}

console.log("device-agent logic ok");

import assert from "node:assert/strict";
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
  buildDeviceAgentMapLinks,
  buildOsmMosaic,
  countDeviceAgentListFilters,
  filterDeviceAgentDevices,
  getDeviceAgentConnectivity,
  getDeviceAgentErrorCode,
  getDeviceAgentFindActionBlocker,
  getDeviceAgentLockResetBlocker,
  isDeviceAgentKioskEngaged,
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
  formatDeviceAgentBatteryAlertType,
  formatDeviceAgentBatteryCode,
  formatDeviceAgentDateTime,
  formatDeviceAgentPlugType,
  getDeviceAgentBatteryAlertTag,
  getDeviceAgentBatteryLine,
  getDeviceAgentConnectivityTag,
  getDeviceAgentFindTag,
  getDeviceAgentKioskTag,
} from "./presentation";
import type { DeviceAgentBatteryAlert, DeviceAgentBatteryCurrent, DeviceAgentDevice, DeviceAgentHeartbeat } from "./types";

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
    findDeviceInScope: false,
    findDeviceReporting: false,
    canFindDevice: false,
    latestFindCommand: null,
    batteryReporting: false,
    batteryAlerts: [],
    batteryHealth: null,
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
  assert.deepEqual(countDeviceAgentListFilters(list, NOW), { all: 4, online: 1, offline: 2, locked: 2, battery: 0 });
  assert.equal(isDeviceAgentKioskEngaged(list[3]), false, "已吊销的锁机状态是旧的，不算锁机中");
  assert.deepEqual(
    filterDeviceAgentDevices(list, { filter: "all", storeCode: null, serialKeyword: "" }, NOW).map((item) => item.deviceId),
    ["online-locked", "offline", "never", "revoked"],
  );
  assert.deepEqual(
    filterDeviceAgentDevices([list[3], list[0]], { filter: "all", storeCode: null, serialKeyword: "" }, NOW).map((item) => item.deviceId),
    ["online-locked", "revoked"],
    "已吊销的沉到最后",
  );
  assert.deepEqual(
    filterDeviceAgentDevices(list, { filter: "offline", storeCode: "1013", serialKeyword: "" }, NOW).map((item) => item.deviceId),
    ["offline", "never"],
  );
  assert.deepEqual(
    filterDeviceAgentDevices(list, { filter: "all", storeCode: null, serialKeyword: " sms-R5 " }, NOW).map((item) => item.deviceId),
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
    filterDeviceAgentDevices(list, { filter: "battery", storeCode: null, serialKeyword: "" }, NOW).map((item) => item.deviceId),
    ["alert", "watch", "watch-2"],
  );
  assert.deepEqual(
    filterDeviceAgentDevices(list, { filter: "battery", storeCode: "1042", serialKeyword: "" }, NOW).map((item) => item.deviceId),
    ["watch", "watch-2"],
  );
  assert.equal(parseDeviceAgentListFilter("battery"), "battery");
  assert.equal(parseDeviceAgentListFilter("locked"), "locked");
  assert.equal(parseDeviceAgentListFilter("BATTERY"), null);
  assert.equal(parseDeviceAgentListFilter(""), null);
  assert.equal(parseDeviceAgentListFilter(undefined), null);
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

console.log("device-agent logic ok");

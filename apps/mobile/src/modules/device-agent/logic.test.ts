import assert from "node:assert/strict";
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
  pickOsmZoom,
  resolveDeviceAgentErrorKey,
} from "./logic";
import {
  DEVICE_AGENT_ERROR_KEYS,
  formatDeviceAgentDateTime,
  getDeviceAgentConnectivityTag,
  getDeviceAgentFindTag,
  getDeviceAgentKioskTag,
} from "./presentation";
import type { DeviceAgentDevice } from "./types";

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
  assert.deepEqual(countDeviceAgentListFilters(list, NOW), { all: 4, online: 1, offline: 2, locked: 2 });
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
    lastHeartbeat: { apps: [], policyProblems: [], cashier: null, lockReset: null, kiosk: null, sound: null, wakeChannel: { state: "CONNECTED", lastOkAtMs: 1 } },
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

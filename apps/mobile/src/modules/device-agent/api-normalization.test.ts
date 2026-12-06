import assert from "node:assert/strict";
import {
  buildDeviceAgentDevicePath,
  clampDeviceAgentLocationDays,
  DEVICE_AGENT_DEFAULT_LOCATION_DAYS,
  normalizeDeviceAgentCommand,
  normalizeDeviceAgentDevice,
  normalizeDeviceAgentDevices,
  normalizeDeviceAgentLocationHistory,
  parseDeviceAgentKioskUnlockCode,
} from "./api";

// ───────── 设备行：白名单映射、缺字段给稳定默认值 ─────────
{
  const device = normalizeDeviceAgentDevice({
    deviceId: "d-1",
    storeCode: "1042",
    serialNumber: "LNV-7Q2K",
    manufacturer: "Lenovo",
    agentVersionCode: 4,
    agentVersionName: "0.1.3",
    isDeviceOwner: true,
    appliedPolicyVersion: 18,
    enrolledAtUtc: "2026-12-06T01:00:00Z",
    lastHeartbeatAtUtc: "2026-12-06T07:40:00Z",
    canResetLockPassword: true,
    kioskState: "LOCKED",
    kioskNeedsAttention: false,
    findDeviceInScope: true,
    findDeviceReporting: true,
    canFindDevice: true,
    lastHeartbeat: {
      apps: [
        { package: "com.hbweb.posipad", installedVersionCode: 21, targetVersionCode: 21, upgradeWindow: { startMinutes: 120, endMinutes: 300 } },
        { package: "", installedVersionCode: 1 }, // 没有包名的丢弃
      ],
      policyProblems: ["KIOSK_BLOCKED", 42],
      cashier: { storeCode: "1042", deviceCode: "0047" },
      lockReset: { tokenRegistered: true, tokenActive: true },
      kiosk: { state: "LOCKED", lastChange: { atMs: 1_765_000_000_000, reason: "POLICY" } },
      sound: { dnd: "OFF", ringing: false, lastRing: { startedAtMs: 1, endedAtMs: 2, endedBy: "TIMEOUT" } },
      wakeChannel: { state: "CONNECTED", lastOkAtMs: 3 },
      // 安全边界：心跳里的位置一节即使服务端漏删也不能进状态（看位置要 ViewLocation 走位置接口）。
      location: { latitude: -33.86, longitude: 151.2 },
    },
  });
  assert.equal(device.deviceId, "d-1");
  assert.equal(device.kioskState, "LOCKED");
  assert.equal(device.lastHeartbeat?.apps.length, 1);
  assert.deepEqual(device.lastHeartbeat?.apps[0].upgradeWindow, { startMinutes: 120, endMinutes: 300 });
  assert.deepEqual(device.lastHeartbeat?.policyProblems, ["KIOSK_BLOCKED"]);
  assert.deepEqual(device.lastHeartbeat?.cashier, { storeCode: "1042", deviceCode: "0047" });
  assert.equal(device.lastHeartbeat?.kiosk?.lastChangeReason, "POLICY");
  assert.equal(device.lastHeartbeat?.sound?.lastRing?.endedBy, "TIMEOUT");
  assert.equal(device.lastHeartbeat?.wakeChannel?.state, "CONNECTED");
  assert.equal("location" in (device.lastHeartbeat as object), false, "心跳的位置一节不进状态");

  const empty = normalizeDeviceAgentDevice({ deviceId: "d-2", kioskState: "HACKED", kioskAttentionReason: "WHATEVER" });
  assert.equal(empty.kioskState, null, "认不出的锁机状态当没有");
  assert.equal(empty.kioskAttentionReason, null);
  assert.equal(empty.lastHeartbeat, null);
  assert.equal(empty.canFindDevice, false, "旧版主后台不返回：按不能下指令处理");
  assert.equal(empty.findDeviceInScope, false);
  assert.equal(empty.canResetLockPassword, false);
  assert.equal(empty.storeCode, "");

  // 超长的不可信文本截断
  const long = normalizeDeviceAgentDevice({ deviceId: "d-3", model: "x".repeat(800) });
  assert.equal(long.model?.length, 501);

  assert.deepEqual(normalizeDeviceAgentDevices([{ deviceId: "" }, { deviceId: "a" }, null]).map((item) => item.deviceId), ["a"]);
  assert.deepEqual(normalizeDeviceAgentDevices({}), []);
}

// ───────── 指令：认不出的状态按「结果不明」，不能当完成 ─────────
{
  assert.equal(normalizeDeviceAgentCommand({ commandId: 1, status: "Done" })?.status, "Done");
  assert.equal(normalizeDeviceAgentCommand({ commandId: 1, status: "Weird" })?.status, "Unknown");
  assert.equal(normalizeDeviceAgentCommand({ status: "Done" }), null, "没有编号的不算指令");
  assert.equal(normalizeDeviceAgentCommand(null), null);
}

// ───────── 位置：坐标越界或只有一半的当没有；电量范围外丢弃 ─────────
{
  const history = normalizeDeviceAgentLocationHistory({
    deviceId: "d-1",
    items: [
      { id: 3, latitude: -33.86, longitude: 151.2, accuracyMeters: 35, batteryPercent: 82, charging: true, wifiSsid: "HB-1042", reason: "locate" },
      { id: 2, latitude: 95, longitude: 151.2, accuracyMeters: 20 },
      { id: 1, latitude: -33.86, longitude: null, batteryPercent: 140, errorCode: "NO_FIX" },
      { latitude: 1, longitude: 1 }, // 没有编号丢弃
    ],
  });
  assert.equal(history.items.length, 3);
  assert.deepEqual([history.items[0].latitude, history.items[0].longitude, history.items[0].accuracyMeters], [-33.86, 151.2, 35]);
  assert.deepEqual([history.items[1].latitude, history.items[1].longitude, history.items[1].accuracyMeters], [null, null, null]);
  assert.equal(history.items[2].latitude, null);
  assert.equal(history.items[2].batteryPercent, null);
  assert.equal(history.items[2].errorCode, "NO_FIX");
  assert.deepEqual(normalizeDeviceAgentLocationHistory(null).items, []);
}

// ───────── 天数、应答码、路径 ─────────
assert.equal(clampDeviceAgentLocationDays(0), 1);
assert.equal(clampDeviceAgentLocationDays(365), 90);
assert.equal(clampDeviceAgentLocationDays(Number.NaN), DEVICE_AGENT_DEFAULT_LOCATION_DAYS);
assert.equal(parseDeviceAgentKioskUnlockCode({ code: "48271936" }), "48271936");
assert.throws(() => parseDeviceAgentKioskUnlockCode({ code: "4827" }), "不是 8 位数字当失败，不能念给店员");
assert.throws(() => parseDeviceAgentKioskUnlockCode(null));
assert.equal(buildDeviceAgentDevicePath("a/b c"), "/device-agent/admin/devices/a%2Fb%20c");
assert.equal(buildDeviceAgentDevicePath("d-1", "stop-ring"), "/device-agent/admin/devices/d-1/stop-ring");

console.log("device-agent api-normalization ok");

import assert from "node:assert/strict";
import {
  buildDeviceAgentDevicePath,
  clampDeviceAgentLocationDays,
  DEVICE_AGENT_DEFAULT_LOCATION_DAYS,
  normalizeDeviceAgentBatteryAlerts,
  normalizeDeviceAgentBatteryHealth,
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
  assert.equal(empty.batteryReporting, false, "旧版主后台不返回电池字段：按没上报处理");
  assert.deepEqual(empty.batteryAlerts, []);
  assert.equal(empty.batteryHealth, null);

  // 超长的不可信文本截断
  const long = normalizeDeviceAgentDevice({ deviceId: "d-3", model: "x".repeat(800) });
  assert.equal(long.model?.length, 501);

  assert.deepEqual(normalizeDeviceAgentDevices([{ deviceId: "" }, { deviceId: "a" }, null]).map((item) => item.deviceId), ["a"]);
  assert.deepEqual(normalizeDeviceAgentDevices({}), []);
}

// ───────── 电池：心跳里的电池一节、未结告警、估算健康度 ─────────
{
  const device = normalizeDeviceAgentDevice({
    deviceId: "0f3c2a9b8d7e6f5a4b3c2d1e0f9a8b7c",
    batteryReporting: true,
    lastHeartbeat: {
      battery: {
        schema: 1,
        current: {
          atMs: 1_765_000_000_000,
          level: 87,
          status: 2,
          plugged: 1,
          health: 2,
          temperatureDeciC: 345,
          voltageMv: 4310,
          technology: "Li-poly",
          present: true,
          cycleCount: "12", // 不是数字当没有
          thermalStatus: 0,
          stateOfHealthPercent: 140, // 越界当没有
          currentNowUa: -1250000,
        },
        unavailable: {
          cycleCount: "UNSUPPORTED_SDK",
          chargingState: "PERMISSION_DENIED",
          skinTemperatureC: "SOMETHING_ELSE", // 认不出的原因丢掉
          level: "NOT_REPORTED", // 非能力类字段的原因丢掉
        },
        samples: [{ level: 1 }], // 白名单外的键不进状态
      },
    },
    batteryAlerts: [
      { id: 7, alertType: "OVERHEAT", severity: 2, openedAtUtc: "2026-12-06T07:00:00Z", lastSeenAtUtc: "2026-12-06T07:55:00Z", closedAtUtc: null, detail: "连续 2 个样本 ≥ 50 ℃" },
      { id: 8, alertType: "NEW_KIND", severity: 5, detail: "x".repeat(800) },
      { id: 9, alertType: "CHRONIC_HEAT", severity: 0 },
      { alertType: "OVERHEAT", severity: 2 }, // 没有编号丢弃
      { id: 10, alertType: "" }, // 没有类型丢弃
    ],
    batteryHealth: { estimatedCapacityMah: 9650, nominalCapacityMah: 10200, healthPercent: 95, statDate: "2026-12-05" },
  });
  assert.equal(device.batteryReporting, true);
  const battery = device.lastHeartbeat?.battery;
  assert.ok(battery?.current);
  assert.equal(battery.current.level, 87);
  assert.equal(battery.current.plugged, 1);
  assert.equal(battery.current.temperatureDeciC, 345);
  assert.equal(battery.current.cycleCount, null);
  assert.equal(battery.current.stateOfHealthPercent, null, "健康百分比越界当没有");
  assert.equal(battery.current.chargingState, null, "缺字段为 null");
  assert.equal(battery.current.currentNowUa, -1250000);
  assert.deepEqual(battery.unavailable, { cycleCount: "UNSUPPORTED_SDK", chargingState: "PERMISSION_DENIED" });
  assert.equal("samples" in (battery as object), false);
  assert.deepEqual(device.batteryAlerts.map((alert) => [alert.id, alert.alertType, alert.severity]), [
    [7, "OVERHEAT", 2],
    [8, "NEW_KIND", 2],
    [9, "CHRONIC_HEAT", 1],
  ], "比 2 大的级别按告警，其余按关注");
  assert.equal(device.batteryAlerts[0].detail, "连续 2 个样本 ≥ 50 ℃");
  assert.equal(device.batteryAlerts[1].detail?.length, 501, "证据原文超长截断");
  assert.equal(device.batteryAlerts[2].openedAtUtc, null);
  assert.deepEqual(device.batteryHealth, { estimatedCapacityMah: 9650, nominalCapacityMah: 10200, healthPercent: 95, statDate: "2026-12-05" });

  // 旧版管家：心跳里没有电池一节；电池一节不是对象当没有；读不懂的当前状态为 null
  assert.equal(normalizeDeviceAgentDevice({ deviceId: "a", lastHeartbeat: { apps: [] } }).lastHeartbeat?.battery, null);
  assert.equal(normalizeDeviceAgentDevice({ deviceId: "a", lastHeartbeat: { battery: [1] } }).lastHeartbeat?.battery, null);
  assert.deepEqual(normalizeDeviceAgentDevice({ deviceId: "a", lastHeartbeat: { battery: { current: "x" } } }).lastHeartbeat?.battery, {
    current: null,
    unavailable: {},
  });

  // 告警条数上限 50
  assert.equal(normalizeDeviceAgentBatteryAlerts(Array.from({ length: 80 }, (_, index) => ({ id: index, alertType: "OVERHEAT" }))).length, 50);
  assert.deepEqual(normalizeDeviceAgentBatteryAlerts("x"), []);

  // 估算健康度：没有正的估算容量整节当没有；标称 / 百分比 / 日期各自兜底
  assert.equal(normalizeDeviceAgentBatteryHealth(null), null);
  assert.equal(normalizeDeviceAgentBatteryHealth({ estimatedCapacityMah: 0, healthPercent: 90 }), null);
  assert.equal(normalizeDeviceAgentBatteryHealth({ estimatedCapacityMah: "9650" }), null);
  assert.deepEqual(normalizeDeviceAgentBatteryHealth({ estimatedCapacityMah: 9650, nominalCapacityMah: null, healthPercent: null, statDate: "2026-12-05" }), {
    estimatedCapacityMah: 9650,
    nominalCapacityMah: null,
    healthPercent: null,
    statDate: "2026-12-05",
  }, "对照表里没有这个机型：只有估算容量");
  assert.deepEqual(normalizeDeviceAgentBatteryHealth({ estimatedCapacityMah: 9650, nominalCapacityMah: -1, healthPercent: -3, statDate: "05/12/2026" }), {
    estimatedCapacityMah: 9650,
    nominalCapacityMah: null,
    healthPercent: null,
    statDate: null,
  });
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

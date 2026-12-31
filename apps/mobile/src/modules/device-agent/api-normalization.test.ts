import assert from "node:assert/strict";
import {
  buildDeviceAgentDevicePath,
  buildDeviceAgentLostCasePath,
  buildDeviceAgentPhotoPath,
  clampDeviceAgentLocationDays,
  clampDeviceAgentPhotoDays,
  DEVICE_AGENT_DEFAULT_LOCATION_DAYS,
  DEVICE_AGENT_DEFAULT_PHOTO_DAYS,
  normalizeDeviceAgentBatteryAlerts,
  normalizeDeviceAgentBatteryHealth,
  normalizeDeviceAgentCommand,
  normalizeDeviceAgentDevice,
  normalizeDeviceAgentDevices,
  normalizeDeviceAgentLocationHistory,
  normalizeDeviceAgentLostCase,
  normalizeDeviceAgentLostCaseDetail,
  normalizeDeviceAgentLostPrecheck,
  normalizeDeviceAgentLostTrack,
  normalizeDeviceAgentPhotoList,
  normalizeDeviceAgentPhotoPrecheck,
  parseDeviceAgentKioskUnlockCode,
  parseDeviceAgentLostPin,
  readDeviceAgentBinaryErrorCode,
  toDeviceAgentPhotoDataUri,
} from "./api";
import { normalizeDeviceAgentLostNotice } from "./lost-notice";
import { getDeviceAgentErrorCode } from "./logic";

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
      sound: {
        dnd: "OFF",
        ringing: false,
        lastRing: { startedAtMs: 1, endedAtMs: 2, endedBy: "TIMEOUT" },
        media: { volume: 0, maxVolume: 15, muted: "no", masterMuted: true, outputs: ["SPEAKER", 3], device: "x" },
      },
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
  assert.deepEqual(
    device.lastHeartbeat?.sound?.media,
    { volume: 0, maxVolume: 15, muted: null, masterMuted: true, outputs: ["SPEAKER"] },
    "音量 0 要保留；类型不对的归一成 null，多余字段不进状态",
  );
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

  // 收银端：旧版主后台不返回归 null；认不出的状态按「查不到」，ID 照常显示；多余字段不带进来
  const register = (value: unknown) => normalizeDeviceAgentDevice({ deviceId: "d-4", cashierRegister: value }).cashierRegister;
  assert.equal(register(undefined), null);
  assert.equal(register({ deviceCode: "POS_1042_0713" }), null);
  assert.deepEqual(register({ deviceCode: "POS_1042_0713", state: "BRAND_NEW", needsAttention: "yes", online: 1, hardwareId: "secret" }), {
    deviceCode: "POS_1042_0713", state: "UNKNOWN", needsAttention: false, storeCode: null, online: false,
    lastSeenAtUtc: null, reportedAtUtc: null, installedAppVersionCode: null, minimumAppVersionCode: null,
  });
  assert.deepEqual(register({
    deviceCode: "", state: "APP_TOO_OLD", storeCode: "", installedAppVersionCode: 20, minimumAppVersionCode: 22,
  }), {
    deviceCode: null, state: "APP_TOO_OLD", needsAttention: false, storeCode: null, online: false,
    lastSeenAtUtc: null, reportedAtUtc: null, installedAppVersionCode: 20, minimumAppVersionCode: 22,
  });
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

// ───────── 远程拍照：设备行新字段（旧版主后台没有这些字段时按不能拍处理） ─────────
{
  const device = normalizeDeviceAgentDevice({
    deviceId: "d-1",
    photoInScope: true,
    photoReporting: true,
    canTakePhoto: false,
    photoUnavailableReason: "PERMISSION_NOT_GRANTED",
    latestPhotoCommand: { commandId: 77, type: "photo", status: "Done", resultDetail: "front:OK back:CAMERA_IN_USE" },
    latestPhotoUploadedCount: 1,
    lastHeartbeat: {
      apps: [],
      // 心跳的相机一节只当能力信息，第 1 期员工 App 不展示：不进状态。
      camera: { permission: "GRANTED", lenses: { front: true, back: true }, lastCapture: { commandId: 1 } },
    },
  });
  assert.equal(device.photoInScope, true);
  assert.equal(device.photoReporting, true);
  assert.equal(device.canTakePhoto, false);
  assert.equal(device.photoUnavailableReason, "PERMISSION_NOT_GRANTED");
  assert.equal(device.latestPhotoCommand?.commandId, 77);
  assert.equal(device.latestPhotoCommand?.type, "photo");
  assert.equal(device.latestPhotoCommand?.resultDetail, "front:OK back:CAMERA_IN_USE");
  assert.equal(device.latestPhotoUploadedCount, 1);
  assert.equal("camera" in (device.lastHeartbeat as object), false);

  const legacy = normalizeDeviceAgentDevice({ deviceId: "d-2", canFindDevice: true });
  assert.equal(legacy.photoInScope, false, "旧版主后台：不在拍照范围");
  assert.equal(legacy.photoReporting, false);
  assert.equal(legacy.canTakePhoto, false, "旧版主后台：不能拍");
  assert.equal(legacy.photoUnavailableReason, null);
  assert.equal(legacy.latestPhotoCommand, null);
  assert.equal(legacy.latestPhotoUploadedCount, 0);

  const weird = normalizeDeviceAgentDevice({
    deviceId: "d-3",
    canTakePhoto: "true",
    latestPhotoUploadedCount: -1,
    photoUnavailableReason: "x".repeat(300),
  });
  assert.equal(weird.canTakePhoto, false, "只认明确的 true");
  assert.equal(weird.latestPhotoUploadedCount, 0, "负数当 0");
  assert.equal(weird.photoUnavailableReason?.length, 101, "原因码按短字段截断");
  assert.equal(normalizeDeviceAgentDevice({ deviceId: "d-4", latestPhotoUploadedCount: 1.5 }).latestPhotoUploadedCount, 0);
}

// ───────── 远程拍照：拍照前检查（缺项按「不能拍、次数用完」这种安全方向） ─────────
{
  assert.deepEqual(
    normalizeDeviceAgentPhotoPrecheck({
      canTakePhoto: true,
      unavailableReason: null,
      quotaLimit: 3,
      quotaRemaining: 2,
      quotaNextSlotAtUtc: "2026-12-07T01:00:00Z",
      commandPending: false,
      network: "AWAY",
      networkObservedAtUtc: "2026-12-06T10:00:00Z",
    }),
    {
      canTakePhoto: true,
      unavailableReason: null,
      quotaLimit: 3,
      quotaRemaining: 2,
      quotaNextSlotAtUtc: "2026-12-07T01:00:00Z",
      commandPending: false,
      network: "AWAY",
      networkObservedAtUtc: "2026-12-06T10:00:00Z",
    },
  );
  const empty = normalizeDeviceAgentPhotoPrecheck(null);
  assert.equal(empty.canTakePhoto, false);
  assert.equal(empty.quotaLimit, 3, "没给上限按 3 次显示");
  assert.equal(empty.quotaRemaining, 0, "没给剩余次数按用完");
  assert.equal(empty.network, "UNKNOWN");
  assert.equal(normalizeDeviceAgentPhotoPrecheck({ network: "HOME" }).network, "UNKNOWN", "认不出的结论不能当在门店");
  assert.equal(normalizeDeviceAgentPhotoPrecheck({ quotaLimit: 3, quotaRemaining: 9 }).quotaRemaining, 3, "剩余次数不超过上限");
  assert.equal(normalizeDeviceAgentPhotoPrecheck({ quotaRemaining: -2 }).quotaRemaining, 0);
  assert.equal(normalizeDeviceAgentPhotoPrecheck({ commandPending: 1 }).commandPending, false);
}

// ───────── 远程照片列表：编号不合法的照片丢弃，认不出的状态不能当可看 ─────────
{
  const list = normalizeDeviceAgentPhotoList({
    deviceId: "d-1",
    storeCode: "1042",
    retentionDays: 30,
    groups: [
      {
        commandId: 123,
        status: "Done",
        resultDetail: "front:OK back:OK",
        requestedBy: "SeanPan",
        requestedAtUtc: "2026-12-06T10:00:00Z",
        finishedAtUtc: "2026-12-06T10:00:12Z",
        expiresAtUtc: "2026-12-06T10:30:00Z",
        storeCode: "1042",
        reasonCode: "NOT_FOUND_IN_STORE",
        reasonNote: null,
        viewCount: 2,
        viewers: ["SeanPan", 42],
        photos: [
          {
            photoId: "3f2504e0-4f89-11d3-9a0c-0305e82c3301",
            commandId: 123,
            lens: "front",
            capturedAtUtc: "2026-12-06T10:00:05Z",
            receivedAtUtc: "2026-12-06T10:00:09Z",
            width: 1600,
            height: 1200,
            bytes: 234567,
            isDark: true,
            expiresAtUtc: "2027-01-05T10:00:09Z",
            held: false,
            state: "AVAILABLE",
          },
          { photoId: "../../policy", lens: "back", state: "AVAILABLE" },
          { photoId: "a1b2", lens: "back", state: "SHREDDED", held: true, heldBy: "Boss", holdReason: "已报警" },
          { photoId: "a1b3", lens: "back", state: "DELETED" },
        ],
      },
      { status: "Done" }, // 没有指令编号丢弃
      { commandId: 124, status: "Weird", photos: null },
    ],
  });
  assert.equal(list.deviceId, "d-1");
  assert.equal(list.retentionDays, 30);
  assert.equal(list.groups.length, 2);
  const [group, pending] = list.groups;
  assert.equal(group.reasonCode, "NOT_FOUND_IN_STORE");
  assert.deepEqual(group.viewers, ["SeanPan"]);
  assert.equal(group.viewCount, 2);
  assert.deepEqual(group.photos.map((photo) => photo.photoId), ["3f2504e0-4f89-11d3-9a0c-0305e82c3301", "a1b2"], "编号不合法的丢弃；一组最多 2 张");
  assert.equal(group.photos[0].isDark, true);
  assert.equal(group.photos[0].state, "AVAILABLE");
  assert.equal(group.photos[1].state, "UNKNOWN", "认不出的状态当不可查看");
  assert.equal(group.photos[1].commandId, 123, "照片没带指令编号时用所在组的");
  assert.equal(group.photos[1].held, true);
  assert.equal(group.photos[1].holdReason, "已报警");
  assert.equal(pending.status, "Unknown", "认不出的指令状态按结果不明");
  assert.deepEqual(pending.photos, []);
  assert.deepEqual(normalizeDeviceAgentPhotoList(null).groups, []);
  assert.equal(normalizeDeviceAgentPhotoList({ groups: Array.from({ length: 250 }, (_, index) => ({ commandId: index })) }).groups.length, 200);
}

// ───────── 远程照片：取图路径、天数、字节 → data: 地址 ─────────
{
  assert.equal(buildDeviceAgentDevicePath("d-1", "photo-precheck"), "/device-agent/admin/devices/d-1/photo-precheck");
  assert.equal(buildDeviceAgentDevicePath("d-1", "photo"), "/device-agent/admin/devices/d-1/photo");
  assert.equal(buildDeviceAgentDevicePath("d-1", "photos"), "/device-agent/admin/devices/d-1/photos");
  assert.equal(
    buildDeviceAgentPhotoPath("3f2504e0-4f89-11d3-9a0c-0305e82c3301"),
    "/device-agent/admin/photos/3f2504e0-4f89-11d3-9a0c-0305e82c3301",
  );
  assert.equal(buildDeviceAgentPhotoPath("../devices"), null, "编号不合法不发请求");
  assert.equal(buildDeviceAgentPhotoPath(""), null);
  assert.equal(clampDeviceAgentPhotoDays(0), 1);
  assert.equal(clampDeviceAgentPhotoDays(120), 90);
  assert.equal(clampDeviceAgentPhotoDays(Number.NaN), DEVICE_AGENT_DEFAULT_PHOTO_DAYS);
  assert.equal(DEVICE_AGENT_DEFAULT_PHOTO_DAYS, 30);

  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
  assert.equal(toDeviceAgentPhotoDataUri(jpeg.buffer), "data:image/jpeg;base64,/9j/4AAQ");
  assert.equal(toDeviceAgentPhotoDataUri(jpeg), "data:image/jpeg;base64,/9j/4AAQ", "Uint8Array 也认");
  assert.throws(() => toDeviceAgentPhotoDataUri(new Uint8Array([0x89, 0x50, 0x4e, 0x47]).buffer), /DEVICE_AGENT_PHOTO_UNSUPPORTED/, "不是 JPEG 不显示");
  assert.throws(() => toDeviceAgentPhotoDataUri("{}"), /DEVICE_AGENT_PHOTO_UNSUPPORTED/);
  const huge = new Uint8Array(2 * 1024 * 1024 + 1);
  huge.set([0xff, 0xd8, 0xff]);
  assert.throws(() => toDeviceAgentPhotoDataUri(huge.buffer), /DEVICE_AGENT_PHOTO_UNSUPPORTED/, "超大响应不进内存");
}

// ───────── 远程照片：二进制错误体里的错误码 ─────────
{
  const body = new TextEncoder().encode(JSON.stringify({ success: false, errorCode: "DEVICE_AGENT_PHOTO_NOT_FOUND", message: "照片已删除" }));
  assert.equal(readDeviceAgentBinaryErrorCode(body.buffer), "DEVICE_AGENT_PHOTO_NOT_FOUND", "中文提示里的字节不影响解析");
  assert.equal(readDeviceAgentBinaryErrorCode({ errorCode: "DEVICE_AGENT_PHOTO_STORAGE_UNAVAILABLE" }), "DEVICE_AGENT_PHOTO_STORAGE_UNAVAILABLE");
  assert.equal(readDeviceAgentBinaryErrorCode(new Uint8Array([0xff, 0xd8, 0xff]).buffer), null, "图片字节不是 JSON");
  assert.equal(readDeviceAgentBinaryErrorCode(new TextEncoder().encode('{"errorCode":"SOMETHING"}').buffer), null, "只认 DEVICE_AGENT_*");
  assert.equal(readDeviceAgentBinaryErrorCode(undefined), null);
  // 挪到 code 上后，通用的错误码解析能读到
  const error = Object.assign(new Error("DEVICE_AGENT_PHOTO_NOT_FOUND"), { code: "DEVICE_AGENT_PHOTO_NOT_FOUND" });
  assert.equal(getDeviceAgentErrorCode(error), "DEVICE_AGENT_PHOTO_NOT_FOUND");
}

// ───────── 本机锁机设置（设备级锁机）：设备行新字段；缺字段或认不出的按跟随策略、不锁、总开关关着 ─────────
{
  const device = normalizeDeviceAgentDevice({
    deviceId: "d-1",
    storeCode: "1042",
    kioskState: "LOCKED",
    kioskOverride: "lock",
    kioskOverrideNote: "单独锁这台测试机",
    kioskOverrideChangedAtUtc: "2026-12-06T10:00:00Z",
    kioskOverrideChangedBy: "SeanPan",
    kioskEffectiveLocked: true,
    kioskEffectiveSource: "device",
  });
  assert.equal(device.kioskOverride, "lock");
  assert.equal(device.kioskOverrideNote, "单独锁这台测试机");
  assert.equal(device.kioskOverrideChangedAtUtc, "2026-12-06T10:00:00Z");
  assert.equal(device.kioskOverrideChangedBy, "SeanPan");
  assert.equal(device.kioskEffectiveLocked, true);
  assert.equal(device.kioskEffectiveSource, "device");
  assert.equal(normalizeDeviceAgentDevice({ deviceId: "d", kioskOverride: "unlock", kioskEffectiveSource: "store" }).kioskOverride, "unlock");
  assert.equal(normalizeDeviceAgentDevice({ deviceId: "d", kioskEffectiveSource: "store" }).kioskEffectiveSource, "store");

  const legacy = normalizeDeviceAgentDevice({ deviceId: "d-2", kioskState: "LOCKED" });
  assert.equal(legacy.kioskOverride, "follow", "旧版主后台：按跟随策略");
  assert.equal(legacy.kioskOverrideNote, null);
  assert.equal(legacy.kioskOverrideChangedAtUtc, null);
  assert.equal(legacy.kioskOverrideChangedBy, null);
  assert.equal(legacy.kioskEffectiveLocked, false, "旧版主后台：按不要求锁机");
  assert.equal(legacy.kioskEffectiveSource, "policyOff", "与「不锁」一致，也与主后台 DTO 默认值一致");

  const weird = normalizeDeviceAgentDevice({
    deviceId: "d-3",
    kioskOverride: "LOCK_FOREVER",
    kioskEffectiveLocked: "true",
    kioskEffectiveSource: "somewhere",
    kioskOverrideNote: "   ",
    kioskOverrideChangedBy: "x".repeat(300),
  });
  assert.equal(weird.kioskOverride, "follow", "认不出的模式不能当成强制锁机 / 强制不锁");
  assert.equal(weird.kioskEffectiveLocked, false, "只认明确的 true");
  assert.equal(weird.kioskEffectiveSource, "policyOff");
  assert.equal(weird.kioskOverrideNote, null, "空白备注当没有");
  assert.equal(weird.kioskOverrideChangedBy?.length, 101, "修改人按短字段截断");
  assert.equal(normalizeDeviceAgentDevice({ deviceId: "d-4", kioskOverride: 1 }).kioskOverride, "follow");

  // 请求路径：PUT devices/{id}/kiosk-override（设备编号转义）
  assert.equal(buildDeviceAgentDevicePath("d-1", "kiosk-override"), "/device-agent/admin/devices/d-1/kiosk-override");
  assert.equal(buildDeviceAgentDevicePath("a/b", "kiosk-override"), "/device-agent/admin/devices/a%2Fb/kiosk-override");
}

// ───────── 丢失模式：设备行摘要、案件、检查、轨迹、PIN ─────────
{
  const row = normalizeDeviceAgentDevice({
    deviceId: "d-1",
    canMarkLost: false,
    lostUnavailableReason: "ALREADY_LOST",
    lostCase: {
      caseId: 42,
      status: "OPEN",
      reasonCode: "STOLEN",
      markedAtUtc: "2026-12-07T01:00:00Z",
      reconnectUnacknowledged: true,
      autoPhoto: true,
      autoPhotoUntilUtc: "2026-12-10T01:00:00Z",
      // 摘要随列表发给所有能看设备的人：即使服务端多给了也不留。
      pin: "48302917",
      contactPhone: "02 9000 0000",
    },
  });
  assert.equal(row.lostCase?.caseId, 42);
  assert.equal(row.lostCase?.reconnectUnacknowledged, true);
  assert.equal(row.lostCase?.lockedAtUtc, null);
  assert.equal(row.lostUnavailableReason, "ALREADY_LOST");
  assert.equal(JSON.stringify(row).includes("48302917"), false, "设备行里永远不留 PIN");
  assert.equal(JSON.stringify(row).includes("9000"), false, "摘要只白名单映射，不留电话");

  const legacy = normalizeDeviceAgentDevice({ deviceId: "d-2" });
  assert.equal(legacy.lostCase, null, "旧版主后台：没有案件");
  assert.equal(legacy.canMarkLost, false, "旧版主后台：不能标记");
  const summary = (lostCase: unknown) => normalizeDeviceAgentDevice({ deviceId: "d", lostCase }).lostCase;
  assert.equal(summary({ caseId: 42, status: "CLOSED" }), null, "已结案的不算开着的案件");
  assert.equal(summary({ caseId: 42, status: "RELEASING" })?.status, "RELEASING");
  assert.equal(summary({ caseId: 42, status: "SOMETHING" })?.status, "OPEN", "认不出的状态按丢失中，不能让丢了的平板从界面上消失");
  for (const caseId of [0, -1, 1.5, "42", null, undefined]) assert.equal(summary({ caseId, status: "OPEN" }), null, `案件号 ${String(caseId)} 不合法`);

  const lostCase = normalizeDeviceAgentLostCaseDetail({
    caseId: 42,
    deviceId: "d-1",
    status: "OPEN",
    reasonCode: "MISSING",
    contactPhone: "02 9000 0000",
    message: "x".repeat(600),
    rev: 3,
    trackLocation: true,
    pinAvailable: true,
    pin: "48302917",
    reconnectCount: 2,
    markedBy: "sean",
    agent: { state: "ACTIVE", caseId: 42, rev: 3, userUnlocked: "yes", pinApplied: true, queued: -1, service: "RUNNING" },
    events: [{ id: 9, eventType: "PIN_VIEWED", actor: "sean", clientIp: "1.2.3.4", atUtc: "2026-12-07T01:00:00Z" }, { eventType: "MARKED" }],
  });
  assert.ok(lostCase);
  assert.equal(lostCase.message.length, 501, "文本设上限");
  assert.equal(lostCase.pinAvailable, true);
  assert.equal(lostCase.agent?.userUnlocked, null, "布尔只认 true / false");
  assert.equal(lostCase.agent?.queued, null, "负数当没报");
  assert.equal(lostCase.agent?.pinApplied, true);
  assert.deepEqual(lostCase.events, [{ id: 9, eventType: "PIN_VIEWED", actor: "sean", detail: null, atUtc: "2026-12-07T01:00:00Z" }], "没有编号的事件丢弃，不留操作人 IP");
  assert.equal(JSON.stringify(lostCase).includes("48302917"), false, "案件里永远不留 PIN");
  assert.equal(normalizeDeviceAgentLostCaseDetail({ caseId: 42, events: new Array(600).fill({ id: 1 }) })?.events.length, 500);
  assert.equal(normalizeDeviceAgentLostCaseDetail({ caseId: 42 })?.agent, null);
  assert.equal(normalizeDeviceAgentLostCase({ status: "OPEN" }), null, "没有案件号的响应当失败");

  assert.deepEqual(normalizeDeviceAgentLostPrecheck({}), {
    canMarkLost: false,
    unavailableReason: null,
    canSetPin: false,
    lastContactAtUtc: null,
    network: "UNKNOWN",
    likelyInUse: false,
    autoPhotoAvailable: false,
    confirmCodeSource: "SERIAL",
    notice: normalizeDeviceAgentLostNotice(null),
  }, "缺的项按安全方向；旧版主后台没有 notice 时用默认文字，电话空着");
  const prefilled = normalizeDeviceAgentLostPrecheck({
    notice: { contactPhone: " 1300 123 456 ", lost: { titleEn: "Found\n me? ", titleZh: "", message: " Call us " } },
  }).notice;
  assert.equal(prefilled.contactPhone, "1300 123 456");
  assert.deepEqual(prefilled.lost, { titleEn: "Found me?", titleZh: "丢失的平板", message: "Call us" }, "标题并成一行，留空的补默认");
  assert.equal(prefilled.notReturned.titleEn, "Please call us");
  assert.equal(normalizeDeviceAgentLostPrecheck({ confirmCodeSource: "DEVICE_ID" }).confirmCodeSource, "DEVICE_ID");

  const track = normalizeDeviceAgentLostTrack({
    caseId: 42,
    items: [{ id: 1, reason: "lost", latitude: -33.8, longitude: 151.2 }, { id: 2, latitude: 999, longitude: 1 }, { latitude: 1, longitude: 1 }],
    truncated: true,
  });
  assert.deepEqual(track.items.map((item) => [item.id, item.latitude]), [[1, -33.8], [2, null]], "与位置历史同一套规范化");
  assert.equal(track.truncated, true);
  assert.equal(normalizeDeviceAgentLostTrack({ items: new Array(5100).fill(0).map((_, id) => ({ id })) }).items.length, 5000, "轨迹上限 5000");

  assert.deepEqual(parseDeviceAgentLostPin({ pin: "48302917", pinAppliedAtUtc: "2026-12-07T01:00:00Z" }), { pin: "48302917", pinAppliedAtUtc: "2026-12-07T01:00:00Z" });
  assert.equal(parseDeviceAgentLostPin({ pin: "48302917" }).pinAppliedAtUtc, null);
  for (const pin of ["", "12ab5678", "<b>1</b>", 48302917, null]) {
    assert.throws(() => parseDeviceAgentLostPin({ pin }), (error: Error) => error.message === "Unexpected lost mode PIN response", "不合格的当失败，错误里不带响应内容");
  }

  assert.equal(buildDeviceAgentLostCasePath(42), "/device-agent/admin/lost-cases/42");
  assert.equal(buildDeviceAgentLostCasePath(42, "auto-photo"), "/device-agent/admin/lost-cases/42/auto-photo");
  for (const caseId of [0, -1, 1.5, Number.NaN]) assert.throws(() => buildDeviceAgentLostCasePath(caseId));
  assert.equal(buildDeviceAgentDevicePath("d-1", "lost-precheck"), "/device-agent/admin/devices/d-1/lost-precheck");
}

console.log("device-agent api-normalization ok");

// 设备管家管理端接口：主后台 /api/device-agent/admin/*（apiClient 的 baseURL 已含 /api，信封已在拦截器里解包）。
// 规范化照网页端 apps/web/src/services/deviceAgentService.ts：心跳是平板上报的不可信内容，只白名单映射要显示的字段，
// 条数与字符串长度都设上限；位置（location）不在白名单里，看位置只能走要 ViewLocation 权限的位置历史接口。
import type {
  DeviceAgentBatteryAlert,
  DeviceAgentBatteryCapabilityField,
  DeviceAgentBatteryCurrent,
  DeviceAgentBatteryHealth,
  DeviceAgentBatteryUnavailableReason,
  DeviceAgentCommand,
  DeviceAgentCommandStatus,
  DeviceAgentDevice,
  DeviceAgentFindCommandType,
  DeviceAgentHeartbeat,
  DeviceAgentHeartbeatApp,
  DeviceAgentHeartbeatBattery,
  DeviceAgentHeartbeatCashier,
  DeviceAgentHeartbeatKiosk,
  DeviceAgentHeartbeatLockReset,
  DeviceAgentHeartbeatSound,
  DeviceAgentHeartbeatUpgradeWindow,
  DeviceAgentHeartbeatWakeChannel,
  DeviceAgentKioskAttentionReason,
  DeviceAgentKioskState,
  DeviceAgentKioskUnlockAction,
  DeviceAgentLocation,
  DeviceAgentLocationHistory,
} from "./types";

export const DEVICE_AGENT_API_BASE = "/device-agent/admin";

const MAX_HEARTBEAT_APPS = 20;
const MAX_HEARTBEAT_PROBLEMS = 20;
const MAX_UNTRUSTED_TEXT = 500;
// Wi-Fi 名称、提供者名、IP 这类短字段：比通用上限再收紧，异常内容不至于把卡片撑宽。
const MAX_SHORT_TEXT = 100;
const MAX_LOCATION_ITEMS = 2000;
const MIN_LOCATION_DAYS = 1;
const MAX_LOCATION_DAYS = 90;
export const DEVICE_AGENT_DEFAULT_LOCATION_DAYS = 7;
const MINUTES_PER_DAY = 24 * 60;

const KIOSK_STATES: DeviceAgentKioskState[] = [
  "OFF", "LOCKED", "GRACE", "PENDING_HOME", "MAINTENANCE", "SUSPENDED", "SELF_RELEASED", "BLOCKED", "FAILED",
];
const KIOSK_ATTENTION_REASONS: DeviceAgentKioskAttentionReason[] = [
  "STATE", "PENDING_TOO_LONG", "MAINTENANCE_EXPIRED", "RUSTDESK_ACCESSIBILITY_OFF",
];
// 电池（与网页端 deviceAgentService 同一口径）：告警条数设上限；原因只认四种、只认能力类字段。
const MAX_BATTERY_ALERTS = 50;
const BATTERY_UNAVAILABLE_REASONS: DeviceAgentBatteryUnavailableReason[] = ["UNSUPPORTED_SDK", "NOT_REPORTED", "PERMISSION_DENIED", "ERROR"];
const BATTERY_CAPABILITY_FIELDS: DeviceAgentBatteryCapabilityField[] = [
  "cycleCount", "chargingState", "capacityLevel", "chargeCounterUah", "currentNowUa", "skinTemperatureC", "stateOfHealthPercent",
];
const STAT_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const COMMAND_STATUSES: DeviceAgentCommandStatus[] = ["Pending", "Done", "Failed", "Unsupported", "Unknown", "Expired", "Cancelled"];
// 应答码固定 8 位数字；服务端回了别的形状就当失败，不把它当应答码给人念。
const KIOSK_UNLOCK_CODE_PATTERN = /^\d{8}$/;

type ApiRecord = Record<string, unknown>;

async function getApiClient() {
  // 延迟加载，让规范化的纯逻辑测试不必初始化 React Native 运行时。
  const { apiClient } = await import("@/shared/api/client");
  return apiClient;
}

// ───────────────────────── 基础取值 ─────────────────────────

function asRecord(value: unknown): ApiRecord {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as ApiRecord) : {};
}

function isRecord(value: unknown): boolean {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asNullableString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function asNullableNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function asNullableBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function asStringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function clip(value: string | null): string | null {
  return value && value.length > MAX_UNTRUSTED_TEXT ? `${value.slice(0, MAX_UNTRUSTED_TEXT)}…` : value;
}

function clipShort(value: string | null): string | null {
  return value && value.length > MAX_SHORT_TEXT ? `${value.slice(0, MAX_SHORT_TEXT)}…` : value;
}

function asPercent(value: unknown): number | null {
  const number = asNullableNumber(value);
  return number !== null && number >= 0 && number <= 100 ? number : null;
}

function asPositiveNumber(value: unknown): number | null {
  const number = asNullableNumber(value);
  return number !== null && number > 0 ? number : null;
}

function asMinuteOfDay(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value < MINUTES_PER_DAY ? value : null;
}

// ───────────────────────── 心跳 ─────────────────────────

function normalizeUpgradeWindow(value: unknown): DeviceAgentHeartbeatUpgradeWindow | null {
  const raw = asRecord(value);
  const startMinutes = asMinuteOfDay(raw.startMinutes);
  const endMinutes = asMinuteOfDay(raw.endMinutes);
  return startMinutes === null || endMinutes === null ? null : { startMinutes, endMinutes };
}

function normalizeHeartbeatApp(value: unknown): DeviceAgentHeartbeatApp | null {
  const raw = asRecord(value);
  const packageName = clip(asNullableString(raw.package));
  if (!packageName) return null;
  return {
    packageName,
    installedVersionCode: asNullableNumber(raw.installedVersionCode),
    targetVersionCode: asNullableNumber(raw.targetVersionCode),
    lastOutcome: clip(asNullableString(raw.lastOutcome)),
    lastDetail: clip(asNullableString(raw.lastDetail)),
    failures: asNullableNumber(raw.failures) ?? 0,
    upgradeWindow: normalizeUpgradeWindow(raw.upgradeWindow),
    // 旧版管家不上报这一项：按「没有在等」处理。
    waitingForUpgradeWindow: raw.waitingForUpgradeWindow === true,
  };
}

function normalizeHeartbeatCashier(value: unknown): DeviceAgentHeartbeatCashier | null {
  const raw = asRecord(value);
  const storeCode = clip(asNullableString(raw.storeCode));
  const deviceCode = clip(asNullableString(raw.deviceCode));
  // 两项缺一就当没报过：只有门店号或只有设备号对不上任何一台收银机。
  return storeCode && deviceCode ? { storeCode, deviceCode } : null;
}

function normalizeHeartbeatLockReset(value: unknown): DeviceAgentHeartbeatLockReset | null {
  const raw = asRecord(value);
  return typeof raw.tokenRegistered === "boolean" && typeof raw.tokenActive === "boolean"
    ? { tokenRegistered: raw.tokenRegistered, tokenActive: raw.tokenActive }
    : null;
}

function normalizeHeartbeatKiosk(value: unknown): DeviceAgentHeartbeatKiosk | null {
  if (!isRecord(value)) return null;
  const raw = asRecord(value);
  const lastChange = asRecord(raw.lastChange);
  return {
    state: clip(asNullableString(raw.state)),
    maintenanceUntilMs: asNullableNumber(raw.maintenanceUntilMs),
    lastChangeAtMs: asNullableNumber(lastChange.atMs),
    lastChangeReason: clip(asNullableString(lastChange.reason)),
    detail: clip(asNullableString(raw.detail)),
  };
}

function normalizeHeartbeatSound(value: unknown): DeviceAgentHeartbeatSound | null {
  if (!isRecord(value)) return null;
  const raw = asRecord(value);
  const lastRing = isRecord(raw.lastRing) ? asRecord(raw.lastRing) : null;
  return {
    dnd: clipShort(asNullableString(raw.dnd)),
    ringing: asNullableBoolean(raw.ringing),
    lastRing: lastRing
      ? {
          startedAtMs: asNullableNumber(lastRing.startedAtMs),
          endedAtMs: asNullableNumber(lastRing.endedAtMs),
          endedBy: clipShort(asNullableString(lastRing.endedBy)),
        }
      : null,
  };
}

function normalizeHeartbeatWakeChannel(value: unknown): DeviceAgentHeartbeatWakeChannel | null {
  if (!isRecord(value)) return null;
  const raw = asRecord(value);
  return { state: clipShort(asNullableString(raw.state)), lastOkAtMs: asNullableNumber(raw.lastOkAtMs) };
}

/** 电池当前状态：17 个键都是平板上报的数值原样，读不到为 null；只收数字 / 布尔 / 短文本，别的当没有。 */
function normalizeBatteryCurrent(value: unknown): DeviceAgentBatteryCurrent | null {
  if (!isRecord(value)) return null;
  const raw = asRecord(value);
  return {
    atMs: asNullableNumber(raw.atMs),
    level: asPercent(raw.level),
    status: asNullableNumber(raw.status),
    plugged: asNullableNumber(raw.plugged),
    health: asNullableNumber(raw.health),
    temperatureDeciC: asNullableNumber(raw.temperatureDeciC),
    voltageMv: asNullableNumber(raw.voltageMv),
    technology: clipShort(asNullableString(raw.technology)),
    present: asNullableBoolean(raw.present),
    cycleCount: asNullableNumber(raw.cycleCount),
    chargingState: asNullableNumber(raw.chargingState),
    capacityLevel: asNullableNumber(raw.capacityLevel),
    chargeCounterUah: asNullableNumber(raw.chargeCounterUah),
    currentNowUa: asNullableNumber(raw.currentNowUa),
    thermalStatus: asNullableNumber(raw.thermalStatus),
    skinTemperatureC: asNullableNumber(raw.skinTemperatureC),
    stateOfHealthPercent: asPercent(raw.stateOfHealthPercent),
  };
}

// 旧版管家不上报电池一节；对象都不是就当没有。原因只认能力类字段、只认四种取值，其余丢掉。
function normalizeHeartbeatBattery(value: unknown): DeviceAgentHeartbeatBattery | null {
  if (!isRecord(value)) return null;
  const raw = asRecord(value);
  const rawUnavailable = asRecord(raw.unavailable);
  const unavailable: DeviceAgentHeartbeatBattery["unavailable"] = {};
  for (const field of BATTERY_CAPABILITY_FIELDS) {
    const reason = rawUnavailable[field];
    if (BATTERY_UNAVAILABLE_REASONS.includes(reason as DeviceAgentBatteryUnavailableReason)) {
      unavailable[field] = reason as DeviceAgentBatteryUnavailableReason;
    }
  }
  return { current: normalizeBatteryCurrent(raw.current), unavailable };
}

function normalizeHeartbeat(value: unknown): DeviceAgentHeartbeat | null {
  if (!isRecord(value)) return null;
  const raw = asRecord(value);
  // 安全边界：只白名单映射要展示的字段；location 一节即使服务端漏删也不进状态。
  return {
    apps: (Array.isArray(raw.apps) ? raw.apps : [])
      .slice(0, MAX_HEARTBEAT_APPS)
      .flatMap((item) => {
        const app = normalizeHeartbeatApp(item);
        return app ? [app] : [];
      }),
    policyProblems: asStringList(raw.policyProblems)
      .slice(0, MAX_HEARTBEAT_PROBLEMS)
      .map((item) => clip(item) ?? ""),
    cashier: normalizeHeartbeatCashier(raw.cashier),
    lockReset: normalizeHeartbeatLockReset(raw.lockReset),
    kiosk: normalizeHeartbeatKiosk(raw.kiosk),
    sound: normalizeHeartbeatSound(raw.sound),
    wakeChannel: normalizeHeartbeatWakeChannel(raw.wakeChannel),
    battery: normalizeHeartbeatBattery(raw.battery),
  };
}

// ───────────────────────── 电池告警与估算健康度 ─────────────────────────

function normalizeBatteryAlert(value: unknown): DeviceAgentBatteryAlert | null {
  const raw = asRecord(value);
  const id = asNullableNumber(raw.id);
  const alertType = clipShort(asNullableString(raw.alertType));
  if (id === null || !alertType) return null;
  return {
    id,
    alertType,
    // 只认 1 / 2；比 2 还大的（新版主后台加了级别）按「告警」显示，宁可显眼也不漏看（与网页端一致）。
    severity: (asNullableNumber(raw.severity) ?? 1) >= 2 ? 2 : 1,
    openedAtUtc: asNullableString(raw.openedAtUtc),
    lastSeenAtUtc: asNullableString(raw.lastSeenAtUtc),
    closedAtUtc: asNullableString(raw.closedAtUtc),
    detail: clip(asNullableString(raw.detail)),
  };
}

export function normalizeDeviceAgentBatteryAlerts(value: unknown): DeviceAgentBatteryAlert[] {
  return (Array.isArray(value) ? value : []).slice(0, MAX_BATTERY_ALERTS).flatMap((item) => {
    const alert = normalizeBatteryAlert(item);
    return alert ? [alert] : [];
  });
}

/**
 * 估算健康度：没有正的估算容量就整节当没有（旧版主后台不返回、或返回 null）。
 * 标称容量不是正数当没有；健康度不是非负数当没有；日期不是 yyyy-MM-dd 当没有。
 */
export function normalizeDeviceAgentBatteryHealth(value: unknown): DeviceAgentBatteryHealth | null {
  if (!isRecord(value)) return null;
  const raw = asRecord(value);
  const estimatedCapacityMah = asPositiveNumber(raw.estimatedCapacityMah);
  if (estimatedCapacityMah === null) return null;
  const healthPercent = asNullableNumber(raw.healthPercent);
  const statDate = asNullableString(raw.statDate);
  return {
    estimatedCapacityMah,
    nominalCapacityMah: asPositiveNumber(raw.nominalCapacityMah),
    healthPercent: healthPercent !== null && healthPercent >= 0 ? healthPercent : null,
    statDate: statDate && STAT_DATE_PATTERN.test(statDate) ? statDate : null,
  };
}

// ───────────────────────── 设备与指令 ─────────────────────────

export function normalizeDeviceAgentCommand(value: unknown): DeviceAgentCommand | null {
  const raw = asRecord(value);
  const commandId = asNullableNumber(raw.commandId);
  if (commandId === null) return null;
  const status = asString(raw.status) as DeviceAgentCommandStatus;
  return {
    commandId,
    type: clipShort(asNullableString(raw.type)),
    // 认不出的状态按「结果不明」显示，不能当成已完成。
    status: COMMAND_STATUSES.includes(status) ? status : "Unknown",
    requestedBy: asNullableString(raw.requestedBy),
    requestedAtUtc: asNullableString(raw.requestedAtUtc),
    expiresAtUtc: asNullableString(raw.expiresAtUtc),
    deliveredAtUtc: asNullableString(raw.deliveredAtUtc),
    finishedAtUtc: asNullableString(raw.finishedAtUtc),
    resultDetail: clip(asNullableString(raw.resultDetail)),
  };
}

export function normalizeDeviceAgentDevice(value: unknown): DeviceAgentDevice {
  const raw = asRecord(value);
  return {
    deviceId: asString(raw.deviceId),
    storeCode: asString(raw.storeCode),
    serialNumber: clip(asNullableString(raw.serialNumber)),
    manufacturer: clip(asNullableString(raw.manufacturer)),
    model: clip(asNullableString(raw.model)),
    androidRelease: clip(asNullableString(raw.androidRelease)),
    securityPatch: clip(asNullableString(raw.securityPatch)),
    agentVersionCode: asNullableNumber(raw.agentVersionCode),
    agentVersionName: clip(asNullableString(raw.agentVersionName)),
    isDeviceOwner: asNullableBoolean(raw.isDeviceOwner),
    appliedPolicyVersion: asNullableNumber(raw.appliedPolicyVersion),
    enrolledAtUtc: asNullableString(raw.enrolledAtUtc),
    lastHeartbeatAtUtc: asNullableString(raw.lastHeartbeatAtUtc),
    lastHeartbeat: normalizeHeartbeat(raw.lastHeartbeat),
    revokedAtUtc: asNullableString(raw.revokedAtUtc),
    revokedBy: asNullableString(raw.revokedBy),
    canResetLockPassword: raw.canResetLockPassword === true,
    latestLockResetCommand: normalizeDeviceAgentCommand(raw.latestLockResetCommand),
    // 锁机状态由主后台按白名单认过，这里再按同一份名单收一遍；认不出的当没有。
    kioskState: KIOSK_STATES.includes(raw.kioskState as DeviceAgentKioskState) ? (raw.kioskState as DeviceAgentKioskState) : null,
    kioskNeedsAttention: raw.kioskNeedsAttention === true,
    kioskAttentionReason: KIOSK_ATTENTION_REASONS.includes(raw.kioskAttentionReason as DeviceAgentKioskAttentionReason)
      ? (raw.kioskAttentionReason as DeviceAgentKioskAttentionReason)
      : null,
    // 旧版主后台不返回这几项：按不在范围、没上报、不能下指令处理。
    findDeviceInScope: raw.findDeviceInScope === true,
    findDeviceReporting: raw.findDeviceReporting === true,
    canFindDevice: raw.canFindDevice === true,
    latestFindCommand: normalizeDeviceAgentCommand(raw.latestFindCommand),
    // 电池：旧版主后台不返回这几项，按「没上报、没有告警、没有估算」处理。
    batteryReporting: raw.batteryReporting === true,
    batteryAlerts: normalizeDeviceAgentBatteryAlerts(raw.batteryAlerts),
    batteryHealth: normalizeDeviceAgentBatteryHealth(raw.batteryHealth),
  };
}

export function normalizeDeviceAgentDevices(value: unknown): DeviceAgentDevice[] {
  return Array.isArray(value) ? value.map(normalizeDeviceAgentDevice).filter((device) => device.deviceId) : [];
}

// ───────────────────────── 位置 ─────────────────────────

function asLatitude(value: unknown): number | null {
  const number = asNullableNumber(value);
  return number !== null && number >= -90 && number <= 90 ? number : null;
}

function asLongitude(value: unknown): number | null {
  const number = asNullableNumber(value);
  return number !== null && number >= -180 && number <= 180 ? number : null;
}

function normalizeLocation(value: unknown): DeviceAgentLocation | null {
  const raw = asRecord(value);
  const id = asNullableNumber(raw.id);
  if (id === null) return null;
  const latitude = asLatitude(raw.latitude);
  const longitude = asLongitude(raw.longitude);
  // 经纬度只有一半、或越界的，当没有坐标：地图上画不出来，也不能拿去猜位置。
  const hasCoordinates = latitude !== null && longitude !== null;
  const accuracyMeters = asNullableNumber(raw.accuracyMeters);
  const batteryPercent = asNullableNumber(raw.batteryPercent);
  return {
    id,
    reason: clipShort(asNullableString(raw.reason)),
    capturedAtUtc: asNullableString(raw.capturedAtUtc),
    receivedAtUtc: asNullableString(raw.receivedAtUtc),
    latitude: hasCoordinates ? latitude : null,
    longitude: hasCoordinates ? longitude : null,
    accuracyMeters: hasCoordinates && accuracyMeters !== null && accuracyMeters >= 0 ? accuracyMeters : null,
    provider: clipShort(asNullableString(raw.provider)),
    isStale: raw.isStale === true,
    wifiSsid: clipShort(asNullableString(raw.wifiSsid)),
    clientIp: clipShort(asNullableString(raw.clientIp)),
    batteryPercent: batteryPercent !== null && batteryPercent >= 0 && batteryPercent <= 100 ? batteryPercent : null,
    charging: asNullableBoolean(raw.charging),
    errorCode: clipShort(asNullableString(raw.errorCode)),
  };
}

export function normalizeDeviceAgentLocationHistory(value: unknown): DeviceAgentLocationHistory {
  const raw = asRecord(value);
  return {
    deviceId: asString(raw.deviceId),
    lastHeartbeatAtUtc: asNullableString(raw.lastHeartbeatAtUtc),
    items: (Array.isArray(raw.items) ? raw.items : [])
      .slice(0, MAX_LOCATION_ITEMS)
      .flatMap((item) => {
        const location = normalizeLocation(item);
        return location ? [location] : [];
      }),
  };
}

/** 位置历史的天数：取整并夹在 1–90 之间（服务端同一口径），读不懂的回到默认 7 天。 */
export function clampDeviceAgentLocationDays(days: number): number {
  if (!Number.isFinite(days)) return DEVICE_AGENT_DEFAULT_LOCATION_DAYS;
  return Math.min(MAX_LOCATION_DAYS, Math.max(MIN_LOCATION_DAYS, Math.round(days)));
}

/** 应答码响应：只认 8 位数字，其余一律当失败。 */
export function parseDeviceAgentKioskUnlockCode(value: unknown): string {
  const code = asString(asRecord(value).code);
  if (!KIOSK_UNLOCK_CODE_PATTERN.test(code)) {
    throw new Error("Unexpected kiosk unlock code response");
  }
  return code;
}

/** 设备编号进路径前要转义（与网页端一致）。 */
export function buildDeviceAgentDevicePath(deviceId: string, action?: string): string {
  const base = `${DEVICE_AGENT_API_BASE}/devices/${encodeURIComponent(deviceId)}`;
  return action ? `${base}/${action}` : base;
}

// ───────────────────────── 请求 ─────────────────────────

/** 受管平板列表（DeviceRegistration.View）。主后台不按门店过滤：有这个权限就能看到全部受管平板。 */
export async function fetchDeviceAgentDevices(): Promise<DeviceAgentDevice[]> {
  const apiClient = await getApiClient();
  const response = await apiClient.get(`${DEVICE_AGENT_API_BASE}/devices`);
  return normalizeDeviceAgentDevices(response.data);
}

/** 只取当前策略版本号（DeviceRegistration.View），给卡片标「策略落后」；0 = 还没保存过策略。 */
export async function fetchDeviceAgentPolicyVersion(): Promise<number> {
  const apiClient = await getApiClient();
  const response = await apiClient.get(`${DEVICE_AGENT_API_BASE}/policy`);
  return asNullableNumber(asRecord(response.data).policyVersion) ?? 0;
}

/** 一台平板最近 days 天的位置记录（ViewLocation），新的在前。坐标是敏感信息：只在这里取。 */
export async function fetchDeviceAgentLocations(
  deviceId: string,
  days = DEVICE_AGENT_DEFAULT_LOCATION_DAYS,
): Promise<DeviceAgentLocationHistory> {
  const apiClient = await getApiClient();
  const response = await apiClient.get(buildDeviceAgentDevicePath(deviceId, "locations"), {
    params: { days: clampDeviceAgentLocationDays(days) },
  });
  return normalizeDeviceAgentLocationHistory(response.data);
}

const FIND_ACTION_PATHS: Record<DeviceAgentFindCommandType, string> = {
  locate: "locate",
  ring: "ring",
  stop_ring: "stop-ring",
};

/** 立即定位 / 响铃 / 停止响铃（FindDevice）。返回更新后的这一行，里面带着刚下的这条指令。 */
export async function postDeviceAgentFindCommand(
  deviceId: string,
  action: DeviceAgentFindCommandType,
): Promise<DeviceAgentDevice> {
  const apiClient = await getApiClient();
  const response = await apiClient.post(buildDeviceAgentDevicePath(deviceId, FIND_ACTION_PATHS[action]), {});
  return normalizeDeviceAgentDevice(response.data);
}

/** 下达「清空锁屏密码」（ResetLockPassword）。平板下次同步时执行；返回更新后的这一行。 */
export async function resetDeviceAgentLockPassword(deviceId: string): Promise<DeviceAgentDevice> {
  const apiClient = await getApiClient();
  const response = await apiClient.post(buildDeviceAgentDevicePath(deviceId, "reset-lock-password"), {});
  return normalizeDeviceAgentDevice(response.data);
}

/**
 * 生成锁机应答码（DeviceRegistration.Manage）。服务端不落库；应答码只放在弹层的组件状态里，关掉就丢，不进查询缓存。
 * 已吊销的平板也能生成（它可能正锁着又连不上总部）。
 */
export async function createDeviceAgentKioskUnlockCode(
  deviceId: string,
  challenge: string,
  action: DeviceAgentKioskUnlockAction,
): Promise<string> {
  const apiClient = await getApiClient();
  const response = await apiClient.post(buildDeviceAgentDevicePath(deviceId, "kiosk-unlock-code"), { challenge, action });
  return parseDeviceAgentKioskUnlockCode(response.data);
}

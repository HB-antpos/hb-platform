// 设备管家管理端接口：主后台 /api/device-agent/admin/*（apiClient 的 baseURL 已含 /api，信封已在拦截器里解包）。
// 规范化照网页端 apps/web/src/services/deviceAgentService.ts：心跳是平板上报的不可信内容，只白名单映射要显示的字段，
// 条数与字符串长度都设上限；位置（location）不在白名单里，看位置只能走要 ViewLocation 权限的位置历史接口。
// 远程照片：取图带令牌取字节、校验是 JPEG 后转成内存里的 data: 地址交给 <Image>；不把带鉴权的地址直接交给 <Image>，
// 不写文件、不进 react-query 缓存、不存相册（见 photo-images.ts 与方案「谁能看、怎么看」）。
import { fromByteArray } from "base64-js";
import { normalizeDeviceAgentLostNotice } from "./lost-notice";
import type {
  DeviceAgentBatteryAlert,
  DeviceAgentBatteryCapabilityField,
  DeviceAgentBatteryCurrent,
  DeviceAgentBatteryHealth,
  DeviceAgentBatteryUnavailableReason,
  DeviceAgentCashierRegister,
  DeviceAgentCashierRegisterState,
  DeviceAgentCommand,
  DeviceAgentCommandStatus,
  DeviceAgentCreateEnrollmentTokenRequest,
  DeviceAgentDevice,
  DeviceAgentEditLostCaseRequest,
  DeviceAgentEnrollmentToken,
  DeviceAgentFindCommandType,
  DeviceAgentHeartbeat,
  DeviceAgentHeartbeatApp,
  DeviceAgentHeartbeatBattery,
  DeviceAgentHeartbeatCashier,
  DeviceAgentHeartbeatKiosk,
  DeviceAgentHeartbeatLockReset,
  DeviceAgentHeartbeatMedia,
  DeviceAgentHeartbeatSound,
  DeviceAgentHeartbeatUpgradeWindow,
  DeviceAgentHeartbeatWakeChannel,
  DeviceAgentKioskAttentionReason,
  DeviceAgentKioskEffectiveSource,
  DeviceAgentKioskOverrideMode,
  DeviceAgentKioskOverrideRequest,
  DeviceAgentKioskState,
  DeviceAgentKioskUnlockAction,
  DeviceAgentLocation,
  DeviceAgentLocationHistory,
  DeviceAgentLostAgentReport,
  DeviceAgentLostAutoPhotoAction,
  DeviceAgentLostCase,
  DeviceAgentLostCaseDetail,
  DeviceAgentLostCaseStatus,
  DeviceAgentLostCaseSummary,
  DeviceAgentLostEvent,
  DeviceAgentLostForceCloseRequest,
  DeviceAgentLostFoundRequest,
  DeviceAgentLostPin,
  DeviceAgentLostPrecheck,
  DeviceAgentLostTrack,
  DeviceAgentMarkLostRequest,
  DeviceAgentPhoto,
  DeviceAgentPhotoGroup,
  DeviceAgentPhotoList,
  DeviceAgentPhotoNetwork,
  DeviceAgentPhotoPrecheck,
  DeviceAgentPhotoRequest,
  DeviceAgentPhotoState,
} from "./types";

export const DEVICE_AGENT_API_BASE = "/device-agent/admin";

const MAX_HEARTBEAT_APPS = 20;
const MAX_HEARTBEAT_PROBLEMS = 20;
const MAX_HEARTBEAT_MEDIA_OUTPUTS = 8;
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
const CASHIER_REGISTER_STATES: DeviceAgentCashierRegisterState[] = [
  "OK", "STORE_MISMATCH", "DISABLED", "LOCKED", "PENDING", "NOT_REGISTERED", "SUPERSEDED", "UNKNOWN", "REVOKED",
  "NO_HEARTBEAT", "APP_MISSING", "APP_TOO_OLD", "NOT_REPORTED",
];
// 电池（与网页端 deviceAgentService 同一口径）：告警条数设上限；原因只认四种、只认能力类字段。
const MAX_BATTERY_ALERTS = 50;
const BATTERY_UNAVAILABLE_REASONS: DeviceAgentBatteryUnavailableReason[] = ["UNSUPPORTED_SDK", "NOT_REPORTED", "PERMISSION_DENIED", "ERROR"];
const BATTERY_CAPABILITY_FIELDS: DeviceAgentBatteryCapabilityField[] = [
  "cycleCount", "chargingState", "capacityLevel", "chargeCounterUah", "currentNowUa", "skinTemperatureC", "stateOfHealthPercent",
];
const STAT_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const KIOSK_OVERRIDE_MODES: DeviceAgentKioskOverrideMode[] = ["follow", "lock", "unlock"];
const KIOSK_EFFECTIVE_SOURCES: DeviceAgentKioskEffectiveSource[] = ["policyOff", "store", "device"];
const COMMAND_STATUSES: DeviceAgentCommandStatus[] = ["Pending", "Done", "Failed", "Unsupported", "Unknown", "Expired", "Cancelled"];
// 应答码固定 8 位数字；服务端回了别的形状就当失败，不把它当应答码给人念。
const KIOSK_UNLOCK_CODE_PATTERN = /^\d{8}$/;
// 开通码：主后台 DeviceAgentCredentials 的字母表（去掉 0/1/I/O），20 位、按 5 位一组用连字符分隔。
const ENROLLMENT_TOKEN_PATTERN = /^[2-9A-HJ-NP-Z]{5}(?:-[2-9A-HJ-NP-Z]{5}){3}$/;
// 开机向导二维码内容现约 600 字节；放宽到 4KB 作上限，超过就当没有（防异常响应撑爆二维码）。
const MAX_PROVISIONING_QR_PAYLOAD = 4096;

// 远程照片：列表最多 200 组（服务端同一上限）；一条指令固定前后两张，多给的不要。
const MAX_PHOTO_GROUPS = 200;
const MAX_PHOTOS_PER_GROUP = 2;
const MAX_PHOTO_VIEWERS = 50;
const MIN_PHOTO_DAYS = 1;
const MAX_PHOTO_DAYS = 90;
export const DEVICE_AGENT_DEFAULT_PHOTO_DAYS = 30;
/** 每台每 24 小时最多几次；旧版 / 异常响应没给上限时按这个显示。 */
export const DEVICE_AGENT_DEFAULT_PHOTO_QUOTA = 3;
const PHOTO_STATES: DeviceAgentPhotoState[] = ["AVAILABLE", "DELETED", "EXPIRED"];
const PHOTO_NETWORKS: DeviceAgentPhotoNetwork[] = ["STORE", "AWAY", "UNKNOWN"];
// 照片编号是服务端的 GUID：进路径前再校验一遍，避免「..」之类被当成路径穿越指向别的接口（第二道防线）。
const PHOTO_ID_PATTERN = /^[A-Za-z0-9-]{1,64}$/;
// 管家上传前限 600KB，这里放宽到 2MB 作为上限：超过的不当图片显示（防异常响应撑爆内存）。
const MAX_PHOTO_BYTES = 2 * 1024 * 1024;
export const DEVICE_AGENT_PHOTO_TIMEOUT_MS = 30_000;
// 丢失模式：轨迹、时间线的条数上限与服务端一致。
const MAX_LOST_TRACK_ITEMS = 5000;
const MAX_LOST_EVENTS = 500;
const LOST_STATUSES: DeviceAgentLostCaseStatus[] = ["OPEN", "RELEASING", "CLOSED"];
// 解锁 PIN 只认纯数字（现为 8 位）；回了别的形状就当失败，不把它当 PIN 给人念。
const LOST_PIN_PATTERN = /^\d{4,16}$/;
// 照片接口：请求也带 no-store（服务端同样回 no-store）；取图关掉中心日志上报，响应体不进日志。丢失模式的接口同样处理。
const NO_STORE_HEADERS = { "Cache-Control": "no-store", Pragma: "no-cache" } as const;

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

function asNonNegativeInteger(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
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

function normalizeHeartbeatMedia(value: unknown): DeviceAgentHeartbeatMedia | null {
  if (!isRecord(value)) return null;
  const raw = asRecord(value);
  return {
    volume: asNullableNumber(raw.volume),
    maxVolume: asNullableNumber(raw.maxVolume),
    muted: asNullableBoolean(raw.muted),
    masterMuted: asNullableBoolean(raw.masterMuted),
    outputs: Array.isArray(raw.outputs)
      ? asStringList(raw.outputs).slice(0, MAX_HEARTBEAT_MEDIA_OUTPUTS).map((item) => clipShort(item) ?? "")
      : null,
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
    media: normalizeHeartbeatMedia(raw.media),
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

/** 本机锁机设置：认不出（或旧版主后台没返回）的按跟随策略，不能凭空当成强制锁机 / 强制不锁（与网页端一致）。 */
function normalizeKioskOverrideMode(value: unknown): DeviceAgentKioskOverrideMode {
  return KIOSK_OVERRIDE_MODES.includes(value as DeviceAgentKioskOverrideMode) ? (value as DeviceAgentKioskOverrideMode) : "follow";
}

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
    // 本机锁机设置（设备级锁机）：旧版主后台不返回时按跟随策略、总部要求不锁、来源 policyOff（与「不锁」一致，
    // 也与主后台 DTO 的默认值、网页端同一口径）。备注、修改人仍按不可信文本收上限。
    kioskOverride: normalizeKioskOverrideMode(raw.kioskOverride),
    kioskOverrideNote: clip(asNullableString(raw.kioskOverrideNote)),
    kioskOverrideChangedAtUtc: asNullableString(raw.kioskOverrideChangedAtUtc),
    kioskOverrideChangedBy: clipShort(asNullableString(raw.kioskOverrideChangedBy)),
    kioskEffectiveLocked: raw.kioskEffectiveLocked === true,
    kioskEffectiveSource: KIOSK_EFFECTIVE_SOURCES.includes(raw.kioskEffectiveSource as DeviceAgentKioskEffectiveSource)
      ? (raw.kioskEffectiveSource as DeviceAgentKioskEffectiveSource)
      : "policyOff",
    // 旧版主后台不返回这几项：按不在范围、没上报、不能下指令处理。
    findDeviceInScope: raw.findDeviceInScope === true,
    findDeviceReporting: raw.findDeviceReporting === true,
    canFindDevice: raw.canFindDevice === true,
    latestFindCommand: normalizeDeviceAgentCommand(raw.latestFindCommand),
    // 远程拍照：旧版主后台不返回这几项，按不在范围、没上报、不能拍、没拍过处理。
    photoInScope: raw.photoInScope === true,
    photoReporting: raw.photoReporting === true,
    canTakePhoto: raw.canTakePhoto === true,
    photoUnavailableReason: clipShort(asNullableString(raw.photoUnavailableReason)),
    latestPhotoCommand: normalizeDeviceAgentCommand(raw.latestPhotoCommand),
    latestPhotoUploadedCount: asNonNegativeInteger(raw.latestPhotoUploadedCount) ?? 0,
    // 电池：旧版主后台不返回这几项，按「没上报、没有告警、没有估算」处理。
    batteryReporting: raw.batteryReporting === true,
    batteryAlerts: normalizeDeviceAgentBatteryAlerts(raw.batteryAlerts),
    batteryHealth: normalizeDeviceAgentBatteryHealth(raw.batteryHealth),
    // 丢失模式：旧版主后台不返回这几项，按没有案件、不能标记处理。
    lostCase: normalizeLostCaseSummary(raw.lostCase),
    canMarkLost: raw.canMarkLost === true,
    lostUnavailableReason: clipShort(asNullableString(raw.lostUnavailableReason)),
    cashierRegister: normalizeCashierRegister(raw.cashierRegister),
  };
}

// 旧版主后台不返回这一节：归 null，页面不显示。认不出的状态（主后台以后新增）按「状态查不到」，ID 照常显示（与网页端一致）。
function normalizeCashierRegister(value: unknown): DeviceAgentCashierRegister | null {
  const raw = asRecord(value);
  if (typeof raw.state !== "string") return null;
  return {
    deviceCode: clipShort(asNullableString(raw.deviceCode)) || null,
    state: CASHIER_REGISTER_STATES.includes(raw.state as DeviceAgentCashierRegisterState)
      ? (raw.state as DeviceAgentCashierRegisterState)
      : "UNKNOWN",
    needsAttention: raw.needsAttention === true,
    storeCode: clipShort(asNullableString(raw.storeCode)) || null,
    online: raw.online === true,
    lastSeenAtUtc: asNullableString(raw.lastSeenAtUtc),
    reportedAtUtc: asNullableString(raw.reportedAtUtc),
    installedAppVersionCode: asNullableNumber(raw.installedAppVersionCode),
    minimumAppVersionCode: asNullableNumber(raw.minimumAppVersionCode),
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

function normalizeLocations(value: unknown, maxItems: number): DeviceAgentLocation[] {
  return (Array.isArray(value) ? value : [])
    .slice(0, maxItems)
    .flatMap((item) => {
      const location = normalizeLocation(item);
      return location ? [location] : [];
    });
}

export function normalizeDeviceAgentLocationHistory(value: unknown): DeviceAgentLocationHistory {
  const raw = asRecord(value);
  return {
    deviceId: asString(raw.deviceId),
    lastHeartbeatAtUtc: asNullableString(raw.lastHeartbeatAtUtc),
    items: normalizeLocations(raw.items, MAX_LOCATION_ITEMS),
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

/**
 * 开通码响应：开通码形状不对就整体当失败（不给人一串扫了也用不上的码）；
 * 开机向导二维码内容只做长度兜底、不解析，缺了或太长就当 null（页面只剩「已装好管家」一种）。
 */
export function normalizeDeviceAgentEnrollmentToken(value: unknown): DeviceAgentEnrollmentToken {
  const record = asRecord(value);
  const token = asString(record.token).trim().toUpperCase();
  if (!ENROLLMENT_TOKEN_PATTERN.test(token)) {
    throw new Error("Unexpected enrollment token response");
  }
  const payload = asNullableString(record.provisioningQrPayload);
  return {
    token,
    storeCode: asString(record.storeCode).trim(),
    expiresAtUtc: asNullableString(record.expiresAtUtc),
    provisioningQrPayload: payload && payload.length <= MAX_PROVISIONING_QR_PAYLOAD ? payload : null,
  };
}

/** 设备编号进路径前要转义（与网页端一致）。 */
export function buildDeviceAgentDevicePath(deviceId: string, action?: string): string {
  const base = `${DEVICE_AGENT_API_BASE}/devices/${encodeURIComponent(deviceId)}`;
  return action ? `${base}/${action}` : base;
}

// ───────────────────────── 远程拍照 ─────────────────────────

/** 照片编号能不能进路径（服务端 GUID：字母数字与连字符，1–64 位）。 */
export function isDeviceAgentPhotoId(value: string): boolean {
  return PHOTO_ID_PATTERN.test(value);
}

/** 取图路径：GET /device-agent/admin/photos/{photoId}（ViewPhoto）。编号不合法返回 null，调用方不发请求。 */
export function buildDeviceAgentPhotoPath(photoId: string): string | null {
  return isDeviceAgentPhotoId(photoId) ? `${DEVICE_AGENT_API_BASE}/photos/${encodeURIComponent(photoId)}` : null;
}

/** 照片列表的天数：取整并夹在 1–90 之间（服务端同一口径），读不懂的回到默认 30 天。 */
export function clampDeviceAgentPhotoDays(days: number): number {
  if (!Number.isFinite(days)) return DEVICE_AGENT_DEFAULT_PHOTO_DAYS;
  return Math.min(MAX_PHOTO_DAYS, Math.max(MIN_PHOTO_DAYS, Math.round(days)));
}

/** 拍照前检查：缺的项按「不能拍、次数用完」这种安全方向处理；剩余次数不超过上限。 */
export function normalizeDeviceAgentPhotoPrecheck(value: unknown): DeviceAgentPhotoPrecheck {
  const raw = asRecord(value);
  const quotaLimit = asNonNegativeInteger(raw.quotaLimit) ?? DEVICE_AGENT_DEFAULT_PHOTO_QUOTA;
  const network = asString(raw.network) as DeviceAgentPhotoNetwork;
  return {
    canTakePhoto: raw.canTakePhoto === true,
    unavailableReason: clipShort(asNullableString(raw.unavailableReason)),
    quotaLimit,
    quotaRemaining: Math.min(quotaLimit, asNonNegativeInteger(raw.quotaRemaining) ?? 0),
    quotaNextSlotAtUtc: asNullableString(raw.quotaNextSlotAtUtc),
    commandPending: raw.commandPending === true,
    // 认不出的结论按「无法判断」，不能当成「在门店」。
    network: PHOTO_NETWORKS.includes(network) ? network : "UNKNOWN",
    networkObservedAtUtc: asNullableString(raw.networkObservedAtUtc),
  };
}

function normalizeDeviceAgentPhoto(value: unknown, groupCommandId: number): DeviceAgentPhoto | null {
  const raw = asRecord(value);
  const photoId = asString(raw.photoId);
  // 编号不合法的取不了图，也说不清是哪张：整张丢弃。
  if (!isDeviceAgentPhotoId(photoId)) return null;
  const state = asString(raw.state) as DeviceAgentPhotoState;
  return {
    photoId,
    commandId: asNullableNumber(raw.commandId) ?? groupCommandId,
    lens: clipShort(asNullableString(raw.lens)) ?? "",
    capturedAtUtc: asNullableString(raw.capturedAtUtc),
    receivedAtUtc: asNullableString(raw.receivedAtUtc),
    width: asNonNegativeInteger(raw.width),
    height: asNonNegativeInteger(raw.height),
    bytes: asNonNegativeInteger(raw.bytes),
    isDark: raw.isDark === true,
    expiresAtUtc: asNullableString(raw.expiresAtUtc),
    held: raw.held === true,
    heldBy: clipShort(asNullableString(raw.heldBy)),
    heldAtUtc: asNullableString(raw.heldAtUtc),
    holdReason: clip(asNullableString(raw.holdReason)),
    // 认不出的状态当「不可查看」：不能当成还能取图。
    state: PHOTO_STATES.includes(state) ? state : "UNKNOWN",
    removedAtUtc: asNullableString(raw.removedAtUtc),
  };
}

function normalizeDeviceAgentPhotoGroup(value: unknown): DeviceAgentPhotoGroup | null {
  const raw = asRecord(value);
  const commandId = asNullableNumber(raw.commandId);
  if (commandId === null) return null;
  const status = asString(raw.status) as DeviceAgentCommandStatus;
  return {
    commandId,
    status: COMMAND_STATUSES.includes(status) ? status : "Unknown",
    resultDetail: clip(asNullableString(raw.resultDetail)),
    requestedBy: clipShort(asNullableString(raw.requestedBy)),
    requestedAtUtc: asNullableString(raw.requestedAtUtc),
    finishedAtUtc: asNullableString(raw.finishedAtUtc),
    expiresAtUtc: asNullableString(raw.expiresAtUtc),
    storeCode: clipShort(asNullableString(raw.storeCode)),
    reasonCode: clipShort(asNullableString(raw.reasonCode)),
    reasonNote: clip(asNullableString(raw.reasonNote)),
    viewCount: asNonNegativeInteger(raw.viewCount) ?? 0,
    viewers: asStringList(raw.viewers)
      .slice(0, MAX_PHOTO_VIEWERS)
      .map((item) => clipShort(item) ?? ""),
    photos: (Array.isArray(raw.photos) ? raw.photos : [])
      .flatMap((item) => {
        const photo = normalizeDeviceAgentPhoto(item, commandId);
        return photo ? [photo] : [];
      })
      .slice(0, MAX_PHOTOS_PER_GROUP),
  };
}

export function normalizeDeviceAgentPhotoList(value: unknown): DeviceAgentPhotoList {
  const raw = asRecord(value);
  return {
    deviceId: asString(raw.deviceId),
    storeCode: asString(raw.storeCode),
    retentionDays: asNonNegativeInteger(raw.retentionDays),
    groups: (Array.isArray(raw.groups) ? raw.groups : [])
      .slice(0, MAX_PHOTO_GROUPS)
      .flatMap((item) => {
        const group = normalizeDeviceAgentPhotoGroup(item);
        return group ? [group] : [];
      }),
  };
}

function toBytes(data: unknown): Uint8Array | null {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  return null;
}

function photoError(code: string): Error {
  return Object.assign(new Error(code), { code });
}

/** 取图响应 → 内存里的 data: 地址。只认 JPEG（管家只传 JPEG），别的字节或超大响应一律当失败，不交给 <Image>。 */
export function toDeviceAgentPhotoDataUri(data: unknown): string {
  const bytes = toBytes(data);
  const isJpeg = Boolean(bytes && bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff);
  if (!bytes || !isJpeg || bytes.length > MAX_PHOTO_BYTES) {
    throw photoError("DEVICE_AGENT_PHOTO_UNSUPPORTED");
  }
  return `data:image/jpeg;base64,${fromByteArray(bytes)}`;
}

/**
 * 取图失败时响应体也是二进制（responseType 为 arraybuffer）：解出里面的 DEVICE_AGENT_* 错误码。
 * 只按 ASCII 解码（错误码是纯 ASCII；中文提示里的字节换成「?」不影响 JSON 结构），解不出返回 null。
 */
export function readDeviceAgentBinaryErrorCode(data: unknown): string | null {
  const bytes = toBytes(data);
  let body: ApiRecord | null = null;
  if (bytes) {
    // 错误体很短；太长的多半是图片字节，不当 JSON 解析。
    if (bytes.length === 0 || bytes.length > 16 * 1024) return null;
    let text = "";
    for (let index = 0; index < bytes.length; index += 1) {
      text += bytes[index] < 0x80 ? String.fromCharCode(bytes[index]) : "?";
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return null;
    }
    body = isRecord(parsed) ? (parsed as ApiRecord) : null;
  } else if (isRecord(data)) {
    body = data as ApiRecord;
  }
  const code = body?.errorCode ?? body?.ErrorCode ?? body?.code;
  return typeof code === "string" && /^DEVICE_AGENT_[A-Z0-9_]+$/.test(code) ? code : null;
}

// ───────────────────────── 丢失模式 ─────────────────────────

function asCaseId(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
}

/** 案件摘要与案件详情共用的字段；没有合法案件号的当没有案件。 */
function normalizeLostCaseBase(raw: ApiRecord) {
  const caseId = asCaseId(raw.caseId);
  if (caseId === null) return null;
  const status = asString(raw.status) as DeviceAgentLostCaseStatus;
  return {
    caseId,
    // 认不出的状态按「丢失中」：宁可多提醒，也不能让一台丢了的平板从界面上消失。
    status: LOST_STATUSES.includes(status) ? status : "OPEN" as const,
    reasonCode: clipShort(asNullableString(raw.reasonCode)),
    markedAtUtc: asNullableString(raw.markedAtUtc),
    pinAppliedAtUtc: asNullableString(raw.pinAppliedAtUtc),
    lockedAtUtc: asNullableString(raw.lockedAtUtc),
    lastContactAtUtc: asNullableString(raw.lastContactAtUtc),
    lastReconnectAtUtc: asNullableString(raw.lastReconnectAtUtc),
    reconnectUnacknowledged: raw.reconnectUnacknowledged === true,
    autoPhoto: raw.autoPhoto === true,
    autoPhotoUntilUtc: asNullableString(raw.autoPhotoUntilUtc),
  };
}

/** 设备行里的案件摘要：只有开着的案件；已结案的当没有。 */
function normalizeLostCaseSummary(value: unknown): DeviceAgentLostCaseSummary | null {
  const base = normalizeLostCaseBase(asRecord(value));
  if (!base || base.status === "CLOSED") return null;
  return { ...base, status: base.status };
}

export function normalizeDeviceAgentLostCase(value: unknown): DeviceAgentLostCase | null {
  const raw = asRecord(value);
  const base = normalizeLostCaseBase(raw);
  if (!base) return null;
  return {
    ...base,
    deviceId: asString(raw.deviceId),
    reasonNote: clip(asNullableString(raw.reasonNote)),
    contactPhone: clipShort(asNullableString(raw.contactPhone)) ?? "",
    message: clip(asNullableString(raw.message)) ?? "",
    rev: asNonNegativeInteger(raw.rev) ?? 0,
    trackLocation: raw.trackLocation === true,
    pinAvailable: raw.pinAvailable === true,
    lastAutoPhotoAtUtc: asNullableString(raw.lastAutoPhotoAtUtc),
    reconnectCount: asNonNegativeInteger(raw.reconnectCount) ?? 0,
    markedBy: clipShort(asNullableString(raw.markedBy)),
    foundBy: clipShort(asNullableString(raw.foundBy)),
    foundAtUtc: asNullableString(raw.foundAtUtc),
    foundReason: clipShort(asNullableString(raw.foundReason)),
    foundNote: clip(asNullableString(raw.foundNote)),
    closedAtUtc: asNullableString(raw.closedAtUtc),
    retainUntilUtc: asNullableString(raw.retainUntilUtc),
  };
}

/** 平板自己报的执行情况：都是不可信内容，布尔只认 true / false，代码类只当短文本。 */
function normalizeLostAgentReport(value: unknown): DeviceAgentLostAgentReport | null {
  if (!isRecord(value)) return null;
  const raw = asRecord(value);
  return {
    state: clipShort(asNullableString(raw.state)),
    caseId: asCaseId(raw.caseId),
    rev: asNonNegativeInteger(raw.rev),
    userUnlocked: asNullableBoolean(raw.userUnlocked),
    pinApplied: asNullableBoolean(raw.pinApplied),
    pinError: clipShort(asNullableString(raw.pinError)),
    lockInfoApplied: asNullableBoolean(raw.lockInfoApplied),
    keyguardInLockTask: asNullableBoolean(raw.keyguardInLockTask),
    service: clipShort(asNullableString(raw.service)),
    intervalSeconds: asNonNegativeInteger(raw.intervalSeconds),
    queued: asNonNegativeInteger(raw.queued),
    oldestQueuedAtUtc: asNullableString(raw.oldestQueuedAtUtc),
    lastFixAtUtc: asNullableString(raw.lastFixAtUtc),
    pinCleared: asNullableBoolean(raw.pinCleared),
    reportedAtUtc: asNullableString(raw.reportedAtUtc),
  };
}

function normalizeLostEvent(value: unknown): DeviceAgentLostEvent | null {
  const raw = asRecord(value);
  const id = asNullableNumber(raw.id);
  if (id === null) return null;
  return {
    id,
    eventType: clipShort(asNullableString(raw.eventType)) ?? "",
    actor: clipShort(asNullableString(raw.actor)),
    detail: clip(asNullableString(raw.detail)),
    atUtc: asNullableString(raw.atUtc),
  };
}

export function normalizeDeviceAgentLostCaseDetail(value: unknown): DeviceAgentLostCaseDetail | null {
  const lostCase = normalizeDeviceAgentLostCase(value);
  if (!lostCase) return null;
  const raw = asRecord(value);
  return {
    ...lostCase,
    agent: normalizeLostAgentReport(raw.agent),
    events: (Array.isArray(raw.events) ? raw.events : [])
      .slice(0, MAX_LOST_EVENTS)
      .flatMap((item) => {
        const event = normalizeLostEvent(item);
        return event ? [event] : [];
      }),
  };
}

/** 标记丢失前检查：缺的项按「不能标记、设不了 PIN、不能自动拍」这种安全方向处理。 */
export function normalizeDeviceAgentLostPrecheck(value: unknown): DeviceAgentLostPrecheck {
  const raw = asRecord(value);
  const network = asString(raw.network) as DeviceAgentPhotoNetwork;
  return {
    canMarkLost: raw.canMarkLost === true,
    unavailableReason: clipShort(asNullableString(raw.unavailableReason)),
    canSetPin: raw.canSetPin === true,
    lastContactAtUtc: asNullableString(raw.lastContactAtUtc),
    network: PHOTO_NETWORKS.includes(network) ? network : "UNKNOWN",
    likelyInUse: raw.likelyInUse === true,
    autoPhotoAvailable: raw.autoPhotoAvailable === true,
    confirmCodeSource: raw.confirmCodeSource === "DEVICE_ID" ? "DEVICE_ID" : "SERIAL",
    notice: normalizeDeviceAgentLostNotice(raw.notice),
  };
}

export function normalizeDeviceAgentLostTrack(value: unknown): DeviceAgentLostTrack {
  const raw = asRecord(value);
  return {
    caseId: asCaseId(raw.caseId) ?? 0,
    items: normalizeLocations(raw.items, MAX_LOST_TRACK_ITEMS),
    truncated: raw.truncated === true,
  };
}

/** 解锁 PIN 响应：只认纯数字。抛错时不带响应内容，免得 PIN 跟着错误进日志。 */
export function parseDeviceAgentLostPin(value: unknown): DeviceAgentLostPin {
  const raw = asRecord(value);
  const pin = asString(raw.pin);
  if (!LOST_PIN_PATTERN.test(pin)) {
    throw new Error("Unexpected lost mode PIN response");
  }
  return { pin, pinAppliedAtUtc: asNullableString(raw.pinAppliedAtUtc) };
}

export type DeviceAgentLostCaseAction = "edit" | "pin" | "acknowledge" | "auto-photo" | "found" | "force-close" | "locations";

export function buildDeviceAgentLostCasePath(caseId: number, action?: DeviceAgentLostCaseAction): string {
  if (asCaseId(caseId) === null) throw new Error("Invalid lost case id");
  const base = `${DEVICE_AGENT_API_BASE}/lost-cases/${caseId}`;
  return action ? `${base}/${action}` : base;
}

function requireLostCase<T>(lostCase: T | null): T {
  if (!lostCase) throw new Error("Unexpected lost case response");
  return lostCase;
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

/** 拍照前检查（TakePhoto，no-store）：能不能拍、24 小时内还剩几次、是否有指令在等、平板在不在门店。打开拍照弹层时调。 */
export async function fetchDeviceAgentPhotoPrecheck(deviceId: string): Promise<DeviceAgentPhotoPrecheck> {
  const apiClient = await getApiClient();
  const response = await apiClient.get(buildDeviceAgentDevicePath(deviceId, "photo-precheck"), { headers: NO_STORE_HEADERS });
  return normalizeDeviceAgentPhotoPrecheck(response.data);
}

/** 下「拍照」指令（TakePhoto）。返回更新后的这一行，里面带着刚下的这条（latestPhotoCommand）。 */
export async function postDeviceAgentPhotoCommand(deviceId: string, request: DeviceAgentPhotoRequest): Promise<DeviceAgentDevice> {
  const apiClient = await getApiClient();
  const response = await apiClient.post(buildDeviceAgentDevicePath(deviceId, "photo"), request);
  return normalizeDeviceAgentDevice(response.data);
}

/** 一台平板最近 days 天的远程照片（ViewPhoto，no-store），只有元数据，新的在前。 */
export async function fetchDeviceAgentPhotos(
  deviceId: string,
  days = DEVICE_AGENT_DEFAULT_PHOTO_DAYS,
): Promise<DeviceAgentPhotoList> {
  const apiClient = await getApiClient();
  const response = await apiClient.get(buildDeviceAgentDevicePath(deviceId, "photos"), {
    params: { days: clampDeviceAgentPhotoDays(days) },
    headers: NO_STORE_HEADERS,
  });
  return normalizeDeviceAgentPhotoList(response.data);
}

/**
 * 取一张照片（ViewPhoto），返回内存里的 data:image/jpeg;base64 地址，只交给调用方放进组件状态。
 * 服务端每次调用记一条「查看」审计；调用方负责同一张图在本屏内只取一次（photo-images.ts）。
 * 失败时抛出带 code 的错误：DEVICE_AGENT_PHOTO_NOT_FOUND（已删除 / 已过期）、DEVICE_AGENT_PHOTO_STORAGE_UNAVAILABLE 等。
 */
export async function fetchDeviceAgentPhotoDataUri(photoId: string, signal?: AbortSignal): Promise<string> {
  const path = buildDeviceAgentPhotoPath(photoId);
  if (!path) throw photoError("DEVICE_AGENT_PHOTO_NOT_FOUND");
  const apiClient = await getApiClient();
  let data: unknown;
  try {
    const response = await apiClient.get(path, {
      responseType: "arraybuffer",
      timeout: DEVICE_AGENT_PHOTO_TIMEOUT_MS,
      signal,
      headers: { ...NO_STORE_HEADERS, Accept: "image/jpeg", "X-Skip-Center-Log": "1" },
    });
    data = response.data;
  } catch (error) {
    const response = asRecord(asRecord(error).response);
    const code = readDeviceAgentBinaryErrorCode(response.data);
    // 二进制错误体里的错误码挪到 code 上，让 getDeviceAgentErrorCode 能读到；取消请求原样抛出。
    throw code ? Object.assign(new Error(code), { code, cause: error }) : error;
  }
  return toDeviceAgentPhotoDataUri(data);
}

/** 标记丢失前检查（LostMode，no-store）：能不能标记、能不能设 PIN、是不是很可能正在使用、能不能勾自动拍照。打开标记弹层时调。 */
export async function fetchDeviceAgentLostPrecheck(deviceId: string): Promise<DeviceAgentLostPrecheck> {
  const apiClient = await getApiClient();
  const response = await apiClient.get(buildDeviceAgentDevicePath(deviceId, "lost-precheck"), { headers: NO_STORE_HEADERS });
  return normalizeDeviceAgentLostPrecheck(response.data);
}

/** 标记丢失（LostMode；勾自动拍照还要 TakePhoto）。平板联网后锁屏、显示留言；返回新建的案件。 */
export async function postDeviceAgentMarkLost(deviceId: string, request: DeviceAgentMarkLostRequest): Promise<DeviceAgentLostCase> {
  const apiClient = await getApiClient();
  const response = await apiClient.post(buildDeviceAgentDevicePath(deviceId, "lost"), request);
  return requireLostCase(normalizeDeviceAgentLostCase(response.data));
}

/** 一个丢失案件的详情与时间线（LostMode，no-store），不含 PIN。 */
export async function fetchDeviceAgentLostCase(caseId: number): Promise<DeviceAgentLostCaseDetail> {
  const apiClient = await getApiClient();
  const response = await apiClient.get(buildDeviceAgentLostCasePath(caseId), { headers: NO_STORE_HEADERS });
  return requireLostCase(normalizeDeviceAgentLostCaseDetail(response.data));
}

/** 改锁屏留言与电话（LostMode）。平板下次同步时换上。 */
export async function postDeviceAgentEditLostCase(caseId: number, request: DeviceAgentEditLostCaseRequest): Promise<DeviceAgentLostCase> {
  const apiClient = await getApiClient();
  const response = await apiClient.post(buildDeviceAgentLostCasePath(caseId, "edit"), request);
  return requireLostCase(normalizeDeviceAgentLostCase(response.data));
}

/** 「知道了」（LostMode）：有人看到这次重新联网了，列表不再标红。 */
export async function postDeviceAgentAcknowledgeLostCase(caseId: number): Promise<DeviceAgentLostCase> {
  const apiClient = await getApiClient();
  const response = await apiClient.post(buildDeviceAgentLostCasePath(caseId, "acknowledge"), {});
  return requireLostCase(normalizeDeviceAgentLostCase(response.data));
}

/** 自动拍照续期 72 小时（LostMode + TakePhoto）/ 停止（只要 LostMode）。续期要再确认一次，所以带 acknowledged。 */
export async function postDeviceAgentLostAutoPhoto(caseId: number, action: DeviceAgentLostAutoPhotoAction): Promise<DeviceAgentLostCase> {
  const apiClient = await getApiClient();
  const response = await apiClient.post(buildDeviceAgentLostCasePath(caseId, "auto-photo"), { action, acknowledged: action === "extend" });
  return requireLostCase(normalizeDeviceAgentLostCase(response.data));
}

/** 已找回 / 误标（LostMode）。平板联网后才解锁、清 PIN，确认后结案。 */
export async function postDeviceAgentLostFound(caseId: number, request: DeviceAgentLostFoundRequest): Promise<DeviceAgentLostCase> {
  const apiClient = await getApiClient();
  const response = await apiClient.post(buildDeviceAgentLostCasePath(caseId, "found"), request);
  return requireLostCase(normalizeDeviceAgentLostCase(response.data));
}

/** 强制结案（LostMode）：平板吊销或刷机重新登记、等不到确认时用。只收「等平板确认」的案件，PIN 随之删掉。 */
export async function postDeviceAgentLostForceClose(caseId: number, request: DeviceAgentLostForceCloseRequest): Promise<DeviceAgentLostCase> {
  const apiClient = await getApiClient();
  const response = await apiClient.post(buildDeviceAgentLostCasePath(caseId, "force-close"), request);
  return requireLostCase(normalizeDeviceAgentLostCase(response.data));
}

/** 案件期间的轨迹（ViewLocation，no-store），新的在前。坐标是敏感信息：只在人点开轨迹时取。 */
export async function fetchDeviceAgentLostTrack(caseId: number): Promise<DeviceAgentLostTrack> {
  const apiClient = await getApiClient();
  const response = await apiClient.get(buildDeviceAgentLostCasePath(caseId, "locations"), { headers: NO_STORE_HEADERS });
  return normalizeDeviceAgentLostTrack(response.data);
}

/**
 * 看解锁 PIN（ViewLostPin）。主后台每调一次记一条审计，所以只在人点了「显示」时调，不预取、不重试、不进查询缓存。
 * 响应体不进中心日志；PIN 只交给 createDeviceAgentLostPinViewer，30 秒后清掉。
 * 用 POST 不用 GET：iOS 会把 GET 的小响应写进系统缓存文件 Cache.db，带 no-store 也一样（见 face-match/http-cache-scrub.ts），PIN 会留在手机上。
 */
export async function fetchDeviceAgentLostPin(caseId: number, signal?: AbortSignal): Promise<DeviceAgentLostPin> {
  const apiClient = await getApiClient();
  const response = await apiClient.post(buildDeviceAgentLostCasePath(caseId, "pin"), {}, {
    signal,
    headers: { ...NO_STORE_HEADERS, "X-Skip-Center-Log": "1" },
  });
  return parseDeviceAgentLostPin(response.data);
}

/**
 * 改这台平板的锁机设置（DeviceRegistration.Manage）：跟随策略 / 强制锁机 / 强制不锁 + 选填备注。
 * 返回改完的这一行（含「总部要求锁不锁、来源」）；什么都没变时主后台不写记录、照样回当前这一行。已吊销的平板会被拒。
 */
export async function putDeviceAgentKioskOverride(
  deviceId: string,
  request: DeviceAgentKioskOverrideRequest,
): Promise<DeviceAgentDevice> {
  const apiClient = await getApiClient();
  const response = await apiClient.put(buildDeviceAgentDevicePath(deviceId, "kiosk-override"), request);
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

/**
 * 生成开通码（DeviceRegistration.Manage）。响应里有明文，请求也带 no-store（服务端同样回 no-store）；
 * 结果只交给开通页的组件状态，不进查询缓存。备注为空时不带这个字段（与网页端一致）。
 */
export async function createDeviceAgentEnrollmentToken(
  request: DeviceAgentCreateEnrollmentTokenRequest,
): Promise<DeviceAgentEnrollmentToken> {
  const apiClient = await getApiClient();
  const note = request.note?.trim();
  const response = await apiClient.post(
    `${DEVICE_AGENT_API_BASE}/enrollment-tokens`,
    { storeCode: request.storeCode, validMinutes: request.validMinutes, ...(note ? { note } : {}) },
    { headers: NO_STORE_HEADERS },
  );
  return normalizeDeviceAgentEnrollmentToken(response.data);
}

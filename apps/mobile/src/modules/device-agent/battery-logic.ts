// 设备管家 · 电池监控的纯逻辑（不依赖 React Native）：列表卡片的电池一行、「电池异常」筛选、详情「电池」页签。
// 规则照网页端 apps/web/src/pages/PosAdmin/DeviceAgent/batteryLogic.ts（同名同义，改那边要同步这里）。
// 电池数据全部来自平板上报，属不可信内容：枚举只认安卓常量原值，认不出的按原数字显示，不当文案键用。
import type {
  DeviceAgentBatteryAlert,
  DeviceAgentBatteryAlertSeverity,
  DeviceAgentBatteryAlertType,
  DeviceAgentBatteryCurrent,
  DeviceAgentBatteryUnavailableReason,
  DeviceAgentDevice,
  DeviceAgentHeartbeatBattery,
} from "./types";

/** 告警类型（与主后台常量一致）；认识的翻成人话，其余按原文显示。 */
export const DEVICE_AGENT_BATTERY_ALERT_TYPES: DeviceAgentBatteryAlertType[] = [
  "CHRONIC_HEAT",
  "OVERHEAT",
  "PLUGGED_DRAIN",
  "NOT_CHARGING",
  "BATTERY_HEALTH",
  "HIGH_CYCLE_COUNT",
  "LOW_BATTERY",
];

export const DEVICE_AGENT_BATTERY_UNAVAILABLE_REASONS: DeviceAgentBatteryUnavailableReason[] = [
  "NOT_REPORTED",
  "UNSUPPORTED_SDK",
  "PERMISSION_DENIED",
  "ERROR",
];

/** 详情里要翻成人话的几个枚举字段认识的取值（安卓常量原值）；不在名单里的按原数字显示。 */
export const DEVICE_AGENT_BATTERY_CODES = {
  status: [1, 2, 3, 4, 5],
  health: [1, 2, 3, 4, 5, 6, 7],
  thermalStatus: [0, 1, 2, 3, 4, 5, 6],
} as const;

export type DeviceAgentBatteryCodeField = keyof typeof DEVICE_AGENT_BATTERY_CODES;

/** 健康状态里需要人看的取值：过热、损坏、过压、未知故障、过冷。 */
const ABNORMAL_HEALTH_CODES = new Set([3, 4, 5, 6, 7]);
/** 温控级别 3（严重）起需要人看（与主后台写死的温控门槛一致）。 */
const ABNORMAL_THERMAL_STATUS_FROM = 3;

/** 认识的取值返回它的文案键片段（数字转字符串），认不出返回 null。 */
export function getDeviceAgentBatteryCodeKey(field: DeviceAgentBatteryCodeField, value: number | null | undefined): string | null {
  return typeof value === "number" && (DEVICE_AGENT_BATTERY_CODES[field] as readonly number[]).includes(value) ? String(value) : null;
}

export function isDeviceAgentBatteryHealthAbnormal(health: number | null | undefined): boolean {
  return typeof health === "number" && ABNORMAL_HEALTH_CODES.has(health);
}

export function isDeviceAgentThermalStatusAbnormal(thermalStatus: number | null | undefined): boolean {
  return typeof thermalStatus === "number" && thermalStatus >= ABNORMAL_THERMAL_STATUS_FROM;
}

export function getDeviceAgentBatteryAlertType(alertType: string | null | undefined): DeviceAgentBatteryAlertType | null {
  return alertType && (DEVICE_AGENT_BATTERY_ALERT_TYPES as string[]).includes(alertType) ? (alertType as DeviceAgentBatteryAlertType) : null;
}

// ---------- 插电 ----------

/** 插电来源（plugged 位掩码）：1 交流、2 USB、4 无线、8 底座；别的位归成 other。 */
export type DeviceAgentPlugSource = "ac" | "usb" | "wireless" | "dock" | "other";

const PLUG_BITS: [number, DeviceAgentPlugSource][] = [[1, "ac"], [2, "usb"], [4, "wireless"], [8, "dock"]];
const KNOWN_PLUG_MASK = 1 | 2 | 4 | 8;

/** 把 plugged 位掩码翻成来源列表：空数组 = 没插电（0）；读不到或不是非负整数返回 null（未知，不能当没插电）。 */
export function getDeviceAgentPlugSources(plugged: number | null | undefined): DeviceAgentPlugSource[] | null {
  if (typeof plugged !== "number" || !Number.isInteger(plugged) || plugged < 0) return null;
  const sources = PLUG_BITS.filter(([bit]) => (plugged & bit) !== 0).map(([, source]) => source);
  if ((plugged & ~KNOWN_PLUG_MASK) !== 0) sources.push("other");
  return sources;
}

/** 插着电没有：true / false；读不到为 null。 */
export function isDeviceAgentBatteryPlugged(plugged: number | null | undefined): boolean | null {
  const sources = getDeviceAgentPlugSources(plugged);
  return sources === null ? null : sources.length > 0;
}

// ---------- 数值格式 ----------

const isFiniteNumber = (value: number | null | undefined): value is number => typeof value === "number" && Number.isFinite(value);

/** 0.1 ℃ 的整数 → 「34.5 ℃」；读不到返回 null。 */
export function formatDeviceAgentBatteryTemperature(deciC: number | null | undefined): string | null {
  return isFiniteNumber(deciC) ? `${(deciC / 10).toFixed(1)} ℃` : null;
}

export function formatDeviceAgentBatteryPercent(value: number | null | undefined): string | null {
  return isFiniteNumber(value) ? `${Math.round(value)}%` : null;
}

/** 毫伏 → 「4.31 V」。 */
export function formatDeviceAgentBatteryVoltage(millivolts: number | null | undefined): string | null {
  return isFiniteNumber(millivolts) ? `${(millivolts / 1000).toFixed(2)} V` : null;
}

/** 毫安时 → 「9650 mAh」。 */
export function formatDeviceAgentBatteryCapacity(mah: number | null | undefined): string | null {
  return isFiniteNumber(mah) ? `${Math.round(mah)} mAh` : null;
}

// ---------- 列表卡片的电池一行 ----------

/**
 * 卡片上电池一行显示哪一种（照网页端 getDeviceAgentBatteryCellState）：
 * - neverReported：平板还没上报过心跳（在线状态已经说明，这一行不显示）；
 * - notReporting：有心跳但不带电池一节（管家版本过旧）；
 * - unreadable：说是上报了，但当前状态读不懂；
 * - ok：有当前状态。
 * 以心跳里真有没有数据为准：主后台没带 batteryReporting（旧版）但心跳里有电池一节时照样显示。
 */
export type DeviceAgentBatteryCellState = "neverReported" | "notReporting" | "unreadable" | "ok";

export function getDeviceAgentBatteryCellState(device: DeviceAgentDevice): DeviceAgentBatteryCellState {
  if (!device.lastHeartbeatAtUtc) return "neverReported";
  if (device.lastHeartbeat?.battery?.current) return "ok";
  return device.batteryReporting ? "unreadable" : "notReporting";
}

/** 卡片上的三段：电量、插没插电、温度；读不到的段为 null（拼接时跳过）。 */
export interface DeviceAgentBatterySummary {
  level: string | null;
  plugged: boolean | null;
  temperature: string | null;
}

export function getDeviceAgentBatterySummary(current: DeviceAgentBatteryCurrent): DeviceAgentBatterySummary {
  return {
    level: formatDeviceAgentBatteryPercent(current.level),
    plugged: isDeviceAgentBatteryPlugged(current.plugged),
    temperature: formatDeviceAgentBatteryTemperature(current.temperatureDeciC),
  };
}

// ---------- 详情逐项 ----------

/** 详情里逐项显示的数值字段（技术类、是否在位不显示）。 */
export type DeviceAgentBatteryNumericField = Exclude<keyof DeviceAgentBatteryCurrent, "atMs" | "technology" | "present">;

/**
 * 一个字段现在显示什么：有值显示值；没有值时看管家写的原因（只有能力类字段会写），
 * 没写原因的按「本机型不提供」处理（NOT_REPORTED）。有值优先：管家偶尔同时写了值和原因时，值才是真的读到了。
 */
export type DeviceAgentBatteryFieldState =
  | { kind: "value"; value: number }
  | { kind: "unavailable"; reason: DeviceAgentBatteryUnavailableReason };

export function getDeviceAgentBatteryFieldState(
  battery: DeviceAgentHeartbeatBattery,
  field: DeviceAgentBatteryNumericField,
): DeviceAgentBatteryFieldState {
  const value = battery.current?.[field];
  if (isFiniteNumber(value)) return { kind: "value", value };
  const reason = (battery.unavailable as Partial<Record<string, DeviceAgentBatteryUnavailableReason>>)[field];
  return { kind: "unavailable", reason: reason ?? "NOT_REPORTED" };
}

// ---------- 告警 ----------

function parseTime(value: string | null): number {
  const time = value ? Date.parse(value) : Number.NaN;
  return Number.isNaN(time) ? 0 : time;
}

/**
 * 未结的告警（列表接口只给未结的，这里再按 closedAtUtc 收一遍），按级别降序、开始时间降序；同级同时保持原顺序。
 * 第一条就是「最严重的一条」。
 */
export function getDeviceAgentOpenBatteryAlerts(device: Pick<DeviceAgentDevice, "batteryAlerts">): DeviceAgentBatteryAlert[] {
  return device.batteryAlerts
    .map((alert, index) => ({ alert, index }))
    .filter((entry) => !entry.alert.closedAtUtc)
    .sort((left, right) =>
      right.alert.severity - left.alert.severity
      || parseTime(right.alert.openedAtUtc) - parseTime(left.alert.openedAtUtc)
      || left.index - right.index,
    )
    .map((entry) => entry.alert);
}

/** 一台平板未结告警里最高的级别；没有告警为 0。 */
export function getDeviceAgentBatteryMaxSeverity(device: Pick<DeviceAgentDevice, "batteryAlerts">): 0 | DeviceAgentBatteryAlertSeverity {
  return getDeviceAgentOpenBatteryAlerts(device)[0]?.severity ?? 0;
}

/**
 * 「电池异常」：有未结告警。已吊销的不算：它的数据是旧的，卡片上只留标题和吊销日期、不显示电池（与「锁机中」同一口径）。
 * 这一点与网页端的「只看电池异常」不同（网页端不排除已吊销的）。
 */
export function isDeviceAgentBatteryAbnormal(device: DeviceAgentDevice): boolean {
  return !device.revokedAtUtc && getDeviceAgentBatteryMaxSeverity(device) > 0;
}

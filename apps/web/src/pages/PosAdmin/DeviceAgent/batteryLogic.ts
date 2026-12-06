import type {
  DeviceAgentBatteryAlert,
  DeviceAgentBatteryAlertSeverity,
  DeviceAgentBatteryAlertType,
  DeviceAgentBatteryCurrent,
  DeviceAgentBatteryUnavailableReason,
  DeviceAgentDevice,
  DeviceAgentHeartbeatBattery,
} from '../../../types/deviceAgent'

// ---------- 设备管家电池监控（第 1 期）：列表「电池」列、筛选、详情「电池」一节用到的纯逻辑 ----------

/** 告警类型（与主后台常量一致）；认识的翻成人话，其余按原文显示。 */
export const DEVICE_AGENT_BATTERY_ALERT_TYPES: DeviceAgentBatteryAlertType[] = [
  'CHRONIC_HEAT',
  'OVERHEAT',
  'PLUGGED_DRAIN',
  'NOT_CHARGING',
  'BATTERY_HEALTH',
  'HIGH_CYCLE_COUNT',
  'LOW_BATTERY',
]

export const DEVICE_AGENT_BATTERY_UNAVAILABLE_REASONS: DeviceAgentBatteryUnavailableReason[] = [
  'NOT_REPORTED',
  'UNSUPPORTED_SDK',
  'PERMISSION_DENIED',
  'ERROR',
]

/**
 * 几个枚举字段认识的取值（安卓常量原值），用来拼文案键；不在名单里的按原数字显示，不当文案键用。
 * capacityLevel 的 −1 表示系统不支持这个字段。
 */
export const DEVICE_AGENT_BATTERY_CODES = {
  status: [1, 2, 3, 4, 5],
  health: [1, 2, 3, 4, 5, 6, 7],
  chargingState: [1, 2, 3, 4, 5],
  capacityLevel: [-1, 0, 1, 2, 3, 4, 5],
  thermalStatus: [0, 1, 2, 3, 4, 5, 6],
} as const

export type DeviceAgentBatteryCodeField = keyof typeof DEVICE_AGENT_BATTERY_CODES

/** 认识的取值返回它的文案键片段（数字转字符串），认不出返回 null。 */
export function getDeviceAgentBatteryCodeKey(field: DeviceAgentBatteryCodeField, value: number | null | undefined) {
  return typeof value === 'number' && (DEVICE_AGENT_BATTERY_CODES[field] as readonly number[]).includes(value)
    ? String(value)
    : null
}

export function getDeviceAgentBatteryAlertType(alertType: string | null | undefined): DeviceAgentBatteryAlertType | null {
  return alertType && (DEVICE_AGENT_BATTERY_ALERT_TYPES as string[]).includes(alertType)
    ? alertType as DeviceAgentBatteryAlertType
    : null
}

/** 插电来源（plugged 位掩码）：1 交流、2 USB、4 无线、8 底座；别的位归成 other。 */
export type DeviceAgentPlugSource = 'ac' | 'usb' | 'wireless' | 'dock' | 'other'

const PLUG_BITS: [number, DeviceAgentPlugSource][] = [[1, 'ac'], [2, 'usb'], [4, 'wireless'], [8, 'dock']]
const KNOWN_PLUG_MASK = 1 | 2 | 4 | 8

/**
 * 把 plugged 位掩码翻成来源列表：空数组 = 没插电（0）；读不到或不是非负整数返回 null（未知，不能当没插电）。
 */
export function getDeviceAgentPlugSources(plugged: number | null | undefined): DeviceAgentPlugSource[] | null {
  if (typeof plugged !== 'number' || !Number.isInteger(plugged) || plugged < 0) {
    return null
  }
  const sources = PLUG_BITS.filter(([bit]) => (plugged & bit) !== 0).map(([, source]) => source)
  if ((plugged & ~KNOWN_PLUG_MASK) !== 0) {
    sources.push('other')
  }
  return sources
}

/** 插着电没有：true / false；读不到为 null。 */
export function isDeviceAgentBatteryPlugged(plugged: number | null | undefined): boolean | null {
  const sources = getDeviceAgentPlugSources(plugged)
  return sources === null ? null : sources.length > 0
}

/** 0.1 ℃ 的整数 → 「34.5 ℃」；读不到返回 null。 */
export function formatDeviceAgentBatteryTemperature(deciC: number | null | undefined) {
  return typeof deciC === 'number' && Number.isFinite(deciC) ? `${(deciC / 10).toFixed(1)} ℃` : null
}

/** ℃ 的小数（机身温度）→ 「36.2 ℃」。 */
export function formatDeviceAgentCelsius(celsius: number | null | undefined) {
  return typeof celsius === 'number' && Number.isFinite(celsius) ? `${celsius.toFixed(1)} ℃` : null
}

export function formatDeviceAgentBatteryPercent(value: number | null | undefined) {
  return typeof value === 'number' && Number.isFinite(value) ? `${Math.round(value)}%` : null
}

/** 毫伏 → 「4.31 V」。 */
export function formatDeviceAgentBatteryVoltage(millivolts: number | null | undefined) {
  return typeof millivolts === 'number' && Number.isFinite(millivolts) ? `${(millivolts / 1000).toFixed(2)} V` : null
}

/** 微安时 → 「8750 mAh」。 */
export function formatDeviceAgentBatteryCharge(microampHours: number | null | undefined) {
  return typeof microampHours === 'number' && Number.isFinite(microampHours)
    ? `${Math.round(microampHours / 1000)} mAh`
    : null
}

/** 微安 → 「+1250 mA」：安卓约定正数为充入电池、负数为从电池放出，带上符号方便看方向。 */
export function formatDeviceAgentBatteryCurrent(microamps: number | null | undefined) {
  if (typeof microamps !== 'number' || !Number.isFinite(microamps)) {
    return null
  }
  const milliamps = Math.round(microamps / 1000)
  return `${milliamps > 0 ? '+' : ''}${milliamps} mA`
}

/**
 * 列表「电池」列显示哪一种：
 * - neverReported：平板还没上报过心跳（状态列已经说明，这里只放 --）；
 * - notReporting：有心跳但不带电池一节（管家版本过旧）；
 * - unreadable：说是上报了，但当前状态读不懂；
 * - ok：有当前状态。
 * 以心跳里真有没有数据为准：主后台没带 batteryReporting（旧版）但心跳里有电池一节时照样显示。
 */
export type DeviceAgentBatteryCellState = 'neverReported' | 'notReporting' | 'unreadable' | 'ok'

export function getDeviceAgentBatteryCellState(device: DeviceAgentDevice): DeviceAgentBatteryCellState {
  if (!device.lastHeartbeatAtUtc) {
    return 'neverReported'
  }
  if (device.lastHeartbeat?.battery?.current) {
    return 'ok'
  }
  return device.batteryReporting ? 'unreadable' : 'notReporting'
}

/** 列表单元格的三段：电量、插没插电、温度；读不到的段为 null（拼接时跳过）。 */
export interface DeviceAgentBatterySummary {
  level: string | null
  plugged: boolean | null
  temperature: string | null
}

export function getDeviceAgentBatterySummary(current: DeviceAgentBatteryCurrent): DeviceAgentBatterySummary {
  return {
    level: formatDeviceAgentBatteryPercent(current.level),
    plugged: isDeviceAgentBatteryPlugged(current.plugged),
    temperature: formatDeviceAgentBatteryTemperature(current.temperatureDeciC),
  }
}

/** 详情里逐项显示的数值字段（技术类、是否在位不显示）。 */
export type DeviceAgentBatteryNumericField = Exclude<keyof DeviceAgentBatteryCurrent, 'atMs' | 'technology' | 'present'>

/**
 * 一个字段现在显示什么：有值显示值；没有值时，能力类字段看管家写的原因；都没有就是 --。
 * 有值优先：管家偶尔同时写了值和原因时，值才是真的读到了。
 */
export type DeviceAgentBatteryFieldState =
  | { kind: 'value'; value: number }
  | { kind: 'unavailable'; reason: DeviceAgentBatteryUnavailableReason }
  | { kind: 'empty' }

export function getDeviceAgentBatteryFieldState(
  battery: DeviceAgentHeartbeatBattery,
  field: DeviceAgentBatteryNumericField,
): DeviceAgentBatteryFieldState {
  const value = battery.current?.[field]
  if (typeof value === 'number' && Number.isFinite(value)) {
    return { kind: 'value', value }
  }
  const reason = (battery.unavailable as Partial<Record<string, DeviceAgentBatteryUnavailableReason>>)[field]
  return reason ? { kind: 'unavailable', reason } : { kind: 'empty' }
}

/** 一台平板未结告警里最高的级别；没有告警为 0。 */
export function getDeviceAgentBatteryMaxSeverity(device: DeviceAgentDevice): 0 | DeviceAgentBatteryAlertSeverity {
  return device.batteryAlerts.reduce<0 | DeviceAgentBatteryAlertSeverity>(
    (max, alert) => (alert.severity > max ? alert.severity : max),
    0,
  )
}

/**
 * 「电池异常」筛选：只留有未结告警的平板，按最高级别降序（告警在前、关注在后）；同级保持原来的顺序。
 */
export function filterDeviceAgentBatteryAbnormal(devices: DeviceAgentDevice[]): DeviceAgentDevice[] {
  return devices
    .map((device, index) => ({ device, index, severity: getDeviceAgentBatteryMaxSeverity(device) }))
    .filter((entry) => entry.severity > 0)
    .sort((left, right) => right.severity - left.severity || left.index - right.index)
    .map((entry) => entry.device)
}

function parseTime(value: string | null) {
  const time = value ? Date.parse(value) : Number.NaN
  return Number.isNaN(time) ? 0 : time
}

/**
 * 详情里告警的顺序：未结的在前（级别降序、开始时间降序），再列已结案的（开始时间降序，与接口一致）。
 */
export function sortDeviceAgentBatteryAlerts(alerts: DeviceAgentBatteryAlert[]): DeviceAgentBatteryAlert[] {
  return alerts
    .map((alert, index) => ({ alert, index }))
    .sort((left, right) => {
      const leftOpen = left.alert.closedAtUtc ? 0 : 1
      const rightOpen = right.alert.closedAtUtc ? 0 : 1
      if (leftOpen !== rightOpen) {
        return rightOpen - leftOpen
      }
      if (leftOpen === 1 && left.alert.severity !== right.alert.severity) {
        return right.alert.severity - left.alert.severity
      }
      return parseTime(right.alert.openedAtUtc) - parseTime(left.alert.openedAtUtc) || left.index - right.index
    })
    .map((entry) => entry.alert)
}

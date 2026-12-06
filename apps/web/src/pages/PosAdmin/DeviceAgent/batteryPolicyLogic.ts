import {
  DEVICE_AGENT_BATTERY_THRESHOLD_KEYS,
  createDefaultDeviceAgentBatteryThresholds,
} from '../../../services/deviceAgentService'
import type {
  DeviceAgentBatteryAlertType,
  DeviceAgentBatteryHealthEstimate,
  DeviceAgentBatteryThresholdKey,
  DeviceAgentBatteryThresholds,
} from '../../../types/deviceAgent'

// ---------- 设备管家电池监控（第 2 期）：策略页的判定阈值、详情里的估算健康度 ----------

export interface DeviceAgentBatteryThresholdRange {
  min: number
  max: number
}

/**
 * 每项阈值能填的范围（含两端），与三端契约第 1 节一致。
 * 依赖另一项的下限 / 上限（例如告警天数不少于关注天数）这里只写绝对范围，跨项约束见 DEVICE_AGENT_BATTERY_THRESHOLD_ORDER。
 */
export const DEVICE_AGENT_BATTERY_THRESHOLD_RANGES: Record<DeviceAgentBatteryThresholdKey, DeviceAgentBatteryThresholdRange> = {
  overheatC: { min: 45, max: 70 },
  hotDayMinutes: { min: 10, max: 720 },
  chronicHeatWatchDays: { min: 1, max: 7 },
  chronicHeatAlertDays: { min: 1, max: 7 },
  drainWatch60MinPercent: { min: 1, max: 50 },
  drainWatch4HourPercent: { min: 1, max: 50 },
  drainAlert2HourPercent: { min: 1, max: 50 },
  drainCriticalLevel: { min: 0, max: 99 },
  notChargingWatchMinutes: { min: 10, max: 210 },
  notChargingAlertMinutes: { min: 10, max: 210 },
  notChargingLevelCeiling: { min: 1, max: 100 },
  lowBatteryWatchLevel: { min: 1, max: 99 },
  lowBatteryAlertLevel: { min: 0, max: 99 },
  cycleCountWatch: { min: 1, max: 100_000 },
  cycleCountAlert: { min: 1, max: 100_000 },
}

export type DeviceAgentBatteryThresholdUnit = 'celsius' | 'minutes' | 'days' | 'percent' | 'cycles'

export const DEVICE_AGENT_BATTERY_THRESHOLD_UNITS: Record<DeviceAgentBatteryThresholdKey, DeviceAgentBatteryThresholdUnit> = {
  overheatC: 'celsius',
  hotDayMinutes: 'minutes',
  chronicHeatWatchDays: 'days',
  chronicHeatAlertDays: 'days',
  drainWatch60MinPercent: 'percent',
  drainWatch4HourPercent: 'percent',
  drainAlert2HourPercent: 'percent',
  drainCriticalLevel: 'percent',
  notChargingWatchMinutes: 'minutes',
  notChargingAlertMinutes: 'minutes',
  notChargingLevelCeiling: 'percent',
  lowBatteryWatchLevel: 'percent',
  lowBatteryAlertLevel: 'percent',
  cycleCountWatch: 'cycles',
  cycleCountAlert: 'cycles',
}

export type DeviceAgentBatteryThresholdGroupKey =
  | 'overheat'
  | 'chronicHeat'
  | 'pluggedDrain'
  | 'notCharging'
  | 'lowBattery'
  | 'cycleCount'

export interface DeviceAgentBatteryThresholdGroup {
  key: DeviceAgentBatteryThresholdGroupKey
  /** 组标题直接用告警类型的名字，与列表、详情里的告警标签同一个叫法。 */
  alertType: DeviceAgentBatteryAlertType
  fields: DeviceAgentBatteryThresholdKey[]
}

/** 策略页按规则分组显示，顺序：过热、长期发热、插电掉电、充不进电、快没电、循环次数。每项恰好出现一次。 */
export const DEVICE_AGENT_BATTERY_THRESHOLD_GROUPS: DeviceAgentBatteryThresholdGroup[] = [
  { key: 'overheat', alertType: 'OVERHEAT', fields: ['overheatC'] },
  {
    key: 'chronicHeat',
    alertType: 'CHRONIC_HEAT',
    fields: ['hotDayMinutes', 'chronicHeatWatchDays', 'chronicHeatAlertDays'],
  },
  {
    key: 'pluggedDrain',
    alertType: 'PLUGGED_DRAIN',
    fields: ['drainWatch60MinPercent', 'drainWatch4HourPercent', 'drainAlert2HourPercent', 'drainCriticalLevel'],
  },
  {
    key: 'notCharging',
    alertType: 'NOT_CHARGING',
    fields: ['notChargingWatchMinutes', 'notChargingAlertMinutes', 'notChargingLevelCeiling'],
  },
  { key: 'lowBattery', alertType: 'LOW_BATTERY', fields: ['lowBatteryWatchLevel', 'lowBatteryAlertLevel'] },
  { key: 'cycleCount', alertType: 'HIGH_CYCLE_COUNT', fields: ['cycleCountWatch', 'cycleCountAlert'] },
]

export interface DeviceAgentBatteryThresholdOrderRule {
  /** 出错时提示挂在这一项下面。 */
  alert: DeviceAgentBatteryThresholdKey
  watch: DeviceAgentBatteryThresholdKey
  /** atLeast：告警值不能低于关注值；atMost：告警值不能高于关注值（快没电是电量越低越严重）。 */
  direction: 'atLeast' | 'atMost'
}

/** 跨项约束（契约里写成「范围下限 / 上限是另一项」的那几项）；相等允许。 */
export const DEVICE_AGENT_BATTERY_THRESHOLD_ORDER: DeviceAgentBatteryThresholdOrderRule[] = [
  { alert: 'chronicHeatAlertDays', watch: 'chronicHeatWatchDays', direction: 'atLeast' },
  { alert: 'notChargingAlertMinutes', watch: 'notChargingWatchMinutes', direction: 'atLeast' },
  { alert: 'lowBatteryAlertLevel', watch: 'lowBatteryWatchLevel', direction: 'atMost' },
  { alert: 'cycleCountAlert', watch: 'cycleCountWatch', direction: 'atLeast' },
]

export type DeviceAgentBatteryThresholdIssueCode =
  | 'batteryThresholdRange'
  | 'batteryThresholdBelowWatch'
  | 'batteryThresholdAboveWatch'

export interface DeviceAgentBatteryThresholdIssue {
  code: DeviceAgentBatteryThresholdIssueCode
  field: DeviceAgentBatteryThresholdKey
  /** batteryThresholdRange 时带出可填范围。 */
  min?: number
  max?: number
  /** 跨项约束时带出对应的关注值。 */
  value?: number
}

function isInRange(value: unknown, range: DeviceAgentBatteryThresholdRange): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= range.min && value <= range.max
}

/**
 * 判定阈值的本地校验：每项是范围内的整数（清空也拦下，不悄悄按默认值保存），再查跨项约束。
 * 只是把提示挂到输入框下面，最终以主后台校验为准。
 */
export function validateDeviceAgentBatteryThresholds(
  thresholds: Partial<DeviceAgentBatteryThresholds> | null | undefined,
): DeviceAgentBatteryThresholdIssue[] {
  const source = thresholds ?? {}
  const issues: DeviceAgentBatteryThresholdIssue[] = []
  for (const key of DEVICE_AGENT_BATTERY_THRESHOLD_KEYS) {
    const range = DEVICE_AGENT_BATTERY_THRESHOLD_RANGES[key]
    if (!isInRange(source[key], range)) {
      issues.push({ code: 'batteryThresholdRange', field: key, min: range.min, max: range.max })
    }
  }
  // 两项都合法时才比大小，免得一个空值引出两条提示。
  for (const rule of DEVICE_AGENT_BATTERY_THRESHOLD_ORDER) {
    const alert = source[rule.alert]
    const watch = source[rule.watch]
    if (!isInRange(alert, DEVICE_AGENT_BATTERY_THRESHOLD_RANGES[rule.alert])
      || !isInRange(watch, DEVICE_AGENT_BATTERY_THRESHOLD_RANGES[rule.watch])) {
      continue
    }
    if (rule.direction === 'atLeast' && alert < watch) {
      issues.push({ code: 'batteryThresholdBelowWatch', field: rule.alert, value: watch })
    } else if (rule.direction === 'atMost' && alert > watch) {
      issues.push({ code: 'batteryThresholdAboveWatch', field: rule.alert, value: watch })
    }
  }
  return issues
}

/** 表单里的阈值是否全是默认值（「恢复默认阈值」按钮据此置灰，折叠标题据此标「已调整」）。 */
export function isDeviceAgentBatteryThresholdsDefault(thresholds: Partial<DeviceAgentBatteryThresholds> | null | undefined) {
  const defaults = createDefaultDeviceAgentBatteryThresholds()
  return DEVICE_AGENT_BATTERY_THRESHOLD_KEYS.every((key) => thresholds?.[key] === defaults[key])
}

// ---------- 估算健康度 ----------

const EMPTY_TEXT = '--'

/** mAh 取整并加千分位（固定按英文习惯的逗号，中英文界面一致）：9650 → 「9,650 mAh」。 */
export function formatDeviceAgentBatteryCapacity(mah: number) {
  return `${Math.round(mah).toLocaleString('en-US')} mAh`
}

/**
 * 详情「估算健康度」一行显示哪句话、带哪些参数（键与参数一起返回，方便单测；组件只管 t(key, params)）：
 * - 有标称容量：「95%（估算满电 9,650 mAh / 标称 10,200 mAh · 12-05）」；
 * - 机型对照表里没有标称容量：只显示估算满电；
 * - 还没有估算结果：说明什么时候才会算。
 * 日期按曲线横轴同一写法只取月-日（每日汇总只看最近，不会跨年混淆）；读不懂写 --。
 */
export type DeviceAgentBatteryHealthMessage =
  | {
      key: 'deviceAgent.battery.health.withPercent'
      params: { percent: string; estimated: string; nominal: string; date: string }
    }
  | { key: 'deviceAgent.battery.health.capacityOnly'; params: { estimated: string; date: string } }
  | { key: 'deviceAgent.battery.health.none'; params: Record<string, never> }

export function getDeviceAgentBatteryHealthMessage(
  health: DeviceAgentBatteryHealthEstimate | null | undefined,
): DeviceAgentBatteryHealthMessage {
  if (!health) {
    return { key: 'deviceAgent.battery.health.none', params: {} }
  }
  const estimated = formatDeviceAgentBatteryCapacity(health.estimatedCapacityMah)
  const date = health.statDate ? health.statDate.slice(5) : EMPTY_TEXT
  if (health.nominalCapacityMah !== null && health.healthPercent !== null) {
    return {
      key: 'deviceAgent.battery.health.withPercent',
      params: {
        percent: `${Math.round(health.healthPercent)}%`,
        estimated,
        nominal: formatDeviceAgentBatteryCapacity(health.nominalCapacityMah),
        date,
      },
    }
  }
  return { key: 'deviceAgent.battery.health.capacityOnly', params: { estimated, date } }
}

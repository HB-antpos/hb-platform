import type {
  DeviceAgentBatteryAlert,
  DeviceAgentBatteryCurrent,
  DeviceAgentDevice,
  DeviceAgentHeartbeat,
} from '../../../types/deviceAgent'
import {
  DEVICE_AGENT_BATTERY_ALERT_TYPES,
  DEVICE_AGENT_BATTERY_CODES,
  DEVICE_AGENT_BATTERY_UNAVAILABLE_REASONS,
  filterDeviceAgentBatteryAbnormal,
  formatDeviceAgentBatteryCharge,
  formatDeviceAgentBatteryCurrent,
  formatDeviceAgentBatteryPercent,
  formatDeviceAgentBatteryTemperature,
  formatDeviceAgentBatteryVoltage,
  formatDeviceAgentCelsius,
  getDeviceAgentBatteryAlertType,
  getDeviceAgentBatteryCellState,
  getDeviceAgentBatteryCodeKey,
  getDeviceAgentBatteryFieldState,
  getDeviceAgentBatteryMaxSeverity,
  getDeviceAgentBatterySummary,
  getDeviceAgentPlugSources,
  isDeviceAgentBatteryPlugged,
  sortDeviceAgentBatteryAlerts,
} from './batteryLogic'
import deviceAgentMessagesEn from './deviceAgentMessages.en.json'
import deviceAgentMessagesZh from './deviceAgentMessages.zh.json'

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message)
  }
}

function assertEqual<T>(actual: T, expected: T, message: string) {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${String(expected)}, got ${String(actual)}`)
  }
}

function current(overrides: Partial<DeviceAgentBatteryCurrent> = {}): DeviceAgentBatteryCurrent {
  return {
    atMs: 1765000000000,
    level: 87,
    status: 2,
    plugged: 1,
    health: 2,
    temperatureDeciC: 345,
    voltageMv: 4310,
    technology: 'Li-ion',
    present: true,
    cycleCount: 132,
    chargingState: 1,
    capacityLevel: null,
    chargeCounterUah: 8750000,
    currentNowUa: 1250000,
    thermalStatus: 0,
    skinTemperatureC: null,
    stateOfHealthPercent: null,
    ...overrides,
  }
}

function heartbeat(battery: DeviceAgentHeartbeat['battery']): DeviceAgentHeartbeat {
  return { apps: [], policyProblems: [], sentAtMs: null, cashier: null, lockReset: null, kiosk: null, sound: null, wakeChannel: null, battery }
}

function alert(overrides: Partial<DeviceAgentBatteryAlert> = {}): DeviceAgentBatteryAlert {
  return {
    id: 1,
    alertType: 'PLUGGED_DRAIN',
    severity: 1,
    openedAtUtc: '2026-12-06T03:05:00Z',
    lastSeenAtUtc: '2026-12-06T04:10:00Z',
    closedAtUtc: null,
    detail: '13:05–14:10 插着电从 62% 掉到 55%',
    ...overrides,
  }
}

function device(overrides: Partial<DeviceAgentDevice> = {}): DeviceAgentDevice {
  return {
    deviceId: 'dev-1',
    storeCode: '1042',
    serialNumber: null,
    manufacturer: null,
    model: null,
    androidRelease: null,
    sdkInt: null,
    securityPatch: null,
    agentVersionCode: null,
    agentVersionName: null,
    isDeviceOwner: true,
    appliedPolicyVersion: null,
    enrolledAtUtc: null,
    lastHeartbeatAtUtc: '2026-12-06T04:10:00Z',
    lastHeartbeat: heartbeat({ current: current(), unavailable: {} }),
    revokedAtUtc: null,
    revokedBy: null,
    canResetLockPassword: false,
    latestLockResetCommand: null,
    kioskState: null,
    kioskNeedsAttention: false,
    kioskAttentionReason: null,
    kioskOverride: 'follow',
    kioskOverrideNote: null,
    kioskOverrideChangedAtUtc: null,
    kioskOverrideChangedBy: null,
    kioskEffectiveLocked: false,
    kioskEffectiveSource: 'store',
    findDeviceInScope: false,
    findDeviceReporting: false,
    canFindDevice: false,
    latestFindCommand: null,
    batteryReporting: true,
    batteryAlerts: [],
    photoInScope: false,
    photoReporting: false,
    canTakePhoto: false,
    photoUnavailableReason: null,
    latestPhotoCommand: null,
    latestPhotoUploadedCount: 0,
    lostCase: null,
    canMarkLost: false,
    lostUnavailableReason: null,
    cashierRegister: null,
    batteryHealth: null,
    ...overrides,
  }
}

// ---------- 插电类型（位掩码） ----------
assertEqual(getDeviceAgentPlugSources(0)?.join(','), '', '0 为没插电')
assertEqual(getDeviceAgentPlugSources(1)?.join(','), 'ac', '1 交流')
assertEqual(getDeviceAgentPlugSources(2)?.join(','), 'usb', '2 USB')
assertEqual(getDeviceAgentPlugSources(4)?.join(','), 'wireless', '4 无线')
assertEqual(getDeviceAgentPlugSources(8)?.join(','), 'dock', '8 底座')
assertEqual(getDeviceAgentPlugSources(3)?.join(','), 'ac,usb', '位掩码可以同时有几种')
assertEqual(getDeviceAgentPlugSources(16)?.join(','), 'other', '认不出的位归成其他，仍算插着电')
assertEqual(getDeviceAgentPlugSources(null), null, '读不到为未知，不能当没插电')
assertEqual(getDeviceAgentPlugSources(-1), null, '负数当读不懂')
assertEqual(getDeviceAgentPlugSources(1.5), null, '小数当读不懂')
assertEqual(isDeviceAgentBatteryPlugged(2), true, 'USB 算插电')
assertEqual(isDeviceAgentBatteryPlugged(0), false, '0 没插电')
assertEqual(isDeviceAgentBatteryPlugged(null), null, '读不到')

// ---------- 数值格式 ----------
assertEqual(formatDeviceAgentBatteryTemperature(345), '34.5 ℃', '0.1 ℃ 的整数换算成摄氏度')
assertEqual(formatDeviceAgentBatteryTemperature(-12), '-1.2 ℃', '零下')
assertEqual(formatDeviceAgentBatteryTemperature(null), null, '读不到')
assertEqual(formatDeviceAgentCelsius(36.24), '36.2 ℃', '机身温度保留 1 位')
assertEqual(formatDeviceAgentBatteryPercent(87), '87%', '电量')
assertEqual(formatDeviceAgentBatteryVoltage(4310), '4.31 V', '毫伏换算成伏')
assertEqual(formatDeviceAgentBatteryCharge(8750000), '8750 mAh', '微安时换算成毫安时')
assertEqual(formatDeviceAgentBatteryCurrent(1250000), '+1250 mA', '充入为正、带加号')
assertEqual(formatDeviceAgentBatteryCurrent(-830000), '-830 mA', '放出为负')
assertEqual(formatDeviceAgentBatteryCurrent(0), '0 mA', '零不带符号')
assertEqual(formatDeviceAgentBatteryCurrent(null), null, '读不到')

// ---------- 枚举取值 ----------
assertEqual(getDeviceAgentBatteryCodeKey('status', 2), '2', '认识的状态')
assertEqual(getDeviceAgentBatteryCodeKey('status', 9), null, '认不出的状态不当文案键用')
assertEqual(getDeviceAgentBatteryCodeKey('capacityLevel', -1), '-1', '容量等级 −1 = 不支持')
assertEqual(getDeviceAgentBatteryCodeKey('thermalStatus', 0), '0', '温控级别 0')
assertEqual(getDeviceAgentBatteryCodeKey('health', null), null, '读不到')
assertEqual(getDeviceAgentBatteryAlertType('OVERHEAT'), 'OVERHEAT', '认识的告警类型')
assertEqual(getDeviceAgentBatteryAlertType('SWOLLEN'), null, '认不出的告警类型按原文显示')

// ---------- 列表单元格 ----------
const summary = getDeviceAgentBatterySummary(current())
assertEqual(summary.level, '87%', '电量')
assertEqual(summary.plugged, true, '插着电')
assertEqual(summary.temperature, '34.5 ℃', '温度')
const emptySummary = getDeviceAgentBatterySummary(current({ level: null, plugged: null, temperatureDeciC: null }))
assert(emptySummary.level === null && emptySummary.plugged === null && emptySummary.temperature === null, '读不到的段都是 null')
assertEqual(getDeviceAgentBatteryCellState(device()), 'ok', '有当前状态')
assertEqual(
  getDeviceAgentBatteryCellState(device({ lastHeartbeatAtUtc: null, lastHeartbeat: null, batteryReporting: false })),
  'neverReported',
  '还没上报过心跳',
)
assertEqual(
  getDeviceAgentBatteryCellState(device({ lastHeartbeat: heartbeat(null), batteryReporting: false })),
  'notReporting',
  '心跳不带电池一节：管家版本过旧',
)
assertEqual(
  getDeviceAgentBatteryCellState(device({ lastHeartbeat: heartbeat({ current: null, unavailable: {} }), batteryReporting: true })),
  'unreadable',
  '说是上报了但当前状态读不懂',
)
assertEqual(
  getDeviceAgentBatteryCellState(device({ batteryReporting: false })),
  'ok',
  '旧版主后台不带 batteryReporting、但心跳里有电池一节：照样显示',
)

// ---------- 详情字段：值 / 原因 / -- ----------
const report = {
  current: current({ cycleCount: null, capacityLevel: null, skinTemperatureC: null, stateOfHealthPercent: 91 }),
  unavailable: { cycleCount: 'UNSUPPORTED_SDK', capacityLevel: 'NOT_REPORTED', stateOfHealthPercent: 'PERMISSION_DENIED' } as const,
}
const cycle = getDeviceAgentBatteryFieldState(report, 'cycleCount')
assert(cycle.kind === 'unavailable' && cycle.reason === 'UNSUPPORTED_SDK', '读不到的能力类字段写原因')
const capacity = getDeviceAgentBatteryFieldState(report, 'capacityLevel')
assert(capacity.kind === 'unavailable' && capacity.reason === 'NOT_REPORTED', '本机型不提供')
assertEqual(getDeviceAgentBatteryFieldState(report, 'skinTemperatureC').kind, 'empty', '数值为 null 又没有原因：--')
const health = getDeviceAgentBatteryFieldState(report, 'stateOfHealthPercent')
assert(health.kind === 'value' && health.value === 91, '有值时以值为准，即使也写了原因')
const level = getDeviceAgentBatteryFieldState(report, 'level')
assert(level.kind === 'value' && level.value === 87, '电量')
assertEqual(getDeviceAgentBatteryFieldState({ current: null, unavailable: {} }, 'level').kind, 'empty', '没有当前状态')

// ---------- 「电池异常」筛选与排序 ----------
const quiet = device({ deviceId: 'quiet' })
const watchA = device({ deviceId: 'watch-a', batteryAlerts: [alert()] })
const alarm = device({ deviceId: 'alarm', batteryAlerts: [alert({ id: 2 }), alert({ id: 3, alertType: 'OVERHEAT', severity: 2 })] })
const watchB = device({ deviceId: 'watch-b', batteryAlerts: [alert({ id: 4, alertType: 'LOW_BATTERY' })] })
assertEqual(getDeviceAgentBatteryMaxSeverity(quiet), 0, '没有告警为 0')
assertEqual(getDeviceAgentBatteryMaxSeverity(alarm), 2, '取最高级别')
assertEqual(
  filterDeviceAgentBatteryAbnormal([quiet, watchA, alarm, watchB]).map((item) => item.deviceId).join(','),
  'alarm,watch-a,watch-b',
  '只留有未结告警的，告警在前；同级保持原来的顺序',
)
assertEqual(filterDeviceAgentBatteryAbnormal([quiet]).length, 0, '都没有告警时为空')

// ---------- 详情里的告警顺序 ----------
const sorted = sortDeviceAgentBatteryAlerts([
  alert({ id: 1, closedAtUtc: '2026-12-01T00:00:00Z', openedAtUtc: '2026-11-30T00:00:00Z' }),
  alert({ id: 2, severity: 1, openedAtUtc: '2026-12-06T03:00:00Z' }),
  alert({ id: 3, severity: 2, openedAtUtc: '2026-12-05T03:00:00Z' }),
  alert({ id: 4, closedAtUtc: '2026-12-04T00:00:00Z', openedAtUtc: '2026-12-03T00:00:00Z' }),
  alert({ id: 5, severity: 1, openedAtUtc: '2026-12-06T05:00:00Z' }),
])
assertEqual(sorted.map((item) => item.id).join(','), '3,5,2,4,1', '未结的在前（级别降序、开始时间降序），再列已结案的（开始时间降序）')

// ---------- 动态拼出来的文案键，中英文都要有 ----------
type Messages = { [key: string]: Messages | string }
function hasMessage(messages: Messages, path: string) {
  let node: Messages | string | undefined = messages
  for (const segment of path.split('.')) {
    if (typeof node !== 'object' || node === null) {
      return false
    }
    node = node[segment]
  }
  return typeof node === 'string'
}
const dynamicKeys = [
  ...DEVICE_AGENT_BATTERY_ALERT_TYPES.map((type) => `deviceAgent.battery.alertType.${type}`),
  ...DEVICE_AGENT_BATTERY_UNAVAILABLE_REASONS.map((reason) => `deviceAgent.battery.unavailable.${reason}`),
  ...Object.entries(DEVICE_AGENT_BATTERY_CODES).flatMap(([field, values]) =>
    (values as readonly number[]).map((value) => `deviceAgent.battery.values.${field}.${value}`)),
  ...['none', 'ac', 'usb', 'wireless', 'dock', 'other'].map((source) => `deviceAgent.battery.plugSource.${source}`),
  ...['yes', 'no'].map((value) => `deviceAgent.battery.plugged.${value}`),
  ...[1, 2].map((severity) => `deviceAgent.battery.severity.${severity}`),
  ...[1, 7, 30].map((days) => `deviceAgent.battery.chart.days.${days}`),
]
for (const key of dynamicKeys) {
  assert(hasMessage(deviceAgentMessagesZh as Messages, key), `中文缺少文案键 ${key}`)
  assert(hasMessage(deviceAgentMessagesEn as Messages, key), `英文缺少文案键 ${key}`)
}
// 告警类型的中英文名与三端契约第 4 节一致。
const zhAlertNames = (deviceAgentMessagesZh as { deviceAgent: { battery: { alertType: Record<string, string> } } })
  .deviceAgent.battery.alertType
const enAlertNames = (deviceAgentMessagesEn as { deviceAgent: { battery: { alertType: Record<string, string> } } })
  .deviceAgent.battery.alertType
assertEqual(zhAlertNames.PLUGGED_DRAIN, '插电掉电', '中文告警名')
assertEqual(zhAlertNames.HIGH_CYCLE_COUNT, '循环次数过高', '中文告警名')
assertEqual(enAlertNames.PLUGGED_DRAIN, 'Draining while plugged in', '英文告警名')
assertEqual(enAlertNames.CHRONIC_HEAT, 'Running hot', '英文告警名')

console.log('deviceAgent batteryLogic.test: ok')

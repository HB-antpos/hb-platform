import {
  DEVICE_AGENT_BATTERY_THRESHOLD_KEYS,
  createDefaultDeviceAgentBatteryThresholds,
} from '../../../services/deviceAgentService'
import type { DeviceAgentBatteryHealthEstimate } from '../../../types/deviceAgent'
import {
  DEVICE_AGENT_BATTERY_THRESHOLD_GROUPS,
  DEVICE_AGENT_BATTERY_THRESHOLD_ORDER,
  DEVICE_AGENT_BATTERY_THRESHOLD_RANGES,
  DEVICE_AGENT_BATTERY_THRESHOLD_UNITS,
  formatDeviceAgentBatteryCapacity,
  getDeviceAgentBatteryHealthMessage,
  isDeviceAgentBatteryThresholdsDefault,
  validateDeviceAgentBatteryThresholds,
} from './batteryPolicyLogic'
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

const defaults = createDefaultDeviceAgentBatteryThresholds()

// ---------- 默认值与契约一致 ----------
assertEqual(
  JSON.stringify(defaults),
  JSON.stringify({
    overheatC: 50,
    hotDayMinutes: 60,
    chronicHeatWatchDays: 3,
    chronicHeatAlertDays: 5,
    drainWatch60MinPercent: 5,
    drainWatch4HourPercent: 8,
    drainAlert2HourPercent: 10,
    drainCriticalLevel: 30,
    notChargingWatchMinutes: 30,
    notChargingAlertMinutes: 120,
    notChargingLevelCeiling: 80,
    lowBatteryWatchLevel: 20,
    lowBatteryAlertLevel: 10,
    cycleCountWatch: 800,
    cycleCountAlert: 1000,
  }),
  '15 项默认值与三端契约第 1 节一致（含顺序）',
)
assertEqual(DEVICE_AGENT_BATTERY_THRESHOLD_KEYS.length, 15, '15 项阈值')
assert(createDefaultDeviceAgentBatteryThresholds() !== defaults, '每次返回新对象，表单改它不会污染默认值')

// ---------- 范围：与契约一致；默认值都在范围内、满足跨项约束 ----------
const ranges = DEVICE_AGENT_BATTERY_THRESHOLD_RANGES
assert(ranges.overheatC.min === 45 && ranges.overheatC.max === 70, '过热 45–70')
assert(ranges.hotDayMinutes.min === 10 && ranges.hotDayMinutes.max === 720, '发热分钟 10–720')
assert(ranges.drainCriticalLevel.min === 0 && ranges.drainCriticalLevel.max === 99, '直接升告警电量 0–99（0 = 不升）')
assert(ranges.notChargingAlertMinutes.max === 210, '充不进电告警最多 210 分钟')
assert(ranges.notChargingLevelCeiling.min === 1 && ranges.notChargingLevelCeiling.max === 100, '充不进电上限 1–100')
assert(ranges.lowBatteryAlertLevel.min === 0, '快没电告警电量可以填 0')
assert(ranges.cycleCountAlert.max === 100_000, '循环次数上限 100000')
for (const key of DEVICE_AGENT_BATTERY_THRESHOLD_KEYS) {
  assert(ranges[key], `${key} 有范围`)
  assert(DEVICE_AGENT_BATTERY_THRESHOLD_UNITS[key], `${key} 有单位`)
  const value = defaults[key]
  assert(typeof value === 'number' && value >= ranges[key].min && value <= ranges[key].max, `${key} 的默认值在范围内`)
}
assertEqual(validateDeviceAgentBatteryThresholds(defaults).length, 0, '默认值合法')
assertEqual(DEVICE_AGENT_BATTERY_THRESHOLD_ORDER.length, 4, '四条跨项约束')

// ---------- 分组：每项恰好出现一次，按规则顺序 ----------
const grouped = DEVICE_AGENT_BATTERY_THRESHOLD_GROUPS.flatMap((group) => group.fields)
assertEqual(grouped.length, 15, '分组里一共 15 项')
assertEqual(new Set(grouped).size, 15, '分组里没有重复')
assert(DEVICE_AGENT_BATTERY_THRESHOLD_KEYS.every((key) => grouped.includes(key)), '每项都在某个分组里')
assertEqual(
  DEVICE_AGENT_BATTERY_THRESHOLD_GROUPS.map((group) => group.key).join(','),
  'overheat,chronicHeat,pluggedDrain,notCharging,lowBattery,cycleCount',
  '过热、长期发热、插电掉电、充不进电、快没电、循环次数',
)

// ---------- 校验 ----------
function codes(thresholds: Parameters<typeof validateDeviceAgentBatteryThresholds>[0]) {
  return validateDeviceAgentBatteryThresholds(thresholds).map((issue) => `${issue.code}@${issue.field}`).join('|')
}
assertEqual(validateDeviceAgentBatteryThresholds(undefined).length, 15, '整节没有时 15 项都报（构建时已补默认值，这里只是兜底）')
assertEqual(codes({ ...defaults, overheatC: null }), 'batteryThresholdRange@overheatC', '清空要拦下')
assertEqual(codes({ ...defaults, overheatC: 44 }), 'batteryThresholdRange@overheatC', '低于下限')
assertEqual(codes({ ...defaults, overheatC: 71 }), 'batteryThresholdRange@overheatC', '高于上限')
assertEqual(codes({ ...defaults, overheatC: 50.5 }), 'batteryThresholdRange@overheatC', '小数不合法')
assertEqual(codes({ ...defaults, overheatC: '50' as never }), 'batteryThresholdRange@overheatC', '字符串不合法')
assertEqual(codes({ ...defaults, overheatC: 45 }), '', '下限本身合法')
assertEqual(codes({ ...defaults, drainCriticalLevel: 0 }), '', '0 = 不升告警，合法')
const rangeIssue = validateDeviceAgentBatteryThresholds({ ...defaults, hotDayMinutes: 5 })[0]
assert(rangeIssue?.min === 10 && rangeIssue.max === 720, '提示里带出可填范围')
assertEqual(
  codes({ ...defaults, chronicHeatWatchDays: 6, chronicHeatAlertDays: 5 }),
  'batteryThresholdBelowWatch@chronicHeatAlertDays',
  '长期发热：告警天数不能少于关注天数',
)
assertEqual(
  codes({ ...defaults, notChargingWatchMinutes: 150, notChargingAlertMinutes: 120 }),
  'batteryThresholdBelowWatch@notChargingAlertMinutes',
  '充不进电：告警分钟数不能少于关注分钟数',
)
assertEqual(
  codes({ ...defaults, lowBatteryWatchLevel: 10, lowBatteryAlertLevel: 15 }),
  'batteryThresholdAboveWatch@lowBatteryAlertLevel',
  '快没电：告警电量不能高于关注电量',
)
assertEqual(
  codes({ ...defaults, cycleCountWatch: 1200, cycleCountAlert: 1000 }),
  'batteryThresholdBelowWatch@cycleCountAlert',
  '循环次数：告警次数不能少于关注次数',
)
const orderIssue = validateDeviceAgentBatteryThresholds({ ...defaults, cycleCountWatch: 1200, cycleCountAlert: 1000 })[0]
assertEqual(orderIssue?.value, 1200, '跨项提示里带出关注值')
assertEqual(
  codes({ ...defaults, chronicHeatWatchDays: 5, chronicHeatAlertDays: 5, lowBatteryWatchLevel: 10, lowBatteryAlertLevel: 10 }),
  '',
  '告警值等于关注值允许',
)
assertEqual(
  codes({ ...defaults, chronicHeatWatchDays: null, chronicHeatAlertDays: 2 }),
  'batteryThresholdRange@chronicHeatWatchDays',
  '有一项为空时不再比大小，免得一个空值引出两条提示',
)
// 掉电三项、过热与发热分钟之间没有跨项约束（契约只写了各自的范围），交给主后台判断。
assertEqual(codes({ ...defaults, drainWatch60MinPercent: 20, drainAlert2HourPercent: 10 }), '', '掉电关注值高于告警值不在本地拦')

// ---------- 是否默认值 ----------
assert(isDeviceAgentBatteryThresholdsDefault(defaults), '默认值')
assert(!isDeviceAgentBatteryThresholdsDefault({ ...defaults, overheatC: 55 }), '改过一项')
assert(!isDeviceAgentBatteryThresholdsDefault({ ...defaults, overheatC: null }), '清空一项')
assert(!isDeviceAgentBatteryThresholdsDefault(undefined), '表单还没挂上时不当默认值（按钮可点，不会误标）')

// ---------- 估算健康度 ----------
function health(overrides: Partial<DeviceAgentBatteryHealthEstimate> = {}): DeviceAgentBatteryHealthEstimate {
  return { estimatedCapacityMah: 9650, nominalCapacityMah: 10200, healthPercent: 95, statDate: '2026-12-05', ...overrides }
}
assertEqual(formatDeviceAgentBatteryCapacity(9650), '9,650 mAh', '千分位')
assertEqual(formatDeviceAgentBatteryCapacity(10089.6), '10,090 mAh', '取整')
assertEqual(formatDeviceAgentBatteryCapacity(980), '980 mAh', '不足千位')
const full = getDeviceAgentBatteryHealthMessage(health())
assert(full.key === 'deviceAgent.battery.health.withPercent', '有标称容量时显示百分比')
assertEqual(
  JSON.stringify(full.params),
  JSON.stringify({ percent: '95%', estimated: '9,650 mAh', nominal: '10,200 mAh', date: '12-05' }),
  '百分比、估算满电、标称、日期（月-日）',
)
const rounded = getDeviceAgentBatteryHealthMessage(health({ healthPercent: 94.6 }))
assert(rounded.key === 'deviceAgent.battery.health.withPercent' && rounded.params.percent === '95%', '百分比取整')
const capacityOnly = getDeviceAgentBatteryHealthMessage(health({ nominalCapacityMah: null, healthPercent: null }))
assert(capacityOnly.key === 'deviceAgent.battery.health.capacityOnly', '没有标称容量时只显示估算满电')
assertEqual(JSON.stringify(capacityOnly.params), JSON.stringify({ estimated: '9,650 mAh', date: '12-05' }), '估算满电与日期')
const noDate = getDeviceAgentBatteryHealthMessage(health({ statDate: null }))
assert(noDate.key === 'deviceAgent.battery.health.withPercent' && noDate.params.date === '--', '日期读不懂写 --')
assertEqual(getDeviceAgentBatteryHealthMessage(null).key, 'deviceAgent.battery.health.none', '没有估算结果')
assertEqual(getDeviceAgentBatteryHealthMessage(undefined).key, 'deviceAgent.battery.health.none', '旧数据没有这一项')

// ---------- 动态拼出来的文案键，中英文都要有；同一个键中英文的插值参数一致 ----------
type Messages = { [key: string]: Messages | string }
function lookup(messages: Messages, path: string) {
  let node: Messages | string | undefined = messages
  for (const segment of path.split('.')) {
    if (typeof node !== 'object' || node === null) {
      return undefined
    }
    node = node[segment]
  }
  return typeof node === 'string' ? node : undefined
}
function placeholders(text: string) {
  return [...text.matchAll(/\{\{(\w+)\}\}/g)].map((match) => match[1]).sort().join(',')
}
const dynamicKeys = [
  ...DEVICE_AGENT_BATTERY_THRESHOLD_KEYS.map((key) => `deviceAgent.policy.battery.thresholds.fields.${key}`),
  ...[...new Set(Object.values(DEVICE_AGENT_BATTERY_THRESHOLD_UNITS))]
    .map((unit) => `deviceAgent.policy.battery.thresholds.units.${unit}`),
  ...DEVICE_AGENT_BATTERY_THRESHOLD_GROUPS.flatMap((group) => [
    `deviceAgent.policy.battery.thresholds.groups.${group.key}`,
    `deviceAgent.battery.alertType.${group.alertType}`,
  ]),
  'deviceAgent.policy.battery.thresholds.rangeHint',
  'deviceAgent.battery.health.withPercent',
  'deviceAgent.battery.health.capacityOnly',
  'deviceAgent.battery.health.none',
  'deviceAgent.battery.health.hint',
]
for (const key of dynamicKeys) {
  const zh = lookup(deviceAgentMessagesZh as Messages, key)
  const en = lookup(deviceAgentMessagesEn as Messages, key)
  assert(zh, `中文缺少文案键 ${key}`)
  assert(en, `英文缺少文案键 ${key}`)
  assertEqual(placeholders(zh), placeholders(en), `${key} 中英文的插值参数一致`)
}
// 组件把这些参数原样交给 t()，文案里用到的参数必须都给了。
const withPercentZh = lookup(deviceAgentMessagesZh as Messages, 'deviceAgent.battery.health.withPercent') ?? ''
assertEqual(placeholders(withPercentZh), Object.keys(full.params).sort().join(','), '估算健康度文案的参数与拼装结果一致')
const capacityOnlyZh = lookup(deviceAgentMessagesZh as Messages, 'deviceAgent.battery.health.capacityOnly') ?? ''
assertEqual(placeholders(capacityOnlyZh), Object.keys(capacityOnly.params).sort().join(','), '只有估算满电时的参数一致')

console.log('deviceAgent batteryPolicyLogic.test: ok')

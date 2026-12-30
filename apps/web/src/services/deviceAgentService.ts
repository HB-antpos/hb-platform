import type { ApiResponse } from '../types/api'
import type {
  DeviceAgentBatteryAlert,
  DeviceAgentBatteryCapabilityField,
  DeviceAgentBatteryCurrent,
  DeviceAgentBatteryDaily,
  DeviceAgentBatteryDays,
  DeviceAgentBatteryHealthEstimate,
  DeviceAgentBatteryHistory,
  DeviceAgentBatteryPolicy,
  DeviceAgentBatterySample,
  DeviceAgentBatteryThresholdKey,
  DeviceAgentBatteryThresholds,
  DeviceAgentBatteryUnavailableReason,
  DeviceAgentCashierBuild,
  DeviceAgentCashierRegister,
  DeviceAgentCashierRegisterState,
  DeviceAgentCommand,
  DeviceAgentCommandStatus,
  DeviceAgentCreateEnrollmentTokenPayload,
  DeviceAgentDevice,
  DeviceAgentEnrollmentTokenCreated,
  DeviceAgentFindDevicePhotoPolicy,
  DeviceAgentFindDevicePolicy,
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
  DeviceAgentKioskOverrideHistoryItem,
  DeviceAgentKioskOverrideMode,
  DeviceAgentKioskPolicy,
  DeviceAgentKioskState,
  DeviceAgentKioskSystemUi,
  DeviceAgentKioskUnlockAction,
  DeviceAgentLocation,
  DeviceAgentLocationHistory,
  DeviceAgentLostAgentReport,
  DeviceAgentLostCase,
  DeviceAgentLostCaseDetail,
  DeviceAgentLostCaseStatus,
  DeviceAgentLostCaseSummary,
  DeviceAgentLostEvent,
  DeviceAgentLostEventType,
  DeviceAgentLostFoundReason,
  DeviceAgentLostPin,
  DeviceAgentLostNotice,
  DeviceAgentLostNoticeText,
  DeviceAgentLostPrecheck,
  DeviceAgentLostTrack,
  DeviceAgentLostUnavailableReason,
  DeviceAgentMarkLostPayload,
  DeviceAgentPhoto,
  DeviceAgentPhotoEvent,
  DeviceAgentPhotoEventPage,
  DeviceAgentPhotoEventQuery,
  DeviceAgentPhotoEventType,
  DeviceAgentPhotoGroup,
  DeviceAgentPhotoList,
  DeviceAgentPhotoNetwork,
  DeviceAgentPhotoPrecheck,
  DeviceAgentPhotoState,
  DeviceAgentPhotoUnavailableReason,
  DeviceAgentPolicy,
  DeviceAgentPolicyDocument,
  DeviceAgentRestriction,
  DeviceAgentSetKioskOverridePayload,
  DeviceAgentSystemUpdateType,
  DeviceAgentTakePhotoPayload,
} from '../types/deviceAgent'
import request, { unwrapApiData } from '../utils/request'

const API_BASE = '/api/device-agent/admin'

// 心跳原文是平板上报的不可信内容：条数与字符串长度都设上限，避免一台异常设备把页面撑爆。
const MAX_HEARTBEAT_APPS = 20
const MAX_HEARTBEAT_PROBLEMS = 20
const MAX_UNTRUSTED_TEXT = 500

const SYSTEM_UPDATE_TYPES: DeviceAgentSystemUpdateType[] = ['none', 'automatic', 'postpone', 'windowed']
const RESTRICTIONS: DeviceAgentRestriction[] = [
  'no_factory_reset',
  'no_safe_boot',
  'no_add_user',
  'no_control_apps',
  'no_modify_accounts',
  'no_install_unknown_sources',
  'no_config_date_time',
  'no_network_reset',
  'no_airplane_mode',
  'no_usb_file_transfer',
  'no_config_locale',
  'no_config_vpn',
  'no_config_tethering',
  'no_config_screen_timeout',
]
const KIOSK_SYSTEM_UI: DeviceAgentKioskSystemUi[] = ['systemInfo', 'home', 'overview', 'notifications', 'powerMenu']
const KIOSK_STATES: DeviceAgentKioskState[] = [
  'OFF', 'LOCKED', 'GRACE', 'PENDING_HOME', 'MAINTENANCE', 'SUSPENDED', 'SELF_RELEASED', 'BLOCKED', 'FAILED',
]
const KIOSK_ATTENTION_REASONS: DeviceAgentKioskAttentionReason[] = [
  'STATE', 'PENDING_TOO_LONG', 'MAINTENANCE_EXPIRED', 'RUSTDESK_ACCESSIBILITY_OFF',
]
const MAX_HEARTBEAT_KIOSK_PACKAGES = 40
const MAX_HEARTBEAT_MEDIA_OUTPUTS = 8
// 本机锁机设置：模式、来源只认约定里的几种；修改记录服务端最多回 50 条。
const KIOSK_OVERRIDE_MODES: DeviceAgentKioskOverrideMode[] = ['follow', 'lock', 'unlock']
const KIOSK_EFFECTIVE_SOURCES: DeviceAgentKioskEffectiveSource[] = ['policyOff', 'store', 'device']
const MAX_KIOSK_OVERRIDE_HISTORY = 50
// 应答码固定 8 位数字；服务端回了别的形状就当失败，不把它当应答码给人念。
const KIOSK_UNLOCK_CODE_PATTERN = /^\d{8}$/

/** 锁机的默认值，与主后台 DeviceAgentKioskPolicy 的默认值一致（旧版主后台的策略里没有这一节时用）。 */
export function createDefaultDeviceAgentKioskPolicy(): DeviceAgentKioskPolicy {
  return {
    enabled: false,
    allStores: false,
    storeCodes: [],
    settingsAccess: 'full',
    // 默认开最近任务：名单内的 App 之间直接切换（用户 12-06 定）。
    systemUi: ['systemInfo', 'home', 'overview', 'powerMenu'],
    autoLaunchCashier: true,
    enrollGraceMinutes: 120,
    // 默认不禁 USB 调试（用户 12-06 定）：禁着时锁出问题连 adb 都没有，要禁由总部在策略页打开。
    blockDebugging: false,
    browser: { enabled: true, packageName: 'com.android.chrome', startUrl: '', allowedUrls: [] },
    extraPackages: ['com.android.systemui'],
    maintenancePackages: [],
  }
}
const COMMAND_STATUSES: DeviceAgentCommandStatus[] = ['Pending', 'Done', 'Failed', 'Unsupported', 'Unknown', 'Expired', 'Cancelled']
const MAX_CASHIER_BUILDS = 50
// 位置历史：服务端最多回 2000 条，天数 1–90（默认 7）。前端照同样的上限再收一遍。
const MAX_LOCATION_ITEMS = 2000
const MIN_LOCATION_DAYS = 1
const MAX_LOCATION_DAYS = 90
export const DEVICE_AGENT_DEFAULT_LOCATION_DAYS = 7
// Wi-Fi 名称、提供者名、IP 这类短字段：比通用上限再收紧，异常内容不至于把表格撑宽。
const MAX_SHORT_TEXT = 100
// 电池：曲线接口只认 1 / 7 / 30 天（其它值服务端按 1）。告警、样本、每日汇总的条数照样设上限：
// 7 天按 1 分钟采样最多约 1 万条，留一点余量；超出时保留最新的。
export const DEVICE_AGENT_BATTERY_DAYS: DeviceAgentBatteryDays[] = [1, 7, 30]
export const DEVICE_AGENT_DEFAULT_BATTERY_SAMPLE_INTERVAL_MINUTES = 5
export const DEVICE_AGENT_MAX_BATTERY_SAMPLE_INTERVAL_MINUTES = 60

/**
 * 电池判定阈值的默认值，与主后台默认值一致（三端契约第 1 节）。
 * 旧策略正文没有 thresholds、或缺了某一项时用；每次返回新对象，表单改它不会污染默认值。
 */
export function createDefaultDeviceAgentBatteryThresholds(): DeviceAgentBatteryThresholds {
  return {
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
  }
}

/** 15 项阈值的键（按契约顺序）；从默认值取，类型保证不漏项。 */
export const DEVICE_AGENT_BATTERY_THRESHOLD_KEYS = Object.keys(
  createDefaultDeviceAgentBatteryThresholds(),
) as DeviceAgentBatteryThresholdKey[]

/** 电池一节的默认值：5 分钟采样、提醒开（用户 12-06 定）、默认阈值（旧版主后台的策略里没有这一节时用）。 */
export function createDefaultDeviceAgentBatteryPolicy(): DeviceAgentBatteryPolicy {
  return {
    sampleIntervalMinutes: DEVICE_AGENT_DEFAULT_BATTERY_SAMPLE_INTERVAL_MINUTES,
    notify: { enabled: true },
    thresholds: createDefaultDeviceAgentBatteryThresholds(),
  }
}
const MAX_BATTERY_ALERTS = 50
const MAX_BATTERY_SAMPLES = 12_000
const MAX_BATTERY_DAILY = 40
const BATTERY_UNAVAILABLE_REASONS: DeviceAgentBatteryUnavailableReason[] = [
  'UNSUPPORTED_SDK', 'NOT_REPORTED', 'PERMISSION_DENIED', 'ERROR',
]
const BATTERY_CAPABILITY_FIELDS: DeviceAgentBatteryCapabilityField[] = [
  'cycleCount', 'chargingState', 'capacityLevel', 'chargeCounterUah', 'currentNowUa', 'skinTemperatureC', 'stateOfHealthPercent',
]
const STAT_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/
// 远程拍照：列表天数 1–90（默认 30，与照片保留期一致）；服务端最多回 200 组，每组前后摄各一张。
export const DEVICE_AGENT_DEFAULT_PHOTO_DAYS = 30
export const DEVICE_AGENT_PHOTO_QUOTA_LIMIT = 3
const MAX_PHOTO_GROUPS = 200
const MAX_PHOTOS_PER_GROUP = 4
const MAX_PHOTO_VIEWERS = 50
const DEFAULT_PHOTO_RETENTION_DAYS = 30
// 照片编号是 GUID：只认字母、数字和连字符，别的形状当没有（它要拼进取图地址）。
const PHOTO_ID_PATTERN = /^[0-9A-Za-z-]{1,64}$/
const PHOTO_UNAVAILABLE_REASONS: DeviceAgentPhotoUnavailableReason[] = [
  'REVOKED', 'NOT_IN_SCOPE', 'NOT_REPORTING', 'PERMISSION_NOT_GRANTED', 'CAMERA_DISABLED', 'NO_CAMERA',
]
const PHOTO_NETWORKS: DeviceAgentPhotoNetwork[] = ['STORE', 'AWAY', 'UNKNOWN']
const PHOTO_STATES: DeviceAgentPhotoState[] = ['AVAILABLE', 'DELETED', 'EXPIRED']
// 拍照审计明细（第 2 期约定第 2 节）：天数 1–366（默认 30）、页码 ≥ 1、每页 1–200（默认 50），筛选项长度与服务端同一口径。
export const DEVICE_AGENT_PHOTO_EVENT_TYPES: DeviceAgentPhotoEventType[] = [
  'REQUESTED', 'UPLOADED', 'VIEWED', 'DOWNLOADED', 'HELD', 'UNHELD', 'DELETED', 'PURGED',
]
export const DEVICE_AGENT_DEFAULT_PHOTO_EVENT_DAYS = 30
export const DEVICE_AGENT_DEFAULT_PHOTO_EVENT_PAGE_SIZE = 50
export const DEVICE_AGENT_PHOTO_EVENT_FILTER_MAX_LENGTH = { storeCode: 40, deviceId: 64, actor: 100 } as const
const MIN_PHOTO_EVENT_DAYS = 1
const MAX_PHOTO_EVENT_DAYS = 366
const MAX_PHOTO_EVENT_PAGE_SIZE = 200
// 页码服务端只要求 ≥ 1；这里再给个上限，免得异常值拼出超大偏移（200 × 10 万条远超实际记录数）。
const MAX_PHOTO_EVENT_PAGE = 100_000

// 丢失模式：案件列表的天数只筛已结案的（1–366，默认 90）；案件最多 200 个、事件 500 条、轨迹 5000 点，与服务端上限一致。
export const DEVICE_AGENT_DEFAULT_LOST_CASE_DAYS = 90
export const DEVICE_AGENT_LOST_EVENT_TYPES: DeviceAgentLostEventType[] = [
  'MARKED', 'PIN_APPLIED', 'PIN_FAILED', 'LOCKED', 'EDITED', 'RECONNECTED', 'NOTIFIED',
  'AUTO_PHOTO_REQUESTED', 'AUTO_PHOTO_SKIPPED', 'AUTO_PHOTO_EXTENDED', 'AUTO_PHOTO_STOPPED',
  'PIN_VIEWED', 'ACKNOWLEDGED', 'FOUND', 'RELEASED', 'FORCE_CLOSED', 'PIN_ERASED',
]
const MIN_LOST_CASE_DAYS = 1
const MAX_LOST_CASE_DAYS = 366
const MAX_LOST_CASES = 200
const MAX_LOST_EVENTS = 500
const MAX_LOST_TRACK_ITEMS = 5000
const CASHIER_REGISTER_STATES: DeviceAgentCashierRegisterState[] = [
  'OK',
  'STORE_MISMATCH',
  'DISABLED',
  'LOCKED',
  'PENDING',
  'NOT_REGISTERED',
  'SUPERSEDED',
  'UNKNOWN',
  'REVOKED',
  'NO_HEARTBEAT',
  'APP_MISSING',
  'APP_TOO_OLD',
  'NOT_REPORTED',
]
const LOST_UNAVAILABLE_REASONS: DeviceAgentLostUnavailableReason[] = ['REVOKED', 'ALREADY_LOST', 'NOT_SUPPORTED', 'NOT_IN_SCOPE']
// 解锁 PIN 固定 8 位数字；服务端回了别的形状就当失败，不把它当 PIN 念给门店。
const LOST_PIN_PATTERN = /^\d{8}$/

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function asString(value: unknown, fallback = '') {
  return typeof value === 'string' ? value : fallback
}

function asNullableString(value: unknown) {
  return typeof value === 'string' && value.trim() ? value : null
}

function asNullableNumber(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function asNullableBoolean(value: unknown) {
  return typeof value === 'boolean' ? value : null
}

function asStringList(value: unknown) {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

function clip(value: string | null) {
  return value && value.length > MAX_UNTRUSTED_TEXT ? `${value.slice(0, MAX_UNTRUSTED_TEXT)}…` : value
}

const MINUTES_PER_DAY = 24 * 60

function asMinuteOfDay(value: unknown) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < MINUTES_PER_DAY ? value : null
}

// 平板上报的时间段只用来显示：两端都是合法的分钟数才认，否则当没有。
function normalizeHeartbeatUpgradeWindow(value: unknown): DeviceAgentHeartbeatUpgradeWindow | null {
  const raw = asRecord(value)
  const startMinutes = asMinuteOfDay(raw.startMinutes)
  const endMinutes = asMinuteOfDay(raw.endMinutes)
  return startMinutes === null || endMinutes === null ? null : { startMinutes, endMinutes }
}

function normalizeHeartbeatApp(value: unknown): DeviceAgentHeartbeatApp | null {
  const raw = asRecord(value)
  const packageName = clip(asNullableString(raw.package))
  if (!packageName) {
    return null
  }
  return {
    packageName,
    installedVersionCode: asNullableNumber(raw.installedVersionCode),
    installerPackage: clip(asNullableString(raw.installerPackage)),
    targetVersionCode: asNullableNumber(raw.targetVersionCode),
    lastOutcome: clip(asNullableString(raw.lastOutcome)),
    lastDetail: clip(asNullableString(raw.lastDetail)),
    failures: asNullableNumber(raw.failures) ?? 0,
    nextAttemptAtMs: asNullableNumber(raw.nextAttemptAtMs) ?? 0,
    upgradeWindow: normalizeHeartbeatUpgradeWindow(raw.upgradeWindow),
    // 旧版管家不上报这一项：按「没有在等」处理。
    waitingForUpgradeWindow: raw.waitingForUpgradeWindow === true,
  }
}

function normalizeHeartbeatCashier(value: unknown): DeviceAgentHeartbeatCashier | null {
  const raw = asRecord(value)
  const storeCode = clip(asNullableString(raw.storeCode))
  const deviceCode = clip(asNullableString(raw.deviceCode))
  // 两项缺一就当没报过：只有门店号或只有设备号对不上任何一台收银机。
  if (!storeCode || !deviceCode) {
    return null
  }
  return { storeCode, deviceCode, reportedAtMs: asNullableNumber(raw.reportedAtMs) }
}

// 旧版管家不上报这一项；两个布尔值都得是真正的布尔才认。
function normalizeHeartbeatLockReset(value: unknown): DeviceAgentHeartbeatLockReset | null {
  const raw = asRecord(value)
  return typeof raw.tokenRegistered === 'boolean' && typeof raw.tokenActive === 'boolean'
    ? { tokenRegistered: raw.tokenRegistered, tokenActive: raw.tokenActive }
    : null
}

// 旧版管家不上报锁机这一节；对象都不是就当没有。枚举类字段只当文本，长度设上限。
function normalizeHeartbeatKiosk(value: unknown): DeviceAgentHeartbeatKiosk | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }
  const raw = asRecord(value)
  const lastChange = asRecord(raw.lastChange)
  return {
    desired: asNullableBoolean(raw.desired),
    state: clip(asNullableString(raw.state)),
    lockTaskMode: clip(asNullableString(raw.lockTaskMode)),
    homeIsAgent: asNullableBoolean(raw.homeIsAgent),
    settingsAccess: clip(asNullableString(raw.settingsAccess)),
    packages: asStringList(raw.packages)
      .slice(0, MAX_HEARTBEAT_KIOSK_PACKAGES)
      .map((item) => clip(item) ?? ''),
    browser: clip(asNullableString(raw.browser)),
    screenLockSet: asNullableBoolean(raw.screenLockSet),
    rustdeskAccessibilityOn: asNullableBoolean(raw.rustdeskAccessibilityOn),
    debuggingBlocked: asNullableBoolean(raw.debuggingBlocked),
    maintenanceUntilMs: asNullableNumber(raw.maintenanceUntilMs),
    lastChangeAtMs: asNullableNumber(lastChange.atMs),
    lastChangeReason: clip(asNullableString(lastChange.reason)),
    detail: clip(asNullableString(raw.detail)),
  }
}

function clipShort(value: string | null) {
  return value && value.length > MAX_SHORT_TEXT ? `${value.slice(0, MAX_SHORT_TEXT)}…` : value
}

// 媒体音量：旧版管家不报这一节；出声位置只当文本，多报的截掉。
function normalizeHeartbeatMedia(value: unknown): DeviceAgentHeartbeatMedia | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }
  const raw = asRecord(value)
  return {
    volume: asNullableNumber(raw.volume),
    maxVolume: asNullableNumber(raw.maxVolume),
    muted: asNullableBoolean(raw.muted),
    masterMuted: asNullableBoolean(raw.masterMuted),
    outputs: Array.isArray(raw.outputs)
      ? asStringList(raw.outputs).slice(0, MAX_HEARTBEAT_MEDIA_OUTPUTS).map((item) => clipShort(item) ?? '')
      : null,
  }
}

// 旧版管家、或查找设备关着时不报声音这一节；对象都不是就当没有。勿扰档位、结束方式只当文本。
function normalizeHeartbeatSound(value: unknown): DeviceAgentHeartbeatSound | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }
  const raw = asRecord(value)
  const lastRing = raw.lastRing && typeof raw.lastRing === 'object' && !Array.isArray(raw.lastRing)
    ? asRecord(raw.lastRing)
    : null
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
  }
}

function normalizeHeartbeatWakeChannel(value: unknown): DeviceAgentHeartbeatWakeChannel | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }
  const raw = asRecord(value)
  return {
    state: clipShort(asNullableString(raw.state)),
    lastOkAtMs: asNullableNumber(raw.lastOkAtMs),
  }
}

// 电量、健康百分比这类百分数：越界当没有。
function asPercent(value: unknown) {
  const number = asNullableNumber(value)
  return number !== null && number >= 0 && number <= 100 ? number : null
}

// 计数类（分钟数、样本数）：缺失或不是非负数时按 0。
function asCount(value: unknown) {
  const number = asNullableNumber(value)
  return number !== null && number >= 0 ? number : 0
}

/** 电池当前状态：17 个键都是平板上报的数值原样，读不到为 null；只收数字 / 布尔 / 短文本，别的当没有。 */
function normalizeBatteryCurrent(value: unknown): DeviceAgentBatteryCurrent | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }
  const raw = asRecord(value)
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
  }
}

// 旧版管家不上报电池一节；对象都不是就当没有。原因只认能力类字段、只认四种取值，其余丢掉。
function normalizeHeartbeatBattery(value: unknown): DeviceAgentHeartbeatBattery | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }
  const raw = asRecord(value)
  const rawUnavailable = asRecord(raw.unavailable)
  const unavailable: DeviceAgentHeartbeatBattery['unavailable'] = {}
  for (const field of BATTERY_CAPABILITY_FIELDS) {
    const reason = rawUnavailable[field]
    if (BATTERY_UNAVAILABLE_REASONS.includes(reason as DeviceAgentBatteryUnavailableReason)) {
      unavailable[field] = reason as DeviceAgentBatteryUnavailableReason
    }
  }
  return { current: normalizeBatteryCurrent(raw.current), unavailable }
}

function normalizeBatteryAlert(value: unknown): DeviceAgentBatteryAlert | null {
  const raw = asRecord(value)
  const id = asNullableNumber(raw.id)
  const alertType = clipShort(asNullableString(raw.alertType))
  if (id === null || !alertType) {
    return null
  }
  return {
    id,
    alertType,
    // 只认 1 / 2；比 2 还大的（新版主后台加了级别）按「告警」显示，宁可显眼也不漏看。
    severity: (asNullableNumber(raw.severity) ?? 1) >= 2 ? 2 : 1,
    openedAtUtc: asNullableString(raw.openedAtUtc),
    lastSeenAtUtc: asNullableString(raw.lastSeenAtUtc),
    closedAtUtc: asNullableString(raw.closedAtUtc),
    detail: clip(asNullableString(raw.detail)),
  }
}

function normalizeBatteryAlerts(value: unknown): DeviceAgentBatteryAlert[] {
  return (Array.isArray(value) ? value : []).slice(0, MAX_BATTERY_ALERTS).flatMap((item) => {
    const alert = normalizeBatteryAlert(item)
    return alert ? [alert] : []
  })
}

// 容量（mAh）这类只能是正数的量：0、负数、不是数字都当没有。
function asPositiveNumber(value: unknown) {
  const number = asNullableNumber(value)
  return number !== null && number > 0 ? number : null
}

/**
 * 估算健康度：没有估算满电容量就整项当没有（旧版主后台不返回、或还没估出来）。
 * 没有标称容量时健康度一律为 null（契约：算不出百分比）；日期不是 yyyy-MM-dd 的当没有。
 */
function normalizeBatteryHealth(value: unknown): DeviceAgentBatteryHealthEstimate | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }
  const raw = asRecord(value)
  const estimatedCapacityMah = asPositiveNumber(raw.estimatedCapacityMah)
  if (estimatedCapacityMah === null) {
    return null
  }
  const nominalCapacityMah = asPositiveNumber(raw.nominalCapacityMah)
  const healthPercent = asNullableNumber(raw.healthPercent)
  const statDate = asNullableString(raw.statDate)
  return {
    estimatedCapacityMah,
    nominalCapacityMah,
    healthPercent: nominalCapacityMah !== null && healthPercent !== null && healthPercent >= 0 ? healthPercent : null,
    statDate: statDate && STAT_DATE_PATTERN.test(statDate) ? statDate : null,
  }
}

function normalizeCommand(value: unknown): DeviceAgentCommand | null {
  const raw = asRecord(value)
  const commandId = asNullableNumber(raw.commandId)
  if (commandId === null) {
    return null
  }
  const status = asString(raw.status) as DeviceAgentCommandStatus
  return {
    commandId,
    type: clipShort(asNullableString(raw.type)),
    // 认不出的状态按「结果不明」显示，不能当成已完成。
    status: COMMAND_STATUSES.includes(status) ? status : 'Unknown',
    requestedBy: asNullableString(raw.requestedBy),
    requestedAtUtc: asNullableString(raw.requestedAtUtc),
    expiresAtUtc: asNullableString(raw.expiresAtUtc),
    deliveredAtUtc: asNullableString(raw.deliveredAtUtc),
    finishedAtUtc: asNullableString(raw.finishedAtUtc),
    resultDetail: clip(asNullableString(raw.resultDetail)),
  }
}

function normalizeHeartbeat(value: unknown): DeviceAgentHeartbeat | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }
  const raw = asRecord(value)
  // 安全边界：只白名单映射页面要展示的字段，其余上报内容不进前端状态。
  return {
    apps: (Array.isArray(raw.apps) ? raw.apps : [])
      .slice(0, MAX_HEARTBEAT_APPS)
      .flatMap((item) => {
        const app = normalizeHeartbeatApp(item)
        return app ? [app] : []
      }),
    policyProblems: asStringList(raw.policyProblems)
      .slice(0, MAX_HEARTBEAT_PROBLEMS)
      .map((item) => clip(item) ?? ''),
    sentAtMs: asNullableNumber(raw.sentAtMs),
    cashier: normalizeHeartbeatCashier(raw.cashier),
    lockReset: normalizeHeartbeatLockReset(raw.lockReset),
    kiosk: normalizeHeartbeatKiosk(raw.kiosk),
    // 位置（location）不在白名单里：即使服务端漏删，也不进前端状态；看位置只能走要权限的位置历史接口。
    sound: normalizeHeartbeatSound(raw.sound),
    wakeChannel: normalizeHeartbeatWakeChannel(raw.wakeChannel),
    // 电池一节只取当前状态和读不到的原因；万一服务端没删 samples，也不进前端状态。
    battery: normalizeHeartbeatBattery(raw.battery),
  }
}

// 认不出（或旧版主后台没返回）的模式按跟随策略：不能凭空当成强制锁机 / 强制不锁。
function normalizeKioskOverrideMode(value: unknown): DeviceAgentKioskOverrideMode {
  return KIOSK_OVERRIDE_MODES.includes(value as DeviceAgentKioskOverrideMode) ? value as DeviceAgentKioskOverrideMode : 'follow'
}

function normalizeDevice(value: unknown): DeviceAgentDevice {
  const raw = asRecord(value)
  return {
    deviceId: asString(raw.deviceId),
    storeCode: asString(raw.storeCode),
    serialNumber: clip(asNullableString(raw.serialNumber)),
    manufacturer: clip(asNullableString(raw.manufacturer)),
    model: clip(asNullableString(raw.model)),
    androidRelease: clip(asNullableString(raw.androidRelease)),
    sdkInt: asNullableNumber(raw.sdkInt),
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
    latestLockResetCommand: normalizeCommand(raw.latestLockResetCommand),
    // 锁机状态由主后台按白名单认过，这里再按同一份名单收一遍；认不出的当没有。
    kioskState: KIOSK_STATES.includes(raw.kioskState as DeviceAgentKioskState) ? raw.kioskState as DeviceAgentKioskState : null,
    kioskNeedsAttention: raw.kioskNeedsAttention === true,
    kioskAttentionReason: KIOSK_ATTENTION_REASONS.includes(raw.kioskAttentionReason as DeviceAgentKioskAttentionReason)
      ? raw.kioskAttentionReason as DeviceAgentKioskAttentionReason
      : null,
    // 本机锁机设置（设备级）：旧版主后台不返回时按跟随策略、总部要求不锁、来源 policyOff（与「不锁」一致）。
    kioskOverride: normalizeKioskOverrideMode(raw.kioskOverride),
    kioskOverrideNote: clip(asNullableString(raw.kioskOverrideNote)),
    kioskOverrideChangedAtUtc: asNullableString(raw.kioskOverrideChangedAtUtc),
    kioskOverrideChangedBy: clipShort(asNullableString(raw.kioskOverrideChangedBy)),
    kioskEffectiveLocked: raw.kioskEffectiveLocked === true,
    kioskEffectiveSource: KIOSK_EFFECTIVE_SOURCES.includes(raw.kioskEffectiveSource as DeviceAgentKioskEffectiveSource)
      ? raw.kioskEffectiveSource as DeviceAgentKioskEffectiveSource
      : 'policyOff',
    // 旧版主后台不返回这几项：按不在范围、没上报、不能下指令处理。
    findDeviceInScope: raw.findDeviceInScope === true,
    findDeviceReporting: raw.findDeviceReporting === true,
    canFindDevice: raw.canFindDevice === true,
    latestFindCommand: normalizeCommand(raw.latestFindCommand),
    // 旧版主后台不返回这两项：按没上报、没有告警处理。
    batteryReporting: raw.batteryReporting === true,
    batteryAlerts: normalizeBatteryAlerts(raw.batteryAlerts),
    // 远程拍照：旧版主后台不返回，按不在范围、没上报、不能拍处理。不能拍的原因只认约定里的几种。
    photoInScope: raw.photoInScope === true,
    photoReporting: raw.photoReporting === true,
    canTakePhoto: raw.canTakePhoto === true,
    photoUnavailableReason: normalizePhotoUnavailableReason(raw.photoUnavailableReason),
    latestPhotoCommand: normalizeCommand(raw.latestPhotoCommand),
    latestPhotoUploadedCount: asCount(raw.latestPhotoUploadedCount),
    // 旧版主后台不返回、或还没有估算结果：按没有处理。
    batteryHealth: normalizeBatteryHealth(raw.batteryHealth),
    // 丢失模式：旧版主后台不返回，按没有案件、不能标记处理。
    lostCase: normalizeLostCaseSummary(raw.lostCase),
    canMarkLost: raw.canMarkLost === true,
    lostUnavailableReason: normalizeLostUnavailableReason(raw.lostUnavailableReason),
    cashierRegister: normalizeCashierRegister(raw.cashierRegister),
  }
}

// 旧版主后台不返回这一节：归 null，页面显示 --。认不出的状态（主后台以后新增）按「状态未知」，ID 照常显示。
function normalizeCashierRegister(value: unknown): DeviceAgentCashierRegister | null {
  const raw = asRecord(value)
  if (typeof raw.state !== 'string') {
    return null
  }
  return {
    deviceCode: clip(asNullableString(raw.deviceCode)) || null,
    state: CASHIER_REGISTER_STATES.includes(raw.state as DeviceAgentCashierRegisterState)
      ? raw.state as DeviceAgentCashierRegisterState
      : 'UNKNOWN',
    needsAttention: raw.needsAttention === true,
    storeCode: clip(asNullableString(raw.storeCode)) || null,
    online: raw.online === true,
    lastSeenAtUtc: asNullableString(raw.lastSeenAtUtc),
    reportedAtUtc: asNullableString(raw.reportedAtUtc),
    installedAppVersionCode: asNullableNumber(raw.installedAppVersionCode),
    minimumAppVersionCode: asNullableNumber(raw.minimumAppVersionCode),
  }
}

function normalizeLostUnavailableReason(value: unknown): DeviceAgentLostUnavailableReason | null {
  return LOST_UNAVAILABLE_REASONS.includes(value as DeviceAgentLostUnavailableReason)
    ? value as DeviceAgentLostUnavailableReason
    : null
}

// 设备行只带开着的案件：已结案的当没有；认不出的状态按「丢失中」，宁可多提醒也不能漏掉一台丢失的平板。
function normalizeLostCaseSummary(value: unknown): DeviceAgentLostCaseSummary | null {
  const raw = asRecord(value)
  const caseId = asPositiveId(raw.caseId)
  if (caseId === null || raw.status === 'CLOSED') {
    return null
  }
  return {
    caseId,
    status: raw.status === 'RELEASING' ? 'RELEASING' : 'OPEN',
    reasonCode: clipShort(asNullableString(raw.reasonCode)),
    markedAtUtc: asNullableString(raw.markedAtUtc),
    pinAppliedAtUtc: asNullableString(raw.pinAppliedAtUtc),
    lockedAtUtc: asNullableString(raw.lockedAtUtc),
    lastContactAtUtc: asNullableString(raw.lastContactAtUtc),
    lastReconnectAtUtc: asNullableString(raw.lastReconnectAtUtc),
    reconnectUnacknowledged: raw.reconnectUnacknowledged === true,
    autoPhoto: raw.autoPhoto === true,
    autoPhotoUntilUtc: asNullableString(raw.autoPhotoUntilUtc),
  }
}

function normalizePhotoUnavailableReason(value: unknown): DeviceAgentPhotoUnavailableReason | null {
  return PHOTO_UNAVAILABLE_REASONS.includes(value as DeviceAgentPhotoUnavailableReason)
    ? value as DeviceAgentPhotoUnavailableReason
    : null
}

function asLatitude(value: unknown) {
  const number = asNullableNumber(value)
  return number !== null && number >= -90 && number <= 90 ? number : null
}

function asLongitude(value: unknown) {
  const number = asNullableNumber(value)
  return number !== null && number >= -180 && number <= 180 ? number : null
}

function normalizeLocation(value: unknown): DeviceAgentLocation | null {
  const raw = asRecord(value)
  const id = asNullableNumber(raw.id)
  if (id === null) {
    return null
  }
  const latitude = asLatitude(raw.latitude)
  const longitude = asLongitude(raw.longitude)
  // 经纬度只有一半、或越界的，当没有坐标：地图上画不出来，也不能拿去猜位置。
  const hasCoordinates = latitude !== null && longitude !== null
  const accuracyMeters = asNullableNumber(raw.accuracyMeters)
  const batteryPercent = asNullableNumber(raw.batteryPercent)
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
    wifiBssid: clipShort(asNullableString(raw.wifiBssid)),
    clientIp: clipShort(asNullableString(raw.clientIp)),
    batteryPercent: batteryPercent !== null && batteryPercent >= 0 && batteryPercent <= 100 ? batteryPercent : null,
    charging: asNullableBoolean(raw.charging),
    errorCode: clipShort(asNullableString(raw.errorCode)),
  }
}

function clampDays(days: number, fallback: number) {
  if (!Number.isFinite(days)) {
    return fallback
  }
  return Math.min(MAX_LOCATION_DAYS, Math.max(MIN_LOCATION_DAYS, Math.round(days)))
}

/** 位置历史的天数：取整并夹在 1–90 之间（服务端同一口径），读不懂的回到默认 7 天。 */
export function clampDeviceAgentLocationDays(days: number) {
  return clampDays(days, DEVICE_AGENT_DEFAULT_LOCATION_DAYS)
}

/** 照片列表的天数：同样夹在 1–90 之间，读不懂的回到默认 30 天。 */
export function clampDeviceAgentPhotoDays(days: number) {
  return clampDays(days, DEVICE_AGENT_DEFAULT_PHOTO_DAYS)
}

function normalizeCashierBuilds(value: unknown): DeviceAgentCashierBuild[] {
  return (Array.isArray(value) ? value : []).slice(0, MAX_CASHIER_BUILDS).flatMap((item) => {
    const raw = asRecord(item)
    const versionCode = asNullableNumber(raw.versionCode)
    return versionCode !== null && Number.isInteger(versionCode) && versionCode > 0
      ? [{ versionCode, appVersion: asNullableString(raw.appVersion), completedAtUtc: asNullableString(raw.completedAtUtc) }]
      : []
  })
}

// 旧版主后台的策略里没有锁机这一节：按默认值（不启用）处理。有这一节时，默认为真的开关只有明确写 false 才算关。
function normalizeKioskPolicy(value: unknown): DeviceAgentKioskPolicy {
  const defaults = createDefaultDeviceAgentKioskPolicy()
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return defaults
  }
  const raw = asRecord(value)
  const browser = asRecord(raw.browser)
  return {
    enabled: raw.enabled === true,
    allStores: raw.allStores === true,
    storeCodes: asStringList(raw.storeCodes),
    settingsAccess: raw.settingsAccess === 'none' ? 'none' : 'full',
    systemUi: Array.isArray(raw.systemUi)
      ? KIOSK_SYSTEM_UI.filter((item) => (raw.systemUi as unknown[]).includes(item))
      : defaults.systemUi,
    autoLaunchCashier: raw.autoLaunchCashier !== false,
    enrollGraceMinutes: asNullableNumber(raw.enrollGraceMinutes) ?? defaults.enrollGraceMinutes,
    // 只有明确为 true 才禁；缺失或读不懂按默认的「不禁」。
    blockDebugging: raw.blockDebugging === true,
    browser: {
      enabled: browser.enabled !== false,
      packageName: asString(browser.packageName, defaults.browser.packageName),
      startUrl: asString(browser.startUrl),
      allowedUrls: asStringList(browser.allowedUrls),
    },
    extraPackages: Array.isArray(raw.extraPackages) ? asStringList(raw.extraPackages) : defaults.extraPackages,
    maintenancePackages: asStringList(raw.maintenancePackages),
  }
}

/** 远程拍照的默认值（旧策略正文没有 photo 时用）：关、没有门店、拍完提示平板。 */
export function createDefaultDeviceAgentFindDevicePhotoPolicy(): DeviceAgentFindDevicePhotoPolicy {
  return { enabled: false, allStores: false, storeCodes: [], noticeAfterCapture: true }
}

/** 丢失提示的默认文字，与主后台、员工 App、管家逐字一致。给捡到平板的人看，固定中英文，不随界面语言变。 */
export function createDefaultDeviceAgentLostNotice(): DeviceAgentLostNotice {
  return {
    contactPhone: '',
    lost: {
      titleEn: 'Lost tablet',
      titleZh: '丢失的平板',
      message: 'This tablet has been reported lost. Please call the number below. 此平板已报失，请拨打下方电话。',
    },
    notReturned: {
      titleEn: 'Please call us',
      titleZh: '请联系我们',
      message: 'This tablet belongs to the store. Please bring it back, or call the number below. 这是门店的平板，请送回或拨打下方电话。',
    },
  }
}

/** 没有这一节（旧版主后台）、缺项或留空都补成默认文字；标题里的换行和连续空格并成一个空格（与主后台同一口径）。 */
export function normalizeDeviceAgentLostNotice(value: unknown): DeviceAgentLostNotice {
  const raw = asRecord(value)
  const defaults = createDefaultDeviceAgentLostNotice()
  const text = (section: unknown, fallback: DeviceAgentLostNoticeText): DeviceAgentLostNoticeText => {
    const item = asRecord(section)
    return {
      titleEn: asString(item.titleEn).trim().replace(/\s+/g, ' ') || fallback.titleEn,
      titleZh: asString(item.titleZh).trim().replace(/\s+/g, ' ') || fallback.titleZh,
      message: asString(item.message).trim() || fallback.message,
    }
  }
  return {
    contactPhone: asString(raw.contactPhone).trim(),
    lost: text(raw.lost, defaults.lost),
    notReturned: text(raw.notReturned, defaults.notReturned),
  }
}

// 旧策略正文里没有查找设备这一节：按不启用处理（与主后台一致）。
// 没有 photo、或 photo 不是对象：拍照按关；拍完提示只有明确写 false 才算关（与管家同一口径）。
function normalizeFindDevicePolicy(value: unknown): DeviceAgentFindDevicePolicy {
  const raw = asRecord(value)
  const photo = asRecord(raw.photo)
  return {
    enabled: raw.enabled === true,
    allStores: raw.allStores === true,
    storeCodes: asStringList(raw.storeCodes),
    photo: {
      enabled: photo.enabled === true,
      allStores: photo.allStores === true,
      storeCodes: asStringList(photo.storeCodes),
      noticeAfterCapture: photo.noticeAfterCapture !== false,
    },
    lostNotice: normalizeDeviceAgentLostNotice(raw.lostNotice),
  }
}

/** 电池采样间隔是否合法：0–60 的整数（与主后台、管家同一口径）。 */
export function isValidDeviceAgentBatterySampleInterval(value: unknown): value is number {
  return typeof value === 'number'
    && Number.isInteger(value)
    && value >= 0
    && value <= DEVICE_AGENT_MAX_BATTERY_SAMPLE_INTERVAL_MINUTES
}

/**
 * 判定阈值：没有这一节（旧版主后台）或缺了某一项时用默认值；是整数就原样显示，
 * 即使越界也不悄悄改掉（那就是主后台此刻在用的值），保存前由本地校验挂到输入框下面。
 */
function normalizeBatteryThresholds(value: unknown): DeviceAgentBatteryThresholds {
  const raw = asRecord(value)
  const thresholds = createDefaultDeviceAgentBatteryThresholds()
  for (const key of DEVICE_AGENT_BATTERY_THRESHOLD_KEYS) {
    const item = raw[key]
    if (typeof item === 'number' && Number.isInteger(item)) {
      thresholds[key] = item
    }
  }
  return thresholds
}

// 旧策略正文里没有电池这一节、或采样间隔不合法：按默认 5 分钟显示（与主后台、管家一致）。
// 提醒开关只有明确为 false 才关（默认开，与主后台一致）；阈值缺项用默认值。
function normalizeBatteryPolicy(value: unknown): DeviceAgentBatteryPolicy {
  const raw = asRecord(value)
  const interval = raw.sampleIntervalMinutes
  return {
    sampleIntervalMinutes: isValidDeviceAgentBatterySampleInterval(interval)
      ? interval
      : DEVICE_AGENT_DEFAULT_BATTERY_SAMPLE_INTERVAL_MINUTES,
    notify: { enabled: asRecord(raw.notify).enabled !== false },
    thresholds: normalizeBatteryThresholds(raw.thresholds),
  }
}

function normalizePolicyDocument(value: unknown): DeviceAgentPolicyDocument {
  const raw = asRecord(value)
  const cashier = asRecord(raw.cashier)
  const rustdesk = asRecord(raw.rustdesk)
  // 旧版主后台的策略里没有这一项，按「不启用」处理。
  const agent = asRecord(raw.agent)
  const systemUpdate = asRecord(raw.systemUpdate)
  const updateType = asString(systemUpdate.type) as DeviceAgentSystemUpdateType
  // 旧版主后台的策略里没有升级时间段，按「不限制」处理。
  const upgradeWindow = asRecord(cashier.upgradeWindow)
  const rustdeskWindow = asRecord(rustdesk.upgradeWindow)
  // 旧版主后台的策略里没有屏幕这一项，关锁屏、插电常亮都按「不管」处理。
  const screen = asRecord(raw.screen)
  return {
    cashier: {
      enabled: cashier.enabled === true,
      targetVersionCode: asNullableNumber(cashier.targetVersionCode),
      pilotVersionCode: asNullableNumber(cashier.pilotVersionCode),
      pilotStoreCodes: asStringList(cashier.pilotStoreCodes),
      blockUninstall: cashier.blockUninstall === true,
      runtimePermissions: asStringList(cashier.runtimePermissions),
      upgradeWindow: {
        enabled: upgradeWindow.enabled === true,
        startMinutes: asNullableNumber(upgradeWindow.startMinutes),
        endMinutes: asNullableNumber(upgradeWindow.endMinutes),
      },
    },
    rustdesk: {
      enabled: rustdesk.enabled === true,
      blockUninstall: rustdesk.blockUninstall === true,
      reinstallIfForeignInstaller: rustdesk.reinstallIfForeignInstaller === true,
      // 旧版主后台没有这两项：按「没有试点、不限制时间」处理。
      pilotStoreCodes: asStringList(rustdesk.pilotStoreCodes),
      upgradeWindow: {
        enabled: rustdeskWindow.enabled === true,
        startMinutes: asNullableNumber(rustdeskWindow.startMinutes),
        endMinutes: asNullableNumber(rustdeskWindow.endMinutes),
      },
    },
    agent: {
      enabled: agent.enabled === true,
      allStores: agent.allStores === true,
      storeCodes: asStringList(agent.storeCodes),
    },
    systemUpdate: {
      // 认不出的类型按「不干预」处理，保存时服务端仍会再校验一次。
      type: SYSTEM_UPDATE_TYPES.includes(updateType) ? updateType : 'none',
      startMinutes: asNullableNumber(systemUpdate.startMinutes),
      endMinutes: asNullableNumber(systemUpdate.endMinutes),
    },
    restrictions: asStringList(raw.restrictions)
      .filter((item): item is DeviceAgentRestriction => RESTRICTIONS.includes(item as DeviceAgentRestriction)),
    screen: {
      keyguardDisabled: screen.keyguardDisabled === true,
      stayOnWhilePluggedIn: screen.stayOnWhilePluggedIn === true,
    },
    kiosk: normalizeKioskPolicy(raw.kiosk),
    findDevice: normalizeFindDevicePolicy(raw.findDevice),
    battery: normalizeBatteryPolicy(raw.battery),
  }
}

function normalizePolicy(value: unknown): DeviceAgentPolicy {
  const raw = asRecord(value)
  return {
    policyVersion: asNullableNumber(raw.policyVersion) ?? 0,
    document: normalizePolicyDocument(raw.document),
    updatedAtUtc: asNullableString(raw.updatedAtUtc),
    updatedBy: asNullableString(raw.updatedBy),
    problems: asStringList(raw.problems),
    availableAgentVersionCode: asNullableNumber(raw.availableAgentVersionCode),
    availableRustdeskVersionCode: asNullableNumber(raw.availableRustdeskVersionCode),
    availableRustdeskPilotVersionCode: asNullableNumber(raw.availableRustdeskPilotVersionCode),
    availableCashierBuilds: normalizeCashierBuilds(raw.availableCashierBuilds),
  }
}

export async function getDeviceAgentDevices(): Promise<DeviceAgentDevice[]> {
  const response = await request.get<ApiResponse<unknown>>(`${API_BASE}/devices`)
  const data = unwrapApiData(response)
  return Array.isArray(data) ? data.map(normalizeDevice).filter((device) => device.deviceId) : []
}

export async function getDeviceAgentPolicy(): Promise<DeviceAgentPolicy> {
  const response = await request.get<ApiResponse<unknown>>(`${API_BASE}/policy`)
  return normalizePolicy(unwrapApiData(response))
}

/** 保存策略。expectedPolicyVersion 是读到的版本号（首次保存传 0），与库里不一致时服务端回 409。 */
export async function saveDeviceAgentPolicy(
  expectedPolicyVersion: number,
  document: DeviceAgentPolicyDocument,
): Promise<DeviceAgentPolicy> {
  const response = await request.put<ApiResponse<unknown>>(`${API_BASE}/policy`, {
    expectedPolicyVersion,
    document,
  })
  return normalizePolicy(unwrapApiData(response))
}

export async function createDeviceAgentEnrollmentToken(
  payload: DeviceAgentCreateEnrollmentTokenPayload,
): Promise<DeviceAgentEnrollmentTokenCreated> {
  const note = payload.note?.trim()
  const response = await request.post<ApiResponse<unknown>>(`${API_BASE}/enrollment-tokens`, {
    storeCode: payload.storeCode,
    validMinutes: payload.validMinutes,
    ...(note ? { note } : {}),
  })
  const raw = asRecord(unwrapApiData(response))
  return {
    token: asString(raw.token),
    storeCode: asString(raw.storeCode),
    expiresAtUtc: asNullableString(raw.expiresAtUtc),
    // 原样交给二维码组件：内容由服务端拼好，这里不解析也不改写。
    provisioningQrPayload: asNullableString(raw.provisioningQrPayload),
  }
}

/** 吊销只让这台平板的凭据失效，不解除平板上的设备所有者，也不卸载任何应用。 */
export async function revokeDeviceAgentDevice(deviceId: string): Promise<DeviceAgentDevice> {
  const response = await request.post<ApiResponse<unknown>>(
    `${API_BASE}/devices/${encodeURIComponent(deviceId)}/revoke`,
    {},
  )
  return normalizeDevice(unwrapApiData(response))
}

/**
 * 给这台平板下达「清空锁屏密码」。平板下次同步（约 15 分钟内，重启后不用解锁也会同步）时执行；
 * 返回更新后的这一行，里面带着刚下达的这条指令。
 */
export async function resetDeviceAgentLockPassword(deviceId: string): Promise<DeviceAgentDevice> {
  const response = await request.post<ApiResponse<unknown>>(
    `${API_BASE}/devices/${encodeURIComponent(deviceId)}/reset-lock-password`,
    {},
  )
  return normalizeDevice(unwrapApiData(response))
}

/**
 * 一台平板最近 days 天（1–90，默认 7）的位置记录，新的在前，最多 2000 条。要 ViewLocation 权限。
 * 坐标是敏感信息：只在这里取，设备列表里的心跳不带位置。
 */
export async function getDeviceAgentLocations(
  deviceId: string,
  days = DEVICE_AGENT_DEFAULT_LOCATION_DAYS,
): Promise<DeviceAgentLocationHistory> {
  const response = await request.get<ApiResponse<unknown>>(
    `${API_BASE}/devices/${encodeURIComponent(deviceId)}/locations`,
    { params: { days: clampDeviceAgentLocationDays(days) } },
  )
  const raw = asRecord(unwrapApiData(response))
  return {
    deviceId: asString(raw.deviceId),
    storeCode: asString(raw.storeCode),
    lastHeartbeatAtUtc: asNullableString(raw.lastHeartbeatAtUtc),
    items: (Array.isArray(raw.items) ? raw.items : [])
      .slice(0, MAX_LOCATION_ITEMS)
      .flatMap((item) => {
        const location = normalizeLocation(item)
        return location ? [location] : []
      }),
  }
}

/** 天数只认 1 / 7 / 30，其它值按 1（与服务端同一口径）。 */
export function normalizeDeviceAgentBatteryDays(days: unknown): DeviceAgentBatteryDays {
  return DEVICE_AGENT_BATTERY_DAYS.includes(days as DeviceAgentBatteryDays) ? days as DeviceAgentBatteryDays : 1
}

function normalizeBatterySample(value: unknown): DeviceAgentBatterySample | null {
  const raw = asRecord(value)
  const sampledAtUtc = asNullableString(raw.sampledAtUtc)
  // 没有时间、或时间读不懂的样本画不到图上，丢掉。
  if (!sampledAtUtc || Number.isNaN(Date.parse(sampledAtUtc))) {
    return null
  }
  return {
    sampledAtUtc,
    level: asPercent(raw.level),
    status: asNullableNumber(raw.status),
    plugged: asNullableNumber(raw.plugged),
    temperatureDeciC: asNullableNumber(raw.temperatureDeciC),
    voltageMv: asNullableNumber(raw.voltageMv),
    health: asNullableNumber(raw.health),
    chargingState: asNullableNumber(raw.chargingState),
    thermalStatus: asNullableNumber(raw.thermalStatus),
  }
}

function normalizeBatteryDaily(value: unknown): DeviceAgentBatteryDaily | null {
  const raw = asRecord(value)
  const statDate = asNullableString(raw.statDate)
  if (!statDate || !STAT_DATE_PATTERN.test(statDate)) {
    return null
  }
  return {
    statDate,
    sampleCount: asCount(raw.sampleCount),
    pluggedMinutes: asCount(raw.pluggedMinutes),
    minLevel: asPercent(raw.minLevel),
    maxLevel: asPercent(raw.maxLevel),
    maxTemperatureDeciC: asNullableNumber(raw.maxTemperatureDeciC),
    avgTemperatureDeciC: asNullableNumber(raw.avgTemperatureDeciC),
    minutesAtOrAbove42C: asCount(raw.minutesAtOrAbove42C),
    minutesAtOrAbove45C: asCount(raw.minutesAtOrAbove45C),
    pluggedNotChargingMinutes: asCount(raw.pluggedNotChargingMinutes),
    maxPluggedDropIn60Min: asNullableNumber(raw.maxPluggedDropIn60Min),
    lastHealth: asNullableNumber(raw.lastHealth),
    lastCycleCount: asNullableNumber(raw.lastCycleCount),
    maxThermalStatus: asNullableNumber(raw.maxThermalStatus),
    // 第 2 期新增；旧版主后台不返回、那天没估出来为 null。
    estimatedCapacityMah: asPositiveNumber(raw.estimatedCapacityMah),
  }
}

/**
 * 一台平板的电池曲线与告警（权限与设备列表相同）。days = 1 / 7 给原始样本，30 给每日汇总；告警是未结的 + 最近 30 天结案的。
 * 样本、每日汇总再按时间排一次序：画图和悬停查找都依赖升序。
 */
export async function getDeviceAgentBattery(
  deviceId: string,
  days: DeviceAgentBatteryDays = 1,
): Promise<DeviceAgentBatteryHistory> {
  const requestedDays = normalizeDeviceAgentBatteryDays(days)
  const response = await request.get<ApiResponse<unknown>>(
    `${API_BASE}/devices/${encodeURIComponent(deviceId)}/battery`,
    { params: { days: requestedDays } },
  )
  const raw = asRecord(unwrapApiData(response))
  const samples = (Array.isArray(raw.samples) ? raw.samples : [])
    .flatMap((item) => {
      const sample = normalizeBatterySample(item)
      return sample ? [sample] : []
    })
    .sort((left, right) => Date.parse(left.sampledAtUtc) - Date.parse(right.sampledAtUtc))
    .slice(-MAX_BATTERY_SAMPLES)
  const daily = (Array.isArray(raw.daily) ? raw.daily : [])
    .flatMap((item) => {
      const day = normalizeBatteryDaily(item)
      return day ? [day] : []
    })
    .sort((left, right) => left.statDate.localeCompare(right.statDate))
    .slice(-MAX_BATTERY_DAILY)
  return {
    deviceId: asString(raw.deviceId),
    storeCode: asString(raw.storeCode),
    // 服务端没回天数（或回了别的）：按这次请求的天数。
    days: DEVICE_AGENT_BATTERY_DAYS.includes(raw.days as DeviceAgentBatteryDays)
      ? raw.days as DeviceAgentBatteryDays
      : requestedDays,
    lastHeartbeatAtUtc: asNullableString(raw.lastHeartbeatAtUtc),
    samples,
    daily,
    alerts: normalizeBatteryAlerts(raw.alerts),
  }
}

// 三个查找动作的公共部分：POST 到设备下的子路径，返回更新后的这一行（里面带着刚下的这条指令）。
async function postDeviceAgentFindCommand(deviceId: string, action: 'locate' | 'ring' | 'stop-ring') {
  const response = await request.post<ApiResponse<unknown>>(
    `${API_BASE}/devices/${encodeURIComponent(deviceId)}/${action}`,
    {},
  )
  return normalizeDevice(unwrapApiData(response))
}

/** 立即定位：平板收到后取一次新位置，随这一轮心跳上报。指令 30 分钟内没被取走就作废。 */
export function locateDeviceAgentDevice(deviceId: string): Promise<DeviceAgentDevice> {
  return postDeviceAgentFindCommand(deviceId, 'locate')
}

/** 远程响铃：平板以最大音量响 60 秒并弹出全屏页。指令 10 分钟内没被取走就作废。 */
export function ringDeviceAgentDevice(deviceId: string): Promise<DeviceAgentDevice> {
  return postDeviceAgentFindCommand(deviceId, 'ring')
}

/** 停止响铃；还没被平板取走的响铃指令会被取消（状态变成 Cancelled）。 */
export function stopRingDeviceAgentDevice(deviceId: string): Promise<DeviceAgentDevice> {
  return postDeviceAgentFindCommand(deviceId, 'stop-ring')
}

/** 把一台平板改到另一家门店：只改总部登记的门店号，凭据不变。返回改后的这一行。 */
export async function changeDeviceAgentDeviceStore(deviceId: string, storeCode: string): Promise<DeviceAgentDevice> {
  const response = await request.post<ApiResponse<unknown>>(
    `${API_BASE}/devices/${encodeURIComponent(deviceId)}/store`,
    { storeCode },
  )
  return normalizeDevice(unwrapApiData(response))
}

/**
 * 生成锁机应答码：店里把平板上显示的口令报给总部，总部选好动作后生成，店员在平板上输入。
 * 服务端不落库，只记谁给哪台平板生成了什么动作；已吊销的平板也能生成（它可能正锁着又连不上总部）。
 */
export async function createDeviceAgentKioskUnlockCode(
  deviceId: string,
  challenge: string,
  action: DeviceAgentKioskUnlockAction,
): Promise<string> {
  const response = await request.post<ApiResponse<unknown>>(
    `${API_BASE}/devices/${encodeURIComponent(deviceId)}/kiosk-unlock-code`,
    { challenge, action },
  )
  const code = asString(asRecord(unwrapApiData(response)).code)
  if (!KIOSK_UNLOCK_CODE_PATTERN.test(code)) {
    throw new Error('Unexpected kiosk unlock code response')
  }
  return code
}

/**
 * 改一台平板的本机锁机设置（跟随策略 / 强制锁机 / 强制不锁）。备注去首尾空格，空着提交 null。
 * 不升策略版本；平板下一次同步（最长约 15 分钟）生效。模式和备注都没变时服务端不写记录，直接回当前这一行。
 */
export async function setDeviceAgentKioskOverride(
  deviceId: string,
  payload: DeviceAgentSetKioskOverridePayload,
): Promise<DeviceAgentDevice> {
  const note = payload.note?.trim()
  const response = await request.put<ApiResponse<unknown>>(
    `${API_BASE}/devices/${encodeURIComponent(deviceId)}/kiosk-override`,
    { mode: payload.mode, note: note || null },
  )
  return normalizeDevice(unwrapApiData(response))
}

function normalizeKioskOverrideHistoryItem(value: unknown): DeviceAgentKioskOverrideHistoryItem | null {
  const raw = asRecord(value)
  const id = asNullableNumber(raw.id)
  if (id === null) {
    return null
  }
  return {
    id,
    storeCode: clipShort(asNullableString(raw.storeCode)),
    fromMode: normalizeKioskOverrideMode(raw.fromMode),
    toMode: normalizeKioskOverrideMode(raw.toMode),
    note: clip(asNullableString(raw.note)),
    changedBy: clipShort(asNullableString(raw.changedBy)),
    changedAtUtc: asNullableString(raw.changedAtUtc),
  }
}

/** 本机锁机设置的修改记录：最多 50 条，新的在前（保持服务端顺序）。吊销的平板也能看。 */
export async function getDeviceAgentKioskOverrideHistory(deviceId: string): Promise<DeviceAgentKioskOverrideHistoryItem[]> {
  const response = await request.get<ApiResponse<unknown>>(
    `${API_BASE}/devices/${encodeURIComponent(deviceId)}/kiosk-override/history`,
    { cache: 'no-store' },
  )
  const data = unwrapApiData(response)
  return (Array.isArray(data) ? data : [])
    .slice(0, MAX_KIOSK_OVERRIDE_HISTORY)
    .flatMap((item) => {
      const entry = normalizeKioskOverrideHistoryItem(item)
      return entry ? [entry] : []
    })
}

// ---------- 远程拍照 ----------

function normalizePhotoPrecheck(value: unknown): DeviceAgentPhotoPrecheck {
  const raw = asRecord(value)
  const limit = asNullableNumber(raw.quotaLimit)
  const quotaLimit = limit !== null && Number.isInteger(limit) && limit > 0 ? limit : DEVICE_AGENT_PHOTO_QUOTA_LIMIT
  const remaining = asNullableNumber(raw.quotaRemaining)
  return {
    canTakePhoto: raw.canTakePhoto === true,
    unavailableReason: normalizePhotoUnavailableReason(raw.unavailableReason),
    quotaLimit,
    // 读不懂的剩余次数按 0：宁可先拦着，也不显示一个不存在的「还能拍 3 次」。
    quotaRemaining: remaining !== null && remaining >= 0 ? Math.min(quotaLimit, Math.floor(remaining)) : 0,
    quotaNextSlotAtUtc: asNullableString(raw.quotaNextSlotAtUtc),
    commandPending: raw.commandPending === true,
    network: PHOTO_NETWORKS.includes(raw.network as DeviceAgentPhotoNetwork) ? raw.network as DeviceAgentPhotoNetwork : 'UNKNOWN',
    networkObservedAtUtc: asNullableString(raw.networkObservedAtUtc),
  }
}

function asPositiveSize(value: unknown) {
  const number = asNullableNumber(value)
  return number !== null && number > 0 ? number : null
}

/** 一张照片的元数据；没有合法的照片编号、镜头不是 front / back、没有指令号的丢掉。 */
function normalizePhoto(value: unknown): DeviceAgentPhoto | null {
  const raw = asRecord(value)
  const photoId = asString(raw.photoId)
  const commandId = asNullableNumber(raw.commandId)
  const lens = raw.lens === 'front' || raw.lens === 'back' ? raw.lens : null
  if (!PHOTO_ID_PATTERN.test(photoId) || commandId === null || !lens) {
    return null
  }
  return {
    photoId,
    commandId,
    lens,
    capturedAtUtc: asNullableString(raw.capturedAtUtc),
    receivedAtUtc: asNullableString(raw.receivedAtUtc),
    width: asPositiveSize(raw.width),
    height: asPositiveSize(raw.height),
    bytes: asPositiveSize(raw.bytes),
    isDark: raw.isDark === true,
    expiresAtUtc: asNullableString(raw.expiresAtUtc),
    held: raw.held === true,
    heldBy: clipShort(asNullableString(raw.heldBy)),
    heldAtUtc: asNullableString(raw.heldAtUtc),
    holdReason: clip(asNullableString(raw.holdReason)),
    // 认不出的状态当「不能取图」，不能当成还在。
    state: PHOTO_STATES.includes(raw.state as DeviceAgentPhotoState) ? raw.state as DeviceAgentPhotoState : 'UNKNOWN',
    removedAtUtc: asNullableString(raw.removedAtUtc),
  }
}

const LENS_ORDER: Record<DeviceAgentPhoto['lens'], number> = { front: 0, back: 1 }

function normalizePhotoGroup(value: unknown): DeviceAgentPhotoGroup | null {
  const raw = asRecord(value)
  const commandId = asNullableNumber(raw.commandId)
  if (commandId === null) {
    return null
  }
  const status = asString(raw.status) as DeviceAgentCommandStatus
  return {
    commandId,
    status: COMMAND_STATUSES.includes(status) ? status : 'Unknown',
    resultDetail: clip(asNullableString(raw.resultDetail)),
    requestedBy: clipShort(asNullableString(raw.requestedBy)),
    requestedAtUtc: asNullableString(raw.requestedAtUtc),
    finishedAtUtc: asNullableString(raw.finishedAtUtc),
    expiresAtUtc: asNullableString(raw.expiresAtUtc),
    storeCode: clipShort(asNullableString(raw.storeCode)),
    reasonCode: clipShort(asNullableString(raw.reasonCode)),
    reasonNote: clip(asNullableString(raw.reasonNote)),
    viewCount: asCount(raw.viewCount),
    viewers: asStringList(raw.viewers)
      .slice(0, MAX_PHOTO_VIEWERS)
      .map((item) => clipShort(item) ?? ''),
    // 前摄在前、后摄在后，与平板拍的顺序一致。
    photos: (Array.isArray(raw.photos) ? raw.photos : [])
      .slice(0, MAX_PHOTOS_PER_GROUP)
      .flatMap((item) => {
        const photo = normalizePhoto(item)
        return photo ? [photo] : []
      })
      .sort((left, right) => LENS_ORDER[left.lens] - LENS_ORDER[right.lens]),
  }
}

/**
 * 拍照前查一下：还能拍几次、有没有一条在等、平板现在在不在门店。要 TakePhoto 权限；服务端不缓存，这里也不让浏览器缓存。
 */
export async function getDeviceAgentPhotoPrecheck(deviceId: string): Promise<DeviceAgentPhotoPrecheck> {
  const response = await request.get<ApiResponse<unknown>>(
    `${API_BASE}/devices/${encodeURIComponent(deviceId)}/photo-precheck`,
    { cache: 'no-store' },
  )
  return normalizePhotoPrecheck(unwrapApiData(response))
}

/**
 * 下拍照指令：前后摄各拍一张。理由去首尾空格后提交，空着的说明为 null。返回更新后的这一行（带着刚下的这条拍照指令）。
 */
export async function takeDeviceAgentPhoto(
  deviceId: string,
  payload: DeviceAgentTakePhotoPayload,
): Promise<DeviceAgentDevice> {
  const note = payload.reasonNote?.trim()
  const response = await request.post<ApiResponse<unknown>>(
    `${API_BASE}/devices/${encodeURIComponent(deviceId)}/photo`,
    { reasonCode: payload.reasonCode, reasonNote: note || null, acknowledged: payload.acknowledged === true },
  )
  return normalizeDevice(unwrapApiData(response))
}

/** 一台平板最近 days 天（1–90，默认 30）的拍照指令与照片元数据，新的在前。要 ViewPhoto 权限；不含图片字节。 */
export async function getDeviceAgentPhotos(
  deviceId: string,
  days = DEVICE_AGENT_DEFAULT_PHOTO_DAYS,
): Promise<DeviceAgentPhotoList> {
  const response = await request.get<ApiResponse<unknown>>(
    `${API_BASE}/devices/${encodeURIComponent(deviceId)}/photos`,
    { params: { days: clampDeviceAgentPhotoDays(days) }, cache: 'no-store' },
  )
  const raw = asRecord(unwrapApiData(response))
  const retentionDays = asNullableNumber(raw.retentionDays)
  return {
    deviceId: asString(raw.deviceId),
    storeCode: asString(raw.storeCode),
    retentionDays: retentionDays !== null && retentionDays > 0 ? retentionDays : DEFAULT_PHOTO_RETENTION_DAYS,
    groups: (Array.isArray(raw.groups) ? raw.groups : [])
      .slice(0, MAX_PHOTO_GROUPS)
      .flatMap((item) => {
        const group = normalizePhotoGroup(item)
        return group ? [group] : []
      }),
  }
}

// 取图：带登录态按 Blob 取回（不把地址交给 <img>，也不用 COS 预签名地址）。每次调用服务端都记一条审计。
async function fetchDeviceAgentPhotoBlob(photoId: string, download: boolean, signal?: AbortSignal): Promise<Blob> {
  const blob = await request.get<Blob>(`${API_BASE}/photos/${encodeURIComponent(photoId)}`, {
    params: download ? { download: 1 } : undefined,
    responseType: 'blob',
    cache: 'no-store',
    signal,
  })
  if (!(blob instanceof Blob)) {
    throw new Error('Unexpected device agent photo response')
  }
  // 业务失败可能仍回 200 + JSON：转成带错误码的 RequestError，不能当图片显示。
  if (blob.type.includes('json')) {
    unwrapApiData(JSON.parse(await blob.text()) as ApiResponse<unknown>)
    throw new Error('Unexpected device agent photo response')
  }
  return blob
}

/** 看图（缩略图与大图共用这一份字节）。服务端记一条「查看」。 */
export function getDeviceAgentPhotoBlob(photoId: string, signal?: AbortSignal): Promise<Blob> {
  return fetchDeviceAgentPhotoBlob(photoId, false, signal)
}

/** 下载原图。服务端记一条「下载」（与查看分开计），所以不复用已经取过的缩略图字节。 */
export function downloadDeviceAgentPhoto(photoId: string): Promise<Blob> {
  return fetchDeviceAgentPhotoBlob(photoId, true)
}

// 保全 / 取消保全 / 删除共用：POST 到照片下的子路径，正文只有理由，回更新后的这一张。
async function postDeviceAgentPhotoAction(photoId: string, action: 'hold' | 'unhold' | 'delete', reason: string) {
  const response = await request.post<ApiResponse<unknown>>(
    `${API_BASE}/photos/${encodeURIComponent(photoId)}/${action}`,
    { reason: reason.trim() },
  )
  const photo = normalizePhoto(unwrapApiData(response))
  if (!photo) {
    throw new Error('Unexpected device agent photo response')
  }
  return photo
}

/** 保全：这张照片不再到期自动删（交警方等）。理由去首尾空格后 4–200 字。 */
export function holdDeviceAgentPhoto(photoId: string, reason: string): Promise<DeviceAgentPhoto> {
  return postDeviceAgentPhotoAction(photoId, 'hold', reason)
}

/** 取消保全：恢复按到期日自动删。 */
export function unholdDeviceAgentPhoto(photoId: string, reason: string): Promise<DeviceAgentPhoto> {
  return postDeviceAgentPhotoAction(photoId, 'unhold', reason)
}

/** 删除：删掉存储里的图片，元数据保留。保全中的照片服务端回 409，要先取消保全。 */
export function deleteDeviceAgentPhoto(photoId: string, reason: string): Promise<DeviceAgentPhoto> {
  return postDeviceAgentPhotoAction(photoId, 'delete', reason)
}

// ---------- 拍照审计明细 ----------

/** 取整并夹在 [min, max]；不是有限数字的回到 fallback。 */
function clampInteger(value: unknown, min: number, max: number, fallback: number) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback
  }
  return Math.min(max, Math.max(min, Math.round(value)))
}

function asPositiveId(value: unknown) {
  const number = asNullableNumber(value)
  return number !== null && Number.isSafeInteger(number) && number > 0 ? number : null
}

/** 审计的天数：取整并夹在 1–366 之间（服务端同一口径），读不懂的回到默认 30 天。 */
export function clampDeviceAgentPhotoEventDays(days: unknown) {
  return clampInteger(days, MIN_PHOTO_EVENT_DAYS, MAX_PHOTO_EVENT_DAYS, DEVICE_AGENT_DEFAULT_PHOTO_EVENT_DAYS)
}

/** 筛选文本：去首尾空格，超长的截到服务端上限（否则整条请求会被回 400），空的不带。 */
function filterText(value: unknown, maxLength: number) {
  const trimmed = typeof value === 'string' ? value.trim().slice(0, maxLength).trim() : ''
  return trimmed || undefined
}

/**
 * 审计查询参数：天数、页码、每页条数夹到服务端认的范围；事件类型只认白名单；指令号只认正整数；
 * 空的、不合格的筛选项不带（等于「全部」），不让一个坏值把整条请求变成 400。
 */
export function buildDeviceAgentPhotoEventParams(query: DeviceAgentPhotoEventQuery = {}) {
  const eventType = query.eventType && DEVICE_AGENT_PHOTO_EVENT_TYPES.includes(query.eventType) ? query.eventType : undefined
  return {
    days: clampDeviceAgentPhotoEventDays(query.days),
    storeCode: filterText(query.storeCode, DEVICE_AGENT_PHOTO_EVENT_FILTER_MAX_LENGTH.storeCode),
    deviceId: filterText(query.deviceId, DEVICE_AGENT_PHOTO_EVENT_FILTER_MAX_LENGTH.deviceId),
    eventType,
    actor: filterText(query.actor, DEVICE_AGENT_PHOTO_EVENT_FILTER_MAX_LENGTH.actor),
    commandId: asPositiveId(query.commandId) ?? undefined,
    page: clampInteger(query.page, 1, MAX_PHOTO_EVENT_PAGE, 1),
    pageSize: clampInteger(query.pageSize, 1, MAX_PHOTO_EVENT_PAGE_SIZE, DEVICE_AGENT_DEFAULT_PHOTO_EVENT_PAGE_SIZE),
  }
}

/**
 * 一条审计记录：没有合法编号的丢掉（表格靠它当行键）；事件类型只认白名单，认不出的当 UNKNOWN；
 * 镜头只认 front / back；照片编号只认 GUID 形状；字符串照第 1 期的上限截断，多余字段不进前端状态。
 */
function normalizePhotoEvent(value: unknown): DeviceAgentPhotoEvent | null {
  const raw = asRecord(value)
  const id = asNullableNumber(raw.id)
  if (id === null || !Number.isSafeInteger(id)) {
    return null
  }
  const photoId = asString(raw.photoId)
  return {
    id,
    atUtc: asNullableString(raw.atUtc),
    eventType: DEVICE_AGENT_PHOTO_EVENT_TYPES.includes(raw.eventType as DeviceAgentPhotoEventType)
      ? raw.eventType as DeviceAgentPhotoEventType
      : 'UNKNOWN',
    actor: clipShort(asNullableString(raw.actor)),
    clientIp: clipShort(asNullableString(raw.clientIp)),
    commandId: asPositiveId(raw.commandId),
    deviceId: clipShort(asNullableString(raw.deviceId)) ?? '',
    serialNumber: clipShort(asNullableString(raw.serialNumber)),
    storeCode: clipShort(asNullableString(raw.storeCode)),
    reasonCode: clipShort(asNullableString(raw.reasonCode)),
    detail: clip(asNullableString(raw.detail)),
    photoId: PHOTO_ID_PATTERN.test(photoId) ? photoId : null,
    lens: raw.lens === 'front' || raw.lens === 'back' ? raw.lens : null,
  }
}

/**
 * 拍照审计明细（服务端分页，新的在前）。要 ViewPhoto 权限；服务端回 no-store，这里也不让浏览器缓存。
 * 回来的页码 / 每页条数 / 天数读不懂时按这次请求的值；总数至少不小于已经翻过的条数加本页条数。
 */
export async function getDeviceAgentPhotoEvents(query: DeviceAgentPhotoEventQuery = {}): Promise<DeviceAgentPhotoEventPage> {
  const params = buildDeviceAgentPhotoEventParams(query)
  const response = await request.get<ApiResponse<unknown>>(`${API_BASE}/photo-events`, { params, cache: 'no-store' })
  const raw = asRecord(unwrapApiData(response))
  const page = clampInteger(raw.page, 1, MAX_PHOTO_EVENT_PAGE, params.page)
  const pageSize = clampInteger(raw.pageSize, 1, MAX_PHOTO_EVENT_PAGE_SIZE, params.pageSize)
  const items = (Array.isArray(raw.items) ? raw.items : [])
    .slice(0, MAX_PHOTO_EVENT_PAGE_SIZE)
    .flatMap((item) => {
      const event = normalizePhotoEvent(item)
      return event ? [event] : []
    })
  return {
    days: clampInteger(raw.days, MIN_PHOTO_EVENT_DAYS, MAX_PHOTO_EVENT_DAYS, params.days),
    page,
    pageSize,
    total: Math.max(Math.floor(asCount(raw.total)), (page - 1) * pageSize + items.length),
    items,
  }
}

// ---------- 丢失模式 ----------

// 认不出的状态按「丢失中」：界面照样给出「已找回」等按钮，真不能做时由服务端拒。
function normalizeLostCaseStatus(value: unknown): DeviceAgentLostCaseStatus {
  return value === 'RELEASING' || value === 'CLOSED' ? value : 'OPEN'
}

/** 一个案件：没有合法案件号的丢掉。只取约定里的字段，响应里万一带了 PIN 也不进前端状态。 */
function normalizeLostCase(value: unknown): DeviceAgentLostCase | null {
  const raw = asRecord(value)
  const caseId = asPositiveId(raw.caseId)
  if (caseId === null) {
    return null
  }
  return {
    caseId,
    deviceId: asString(raw.deviceId),
    serialNumber: clipShort(asNullableString(raw.serialNumber)),
    model: clipShort(asNullableString(raw.model)),
    storeCode: asString(raw.storeCode),
    status: normalizeLostCaseStatus(raw.status),
    reasonCode: clipShort(asNullableString(raw.reasonCode)),
    reasonNote: clip(asNullableString(raw.reasonNote)),
    contactPhone: clipShort(asString(raw.contactPhone)) ?? '',
    message: clip(asString(raw.message)) ?? '',
    rev: asCount(raw.rev),
    trackLocation: raw.trackLocation === true,
    pinAvailable: raw.pinAvailable === true,
    pinAppliedAtUtc: asNullableString(raw.pinAppliedAtUtc),
    lockedAtUtc: asNullableString(raw.lockedAtUtc),
    autoPhoto: raw.autoPhoto === true,
    autoPhotoUntilUtc: asNullableString(raw.autoPhotoUntilUtc),
    lastAutoPhotoAtUtc: asNullableString(raw.lastAutoPhotoAtUtc),
    lastContactAtUtc: asNullableString(raw.lastContactAtUtc),
    lastReconnectAtUtc: asNullableString(raw.lastReconnectAtUtc),
    reconnectCount: Math.floor(asCount(raw.reconnectCount)),
    reconnectUnacknowledged: raw.reconnectUnacknowledged === true,
    markedBy: clipShort(asNullableString(raw.markedBy)),
    markedAtUtc: asNullableString(raw.markedAtUtc),
    foundBy: clipShort(asNullableString(raw.foundBy)),
    foundAtUtc: asNullableString(raw.foundAtUtc),
    foundReason: clipShort(asNullableString(raw.foundReason)),
    foundNote: clip(asNullableString(raw.foundNote)),
    closedAtUtc: asNullableString(raw.closedAtUtc),
    retainUntilUtc: asNullableString(raw.retainUntilUtc),
  }
}

function requireLostCase(value: unknown): DeviceAgentLostCase {
  const lostCase = normalizeLostCase(value)
  if (!lostCase) {
    throw new Error('Unexpected device agent lost case response')
  }
  return lostCase
}

// 平板自己报的执行情况：枚举类字段只当文本，长度设上限。
function normalizeLostAgentReport(value: unknown): DeviceAgentLostAgentReport | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }
  const raw = asRecord(value)
  const queued = asNullableNumber(raw.queued)
  return {
    state: clipShort(asNullableString(raw.state)),
    caseId: asPositiveId(raw.caseId),
    rev: asNullableNumber(raw.rev),
    userUnlocked: asNullableBoolean(raw.userUnlocked),
    pinApplied: asNullableBoolean(raw.pinApplied),
    pinError: clipShort(asNullableString(raw.pinError)),
    lockInfoApplied: asNullableBoolean(raw.lockInfoApplied),
    keyguardInLockTask: asNullableBoolean(raw.keyguardInLockTask),
    service: clipShort(asNullableString(raw.service)),
    intervalSeconds: asPositiveNumber(raw.intervalSeconds),
    queued: queued !== null && queued >= 0 ? Math.floor(queued) : null,
    oldestQueuedAtUtc: asNullableString(raw.oldestQueuedAtUtc),
    lastFixAtUtc: asNullableString(raw.lastFixAtUtc),
    pinCleared: asNullableBoolean(raw.pinCleared),
    reportedAtUtc: asNullableString(raw.reportedAtUtc),
  }
}

function normalizeLostEvent(value: unknown): DeviceAgentLostEvent | null {
  const raw = asRecord(value)
  const id = asPositiveId(raw.id)
  if (id === null) {
    return null
  }
  return {
    id,
    eventType: DEVICE_AGENT_LOST_EVENT_TYPES.includes(raw.eventType as DeviceAgentLostEventType)
      ? raw.eventType as DeviceAgentLostEventType
      : 'UNKNOWN',
    actor: clipShort(asNullableString(raw.actor)),
    clientIp: clipShort(asNullableString(raw.clientIp)),
    detail: clip(asNullableString(raw.detail)),
    commandId: asPositiveId(raw.commandId),
    atUtc: asNullableString(raw.atUtc),
  }
}

/** 标记丢失前查一下。要 LostMode 权限；每次打开弹窗都重新问，不让浏览器缓存。 */
export async function getDeviceAgentLostPrecheck(deviceId: string): Promise<DeviceAgentLostPrecheck> {
  const response = await request.get<ApiResponse<unknown>>(
    `${API_BASE}/devices/${encodeURIComponent(deviceId)}/lost-precheck`,
    { cache: 'no-store' },
  )
  const raw = asRecord(unwrapApiData(response))
  return {
    canMarkLost: raw.canMarkLost === true,
    unavailableReason: normalizeLostUnavailableReason(raw.unavailableReason),
    canSetPin: raw.canSetPin === true,
    lastContactAtUtc: asNullableString(raw.lastContactAtUtc),
    network: PHOTO_NETWORKS.includes(raw.network as DeviceAgentPhotoNetwork) ? raw.network as DeviceAgentPhotoNetwork : 'UNKNOWN',
    likelyInUse: raw.likelyInUse === true,
    kioskState: KIOSK_STATES.includes(raw.kioskState as DeviceAgentKioskState) ? raw.kioskState as DeviceAgentKioskState : null,
    autoPhotoAvailable: raw.autoPhotoAvailable === true,
    confirmCodeSource: raw.confirmCodeSource === 'DEVICE_ID' ? 'DEVICE_ID' : 'SERIAL',
    notice: normalizeDeviceAgentLostNotice(raw.notice),
  }
}

/**
 * 标记丢失：平板几秒内（离线的等联网后）设 PIN、显示留言、锁屏。要 LostMode 权限；勾自动拍照还要 TakePhoto。
 * 文本去首尾空格后提交；没勾自动拍照时连同它的确认一起按 false 提交。
 */
export async function markDeviceAgentLost(deviceId: string, payload: DeviceAgentMarkLostPayload): Promise<DeviceAgentLostCase> {
  const note = payload.reasonNote?.trim()
  const autoPhoto = payload.autoPhoto === true
  const response = await request.post<ApiResponse<unknown>>(
    `${API_BASE}/devices/${encodeURIComponent(deviceId)}/lost`,
    {
      reasonCode: payload.reasonCode,
      reasonNote: note || null,
      contactPhone: payload.contactPhone.trim(),
      message: payload.message.trim(),
      autoPhoto,
      acknowledgedAutoPhoto: autoPhoto && payload.acknowledgedAutoPhoto === true,
      serialLast4: payload.serialLast4.trim(),
      acknowledged: payload.acknowledged === true,
      acknowledgedInStore: payload.acknowledgedInStore === true,
    },
  )
  return requireLostCase(unwrapApiData(response))
}

/** 案件列表（新的在前，最多 200）。open = 丢失中 + 等平板确认解除；days 只筛已结案的，取整并夹在 1–366。 */
export async function getDeviceAgentLostCases(
  status: 'open' | 'closed' | 'all' = 'open',
  days: number = DEVICE_AGENT_DEFAULT_LOST_CASE_DAYS,
): Promise<DeviceAgentLostCase[]> {
  const response = await request.get<ApiResponse<unknown>>(`${API_BASE}/lost-cases`, {
    params: {
      status,
      days: clampInteger(days, MIN_LOST_CASE_DAYS, MAX_LOST_CASE_DAYS, DEVICE_AGENT_DEFAULT_LOST_CASE_DAYS),
    },
    cache: 'no-store',
  })
  const data = unwrapApiData(response)
  return (Array.isArray(data) ? data : []).slice(0, MAX_LOST_CASES).flatMap((item) => {
    const lostCase = normalizeLostCase(item)
    return lostCase ? [lostCase] : []
  })
}

/** 案件详情：案件本身 + 平板最近上报的执行情况 + 事件（新的在前）。 */
export async function getDeviceAgentLostCase(caseId: number): Promise<DeviceAgentLostCaseDetail> {
  const response = await request.get<ApiResponse<unknown>>(`${API_BASE}/lost-cases/${caseId}`, { cache: 'no-store' })
  const data = unwrapApiData(response)
  const raw = asRecord(data)
  return {
    ...requireLostCase(data),
    agent: normalizeLostAgentReport(raw.agent),
    events: (Array.isArray(raw.events) ? raw.events : []).slice(0, MAX_LOST_EVENTS).flatMap((item) => {
      const event = normalizeLostEvent(item)
      return event ? [event] : []
    }),
  }
}

// 案件下的各个操作共用：POST 到子路径，回更新后的案件。
async function postDeviceAgentLostCase(
  caseId: number,
  action: 'edit' | 'acknowledge' | 'auto-photo' | 'found' | 'force-close',
  body: Record<string, unknown>,
): Promise<DeviceAgentLostCase> {
  const response = await request.post<ApiResponse<unknown>>(`${API_BASE}/lost-cases/${caseId}/${action}`, body)
  return requireLostCase(unwrapApiData(response))
}

/** 改锁屏上的电话和留言；平板下次联系总部时更新。 */
export function editDeviceAgentLostCase(caseId: number, contactPhone: string, message: string): Promise<DeviceAgentLostCase> {
  return postDeviceAgentLostCase(caseId, 'edit', { contactPhone: contactPhone.trim(), message: message.trim() })
}

/** 「知道了」：取消这次「重新联网」的提醒。 */
export function acknowledgeDeviceAgentLostCase(caseId: number): Promise<DeviceAgentLostCase> {
  return postDeviceAgentLostCase(caseId, 'acknowledge', {})
}

/** 续期（现在起 72 小时，要再确认一次）或停止自动拍照。停止只要 LostMode，续期还要 TakePhoto（没有回 403）。 */
export function updateDeviceAgentLostAutoPhoto(
  caseId: number,
  action: 'extend' | 'stop',
  acknowledged: boolean,
): Promise<DeviceAgentLostCase> {
  return postDeviceAgentLostCase(caseId, 'auto-photo', { action, acknowledged: acknowledged === true })
}

/** 已找回 / 误标：平板联网后清掉 PIN 和留言、停止定位，确认后结案。 */
export function markDeviceAgentFound(
  caseId: number,
  reasonCode: DeviceAgentLostFoundReason,
  note: string | null,
): Promise<DeviceAgentLostCase> {
  return postDeviceAgentLostCase(caseId, 'found', { reasonCode, note: note?.trim() || null })
}

/** 强制结案：不等平板确认，只收「等平板确认」的案件。会删掉解锁 PIN，所以要带上再次确认。 */
export function forceCloseDeviceAgentLostCase(caseId: number, note: string, acknowledged: boolean): Promise<DeviceAgentLostCase> {
  return postDeviceAgentLostCase(caseId, 'force-close', { note: note.trim(), acknowledged })
}

/**
 * 看解锁 PIN。要 ViewLostPin 权限，服务端每次都记一条「查看」。
 * 用 POST 不用 GET：每看一次都写审计，不是只读；而且 GET 的响应可能被系统或浏览器写进缓存文件
 * （iOS 实测带 no-store 也会），PIN 不能这样留下来。
 * 只在人点了「查看」后调用；形状不对直接当失败（错误信息里不带响应内容）。
 */
export async function getDeviceAgentLostPin(caseId: number): Promise<DeviceAgentLostPin> {
  const response = await request.post<ApiResponse<unknown>>(`${API_BASE}/lost-cases/${caseId}/pin`, {}, { cache: 'no-store' })
  const raw = asRecord(unwrapApiData(response))
  const pin = asString(raw.pin)
  if (!LOST_PIN_PATTERN.test(pin)) {
    throw new Error('Unexpected device agent lost pin response')
  }
  return { pin, pinAppliedAtUtc: asNullableString(raw.pinAppliedAtUtc) }
}

/** 案件期间的轨迹（新的在前，最多 5000 条）。要 ViewLocation 权限；位置是敏感信息，不让浏览器缓存。 */
export async function getDeviceAgentLostLocations(caseId: number): Promise<DeviceAgentLostTrack> {
  const response = await request.get<ApiResponse<unknown>>(`${API_BASE}/lost-cases/${caseId}/locations`, { cache: 'no-store' })
  const raw = asRecord(unwrapApiData(response))
  return {
    caseId: asPositiveId(raw.caseId) ?? caseId,
    deviceId: asString(raw.deviceId),
    storeCode: asString(raw.storeCode),
    items: (Array.isArray(raw.items) ? raw.items : []).slice(0, MAX_LOST_TRACK_ITEMS).flatMap((item) => {
      const location = normalizeLocation(item)
      return location ? [location] : []
    }),
    truncated: raw.truncated === true,
  }
}

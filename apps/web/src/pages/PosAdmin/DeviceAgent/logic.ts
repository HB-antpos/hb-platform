import { createDefaultDeviceAgentKioskPolicy } from '../../../services/deviceAgentService'
import type {
  DeviceAgentCashierBuild,
  DeviceAgentCommand,
  DeviceAgentDevice,
  DeviceAgentHeartbeatApp,
  DeviceAgentKioskPolicy,
  DeviceAgentKioskSystemUi,
  DeviceAgentKioskUnlockAction,
  DeviceAgentPolicyDocument,
  DeviceAgentRestriction,
  DeviceAgentSystemUpdateType,
} from '../../../types/deviceAgent'
import { RequestError } from '../../../utils/request'

/** 管家只管这三个包（与管家里写死的白名单、主后台的 DeviceAgentPackages 一致），最后一个是管家自己。 */
export const DEVICE_AGENT_CASHIER_PACKAGE = 'com.hbweb.posipad'
export const DEVICE_AGENT_RUSTDESK_PACKAGE = 'com.hbweb.rustdesk'
export const DEVICE_AGENT_SELF_PACKAGE = 'com.hbweb.deviceagent'

// 管家每 15 分钟同步一次，但门店闭店时平板会关机；超过一天没有心跳才算失联，避免每天早上一片红。
export const DEVICE_AGENT_STALE_AFTER_MS = 24 * 60 * 60 * 1000

// 键与主后台 SupportedRestrictions 一致（共 14 条）；显示顺序：一期的三条在前，之后按锁机方案「用户限制」表。
export const DEVICE_AGENT_RESTRICTIONS: DeviceAgentRestriction[] = [
  'no_factory_reset',
  'no_safe_boot',
  'no_add_user',
  'no_control_apps',
  'no_modify_accounts',
  'no_install_unknown_sources',
  'no_config_date_time',
  'no_network_reset',
  'no_usb_file_transfer',
  'no_airplane_mode',
  'no_config_locale',
  'no_config_vpn',
  'no_config_tethering',
  'no_config_screen_timeout',
]

/** 锁机整包放行系统设置时「强烈建议」勾上的六条：没勾全不拦保存，但保存确认框里逐条列出来。 */
export const DEVICE_AGENT_KIOSK_RECOMMENDED_RESTRICTIONS: DeviceAgentRestriction[] = [
  'no_control_apps',
  'no_modify_accounts',
  'no_install_unknown_sources',
  'no_config_date_time',
  'no_network_reset',
  'no_airplane_mode',
]

export const DEVICE_AGENT_KIOSK_SYSTEM_UI: DeviceAgentKioskSystemUi[] = ['systemInfo', 'home', 'overview', 'notifications', 'powerMenu']
/** 这几项系统界面依赖主屏键（系统接口本身的要求），勾上时自动带上主屏键。 */
export const DEVICE_AGENT_KIOSK_SYSTEM_UI_NEEDS_HOME: DeviceAgentKioskSystemUi[] = ['overview', 'notifications']
export const DEVICE_AGENT_KIOSK_UNLOCK_ACTIONS: DeviceAgentKioskUnlockAction[] = [
  'maintenance15',
  'maintenance60',
  'maintenance240',
  'suspend',
]
export const DEVICE_AGENT_KIOSK_CHROME_PACKAGE = 'com.android.chrome'
export const DEVICE_AGENT_KIOSK_MAX_GRACE_MINUTES = 1440
export const DEVICE_AGENT_KIOSK_MAX_STORES = 200
export const DEVICE_AGENT_KIOSK_MAX_EXTRA_PACKAGES = 16
export const DEVICE_AGENT_KIOSK_MAX_MAINTENANCE_PACKAGES = 8
export const DEVICE_AGENT_KIOSK_MAX_ALLOWED_URLS = 100
export const DEVICE_AGENT_KIOSK_MAX_ALLOWED_URL_LENGTH = 255
const KIOSK_MAX_START_URL_LENGTH = 2048
const KIOSK_MAX_PACKAGE_NAME_LENGTH = 255
const KIOSK_SETTINGS_PACKAGE = 'com.android.settings'
// 应用商店、系统安装器：不能常驻放行，也不能当浏览器；可以放进维护名单。与主后台 DeniedPackages 一致。
const KIOSK_DENIED_PACKAGES = [
  'com.android.vending',
  'com.android.packageinstaller',
  'com.google.android.packageinstaller',
  'com.sec.android.app.samsungapps',
]
const KIOSK_PACKAGE_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/
// 口令字母表与开通码相同（去掉 0、1、I、O），8 位。
const KIOSK_CHALLENGE_PATTERN = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$/
export const DEVICE_AGENT_SYSTEM_UPDATE_TYPES: DeviceAgentSystemUpdateType[] = ['none', 'automatic', 'postpone', 'windowed']

/** 开通码有效期选项（分钟）。服务端允许 5 分钟到 7 天。 */
export const DEVICE_AGENT_TOKEN_VALIDITY_MINUTES = [60, 1440, 4320, 10080]
export const DEVICE_AGENT_DEFAULT_TOKEN_VALIDITY_MINUTES = 1440

// 与主后台保存策略时的校验一致：android.permission.XXX，最多 30 条。
const RUNTIME_PERMISSION_PATTERN = /^android\.permission\.[A-Z0-9_]+$/
const MAX_RUNTIME_PERMISSIONS = 30
const MINUTES_PER_DAY = 24 * 60

/** 与主后台的 MinUpgradeWindowMinutes 一致：管家约 15 分钟同步一轮，留一小时才不至于天天错过。 */
export const DEVICE_AGENT_MIN_UPGRADE_WINDOW_MINUTES = 60

export type DeviceAgentDeviceStatus = 'revoked' | 'neverReported' | 'stale' | 'notOwner' | 'attention' | 'healthy'

export type DeviceAgentAppState = 'unmanaged' | 'upToDate' | 'failed' | 'waitingWindow' | 'pending'

export function findDeviceAgentApp(device: DeviceAgentDevice, packageName: string): DeviceAgentHeartbeatApp | null {
  return device.lastHeartbeat?.apps.find((app) => app.packageName === packageName) ?? null
}

/**
 * 一个受管应用现在的状态：
 * - unmanaged：策略没有管它（心跳里没有目标版本）；
 * - upToDate：已装版本不低于目标版本；
 * - failed：最近一次安装以失败收场（下载失败、校验没过、被系统拦下、超时……）；
 * - waitingWindow：新版本要装，但平板现在不在升级时间段里（按计划等待，不需要人处理）；
 * - pending：还没装到目标版本，但也没有失败记录（还没轮到，或正在安装）。
 *
 * 失败排在等时间段之前：失败需要人去看，等待不需要。
 */
export function getDeviceAgentAppState(app: DeviceAgentHeartbeatApp | null): DeviceAgentAppState {
  if (!app || app.targetVersionCode === null) {
    return 'unmanaged'
  }
  if (app.installedVersionCode !== null && app.installedVersionCode >= app.targetVersionCode) {
    return 'upToDate'
  }
  if (app.lastOutcome && app.lastOutcome !== 'SUCCESS' && app.lastOutcome !== 'IN_FLIGHT') {
    return 'failed'
  }
  return app.waitingForUpgradeWindow ? 'waitingWindow' : 'pending'
}

/** 从零点算起的分钟数 → HH:mm。 */
export function formatDeviceAgentMinutes(minutes: number) {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`
}

/** 时间段有多少分钟；结束早于开始表示跨午夜。 */
export function getDeviceAgentWindowLength(startMinutes: number, endMinutes: number) {
  return (endMinutes - startMinutes + MINUTES_PER_DAY) % MINUTES_PER_DAY
}

/**
 * 一台平板的总体状态，按「最需要人知道的」优先：
 * 已吊销 > 从未上报 > 失联 > 不再是设备所有者 > 有应用装不上或策略有问题 > 正常。
 * 失联排在设备所有者之前：心跳都过期了，那份「是否设备所有者」也是旧的。
 */
export function getDeviceAgentDeviceStatus(device: DeviceAgentDevice, now = Date.now()): DeviceAgentDeviceStatus {
  if (device.revokedAtUtc) {
    return 'revoked'
  }
  const heartbeatAt = device.lastHeartbeatAtUtc ? Date.parse(device.lastHeartbeatAtUtc) : Number.NaN
  if (Number.isNaN(heartbeatAt)) {
    return 'neverReported'
  }
  if (now - heartbeatAt > DEVICE_AGENT_STALE_AFTER_MS) {
    return 'stale'
  }
  if (device.isDeviceOwner === false) {
    return 'notOwner'
  }
  const heartbeat = device.lastHeartbeat
  if (heartbeat && (heartbeat.policyProblems.length > 0
    || heartbeat.apps.some((app) => getDeviceAgentAppState(app) === 'failed'))) {
    return 'attention'
  }
  // 锁机需处理（解除了、自救了、被拦下、失败、等回主屏太久、维护到期没收回、锁着时远程无障碍被关）由主后台按状态表判定。
  if (device.kioskNeedsAttention) {
    return 'attention'
  }
  return 'healthy'
}

/** 需要人去看一眼的平板数：失联、丢了设备所有者、有应用装不上、锁机需处理。已吊销和刚登记还没上报的不算。 */
export function countDeviceAgentAttention(devices: DeviceAgentDevice[], now = Date.now()) {
  return devices.filter((device) => {
    const status = getDeviceAgentDeviceStatus(device, now)
    return status === 'stale' || status === 'notOwner' || status === 'attention'
  }).length
}

/**
 * 现在为什么不能下达重置锁屏密码；能下达返回 null。
 * - revoked：已吊销，平板取不到指令；
 * - pending：上一条还在等平板执行，不重复下达；
 * - agentTooOld：平板没报过重置准备情况（旧版管家，或还没上报过）；
 * - tokenInactive：重置令牌还没生效，要有人用现有密码把平板解锁一次。
 */
export type DeviceAgentLockResetBlocker = 'revoked' | 'pending' | 'agentTooOld' | 'tokenInactive'

export function getDeviceAgentLockResetBlocker(device: DeviceAgentDevice): DeviceAgentLockResetBlocker | null {
  if (device.revokedAtUtc) {
    return 'revoked'
  }
  if (device.latestLockResetCommand?.status === 'Pending') {
    return 'pending'
  }
  if (device.canResetLockPassword) {
    return null
  }
  return device.lastHeartbeat?.lockReset ? 'tokenInactive' : 'agentTooOld'
}

/** 一条重置指令走到哪一步了：等平板取走 → 平板已取走 → 做成 / 没做成 / 平板不认识 / 结果不明；或没取走就过期。 */
export type DeviceAgentCommandStage = 'waiting' | 'delivered' | 'done' | 'failed' | 'unsupported' | 'unknown' | 'expired'

export function getDeviceAgentCommandStage(command: DeviceAgentCommand): DeviceAgentCommandStage {
  switch (command.status) {
    case 'Pending':
      return command.deliveredAtUtc ? 'delivered' : 'waiting'
    case 'Done':
      return 'done'
    case 'Failed':
      return 'failed'
    case 'Unsupported':
      return 'unsupported'
    case 'Expired':
      return 'expired'
    default:
      return 'unknown'
  }
}

export interface DeviceAgentCashierVersionOption extends DeviceAgentCashierBuild {
  /** 策略里填着、但版本发布中心里已经没有这个包：仍然列出来，让人看得见并改掉。 */
  missing: boolean
}

/**
 * 版本号下拉的选项：版本发布中心里的收银正式包（版本号从新到旧），
 * 再补上策略里正填着却不在其中的版本号——否则下拉只会显示一个光秃秃的数字，看不出它有问题。
 */
export function buildDeviceAgentCashierVersionOptions(
  builds: DeviceAgentCashierBuild[],
  selected: (number | null | undefined)[],
): DeviceAgentCashierVersionOption[] {
  const options = new Map<number, DeviceAgentCashierVersionOption>()
  for (const build of builds) {
    if (!options.has(build.versionCode)) {
      options.set(build.versionCode, { ...build, missing: false })
    }
  }
  for (const versionCode of selected) {
    if (typeof versionCode === 'number' && !options.has(versionCode)) {
      options.set(versionCode, { versionCode, appVersion: null, completedAtUtc: null, missing: true })
    }
  }
  return [...options.values()].sort((left, right) => right.versionCode - left.versionCode)
}

export type DeviceAgentAge =
  | { unit: 'justNow' }
  | { unit: 'minutes' | 'hours' | 'days'; count: number }

/** 距今多久；没有时间或解析不了返回 null。 */
export function getDeviceAgentAge(value: string | null | undefined, now = Date.now()): DeviceAgentAge | null {
  const timestamp = value ? Date.parse(value) : Number.NaN
  if (Number.isNaN(timestamp)) {
    return null
  }
  const minutes = Math.floor(Math.max(0, now - timestamp) / 60_000)
  if (minutes < 1) {
    return { unit: 'justNow' }
  }
  if (minutes < 60) {
    return { unit: 'minutes', count: minutes }
  }
  const hours = Math.floor(minutes / 60)
  return hours < 24 ? { unit: 'hours', count: hours } : { unit: 'days', count: Math.floor(hours / 24) }
}

function toVersionCode(value: unknown) {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null
}

function toMinutes(value: unknown) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < MINUTES_PER_DAY ? value : null
}

function cleanList(values: unknown) {
  const cleaned = Array.isArray(values)
    ? values.flatMap((value) => (typeof value === 'string' && value.trim() ? [value.trim()] : []))
    : []
  return [...new Set(cleaned)]
}

function toGraceMinutes(value: unknown) {
  return typeof value === 'number' && Number.isInteger(value) ? value : null
}

// 锁机一节的收尾。默认为真的几个开关只有明确为 false 才算关；表单里没有这一节（旧版主后台）时按默认值。
function buildDeviceAgentKioskPolicy(values: Partial<DeviceAgentKioskPolicy> | undefined): DeviceAgentKioskPolicy {
  const defaults = createDefaultDeviceAgentKioskPolicy()
  const kiosk = values ?? {}
  return {
    enabled: kiosk.enabled === true,
    allStores: kiosk.allStores === true,
    storeCodes: cleanList(kiosk.storeCodes),
    settingsAccess: kiosk.settingsAccess === 'none' ? 'none' : 'full',
    // 按固定顺序，同样的勾选不因为点的先后不同而被当成改过。
    systemUi: Array.isArray(kiosk.systemUi)
      ? DEVICE_AGENT_KIOSK_SYSTEM_UI.filter((item) => kiosk.systemUi?.includes(item))
      : defaults.systemUi,
    autoLaunchCashier: kiosk.autoLaunchCashier !== false,
    enrollGraceMinutes: values ? toGraceMinutes(kiosk.enrollGraceMinutes) : defaults.enrollGraceMinutes,
    blockDebugging: kiosk.blockDebugging !== false,
    browser: {
      enabled: kiosk.browser?.enabled !== false,
      packageName: typeof kiosk.browser?.packageName === 'string'
        ? kiosk.browser.packageName.trim()
        : defaults.browser.packageName,
      startUrl: typeof kiosk.browser?.startUrl === 'string' ? kiosk.browser.startUrl.trim() : '',
      allowedUrls: cleanList(kiosk.browser?.allowedUrls),
    },
    extraPackages: Array.isArray(kiosk.extraPackages) ? cleanList(kiosk.extraPackages) : defaults.extraPackages,
    maintenancePackages: cleanList(kiosk.maintenancePackages),
  }
}

/**
 * 把表单值收成要提交的策略正文。表单的字段路径与策略正文同形，这里只做收尾：
 * 去空白与重复、空值统一成 null、非「时间窗」模式不带起止时间。
 */
export function buildDeviceAgentPolicyDocument(values: DeviceAgentPolicyDocument): DeviceAgentPolicyDocument {
  const windowed = values.systemUpdate?.type === 'windowed'
  // 旧版主后台读回来的策略里没有升级时间段：按不限制提交。
  const upgradeWindowEnabled = values.cashier?.upgradeWindow?.enabled === true
  return {
    cashier: {
      enabled: values.cashier?.enabled === true,
      targetVersionCode: toVersionCode(values.cashier?.targetVersionCode),
      pilotVersionCode: toVersionCode(values.cashier?.pilotVersionCode),
      pilotStoreCodes: cleanList(values.cashier?.pilotStoreCodes),
      blockUninstall: values.cashier?.blockUninstall === true,
      runtimePermissions: cleanList(values.cashier?.runtimePermissions),
      upgradeWindow: {
        enabled: upgradeWindowEnabled,
        startMinutes: upgradeWindowEnabled ? toMinutes(values.cashier?.upgradeWindow?.startMinutes) : null,
        endMinutes: upgradeWindowEnabled ? toMinutes(values.cashier?.upgradeWindow?.endMinutes) : null,
      },
    },
    rustdesk: {
      enabled: values.rustdesk?.enabled === true,
      blockUninstall: values.rustdesk?.blockUninstall === true,
      reinstallIfForeignInstaller: values.rustdesk?.reinstallIfForeignInstaller === true,
    },
    agent: {
      enabled: values.agent?.enabled === true,
      allStores: values.agent?.allStores === true,
      storeCodes: cleanList(values.agent?.storeCodes),
    },
    systemUpdate: {
      type: DEVICE_AGENT_SYSTEM_UPDATE_TYPES.includes(values.systemUpdate?.type) ? values.systemUpdate.type : 'none',
      startMinutes: windowed ? toMinutes(values.systemUpdate?.startMinutes) : null,
      endMinutes: windowed ? toMinutes(values.systemUpdate?.endMinutes) : null,
    },
    restrictions: DEVICE_AGENT_RESTRICTIONS.filter((item) => values.restrictions?.includes(item)),
    // 旧版主后台读回来的策略里没有这一项：两项都按不管提交。
    screen: {
      keyguardDisabled: values.screen?.keyguardDisabled === true,
      stayOnWhilePluggedIn: values.screen?.stayOnWhilePluggedIn === true,
    },
    kiosk: buildDeviceAgentKioskPolicy(values.kiosk),
  }
}

export type DeviceAgentPolicyIssueCode =
  | 'cashierVersionRequired'
  | 'pilotPairRequired'
  | 'permissionInvalid'
  | 'permissionTooMany'
  | 'agentScopeRequired'
  | 'windowRequired'
  | 'windowSame'
  | 'upgradeWindowTooShort'
  | 'kioskScopeRequired'
  | 'kioskTooManyStores'
  | 'kioskCashierRequired'
  | 'kioskSafeBootRequired'
  | 'kioskFactoryResetRequired'
  | 'kioskSystemUiNeedsHome'
  | 'kioskSettingsNeedsHome'
  | 'kioskGraceInvalid'
  | 'kioskPackagesTooMany'
  | 'kioskPackageInvalid'
  | 'kioskPackageManaged'
  | 'kioskPackageSettings'
  | 'kioskPackageDenied'
  | 'kioskStartUrlInvalid'
  | 'kioskAllowedUrlsTooMany'
  | 'kioskAllowedUrlTooLong'
  | 'kioskAllowedUrlsNeedChrome'

/** 可能出错的表单字段路径（与策略正文同形），写成精确的元组，表单按路径定位输入框时有类型保护。 */
export type DeviceAgentPolicyIssueField =
  | ['cashier', 'targetVersionCode']
  | ['cashier', 'pilotVersionCode']
  | ['cashier', 'pilotStoreCodes']
  | ['cashier', 'runtimePermissions']
  | ['cashier', 'upgradeWindow', 'startMinutes']
  | ['cashier', 'upgradeWindow', 'endMinutes']
  | ['agent', 'storeCodes']
  | ['systemUpdate', 'startMinutes']
  | ['systemUpdate', 'endMinutes']
  | ['restrictions']
  | ['kiosk', 'enabled']
  | ['kiosk', 'storeCodes']
  | ['kiosk', 'systemUi']
  | ['kiosk', 'enrollGraceMinutes']
  | ['kiosk', 'extraPackages']
  | ['kiosk', 'maintenancePackages']
  | ['kiosk', 'browser', 'packageName']
  | ['kiosk', 'browser', 'startUrl']
  | ['kiosk', 'browser', 'allowedUrls']

export interface DeviceAgentPolicyIssue {
  code: DeviceAgentPolicyIssueCode
  /** 出错的表单字段路径，用来把提示挂到对应输入框下面。 */
  field: DeviceAgentPolicyIssueField
  /** 提示里要带出的具体内容（出问题的包名、上限条数），没有就不带。 */
  value?: string | number
}

/** 「高级」折叠区里的字段：校验出错时要先展开它，提示才看得见。 */
export function isDeviceAgentKioskAdvancedField(field: DeviceAgentPolicyIssueField) {
  return field[0] === 'kiosk'
    && (field[1] === 'extraPackages' || field[1] === 'maintenancePackages'
      || (field[1] === 'browser' && (field[2] === 'packageName' || field[2] === 'allowedUrls')))
}

type KioskPackageProblem = 'kioskPackageInvalid' | 'kioskPackageManaged' | 'kioskPackageSettings' | 'kioskPackageDenied'

/**
 * 一个包名哪里不行；可以返回 null。与主后台 DescribeForbiddenPackage 一致：形状按安卓规则；三个受管包由管家自己加，任何名单都不许出现；
 * 常驻放行和浏览器另外不许系统设置（要放行请选完整的系统设置）和应用商店、系统安装器（需要时放进维护名单）。
 */
export function getDeviceAgentKioskPackageProblem(name: string, allowSettingsAndDenied: boolean): KioskPackageProblem | null {
  if (!name || name.length > KIOSK_MAX_PACKAGE_NAME_LENGTH || !KIOSK_PACKAGE_NAME_PATTERN.test(name)) {
    return 'kioskPackageInvalid'
  }
  if (name === DEVICE_AGENT_CASHIER_PACKAGE || name === DEVICE_AGENT_RUSTDESK_PACKAGE || name === DEVICE_AGENT_SELF_PACKAGE) {
    return 'kioskPackageManaged'
  }
  if (allowSettingsAndDenied) {
    return null
  }
  if (name === KIOSK_SETTINGS_PACKAGE) {
    return 'kioskPackageSettings'
  }
  return KIOSK_DENIED_PACKAGES.includes(name) ? 'kioskPackageDenied' : null
}

/** 浏览器起始网址：https:// 或 http:// 开头、带主机名的完整网址，不含空白和控制字符，最长 2048 个字符。与主后台 IsValidStartUrl 一致。 */
export function isValidDeviceAgentKioskStartUrl(url: string) {
  if (url.length > KIOSK_MAX_START_URL_LENGTH || !/^https?:\/\//i.test(url) || /[\s\u0000-\u001f\u007f-\u009f]/.test(url)) {
    return false
  }
  try {
    const parsed = new URL(url)
    return (parsed.protocol === 'https:' || parsed.protocol === 'http:') && parsed.hostname.length > 0
  } catch {
    return false
  }
}

// 名单里第一个有问题的包，挂到对应输入框下面（服务端也只报第一个）。
function pushKioskPackageIssue(
  issues: DeviceAgentPolicyIssue[],
  names: string[],
  allowSettingsAndDenied: boolean,
  max: number,
  field: ['kiosk', 'extraPackages'] | ['kiosk', 'maintenancePackages'],
) {
  if (names.length > max) {
    issues.push({ code: 'kioskPackagesTooMany', field, value: max })
    return
  }
  for (const name of names) {
    const problem = getDeviceAgentKioskPackageProblem(name, allowSettingsAndDenied)
    if (problem) {
      issues.push({ code: problem, field, value: name })
      return
    }
  }
}

/** 锁机一节的本地校验，规则与主后台 NormalizeKioskAsync 一致（门店是否存在仍由服务端核对）。不启用时字段照样校验。 */
function validateDeviceAgentKioskPolicy(document: DeviceAgentPolicyDocument, issues: DeviceAgentPolicyIssue[]) {
  const { kiosk, cashier, restrictions } = document
  if (kiosk.storeCodes.length > DEVICE_AGENT_KIOSK_MAX_STORES) {
    issues.push({ code: 'kioskTooManyStores', field: ['kiosk', 'storeCodes'], value: DEVICE_AGENT_KIOSK_MAX_STORES })
  } else if (kiosk.enabled && !kiosk.allStores && kiosk.storeCodes.length === 0) {
    issues.push({ code: 'kioskScopeRequired', field: ['kiosk', 'storeCodes'] })
  }
  // 锁机之后只有管家能装收银 App。
  if (kiosk.enabled && !cashier.enabled) {
    issues.push({ code: 'kioskCashierRequired', field: ['kiosk', 'enabled'] })
  }
  // 安全模式下管家和桌面页都不运行，等于后门；整包放行设置时设置里能恢复出厂。
  if (kiosk.enabled && !restrictions.includes('no_safe_boot')) {
    issues.push({ code: 'kioskSafeBootRequired', field: ['restrictions'] })
  }
  if (kiosk.enabled && kiosk.settingsAccess === 'full' && !restrictions.includes('no_factory_reset')) {
    issues.push({ code: 'kioskFactoryResetRequired', field: ['restrictions'] })
  }
  const hasHome = kiosk.systemUi.includes('home')
  if (!hasHome && DEVICE_AGENT_KIOSK_SYSTEM_UI_NEEDS_HOME.some((item) => kiosk.systemUi.includes(item))) {
    issues.push({ code: 'kioskSystemUiNeedsHome', field: ['kiosk', 'systemUi'] })
  } else if (!hasHome && kiosk.settingsAccess !== 'none') {
    issues.push({ code: 'kioskSettingsNeedsHome', field: ['kiosk', 'systemUi'] })
  }
  if (kiosk.enrollGraceMinutes === null || kiosk.enrollGraceMinutes < 0
    || kiosk.enrollGraceMinutes > DEVICE_AGENT_KIOSK_MAX_GRACE_MINUTES) {
    issues.push({ code: 'kioskGraceInvalid', field: ['kiosk', 'enrollGraceMinutes'], value: DEVICE_AGENT_KIOSK_MAX_GRACE_MINUTES })
  }
  pushKioskPackageIssue(issues, kiosk.extraPackages, false, DEVICE_AGENT_KIOSK_MAX_EXTRA_PACKAGES, ['kiosk', 'extraPackages'])
  pushKioskPackageIssue(
    issues,
    kiosk.maintenancePackages,
    true,
    DEVICE_AGENT_KIOSK_MAX_MAINTENANCE_PACKAGES,
    ['kiosk', 'maintenancePackages'],
  )
  const browserProblem = getDeviceAgentKioskPackageProblem(kiosk.browser.packageName, false)
  if (browserProblem) {
    issues.push({ code: browserProblem, field: ['kiosk', 'browser', 'packageName'], value: kiosk.browser.packageName })
  }
  if (kiosk.browser.startUrl && !isValidDeviceAgentKioskStartUrl(kiosk.browser.startUrl)) {
    issues.push({ code: 'kioskStartUrlInvalid', field: ['kiosk', 'browser', 'startUrl'] })
  }
  const allowedUrls = kiosk.browser.allowedUrls
  if (allowedUrls.length > DEVICE_AGENT_KIOSK_MAX_ALLOWED_URLS) {
    issues.push({ code: 'kioskAllowedUrlsTooMany', field: ['kiosk', 'browser', 'allowedUrls'], value: DEVICE_AGENT_KIOSK_MAX_ALLOWED_URLS })
  } else if (allowedUrls.some((url) => url.length > DEVICE_AGENT_KIOSK_MAX_ALLOWED_URL_LENGTH)) {
    issues.push({
      code: 'kioskAllowedUrlTooLong',
      field: ['kiosk', 'browser', 'allowedUrls'],
      value: DEVICE_AGENT_KIOSK_MAX_ALLOWED_URL_LENGTH,
    })
  } else if (allowedUrls.length > 0 && kiosk.browser.packageName !== DEVICE_AGENT_KIOSK_CHROME_PACKAGE) {
    // 网站名单只有 Chrome 自己执行；别的浏览器填了也限制不住。
    issues.push({ code: 'kioskAllowedUrlsNeedChrome', field: ['kiosk', 'browser', 'allowedUrls'] })
  }
}

/**
 * 提交前的本地校验，规则与主后台一致（服务端仍会再校验一次，并额外核对版本和门店是否真的存在）。
 * 先在本地拦下，是为了把提示挂到具体输入框上，而不是只弹一句服务端的原因。
 */
export function validateDeviceAgentPolicyDocument(document: DeviceAgentPolicyDocument): DeviceAgentPolicyIssue[] {
  const issues: DeviceAgentPolicyIssue[] = []
  const { cashier, agent, systemUpdate } = document

  // 收银 App 的目标版本必须明确指定：启用了却一个版本都没填，平板不知道要装哪一版。
  if (cashier.enabled && cashier.targetVersionCode === null && cashier.pilotVersionCode === null) {
    issues.push({ code: 'cashierVersionRequired', field: ['cashier', 'targetVersionCode'] })
  }
  // 试点版本号和试点门店要么都填，要么都不填。
  if ((cashier.pilotVersionCode === null) !== (cashier.pilotStoreCodes.length === 0)) {
    issues.push({
      code: 'pilotPairRequired',
      field: cashier.pilotVersionCode === null ? ['cashier', 'pilotVersionCode'] : ['cashier', 'pilotStoreCodes'],
    })
  }
  if (cashier.runtimePermissions.length > MAX_RUNTIME_PERMISSIONS) {
    issues.push({ code: 'permissionTooMany', field: ['cashier', 'runtimePermissions'] })
  } else if (cashier.runtimePermissions.some((item) => !RUNTIME_PERMISSION_PATTERN.test(item))) {
    issues.push({ code: 'permissionInvalid', field: ['cashier', 'runtimePermissions'] })
  }
  // 收银 App 的升级时间段：开了就必须是完整、够长的时间段（管家读不懂时会暂停升级，不能提交半截的）。
  const upgradeWindow = cashier.upgradeWindow
  if (upgradeWindow.enabled) {
    if (upgradeWindow.startMinutes === null) {
      issues.push({ code: 'windowRequired', field: ['cashier', 'upgradeWindow', 'startMinutes'] })
    } else if (upgradeWindow.endMinutes === null) {
      issues.push({ code: 'windowRequired', field: ['cashier', 'upgradeWindow', 'endMinutes'] })
    } else if (upgradeWindow.startMinutes === upgradeWindow.endMinutes) {
      issues.push({ code: 'windowSame', field: ['cashier', 'upgradeWindow', 'endMinutes'] })
    } else if (
      getDeviceAgentWindowLength(upgradeWindow.startMinutes, upgradeWindow.endMinutes)
        < DEVICE_AGENT_MIN_UPGRADE_WINDOW_MINUTES
    ) {
      issues.push({ code: 'upgradeWindowTooShort', field: ['cashier', 'upgradeWindow', 'endMinutes'] })
    }
  }
  // 管家升级后不能退回旧版：范围必须是明确选出来的，门店留空不代表全部。
  if (agent.enabled && !agent.allStores && agent.storeCodes.length === 0) {
    issues.push({ code: 'agentScopeRequired', field: ['agent', 'storeCodes'] })
  }
  if (systemUpdate.type === 'windowed') {
    if (systemUpdate.startMinutes === null) {
      issues.push({ code: 'windowRequired', field: ['systemUpdate', 'startMinutes'] })
    } else if (systemUpdate.endMinutes === null) {
      issues.push({ code: 'windowRequired', field: ['systemUpdate', 'endMinutes'] })
    } else if (systemUpdate.startMinutes === systemUpdate.endMinutes) {
      // 允许跨午夜（开始晚于结束），但起止相同等于没有时间窗。
      issues.push({ code: 'windowSame', field: ['systemUpdate', 'endMinutes'] })
    }
  }
  validateDeviceAgentKioskPolicy(document, issues)
  return issues
}

/**
 * 整包放行系统设置时「强烈建议」却没勾的限制项（按固定顺序）。只在锁机启用时提醒；不拦保存，保存确认框里逐条列出来。
 */
export function getDeviceAgentMissingRecommendedRestrictions(document: DeviceAgentPolicyDocument): DeviceAgentRestriction[] {
  if (!document.kiosk.enabled || document.kiosk.settingsAccess !== 'full') {
    return []
  }
  return DEVICE_AGENT_KIOSK_RECOMMENDED_RESTRICTIONS.filter((item) => !document.restrictions.includes(item))
}

/** 锁机范围变大了：新打开「全部」，或者多出了门店。没变大返回 null。 */
export interface DeviceAgentKioskScopeExpansion {
  allStores: boolean
  /** 新加进范围的门店（保存后的写法）；allStores 为真时为空。 */
  addedStoreCodes: string[]
}

/**
 * 对比已保存的策略和要保存的策略，算出锁机范围新加了哪些：保存确认框要把它们列出来，
 * 告诉人「这些门店的平板会在 15 分钟内锁上」。原来没启用时，现在范围里的全算新加的。门店号不分大小写（与服务端一致）。
 */
export function getDeviceAgentKioskScopeExpansion(
  saved: DeviceAgentPolicyDocument,
  next: DeviceAgentPolicyDocument,
): DeviceAgentKioskScopeExpansion | null {
  if (!next.kiosk.enabled) {
    return null
  }
  const savedKiosk = saved.kiosk
  const savedActive = savedKiosk?.enabled === true
  if (next.kiosk.allStores) {
    return savedActive && savedKiosk.allStores ? null : { allStores: true, addedStoreCodes: [] }
  }
  if (savedActive && savedKiosk.allStores) {
    // 从「全部」收窄成名单：范围只会变小。
    return null
  }
  const before = new Set(savedActive ? savedKiosk.storeCodes.map((code) => code.trim().toUpperCase()) : [])
  const added = next.kiosk.storeCodes.filter((code) => !before.has(code.trim().toUpperCase()))
  return added.length > 0 ? { allStores: false, addedStoreCodes: added } : null
}

/**
 * 把店员报过来的口令收成服务端要的形状：去掉空白和连字符、转大写；不是 8 位合法字符返回 null。
 * 字母表去掉了 0、1、I、O，报错时多半是把 O 听成 0、I 听成 1。
 */
export function normalizeDeviceAgentKioskChallenge(input: string) {
  const normalized = input.replace(/[\s-]/g, '').toUpperCase()
  return KIOSK_CHALLENGE_PATTERN.test(normalized) ? normalized : null
}

export function isSameDeviceAgentPolicyDocument(left: DeviceAgentPolicyDocument, right: DeviceAgentPolicyDocument) {
  return JSON.stringify(buildDeviceAgentPolicyDocument(left)) === JSON.stringify(buildDeviceAgentPolicyDocument(right))
}

function getPayloadField(payload: unknown, ...names: string[]) {
  if (!payload || typeof payload !== 'object') {
    return undefined
  }
  const raw = payload as Record<string, unknown>
  for (const name of names) {
    if (typeof raw[name] === 'string') {
      return raw[name] as string
    }
  }
  return undefined
}

export function getDeviceAgentErrorCode(error: unknown) {
  return error instanceof RequestError ? getPayloadField(error.payload, 'errorCode', 'code') : undefined
}

/** 保存策略时版本对不上：别人先保存了一版（或没带版本号）。两种情况都只能重新读取，不能重放这次写入。 */
export function isDeviceAgentPolicyConflict(error: unknown) {
  if (!(error instanceof RequestError)) {
    return false
  }
  const code = getDeviceAgentErrorCode(error)
  return error.status === 409
    || code === 'DEVICE_AGENT_POLICY_VERSION_CONFLICT'
    || code === 'DEVICE_AGENT_POLICY_VERSION_REQUIRED'
}

/**
 * 策略没通过服务端校验时，服务端给的具体原因（例如「版本中心里没有 versionCode N 的收银正式包」）。
 * 只有这一种错误会把服务端文案带到界面上：原因带着具体的版本号 / 门店号，本地没法复述。
 */
export function getDeviceAgentPolicyInvalidReason(error: unknown) {
  if (getDeviceAgentErrorCode(error) !== 'DEVICE_AGENT_POLICY_INVALID' || !(error instanceof RequestError)) {
    return undefined
  }
  const reason = getPayloadField(error.payload, 'message')?.trim()
  return reason ? reason.slice(0, 300) : undefined
}

/** 错误码 → 本地化文案；没有对应文案的一律回退到通用提示，不把服务端文案和错误码直接透传到界面。 */
export function resolveDeviceAgentErrorMessage(
  error: unknown,
  fallback: string,
  localizedMessages: Record<string, string> = {},
) {
  const code = getDeviceAgentErrorCode(error)
  return (code && localizedMessages[code]) || fallback
}

/** 冲突后重新读取的结果决定怎么提示：读到了才说「已载入最新内容」，没读到不能误报。 */
export function getDeviceAgentConflictFeedback(
  refreshSucceeded: boolean,
  refreshedMessage: string,
  refreshFailedMessage: string,
) {
  return refreshSucceeded
    ? { type: 'warning' as const, message: refreshedMessage }
    : { type: 'error' as const, message: refreshFailedMessage }
}

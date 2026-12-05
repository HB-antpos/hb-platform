import type {
  DeviceAgentCashierBuild,
  DeviceAgentCommand,
  DeviceAgentDevice,
  DeviceAgentHeartbeatApp,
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

export const DEVICE_AGENT_RESTRICTIONS: DeviceAgentRestriction[] = ['no_factory_reset', 'no_safe_boot', 'no_add_user']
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
  return 'healthy'
}

/** 需要人去看一眼的平板数：失联、丢了设备所有者、有应用装不上。已吊销和刚登记还没上报的不算。 */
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

export interface DeviceAgentPolicyIssue {
  code: DeviceAgentPolicyIssueCode
  /** 出错的表单字段路径，用来把提示挂到对应输入框下面。 */
  field: DeviceAgentPolicyIssueField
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
  return issues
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

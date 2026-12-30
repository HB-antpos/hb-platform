import type {
  DeviceAgentBatteryAlert,
  DeviceAgentDevice,
  DeviceAgentHeartbeat,
  DeviceAgentHeartbeatApp,
  DeviceAgentLostCaseSummary,
} from '../../../types/deviceAgent'
import deviceAgentMessagesEn from './deviceAgentMessages.en.json'
import deviceAgentMessagesZh from './deviceAgentMessages.zh.json'
import { DEVICE_AGENT_CASHIER_PACKAGE } from './logic'
import {
  DEVICE_AGENT_DEFAULT_LIST_QUERY,
  DEVICE_AGENT_QUICK_FILTERS,
  applyDeviceAgentQuickFilter,
  countDeviceAgentQuickFilters,
  hasDeviceAgentListQuery,
  isDeviceAgentQuickFilter,
  matchesDeviceAgentQuickFilter,
  readDeviceAgentListQuery,
  resolveDeviceAgentListQuerySync,
  writeDeviceAgentListQuery,
} from './quickFilterLogic'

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

const NOW = Date.parse('2026-12-07T03:00:00Z')
const RECENT = '2026-12-07T02:55:00Z'

function heartbeat(apps: DeviceAgentHeartbeatApp[] = []): DeviceAgentHeartbeat {
  return { apps, policyProblems: [], sentAtMs: null, cashier: null, lockReset: null, kiosk: null, sound: null, wakeChannel: null, battery: null }
}

function cashier(installed: number | null, target: number | null, overrides: Partial<DeviceAgentHeartbeatApp> = {}): DeviceAgentHeartbeatApp {
  return {
    packageName: DEVICE_AGENT_CASHIER_PACKAGE,
    installedVersionCode: installed,
    installerPackage: null,
    targetVersionCode: target,
    lastOutcome: null,
    lastDetail: null,
    failures: 0,
    nextAttemptAtMs: 0,
    upgradeWindow: null,
    waitingForUpgradeWindow: false,
    ...overrides,
  }
}

function lostCase(overrides: Partial<DeviceAgentLostCaseSummary> = {}): DeviceAgentLostCaseSummary {
  return {
    caseId: 1,
    status: 'OPEN',
    reasonCode: 'MISSING',
    markedAtUtc: RECENT,
    pinAppliedAtUtc: null,
    lockedAtUtc: null,
    lastContactAtUtc: RECENT,
    lastReconnectAtUtc: null,
    reconnectUnacknowledged: false,
    autoPhoto: false,
    autoPhotoUntilUtc: null,
    ...overrides,
  }
}

function batteryAlert(severity: DeviceAgentBatteryAlert['severity']): DeviceAgentBatteryAlert {
  return {
    id: severity,
    alertType: 'PLUGGED_DRAIN',
    severity,
    openedAtUtc: RECENT,
    lastSeenAtUtc: RECENT,
    closedAtUtc: null,
    detail: null,
  }
}

function device(deviceId: string, overrides: Partial<DeviceAgentDevice> = {}): DeviceAgentDevice {
  return {
    deviceId,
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
    lastHeartbeatAtUtc: RECENT,
    lastHeartbeat: heartbeat([cashier(22, 22)]),
    revokedAtUtc: null,
    revokedBy: null,
    canResetLockPassword: false,
    latestLockResetCommand: null,
    kioskState: 'LOCKED',
    kioskNeedsAttention: false,
    kioskAttentionReason: null,
    kioskOverride: 'follow',
    kioskOverrideNote: null,
    kioskOverrideChangedAtUtc: null,
    kioskOverrideChangedBy: null,
    kioskEffectiveLocked: true,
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

const ids = (devices: DeviceAgentDevice[]) => devices.map((item) => item.deviceId).join(',')

// ---------- 每个常用过滤的口径 ----------
const healthy = device('healthy')
const revoked = device('revoked', { revokedAtUtc: '2026-12-06T09:00:00Z', kioskState: 'OFF', lastHeartbeat: heartbeat([cashier(20, 22)]) })
assert(matchesDeviceAgentQuickFilter(healthy, 'active', NOW), '没吊销的算在管')
assert(!matchesDeviceAgentQuickFilter(revoked, 'active', NOW), '已吊销的不算在管')
assert(matchesDeviceAgentQuickFilter(revoked, 'revoked', NOW), '已吊销')
assert(!matchesDeviceAgentQuickFilter(healthy, 'revoked', NOW), '没吊销的不进已吊销')
// 吊销的平板：收银落后、没锁机都不再算进在管口径的过滤。
assert(!matchesDeviceAgentQuickFilter(revoked, 'cashierUpgrade', NOW), '吊销的不算收银待升级')
assert(!matchesDeviceAgentQuickFilter(revoked, 'unlocked', NOW), '吊销的不算未锁机')
assert(!matchesDeviceAgentQuickFilter(revoked, 'stale', NOW), '吊销的不算失联')

// 收银 App：装不上 / 等时间段 / 还没轮到都算待升级；已是目标版本、策略没管的不算。
assert(matchesDeviceAgentQuickFilter(device('failed', { lastHeartbeat: heartbeat([cashier(20, 22, { lastOutcome: 'DOWNLOAD_FAILED' })]) }), 'cashierUpgrade', NOW), '装不上算待升级')
assert(matchesDeviceAgentQuickFilter(device('window', { lastHeartbeat: heartbeat([cashier(20, 22, { waitingForUpgradeWindow: true })]) }), 'cashierUpgrade', NOW), '等升级时间段算待升级')
assert(matchesDeviceAgentQuickFilter(device('pending', { lastHeartbeat: heartbeat([cashier(null, 22)]) }), 'cashierUpgrade', NOW), '还没装算待升级')
assert(!matchesDeviceAgentQuickFilter(healthy, 'cashierUpgrade', NOW), '已是目标版本不算')
assert(!matchesDeviceAgentQuickFilter(device('unmanaged', { lastHeartbeat: heartbeat([cashier(20, null)]) }), 'cashierUpgrade', NOW), '策略没管收银 App 不算')
assert(!matchesDeviceAgentQuickFilter(device('noHeartbeat', { lastHeartbeat: null }), 'cashierUpgrade', NOW), '没心跳不算')

// 锁机：不是 LOCKED 就算未锁机（含 OFF）；没报过锁机状态的不算。
assert(matchesDeviceAgentQuickFilter(device('off', { kioskState: 'OFF' }), 'unlocked', NOW), '策略没要求锁、没锁也算未锁机')
assert(matchesDeviceAgentQuickFilter(device('blocked', { kioskState: 'BLOCKED' }), 'unlocked', NOW), '锁不上算未锁机')
assert(!matchesDeviceAgentQuickFilter(healthy, 'unlocked', NOW), '已锁不算')
assert(!matchesDeviceAgentQuickFilter(device('unknown', { kioskState: null }), 'unlocked', NOW), '旧版管家没报锁机状态不算')

// 丢失中：吊销了案件还开着也算；需要关注与标题口径一致。
const revokedLost = device('revokedLost', { revokedAtUtc: '2026-12-06T08:00:00Z', lostCase: lostCase() })
assert(matchesDeviceAgentQuickFilter(revokedLost, 'lost', NOW), '吊销后丢失案件还开着也算丢失中')
assert(matchesDeviceAgentQuickFilter(revokedLost, 'attention', NOW), '需要关注沿用原口径：开着的丢失案件都算')
assert(!matchesDeviceAgentQuickFilter(revoked, 'attention', NOW), '已吊销且没有丢失案件不算需要关注')

// 失联：超过 24 小时没上报；刚登记还没上报的不算。
const stale = device('stale', { lastHeartbeatAtUtc: '2026-12-05T02:00:00Z' })
assert(matchesDeviceAgentQuickFilter(stale, 'stale', NOW), '超过 24 小时没上报算失联')
assert(matchesDeviceAgentQuickFilter(stale, 'attention', NOW), '失联也算需要关注')
assert(!matchesDeviceAgentQuickFilter(device('never', { lastHeartbeatAtUtc: null, lastHeartbeat: null }), 'stale', NOW), '从未上报不算失联')

// 电池异常：有未结告警；吊销的不算。
assert(matchesDeviceAgentQuickFilter(device('battery', { batteryAlerts: [batteryAlert(1)] }), 'batteryAbnormal', NOW), '有未结告警算电池异常')
assert(!matchesDeviceAgentQuickFilter(device('batteryRevoked', { revokedAtUtc: RECENT, batteryAlerts: [batteryAlert(2)] }), 'batteryAbnormal', NOW), '吊销的不算电池异常')

// ---------- 计数与排序 ----------
const list = [
  healthy,
  revoked,
  device('revokedEarly', { revokedAtUtc: '2026-12-01T09:00:00Z' }),
  device('warn', { batteryAlerts: [batteryAlert(1)] }),
  device('alarm', { batteryAlerts: [batteryAlert(2)] }),
  device('reconnected', { lostCase: lostCase({ reconnectUnacknowledged: true, lastReconnectAtUtc: RECENT }) }),
]
const counts = countDeviceAgentQuickFilters(list, NOW)
assertEqual(counts.active, 4, '在管 4 台')
assertEqual(counts.revoked, 2, '已吊销 2 台')
assertEqual(counts.batteryAbnormal, 2, '电池异常 2 台')
assertEqual(counts.lost, 1, '丢失中 1 台')
assertEqual(counts.stale, 0, '失联 0 台')
assertEqual(Object.keys(counts).length, DEVICE_AGENT_QUICK_FILTERS.length, '每个过滤都有计数')

assertEqual(ids(applyDeviceAgentQuickFilter(list, 'active', NOW)), 'reconnected,healthy,warn,alarm', '丢失后重新联网没处理的排最前，其余保持接口顺序')
assertEqual(ids(applyDeviceAgentQuickFilter(list, 'batteryAbnormal', NOW)), 'alarm,warn', '电池异常：告警在前、关注在后')
assertEqual(ids(applyDeviceAgentQuickFilter(list, 'revoked', NOW)), 'revoked,revokedEarly', '已吊销按吊销时间倒序')
assertEqual(applyDeviceAgentQuickFilter(list, 'stale', NOW).length, 0, '没有失联的为空')

// ---------- 地址栏 ----------
assert(isDeviceAgentQuickFilter('revoked'), '认得 revoked')
assert(!isDeviceAgentQuickFilter('bogus'), '认不出的不算')
assert(!isDeviceAgentQuickFilter(null), 'null 不算')
assertEqual(readDeviceAgentListQuery('').filter, 'active', '没带过滤按在管')
assertEqual(readDeviceAgentListQuery('?filter=bogus&store=%201013%20').filter, 'active', '认不出的过滤按在管')
assertEqual(readDeviceAgentListQuery('?filter=bogus&store=%201013%20').storeCode, '1013', '门店去掉首尾空格')
assertEqual(readDeviceAgentListQuery('?store=').storeCode, null, '空门店按全部门店')
assertEqual(writeDeviceAgentListQuery('', DEVICE_AGENT_DEFAULT_LIST_QUERY), '', '默认条件不写进地址栏')
assertEqual(writeDeviceAgentListQuery('?filter=lost&store=1013', DEVICE_AGENT_DEFAULT_LIST_QUERY), '', '回到默认时把参数去掉')
assertEqual(writeDeviceAgentListQuery('?tab=x', { filter: 'revoked', storeCode: '1013' }), '?tab=x&filter=revoked&store=1013', '别的参数原样保留')
assert(hasDeviceAgentListQuery('?store=1013'), '只带门店也算带了条件')
assert(!hasDeviceAgentListQuery('?tab=x'), '只有别的参数不算')

// 同步：外面来的新链接以地址栏为准；自己写的、或切回页签地址栏是空的，以页面为准。
const adopt = resolveDeviceAgentListQuerySync({ search: '?filter=lost', syncedSearch: '', query: DEVICE_AGENT_DEFAULT_LIST_QUERY })
assert(adopt.action === 'adopt' && adopt.query.filter === 'lost', '转发的链接：套用地址栏的条件')
const back = resolveDeviceAgentListQuerySync({ search: '', syncedSearch: '?filter=lost', query: { filter: 'lost', storeCode: null } })
assert(back.action === 'write' && back.search === '?filter=lost', '从别的页签切回来地址栏是空的：把页面的条件写回去')
const clicked = resolveDeviceAgentListQuerySync({ search: '?filter=lost', syncedSearch: '?filter=lost', query: { filter: 'revoked', storeCode: '1013' } })
assert(clicked.action === 'write' && clicked.search === '?filter=revoked&store=1013', '点了别的过滤：写回地址栏')
const same = resolveDeviceAgentListQuerySync({ search: '?filter=lost', syncedSearch: '?filter=lost', query: { filter: 'lost', storeCode: null } })
assertEqual(same.action, 'none', '一致时什么都不做')
const cleaned = resolveDeviceAgentListQuerySync({ search: '?filter=bogus', syncedSearch: '?filter=bogus', query: DEVICE_AGENT_DEFAULT_LIST_QUERY })
assert(cleaned.action === 'write' && cleaned.search === '', '套用过的认不出的参数：写回时去掉')

// ---------- 文案 ----------
for (const [language, messages] of [['zh', deviceAgentMessagesZh], ['en', deviceAgentMessagesEn]] as const) {
  const quickFilter = messages.deviceAgent.quickFilter as { items: Record<string, string>; hints: Record<string, string> }
  for (const filter of DEVICE_AGENT_QUICK_FILTERS) {
    assert(quickFilter.items[filter], `${language} 缺少常用过滤名称 ${filter}`)
    assert(quickFilter.hints[filter], `${language} 缺少常用过滤说明 ${filter}`)
  }
  assert(messages.deviceAgent.subtitleWithRevoked.includes('{{revoked}}'), `${language} 标题要带已吊销台数`)
}

console.log('deviceAgent quickFilterLogic tests passed')

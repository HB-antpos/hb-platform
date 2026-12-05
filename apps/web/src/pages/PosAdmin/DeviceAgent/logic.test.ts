import { createDefaultDeviceAgentKioskPolicy } from '../../../services/deviceAgentService'
import type {
  DeviceAgentCommand,
  DeviceAgentDevice,
  DeviceAgentHeartbeatApp,
  DeviceAgentKioskPolicy,
  DeviceAgentPolicyDocument,
} from '../../../types/deviceAgent'
import { RequestError } from '../../../utils/request'
import {
  DEVICE_AGENT_CASHIER_PACKAGE,
  DEVICE_AGENT_KIOSK_RECOMMENDED_RESTRICTIONS,
  DEVICE_AGENT_RESTRICTIONS,
  DEVICE_AGENT_STALE_AFTER_MS,
  buildDeviceAgentCashierVersionOptions,
  buildDeviceAgentPolicyDocument,
  countDeviceAgentAttention,
  findDeviceAgentApp,
  formatDeviceAgentMinutes,
  getDeviceAgentAge,
  getDeviceAgentAppState,
  getDeviceAgentCommandStage,
  getDeviceAgentConflictFeedback,
  getDeviceAgentDeviceStatus,
  getDeviceAgentErrorCode,
  getDeviceAgentKioskPackageProblem,
  getDeviceAgentKioskScopeExpansion,
  getDeviceAgentLockResetBlocker,
  getDeviceAgentMissingRecommendedRestrictions,
  getDeviceAgentPolicyInvalidReason,
  getDeviceAgentWindowLength,
  isDeviceAgentKioskAdvancedField,
  isDeviceAgentPolicyConflict,
  isSameDeviceAgentPolicyDocument,
  isValidDeviceAgentKioskStartUrl,
  normalizeDeviceAgentKioskChallenge,
  resolveDeviceAgentErrorMessage,
  validateDeviceAgentPolicyDocument,
} from './logic'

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

const NOW = Date.parse('2026-12-05T02:00:00Z')

function app(overrides: Partial<DeviceAgentHeartbeatApp> = {}): DeviceAgentHeartbeatApp {
  return {
    packageName: DEVICE_AGENT_CASHIER_PACKAGE,
    installedVersionCode: 21,
    installerPackage: 'com.hbweb.deviceagent',
    targetVersionCode: 21,
    lastOutcome: 'SUCCESS',
    lastDetail: null,
    failures: 0,
    nextAttemptAtMs: 0,
    upgradeWindow: null,
    waitingForUpgradeWindow: false,
    ...overrides,
  }
}

function device(overrides: Partial<DeviceAgentDevice> = {}): DeviceAgentDevice {
  return {
    deviceId: 'dev-1',
    storeCode: '1042',
    serialNumber: 'R52X1',
    manufacturer: 'samsung',
    model: 'SM-X810',
    androidRelease: '16',
    sdkInt: 36,
    securityPatch: '2026-11-01',
    agentVersionCode: 1,
    agentVersionName: '0.1.0',
    isDeviceOwner: true,
    appliedPolicyVersion: 3,
    enrolledAtUtc: '2026-12-01T00:00:00Z',
    lastHeartbeatAtUtc: '2026-12-05T01:50:00Z',
    lastHeartbeat: { apps: [app()], policyProblems: [], sentAtMs: NOW - 600_000, cashier: null, lockReset: null, kiosk: null },
    revokedAtUtc: null,
    revokedBy: null,
    canResetLockPassword: false,
    latestLockResetCommand: null,
    kioskState: null,
    kioskNeedsAttention: false,
    kioskAttentionReason: null,
    ...overrides,
  }
}

function command(overrides: Partial<DeviceAgentCommand> = {}): DeviceAgentCommand {
  return {
    commandId: 12,
    status: 'Pending',
    requestedBy: 'admin',
    requestedAtUtc: '2026-12-05T01:00:00Z',
    expiresAtUtc: '2026-12-06T01:00:00Z',
    deliveredAtUtc: null,
    finishedAtUtc: null,
    resultDetail: null,
    ...overrides,
  }
}

function policyDocument(overrides: Partial<DeviceAgentPolicyDocument> = {}): DeviceAgentPolicyDocument {
  return {
    cashier: {
      enabled: true,
      targetVersionCode: 21,
      pilotVersionCode: null,
      pilotStoreCodes: [],
      blockUninstall: true,
      runtimePermissions: ['android.permission.CAMERA'],
      upgradeWindow: { enabled: false, startMinutes: null, endMinutes: null },
    },
    rustdesk: { enabled: true, blockUninstall: true, reinstallIfForeignInstaller: false },
    agent: { enabled: false, allStores: false, storeCodes: [] },
    systemUpdate: { type: 'none', startMinutes: null, endMinutes: null },
    restrictions: ['no_factory_reset'],
    screen: { keyguardDisabled: false, stayOnWhilePluggedIn: false },
    kiosk: createDefaultDeviceAgentKioskPolicy(),
    ...overrides,
  }
}

// ---------- 应用状态 ----------
assertEqual(getDeviceAgentAppState(null), 'unmanaged', '心跳里没有这个应用时算未纳管')
assertEqual(getDeviceAgentAppState(app({ targetVersionCode: null })), 'unmanaged', '没有目标版本算未纳管')
assertEqual(getDeviceAgentAppState(app()), 'upToDate', '已装版本等于目标版本算已到位')
assertEqual(getDeviceAgentAppState(app({ installedVersionCode: 22 })), 'upToDate', '已装版本高于目标版本也算已到位')
// 关键：已经装到目标版本后，历史上的失败记录不能再把它标成失败。
assertEqual(
  getDeviceAgentAppState(app({ lastOutcome: 'DOWNLOAD_FAILED', failures: 2 })),
  'upToDate',
  '已到位时不看历史失败',
)
assertEqual(
  getDeviceAgentAppState(app({ installedVersionCode: 20, lastOutcome: 'BLOCKED_BY_VERIFIER', failures: 1 })),
  'failed',
  '没到位且最近一次失败算安装失败',
)
assertEqual(
  getDeviceAgentAppState(app({ installedVersionCode: null, lastOutcome: null })),
  'pending',
  '没装过也没试过算待安装',
)
assertEqual(
  getDeviceAgentAppState(app({ installedVersionCode: 20, lastOutcome: 'IN_FLIGHT' })),
  'pending',
  '正在安装算待安装',
)
assertEqual(
  getDeviceAgentAppState(app({ installedVersionCode: 20, lastOutcome: 'SUCCESS' })),
  'pending',
  '上一版装成功后策略又升了目标版本，算待安装而不是失败',
)
// ---------- 等升级时间段 ----------
const eveningWindow = { startMinutes: 1320, endMinutes: 1380 }
assertEqual(
  getDeviceAgentAppState(app({ installedVersionCode: 20, upgradeWindow: eveningWindow, waitingForUpgradeWindow: true })),
  'waitingWindow',
  '新版本要装但不在时间段内，算等升级时间段',
)
assertEqual(
  getDeviceAgentAppState(app({ upgradeWindow: eveningWindow, waitingForUpgradeWindow: true })),
  'upToDate',
  '已经到位时不再显示等时间段（心跳是旧的也不会误报）',
)
assertEqual(
  getDeviceAgentAppState(app({
    installedVersionCode: 20, lastOutcome: 'BLOCKED_BY_VERIFIER', failures: 1, waitingForUpgradeWindow: true,
  })),
  'failed',
  '失败优先于等时间段：失败需要人处理',
)
assertEqual(
  getDeviceAgentAppState(app({ installedVersionCode: 20, upgradeWindow: eveningWindow })),
  'pending',
  '在时间段内（没有在等）仍算待安装',
)
assertEqual(
  getDeviceAgentDeviceStatus(device({
    lastHeartbeat: {
      apps: [app({ installedVersionCode: 20, upgradeWindow: eveningWindow, waitingForUpgradeWindow: true })],
      policyProblems: [],
      sentAtMs: null,
      cashier: null,
      lockReset: null,
      kiosk: null,
    },
  }), NOW),
  'healthy',
  '等升级时间段是按计划等待，平板不算需处理',
)
assertEqual(formatDeviceAgentMinutes(0), '00:00', '零点')
assertEqual(formatDeviceAgentMinutes(1320), '22:00', '晚上十点')
assertEqual(formatDeviceAgentMinutes(1439), '23:59', '一天的最后一分钟')
assertEqual(getDeviceAgentWindowLength(1320, 1380), 60, '同一天内的时间段长度')
assertEqual(getDeviceAgentWindowLength(1320, 60), 180, '跨午夜的时间段长度')

assertEqual(findDeviceAgentApp(device(), DEVICE_AGENT_CASHIER_PACKAGE)?.installedVersionCode, 21, '按包名找到应用')
assertEqual(findDeviceAgentApp(device({ lastHeartbeat: null }), DEVICE_AGENT_CASHIER_PACKAGE), null, '没有心跳时找不到应用')

// ---------- 平板状态（优先级） ----------
assertEqual(getDeviceAgentDeviceStatus(device(), NOW), 'healthy', '按时上报且应用到位为正常')
assertEqual(
  getDeviceAgentDeviceStatus(device({ revokedAtUtc: '2026-12-04T00:00:00Z', isDeviceOwner: false }), NOW),
  'revoked',
  '已吊销优先于其他状态',
)
assertEqual(
  getDeviceAgentDeviceStatus(device({ lastHeartbeatAtUtc: null, lastHeartbeat: null }), NOW),
  'neverReported',
  '没有心跳时间算未上报',
)
assertEqual(
  getDeviceAgentDeviceStatus(device({ lastHeartbeatAtUtc: 'not-a-date' }), NOW),
  'neverReported',
  '心跳时间解析不了按未上报处理',
)
assertEqual(
  getDeviceAgentDeviceStatus(
    device({ lastHeartbeatAtUtc: new Date(NOW - DEVICE_AGENT_STALE_AFTER_MS - 1000).toISOString(), isDeviceOwner: false }),
    NOW,
  ),
  'stale',
  '超过一天没上报算失联，且优先于「不再是设备所有者」（那份信息已经过期）',
)
assertEqual(
  getDeviceAgentDeviceStatus(
    device({ lastHeartbeatAtUtc: new Date(NOW - DEVICE_AGENT_STALE_AFTER_MS + 60_000).toISOString() }),
    NOW,
  ),
  'healthy',
  '一天以内（门店闭店过夜）不算失联',
)
assertEqual(getDeviceAgentDeviceStatus(device({ isDeviceOwner: false }), NOW), 'notOwner', '上报不再是设备所有者')
assertEqual(getDeviceAgentDeviceStatus(device({ isDeviceOwner: null }), NOW), 'healthy', '没上报设备所有者状态不算丢失')
assertEqual(
  getDeviceAgentDeviceStatus(
    device({ lastHeartbeat: { apps: [app({ installedVersionCode: 20, lastOutcome: 'TIMED_OUT' })], policyProblems: [], sentAtMs: null, cashier: null, lockReset: null, kiosk: null } }),
    NOW,
  ),
  'attention',
  '有应用装不上算需处理',
)
assertEqual(
  getDeviceAgentDeviceStatus(device({ lastHeartbeat: { apps: [app()], policyProblems: ['unknown restriction'], sentAtMs: null, cashier: null, lockReset: null, kiosk: null } }), NOW),
  'attention',
  '平板上报策略问题算需处理',
)
assertEqual(
  getDeviceAgentDeviceStatus(device({ kioskState: 'SUSPENDED', kioskNeedsAttention: true, kioskAttentionReason: 'STATE' }), NOW),
  'attention',
  '主后台判定锁机需处理时算需处理',
)
assertEqual(
  getDeviceAgentDeviceStatus(device({ kioskState: 'LOCKED', kioskNeedsAttention: false }), NOW),
  'healthy',
  '正常锁着不算需处理',
)
assertEqual(
  getDeviceAgentDeviceStatus(
    device({ lastHeartbeatAtUtc: '2026-12-01T00:00:00Z', kioskState: 'FAILED', kioskNeedsAttention: true }),
    NOW,
  ),
  'stale',
  '失联优先于锁机需处理（那份锁机状态也是旧的）',
)
assertEqual(
  countDeviceAgentAttention([
    device(),
    device({ deviceId: 'a', isDeviceOwner: false }),
    device({ deviceId: 'b', lastHeartbeatAtUtc: '2026-12-01T00:00:00Z' }),
    device({ deviceId: 'c', revokedAtUtc: '2026-12-04T00:00:00Z' }),
    device({ deviceId: 'd', lastHeartbeatAtUtc: null }),
    device({ deviceId: 'e', kioskState: 'PENDING_HOME', kioskNeedsAttention: true, kioskAttentionReason: 'PENDING_TOO_LONG' }),
    device({ deviceId: 'f', revokedAtUtc: '2026-12-04T00:00:00Z', kioskState: 'LOCKED', kioskNeedsAttention: true }),
  ], NOW),
  3,
  '需关注数只算失联 / 丢了设备所有者 / 装不上 / 锁机需处理，不算已吊销和未上报',
)

// ---------- 时间 ----------
assertEqual(getDeviceAgentAge(null, NOW), null, '没有时间返回 null')
assertEqual(getDeviceAgentAge('2026-12-05T01:59:40Z', NOW)?.unit, 'justNow', '一分钟内算刚刚')
const minutesAge = getDeviceAgentAge('2026-12-05T01:15:00Z', NOW)
assert(minutesAge?.unit === 'minutes' && minutesAge.count === 45, '45 分钟前')
const hoursAge = getDeviceAgentAge('2026-12-04T21:00:00Z', NOW)
assert(hoursAge?.unit === 'hours' && hoursAge.count === 5, '5 小时前')
const daysAge = getDeviceAgentAge('2026-12-02T01:00:00Z', NOW)
assert(daysAge?.unit === 'days' && daysAge.count === 3, '3 天前')
assertEqual(getDeviceAgentAge('2026-12-06T00:00:00Z', NOW)?.unit, 'justNow', '平板时钟超前时不出现负数')

// ---------- 表单值 → 策略正文 ----------
const built = buildDeviceAgentPolicyDocument({
  cashier: {
    enabled: true,
    targetVersionCode: 21,
    pilotVersionCode: undefined as unknown as null,
    pilotStoreCodes: [' 1042 ', '1042', ''],
    blockUninstall: undefined as unknown as boolean,
    runtimePermissions: ['android.permission.CAMERA ', 'android.permission.CAMERA'],
    // 开关关着，表单里残留的起止时间不提交。
    upgradeWindow: { enabled: false, startMinutes: 1320, endMinutes: 1380 },
  },
  rustdesk: { enabled: false, blockUninstall: true, reinstallIfForeignInstaller: false },
  agent: { enabled: true, allStores: undefined as unknown as boolean, storeCodes: [' 1042 ', '1042', ''] },
  systemUpdate: { type: 'automatic', startMinutes: 60, endMinutes: 120 },
  restrictions: ['no_add_user', 'no_factory_reset', 'made_up' as never],
  screen: { keyguardDisabled: true, stayOnWhilePluggedIn: undefined as unknown as boolean },
  // 旧版主后台读回来的策略里没有锁机：按默认值（不启用）提交，不能报错。
  kiosk: undefined as never,
})
assertEqual(
  JSON.stringify(built.kiosk),
  JSON.stringify(createDefaultDeviceAgentKioskPolicy()),
  '没有锁机这一项时按默认值（不启用、推荐配置）',
)
assertEqual(built.screen.keyguardDisabled, true, '打开的关锁屏照样提交')
assertEqual(built.screen.stayOnWhilePluggedIn, false, '没碰过的插电常亮按关闭提交')
assert(
  // 旧版主后台读回来的策略里没有 screen：两项都按不管提交，不能报错。
  (() => {
    const screen = buildDeviceAgentPolicyDocument({ ...policyDocument(), screen: undefined as never }).screen
    return screen.keyguardDisabled === false && screen.stayOnWhilePluggedIn === false
  })(),
  '没有屏幕这一项时两项都按不管',
)
assert(
  !isSameDeviceAgentPolicyDocument(
    policyDocument(),
    policyDocument({ screen: { keyguardDisabled: false, stayOnWhilePluggedIn: true } }),
  ),
  '屏幕开关变了算改动',
)
assertEqual(built.cashier.pilotVersionCode, null, '没填的版本号统一成 null')
assertEqual(built.cashier.pilotStoreCodes.join(','), '1042', '门店号去空白、去重、去空项')
assertEqual(built.cashier.runtimePermissions.join(','), 'android.permission.CAMERA', '权限名去空白、去重')
assertEqual(built.cashier.blockUninstall, false, '没碰过的开关按关闭提交')
assertEqual(built.agent.storeCodes.join(','), '1042', '管家升级范围的门店号去空白、去重、去空项')
assertEqual(built.agent.allStores, false, '没碰过的「全部门店」按关闭提交')
assertEqual(
  // 旧版主后台读回来的策略、或表单还没渲染到这一块时没有 agent：按不启用提交，不能报错。
  buildDeviceAgentPolicyDocument({ ...policyDocument(), agent: undefined as never }).agent.enabled,
  false,
  '没有管家自升级这一项时按不启用',
)
assert(
  built.cashier.upgradeWindow.enabled === false
    && built.cashier.upgradeWindow.startMinutes === null
    && built.cashier.upgradeWindow.endMinutes === null,
  '升级时间段关着时不带起止时间',
)
assertEqual(
  // 旧版主后台读回来的策略里没有升级时间段：按不限制提交，不能报错。
  buildDeviceAgentPolicyDocument(policyDocument({
    cashier: { ...policyDocument().cashier, upgradeWindow: undefined as never },
  })).cashier.upgradeWindow.enabled,
  false,
  '没有升级时间段这一项时按不限制',
)
const upgradeWindowBuilt = buildDeviceAgentPolicyDocument(policyDocument({
  cashier: { ...policyDocument().cashier, upgradeWindow: { enabled: true, startMinutes: 1320, endMinutes: 60 } },
}))
assert(
  upgradeWindowBuilt.cashier.upgradeWindow.startMinutes === 1320 && upgradeWindowBuilt.cashier.upgradeWindow.endMinutes === 60,
  '升级时间段开着时保留起止时间',
)
assert(
  !isSameDeviceAgentPolicyDocument(policyDocument(), upgradeWindowBuilt),
  '升级时间段变了算改动',
)
assert(
  isSameDeviceAgentPolicyDocument(
    policyDocument(),
    policyDocument({
      cashier: { ...policyDocument().cashier, upgradeWindow: { enabled: false, startMinutes: 1320, endMinutes: 60 } },
    }),
  ),
  '升级时间段关着时残留的起止时间不算改动',
)
assertEqual(built.systemUpdate.startMinutes, null, '非时间窗模式不带开始时间')
assertEqual(built.systemUpdate.endMinutes, null, '非时间窗模式不带结束时间')
assertEqual(built.restrictions.join(','), 'no_factory_reset,no_add_user', '限制项只保留认识的，顺序固定')
assertEqual(
  buildDeviceAgentPolicyDocument(policyDocument({ systemUpdate: { type: 'bogus' as never, startMinutes: 1, endMinutes: 2 } })).systemUpdate.type,
  'none',
  '认不出的系统更新类型按不干预',
)
assertEqual(
  buildDeviceAgentPolicyDocument(policyDocument({
    cashier: { ...policyDocument().cashier, targetVersionCode: 0, pilotVersionCode: 1.5 },
  })).cashier.targetVersionCode,
  null,
  '版本号必须是正整数',
)
const windowedBuilt = buildDeviceAgentPolicyDocument(policyDocument({
  systemUpdate: { type: 'windowed', startMinutes: 1320, endMinutes: 300 },
}))
assert(windowedBuilt.systemUpdate.startMinutes === 1320 && windowedBuilt.systemUpdate.endMinutes === 300, '时间窗模式保留起止时间')
assert(isSameDeviceAgentPolicyDocument(policyDocument(), policyDocument()), '同样内容视为没改')
assert(
  isSameDeviceAgentPolicyDocument(
    policyDocument(),
    // 表单里残留的时间窗值在「不干预」模式下不算改动
    policyDocument({ systemUpdate: { type: 'none', startMinutes: 60, endMinutes: 120 } }),
  ),
  '非时间窗模式下残留的起止时间不算改动',
)
assert(
  !isSameDeviceAgentPolicyDocument(policyDocument(), policyDocument({ restrictions: [] })),
  '限制项变了算改动',
)
assert(
  !isSameDeviceAgentPolicyDocument(
    policyDocument(),
    policyDocument({ agent: { enabled: false, allStores: true, storeCodes: [] } }),
  ),
  '管家升级范围变了算改动',
)

// ---------- 本地校验 ----------
function issueCodes(document: DeviceAgentPolicyDocument) {
  return validateDeviceAgentPolicyDocument(document).map((issue) => `${issue.code}@${issue.field.join('.')}`).join('|')
}
assertEqual(issueCodes(policyDocument()), '', '合法策略没有问题')
assertEqual(
  issueCodes(policyDocument({ cashier: { ...policyDocument().cashier, targetVersionCode: null } })),
  'cashierVersionRequired@cashier.targetVersionCode',
  '启用收银却没填任何版本',
)
assertEqual(
  issueCodes(policyDocument({ cashier: { ...policyDocument().cashier, enabled: false, targetVersionCode: null } })),
  '',
  '没启用收银时可以不填版本',
)
assertEqual(
  issueCodes(policyDocument({ cashier: { ...policyDocument().cashier, pilotVersionCode: 22 } })),
  'pilotPairRequired@cashier.pilotStoreCodes',
  '填了试点版本没选试点门店，提示挂在门店上',
)
assertEqual(
  issueCodes(policyDocument({ cashier: { ...policyDocument().cashier, pilotStoreCodes: ['1042'] } })),
  'pilotPairRequired@cashier.pilotVersionCode',
  '选了试点门店没填试点版本，提示挂在版本号上',
)
assertEqual(
  issueCodes(policyDocument({
    cashier: { ...policyDocument().cashier, targetVersionCode: null, pilotVersionCode: 22, pilotStoreCodes: ['1042'] },
  })),
  '',
  '只有试点版本（先在试点门店装）是允许的',
)
assertEqual(
  issueCodes(policyDocument({ cashier: { ...policyDocument().cashier, runtimePermissions: ['CAMERA'] } })),
  'permissionInvalid@cashier.runtimePermissions',
  '权限名格式不对',
)
assertEqual(
  issueCodes(policyDocument({
    cashier: {
      ...policyDocument().cashier,
      runtimePermissions: Array.from({ length: 31 }, (_, index) => `android.permission.P${index}`),
    },
  })),
  'permissionTooMany@cashier.runtimePermissions',
  '权限超过 30 条',
)
assertEqual(
  issueCodes(policyDocument({ agent: { enabled: true, allStores: false, storeCodes: [] } })),
  'agentScopeRequired@agent.storeCodes',
  '启用管家自升级却没选范围：门店留空不代表全部',
)
assertEqual(
  issueCodes(policyDocument({ agent: { enabled: true, allStores: false, storeCodes: ['1042'] } })),
  '',
  '只升级指定门店是允许的',
)
assertEqual(
  issueCodes(policyDocument({ agent: { enabled: true, allStores: true, storeCodes: [] } })),
  '',
  '明确打开全部门店是允许的',
)
assertEqual(
  issueCodes(policyDocument({ agent: { enabled: false, allStores: false, storeCodes: [] } })),
  '',
  '没启用管家自升级时不要求选范围',
)
function withUpgradeWindow(startMinutes: number | null, endMinutes: number | null) {
  return policyDocument({
    cashier: { ...policyDocument().cashier, upgradeWindow: { enabled: true, startMinutes, endMinutes } },
  })
}
assertEqual(
  issueCodes(withUpgradeWindow(null, 1380)),
  'windowRequired@cashier.upgradeWindow.startMinutes',
  '升级时间段缺开始时间',
)
assertEqual(
  issueCodes(withUpgradeWindow(1320, null)),
  'windowRequired@cashier.upgradeWindow.endMinutes',
  '升级时间段缺结束时间',
)
assertEqual(
  issueCodes(withUpgradeWindow(1320, 1320)),
  'windowSame@cashier.upgradeWindow.endMinutes',
  '升级时间段起止相同',
)
assertEqual(
  issueCodes(withUpgradeWindow(1320, 1379)),
  'upgradeWindowTooShort@cashier.upgradeWindow.endMinutes',
  '升级时间段不到一小时',
)
assertEqual(
  issueCodes(withUpgradeWindow(1410, 10)),
  'upgradeWindowTooShort@cashier.upgradeWindow.endMinutes',
  '跨午夜的升级时间段也按实际长度算',
)
assertEqual(issueCodes(withUpgradeWindow(1320, 1380)), '', '正好一小时的升级时间段是允许的')
assertEqual(issueCodes(withUpgradeWindow(1320, 60)), '', '跨午夜的升级时间段是允许的')
assertEqual(
  issueCodes(policyDocument({ systemUpdate: { type: 'windowed', startMinutes: null, endMinutes: 300 } })),
  'windowRequired@systemUpdate.startMinutes',
  '时间窗缺开始时间',
)
assertEqual(
  issueCodes(policyDocument({ systemUpdate: { type: 'windowed', startMinutes: 300, endMinutes: null } })),
  'windowRequired@systemUpdate.endMinutes',
  '时间窗缺结束时间',
)
assertEqual(
  issueCodes(policyDocument({ systemUpdate: { type: 'windowed', startMinutes: 300, endMinutes: 300 } })),
  'windowSame@systemUpdate.endMinutes',
  '起止相同',
)
assertEqual(
  issueCodes(policyDocument({ systemUpdate: { type: 'windowed', startMinutes: 1320, endMinutes: 300 } })),
  '',
  '跨午夜的时间窗是允许的',
)

// ---------- 锁机 ----------
function kioskDocument(
  change: Partial<DeviceAgentKioskPolicy> = {},
  overrides: Partial<DeviceAgentPolicyDocument> = {},
): DeviceAgentPolicyDocument {
  return policyDocument({
    restrictions: ['no_safe_boot', 'no_factory_reset'],
    kiosk: { ...createDefaultDeviceAgentKioskPolicy(), enabled: true, storeCodes: ['1042'], ...change },
    ...overrides,
  })
}
function kioskBrowser(change: Partial<DeviceAgentKioskPolicy['browser']>) {
  return { ...createDefaultDeviceAgentKioskPolicy().browser, ...change }
}

assertEqual(DEVICE_AGENT_RESTRICTIONS.length, 14, '限制项白名单 14 条（与主后台一致）')
assert(!DEVICE_AGENT_RESTRICTIONS.includes('no_debugging_features' as never), '通用限制项里没有禁调试')
assertEqual(issueCodes(kioskDocument()), '', '启用锁机：收银已启用、两条必选限制已勾、选了门店，合法')
assertEqual(
  issueCodes(kioskDocument({ storeCodes: [] })),
  'kioskScopeRequired@kiosk.storeCodes',
  '启用锁机却没选范围：门店留空不代表全部',
)
assertEqual(issueCodes(kioskDocument({ storeCodes: [], allStores: true })), '', '明确打开全部门店是允许的')
assertEqual(
  issueCodes(kioskDocument({ storeCodes: Array.from({ length: 201 }, (_, index) => `S${index}`) })),
  'kioskTooManyStores@kiosk.storeCodes',
  '门店最多 200 家',
)
assertEqual(
  issueCodes(kioskDocument({}, { cashier: { ...policyDocument().cashier, enabled: false } })),
  'kioskCashierRequired@kiosk.enabled',
  '锁机要求收银 App 管理已启用（锁机后只有管家能装收银 App）',
)
assertEqual(
  issueCodes(kioskDocument({}, { restrictions: [] })),
  'kioskSafeBootRequired@restrictions|kioskFactoryResetRequired@restrictions',
  '启用锁机必须禁安全模式；整包放行设置还必须禁恢复出厂，两条都挂在限制项上',
)
assertEqual(
  issueCodes(kioskDocument({ settingsAccess: 'none' }, { restrictions: ['no_safe_boot'] })),
  '',
  '不放行系统设置时不要求禁恢复出厂',
)
assertEqual(
  issueCodes(kioskDocument({ systemUi: ['systemInfo', 'overview', 'powerMenu'] })),
  'kioskSystemUiNeedsHome@kiosk.systemUi',
  '保留最近任务时必须有主屏键',
)
assertEqual(
  issueCodes(kioskDocument({ systemUi: ['systemInfo', 'powerMenu'] })),
  'kioskSettingsNeedsHome@kiosk.systemUi',
  '放行系统设置时必须有主屏键，否则回不到桌面页',
)
assertEqual(issueCodes(kioskDocument({ settingsAccess: 'none', systemUi: [] })), '', '不放行设置时可以连主屏键都不留')
assertEqual(issueCodes(kioskDocument({ enrollGraceMinutes: null })), 'kioskGraceInvalid@kiosk.enrollGraceMinutes', '宽限必填')
assertEqual(issueCodes(kioskDocument({ enrollGraceMinutes: 1441 })), 'kioskGraceInvalid@kiosk.enrollGraceMinutes', '宽限最多一天')
assertEqual(issueCodes(kioskDocument({ enrollGraceMinutes: 0 })), '', '宽限 0 表示登记后马上锁')
function firstIssue(document: DeviceAgentPolicyDocument) {
  const [issue] = validateDeviceAgentPolicyDocument(document)
  return issue ? `${issue.code}@${issue.field.join('.')}=${String(issue.value)}` : ''
}
assertEqual(
  firstIssue(kioskDocument({ extraPackages: ['com.android.systemui', 'com.android.settings'] })),
  'kioskPackageSettings@kiosk.extraPackages=com.android.settings',
  '额外放行不能是系统设置（请选完整的系统设置），提示带出包名',
)
assertEqual(
  firstIssue(kioskDocument({ extraPackages: ['com.android.vending'] })),
  'kioskPackageDenied@kiosk.extraPackages=com.android.vending',
  '额外放行不能是应用商店',
)
assertEqual(
  firstIssue(kioskDocument({ extraPackages: [DEVICE_AGENT_CASHIER_PACKAGE] })),
  `kioskPackageManaged@kiosk.extraPackages=${DEVICE_AGENT_CASHIER_PACKAGE}`,
  '额外放行不能写受管包',
)
assertEqual(
  firstIssue(kioskDocument({ extraPackages: Array.from({ length: 17 }, (_, index) => `com.vendor.p${index}`) })),
  'kioskPackagesTooMany@kiosk.extraPackages=16',
  '额外放行最多 16 个',
)
assertEqual(
  issueCodes(kioskDocument({ maintenancePackages: ['com.android.vending', 'com.google.android.packageinstaller', 'com.android.settings'] })),
  '',
  '维护名单可以放应用商店、系统安装器和系统设置',
)
assertEqual(
  firstIssue(kioskDocument({ maintenancePackages: ['com.hbweb.rustdesk'] })),
  'kioskPackageManaged@kiosk.maintenancePackages=com.hbweb.rustdesk',
  '维护名单也不能写受管包',
)
assertEqual(
  firstIssue(kioskDocument({ browser: kioskBrowser({ packageName: 'com.sec.android.app.samsungapps' }) })),
  'kioskPackageDenied@kiosk.browser.packageName=com.sec.android.app.samsungapps',
  '浏览器不能是应用商店',
)
assertEqual(
  issueCodes(kioskDocument({ browser: kioskBrowser({ packageName: '' }) })),
  'kioskPackageInvalid@kiosk.browser.packageName',
  '浏览器包名不能空',
)
for (const name of ['systemui', 'com.1vendor', 'com..vendor', 'com.vendor-x', '.com.vendor']) {
  assertEqual(getDeviceAgentKioskPackageProblem(name, true), 'kioskPackageInvalid', `包名形状不对：${name}`)
}
assertEqual(getDeviceAgentKioskPackageProblem('com.lenovo.Settings_2', false), null, '合法包名')
assertEqual(
  issueCodes(kioskDocument({ browser: kioskBrowser({ startUrl: 'example.com' }) })),
  'kioskStartUrlInvalid@kiosk.browser.startUrl',
  '起始网址要带 http(s)://',
)
for (const url of ['ftp://example.com', 'https://', 'https://exa mple.com', `https://example.com/${'a'.repeat(2029)}`]) {
  assert(!isValidDeviceAgentKioskStartUrl(url), `起始网址不合法：${url.slice(0, 40)}`)
}
assert(isValidDeviceAgentKioskStartUrl('HTTPS://hotbargain.vip/shop?x=1'), '协议不分大小写')
assert(isValidDeviceAgentKioskStartUrl('http://192.168.31.70:8080'), 'http 和端口都行')
assertEqual(
  issueCodes(kioskDocument({ browser: kioskBrowser({ allowedUrls: Array.from({ length: 101 }, (_, index) => `s${index}.com`) }) })),
  'kioskAllowedUrlsTooMany@kiosk.browser.allowedUrls',
  '网站名单最多 100 条',
)
assertEqual(
  issueCodes(kioskDocument({ browser: kioskBrowser({ allowedUrls: [`${'a'.repeat(252)}.com`] }) })),
  'kioskAllowedUrlTooLong@kiosk.browser.allowedUrls',
  '每个网站最长 255 个字符',
)
assertEqual(
  issueCodes(kioskDocument({ browser: kioskBrowser({ packageName: 'com.sec.android.app.sbrowser', allowedUrls: ['example.com'] }) })),
  'kioskAllowedUrlsNeedChrome@kiosk.browser.allowedUrls',
  '限网站时浏览器必须是 Chrome',
)
assertEqual(
  issueCodes(policyDocument({
    kiosk: { ...createDefaultDeviceAgentKioskPolicy(), extraPackages: ['com.android.vending'] },
  })),
  'kioskPackageDenied@kiosk.extraPackages',
  '锁机没启用时字段照样校验（先配好名单再开）',
)
assertEqual(
  issueCodes(policyDocument({ restrictions: [], cashier: { ...policyDocument().cashier, enabled: false } })),
  '',
  '锁机没启用时不要求收银管理和必选限制项',
)
assert(isDeviceAgentKioskAdvancedField(['kiosk', 'browser', 'allowedUrls']), '网站名单在高级里')
assert(isDeviceAgentKioskAdvancedField(['kiosk', 'extraPackages']), '额外放行在高级里')
assert(!isDeviceAgentKioskAdvancedField(['kiosk', 'browser', 'startUrl']), '起始网址不在高级里')

// 表单值 → 锁机正文
const kioskBuilt = buildDeviceAgentPolicyDocument(policyDocument({
  kiosk: {
    enabled: true,
    allStores: undefined as never,
    storeCodes: [' 1042 ', '1042', ''],
    settingsAccess: 'bogus' as never,
    systemUi: ['powerMenu', 'home', 'systemInfo', 'made_up' as never],
    autoLaunchCashier: undefined as never,
    enrollGraceMinutes: 1.5,
    blockDebugging: undefined as never,
    browser: { enabled: undefined as never, packageName: ' com.android.chrome ', startUrl: ' https://hotbargain.vip ', allowedUrls: [' a.com ', 'a.com'] },
    extraPackages: [' com.android.systemui ', 'com.android.systemui'],
    maintenancePackages: undefined as never,
  },
}))
assertEqual(kioskBuilt.kiosk.storeCodes.join(','), '1042', '锁机门店去空白、去重、去空项')
assertEqual(kioskBuilt.kiosk.allStores, false, '没碰过的「全部」按关闭')
assertEqual(kioskBuilt.kiosk.settingsAccess, 'full', '认不出的放行方式按完整放行')
assertEqual(kioskBuilt.kiosk.systemUi.join(','), 'systemInfo,home,powerMenu', '系统界面按固定顺序、只留认识的')
assertEqual(kioskBuilt.kiosk.autoLaunchCashier, true, '默认为真的开关没碰过时仍为真')
assertEqual(kioskBuilt.kiosk.blockDebugging, true, '禁调试默认为真')
assertEqual(kioskBuilt.kiosk.browser.enabled, true, '浏览器默认为真')
assertEqual(kioskBuilt.kiosk.enrollGraceMinutes, null, '宽限分钟数不是整数时为 null（保存前拦下）')
assertEqual(kioskBuilt.kiosk.browser.packageName, 'com.android.chrome', '浏览器包名去空白')
assertEqual(kioskBuilt.kiosk.browser.startUrl, 'https://hotbargain.vip', '起始网址去空白')
assertEqual(kioskBuilt.kiosk.browser.allowedUrls.join(','), 'a.com', '网站名单去空白、去重')
assertEqual(kioskBuilt.kiosk.extraPackages.join(','), 'com.android.systemui', '额外放行去空白、去重')
assertEqual(kioskBuilt.kiosk.maintenancePackages.length, 0, '没有维护名单时为空')
assertEqual(
  buildDeviceAgentPolicyDocument(kioskDocument({ blockDebugging: false, autoLaunchCashier: false })).kiosk.blockDebugging,
  false,
  '明确关掉的禁调试照样提交',
)
assert(
  isSameDeviceAgentPolicyDocument(
    kioskDocument({ systemUi: ['home', 'systemInfo', 'powerMenu'] }),
    kioskDocument({ systemUi: ['systemInfo', 'home', 'powerMenu'] }),
  ),
  '系统界面勾选顺序不同不算改动',
)
assert(!isSameDeviceAgentPolicyDocument(kioskDocument(), kioskDocument({ enabled: false })), '锁机开关变了算改动')

// 强烈建议的限制项
assertEqual(DEVICE_AGENT_KIOSK_RECOMMENDED_RESTRICTIONS.length, 6, '强烈建议六条')
assertEqual(
  getDeviceAgentMissingRecommendedRestrictions(kioskDocument({}, {
    restrictions: ['no_safe_boot', 'no_factory_reset', 'no_control_apps', 'no_airplane_mode'],
  })).join(','),
  'no_modify_accounts,no_install_unknown_sources,no_config_date_time,no_network_reset',
  '整包放行时逐条列出没勾的强烈建议项',
)
assertEqual(getDeviceAgentMissingRecommendedRestrictions(kioskDocument({ settingsAccess: 'none' })).length, 0, '不放行设置时不提醒')
assertEqual(getDeviceAgentMissingRecommendedRestrictions(kioskDocument({ enabled: false })).length, 0, '没启用锁机时不提醒')

// 范围变大
const savedNone = policyDocument()
const savedTwo = kioskDocument({ storeCodes: ['1042', '1012'] })
assertEqual(
  getDeviceAgentKioskScopeExpansion(savedNone, kioskDocument({ storeCodes: ['1042', '1012'] }))?.addedStoreCodes.join(','),
  '1042,1012',
  '原来没启用：现在范围里的门店全算新加的',
)
assertEqual(
  getDeviceAgentKioskScopeExpansion(savedTwo, kioskDocument({ storeCodes: ['1042', '1012', '1017'] }))?.addedStoreCodes.join(','),
  '1017',
  '只列出新加的门店',
)
assertEqual(getDeviceAgentKioskScopeExpansion(savedTwo, kioskDocument({ storeCodes: ['1042'] })), null, '范围变小不提醒')
assertEqual(
  getDeviceAgentKioskScopeExpansion(savedTwo, kioskDocument({ storeCodes: ['1012', '1042'], systemUi: ['home'] })),
  null,
  '范围没变（只改了别的）不提醒',
)
assertEqual(
  getDeviceAgentKioskScopeExpansion(kioskDocument({ storeCodes: ['hb1042'] }), kioskDocument({ storeCodes: ['HB1042'] })),
  null,
  '门店号不分大小写',
)
assertEqual(getDeviceAgentKioskScopeExpansion(savedTwo, kioskDocument({ allStores: true }))?.allStores, true, '新打开全部门店')
assertEqual(
  getDeviceAgentKioskScopeExpansion(kioskDocument({ allStores: true }), kioskDocument({ allStores: true, storeCodes: ['1017'] })),
  null,
  '原来就是全部门店不提醒',
)
assertEqual(
  getDeviceAgentKioskScopeExpansion(kioskDocument({ allStores: true }), kioskDocument({ storeCodes: ['1017'] })),
  null,
  '从全部收窄成名单不提醒',
)
assertEqual(getDeviceAgentKioskScopeExpansion(savedTwo, kioskDocument({ enabled: false })), null, '关掉锁机不提醒')
assertEqual(
  getDeviceAgentKioskScopeExpansion(kioskDocument({ enabled: false, storeCodes: ['1042'] }), kioskDocument({ storeCodes: ['1042'] }))
    ?.addedStoreCodes.join(','),
  '1042',
  '原来配好名单但没启用，现在打开：名单里的门店全算新加的',
)

// 口令
assertEqual(normalizeDeviceAgentKioskChallenge(' abcd-2345 '), 'ABCD2345', '口令去空白和连字符、转大写')
assertEqual(normalizeDeviceAgentKioskChallenge('ABCD 2345'), 'ABCD2345', '口令中间的空格去掉')
for (const bad of ['', 'ABCD234', 'ABCD23456', 'ABCD2340', 'ABCD2341', 'ABCDI345', 'ABCDO345', 'ABCD234!']) {
  assertEqual(normalizeDeviceAgentKioskChallenge(bad), null, `口令不合法：${bad}`)
}

// ---------- 错误处理 ----------
const conflict = new RequestError('conflict', 409, { success: false, errorCode: 'DEVICE_AGENT_POLICY_VERSION_CONFLICT' })
const versionRequired = new RequestError('required', 409, { success: false, errorCode: 'DEVICE_AGENT_POLICY_VERSION_REQUIRED' })
const conflictByCodeOnly = new RequestError('conflict', 200, { success: false, errorCode: 'DEVICE_AGENT_POLICY_VERSION_CONFLICT' })
const invalid = new RequestError('invalid', 400, {
  success: false,
  errorCode: 'DEVICE_AGENT_POLICY_INVALID',
  message: '  版本中心里没有 versionCode 99 的收银正式包  ',
})
const storeMissing = new RequestError('missing', 404, { success: false, errorCode: 'DEVICE_AGENT_STORE_NOT_FOUND', message: '后端文案' })
assert(isDeviceAgentPolicyConflict(conflict), '409 是版本冲突')
assert(isDeviceAgentPolicyConflict(versionRequired), '没带版本号也按冲突处理（只能重读）')
assert(isDeviceAgentPolicyConflict(conflictByCodeOnly), '只凭错误码也能认出冲突')
assert(!isDeviceAgentPolicyConflict(invalid), '校验失败不是冲突')
assert(!isDeviceAgentPolicyConflict(new Error('network')), '普通异常不是冲突')
assertEqual(getDeviceAgentErrorCode(storeMissing), 'DEVICE_AGENT_STORE_NOT_FOUND', '取出错误码')
assertEqual(getDeviceAgentErrorCode(new Error('x')), undefined, '普通异常没有错误码')
assertEqual(
  getDeviceAgentPolicyInvalidReason(invalid),
  '版本中心里没有 versionCode 99 的收银正式包',
  '策略校验失败时带出服务端给的具体原因',
)
assertEqual(getDeviceAgentPolicyInvalidReason(storeMissing), undefined, '其他错误不带出服务端文案')
assertEqual(
  getDeviceAgentPolicyInvalidReason(new RequestError('invalid', 400, {
    errorCode: 'DEVICE_AGENT_POLICY_INVALID',
    message: 'x'.repeat(1000),
  }))?.length,
  300,
  '服务端原因限长',
)
assertEqual(
  resolveDeviceAgentErrorMessage(storeMissing, '通用提示', { DEVICE_AGENT_STORE_NOT_FOUND: '找不到门店' }),
  '找不到门店',
  '有本地化文案的错误码用本地化文案',
)
assertEqual(
  resolveDeviceAgentErrorMessage(storeMissing, '通用提示', {}),
  '通用提示',
  '没有本地化文案时回退通用提示，不透传后端文案',
)
assertEqual(resolveDeviceAgentErrorMessage(new Error('boom'), '通用提示'), '通用提示', '普通异常回退通用提示')
assertEqual(getDeviceAgentConflictFeedback(true, '已载入', '没载入').type, 'warning', '冲突后读到了最新内容给警告')
assertEqual(getDeviceAgentConflictFeedback(false, '已载入', '没载入').message, '没载入', '冲突后没读到不能误报已载入')

// ---------- 重置锁屏密码 ----------
const heartbeatWithLockReset = (tokenActive: boolean) => ({
  apps: [app()],
  policyProblems: [],
  sentAtMs: NOW - 600_000,
  cashier: null,
  lockReset: { tokenRegistered: true, tokenActive },
  kiosk: null,
})
assertEqual(
  getDeviceAgentLockResetBlocker(device({ canResetLockPassword: true, lastHeartbeat: heartbeatWithLockReset(true) })),
  null,
  '主后台说能重置、也没有在等的指令时可以下达',
)
assertEqual(getDeviceAgentLockResetBlocker(device()), 'agentTooOld', '平板没报过重置准备情况：管家太旧或还没上报')
assertEqual(
  getDeviceAgentLockResetBlocker(device({ lastHeartbeat: heartbeatWithLockReset(false) })),
  'tokenInactive',
  '报过但令牌没生效：要先用现有密码解锁一次',
)
assertEqual(
  getDeviceAgentLockResetBlocker(device({
    canResetLockPassword: true,
    latestLockResetCommand: command(),
    lastHeartbeat: heartbeatWithLockReset(true),
  })),
  'pending',
  '上一条还在等平板执行时不重复下达',
)
assertEqual(
  getDeviceAgentLockResetBlocker(device({
    canResetLockPassword: true,
    latestLockResetCommand: command({ status: 'Done' }),
    lastHeartbeat: heartbeatWithLockReset(true),
  })),
  null,
  '上一条已经有结果后可以再下达',
)
assertEqual(
  getDeviceAgentLockResetBlocker(device({ revokedAtUtc: '2026-12-05T01:00:00Z', latestLockResetCommand: command() })),
  'revoked',
  '已吊销优先于其他原因',
)
assertEqual(getDeviceAgentCommandStage(command()), 'waiting', '还没被平板取走')
assertEqual(getDeviceAgentCommandStage(command({ deliveredAtUtc: '2026-12-05T01:10:00Z' })), 'delivered', '平板取走了但还没报结果')
assertEqual(getDeviceAgentCommandStage(command({ status: 'Done' })), 'done', '已清空')
assertEqual(getDeviceAgentCommandStage(command({ status: 'Failed' })), 'failed', '没有成功')
assertEqual(getDeviceAgentCommandStage(command({ status: 'Unsupported' })), 'unsupported', '平板不认识这条指令')
assertEqual(getDeviceAgentCommandStage(command({ status: 'Expired' })), 'expired', '没取走就过期')
assertEqual(getDeviceAgentCommandStage(command({ status: 'Unknown' })), 'unknown', '结果不明不能当成已完成')

// ---------- 版本号下拉 ----------
const builds = [
  { versionCode: 20, appVersion: '1.0.0', completedAtUtc: '2026-12-01T00:00:00Z' },
  { versionCode: 21, appVersion: '1.0.1', completedAtUtc: '2026-12-04T00:00:00Z' },
  { versionCode: 21, appVersion: 'dup', completedAtUtc: null },
]
const versionOptions = buildDeviceAgentCashierVersionOptions(builds, [21, 15, null, undefined])
assertEqual(versionOptions.map((option) => option.versionCode).join(','), '21,20,15', '版本号从新到旧，重复的只留一条')
assertEqual(versionOptions[0].appVersion, '1.0.1', '重复版本号保留先出现的那条')
assertEqual(versionOptions[0].missing, false, '版本发布中心里有的包不标缺失')
assertEqual(versionOptions[2].missing, true, '策略里填着但版本发布中心里没有的版本号仍列出并标缺失')
assertEqual(buildDeviceAgentCashierVersionOptions([], [null]).length, 0, '没有包也没有已选值时没有选项')

console.log('deviceAgent logic.test: ok')

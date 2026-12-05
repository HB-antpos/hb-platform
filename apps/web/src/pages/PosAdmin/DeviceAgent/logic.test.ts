import type {
  DeviceAgentCommand,
  DeviceAgentDevice,
  DeviceAgentHeartbeatApp,
  DeviceAgentPolicyDocument,
} from '../../../types/deviceAgent'
import { RequestError } from '../../../utils/request'
import {
  DEVICE_AGENT_CASHIER_PACKAGE,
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
  getDeviceAgentLockResetBlocker,
  getDeviceAgentPolicyInvalidReason,
  getDeviceAgentWindowLength,
  isDeviceAgentPolicyConflict,
  isSameDeviceAgentPolicyDocument,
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
    lastHeartbeat: { apps: [app()], policyProblems: [], sentAtMs: NOW - 600_000, cashier: null, lockReset: null },
    revokedAtUtc: null,
    revokedBy: null,
    canResetLockPassword: false,
    latestLockResetCommand: null,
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
    device({ lastHeartbeat: { apps: [app({ installedVersionCode: 20, lastOutcome: 'TIMED_OUT' })], policyProblems: [], sentAtMs: null, cashier: null, lockReset: null } }),
    NOW,
  ),
  'attention',
  '有应用装不上算需处理',
)
assertEqual(
  getDeviceAgentDeviceStatus(device({ lastHeartbeat: { apps: [app()], policyProblems: ['unknown restriction'], sentAtMs: null, cashier: null, lockReset: null } }), NOW),
  'attention',
  '平板上报策略问题算需处理',
)
assertEqual(
  countDeviceAgentAttention([
    device(),
    device({ deviceId: 'a', isDeviceOwner: false }),
    device({ deviceId: 'b', lastHeartbeatAtUtc: '2026-12-01T00:00:00Z' }),
    device({ deviceId: 'c', revokedAtUtc: '2026-12-04T00:00:00Z' }),
    device({ deviceId: 'd', lastHeartbeatAtUtc: null }),
  ], NOW),
  2,
  '需关注数只算失联 / 丢了设备所有者 / 装不上，不算已吊销和未上报',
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
})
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

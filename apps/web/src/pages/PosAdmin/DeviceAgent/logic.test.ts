import {
  createDefaultDeviceAgentBatteryPolicy,
  createDefaultDeviceAgentBatteryThresholds,
  createDefaultDeviceAgentFindDevicePhotoPolicy,
  createDefaultDeviceAgentKioskPolicy,
  createDefaultDeviceAgentLostNotice,
} from '../../../services/deviceAgentService'
import type {
  DeviceAgentCommand,
  DeviceAgentDevice,
  DeviceAgentHeartbeatApp,
  DeviceAgentHeartbeatMedia,
  DeviceAgentHeartbeatSound,
  DeviceAgentKioskPolicy,
  DeviceAgentLocation,
  DeviceAgentPolicyDocument,
} from '../../../types/deviceAgent'
import { RequestError } from '../../../utils/request'
import deviceAgentMessagesEn from './deviceAgentMessages.en.json'
import deviceAgentMessagesZh from './deviceAgentMessages.zh.json'
import {
  DEVICE_AGENT_CASHIER_PACKAGE,
  DEVICE_AGENT_DND_VALUES,
  DEVICE_AGENT_FIND_COMMAND_TYPES,
  DEVICE_AGENT_FIND_RESULT_DETAILS,
  DEVICE_AGENT_KIOSK_OVERRIDE_MODES,
  DEVICE_AGENT_LOCATION_ERRORS,
  DEVICE_AGENT_LOCATION_REASONS,
  DEVICE_AGENT_MEDIA_OUTPUTS,
  DEVICE_AGENT_RING_END_REASONS,
  DEVICE_AGENT_WAKE_CHANNEL_STATES,
  buildDeviceAgentLocationTrack,
  getDeviceAgentCommandDelivery,
  getDeviceAgentFindActionBlocker,
  getDeviceAgentFindCommandType,
  getDeviceAgentFindDeviceScopeExpansion,
  getDeviceAgentPhotoScopeExpansion,
  getDeviceAgentFindDeviceStatus,
  getDeviceAgentFindResultDetail,
  getDeviceAgentKnownValue,
  getDeviceAgentLocationError,
  getDeviceAgentLocationTime,
  getDeviceAgentNoCoordinatesReason,
  getDeviceAgentMediaVolume,
  getDeviceAgentRingState,
  isDeviceAgentSilentDnd,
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
  getDeviceAgentKioskOverrideImpact,
  getDeviceAgentKioskPackageProblem,
  getDeviceAgentKioskScopeExpansion,
  getDeviceAgentLockResetBlocker,
  getDeviceAgentMissingRecommendedRestrictions,
  getDeviceAgentPolicyInvalidReason,
  getDeviceAgentWindowLength,
  isDeviceAgentAttention,
  isDeviceAgentBatteryThresholdField,
  isDeviceAgentKioskAdvancedField,
  isDeviceAgentKioskAttention,
  isDeviceAgentKioskOverrideDirty,
  isDeviceAgentKioskOverrideInactive,
  isDeviceAgentKioskPausedByLostMode,
  isDeviceAgentPolicyConflict,
  isSameDeviceAgentPolicyDocument,
  isValidDeviceAgentKioskStartUrl,
  normalizeDeviceAgentKioskChallenge,
  normalizeDeviceAgentKioskOverrideNote,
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
    lastHeartbeat: { apps: [app()], policyProblems: [], sentAtMs: NOW - 600_000, cashier: null, lockReset: null, kiosk: null, sound: null, wakeChannel: null, battery: null },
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
    batteryReporting: false,
    batteryAlerts: [],
    batteryHealth: null,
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
    ...overrides,
  }
}

function command(overrides: Partial<DeviceAgentCommand> = {}): DeviceAgentCommand {
  return {
    commandId: 12,
    type: 'reset_lock_password',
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
    rustdesk: { enabled: true, blockUninstall: true, reinstallIfForeignInstaller: false, pilotStoreCodes: [], upgradeWindow: { enabled: false, startMinutes: null, endMinutes: null } },
    agent: { enabled: false, allStores: false, storeCodes: [] },
    systemUpdate: { type: 'none', startMinutes: null, endMinutes: null },
    restrictions: ['no_factory_reset'],
    screen: { keyguardDisabled: false, stayOnWhilePluggedIn: false },
    kiosk: createDefaultDeviceAgentKioskPolicy(),
    findDevice: { enabled: false, allStores: false, storeCodes: [], photo: createDefaultDeviceAgentFindDevicePhotoPolicy(), lostNotice: createDefaultDeviceAgentLostNotice() },
    battery: createDefaultDeviceAgentBatteryPolicy(),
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
      sound: null,
      wakeChannel: null,
      battery: null,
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
    device({ lastHeartbeat: { apps: [app({ installedVersionCode: 20, lastOutcome: 'TIMED_OUT' })], policyProblems: [], sentAtMs: null, cashier: null, lockReset: null, kiosk: null, sound: null, wakeChannel: null, battery: null } }),
    NOW,
  ),
  'attention',
  '有应用装不上算需处理',
)
assertEqual(
  getDeviceAgentDeviceStatus(device({ lastHeartbeat: { apps: [app()], policyProblems: ['unknown restriction'], sentAtMs: null, cashier: null, lockReset: null, kiosk: null, sound: null, wakeChannel: null, battery: null } }), NOW),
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
// 丢失模式中没进锁机：管家报 BLOCKED + 「丢失模式中」，主后台仍判「需处理」，网页不当异常。
const blockedKiosk = (detail: string | null) => device({
  kioskState: 'BLOCKED',
  kioskNeedsAttention: true,
  kioskAttentionReason: 'STATE',
  lastHeartbeat: {
    ...device().lastHeartbeat!,
    kiosk: {
      desired: true, state: 'BLOCKED', lockTaskMode: 'NONE', homeIsAgent: false, settingsAccess: null, packages: [], browser: null,
      screenLockSet: true, rustdeskAccessibilityOn: null, debuggingBlocked: null, maintenanceUntilMs: null, lastChangeAtMs: null,
      lastChangeReason: 'POLICY', detail,
    },
  },
})
assertEqual(isDeviceAgentKioskPausedByLostMode(blockedKiosk('丢失模式中')), true, '丢失模式中没锁机')
assertEqual(isDeviceAgentKioskAttention(blockedKiosk('丢失模式中')), false, '丢失模式中没锁机不算锁机需处理')
assertEqual(getDeviceAgentDeviceStatus(blockedKiosk('丢失模式中'), NOW), 'healthy', '丢失模式中没锁机不显示「需处理」')
for (const detail of ['收银 App 还没装上', null]) {
  assertEqual(isDeviceAgentKioskPausedByLostMode(blockedKiosk(detail)), false, '别的原因锁不上不受影响')
  assertEqual(getDeviceAgentDeviceStatus(blockedKiosk(detail), NOW), 'attention', '别的原因锁不上仍要处理')
}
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
const openLostCase: DeviceAgentDevice['lostCase'] = {
  caseId: 42,
  status: 'OPEN',
  reasonCode: 'STOLEN',
  markedAtUtc: '2026-12-05T01:00:00Z',
  pinAppliedAtUtc: null,
  lockedAtUtc: null,
  lastContactAtUtc: null,
  lastReconnectAtUtc: null,
  reconnectUnacknowledged: false,
  autoPhoto: false,
  autoPhotoUntilUtc: null,
}
assert(!isDeviceAgentAttention(device(), NOW), '正常的平板不用关注')
assert(isDeviceAgentAttention(device({ lostCase: openLostCase }), NOW), '丢失案件开着的平板一定要关注，哪怕别的都正常')
assert(isDeviceAgentAttention(device({ lostCase: openLostCase, lastHeartbeatAtUtc: null }), NOW), '丢失中、没上报过的也要关注')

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
  rustdesk: { enabled: false, blockUninstall: true, reinstallIfForeignInstaller: false, pilotStoreCodes: [], upgradeWindow: { enabled: false, startMinutes: null, endMinutes: null } },
  agent: { enabled: true, allStores: undefined as unknown as boolean, storeCodes: [' 1042 ', '1042', ''] },
  systemUpdate: { type: 'automatic', startMinutes: 60, endMinutes: 120 },
  restrictions: ['no_add_user', 'no_factory_reset', 'made_up' as never],
  screen: { keyguardDisabled: true, stayOnWhilePluggedIn: undefined as unknown as boolean },
  // 旧版主后台读回来的策略里没有锁机：按默认值（不启用）提交，不能报错。
  kiosk: undefined as never,
  // 旧策略正文里没有查找设备：按不启用提交。
  findDevice: undefined as never,
  // 旧策略正文里没有电池这一节：按默认 5 分钟提交。
  battery: undefined as never,
})
assertEqual(built.battery.sampleIntervalMinutes, 5, '没有电池这一节时按默认 5 分钟采样提交')
assertEqual(
  JSON.stringify(built.findDevice),
  JSON.stringify({
    enabled: false,
    allStores: false,
    storeCodes: [],
    photo: { enabled: false, allStores: false, storeCodes: [], noticeAfterCapture: true },
    lostNotice: createDefaultDeviceAgentLostNotice(),
  }),
  '没有查找设备这一节时按关处理（远程拍照也按关，丢失提示用默认文字）',
)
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
// RustDesk 的升级时间段与收银 App 同一套规则，提示挂在 RustDesk 自己的输入框上。
function withRustdeskWindow(startMinutes: number | null, endMinutes: number | null) {
  return policyDocument({
    rustdesk: { ...policyDocument().rustdesk, upgradeWindow: { enabled: true, startMinutes, endMinutes } },
  })
}
assertEqual(
  issueCodes(withRustdeskWindow(1320, 1379)),
  'upgradeWindowTooShort@rustdesk.upgradeWindow.endMinutes',
  'RustDesk 升级时间段不到一小时',
)
assertEqual(
  issueCodes(withRustdeskWindow(null, 60)),
  'windowRequired@rustdesk.upgradeWindow.startMinutes',
  'RustDesk 升级时间段缺开始时间',
)
assertEqual(issueCodes(withRustdeskWindow(1320, 60)), '', 'RustDesk 跨午夜的升级时间段是允许的')
const rustdeskBuilt = buildDeviceAgentPolicyDocument(policyDocument({
  rustdesk: {
    ...policyDocument().rustdesk,
    pilotStoreCodes: [' 1042 ', '1042', ''],
    upgradeWindow: { enabled: false, startMinutes: 1320, endMinutes: 60 },
  },
}))
assertEqual(rustdeskBuilt.rustdesk.pilotStoreCodes.join(','), '1042', 'RustDesk 试点门店去空白去重')
assertEqual(rustdeskBuilt.rustdesk.upgradeWindow.startMinutes, null, 'RustDesk 时间段关着时不带起止时间')
assert(
  buildDeviceAgentPolicyDocument(policyDocument({
    rustdesk: { ...policyDocument().rustdesk, pilotStoreCodes: undefined as never, upgradeWindow: undefined as never },
  })).rustdesk.upgradeWindow.enabled === false,
  '旧版主后台读回来没有 RustDesk 试点与时间段时按不限制提交',
)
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
// 主后台已放开：启用锁机时门店名单可以留空（只锁设成「强制锁机」的平板），留空仍不代表全部门店。
assertEqual(issueCodes(kioskDocument({ storeCodes: [] })), '', '启用锁机、门店留空是允许的（只锁强制锁机的平板）')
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
assertEqual(kioskBuilt.kiosk.blockDebugging, false, '禁调试默认为假')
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

// 单独设置过锁机的平板：总开关从关打开时强制锁机的会锁上；新加进范围的门店里强制不锁的不会锁。
const forcedLockA = device({ deviceId: 'lock-a', storeCode: '1017', kioskOverride: 'lock' })
const forcedLockRevoked = device({ deviceId: 'lock-r', storeCode: '1017', kioskOverride: 'lock', revokedAtUtc: '2026-12-04T00:00:00Z' })
const forcedUnlock1042 = device({ deviceId: 'unlock-1042', storeCode: 'hb1042', kioskOverride: 'unlock' })
const forcedUnlock1012 = device({ deviceId: 'unlock-1012', storeCode: '1012', kioskOverride: 'unlock' })
const followDevice = device({ deviceId: 'follow', storeCode: '1042' })
const overrideDevices = [forcedLockA, forcedLockRevoked, forcedUnlock1042, forcedUnlock1012, followDevice]
const impactIds = (impact: ReturnType<typeof getDeviceAgentKioskOverrideImpact>) => (impact
  ? `${impact.forcedLock.map((item) => item.deviceId).join(',')}|${impact.forcedUnlock.map((item) => item.deviceId).join(',')}`
  : 'null')
assertEqual(
  impactIds(getDeviceAgentKioskOverrideImpact(savedNone, kioskDocument({ storeCodes: [] }), overrideDevices)),
  'lock-a|',
  '总开关从关打开、门店留空：只列出未吊销的强制锁机平板',
)
assertEqual(
  impactIds(getDeviceAgentKioskOverrideImpact(savedNone, kioskDocument({ storeCodes: ['HB1042'] }), overrideDevices)),
  'lock-a|unlock-1042',
  '总开关从关打开并选了门店：门店里强制不锁的也列出（门店号不分大小写）',
)
assertEqual(
  impactIds(getDeviceAgentKioskOverrideImpact(savedTwo, kioskDocument({ storeCodes: ['1042', '1012', '1017'] }), overrideDevices)),
  'null',
  '总开关原来就开着、新加的门店里没有强制不锁的：不提醒',
)
assertEqual(
  impactIds(getDeviceAgentKioskOverrideImpact(kioskDocument({ storeCodes: ['1042'] }), kioskDocument({ storeCodes: ['1042', '1012'] }), overrideDevices)),
  '|unlock-1012',
  '总开关原来就开着：只列新加门店里强制不锁的，强制锁机的早就锁着不再列',
)
assertEqual(
  impactIds(getDeviceAgentKioskOverrideImpact(savedTwo, kioskDocument({ allStores: true }), overrideDevices)),
  '|unlock-1042,unlock-1012',
  '新打开全部门店：所有强制不锁的都列出',
)
assertEqual(
  impactIds(getDeviceAgentKioskOverrideImpact(savedTwo, kioskDocument({ storeCodes: ['1042'] }), overrideDevices)),
  'null',
  '范围变小不提醒',
)
assertEqual(
  impactIds(getDeviceAgentKioskOverrideImpact(savedNone, kioskDocument({ enabled: false, storeCodes: ['1042'] }), overrideDevices)),
  'null',
  '总开关关着保存不提醒（本机设置都不起作用）',
)
assertEqual(
  impactIds(getDeviceAgentKioskOverrideImpact(savedNone, kioskDocument({ storeCodes: [] }), [followDevice])),
  'null',
  '没有单独设置过的平板不提醒',
)

// 本机锁机设置
assertEqual(DEVICE_AGENT_KIOSK_OVERRIDE_MODES.join(','), 'follow,lock,unlock', '三种本机设置')
assertEqual(normalizeDeviceAgentKioskOverrideNote('  测试机  '), '测试机', '备注去首尾空格')
assertEqual(normalizeDeviceAgentKioskOverrideNote('   '), null, '只有空白的备注当没有')
assertEqual(normalizeDeviceAgentKioskOverrideNote(undefined), null, '没填备注')
const lockedWithNote = { kioskOverride: 'lock' as const, kioskOverrideNote: '测试机' }
assertEqual(isDeviceAgentKioskOverrideDirty(lockedWithNote, 'lock', ''), false, '模式没换、备注空着：没改动')
assertEqual(isDeviceAgentKioskOverrideDirty(lockedWithNote, 'lock', ' 测试机 '), false, '模式没换、备注和现有的一样：没改动')
assertEqual(isDeviceAgentKioskOverrideDirty(lockedWithNote, 'lock', '换成收银台 2 号'), true, '模式没换、备注不同：算改动')
assertEqual(isDeviceAgentKioskOverrideDirty(lockedWithNote, 'follow', ''), true, '换了模式就算改动（备注可以空着）')
assertEqual(
  isDeviceAgentKioskOverrideInactive({ kioskOverride: 'lock', kioskEffectiveSource: 'policyOff' }),
  true,
  '强制锁机但总开关关着：暂不起作用',
)
assertEqual(
  isDeviceAgentKioskOverrideInactive({ kioskOverride: 'unlock', kioskEffectiveSource: 'device' }),
  false,
  '强制不锁且总开关开着：起作用',
)
assertEqual(
  isDeviceAgentKioskOverrideInactive({ kioskOverride: 'follow', kioskEffectiveSource: 'policyOff' }),
  false,
  '跟随策略时不提示本机设置不起作用',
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
  sound: null,
  wakeChannel: null,
  battery: null,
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
assertEqual(
  getDeviceAgentLockResetBlocker(device({
    canResetLockPassword: true,
    lostCase: { ...openLostCase, status: 'RELEASING' },
    latestLockResetCommand: command(),
    lastHeartbeat: heartbeatWithLockReset(true),
  })),
  'lostMode',
  '丢失案件开着不能重置锁屏密码；「已找回」自己下的清密码指令在等时，也说丢失模式，不说「已经下达过」',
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

// ---------- 查找设备 ----------
assertEqual(getDeviceAgentCommandStage(command({ status: 'Cancelled' })), 'cancelled', '还没取走就被停止响铃取消')

const findReady = { findDeviceInScope: true, findDeviceReporting: true, canFindDevice: true }
assertEqual(getDeviceAgentFindDeviceStatus(device(findReady)), 'ready', '在范围内、已上报、主后台允许：可以查找')
assertEqual(getDeviceAgentFindDeviceStatus(device()), 'notInScope', '策略没覆盖（旧版主后台不返回时也一样）')
assertEqual(
  getDeviceAgentFindDeviceStatus(device({ findDeviceInScope: true })),
  'waitingReport',
  '覆盖了但管家还没开始上报：等下一次同步',
)
assertEqual(
  getDeviceAgentFindDeviceStatus(device({ ...findReady, revokedAtUtc: '2026-12-05T01:00:00Z' })),
  'revoked',
  '已吊销优先于其他原因',
)
assertEqual(
  getDeviceAgentFindDeviceStatus(device({ ...findReady, canFindDevice: false })),
  'unavailable',
  '条件都满足但主后台说不行：兜底提示刷新',
)

const findCommand = (overrides: Partial<DeviceAgentCommand> = {}) => command({ type: 'locate', expiresAtUtc: '2026-12-05T01:30:00Z', ...overrides })
assertEqual(getDeviceAgentFindCommandType(findCommand()), 'locate', '认识的查找指令')
assertEqual(getDeviceAgentFindCommandType(findCommand({ type: 'stop_ring' })), 'stop_ring', '停止响铃')
assertEqual(getDeviceAgentFindCommandType(findCommand({ type: 'reset_lock_password' })), null, '重置锁屏密码不算查找指令')
assertEqual(getDeviceAgentFindCommandType(findCommand({ type: 'LOCATE' })), null, '大小写不对的不认')
assertEqual(getDeviceAgentFindCommandType(findCommand({ type: null })), null, '旧版主后台不带类型')
assertEqual(getDeviceAgentFindCommandType(null), null, '没有指令')

assertEqual(getDeviceAgentFindActionBlocker(device(), 'locate'), 'unavailable', '主后台不允许时按钮不能点')
assertEqual(getDeviceAgentFindActionBlocker(device(findReady), 'ring'), null, '可以响铃')
assertEqual(
  getDeviceAgentFindActionBlocker(device({ ...findReady, revokedAtUtc: '2026-12-05T01:00:00Z' }), 'stop_ring'),
  'unavailable',
  '已吊销时不能点（即使主后台回的旧数据说可以）',
)
const pendingLocate = device({ ...findReady, latestFindCommand: findCommand() })
assertEqual(getDeviceAgentFindActionBlocker(pendingLocate, 'locate'), 'pending', '上一条立即定位还在等：不重复下')
assertEqual(getDeviceAgentFindActionBlocker(pendingLocate, 'ring'), null, '在等的是定位，响铃照样能下')
assertEqual(
  getDeviceAgentFindActionBlocker(
    device({ ...findReady, latestFindCommand: findCommand({ deliveredAtUtc: '2026-12-05T01:10:00Z' }) }),
    'locate',
  ),
  'pending',
  '平板取走了但还没报结果，仍算在等',
)
assertEqual(
  getDeviceAgentFindActionBlocker(device({ ...findReady, latestFindCommand: findCommand({ status: 'Done' }) }), 'locate'),
  null,
  '上一条有结果后可以再下',
)
assertEqual(
  getDeviceAgentFindActionBlocker(device({ ...findReady, latestFindCommand: findCommand({ type: 'ring' }) }), 'stop_ring'),
  null,
  '响铃在等时可以停止响铃（会取消它）',
)

assertEqual(getDeviceAgentFindResultDetail('STARTED'), 'STARTED', '认识的回报原因')
assertEqual(getDeviceAgentFindResultDetail('fused 35m'), null, '定位成功时的原文不当原因码')
assertEqual(getDeviceAgentFindResultDetail(null), null, '没有原因')
assertEqual(getDeviceAgentLocationError(null), null, '没有错误')
assertEqual(getDeviceAgentLocationError('NO_FIX'), 'NO_FIX', '认识的错误码')
assertEqual(getDeviceAgentLocationError('GPS_BROKEN'), 'other', '不认识的错误码归成其他')

const sound = (overrides: Partial<DeviceAgentHeartbeatSound> = {}): DeviceAgentHeartbeatSound => ({
  dnd: 'OFF',
  ringing: false,
  lastRing: null,
  media: null,
  ...overrides,
})
assert(isDeviceAgentSilentDnd(sound({ dnd: 'NONE' })), '完全静音要提醒')
assert(!isDeviceAgentSilentDnd(sound({ dnd: 'ALARMS' })), '仅限闹钟能穿透，不提醒')
assert(!isDeviceAgentSilentDnd(null), '没上报不提醒')
assertEqual(getDeviceAgentRingState(null), 'notReported', '没上报声音一节')
assertEqual(getDeviceAgentRingState(sound()), 'never', '从没响过')
assertEqual(
  getDeviceAgentRingState(sound({ ringing: true, lastRing: { startedAtMs: 1, endedAtMs: null, endedBy: null } })),
  'ringing',
  '正在响',
)
assertEqual(
  getDeviceAgentRingState(sound({ lastRing: { startedAtMs: 1, endedAtMs: 60_001, endedBy: 'LOCAL_STOP' } })),
  'ended',
  '响过',
)
const media = (overrides: Partial<DeviceAgentHeartbeatMedia> = {}): DeviceAgentHeartbeatSound =>
  sound({ media: { volume: 7, maxVolume: 15, muted: false, masterMuted: false, outputs: ['SPEAKER'], ...overrides } })
const mediaState = (value: DeviceAgentHeartbeatSound | null) => JSON.stringify(getDeviceAgentMediaVolume(value))
assertEqual(mediaState(null), '{"state":"notReported"}', '没上报声音一节')
assertEqual(mediaState(sound()), '{"state":"notReported"}', '旧版管家没有媒体音量')
assertEqual(mediaState(media()), '{"state":"audible","percent":47}', '有声音：档位换成百分比')
assertEqual(mediaState(media({ masterMuted: null, outputs: null })), '{"state":"audible","percent":47}', '整机静音、出声位置读不到不影响音量')
assertEqual(mediaState(media({ volume: 0 })), '{"state":"silent"}', '音量调到 0')
assertEqual(mediaState(media({ muted: true })), '{"state":"silent"}', '媒体静音')
assertEqual(mediaState(media({ masterMuted: true })), '{"state":"silent"}', '整机静音')
assertEqual(mediaState(media({ volume: 99 })), '{"state":"audible","percent":100}', '超过最大档按 100%')
assertEqual(mediaState(media({ maxVolume: 0 })), '{"state":"notReported"}', '最大档不对，当没上报')
assertEqual(mediaState(media({ volume: null })), '{"state":"notReported"}', '音量不是数字，当没上报')
assertEqual(getDeviceAgentKnownValue('HDMI', DEVICE_AGENT_MEDIA_OUTPUTS), 'HDMI', '认识的出声位置')
assertEqual(getDeviceAgentCommandDelivery({ state: 'CONNECTED', lastOkAtMs: 1 }), 'instant', '唤醒通道连着：几秒内')
assertEqual(getDeviceAgentCommandDelivery({ state: 'BACKOFF', lastOkAtMs: 1 }), 'nextSync', '退避中：等下一轮同步')
assertEqual(getDeviceAgentCommandDelivery(null), 'nextSync', '没上报：等下一轮同步')
assertEqual(getDeviceAgentKnownValue('LOCAL_STOP', DEVICE_AGENT_RING_END_REASONS), 'LOCAL_STOP', '认识的结束方式')
assertEqual(getDeviceAgentKnownValue('<b>x</b>', DEVICE_AGENT_RING_END_REASONS), null, '不认识的按原文显示，不当文案键')

function locationRecord(overrides: Partial<DeviceAgentLocation> = {}): DeviceAgentLocation {
  return {
    id: 1,
    reason: 'periodic',
    capturedAtUtc: '2026-12-05T01:00:00Z',
    receivedAtUtc: '2026-12-05T01:00:05Z',
    latitude: -32.9283,
    longitude: 151.7817,
    accuracyMeters: 35,
    provider: 'fused',
    isStale: false,
    wifiSsid: 'HB-Store',
    wifiBssid: 'aa:bb:cc:dd:ee:ff',
    clientIp: '1.2.3.4',
    batteryPercent: 87,
    charging: true,
    errorCode: null,
    ...overrides,
  }
}
const noFix = locationRecord({ id: 3, latitude: null, longitude: null, accuracyMeters: null, capturedAtUtc: null, errorCode: 'NO_FIX' })
// 接口给的是新的在前：3（没坐标）、2、1。
const locationHistory = [noFix, locationRecord({ id: 2, latitude: -32.93, isStale: true }), locationRecord({ id: 1 })]
const track = buildDeviceAgentLocationTrack(locationHistory)
assertEqual(track.map((point) => point.key).join(','), '1,2', '轨迹从旧到新、只取有坐标的记录')
assertEqual(track[1].isStale, true, '旧位置标记带到地图点上')
assertEqual(getDeviceAgentLocationTime(noFix), '2026-12-05T01:00:05Z', '没取到位置时用主后台收到的时间')
assertEqual(getDeviceAgentLocationTime(locationRecord()), '2026-12-05T01:00:00Z', '优先用平板取到位置的时间')
assertEqual(getDeviceAgentNoCoordinatesReason([]), 'noRecords', '一条记录都没有')
assertEqual(getDeviceAgentNoCoordinatesReason(locationHistory), null, '有任何一条带坐标就能画地图')
assertEqual(
  getDeviceAgentNoCoordinatesReason([locationRecord({ latitude: null, longitude: null, errorCode: 'LOCATION_OFF' }), noFix]),
  'LOCATION_OFF',
  '都没坐标时按最新一条的原因',
)
assertEqual(
  getDeviceAgentNoCoordinatesReason([locationRecord({ latitude: null, longitude: null, errorCode: null })]),
  'other',
  '没坐标也没说原因',
)

// 策略：查找设备的范围必须明确（与管家自升级同一条规则）。
const photoOff = createDefaultDeviceAgentFindDevicePhotoPolicy()
const lostNotice = createDefaultDeviceAgentLostNotice()
assertEqual(
  issueCodes(policyDocument({ findDevice: { enabled: true, allStores: false, storeCodes: [], photo: photoOff, lostNotice } })),
  'findDeviceScopeRequired@findDevice.storeCodes',
  '打开查找设备却没选范围：门店留空不代表全部',
)
assertEqual(issueCodes(policyDocument({ findDevice: { enabled: true, allStores: true, storeCodes: [], photo: photoOff, lostNotice } })), '', '明确打开全部门店')
assertEqual(issueCodes(policyDocument({ findDevice: { enabled: true, allStores: false, storeCodes: ['1042'], photo: photoOff, lostNotice } })), '', '只开指定门店')
assertEqual(issueCodes(policyDocument({ findDevice: { enabled: false, allStores: false, storeCodes: [], photo: photoOff, lostNotice } })), '', '关着时不要求范围')
assert(
  !isSameDeviceAgentPolicyDocument(
    policyDocument(),
    policyDocument({ findDevice: { enabled: true, allStores: true, storeCodes: [], photo: photoOff, lostNotice } }),
  ),
  '查找设备开关变了算改动',
)
assertEqual(
  JSON.stringify(buildDeviceAgentPolicyDocument(policyDocument({
    findDevice: { enabled: true, allStores: false, storeCodes: [' 1042 ', '1042', ''], photo: photoOff, lostNotice },
  })).findDevice),
  JSON.stringify({
    enabled: true,
    allStores: false,
    storeCodes: ['1042'],
    photo: { enabled: false, allStores: false, storeCodes: [], noticeAfterCapture: true },
    lostNotice,
  }),
  '查找设备门店去空白、去重复',
)
type FindDevicePolicyInput = Omit<DeviceAgentPolicyDocument['findDevice'], 'photo' | 'lostNotice'> & {
  photo?: Partial<DeviceAgentPolicyDocument['findDevice']['photo']>
}
const findDoc = ({ photo, ...findDevice }: FindDevicePolicyInput) => policyDocument({
  findDevice: { ...findDevice, photo: { ...photoOff, ...photo }, lostNotice },
})
assertEqual(
  getDeviceAgentFindDeviceScopeExpansion(
    findDoc({ enabled: false, allStores: false, storeCodes: ['1042'] }),
    findDoc({ enabled: true, allStores: false, storeCodes: ['1042', '1012'] }),
  )?.addedStoreCodes.join(','),
  '1042,1012',
  '原来没开：现在范围里的全算新加的',
)
assertEqual(
  getDeviceAgentFindDeviceScopeExpansion(
    findDoc({ enabled: true, allStores: false, storeCodes: ['1042'] }),
    findDoc({ enabled: true, allStores: false, storeCodes: ['1042'] }),
  ),
  null,
  '范围没变不提醒',
)
assertEqual(
  getDeviceAgentFindDeviceScopeExpansion(
    { ...policyDocument(), findDevice: undefined as never },
    findDoc({ enabled: true, allStores: true, storeCodes: [] }),
  )?.allStores,
  true,
  '旧版主后台读回来的策略没有这一节：按没开，新打开全部门店要提醒',
)
assertEqual(
  getDeviceAgentFindDeviceScopeExpansion(
    findDoc({ enabled: true, allStores: true, storeCodes: [] }),
    findDoc({ enabled: true, allStores: false, storeCodes: ['1042'] }),
  ),
  null,
  '从全部收窄成名单不提醒',
)

// 策略：远程拍照（查找设备的子开关）。启用要求查找设备也启用、范围必须明确、最多 200 家门店。
assertEqual(
  issueCodes(findDoc({ enabled: false, allStores: false, storeCodes: [], photo: { enabled: true, allStores: true } })),
  'findDevicePhotoNeedsFindDevice@findDevice.photo.enabled',
  '查找设备关着不能开拍照',
)
assertEqual(
  issueCodes(findDoc({ enabled: true, allStores: true, storeCodes: [], photo: { enabled: true } })),
  'findDevicePhotoScopeRequired@findDevice.photo.storeCodes',
  '打开拍照却没选门店：留空不代表全部',
)
assertEqual(
  issueCodes(findDoc({ enabled: true, allStores: true, storeCodes: [], photo: { enabled: true, storeCodes: ['1042'] } })),
  '',
  '拍照只开 1042',
)
assertEqual(
  issueCodes(findDoc({ enabled: true, allStores: true, storeCodes: [], photo: { enabled: true, allStores: true } })),
  '',
  '拍照明确打开全部',
)
assertEqual(
  issueCodes(findDoc({ enabled: true, allStores: true, storeCodes: [], photo: { enabled: false, storeCodes: [] } })),
  '',
  '拍照关着时不要求范围',
)
assertEqual(
  issueCodes(findDoc({
    enabled: true,
    allStores: true,
    storeCodes: [],
    photo: { enabled: true, storeCodes: Array.from({ length: 201 }, (_, index) => `S${index}`) },
  })),
  'findDevicePhotoTooManyStores@findDevice.photo.storeCodes',
  '拍照门店最多 200 家',
)
assertEqual(
  JSON.stringify(buildDeviceAgentPolicyDocument(findDoc({
    enabled: true,
    allStores: true,
    storeCodes: [],
    photo: { enabled: true, allStores: false, storeCodes: [' 1042 ', '1042', ''], noticeAfterCapture: false },
  })).findDevice.photo),
  JSON.stringify({ enabled: true, allStores: false, storeCodes: ['1042'], noticeAfterCapture: false }),
  '拍照门店去空白、去重复，拍完提示照存',
)
assertEqual(
  JSON.stringify(buildDeviceAgentPolicyDocument({
    ...policyDocument(),
    findDevice: { enabled: true, allStores: true, storeCodes: [] } as never,
  }).findDevice.photo),
  JSON.stringify({ enabled: false, allStores: false, storeCodes: [], noticeAfterCapture: true }),
  '旧正文没有 photo：按关，拍完提示默认开',
)
assert(
  !isSameDeviceAgentPolicyDocument(
    findDoc({ enabled: true, allStores: true, storeCodes: [] }),
    findDoc({ enabled: true, allStores: true, storeCodes: [], photo: { noticeAfterCapture: false } }),
  ),
  '拍完提示开关变了算改动',
)

// 拍照合规确认：从关变开、或真正生效的范围（查找设备 ∩ 拍照）变大才要。
const photoExpansionText = (
  saved: DeviceAgentPolicyDocument,
  next: DeviceAgentPolicyDocument,
) => {
  const expansion = getDeviceAgentPhotoScopeExpansion(saved, next)
  return expansion ? `${expansion.turnedOn}|${expansion.allStores}|${expansion.addedStoreCodes.join(',')}` : 'null'
}
assertEqual(
  photoExpansionText(
    findDoc({ enabled: true, allStores: true, storeCodes: [] }),
    findDoc({ enabled: true, allStores: true, storeCodes: [], photo: { enabled: true, storeCodes: ['1042'] } }),
  ),
  'true|false|1042',
  '从关变开：新范围里的门店都要确认',
)
assertEqual(
  photoExpansionText(
    findDoc({ enabled: true, allStores: false, storeCodes: ['1012'] }),
    findDoc({ enabled: true, allStores: false, storeCodes: ['1012'], photo: { enabled: true, storeCodes: ['1042'] } }),
  ),
  'true|false|',
  '打开了但和查找设备范围没交集：仍要确认（从关变开）',
)
assertEqual(
  photoExpansionText(
    findDoc({ enabled: true, allStores: true, storeCodes: [], photo: { enabled: true, storeCodes: ['1042'] } }),
    findDoc({ enabled: true, allStores: true, storeCodes: [], photo: { enabled: true, storeCodes: ['1042', '1012'] } }),
  ),
  'false|false|1012',
  '拍照门店多了一家',
)
assertEqual(
  photoExpansionText(
    findDoc({ enabled: true, allStores: true, storeCodes: [], photo: { enabled: true, storeCodes: ['1042'] } }),
    findDoc({ enabled: true, allStores: true, storeCodes: [], photo: { enabled: true, allStores: true } }),
  ),
  'false|true|',
  '拍照改成全部受管平板',
)
assertEqual(
  photoExpansionText(
    findDoc({ enabled: true, allStores: false, storeCodes: ['1042'], photo: { enabled: true, allStores: true } }),
    findDoc({ enabled: true, allStores: false, storeCodes: ['1042', '1012'], photo: { enabled: true, allStores: true } }),
  ),
  'false|false|1012',
  '拍照是「全部」时查找设备范围变大，拍照实际范围也变大',
)
assertEqual(
  photoExpansionText(
    findDoc({ enabled: true, allStores: true, storeCodes: [], photo: { enabled: true, storeCodes: ['1042', '1012'] } }),
    findDoc({ enabled: true, allStores: true, storeCodes: [], photo: { enabled: true, storeCodes: ['1042'], noticeAfterCapture: false } }),
  ),
  'null',
  '收窄范围、只改拍完提示：不用再确认',
)
assertEqual(
  photoExpansionText(
    findDoc({ enabled: true, allStores: true, storeCodes: [], photo: { enabled: true, storeCodes: ['1042'] } }),
    findDoc({ enabled: true, allStores: true, storeCodes: [], photo: { enabled: false, storeCodes: ['1042'] } }),
  ),
  'null',
  '关掉拍照不用确认',
)
assertEqual(
  photoExpansionText(
    { ...policyDocument(), findDevice: { enabled: true, allStores: true, storeCodes: [] } as never },
    findDoc({ enabled: true, allStores: true, storeCodes: [], photo: { enabled: true, storeCodes: ['1042'] } }),
  ),
  'true|false|1042',
  '旧正文没有 photo 按关：这次打开要确认',
)

// 策略：电池采样间隔 0–60 的整数（与主后台同一条规则）。
const batteryDoc = (sampleIntervalMinutes: number | null) => policyDocument({
  battery: { ...createDefaultDeviceAgentBatteryPolicy(), sampleIntervalMinutes },
})
for (const valid of [0, 1, 5, 60]) {
  assertEqual(issueCodes(batteryDoc(valid)), '', `采样间隔 ${valid} 合法`)
}
for (const invalid of [-1, 61, 2.5, null]) {
  assertEqual(
    issueCodes(batteryDoc(invalid)),
    'batterySampleIntervalInvalid@battery.sampleIntervalMinutes',
    `采样间隔 ${String(invalid)} 要拦下（清空也拦，不悄悄按默认值保存）`,
  )
}
assertEqual(
  validateDeviceAgentPolicyDocument(batteryDoc(61))[0]?.value,
  60,
  '提示里带出上限 60',
)
assertEqual(
  buildDeviceAgentPolicyDocument(batteryDoc(undefined as unknown as null)).battery.sampleIntervalMinutes,
  null,
  '表单清空的采样间隔收成 null，交给校验拦下',
)
assertEqual(
  buildDeviceAgentPolicyDocument(batteryDoc(15)).battery.sampleIntervalMinutes,
  15,
  '填的采样间隔原样提交',
)
assert(!isSameDeviceAgentPolicyDocument(policyDocument(), batteryDoc(10)), '采样间隔变了算改动')

// 策略：电池提醒开关与判定阈值（第 2 期）。只给主后台用，表单读写要能来回，保存时整段提交。
const defaultThresholds = createDefaultDeviceAgentBatteryThresholds()
const thresholdDoc = (overrides: Partial<typeof defaultThresholds>) => policyDocument({
  battery: { ...createDefaultDeviceAgentBatteryPolicy(), thresholds: { ...defaultThresholds, ...overrides } },
})
assertEqual(
  JSON.stringify(buildDeviceAgentPolicyDocument(policyDocument({ battery: undefined as never })).battery),
  JSON.stringify({ sampleIntervalMinutes: 5, notify: { enabled: true }, thresholds: defaultThresholds }),
  '旧正文没有电池这一节：5 分钟、提醒开、默认阈值整段提交',
)
const legacyBattery = buildDeviceAgentPolicyDocument(policyDocument({
  battery: { sampleIntervalMinutes: 10 } as never,
})).battery
assertEqual(legacyBattery.sampleIntervalMinutes, 10, '只有采样间隔的旧写法：采样间隔照留')
assertEqual(legacyBattery.notify.enabled, true, '没有提醒开关时按开（默认开）')
assertEqual(JSON.stringify(legacyBattery.thresholds), JSON.stringify(defaultThresholds), '没有阈值时按默认值提交')
const partialBattery = buildDeviceAgentPolicyDocument(policyDocument({
  battery: {
    sampleIntervalMinutes: 5,
    notify: { enabled: 'yes' as never },
    // overheatC 被清空（null）、hotDayMinutes 缺项（旧正文）、cycleCountWatch 改过。
    thresholds: { overheatC: null, cycleCountWatch: 900 } as never,
  },
})).battery
assertEqual(partialBattery.notify.enabled, true, '提醒开关只有明确为 false 才关')
assertEqual(
  buildDeviceAgentPolicyDocument(policyDocument({
    battery: { ...createDefaultDeviceAgentBatteryPolicy(), notify: { enabled: false } },
  })).battery.notify.enabled,
  false,
  '关掉的提醒开关照实提交 false',
)
assertEqual(partialBattery.thresholds.overheatC, null, '清空的阈值收成 null，交给校验拦下')
assertEqual(partialBattery.thresholds.hotDayMinutes, 60, '缺项的阈值用默认值')
assertEqual(partialBattery.thresholds.cycleCountWatch, 900, '改过的阈值原样提交')
assertEqual(
  Object.keys(partialBattery.thresholds).join(','),
  Object.keys(defaultThresholds).join(','),
  '阈值按固定的键顺序收，「是否改过」才能逐字比较',
)
assertEqual(issueCodes(thresholdDoc({})), '', '默认阈值合法')
assertEqual(
  issueCodes(thresholdDoc({ overheatC: null })),
  'batteryThresholdRange@battery.thresholds.overheatC',
  '清空的阈值要拦下，提示挂在对应输入框下面',
)
const rangeIssue = validateDeviceAgentPolicyDocument(thresholdDoc({ overheatC: 71 }))[0]
assert(rangeIssue?.min === 45 && rangeIssue.max === 70, '越界提示里带出可填范围')
assertEqual(
  issueCodes(thresholdDoc({ chronicHeatWatchDays: 4, chronicHeatAlertDays: 3 })),
  'batteryThresholdBelowWatch@battery.thresholds.chronicHeatAlertDays',
  '告警天数不能少于关注天数',
)
assertEqual(
  validateDeviceAgentPolicyDocument(thresholdDoc({ chronicHeatWatchDays: 4, chronicHeatAlertDays: 3 }))[0]?.value,
  4,
  '跨项提示里带出关注值',
)
assertEqual(
  issueCodes(thresholdDoc({ lowBatteryWatchLevel: 15, lowBatteryAlertLevel: 20 })),
  'batteryThresholdAboveWatch@battery.thresholds.lowBatteryAlertLevel',
  '快没电的告警电量不能高于关注电量',
)
assertEqual(issueCodes(thresholdDoc({ cycleCountWatch: 1000, cycleCountAlert: 1000 })), '', '告警值等于关注值允许')
assert(isDeviceAgentBatteryThresholdField(['battery', 'thresholds', 'overheatC']), '阈值字段在折叠区里')
assert(!isDeviceAgentBatteryThresholdField(['battery', 'sampleIntervalMinutes']), '采样间隔不在折叠区里')
assert(!isSameDeviceAgentPolicyDocument(policyDocument(), thresholdDoc({ overheatC: 55 })), '阈值变了算改动')
assert(
  !isSameDeviceAgentPolicyDocument(policyDocument(), policyDocument({
    battery: { ...createDefaultDeviceAgentBatteryPolicy(), notify: { enabled: false } },
  })),
  '提醒开关变了算改动（默认开，关掉算改动）',
)
assert(
  isSameDeviceAgentPolicyDocument(policyDocument(), policyDocument({
    battery: { sampleIntervalMinutes: 5 } as never,
  })),
  '旧正文没有提醒开关和阈值时与默认值视为相同，不误报改动',
)
assert(
  isSameDeviceAgentPolicyDocument(policyDocument(), { ...policyDocument(), battery: undefined as never }),
  '旧正文没有电池这一节时与默认 5 分钟视为相同，不误报改动',
)

// 动态拼出来的文案键（按枚举值拼）静态契约测试扫不到，这里逐个核对中英文都有。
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
  ...DEVICE_AGENT_FIND_COMMAND_TYPES.map((type) => `deviceAgent.findDevice.actions.${type}`),
  ...['ready', 'revoked', 'notInScope', 'waitingReport', 'unavailable'].map((status) => `deviceAgent.findDevice.status.${status}`),
  ...['waiting', 'delivered', 'done', 'failed', 'unsupported', 'unknown', 'expired', 'cancelled'].flatMap((stage) => [
    `deviceAgent.findDevice.stage.${stage}`,
    `deviceAgent.findDevice.stageHint.${stage}`,
    `deviceAgent.lockReset.stage.${stage}`,
  ]),
  ...DEVICE_AGENT_FIND_RESULT_DETAILS.map((code) => `deviceAgent.findDevice.resultDetail.${code}`),
  ...[...DEVICE_AGENT_LOCATION_ERRORS, 'other'].map((code) => `deviceAgent.findDevice.location.error.${code}`),
  ...DEVICE_AGENT_LOCATION_REASONS.map((reason) => `deviceAgent.findDevice.location.reason.${reason}`),
  ...DEVICE_AGENT_DND_VALUES.map((value) => `deviceAgent.findDevice.dndValue.${value}`),
  ...DEVICE_AGENT_RING_END_REASONS.map((value) => `deviceAgent.findDevice.ring.endedBy.${value}`),
  ...DEVICE_AGENT_WAKE_CHANNEL_STATES.map((value) => `deviceAgent.findDevice.wakeChannel.${value}`),
  ...[1, 7, 30, 90].map((days) => `deviceAgent.findDevice.location.daysOptions.${days}`),
  ...['locate', 'ring', 'stop_ring'].map((type) => `deviceAgent.findDevice.success.${type}`),
  // 校验问题按问题码拼键：电池阈值三种。
  ...['batteryThresholdRange', 'batteryThresholdBelowWatch', 'batteryThresholdAboveWatch']
    .map((code) => `deviceAgent.policy.issues.${code}`),
  ...['findDevicePhotoNeedsFindDevice', 'findDevicePhotoScopeRequired', 'findDevicePhotoTooManyStores', 'lostNoticePhoneInvalid', 'lostNoticeTextTooLong']
    .map((code) => `deviceAgent.policy.issues.${code}`),
  ...['legal', 'notice', 'sign', 'privacy'].map((item) => `deviceAgent.policy.confirmPhoto.${item}`),
  // 本机锁机设置：按模式、来源拼出来的键。
  ...DEVICE_AGENT_KIOSK_OVERRIDE_MODES.flatMap((mode) => [
    `deviceAgent.kioskOverride.mode.${mode}`,
    `deviceAgent.kioskOverride.modeHint.${mode}`,
    `deviceAgent.kioskOverride.confirmEffect.${mode}`,
  ]),
  ...['lock', 'unlock'].flatMap((mode) => [`deviceAgent.kioskOverride.tag.${mode}`, `deviceAgent.kioskOverride.tagHint.${mode}`]),
  ...['policyOff', 'store', 'device'].map((source) => `deviceAgent.kioskOverride.source.${source}`),
  ...['locked', 'unlocked'].map((value) => `deviceAgent.kioskOverride.effectiveValue.${value}`),
]
for (const key of dynamicKeys) {
  assert(hasMessage(deviceAgentMessagesZh as Messages, key), `中文缺少文案键 ${key}`)
  assert(hasMessage(deviceAgentMessagesEn as Messages, key), `英文缺少文案键 ${key}`)
}
// 锁机重置一节的阶段提示：Pending 走 stageHint.pending，其余按阶段名拼。
for (const stage of ['done', 'failed', 'unsupported', 'unknown', 'expired', 'cancelled']) {
  assert(hasMessage(deviceAgentMessagesZh as Messages, `deviceAgent.lockReset.stageHint.${stage}`), `中文缺少 lockReset.stageHint.${stage}`)
  assert(hasMessage(deviceAgentMessagesEn as Messages, `deviceAgent.lockReset.stageHint.${stage}`), `英文缺少 lockReset.stageHint.${stage}`)
}

console.log('deviceAgent logic.test: ok')

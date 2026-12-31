import assert from 'node:assert/strict'
import type {
  IosAppStoreRelease,
  NativeUpdatePolicy,
  PosIpadOtaRollout,
} from '../../../types/appUpdatePolicy'
import type { MobileOtaPolicy } from '../../../types/mobileOtaPolicy'
import type { PosHandheldUpdatePolicy } from '../../../types/posHandheldUpdatePolicy'
import type { WpfAppRelease } from '../../../types/wpfVersion'
import {
  RELEASE_BUILD_ONLY_CELLS,
  RELEASE_LANE_DEFINITIONS,
  RELEASE_MATRIX_COLUMNS,
  RELEASE_TERMINALS,
  RELEASE_TERMINAL_LANES,
  buildDecisionLadder,
  buildRecentLaneChanges,
  findReleaseBuildOnlyCell,
  findReleaseLaneKey,
  buildReleaseCenterSearch,
  resolveActiveReleaseLaneKey,
  resolveReleaseCenterLocation,
  summarizeHandheldLane,
  summarizeIpadOtaLane,
  summarizeMobileAndroidNativeLane,
  summarizeMobileOtaLane,
  summarizeNativeLane,
  summarizeWpfLane,
  toReleaseTimestamp,
} from './releaseCenterLogic'

const search = (text: string) => new URLSearchParams(text)

// ---- 位置解析 ----
assert.deepEqual(resolveReleaseCenterLocation(search(''), { canViewTools: true }), { view: 'overview', lane: null })
assert.deepEqual(resolveReleaseCenterLocation(search('view=unknown'), { canViewTools: true }), { view: 'overview', lane: null })
assert.deepEqual(
  resolveReleaseCenterLocation(search('view=mobile'), { canViewTools: false }),
  { view: 'mobile', lane: 'ios-native' },
  '终端未带 lane 时落到第一条轨道',
)
assert.deepEqual(
  resolveReleaseCenterLocation(search('view=MOBILE&lane=OTA-IOS'), { canViewTools: false }),
  { view: 'mobile', lane: 'ota-ios' },
  '大小写不敏感',
)
assert.deepEqual(
  resolveReleaseCenterLocation(search('view=handheld'), { canViewTools: false }),
  { view: 'handheld', lane: 'android-native' },
)
assert.deepEqual(
  resolveReleaseCenterLocation(search('view=ipad&lane=apk'), { canViewTools: false }),
  { view: 'ipad', lane: 'ios-native' },
  '不属于该终端的轨道回退默认',
)
assert.deepEqual(resolveReleaseCenterLocation(search('view=tools'), { canViewTools: true }), { view: 'tools', lane: null })
assert.deepEqual(
  resolveReleaseCenterLocation(search('view=tools'), { canViewTools: false }),
  { view: 'overview', lane: null },
  '无工具权限不能经 URL 进入组件与凭据',
)

assert.equal(buildReleaseCenterSearch('overview'), '')
assert.equal(buildReleaseCenterSearch('mobile', 'ios-native'), '?view=mobile', '默认轨道不写进 URL')
assert.equal(buildReleaseCenterSearch('mobile', 'ota-android'), '?view=mobile&lane=ota-android')
assert.equal(buildReleaseCenterSearch('handheld', 'apk'), '?view=handheld&lane=apk')
assert.equal(buildReleaseCenterSearch('wpf', 'whatever'), '?view=wpf')
assert.equal(buildReleaseCenterSearch('tools', 'ota'), '?view=tools')

// 矩阵定义：每条轨道都能落到所属终端的有效页签，且同一终端同一列不重复。
const cellKeys = new Set<string>()
for (const definition of RELEASE_LANE_DEFINITIONS) {
  const lanes: readonly string[] = RELEASE_TERMINAL_LANES[definition.terminal]
  assert.ok(lanes.includes(definition.lane), `${definition.key} 指向无效页签`)
  assert.ok((RELEASE_MATRIX_COLUMNS as readonly string[]).includes(definition.column))
  const cell = `${definition.terminal}:${definition.column}`
  assert.ok(!cellKeys.has(cell), `${cell} 重复`)
  cellKeys.add(cell)
}
assert.equal(RELEASE_LANE_DEFINITIONS.length, 13)
// 页签与轨道一一对应：除手持的 APK 构建页签外每个页签恰好对应一条轨道；
// 安卓 Pad 的 APK 页签同时承载原生最低构建号策略，所以也对应一条。
for (const terminal of RELEASE_TERMINALS) {
  for (const lane of RELEASE_TERMINAL_LANES[terminal]) {
    const matches = RELEASE_LANE_DEFINITIONS.filter((item) => item.terminal === terminal && item.lane === lane)
    const expected = lane === 'apk' && terminal !== 'android-pad' ? 0 : 1
    assert.equal(matches.length, expected, `${terminal}/${lane} 应对应 ${expected} 条轨道`)
    assert.equal(findReleaseLaneKey(terminal, lane), matches[0]?.key ?? null)
  }
}

// ---- 安卓 Pad：独立终端，排在 iPad 之后、手持之前；APK 页签（原生最低构建号策略 + 构建列表）+ OTA 页签（platform=android）----
assert.deepEqual([...RELEASE_TERMINALS], ['mobile', 'ipad', 'android-pad', 'handheld', 'wpf'])
assert.deepEqual([...RELEASE_TERMINAL_LANES['android-pad']], ['apk', 'ota'])
assert.deepEqual(
  RELEASE_LANE_DEFINITIONS.filter((definition) => definition.terminal === 'android-pad'),
  [
    { key: 'android-pad-android-native', terminal: 'android-pad', lane: 'apk', column: 'android-native' },
    { key: 'android-pad-android-ota', terminal: 'android-pad', lane: 'ota', column: 'android-ota' },
  ],
  '安卓 Pad 原生最低构建号策略落在 Android 原生列（APK 页签），OTA 落在 OTA · Android 列',
)
assert.deepEqual(
  resolveReleaseCenterLocation(search('view=ANDROID-PAD'), { canViewTools: false }),
  { view: 'android-pad', lane: 'apk' },
  '默认仍是 APK 页签，旧链接不受影响',
)
assert.deepEqual(
  resolveReleaseCenterLocation(search('view=android-pad&lane=ota'), { canViewTools: false }),
  { view: 'android-pad', lane: 'ota' },
)
assert.deepEqual(
  resolveReleaseCenterLocation(search('view=android-pad&lane=ios-native'), { canViewTools: false }),
  { view: 'android-pad', lane: 'apk' },
  '不属于安卓 Pad 的页签回退 APK',
)
assert.equal(buildReleaseCenterSearch('android-pad', 'apk'), '?view=android-pad', '默认页签不写进 URL')
assert.equal(buildReleaseCenterSearch('android-pad', 'ota'), '?view=android-pad&lane=ota')
assert.equal(findReleaseLaneKey('android-pad', 'apk'), 'android-pad-android-native')
assert.equal(findReleaseLaneKey('android-pad', 'ota'), 'android-pad-android-ota')

// iPad 的 OTA 页签内切到「安卓平板」时，策略卡要跟着显示安卓平板基线；其它页签不受平台影响。
assert.equal(resolveActiveReleaseLaneKey('ipad', 'ota', 'ios'), 'ipad-ios-ota')
assert.equal(resolveActiveReleaseLaneKey('ipad', 'ota', 'android'), 'android-pad-android-ota')
assert.equal(resolveActiveReleaseLaneKey('ipad', 'ios-native', 'android'), 'ipad-ios-native', '原生页签不随 OTA 平台切换')
assert.equal(resolveActiveReleaseLaneKey('android-pad', 'ota', 'ios'), 'android-pad-android-ota', '安卓 Pad 的 OTA 页签固定安卓')
assert.equal(resolveActiveReleaseLaneKey('android-pad', 'apk', 'android'), 'android-pad-android-native')

// 总览里的「仅安装包」格子：指向有效页签、落在有效列，且不与策略格重叠。
for (const cell of RELEASE_BUILD_ONLY_CELLS) {
  const lanes: readonly string[] = RELEASE_TERMINAL_LANES[cell.terminal]
  assert.ok(lanes.includes(cell.lane), `${cell.terminal}/${cell.lane} 指向无效页签`)
  assert.ok((RELEASE_MATRIX_COLUMNS as readonly string[]).includes(cell.column))
  assert.ok(!cellKeys.has(`${cell.terminal}:${cell.column}`), `${cell.terminal}:${cell.column} 与策略格重叠`)
}
assert.equal(
  findReleaseBuildOnlyCell('android-pad', 'android-native'),
  null,
  '安卓 Pad 已有原生最低构建号策略，Android 原生列改走策略格',
)
assert.equal(findReleaseBuildOnlyCell('android-pad', 'ios-native'), null, '其它列显示不适用')
assert.equal(findReleaseBuildOnlyCell('handheld', 'android-native'), null, '有策略的终端不走仅安装包格子')

// ---- 时间 ----
assert.equal(toReleaseTimestamp('2026-10-05 07:19:00'), Date.parse('2026-10-05T07:19:00Z'), '不带时区按 UTC')
assert.equal(toReleaseTimestamp('2026-10-05T07:19:00+10:00'), Date.parse('2026-10-05T07:19:00+10:00'))
assert.ok(Number.isNaN(toReleaseTimestamp(null)))

// ---- 原生（App Store 登记）----
function release(id: string, version: string, buildNumber: string, createdAt: string): IosAppStoreRelease {
  return {
    id, app: 'pos-ipad', appStoreId: '1', bundleIdentifier: 'x', version, buildNumber,
    storefront: 'au', appStoreUrl: '', appleVerifiedAtUtc: createdAt, createdAt, createdBy: 'admin',
  }
}
const nativePolicy: NativeUpdatePolicy = {
  id: 'p', enabled: true, policyVersion: 8, releaseId: 'r2', latestVersion: '1.1.2',
  minimumSupportedVersion: '1.1.0', minimumSupportedBuildNumber: 27, appStoreUrl: null,
  releaseMessage: null, targetScope: 'stores', targetStoreGuids: ['a', 'b'],
  updatedAt: '2026-10-02T21:08:00Z', updatedBy: 'admin',
}
const releases = [
  release('r3', '1.1.3', '33', '2026-10-04T16:20:00Z'),
  release('r2', '1.1.2', '31', '2026-10-02T20:51:00Z'),
  release('r1', '1.1.0', '27', '2026-09-20T11:30:00Z'),
]
const native = summarizeNativeLane('ipad-ios-native', nativePolicy, releases)
assert.equal(native.status, 'active')
assert.equal(native.target, '1.1.2 (31)')
assert.equal(native.minimum, '1.1.0 (27)')
assert.equal(native.mode, 'minimum')
assert.deepEqual(native.scope, { kind: 'stores', count: 2 })
assert.deepEqual(native.attentions, [{ kind: 'pending-release', count: 1, latest: '1.1.3 (33)' }])

const nativeDisabled = summarizeNativeLane('ipad-ios-native', { ...nativePolicy, enabled: false }, releases)
assert.equal(nativeDisabled.status, 'disabled')
assert.equal(nativeDisabled.mode, null)
assert.deepEqual(nativeDisabled.attentions, [], '未启用的策略不提示新版本')

const nativeOptional = summarizeNativeLane(
  'mobile-ios-native',
  { ...nativePolicy, releaseId: 'r3', minimumSupportedVersion: null, minimumSupportedBuildNumber: null, targetScope: 'all', targetStoreGuids: [] },
  releases,
)
assert.equal(nativeOptional.mode, 'optional')
assert.deepEqual(nativeOptional.scope, { kind: 'all', count: 0 })
assert.deepEqual(nativeOptional.attentions, [], '目标已是最新登记时无待处理')

// ---- Mobile 安卓原生 ----
const android = summarizeMobileAndroidNativeLane({
  enabled: true, minimumSupportedBuildNumber: 60, releaseMessage: null, policyVersion: 6,
  targetScope: 'all', targetStoreGuids: [], targetDeviceRegistrationIds: [], targetDevices: [],
  updatedAt: '2026-10-03T21:40:00Z', updatedBy: 'admin',
  latestBuild: { easBuildId: 'e', appVersion: '1.0.10', appBuildVersion: 63, completedAt: null },
})
assert.equal(android.key, 'mobile-android-native', '缺省键仍是 Mobile 安卓')
assert.equal(android.target, '1.0.10 (63)')
assert.equal(android.minimum, 'build 60')
assert.equal(android.mode, 'minimum')

// 安卓 Pad POS 原生：同一形状，只换轨道键；决策阶梯同样只强制低于最低构建号的设备。
const androidPad = summarizeMobileAndroidNativeLane(
  {
    enabled: true, minimumSupportedBuildNumber: 11, releaseMessage: null, policyVersion: 2,
    targetScope: 'all', targetStoreGuids: [], targetDeviceRegistrationIds: [], targetDevices: [],
    updatedAt: '2026-12-02T01:00:00Z', updatedBy: 'admin',
    latestBuild: { easBuildId: 'p', appVersion: '0.2.0', appBuildVersion: 12, completedAt: null },
  },
  'android-pad-android-native',
)
assert.equal(androidPad.key, 'android-pad-android-native')
assert.equal(androidPad.target, '0.2.0 (12)')
assert.equal(androidPad.minimum, 'build 11')
assert.deepEqual(android.scope, { kind: 'all', count: 0 }, '全量策略概览显示全部')

// 灰度中的安卓 Pad POS：概览不能显示成「全部」，要带上范围与数量。
const padLatest = { easBuildId: 'p', appVersion: '0.2.0', appBuildVersion: 12, completedAt: null }
const padBase = {
  enabled: true, minimumSupportedBuildNumber: 11, releaseMessage: null, policyVersion: 3,
  updatedAt: null, updatedBy: null, latestBuild: padLatest, targetDevices: [],
}
assert.deepEqual(
  summarizeMobileAndroidNativeLane(
    { ...padBase, targetScope: 'stores', targetStoreGuids: ['a', 'b'], targetDeviceRegistrationIds: [] },
    'android-pad-android-native',
  ).scope,
  { kind: 'stores', count: 2 },
  '按分店灰度显示分店数',
)
assert.deepEqual(
  summarizeMobileAndroidNativeLane(
    { ...padBase, targetScope: 'devices', targetStoreGuids: [], targetDeviceRegistrationIds: [5, 9, 12] },
    'android-pad-android-native',
  ).scope,
  { kind: 'devices', count: 3 },
  '按设备灰度显示设备数',
)

assert.deepEqual(buildDecisionLadder(androidPad), [
  { kind: 'force', bound: 'build 11', variant: 'below-minimum' },
  { kind: 'unaffected', bound: 'build 11' },
])

// ---- OTA ----
const mobileOta: MobileOtaPolicy = {
  id: 'm', environment: 'production', platform: 'ios', enabled: true, required: true, policyVersion: 19,
  targetReleaseId: 'x', targetRuntimeVersion: '1.0.7', releaseMessage: null,
  targetRelease: null, additionalTargets: [], updatedAt: null, updatedBy: null,
}
const ota = summarizeMobileOtaLane('mobile-ios-ota', mobileOta)
assert.equal(ota.target, 'runtime 1.0.7')
assert.equal(ota.mode, 'required')
assert.equal(ota.detail, null)

const ipadOta: PosIpadOtaRollout = {
  id: 'o', platform: 'ios', enabled: true, policyVersion: 11, releaseId: 'x', forceUpdate: false,
  targetScope: 'stores', targetStoreGuids: ['s1', 's2', 's3'], releaseMessage: null,
  release: {
    id: 'x', environment: 'production', platform: 'ios',
    updateGroupId: '3aa0f1d2-6c41-4b0e-9a8d-000000000000', iosUpdateId: 'u', androidUpdateId: null,
    channel: 'production', runtimeVersion: '1.1.2', gitCommitHash: null, dashboardUrl: null,
    publishedAtUtc: '', isRollback: false, rollbackOfReleaseId: null, createdAt: '', createdBy: null,
  },
  updatedAt: '2026-10-04T09:15:00Z', updatedBy: 'admin',
}
const ipad = summarizeIpadOtaLane(ipadOta)
assert.equal(ipad.key, 'ipad-ios-ota')
assert.equal(ipad.target, 'runtime 1.1.2')
assert.equal(ipad.detail, '3aa0f1d2…')
assert.equal(ipad.mode, 'optional')
assert.deepEqual(ipad.scope, { kind: 'stores', count: 3 })

// 安卓平板 OTA 基线：同一套摘要，轨道键取自基线的 platform。
const androidPadOta = summarizeIpadOtaLane({
  ...ipadOta,
  platform: 'android',
  forceUpdate: true,
  targetScope: 'all',
  targetStoreGuids: [],
  release: {
    ...ipadOta.release!,
    platform: 'android',
    updateGroupId: '7bb0f1d2-6c41-4b0e-9a8d-000000000000',
    iosUpdateId: null,
    androidUpdateId: 'a',
    runtimeVersion: '1.0.14',
  },
})
assert.equal(androidPadOta.key, 'android-pad-android-ota')
assert.equal(androidPadOta.target, 'runtime 1.0.14')
assert.equal(androidPadOta.detail, '7bb0f1d2…')
assert.equal(androidPadOta.mode, 'required')
assert.deepEqual(androidPadOta.scope, { kind: 'all', count: 0 })
assert.equal(
  summarizeIpadOtaLane({ ...ipadOta, platform: 'ios' }).key,
  'ipad-ios-ota',
  '旧版接口不认 platform、安卓请求拿到 iPad 基线时，摘要仍归 iPad，不会冒充安卓平板',
)

// ---- 手持 ----
function handheld(overrides: Partial<PosHandheldUpdatePolicy>): PosHandheldUpdatePolicy {
  return {
    id: 'h', lane: 'android-native', managed: true, enabled: true, required: false, policyVersion: 5,
    candidateId: 'c', candidateValid: true, blockedReason: null,
    candidate: {
      id: 'c', lane: 'android-native', platform: 'android', kind: 'native', version: '1.0.9', buildNumber: '9',
      runtimeVersion: '0.1.1', channel: null, updateId: 'C0E65419ABCDEF', updateGroupId: null,
      downloadUrl: null, appStoreUrl: null, artifactSha256: null, createdAt: '', createdBy: null,
      activatable: true, blockedReason: null,
    },
    minimumSupportedVersion: '1.0.8', minimumSupportedBuildNumber: 8, releaseMessage: null,
    updatedAt: '2026-10-03T09:12:00Z', updatedBy: 'admin',
    ...overrides,
  }
}
const handheldNative = summarizeHandheldLane(handheld({}))
assert.equal(handheldNative.key, 'handheld-android-native')
assert.equal(handheldNative.target, '1.0.9 (9)')
assert.equal(handheldNative.detail, 'runtime 0.1.1')
assert.equal(handheldNative.minimum, '1.0.8 (8)')
assert.equal(handheldNative.mode, 'minimum')

const handheldOta = summarizeHandheldLane(handheld({ lane: 'android-ota', required: true }))
assert.equal(handheldOta.key, 'handheld-android-ota')
assert.equal(handheldOta.target, 'runtime 0.1.1')
assert.equal(handheldOta.detail, 'C0E65419…')
assert.equal(handheldOta.minimum, null, 'OTA 不展示最低版本')
assert.equal(handheldOta.mode, 'required')

assert.equal(summarizeHandheldLane(handheld({ managed: false })).status, 'disabled', '后台未接管视为未启用')
assert.deepEqual(
  summarizeHandheldLane(handheld({ candidateValid: false, blockedReason: 'fingerprint' })).attentions,
  [{ kind: 'binding-invalid', reason: 'fingerprint' }],
)
assert.deepEqual(
  summarizeHandheldLane(handheld({ enabled: false, candidateValid: false })).attentions,
  [],
  '停用的轨道不提示绑定失效',
)

// ---- WPF ----
function wpf(version: string, overrides: Partial<WpfAppRelease> = {}): WpfAppRelease {
  return {
    id: version, version, channel: 'production', fileName: `Hbpos.Client.Wpf-${version}.exe`, fileSize: 1,
    sha256: null, installerType: 'exe', installerArguments: null, downloadUrl: null, objectKey: null,
    releaseNotes: null, isActive: true, isCurrent: false, isRollback: false, forceUpdate: false,
    minimumSupportedVersion: null, targetVersion: null, targetScope: 'all', targetStoreGuids: [],
    targetDeviceRegistrationIds: [], targetStoreSummaries: [], targetDeviceSummaries: [],
    policyUpdatedAt: null, policyUpdatedBy: null, createdAt: null, updatedAt: null,
    ...overrides,
  }
}
const policyFields = {
  targetVersion: '1.0.45', minimumSupportedVersion: '1.0.44', targetScope: 'stores' as const,
  targetStoreGuids: ['g1'], policyUpdatedAt: '2026-10-05T07:19:00Z', policyUpdatedBy: 'admin',
}
const wpfSummary = summarizeWpfLane([
  wpf('1.0.46'),
  wpf('1.0.45', { isCurrent: true, ...policyFields }),
  wpf('1.0.44', policyFields),
  wpf('1.0.47', { isActive: false }),
])
assert.equal(wpfSummary.status, 'active')
assert.equal(wpfSummary.target, '1.0.45')
assert.equal(wpfSummary.minimum, '1.0.44')
assert.equal(wpfSummary.mode, 'minimum')
assert.deepEqual(wpfSummary.scope, { kind: 'stores', count: 1 })
assert.deepEqual(wpfSummary.attentions, [
  { kind: 'partial-rollout', scope: { kind: 'stores', count: 1 } },
  { kind: 'pending-release', count: 1, latest: '1.0.46' },
], '已禁用的更高版本不算待投放')

const wpfForced = summarizeWpfLane([wpf('1.0.45', { isCurrent: true, targetVersion: '1.0.45', minimumSupportedVersion: '1.0.44', forceUpdate: true })])
assert.equal(wpfForced.mode, 'required')
assert.equal(wpfForced.minimum, null, '强制更新时最低版本不再影响结果，不重复展示')
assert.deepEqual(wpfForced.scope, { kind: 'all', count: 0 })

const wpfMinimumEqualsTarget = summarizeWpfLane([wpf('1.0.45', { isCurrent: true, targetVersion: '1.0.45', minimumSupportedVersion: '1.0.45' })])
assert.equal(wpfMinimumEqualsTarget.mode, 'required', '最低版本等于目标：低于目标的机器全部强制（后端 current < minimum）')
assert.equal(wpfMinimumEqualsTarget.minimum, null)

const wpfNoMinimum = summarizeWpfLane([wpf('1.0.45', { isCurrent: true, targetVersion: '1.0.45', minimumSupportedVersion: null })])
assert.equal(wpfNoMinimum.mode, 'optional', '未存最低版本时后端不按最低版本强制，不能用摘要的回退值判断')
assert.equal(wpfNoMinimum.minimum, null)

assert.equal(summarizeWpfLane([]).status, 'disabled')

// ---- 最近变更 ----
const recent = buildRecentLaneChanges([handheldNative, wpfSummary, ota, native], 2)
assert.deepEqual(recent.map((item) => item.key), ['wpf-windows', 'handheld-android-native'], '按时间倒序且跳过无时间的轨道')

// ---- 设备决策阶梯 ----
const kinds = (summary: Parameters<typeof buildDecisionLadder>[0]) =>
  buildDecisionLadder(summary).map((segment) => `${segment.kind}:${segment.bound ?? ''}`).join(' | ')

assert.equal(kinds(nativeDisabled), 'off:', '未启用：不下发')
assert.equal(kinds(native), 'force:1.1.0 (27) | optional:1.1.2 (31) | latest:1.1.2 (31)', '原生最低版本：低于最低强制，之间可选')
assert.equal(kinds(nativeOptional), 'optional:1.1.3 (33) | latest:1.1.3 (33)', '原生无最低版本：低于目标只提醒')
assert.equal(kinds(android), 'force:build 60 | unaffected:build 60', '安卓原生只拦截低于最低构建号，其余不受本策略影响')
assert.equal(kinds(ota), 'not-covered: | force:runtime 1.0.7 | latest:runtime 1.0.7', 'OTA 强制：不突破 Runtime 边界')
assert.equal(buildDecisionLadder(ota)[1].variant, 'ota-required')
assert.equal(kinds(ipad), 'not-covered: | optional:runtime 1.1.2 | latest:runtime 1.1.2')
assert.equal(
  kinds(androidPadOta),
  'not-covered: | force:runtime 1.0.14 | latest:runtime 1.0.14',
  '安卓平板 OTA 与 iPad 同口径：不突破 Runtime 边界',
)
assert.equal(kinds(handheldNative), 'force:1.0.8 (8) | optional:1.0.9 (9) | latest:1.0.9 (9)')
assert.equal(kinds(handheldOta), 'not-covered: | force:runtime 0.1.1 | latest:runtime 0.1.1', '手持 OTA 以 lane 后缀识别')
assert.equal(
  kinds(wpfSummary),
  'force:1.0.44 | optional:1.0.45 | latest:1.0.45 | rollback:1.0.45',
  'WPF 额外说明高于目标的机器会收到回退',
)
assert.equal(kinds(wpfMinimumEqualsTarget), 'force:1.0.45 | latest:1.0.45 | rollback:1.0.45')
assert.equal(buildDecisionLadder(wpfMinimumEqualsTarget)[0].variant, 'below-target')

console.log('releaseCenterLogic.test: ok')

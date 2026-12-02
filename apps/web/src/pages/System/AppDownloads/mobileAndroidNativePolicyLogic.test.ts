import { readFileSync } from 'node:fs'

import type { MobileAndroidLatestBuild } from '../../../types/appUpdatePolicy'

import { isAppUpdatePolicyVersionConflict } from './appUpdatePolicyLogic'
import {
  buildMobileAndroidNativePolicyConfirmation,
  buildMobileAndroidNativePolicyFormValue,
  buildMobileAndroidNativePolicyRequest,
  androidNativePolicyMessagePrefix,
  formatAndroidNativeTargetDeviceLabel,
  formatMobileAndroidBuildLabel,
  mobileAndroidNativePolicyErrorMessageKey,
  resolveMobileAndroidNativePolicySaveError,
  validateMobileAndroidNativePolicy,
  type MobileAndroidNativePolicyValidationError,
} from './mobileAndroidNativePolicyLogic'

function assertEqual<T>(actual: T, expected: T, message: string) {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${String(expected)}, got ${String(actual)}`)
  }
}

function assertDeepEqual(actual: unknown, expected: unknown, message: string) {
  const actualJson = JSON.stringify(actual)
  const expectedJson = JSON.stringify(expected)
  if (actualJson !== expectedJson) {
    throw new Error(`${message}: expected ${expectedJson}, got ${actualJson}`)
  }
}

const latestBuild: MobileAndroidLatestBuild = {
  easBuildId: 'build-63',
  appVersion: '1.0.10',
  appBuildVersion: 63,
  completedAt: '2026-10-03T05:06:00Z',
}

assertEqual(
  formatMobileAndroidBuildLabel(latestBuild),
  '1.0.10 (63)',
  '公开安卓包必须以「版本 (构建号)」展示',
)
assertEqual(formatMobileAndroidBuildLabel(null), '--', '无公开包时展示占位')

// 请求构建：启用时规范化，停用时清空最低构建号与说明。
assertDeepEqual(
  buildMobileAndroidNativePolicyRequest({
    enabled: true,
    minimumSupportedBuildNumber: 60,
    releaseMessage: '  请安装新版  ',
  }, 3),
  {
    expectedPolicyVersion: 3,
    enabled: true,
    minimumSupportedBuildNumber: 60,
    releaseMessage: '请安装新版',
  },
  '启用时 PUT 必须携带策略版本、最低构建号和去空白的说明',
)
assertDeepEqual(
  buildMobileAndroidNativePolicyRequest({
    enabled: true,
    minimumSupportedBuildNumber: 63,
    releaseMessage: '   ',
  }, 0),
  {
    expectedPolicyVersion: 0,
    enabled: true,
    minimumSupportedBuildNumber: 63,
    releaseMessage: null,
  },
  '空白说明必须提交为 null',
)
assertDeepEqual(
  buildMobileAndroidNativePolicyRequest({
    enabled: false,
    minimumSupportedBuildNumber: 60,
    releaseMessage: '旧说明',
  }, 5),
  {
    expectedPolicyVersion: 5,
    enabled: false,
    minimumSupportedBuildNumber: null,
    releaseMessage: null,
  },
  '停用时必须清空最低构建号和说明',
)

// 表单校验：与后端 PUT 错误码口径一致。
const validationCases: {
  name: string
  enabled: boolean
  minimum: number | null
  latest: MobileAndroidLatestBuild | null
  message?: string
  expected: MobileAndroidNativePolicyValidationError | null
}[] = [
  { name: '停用时不校验', enabled: false, minimum: null, latest: null, expected: null },
  { name: '无公开包不能启用', enabled: true, minimum: 10, latest: null, expected: 'NO_LATEST_BUILD' },
  { name: '启用时最低构建号必填', enabled: true, minimum: null, latest: latestBuild, expected: 'MINIMUM_BUILD_REQUIRED' },
  { name: '最低构建号不能为 0', enabled: true, minimum: 0, latest: latestBuild, expected: 'MINIMUM_BUILD_INVALID' },
  { name: '最低构建号不能为负数', enabled: true, minimum: -1, latest: latestBuild, expected: 'MINIMUM_BUILD_INVALID' },
  { name: '最低构建号必须是整数', enabled: true, minimum: 1.5, latest: latestBuild, expected: 'MINIMUM_BUILD_INVALID' },
  { name: '最低构建号可为 1', enabled: true, minimum: 1, latest: latestBuild, expected: null },
  { name: '最低构建号可等于公开包', enabled: true, minimum: 63, latest: latestBuild, expected: null },
  { name: '最低构建号不能高于公开包', enabled: true, minimum: 64, latest: latestBuild, expected: 'MINIMUM_BUILD_ABOVE_LATEST' },
  {
    name: '说明不能超过 1000 字',
    enabled: true,
    minimum: 60,
    latest: latestBuild,
    message: 'x'.repeat(1001),
    expected: 'RELEASE_MESSAGE_TOO_LONG',
  },
  {
    name: '说明恰好 1000 字可保存',
    enabled: true,
    minimum: 60,
    latest: latestBuild,
    message: 'x'.repeat(1000),
    expected: null,
  },
]
for (const testCase of validationCases) {
  assertEqual(
    validateMobileAndroidNativePolicy({
      enabled: testCase.enabled,
      minimumSupportedBuildNumber: testCase.minimum,
      releaseMessage: testCase.message,
    }, testCase.latest),
    testCase.expected,
    `安卓原生策略校验：${testCase.name}`,
  )
}

assertDeepEqual(
  buildMobileAndroidNativePolicyFormValue({
    enabled: true,
    minimumSupportedBuildNumber: 60,
    releaseMessage: '请升级',
    targetScope: 'stores',
    targetStoreGuids: ['s-1'],
    targetDeviceRegistrationIds: [],
    targetDevices: [],
    policyVersion: 2,
    updatedAt: null,
    updatedBy: null,
    latestBuild,
  }),
  {
    enabled: true,
    minimumSupportedBuildNumber: 60,
    releaseMessage: '请升级',
    targetScope: 'stores',
    targetStoreGuids: ['s-1'],
    targetDeviceRegistrationIds: [],
  },
  '表单回填取策略的可编辑字段，含灰度范围（只读的设备详情不回填）',
)

// ---- 灰度范围（仅安卓 Pad POS）----
// Mobile 安卓不传范围字段：请求形状与改造前逐字节一致。
assertDeepEqual(
  buildMobileAndroidNativePolicyRequest({
    enabled: true,
    minimumSupportedBuildNumber: 60,
    releaseMessage: null,
    targetScope: 'stores',
    targetStoreGuids: ['s-1'],
  }, 3),
  { expectedPolicyVersion: 3, enabled: true, minimumSupportedBuildNumber: 60, releaseMessage: null },
  'Mobile 安卓（不支持投放）即使表单里有范围值也绝不提交',
)
// 平板：一律显式传作用域；只保留当前作用域对应的那一组目标，去空白去重。
assertDeepEqual(
  buildMobileAndroidNativePolicyRequest({
    enabled: true,
    minimumSupportedBuildNumber: 11,
    releaseMessage: null,
    targetScope: 'stores',
    targetStoreGuids: [' s-1 ', 's-1', '', 's-2'],
    targetDeviceRegistrationIds: [5],
  }, 4, true),
  {
    expectedPolicyVersion: 4,
    enabled: true,
    minimumSupportedBuildNumber: 11,
    releaseMessage: null,
    targetScope: 'stores',
    targetStoreGuids: ['s-1', 's-2'],
    targetDeviceRegistrationIds: [],
  },
  '按分店：去空白去重，设备目标被清空',
)
assertDeepEqual(
  buildMobileAndroidNativePolicyRequest({
    enabled: true,
    minimumSupportedBuildNumber: 11,
    releaseMessage: null,
    targetScope: 'devices',
    targetStoreGuids: ['s-1'],
    targetDeviceRegistrationIds: [9, 5, 9, 0, -1, 1.5],
  }, 4, true),
  {
    expectedPolicyVersion: 4,
    enabled: true,
    minimumSupportedBuildNumber: 11,
    releaseMessage: null,
    targetScope: 'devices',
    targetStoreGuids: [],
    targetDeviceRegistrationIds: [9, 5],
  },
  '按设备：只保留正整数并去重，门店目标被清空',
)
assertDeepEqual(
  buildMobileAndroidNativePolicyRequest({ enabled: true, minimumSupportedBuildNumber: 11, releaseMessage: null }, 4, true),
  {
    expectedPolicyVersion: 4,
    enabled: true,
    minimumSupportedBuildNumber: 11,
    releaseMessage: null,
    targetScope: 'all',
    targetStoreGuids: [],
    targetDeviceRegistrationIds: [],
  },
  '选「全部」必须显式提交 all，不能靠缺省（缺省会被后端解释成保持现有灰度范围）',
)
assertDeepEqual(
  buildMobileAndroidNativePolicyRequest({
    enabled: false,
    minimumSupportedBuildNumber: 11,
    releaseMessage: '旧说明',
    targetScope: 'devices',
    targetDeviceRegistrationIds: [5],
  }, 4, true),
  {
    expectedPolicyVersion: 4,
    enabled: false,
    minimumSupportedBuildNumber: null,
    releaseMessage: null,
    targetScope: 'all',
    targetStoreGuids: [],
    targetDeviceRegistrationIds: [],
  },
  '停用时灰度范围与最低构建号一并复位为全部',
)

// 校验：指定范围必须至少选一个目标；全部不要求；Mobile 不校验范围。
const targetingCases: {
  name: string
  value: Parameters<typeof validateMobileAndroidNativePolicy>[0]
  supportsTargeting: boolean
  expected: MobileAndroidNativePolicyValidationError | null
}[] = [
  { name: '指定分店但没选', value: { enabled: true, minimumSupportedBuildNumber: 60, targetScope: 'stores', targetStoreGuids: [] }, supportsTargeting: true, expected: 'TARGET_STORES_REQUIRED' },
  { name: '指定分店只有空白', value: { enabled: true, minimumSupportedBuildNumber: 60, targetScope: 'stores', targetStoreGuids: ['  '] }, supportsTargeting: true, expected: 'TARGET_STORES_REQUIRED' },
  { name: '指定分店已选', value: { enabled: true, minimumSupportedBuildNumber: 60, targetScope: 'stores', targetStoreGuids: ['s-1'] }, supportsTargeting: true, expected: null },
  { name: '指定设备但没选', value: { enabled: true, minimumSupportedBuildNumber: 60, targetScope: 'devices', targetDeviceRegistrationIds: [] }, supportsTargeting: true, expected: 'TARGET_DEVICES_REQUIRED' },
  { name: '指定设备只有无效 ID', value: { enabled: true, minimumSupportedBuildNumber: 60, targetScope: 'devices', targetDeviceRegistrationIds: [0, -3] }, supportsTargeting: true, expected: 'TARGET_DEVICES_REQUIRED' },
  { name: '指定设备已选', value: { enabled: true, minimumSupportedBuildNumber: 60, targetScope: 'devices', targetDeviceRegistrationIds: [5] }, supportsTargeting: true, expected: null },
  { name: '全部不要求目标', value: { enabled: true, minimumSupportedBuildNumber: 60, targetScope: 'all' }, supportsTargeting: true, expected: null },
  { name: '停用时不校验范围', value: { enabled: false, targetScope: 'stores', targetStoreGuids: [] }, supportsTargeting: true, expected: null },
  { name: 'Mobile 不校验范围', value: { enabled: true, minimumSupportedBuildNumber: 60, targetScope: 'stores', targetStoreGuids: [] }, supportsTargeting: false, expected: null },
  { name: '最低构建号错误优先于范围错误', value: { enabled: true, minimumSupportedBuildNumber: 99, targetScope: 'stores', targetStoreGuids: [] }, supportsTargeting: true, expected: 'MINIMUM_BUILD_ABOVE_LATEST' },
]
for (const testCase of targetingCases) {
  assertEqual(
    validateMobileAndroidNativePolicy(testCase.value, latestBuild, testCase.supportsTargeting),
    testCase.expected,
    `灰度范围校验：${testCase.name}`,
  )
}

// 二次确认：平板展示范围摘要（来自即将提交的规范化值），Mobile 不带该字段。
assertDeepEqual(
  buildMobileAndroidNativePolicyConfirmation({
    enabled: true,
    minimumSupportedBuildNumber: 60,
    releaseMessage: null,
    targetScope: 'devices',
    targetDeviceRegistrationIds: [5, 5, 9],
    targetStoreGuids: ['s-1'],
  }, latestBuild, true),
  {
    enabled: true,
    minimumSupportedBuildNumber: 60,
    latestBuildLabel: '1.0.10 (63)',
    releaseMessage: null,
    target: { targetScope: 'devices', storeCount: 0, deviceCount: 2 },
  },
  '平板确认弹窗展示规范化后的范围（去重、只计当前作用域）',
)
assertDeepEqual(
  buildMobileAndroidNativePolicyConfirmation({
    enabled: false,
    minimumSupportedBuildNumber: 60,
    releaseMessage: null,
    targetScope: 'stores',
    targetStoreGuids: ['s-1'],
  }, latestBuild, true).target,
  { targetScope: 'all', storeCount: 0, deviceCount: 0 },
  '停用确认不得展示将被复位的灰度范围',
)
assertEqual(
  'target' in buildMobileAndroidNativePolicyConfirmation({ enabled: true, minimumSupportedBuildNumber: 60 }, latestBuild),
  false,
  'Mobile 确认弹窗没有范围摘要',
)

// 设备标签：设备编号 · 门店 · 备注，缺项跳过。
assertEqual(
  formatAndroidNativeTargetDeviceLabel({ systemDeviceNumber: 'POS_1028_0539', storeCode: 'BRI', remarks: '前台' }),
  'POS_1028_0539 · BRI · 前台',
  '设备标签完整展示',
)
assertEqual(
  formatAndroidNativeTargetDeviceLabel({ systemDeviceNumber: 'POS_1028_0047', storeCode: null, remarks: null }),
  'POS_1028_0047',
  '缺门店与备注时只展示设备编号',
)

// 服务端返回的灰度错误码要能识别，并统一走平板命名空间（Mobile 命名空间没有这些文案）。
const targetingErrorCodes: MobileAndroidNativePolicyValidationError[] = [
  'TARGET_STORES_REQUIRED',
  'TARGET_DEVICES_REQUIRED',
  'TARGET_SCOPE_INVALID',
  'TARGET_SCOPE_NOT_SUPPORTED',
  'TARGET_STORES_INVALID',
  'TARGET_DEVICES_INVALID',
  'TARGET_DEVICE_DB_UNAVAILABLE',
]
for (const code of targetingErrorCodes) {
  assertEqual(
    resolveMobileAndroidNativePolicySaveError({ status: 400, payload: { errorCode: code } }),
    code,
    `后端灰度错误码 ${code} 必须被识别为表单校验错误`,
  )
  assertEqual(
    mobileAndroidNativePolicyErrorMessageKey(code, 'mobile-android').startsWith(
      'system.appDownloads.updatePolicy.posIpadAndroid.',
    ),
    true,
    `灰度错误码 ${code} 即使在 Mobile 下也走平板命名空间`,
  )
}

assertDeepEqual(
  buildMobileAndroidNativePolicyConfirmation({
    enabled: true,
    minimumSupportedBuildNumber: 60,
    releaseMessage: ' 请升级 ',
  }, latestBuild),
  {
    enabled: true,
    minimumSupportedBuildNumber: 60,
    latestBuildLabel: '1.0.10 (63)',
    releaseMessage: '请升级',
  },
  '二次确认必须展示与 PUT 一致的规范化值',
)
assertDeepEqual(
  buildMobileAndroidNativePolicyConfirmation({
    enabled: false,
    minimumSupportedBuildNumber: 60,
    releaseMessage: '旧说明',
  }, latestBuild),
  {
    enabled: false,
    minimumSupportedBuildNumber: null,
    latestBuildLabel: '1.0.10 (63)',
    releaseMessage: null,
  },
  '停用确认不得展示将被清空的旧值',
)

// 保存失败：业务错误码识别；版本冲突复用现有判断。
assertEqual(
  resolveMobileAndroidNativePolicySaveError({
    status: 400,
    payload: { success: false, errorCode: 'MINIMUM_BUILD_ABOVE_LATEST' },
  }),
  'MINIMUM_BUILD_ABOVE_LATEST',
  '后端拒绝高于公开包的最低构建号时必须给出具体原因',
)
assertEqual(
  resolveMobileAndroidNativePolicySaveError({
    status: 400,
    payload: { data: { code: 'RELEASE_MESSAGE_TOO_LONG' } },
  }),
  'RELEASE_MESSAGE_TOO_LONG',
  '嵌套 data 中的错误码也必须识别',
)
assertEqual(
  resolveMobileAndroidNativePolicySaveError({
    status: 409,
    payload: { errorCode: 'APP_UPDATE_POLICY_VERSION_CONFLICT' },
  }),
  null,
  '版本冲突不属于表单校验错误',
)
assertEqual(resolveMobileAndroidNativePolicySaveError(new Error('x')), null, '未知错误走通用提示')
assertEqual(
  isAppUpdatePolicyVersionConflict({
    status: 409,
    payload: { errorCode: 'APP_UPDATE_POLICY_VERSION_CONFLICT' },
  }),
  true,
  '安卓原生策略 409 版本冲突必须被现有冲突判断识别',
)
assertEqual(
  isAppUpdatePolicyVersionConflict({
    status: 409,
    payload: { errorCode: 'APP_UPDATE_POLICY_VERSION_REQUIRED' },
  }),
  true,
  '缺少策略版本的 409 也必须走重载流程',
)

// 文案契约：中英文都必须定义页签、表单与确认文案。
// 页签名在全局语言包；安卓原生策略文案在页面级懒注册文件里，这里合并后断言。
function loadLocale(language: 'zh' | 'en') {
  const global = JSON.parse(readFileSync(`src/i18n/locales/${language}.json`, 'utf8'))
  const page = JSON.parse(
    readFileSync(`src/pages/System/AppDownloads/mobileAndroidNativePolicyMessages.${language}.json`, 'utf8'),
  )
  global.system.appDownloads.updatePolicy.mobileAndroid = page.system.appDownloads.updatePolicy.mobileAndroid
  global.system.appDownloads.updatePolicy.posIpadAndroid = page.system.appDownloads.updatePolicy.posIpadAndroid
  return global
}
const zhLocale = loadLocale('zh')
const enLocale = loadLocale('en')
const errorCodes: MobileAndroidNativePolicyValidationError[] = [
  'NO_LATEST_BUILD',
  'MINIMUM_BUILD_REQUIRED',
  'MINIMUM_BUILD_INVALID',
  'MINIMUM_BUILD_ABOVE_LATEST',
  'RELEASE_MESSAGE_TOO_LONG',
]
for (const locale of [zhLocale, enLocale]) {
  const copy = locale.system.appDownloads.updatePolicy
  assertEqual(typeof copy.tabs.mobileAndroidNative, 'string', '必须定义「Mobile 安卓原生」页签文案')
  for (const key of [
    'boundaryTitle',
    'boundaryDescription',
    'loadFailed',
    'latestBuildTitle',
    'latestBuild',
    'completedAt',
    'noLatestBuild',
    'minimumBuild',
    'minimumBuildHelp',
    'confirmTitle',
    'blockWarning',
    'disableConfirmDescription',
  ]) {
    assertEqual(typeof copy.mobileAndroid[key], 'string', `安卓原生策略必须定义多语言文案 ${key}`)
  }
  for (const code of errorCodes) {
    const key = mobileAndroidNativePolicyErrorMessageKey(code)
    const leaf = key.split('.').pop() as string
    assertEqual(typeof copy.mobileAndroid[leaf], 'string', `错误码 ${code} 必须有多语言文案`)
  }
  assertEqual(
    copy.mobileAndroid.blockWarning.includes('{{build}}'),
    true,
    '拦截提示必须写明具体的最低构建号',
  )
  assertEqual(
    copy.mobileAndroid.minimumBuildHelp.includes('{{max}}'),
    true,
    '最低构建号说明必须写明公开包构建号上限',
  )
}
// 安卓 Pad POS：同一组文案键放在 posIpadAndroid 命名空间，错误码映射按终端切换。
assertEqual(androidNativePolicyMessagePrefix(), 'system.appDownloads.updatePolicy.mobileAndroid', '缺省仍是 Mobile 安卓')
assertEqual(
  mobileAndroidNativePolicyErrorMessageKey('MINIMUM_BUILD_ABOVE_LATEST'),
  'system.appDownloads.updatePolicy.mobileAndroid.minimumBuildAboveLatest',
  'Mobile 安卓错误码文案键不变',
)
assertEqual(
  mobileAndroidNativePolicyErrorMessageKey('NO_LATEST_BUILD', 'pos-ipad-android'),
  'system.appDownloads.updatePolicy.posIpadAndroid.noLatestBuild',
  '平板错误码走 posIpadAndroid 文案',
)
for (const locale of [zhLocale, enLocale]) {
  const mobileCopy = locale.system.appDownloads.updatePolicy.mobileAndroid
  const padCopy = locale.system.appDownloads.updatePolicy.posIpadAndroid
  assertEqual(typeof padCopy.tabLabel, 'string', '必须定义「安卓 Pad POS 原生」页签文案')
  for (const key of Object.keys(mobileCopy)) {
    assertEqual(typeof padCopy[key], 'string', `安卓 Pad POS 原生策略必须定义与 Mobile 相同的文案键 ${key}`)
  }
  for (const code of errorCodes) {
    const leaf = mobileAndroidNativePolicyErrorMessageKey(code, 'pos-ipad-android').split('.').pop() as string
    assertEqual(typeof padCopy[leaf], 'string', `平板错误码 ${code} 必须有多语言文案`)
  }
  assertEqual(padCopy.blockWarning.includes('{{build}}'), true, '平板提示必须写明具体的最低构建号')
  assertEqual(padCopy.minimumBuildHelp.includes('{{max}}'), true, '平板最低构建号说明必须写明公开包构建号上限')
}
assertEqual(
  zhLocale.system.appDownloads.updatePolicy.posIpadAndroid.blockWarning.includes('最多可推迟 3 次、每次 30 分钟'),
  true,
  '平板中文确认必须写明收完当前交易后安装、最多推迟 3 次每次 30 分钟',
)
assertEqual(
  zhLocale.system.appDownloads.updatePolicy.posIpadAndroid.blockWarning.includes('当前交易收完后'),
  true,
  '平板中文确认必须写明当前交易收完后才弹出',
)

// 灰度文案：平板命名空间必须在中英文都定义，且范围提示写明「范围外不受影响 / 旧版平板不会被强制」。
for (const locale of [zhLocale, enLocale]) {
  const padCopy = locale.system.appDownloads.updatePolicy.posIpadAndroid
  for (const key of [
    'scopeHelp',
    'targetDevices',
    'selectDevices',
    'deviceLoadMore',
    'deviceSearchEmpty',
    'deviceLoadFailed',
    'scopeStoresCount',
    'scopeDevicesCount',
    'scopedBlockWarning',
    ...targetingErrorCodes.map((code) => mobileAndroidNativePolicyErrorMessageKey(code, 'pos-ipad-android').split('.').pop() as string),
  ]) {
    assertEqual(typeof padCopy[key], 'string', `安卓 Pad POS 灰度必须定义多语言文案 ${key}`)
  }
  assertEqual(padCopy.scopedBlockWarning.includes('{{build}}'), true, '灰度确认必须写明具体的最低构建号')
  assertEqual(padCopy.deviceLoadMore.includes('{{loaded}}') && padCopy.deviceLoadMore.includes('{{total}}'), true, '设备加载更多必须带已加载与总数')
  assertEqual(padCopy.scopeStoresCount.includes('{{count}}') && padCopy.scopeDevicesCount.includes('{{count}}'), true, '范围摘要必须带数量')
}
assertEqual(
  zhLocale.system.appDownloads.updatePolicy.posIpadAndroid.scopeHelp.includes('旧版平板')
    && zhLocale.system.appDownloads.updatePolicy.posIpadAndroid.scopedBlockWarning.includes('范围外的平板不受影响'),
  true,
  '中文提示必须写明旧版平板 / 未注册设备不会被灰度强制、范围外不受影响',
)
// Mobile 命名空间不得混入灰度文案。
assertEqual(
  'scopeHelp' in zhLocale.system.appDownloads.updatePolicy.mobileAndroid,
  false,
  'Mobile 安卓没有灰度概念，不应带灰度文案',
)

assertEqual(
  zhLocale.system.appDownloads.updatePolicy.mobileAndroid.blockWarning,
  '构建号低于 {{build}} 的安卓设备会被整页拦截，必须安装最新安装包后才能继续使用。',
  '中文确认必须明确整页拦截与必须安装最新安装包',
)

// 页签接线：面板挂载独立组件，组件走 409 重载与二次确认。
const panelSource = readFileSync('src/pages/System/AppDownloads/AppUpdatePolicyPanel.tsx', 'utf8')
const tabSource = readFileSync('src/pages/System/AppDownloads/MobileAndroidNativePolicyTab.tsx', 'utf8')
assertEqual(
  panelSource.includes("key: 'mobile-android-native'")
    && panelSource.includes('<MobileAndroidNativePolicyTab'),
  true,
  '更新策略面板必须挂载「Mobile 安卓原生」页签',
)
assertEqual(
  panelSource.includes("key: 'pos-ipad-android-native'")
    && panelSource.includes('app="pos-ipad-android"'),
  true,
  '更新策略面板必须挂载「安卓 Pad POS 原生」页签',
)
const pageSource = readFileSync('src/pages/System/AppDownloads/index.tsx', 'utf8')
assertEqual(
  /case 'android-pad:apk':[\s\S]*?lane="pos-ipad-android-native"[\s\S]*?appKey="pos-ipad"/.test(pageSource),
  true,
  '安卓 Pad APK 页签必须策略在上、APK 列表在下',
)
assertEqual(
  panelSource.includes('setMobileAndroidRefreshVersion((version) => version + 1)'),
  true,
  '面板全局刷新必须同时刷新安卓原生页签',
)
assertEqual(
  tabSource.includes('savePolicyWithConflictReload(')
    && tabSource.includes('isAppUpdatePolicyVersionConflict'),
  true,
  '安卓原生策略保存必须走 409 冲突识别与重载',
)
assertEqual(
  tabSource.includes('Modal.confirm({') && tabSource.includes('onOk: () => savePolicy(value)'),
  true,
  '安卓原生策略只能在二次确认后保存',
)
assertEqual(
  tabSource.includes("const supportsTargeting = app === 'pos-ipad-android'")
    && tabSource.includes('buildMobileAndroidNativePolicyRequest(value, policy.policyVersion, supportsTargeting)')
    && tabSource.includes('buildMobileAndroidNativePolicyConfirmation(value, latestBuild, supportsTargeting)')
    && /\{supportsTargeting \? \(\s*<AndroidNativeTargetFields/.test(tabSource),
  true,
  '灰度范围只对安卓 Pad POS 渲染与提交，请求与二次确认共用同一个 supportsTargeting',
)
const targetFieldsSource = readFileSync('src/pages/System/AppDownloads/AndroidNativeTargetFields.tsx', 'utf8')
assertEqual(
  targetFieldsSource.includes("getPosIpadOtaTargetDevices(\n        'android',")
    && targetFieldsSource.includes('getPosIpadStoreOptions'),
  true,
  '设备候选必须只查安卓平台，门店候选复用 iPad 策略的门店接口',
)
assertEqual(
  tabSource.includes('disabled={!canManage}'),
  true,
  '无管理权限时安卓原生策略表单必须只读',
)

console.log('mobileAndroidNativePolicyLogic.test.ts: ok')

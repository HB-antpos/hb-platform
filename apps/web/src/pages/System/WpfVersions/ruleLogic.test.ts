import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  WpfUpdateRuleError,
  deleteWpfUpdateRule,
  getWpfUpdateRules,
  previewWpfUpdateRuleImpact,
  saveWpfUpdateRule,
} from '../../../services/wpfVersionService'
import type { WpfUpdateRule } from '../../../types/wpfVersion'
import {
  buildWpfRuleRequest,
  findWpfRuleDraftConflicts,
  getWpfRuleDraftError,
  getWpfRuleErrorCopy,
  getWpfRuleLatestPercent,
  getWpfRuleTakenDevices,
  getWpfRuleTakenStores,
  getWpfRulesUsingVersion,
  type WpfRuleDraft,
} from './ruleLogic'

function assertEqual<T>(actual: T, expected: T, message: string) {
  if (actual !== expected) {
    throw new Error(`${message}. Expected: ${String(expected)}, received: ${String(actual)}`)
  }
}

function assertDeepEqual(actual: unknown, expected: unknown, message: string) {
  const actualJson = JSON.stringify(actual)
  const expectedJson = JSON.stringify(expected)
  if (actualJson !== expectedJson) {
    throw new Error(`${message}. Expected: ${expectedJson}, received: ${actualJson}`)
  }
}

function assertTruthy(value: unknown, message: string) {
  if (!value) {
    throw new Error(message)
  }
}

function rule(overrides: Partial<WpfUpdateRule>): WpfUpdateRule {
  return {
    id: 'rule-1',
    channel: 'production',
    name: '规则',
    targetVersion: '1.2.0',
    minimumSupportedVersion: '1.0.0',
    forceUpdate: false,
    targetScope: 'stores',
    targetStoreGuids: [],
    targetDeviceRegistrationIds: [],
    targetStoreSummaries: [],
    targetDeviceSummaries: [],
    updatedAt: null,
    updatedBy: null,
    stats: null,
    ...overrides,
  }
}

const draft: WpfRuleDraft = {
  name: ' Brisbane 试点 ',
  targetVersion: '1.2.0',
  minimumSupportedVersion: '1.0.0',
  forceUpdate: true,
  targetScope: 'stores',
  targetStoreGuids: ['store-bri'],
  targetDeviceRegistrationIds: [7],
}
const activeVersions = ['1.0.0', '1.2.0']

// ---- 草稿校验：口径和后端一致 ----
assertEqual(getWpfRuleDraftError(draft, activeVersions), null, '填全的草稿可以提交')
assertEqual(getWpfRuleDraftError({ ...draft, name: '  ' }, activeVersions), 'NAME_REQUIRED', '规则名称必填')
assertEqual(
  getWpfRuleDraftError({ ...draft, name: '规'.repeat(101) }, activeVersions),
  'NAME_TOO_LONG',
  '规则名称不能超过 100 个字',
)
assertEqual(
  getWpfRuleDraftError({ ...draft, minimumSupportedVersion: '' }, activeVersions),
  'VERSION_REQUIRED',
  '最低支持版本必填',
)
assertEqual(
  getWpfRuleDraftError({ ...draft, targetVersion: '1.9.0' }, activeVersions),
  'VERSION_INACTIVE',
  '目标版本必须是已启用的版本',
)
assertEqual(
  getWpfRuleDraftError({ ...draft, targetVersion: '1.0.0', minimumSupportedVersion: '1.2.0' }, activeVersions),
  'INVALID_VERSION_RANGE',
  '最低支持版本不能高于目标版本',
)
assertEqual(
  getWpfRuleDraftError({ ...draft, targetStoreGuids: [] }, activeVersions),
  'TARGET_REQUIRED',
  '指定分店时至少选一家，另一类里残留的选择不算数',
)
assertEqual(
  getWpfRuleDraftError({ ...draft, targetScope: 'devices', targetDeviceRegistrationIds: [] }, activeVersions),
  'TARGET_REQUIRED',
  '指定机器时至少选一台',
)

assertDeepEqual(
  buildWpfRuleRequest({ ...draft, targetScope: 'devices' }, true),
  {
    name: 'Brisbane 试点',
    targetVersion: '1.2.0',
    minimumSupportedVersion: '1.0.0',
    forceUpdate: true,
    targetScope: 'devices',
    targetStoreGuids: [],
    targetDeviceRegistrationIds: [7],
    downgradeConfirmed: true,
  },
  '请求只带当前范围对应的那一类目标',
)

// ---- 范围冲突：一家分店 / 一台机器只能属于一条规则 ----
const rules = [
  rule({ id: 'store-rule', name: 'Brisbane 试点', targetStoreGuids: ['Store-BRI'] }),
  rule({ id: 'device-rule', name: '钉住一台', targetScope: 'devices', targetDeviceRegistrationIds: [7] }),
]
assertEqual(getWpfRuleTakenStores(rules, null).get('store-bri'), 'Brisbane 试点', '分店占用按 GUID 不分大小写')
assertEqual(getWpfRuleTakenStores(rules, 'store-rule').size, 0, '正在编辑的规则自己的分店不算被占用')
assertEqual(getWpfRuleTakenDevices(rules, null).get(7), '钉住一台', '机器占用按设备注册 ID')
assertDeepEqual(
  findWpfRuleDraftConflicts(
    { targetScope: 'stores', targetStoreGuids: ['store-bri', 'store-syd'], targetDeviceRegistrationIds: [7] },
    rules,
    null,
  ),
  [{ storeGuid: 'store-bri', deviceRegistrationId: null, ruleName: 'Brisbane 试点' }],
  '分店规则只和别的分店规则冲突，机器规则里的机器不影响',
)
assertDeepEqual(
  findWpfRuleDraftConflicts(
    { targetScope: 'devices', targetStoreGuids: [], targetDeviceRegistrationIds: [7, 8] },
    rules,
    'store-rule',
  ),
  [{ storeGuid: null, deviceRegistrationId: 7, ruleName: '钉住一台' }],
  '机器规则只和别的机器规则冲突',
)
assertDeepEqual(
  findWpfRuleDraftConflicts(
    { targetScope: 'devices', targetStoreGuids: [], targetDeviceRegistrationIds: [7] },
    rules,
    'device-rule',
  ),
  [],
  '改自己这条规则不算冲突',
)

// ---- 版本被哪些规则用着 ----
const versionRules = [
  rule({ id: 'a', name: 'A', targetVersion: '1.2.0', minimumSupportedVersion: '1.0.0' }),
  rule({ id: 'b', name: 'B', targetVersion: 'v1.3.0', minimumSupportedVersion: '1.2.0' }),
]
assertDeepEqual(
  getWpfRulesUsingVersion(versionRules, '1.2.0').map((item) => item.name),
  ['A', 'B'],
  '目标版本和最低支持版本都算在用',
)
assertDeepEqual(
  getWpfRulesUsingVersion(versionRules, '1.3.0').map((item) => item.name),
  ['B'],
  '版本号带不带 v 前缀按同一个版本算',
)
assertEqual(getWpfRulesUsingVersion(versionRules, '1.1.0').length, 0, '没被规则引用的版本返回空')

assertEqual(getWpfRuleLatestPercent(null), 0, '没有统计时到位占比为 0')
assertEqual(
  getWpfRuleLatestPercent({ total: 3, latest: 2, behind: 1, ahead: 0, unreported: 0 }),
  67,
  '到位占比四舍五入到整数',
)
assertEqual(
  getWpfRuleErrorCopy('WPF_RULE_TARGET_CONFLICT')?.text,
  '选中的分店或机器已经在别的规则里',
  '范围冲突有中文说明',
)
assertEqual(getWpfRuleErrorCopy('SOMETHING_ELSE'), null, '认不出的错误码交给调用方用原始信息')

// ---- 文案：规则卡片、规则逻辑里引用的 key，在「全局语言文件 ∪ 本页懒注册的消息文件」里中英文都要有 ----
function getNestedValue(source: Record<string, unknown>, path: string): unknown {
  return path.split('.').reduce<unknown>(
    (current, part) => (current && typeof current === 'object' ? (current as Record<string, unknown>)[part] : undefined),
    source,
  )
}
const localeKeys = [...new Set(
  ['WpfUpdateRulesCard.tsx', 'ruleLogic.ts', 'index.tsx']
    .map((fileName) => readFileSync(resolve(process.cwd(), 'src/pages/System/WpfVersions', fileName), 'utf8'))
    .flatMap((source) => [...source.matchAll(/'(system\.wpfVersions\.[A-Za-z0-9.]+)'/g)].map((match) => match[1])),
)].sort()
assertTruthy(localeKeys.some((key) => key.startsWith('system.wpfVersions.rules.')), '应该收集到推送规则的文案 key')
for (const localeName of ['en', 'zh'] as const) {
  const locale = JSON.parse(
    readFileSync(resolve(process.cwd(), `src/i18n/locales/${localeName}.json`), 'utf8'),
  ) as Record<string, unknown>
  const pageMessages = JSON.parse(readFileSync(
    resolve(process.cwd(), `src/pages/System/WpfVersions/wpfVersionsMessages.${localeName}.json`),
    'utf8',
  )) as Record<string, unknown>
  for (const key of localeKeys) {
    assertTruthy(
      typeof (getNestedValue(locale, key) ?? getNestedValue(pageMessages, key)) === 'string',
      `${localeName} 文案缺少 ${key}`,
    )
  }
  // 规则文案不能回到全局语言文件里：那两份文件打进首屏包，预算只剩一两百字节。
  assertTruthy(
    getNestedValue(locale, 'system.wpfVersions.rules') === undefined,
    `${localeName} 全局语言文件不应包含推送规则文案`,
  )
}

// ---- 接口封装：路径、请求体、错误明细 ----
const originalFetch = globalThis.fetch
const calls: Array<{ url: string; method?: string; body?: unknown }> = []
let nextResponse: unknown = { success: true, data: {} }
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  calls.push({
    url: String(input),
    method: init?.method,
    body: init?.body ? JSON.parse(String(init.body)) : undefined,
  })
  return new Response(JSON.stringify(nextResponse), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}) as typeof fetch

try {
  nextResponse = {
    success: true,
    data: {
      rules: [{
        id: 'rule-1',
        channel: 'production',
        name: 'Brisbane 试点',
        targetVersion: '1.2.0',
        minimumSupportedVersion: '1.0.0',
        forceUpdate: true,
        targetScope: 'Stores',
        targetStoreGuids: ['store-bri', 'store-bri'],
        targetStoreSummaries: [{ storeGuid: 'store-bri', storeCode: 'BRI', storeName: 'Brisbane', authCode: 'leak' }],
        stats: { total: 3, latest: 1, behind: 1, ahead: 0, unreported: 1 },
      }],
      defaultPolicyStats: { total: 20, latest: 18, behind: 2, ahead: 0, unreported: 0 },
      notTargetedCount: 2,
    },
  }
  const list = await getWpfUpdateRules(' Production ')
  assertTruthy(calls[0]?.url.includes('/api/wpf-app-releases/rules?channel=production'), '规则列表按渠道查询')
  assertEqual(list.rules[0]?.targetScope, 'stores', '范围统一成小写')
  assertDeepEqual(list.rules[0]?.targetStoreGuids, ['store-bri'], '分店 GUID 去重')
  assertEqual(JSON.stringify(list).includes('leak'), false, '只挑选约定的展示字段')
  assertEqual(list.rules[0]?.stats?.unreported, 1, '保留命中统计')
  assertEqual(list.defaultPolicyStats?.total, 20, '保留默认策略的命中统计')
  assertEqual(list.notTargetedCount, 2, '保留没被覆盖的机器数')

  nextResponse = { success: true, data: { id: 'rule-2', name: '新规则', targetScope: 'devices' } }
  const request = buildWpfRuleRequest({ ...draft, targetScope: 'devices', targetDeviceRegistrationIds: [9, 3, 9] }, false)
  const created = await saveWpfUpdateRule('production', null, request)
  assertEqual(created.id, 'rule-2', '保存后返回规则')
  assertEqual(calls[1]?.method, 'POST', '新增用 POST')
  assertTruthy(calls[1]?.url.endsWith('/api/wpf-app-releases/rules/production'), '新增路径只带渠道')
  assertDeepEqual(
    calls[1]?.body,
    {
      name: 'Brisbane 试点',
      targetVersion: '1.2.0',
      minimumSupportedVersion: '1.0.0',
      forceUpdate: true,
      targetScope: 'devices',
      targetStoreGuids: [],
      targetDeviceRegistrationIds: [3, 9],
      downgradeConfirmed: false,
    },
    '机器 ID 去重排序，另一类目标不提交',
  )

  await saveWpfUpdateRule('production', 'rule-2', request)
  assertEqual(calls[2]?.method, 'PUT', '修改用 PUT')
  assertTruthy(calls[2]?.url.endsWith('/api/wpf-app-releases/rules/production/rule-2'), '修改路径带规则 ID')

  await deleteWpfUpdateRule('preview', 'rule-2', true)
  assertEqual(calls[3]?.method, 'DELETE', '删除用 DELETE')
  assertTruthy(
    calls[3]?.url.includes('/api/wpf-app-releases/rules/preview/rule-2?downgradeConfirmed=true'),
    '删除时把降级确认带在查询参数里',
  )

  nextResponse = {
    success: true,
    data: {
      upgradeCount: 1,
      downgradeCount: 1,
      items: [
        { deviceRegistrationId: 7, systemDeviceNumber: 'POS-1', change: 'downgrade', beforeSource: 'default', afterSource: 'rule' },
        { deviceRegistrationId: 0, change: 'upgrade' },
      ],
    },
  }
  const impact = await previewWpfUpdateRuleImpact('production', { action: 'delete', ruleId: 'rule-2' })
  assertTruthy(calls[4]?.url.endsWith('/api/wpf-app-releases/rules/production/preview'), '预览走单独的只读接口')
  assertDeepEqual(calls[4]?.body, { action: 'delete', ruleId: 'rule-2' }, '删除预览只带规则 ID')
  assertEqual(impact.items.length, 1, '没有设备注册 ID 的行丢弃')
  assertEqual(impact.items[0]?.change, 'downgrade', '保留升降级结果')
  assertEqual(impact.unreportedCount, 0, '缺的计数补 0')

  // 需要确认降级：错误里带上后端这次算出的名单
  nextResponse = {
    success: false,
    errorCode: 'WPF_RULE_DOWNGRADE_CONFIRMATION_REQUIRED',
    message: 'Downgrade confirmation is required.',
    details: { downgradeCount: 2, items: [{ deviceRegistrationId: 7, change: 'downgrade' }] },
  }
  let downgradeError: unknown
  try {
    await saveWpfUpdateRule('production', null, request)
  } catch (error) {
    downgradeError = error
  }
  assertTruthy(downgradeError instanceof WpfUpdateRuleError, '业务失败转成带明细的错误')
  assertEqual((downgradeError as WpfUpdateRuleError).code, 'WPF_RULE_DOWNGRADE_CONFIRMATION_REQUIRED', '保留错误码')
  assertEqual((downgradeError as WpfUpdateRuleError).impact?.downgradeCount, 2, '带上会降级的机器数')

  // 范围冲突：错误里带上冲突的目标和所在规则
  nextResponse = {
    success: false,
    code: 'WPF_RULE_TARGET_CONFLICT',
    message: 'conflict',
    details: [{ storeGuid: 'store-bri', ruleId: 'rule-1', ruleName: 'Brisbane 试点' }],
  }
  let conflictError: unknown
  try {
    await saveWpfUpdateRule('production', null, request)
  } catch (error) {
    conflictError = error
  }
  assertDeepEqual(
    (conflictError as WpfUpdateRuleError).conflicts,
    [{ storeGuid: 'store-bri', deviceRegistrationId: null, ruleId: 'rule-1', ruleName: 'Brisbane 试点' }],
    '带上冲突的分店和所在规则',
  )
  assertEqual((conflictError as WpfUpdateRuleError).impact, null, '范围冲突不带影响名单')
} finally {
  globalThis.fetch = originalFetch
}

console.log('WpfVersions ruleLogic.test: ok')

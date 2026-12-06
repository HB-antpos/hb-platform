import {
  DEVICE_AGENT_BATTERY_THRESHOLD_KEYS,
  createDefaultDeviceAgentBatteryPolicy,
  createDefaultDeviceAgentFindDevicePhotoPolicy,
  createDefaultDeviceAgentKioskPolicy,
  createDefaultDeviceAgentLostNotice,
} from '../../../services/deviceAgentService'
import type { DeviceAgentDevice, DeviceAgentPolicyDocument } from '../../../types/deviceAgent'
import deviceAgentMessagesEn from './deviceAgentMessages.en.json'
import deviceAgentMessagesZh from './deviceAgentMessages.zh.json'
import { buildDeviceAgentPolicyDocument, validateDeviceAgentPolicyDocument } from './logic'
import {
  DEVICE_AGENT_POLICY_CATEGORIES,
  DEVICE_AGENT_POLICY_CATEGORY_GROUPS,
  countDeviceAgentPolicyIssuesByCategory,
  diffDeviceAgentPolicyDocuments,
  diffDeviceAgentPolicyList,
  formatDeviceAgentPolicyChangeLabel,
  formatDeviceAgentPolicyChangeValue,
  formatDeviceAgentPolicyChangesText,
  getDeviceAgentAddedStoreCodes,
  getDeviceAgentPolicyChangedCategories,
  getDeviceAgentPolicyFieldCategory,
  getDeviceAgentKioskOverrideCounts,
  getDeviceAgentScopeCoverage,
  isNewerDeviceAgentPolicyVersion,
  sortDeviceAgentPolicyCategories,
  type DeviceAgentPolicyChange,
} from './policyLayoutLogic'

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message)
  }
}

function assertEqual<T>(actual: T, expected: T, message: string) {
  const a = JSON.stringify(actual)
  const e = JSON.stringify(expected)
  if (a !== e) {
    throw new Error(`${message}: expected ${e}, got ${a}`)
  }
}

type Messages = Record<string, unknown>
function lookup(messages: Messages, key: string): unknown {
  let node: unknown = messages
  for (const segment of key.split('.')) {
    if (!node || typeof node !== 'object') {
      return undefined
    }
    node = (node as Record<string, unknown>)[segment]
  }
  return node
}
const zh = deviceAgentMessagesZh as Messages
const en = deviceAgentMessagesEn as Messages
// 测试里的翻译：返回中文文案并替换插值，没有的键原样返回（便于断言缺键）。
const t = (key: string, options: Record<string, unknown> = {}) => {
  const value = lookup(zh, key)
  if (typeof value !== 'string') {
    return key
  }
  return value.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(options[name] ?? ''))
}

function policyDocument(overrides: Partial<DeviceAgentPolicyDocument> = {}): DeviceAgentPolicyDocument {
  return buildDeviceAgentPolicyDocument({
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
    agent: { enabled: true, allStores: false, storeCodes: ['1042'] },
    systemUpdate: { type: 'none', startMinutes: null, endMinutes: null },
    restrictions: ['no_factory_reset', 'no_safe_boot'],
    screen: { keyguardDisabled: true, stayOnWhilePluggedIn: false },
    kiosk: { ...createDefaultDeviceAgentKioskPolicy(), enabled: true, storeCodes: ['1042'] },
    findDevice: { enabled: true, allStores: true, storeCodes: [], photo: createDefaultDeviceAgentFindDevicePhotoPolicy(), lostNotice: createDefaultDeviceAgentLostNotice() },
    battery: createDefaultDeviceAgentBatteryPolicy(),
    ...overrides,
  })
}

function device(storeCode: string, revoked = false): DeviceAgentDevice {
  return { deviceId: `${storeCode}-${Math.random()}`, storeCode, revokedAtUtc: revoked ? '2026-12-01T00:00:00Z' : null } as DeviceAgentDevice
}

// ---------- 分类与分组 ----------
assertEqual(DEVICE_AGENT_POLICY_CATEGORIES.length, 7, '七个分类')
assertEqual(new Set(DEVICE_AGENT_POLICY_CATEGORIES).size, 7, '分类不重复')
assertEqual(
  DEVICE_AGENT_POLICY_CATEGORY_GROUPS.map((group) => group.key),
  ['apps', 'control', 'monitor'],
  '导航分组：应用安装与升级 / 管控 / 监控与找回',
)
assertEqual(getDeviceAgentPolicyFieldCategory(['cashier', 'upgradeWindow', 'endMinutes']), 'cashier', '收银时间段归收银')
assertEqual(getDeviceAgentPolicyFieldCategory(['kiosk', 'browser', 'allowedUrls']), 'kiosk', '锁机高级里的字段归锁机')
// 关键：使用限制放在「屏幕与系统」（用户 12-06 定）。
assertEqual(getDeviceAgentPolicyFieldCategory(['restrictions']), 'system', '使用限制归屏幕与系统')
assertEqual(getDeviceAgentPolicyFieldCategory(['screen', 'keyguardDisabled']), 'system', '屏幕归屏幕与系统')
assertEqual(getDeviceAgentPolicyFieldCategory(['systemUpdate', 'startMinutes']), 'system', '系统更新归屏幕与系统')
assertEqual(getDeviceAgentPolicyFieldCategory(['findDevice', 'photo', 'storeCodes']), 'findDevice', '远程拍照归查找设备')
assertEqual(getDeviceAgentPolicyFieldCategory(['battery', 'thresholds', 'overheatC']), 'battery', '电池阈值归电池')
assertEqual(
  sortDeviceAgentPolicyCategories(['battery', 'kiosk', 'cashier', 'kiosk']),
  ['cashier', 'kiosk', 'battery'],
  '分类按导航顺序排、去重',
)

// ---------- 校验问题按分类计数：跨三类的问题各归各的 ----------
{
  const document = policyDocument({
    cashier: { ...policyDocument().cashier, enabled: true, targetVersionCode: null, pilotVersionCode: null },
    restrictions: [],
    findDevice: { enabled: true, allStores: false, storeCodes: [], photo: createDefaultDeviceAgentFindDevicePhotoPolicy(), lostNotice: createDefaultDeviceAgentLostNotice() },
  })
  const counts = countDeviceAgentPolicyIssuesByCategory(validateDeviceAgentPolicyDocument(document))
  assert((counts.get('cashier') ?? 0) >= 1, '收银没填版本号算收银的问题')
  assert((counts.get('system') ?? 0) >= 1, '锁机必选的限制项没勾，问题挂在使用限制上，算屏幕与系统')
  assertEqual(counts.get('findDevice'), 1, '查找设备范围没选算查找设备的问题')
  assertEqual(counts.get('battery'), undefined, '电池没问题不计数')
}

// ---------- 覆盖范围 ----------
{
  const devices = [device('1042'), device('1042'), device('1013'), device('1013', true), device('2015'), device('')]
  assertEqual(
    getDeviceAgentScopeCoverage({ allStores: true, storeCodes: ['9999'] }, devices),
    { stores: 3, tablets: 5 },
    '全部受管平板：门店数按有平板的门店算，已吊销的平板不算，名单不看',
  )
  assertEqual(
    getDeviceAgentScopeCoverage({ allStores: false, storeCodes: ['1042', '1013', '3001'] }, devices),
    { stores: 3, tablets: 3 },
    '指定门店：门店数 = 选了几家（没有平板的门店也算），平板只数没吊销的',
  )
  assertEqual(
    getDeviceAgentScopeCoverage({ allStores: false, storeCodes: [' 1042 ', '1042'] }, devices).stores,
    1,
    '门店号去空白、去重',
  )
  assertEqual(getDeviceAgentScopeCoverage({ allStores: false, storeCodes: [] }, devices), { stores: 0, tablets: 0 }, '没选门店就是 0')
}

// ---------- 锁机覆盖行的本机单独设置（#1645） ----------
{
  const override = (storeCode: string, mode: 'follow' | 'lock' | 'unlock', revoked = false) =>
    ({ ...device(storeCode, revoked), kioskOverride: mode }) as DeviceAgentDevice
  const devices = [
    override('1042', 'unlock'),
    override('1042', 'follow'),
    override('1013', 'lock'),
    override('2015', 'lock'),
    override('2015', 'lock', true),
    override('2015', 'unlock'),
  ]
  assertEqual(
    getDeviceAgentKioskOverrideCounts({ allStores: false, storeCodes: [] }, devices),
    { forcedLockOutside: 2, forcedUnlockInside: 0 },
    '名单留空：强制锁机的照样会锁，已吊销的不算',
  )
  assertEqual(
    getDeviceAgentKioskOverrideCounts({ allStores: false, storeCodes: [' 1042', '1013'] }, devices),
    { forcedLockOutside: 1, forcedUnlockInside: 1 },
    '指定门店：范围内的强制锁机不另算，范围内的强制不锁算；门店号去空白',
  )
  assertEqual(
    getDeviceAgentKioskOverrideCounts({ allStores: true, storeCodes: [] }, devices),
    { forcedLockOutside: 0, forcedUnlockInside: 2 },
    '全部受管平板：没有范围外，强制不锁的都算',
  )
  assertEqual(
    getDeviceAgentKioskOverrideCounts({ allStores: false, storeCodes: ['1042'] }, [device('3001'), device('1042')]),
    { forcedLockOutside: 0, forcedUnlockInside: 0 },
    '旧接口没有本机设置字段：按跟随策略算',
  )
}

// ---------- 门店下拉里标「新增」 ----------
assertEqual(
  [...getDeviceAgentAddedStoreCodes({ allStores: false, storeCodes: ['ab01'] }, ['AB01', '1013'])],
  ['1013'],
  '已保存名单里没有的才标新增（不分大小写）',
)
assertEqual([...getDeviceAgentAddedStoreCodes({ allStores: true, storeCodes: [] }, ['1013'])], [], '原来是全部受管平板时不标')
assertEqual([...getDeviceAgentAddedStoreCodes(undefined, ['1013'])], ['1013'], '旧版主后台没有这一节：选了的都算新增')

// ---------- 改动摘要 ----------
{
  const base = policyDocument()
  assertEqual(diffDeviceAgentPolicyDocuments(base, policyDocument()), [], '内容一样没有改动')

  const kioskWider = policyDocument({ kiosk: { ...base.kiosk, storeCodes: ['1042', '1013'] } })
  const kioskChanges = diffDeviceAgentPolicyDocuments(base, kioskWider)
  assertEqual(kioskChanges.map((change) => change.key), ['kiosk.scope'], '锁机多一家门店只算一处「锁这些门店」')
  assertEqual(kioskChanges[0].field, ['kiosk', 'allStores'], '点「去修改」跳到范围二选一')
  assertEqual(getDeviceAgentPolicyChangedCategories(kioskChanges), ['kiosk'], '改动分类是锁机')

  // 选了「全部」后隐藏的名单还留着；名单再变也不算改动（全部时名单不起作用）。
  const allA = policyDocument({ agent: { enabled: true, allStores: true, storeCodes: ['1042'] } })
  const allB = policyDocument({ agent: { enabled: true, allStores: true, storeCodes: ['1013'] } })
  assertEqual(diffDeviceAgentPolicyDocuments(allA, allB), [], '全部受管平板时，隐藏名单的变化不进摘要')
  const toAll = diffDeviceAgentPolicyDocuments(base, allA)
  assertEqual(toAll.map((change) => change.key), ['agent.scope'], '改成全部受管平板算一处')
  assertEqual(formatDeviceAgentPolicyChangeValue(toAll[0].after, t), '全部受管平板', '范围「全部」显示成全部受管平板')

  // 勾选先后不同不算改动（保存时按固定顺序收尾）。
  const uiA = policyDocument({ kiosk: { ...base.kiosk, systemUi: ['home', 'overview'] } })
  const uiB = policyDocument({ kiosk: { ...base.kiosk, systemUi: ['overview', 'home'] } })
  assertEqual(diffDeviceAgentPolicyDocuments(uiA, uiB), [], '保留的系统界面勾选顺序不同不算改动')

  // 时间段：关 → 开（22:00–06:00），显示成时间段；关着显示「不限时段」。
  const windowed = policyDocument({
    cashier: { ...base.cashier, upgradeWindow: { enabled: true, startMinutes: 22 * 60, endMinutes: 6 * 60 } },
  })
  const windowChange = diffDeviceAgentPolicyDocuments(base, windowed)
  assertEqual(windowChange.map((change) => change.key), ['cashier.upgradeWindow'], '升级时间段算一处')
  assertEqual(formatDeviceAgentPolicyChangeValue(windowChange[0].before, t), '不限时段', '时间段关着显示不限时段')
  assertEqual(formatDeviceAgentPolicyChangeValue(windowChange[0].after, t), '22:00–06:00', '时间段显示起止')

  // 电池阈值：带单位；项目名带「判定阈值」前缀。
  const hotter = policyDocument({
    battery: { ...base.battery, thresholds: { ...base.battery.thresholds, overheatC: (base.battery.thresholds.overheatC ?? 0) + 2 } },
  })
  const thresholdChange = diffDeviceAgentPolicyDocuments(base, hotter)
  assertEqual(thresholdChange.map((change) => change.key), ['battery.thresholds.overheatC'], '只改一项阈值')
  assertEqual(
    formatDeviceAgentPolicyChangeValue(thresholdChange[0].after, t),
    `${(base.battery.thresholds.overheatC ?? 0) + 2} ℃`,
    '阈值显示带单位',
  )
  assertEqual(formatDeviceAgentPolicyChangeLabel(thresholdChange[0], t), '判定阈值 · 告警：温度 ≥', '阈值项目名带前缀')

  // 远程拍照：开关与范围各一处，范围的项目名带「远程拍照」前缀。
  const photoOn = policyDocument({
    findDevice: { ...base.findDevice, photo: { enabled: true, allStores: false, storeCodes: ['1042'], noticeAfterCapture: true } },
  })
  const photoChanges = diffDeviceAgentPolicyDocuments(base, photoOn)
  assertEqual(photoChanges.map((change) => change.key), ['findDevice.photo.enabled', 'findDevice.photo.scope'], '拍照开关和范围各一处')
  assertEqual(formatDeviceAgentPolicyChangeLabel(photoChanges[1], t), '远程拍照 · 这些门店的平板', '拍照范围带前缀')
  assertEqual(formatDeviceAgentPolicyChangeValue(photoChanges[0].before, t), '关', '开关显示开 / 关')

  // 丢失提示：标题、留言、电话各一处，前缀写清是哪一套。
  const noticeChanges = diffDeviceAgentPolicyDocuments(base, policyDocument({
    findDevice: {
      ...base.findDevice,
      lostNotice: { ...base.findDevice.lostNotice, contactPhone: '1300 123 456', notReturned: { ...base.findDevice.lostNotice.notReturned, titleZh: '请归还' } },
    },
  }))
  assertEqual(
    noticeChanges.map((change) => `${formatDeviceAgentPolicyChangeLabel(change, t)}：${formatDeviceAgentPolicyChangeValue(change.before, t)} → ${formatDeviceAgentPolicyChangeValue(change.after, t)}`),
    ['平板丢失时显示什么 · 默认联系电话：— → 1300 123 456', '员工未归还 · 中文标题：请联系我们 → 请归还'],
    '丢失提示的改动写清是哪一项',
  )

  // 复制改动清单：一行一项，门店带名称。
  const text = formatDeviceAgentPolicyChangesText(kioskChanges, t, (code) => (code === '1013' ? '1013 / Kotara' : code))
  assertEqual(text, '锁机 · 锁这些门店：1042 → 1042、1013 / Kotara', '复制的文字格式')
}

// ---------- 每一项都能被识别，且项目名、前缀、单位、选项文案中英文都有 ----------
{
  const base = policyDocument()
  const everything = policyDocument({
    cashier: {
      enabled: false,
      targetVersionCode: 30,
      pilotVersionCode: 31,
      pilotStoreCodes: ['1013'],
      blockUninstall: false,
      runtimePermissions: [],
      upgradeWindow: { enabled: true, startMinutes: 60, endMinutes: 180 },
    },
    rustdesk: { enabled: false, blockUninstall: false, reinstallIfForeignInstaller: true, pilotStoreCodes: ['1013'], upgradeWindow: { enabled: true, startMinutes: 60, endMinutes: 180 } },
    agent: { enabled: false, allStores: true, storeCodes: [] },
    systemUpdate: { type: 'windowed', startMinutes: 60, endMinutes: 120 },
    restrictions: ['no_add_user'],
    screen: { keyguardDisabled: false, stayOnWhilePluggedIn: true },
    kiosk: {
      ...base.kiosk,
      enabled: false,
      allStores: true,
      settingsAccess: base.kiosk.settingsAccess === 'full' ? 'none' : 'full',
      systemUi: ['systemInfo'],
      autoLaunchCashier: !base.kiosk.autoLaunchCashier,
      enrollGraceMinutes: (base.kiosk.enrollGraceMinutes ?? 0) + 5,
      blockDebugging: !base.kiosk.blockDebugging,
      browser: { enabled: !base.kiosk.browser.enabled, packageName: 'org.example.browser', startUrl: 'https://example.com', allowedUrls: ['example.com'] },
      extraPackages: ['org.example.extra'],
      maintenancePackages: ['org.example.maintenance'],
    },
    findDevice: {
      enabled: false,
      allStores: false,
      storeCodes: ['1042'],
      photo: { enabled: true, allStores: true, storeCodes: [], noticeAfterCapture: false },
      lostNotice: {
        contactPhone: '1300 123 456',
        lost: { titleEn: 'A', titleZh: '甲', message: 'A 甲' },
        notReturned: { titleEn: 'B', titleZh: '乙', message: 'B 乙' },
      },
    },
    battery: {
      sampleIntervalMinutes: (base.battery.sampleIntervalMinutes ?? 0) + 1,
      notify: { enabled: !base.battery.notify.enabled },
      thresholds: Object.fromEntries(
        DEVICE_AGENT_BATTERY_THRESHOLD_KEYS.map((key) => [key, (base.battery.thresholds[key] ?? 0) + 1]),
      ) as unknown as DeviceAgentPolicyDocument['battery']['thresholds'],
    },
  })
  const changes = diffDeviceAgentPolicyDocuments(base, everything)
  assertEqual(changes.length, 46 + DEVICE_AGENT_BATTERY_THRESHOLD_KEYS.length, '每一项改动都被识别（46 项 + 每项阈值各一处）')
  assertEqual(
    getDeviceAgentPolicyChangedCategories(changes),
    DEVICE_AGENT_POLICY_CATEGORIES,
    '七个分类都有改动',
  )
  const optionKeys = (change: DeviceAgentPolicyChange) => [change.before, change.after].flatMap((value) => {
    if (value.kind === 'option') {
      return [`${value.labelPrefix}.${value.value}`]
    }
    if (value.kind === 'options') {
      return value.items.map((item) => `${value.labelPrefix}.${item}`)
    }
    if (value.kind === 'number' && value.unitKey) {
      return [value.unitKey]
    }
    return []
  })
  for (const change of changes) {
    for (const key of [change.labelKey, change.labelPrefixKey, ...optionKeys(change)].filter((item): item is string => Boolean(item))) {
      assert(typeof lookup(zh, key) === 'string', `中文缺少文案键 ${key}（${change.key}）`)
      assert(typeof lookup(en, key) === 'string', `英文缺少文案键 ${key}（${change.key}）`)
    }
    // 每格都能写成文字（复制清单用），不会抛错、不会是空串。
    assert(formatDeviceAgentPolicyChangeValue(change.before, t).length > 0, `${change.key} 原来的值写不出来`)
    assert(formatDeviceAgentPolicyChangeValue(change.after, t).length > 0, `${change.key} 改成的值写不出来`)
  }
}

// ---------- 名单类改动 ----------
assertEqual(
  diffDeviceAgentPolicyList(['1042', 'ab01'], ['AB01', '1013']),
  { added: ['1013'], removed: ['1042'], kept: ['AB01'] },
  '名单增删不分大小写，没变的保留改后写法',
)

// ---------- 版本号：只认更大的 ----------
assert(isNewerDeviceAgentPolicyVersion(16, 15), '16 比 15 新')
assert(!isNewerDeviceAgentPolicyVersion(15, 15), '同一版不算新')
assert(!isNewerDeviceAgentPolicyVersion(14, 15), '轮询晚回来的旧版本不算新')

// ---------- 页面上按分类、分组拼出来的文案键 ----------
const dynamicKeys = [
  ...DEVICE_AGENT_POLICY_CATEGORIES.map((category) => `deviceAgent.policy.categories.${category}`),
  ...DEVICE_AGENT_POLICY_CATEGORY_GROUPS.map((group) => `deviceAgent.policy.categoryGroups.${group.key}`),
  'deviceAgent.policy.changes.values.on',
  'deviceAgent.policy.changes.values.off',
  'deviceAgent.policy.changes.values.none',
  'deviceAgent.policy.changes.values.separator',
  'deviceAgent.policy.changes.values.anyTime',
  'deviceAgent.policy.changes.systemUpdateWindow',
]
for (const key of dynamicKeys) {
  assert(typeof lookup(zh, key) === 'string', `中文缺少文案键 ${key}`)
  assert(typeof lookup(en, key) === 'string', `英文缺少文案键 ${key}`)
}

console.log('deviceAgent policyLayoutLogic.test: ok')

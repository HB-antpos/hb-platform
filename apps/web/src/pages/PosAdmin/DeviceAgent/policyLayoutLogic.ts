import { DEVICE_AGENT_BATTERY_THRESHOLD_KEYS } from '../../../services/deviceAgentService'
import type { DeviceAgentDevice, DeviceAgentPolicyDocument } from '../../../types/deviceAgent'
import { DEVICE_AGENT_BATTERY_THRESHOLD_UNITS } from './batteryPolicyLogic'
import {
  DEVICE_AGENT_KIOSK_SYSTEM_UI,
  DEVICE_AGENT_RESTRICTIONS,
  formatDeviceAgentMinutes,
  type DeviceAgentPolicyIssue,
} from './logic'
import { DEVICE_AGENT_LOST_NOTICE_KINDS } from './lostNoticeLogic'

/**
 * 策略页按分类分页显示（左侧分类导航 + 右侧只显示一类）。整份策略仍是同一个表单、同一个版本号，
 * 分类只是界面上的分组：没显示的分类照样挂在表单上，切分类不丢修改，保存时整份一起校验、一起提交。
 */
export type DeviceAgentPolicyCategory = 'cashier' | 'rustdesk' | 'agent' | 'kiosk' | 'system' | 'findDevice' | 'battery'

export type DeviceAgentPolicyCategoryGroup = 'apps' | 'control' | 'monitor'

/** 导航里的分组与顺序：应用安装与升级 / 管控 / 监控与找回。 */
export const DEVICE_AGENT_POLICY_CATEGORY_GROUPS: { key: DeviceAgentPolicyCategoryGroup; categories: DeviceAgentPolicyCategory[] }[] = [
  { key: 'apps', categories: ['cashier', 'rustdesk', 'agent'] },
  { key: 'control', categories: ['kiosk', 'system'] },
  { key: 'monitor', categories: ['findDevice', 'battery'] },
]

export const DEVICE_AGENT_POLICY_CATEGORIES: DeviceAgentPolicyCategory[] = DEVICE_AGENT_POLICY_CATEGORY_GROUPS
  .flatMap((group) => group.categories)

/** 表单字段路径属于哪一类：屏幕、系统更新、使用限制三节合成「屏幕与系统」，其余按策略正文的一级节名。 */
export function getDeviceAgentPolicyFieldCategory(field: readonly (string | number)[]): DeviceAgentPolicyCategory {
  switch (field[0]) {
    case 'cashier':
    case 'rustdesk':
    case 'agent':
    case 'kiosk':
    case 'findDevice':
    case 'battery':
      return field[0]
    default:
      // screen / systemUpdate / restrictions
      return 'system'
  }
}

/** 校验问题按分类计数：导航上标红色数字，保存栏上列出要先处理的分类。 */
export function countDeviceAgentPolicyIssuesByCategory(issues: readonly Pick<DeviceAgentPolicyIssue, 'field'>[]) {
  const counts = new Map<DeviceAgentPolicyCategory, number>()
  for (const issue of issues) {
    const category = getDeviceAgentPolicyFieldCategory(issue.field)
    counts.set(category, (counts.get(category) ?? 0) + 1)
  }
  return counts
}

/** 按导航顺序排好的分类（去重），用于「未保存 3 处：锁机、查找设备」这类摘要。 */
export function sortDeviceAgentPolicyCategories(categories: Iterable<DeviceAgentPolicyCategory>) {
  const set = new Set(categories)
  return DEVICE_AGENT_POLICY_CATEGORIES.filter((category) => set.has(category))
}

// ---------- 覆盖范围 ----------

export interface DeviceAgentScopeCoverage {
  stores: number
  tablets: number
}

const normalizeStoreCode = (code: string | null | undefined) => (code ?? '').trim().toUpperCase()

/**
 * 「生效范围」控件下面那行「覆盖 N 家门店 · N 台受管平板」：按受管平板列表数，已吊销的不算。
 * 全部受管平板时，门店数 = 有受管平板的门店数；指定门店时，门店数 = 选了几家（不管店里有没有平板）。
 */
export function getDeviceAgentScopeCoverage(
  scope: { allStores: boolean; storeCodes: readonly string[] },
  devices: readonly DeviceAgentDevice[],
): DeviceAgentScopeCoverage {
  const active = devices.filter((device) => !device.revokedAtUtc)
  if (scope.allStores) {
    const stores = new Set(active.map((device) => normalizeStoreCode(device.storeCode)).filter(Boolean))
    return { stores: stores.size, tablets: active.length }
  }
  const selected = new Set(scope.storeCodes.map(normalizeStoreCode).filter(Boolean))
  return {
    stores: selected.size,
    tablets: active.filter((device) => selected.has(normalizeStoreCode(device.storeCode))).length,
  }
}

/** 锁机范围以外的「本机单独设置」：平板详情里设成强制锁机 / 强制不锁的台数（已吊销的不算）。 */
export interface DeviceAgentKioskOverrideCounts {
  /** 不在锁机范围里、但设成「强制锁机」的平板：总开关打开后照样会锁。 */
  forcedLockOutside: number
  /** 在锁机范围里、但设成「强制不锁」的平板：不会锁。 */
  forcedUnlockInside: number
}

/**
 * 锁机「生效范围」覆盖行下面的补充说明（#1645 本机锁机设置）：覆盖行只按门店算，
 * 这里另外数出范围外强制锁机、范围内强制不锁的平板，免得名单留空时看到「0 台」以为一台都不锁。
 * 判断规则与服务端一致：强制锁机不看门店；强制不锁不看门店；其余跟随门店范围。门店号不分大小写。
 */
export function getDeviceAgentKioskOverrideCounts(
  scope: { allStores: boolean; storeCodes: readonly string[] },
  devices: readonly DeviceAgentDevice[],
): DeviceAgentKioskOverrideCounts {
  const selected = new Set(scope.storeCodes.map(normalizeStoreCode).filter(Boolean))
  const inScope = (device: DeviceAgentDevice) => scope.allStores || selected.has(normalizeStoreCode(device.storeCode))
  let forcedLockOutside = 0
  let forcedUnlockInside = 0
  for (const device of devices) {
    if (device.revokedAtUtc) {
      continue
    }
    if (device.kioskOverride === 'lock' && !inScope(device)) {
      forcedLockOutside += 1
    } else if (device.kioskOverride === 'unlock' && inScope(device)) {
      forcedUnlockInside += 1
    }
  }
  return { forcedLockOutside, forcedUnlockInside }
}

/**
 * 已保存的门店名单里没有的门店（不分大小写）：门店下拉里标蓝「新增」。已保存的是「全部」时不标（名单只会变小）；
 * 旧版主后台读回来的策略里没有这一节时，按空名单算，选了的都标新增。
 */
export function getDeviceAgentAddedStoreCodes(
  saved: { allStores: boolean; storeCodes: readonly string[] } | undefined,
  current: readonly string[],
) {
  if (saved?.allStores) {
    return new Set<string>()
  }
  const before = new Set((saved?.storeCodes ?? []).map(normalizeStoreCode))
  return new Set(current.filter((code) => !before.has(normalizeStoreCode(code))))
}

// ---------- 改动摘要 ----------

/** 改动摘要里一格的值：按种类决定怎么显示（开关、版本号、门店名单、范围、时间段、选项名单……）。 */
export type DeviceAgentPolicyChangeValue =
  | { kind: 'boolean'; value: boolean }
  | { kind: 'number'; value: number | null; unitKey?: string }
  | { kind: 'text'; value: string }
  /** 取值是固定选项之一：显示时按 labelPrefix + 值 找文案。 */
  | { kind: 'option'; value: string; labelPrefix: string }
  /** 自由填写的名单（权限名、包名、网址）。 */
  | { kind: 'list'; items: string[] }
  /** 固定选项的名单（使用限制、保留的系统界面）：显示时按 labelPrefix + 值 找文案。 */
  | { kind: 'options'; items: string[]; labelPrefix: string }
  /** 门店名单（试点门店）。 */
  | { kind: 'stores'; storeCodes: string[] }
  /** 生效范围：全部受管平板，或指定门店。 */
  | { kind: 'scope'; allStores: boolean; storeCodes: string[] }
  /** 时间段：没打开时显示「不限时段」。 */
  | { kind: 'window'; enabled: boolean; startMinutes: number | null; endMinutes: number | null }

export interface DeviceAgentPolicyChange {
  category: DeviceAgentPolicyCategory
  /** 改动项标识（同一份摘要里唯一），也用作列表 key。 */
  key: string
  /** 项目名的文案键；labelPrefixKey 有值时显示成「前缀 · 项目名」（例如「远程拍照 · 这些门店的平板」）。 */
  labelKey: string
  labelPrefixKey?: string
  /** 点「去修改」时要跳到的输入框。 */
  field: string[]
  before: DeviceAgentPolicyChangeValue
  after: DeviceAgentPolicyChangeValue
}

interface ChangeItem extends Omit<DeviceAgentPolicyChange, 'before' | 'after'> {
  read: (document: DeviceAgentPolicyDocument) => DeviceAgentPolicyChangeValue
}

const P = 'deviceAgent.policy'
const bool = (value: boolean | undefined): DeviceAgentPolicyChangeValue => ({ kind: 'boolean', value: value === true })
const num = (value: number | null | undefined, unitKey?: string): DeviceAgentPolicyChangeValue => ({
  kind: 'number',
  value: typeof value === 'number' ? value : null,
  ...(unitKey ? { unitKey } : {}),
})
const list = (items: readonly string[] | undefined): DeviceAgentPolicyChangeValue => ({ kind: 'list', items: [...(items ?? [])] })
const stores = (items: readonly string[] | undefined): DeviceAgentPolicyChangeValue => ({ kind: 'stores', storeCodes: [...(items ?? [])] })
const scope = (section: { allStores: boolean; storeCodes: string[] } | undefined): DeviceAgentPolicyChangeValue => ({
  kind: 'scope',
  allStores: section?.allStores === true,
  // 「全部」时名单不起作用，摘要里不比较它（免得只改了隐藏的名单也显示成改动）。
  storeCodes: section?.allStores ? [] : [...(section?.storeCodes ?? [])],
})
const timeWindow = (
  enabled: boolean,
  startMinutes: number | null | undefined,
  endMinutes: number | null | undefined,
): DeviceAgentPolicyChangeValue => ({
  kind: 'window',
  enabled,
  startMinutes: enabled ? startMinutes ?? null : null,
  endMinutes: enabled ? endMinutes ?? null : null,
})

/** 摘要里列出的项目，顺序与界面上一致。两份文档都要先经 buildDeviceAgentPolicyDocument 收尾。 */
const CHANGE_ITEMS: ChangeItem[] = [
  // 收银 App
  { category: 'cashier', key: 'cashier.enabled', labelKey: `${P}.cashier.enabled`, field: ['cashier', 'enabled'], read: (d) => bool(d.cashier.enabled) },
  { category: 'cashier', key: 'cashier.targetVersionCode', labelKey: `${P}.cashier.targetVersionCode`, field: ['cashier', 'targetVersionCode'], read: (d) => num(d.cashier.targetVersionCode) },
  { category: 'cashier', key: 'cashier.pilotVersionCode', labelKey: `${P}.cashier.pilotVersionCode`, field: ['cashier', 'pilotVersionCode'], read: (d) => num(d.cashier.pilotVersionCode) },
  { category: 'cashier', key: 'cashier.pilotStoreCodes', labelKey: `${P}.cashier.pilotStoreCodes`, field: ['cashier', 'pilotStoreCodes'], read: (d) => stores(d.cashier.pilotStoreCodes) },
  { category: 'cashier', key: 'cashier.runtimePermissions', labelKey: `${P}.cashier.runtimePermissions`, field: ['cashier', 'runtimePermissions'], read: (d) => list(d.cashier.runtimePermissions) },
  { category: 'cashier', key: 'cashier.blockUninstall', labelKey: `${P}.cashier.blockUninstall`, field: ['cashier', 'blockUninstall'], read: (d) => bool(d.cashier.blockUninstall) },
  {
    category: 'cashier',
    key: 'cashier.upgradeWindow',
    labelKey: `${P}.cashier.upgradeWindowEnabled`,
    field: ['cashier', 'upgradeWindow', 'enabled'],
    read: (d) => timeWindow(d.cashier.upgradeWindow.enabled, d.cashier.upgradeWindow.startMinutes, d.cashier.upgradeWindow.endMinutes),
  },
  // 远程协助（RustDesk）
  { category: 'rustdesk', key: 'rustdesk.enabled', labelKey: `${P}.rustdesk.enabled`, field: ['rustdesk', 'enabled'], read: (d) => bool(d.rustdesk.enabled) },
  { category: 'rustdesk', key: 'rustdesk.blockUninstall', labelKey: `${P}.rustdesk.blockUninstall`, field: ['rustdesk', 'blockUninstall'], read: (d) => bool(d.rustdesk.blockUninstall) },
  {
    category: 'rustdesk',
    key: 'rustdesk.reinstallIfForeignInstaller',
    labelKey: `${P}.rustdesk.reinstallIfForeignInstaller`,
    field: ['rustdesk', 'reinstallIfForeignInstaller'],
    read: (d) => bool(d.rustdesk.reinstallIfForeignInstaller),
  },
  { category: 'rustdesk', key: 'rustdesk.pilotStoreCodes', labelKey: `${P}.rustdesk.pilotStoreCodes`, field: ['rustdesk', 'pilotStoreCodes'], read: (d) => stores(d.rustdesk.pilotStoreCodes) },
  {
    category: 'rustdesk',
    key: 'rustdesk.upgradeWindow',
    labelKey: `${P}.rustdesk.upgradeWindowEnabled`,
    field: ['rustdesk', 'upgradeWindow', 'enabled'],
    read: (d) => timeWindow(d.rustdesk.upgradeWindow.enabled, d.rustdesk.upgradeWindow.startMinutes, d.rustdesk.upgradeWindow.endMinutes),
  },
  // 设备管家升级
  { category: 'agent', key: 'agent.enabled', labelKey: `${P}.agent.enabled`, field: ['agent', 'enabled'], read: (d) => bool(d.agent.enabled) },
  { category: 'agent', key: 'agent.scope', labelKey: `${P}.agent.storeCodes`, field: ['agent', 'allStores'], read: (d) => scope(d.agent) },
  // 锁机
  { category: 'kiosk', key: 'kiosk.enabled', labelKey: `${P}.kiosk.enabled`, field: ['kiosk', 'enabled'], read: (d) => bool(d.kiosk.enabled) },
  { category: 'kiosk', key: 'kiosk.scope', labelKey: `${P}.kiosk.storeCodes`, field: ['kiosk', 'allStores'], read: (d) => scope(d.kiosk) },
  {
    category: 'kiosk',
    key: 'kiosk.settingsAccess',
    labelKey: `${P}.kiosk.settingsAccess`,
    field: ['kiosk', 'settingsAccess'],
    read: (d) => ({ kind: 'option', value: d.kiosk.settingsAccess, labelPrefix: `${P}.kiosk.settingsAccessOptions` }),
  },
  {
    category: 'kiosk',
    key: 'kiosk.systemUi',
    labelKey: `${P}.kiosk.systemUi`,
    field: ['kiosk', 'systemUi'],
    // 按固定顺序比较：勾选先后不同不算改动。
    read: (d) => ({
      kind: 'options',
      items: DEVICE_AGENT_KIOSK_SYSTEM_UI.filter((item) => d.kiosk.systemUi.includes(item)),
      labelPrefix: `${P}.kiosk.systemUiOptions`,
    }),
  },
  { category: 'kiosk', key: 'kiosk.autoLaunchCashier', labelKey: `${P}.kiosk.autoLaunchCashier`, field: ['kiosk', 'autoLaunchCashier'], read: (d) => bool(d.kiosk.autoLaunchCashier) },
  {
    category: 'kiosk',
    key: 'kiosk.enrollGraceMinutes',
    labelKey: `${P}.kiosk.enrollGraceMinutes`,
    field: ['kiosk', 'enrollGraceMinutes'],
    read: (d) => num(d.kiosk.enrollGraceMinutes),
  },
  { category: 'kiosk', key: 'kiosk.blockDebugging', labelKey: `${P}.kiosk.blockDebugging`, field: ['kiosk', 'blockDebugging'], read: (d) => bool(d.kiosk.blockDebugging) },
  { category: 'kiosk', key: 'kiosk.browser.enabled', labelKey: `${P}.kiosk.browserEnabled`, field: ['kiosk', 'browser', 'enabled'], read: (d) => bool(d.kiosk.browser.enabled) },
  {
    category: 'kiosk',
    key: 'kiosk.browser.startUrl',
    labelKey: `${P}.kiosk.startUrl`,
    field: ['kiosk', 'browser', 'startUrl'],
    read: (d) => ({ kind: 'text', value: d.kiosk.browser.startUrl }),
  },
  { category: 'kiosk', key: 'kiosk.browser.allowedUrls', labelKey: `${P}.kiosk.allowedUrls`, field: ['kiosk', 'browser', 'allowedUrls'], read: (d) => list(d.kiosk.browser.allowedUrls) },
  {
    category: 'kiosk',
    key: 'kiosk.browser.packageName',
    labelKey: `${P}.kiosk.browserPackage`,
    field: ['kiosk', 'browser', 'packageName'],
    read: (d) => ({ kind: 'text', value: d.kiosk.browser.packageName }),
  },
  { category: 'kiosk', key: 'kiosk.extraPackages', labelKey: `${P}.kiosk.extraPackages`, field: ['kiosk', 'extraPackages'], read: (d) => list(d.kiosk.extraPackages) },
  { category: 'kiosk', key: 'kiosk.maintenancePackages', labelKey: `${P}.kiosk.maintenancePackages`, field: ['kiosk', 'maintenancePackages'], read: (d) => list(d.kiosk.maintenancePackages) },
  // 屏幕与系统
  { category: 'system', key: 'screen.keyguardDisabled', labelKey: `${P}.screen.keyguardDisabled`, field: ['screen', 'keyguardDisabled'], read: (d) => bool(d.screen.keyguardDisabled) },
  {
    category: 'system',
    key: 'screen.stayOnWhilePluggedIn',
    labelKey: `${P}.screen.stayOnWhilePluggedIn`,
    field: ['screen', 'stayOnWhilePluggedIn'],
    read: (d) => bool(d.screen.stayOnWhilePluggedIn),
  },
  {
    category: 'system',
    key: 'systemUpdate.type',
    labelKey: `${P}.systemUpdate.type`,
    labelPrefixKey: `${P}.systemUpdate.title`,
    field: ['systemUpdate', 'type'],
    read: (d) => ({ kind: 'option', value: d.systemUpdate.type, labelPrefix: `${P}.systemUpdate.types` }),
  },
  {
    category: 'system',
    key: 'systemUpdate.window',
    labelKey: `${P}.changes.systemUpdateWindow`,
    labelPrefixKey: `${P}.systemUpdate.title`,
    field: ['systemUpdate', 'startMinutes'],
    read: (d) => timeWindow(d.systemUpdate.type === 'windowed', d.systemUpdate.startMinutes, d.systemUpdate.endMinutes),
  },
  {
    category: 'system',
    key: 'restrictions',
    labelKey: `${P}.restrictions.title`,
    field: ['restrictions'],
    read: (d) => ({
      kind: 'options',
      items: DEVICE_AGENT_RESTRICTIONS.filter((item) => d.restrictions.includes(item)),
      labelPrefix: `${P}.restrictions.options`,
    }),
  },
  // 查找设备（含远程拍照）
  { category: 'findDevice', key: 'findDevice.enabled', labelKey: `${P}.findDevice.enabled`, field: ['findDevice', 'enabled'], read: (d) => bool(d.findDevice?.enabled) },
  { category: 'findDevice', key: 'findDevice.scope', labelKey: `${P}.findDevice.storeCodes`, field: ['findDevice', 'allStores'], read: (d) => scope(d.findDevice) },
  {
    category: 'findDevice',
    key: 'findDevice.photo.enabled',
    labelKey: `${P}.findDevice.photo.enabled`,
    field: ['findDevice', 'photo', 'enabled'],
    read: (d) => bool(d.findDevice?.photo?.enabled),
  },
  {
    category: 'findDevice',
    key: 'findDevice.photo.scope',
    labelKey: `${P}.findDevice.photo.storeCodes`,
    labelPrefixKey: `${P}.findDevice.photo.title`,
    field: ['findDevice', 'photo', 'allStores'],
    read: (d) => scope(d.findDevice?.photo),
  },
  {
    category: 'findDevice',
    key: 'findDevice.photo.noticeAfterCapture',
    labelKey: `${P}.findDevice.photo.noticeAfterCapture`,
    labelPrefixKey: `${P}.findDevice.photo.title`,
    field: ['findDevice', 'photo', 'noticeAfterCapture'],
    read: (d) => bool(d.findDevice?.photo?.noticeAfterCapture !== false),
  },
  {
    category: 'findDevice',
    key: 'findDevice.lostNotice.contactPhone',
    labelKey: `${P}.findDevice.lostNotice.contactPhone`,
    labelPrefixKey: `${P}.findDevice.lostNotice.title`,
    field: ['findDevice', 'lostNotice', 'contactPhone'],
    read: (d) => ({ kind: 'text', value: d.findDevice?.lostNotice?.contactPhone ?? '' }),
  },
  ...DEVICE_AGENT_LOST_NOTICE_KINDS.flatMap((kind) => (['titleEn', 'titleZh', 'message'] as const).map((key): ChangeItem => ({
    category: 'findDevice',
    key: `findDevice.lostNotice.${kind}.${key}`,
    labelKey: `${P}.findDevice.lostNotice.${key}`,
    labelPrefixKey: `${P}.findDevice.lostNotice.kinds.${kind}`,
    field: ['findDevice', 'lostNotice', kind, key],
    read: (d) => ({ kind: 'text', value: d.findDevice?.lostNotice?.[kind]?.[key] ?? '' }),
  }))),
  // 电池
  {
    category: 'battery',
    key: 'battery.sampleIntervalMinutes',
    labelKey: `${P}.battery.sampleIntervalMinutes`,
    field: ['battery', 'sampleIntervalMinutes'],
    read: (d) => num(d.battery?.sampleIntervalMinutes),
  },
  { category: 'battery', key: 'battery.notify.enabled', labelKey: `${P}.battery.notify.enabled`, field: ['battery', 'notify', 'enabled'], read: (d) => bool(d.battery?.notify?.enabled) },
  ...DEVICE_AGENT_BATTERY_THRESHOLD_KEYS.map((key): ChangeItem => ({
    category: 'battery',
    key: `battery.thresholds.${key}`,
    labelKey: `${P}.battery.thresholds.fields.${key}`,
    labelPrefixKey: `${P}.battery.thresholds.title`,
    field: ['battery', 'thresholds', key],
    read: (d) => num(d.battery?.thresholds?.[key], `${P}.battery.thresholds.units.${DEVICE_AGENT_BATTERY_THRESHOLD_UNITS[key]}`),
  })),
]

/**
 * 两份策略正文之间改了哪些项（按界面顺序）。两份都必须先经 buildDeviceAgentPolicyDocument 收尾，
 * 与「是否改过」（isSameDeviceAgentPolicyDocument）同一口径。保存确认框、「查看改动」、冲突后列出没存上的改动都用它。
 */
export function diffDeviceAgentPolicyDocuments(
  before: DeviceAgentPolicyDocument,
  after: DeviceAgentPolicyDocument,
): DeviceAgentPolicyChange[] {
  const changes: DeviceAgentPolicyChange[] = []
  for (const { read, ...item } of CHANGE_ITEMS) {
    const previous = read(before)
    const next = read(after)
    if (JSON.stringify(previous) !== JSON.stringify(next)) {
      changes.push({ ...item, before: previous, after: next })
    }
  }
  return changes
}

/** 改动按分类计数：导航上亮蓝点、保存栏写「未保存 N 处：锁机、查找设备」。 */
export function getDeviceAgentPolicyChangedCategories(changes: readonly DeviceAgentPolicyChange[]) {
  return sortDeviceAgentPolicyCategories(changes.map((change) => change.category))
}

/** 名单类改动：新加的、去掉的、没变的（新加的保留改后写法，比较不分大小写）。 */
export function diffDeviceAgentPolicyList(before: readonly string[], after: readonly string[]) {
  const beforeSet = new Set(before.map(normalizeStoreCode))
  const afterSet = new Set(after.map(normalizeStoreCode))
  return {
    added: after.filter((item) => !beforeSet.has(normalizeStoreCode(item))),
    removed: before.filter((item) => !afterSet.has(normalizeStoreCode(item))),
    kept: after.filter((item) => beforeSet.has(normalizeStoreCode(item))),
  }
}

export type DeviceAgentPolicyTranslate = (key: string, options?: Record<string, unknown>) => string

/** 一格的值写成纯文字：「复制改动清单」用，表格里非名单类的格子也用它。 */
export function formatDeviceAgentPolicyChangeValue(
  value: DeviceAgentPolicyChangeValue,
  t: DeviceAgentPolicyTranslate,
  formatStore: (code: string) => string = (code) => code,
): string {
  const none = t(`${P}.changes.values.none`)
  const join = (items: string[]) => (items.length > 0 ? items.join(t(`${P}.changes.values.separator`)) : none)
  switch (value.kind) {
    case 'boolean':
      return t(`${P}.changes.values.${value.value ? 'on' : 'off'}`)
    case 'number':
      if (value.value === null) {
        return none
      }
      return value.unitKey ? `${value.value} ${t(value.unitKey)}` : String(value.value)
    case 'text':
      return value.value || none
    case 'option':
      return t(`${value.labelPrefix}.${value.value}`)
    case 'list':
      return join(value.items)
    case 'options':
      return join(value.items.map((item) => t(`${value.labelPrefix}.${item}`)))
    case 'stores':
      return join(value.storeCodes.map(formatStore))
    case 'scope':
      return value.allStores ? t(`${P}.scope.all`) : join(value.storeCodes.map(formatStore))
    case 'window':
      return value.enabled && value.startMinutes !== null && value.endMinutes !== null
        ? `${formatDeviceAgentMinutes(value.startMinutes)}–${formatDeviceAgentMinutes(value.endMinutes)}`
        : value.enabled ? none : t(`${P}.changes.values.anyTime`)
  }
}

/** 项目名：有前缀时写成「远程拍照 · 这些门店的平板」。 */
export function formatDeviceAgentPolicyChangeLabel(change: DeviceAgentPolicyChange, t: DeviceAgentPolicyTranslate) {
  const label = t(change.labelKey)
  return change.labelPrefixKey ? `${t(change.labelPrefixKey)} · ${label}` : label
}

/**
 * 「复制改动清单」的纯文字：一行一项，「分类 · 项目：原来 → 改成」。冲突后页面已载入别人保存的新版，
 * 这份清单是用户重新修改的唯一依据，所以不省略名单内容。
 */
export function formatDeviceAgentPolicyChangesText(
  changes: readonly DeviceAgentPolicyChange[],
  t: DeviceAgentPolicyTranslate,
  formatStore?: (code: string) => string,
) {
  return changes.map((change) => {
    const category = t(`${P}.categories.${change.category}`)
    const before = formatDeviceAgentPolicyChangeValue(change.before, t, formatStore)
    const after = formatDeviceAgentPolicyChangeValue(change.after, t, formatStore)
    return `${category} · ${formatDeviceAgentPolicyChangeLabel(change, t)}：${before} → ${after}`
  }).join('\n')
}

/**
 * 别人保存的新版本号比正在改的底稿新：只有更大的版本号才算（轮询请求可能比刚保存的结果晚回来，
 * 拿到旧版本时不能把表单退回去）。
 */
export function isNewerDeviceAgentPolicyVersion(candidate: number, base: number) {
  return candidate > base
}

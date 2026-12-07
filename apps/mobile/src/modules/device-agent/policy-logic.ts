// 设备管家策略编辑的纯逻辑：改动项表（对比 / 提交正文 / 冲突合并共用）与提交前检查。不依赖 React Native，能在 Node 下测试。
// 检查规则与主后台 DeviceAgentService.NormalizeDocumentAsync、网页端 DeviceAgent/logic.ts 一致；最终仍以主后台为准。
import {
  DEVICE_AGENT_LOST_NOTICE_FIELDS,
  DEVICE_AGENT_LOST_NOTICE_KINDS,
  DEVICE_AGENT_LOST_NOTICE_LIMITS,
  isDeviceAgentLostPhone,
} from "./lost-notice";
import {
  asJsonRecord,
  DEVICE_AGENT_BATTERY_THRESHOLD_GROUPS,
  DEVICE_AGENT_BATTERY_THRESHOLD_KEYS,
  DEVICE_AGENT_BATTERY_THRESHOLD_ORDER,
  DEVICE_AGENT_BATTERY_THRESHOLD_SPECS,
  DEVICE_AGENT_KIOSK_MAX_GRACE_MINUTES,
  DEVICE_AGENT_KIOSK_SYSTEM_UI,
  DEVICE_AGENT_KIOSK_SYSTEM_UI_NEEDS_HOME,
  DEVICE_AGENT_MAX_BATTERY_SAMPLE_INTERVAL_MINUTES,
  DEVICE_AGENT_MAX_SCOPE_STORES,
  DEVICE_AGENT_MIN_UPGRADE_WINDOW_MINUTES,
  DEVICE_AGENT_POLICY_CATEGORIES,
  DEVICE_AGENT_RESTRICTIONS,
  MINUTES_PER_DAY,
  normalizeDeviceAgentPolicyDocument,
} from "./policy-model";
import type {
  DeviceAgentBatteryThresholdKey,
  DeviceAgentBatteryThresholds,
  DeviceAgentPolicy,
  DeviceAgentPolicyCategory,
  DeviceAgentPolicyDocument,
  DeviceAgentRestriction,
  DeviceAgentStoreScope,
  DeviceAgentSwitchedScope,
  DeviceAgentUpgradeWindowPolicy,
  JsonRecord,
} from "./policy-types";

// ───────────────────────── 门店名单 ─────────────────────────

/** 门店号比较不分大小写、不看首尾空格（与主后台一致）。 */
export function normalizePolicyStoreCode(code: string | null | undefined): string {
  return (code ?? "").trim().toUpperCase();
}

function storeSet(codes: readonly string[]): Set<string> {
  return new Set(codes.map(normalizePolicyStoreCode).filter(Boolean));
}

/** 名单改动：新加的、去掉的（保留各自原来的写法）。 */
export function diffPolicyStoreCodes(before: readonly string[], after: readonly string[]): { added: string[]; removed: string[] } {
  const beforeSet = storeSet(before);
  const afterSet = storeSet(after);
  return {
    added: after.filter((code) => !beforeSet.has(normalizePolicyStoreCode(code))),
    removed: before.filter((code) => !afterSet.has(normalizePolicyStoreCode(code))),
  };
}

// ───────────────────────── 改动项表 ─────────────────────────

/** 一项的值：按种类决定怎么显示、怎么比较。 */
export type DeviceAgentPolicyValue =
  | { kind: "boolean"; value: boolean }
  | { kind: "version"; value: number | null }
  | { kind: "number"; value: number; unit: "minutes" | "celsius" | "days" | "percent" | "cycles" }
  | { kind: "text"; value: string }
  | { kind: "option"; value: string; labelPrefix: string }
  | { kind: "options"; items: string[]; labelPrefix: string }
  /** 自由填写的名单（权限名、包名、网址），手机上只读。 */
  | { kind: "list"; items: string[] }
  | { kind: "stores"; storeCodes: string[] }
  | { kind: "scope"; allStores: boolean; storeCodes: string[] }
  | { kind: "window"; enabled: boolean; startMinutes: number | null; endMinutes: number | null }
  | { kind: "systemUpdate"; type: string; startMinutes: number | null; endMinutes: number | null };

interface PolicyItem {
  category: DeviceAgentPolicyCategory;
  /** 唯一标识；显示名的文案键就是 `items.${key}`。 */
  key: string;
  /** 项目名前面再带一级（电池阈值的规则组名、「远程拍照」「使用限制」），文案键。 */
  groupKey?: string;
  read: (document: DeviceAgentPolicyDocument) => DeviceAgentPolicyValue;
  /** 把 source 里这一项写进 target（一份策略正文的副本），只动这一项，其余字段原样保留。 */
  write: (source: DeviceAgentPolicyDocument, target: JsonRecord) => JsonRecord;
}

function getPath(source: unknown, path: readonly string[]): unknown {
  return path.reduce<unknown>((current, key) => asJsonRecord(current)[key], source);
}

/** 不可变地写一条路径：只复制沿途的对象，兄弟字段（包括 App 不认识的）原样留着。 */
function setPath(target: JsonRecord, path: readonly string[], value: unknown): JsonRecord {
  const [head, ...rest] = path;
  return { ...target, [head]: rest.length === 0 ? value : setPath(asJsonRecord(target[head]), rest, value) };
}

/** 最常见的一种：一条路径一个值，直接照搬。 */
function pathItem(
  category: DeviceAgentPolicyCategory,
  key: string,
  read: PolicyItem["read"],
  groupKey?: string,
): PolicyItem {
  const path = key.split(".");
  return { category, key, groupKey, read, write: (source, target) => setPath(target, path, getPath(source, path)) };
}

/** 一节里的几个字段合成一项（范围、时间段、系统更新）：一起读、一起写，合并时不会只带过去半截。 */
function sectionItem(
  category: DeviceAgentPolicyCategory,
  key: string,
  section: readonly string[],
  fields: readonly string[],
  read: PolicyItem["read"],
  groupKey?: string,
): PolicyItem {
  return {
    category,
    key,
    groupKey,
    read,
    write: (source, target) =>
      fields.reduce((current, field) => setPath(current, [...section, field], getPath(source, [...section, field])), target),
  };
}

const bool = (value: boolean): DeviceAgentPolicyValue => ({ kind: "boolean", value });
// 「全部」时名单不起作用，不比较它。
const scope = (value: DeviceAgentStoreScope): DeviceAgentPolicyValue => ({
  kind: "scope",
  allStores: value.allStores,
  storeCodes: value.allStores ? [] : value.storeCodes,
});
const timeWindow = (value: DeviceAgentUpgradeWindowPolicy): DeviceAgentPolicyValue => ({
  kind: "window",
  enabled: value.enabled,
  startMinutes: value.enabled ? value.startMinutes : null,
  endMinutes: value.enabled ? value.endMinutes : null,
});

const SCOPE_FIELDS = ["allStores", "storeCodes"];
const WINDOW_FIELDS = ["enabled", "startMinutes", "endMinutes"];

// 使用限制每条一项：两个人各改一条时能合到一起。写回时只增删这一条，保留原来的顺序和 App 不认识的限制项。
function restrictionItem(name: DeviceAgentRestriction): PolicyItem {
  return {
    category: "system",
    key: `restrictions.${name}`,
    groupKey: "groups.restrictions",
    read: (document) => bool(document.restrictions.includes(name)),
    write: (source, target) => {
      const current = Array.isArray(target.restrictions) ? (target.restrictions as unknown[]) : [];
      const rest = current.filter((item) => item !== name);
      if (!source.restrictions.includes(name)) return { ...target, restrictions: rest };
      return { ...target, restrictions: current.includes(name) ? current : [...current, name] };
    },
  };
}

const SYSTEM_UI_ITEM: PolicyItem = {
  category: "kiosk",
  key: "kiosk.systemUi",
  // 按固定顺序读，勾选先后不同不算改动。
  read: (document) => ({
    kind: "options",
    items: DEVICE_AGENT_KIOSK_SYSTEM_UI.filter((item) => document.kiosk.systemUi.includes(item)),
    labelPrefix: "options.systemUi",
  }),
  write: (source, target) => {
    const current = getPath(target, ["kiosk", "systemUi"]);
    const unknown = Array.isArray(current)
      ? current.filter((item) => !(DEVICE_AGENT_KIOSK_SYSTEM_UI as unknown[]).includes(item))
      : [];
    return setPath(target, ["kiosk", "systemUi"], [...source.kiosk.systemUi, ...unknown]);
  },
};

const THRESHOLD_GROUP_BY_KEY = new Map(
  DEVICE_AGENT_BATTERY_THRESHOLD_GROUPS.flatMap((group) => group.fields.map((field) => [field, group.key] as const)),
);

/** 全部改动项，顺序与界面一致。手机上只读的项也在表里：别人在网页端改了它们，「改了哪些」要能说出来。 */
const POLICY_ITEMS: PolicyItem[] = [
  // 收银 App
  pathItem("cashier", "cashier.enabled", (d) => bool(d.cashier.enabled)),
  pathItem("cashier", "cashier.targetVersionCode", (d) => ({ kind: "version", value: d.cashier.targetVersionCode })),
  pathItem("cashier", "cashier.pilotVersionCode", (d) => ({ kind: "version", value: d.cashier.pilotVersionCode })),
  pathItem("cashier", "cashier.pilotStoreCodes", (d) => ({ kind: "stores", storeCodes: d.cashier.pilotStoreCodes })),
  sectionItem("cashier", "cashier.upgradeWindow", ["cashier", "upgradeWindow"], WINDOW_FIELDS, (d) => timeWindow(d.cashier.upgradeWindow)),
  pathItem("cashier", "cashier.blockUninstall", (d) => bool(d.cashier.blockUninstall)),
  pathItem("cashier", "cashier.runtimePermissions", (d) => ({ kind: "list", items: d.cashier.runtimePermissions })),
  // 远程协助（RustDesk）
  pathItem("rustdesk", "rustdesk.enabled", (d) => bool(d.rustdesk.enabled)),
  pathItem("rustdesk", "rustdesk.pilotStoreCodes", (d) => ({ kind: "stores", storeCodes: d.rustdesk.pilotStoreCodes })),
  sectionItem("rustdesk", "rustdesk.upgradeWindow", ["rustdesk", "upgradeWindow"], WINDOW_FIELDS, (d) => timeWindow(d.rustdesk.upgradeWindow)),
  pathItem("rustdesk", "rustdesk.blockUninstall", (d) => bool(d.rustdesk.blockUninstall)),
  pathItem("rustdesk", "rustdesk.reinstallIfForeignInstaller", (d) => bool(d.rustdesk.reinstallIfForeignInstaller)),
  // 设备管家升级
  pathItem("agent", "agent.enabled", (d) => bool(d.agent.enabled)),
  sectionItem("agent", "agent.scope", ["agent"], SCOPE_FIELDS, (d) => scope(d.agent)),
  // 锁机
  pathItem("kiosk", "kiosk.enabled", (d) => bool(d.kiosk.enabled)),
  sectionItem("kiosk", "kiosk.scope", ["kiosk"], SCOPE_FIELDS, (d) => scope(d.kiosk)),
  pathItem("kiosk", "kiosk.settingsAccess", (d) => ({ kind: "option", value: d.kiosk.settingsAccess, labelPrefix: "options.settingsAccess" })),
  SYSTEM_UI_ITEM,
  pathItem("kiosk", "kiosk.autoLaunchCashier", (d) => bool(d.kiosk.autoLaunchCashier)),
  pathItem("kiosk", "kiosk.enrollGraceMinutes", (d) => ({ kind: "number", value: d.kiosk.enrollGraceMinutes, unit: "minutes" })),
  pathItem("kiosk", "kiosk.browser.enabled", (d) => bool(d.kiosk.browser.enabled)),
  pathItem("kiosk", "kiosk.browser.startUrl", (d) => ({ kind: "text", value: d.kiosk.browser.startUrl })),
  pathItem("kiosk", "kiosk.blockDebugging", (d) => bool(d.kiosk.blockDebugging)),
  pathItem("kiosk", "kiosk.browser.allowedUrls", (d) => ({ kind: "list", items: d.kiosk.browser.allowedUrls })),
  pathItem("kiosk", "kiosk.browser.packageName", (d) => ({ kind: "text", value: d.kiosk.browser.packageName })),
  pathItem("kiosk", "kiosk.extraPackages", (d) => ({ kind: "list", items: d.kiosk.extraPackages })),
  pathItem("kiosk", "kiosk.maintenancePackages", (d) => ({ kind: "list", items: d.kiosk.maintenancePackages })),
  // 屏幕与系统
  pathItem("system", "screen.keyguardDisabled", (d) => bool(d.screen.keyguardDisabled)),
  pathItem("system", "screen.stayOnWhilePluggedIn", (d) => bool(d.screen.stayOnWhilePluggedIn)),
  sectionItem("system", "systemUpdate", ["systemUpdate"], ["type", "startMinutes", "endMinutes"], (d) => ({
    kind: "systemUpdate",
    type: d.systemUpdate.type,
    startMinutes: d.systemUpdate.type === "windowed" ? d.systemUpdate.startMinutes : null,
    endMinutes: d.systemUpdate.type === "windowed" ? d.systemUpdate.endMinutes : null,
  })),
  ...DEVICE_AGENT_RESTRICTIONS.map(restrictionItem),
  // 查找设备（含远程拍照）
  pathItem("findDevice", "findDevice.enabled", (d) => bool(d.findDevice.enabled)),
  sectionItem("findDevice", "findDevice.scope", ["findDevice"], SCOPE_FIELDS, (d) => scope(d.findDevice)),
  pathItem("findDevice", "findDevice.photo.enabled", (d) => bool(d.findDevice.photo.enabled)),
  sectionItem("findDevice", "findDevice.photo.scope", ["findDevice", "photo"], SCOPE_FIELDS, (d) => scope(d.findDevice.photo), "groups.photo"),
  pathItem("findDevice", "findDevice.photo.noticeAfterCapture", (d) => bool(d.findDevice.photo.noticeAfterCapture), "groups.photo"),
  // 平板丢失时显示什么
  pathItem("findDevice", "findDevice.lostNotice.contactPhone", (d) => ({ kind: "text", value: d.findDevice.lostNotice.contactPhone }), "groups.lostNotice.title"),
  ...DEVICE_AGENT_LOST_NOTICE_KINDS.flatMap((kind) =>
    DEVICE_AGENT_LOST_NOTICE_FIELDS.map((field) =>
      pathItem(
        "findDevice",
        `findDevice.lostNotice.${kind}.${field}`,
        (d) => ({ kind: "text", value: d.findDevice.lostNotice[kind][field] }),
        `groups.lostNotice.${kind}`,
      ))),
  // 电池
  pathItem("battery", "battery.sampleIntervalMinutes", (d) => ({ kind: "number", value: d.battery.sampleIntervalMinutes, unit: "minutes" })),
  pathItem("battery", "battery.notify.enabled", (d) => bool(d.battery.notify.enabled)),
  ...DEVICE_AGENT_BATTERY_THRESHOLD_KEYS.map((key) =>
    pathItem(
      "battery",
      `battery.thresholds.${key}`,
      (d) => ({ kind: "number", value: d.battery.thresholds[key], unit: DEVICE_AGENT_BATTERY_THRESHOLD_SPECS[key].unit }),
      `thresholdGroups.${THRESHOLD_GROUP_BY_KEY.get(key)}.title`,
    )),
];

const POLICY_ITEM_BY_KEY = new Map(POLICY_ITEMS.map((item) => [item.key, item]));

/** 全部改动项的标识（测试用来核对中英文案齐全）。 */
export const DEVICE_AGENT_POLICY_ITEM_KEYS = POLICY_ITEMS.map((item) => item.key);
export const DEVICE_AGENT_POLICY_ITEM_GROUP_KEYS = [...new Set(POLICY_ITEMS.flatMap((item) => (item.groupKey ? [item.groupKey] : [])))];

export function getPolicyItemValue(document: DeviceAgentPolicyDocument, key: string): DeviceAgentPolicyValue | null {
  return POLICY_ITEM_BY_KEY.get(key)?.read(document) ?? null;
}

/** 两个值是不是同一个意思：门店名单不看顺序和大小写，其余逐字比较。 */
function isSameValue(left: DeviceAgentPolicyValue, right: DeviceAgentPolicyValue): boolean {
  const canonical = (value: DeviceAgentPolicyValue) =>
    value.kind === "stores" || value.kind === "scope" ? { ...value, storeCodes: [...storeSet(value.storeCodes)].sort() } : value;
  return JSON.stringify(canonical(left)) === JSON.stringify(canonical(right));
}

export interface DeviceAgentPolicyChange {
  category: DeviceAgentPolicyCategory;
  key: string;
  groupKey?: string;
  before: DeviceAgentPolicyValue;
  after: DeviceAgentPolicyValue;
}

/** 两份策略之间改了哪些项（按界面顺序）。 */
export function diffPolicyDocuments(before: DeviceAgentPolicyDocument, after: DeviceAgentPolicyDocument): DeviceAgentPolicyChange[] {
  return POLICY_ITEMS.flatMap((item) => {
    const previous = item.read(before);
    const next = item.read(after);
    return isSameValue(previous, next)
      ? []
      : [{ category: item.category, key: item.key, groupKey: item.groupKey, before: previous, after: next }];
  });
}

/** 按总览顺序去重排好的分类（「未保存 4 处：收银 App、锁机、电池」）。 */
export function sortPolicyCategories(categories: Iterable<DeviceAgentPolicyCategory>): DeviceAgentPolicyCategory[] {
  const set = new Set(categories);
  return DEVICE_AGENT_POLICY_CATEGORIES.filter((category) => set.has(category));
}

export function countByPolicyCategory(
  items: readonly { category: DeviceAgentPolicyCategory }[],
): Partial<Record<DeviceAgentPolicyCategory, number>> {
  const counts: Partial<Record<DeviceAgentPolicyCategory, number>> = {};
  for (const item of items) counts[item.category] = (counts[item.category] ?? 0) + 1;
  return counts;
}

/**
 * 要提交的整份策略正文：在主后台返回的原始正文上，只覆盖改过的项。
 * 没改过的节、App 不认识的字段原样带回去——主后台按强类型整份落库，漏带的字段会变成默认值。
 */
export function buildPolicyPayload(base: DeviceAgentPolicy, document: DeviceAgentPolicyDocument): JsonRecord {
  return diffPolicyDocuments(base.document, document).reduce(
    (target, change) => POLICY_ITEM_BY_KEY.get(change.key)!.write(document, target),
    base.rawDocument,
  );
}

// ───────────────────────── 别人先保存了新版 ─────────────────────────

export interface DeviceAgentPolicyMerge {
  /** 别人（底稿 → 新版）改了哪些分类。 */
  theirCategories: DeviceAgentPolicyCategory[];
  /** 两边都改了、改得不一样：before = 新版的值，after = 我的值。 */
  both: DeviceAgentPolicyChange[];
  /** 只有我改了：before = 新版的值（与底稿相同），after = 我的值。 */
  mineOnly: DeviceAgentPolicyChange[];
}

/** 把我的改动和别人刚保存的新版逐项对一遍。两边改成一样的不用管，新版里已经有了。 */
export function comparePolicyWithLatest(
  base: DeviceAgentPolicyDocument,
  mine: DeviceAgentPolicyDocument,
  latest: DeviceAgentPolicyDocument,
): DeviceAgentPolicyMerge {
  const theirs = diffPolicyDocuments(base, latest);
  const theirKeys = new Set(theirs.map((change) => change.key));
  const myKeys = new Set(diffPolicyDocuments(base, mine).map((change) => change.key));
  const pending = diffPolicyDocuments(latest, mine).filter((change) => myKeys.has(change.key));
  return {
    theirCategories: sortPolicyCategories(theirs.map((change) => change.category)),
    both: pending.filter((change) => theirKeys.has(change.key)),
    mineOnly: pending.filter((change) => !theirKeys.has(change.key)),
  };
}

/** 把选中的几项搬到新版上，得到新的草稿（还没保存）。 */
export function carryPolicyChanges(
  mine: DeviceAgentPolicyDocument,
  latest: DeviceAgentPolicyDocument,
  keys: Iterable<string>,
): DeviceAgentPolicyDocument {
  let target = latest as unknown as JsonRecord;
  const selected = new Set(keys);
  for (const item of POLICY_ITEMS) {
    if (selected.has(item.key)) target = item.write(mine, target);
  }
  return normalizeDeviceAgentPolicyDocument(target);
}

// ───────────────────────── 范围变大 ─────────────────────────

export interface DeviceAgentScopeExpansion {
  /** 新改成了全部受管平板。 */
  allStores: boolean;
  /** 新加进范围的门店；allStores 为真时为空。 */
  addedStoreCodes: string[];
}

/** 范围变大：新打开「全部」，或多出了门店；原来没启用时，现在范围里的全算新加的。没变大返回 null。 */
export function getPolicyScopeExpansion(before: DeviceAgentSwitchedScope, after: DeviceAgentSwitchedScope): DeviceAgentScopeExpansion | null {
  if (!after.enabled || (before.enabled && before.allStores)) return null;
  if (after.allStores) return { allStores: true, addedStoreCodes: [] };
  const { added } = diffPolicyStoreCodes(before.enabled ? before.storeCodes : [], after.storeCodes);
  return added.length > 0 ? { allStores: false, addedStoreCodes: added } : null;
}

/** 拍照真正生效的范围 = 查找设备范围 ∩ 拍照范围（两边都要开着）。 */
export function getPhotoEffectiveScope({ findDevice }: DeviceAgentPolicyDocument): DeviceAgentSwitchedScope {
  const { photo } = findDevice;
  if (!findDevice.enabled || !photo.enabled) return { enabled: false, allStores: false, storeCodes: [] };
  if (findDevice.allStores) return { enabled: true, allStores: photo.allStores, storeCodes: photo.allStores ? [] : photo.storeCodes };
  if (photo.allStores) return { enabled: true, allStores: false, storeCodes: findDevice.storeCodes };
  const find = storeSet(findDevice.storeCodes);
  return { enabled: true, allStores: false, storeCodes: photo.storeCodes.filter((code) => find.has(normalizePolicyStoreCode(code))) };
}

// ───────────────────────── 提交前检查 ─────────────────────────

export type DeviceAgentPolicyIssueCode =
  | "cashierVersionRequired"
  | "pilotPairRequired"
  | "storesTooMany"
  | "windowRequired"
  | "windowSame"
  | "upgradeWindowTooShort"
  | "rustdeskPackageMissing"
  | "rustdeskPilotPackageMissing"
  | "agentPackageMissing"
  | "agentScopeRequired"
  | "kioskCashierRequired"
  | "kioskSafeBootRequired"
  | "kioskFactoryResetRequired"
  | "kioskSystemUiNeedsHome"
  | "kioskSettingsNeedsHome"
  | "kioskGraceInvalid"
  | "kioskStartUrlInvalid"
  | "findDeviceScopeRequired"
  | "photoNeedsFindDevice"
  | "photoOpenOnWeb"
  | "photoScopeOnWeb"
  | "lostNoticePhoneInvalid"
  | "lostNoticeTextTooLong"
  | "batterySampleIntervalInvalid"
  | "batteryThresholdRange"
  | "batteryThresholdBelowWatch"
  | "batteryThresholdAboveWatch";

export interface DeviceAgentPolicyIssue {
  code: DeviceAgentPolicyIssueCode;
  category: DeviceAgentPolicyCategory;
  /** 挂在哪一项下面（改动项标识）。 */
  itemKey: string;
  /** 文案里要带的数字（上限、对应的关注值、可填范围）。 */
  params?: Record<string, number>;
}

function isIntegerBetween(value: number, min: number, max: number): boolean {
  return Number.isInteger(value) && value >= min && value <= max;
}

/** 时间段长度（分钟），允许跨午夜；起止相同算 0。 */
export function getPolicyWindowLength(startMinutes: number, endMinutes: number): number {
  return (endMinutes - startMinutes + MINUTES_PER_DAY) % MINUTES_PER_DAY;
}

export type DeviceAgentPolicyWindowProblem = "windowRequired" | "windowSame" | "upgradeWindowTooShort";

/** 时间段哪里不行。升级时间段至少 60 分钟（管家约 15 分钟同步一轮）；系统更新只要求起止不同（minMinutes 传 0）。 */
export function getPolicyWindowProblem(
  startMinutes: number | null,
  endMinutes: number | null,
  minMinutes: number,
): DeviceAgentPolicyWindowProblem | null {
  if (startMinutes === null || endMinutes === null) return "windowRequired";
  const length = getPolicyWindowLength(startMinutes, endMinutes);
  if (length === 0) return "windowSame";
  return length < minMinutes ? "upgradeWindowTooShort" : null;
}

const MAX_START_URL_LENGTH = 2048;

/** 浏览器起始网址：http(s) 开头、带主机名的完整网址，不含空白和控制字符。React Native 的 URL 实现不全，用正则判断。 */
export function isValidPolicyStartUrl(url: string): boolean {
  return url.length <= MAX_START_URL_LENGTH
    && !/[\s\u0000-\u001f\u007f-\u009f]/.test(url)
    && /^https?:\/\/[^/?#@:]+(?::\d{1,5})?(?:[/?#]|$)/i.test(url);
}

export interface DeviceAgentBatteryThresholdIssue {
  code: "batteryThresholdRange" | "batteryThresholdBelowWatch" | "batteryThresholdAboveWatch";
  field: DeviceAgentBatteryThresholdKey;
  params: Record<string, number>;
}

/** 电池阈值：每项是范围内的整数，再查告警值与关注值的大小关系（两项都合法才比，免得一个错值引出两条提示）。 */
export function validatePolicyBatteryThresholds(thresholds: DeviceAgentBatteryThresholds): DeviceAgentBatteryThresholdIssue[] {
  const inRange = (key: DeviceAgentBatteryThresholdKey) => {
    const { min, max } = DEVICE_AGENT_BATTERY_THRESHOLD_SPECS[key];
    return isIntegerBetween(thresholds[key], min, max);
  };
  const issues: DeviceAgentBatteryThresholdIssue[] = DEVICE_AGENT_BATTERY_THRESHOLD_KEYS.filter((key) => !inRange(key)).map((field) => {
    const { min, max } = DEVICE_AGENT_BATTERY_THRESHOLD_SPECS[field];
    return { code: "batteryThresholdRange", field, params: { min, max } };
  });
  for (const { alert, watch, direction } of DEVICE_AGENT_BATTERY_THRESHOLD_ORDER) {
    if (!inRange(alert) || !inRange(watch)) continue;
    if (direction === "atLeast" && thresholds[alert] < thresholds[watch]) {
      issues.push({ code: "batteryThresholdBelowWatch", field: alert, params: { value: thresholds[watch] } });
    } else if (direction === "atMost" && thresholds[alert] > thresholds[watch]) {
      issues.push({ code: "batteryThresholdAboveWatch", field: alert, params: { value: thresholds[watch] } });
    }
  }
  return issues;
}

/** 服务器上现在放着哪些安装包：没有包时主后台会拒收「启用」。 */
export type DeviceAgentPolicyPackages = Pick<
  DeviceAgentPolicy,
  "availableAgentVersionCode" | "availableRustdeskVersionCode" | "availableRustdeskPilotVersionCode"
>;

/**
 * 保存前的本地检查：先在手机上拦下并指到具体那一行，主后台还会再查一遍（门店、版本是否真的存在只有它知道）。
 * 手机上只读的项（权限名、包名、网站名单）不查：它们原样带回去，拦在这里用户也改不了。
 * 远程拍照是例外的一条：手机上只能关不能开，真正能拍的范围一点都不许变大（要先法务确认、提前 14 天书面告知，只能到网页端做）。
 */
export function validatePolicyDocument(
  document: DeviceAgentPolicyDocument,
  base: DeviceAgentPolicyDocument,
  packages: DeviceAgentPolicyPackages,
): DeviceAgentPolicyIssue[] {
  const issues: DeviceAgentPolicyIssue[] = [];
  const push = (
    category: DeviceAgentPolicyCategory,
    itemKey: string,
    code: DeviceAgentPolicyIssueCode,
    params?: Record<string, number>,
  ) => issues.push({ category, itemKey, code, ...(params ? { params } : {}) });
  const limitStores = (category: DeviceAgentPolicyCategory, itemKey: string, codes: readonly string[]) => {
    if (codes.length > DEVICE_AGENT_MAX_SCOPE_STORES) push(category, itemKey, "storesTooMany", { value: DEVICE_AGENT_MAX_SCOPE_STORES });
  };
  const checkUpgradeWindow = (category: "cashier" | "rustdesk", value: DeviceAgentUpgradeWindowPolicy) => {
    const problem = value.enabled
      ? getPolicyWindowProblem(value.startMinutes, value.endMinutes, DEVICE_AGENT_MIN_UPGRADE_WINDOW_MINUTES)
      : null;
    if (problem) push(category, `${category}.upgradeWindow`, problem, { minutes: DEVICE_AGENT_MIN_UPGRADE_WINDOW_MINUTES });
  };
  const { cashier, rustdesk, agent, kiosk, restrictions, systemUpdate, findDevice, battery } = document;

  // 收银 App：启用了至少要有一个版本；试点版本和试点门店成对出现。
  if (cashier.enabled && cashier.targetVersionCode === null && cashier.pilotVersionCode === null) {
    push("cashier", "cashier.targetVersionCode", "cashierVersionRequired");
  }
  if ((cashier.pilotVersionCode === null) !== (cashier.pilotStoreCodes.length === 0)) {
    push("cashier", cashier.pilotVersionCode === null ? "cashier.pilotVersionCode" : "cashier.pilotStoreCodes", "pilotPairRequired");
  }
  limitStores("cashier", "cashier.pilotStoreCodes", cashier.pilotStoreCodes);
  checkUpgradeWindow("cashier", cashier.upgradeWindow);

  // 远程协助
  if (rustdesk.enabled && packages.availableRustdeskVersionCode === null) {
    push("rustdesk", "rustdesk.enabled", "rustdeskPackageMissing");
  } else if (rustdesk.enabled && rustdesk.pilotStoreCodes.length > 0 && packages.availableRustdeskPilotVersionCode === null) {
    push("rustdesk", "rustdesk.pilotStoreCodes", "rustdeskPilotPackageMissing");
  }
  limitStores("rustdesk", "rustdesk.pilotStoreCodes", rustdesk.pilotStoreCodes);
  checkUpgradeWindow("rustdesk", rustdesk.upgradeWindow);

  // 管家升级后不能退回旧版：范围必须明确选出来，门店留空不代表全部。
  if (agent.enabled && packages.availableAgentVersionCode === null) push("agent", "agent.enabled", "agentPackageMissing");
  if (agent.enabled && !agent.allStores && agent.storeCodes.length === 0) push("agent", "agent.scope", "agentScopeRequired");
  limitStores("agent", "agent.scope", agent.storeCodes);

  // 锁机：门店名单可以留空（只锁设成「强制锁机」的平板）；锁上之后只有管家能装收银 App。
  if (kiosk.enabled && !cashier.enabled) push("kiosk", "kiosk.enabled", "kioskCashierRequired");
  limitStores("kiosk", "kiosk.scope", kiosk.storeCodes);
  const hasHome = kiosk.systemUi.includes("home");
  if (!hasHome && DEVICE_AGENT_KIOSK_SYSTEM_UI_NEEDS_HOME.some((item) => kiosk.systemUi.includes(item))) {
    push("kiosk", "kiosk.systemUi", "kioskSystemUiNeedsHome");
  } else if (!hasHome && kiosk.settingsAccess !== "none") {
    push("kiosk", "kiosk.systemUi", "kioskSettingsNeedsHome");
  }
  if (!isIntegerBetween(kiosk.enrollGraceMinutes, 0, DEVICE_AGENT_KIOSK_MAX_GRACE_MINUTES)) {
    push("kiosk", "kiosk.enrollGraceMinutes", "kioskGraceInvalid", { value: DEVICE_AGENT_KIOSK_MAX_GRACE_MINUTES });
  }
  if (kiosk.browser.startUrl && !isValidPolicyStartUrl(kiosk.browser.startUrl)) {
    push("kiosk", "kiosk.browser.startUrl", "kioskStartUrlInvalid");
  }

  // 屏幕与系统
  if (systemUpdate.type === "windowed") {
    const problem = getPolicyWindowProblem(systemUpdate.startMinutes, systemUpdate.endMinutes, 0);
    if (problem) push("system", "systemUpdate", problem);
  }
  // 安全模式下管家不运行，等于后门；完整放行系统设置时设置里能恢复出厂。
  for (const name of getRequiredKioskRestrictions(document)) {
    if (!restrictions.includes(name)) {
      push("system", `restrictions.${name}`, name === "no_safe_boot" ? "kioskSafeBootRequired" : "kioskFactoryResetRequired");
    }
  }

  // 查找设备与远程拍照
  if (findDevice.enabled && !findDevice.allStores && findDevice.storeCodes.length === 0) {
    push("findDevice", "findDevice.scope", "findDeviceScopeRequired");
  }
  limitStores("findDevice", "findDevice.scope", findDevice.storeCodes);
  if (findDevice.photo.enabled && !findDevice.enabled) {
    push("findDevice", "findDevice.photo.enabled", "photoNeedsFindDevice");
  } else if (findDevice.photo.enabled && !base.findDevice.photo.enabled) {
    push("findDevice", "findDevice.photo.enabled", "photoOpenOnWeb");
  } else {
    const before = getPhotoEffectiveScope(base);
    const after = getPhotoEffectiveScope(document);
    if ((after.enabled && !before.enabled) || getPolicyScopeExpansion(before, after)) {
      push("findDevice", "findDevice.scope", "photoScopeOnWeb");
    }
  }
  // 丢失提示：默认电话可以空着；文字留空的在读取时已补成默认。
  const { lostNotice } = findDevice;
  if (lostNotice.contactPhone && !isDeviceAgentLostPhone(lostNotice.contactPhone)) {
    push("findDevice", "findDevice.lostNotice.contactPhone", "lostNoticePhoneInvalid");
  }
  for (const kind of DEVICE_AGENT_LOST_NOTICE_KINDS) {
    for (const field of DEVICE_AGENT_LOST_NOTICE_FIELDS) {
      const max = DEVICE_AGENT_LOST_NOTICE_LIMITS[field];
      if (lostNotice[kind][field].length > max) {
        push("findDevice", `findDevice.lostNotice.${kind}.${field}`, "lostNoticeTextTooLong", { value: max });
      }
    }
  }

  // 电池
  if (!isIntegerBetween(battery.sampleIntervalMinutes, 0, DEVICE_AGENT_MAX_BATTERY_SAMPLE_INTERVAL_MINUTES)) {
    push("battery", "battery.sampleIntervalMinutes", "batterySampleIntervalInvalid", {
      value: DEVICE_AGENT_MAX_BATTERY_SAMPLE_INTERVAL_MINUTES,
    });
  }
  for (const issue of validatePolicyBatteryThresholds(battery.thresholds)) {
    push("battery", `battery.thresholds.${issue.field}`, issue.code, issue.params);
  }
  return issues.sort(
    (left, right) => DEVICE_AGENT_POLICY_CATEGORIES.indexOf(left.category) - DEVICE_AGENT_POLICY_CATEGORIES.indexOf(right.category),
  );
}

/** 锁机开着时关不掉的限制项：禁止进入安全模式始终必选；禁止恢复出厂只在完整放行系统设置时必选。 */
export function getRequiredKioskRestrictions({ kiosk }: DeviceAgentPolicyDocument): DeviceAgentRestriction[] {
  if (!kiosk.enabled) return [];
  return kiosk.settingsAccess === "full" ? ["no_safe_boot", "no_factory_reset"] : ["no_safe_boot"];
}

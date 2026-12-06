// 设备管家策略：固定选项、默认值、把主后台返回的内容收成稳定的形状。
// 取值与默认值照网页端 services/deviceAgentService.ts 与 pages/PosAdmin/DeviceAgent/{logic,batteryPolicyLogic}.ts（改那边要同步这里）。
import { normalizeDeviceAgentLostNotice } from "./lost-notice";
import type {
  DeviceAgentBatteryPolicy,
  DeviceAgentBatteryThresholdKey,
  DeviceAgentBatteryThresholds,
  DeviceAgentCashierBuild,
  DeviceAgentFindDevicePolicy,
  DeviceAgentKioskPolicy,
  DeviceAgentKioskSystemUi,
  DeviceAgentPolicy,
  DeviceAgentPolicyCategory,
  DeviceAgentPolicyCategoryGroup,
  DeviceAgentPolicyDocument,
  DeviceAgentRestriction,
  DeviceAgentSystemUpdateType,
  DeviceAgentUpgradeWindowPolicy,
  JsonRecord,
} from "./policy-types";

// ───────────────────────── 分类 ─────────────────────────

export const DEVICE_AGENT_POLICY_CATEGORY_GROUPS: { key: DeviceAgentPolicyCategoryGroup; categories: DeviceAgentPolicyCategory[] }[] = [
  { key: "apps", categories: ["cashier", "rustdesk", "agent"] },
  { key: "control", categories: ["kiosk", "system"] },
  { key: "monitor", categories: ["findDevice", "battery"] },
];

export const DEVICE_AGENT_POLICY_CATEGORIES: DeviceAgentPolicyCategory[] = DEVICE_AGENT_POLICY_CATEGORY_GROUPS
  .flatMap((group) => group.categories);

/** 分类页地址里的分类名只认这 7 个，其余返回 null（页面回总览）。 */
export function parseDeviceAgentPolicyCategory(value: string | null | undefined): DeviceAgentPolicyCategory | null {
  return DEVICE_AGENT_POLICY_CATEGORIES.find((category) => category === value) ?? null;
}

// ───────────────────────── 固定选项 ─────────────────────────

/** 锁机必选：开着锁机就关不掉。后一条只在完整放行系统设置时必选（设置里能恢复出厂）。 */
export const DEVICE_AGENT_KIOSK_REQUIRED_RESTRICTIONS: DeviceAgentRestriction[] = ["no_safe_boot", "no_factory_reset"];

/** 锁机整包放行系统设置时「强烈建议」打开的六条：没开全不拦保存，保存前列出来提醒。 */
export const DEVICE_AGENT_KIOSK_RECOMMENDED_RESTRICTIONS: DeviceAgentRestriction[] = [
  "no_control_apps",
  "no_modify_accounts",
  "no_install_unknown_sources",
  "no_config_date_time",
  "no_network_reset",
  "no_airplane_mode",
];

export const DEVICE_AGENT_OTHER_RESTRICTIONS: DeviceAgentRestriction[] = [
  "no_add_user",
  "no_usb_file_transfer",
  "no_config_locale",
  "no_config_vpn",
  "no_config_tethering",
  "no_config_screen_timeout",
];

export const DEVICE_AGENT_RESTRICTIONS: DeviceAgentRestriction[] = [
  ...DEVICE_AGENT_KIOSK_REQUIRED_RESTRICTIONS,
  ...DEVICE_AGENT_KIOSK_RECOMMENDED_RESTRICTIONS,
  ...DEVICE_AGENT_OTHER_RESTRICTIONS,
];

export const DEVICE_AGENT_KIOSK_SYSTEM_UI: DeviceAgentKioskSystemUi[] = ["systemInfo", "home", "overview", "notifications", "powerMenu"];
/** 这几项系统界面依赖主屏键（安卓接口本身的要求），勾上时自动带上主屏键。 */
export const DEVICE_AGENT_KIOSK_SYSTEM_UI_NEEDS_HOME: DeviceAgentKioskSystemUi[] = ["overview", "notifications"];

export const DEVICE_AGENT_SYSTEM_UPDATE_TYPES: DeviceAgentSystemUpdateType[] = ["none", "automatic", "postpone", "windowed"];

export const MINUTES_PER_DAY = 24 * 60;
/** 与主后台 MinUpgradeWindowMinutes 一致：管家约 15 分钟同步一轮，留一小时才不至于天天错过。 */
export const DEVICE_AGENT_MIN_UPGRADE_WINDOW_MINUTES = 60;
export const DEVICE_AGENT_KIOSK_MAX_GRACE_MINUTES = 1440;
/** 每一份门店名单的上限（主后台 MaxPilotStores）。 */
export const DEVICE_AGENT_MAX_SCOPE_STORES = 200;
export const DEVICE_AGENT_MAX_BATTERY_SAMPLE_INTERVAL_MINUTES = 60;
const DEFAULT_BATTERY_SAMPLE_INTERVAL_MINUTES = 5;
const MAX_CASHIER_BUILDS = 50;

// ───────────────────────── 电池阈值 ─────────────────────────

export const DEVICE_AGENT_BATTERY_THRESHOLD_DEFAULTS: Readonly<DeviceAgentBatteryThresholds> = {
  overheatC: 50,
  hotDayMinutes: 60,
  chronicHeatWatchDays: 3,
  chronicHeatAlertDays: 5,
  drainWatch60MinPercent: 5,
  drainWatch4HourPercent: 8,
  drainAlert2HourPercent: 10,
  drainCriticalLevel: 30,
  notChargingWatchMinutes: 30,
  notChargingAlertMinutes: 120,
  notChargingLevelCeiling: 80,
  lowBatteryWatchLevel: 20,
  lowBatteryAlertLevel: 10,
  cycleCountWatch: 800,
  cycleCountAlert: 1000,
};

export type DeviceAgentBatteryThresholdUnit = "celsius" | "minutes" | "days" | "percent" | "cycles";

interface BatteryThresholdSpec {
  min: number;
  max: number;
  unit: DeviceAgentBatteryThresholdUnit;
  /** 加减按钮一次走多少。 */
  step: number;
}

export const DEVICE_AGENT_BATTERY_THRESHOLD_SPECS: Readonly<Record<DeviceAgentBatteryThresholdKey, BatteryThresholdSpec>> = {
  overheatC: { min: 45, max: 70, unit: "celsius", step: 1 },
  hotDayMinutes: { min: 10, max: 720, unit: "minutes", step: 10 },
  chronicHeatWatchDays: { min: 1, max: 7, unit: "days", step: 1 },
  chronicHeatAlertDays: { min: 1, max: 7, unit: "days", step: 1 },
  drainWatch60MinPercent: { min: 1, max: 50, unit: "percent", step: 1 },
  drainWatch4HourPercent: { min: 1, max: 50, unit: "percent", step: 1 },
  drainAlert2HourPercent: { min: 1, max: 50, unit: "percent", step: 1 },
  drainCriticalLevel: { min: 0, max: 99, unit: "percent", step: 5 },
  notChargingWatchMinutes: { min: 10, max: 210, unit: "minutes", step: 10 },
  notChargingAlertMinutes: { min: 10, max: 210, unit: "minutes", step: 10 },
  notChargingLevelCeiling: { min: 1, max: 100, unit: "percent", step: 5 },
  lowBatteryWatchLevel: { min: 1, max: 99, unit: "percent", step: 1 },
  lowBatteryAlertLevel: { min: 0, max: 99, unit: "percent", step: 1 },
  cycleCountWatch: { min: 1, max: 100_000, unit: "cycles", step: 50 },
  cycleCountAlert: { min: 1, max: 100_000, unit: "cycles", step: 50 },
};

export const DEVICE_AGENT_BATTERY_THRESHOLD_KEYS = Object.keys(
  DEVICE_AGENT_BATTERY_THRESHOLD_DEFAULTS,
) as DeviceAgentBatteryThresholdKey[];

export type DeviceAgentBatteryThresholdGroupKey =
  | "overheat"
  | "chronicHeat"
  | "pluggedDrain"
  | "notCharging"
  | "lowBattery"
  | "cycleCount";

/** 按规则分组，一组一页弹层；每项恰好出现一次。 */
export const DEVICE_AGENT_BATTERY_THRESHOLD_GROUPS: { key: DeviceAgentBatteryThresholdGroupKey; fields: DeviceAgentBatteryThresholdKey[] }[] = [
  { key: "overheat", fields: ["overheatC"] },
  { key: "chronicHeat", fields: ["hotDayMinutes", "chronicHeatWatchDays", "chronicHeatAlertDays"] },
  { key: "pluggedDrain", fields: ["drainWatch60MinPercent", "drainWatch4HourPercent", "drainAlert2HourPercent", "drainCriticalLevel"] },
  { key: "notCharging", fields: ["notChargingWatchMinutes", "notChargingAlertMinutes", "notChargingLevelCeiling"] },
  { key: "lowBattery", fields: ["lowBatteryWatchLevel", "lowBatteryAlertLevel"] },
  { key: "cycleCount", fields: ["cycleCountWatch", "cycleCountAlert"] },
];

/** 跨项约束：告警值不能低于关注值；快没电相反（电量越低越严重）。相等允许。 */
export const DEVICE_AGENT_BATTERY_THRESHOLD_ORDER: {
  alert: DeviceAgentBatteryThresholdKey;
  watch: DeviceAgentBatteryThresholdKey;
  direction: "atLeast" | "atMost";
}[] = [
  { alert: "chronicHeatAlertDays", watch: "chronicHeatWatchDays", direction: "atLeast" },
  { alert: "notChargingAlertMinutes", watch: "notChargingWatchMinutes", direction: "atLeast" },
  { alert: "lowBatteryAlertLevel", watch: "lowBatteryWatchLevel", direction: "atMost" },
  { alert: "cycleCountAlert", watch: "cycleCountWatch", direction: "atLeast" },
];

// ───────────────────────── 规范化 ─────────────────────────

const KIOSK_DEFAULTS: Readonly<DeviceAgentKioskPolicy> = {
  enabled: false,
  allStores: false,
  storeCodes: [],
  settingsAccess: "full",
  systemUi: ["systemInfo", "home", "overview", "powerMenu"],
  autoLaunchCashier: true,
  enrollGraceMinutes: 120,
  blockDebugging: false,
  browser: { enabled: true, packageName: "com.android.chrome", startUrl: "", allowedUrls: [] },
  extraPackages: ["com.android.systemui"],
  maintenancePackages: [],
};

export function asJsonRecord(value: unknown): JsonRecord {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as JsonRecord) : {};
}

function asNumberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function asTextOrNull(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function asStringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function normalizeWindow(value: unknown): DeviceAgentUpgradeWindowPolicy {
  const raw = asJsonRecord(value);
  const enabled = raw.enabled === true;
  return {
    enabled,
    startMinutes: enabled ? asNumberOrNull(raw.startMinutes) : null,
    endMinutes: enabled ? asNumberOrNull(raw.endMinutes) : null,
  };
}

// 默认为真的开关只有明确写 false 才算关；没有这一节（旧版主后台）按默认值（不启用）。
function normalizeKiosk(value: unknown): DeviceAgentKioskPolicy {
  const raw = asJsonRecord(value);
  const browser = asJsonRecord(raw.browser);
  return {
    enabled: raw.enabled === true,
    allStores: raw.allStores === true,
    storeCodes: asStringList(raw.storeCodes),
    settingsAccess: raw.settingsAccess === "none" ? "none" : "full",
    systemUi: Array.isArray(raw.systemUi)
      ? DEVICE_AGENT_KIOSK_SYSTEM_UI.filter((item) => (raw.systemUi as unknown[]).includes(item))
      : [...KIOSK_DEFAULTS.systemUi],
    autoLaunchCashier: raw.autoLaunchCashier !== false,
    enrollGraceMinutes: asNumberOrNull(raw.enrollGraceMinutes) ?? KIOSK_DEFAULTS.enrollGraceMinutes,
    blockDebugging: raw.blockDebugging === true,
    browser: {
      enabled: browser.enabled !== false,
      packageName: typeof browser.packageName === "string" ? browser.packageName : KIOSK_DEFAULTS.browser.packageName,
      startUrl: typeof browser.startUrl === "string" ? browser.startUrl : "",
      allowedUrls: asStringList(browser.allowedUrls),
    },
    extraPackages: Array.isArray(raw.extraPackages) ? asStringList(raw.extraPackages) : [...KIOSK_DEFAULTS.extraPackages],
    maintenancePackages: asStringList(raw.maintenancePackages),
  };
}

function normalizeFindDevice(value: unknown): DeviceAgentFindDevicePolicy {
  const raw = asJsonRecord(value);
  const photo = asJsonRecord(raw.photo);
  return {
    enabled: raw.enabled === true,
    allStores: raw.allStores === true,
    storeCodes: asStringList(raw.storeCodes),
    photo: {
      enabled: photo.enabled === true,
      allStores: photo.allStores === true,
      storeCodes: asStringList(photo.storeCodes),
      noticeAfterCapture: photo.noticeAfterCapture !== false,
    },
    lostNotice: normalizeDeviceAgentLostNotice(raw.lostNotice),
  };
}

// 阈值缺项用默认值；是整数就原样显示，即使越界也不悄悄改掉（那就是主后台此刻在用的值），保存前由校验拦下。
function normalizeBattery(value: unknown): DeviceAgentBatteryPolicy {
  const raw = asJsonRecord(value);
  const rawThresholds = asJsonRecord(raw.thresholds);
  const thresholds: DeviceAgentBatteryThresholds = { ...DEVICE_AGENT_BATTERY_THRESHOLD_DEFAULTS };
  for (const key of DEVICE_AGENT_BATTERY_THRESHOLD_KEYS) {
    const item = rawThresholds[key];
    if (typeof item === "number" && Number.isInteger(item)) thresholds[key] = item;
  }
  return {
    sampleIntervalMinutes: asNumberOrNull(raw.sampleIntervalMinutes) ?? DEFAULT_BATTERY_SAMPLE_INTERVAL_MINUTES,
    notify: { enabled: asJsonRecord(raw.notify).enabled !== false },
    thresholds,
  };
}

export function normalizeDeviceAgentPolicyDocument(value: unknown): DeviceAgentPolicyDocument {
  const raw = asJsonRecord(value);
  const cashier = asJsonRecord(raw.cashier);
  const rustdesk = asJsonRecord(raw.rustdesk);
  const agent = asJsonRecord(raw.agent);
  const systemUpdate = asJsonRecord(raw.systemUpdate);
  const screen = asJsonRecord(raw.screen);
  const updateType = DEVICE_AGENT_SYSTEM_UPDATE_TYPES.find((type) => type === systemUpdate.type) ?? "none";
  const restrictions = asStringList(raw.restrictions);
  return {
    cashier: {
      enabled: cashier.enabled === true,
      targetVersionCode: asNumberOrNull(cashier.targetVersionCode),
      pilotVersionCode: asNumberOrNull(cashier.pilotVersionCode),
      pilotStoreCodes: asStringList(cashier.pilotStoreCodes),
      blockUninstall: cashier.blockUninstall === true,
      runtimePermissions: asStringList(cashier.runtimePermissions),
      upgradeWindow: normalizeWindow(cashier.upgradeWindow),
    },
    rustdesk: {
      enabled: rustdesk.enabled === true,
      blockUninstall: rustdesk.blockUninstall === true,
      reinstallIfForeignInstaller: rustdesk.reinstallIfForeignInstaller === true,
      pilotStoreCodes: asStringList(rustdesk.pilotStoreCodes),
      upgradeWindow: normalizeWindow(rustdesk.upgradeWindow),
    },
    agent: {
      enabled: agent.enabled === true,
      allStores: agent.allStores === true,
      storeCodes: asStringList(agent.storeCodes),
    },
    systemUpdate: {
      type: updateType,
      startMinutes: updateType === "windowed" ? asNumberOrNull(systemUpdate.startMinutes) : null,
      endMinutes: updateType === "windowed" ? asNumberOrNull(systemUpdate.endMinutes) : null,
    },
    // 只收认识的限制项用来显示；不认识的留在原始正文里，保存时不动它（见 policy-logic 的 applyRestriction）。
    restrictions: DEVICE_AGENT_RESTRICTIONS.filter((item) => restrictions.includes(item)),
    screen: {
      keyguardDisabled: screen.keyguardDisabled === true,
      stayOnWhilePluggedIn: screen.stayOnWhilePluggedIn === true,
    },
    kiosk: normalizeKiosk(raw.kiosk),
    findDevice: normalizeFindDevice(raw.findDevice),
    battery: normalizeBattery(raw.battery),
  };
}

function normalizeCashierBuilds(value: unknown): DeviceAgentCashierBuild[] {
  const builds = (Array.isArray(value) ? value : []).slice(0, MAX_CASHIER_BUILDS).flatMap((item) => {
    const raw = asJsonRecord(item);
    const versionCode = asNumberOrNull(raw.versionCode);
    return versionCode !== null && Number.isInteger(versionCode) && versionCode > 0
      ? [{ versionCode, appVersion: asTextOrNull(raw.appVersion), completedAtUtc: asTextOrNull(raw.completedAtUtc) }]
      : [];
  });
  return builds.sort((left, right) => right.versionCode - left.versionCode);
}

/**
 * 读策略接口的返回。版本号或正文读不到时抛错，不拼一份默认策略出来：
 * 拿默认值当底稿再保存，会把线上的真实策略整份冲掉。
 */
export function normalizeDeviceAgentPolicy(value: unknown): DeviceAgentPolicy {
  const raw = asJsonRecord(value);
  const policyVersion = raw.policyVersion;
  const document = raw.document;
  if (typeof policyVersion !== "number" || !Number.isInteger(policyVersion) || policyVersion < 0
    || !document || typeof document !== "object" || Array.isArray(document)) {
    throw new Error("DEVICE_AGENT_POLICY_RESPONSE_INVALID");
  }
  return {
    policyVersion,
    document: normalizeDeviceAgentPolicyDocument(document),
    rawDocument: document as JsonRecord,
    updatedAtUtc: asTextOrNull(raw.updatedAtUtc),
    updatedBy: asTextOrNull(raw.updatedBy),
    problems: asStringList(raw.problems),
    availableAgentVersionCode: asNumberOrNull(raw.availableAgentVersionCode),
    availableRustdeskVersionCode: asNumberOrNull(raw.availableRustdeskVersionCode),
    availableRustdeskPilotVersionCode: asNumberOrNull(raw.availableRustdeskPilotVersionCode),
    availableCashierBuilds: normalizeCashierBuilds(raw.availableCashierBuilds),
  };
}

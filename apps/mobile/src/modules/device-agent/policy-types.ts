// 设备管家策略的类型。字段与网页端 apps/web/src/types/deviceAgent.ts 同名同义（改那边要同步这里）。
// 员工 App 多一份 rawDocument：主后台返回的原始策略正文。保存时只在它上面覆盖改过的地方再整份提交，
// 这样旧版 App 不会把自己还不认识的新字段冲回默认值（主后台按强类型整份落库，缺的节按默认值存）。

import type { DeviceAgentLostNotice } from "./lost-notice";

export type JsonRecord = Record<string, unknown>;

/** 与主后台 SupportedRestrictions 一致（共 14 条）。 */
export type DeviceAgentRestriction =
  | "no_factory_reset"
  | "no_safe_boot"
  | "no_add_user"
  | "no_control_apps"
  | "no_modify_accounts"
  | "no_install_unknown_sources"
  | "no_config_date_time"
  | "no_network_reset"
  | "no_usb_file_transfer"
  | "no_airplane_mode"
  | "no_config_locale"
  | "no_config_vpn"
  | "no_config_tethering"
  | "no_config_screen_timeout";

export type DeviceAgentSystemUpdateType = "none" | "automatic" | "postpone" | "windowed";
export type DeviceAgentKioskSettingsAccess = "full" | "none";
export type DeviceAgentKioskSystemUi = "systemInfo" | "home" | "overview" | "notifications" | "powerMenu";

/** 版本发布中心里的一个收银正式包（版本号从新到旧）。 */
export interface DeviceAgentCashierBuild {
  versionCode: number;
  appVersion: string | null;
  completedAtUtc: string | null;
}

/** 只在每天这个时间段里升级，按每台平板的本机时间，允许跨午夜。起止是从零点算起的分钟数，只在 enabled 时有值。 */
export interface DeviceAgentUpgradeWindowPolicy {
  enabled: boolean;
  startMinutes: number | null;
  endMinutes: number | null;
}

/** 按门店圈定的范围：指定门店，或明确打开「全部」。门店留空不代表全部。 */
export interface DeviceAgentStoreScope {
  allStores: boolean;
  storeCodes: string[];
}

export interface DeviceAgentSwitchedScope extends DeviceAgentStoreScope {
  enabled: boolean;
}

export interface DeviceAgentCashierPolicy {
  enabled: boolean;
  targetVersionCode: number | null;
  pilotVersionCode: number | null;
  pilotStoreCodes: string[];
  blockUninstall: boolean;
  runtimePermissions: string[];
  upgradeWindow: DeviceAgentUpgradeWindowPolicy;
}

export interface DeviceAgentRustdeskPolicy {
  enabled: boolean;
  blockUninstall: boolean;
  reinstallIfForeignInstaller: boolean;
  pilotStoreCodes: string[];
  upgradeWindow: DeviceAgentUpgradeWindowPolicy;
}

export interface DeviceAgentSystemUpdatePolicy {
  type: DeviceAgentSystemUpdateType;
  startMinutes: number | null;
  endMinutes: number | null;
}

export interface DeviceAgentScreenPolicy {
  keyguardDisabled: boolean;
  stayOnWhilePluggedIn: boolean;
}

export interface DeviceAgentKioskBrowserPolicy {
  enabled: boolean;
  packageName: string;
  startUrl: string;
  allowedUrls: string[];
}

export interface DeviceAgentKioskPolicy extends DeviceAgentSwitchedScope {
  settingsAccess: DeviceAgentKioskSettingsAccess;
  systemUi: DeviceAgentKioskSystemUi[];
  autoLaunchCashier: boolean;
  enrollGraceMinutes: number;
  blockDebugging: boolean;
  browser: DeviceAgentKioskBrowserPolicy;
  extraPackages: string[];
  maintenancePackages: string[];
}

export interface DeviceAgentFindDevicePhotoPolicy extends DeviceAgentSwitchedScope {
  noticeAfterCapture: boolean;
}

export interface DeviceAgentFindDevicePolicy extends DeviceAgentSwitchedScope {
  photo: DeviceAgentFindDevicePhotoPolicy;
  /** 平板丢失时屏幕上写什么；查找设备关着也能先填好。 */
  lostNotice: DeviceAgentLostNotice;
}

/** 电池告警的判定阈值：都是整数，只给主后台判定用，不下发给平板。 */
export interface DeviceAgentBatteryThresholds {
  overheatC: number;
  hotDayMinutes: number;
  chronicHeatWatchDays: number;
  chronicHeatAlertDays: number;
  drainWatch60MinPercent: number;
  drainWatch4HourPercent: number;
  drainAlert2HourPercent: number;
  drainCriticalLevel: number;
  notChargingWatchMinutes: number;
  notChargingAlertMinutes: number;
  notChargingLevelCeiling: number;
  lowBatteryWatchLevel: number;
  lowBatteryAlertLevel: number;
  cycleCountWatch: number;
  cycleCountAlert: number;
}

export type DeviceAgentBatteryThresholdKey = keyof DeviceAgentBatteryThresholds;

export interface DeviceAgentBatteryPolicy {
  /** 0–60 的整数；0 表示只在每次同步时采一条。 */
  sampleIntervalMinutes: number;
  notify: { enabled: boolean };
  thresholds: DeviceAgentBatteryThresholds;
}

export interface DeviceAgentPolicyDocument {
  cashier: DeviceAgentCashierPolicy;
  rustdesk: DeviceAgentRustdeskPolicy;
  agent: DeviceAgentSwitchedScope;
  systemUpdate: DeviceAgentSystemUpdatePolicy;
  restrictions: DeviceAgentRestriction[];
  screen: DeviceAgentScreenPolicy;
  kiosk: DeviceAgentKioskPolicy;
  findDevice: DeviceAgentFindDevicePolicy;
  battery: DeviceAgentBatteryPolicy;
}

export interface DeviceAgentPolicy {
  /** 0 = 还没保存过策略，此时平板取不到策略、什么都不做。 */
  policyVersion: number;
  document: DeviceAgentPolicyDocument;
  /** 主后台返回的原始正文，保存时在它上面只覆盖改过的地方。 */
  rawDocument: JsonRecord;
  updatedAtUtc: string | null;
  updatedBy: string | null;
  /** 按当前策略现在下发会遇到的问题；非空时平板取策略失败并沿用上一份。 */
  problems: string[];
  /** 服务器上现在放着的管家安装包版本号；没有为 null，此时不能启用管家自升级。 */
  availableAgentVersionCode: number | null;
  availableRustdeskVersionCode: number | null;
  availableRustdeskPilotVersionCode: number | null;
  availableCashierBuilds: DeviceAgentCashierBuild[];
}

/** 总览里的 7 类，分 3 组（与网页端左侧导航一致）。 */
export type DeviceAgentPolicyCategory = "cashier" | "rustdesk" | "agent" | "kiosk" | "system" | "findDevice" | "battery";
export type DeviceAgentPolicyCategoryGroup = "apps" | "control" | "monitor";

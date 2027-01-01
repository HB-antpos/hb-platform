export type WpfReleaseChannel = "production" | "preview" | string;
export type WpfInstallerType = "exe" | "msi" | null;
export type WpfTargetScope = "all" | "stores" | "devices";

export interface WpfStoreSummary {
  storeGuid: string;
  storeCode: string;
  storeName: string;
}

export interface WpfDeviceSummary {
  deviceRegistrationId: number;
  systemDeviceNumber: string;
  storeCode: string;
  storeName: string;
  remarks: string | null;
}

export interface WpfRelease {
  id: string;
  version: string;
  channel: WpfReleaseChannel;
  fileName: string;
  fileSize: number | null;
  sha256: string | null;
  installerType: WpfInstallerType;
  installerArguments: string | null;
  downloadUrl: string | null;
  objectKey: string | null;
  releaseNotes: string | null;
  isActive: boolean;
  isCurrent: boolean;
  isRollback: boolean;
  forceUpdate: boolean;
  minimumSupportedVersion: string | null;
  targetVersion: string | null;
  targetScope: WpfTargetScope;
  targetStoreGuids: string[];
  targetDeviceRegistrationIds: number[];
  targetStoreSummaries: WpfStoreSummary[];
  targetDeviceSummaries: WpfDeviceSummary[];
  policyUpdatedAt: string | null;
  policyUpdatedBy: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface WpfReleasePage {
  items: WpfRelease[];
  total: number;
  page: number;
  pageSize: number;
}

export interface WpfReleaseQuery {
  channel: string;
  includeDisabled: boolean;
  page: number;
  pageSize: number;
}

export interface WpfReleaseUpdateRequest {
  downloadUrl?: string | null;
  sha256?: string | null;
  installerType?: Exclude<WpfInstallerType, null> | null;
  installerArguments?: string | null;
  releaseNotes?: string | null;
  isActive?: boolean;
}

export interface WpfReleasePolicyRequest {
  channel: string;
  targetVersion: string;
  minimumSupportedVersion: string;
  forceUpdate: boolean;
  isRollback: boolean;
  rollbackConfirmed?: boolean;
  targetScope: WpfTargetScope;
  targetStoreGuids: string[];
  targetDeviceRegistrationIds: number[];
}

export type WpfStoreOption = WpfStoreSummary;
export type WpfDeviceOption = WpfDeviceSummary;

export interface WpfDevicePage {
  items: WpfDeviceOption[];
  total: number;
  page: number;
  pageSize: number;
}

export interface WpfPolicySummary {
  channel: string;
  targetVersion: string;
  minimumSupportedVersion: string;
  forceUpdate: boolean;
  targetScope: WpfTargetScope;
  targetStoreGuids: string[];
  targetDeviceRegistrationIds: number[];
  targetStoreSummaries: WpfStoreSummary[];
  targetDeviceSummaries: WpfDeviceSummary[];
  policyUpdatedAt: string | null;
  policyUpdatedBy: string | null;
}

// ---- 推送规则：后台「指定机器 → 指定分店 → 默认策略」里的前两层，手机端可以看，也可以新增、修改、删除 ----

export type WpfUpdateRuleScope = "stores" | "devices";

/** 命中某条规则（或默认策略）的机器数，按机器最近一次上报的版本和目标版本比较。 */
export interface WpfUpdateRuleStats {
  total: number;
  /** 已是目标版本。 */
  latest: number;
  /** 低于目标版本，待升级。 */
  behind: number;
  /** 高于目标版本，下次检查更新会降级。 */
  ahead: number;
  /** 没上报过版本。 */
  unreported: number;
}

export interface WpfUpdateRule {
  id: string;
  channel: WpfReleaseChannel;
  name: string;
  targetVersion: string;
  minimumSupportedVersion: string | null;
  forceUpdate: boolean;
  targetScope: WpfUpdateRuleScope;
  /** 分店规则选中的分店；机器规则为空。 */
  targetStoreGuids: string[];
  /** 机器规则选中的机器登记号；分店规则为空。 */
  targetDeviceRegistrationIds: number[];
  targetStoreSummaries: WpfStoreSummary[];
  targetDeviceSummaries: WpfDeviceSummary[];
  updatedAt: string | null;
  updatedBy: string | null;
  /** 后台读不到机器名单时不返回统计。 */
  stats: WpfUpdateRuleStats | null;
}

export interface WpfUpdateRuleList {
  rules: WpfUpdateRule[];
  /** 没被任何规则命中、走默认策略的机器统计；没有默认策略或读不到机器名单时为 null。 */
  defaultPolicyStats: WpfUpdateRuleStats | null;
  /** 规则和默认策略都没覆盖到的机器数。 */
  notTargetedCount: number;
}

/** 新增 / 修改规则提交的内容。 */
export interface WpfUpdateRuleRequest {
  name: string;
  targetVersion: string;
  minimumSupportedVersion: string;
  forceUpdate: boolean;
  targetScope: WpfUpdateRuleScope;
  targetStoreGuids: string[];
  targetDeviceRegistrationIds: number[];
  /** 有机器会被降级时必须为 true，否则后台拒绝保存。 */
  downgradeConfirmed?: boolean;
}

export type WpfUpdateRuleImpactChange =
  | "upgrade"
  | "downgrade"
  | "unchanged"
  | "notTargeted";

/** 机器的目标版本来自哪里：某条规则、默认策略，或者哪条都没覆盖到（不推送）。 */
export type WpfUpdateRuleImpactSource = "rule" | "default" | "none";

/** 影响名单里的一台机器：保存（或删除）前后各走哪条、目标版本怎么变。 */
export interface WpfUpdateRuleImpactItem {
  deviceRegistrationId: number;
  systemDeviceNumber: string;
  storeCode: string;
  storeName: string;
  /** 机器最近一次上报的版本。 */
  currentVersion: string | null;
  beforeSource: WpfUpdateRuleImpactSource;
  beforeRuleName: string | null;
  beforeTargetVersion: string | null;
  afterSource: WpfUpdateRuleImpactSource;
  afterRuleName: string | null;
  afterTargetVersion: string | null;
  change: WpfUpdateRuleImpactChange;
}

export interface WpfUpdateRuleImpact {
  upgradeCount: number;
  downgradeCount: number;
  unchangedCount: number;
  notTargetedCount: number;
  unreportedCount: number;
  items: WpfUpdateRuleImpactItem[];
}

/** 范围冲突的一项：这家分店或这台机器已经在另一条规则里。 */
export interface WpfUpdateRuleTargetConflict {
  storeGuid: string | null;
  deviceRegistrationId: number | null;
  ruleId: string;
  ruleName: string | null;
}

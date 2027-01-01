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

// ---- 推送规则（只读）：后台「指定机器 → 指定分店 → 默认策略」里的前两层，手机端只看不改 ----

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

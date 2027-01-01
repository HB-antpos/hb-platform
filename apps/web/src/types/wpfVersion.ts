export type WpfReleaseChannel = 'production' | 'preview' | string

export type WpfInstallerType = 'exe' | 'msi'

export type WpfUpdateTargetScope = 'all' | 'stores' | 'devices'

export interface WpfTargetStoreSummary {
  storeGuid: string
  storeCode: string
  storeName: string
}

export interface WpfTargetDeviceSummary {
  deviceRegistrationId: number
  systemDeviceNumber: string
  storeCode: string
  storeName: string
  remarks: string | null
}

export interface WpfAppRelease {
  id: string
  version: string
  channel: WpfReleaseChannel
  fileName: string
  fileSize: number | null
  sha256: string | null
  installerType: WpfInstallerType | null
  installerArguments: string | null
  downloadUrl: string | null
  objectKey: string | null
  releaseNotes: string | null
  isActive: boolean
  isCurrent: boolean
  isRollback: boolean
  forceUpdate: boolean
  minimumSupportedVersion: string | null
  targetVersion: string | null
  targetScope: WpfUpdateTargetScope
  targetStoreGuids: string[]
  targetDeviceRegistrationIds: number[]
  targetStoreSummaries: WpfTargetStoreSummary[]
  targetDeviceSummaries: WpfTargetDeviceSummary[]
  policyUpdatedAt: string | null
  policyUpdatedBy: string | null
  createdAt: string | null
  updatedAt: string | null
}

export interface WpfAppReleasePagedResult {
  items: WpfAppRelease[]
  total: number
  page: number
  pageSize: number
}

export interface WpfReleaseUploadInitRequest {
  channel: WpfReleaseChannel
  version: string
  fileName: string
  fileSize: number
  sha256?: string | null
  contentType?: string | null
}

export interface WpfReleaseUploadInitRawResult {
  objectKey?: string | null
  cosObjectKey?: string | null
  downloadUrl?: string | null
  publicUrl?: string | null
  directUpload?: Record<string, unknown> | null
  multipartUpload?: Record<string, unknown> | null
}

export interface WpfReleaseUploadInitResult {
  uploadUrl: string
  uploadMethod: string
  objectKey: string
  downloadUrl: string
  headers: Record<string, string>
}

export interface CreateWpfAppReleaseRequest {
  version: string
  channel: WpfReleaseChannel
  fileName: string
  fileSize: number
  sha256?: string | null
  installerType: WpfInstallerType
  installerArguments?: string | null
  objectKey: string
  downloadUrl: string
  releaseNotes?: string | null
}

export interface WpfAppReleaseUpdateRequest {
  downloadUrl?: string | null
  sha256?: string | null
  installerType?: WpfInstallerType | null
  installerArguments?: string | null
  releaseNotes?: string | null
  isActive?: boolean | null
}

export interface WpfReleasePolicyRequest {
  channel: WpfReleaseChannel
  targetVersion: string
  minimumSupportedVersion: string
  forceUpdate: boolean
  isRollback: boolean
  rollbackConfirmed?: boolean
  targetScope: WpfUpdateTargetScope
  targetStoreGuids: string[]
  targetDeviceRegistrationIds: number[]
}

export interface WpfTargetStoreOption {
  storeGuid: string
  storeCode: string
  storeName: string
}

export interface WpfTargetDeviceOption {
  deviceRegistrationId: number
  systemDeviceNumber: string
  storeCode: string
  storeName: string
  remarks: string | null
}

export interface WpfTargetDevicePagedResult {
  items: WpfTargetDeviceOption[]
  total: number
  page: number
  pageSize: number
}

export interface WpfUpdateCheckResponse {
  updateAvailable: boolean
  forceUpdate: boolean
  isRollback: boolean
  currentVersion: string | null
  targetVersion: string | null
  minimumSupportedVersion: string | null
  downloadUrl: string | null
  fileName: string | null
  fileSize: number | null
  sha256: string | null
  installerType: WpfInstallerType | null
  installerArguments: string | null
  releaseNotes: string | null
}

// ---- 额外推送规则：默认策略之外，指定分店 / 指定机器各走各的版本 ----

/** 额外规则只有这两种范围；「全部机器」只属于默认策略。 */
export type WpfUpdateRuleScope = 'stores' | 'devices'

/** 命中某条规则（或默认策略）的机器数，按机器最近一次上报的版本和目标版本比较。 */
export interface WpfUpdateRuleStats {
  total: number
  latest: number
  behind: number
  ahead: number
  unreported: number
}

export interface WpfUpdateRule {
  id: string
  channel: WpfReleaseChannel
  name: string
  targetVersion: string
  minimumSupportedVersion: string | null
  forceUpdate: boolean
  targetScope: WpfUpdateRuleScope
  targetStoreGuids: string[]
  targetDeviceRegistrationIds: number[]
  targetStoreSummaries: WpfTargetStoreSummary[]
  targetDeviceSummaries: WpfTargetDeviceSummary[]
  updatedAt: string | null
  updatedBy: string | null
  /** 没有机器名单时后端不返回统计。 */
  stats: WpfUpdateRuleStats | null
}

export interface WpfUpdateRuleList {
  rules: WpfUpdateRule[]
  defaultPolicyStats: WpfUpdateRuleStats | null
  notTargetedCount: number
}

export interface WpfUpdateRuleRequest {
  name: string
  targetVersion: string
  minimumSupportedVersion: string
  forceUpdate: boolean
  targetScope: WpfUpdateRuleScope
  targetStoreGuids: string[]
  targetDeviceRegistrationIds: number[]
  downgradeConfirmed?: boolean
}

export type WpfUpdateRuleImpactChange = 'upgrade' | 'downgrade' | 'unchanged' | 'notTargeted'

export type WpfUpdateRuleImpactSource = 'rule' | 'default' | 'none'

export interface WpfUpdateRuleImpactItem {
  deviceRegistrationId: number
  systemDeviceNumber: string
  storeCode: string
  storeName: string
  currentVersion: string | null
  beforeSource: WpfUpdateRuleImpactSource
  beforeRuleName: string | null
  beforeTargetVersion: string | null
  afterSource: WpfUpdateRuleImpactSource
  afterRuleName: string | null
  afterTargetVersion: string | null
  change: WpfUpdateRuleImpactChange
}

export interface WpfUpdateRuleImpact {
  upgradeCount: number
  downgradeCount: number
  unchangedCount: number
  notTargetedCount: number
  unreportedCount: number
  items: WpfUpdateRuleImpactItem[]
}

/** 范围冲突的一项：这家分店或这台机器已经在另一条规则里。 */
export interface WpfUpdateRuleTargetConflict {
  storeGuid: string | null
  deviceRegistrationId: number | null
  ruleId: string
  ruleName: string | null
}

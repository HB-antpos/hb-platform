export type AppUpdateApp = 'mobile-ios' | 'pos-ipad' | 'pos-handheld'
export type AppUpdateTargetScope = 'all' | 'stores'

export interface IosAppStoreRelease {
  id: string
  app: AppUpdateApp
  appStoreId: string
  bundleIdentifier: string
  version: string
  buildNumber: string
  storefront: string
  appStoreUrl: string
  appleVerifiedAtUtc: string
  createdAt: string
  createdBy: string | null
}

export interface IosAppStoreReleaseCreateRequest {
  app: AppUpdateApp
  appStoreId: string
  buildNumber: string
  storefront: string
}

export interface NativeUpdatePolicyRequest {
  expectedPolicyVersion: number
  enabled: boolean
  releaseId: string | null
  minimumSupportedVersion: string | null
  releaseMessage: string | null
}

export interface MobileIosNativeUpdatePolicyRequest extends NativeUpdatePolicyRequest {
  minimumSupportedBuildNumber: number | null
}

export interface PosIpadNativeUpdatePolicyRequest extends NativeUpdatePolicyRequest {
  minimumSupportedBuildNumber: number | null
  targetScope: AppUpdateTargetScope
  targetStoreGuids: string[]
}

export interface NativeUpdatePolicy {
  id: string | null
  enabled: boolean
  policyVersion: number
  releaseId: string | null
  latestVersion: string | null
  minimumSupportedVersion: string | null
  minimumSupportedBuildNumber: number | null
  appStoreUrl: string | null
  releaseMessage: string | null
  targetScope: AppUpdateTargetScope
  targetStoreGuids: string[]
  updatedAt: string | null
  updatedBy: string | null
}

export interface AppUpdateTargetStoreOption {
  storeGuid: string
  storeCode: string
  storeName: string
}

/**
 * HB POS 大屏收银 OTA 的平台维度：同一套代码（EAS 项目 hb-pos-ipad）跑在 iPad 与安卓平板上，
 * EAS Update 按平台分别产出更新，所以发布、全局基线、分店 / 设备覆盖都按平台隔离。
 * ios = iPad（后端缺省值），android = 安卓平板。
 */
export type PosIpadOtaPlatform = 'ios' | 'android'

export interface PosIpadOtaRelease {
  id: string
  environment: string
  platform: PosIpadOtaPlatform
  updateGroupId: string
  /** iPad 发布的 EAS update ID；安卓发布为 null。 */
  iosUpdateId: string | null
  /** 安卓平板发布的 EAS update ID；iPad 发布为 null。 */
  androidUpdateId: string | null
  channel: string
  runtimeVersion: string
  gitCommitHash: string | null
  dashboardUrl: string | null
  publishedAtUtc: string
  isRollback: boolean
  rollbackOfReleaseId: string | null
  createdAt: string
  createdBy: string | null
}

export interface PosIpadOtaRolloutRequest {
  expectedPolicyVersion: number
  enabled: boolean
  releaseId: string | null
  forceUpdate: boolean
  targetScope: AppUpdateTargetScope
  targetStoreGuids: string[]
  releaseMessage: string | null
}

/** 每个平台各有一条全局基线；platform 标明这条基线属于哪个平台。 */
export interface PosIpadOtaRollout {
  id: string | null
  platform: PosIpadOtaPlatform
  enabled: boolean
  policyVersion: number
  releaseId: string | null
  forceUpdate: boolean
  targetScope: AppUpdateTargetScope
  targetStoreGuids: string[]
  releaseMessage: string | null
  release: PosIpadOtaRelease | null
  updatedAt: string | null
  updatedBy: string | null
}

// iPad OTA 覆盖层：在全局基线之上把某个分店 / 某台 iPad 单独指到另一个登记发布，优先级 设备 → 分店 → 基线。
export type PosIpadOtaAssignmentTargetType = 'store' | 'device'

export interface PosIpadOtaAssignment {
  id: string
  /** 覆盖的平台由所选发布决定，创建 / 修改请求体不带平台。 */
  platform: PosIpadOtaPlatform
  targetType: PosIpadOtaAssignmentTargetType
  storeGuid: string | null
  storeCode: string | null
  storeName: string | null
  deviceRegistrationId: number | null
  deviceNumber: string | null
  deviceRemarks: string | null
  deviceAppVersion: string | null
  enabled: boolean
  expiresAtUtc: string | null
  isExpired: boolean
  policyVersion: number
  releaseId: string
  release: PosIpadOtaRelease | null
  forceUpdate: boolean
  releaseMessage: string | null
  note: string | null
  updatedAt: string | null
  updatedBy: string | null
}

/** 创建覆盖：目标类型与目标必填；修改覆盖：目标不可变，只带版本与投放字段。 */
export interface PosIpadOtaAssignmentCreateRequest {
  targetType: PosIpadOtaAssignmentTargetType
  storeGuid: string | null
  deviceRegistrationId: number | null
  releaseId: string
  forceUpdate: boolean
  releaseMessage: string | null
  note: string | null
  expiresAtUtc: string | null
  enabled: boolean
}

export interface PosIpadOtaAssignmentUpdateRequest {
  expectedPolicyVersion: number
  releaseId: string
  forceUpdate: boolean
  releaseMessage: string | null
  note: string | null
  expiresAtUtc: string | null
  enabled: boolean
}

export interface PosIpadOtaTargetDeviceOption {
  deviceRegistrationId: number
  systemDeviceNumber: string
  storeCode: string | null
  storeName: string | null
  remarks: string | null
  appVersion: string | null
  isOnline: boolean
  lastHeartbeatAt: string | null
}

export interface PosIpadOtaTargetDeviceQuery {
  storeGuid?: string | null
  keyword?: string | null
  page?: number
  pageSize?: number
}

export interface PosIpadOtaTargetDevicePage {
  items: PosIpadOtaTargetDeviceOption[]
  total: number
  page: number
  pageSize: number
}

// Mobile 安卓原生「最低支持构建号」策略：只按 versionCode 判定，不登记发布事实，
// 目标包固定为当前公开的 production 安卓包（latestBuild）。
export interface MobileAndroidLatestBuild {
  easBuildId: string
  appVersion: string
  appBuildVersion: number
  completedAt: string | null
}

/**
 * 安卓原生强制策略的投放作用域。只有安卓 Pad POS 支持 stores / devices（灰度强制安装）；
 * Mobile 安卓恒为 all。单独成类型，避免把 iPad 策略的 all | stores 一并放宽。
 */
export type AndroidNativeTargetScope = 'all' | 'stores' | 'devices'

/** 后端随策略返回的已选设备可读信息，管理页直接显示设备编号而不是注册 ID。 */
export interface AndroidNativeTargetDevice {
  deviceRegistrationId: number
  systemDeviceNumber: string
  storeCode: string | null
  remarks: string | null
}

export interface MobileAndroidNativeUpdatePolicy {
  enabled: boolean
  minimumSupportedBuildNumber: number | null
  releaseMessage: string | null
  targetScope: AndroidNativeTargetScope
  targetStoreGuids: string[]
  targetDeviceRegistrationIds: number[]
  targetDevices: AndroidNativeTargetDevice[]
  policyVersion: number
  updatedAt: string | null
  updatedBy: string | null
  latestBuild: MobileAndroidLatestBuild | null
}

export interface MobileAndroidNativeUpdatePolicyRequest {
  expectedPolicyVersion: number
  enabled: boolean
  minimumSupportedBuildNumber: number | null
  releaseMessage: string | null
  /**
   * 仅安卓 Pad POS 传：不传 = 后端保持现有灰度范围（旧管理页不会把灰度放大到全量）；
   * 本页一律显式传，包括「全部」。Mobile 安卓不传。
   */
  targetScope?: AndroidNativeTargetScope
  targetStoreGuids?: string[]
  targetDeviceRegistrationIds?: number[]
}

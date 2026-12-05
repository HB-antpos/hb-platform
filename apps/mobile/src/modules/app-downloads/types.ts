export type AppDownloadsSection =
  | "mobile-native"
  | "mobile-ota"
  | "ipad-native"
  | "ipad-ota"
  | "android-pad-native"
  | "android-pad-ota"
  | "pos-handheld";

export type AppDownloadEnvironment = "production" | "preview";
export type AppDownloadPlatform = "android" | "ios";
// pos-ipad = 安卓平板大屏收银的 APK（与 iPad 同一 EAS 项目，后端 AppKey 为 pos-ipad）。
export type AppDownloadAppKey = "mobile" | "pos-handheld" | "pos-ipad";
/** 大屏收银 OTA 的平台维度：ios = iPad，android = 安卓平板；两个平台的数据各自独立。 */
export type PosOtaPlatform = "ios" | "android";
export type AppUpdateApp = "mobile-ios" | "pos-ipad" | "pos-handheld";
export type TargetScope = "all" | "stores";
export type PolicyLane =
  | "android-native"
  | "ios-native"
  | "android-ota"
  | "ios-ota";

export interface AppBuild {
  id: string;
  appKey: AppDownloadAppKey;
  appVersion: string | null;
  appBuildVersion: string | null;
  platform: string | null;
  status: string | null;
  buildProfile: string | null;
  channel: string | null;
  runtimeVersion: string | null;
  artifactUrl: string | null;
  originalArtifactUrl: string | null;
  cosArtifactUrl: string | null;
  cosObjectKey: string | null;
  cosMirrorStatus: string | null;
  cosMirrorError: string | null;
  cosMirroredAt: string | null;
  gitCommitHash: string | null;
  buildDetailsPageUrl: string | null;
  createdAt: string | null;
  completedAt: string | null;
  expirationDate: string | null;
}

export interface Paged<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export interface OtaRelease {
  id: string;
  appKey: "mobile" | "pos-handheld";
  environment: AppDownloadEnvironment;
  platform: AppDownloadPlatform;
  clientChannel: string;
  releaseChannel: string;
  runtimeVersion: string;
  updateGroupId: string;
  updateId: string;
  message: string | null;
  dashboardUrl: string | null;
  publishedAtUtc: string;
  isRollback: boolean;
  /** 旧版登记的发布：只读展示，不能再被选为目标（同 Web）。 */
  legacy: boolean;
}

/** 按 Runtime 挂在员工端 OTA 策略上的附加目标：只读，保存策略时后端按「未提交即保留」处理。 */
export interface OtaAdditionalTarget {
  targetReleaseId: string;
  targetRuntimeVersion: string | null;
}

export interface OtaPolicy {
  id: string | null;
  environment: AppDownloadEnvironment;
  platform: AppDownloadPlatform;
  enabled: boolean;
  required: boolean;
  policyVersion: number;
  targetReleaseId: string | null;
  targetRuntimeVersion: string | null;
  releaseMessage: string | null;
  targetRelease: OtaRelease | null;
  additionalTargets: OtaAdditionalTarget[];
  updatedAt: string | null;
  updatedBy: string | null;
}

export interface NativeRelease {
  id: string;
  app: AppUpdateApp;
  appStoreId: string;
  bundleIdentifier: string;
  version: string;
  buildNumber: string;
  storefront: string;
  appStoreUrl: string;
  appleVerifiedAtUtc: string;
  createdAt: string;
}

export interface NativePolicy {
  id: string | null;
  enabled: boolean;
  policyVersion: number;
  releaseId: string | null;
  latestVersion: string | null;
  minimumSupportedVersion: string | null;
  minimumSupportedBuildNumber: number | null;
  appStoreUrl: string | null;
  releaseMessage: string | null;
  targetScope: TargetScope;
  targetStoreGuids: string[];
  updatedAt: string | null;
  updatedBy: string | null;
}

export interface StoreOption {
  storeGuid: string;
  storeCode: string;
  storeName: string;
}

export interface IpadOtaRelease {
  id: string;
  environment: string;
  platform: PosOtaPlatform;
  updateGroupId: string;
  // 两个 update ID 互斥：iPad 发布只有 iosUpdateId，安卓平板发布只有 androidUpdateId。
  iosUpdateId: string | null;
  androidUpdateId: string | null;
  channel: string;
  runtimeVersion: string;
  dashboardUrl: string | null;
  publishedAtUtc: string;
  isRollback: boolean;
}

export interface IpadOtaRollout {
  id: string | null;
  platform: PosOtaPlatform;
  enabled: boolean;
  policyVersion: number;
  releaseId: string | null;
  forceUpdate: boolean;
  targetScope: TargetScope;
  targetStoreGuids: string[];
  releaseMessage: string | null;
  release: IpadOtaRelease | null;
  updatedAt: string | null;
  updatedBy: string | null;
}

export type IpadOtaAssignmentTargetType = "store" | "device";

/** 大屏收银 OTA 的分店 / 设备覆盖（指派）：优先级 设备 > 分店 > 全局基线。 */
export interface IpadOtaAssignment {
  id: string;
  platform: PosOtaPlatform;
  targetType: IpadOtaAssignmentTargetType;
  storeGuid: string | null;
  storeCode: string | null;
  storeName: string | null;
  deviceRegistrationId: number | null;
  deviceNumber: string | null;
  deviceRemarks: string | null;
  deviceAppVersion: string | null;
  enabled: boolean;
  expiresAtUtc: string | null;
  isExpired: boolean;
  policyVersion: number;
  releaseId: string;
  release: IpadOtaRelease | null;
  forceUpdate: boolean;
  releaseMessage: string | null;
  note: string | null;
  updatedAt: string | null;
  updatedBy: string | null;
}

/** 指派 / 安卓平板原生策略的设备候选（服务端分页搜索）。 */
export interface IpadOtaTargetDevice {
  deviceRegistrationId: number;
  systemDeviceNumber: string;
  storeCode: string | null;
  storeName: string | null;
  remarks: string | null;
  appVersion: string | null;
  isOnline: boolean;
  lastHeartbeatAt: string | null;
}

/** 指派编辑表单；到期时间用本地时区的 YYYY-MM-DD HH:mm 文本，留空表示长期有效。 */
export interface IpadOtaAssignmentForm {
  targetType: IpadOtaAssignmentTargetType;
  /** 分店覆盖：目标分店；设备覆盖：用来筛选候选设备的分店（不随请求提交）。 */
  storeGuid: string;
  deviceRegistrationId: number | null;
  releaseId: string;
  forceUpdate: boolean;
  releaseMessage: string;
  note: string;
  expiresAt: string;
  enabled: boolean;
}

/** 安卓原生「最低支持构建号」策略服务的两个终端：员工 App 安卓、安卓平板大屏收银。 */
export type AndroidNativePolicyApp = "mobile-android" | "pos-ipad-android";
export type AndroidNativeTargetScope = "all" | "stores" | "devices";

export interface AndroidNativeLatestBuild {
  easBuildId: string;
  appVersion: string;
  appBuildVersion: number;
  completedAt: string | null;
}

export interface AndroidNativeTargetDevice {
  deviceRegistrationId: number;
  systemDeviceNumber: string;
  storeCode: string | null;
  remarks: string | null;
}

export interface AndroidNativePolicy {
  enabled: boolean;
  minimumSupportedBuildNumber: number | null;
  releaseMessage: string | null;
  targetScope: AndroidNativeTargetScope;
  targetStoreGuids: string[];
  targetDeviceRegistrationIds: number[];
  /** 后端随策略返回的已选设备信息，用来把注册 ID 显示成设备编号。 */
  targetDevices: AndroidNativeTargetDevice[];
  policyVersion: number;
  updatedAt: string | null;
  updatedBy: string | null;
  /** 当前公开的 production 安卓包；没有时不能启用强制更新。 */
  latestBuild: AndroidNativeLatestBuild | null;
}

export interface AndroidNativePolicyForm {
  enabled: boolean;
  minimumSupportedBuildNumber: string;
  releaseMessage: string;
  targetScope: AndroidNativeTargetScope;
  targetStoreGuids: string[];
  targetDeviceRegistrationIds: number[];
}

export interface HandheldCandidate {
  id: string;
  lane: PolicyLane;
  platform: AppDownloadPlatform;
  kind: "native" | "ota";
  version: string | null;
  buildNumber: string | null;
  runtimeVersion: string | null;
  channel: string | null;
  updateId: string | null;
  updateGroupId: string | null;
  message: string | null;
  dashboardUrl: string | null;
  downloadUrl: string | null;
  appStoreUrl: string | null;
  createdAt: string;
  activatable: boolean;
  blockedReason: string | null;
}

export interface HandheldPolicy {
  id: string | null;
  lane: PolicyLane;
  enabled: boolean;
  required: boolean;
  policyVersion: number;
  candidateId: string | null;
  candidateValid: boolean;
  blockedReason: string | null;
  candidate: HandheldCandidate | null;
  minimumSupportedVersion: string | null;
  minimumSupportedBuildNumber: number | null;
  releaseMessage: string | null;
  /** 策略是否已由数据库托管（显式 managed 或已有策略行）；否则仍走旧版回退。 */
  managed: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
}

export interface Revision {
  id: string;
  policyVersion: number;
  operation: string;
  snapshotJson: string;
  createdAt: string;
  createdBy: string | null;
  lane?: PolicyLane;
}

export interface NativePolicyForm {
  enabled: boolean;
  required?: boolean;
  releaseId: string;
  minimumSupportedVersion: string;
  minimumSupportedBuildNumber: string;
  releaseMessage: string;
  targetScope: TargetScope;
  targetStoreGuids: string[];
}

export interface OtaPolicyForm {
  enabled: boolean;
  required: boolean;
  targetReleaseId: string;
  releaseMessage: string;
  targetScope?: TargetScope;
  targetStoreGuids?: string[];
}

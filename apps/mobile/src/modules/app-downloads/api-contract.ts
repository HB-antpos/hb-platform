import { unwrapApiEnvelope } from "../../shared/api/api-envelope";
import type {
  AndroidNativeLatestBuild,
  AndroidNativePolicy,
  AndroidNativePolicyApp,
  AndroidNativeTargetDevice,
  AppBuild,
  AppDownloadAppKey,
  AppDownloadEnvironment,
  AppDownloadPlatform,
  AppUpdateApp,
  HandheldCandidate,
  HandheldPolicy,
  IpadOtaAssignment,
  IpadOtaRelease,
  IpadOtaRollout,
  IpadOtaTargetDevice,
  NativePolicy,
  NativeRelease,
  OtaAdditionalTarget,
  OtaPolicy,
  OtaRelease,
  Paged,
  PosOtaPlatform,
  Revision,
  StoreOption,
} from "./types";

type RecordValue = Record<string, unknown>;
const record = (value: unknown): RecordValue =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as RecordValue)
    : {};
const str = (value: unknown) =>
  typeof value === "string" || typeof value === "number" ? String(value) : null;
const nullable = (value: unknown) => str(value)?.trim() || null;
const bool = (value: unknown) => value === true || value === "true";
const num = (value: unknown, fallback = 0) =>
  Number.isFinite(Number(value)) ? Number(value) : fallback;
const list = (value: unknown, key = "items") =>
  Array.isArray(value)
    ? value
    : Array.isArray(record(value)[key])
      ? (record(value)[key] as unknown[])
      : [];
const unwrap = (value: unknown) => unwrapApiEnvelope(value);
const INT32_MAX = 2_147_483_647;
/** 非负 int32；空值或非法值一律 null（同 Web nullableInt32）。 */
const nullableInt32 = (value: unknown) => {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= INT32_MAX
    ? parsed
    : null;
};
const strings = (value: unknown) =>
  Array.isArray(value)
    ? value.filter((v): v is string => typeof v === "string")
    : [];
const audit = (r: RecordValue) => ({
  updatedAt: nullable(r.updatedAt),
  updatedBy: nullable(r.updatedBy),
});

function page<T>(
  value: unknown,
  map: (v: unknown) => T,
  key = "items",
): Paged<T> {
  const payload = unwrap(value);
  const raw = record(payload);
  const items = Array.isArray(payload)
    ? payload
    : Array.isArray(raw[key])
      ? (raw[key] as unknown[])
      : Array.isArray(raw.list)
        ? raw.list
        : Array.isArray(raw.data)
          ? raw.data
          : [];
  return {
    items: items.map(map),
    total: num(raw.total ?? raw.totalCount, items.length),
    page: num(raw.page, 1),
    pageSize: num(raw.pageSize, 20),
  };
}
function build(value: unknown): AppBuild {
  const r = record(value);
  return {
    id: str(r.id) ?? "",
    appKey:
      r.appKey === "pos-handheld"
        ? "pos-handheld"
        : r.appKey === "pos-ipad"
          ? "pos-ipad"
          : "mobile",
    appVersion: nullable(r.appVersion),
    appBuildVersion: nullable(r.appBuildVersion),
    platform: nullable(r.platform),
    status: nullable(r.status),
    buildProfile: nullable(r.buildProfile),
    channel: nullable(r.channel),
    runtimeVersion: nullable(r.runtimeVersion),
    artifactUrl: nullable(r.artifactUrl),
    cosArtifactUrl: nullable(r.cosArtifactUrl),
    cosObjectKey: nullable(r.cosObjectKey),
    originalArtifactUrl: nullable(r.originalArtifactUrl),
    cosMirrorStatus: nullable(r.cosMirrorStatus),
    cosMirrorError: nullable(r.cosMirrorError),
    cosMirroredAt: nullable(r.cosMirroredAt),
    gitCommitHash: nullable(r.gitCommitHash),
    buildDetailsPageUrl: nullable(r.buildDetailsPageUrl),
    createdAt: nullable(r.createdAt),
    completedAt: nullable(r.completedAt),
    expirationDate: nullable(r.expirationDate),
  };
}
function otaRelease(value: unknown): OtaRelease {
  const r = record(value);
  return {
    id: str(r.id) ?? "",
    appKey: r.appKey === "pos-handheld" ? "pos-handheld" : "mobile",
    environment: r.environment === "preview" ? "preview" : "production",
    platform: r.platform === "ios" ? "ios" : "android",
    clientChannel: str(r.clientChannel) ?? "",
    releaseChannel: str(r.releaseChannel) ?? "",
    runtimeVersion: str(r.runtimeVersion) ?? "",
    updateGroupId: str(r.updateGroupId) ?? "",
    updateId: str(r.updateId) ?? "",
    message: nullable(r.message),
    dashboardUrl: nullable(r.dashboardUrl),
    publishedAtUtc: str(r.publishedAtUtc) ?? "",
    isRollback: bool(r.isRollback),
    legacy: bool(r.legacy),
  };
}
/** 附加目标只用于展示与确认；缺少发布 ID 的异常项直接丢弃。 */
function additionalTargets(value: unknown): OtaAdditionalTarget[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const r = record(item);
    const targetReleaseId = nullable(r.targetReleaseId);
    return targetReleaseId
      ? [
          {
            targetReleaseId,
            targetRuntimeVersion: nullable(r.targetRuntimeVersion),
          },
        ]
      : [];
  });
}
function otaPolicy(value: unknown): OtaPolicy {
  const r = record(value);
  return {
    id: nullable(r.id),
    environment: r.environment === "preview" ? "preview" : "production",
    platform: r.platform === "ios" ? "ios" : "android",
    enabled: bool(r.enabled),
    required: bool(r.required),
    policyVersion: num(r.policyVersion),
    targetReleaseId: nullable(r.targetReleaseId),
    targetRuntimeVersion: nullable(r.targetRuntimeVersion),
    releaseMessage: nullable(r.releaseMessage),
    targetRelease: r.targetRelease ? otaRelease(r.targetRelease) : null,
    additionalTargets: additionalTargets(r.additionalTargets),
    ...audit(r),
  };
}
function nativeRelease(value: unknown): NativeRelease {
  const r = record(value);
  return {
    id: str(r.id) ?? "",
    app:
      r.app === "pos-ipad"
        ? "pos-ipad"
        : r.app === "pos-handheld"
          ? "pos-handheld"
          : "mobile-ios",
    appStoreId: str(r.appStoreId) ?? "",
    bundleIdentifier: str(r.bundleIdentifier) ?? "",
    version: str(r.version) ?? "",
    buildNumber: str(r.buildNumber) ?? "",
    storefront: str(r.storefront) ?? "",
    appStoreUrl: str(r.appStoreUrl) ?? "",
    appleVerifiedAtUtc: str(r.appleVerifiedAtUtc) ?? "",
    createdAt: str(r.createdAt) ?? "",
  };
}
function nativePolicy(value: unknown): NativePolicy {
  const r = record(value);
  return {
    id: nullable(r.id),
    enabled: bool(r.enabled),
    policyVersion: num(r.policyVersion),
    releaseId: nullable(r.releaseId),
    latestVersion: nullable(r.latestVersion),
    minimumSupportedVersion: nullable(r.minimumSupportedVersion),
    minimumSupportedBuildNumber:
      r.minimumSupportedBuildNumber == null
        ? null
        : num(r.minimumSupportedBuildNumber),
    appStoreUrl: nullable(r.appStoreUrl),
    releaseMessage: nullable(r.releaseMessage),
    targetScope: r.targetScope === "stores" ? "stores" : "all",
    targetStoreGuids: Array.isArray(r.targetStoreGuids)
      ? r.targetStoreGuids.filter((v): v is string => typeof v === "string")
      : [],
    updatedAt: nullable(r.updatedAt),
    updatedBy: nullable(r.updatedBy),
  };
}
function storeOption(value: unknown): StoreOption {
  const r = record(value);
  return {
    storeGuid: str(r.storeGuid) ?? "",
    storeCode: str(r.storeCode) ?? "",
    storeName: str(r.storeName) ?? "",
  };
}
/**
 * 大屏收银 OTA 平台：只认 android（忽略大小写与空白），其余（含缺失）一律按 ios。
 * 与后端「不传 platform 按 ios」一致；旧接口不返回 platform，旧数据也都是 iPad。
 */
function posOtaPlatform(value: unknown): PosOtaPlatform {
  return typeof value === "string" && value.trim().toLowerCase() === "android"
    ? "android"
    : "ios";
}
function ipadRelease(value: unknown): IpadOtaRelease {
  const r = record(value);
  return {
    id: str(r.id) ?? "",
    environment: str(r.environment) ?? "",
    platform: posOtaPlatform(r.platform),
    updateGroupId: str(r.updateGroupId) ?? "",
    iosUpdateId: nullable(r.iosUpdateId),
    androidUpdateId: nullable(r.androidUpdateId),
    channel: str(r.channel) ?? "",
    runtimeVersion: str(r.runtimeVersion) ?? "",
    dashboardUrl: nullable(r.dashboardUrl),
    publishedAtUtc: str(r.publishedAtUtc) ?? "",
    isRollback: bool(r.isRollback),
  };
}
function ipadRollout(value: unknown): IpadOtaRollout {
  const r = record(value);
  return {
    id: nullable(r.id),
    platform: posOtaPlatform(r.platform),
    enabled: bool(r.enabled),
    policyVersion: num(r.policyVersion),
    releaseId: nullable(r.releaseId),
    forceUpdate: bool(r.forceUpdate),
    targetScope: r.targetScope === "stores" ? "stores" : "all",
    targetStoreGuids: Array.isArray(r.targetStoreGuids)
      ? r.targetStoreGuids.filter((v): v is string => typeof v === "string")
      : [],
    releaseMessage: nullable(r.releaseMessage),
    release: r.release ? ipadRelease(r.release) : null,
    ...audit(r),
  };
}
function ipadAssignment(value: unknown): IpadOtaAssignment {
  const r = record(value);
  const release = r.release;
  return {
    id: str(r.id) ?? "",
    platform: posOtaPlatform(r.platform),
    targetType: r.targetType === "device" ? "device" : "store",
    storeGuid: nullable(r.storeGuid),
    storeCode: nullable(r.storeCode),
    storeName: nullable(r.storeName),
    deviceRegistrationId: nullableInt32(r.deviceRegistrationId),
    deviceNumber: nullable(r.deviceNumber),
    deviceRemarks: nullable(r.deviceRemarks),
    deviceAppVersion: nullable(r.deviceAppVersion),
    enabled: bool(r.enabled),
    expiresAtUtc: nullable(r.expiresAtUtc),
    isExpired: bool(r.isExpired),
    policyVersion: num(r.policyVersion),
    releaseId: str(r.releaseId) ?? "",
    release:
      release && typeof release === "object" && !Array.isArray(release)
        ? ipadRelease(release)
        : null,
    forceUpdate: bool(r.forceUpdate),
    releaseMessage: nullable(r.releaseMessage),
    note: nullable(r.note),
    ...audit(r),
  };
}
function ipadTargetDevice(value: unknown): IpadOtaTargetDevice {
  const r = record(value);
  return {
    deviceRegistrationId: nullableInt32(r.deviceRegistrationId) ?? 0,
    systemDeviceNumber: str(r.systemDeviceNumber) ?? "",
    storeCode: nullable(r.storeCode),
    storeName: nullable(r.storeName),
    remarks: nullable(r.remarks),
    appVersion: nullable(r.appVersion),
    isOnline: bool(r.isOnline),
    lastHeartbeatAt: nullable(r.lastHeartbeatAt),
  };
}
function androidLatestBuild(value: unknown): AndroidNativeLatestBuild | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const r = record(value);
  // versionCode 必须是正整数，否则视为没有可用公开包，避免放开一个装不上的最低构建号（同 Web）。
  const appBuildVersion = nullableInt32(r.appBuildVersion);
  if (appBuildVersion === null || appBuildVersion < 1) return null;
  return {
    easBuildId: str(r.easBuildId) ?? "",
    appVersion: str(r.appVersion) ?? "",
    appBuildVersion,
    completedAt: nullable(r.completedAt),
  };
}
function androidTargetDevice(value: unknown): AndroidNativeTargetDevice {
  const r = record(value);
  return {
    deviceRegistrationId: num(r.deviceRegistrationId),
    systemDeviceNumber: str(r.systemDeviceNumber) ?? "",
    storeCode: nullable(r.storeCode),
    remarks: nullable(r.remarks),
  };
}
/** 安卓原生最低构建号策略：员工 App 安卓与安卓平板大屏收银同一形状。 */
function androidNativePolicy(value: unknown): AndroidNativePolicy {
  const r = record(value);
  return {
    enabled: bool(r.enabled),
    minimumSupportedBuildNumber: nullableInt32(r.minimumSupportedBuildNumber),
    releaseMessage: nullable(r.releaseMessage),
    // 旧后端不返回作用域字段、或返回未知值：一律按 all，不臆造灰度范围。
    targetScope:
      r.targetScope === "stores" || r.targetScope === "devices"
        ? r.targetScope
        : "all",
    targetStoreGuids: strings(r.targetStoreGuids),
    targetDeviceRegistrationIds: Array.isArray(r.targetDeviceRegistrationIds)
      ? r.targetDeviceRegistrationIds.filter(
          (v): v is number => Number.isInteger(v) && Number(v) > 0,
        )
      : [],
    targetDevices: Array.isArray(r.targetDevices)
      ? r.targetDevices
          .map(androidTargetDevice)
          .filter((device) => device.deviceRegistrationId > 0)
      : [],
    policyVersion: num(r.policyVersion),
    ...audit(r),
    latestBuild: androidLatestBuild(r.latestBuild),
  };
}
function normalizeLane(
  value: unknown,
  platform: unknown = "android",
  kind: unknown = "native",
): HandheldCandidate["lane"] {
  const lane = String(value ?? "")
    .trim()
    .toLowerCase();
  if (["android-native", "ios-native", "android-ota", "ios-ota"].includes(lane))
    return lane as HandheldCandidate["lane"];
  return `${String(platform).toLowerCase() === "ios" ? "ios" : "android"}-${String(kind).toLowerCase() === "ota" ? "ota" : "native"}`;
}
function candidate(value: unknown): HandheldCandidate {
  const r = record(value);
  return {
    id: str(r.id) ?? "",
    lane: normalizeLane(r.lane, r.platform, r.kind),
    platform: r.platform === "ios" ? "ios" : "android",
    kind: r.kind === "ota" ? "ota" : "native",
    version: nullable(r.version),
    buildNumber: nullable(r.buildNumber),
    runtimeVersion: nullable(r.runtimeVersion),
    channel: nullable(r.channel ?? r.releaseChannel),
    updateId: nullable(r.updateId),
    updateGroupId: nullable(r.updateGroupId),
    message: nullable(r.message ?? r.releaseMessage),
    dashboardUrl: nullable(r.dashboardUrl),
    downloadUrl: nullable(r.downloadUrl ?? r.artifactUrl),
    appStoreUrl:
      nullable(r.appStoreUrl) ??
      (r.platform === "ios" && r.kind === "native"
        ? nullable(r.downloadUrl ?? r.artifactUrl)
        : null),
    createdAt: str(r.createdAt ?? r.publishedAtUtc) ?? "",
    activatable: bool(r.activatable ?? r.isActivatable),
    blockedReason: nullable(r.blockedReason),
  };
}
function handheldPolicy(value: unknown): HandheldPolicy {
  const r = record(value);
  return {
    id: nullable(r.id),
    lane: normalizeLane(r.lane),
    enabled: bool(r.enabled),
    required: bool(r.required),
    policyVersion: num(r.policyVersion),
    candidateId: nullable(r.candidateId),
    candidateValid: bool(r.candidateValid),
    blockedReason: nullable(r.blockedReason),
    candidate: r.candidate ? candidate(r.candidate) : null,
    minimumSupportedVersion: nullable(r.minimumSupportedVersion),
    minimumSupportedBuildNumber:
      r.minimumSupportedBuildNumber == null
        ? null
        : num(r.minimumSupportedBuildNumber),
    releaseMessage: nullable(r.releaseMessage),
    // 与 Web 一致：显式 managed，或已有策略行（id 非空）即视为数据库托管。
    managed: bool(r.managed) || (r.id !== null && r.id !== undefined),
    ...audit(r),
  };
}
function revision(value: unknown): Revision {
  const r = record(value);
  return {
    lane: r.lane ? normalizeLane(r.lane) : undefined,
    id: str(r.id) ?? "",
    policyVersion: num(r.policyVersion),
    operation: str(r.operation ?? r.action) ?? "",
    snapshotJson: str(r.snapshotJson) ?? JSON.stringify(r.snapshot ?? {}),
    createdAt: str(r.createdAt) ?? "",
    createdBy: nullable(r.createdBy),
  };
}

export interface AppDownloadsTransport {
  get(
    url: string,
    config?: { params?: Record<string, unknown> },
  ): Promise<{ data: unknown }>;
  post(url: string, payload: unknown): Promise<{ data: unknown }>;
  put(
    url: string,
    payload: unknown,
    config?: { params?: Record<string, unknown> },
  ): Promise<{ data: unknown }>;
  delete(
    url: string,
    config?: { params?: Record<string, unknown> },
  ): Promise<{ data: unknown }>;
}

const ANDROID_NATIVE_POLICY_PATHS: Record<AndroidNativePolicyApp, string> = {
  "mobile-android": "/app-update-policies/mobile-android",
  "pos-ipad-android": "/app-update-policies/pos-ipad-android",
};

export function createAppDownloadsApi(apiClient: AppDownloadsTransport) {
  return {
    async getBuilds(
      appKey: AppDownloadAppKey,
      profile: AppDownloadEnvironment,
      pageNumber = 1,
    ) {
      const response = await apiClient.get("/mobile-app-builds", {
        params: { page: pageNumber, pageSize: 20, profile, appKey },
      });
      return page(response.data, build);
    },
    async getLatestBuild(
      appKey: AppDownloadAppKey,
      profile: AppDownloadEnvironment,
    ) {
      const response = await apiClient.get("/mobile-app-builds/latest", {
        params: { profile, appKey },
      });
      const value = unwrap(response.data);
      return value ? build(value) : null;
    },
    async getOtaBuildHistory(
      appKey: Exclude<AppDownloadAppKey, "pos-ipad">,
      profile: AppDownloadEnvironment,
      runtimeVersion?: string,
      pageNumber = 1,
    ) {
      const response = await apiClient.get("/mobile-app-builds/ota-updates", {
        params: {
          page: pageNumber,
          pageSize: 20,
          channel:
            appKey === "pos-handheld" ? `pos-handheld-${profile}` : profile,
          appKey,
          runtimeVersion: runtimeVersion?.trim() || undefined,
        },
      });
      return page(response.data, (v) => {
        const r = record(v);
        return {
          id: str(r.id) ?? "",
          appKey,
          environment: profile,
          platform: r.platform === "ios" ? "ios" : "android",
          clientChannel: str(r.channel) ?? "",
          releaseChannel: str(r.channel) ?? "",
          runtimeVersion: str(r.runtimeVersion) ?? "",
          updateGroupId: str(r.updateGroupId) ?? "",
          updateId: str(r.updateId) ?? "",
          message: nullable(r.message),
          dashboardUrl: nullable(r.dashboardUrl),
          publishedAtUtc: str(r.publishedAt) ?? "",
          isRollback: bool(r.isRollback),
        } as OtaRelease;
      });
    },
    async getIosReleases(app: AppUpdateApp) {
      const response = await apiClient.get("/app-update-releases/ios", {
        params: { app, storefront: "au" },
      });
      return list(unwrap(response.data)).map(nativeRelease);
    },
    async registerIosRelease(payload: {
      app: AppUpdateApp;
      appStoreId: string;
      buildNumber: string;
      storefront: string;
    }) {
      const response = await apiClient.post(
        "/app-update-releases/ios",
        payload,
      );
      return nativeRelease(unwrap(response.data));
    },
    async getNativePolicy(app: "mobile-ios" | "pos-ipad") {
      const response = await apiClient.get(
        app === "mobile-ios"
          ? "/app-update-policies/mobile-ios"
          : "/app-update-policies/pos-ipad/native",
      );
      return nativePolicy(unwrap(response.data));
    },
    async saveNativePolicy(
      app: "mobile-ios" | "pos-ipad",
      payload: Record<string, unknown>,
    ) {
      const response = await apiClient.put(
        app === "mobile-ios"
          ? "/app-update-policies/mobile-ios"
          : "/app-update-policies/pos-ipad/native",
        payload,
      );
      return nativePolicy(unwrap(response.data));
    },
    async getStoreOptions() {
      const response = await apiClient.get(
        "/app-update-policies/pos-ipad/store-options",
      );
      return list(unwrap(response.data)).map(storeOption);
    },
    async getMobileOtaReleases(
      environment: AppDownloadEnvironment,
      platform: AppDownloadPlatform,
    ) {
      const response = await apiClient.get("/app-ota-releases", {
        params: { appKey: "mobile", environment, platform },
      });
      return list(unwrap(response.data))
        .filter((value) => {
          const raw = record(value);
          return (
            String(raw.appKey ?? "")
              .trim()
              .toLowerCase() === "mobile" &&
            String(raw.environment ?? "")
              .trim()
              .toLowerCase() === environment &&
            String(raw.platform ?? "")
              .trim()
              .toLowerCase() === platform &&
            String(raw.clientChannel ?? "")
              .trim()
              .toLowerCase() === environment
          );
        })
        .map(otaRelease);
    },
    async getMobileOtaPolicy(
      environment: AppDownloadEnvironment,
      platform: AppDownloadPlatform,
    ) {
      const response = await apiClient.get(
        `/app-update-policies/mobile-ota/${environment}/${platform}`,
      );
      return otaPolicy(unwrap(response.data));
    },
    async saveMobileOtaPolicy(
      environment: AppDownloadEnvironment,
      platform: AppDownloadPlatform,
      payload: Record<string, unknown>,
    ) {
      const response = await apiClient.put(
        `/app-update-policies/mobile-ota/${environment}/${platform}`,
        payload,
      );
      return otaPolicy(unwrap(response.data));
    },
    async getMobileOtaRevisions(
      environment: AppDownloadEnvironment,
      platform: AppDownloadPlatform,
    ) {
      const response = await apiClient.get(
        `/app-update-policies/mobile-ota/${environment}/${platform}/revisions`,
      );
      return list(unwrap(response.data)).map(revision);
    },
    /** 安卓原生最低构建号策略（员工 App 安卓 / 安卓平板）：同一套请求与响应，只换路由。 */
    async getAndroidNativePolicy(app: AndroidNativePolicyApp) {
      const response = await apiClient.get(ANDROID_NATIVE_POLICY_PATHS[app]);
      return androidNativePolicy(unwrap(response.data));
    },
    async saveAndroidNativePolicy(
      app: AndroidNativePolicyApp,
      payload: Record<string, unknown>,
    ) {
      const response = await apiClient.put(
        ANDROID_NATIVE_POLICY_PATHS[app],
        payload,
      );
      return androidNativePolicy(unwrap(response.data));
    },
    // 大屏收银 OTA 的查询与基线保存一律显式带 platform（ios = iPad / android = 安卓平板），
    // 不依赖后端「缺省按 ios」的兼容行为，避免安卓平板漏传参数时读写到 iPad 的数据。
    async getIpadOtaReleases(platform: PosOtaPlatform) {
      const response = await apiClient.get("/pos-ipad/ota-releases", {
        params: { platform },
      });
      // 第二道保险：旧版主后台不认 platform 时会返回 iPad 发布（归一化为 ios），不能混进安卓平板。
      return list(unwrap(response.data))
        .map(ipadRelease)
        .filter((item) => item.platform === platform);
    },
    async getIpadOtaRollout(platform: PosOtaPlatform) {
      const response = await apiClient.get("/pos-ipad/ota-rollout", {
        params: { platform },
      });
      return ipadRollout(unwrap(response.data));
    },
    async saveIpadOtaRollout(
      platform: PosOtaPlatform,
      payload: Record<string, unknown>,
    ) {
      // 请求体不变，平台走 query；乐观并发 expectedPolicyVersion 由后端按平台比较。
      const response = await apiClient.put("/pos-ipad/ota-rollout", payload, {
        params: { platform },
      });
      return ipadRollout(unwrap(response.data));
    },
    async getIpadOtaAssignments(platform: PosOtaPlatform) {
      const response = await apiClient.get("/pos-ipad/ota-assignments", {
        params: { platform },
      });
      return list(unwrap(response.data))
        .map(ipadAssignment)
        .filter((item) => item.platform === platform);
    },
    /** 设备候选：服务端分页搜索，只列该平台已启用的设备（接口需要管理权限）。 */
    async getIpadOtaTargetDevices(
      platform: PosOtaPlatform,
      query: {
        storeGuid?: string | null;
        keyword?: string | null;
        page?: number;
        pageSize?: number;
      } = {},
    ): Promise<Paged<IpadOtaTargetDevice>> {
      const keyword = query.keyword?.trim();
      const response = await apiClient.get(
        "/pos-ipad/ota-assignments/target-options/devices",
        {
          // 空值不入参，避免把「全部分店 / 无关键字」误传成空字符串条件。
          params: {
            platform,
            ...(query.storeGuid ? { storeGuid: query.storeGuid } : {}),
            ...(keyword ? { keyword } : {}),
            page: query.page ?? 1,
            pageSize: query.pageSize ?? 20,
          },
        },
      );
      const result = page(response.data, ipadTargetDevice);
      // 没有注册 ID 的行（空对象、非对象）直接丢弃，避免勾选到无效设备。
      return {
        ...result,
        items: result.items.filter((item) => item.deviceRegistrationId > 0),
      };
    },
    // 指派的创建 / 修改 / 删除不带 platform：后端按所选 releaseId 的平台归属。
    async createIpadOtaAssignment(payload: Record<string, unknown>) {
      const response = await apiClient.post(
        "/pos-ipad/ota-assignments",
        payload,
      );
      return ipadAssignment(unwrap(response.data));
    },
    async updateIpadOtaAssignment(
      id: string,
      payload: Record<string, unknown>,
    ) {
      const response = await apiClient.put(
        `/pos-ipad/ota-assignments/${encodeURIComponent(id)}`,
        payload,
      );
      return ipadAssignment(unwrap(response.data));
    },
    async deleteIpadOtaAssignment(id: string, expectedPolicyVersion: number) {
      const response = await apiClient.delete(
        `/pos-ipad/ota-assignments/${encodeURIComponent(id)}`,
        { params: { expectedPolicyVersion } },
      );
      // 仅用于让 HTTP 200 的业务失败抛出。
      unwrap(response.data);
    },
    async getHandheldPolicies() {
      const response = await apiClient.get("/app-update-policies/pos-handheld");
      return list(unwrap(response.data), "policies").map(handheldPolicy);
    },
    async getHandheldCandidates(
      platform: AppDownloadPlatform,
      kind: "native" | "ota",
    ) {
      const path =
        kind === "native"
          ? `/app-update-policies/pos-handheld/candidates/native/${platform}`
          : "/app-update-policies/pos-handheld/candidates/ota";
      const response = await apiClient.get(
        path,
        kind === "ota" ? { params: { platform } } : undefined,
      );
      return list(unwrap(response.data))
        .map(candidate)
        .filter(
          (item) =>
            item.platform === platform &&
            item.kind === kind &&
            item.lane === `${platform}-${kind}`,
        );
    },
    async saveHandheldPolicy(lane: string, payload: Record<string, unknown>) {
      const response = await apiClient.put(
        `/app-update-policies/pos-handheld/${lane}`,
        payload,
      );
      return handheldPolicy(unwrap(response.data));
    },
    async getHandheldRevisions(lane: string) {
      const response = await apiClient.get(
        "/app-update-policies/pos-handheld/revisions",
        { params: { lane } },
      );
      return list(unwrap(response.data)).map(revision);
    },
  };
}

export {
  androidNativePolicy,
  build,
  candidate,
  handheldPolicy,
  ipadAssignment,
  ipadRelease,
  ipadRollout,
  nativePolicy,
  nativeRelease,
  otaPolicy,
  otaRelease,
  revision,
};

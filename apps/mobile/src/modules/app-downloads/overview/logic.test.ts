import assert from "node:assert/strict";
import zh from "../../../locales/zh/releaseOverview.json";
import en from "../../../locales/en/releaseOverview.json";
import type { NativePolicy, NativeRelease } from "../types";
import type {
  WpfRelease,
  WpfUpdateRule,
  WpfUpdateRuleList,
} from "../../wpf-versions/types";
import {
  RELEASE_LANES,
  buildAttentionItems,
  buildRecentChanges,
  buildReleaseLanes,
  buildReleaseOverview,
  buildTerminalStatus,
  describeLaneChange,
  formatReleaseTime,
  normalizeMobileAndroidNativePolicy,
  readHandheldManaged,
  readLaneAudit,
  shortIdentity,
  summarizeHandheldLane,
  summarizeIpadOtaLane,
  summarizeMobileAndroidNativeLane,
  summarizeMobileOtaLane,
  summarizeNativeLane,
  summarizeWpfLane,
  toReleaseTimestamp,
  type AuditedHandheldPolicy,
  type AuditedIpadOtaRollout,
  type AuditedOtaPolicy,
  type ReleaseLaneSummary,
  type ReleaseOverviewSources,
} from "./logic";

const copy = zh;

// ---- 文案：中英文键一致（parity 脚本也会查，这里保证类型可互换）----
const enCopy: typeof zh = en;
// 终端名与 Web 版本发布中心的导航口径一致。
assert.equal(enCopy.terminals.mobile, "Mobile staff app");
assert.equal(zh.terminals.mobile, "Mobile 员工端");
assert.equal(zh.terminals["android-pad"], "安卓 Pad POS");
assert.equal(enCopy.terminals["android-pad"], "Android Pad POS");
assert.equal(zh.terminals.wpf, "WPF 收银端");

// ---- 线路目录 ----
assert.equal(RELEASE_LANES.length, 14, "Web 的 13 条 + WPF 预览通道");
assert.equal(new Set(RELEASE_LANES.map((lane) => lane.key)).size, 14);
for (const lane of RELEASE_LANES) {
  assert.ok(copy.lanes[lane.key], `${lane.key} 缺显示名`);
  assert.equal(lane.target.terminal, lane.terminal);
}
assert.deepEqual(
  RELEASE_LANES.find((lane) => lane.key === "handheld-ios-ota")?.target,
  { terminal: "handheld", channel: "ota", platform: "ios" },
);
assert.deepEqual(
  RELEASE_LANES.find((lane) => lane.key === "wpf-preview")?.target,
  { terminal: "wpf", wpfChannel: "preview" },
);
// 安卓平板两条线路紧跟 iPad，点进去落到安卓 Pad POS 终端的对应渠道。
assert.deepEqual(
  RELEASE_LANES.map((lane) => lane.key).slice(4, 8),
  ["ipad-ios-native", "ipad-ios-ota", "android-pad-android-native", "android-pad-android-ota"],
);
assert.deepEqual(
  RELEASE_LANES.find((lane) => lane.key === "android-pad-android-native")?.target,
  { terminal: "android-pad", channel: "native", platform: "android" },
);
assert.deepEqual(
  RELEASE_LANES.find((lane) => lane.key === "android-pad-android-ota")?.target,
  { terminal: "android-pad", channel: "ota", platform: "android" },
);

// ---- 工具函数 ----
assert.equal(shortIdentity("abcdef123456"), "abcdef123456", "12 位不截断");
assert.equal(shortIdentity("abcdef1234567"), "abcdef12…", "超过 12 位截前 8 位");
assert.equal(shortIdentity("  "), null);
assert.equal(
  toReleaseTimestamp("2026-10-09 12:00:00"),
  Date.parse("2026-10-09T12:00:00Z"),
  "无时区后缀按 UTC",
);
assert.ok(Number.isNaN(toReleaseTimestamp(null)));
{
  const local = new Date(Date.parse("2026-10-09T12:05:00Z"));
  const pad = (n: number) => String(n).padStart(2, "0");
  assert.equal(
    formatReleaseTime("2026-10-09T12:05:00Z", new Date(2026, 5, 1)),
    `${pad(local.getMonth() + 1)}-${pad(local.getDate())} ${pad(local.getHours())}:${pad(local.getMinutes())}`,
  );
  assert.match(formatReleaseTime("2025-01-02T00:00:00Z", new Date(2026, 5, 1)), /^2025-|^2025/);
  assert.equal(formatReleaseTime(null), "—");
  assert.equal(formatReleaseTime("garbage"), "garbage");
}
assert.deepEqual(readLaneAudit({ updatedAt: "2026-10-01T00:00:00Z", updatedBy: " admin " }), {
  updatedAt: "2026-10-01T00:00:00Z",
  updatedBy: "admin",
});
assert.deepEqual(readLaneAudit(null), { updatedAt: null, updatedBy: null });
assert.equal(readHandheldManaged({ id: "p1" }), true);
assert.equal(readHandheldManaged({ id: null, managed: true }), true);
assert.equal(readHandheldManaged({ id: null }), false);

// ---- 员工端 iOS / iPad 原生 ----
const nativeRelease = (id: string, version: string, build: string, createdAt: string): NativeRelease => ({
  id,
  app: "mobile-ios",
  appStoreId: "123456",
  bundleIdentifier: "x",
  version,
  buildNumber: build,
  storefront: "au",
  appStoreUrl: "",
  appleVerifiedAtUtc: createdAt,
  createdAt,
});
const nativePolicy = (overrides: Partial<NativePolicy> = {}): NativePolicy => ({
  id: "n1",
  enabled: true,
  policyVersion: 3,
  releaseId: "r1",
  latestVersion: "1.0.6",
  minimumSupportedVersion: null,
  minimumSupportedBuildNumber: null,
  appStoreUrl: null,
  releaseMessage: null,
  targetScope: "all",
  targetStoreGuids: [],
  updatedAt: "2026-10-08T01:00:00",
  updatedBy: "admin",
  ...overrides,
});
const releases = [
  nativeRelease("r1", "1.0.7", "63", "2026-10-01T00:00:00Z"),
  nativeRelease("r2", "1.0.8", "64", "2026-10-05T00:00:00Z"),
  nativeRelease("r3", "1.0.9", "65", "2026-10-07T00:00:00Z"),
];
{
  const lane = summarizeNativeLane("mobile-ios-native", nativePolicy(), releases, copy);
  assert.equal(lane.status, "pending", "有更晚登记的版本未投放 → 待处理");
  assert.equal(lane.target, "1.0.7 (63)");
  assert.equal(lane.mode, "optional");
  assert.equal(lane.scope, "全部设备");
  assert.equal(lane.detail, null);
  assert.deepEqual(lane.attentions, [{ kind: "pending-release", count: 2, latest: "1.0.9 (65)" }]);
  assert.deepEqual(lane.navTarget, { terminal: "mobile", channel: "native", platform: "ios" });

  const latest = summarizeNativeLane("mobile-ios-native", nativePolicy({ releaseId: "r3" }), releases, copy);
  assert.equal(latest.status, "active");
  assert.equal(latest.attentions.length, 0);

  const minimum = summarizeNativeLane(
    "mobile-ios-native",
    nativePolicy({ releaseId: "r3", minimumSupportedVersion: "1.0.5", minimumSupportedBuildNumber: 50 }),
    releases,
    copy,
  );
  assert.equal(minimum.mode, "minimum");
  assert.equal(minimum.minimum, "1.0.5 (50)");
  assert.equal(minimum.detail, "最低 1.0.5 (50)");

  const disabled = summarizeNativeLane(
    "ipad-ios-native",
    nativePolicy({ enabled: false, targetScope: "stores", targetStoreGuids: ["a"] }),
    releases,
    copy,
  );
  assert.equal(disabled.status, "inactive");
  assert.equal(disabled.mode, null, "未启用不显示更新方式");
  assert.equal(disabled.scope, null);
  assert.equal(disabled.attentions.length, 0, "未启用不产生待处理");

  const ipadStores = summarizeNativeLane(
    "ipad-ios-native",
    nativePolicy({ releaseId: "r3", targetScope: "stores", targetStoreGuids: ["a", "b"] }),
    releases,
    copy,
  );
  assert.equal(ipadStores.scope, "2 个分店");
  assert.equal(ipadStores.fullLabel, "iPad POS · iOS 原生");
}

// ---- 员工端安卓原生 ----
{
  const policy = normalizeMobileAndroidNativePolicy({
    enabled: true,
    minimumSupportedBuildNumber: 58,
    latestBuild: { appVersion: "1.0.10", appBuildVersion: "60" },
    updatedAt: "2026-10-08T10:00:00Z",
    updatedBy: "sean",
  });
  const lane = summarizeMobileAndroidNativeLane(policy, copy);
  assert.equal(lane.target, "1.0.10 (60)");
  assert.equal(lane.mode, "minimum");
  assert.equal(lane.detail, "最低 build 58");
  assert.equal(lane.status, "active");
  assert.equal(lane.updatedBy, "sean");

  const noBuild = normalizeMobileAndroidNativePolicy({ enabled: true, latestBuild: { appBuildVersion: 0 } });
  assert.equal(noBuild.latestBuild, null, "versionCode 非正整数视为没有公开包");
  assert.equal(summarizeMobileAndroidNativeLane(noBuild, copy).mode, "optional");
  assert.equal(policy.targetScope, "all", "旧后端不返回作用域时按全部");
  assert.equal(lane.scope, "全部设备");
}

// ---- 安卓平板原生：同一套最低构建号策略，另有分店 / 设备灰度 ----
{
  const byStores = summarizeMobileAndroidNativeLane(
    normalizeMobileAndroidNativePolicy({
      enabled: true,
      minimumSupportedBuildNumber: 20,
      latestBuild: { appVersion: "1.0.14", appBuildVersion: 21 },
      targetScope: "stores",
      targetStoreGuids: ["s1", "s2", 3],
      targetDeviceRegistrationIds: [9],
    }),
    copy,
    "android-pad-android-native",
  );
  assert.equal(byStores.key, "android-pad-android-native");
  assert.equal(byStores.terminal, "android-pad");
  assert.equal(byStores.target, "1.0.14 (21)");
  assert.equal(byStores.detail, "最低 build 20");
  assert.equal(byStores.scope, "2 个分店", "非字符串的分店 ID 被丢弃");
  assert.equal(byStores.fullLabel, "安卓 Pad POS · Android 原生");
  assert.deepEqual(byStores.navTarget, { terminal: "android-pad", channel: "native", platform: "android" });

  const byDevices = summarizeMobileAndroidNativeLane(
    normalizeMobileAndroidNativePolicy({
      enabled: true,
      minimumSupportedBuildNumber: 20,
      latestBuild: { appVersion: "1.0.14", appBuildVersion: 21 },
      targetScope: "devices",
      targetDeviceRegistrationIds: [7, 8, 0, "9"],
    }),
    copy,
    "android-pad-android-native",
  );
  assert.equal(byDevices.scope, "2 台机器", "只认正整数的设备注册 ID");
  assert.equal(
    normalizeMobileAndroidNativePolicy({ targetScope: "everything" }).targetScope,
    "all",
    "未知作用域按全部，不臆造灰度范围",
  );
}

// ---- 员工端 OTA / iPad OTA：截断 ID、强制更新 ----
const otaPolicy = (overrides: Partial<AuditedOtaPolicy> = {}): AuditedOtaPolicy => ({
  id: "o1",
  environment: "production" as const,
  platform: "ios" as const,
  enabled: true,
  required: false,
  policyVersion: 1,
  targetReleaseId: "t1",
  targetRuntimeVersion: "1.0.7",
  releaseMessage: null,
  targetRelease: null,
  additionalTargets: [],
  updatedAt: "2026-10-08T05:00:00Z",
  updatedBy: "ota-admin",
  ...overrides,
});
{
  const lane = summarizeMobileOtaLane(
    "mobile-ios-ota",
    otaPolicy({
      required: true,
      targetRelease: {
        id: "t1",
        appKey: "mobile",
        environment: "production",
        platform: "ios",
        clientChannel: "production",
        releaseChannel: "production",
        runtimeVersion: "1.0.8",
        updateGroupId: "0f4c1a2b-9d8e-4c7b-a6f5-1234567890ab",
        updateId: "u",
        message: null,
        dashboardUrl: null,
        publishedAtUtc: "",
        isRollback: false,
        legacy: false,
      },
    }),
    copy,
  );
  assert.equal(lane.target, "runtime 1.0.8", "优先取目标发布的 runtime");
  assert.equal(lane.detail, "0f4c1a2b…");
  assert.equal(lane.mode, "force");
  assert.equal(lane.scope, "全部设备");

  const fallback = summarizeMobileOtaLane("mobile-android-ota", otaPolicy({ platform: "android" }), copy);
  assert.equal(fallback.target, "runtime 1.0.7");
  assert.equal(fallback.detail, null);
  assert.equal(fallback.mode, "optional");

  const ipadRollout: AuditedIpadOtaRollout = {
    id: "i1",
    platform: "ios",
    enabled: true,
    policyVersion: 1,
    releaseId: "x",
    forceUpdate: false,
    targetScope: "stores",
    targetStoreGuids: ["s1", "s2", "s3"],
    releaseMessage: null,
    release: {
      id: "x",
      environment: "production",
      platform: "ios",
      updateGroupId: "short-id",
      iosUpdateId: "",
      androidUpdateId: null,
      channel: "production",
      runtimeVersion: "0.2.0",
      dashboardUrl: null,
      publishedAtUtc: "",
      isRollback: false,
    },
    updatedAt: null,
    updatedBy: null,
  };
  const ipad = summarizeIpadOtaLane(ipadRollout, copy);
  assert.equal(ipad.key, "ipad-ios-ota");
  assert.equal(ipad.target, "runtime 0.2.0");
  assert.equal(ipad.detail, "short-id");
  assert.equal(ipad.scope, "3 个分店");
  assert.equal(ipad.status, "active", "iPad OTA 定向分店与 Web 一致，不算灰度待处理");

  // 同一个摘要函数按基线的 platform 归到安卓平板线路，不会把安卓基线算到 iPad 头上。
  const androidPad = summarizeIpadOtaLane(
    { ...ipadRollout, platform: "android", forceUpdate: true, targetScope: "all", targetStoreGuids: [] },
    copy,
  );
  assert.equal(androidPad.key, "android-pad-android-ota");
  assert.equal(androidPad.terminal, "android-pad");
  assert.equal(androidPad.mode, "force");
  assert.equal(androidPad.fullLabel, "安卓 Pad POS · OTA 热更新");
  assert.deepEqual(androidPad.navTarget, { terminal: "android-pad", channel: "ota", platform: "android" });

  // 旧版主后台不认 platform 时，安卓请求会拿到 iPad 的基线：安卓平板线路按读取失败，不能冒用 iPad 的策略。
  const mismatched = buildReleaseLanes(
    {
      ipadOta: { state: "ready", value: ipadRollout },
      androidPadOta: { state: "ready", value: ipadRollout },
    },
    copy,
  );
  assert.equal(mismatched.find((lane) => lane.key === "ipad-ios-ota")?.status, "active");
  assert.equal(mismatched.find((lane) => lane.key === "android-pad-android-ota")?.status, "error");
  assert.equal(mismatched.filter((lane) => lane.key === "ipad-ios-ota").length, 1, "不会多出一条 iPad 线路");
}

// ---- 手持 ----
const handheld = (overrides: Partial<AuditedHandheldPolicy> = {}): AuditedHandheldPolicy => ({
  id: "h1",
  lane: "android-native",
  enabled: true,
  required: false,
  policyVersion: 1,
  candidateId: "c1",
  candidateValid: true,
  blockedReason: null,
  candidate: {
    id: "c1",
    lane: "android-native",
    platform: "android",
    kind: "native",
    version: "0.1.1",
    buildNumber: "9",
    runtimeVersion: "0.1.1",
    channel: null,
    updateId: "abcdefghijklmnop",
    updateGroupId: null,
    message: null,
    dashboardUrl: null,
    downloadUrl: null,
    appStoreUrl: null,
    createdAt: "",
    activatable: true,
    blockedReason: null,
  },
  minimumSupportedVersion: "0.1.0",
  minimumSupportedBuildNumber: 7,
  releaseMessage: null,
  updatedAt: "2026-10-07T08:00:00Z",
  updatedBy: "pos-admin",
  managed: true,
  ...overrides,
});
{
  const native = summarizeHandheldLane(handheld(), copy);
  assert.equal(native.key, "handheld-android-native");
  assert.equal(native.target, "0.1.1 (9)");
  assert.equal(native.detail, "runtime 0.1.1 · 最低 0.1.0 (7)", "手持原生 detail 是 runtime + 最低版本");
  assert.equal(native.mode, "minimum");

  const required = summarizeHandheldLane(handheld({ required: true }), copy);
  assert.equal(required.mode, "force", "required 优先于最低版本");

  const ota = summarizeHandheldLane(
    handheld({ lane: "ios-ota", candidate: { ...handheld().candidate!, lane: "ios-ota", kind: "ota", platform: "ios" } }),
    copy,
  );
  assert.equal(ota.key, "handheld-ios-ota");
  assert.equal(ota.target, "runtime 0.1.1");
  assert.equal(ota.detail, "abcdefgh…", "OTA 不显示最低版本，只显示截断的 updateId");
  assert.equal(ota.minimum, null);

  const invalid = summarizeHandheldLane(
    handheld({ candidateValid: false, blockedReason: "POS_HANDHELD_UPDATE_CANDIDATE_FINGERPRINT_MISMATCH" }),
    copy,
  );
  assert.equal(invalid.status, "pending");
  assert.deepEqual(invalid.attentions, [
    { kind: "binding-invalid", reason: "POS_HANDHELD_UPDATE_CANDIDATE_FINGERPRINT_MISMATCH" },
  ]);

  const unmanaged = summarizeHandheldLane(handheld({ managed: false, candidateValid: false }), copy);
  assert.equal(unmanaged.status, "inactive", "后台未接管视同未启用");
  assert.equal(unmanaged.attentions.length, 0);
}

// ---- WPF ----
const wpf = (overrides: Partial<WpfRelease>): WpfRelease => ({
  id: overrides.version ?? "x",
  version: "1.0.0",
  channel: "production",
  fileName: "",
  fileSize: null,
  sha256: null,
  installerType: "exe",
  installerArguments: null,
  downloadUrl: null,
  objectKey: null,
  releaseNotes: null,
  isActive: true,
  isCurrent: false,
  isRollback: false,
  forceUpdate: false,
  minimumSupportedVersion: null,
  targetVersion: null,
  targetScope: "all",
  targetStoreGuids: [],
  targetDeviceRegistrationIds: [],
  targetStoreSummaries: [],
  targetDeviceSummaries: [],
  policyUpdatedAt: null,
  policyUpdatedBy: null,
  createdAt: null,
  updatedAt: null,
  ...overrides,
});
{
  const rows = [
    wpf({ version: "1.0.60", isActive: true }),
    wpf({ version: "1.0.61", isActive: false }),
    wpf({
      version: "1.0.59",
      isCurrent: true,
      targetVersion: "1.0.59",
      minimumSupportedVersion: "1.0.50",
      targetScope: "stores",
      targetStoreGuids: ["s1042"],
      policyUpdatedAt: "2026-10-09T05:36:00Z",
      policyUpdatedBy: "sean",
    }),
  ];
  const lane = summarizeWpfLane("production", rows, copy);
  assert.equal(lane.key, "wpf-production");
  assert.equal(lane.target, "1.0.59");
  assert.equal(lane.mode, "minimum");
  assert.equal(lane.detail, "最低 1.0.50");
  assert.equal(lane.scope, "1 个分店");
  assert.equal(lane.status, "pending");
  assert.deepEqual(lane.attentions, [
    { kind: "partial-rollout", scope: "1 个分店" },
    { kind: "pending-release", count: 1, latest: "1.0.60" },
  ], "停用版本不算未投放");
  assert.deepEqual(lane.navTarget, { terminal: "wpf", wpfChannel: "production" });

  const forced = summarizeWpfLane(
    "preview",
    [wpf({ version: "2.0.0", isCurrent: true, targetVersion: "2.0.0", forceUpdate: true, targetScope: "devices", targetDeviceRegistrationIds: [1, 2] })],
    copy,
  );
  assert.equal(forced.key, "wpf-preview");
  assert.equal(forced.mode, "force");
  assert.equal(forced.scope, "2 台机器");
  assert.equal(forced.minimum, null);

  const minimumEqualsTarget = summarizeWpfLane(
    "production",
    [wpf({ version: "1.0.0", isCurrent: true, targetVersion: "1.0.0", minimumSupportedVersion: "1.0.0" })],
    copy,
  );
  assert.equal(minimumEqualsTarget.mode, "force", "最低版本 ≥ 目标等同强制");
  assert.equal(minimumEqualsTarget.status, "active");
  assert.equal(minimumEqualsTarget.scope, "全部设备");

  const empty = summarizeWpfLane("preview", [wpf({ version: "1.0.0" })], copy);
  assert.equal(empty.status, "inactive", "没有策略摘要的通道算未启用");
  assert.equal(empty.target, null);
}

// ---- 汇总：单个数据源失败只影响自己 ----
const sources: ReleaseOverviewSources = {
  mobileIosNative: { state: "ready", value: { policy: nativePolicy({ releaseId: "r3" }), releases } },
  mobileAndroidNative: { state: "error" },
  mobileIosOta: { state: "ready", value: otaPolicy() },
  mobileAndroidOta: { state: "ready", value: otaPolicy({ platform: "android", enabled: false, updatedAt: "2026-10-09T09:00:00Z" }) },
  ipadNative: { state: "loading" },
  ipadOta: { state: "error" },
  // 安卓平板：原生策略读到了（未启用），OTA 基线读取失败。
  androidPadNative: {
    state: "ready",
    value: normalizeMobileAndroidNativePolicy({ enabled: false, latestBuild: { appVersion: "1.0.14", appBuildVersion: 21 } }),
  },
  androidPadOta: { state: "error" },
  handheld: {
    state: "ready",
    // 接口只返回了 3 条：缺的那条按读取失败处理。
    value: [
      handheld(),
      handheld({ lane: "ios-native", candidateValid: false, updatedAt: "2026-10-06T00:00:00Z" }),
      handheld({ lane: "android-ota", managed: false, updatedAt: null }),
    ],
  },
  wpfProduction: {
    state: "ready",
    value: [
      wpf({ version: "1.0.59", isCurrent: true, targetVersion: "1.0.59", policyUpdatedAt: "2026-10-09T05:36:00Z", policyUpdatedBy: "sean" }),
    ],
  },
  // wpfPreview 缺省 → loading
};
{
  const lanes = buildReleaseLanes(sources, copy);
  assert.deepEqual(lanes.map((lane) => lane.key), RELEASE_LANES.map((lane) => lane.key), "按目录顺序");
  const byKey = (key: string) => lanes.find((lane) => lane.key === key)!;
  assert.equal(byKey("mobile-android-native").status, "error");
  assert.equal(byKey("mobile-ios-native").status, "active", "邻近线路不受影响");
  assert.equal(byKey("ipad-ios-native").loading, true);
  assert.equal(byKey("ipad-ios-ota").status, "error");
  assert.equal(byKey("android-pad-android-native").status, "inactive");
  assert.equal(byKey("android-pad-android-ota").status, "error", "安卓平板 OTA 读取失败只影响自己");
  assert.equal(byKey("handheld-ios-ota").status, "error", "接口缺 lane 按读取失败");
  assert.equal(byKey("handheld-android-native").status, "active");
  assert.equal(byKey("handheld-ios-native").status, "pending");
  assert.equal(byKey("handheld-android-ota").status, "inactive");
  assert.equal(byKey("wpf-preview").loading, true);

  const status = buildTerminalStatus(lanes);
  assert.deepEqual(status, {
    mobile: "error",
    ipad: "error",
    "android-pad": "error",
    handheld: "error",
    wpf: "active",
  }, "worst 汇总：读取失败 > 待处理 > 已激活 > 未启用；读取中的线路不参与");
  assert.equal(
    buildTerminalStatus(lanes.filter((lane) => lane.key !== "handheld-ios-ota")).handheld,
    "pending",
  );
  assert.equal(
    buildTerminalStatus(lanes.filter((lane) => lane.terminal !== "ipad" || lane.loading)).ipad,
    null,
    "全部读取中为 null",
  );

  const attention = buildAttentionItems(lanes, copy);
  assert.deepEqual(attention.map((item) => item.laneKey), ["handheld-ios-native"]);
  assert.equal(attention[0].title, "策略绑定失效");
  assert.equal(attention[0].laneLabel, "手持 POS · iOS 原生");
  assert.deepEqual(attention[0].navTarget, { terminal: "handheld", channel: "native", platform: "ios" });

  const recent = buildRecentChanges(lanes, 3);
  assert.deepEqual(
    recent.map((lane) => lane.key),
    ["mobile-android-ota", "wpf-production", "mobile-ios-ota"],
    "按更新时间倒序取前 N 条，未启用的线路也算一次策略变更",
  );
  assert.equal(describeLaneChange(recent[0], copy), "未启用");
  assert.equal(describeLaneChange(recent[1], copy), "1.0.59 · 可选更新 · 全部设备");
}

// ---- 待处理文案 ----
{
  const wpfLane = summarizeWpfLane(
    "production",
    [
      wpf({ version: "1.0.60" }),
      wpf({ version: "1.0.61" }),
      wpf({ version: "1.0.59", isCurrent: true, targetVersion: "1.0.59", targetScope: "devices", targetDeviceRegistrationIds: [7] }),
    ],
    copy,
  );
  const items = buildAttentionItems([wpfLane], copy);
  assert.deepEqual(items.map((item) => item.title), [
    "灰度中：仅 1 台机器",
    "1.0.61 等 2 个新版本未投放",
  ]);
  assert.equal(new Set(items.map((item) => item.id)).size, 2, "id 唯一");
  const enItems = buildAttentionItems([summarizeWpfLane("production", [
    wpf({ version: "1.0.60" }),
    wpf({ version: "1.0.59", isCurrent: true, targetVersion: "1.0.59", targetScope: "stores", targetStoreGuids: ["a", "b"] }),
  ], enCopy)], enCopy);
  assert.deepEqual(enItems.map((item) => item.title), [
    "Staged rollout: 2 store(s) only",
    "1 newer version(s) not rolled out, latest 1.0.60",
  ]);
}

// ---- WPF 推送规则：默认策略不再等于全部机器，文案跟着换 ----
{
  const rule = (patch: Partial<WpfUpdateRule>): WpfUpdateRule => ({
    id: "r1",
    channel: "production",
    name: "trial",
    targetVersion: "1.0.61",
    minimumSupportedVersion: null,
    forceUpdate: false,
    targetScope: "stores",
    targetStoreGuids: [],
    targetDeviceRegistrationIds: [],
    targetStoreSummaries: [],
    targetDeviceSummaries: [],
    updatedAt: null,
    updatedBy: null,
    stats: { total: 2, latest: 1, behind: 1, ahead: 0, unreported: 0 },
    ...patch,
  });
  const ruleList = (rules: WpfUpdateRule[]): WpfUpdateRuleList => ({
    rules,
    defaultPolicyStats: null,
    notTargetedCount: 0,
  });
  const rows = [
    wpf({ version: "1.0.61" }),
    wpf({ version: "1.0.60" }),
    wpf({ version: "1.0.59", isCurrent: true, targetVersion: "1.0.59", targetScope: "stores", targetStoreGuids: ["a"] }),
  ];

  const withRules = summarizeWpfLane(
    "production",
    rows,
    copy,
    ruleList([rule({}), rule({ id: "r2", name: "hold", targetVersion: "1.0.58", stats: { total: 1, latest: 1, behind: 0, ahead: 0, unreported: 0 } })]),
  );
  assert.equal(withRules.scope, "1 个分店 · 另 2 条规则", "范围标签带出规则条数");
  assert.deepEqual(withRules.attentions, [
    { kind: "partial-rollout", scope: "1 个分店", ruleCount: 2, ruleDevices: 3 },
    { kind: "pending-release", count: 2, latest: "1.0.61", byRules: true },
  ]);
  const items = buildAttentionItems([withRules], copy);
  assert.deepEqual(items.map((item) => [item.title, item.description]), [
    ["默认策略只推 1 个分店 · 另有 2 条推送规则", "规则里的 3 台机器按规则走；扩大默认范围不会改到它们"],
    ["1.0.61 只有推送规则在推，还没进默认策略", "其他机器要收到，在线路内把默认策略改到这个版本"],
  ]);

  // 规则没有统计（后台读不到机器名单）：不编台数。
  const noStats = summarizeWpfLane("production", rows, copy, ruleList([rule({ stats: null, targetVersion: "1.0.60" })]));
  assert.deepEqual(noStats.attentions, [
    { kind: "partial-rollout", scope: "1 个分店", ruleCount: 1, ruleDevices: null },
    { kind: "pending-release", count: 2, latest: "1.0.61" },
  ], "规则只推较旧的新版本时，最新版本仍算未投放");
  assert.equal(
    buildAttentionItems([noStats], copy)[0].description,
    "规则里的机器按规则走；扩大默认范围不会改到它们",
  );

  // 默认策略推全部、另有规则：不多出待处理，只在范围标签上说明。
  const allScope = summarizeWpfLane(
    "production",
    [wpf({ version: "1.0.59", isCurrent: true, targetVersion: "1.0.59" })],
    enCopy,
    ruleList([rule({ targetVersion: "1.0.59" })]),
  );
  assert.equal(allScope.status, "active");
  assert.equal(allScope.scope, "All devices · +1 rule(s)");
  assert.equal(describeLaneChange(allScope, enCopy), "1.0.59 · Optional · All devices · +1 rule(s)");

  // 规则没读到或一条也没有：和原来完全一样。
  for (const none of [undefined, null, ruleList([])]) {
    const lane = summarizeWpfLane("production", rows, copy, none);
    assert.equal(lane.scope, "1 个分店");
    assert.deepEqual(lane.attentions, [
      { kind: "partial-rollout", scope: "1 个分店" },
      { kind: "pending-release", count: 2, latest: "1.0.61" },
    ]);
  }

  // 汇总：规则数据源读取失败不把 WPF 线路标成读取失败，读到了就用上。
  const wpfRows: ReleaseOverviewSources["wpfProduction"] = { state: "ready", value: rows };
  const failedRules = buildReleaseOverview({ wpfProduction: wpfRows, wpfProductionRules: { state: "error" } }, copy);
  const failedLane = failedRules.lanes.find((lane) => lane.key === "wpf-production")!;
  assert.equal(failedLane.status, "pending");
  assert.equal(failedLane.scope, "1 个分店");
  const readyRules = buildReleaseOverview(
    { wpfProduction: wpfRows, wpfProductionRules: { state: "ready", value: ruleList([rule({})]) } },
    copy,
  );
  assert.equal(readyRules.lanes.find((lane) => lane.key === "wpf-production")!.scope, "1 个分店 · 另 1 条规则");
}

// ---- 全部失败 ----
{
  const failed: ReleaseOverviewSources = Object.fromEntries(
    ["mobileIosNative", "mobileAndroidNative", "mobileIosOta", "mobileAndroidOta", "ipadNative", "ipadOta", "androidPadNative", "androidPadOta", "handheld", "wpfProduction", "wpfPreview"].map(
      (key) => [key, { state: "error" }],
    ),
  );
  const model = buildReleaseOverview(failed, copy);
  assert.ok(model.lanes.every((lane: ReleaseLaneSummary) => lane.status === "error"));
  assert.equal(model.attention.length, 0);
  assert.equal(model.recent.length, 0);
  assert.deepEqual(model.terminalStatus, { mobile: "error", ipad: "error", "android-pad": "error", handheld: "error", wpf: "error" });
}

console.log("release overview logic.test.ts: ok");

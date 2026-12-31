import assert from "node:assert/strict";
import {
  androidNativeFormFrom,
  buildAndroidNativeConfirmation,
  buildAndroidNativePolicyPayload,
  diffAndroidNativePolicyForm,
  formatAndroidBuildLabel,
  formatAndroidTargetDeviceLabel,
  normalizeAndroidNativeTargets,
  resolveAndroidNativeSaveError,
  supportsAndroidTargeting,
  validateAndroidNativePolicy,
} from "./android-native-logic";
import type {
  AndroidNativeLatestBuild,
  AndroidNativePolicy,
  AndroidNativePolicyForm,
} from "./types";

const latest: AndroidNativeLatestBuild = {
  easBuildId: "b",
  appVersion: "1.0.14",
  appBuildVersion: 21,
  completedAt: null,
};
const policy: AndroidNativePolicy = {
  enabled: true,
  minimumSupportedBuildNumber: 20,
  releaseMessage: "升级说明",
  targetScope: "stores",
  targetStoreGuids: ["s1"],
  targetDeviceRegistrationIds: [],
  targetDevices: [],
  policyVersion: 5,
  updatedAt: null,
  updatedBy: null,
  latestBuild: latest,
};
const form = (
  overrides: Partial<AndroidNativePolicyForm> = {},
): AndroidNativePolicyForm => ({ ...androidNativeFormFrom(policy), ...overrides });

// ---- 只有安卓平板支持按分店 / 设备灰度 ----
assert.equal(supportsAndroidTargeting("pos-ipad-android"), true);
assert.equal(supportsAndroidTargeting("mobile-android"), false);

// ---- 展示 ----
assert.equal(formatAndroidBuildLabel(latest), "1.0.14 (21)");
assert.equal(formatAndroidBuildLabel(null), "—");
assert.equal(
  formatAndroidTargetDeviceLabel({
    systemDeviceNumber: "POS_1042_0047",
    storeCode: "1042",
    remarks: null,
  }),
  "POS_1042_0047 · 1042",
);

// ---- 表单初值 ----
assert.deepEqual(form(), {
  enabled: true,
  minimumSupportedBuildNumber: "20",
  releaseMessage: "升级说明",
  targetScope: "stores",
  targetStoreGuids: ["s1"],
  targetDeviceRegistrationIds: [],
});
assert.equal(
  androidNativeFormFrom({ ...policy, minimumSupportedBuildNumber: null })
    .minimumSupportedBuildNumber,
  "",
);

// ---- 范围规范化：只留当前作用域那一组，去空白去重，设备只认正整数 ----
assert.deepEqual(
  normalizeAndroidNativeTargets({
    targetScope: "stores",
    targetStoreGuids: [" s1 ", "s1", "", "s2"],
    targetDeviceRegistrationIds: [3],
  }),
  { targetScope: "stores", targetStoreGuids: ["s1", "s2"], targetDeviceRegistrationIds: [] },
);
assert.deepEqual(
  normalizeAndroidNativeTargets({
    targetScope: "devices",
    targetStoreGuids: ["s1"],
    targetDeviceRegistrationIds: [3, 3, 0, -1, 1.5, 4],
  }),
  { targetScope: "devices", targetStoreGuids: [], targetDeviceRegistrationIds: [3, 4] },
);
assert.deepEqual(normalizeAndroidNativeTargets({}), {
  targetScope: "all",
  targetStoreGuids: [],
  targetDeviceRegistrationIds: [],
});

// ---- 校验：与后端 PUT 规则一致 ----
assert.equal(validateAndroidNativePolicy(form({ enabled: false, minimumSupportedBuildNumber: "" }), null), null, "停用不校验");
assert.equal(validateAndroidNativePolicy(form(), null), "NO_LATEST_BUILD", "没有公开包不能启用");
assert.equal(validateAndroidNativePolicy(form({ minimumSupportedBuildNumber: " " }), latest), "MINIMUM_BUILD_REQUIRED");
for (const bad of ["0", "-1", "1.5", "abc", "2147483648"])
  assert.equal(
    validateAndroidNativePolicy(form({ minimumSupportedBuildNumber: bad }), latest),
    "MINIMUM_BUILD_INVALID",
    bad,
  );
assert.equal(
  validateAndroidNativePolicy(form({ minimumSupportedBuildNumber: "22" }), latest),
  "MINIMUM_BUILD_ABOVE_LATEST",
  "高于公开包会把设备锁死在装不上的版本",
);
assert.equal(validateAndroidNativePolicy(form({ minimumSupportedBuildNumber: "21" }), latest), null, "等于公开包构建号允许");
assert.equal(
  validateAndroidNativePolicy(form({ releaseMessage: "x".repeat(1001) }), latest),
  "RELEASE_MESSAGE_TOO_LONG",
);
assert.equal(
  validateAndroidNativePolicy(form({ targetStoreGuids: [] }), latest, true),
  "TARGET_STORES_REQUIRED",
);
assert.equal(
  validateAndroidNativePolicy(form({ targetScope: "devices" }), latest, true),
  "TARGET_DEVICES_REQUIRED",
);
assert.equal(
  validateAndroidNativePolicy(form({ targetStoreGuids: [] }), latest, false),
  null,
  "员工 App 不校验范围",
);
assert.equal(
  validateAndroidNativePolicy(form({ targetScope: "devices", targetDeviceRegistrationIds: [9] }), latest, true),
  null,
);

// ---- 请求体 ----
assert.deepEqual(buildAndroidNativePolicyPayload(form({ releaseMessage: "  说明 " }), 5, true), {
  expectedPolicyVersion: 5,
  enabled: true,
  minimumSupportedBuildNumber: 20,
  releaseMessage: "说明",
  targetScope: "stores",
  targetStoreGuids: ["s1"],
  targetDeviceRegistrationIds: [],
});
assert.deepEqual(
  buildAndroidNativePolicyPayload(form({ releaseMessage: " " }), 5, false),
  { expectedPolicyVersion: 5, enabled: true, minimumSupportedBuildNumber: 20, releaseMessage: null },
  "员工 App 不提交范围字段",
);
assert.deepEqual(
  buildAndroidNativePolicyPayload(form({ enabled: false }), 6, true),
  {
    expectedPolicyVersion: 6,
    enabled: false,
    minimumSupportedBuildNumber: null,
    releaseMessage: null,
    targetScope: "all",
    targetStoreGuids: [],
    targetDeviceRegistrationIds: [],
  },
  "停用时最低构建号、说明、范围一并清空，且显式传 all",
);
assert.deepEqual(buildAndroidNativePolicyPayload(form({ enabled: false }), 6, false), {
  expectedPolicyVersion: 6,
  enabled: false,
  minimumSupportedBuildNumber: null,
  releaseMessage: null,
});

// ---- 确认摘要：展示即将提交的规范化值 ----
assert.deepEqual(
  buildAndroidNativeConfirmation(
    form({ targetScope: "devices", targetDeviceRegistrationIds: [3, 3, 4] }),
    latest,
    true,
  ),
  {
    enabled: true,
    minimumSupportedBuildNumber: 20,
    latestBuildLabel: "1.0.14 (21)",
    releaseMessage: "升级说明",
    target: { targetScope: "devices", storeCount: 0, deviceCount: 2 },
  },
);
assert.equal(buildAndroidNativeConfirmation(form(), latest, false).target, undefined);
assert.deepEqual(buildAndroidNativeConfirmation(form({ enabled: false }), latest, true).target, {
  targetScope: "all",
  storeCount: 0,
  deviceCount: 0,
});

// ---- 修改项 ----
assert.deepEqual(diffAndroidNativePolicyForm(form(), form(), true), []);
assert.deepEqual(
  diffAndroidNativePolicyForm(
    form(),
    form({ enabled: false, minimumSupportedBuildNumber: "21", releaseMessage: "新", targetStoreGuids: ["s1", "s2"] }),
    true,
  ),
  ["enabled", "minimumBuild", "message", "scope"],
);
assert.deepEqual(
  diffAndroidNativePolicyForm(form(), form({ targetDeviceRegistrationIds: [9] }), true),
  [],
  "当前是按分店：另一组里残留的设备不算修改",
);
assert.deepEqual(
  diffAndroidNativePolicyForm(form(), form({ targetStoreGuids: ["s2"] }), false),
  [],
  "员工 App 不比较范围",
);

// ---- 服务端校验错误码 ----
assert.equal(
  resolveAndroidNativeSaveError({ response: { status: 400, data: { errorCode: "TARGET_DEVICES_INVALID" } } }),
  "TARGET_DEVICES_INVALID",
);
assert.equal(
  resolveAndroidNativeSaveError(Object.assign(new Error("x"), { code: "MINIMUM_BUILD_ABOVE_LATEST" })),
  "MINIMUM_BUILD_ABOVE_LATEST",
);
assert.equal(
  resolveAndroidNativeSaveError(Object.assign(new Error("x"), { code: "APP_UPDATE_POLICY_VERSION_CONFLICT" })),
  null,
  "版本冲突不是校验错误，交给统一的冲突重读流程",
);
assert.equal(resolveAndroidNativeSaveError(new Error("network")), null);

console.log("android native policy logic tests: ok");

import assert from "node:assert/strict";
import test from "node:test";

import {
  POS_IPAD_OTA_NONE_POLICY,
  normalizeAppUpdateCacheScope,
  normalizePosIpadOtaUpdatePolicy,
  otaPolicyPlatform,
  otaPolicyUpdateId,
  otaUpdatePlatformForDeviceSystem,
} from "@/core/contracts/ota-app-updates";

const updateId = "123e4567-e89b-42d3-a456-426614174000";
const updateGroupId = "223e4567-e89b-42d3-a456-426614174000";

test("OTA 策略严格保留七字段，并规范化 optional/required 的 EAS 标识", () => {
  assert.deepEqual(
    normalizePosIpadOtaUpdatePolicy({
      state: "required",
      policyVersion: "policy-42",
      channel: "Store-S001",
      runtimeVersion: "1.2.3",
      iosUpdateId: updateId.toUpperCase(),
      updateGroupId: updateGroupId.toUpperCase(),
      releaseMessage: "  修复收银问题。  ",
    }),
    {
      state: "required",
      policyVersion: "policy-42",
      channel: "Store-S001",
      runtimeVersion: "1.2.3",
      iosUpdateId: updateId,
      updateGroupId,
      releaseMessage: "修复收银问题。",
    },
  );
});

test("none 必须使用冻结的完整七字段形状", () => {
  assert.deepEqual(
    normalizePosIpadOtaUpdatePolicy({
      state: "none",
      policyVersion: "none",
      channel: null,
      runtimeVersion: null,
      iosUpdateId: null,
      updateGroupId: null,
      releaseMessage: null,
    }),
    POS_IPAD_OTA_NONE_POLICY,
  );

  for (const malformed of [
    { ...POS_IPAD_OTA_NONE_POLICY, policyVersion: "policy-1" },
    { ...POS_IPAD_OTA_NONE_POLICY, channel: "production" },
    { ...POS_IPAD_OTA_NONE_POLICY, releaseMessage: "unexpected" },
  ]) {
    assert.throws(
      () => normalizePosIpadOtaUpdatePolicy(malformed),
      /none policy/i,
    );
  }
});

test("OTA 策略拒绝缺字段、额外字段、非法 state、空标识和非 UUID", () => {
  const valid = {
    state: "optional",
    policyVersion: "policy-42",
    channel: "store-s001",
    runtimeVersion: "1.2.3",
    iosUpdateId: updateId,
    updateGroupId,
    releaseMessage: null,
  } as const;

  for (const malformed of [
    { ...valid, accessToken: "forbidden" },
    { ...valid, releaseMessage: undefined },
    { ...valid, state: "later" },
    { ...valid, channel: "" },
    { ...valid, iosUpdateId: "not-a-uuid" },
    { ...valid, updateGroupId: null },
  ]) {
    assert.throws(() => normalizePosIpadOtaUpdatePolicy(malformed));
  }
});

test("runtime compatibility token 在策略与 cache scope 中统一限制为 1..120", () => {
  const maximum = `r${"a".repeat(119)}`;
  const policy = {
    state: "optional",
    policyVersion: "policy-42",
    channel: "pos-ipad-release-boundary",
    runtimeVersion: maximum,
    iosUpdateId: updateId,
    updateGroupId,
    releaseMessage: null,
  } as const;
  assert.equal(
    normalizePosIpadOtaUpdatePolicy(policy).runtimeVersion,
    maximum,
  );
  assert.equal(
    normalizeAppUpdateCacheScope({
      apiOrigin: "https://pos.example.test",
      storeCode: "S001",
      runtimeVersion: maximum,
      installedVersion: "1.2.3",
    }).runtimeVersion,
    maximum,
  );

  const tooLong = `r${"a".repeat(120)}`;
  assert.throws(
    () =>
      normalizePosIpadOtaUpdatePolicy({
        ...policy,
        runtimeVersion: tooLong,
      }),
    /runtimeVersion/,
  );
  assert.throws(
    () =>
      normalizeAppUpdateCacheScope({
        apiOrigin: "https://pos.example.test",
        storeCode: "S001",
        runtimeVersion: tooLong,
        installedVersion: "1.2.3",
      }),
    /runtimeVersion/,
  );
});

test("安卓平板策略用 androidUpdateId，与 iPad 形状互斥", () => {
  const android = normalizePosIpadOtaUpdatePolicy(
    {
      state: "optional",
      policyVersion: "12",
      channel: "pos-ipad-release-android-20261201-abc1234",
      runtimeVersion: "0.2.0",
      androidUpdateId: updateId.toUpperCase(),
      updateGroupId,
      releaseMessage: null,
    },
    "android",
  );
  assert.deepEqual(android, {
    state: "optional",
    policyVersion: "12",
    channel: "pos-ipad-release-android-20261201-abc1234",
    runtimeVersion: "0.2.0",
    androidUpdateId: updateId,
    updateGroupId,
    releaseMessage: null,
  });
  assert.equal(otaPolicyPlatform(android), "android");
  assert.equal(otaPolicyUpdateId(android), updateId);
  assert.equal(otaPolicyUpdateId(POS_IPAD_OTA_NONE_POLICY), null);

  // 两个平台的 update ID 同时出现、都不出现，都拒绝。
  for (const malformed of [
    {
      state: "optional",
      policyVersion: "12",
      channel: "pos-ipad-release-android-x",
      runtimeVersion: "0.2.0",
      iosUpdateId: updateId,
      androidUpdateId: updateId,
      updateGroupId,
      releaseMessage: null,
    },
    {
      state: "optional",
      policyVersion: "12",
      channel: "pos-ipad-release-android-x",
      runtimeVersion: "0.2.0",
      updateGroupId,
      releaseMessage: null,
    },
  ]) {
    assert.throws(
      () => normalizePosIpadOtaUpdatePolicy(malformed),
      /exactly one platform update id/i,
    );
  }
});

test("远端策略必须是本机平台的形状：iPad 不收安卓更新，安卓平板不收 iOS 更新", () => {
  const iosPolicy = {
    state: "required",
    policyVersion: "7",
    channel: "pos-ipad-release-a",
    runtimeVersion: "0.2.0",
    iosUpdateId: updateId,
    updateGroupId,
    releaseMessage: null,
  };
  const androidPolicy = {
    state: "required",
    policyVersion: "8",
    channel: "pos-ipad-release-android-a",
    runtimeVersion: "0.2.0",
    androidUpdateId: updateId,
    updateGroupId,
    releaseMessage: null,
  };
  assert.throws(
    () => normalizePosIpadOtaUpdatePolicy(iosPolicy, "android"),
    /does not match this device/i,
  );
  assert.throws(
    () => normalizePosIpadOtaUpdatePolicy(androidPolicy, "ios"),
    /does not match this device/i,
  );
  assert.equal(normalizePosIpadOtaUpdatePolicy(iosPolicy, "ios").state, "required");
  assert.equal(normalizePosIpadOtaUpdatePolicy(androidPolicy, "android").state, "required");
  // 未指定平台（读本机缓存）时两种形状都能读回。
  assert.equal(otaPolicyUpdateId(normalizePosIpadOtaUpdatePolicy(androidPolicy)), updateId);
});

test("安卓 none 策略也归一成同一个 none 常量，多一个 iosUpdateId 字段则拒绝", () => {
  const androidNone = {
    state: "none",
    policyVersion: "none",
    channel: null,
    runtimeVersion: null,
    androidUpdateId: null,
    updateGroupId: null,
    releaseMessage: null,
  };
  assert.equal(
    normalizePosIpadOtaUpdatePolicy(androidNone, "android"),
    POS_IPAD_OTA_NONE_POLICY,
  );
  assert.throws(
    () => normalizePosIpadOtaUpdatePolicy({ ...androidNone, iosUpdateId: null }, "android"),
    /exactly one platform update id/i,
  );
  assert.throws(
    () => normalizePosIpadOtaUpdatePolicy({ ...androidNone, androidUpdateId: updateId }),
    /none policy/i,
  );
});

test("设备系统映射 OTA 平台：AndroidTablet → android，其余 → ios", () => {
  assert.equal(otaUpdatePlatformForDeviceSystem("AndroidTablet"), "android");
  assert.equal(otaUpdatePlatformForDeviceSystem("iPadOS"), "ios");
});

import assert from "node:assert/strict";
import test from "node:test";
import {
  createAppDownloadsApi,
  type AppDownloadsTransport,
} from "./api-contract";

function harness(reply: unknown) {
  const calls: {
    method: string;
    url: string;
    value: unknown;
    config?: unknown;
  }[] = [];
  const transport: AppDownloadsTransport = {
    async get(url, value) {
      calls.push({ method: "GET", url, value });
      return { data: reply };
    },
    async post(url, value) {
      calls.push({ method: "POST", url, value });
      return { data: reply };
    },
    async put(url, value, config) {
      calls.push({ method: "PUT", url, value, config });
      return { data: reply };
    },
    async delete(url, config) {
      calls.push({ method: "DELETE", url, value: undefined, config });
      return { data: reply };
    },
  };
  return { api: createAppDownloadsApi(transport), calls };
}

test("安装包完整镜像字段、分页与 /api 相对路径", async () => {
  for (const key of ["items", "list", "data"]) {
    const { api, calls } = harness({
      success: true,
      data: {
        [key]: [
          {
            id: "build",
            appKey: "pos-handheld",
            artifactUrl: "https://example.test/a.apk",
            originalArtifactUrl: "https://expo.dev/a.apk",
            cosArtifactUrl: "https://example.test/a.apk",
            cosObjectKey: "builds/a.apk",
            cosMirrorStatus: "Succeeded",
            cosMirrorError: null,
            cosMirroredAt: "2026-09-06",
            gitCommitHash: "abc",
            buildDetailsPageUrl: "https://expo.dev/build/1",
          },
        ],
        total: 45,
        page: 2,
        pageSize: 20,
      },
    });
    const result = await api.getBuilds("pos-handheld", "preview", 2);
    assert.equal(result.total, 45);
    assert.equal(result.page, 2);
    assert.equal(result.items[0].cosMirrorStatus, "Succeeded");
    assert.equal(result.items[0].cosObjectKey, "builds/a.apk");
    assert.equal(result.items[0].originalArtifactUrl, "https://expo.dev/a.apk");
    assert.equal(result.items[0].gitCommitHash, "abc");
    assert.deepEqual(calls[0], {
      method: "GET",
      url: "/mobile-app-builds",
      value: {
        params: {
          appKey: "pos-handheld",
          profile: "preview",
          page: 2,
          pageSize: 20,
        },
      },
    });
  }
});

test("空的最新版本返回 null，不能生成假版本", async () => {
  assert.equal(
    await harness({ success: true, data: null }).api.getLatestBuild(
      "mobile",
      "production",
    ),
    null,
  );
});

test("Mobile OTA 候选严格隔离 app、environment、platform、clientChannel", async () => {
  const good = {
    id: "good",
    appKey: "mobile",
    environment: "preview",
    platform: "ios",
    clientChannel: "preview",
    runtimeVersion: "runtime",
    updateGroupId: "group",
  };
  const rows = [
    good,
    { ...good, id: "wrong-app", appKey: "pos-handheld" },
    { ...good, environment: "production" },
    { ...good, platform: "android" },
    { ...good, clientChannel: "production" },
  ];
  assert.deepEqual(
    (
      await harness({
        success: true,
        data: { items: rows },
      }).api.getMobileOtaReleases("preview", "ios")
    ).map((item) => item.id),
    ["good"],
  );
});

test("POS Handheld 四个候选通道与 iOS App Store 链接", async () => {
  for (const platform of ["android", "ios"] as const)
    for (const kind of ["native", "ota"] as const) {
      const row = {
        id: "candidate",
        platform,
        kind,
        artifactUrl: "https://apps.apple.com/au/app/id1",
        activatable: true,
      };
      const { api, calls } = harness({
        success: true,
        data: {
          items: [
            row,
            {
              ...row,
              id: "wrong-lane",
              lane: platform === "ios" ? "android-native" : "ios-native",
            },
          ],
        },
      });
      const result = await api.getHandheldCandidates(platform, kind);
      assert.equal(result.length, 1);
      assert.equal(result[0].lane, `${platform}-${kind}`);
      assert.equal(result[0].activatable, true);
      if (platform === "ios" && kind === "native")
        assert.equal(result[0].appStoreUrl, row.artifactUrl);
      assert.equal(
        calls[0].url,
        kind === "native"
          ? `/app-update-policies/pos-handheld/candidates/native/${platform}`
          : "/app-update-policies/pos-handheld/candidates/ota",
      );
    }
});

test("Handheld 策略与历史保留 lane 和 policyVersion", async () => {
  const policies = [
    {
      lane: "ios-ota",
      enabled: true,
      required: true,
      policyVersion: 12,
      candidateId: "candidate",
      candidateValid: false,
      blockedReason: "fingerprint_mismatch",
    },
  ];
  const result = await harness({
    success: true,
    data: { policies },
  }).api.getHandheldPolicies();
  assert.equal(result[0].candidateValid, false);
  assert.equal(result[0].policyVersion, 12);
  const revisions = await harness({
    success: true,
    data: {
      items: [
        {
          id: "revision",
          lane: "ios-ota",
          policyVersion: 12,
          snapshot: { enabled: true },
        },
      ],
    },
  }).api.getHandheldRevisions("ios-ota");
  assert.equal(revisions[0].lane, "ios-ota");
  assert.deepEqual(JSON.parse(revisions[0].snapshotJson), { enabled: true });
});

test("版本登记仅发登记接口，不触碰策略", async () => {
  const { api, calls } = harness({
    success: true,
    data: { id: "ios", app: "pos-ipad", buildNumber: "47" },
  });
  await api.registerIosRelease({
    app: "pos-ipad",
    appStoreId: "1",
    buildNumber: "47",
    storefront: "au",
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/app-update-releases/ios");
  assert.equal(calls[0].method, "POST");
});

test("所有策略写入保留 expectedPolicyVersion 并使用对应通道", async () => {
  const payload = { expectedPolicyVersion: 7, enabled: false, releaseId: null };
  const { api, calls } = harness({ success: true, data: {} });
  await api.saveNativePolicy("mobile-ios", payload);
  await api.saveNativePolicy("pos-ipad", payload);
  await api.saveIpadOtaRollout("ios", payload);
  await api.saveMobileOtaPolicy("preview", "ios", payload);
  await api.saveHandheldPolicy("ios-ota", payload);
  assert.deepEqual(
    calls.map((call) => call.url),
    [
      "/app-update-policies/mobile-ios",
      "/app-update-policies/pos-ipad/native",
      "/pos-ipad/ota-rollout",
      "/app-update-policies/mobile-ota/preview/ios",
      "/app-update-policies/pos-handheld/ios-ota",
    ],
  );
  assert.ok(
    calls.every((call) => call.method === "PUT" && call.value === payload),
  );
});

test("HTTP 200 的业务失败仍抛出，并保留并发冲突错误码", async () => {
  const { api } = harness({
    success: false,
    message: "conflict",
    errorCode: "APP_UPDATE_POLICY_VERSION_CONFLICT",
    data: null,
  });
  await assert.rejects(
    api.saveNativePolicy("mobile-ios", {}),
    (error: unknown) =>
      (error as { code?: string }).code ===
      "APP_UPDATE_POLICY_VERSION_CONFLICT",
  );
  await assert.rejects(api.getBuilds("mobile", "production"), /conflict/);
});

test("OTA 安装历史支持第二页查询", async () => {
  const { api, calls } = harness({
    success: true,
    data: { items: [], total: 21, page: 2, pageSize: 20 },
  });
  const result = await api.getOtaBuildHistory(
    "pos-handheld",
    "production",
    "runtime",
    2,
  );
  assert.equal(result.page, 2);
  assert.deepEqual(calls[0].value, {
    params: {
      page: 2,
      pageSize: 20,
      appKey: "pos-handheld",
      channel: "pos-handheld-production",
      runtimeVersion: "runtime",
    },
  });
});

test("大屏 OTA 读写显式带 platform：iPad=ios、安卓平板=android，请求体不变", async () => {
  const payload = { expectedPolicyVersion: 3, enabled: true, releaseId: "r" };
  for (const platform of ["ios", "android"] as const) {
    const { api, calls } = harness({
      success: true,
      data: { platform, policyVersion: 4, updatedBy: "sean", updatedAt: "2026-12-01T00:00:00Z" },
    });
    const rollout = await api.getIpadOtaRollout(platform);
    assert.equal(rollout.platform, platform);
    assert.equal(rollout.updatedBy, "sean");
    await api.saveIpadOtaRollout(platform, payload);
    assert.deepEqual(calls[0], {
      method: "GET",
      url: "/pos-ipad/ota-rollout",
      value: { params: { platform } },
    });
    assert.equal(calls[1].method, "PUT");
    assert.equal(calls[1].url, "/pos-ipad/ota-rollout");
    assert.equal(calls[1].value, payload, "请求体原样透传，平台只走 query");
    assert.deepEqual(calls[1].config, { params: { platform } });
  }
});

test("大屏 OTA 发布按平台取数并补 platform / Android Update ID；旧后端返回的串台数据被丢弃", async () => {
  const rows = [
    { id: "ios-1", platform: "ios", iosUpdateId: "ios-update", updateGroupId: "g1" },
    { id: "legacy", iosUpdateId: "legacy-update", updateGroupId: "g2" },
    { id: "android-1", platform: "Android", androidUpdateId: "android-update", updateGroupId: "g3" },
  ];
  const android = harness({ success: true, data: { items: rows } });
  const androidReleases = await android.api.getIpadOtaReleases("android");
  assert.deepEqual(android.calls[0], {
    method: "GET",
    url: "/pos-ipad/ota-releases",
    value: { params: { platform: "android" } },
  });
  assert.deepEqual(
    androidReleases.map((item) => [item.id, item.platform, item.androidUpdateId, item.iosUpdateId]),
    [["android-1", "android", "android-update", null]],
  );
  const ios = harness({ success: true, data: { items: rows } });
  assert.deepEqual(
    (await ios.api.getIpadOtaReleases("ios")).map((item) => item.id),
    ["ios-1", "legacy"],
    "缺 platform 的旧记录按 iPad",
  );
});

test("安卓原生最低构建号策略：两个终端各走自己的路由，归一化范围与公开包", async () => {
  const reply = {
    success: true,
    data: {
      enabled: true,
      minimumSupportedBuildNumber: 20,
      releaseMessage: " ",
      targetScope: "devices",
      targetStoreGuids: ["s1", 2],
      targetDeviceRegistrationIds: [7, 0, "8"],
      targetDevices: [{ deviceRegistrationId: 7, systemDeviceNumber: "POS_1042_0047", storeCode: "1042" }, {}],
      policyVersion: 5,
      updatedAt: "2026-12-04T00:00:00Z",
      updatedBy: "sean",
      latestBuild: { easBuildId: "b", appVersion: "1.0.14", appBuildVersion: 21 },
    },
  };
  const { api, calls } = harness(reply);
  const pad = await api.getAndroidNativePolicy("pos-ipad-android");
  await api.getAndroidNativePolicy("mobile-android");
  const payload = { expectedPolicyVersion: 5, enabled: false };
  await api.saveAndroidNativePolicy("pos-ipad-android", payload);
  await api.saveAndroidNativePolicy("mobile-android", payload);
  assert.deepEqual(
    calls.map((call) => `${call.method} ${call.url}`),
    [
      "GET /app-update-policies/pos-ipad-android",
      "GET /app-update-policies/mobile-android",
      "PUT /app-update-policies/pos-ipad-android",
      "PUT /app-update-policies/mobile-android",
    ],
  );
  assert.equal(calls[2].value, payload);
  assert.equal(pad.targetScope, "devices");
  assert.deepEqual(pad.targetStoreGuids, ["s1"]);
  assert.deepEqual(pad.targetDeviceRegistrationIds, [7]);
  assert.deepEqual(pad.targetDevices.map((item) => item.systemDeviceNumber), ["POS_1042_0047"]);
  assert.equal(pad.latestBuild?.appBuildVersion, 21);
  assert.equal(pad.policyVersion, 5);
  assert.equal(pad.updatedBy, "sean");
  // 旧后端不返回作用域：按全部；没有公开包时为 null。
  const legacy = await harness({ success: true, data: { enabled: false } }).api.getAndroidNativePolicy("mobile-android");
  assert.equal(legacy.targetScope, "all");
  assert.equal(legacy.latestBuild, null);
});

test("安卓平板 APK 构建列表用 appKey=pos-ipad", async () => {
  const { api, calls } = harness({
    success: true,
    data: { items: [{ id: "b1", appKey: "pos-ipad", appVersion: "1.0.14", appBuildVersion: "21" }], total: 1, page: 1, pageSize: 20 },
  });
  const result = await api.getBuilds("pos-ipad", "production");
  assert.equal(result.items.length, 1);
  assert.deepEqual(calls[0].value, {
    params: { appKey: "pos-ipad", profile: "production", page: 1, pageSize: 20 },
  });
});

test("OTA 覆盖：列表按平台隔离，写入不带 platform，删除带 expectedPolicyVersion", async () => {
  const rows = [
    { id: "a1", platform: "android", targetType: "device", deviceRegistrationId: 9, deviceNumber: "POS_1028_0539", releaseId: "r1", policyVersion: 2, enabled: true, release: { id: "r1", platform: "android", androidUpdateId: "u" } },
    { id: "i1", platform: "ios", targetType: "store", storeGuid: "s", releaseId: "r2", policyVersion: 1 },
  ];
  const list = harness({ success: true, data: rows });
  const android = await list.api.getIpadOtaAssignments("android");
  assert.deepEqual(list.calls[0], {
    method: "GET",
    url: "/pos-ipad/ota-assignments",
    value: { params: { platform: "android" } },
  });
  assert.deepEqual(android.map((item) => item.id), ["a1"], "别的平台的覆盖不能混进来");
  assert.equal(android[0].targetType, "device");
  assert.equal(android[0].deviceRegistrationId, 9);
  assert.equal(android[0].release?.androidUpdateId, "u");

  const { api, calls } = harness({ success: true, data: rows[0] });
  const body = { releaseId: "r1" };
  await api.createIpadOtaAssignment(body);
  await api.updateIpadOtaAssignment("a/1", body);
  await api.deleteIpadOtaAssignment("a/1", 7);
  assert.deepEqual(calls[0], { method: "POST", url: "/pos-ipad/ota-assignments", value: body });
  assert.equal(calls[1].method, "PUT");
  assert.equal(calls[1].url, "/pos-ipad/ota-assignments/a%2F1");
  assert.equal(calls[1].value, body);
  assert.equal(calls[1].config, undefined, "修改不带 platform，由所选发布决定平台");
  assert.deepEqual(calls[2], {
    method: "DELETE",
    url: "/pos-ipad/ota-assignments/a%2F1",
    value: undefined,
    config: { params: { expectedPolicyVersion: 7 } },
  });
});

test("OTA 覆盖设备候选：分页搜索按平台取，空条件不入参，无注册 ID 的行丢弃", async () => {
  const { api, calls } = harness({
    success: true,
    data: {
      items: [{ deviceRegistrationId: 3, systemDeviceNumber: "POS_1042_0047", isOnline: true }, { systemDeviceNumber: "ghost" }],
      total: 2,
      page: 1,
      pageSize: 20,
    },
  });
  const all = await api.getIpadOtaTargetDevices("android", { keyword: "  " });
  assert.deepEqual(all.items.map((item) => item.deviceRegistrationId), [3]);
  assert.equal(all.items[0].isOnline, true);
  await api.getIpadOtaTargetDevices("ios", { storeGuid: "store", keyword: " 0047 ", page: 2 });
  assert.equal(calls[0].url, "/pos-ipad/ota-assignments/target-options/devices");
  assert.deepEqual(calls[0].value, { params: { platform: "android", page: 1, pageSize: 20 } });
  assert.deepEqual(calls[1].value, {
    params: { platform: "ios", storeGuid: "store", keyword: "0047", page: 2, pageSize: 20 },
  });
});

test("员工端 OTA 归一化 legacy / 附加目标 / 更新人；手持策略带托管标识", async () => {
  const policy = await harness({
    success: true,
    data: {
      enabled: true,
      policyVersion: 9,
      targetReleaseId: "t1",
      additionalTargets: [{ targetReleaseId: "t2", targetRuntimeVersion: "1.0.14" }, { targetRuntimeVersion: "x" }],
      updatedAt: "2026-12-01T00:00:00Z",
      updatedBy: "ota-admin",
    },
  }).api.getMobileOtaPolicy("production", "ios");
  assert.deepEqual(policy.additionalTargets, [{ targetReleaseId: "t2", targetRuntimeVersion: "1.0.14" }]);
  assert.equal(policy.updatedBy, "ota-admin");
  const row = { appKey: "mobile", environment: "production", platform: "ios", clientChannel: "production" };
  const releases = await harness({
    success: true,
    data: { items: [{ ...row, id: "new" }, { ...row, id: "old", legacy: true }] },
  }).api.getMobileOtaReleases("production", "ios");
  assert.deepEqual(releases.map((item) => [item.id, item.legacy]), [["new", false], ["old", true]]);
  const handheld = await harness({
    success: true,
    data: {
      policies: [
        { lane: "android-native", id: "p1", updatedBy: "pos-admin", updatedAt: "2026-12-02T00:00:00Z" },
        { lane: "ios-native", id: null },
        { lane: "ios-ota", id: null, managed: true },
      ],
    },
  }).api.getHandheldPolicies();
  assert.deepEqual(handheld.map((item) => item.managed), [true, false, true]);
  assert.equal(handheld[0].updatedBy, "pos-admin");
});

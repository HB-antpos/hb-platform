import assert from "node:assert/strict";
import test from "node:test";

import type {
  AndroidApkInstallerNativePort,
  ApkDownloadProgressEvent,
  DownloadApkRequest,
  InstallVerifiedApkRequest,
} from "./android-apk-installer-native";
import {
  ANDROID_TABLET_APK_TRUSTED_ORIGINS,
  AndroidApkUpdateService,
  androidApkHardwareIdSha256,
  androidTabletApkRequirementRequestUrl,
  androidTabletApkRequirementUrl,
  androidTabletLatestApkUrl,
  normalizeAndroidApkRequirement,
  normalizeAndroidLatestBuild,
  type AndroidApkUpdateState,
} from "./android-apk-update-service";
import type { AppUpdateRestartSafetySnapshot } from "./app-update-coordinator";

const COS = "https://hb-sales-2019-1300114625.cos.ap-singapore.myqcloud.com";
const SHA = "b4047ffea9dd02fb2af7dabfe25fdd4a7a65e9b2d782aede7078518484ba2b8c";
const SIGNER = "75B81BA2".padEnd(64, "A");
const SIZE = 185_657_189;

function latest(overrides: Record<string, unknown> = {}) {
  return {
    success: true,
    data: {
      easBuildId: "next-build",
      buildProfile: "production",
      appVersion: "0.2.0",
      appBuildVersion: "3",
      artifactUrl: `${COS}/mobile-app-builds/pos-ipad/next.apk`,
      cosArtifactUrl: `${COS}/mobile-app-builds/pos-ipad/next.apk`,
      artifactSha256: SHA,
      artifactSize: SIZE,
      ...overrides,
    },
  };
}

function safe(overrides: Partial<AppUpdateRestartSafetySnapshot> = {}) {
  return {
    hasActiveCart: false,
    hasUnresolvedPayment: false,
    hasPendingDurableWrite: false,
    hasRecoveryRequired: false,
    hasCatalogRefreshInFlight: false,
    hasSyncOrAuditInFlight: false,
    hasFulfilmentInFlight: false,
    ...overrides,
  };
}

class FakeInstaller implements AndroidApkInstallerNativePort {
  public installedVersionCode = 2;
  public signer: string | null = SIGNER;
  public permission: "granted" | "denied" = "granted";
  public verifiedFiles = new Set<string>();
  public downloads: DownloadApkRequest[] = [];
  public removed: string[] = [];
  public installs: InstallVerifiedApkRequest[] = [];
  public openedSettings = 0;
  public failDownload = false;
  public progressListener: ((event: ApkDownloadProgressEvent) => void) | null = null;
  public onDownload: ((request: DownloadApkRequest) => Promise<void>) | null = null;

  public addListener(
    _event: "onDownloadProgress",
    listener: (event: ApkDownloadProgressEvent) => void,
  ) {
    this.progressListener = listener;
    return {
      remove: () => {
        if (this.progressListener === listener) this.progressListener = null;
      },
    };
  }

  public async getInstalledIdentity() {
    return {
      packageName: "com.hbweb.posipad",
      versionCode: this.installedVersionCode,
      versionName: "0.2.0",
      signingCertificateSha256: this.signer,
    };
  }

  public async getInstallPermissionStatus() {
    return this.permission;
  }

  public async openInstallPermissionSettings() {
    this.openedSettings += 1;
  }

  public async getDownloadDirectory() {
    return "file:///data/user/0/com.hbweb.posipad/cache/hb-app-updates/";
  }

  public async downloadApk(request: DownloadApkRequest) {
    this.downloads.push(request);
    await this.onDownload?.(request);
    if (this.failDownload) throw new Error("network dropped");
    this.verifiedFiles.add(request.destinationFileUri);
    return {
      fileUri: request.destinationFileUri,
      sizeBytes: request.expectedSizeBytes,
      finalUrl: request.url,
    };
  }

  public async removeDownloadedApk(fileUri: string) {
    this.removed.push(fileUri);
    this.verifiedFiles.delete(fileUri);
  }

  public async installVerifiedApk(request: InstallVerifiedApkRequest) {
    this.installs.push(request);
    if (!this.verifiedFiles.has(request.fileUri)) throw new Error("missing");
    return {
      launched: true as const,
      packageName: request.expectedPackageName,
      versionCode: request.expectedVersionCode,
    };
  }

  public async verifyDownloadedApk(request: InstallVerifiedApkRequest) {
    if (!this.verifiedFiles.has(request.fileUri)) throw new Error("not downloaded");
  }
}

function service(
  native: FakeInstaller | null,
  options: {
    latestValue?: unknown;
    snapshot?: () => AppUpdateRestartSafetySnapshot;
    now?: () => number;
  } = {},
) {
  let transitions = 0;
  const instance = new AndroidApkUpdateService({
    native,
    fetchLatest: async () => options.latestValue ?? latest(),
    trustedDownloadOrigins: [COS],
    transition: {
      async runTransition(operation) {
        transitions += 1;
        return operation();
      },
    },
    getSafetySnapshot: options.snapshot ?? (() => safe()),
    ...(options.now ? { now: options.now } : {}),
  });
  return { instance, transitions: () => transitions };
}

test("android-latest 只认可信 COS 的 HTTPS 地址、64 位 SHA-256、合理大小与正整数版本号", () => {
  const origins = new Set([COS]);
  const target = normalizeAndroidLatestBuild(latest(), origins);
  assert.deepEqual(target, {
    key: `3:${SHA}`,
    versionName: "0.2.0",
    versionCode: 3,
    sha256: SHA,
    sizeBytes: SIZE,
    downloadUrl: `${COS}/mobile-app-builds/pos-ipad/next.apk`,
  });
  for (const broken of [
    { cosArtifactUrl: null },
    { cosArtifactUrl: "https://expo.dev/artifacts/eas/next.apk" },
    { cosArtifactUrl: `${COS.replace("https", "http")}/next.apk` },
    { artifactSha256: null },
    { artifactSha256: "abc" },
    { artifactSize: 0 },
    { artifactSize: 900 * 1024 * 1024 },
    { appBuildVersion: "3a" },
    { appVersion: "next" },
  ]) {
    assert.equal(
      normalizeAndroidLatestBuild(latest(broken), origins),
      null,
      JSON.stringify(broken),
    );
  }
  assert.equal(normalizeAndroidLatestBuild({ success: true, data: null }, origins), null);
  assert.equal(normalizeAndroidLatestBuild({ success: false }, origins), null);
});

test("最新包地址取 POS API 同域的主 API 匿名接口，只开放 production / preview", () => {
  assert.equal(
    androidTabletLatestApkUrl("https://hotbargain.vip/pos-api", "production"),
    "https://hotbargain.vip/api/mobile-app-builds/pos-ipad/android-latest?profile=production",
  );
  assert.equal(
    androidTabletLatestApkUrl("https://hotbargain.vip/pos-api/", "preview"),
    "https://hotbargain.vip/api/mobile-app-builds/pos-ipad/android-latest?profile=preview",
  );
  assert.equal(androidTabletLatestApkUrl("https://hotbargain.vip/pos-api", "development"), null);
  assert.equal(androidTabletLatestApkUrl("https://hotbargain.vip/pos-api", undefined), null);
  assert.equal(androidTabletLatestApkUrl("not a url", "production"), null);
  assert.deepEqual(ANDROID_TABLET_APK_TRUSTED_ORIGINS, [COS]);
});

test("没有原生模块（iPad / 旧安卓包）时什么都不做", async () => {
  const { instance } = service(null);
  assert.equal(instance.isAvailable(), false);
  await instance.check("startup");
  assert.deepEqual(instance.getState(), { state: "idle" });
  assert.deepEqual(await instance.install(), { action: "unavailable" });
});

test("版本号不比本机高、或本机签名读不出时不下载", async () => {
  const native = new FakeInstaller();
  native.installedVersionCode = 3;
  await service(native).instance.check("startup");
  assert.equal(native.downloads.length, 0);

  const unsigned = new FakeInstaller();
  unsigned.signer = null;
  const { instance } = service(unsigned);
  await instance.check("startup");
  assert.equal(unsigned.downloads.length, 0);
  assert.deepEqual(instance.getState(), { state: "idle" });
});

test("发现新版即后台下载到专用目录，进度按整数百分比推送，原生复验后进入 ready", async () => {
  const native = new FakeInstaller();
  const { instance } = service(native);
  const observed: string[] = [];
  instance.subscribe((state) =>
    observed.push(
      state.state === "downloading"
        ? `downloading:${state.bytesWritten}`
        : state.state,
    ),
  );
  native.onDownload = async (request) => {
    const emit = (bytesWritten: number, destinationFileUri = request.destinationFileUri) =>
      native.progressListener?.({ destinationFileUri, bytesWritten, totalBytes: SIZE });
    emit(0);
    emit(1_000); // 同一个百分比：不推送
    emit(Math.floor(SIZE * 0.42));
    emit(Math.floor(SIZE * 0.9), "file:///other.apk"); // 别的下载：忽略
    emit(SIZE);
  };

  await instance.check("startup");
  const [request] = native.downloads;
  assert.ok(request);
  assert.equal(
    request.destinationFileUri,
    `file:///data/user/0/com.hbweb.posipad/cache/hb-app-updates/hb-pos-ipad-3-${SHA.slice(0, 16)}.apk`,
  );
  assert.deepEqual(request.trustedOrigins, [COS]);
  assert.equal(request.expectedSizeBytes, SIZE);
  assert.deepEqual(observed, [
    "idle",
    "downloading:null",
    "downloading:0",
    `downloading:${Math.floor(SIZE * 0.42)}`,
    `downloading:${SIZE}`,
    "ready",
  ]);
  assert.equal(native.progressListener, null);

  // 同一目标再检查不重复下载。
  await instance.check("startup");
  assert.equal(native.downloads.length, 1);
});

test("上次已下载好的包（App 重开后）原生复验通过就直接可装，不重复下载", async () => {
  const native = new FakeInstaller();
  native.verifiedFiles.add(
    `file:///data/user/0/com.hbweb.posipad/cache/hb-app-updates/hb-pos-ipad-3-${SHA.slice(0, 16)}.apk`,
  );
  const { instance } = service(native);
  await instance.check("startup");
  assert.equal(native.downloads.length, 0);
  assert.equal(instance.getState().state, "ready");
});

test("下载失败时清理残片、显示失败；重试成功后可装", async () => {
  const native = new FakeInstaller();
  native.failDownload = true;
  const { instance } = service(native);
  await instance.check("startup");
  const failed = instance.getState();
  assert.equal(failed.state, "failed");
  assert.equal(native.removed.length, 1);

  native.failDownload = false;
  await instance.retry();
  assert.equal(native.downloads.length, 2);
  assert.equal(instance.getState().state, "ready");
});

test("回到前台的检查按间隔节流；启动检查不受限", async () => {
  let now = 0;
  const native = new FakeInstaller();
  native.installedVersionCode = 3;
  let fetches = 0;
  const instance = new AndroidApkUpdateService({
    native,
    fetchLatest: async () => {
      fetches += 1;
      return latest();
    },
    trustedDownloadOrigins: [COS],
    transition: { runTransition: (operation) => operation() },
    getSafetySnapshot: () => safe(),
    now: () => now,
    minimumCheckIntervalMs: 1_000,
  });
  await instance.check("startup");
  now = 500;
  await instance.check("foreground");
  assert.equal(fetches, 1);
  now = 1_500;
  await instance.check("network");
  assert.equal(fetches, 2);
  await instance.check("startup");
  assert.equal(fetches, 3);
});

test("安装：租约内有交易时拒绝；没开「安装未知应用」时打开设置页；安全且已授权才交给系统安装器", async () => {
  const native = new FakeInstaller();
  let snapshot = safe({ hasActiveCart: true });
  const { instance, transitions } = service(native, { snapshot: () => snapshot });
  await instance.check("startup");
  assert.equal(instance.getState().state, "ready");

  assert.deepEqual(await instance.install(), {
    action: "blocked",
    reason: "active-cart",
  });
  assert.equal(native.installs.length, 0);

  snapshot = safe();
  native.permission = "denied";
  assert.deepEqual(await instance.install(), { action: "permission-required" });
  assert.equal(native.openedSettings, 1);
  assert.equal(native.installs.length, 0);

  native.permission = "granted";
  assert.deepEqual(await instance.install(), { action: "launched" });
  assert.equal(transitions(), 3);
  const [request] = native.installs;
  assert.deepEqual(request, {
    fileUri: `file:///data/user/0/com.hbweb.posipad/cache/hb-app-updates/hb-pos-ipad-3-${SHA.slice(0, 16)}.apk`,
    expectedSha256Hex: SHA,
    expectedPackageName: "com.hbweb.posipad",
    expectedVersionCode: 3,
    expectedVersionName: "0.2.0",
    // 期望签名 = 本机已装 HB POS 的签名。
    expectedSigningCertificateSha256: SIGNER,
  });
  // 店员在系统安装器里取消时回到 App，仍可再点「安装」。
  assert.equal(instance.getState().state, "ready");
});

test("安装前原生复验失败（包被清理）：删除坏包并转为失败，等重试重新下载", async () => {
  const native = new FakeInstaller();
  const { instance } = service(native);
  await instance.check("startup");
  native.verifiedFiles.clear();
  assert.deepEqual(await instance.install(), { action: "failed" });
  const state: AndroidApkUpdateState = instance.getState();
  assert.equal(state.state, "failed");
  assert.equal(native.removed.length, 1);
});

test("自动检查：启动延迟首检、回到前台再查；停止后不再检查；没有原生模块时不挂任何监听", async () => {
  const native = new FakeInstaller();
  native.installedVersionCode = 3;
  let fetches = 0;
  const instance = new AndroidApkUpdateService({
    native,
    fetchLatest: async () => {
      fetches += 1;
      return latest();
    },
    trustedDownloadOrigins: [COS],
    transition: { runTransition: (operation) => operation() },
    getSafetySnapshot: () => safe(),
    minimumCheckIntervalMs: 0,
  });
  let foreground: (() => void) | null = null;
  let unsubscribed = false;
  const stop = instance.startAutomaticChecks({
    startupDelayMs: 5,
    subscribeForeground(listener) {
      foreground = listener;
      return () => {
        unsubscribed = true;
      };
    },
  });
  assert.equal(fetches, 0);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(fetches, 1);
  (foreground as (() => void) | null)?.();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(fetches, 2);
  stop();
  assert.equal(unsubscribed, true);
  (foreground as (() => void) | null)?.();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(fetches, 2);

  let subscribed = false;
  const stopMissing = service(null).instance.startAutomaticChecks({
    startupDelayMs: 0,
    subscribeForeground() {
      subscribed = true;
      return () => undefined;
    },
  });
  stopMissing();
  assert.equal(subscribed, false);
});

test("包被撤回或已装上新版：回到 idle，不再提示", async () => {
  const native = new FakeInstaller();
  let value: unknown = latest();
  const instance = new AndroidApkUpdateService({
    native,
    fetchLatest: async () => value,
    trustedDownloadOrigins: [COS],
    transition: { runTransition: (operation) => operation() },
    getSafetySnapshot: () => safe(),
  });
  await instance.check("startup");
  assert.equal(instance.getState().state, "ready");
  value = { success: true, data: null };
  await instance.check("startup");
  assert.deepEqual(instance.getState(), { state: "idle" });
  assert.deepEqual(await instance.install(), { action: "unavailable" });
});

const MINUTE = 60 * 1000;
const DIR = "file:///data/user/0/com.hbweb.posipad/cache/hb-app-updates/";

function requirement(overrides: Record<string, unknown> = {}) {
  return {
    success: true,
    data: {
      state: "required",
      policyVersion: "7",
      minimumSupportedBuildNumber: 3,
      latestVersion: "0.2.0",
      latestBuildNumber: 3,
      releaseMessage: null,
      ...overrides,
    },
  };
}

/** 带时钟、判定接口与推迟节拍的服务；节拍回调由测试手动触发。 */
function timedService(
  native: FakeInstaller,
  options: {
    latestValue?: () => unknown;
    requirementValue?: (build: number) => unknown;
    minimumCheckIntervalMs?: number;
  } = {},
) {
  let now = 0;
  let fetches = 0;
  const requirementCalls: number[] = [];
  const tickers: { callback: () => void; delayMs: number; cleared: boolean }[] = [];
  const instance = new AndroidApkUpdateService({
    native,
    fetchLatest: async () => {
      fetches += 1;
      return options.latestValue ? options.latestValue() : latest();
    },
    ...(options.requirementValue
      ? {
          fetchRequirement: async (build: number) => {
            requirementCalls.push(build);
            return options.requirementValue!(build);
          },
        }
      : {}),
    trustedDownloadOrigins: [COS],
    transition: { runTransition: (operation) => operation() },
    getSafetySnapshot: () => safe(),
    now: () => now,
    ...(options.minimumCheckIntervalMs !== undefined
      ? { minimumCheckIntervalMs: options.minimumCheckIntervalMs }
      : {}),
    setInterval: (callback, delayMs) => {
      const ticker = { callback, delayMs, cleared: false };
      tickers.push(ticker);
      return ticker;
    },
    clearInterval: (handle) => {
      (handle as { cleared: boolean }).cleared = true;
    },
  });
  return {
    instance,
    setNow(value: number) {
      now = value;
    },
    fetches: () => fetches,
    requirementCalls,
    tickers,
    tick() {
      for (const ticker of tickers) if (!ticker.cleared) ticker.callback();
    },
  };
}

test("判定接口地址与最新包同域，只开放 production / preview；返回不合格一律按不强制处理", () => {
  assert.equal(
    androidTabletApkRequirementUrl("https://hotbargain.vip/pos-api", "production"),
    "https://hotbargain.vip/api/app-updates/pos-ipad-android",
  );
  assert.equal(
    androidTabletApkRequirementUrl("https://hotbargain.vip/pos-api", "development"),
    null,
  );
  assert.equal(androidTabletApkRequirementUrl("not a url", "preview"), null);

  assert.deepEqual(normalizeAndroidApkRequirement(requirement()), {
    state: "required",
    minimumVersionCode: 3,
    policyVersion: "7",
    releaseMessage: null,
  });
  assert.equal(
    normalizeAndroidApkRequirement(requirement({ releaseMessage: " 修复刷卡 " }))
      .state,
    "required",
  );
  for (const broken of [
    { state: "none" },
    { minimumSupportedBuildNumber: null },
    { minimumSupportedBuildNumber: 0 },
    { minimumSupportedBuildNumber: "3a" },
  ]) {
    assert.deepEqual(
      normalizeAndroidApkRequirement(requirement(broken)),
      { state: "none" },
      JSON.stringify(broken),
    );
  }
  assert.deepEqual(normalizeAndroidApkRequirement({ success: false }), {
    state: "none",
  });
  assert.deepEqual(normalizeAndroidApkRequirement(null), { state: "none" });
});

test("定时 / 联网检查与回前台共用节流；版本中心读失败不算查过，下一次触发立即重试；手动检查不受节流", async () => {
  const native = new FakeInstaller();
  native.installedVersionCode = 3;
  let fail = false;
  const env = timedService(native, {
    latestValue: () => {
      if (fail) throw new Error("offline");
      return latest();
    },
    minimumCheckIntervalMs: 1_000,
  });
  assert.equal(await env.instance.check("startup"), "checked");
  env.setNow(500);
  assert.equal(await env.instance.check("timer"), "fresh");
  assert.equal(env.fetches(), 1);

  fail = true;
  env.setNow(1_500);
  assert.equal(await env.instance.check("timer"), "unreachable");
  env.setNow(1_600);
  // 上一次读失败没有刷新节流起点：立即再试。
  assert.equal(await env.instance.check("network"), "unreachable");
  assert.equal(env.fetches(), 3);

  fail = false;
  env.setNow(1_700);
  assert.equal(await env.instance.check("timer"), "checked");
  env.setNow(1_800);
  assert.equal(await env.instance.check("foreground"), "fresh");
  assert.equal(await env.instance.check("manual"), "checked");
  assert.equal(env.fetches(), 5);
  assert.equal(await service(null).instance.check("timer"), "unavailable");
});

test("下载失败后自动检查按 30 / 60 / 120 分钟退避，不连环重下 186 MB；手动重试随时可用", async () => {
  const native = new FakeInstaller();
  native.failDownload = true;
  const env = timedService(native);
  await env.instance.check("startup");
  assert.equal(native.downloads.length, 1);
  assert.equal(env.instance.getState().state, "failed");

  env.setNow(10 * MINUTE);
  assert.equal(await env.instance.check("timer"), "checked");
  assert.equal(native.downloads.length, 1);
  assert.equal(env.instance.getState().state, "failed");

  env.setNow(31 * MINUTE);
  await env.instance.check("timer");
  assert.equal(native.downloads.length, 2);

  env.setNow(80 * MINUTE);
  await env.instance.check("foreground");
  assert.equal(native.downloads.length, 2);

  env.setNow(92 * MINUTE);
  await env.instance.check("timer");
  assert.equal(native.downloads.length, 3);

  native.failDownload = false;
  env.setNow(93 * MINUTE);
  await env.instance.retry();
  assert.equal(native.downloads.length, 4);
  assert.equal(env.instance.getState().state, "ready");
});

test("已装上的版本：检查时删掉下载目录里留下的安装包；版本中心换了新包时删掉旧包", async () => {
  const installed = new FakeInstaller();
  installed.installedVersionCode = 3;
  await service(installed).instance.check("startup");
  assert.deepEqual(installed.removed, [
    `${DIR}hb-pos-ipad-3-${SHA.slice(0, 16)}.apk`,
  ]);

  const native = new FakeInstaller();
  const newerSha = "c".repeat(64);
  let value: unknown = latest();
  const replaced = new AndroidApkUpdateService({
    native,
    fetchLatest: async () => value,
    trustedDownloadOrigins: [COS],
    transition: { runTransition: (operation) => operation() },
    getSafetySnapshot: () => safe(),
  });
  await replaced.check("startup");
  assert.equal(replaced.getState().state, "ready");
  value = latest({ appBuildVersion: "4", artifactSha256: newerSha });
  await replaced.check("startup");
  assert.equal(replaced.getState().state, "ready");
  assert.ok(native.removed.includes(`${DIR}hb-pos-ipad-3-${SHA.slice(0, 16)}.apk`));
  assert.equal(native.downloads.length, 2);
});

test("强制安装：低于最低构建号且新包就绪才封门；推迟到点后重新强制；次数用完不能再推迟", async () => {
  const native = new FakeInstaller();
  const env = timedService(native, { requirementValue: () => requirement() });
  const notified: string[] = [];
  env.instance.subscribe(() => notified.push(env.instance.getEnforcement().state));

  await env.instance.check("startup");
  assert.deepEqual(env.requirementCalls, [2]);
  assert.equal(env.instance.getState().state, "ready");
  assert.deepEqual(env.instance.getEnforcement(), {
    state: "enforced",
    postponesLeft: 3,
  });
  assert.equal(env.instance.isInstallEnforced(), true);
  // 下载中只是 pending（照常收银），就绪后才 enforced。
  assert.ok(notified.includes("pending"));

  assert.equal(env.instance.postpone(), true);
  assert.deepEqual(env.instance.getEnforcement(), {
    state: "postponed",
    until: 30 * MINUTE,
    postponesLeft: 2,
  });
  assert.equal(env.instance.isInstallEnforced(), false);
  const [ticker] = env.tickers;
  assert.ok(ticker);
  assert.equal(ticker.delayMs, 60 * 1000);

  env.setNow(29 * MINUTE);
  env.tick();
  assert.equal(env.instance.getEnforcement().state, "postponed");
  env.setNow(30 * MINUTE);
  env.tick();
  assert.deepEqual(env.instance.getEnforcement(), {
    state: "enforced",
    postponesLeft: 2,
  });
  assert.equal(ticker.cleared, true);

  assert.equal(env.instance.postpone(), true);
  env.setNow(60 * MINUTE);
  env.tick();
  assert.equal(env.instance.postpone(), true);
  env.setNow(90 * MINUTE);
  env.tick();
  assert.deepEqual(env.instance.getEnforcement(), {
    state: "enforced",
    postponesLeft: 0,
  });
  assert.equal(env.instance.postpone(), false);
});

test("强制安装放行：可装包低于最低构建号、本机已达标、无策略时不封门；判定读失败沿用上次结果", async () => {
  const tooOld = new FakeInstaller();
  const low = timedService(tooOld, {
    requirementValue: () => requirement({ minimumSupportedBuildNumber: 4 }),
  });
  await low.instance.check("startup");
  assert.equal(low.instance.getState().state, "ready");
  assert.deepEqual(low.instance.getEnforcement(), { state: "none" });

  const none = timedService(new FakeInstaller(), {
    requirementValue: () => requirement({ state: "none" }),
  });
  await none.instance.check("startup");
  assert.deepEqual(none.instance.getEnforcement(), { state: "none" });

  let requirementFails = false;
  const flaky = timedService(new FakeInstaller(), {
    requirementValue: () => {
      if (requirementFails) throw new Error("offline");
      return requirement();
    },
  });
  await flaky.instance.check("startup");
  assert.equal(flaky.instance.isInstallEnforced(), true);
  requirementFails = true;
  await flaky.instance.check("manual");
  assert.equal(flaky.instance.isInstallEnforced(), true);

  // 后台关掉强制：已就绪的包回到普通可选更新。
  const relaxed = timedService(new FakeInstaller(), {
    requirementValue: () => (requirementFails ? requirement({ state: "none" }) : requirement()),
  });
  requirementFails = false;
  await relaxed.instance.check("startup");
  assert.equal(relaxed.instance.isInstallEnforced(), true);
  requirementFails = true;
  await relaxed.instance.check("manual");
  assert.equal(relaxed.instance.isInstallEnforced(), false);
  assert.equal(relaxed.instance.getState().state, "ready");
});

// 固定向量：后端 HardwareIdSha256（trim + 小写 + UTF-8 + 小写 hex）必须与这里逐字节一致，
// 否则灰度设备永远对不上。hw-mixed-case-1 的 SHA-256 来自 python hashlib。
const HW_MIXED_SHA = "b698ca14807858c960d36e06d66d78b802803662b1b3479564768b0fd6f6268b";

async function nodeSha256(material: string): Promise<string> {
  const { createHash } = await import("node:crypto");
  return createHash("sha256").update(material, "utf8").digest("hex");
}

test("硬件识别码哈希：trim + 小写后取 SHA-256 小写 hex；空值与未注册视同没有", async () => {
  assert.equal(await androidApkHardwareIdSha256("HW-Mixed-Case-1", nodeSha256), HW_MIXED_SHA);
  assert.equal(await androidApkHardwareIdSha256("  hw-mixed-case-1 ", nodeSha256), HW_MIXED_SHA);
  // digest 返回大写 hex 也会被规整成小写（后端同样不区分大小写，但统一口径更稳）。
  assert.equal(
    await androidApkHardwareIdSha256("hw-mixed-case-1", async (m) => (await nodeSha256(m)).toUpperCase()),
    HW_MIXED_SHA,
  );
  for (const empty of [null, undefined, "", "   ", "unregistered", "UNREGISTERED"]) {
    assert.equal(await androidApkHardwareIdSha256(empty, nodeSha256), null);
  }
});

test("判定请求地址：无身份只带 build；有身份时带门店与成对的设备字段；硬件识别码原文绝不进 URL", async () => {
  const base = "https://hotbargain.vip/api/app-updates/pos-ipad-android";
  assert.equal(androidTabletApkRequirementRequestUrl(base, 12), `${base}?build=12`);
  assert.equal(androidTabletApkRequirementRequestUrl(base, 12, null), `${base}?build=12`);

  const hash = await androidApkHardwareIdSha256("HW-Mixed-Case-1", nodeSha256);
  const full = androidTabletApkRequirementRequestUrl(base, 12, {
    storeCode: "BRI",
    deviceCode: "POS_1028_0539",
    hardwareIdSha256: hash,
  });
  assert.equal(
    full,
    `${base}?build=12&storeCode=BRI&deviceCode=POS_1028_0539&hardwareIdSha256=${HW_MIXED_SHA}`,
  );
  // 安全底线：URL 里只有哈希，没有硬件识别码原文。
  assert.equal(full.toLowerCase().includes("hw-mixed-case-1"), false);
  assert.equal(/[?&]hardwareId=/.test(full), false);

  // 设备编号与哈希必须成对：缺一个就都不带（后端只在成对时才做设备匹配）；门店编号独立。
  assert.equal(
    androidTabletApkRequirementRequestUrl(base, 12, { storeCode: "BRI", deviceCode: "POS_1", hardwareIdSha256: null }),
    `${base}?build=12&storeCode=BRI`,
  );
  assert.equal(
    androidTabletApkRequirementRequestUrl(base, 12, { storeCode: null, deviceCode: null, hardwareIdSha256: hash }),
    `${base}?build=12`,
  );
  // 未注册设备（运行时用 "unregistered" 占位）视同没有身份：只会命中全量策略。
  assert.equal(
    androidTabletApkRequirementRequestUrl(base, 12, {
      storeCode: "unregistered",
      deviceCode: "unregistered",
      hardwareIdSha256: hash,
    }),
    `${base}?build=12`,
  );
  // 特殊字符被编码，不会破坏查询串。
  assert.equal(
    androidTabletApkRequirementRequestUrl(base, 12, { storeCode: "A&B=1", deviceCode: null, hardwareIdSha256: null }),
    `${base}?build=12&storeCode=A%26B%3D1`,
  );
});

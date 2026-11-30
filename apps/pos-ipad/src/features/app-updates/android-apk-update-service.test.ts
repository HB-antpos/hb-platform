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
  androidTabletLatestApkUrl,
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

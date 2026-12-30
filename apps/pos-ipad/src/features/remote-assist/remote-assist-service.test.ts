import assert from "node:assert/strict";
import test from "node:test";

import { HbposApiError, type HbposTransport, type HbposTransportRequest } from "@hb/pos-api-client/transport";

import {
  displayServerHost,
  normalizeRemoteAssistClientConfig,
  REMOTE_ASSIST_APK_FILE_NAME,
  REMOTE_ASSIST_ARTIFACT_PATH,
  REMOTE_ASSIST_CLIENT_CONFIG_PATH,
} from "./remote-assist-contract";
import { RemoteAssistRegistrar } from "./remote-assist-registrar";
import {
  REMOTE_ASSIST_LAST_CONFIG_KEY,
  RemoteAssistService,
  resolveAction,
  type RemoteAssistFileStorePort,
  type RemoteAssistInstalledStatus,
  type RemoteAssistNativePort,
} from "./remote-assist-service";

import type { SecureStorePort } from "@/core/security/secure-storage";

const CERT = "AB".repeat(32);
const SHA = "cd".repeat(32);

function rawConfig(overrides: Record<string, unknown> = {}) {
  return {
    idServer: "rd.hotbargain.vip:21116",
    relayServer: "rd.hotbargain.vip:21117",
    publicKey: "ignored-by-client",
    artifact: {
      version: "1.4.9-hb1",
      versionCode: 20,
      versionName: "1.4.9",
      fileName: "rustdesk-1.4.9-hb1-aarch64.apk",
      sha256: SHA,
      sizeBytes: 10,
      packageName: "com.hbweb.rustdesk",
      signingCertificateSha256: CERT,
      downloadUrl: "api/remote-maintenance/artifacts/rustdesk-android",
      ...overrides,
    },
  };
}

const notInstalled: RemoteAssistInstalledStatus = {
  installed: false,
  versionCode: null,
  versionName: null,
  signingCertificateSha256: null,
  officialClientInstalled: false,
};

class MemoryFiles implements RemoteAssistFileStorePort {
  public readonly files = new Map<string, Uint8Array>();
  public async size(name: string) {
    return this.files.get(name)?.length ?? null;
  }
  public async append(name: string, bytes: Uint8Array) {
    const current = this.files.get(name) ?? new Uint8Array();
    const next = new Uint8Array(current.length + bytes.length);
    next.set(current);
    next.set(bytes, current.length);
    this.files.set(name, next);
  }
  public async truncate(name: string) {
    this.files.set(name, new Uint8Array());
  }
  public async rename(from: string, to: string) {
    const bytes = this.files.get(from);
    if (!bytes) throw new Error("missing");
    this.files.delete(from);
    this.files.set(to, bytes);
  }
  public async delete(name: string) {
    this.files.delete(name);
  }
}

function fakeNative(overrides: Partial<RemoteAssistNativePort> = {}) {
  const calls: string[] = [];
  const installRequests: unknown[] = [];
  const native: RemoteAssistNativePort = {
    getClientStatus: async () => notInstalled,
    getInstallPermissionStatus: async () => "granted",
    openInstallPermissionSettings: async () => {
      calls.push("open-settings");
    },
    removeDownloadedClient: async () => {
      calls.push("remove");
    },
    installVerifiedClient: async (request) => {
      installRequests.push(request);
      calls.push("install");
      return { launched: true, versionCode: 20 };
    },
    launchClient: async () => {
      calls.push("launch");
    },
    ...overrides,
  };
  return { native, calls, installRequests };
}

/** 10 字节的假 APK；按 Range 返回 206 分段。 */
function fakeTransport(options: { configError?: unknown; ignoreRange?: boolean } = {}) {
  const payload = Uint8Array.from({ length: 10 }, (_, index) => index + 1);
  const requests: HbposTransportRequest[] = [];
  const transport: HbposTransport = {
    async request<T>(request: HbposTransportRequest) {
      requests.push(request);
      if (request.url === REMOTE_ASSIST_CLIENT_CONFIG_PATH) {
        if (options.configError) throw options.configError;
        return { status: 200, data: rawConfig() as T };
      }
      assert.equal(request.url, REMOTE_ASSIST_ARTIFACT_PATH);
      if (options.ignoreRange) return { status: 200, data: payload.slice().buffer as T };
      const match = /^bytes=(\d+)-(\d+)$/u.exec(request.headers?.Range ?? "");
      assert.ok(match);
      const start = Number(match[1]);
      const end = Number(match[2]);
      return { status: 206, data: payload.slice(start, end + 1).buffer as T };
    },
  };
  return { transport, requests, payload };
}

test("config normalization keeps only the managed package and canonical hashes", () => {
  const config = normalizeRemoteAssistClientConfig(rawConfig({ signingCertificateSha256: "ab:".repeat(31) + "ab" }));
  assert.equal(config.artifact.signingCertificateSha256, CERT);
  assert.equal(config.artifact.packageName, "com.hbweb.rustdesk");
  assert.equal(displayServerHost(config.idServer), "rd.hotbargain.vip");
  assert.throws(() => normalizeRemoteAssistClientConfig(rawConfig({ packageName: "com.carriez.flutter_hbb" })));
  assert.throws(() => normalizeRemoteAssistClientConfig(rawConfig({ sha256: "nothex" })));
  assert.throws(() => normalizeRemoteAssistClientConfig(rawConfig({ versionCode: 1.5 })));
  assert.throws(() => normalizeRemoteAssistClientConfig({ ...rawConfig(), idServer: "evil.example.com" }));
});

test("action follows install state, version and pinned signer", () => {
  const config = normalizeRemoteAssistClientConfig(rawConfig());
  const ready = { status: "ready", config } as const;
  assert.equal(resolveAction(notInstalled, ready), "install");
  assert.equal(resolveAction(notInstalled, { status: "not-ready" }), "none");
  const old = { ...notInstalled, installed: true, versionCode: 10, versionName: "1.4.8", signingCertificateSha256: CERT };
  assert.equal(resolveAction(old, ready), "update");
  assert.equal(resolveAction({ ...old, versionCode: 20 }, ready), "open");
  assert.equal(resolveAction({ ...old, signingCertificateSha256: "EF".repeat(32) }, ready), "conflict");
  // 服务器暂时不可用时，已装的仍可打开。
  assert.equal(resolveAction(old, { status: "unreachable" }), "open");
});

test("install downloads in range segments, renames to the fixed file and hands metadata to native", async () => {
  const { transport, requests, payload } = fakeTransport();
  const files = new MemoryFiles();
  const { native, calls, installRequests } = fakeNative();
  const service = new RemoteAssistService({ transport, native, files });
  const view = await service.load();
  assert.equal(view.kind, "loaded");
  assert.ok(view.kind === "loaded" && view.server.status === "ready");
  const progress: number[] = [];
  const outcome = await service.install(view.server.config, ({ bytesWritten }) => progress.push(bytesWritten));
  assert.equal(outcome, "installer-opened");
  assert.deepEqual(files.files.get(REMOTE_ASSIST_APK_FILE_NAME), payload);
  assert.equal([...files.files.keys()].length, 1, "part file must be renamed away");
  assert.deepEqual(progress, [0, 10]);
  assert.deepEqual(installRequests, [{
    expectedSha256Hex: SHA,
    expectedVersionCode: 20,
    expectedVersionName: "1.4.9",
    expectedSigningCertificateSha256: CERT,
  }]);
  assert.deepEqual(calls, ["install"]);
  const download = requests.find((request) => request.url === REMOTE_ASSIST_ARTIFACT_PATH);
  assert.equal(download?.responseType, "arraybuffer");
  assert.equal(download?.authenticationFailurePolicy, "suppress-unauthorized");
});

test("install resumes from an existing part file of the same package", async () => {
  const { transport, requests, payload } = fakeTransport();
  const files = new MemoryFiles();
  files.files.set(`hb-rustdesk-${SHA.slice(0, 16)}.apk.part`, payload.slice(0, 4));
  const { native } = fakeNative();
  const service = new RemoteAssistService({ transport, native, files });
  await service.install(normalizeRemoteAssistClientConfig(rawConfig()));
  const ranges = requests.map((request) => request.headers?.Range).filter(Boolean);
  assert.deepEqual(ranges, ["bytes=4-9"]);
  assert.deepEqual(files.files.get(REMOTE_ASSIST_APK_FILE_NAME), payload);
});

test("a full 200 response is accepted only when its length matches", async () => {
  const { transport, payload } = fakeTransport({ ignoreRange: true });
  const files = new MemoryFiles();
  const service = new RemoteAssistService({ transport, native: fakeNative().native, files });
  await service.install(normalizeRemoteAssistClientConfig(rawConfig()));
  assert.deepEqual(files.files.get(REMOTE_ASSIST_APK_FILE_NAME), payload);

  const wrongSize = new RemoteAssistService({ transport, native: fakeNative().native, files: new MemoryFiles() });
  await assert.rejects(
    wrongSize.install(normalizeRemoteAssistClientConfig(rawConfig({ sizeBytes: 11 }))),
    /length does not match/u,
  );
});

test("missing install permission opens settings before downloading anything", async () => {
  const { transport, requests } = fakeTransport();
  const { native, calls } = fakeNative({ getInstallPermissionStatus: async () => "denied" });
  const service = new RemoteAssistService({ transport, native, files: new MemoryFiles() });
  const outcome = await service.install(normalizeRemoteAssistClientConfig(rawConfig()));
  assert.equal(outcome, "permission-settings-opened");
  assert.deepEqual(calls, ["open-settings"]);
  assert.equal(requests.length, 0);
});

test("server rejections become not-ready while network failures stay retryable", async () => {
  const rejected = new RemoteAssistService({
    transport: fakeTransport({
      configError: new HbposApiError("REMOTE_MAINTENANCE_ANDROID_NOT_READY", { kind: "http", status: 503 }),
    }).transport,
    native: fakeNative().native,
    files: new MemoryFiles(),
  });
  const view = await rejected.load();
  assert.ok(view.kind === "loaded");
  assert.equal(view.server.status, "not-ready");

  const offline = new RemoteAssistService({
    transport: fakeTransport({ configError: new HbposApiError("offline", { kind: "transport" }) }).transport,
    native: fakeNative().native,
    files: new MemoryFiles(),
  });
  const offlineView = await offline.load();
  assert.ok(offlineView.kind === "loaded");
  assert.equal(offlineView.server.status, "unreachable");
});

test("without the native module the view asks for a newer HB POS install", async () => {
  const service = new RemoteAssistService({ transport: fakeTransport().transport, native: null, files: new MemoryFiles() });
  assert.equal(service.supported, false);
  assert.deepEqual(await service.load(), { kind: "native-missing" });
});

test("managed tablets never offer install or update: the device agent owns both", () => {
  const config = normalizeRemoteAssistClientConfig(rawConfig());
  const ready = { status: "ready", config } as const;
  const managed = { ...notInstalled, managedByDeviceAgent: true };
  // 没装：等设备管家来装，这里不给安装。
  assert.equal(resolveAction(managed, ready), "none");
  const old = { ...managed, installed: true, versionCode: 10, versionName: "1.4.8", signingCertificateSha256: CERT };
  // 版本旧：等设备管家更新，仍可打开已装的。
  assert.equal(resolveAction(old, ready), "open");
  // 签名不对照样要提示（管家也装不上，需要人处理）。
  assert.equal(resolveAction({ ...old, signingCertificateSha256: "EF".repeat(32) }, ready), "conflict");
  // 旧原生包不回这个字段、或明确回 false：按不受管处理，一切照旧。
  assert.equal(resolveAction(notInstalled, ready), "install");
  assert.equal(resolveAction({ ...notInstalled, managedByDeviceAgent: false }, ready), "install");
  assert.equal(resolveAction({ ...old, managedByDeviceAgent: false }, ready), "update");
});

test("cashier identity is reported to the device agent, retried while undelivered and refreshed rarely once delivered", async () => {
  let now = 1_000_000;
  let reply: unknown = { managed: true, delivered: false };
  let identity: { storeCode: string; deviceCode: string } | null = { storeCode: "1042", deviceCode: "POS_1042_0047" };
  const reported: unknown[] = [];
  const { native } = fakeNative({
    reportCashierToDeviceAgent: async (request) => {
      reported.push(request);
      return reply;
    },
  });
  const service = new RemoteAssistService({
    transport: fakeTransport().transport,
    native,
    files: new MemoryFiles(),
    cashierIdentity: async () => identity,
    now: () => now,
  });

  await service.reportCashierToDeviceAgent();
  assert.deepEqual(reported, [{ storeCode: "1042", deviceCode: "POS_1042_0047" }]);
  // 没送达：十分钟内不重复打扰，过了再试。
  now += 9 * 60 * 1000;
  await service.reportCashierToDeviceAgent();
  assert.equal(reported.length, 1);
  now += 2 * 60 * 1000;
  reply = { managed: true, delivered: true };
  await service.reportCashierToDeviceAgent();
  assert.equal(reported.length, 2);
  // 送达后六小时内不再报；之后重报一次（管家重新登记后能自己补上）。
  now += 5 * 60 * 60 * 1000;
  await service.reportCashierToDeviceAgent();
  assert.equal(reported.length, 2);
  now += 2 * 60 * 60 * 1000;
  await service.reportCashierToDeviceAgent();
  assert.equal(reported.length, 3);

  // 还没注册收银机：不调用原生层；原生层抛错也不外泄。
  now += 7 * 60 * 60 * 1000;
  identity = null;
  await service.reportCashierToDeviceAgent();
  assert.equal(reported.length, 3);
  now += 11 * 60 * 1000;
  identity = { storeCode: "1042", deviceCode: "POS_1042_0047" };
  const throwing = new RemoteAssistService({
    transport: fakeTransport().transport,
    native: fakeNative({
      reportCashierToDeviceAgent: async () => {
        throw new Error("REMOTE_ASSIST_LINK_INVALID");
      },
    }).native,
    files: new MemoryFiles(),
    cashierIdentity: async () => identity,
    now: () => now,
  });
  await throwing.reportCashierToDeviceAgent();
});

test("older native packages and unconfigured runtimes skip the device agent report entirely", async () => {
  let identityReads = 0;
  // 旧原生包没有这个函数：连身份都不读。
  const legacy = new RemoteAssistService({
    transport: fakeTransport().transport,
    native: fakeNative().native,
    files: new MemoryFiles(),
    cashierIdentity: async () => {
      identityReads += 1;
      return { storeCode: "1042", deviceCode: "POS_1042_0047" };
    },
  });
  await legacy.reportCashierToDeviceAgent();
  assert.equal(identityReads, 0);
  // sync 顺路触发上报，但不等它、也不受它影响：没有登记器时照旧回「原生包不支持」。
  const reported: unknown[] = [];
  const service = new RemoteAssistService({
    transport: fakeTransport().transport,
    native: fakeNative({
      reportCashierToDeviceAgent: async (request) => {
        reported.push(request);
        return { managed: true, delivered: true };
      },
    }).native,
    files: new MemoryFiles(),
    cashierIdentity: async () => ({ storeCode: "1042", deviceCode: "POS_1042_0047" }),
  });
  assert.equal((await service.sync()).registration, "unsupported");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(reported.length, 1);
});

/** 登录页场景：上一份配置记在本机，配置接口因为没有收银员票据被拒（403）。 */
function loginPageSetup(options: { configError?: unknown } = {}) {
  const values = new Map<string, string>();
  const secrets: SecureStorePort = {
    get: async (key) => values.get(key) ?? null,
    set: async (key, value) => {
      values.set(key, value);
    },
    remove: async (key) => {
      values.delete(key);
    },
  };
  const provisioned: string[] = [];
  const setupRequests: unknown[] = [];
  const state = {
    configReady: true,
    id: "1242514838",
    versionCode: 6709,
    screenCaptureReady: false,
    inputEnabled: false,
    startOnBoot: true,
    canStartOnBoot: true,
    permanentPasswordSet: true,
    verificationMethod: "use-permanent-password",
    approveMode: "password",
  };
  const certificates: string[] = [];
  const { native } = fakeNative({
    getClientStatus: async () => ({ ...notInstalled, installed: true, versionCode: 6709, versionName: "1.4.9" }),
    getDeviceInfo: async () => ({ model: "TB-X", deviceSecure: true }),
    getProvisioningStatus: async ({ expectedSigningCertificateSha256 }) => {
      certificates.push(expectedSigningCertificateSha256);
      return { ...state };
    },
    provisionClient: async ({ password }) => {
      provisioned.push(password);
      return { ...state };
    },
    launchClientSetup: async (request) => {
      setupRequests.push(request);
    },
  });
  const { transport, requests } = fakeTransport(options);
  const service = new RemoteAssistService({
    transport,
    native,
    files: new MemoryFiles(),
    secrets,
    registrar: new RemoteAssistRegistrar({
      transport,
      secrets,
      createId: () => "op-1",
      randomBytes: async (length) => new Uint8Array(length).fill(7),
      now: () => 1_000,
    }),
  });
  return { service, values, state, provisioned, setupRequests, certificates, requests };
}

const CASHIER_TICKET_MISSING = new HbposApiError("forbidden", { kind: "http", status: 403 });

test("a successfully loaded config is remembered on the device, invalid ones are not", async () => {
  const { service, values } = loginPageSetup();
  await service.load();
  const remembered = values.get(REMOTE_ASSIST_LAST_CONFIG_KEY);
  assert.ok(remembered);
  assert.deepEqual(normalizeRemoteAssistClientConfig(JSON.parse(remembered)), normalizeRemoteAssistClientConfig(rawConfig()));

  const rejected = loginPageSetup({ configError: CASHIER_TICKET_MISSING });
  await rejected.service.load();
  assert.equal(rejected.values.has(REMOTE_ASSIST_LAST_CONFIG_KEY), false);
});

test("without a cashier ticket the remembered config is used only to read RustDesk, never to provision or register", async () => {
  const { service, values, provisioned, certificates, requests } = loginPageSetup({ configError: CASHIER_TICKET_MISSING });
  // 没记过配置：和原来一样什么都读不到。
  const before = await service.sync();
  assert.equal(before.registration, "server-not-ready");
  assert.equal(before.client, null);

  values.set(REMOTE_ASSIST_LAST_CONFIG_KEY, JSON.stringify(rawConfig()));
  const fresh = loginPageSetup({ configError: CASHIER_TICKET_MISSING });
  fresh.values.set(REMOTE_ASSIST_LAST_CONFIG_KEY, JSON.stringify(rawConfig()));
  const after = await fresh.service.sync();
  assert.equal(after.registration, "server-not-ready");
  assert.equal(after.client?.id, "1242514838");
  assert.equal(after.client?.inputEnabled, false);
  assert.equal(after.deviceSecure, true);
  // 签名指纹来自记住的配置；不设密码、不登记、不发心跳。
  assert.deepEqual(fresh.certificates, [CERT]);
  assert.deepEqual(fresh.provisioned, []);
  assert.deepEqual(
    fresh.requests.map((request) => request.url),
    [REMOTE_ASSIST_CLIENT_CONFIG_PATH],
  );
  assert.deepEqual(provisioned, []);
  assert.deepEqual(certificates, []);
  assert.equal(requests.length, 1);
});

test("a remembered config reports open-client-once and ignores tampered values", async () => {
  const { service, values, state } = loginPageSetup({ configError: CASHIER_TICKET_MISSING });
  values.set(REMOTE_ASSIST_LAST_CONFIG_KEY, JSON.stringify(rawConfig()));
  state.configReady = false;
  assert.equal((await service.sync()).registration, "open-client-once");

  const tampered = loginPageSetup({ configError: CASHIER_TICKET_MISSING });
  tampered.values.set(REMOTE_ASSIST_LAST_CONFIG_KEY, JSON.stringify(rawConfig({ packageName: "com.example.fake" })));
  const result = await tampered.service.sync();
  assert.equal(result.client, null);
  assert.deepEqual(tampered.certificates, []);
});

test("one-click setup steps fall back to the remembered config on the login page", async () => {
  const { service, values, setupRequests } = loginPageSetup({ configError: CASHIER_TICKET_MISSING });
  await assert.rejects(service.runSetupStep("permissions"), { code: "REMOTE_ASSIST_SERVER_NOT_READY" });
  values.set(REMOTE_ASSIST_LAST_CONFIG_KEY, JSON.stringify(rawConfig()));
  const fresh = loginPageSetup({ configError: CASHIER_TICKET_MISSING });
  fresh.values.set(REMOTE_ASSIST_LAST_CONFIG_KEY, JSON.stringify(rawConfig()));
  await fresh.service.runSetupStep("permissions");
  assert.deepEqual(fresh.setupRequests, [{ expectedSigningCertificateSha256: CERT }]);
  assert.deepEqual(setupRequests, []);
});

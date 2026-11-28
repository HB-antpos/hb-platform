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
import {
  RemoteAssistService,
  resolveAction,
  type RemoteAssistFileStorePort,
  type RemoteAssistInstalledStatus,
  type RemoteAssistNativePort,
} from "./remote-assist-service";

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

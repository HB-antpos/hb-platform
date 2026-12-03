import assert from "node:assert/strict";
import test from "node:test";

import { HbposApiError, type HbposTransport, type HbposTransportRequest } from "@hb/pos-api-client/transport";


import {
  normalizeRemoteAssistClientConfig,
  REMOTE_ASSIST_HEARTBEAT_PATH,
  REMOTE_ASSIST_REGISTER_PATH,
} from "./remote-assist-contract";
import { REMOTE_ASSIST_REGISTRATION_KEY, RemoteAssistRegistrar } from "./remote-assist-registrar";
import type { RemoteAssistInstalledStatus, RemoteAssistNativePort } from "./remote-assist-service";

import type { SecureStorePort } from "@/core/security/secure-storage";

const CERT = "AB".repeat(32);
const CONFIG = normalizeRemoteAssistClientConfig({
  idServer: "rd.hotbargain.vip:21116",
  relayServer: "rd.hotbargain.vip:21117",
  artifact: {
    version: "1.4.9-hb5",
    versionCode: 6705,
    versionName: "1.4.9",
    sha256: "cd".repeat(32),
    sizeBytes: 10,
    packageName: "com.hbweb.rustdesk",
    signingCertificateSha256: CERT,
  },
});
const INSTALLED: RemoteAssistInstalledStatus = {
  installed: true,
  versionCode: 6705,
  versionName: "1.4.9",
  signingCertificateSha256: CERT,
  officialClientInstalled: false,
};

class MemorySecrets implements SecureStorePort {
  public readonly values = new Map<string, string>();
  public async get(key: string) {
    return this.values.get(key) ?? null;
  }
  public async set(key: string, value: string) {
    this.values.set(key, value);
  }
  public async remove(key: string) {
    this.values.delete(key);
  }
  public record() {
    const raw = this.values.get(REMOTE_ASSIST_REGISTRATION_KEY);
    return raw ? (JSON.parse(raw) as { operationId: string; password: string }) : null;
  }
}

/** 假的公司版 RustDesk 登记服务：记录设密码的次数与值，状态可改。 */
function fakeClient(secrets: MemorySecrets) {
  const state = {
    configReady: true,
    id: "1242514838",
    versionCode: 6705,
    screenCaptureReady: true,
    inputEnabled: true,
    startOnBoot: false,
    canStartOnBoot: true,
    permanentPasswordSet: false,
    verificationMethod: "",
    approveMode: "",
  };
  const passwords: string[] = [];
  const native: RemoteAssistNativePort = {
    getClientStatus: async () => INSTALLED,
    getInstallPermissionStatus: async () => "granted",
    openInstallPermissionSettings: async () => undefined,
    removeDownloadedClient: async () => undefined,
    installVerifiedClient: async () => undefined,
    launchClient: async () => undefined,
    getDeviceInfo: async () => ({ model: "SM-X820", deviceSecure: false }),
    getProvisioningStatus: async () => ({ ...state }),
    provisionClient: async ({ expectedSigningCertificateSha256, password }) => {
      assert.equal(expectedSigningCertificateSha256, CERT);
      // 交给 RustDesk 之前，这对操作号与密码必须已经落盘。
      assert.equal(secrets.record()?.password, password);
      passwords.push(password);
      Object.assign(state, {
        permanentPasswordSet: true,
        verificationMethod: "use-permanent-password",
        approveMode: "password",
        startOnBoot: true,
      });
      return { ...state };
    },
  };
  return { native, state, passwords };
}

function setup(responses: { register?: () => unknown; heartbeat?: () => unknown } = {}) {
  const secrets = new MemorySecrets();
  const client = fakeClient(secrets);
  const requests: HbposTransportRequest[] = [];
  const transport: HbposTransport = {
    async request<T>(request: HbposTransportRequest) {
      requests.push(request);
      assert.equal(request.authenticationFailurePolicy, "suppress-unauthorized");
      if (request.url === REMOTE_ASSIST_REGISTER_PATH) {
        const data = responses.register?.() ?? { deviceId: "4f6a8c1e-2b3d-4e5f-8a9b-0c1d2e3f4a5b", monitorToken: "token-1" };
        return { status: 200, data: data as T };
      }
      assert.equal(request.url, REMOTE_ASSIST_HEARTBEAT_PATH);
      responses.heartbeat?.();
      return { status: 204, data: undefined as T };
    },
  };
  let clock = 1_000_000;
  let ids = 0;
  const registrar = new RemoteAssistRegistrar({
    transport,
    secrets,
    createId: () => `00000000-0000-4000-8000-00000000000${++ids}`,
    randomBytes: async (length) => new Uint8Array(length).fill(++ids),
    now: () => clock,
  });
  const sync = () => registrar.sync(client.native, async () => CONFIG);
  const sent = (url: string) => requests.filter((request) => request.url === url).map((request) => request.data as Record<string, unknown>);
  return { secrets, client, sync, sent, advance: (ms: number) => (clock += ms) };
}

function httpError(status: number, code?: string) {
  return new HbposApiError("rejected", { kind: "http", status, ...(code ? { code } : {}) });
}

test("first sync provisions a random password, registers and sends a heartbeat", async () => {
  const { secrets, client, sync, sent } = setup();

  const result = await sync();

  assert.equal(result.registration, "registered");
  assert.equal(result.deviceSecure, false);
  assert.equal(client.passwords.length, 1);
  assert.match(client.passwords[0]!, /^[0-9a-f]{48}$/u);
  const [register] = sent(REMOTE_ASSIST_REGISTER_PATH);
  assert.deepEqual(register, {
    operationId: secrets.record()!.operationId,
    rustdeskId: "1242514838",
    clientVersion: "1.4.9+6705",
    password: client.passwords[0],
    deviceModel: "SM-X820",
  });
  const [heartbeat] = sent(REMOTE_ASSIST_HEARTBEAT_PATH);
  assert.equal(heartbeat!.monitorToken, "token-1");
  assert.equal(heartbeat!.serviceStatus, "running");
});

test("later syncs only send strictly increasing heartbeats", async () => {
  const { client, sync, sent } = setup();
  await sync();
  client.state.screenCaptureReady = false;
  await sync();

  assert.equal(client.passwords.length, 1);
  assert.equal(sent(REMOTE_ASSIST_REGISTER_PATH).length, 1);
  const beats = sent(REMOTE_ASSIST_HEARTBEAT_PATH);
  assert.ok((beats[1]!.sequence as number) > (beats[0]!.sequence as number));
  assert.equal(beats[1]!.serviceStatus, "stopped");
});

test("re-provisions when someone changes how RustDesk accepts connections", async () => {
  const { client, sync } = setup();
  await sync();
  client.state.approveMode = "click";
  await sync();

  assert.equal(client.passwords.length, 2);
  assert.equal(client.passwords[0], client.passwords[1]);
});

test("re-provisions when RustDesk turned start-on-boot back off although both permissions are granted", async () => {
  const { client, sync } = setup();
  await sync();
  // RustDesk 设置页在缺授权时打开过会把偏好改回关；之后授权补齐，偏好不会自己恢复。
  client.state.startOnBoot = false;
  const result = await sync();

  assert.equal(client.passwords.length, 2);
  assert.equal(client.passwords[0], client.passwords[1]);
  assert.equal(result.client?.startOnBoot, true);
});

test("does not re-provision for start-on-boot while the two permissions are still missing", async () => {
  const { client, sync } = setup();
  await sync();
  client.state.canStartOnBoot = false;
  client.state.startOnBoot = false;
  await sync();

  assert.equal(client.passwords.length, 1);
});

test("a new RustDesk id re-registers with the same operation and password", async () => {
  const { client, sync, sent } = setup();
  await sync();
  client.state.id = "1987654321";
  await sync();

  const [first, second] = sent(REMOTE_ASSIST_REGISTER_PATH);
  assert.equal(second!.rustdeskId, "1987654321");
  assert.equal(second!.operationId, first!.operationId);
  assert.equal(second!.password, first!.password);
});

test("a rejected heartbeat token starts a new registration with a new password", async () => {
  let reject = false;
  const { client, sync, sent } = setup({
    heartbeat: () => {
      if (reject) throw httpError(409, "REMOTE_MAINTENANCE_TOKEN_INVALID");
    },
  });
  await sync();
  reject = true;
  assert.equal((await sync()).registration, "pending");
  reject = false;
  assert.equal((await sync()).registration, "registered");

  const [first, second] = sent(REMOTE_ASSIST_REGISTER_PATH);
  assert.notEqual(second!.operationId, first!.operationId);
  assert.notEqual(second!.password, first!.password);
  assert.equal(client.passwords.at(-1), second!.password);
});

test("a rate-limited heartbeat still counts as registered", async () => {
  let limited = false;
  const { sync, sent } = setup({
    heartbeat: () => {
      if (limited) throw httpError(429, "REMOTE_MAINTENANCE_RATE_LIMITED");
    },
  });
  await sync();
  limited = true;

  // 设置页打开时紧跟着后台心跳，中心十秒内会限速。
  assert.equal((await sync()).registration, "registered");
  assert.equal(sent(REMOTE_ASSIST_REGISTER_PATH).length, 1);
});

test("registration disabled by head office backs off for ten minutes", async () => {
  const { sync, sent, advance } = setup({
    register: () => {
      throw httpError(503, "REMOTE_MAINTENANCE_ANDROID_REGISTRATION_DISABLED");
    },
  });
  assert.equal((await sync()).registration, "registration-disabled");
  assert.equal((await sync()).registration, "registration-disabled");
  assert.equal(sent(REMOTE_ASSIST_REGISTER_PATH).length, 1);
  advance(10 * 60 * 1000);
  await sync();
  assert.equal(sent(REMOTE_ASSIST_REGISTER_PATH).length, 2);
  assert.equal(sent(REMOTE_ASSIST_HEARTBEAT_PATH).length, 0);
});

test("a 403 without an error code means the cashier has no online ticket", async () => {
  const { sync } = setup({
    register: () => {
      throw httpError(403);
    },
  });
  assert.equal((await sync()).registration, "cashier-offline");
});

test("old native package, old RustDesk and unopened RustDesk are reported without registering", async () => {
  const { client, sync, sent, secrets } = setup();
  const original = client.native.getProvisioningStatus;
  Object.assign(client.native, { getProvisioningStatus: undefined });
  assert.equal((await sync()).registration, "unsupported");

  Object.assign(client.native, {
    getProvisioningStatus: async () => {
      throw Object.assign(new Error("no service"), { code: "REMOTE_ASSIST_PROVISIONING_UNAVAILABLE" });
    },
  });
  assert.equal((await sync()).registration, "client-outdated");

  Object.assign(client.native, { getProvisioningStatus: original });
  client.state.configReady = false;
  assert.equal((await sync()).registration, "open-client-once");
  assert.equal(secrets.record(), null);
  assert.equal(sent(REMOTE_ASSIST_REGISTER_PATH).length, 0);
});

test("uninstalling RustDesk reports notInstalled for the existing registration", async () => {
  const { client, sync, sent } = setup();
  await sync();
  Object.assign(client.native, { getClientStatus: async () => ({ ...INSTALLED, installed: false }) });

  assert.equal((await sync()).registration, "not-installed");
  assert.equal(sent(REMOTE_ASSIST_HEARTBEAT_PATH).at(-1)!.serviceStatus, "notInstalled");
});

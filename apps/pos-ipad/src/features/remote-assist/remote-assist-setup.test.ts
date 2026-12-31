import assert from "node:assert/strict";
import test from "node:test";

import { HbposApiError, type HbposTransport, type HbposTransportRequest } from "@hb/pos-api-client/transport";

import {
  normalizeRemoteAssistClientConfig,
  normalizeRemoteAssistClientState,
  REMOTE_ASSIST_CLIENT_CONFIG_PATH,
  REMOTE_ASSIST_SETUP_MIN_PROTOCOL,
} from "./remote-assist-contract";
import { readiness, type RemoteAssistRegistrationStatus } from "./remote-assist-registrar";
import {
  RemoteAssistService,
  type RemoteAssistFileStorePort,
  type RemoteAssistInstalledStatus,
  type RemoteAssistNativePort,
  type RemoteAssistView,
} from "./remote-assist-service";
import {
  isClientInputLikelyRestricted,
  planRemoteAssistSetup,
  REMOTE_ASSIST_SETUP_ORDER,
  RemoteAssistSetupWizard,
  type RemoteAssistSetupSnapshot,
  type RemoteAssistSetupStep,
} from "./remote-assist-setup";

const CERT = "AB".repeat(32);

const rawConfig = {
  idServer: "rd.hotbargain.vip:21116",
  relayServer: "rd.hotbargain.vip:21117",
  artifact: {
    version: "1.4.9-hb7",
    versionCode: 6707,
    versionName: "1.4.9",
    sha256: "cd".repeat(32),
    sizeBytes: 10,
    packageName: "com.hbweb.rustdesk",
    signingCertificateSha256: CERT,
  },
};
const CONFIG = normalizeRemoteAssistClientConfig(rawConfig);

const notInstalled: RemoteAssistInstalledStatus = {
  installed: false,
  versionCode: null,
  versionName: null,
  signingCertificateSha256: null,
  officialClientInstalled: false,
};
const installed: RemoteAssistInstalledStatus = {
  ...notInstalled,
  installed: true,
  versionCode: 6707,
  versionName: "1.4.9",
  signingCertificateSha256: CERT,
};

function view(
  action: "install" | "update" | "open" | "conflict" | "none",
  status: RemoteAssistInstalledStatus = installed,
  server: "ready" | "not-ready" = "ready",
): RemoteAssistView {
  return {
    kind: "loaded",
    installed: status,
    server: server === "ready" ? { status: "ready", config: CONFIG } : { status: "not-ready" },
    action,
  };
}

function client(overrides: Record<string, unknown> = {}) {
  return normalizeRemoteAssistClientState({
    protocol: REMOTE_ASSIST_SETUP_MIN_PROTOCOL,
    configReady: true,
    id: "1242514838",
    versionCode: 6707,
    screenCaptureReady: false,
    inputEnabled: false,
    startOnBoot: true,
    canStartOnBoot: false,
    permanentPasswordSet: true,
    verificationMethod: "use-permanent-password",
    approveMode: "password",
    ...overrides,
  });
}

function snapshot(
  v: RemoteAssistView | null,
  registration: RemoteAssistRegistrationStatus | null,
  overrides: Record<string, unknown> | null = {},
): RemoteAssistSetupSnapshot {
  return {
    view: v,
    readiness: registration === null ? null : readiness(registration, overrides === null ? null : client(overrides), false),
  };
}

test("client state carries the provisioning protocol and defaults to 0 for older packages", () => {
  assert.equal(client().protocol, REMOTE_ASSIST_SETUP_MIN_PROTOCOL);
  assert.equal(client({ protocol: undefined }).protocol, 0);
  assert.equal(client({ protocol: -1 }).protocol, 0);
  assert.equal(client({ protocol: 1.5 }).protocol, 0);
  assert.equal(client({ protocol: "2" }).protocol, 0);
});

test("plan: waits while loading and refuses when the module or server is unusable", () => {
  assert.deepEqual(planRemoteAssistSetup({ view: null, readiness: null }), { kind: "loading" });
  assert.deepEqual(planRemoteAssistSetup({ view: { kind: "native-missing" }, readiness: null }), {
    kind: "blocked",
    reason: "native-missing",
  });
  assert.deepEqual(planRemoteAssistSetup(snapshot(view("conflict"), "registered")), {
    kind: "blocked",
    reason: "conflict",
  });
  assert.deepEqual(planRemoteAssistSetup(snapshot(view("none", notInstalled, "not-ready"), null)), {
    kind: "blocked",
    reason: "server-unavailable",
  });
  // 已安装但状态还没读到：先等。
  assert.deepEqual(planRemoteAssistSetup(snapshot(view("open"), null)), { kind: "loading" });
  assert.deepEqual(planRemoteAssistSetup({ view: view("open"), readiness: readiness("unsupported") }), {
    kind: "blocked",
    reason: "native-outdated",
  });
  assert.deepEqual(planRemoteAssistSetup(snapshot(view("open"), "signer-conflict", null)), {
    kind: "blocked",
    reason: "conflict",
  });
});

test("plan: a fresh tablet starts with install and lists every step in the fixed order", () => {
  const plan = planRemoteAssistSetup(snapshot(view("install", notInstalled), null));
  assert.deepEqual(plan, { kind: "step", step: "install", remaining: REMOTE_ASSIST_SETUP_ORDER });
});

test("plan: after install, open once, then permissions, accessibility and the service in that order", () => {
  const open = planRemoteAssistSetup(snapshot(view("open"), "open-client-once", {}));
  assert.deepEqual(open, {
    kind: "step",
    step: "open-client",
    remaining: ["open-client", "permissions", "accessibility", "service"],
  });
  const all = planRemoteAssistSetup(snapshot(view("open"), "registered", {}));
  assert.deepEqual(all, { kind: "step", step: "permissions", remaining: ["permissions", "accessibility", "service"] });
  const afterPermissions = planRemoteAssistSetup(snapshot(view("open"), "registered", { canStartOnBoot: true }));
  assert.deepEqual(afterPermissions, { kind: "step", step: "accessibility", remaining: ["accessibility", "service"] });
  const afterInput = planRemoteAssistSetup(
    snapshot(view("open"), "registered", { canStartOnBoot: true, inputEnabled: true }),
  );
  assert.deepEqual(afterInput, { kind: "step", step: "service", remaining: ["service"] });
});

test("plan: done only when permissions, accessibility and screen capture are all real", () => {
  const ready = { canStartOnBoot: true, inputEnabled: true, screenCaptureReady: true };
  assert.deepEqual(planRemoteAssistSetup(snapshot(view("open"), "registered", ready)), { kind: "done" });
  // 授权丢了（例如重启）就从那一步重新算，不靠「我们点过」。
  assert.deepEqual(planRemoteAssistSetup(snapshot(view("open"), "registered", { ...ready, screenCaptureReady: false })), {
    kind: "step",
    step: "service",
    remaining: ["service"],
  });
  // 登记没成（离线、总部未开放）不影响本机授权类步骤的判断。
  assert.deepEqual(planRemoteAssistSetup(snapshot(view("open"), "cashier-offline", ready)), { kind: "done" });
});

test("plan: start-on-boot switched off inside RustDesk still counts as the permissions step, like the checklist", () => {
  // 0047 真机：电池优化与悬浮窗都已授权，但 RustDesk 把开机自启偏好改回了关，清单显示「需处理」。
  const ready = { canStartOnBoot: true, inputEnabled: true, screenCaptureReady: true };
  assert.deepEqual(planRemoteAssistSetup(snapshot(view("open"), "registered", { ...ready, startOnBoot: false })), {
    kind: "step",
    step: "permissions",
    remaining: ["permissions"],
  });
});

test("plan: an old RustDesk without the setup entry points must be updated first, unless nothing is missing", () => {
  const stale = { protocol: 1 };
  assert.deepEqual(planRemoteAssistSetup(snapshot(view("update"), "registered", stale)), {
    kind: "step",
    step: "install",
    remaining: ["install", "permissions", "accessibility", "service"],
  });
  assert.deepEqual(planRemoteAssistSetup(snapshot(view("open"), "registered", stale)), {
    kind: "blocked",
    reason: "client-outdated",
  });
  assert.deepEqual(
    planRemoteAssistSetup(
      snapshot(view("open"), "registered", { ...stale, canStartOnBoot: true, inputEnabled: true, screenCaptureReady: true }),
    ),
    { kind: "done" },
  );
  // hb4 及以前没有登记服务：client 读不到，registration 为 client-outdated。
  assert.deepEqual(planRemoteAssistSetup(snapshot(view("update"), "client-outdated", null)), {
    kind: "step",
    step: "install",
    remaining: ["install"],
  });
  assert.deepEqual(planRemoteAssistSetup(snapshot(view("open"), "client-outdated", null)), {
    kind: "blocked",
    reason: "client-outdated",
  });
  assert.deepEqual(planRemoteAssistSetup(snapshot(view("open"), "pending", null)), {
    kind: "blocked",
    reason: "client-unreadable",
  });
});

/** 按预设状态序列回放的向导测试台：reload 每调用一次吐出下一个状态。 */
function harness(reloads: RemoteAssistSetupSnapshot[] = [], executeResults: ("run-again" | undefined)[] = []) {
  const executed: RemoteAssistSetupStep[] = [];
  const waits: number[] = [];
  const reloaded: number[] = [];
  const wizard = new RemoteAssistSetupWizard({
    execute: async (step) => {
      executed.push(step);
      return executeResults.shift();
    },
    reload: async () => {
      reloaded.push(reloaded.length);
      const next = reloads.shift();
      assert.ok(next, "unexpected reload");
      return next;
    },
    wait: async (milliseconds) => {
      waits.push(milliseconds);
    },
  });
  return { wizard, executed, waits, reloaded };
}

const registered = (overrides: Record<string, unknown> = {}) => snapshot(view("open"), "registered", overrides);

test("wizard: runs one step, then continues on every return from a system page until done", async () => {
  const { wizard, executed } = harness();
  assert.deepEqual(await wizard.start(registered()), { kind: "ran", step: "permissions" });
  assert.equal(wizard.active, true);
  assert.deepEqual(await wizard.resume(registered({ canStartOnBoot: true })), { kind: "ran", step: "accessibility" });
  assert.deepEqual(await wizard.resume(registered({ canStartOnBoot: true, inputEnabled: true })), {
    kind: "ran",
    step: "service",
  });
  assert.deepEqual(
    await wizard.resume(registered({ canStartOnBoot: true, inputEnabled: true, screenCaptureReady: true })),
    { kind: "done" },
  );
  assert.deepEqual(executed, ["permissions", "accessibility", "service"]);
  assert.equal(wizard.active, false);
  // 结束后再回到前台什么都不做。
  assert.deepEqual(await wizard.resume(registered()), { kind: "idle" });
});

test("wizard: a step that is still not done is reported as stalled without re-running it, and stays armed", async () => {
  const { wizard, executed, waits, reloaded } = harness([registered(), registered()]);
  await wizard.start(registered());
  assert.deepEqual(await wizard.resume(registered()), { kind: "stalled", step: "permissions" });
  assert.deepEqual(executed, ["permissions"], "must not run the same step twice");
  assert.deepEqual(waits, [1500]);
  assert.equal(reloaded.length, 1);
  assert.equal(wizard.active, true, "stays armed so a later manual completion is picked up");
  // 再回来仍没办：继续只提示，仍不重复执行。
  assert.deepEqual(await wizard.resume(registered()), { kind: "stalled", step: "permissions" });
  assert.deepEqual(executed, ["permissions"]);
});

test("wizard: after a stall, completing the step by hand and coming back carries on by itself", async () => {
  // 真机实测的情形：店员先返回看提示（没办成 → stalled），再去系统页面补做，回来后应自动续上。
  const { wizard, executed } = harness([registered()]);
  await wizard.start(registered());
  assert.deepEqual(await wizard.resume(registered()), { kind: "stalled", step: "permissions" });
  assert.deepEqual(await wizard.resume(registered({ canStartOnBoot: true })), { kind: "ran", step: "accessibility" });
  assert.deepEqual(executed, ["permissions", "accessibility"]);
  assert.equal(wizard.active, true);
});

test("wizard: pressing the button again after a stall runs the step again", async () => {
  const { wizard, executed } = harness([registered()]);
  await wizard.start(registered());
  await wizard.resume(registered());
  assert.deepEqual(await wizard.start(registered()), { kind: "ran", step: "permissions" });
  assert.deepEqual(executed, ["permissions", "permissions"]);
});

test("wizard: the status a moment later shows the step did succeed, so it carries on", async () => {
  // 授权页刚关闭时 RustDesk 那边的状态可能还差一点才更新：第二次读到才是新的。
  const { wizard, executed } = harness([registered({ canStartOnBoot: true })]);
  await wizard.start(registered());
  assert.deepEqual(await wizard.resume(registered()), { kind: "ran", step: "accessibility" });
  assert.deepEqual(executed, ["permissions", "accessibility"]);
  assert.equal(wizard.active, true);
});

test("wizard: a step that only opened a prerequisite page is run again, not treated as failed", async () => {
  const { wizard, executed, waits } = harness([], ["run-again"]);
  const fresh = snapshot(view("install", notInstalled), null);
  assert.deepEqual(await wizard.start(fresh), { kind: "ran", step: "install" });
  // 店员在「安装未知应用」页打开开关回来：状态没变，仍应再执行安装而不是停下。
  assert.deepEqual(await wizard.resume(fresh), { kind: "ran", step: "install" });
  assert.deepEqual(executed, ["install", "install"]);
  assert.deepEqual(waits, []);
});

test("wizard: stops when blocked, when loading nothing is done, and rethrows a failing step", async () => {
  const blockedRun = harness();
  await blockedRun.wizard.start(registered());
  assert.deepEqual(await blockedRun.wizard.resume(snapshot(view("conflict"), "registered")), {
    kind: "blocked",
    reason: "conflict",
  });
  assert.equal(blockedRun.wizard.active, false);

  const loadingRun = harness();
  await loadingRun.wizard.start(registered());
  assert.deepEqual(await loadingRun.wizard.resume({ view: null, readiness: null }), { kind: "idle" });
  assert.equal(loadingRun.wizard.active, true, "keeps waiting for the next return");

  const failure = new Error("boom");
  const failing = new RemoteAssistSetupWizard({
    execute: async () => {
      throw failure;
    },
    reload: async () => registered(),
    wait: async () => undefined,
  });
  await assert.rejects(failing.start(registered()), failure);
  assert.equal(failing.active, false);
});

function fakeNative(overrides: Partial<RemoteAssistNativePort> = {}) {
  const calls: { name: string; request?: unknown }[] = [];
  const native: RemoteAssistNativePort = {
    getClientStatus: async () => installed,
    getInstallPermissionStatus: async () => "granted",
    openInstallPermissionSettings: async () => undefined,
    removeDownloadedClient: async () => undefined,
    installVerifiedClient: async () => ({ launched: true }),
    launchClient: async () => {
      calls.push({ name: "launchClient" });
    },
    launchClientSetup: async (request) => {
      calls.push({ name: "launchClientSetup", request });
    },
    openClientAccessibilitySettings: async () => {
      calls.push({ name: "openClientAccessibilitySettings" });
    },
    startClientService: async (request) => {
      calls.push({ name: "startClientService", request });
      return {};
    },
    ...overrides,
  };
  return { native, calls };
}

/** 模拟更早的原生包：没有一键设置的这几个函数（项目开了 exactOptionalPropertyTypes，所以删属性而不是赋 undefined）。 */
function nativeWithout(
  ...omit: ("launchClientSetup" | "openClientAccessibilitySettings" | "startClientService")[]
): RemoteAssistNativePort {
  const copy: Record<string, unknown> = { ...fakeNative().native };
  for (const key of omit) delete copy[key];
  return copy as RemoteAssistNativePort;
}

function service(native: RemoteAssistNativePort | null, configError?: unknown) {
  const transport: HbposTransport = {
    async request<T>(request: HbposTransportRequest) {
      assert.equal(request.url, REMOTE_ASSIST_CLIENT_CONFIG_PATH);
      if (configError) throw configError;
      return { status: 200, data: rawConfig as T };
    },
  };
  const files: RemoteAssistFileStorePort = {
    size: async () => null,
    append: async () => undefined,
    truncate: async () => undefined,
    rename: async () => undefined,
    delete: async () => undefined,
  };
  return new RemoteAssistService({ transport, native, files });
}

test("runSetupStep: each step calls its own native entry, pinned to the server's signing certificate", async () => {
  const { native, calls } = fakeNative();
  const instance = service(native);
  await instance.runSetupStep("open-client");
  await instance.runSetupStep("accessibility");
  await instance.runSetupStep("permissions");
  await instance.runSetupStep("service");
  assert.deepEqual(calls, [
    { name: "launchClient" },
    { name: "openClientAccessibilitySettings" },
    { name: "launchClientSetup", request: { expectedSigningCertificateSha256: CERT } },
    { name: "startClientService", request: { expectedSigningCertificateSha256: CERT } },
  ]);
});

test("runSetupStep: an older native package or a missing server config fails with a stable code", async () => {
  const noSetup = nativeWithout("launchClientSetup", "openClientAccessibilitySettings", "startClientService");
  for (const step of ["permissions", "accessibility", "service"] as const) {
    await assert.rejects(service(noSetup).runSetupStep(step), { code: "REMOTE_ASSIST_NATIVE_OUTDATED" });
  }
  await assert.rejects(
    service(fakeNative().native, new HbposApiError("not ready", { kind: "http", status: 503 })).runSetupStep("permissions"),
    { code: "REMOTE_ASSIST_SERVER_NOT_READY" },
  );
  await assert.rejects(service(null).runSetupStep("open-client"), /native module is unavailable/u);
});

test("openClientAppDetails: opens RustDesk's app info page, and an older native package fails with a stable code", async () => {
  const calls: string[] = [];
  const { native } = fakeNative({
    openClientAppDetailsSettings: async () => {
      calls.push("openClientAppDetailsSettings");
    },
  });
  assert.equal(service(native).canOpenClientAppDetails, true);
  await service(native).openClientAppDetails();
  assert.deepEqual(calls, ["openClientAppDetailsSettings"]);
  assert.equal(service(fakeNative().native).canOpenClientAppDetails, false);
  assert.equal(service(null).canOpenClientAppDetails, false);
  // 默认假原生包不带这个函数，等同改用会话安装之前的安卓包。
  await assert.rejects(service(fakeNative().native).openClientAppDetails(), { code: "REMOTE_ASSIST_NATIVE_OUTDATED" });
  await assert.rejects(service(null).openClientAppDetails(), /native module is unavailable/u);
});

test("restricted settings: likely when the source is untrusted, on Android 16+ for any installer, and on 13-15 for old native builds", () => {
  // 原生明确回报本地文件 / 下载文件：无论系统版本都按受限。
  assert.equal(isClientInputLikelyRestricted(true, 33), true);
  assert.equal(isClientInputLikelyRestricted(true, null), true);
  // 安卓 16（API 36）起：12-04 实测会话安装（回 false）照样受限。
  assert.equal(isClientInputLikelyRestricted(false, 36), true);
  assert.equal(isClientInputLikelyRestricted(undefined, 37), true);
  // 安卓 13～15：旧原生包不回字段（都经系统安装器装）→ 受限；新原生包回 false → 不按受限。
  assert.equal(isClientInputLikelyRestricted(undefined, 33), true);
  assert.equal(isClientInputLikelyRestricted(undefined, 35), true);
  assert.equal(isClientInputLikelyRestricted(false, 35), false);
  // 安卓 12 及以下没有这项限制；非安卓 / 读不出版本也不提示。
  assert.equal(isClientInputLikelyRestricted(undefined, 32), false);
  assert.equal(isClientInputLikelyRestricted(false, 32), false);
  assert.equal(isClientInputLikelyRestricted(undefined, null), false);
});

test("plan: on a managed tablet the install step never appears; it waits for the device agent instead", () => {
  const managedMissing = { ...notInstalled, managedByDeviceAgent: true };
  const managedInstalled = { ...installed, managedByDeviceAgent: true, installedByDeviceAgent: true };
  // 没装：不出「安装」，哪怕服务器上有包。
  assert.deepEqual(planRemoteAssistSetup(snapshot(view("none", managedMissing), null)), {
    kind: "blocked",
    reason: "managed-pending",
  });
  // 装了但太旧（没有一键设置入口）：等设备管家更新，不出「安装」。
  assert.deepEqual(planRemoteAssistSetup(snapshot(view("open", managedInstalled), "registered", { protocol: 1 })), {
    kind: "blocked",
    reason: "managed-pending",
  });
  // 太旧但已经全部就绪：与不受管时一样，不强迫更新。
  assert.deepEqual(
    planRemoteAssistSetup(
      snapshot(view("open", managedInstalled), "registered", {
        protocol: 1,
        canStartOnBoot: true,
        inputEnabled: true,
        screenCaptureReady: true,
      }),
    ),
    { kind: "done" },
  );
  // 装好之后只剩要人点的步骤，顺序不变。
  assert.deepEqual(planRemoteAssistSetup(snapshot(view("open", managedInstalled), "registered")), {
    kind: "step",
    step: "permissions",
    remaining: ["permissions", "accessibility", "service"],
  });
  assert.deepEqual(planRemoteAssistSetup(snapshot(view("open", managedInstalled), "open-client-once")), {
    kind: "step",
    step: "open-client",
    remaining: ["open-client", "permissions", "accessibility", "service"],
  });
});

test("restricted settings: a RustDesk installed by the device agent is never treated as restricted", () => {
  // 设备所有者装的：哪怕安卓 16、哪怕来源字段看着可疑，都不提示放行。
  assert.equal(isClientInputLikelyRestricted(false, 36, true), false);
  assert.equal(isClientInputLikelyRestricted(undefined, 36, true), false);
  assert.equal(isClientInputLikelyRestricted(true, 36, true), false);
  // 受管但这份是早先收银 App 自己装的：照旧按受限提示。
  assert.equal(isClientInputLikelyRestricted(false, 36, false), true);
  assert.equal(isClientInputLikelyRestricted(false, 36, undefined), true);
});

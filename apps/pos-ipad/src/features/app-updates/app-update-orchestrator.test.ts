import assert from "node:assert/strict";
import test from "node:test";

import type { AppUpdateRestartSafetySnapshot } from "./app-update-coordinator";
import {
  AppUpdateOrchestrator,
  chooseAppUpdatePresentation,
} from "./app-update-orchestrator";
import {
  UPDATE_TRANSITION_IN_PROGRESS,
  UpdateTransitionLeaseCoordinator,
} from "./update-transition-lease-coordinator";

import {
  deriveNewTransactionGate,
  type NewTransactionGate,
  type PosIpadUpdatePolicy,
} from "@/core/contracts/app-updates";
import {
  POS_IPAD_OTA_NONE_POLICY,
  type PosIpadOtaUpdatePolicy,
} from "@/core/contracts/ota-app-updates";

const nativeEnabled: PosIpadUpdatePolicy = Object.freeze({
  enabled: true,
  minimumSupportedVersion: "1.0.0",
  latestVersion: "1.0.0",
  forceUpdate: false,
  appStoreUrl: "https://apps.apple.com/au/app/hb-pos/id123456789",
  releaseMessage: null,
});
const nativeOptional = Object.freeze({
  ...nativeEnabled,
  latestVersion: "1.1.0",
});
const nativeRequired = Object.freeze({
  ...nativeOptional,
  forceUpdate: true,
});
const nativeDisabled = Object.freeze({
  ...nativeEnabled,
  enabled: false,
});
const otaOptional: PosIpadOtaUpdatePolicy = Object.freeze({
  state: "optional",
  policyVersion: "policy-optional",
  channel: "store-s001",
  runtimeVersion: "1.0.0",
  iosUpdateId: "123e4567-e89b-42d3-a456-426614174000",
  updateGroupId: "223e4567-e89b-42d3-a456-426614174000",
  releaseMessage: null,
});
const otaRequired = Object.freeze({
  ...otaOptional,
  state: "required" as const,
  policyVersion: "policy-required",
});

test("统一展示严格遵循 native required > OTA required > native optional > OTA optional", () => {
  assert.equal(
    chooseAppUpdatePresentation(nativeRequired, otaRequired, "1.0.0").kind,
    "native",
  );
  assert.equal(
    chooseAppUpdatePresentation(nativeOptional, otaRequired, "1.0.0").kind,
    "ota",
  );
  assert.equal(
    chooseAppUpdatePresentation(nativeOptional, otaOptional, "1.0.0").kind,
    "native",
  );
  assert.equal(
    chooseAppUpdatePresentation(nativeEnabled, otaOptional, "1.0.0").kind,
    "ota",
  );
});

test("required 在交易未安全时只阻止新交易，安全后升级为全屏 blocking gate", async () => {
  let safe = false;
  const native = new FakeNative(nativeEnabled);
  const ota = new FakeOta(otaRequired);
  const orchestrator = new AppUpdateOrchestrator({
    installedVersion: "1.0.0",
    native,
    ota,
    ...transitionDependencies(),
    safety: {
      getSafetySnapshot() {
        return {
          hasActiveCart: !safe,
          hasUnresolvedPayment: false,
          hasPendingDurableWrite: false,
          hasRecoveryRequired: false,
          hasCatalogRefreshInFlight: false,
          hasSyncOrAuditInFlight: false,
          hasFulfilmentInFlight: false,
        };
      },
    },
  });

  await orchestrator.refreshSafety();
  assert.deepEqual(orchestrator.getGate(), {
    state: "ota-update",
    canStartNewTransaction: false,
    canContinueRecovery: true,
  });
  assert.equal(orchestrator.getPresentation().phase, "waiting-for-safe");
  assert.equal(orchestrator.getPresentation().blocking, false);

  safe = true;
  await orchestrator.refreshSafety();
  assert.equal(orchestrator.getPresentation().phase, "blocking");
  assert.equal(orchestrator.getPresentation().blocking, true);
});

test("两种策略分别刷新；optional 主动提示但绝不阻止业务页面", async () => {
  const native = new FakeNative(nativeOptional);
  const ota = new FakeOta(otaOptional);
  const orchestrator = new AppUpdateOrchestrator({
    installedVersion: "1.0.0",
    native,
    ota,
    ...transitionDependencies(),
    safety: {
      getSafetySnapshot() {
        throw new Error("optional must not read transaction safety");
      },
    },
  });
  const observed: string[] = [];
  orchestrator.subscribePresentation((value) => observed.push(value.key));

  await orchestrator.refreshOnStartup();
  assert.equal(native.refreshes, 1);
  assert.equal(ota.refreshes, 1);
  assert.equal(orchestrator.getPresentation().phase, "prompt");
  assert.equal(orchestrator.getPresentation().kind, "native");
  assert.equal(orchestrator.getGate().canStartNewTransaction, true);
  assert.ok(observed.length >= 1);
});

test("设备交易开关关闭时即使 OTA 策略缺失也必须阻止新交易", () => {
  const orchestrator = new AppUpdateOrchestrator({
    installedVersion: "1.0.0",
    native: new FakeNative(nativeDisabled),
    ota: new FakeOta(null),
    ...transitionDependencies(),
    safety: {
      getSafetySnapshot: () => safeSnapshot(),
    },
  });

  assert.deepEqual(orchestrator.getGate(), {
    state: "disabled",
    canStartNewTransaction: false,
    canContinueRecovery: true,
  });
});

test("交易门禁快照在语义未变时保持身份，并与订阅者共享同一对象", () => {
  const native = new FakeNative(nativeEnabled);
  const ota = new FakeOta(otaOptional);
  const orchestrator = new AppUpdateOrchestrator({
    installedVersion: "1.0.0",
    native,
    ota,
    ...transitionDependencies(),
    safety: {
      getSafetySnapshot: () => safeSnapshot(),
    },
  });
  const observed: NewTransactionGate[] = [];
  const first = orchestrator.getGate();
  const unsubscribe = orchestrator.subscribe((gate) => observed.push(gate));

  assert.strictEqual(orchestrator.getGate(), first);
  assert.strictEqual(observed.at(-1), first);

  native.setPolicy(Object.freeze({ ...nativeEnabled }));
  assert.strictEqual(orchestrator.getGate(), first);
  assert.strictEqual(observed.at(-1), first);

  native.setPolicy(null);
  const changed = orchestrator.getGate();
  assert.notStrictEqual(changed, first);
  assert.strictEqual(observed.at(-1), changed);
  unsubscribe();
});

test("四种门禁语义的重复 getGate 均复用同一快照", () => {
  const cases = [
    { native: null, ota: null, state: "unchecked" },
    { native: nativeRequired, ota: otaOptional, state: "force-update" },
    { native: nativeEnabled, ota: otaRequired, state: "ota-update" },
    { native: nativeDisabled, ota: null, state: "disabled" },
    { native: nativeEnabled, ota: otaOptional, state: "enabled" },
  ] as const;

  for (const scenario of cases) {
    const orchestrator = new AppUpdateOrchestrator({
      installedVersion: "1.0.0",
      native: new FakeNative(scenario.native),
      ota: new FakeOta(scenario.ota),
      ...transitionDependencies(),
      safety: {
        getSafetySnapshot: () => safeSnapshot(),
      },
    });
    const first = orchestrator.getGate();

    assert.equal(first.state, scenario.state);
    assert.strictEqual(orchestrator.getGate(), first);
  }
});

test("真实 transition 状态切换更换门禁快照并向订阅者发送当前对象", async () => {
  const native = new FakeNative(nativeEnabled);
  const ota = new FakeOta(otaOptional);
  const transition = configuredTransition();
  const completion = deferred<void>();
  const orchestrator = new AppUpdateOrchestrator({
    installedVersion: "1.0.0",
    native,
    ota,
    transition,
    appStore: {
      async open() {},
    },
    safety: {
      getSafetySnapshot: () => safeSnapshot(),
    },
  });
  const observed: NewTransactionGate[] = [];
  const unsubscribe = orchestrator.subscribe((gate) => observed.push(gate));
  const beforeTransition = orchestrator.getGate();

  const transitionRun = transition.runTransition(() => completion.promise);
  const duringTransition = orchestrator.getGate();
  assert.notStrictEqual(duringTransition, beforeTransition);
  assert.strictEqual(observed.at(-1), duringTransition);

  completion.resolve();
  await transitionRun;
  const afterTransition = orchestrator.getGate();
  assert.notStrictEqual(afterTransition, duringTransition);
  assert.strictEqual(observed.at(-1), afterTransition);
  unsubscribe();
});

test("安全快照 await 期间策略变化时 fail-closed，绝不使用已过期 App Store 目标", async () => {
  const safety = deferred<{
    hasActiveCart: boolean;
    hasUnresolvedPayment: boolean;
    hasPendingDurableWrite: boolean;
    hasRecoveryRequired: boolean;
    hasCatalogRefreshInFlight: boolean;
    hasSyncOrAuditInFlight: boolean;
    hasFulfilmentInFlight: boolean;
  }>();
  const native = new FakeNative(nativeRequired);
  const ota = new FakeOta(otaOptional);
  const opened: string[] = [];
  const transition = configuredTransition();
  const orchestrator = new AppUpdateOrchestrator({
    installedVersion: "1.0.0",
    native,
    ota,
    transition,
    appStore: {
      async open(url) {
        opened.push(url);
      },
    },
    safety: {
      getSafetySnapshot: () => safety.promise,
    },
  });

  const action = orchestrator.performSelectedUpdate();
  native.setPolicy(
    Object.freeze({
      ...nativeRequired,
      latestVersion: "2.0.0",
      appStoreUrl:
        "https://apps.apple.com/au/app/hb-pos/id987654321",
    }),
  );
  safety.resolve(safeSnapshot());

  assert.deepEqual(await action, {
    action: "blocked",
    reason: "selection-changed",
  });
  assert.deepEqual(opened, []);
  assert.equal(transition.isTransitionActive(), false);
});

test("原生 App Store handoff 完成前持续持有 transition lease", async () => {
  const native = new FakeNative(nativeRequired);
  const ota = new FakeOta(otaOptional);
  const handoff = deferred<void>();
  const transition = configuredTransition();
  const orchestrator = new AppUpdateOrchestrator({
    installedVersion: "1.0.0",
    native,
    ota,
    transition,
    appStore: {
      open: () => handoff.promise,
    },
    safety: {
      getSafetySnapshot: () => safeSnapshot(),
    },
  });

  const action = orchestrator.performSelectedUpdate();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(transition.isTransitionActive(), true);
  await assert.rejects(
    transition.runOperation(async () => undefined),
    (error: unknown) =>
      error instanceof Error &&
      (error as Error & { code?: string }).code ===
        UPDATE_TRANSITION_IN_PROGRESS,
  );

  handoff.resolve();
  assert.deepEqual(await action, {
    action: "open-app-store",
    url: nativeRequired.appStoreUrl,
  });
  assert.equal(transition.isTransitionActive(), false);
});

test("OTA 使用冻结策略，并在下载前发现策略替换时拒绝", async () => {
  const native = new FakeNative(nativeEnabled);
  const ota = new FakeOta(otaRequired);
  const transition = configuredTransition();
  const orchestrator = new AppUpdateOrchestrator({
    installedVersion: "1.0.0",
    native,
    ota,
    transition,
    appStore: {
      async open() {
        throw new Error("OTA must not open App Store");
      },
    },
    safety: {
      getSafetySnapshot: () => safeSnapshot(),
    },
  });
  ota.onApply = async (selected, beforeDownload) => {
    assert.deepEqual(selected, otaRequired);
    ota.setPolicy(
      Object.freeze({
        ...otaRequired,
        policyVersion: "policy-replaced",
        iosUpdateId: "323e4567-e89b-42d3-a456-426614174000",
      }),
    );
    return (await beforeDownload()) === true
      ? { state: "downloaded", reason: null }
      : { state: "rejected", reason: "selection-changed" };
  };

  assert.deepEqual(await orchestrator.performSelectedUpdate(), {
    action: "ota",
    result: {
      state: "rejected",
      reason: "selection-changed",
    },
  });
  assert.equal(transition.isTransitionActive(), false);
});

test("OTA 检查期间安全状态变坏时下载前再次核验并拒绝", async () => {
  let safe = true;
  const native = new FakeNative(nativeEnabled);
  const ota = new FakeOta(otaRequired);
  const transition = configuredTransition();
  const orchestrator = new AppUpdateOrchestrator({
    installedVersion: "1.0.0",
    native,
    ota,
    transition,
    appStore: {
      async open() {
        throw new Error("OTA must not open App Store");
      },
    },
    safety: {
      getSafetySnapshot: () => ({
        ...safeSnapshot(),
        hasSyncOrAuditInFlight: !safe,
      }),
    },
  });
  ota.onApply = async (_selected, beforeDownload) => {
    safe = false;
    const decision = await beforeDownload();
    return decision === true
      ? { state: "downloaded", reason: null }
      : { state: "rejected", reason: decision };
  };

  assert.deepEqual(await orchestrator.performSelectedUpdate(), {
    action: "ota",
    result: {
      state: "rejected",
      reason: "restart-unsafe",
    },
  });
  assert.equal(transition.isTransitionActive(), false);
});

test("OTA 下载完成后提示重开：可选更新可收起、不重复安装", async () => {
  const ota = new FakeOta(otaOptional);
  const orchestrator = new AppUpdateOrchestrator({
    installedVersion: "1.0.0",
    native: new FakeNative(nativeEnabled),
    ota,
    transition: configuredTransition(),
    appStore: {
      async open() {
        throw new Error("OTA must not open App Store");
      },
    },
    safety: {
      getSafetySnapshot: () => safeSnapshot(),
    },
  });
  let applies = 0;
  ota.onApply = async (_selected, beforeDownload) => {
    applies += 1;
    assert.equal(await beforeDownload(), true);
    return { state: "downloaded", reason: null };
  };

  assert.equal(orchestrator.getPresentation().phase, "prompt");
  assert.deepEqual(await orchestrator.performSelectedUpdate(), {
    action: "ota",
    result: { state: "downloaded", reason: null },
  });
  const pending = orchestrator.getPresentation();
  assert.equal(pending.phase, "restart-pending");
  assert.equal(pending.blocking, false);
  assert.equal(orchestrator.getGate().canStartNewTransaction, true);

  // 再点一次只确认「已下载」，不再设置 channel 覆盖或重复下载。
  assert.deepEqual(await orchestrator.performSelectedUpdate(), {
    action: "ota",
    result: { state: "downloaded", reason: null },
  });
  assert.equal(applies, 1);

  // 前台刷新拿到同一目标时仍保持「请重开」。
  await orchestrator.refreshOnForeground();
  assert.equal(orchestrator.getPresentation().phase, "restart-pending");
});

test("强制 OTA 下载完成后仍全屏阻断新交易，直到重开换上新版本", async () => {
  const ota = new FakeOta(otaRequired);
  const orchestrator = new AppUpdateOrchestrator({
    installedVersion: "1.0.0",
    native: new FakeNative(nativeEnabled),
    ota,
    transition: configuredTransition(),
    appStore: {
      async open() {
        throw new Error("OTA must not open App Store");
      },
    },
    safety: {
      getSafetySnapshot: () => safeSnapshot(),
    },
  });
  ota.onApply = async () => ({ state: "downloaded", reason: null });

  await orchestrator.performSelectedUpdate();
  const pending = orchestrator.getPresentation();
  assert.equal(pending.phase, "restart-pending");
  assert.equal(pending.blocking, true);
  assert.equal(orchestrator.getGate().canStartNewTransaction, false);
  assert.deepEqual(await orchestrator.restartIfSafe(), {
    canRestart: true,
    reason: null,
  });

  // 后台改投新目标时，旧的「已下载」不能冒充新目标。
  ota.setPolicy(
    Object.freeze({
      ...otaRequired,
      policyVersion: "policy-next",
      iosUpdateId: "423e4567-e89b-42d3-a456-426614174000",
    }),
  );
  assert.notEqual(orchestrator.getPresentation().phase, "restart-pending");
});

test("立即重启：原生包未带 reload 修复（或未注入重启端口）时一律不可用，不会调 reload", async () => {
  let reloads = 0;
  type RestartPort = Readonly<{
    isAvailable(): boolean;
    reload(): Promise<void>;
  }>;
  const restartPorts: readonly (RestartPort | undefined)[] = [
    undefined,
    {
      isAvailable: () => false,
      reload: async () => {
        reloads += 1;
      },
    },
    {
      isAvailable: () => {
        throw new Error("native probe failed");
      },
      reload: async () => {
        reloads += 1;
      },
    },
  ];
  for (const restart of restartPorts) {
    const ota: FakeOta = new FakeOta(otaOptional);
    ota.onApply = async () => ({ state: "downloaded", reason: null });
    const orchestrator: AppUpdateOrchestrator = new AppUpdateOrchestrator({
      installedVersion: "1.0.0",
      native: new FakeNative(nativeEnabled),
      ota,
      ...transitionDependencies(),
      safety: { getSafetySnapshot: () => safeSnapshot() },
      ...(restart ? { restart } : {}),
    });
    await orchestrator.performSelectedUpdate();
    assert.equal(orchestrator.getPresentation().phase, "restart-pending");
    assert.equal(orchestrator.canRestartInProcess(), false);
    assert.deepEqual(await orchestrator.restartToApplyDownloadedUpdate(), {
      action: "blocked",
      reason: "restart-unavailable",
    });
  }
  assert.equal(reloads, 0);
});

test("立即重启：没下载过当前目标时拒绝，不会 reload 出原生自带版本", async () => {
  let reloads = 0;
  const orchestrator = new AppUpdateOrchestrator({
    installedVersion: "1.0.0",
    native: new FakeNative(nativeEnabled),
    ota: new FakeOta(otaOptional),
    ...transitionDependencies(),
    safety: { getSafetySnapshot: () => safeSnapshot() },
    restart: {
      isAvailable: () => true,
      reload: async () => {
        reloads += 1;
      },
    },
  });
  assert.equal(orchestrator.getPresentation().phase, "prompt");
  assert.deepEqual(await orchestrator.restartToApplyDownloadedUpdate(), {
    action: "blocked",
    reason: "not-downloaded",
  });
  assert.equal(reloads, 0);
});

test("立即重启：有未完成交易时在租约内拒绝，安全后才 reload 且租约保持封门", async () => {
  let reloads = 0;
  let snapshot: ReturnType<typeof safeSnapshot> | Record<string, boolean> =
    safeSnapshot();
  const transition = configuredTransition();
  const ota = new FakeOta(otaOptional);
  ota.onApply = async () => ({ state: "downloaded", reason: null });
  const orchestrator = new AppUpdateOrchestrator({
    installedVersion: "1.0.0",
    native: new FakeNative(nativeEnabled),
    ota,
    transition,
    appStore: { async open() {} },
    safety: { getSafetySnapshot: () => snapshot as never },
    restart: {
      isAvailable: () => true,
      reload: async () => {
        reloads += 1;
      },
    },
  });
  await orchestrator.performSelectedUpdate();
  assert.equal(orchestrator.canRestartInProcess(), true);

  snapshot = { ...safeSnapshot(), hasActiveCart: true };
  const blocked = await orchestrator.restartToApplyDownloadedUpdate();
  assert.equal(blocked.action, "blocked");
  assert.notEqual(blocked.reason, "restart-unavailable");
  assert.equal(reloads, 0);
  assert.equal(transition.isTransitionActive(), false);

  snapshot = safeSnapshot();
  let settled = false;
  void orchestrator.restartToApplyDownloadedUpdate().then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(reloads, 1);
  // reload 后旧 JS 可能还会跑一会儿：Promise 不返回、租约不释放，新交易一直被挡住。
  assert.equal(settled, false);
  assert.equal(transition.isTransitionActive(), true);
  assert.equal(orchestrator.getGate().canStartNewTransaction, false);
});

test("立即重启：reload 失败时原样抛出并释放租约，界面可改为提示手动重开", async () => {
  const transition = configuredTransition();
  const ota = new FakeOta(otaRequired);
  ota.onApply = async () => ({ state: "downloaded", reason: null });
  const orchestrator = new AppUpdateOrchestrator({
    installedVersion: "1.0.0",
    native: new FakeNative(nativeEnabled),
    ota,
    transition,
    appStore: { async open() {} },
    safety: { getSafetySnapshot: () => safeSnapshot() },
    restart: {
      isAvailable: () => true,
      reload: async () => {
        throw new Error("reload failed");
      },
    },
  });
  await orchestrator.performSelectedUpdate();
  await assert.rejects(
    orchestrator.restartToApplyDownloadedUpdate(),
    /reload failed/u,
  );
  assert.equal(transition.isTransitionActive(), false);
  // 强制更新仍保持阻断，直到真正换上新版本。
  assert.equal(orchestrator.getPresentation().phase, "restart-pending");
  assert.equal(orchestrator.getGate().canStartNewTransaction, false);
});

test("立即重启：reload 返回后进程没被替换、或 reload 一直不返回，看门狗到时释放租约重新开门", async () => {
  const reloads: readonly (() => Promise<void>)[] = [
    async () => undefined,
    () => new Promise<void>(() => undefined),
  ];
  for (const reload of reloads) {
    const transition = configuredTransition();
    const ota: FakeOta = new FakeOta(otaOptional);
    ota.onApply = async () => ({ state: "downloaded", reason: null });
    const orchestrator: AppUpdateOrchestrator = new AppUpdateOrchestrator({
      installedVersion: "1.0.0",
      native: new FakeNative(nativeEnabled),
      ota,
      transition,
      appStore: { async open() {} },
      safety: { getSafetySnapshot: () => safeSnapshot() },
      restart: { isAvailable: () => true, reload },
      reloadWatchdogMs: 20,
    });
    await orchestrator.performSelectedUpdate();
    await assert.rejects(
      orchestrator.restartToApplyDownloadedUpdate(),
      (error: unknown) =>
        (error as Error & { code?: string }).code === "APP_UPDATE_RELOAD_TIMEOUT",
    );
    assert.equal(transition.isTransitionActive(), false);
    assert.equal(orchestrator.getGate().canStartNewTransaction, true);
  }
});

test("安卓后台下载：发现 OTA 即在租约外下载，下载期间照常收银，进度只按整数百分比推送", async () => {
  const ota = new FakeOta(null);
  const transition = configuredTransition();
  const progressListeners = new Set<(fraction: number) => void>();
  const download = deferred<{ state: "downloaded"; reason: null }>();
  let applies = 0;
  ota.onApply = async (_policy, beforeDownload) => {
    applies += 1;
    // 下载前只确认目标没变，不读交易安全。
    assert.equal(await beforeDownload(), true);
    return download.promise;
  };
  const orchestrator = new AppUpdateOrchestrator({
    installedVersion: "1.0.0",
    native: new FakeNative(nativeEnabled),
    ota,
    transition,
    appStore: {
      async open() {
        throw new Error("OTA must not open App Store");
      },
    },
    safety: {
      getSafetySnapshot() {
        throw new Error("background download must not read transaction safety");
      },
    },
    backgroundDownload: {
      subscribeProgress(listener) {
        progressListeners.add(listener);
        return () => progressListeners.delete(listener);
      },
    },
  });
  const observed: string[] = [];
  orchestrator.subscribeBackgroundDownload((value) =>
    observed.push(
      value.state === "downloading"
        ? `downloading:${value.percent}`
        : value.state,
    ),
  );

  assert.equal(orchestrator.isBackgroundDownloadEnabled(), true);
  ota.setPolicy(otaOptional);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(applies, 1);
  assert.equal(transition.isTransitionActive(), false);
  assert.equal(orchestrator.getGate().canStartNewTransaction, true);
  // 下载中不弹卡：展示仍是 prompt，界面据此只亮顶栏胶囊。
  assert.equal(orchestrator.getPresentation().phase, "prompt");

  for (const value of [0, 0.004, 0.42, 0.421, 0.99, 1]) {
    for (const listener of progressListeners) listener(value);
  }
  assert.deepEqual(observed, [
    "idle",
    "downloading:null",
    "downloading:0",
    "downloading:42",
    "downloading:99",
    "downloading:100",
  ]);

  // 同一目标重复刷新不会再起一个下载。
  await orchestrator.refreshOnForeground();
  assert.equal(applies, 1);

  download.resolve({ state: "downloaded", reason: null });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(orchestrator.getPresentation().phase, "restart-pending");
  assert.equal(orchestrator.getBackgroundDownload().state, "idle");
  assert.equal(progressListeners.size, 0);
  assert.equal(applies, 1);
});

test("安卓后台下载：有交易也照常下载；目标在下载前被改投时放弃旧目标并改下新目标", async () => {
  const ota = new FakeOta(otaOptional);
  const nextPolicy: PosIpadOtaUpdatePolicy = Object.freeze({
    ...otaOptional,
    policyVersion: "policy-next",
    iosUpdateId: "523e4567-e89b-42d3-a456-426614174000",
  });
  const appliedTargets: string[] = [];
  const firstCheck = deferred<void>();
  ota.onApply = async (policy, beforeDownload) => {
    appliedTargets.push(policy.policyVersion);
    if (policy.policyVersion === otaOptional.policyVersion) {
      await firstCheck.promise;
      const decision = await beforeDownload();
      assert.equal(decision, "selection-changed");
      return { state: "rejected", reason: "selection-changed" };
    }
    assert.equal(await beforeDownload(), true);
    return { state: "downloaded", reason: null };
  };
  const orchestrator = new AppUpdateOrchestrator({
    installedVersion: "1.0.0",
    native: new FakeNative(nativeEnabled),
    ota,
    ...transitionDependencies(),
    safety: {
      getSafetySnapshot: () => ({ ...safeSnapshot(), hasActiveCart: true }),
    },
    backgroundDownload: {},
  });

  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(appliedTargets, ["policy-optional"]);
  ota.setPolicy(nextPolicy);
  firstCheck.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(appliedTargets, ["policy-optional", "policy-next"]);
  const presentation = orchestrator.getPresentation();
  assert.equal(presentation.phase, "restart-pending");
  assert.match(presentation.key, /policy-next/u);
  // 交易仍在进行：下载不影响新交易门禁。
  assert.equal(orchestrator.getGate().canStartNewTransaction, true);
  assert.deepEqual(await orchestrator.readApplySafety(), {
    canRestart: false,
    reason: "active-cart",
  });
});

test("安卓后台下载失败：显示失败、不连环重试；点重试或前台刷新再下，目标撤回后不再显示失败", async () => {
  const ota = new FakeOta(otaOptional);
  let applies = 0;
  let succeed = false;
  ota.onApply = async () => {
    applies += 1;
    if (!succeed) return { state: "unavailable", reason: "not-available" };
    return { state: "downloaded", reason: null };
  };
  const orchestrator = new AppUpdateOrchestrator({
    installedVersion: "1.0.0",
    native: new FakeNative(nativeEnabled),
    ota,
    ...transitionDependencies(),
    safety: { getSafetySnapshot: () => safeSnapshot() },
    backgroundDownload: {},
  });

  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(applies, 1);
  const failed = orchestrator.getBackgroundDownload();
  assert.equal(failed.state, "failed");
  assert.equal(
    failed.state === "failed" ? failed.key : null,
    orchestrator.getPresentation().key,
  );

  // 失败后不会自己连环重试。
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(applies, 1);

  // 店员点「重试」：再下一次，仍失败。
  orchestrator.retryBackgroundDownload();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(applies, 2);
  assert.equal(orchestrator.getBackgroundDownload().state, "failed");

  // 回到前台刷新时自动再试，这次成功。
  succeed = true;
  await orchestrator.refreshOnForeground();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(applies, 3);
  assert.equal(orchestrator.getPresentation().phase, "restart-pending");

  // 另一路：目标被撤回后，旧的失败不再显示。
  const otaWithdrawn = new FakeOta(otaOptional);
  otaWithdrawn.onApply = async () => ({
    state: "unavailable",
    reason: "not-available",
  });
  const withdrawn = new AppUpdateOrchestrator({
    installedVersion: "1.0.0",
    native: new FakeNative(nativeEnabled),
    ota: otaWithdrawn,
    ...transitionDependencies(),
    safety: { getSafetySnapshot: () => safeSnapshot() },
    backgroundDownload: {},
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(withdrawn.getBackgroundDownload().state, "failed");
  otaWithdrawn.setPolicy(POS_IPAD_OTA_NONE_POLICY);
  assert.equal(withdrawn.getBackgroundDownload().state, "idle");
});

test("iPad（未启用后台下载）：发现 OTA 不会自动下载，仍等店员点「安装更新」", async () => {
  const ota = new FakeOta(otaOptional);
  let applies = 0;
  ota.onApply = async () => {
    applies += 1;
    return { state: "downloaded", reason: null };
  };
  const orchestrator = new AppUpdateOrchestrator({
    installedVersion: "1.0.0",
    native: new FakeNative(nativeEnabled),
    ota,
    ...transitionDependencies(),
    safety: { getSafetySnapshot: () => safeSnapshot() },
  });

  await orchestrator.refreshOnStartup();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(orchestrator.isBackgroundDownloadEnabled(), false);
  assert.equal(applies, 0);
  assert.equal(orchestrator.getPresentation().phase, "prompt");
  orchestrator.retryBackgroundDownload();
  assert.equal(applies, 0);
  assert.equal(orchestrator.getBackgroundDownload().state, "idle");
});

class FakeNative {
  public refreshes = 0;
  public timerRefreshes = 0;
  /** 刷新结果来源：remote = 远端成功；memory / cache / unchecked = 没连上。 */
  public source = "remote";
  private readonly listeners = new Set<(gate: NewTransactionGate) => void>();

  public constructor(private policy: PosIpadUpdatePolicy | null) {}

  public getPolicy() {
    return this.policy;
  }

  public getGate(): NewTransactionGate {
    return deriveNewTransactionGate(this.policy);
  }

  public subscribe(listener: (gate: NewTransactionGate) => void) {
    this.listeners.add(listener);
    listener(this.getGate());
    return () => this.listeners.delete(listener);
  }

  public async refreshOnStartup() {
    this.refreshes += 1;
    return { source: this.source };
  }

  public async refreshOnForeground() {
    this.refreshes += 1;
    return { source: this.source };
  }

  public async refreshOnNetworkAvailable() {
    this.refreshes += 1;
    return { source: this.source };
  }

  public async refreshOnTimer() {
    this.refreshes += 1;
    this.timerRefreshes += 1;
    return { source: this.source };
  }

  public setPolicy(policy: PosIpadUpdatePolicy | null): void {
    this.policy = policy;
    for (const listener of this.listeners) listener(this.getGate());
  }
}

class FakeOta {
  public refreshes = 0;
  public timerRefreshes = 0;
  public source = "remote";
  public onApply:
    | ((
        policy: PosIpadOtaUpdatePolicy,
        beforeDownload: () =>
          | true
          | "selection-changed"
          | "restart-unsafe"
          | Promise<
              true | "selection-changed" | "restart-unsafe"
            >,
      ) => Promise<
        | { state: "downloaded"; reason: null }
        | { state: "unavailable"; reason: "not-available" }
        | {
            state: "rejected";
            reason: "selection-changed" | "restart-unsafe";
          }
      >)
    | null = null;
  private readonly listeners =
    new Set<(policy: PosIpadOtaUpdatePolicy | null) => void>();

  public constructor(private policy: PosIpadOtaUpdatePolicy | null) {}

  public getPolicy() {
    return this.policy;
  }

  public subscribe(listener: (policy: PosIpadOtaUpdatePolicy | null) => void) {
    this.listeners.add(listener);
    listener(this.policy);
    return () => this.listeners.delete(listener);
  }

  public async refreshOnStartup() {
    this.refreshes += 1;
    return { source: this.source };
  }

  public async refreshOnForeground() {
    this.refreshes += 1;
    return { source: this.source };
  }

  public async refreshOnNetworkAvailable() {
    this.refreshes += 1;
    return { source: this.source };
  }

  public async refreshOnTimer() {
    this.refreshes += 1;
    this.timerRefreshes += 1;
    return { source: this.source };
  }

  public async apply(
    policy: PosIpadOtaUpdatePolicy,
    beforeDownload: () =>
      | true
      | "selection-changed"
      | "restart-unsafe"
      | Promise<true | "selection-changed" | "restart-unsafe">,
  ) {
    if (this.onApply) return this.onApply(policy, beforeDownload);
    return { state: "unavailable" as const, reason: "not-available" as const };
  }

  public setPolicy(policy: PosIpadOtaUpdatePolicy | null): void {
    this.policy = policy;
    for (const listener of this.listeners) listener(policy);
  }
}

function transitionDependencies(): Readonly<{
  transition: UpdateTransitionLeaseCoordinator;
  appStore: Readonly<{ open(url: string): Promise<void> }>;
}> {
  return {
    transition: configuredTransition(),
    appStore: {
      async open() {},
    },
  };
}

function configuredTransition(): UpdateTransitionLeaseCoordinator {
  const transition = new UpdateTransitionLeaseCoordinator();
  transition.bindTransitionBarrier((operation) => operation());
  return transition;
}

function safeSnapshot() {
  return {
    hasActiveCart: false,
    hasUnresolvedPayment: false,
    hasPendingDurableWrite: false,
    hasRecoveryRequired: false,
    hasCatalogRefreshInFlight: false,
    hasSyncOrAuditInFlight: false,
    hasFulfilmentInFlight: false,
  } as const;
}

function deferred<T>(): Readonly<{
  promise: Promise<T>;
  resolve(value: T | PromiseLike<T>): void;
}> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((accept) => {
    resolve = accept;
  });
  return { promise, resolve };
}

test("定时后台检查：距上次成功刷新不足间隔就跳过；任一边没连上返回 stale 且不刷新节流起点", async () => {
  const MINUTE = 60 * 1_000;
  const native = new FakeNative(nativeEnabled);
  const ota = new FakeOta(POS_IPAD_OTA_NONE_POLICY);
  let now = 0;
  const orchestrator = new AppUpdateOrchestrator({
    installedVersion: "1.0.0",
    native,
    ota,
    ...transitionDependencies(),
    safety: { getSafetySnapshot: () => safeSnapshot() },
    now: () => now,
  });

  assert.equal(await orchestrator.refreshOnTimer(30 * MINUTE), "refreshed");
  assert.equal(native.timerRefreshes, 1);
  assert.equal(ota.timerRefreshes, 1);

  now = 10 * MINUTE;
  assert.equal(await orchestrator.refreshOnTimer(30 * MINUTE), "fresh");
  assert.equal(native.timerRefreshes, 1);

  now = 30 * MINUTE;
  assert.equal(await orchestrator.refreshOnTimer(30 * MINUTE), "refreshed");

  // 回前台刚查过：定时器不再重复查。
  now = 40 * MINUTE;
  await orchestrator.refreshOnForeground();
  now = 60 * MINUTE;
  assert.equal(await orchestrator.refreshOnTimer(30 * MINUTE), "fresh");
  assert.equal(native.timerRefreshes, 2);

  ota.source = "memory";
  now = 75 * MINUTE;
  assert.equal(await orchestrator.refreshOnTimer(30 * MINUTE), "stale");
  now = 76 * MINUTE;
  assert.equal(await orchestrator.refreshOnTimer(30 * MINUTE), "stale");
  assert.equal(ota.timerRefreshes, 4);

  // 本包不检查 OTA（disabled）也算拿到了最新策略。
  ota.source = "disabled";
  now = 77 * MINUTE;
  assert.equal(await orchestrator.refreshOnTimer(30 * MINUTE), "refreshed");
});

test("安卓强制安装 APK：新包就绪时关闭新交易门禁（可继续恢复），解除后重新开放；读取故障时不封门", async () => {
  let enforced = false;
  let broken = false;
  const apkListeners = new Set<() => void>();
  const orchestrator = new AppUpdateOrchestrator({
    installedVersion: "1.0.0",
    native: new FakeNative(nativeEnabled),
    ota: new FakeOta(POS_IPAD_OTA_NONE_POLICY),
    ...transitionDependencies(),
    safety: { getSafetySnapshot: () => safeSnapshot() },
    apkRequirement: {
      isInstallEnforced: () => {
        if (broken) throw new Error("apk state unavailable");
        return enforced;
      },
      subscribe: (listener) => {
        apkListeners.add(listener);
        return () => apkListeners.delete(listener);
      },
    },
  });
  await orchestrator.refreshOnStartup();
  const gates: NewTransactionGate[] = [];
  orchestrator.subscribe((gate) => gates.push(gate));
  assert.equal(orchestrator.getGate().canStartNewTransaction, true);

  const push = () => {
    for (const listener of apkListeners) listener();
  };
  enforced = true;
  push();
  assert.deepEqual(orchestrator.getGate(), {
    state: "force-update",
    canStartNewTransaction: false,
    canContinueRecovery: true,
  });
  const notifiedAfterEnforce = gates.length;
  // 下载进度等无关变化：门禁没变就不重复通知收银页。
  push();
  assert.equal(gates.length, notifiedAfterEnforce);

  enforced = false;
  push();
  assert.equal(orchestrator.getGate().canStartNewTransaction, true);

  broken = true;
  push();
  assert.equal(orchestrator.getGate().canStartNewTransaction, true);

  orchestrator.dispose();
  assert.equal(apkListeners.size, 0);
});

const flush = () => new Promise((resolve) => setImmediate(resolve));

/** 强制 OTA 场景：可切换安全状态、可控时钟与推迟节拍。 */
function requiredOtaHarness(
  options: Readonly<{ android: boolean; ota?: FakeOta }>,
) {
  const MINUTE = 60 * 1_000;
  const state = {
    now: 1_000 * MINUTE,
    snapshot: safeSnapshot() as AppUpdateRestartSafetySnapshot,
    ticks: new Set<() => void>(),
  };
  const ota = options.ota ?? new FakeOta(otaRequired);
  const native = new FakeNative(nativeEnabled);
  const transition = configuredTransition();
  const orchestrator = new AppUpdateOrchestrator({
    installedVersion: "1.0.0",
    native,
    ota,
    transition,
    appStore: { async open() {} },
    safety: { getSafetySnapshot: () => state.snapshot },
    restart: { isAvailable: () => true, reload: async () => undefined },
    reloadWatchdogMs: 5,
    ...(options.android ? { backgroundDownload: {} } : {}),
    now: () => state.now,
    setInterval: (callback) => {
      state.ticks.add(callback);
      return callback;
    },
    clearInterval: (handle) => {
      state.ticks.delete(handle as () => void);
    },
  });
  return {
    MINUTE,
    native,
    orchestrator,
    ota,
    state,
    transition,
    tick() {
      for (const callback of [...state.ticks]) callback();
    },
  };
}

test("安卓强制 OTA：交易中途下载完不盖住当前交易，收完才整页要求重启，且能真的重启", async () => {
  const { orchestrator, ota, state } = requiredOtaHarness({
    android: true,
    ota: new FakeOta(null),
  });
  state.snapshot = { ...safeSnapshot(), hasActiveCart: true };
  let applies = 0;
  ota.onApply = async (_policy, beforeDownload) => {
    applies += 1;
    assert.equal(await beforeDownload(), true);
    return { state: "downloaded", reason: null };
  };
  ota.setPolicy(otaRequired);
  await flush();
  await orchestrator.refreshSafety();

  // 车里还有商品：新单已停，但不整页盖住，店员能把这单收完。
  assert.equal(applies, 1);
  assert.equal(orchestrator.getPresentation().phase, "waiting-for-safe");
  assert.equal(orchestrator.getPresentation().blocking, false);
  assert.equal(orchestrator.getGate().canStartNewTransaction, false);

  // 等待期间反复刷新不会把已下载好的目标再下一遍。
  await orchestrator.refreshOnForeground();
  await flush();
  assert.equal(applies, 1);
  assert.deepEqual(await orchestrator.performSelectedUpdate(), {
    action: "ota",
    result: { state: "downloaded", reason: null },
  });
  assert.equal(applies, 1);

  state.snapshot = safeSnapshot();
  await orchestrator.refreshSafety();
  assert.equal(orchestrator.getPresentation().phase, "restart-pending");
  assert.equal(orchestrator.getPresentation().blocking, true);
  // 走到 reload（测试里进程不会被替换，由看门狗超时抛出），说明没有再被「车里有商品」拒绝。
  await assert.rejects(
    orchestrator.restartToApplyDownloadedUpdate(),
    (error: unknown) =>
      (error as Error & { code?: string }).code === "APP_UPDATE_RELOAD_TIMEOUT",
  );
  orchestrator.dispose();
});

test("强制 OTA 推迟：30 分钟内照常收银，到点等当前单收完再弹，最多 3 次", async () => {
  for (const android of [true, false]) {
    const { MINUTE, orchestrator, ota, state, tick } = requiredOtaHarness({
      android,
    });
    ota.onApply = async () => ({ state: "downloaded", reason: null });
    await orchestrator.refreshOnStartup();
    await flush();
    await orchestrator.refreshSafety();
    const key = orchestrator.getPresentation().key;
    assert.equal(orchestrator.getPresentation().blocking, true);

    for (const left of [3, 2, 1]) {
      assert.equal(orchestrator.getPresentation().postponesLeft, left);
      assert.equal(orchestrator.postponeRequiredUpdate(), true);
      // 推迟期内等同可选更新：门禁打开、不整页阻断；key 不变，界面才记得「刚推迟过」。
      const postponed = orchestrator.getPresentation();
      assert.equal(postponed.requirement, "optional");
      assert.equal(postponed.blocking, false);
      assert.equal(postponed.key, key);
      assert.equal(orchestrator.getGate().canStartNewTransaction, true);
      assert.equal(orchestrator.postponeRequiredUpdate(), false);

      // 没到点：节拍和策略刷新都不会提前恢复强制。
      state.now += 29 * MINUTE;
      tick();
      await orchestrator.refreshOnForeground();
      assert.equal(orchestrator.getGate().canStartNewTransaction, true);

      // 到点时正好在收银：只停下一单，不能沿用推迟前「已安全」的判定直接盖住当前单。
      state.snapshot = { ...safeSnapshot(), hasActiveCart: true };
      state.now += MINUTE;
      tick();
      assert.equal(orchestrator.getPresentation().phase, "waiting-for-safe");
      assert.equal(orchestrator.getPresentation().blocking, false);
      assert.equal(orchestrator.getGate().canStartNewTransaction, false);
      assert.equal(state.ticks.size, 0);

      state.snapshot = safeSnapshot();
      await orchestrator.refreshSafety();
      assert.equal(orchestrator.getPresentation().blocking, true);
    }

    assert.equal(orchestrator.getPresentation().postponesLeft, 0);
    assert.equal(orchestrator.postponeRequiredUpdate(), false);
    assert.equal(orchestrator.getGate().canStartNewTransaction, false);

    // 后台改投新目标：重新计算次数。
    ota.setPolicy(
      Object.freeze({ ...otaRequired, policyVersion: "policy-next" }),
    );
    assert.equal(orchestrator.getPresentation().postponesLeft, 3);
    orchestrator.dispose();
  }
});

test("强制 OTA 推迟：时钟回拨视为推迟结束；关闭运行时停掉计时；安装 / 重启过程中不能推迟", async () => {
  const { MINUTE, orchestrator, state, tick, transition } = requiredOtaHarness({
    android: false,
  });
  await orchestrator.refreshSafety();
  await transition.runTransition(async () => {
    assert.equal(orchestrator.postponeRequiredUpdate(), false);
  });
  assert.equal(orchestrator.postponeRequiredUpdate(), true);
  state.now -= 5 * MINUTE;
  tick();
  assert.equal(orchestrator.getPresentation().requirement, "required");

  assert.equal(orchestrator.postponeRequiredUpdate(), true);
  assert.equal(state.ticks.size, 1);
  orchestrator.dispose();
  assert.equal(state.ticks.size, 0);
});

test("安卓强制 OTA 下载失败：先放行收银；重试期间不再停单，下载成功后才重新强制", async () => {
  const { orchestrator, ota } = requiredOtaHarness({
    android: true,
    ota: new FakeOta(null),
  });
  const attempts = [
    deferred<{ state: "unavailable"; reason: "not-available" }>(),
    deferred<{ state: "downloaded"; reason: null }>(),
  ] as const;
  let applies = 0;
  ota.onApply = async () => attempts[applies++]!.promise;
  ota.setPolicy(otaRequired);
  await flush();
  // 首次下载还没有结果：和原来一样先停新单。
  assert.equal(orchestrator.getGate().canStartNewTransaction, false);

  attempts[0].resolve({ state: "unavailable", reason: "not-available" });
  await flush();
  assert.equal(orchestrator.getBackgroundDownload().state, "failed");
  assert.equal(orchestrator.getPresentation().requirement, "optional");
  assert.equal(orchestrator.getGate().canStartNewTransaction, true);

  // 下一次刷新自动重试：下载期间保持放行，不来回停单。
  await orchestrator.refreshOnForeground();
  assert.equal(applies, 2);
  assert.equal(orchestrator.getBackgroundDownload().state, "downloading");
  assert.equal(orchestrator.getGate().canStartNewTransaction, true);

  attempts[1].resolve({ state: "downloaded", reason: null });
  await flush();
  assert.equal(orchestrator.getPresentation().requirement, "required");
  assert.equal(orchestrator.getGate().canStartNewTransaction, false);
  await orchestrator.refreshSafety();
  assert.equal(orchestrator.getPresentation().phase, "restart-pending");
  orchestrator.dispose();
});

test("iPad 强制 OTA 安装失败：先放行收银；下次成功连上后台再要求；因交易不安全被拒不算失败", async () => {
  const { orchestrator, ota } = requiredOtaHarness({ android: false });
  await orchestrator.refreshOnStartup();
  assert.equal(orchestrator.getPresentation().phase, "blocking");

  ota.onApply = async () => ({ state: "rejected", reason: "restart-unsafe" });
  await orchestrator.performSelectedUpdate();
  assert.equal(orchestrator.getPresentation().requirement, "required");

  ota.onApply = async () => ({ state: "unavailable", reason: "not-available" });
  await orchestrator.performSelectedUpdate();
  assert.equal(orchestrator.getPresentation().requirement, "optional");
  assert.equal(orchestrator.getGate().canStartNewTransaction, true);

  // 还是连不上后台：继续放行。
  ota.source = "memory";
  await orchestrator.refreshOnForeground();
  assert.equal(orchestrator.getGate().canStartNewTransaction, true);

  ota.source = "remote";
  await orchestrator.refreshOnForeground();
  assert.equal(orchestrator.getPresentation().phase, "blocking");
  assert.equal(orchestrator.getGate().canStartNewTransaction, false);

  // 安装过程直接抛错同样放行，错误照常抛给界面。
  ota.onApply = async () => {
    throw new Error("native updates failed");
  };
  await assert.rejects(
    orchestrator.performSelectedUpdate(),
    /native updates failed/u,
  );
  assert.equal(orchestrator.getGate().canStartNewTransaction, true);
  orchestrator.dispose();
});

test("强制 OTA：本机有付款 / 退货待恢复而更新不了时放行新单，恢复完再停单要求更新", async () => {
  const { orchestrator, state } = requiredOtaHarness({ android: false });
  const blockers: readonly Partial<AppUpdateRestartSafetySnapshot>[] = [
    { hasUnresolvedPayment: true },
    { hasRecoveryRequired: true },
  ];
  for (const blocker of blockers) {
    state.snapshot = { ...safeSnapshot(), ...blocker };
    await orchestrator.refreshSafety();
    assert.equal(orchestrator.getPresentation().phase, "waiting-for-safe");
    assert.equal(orchestrator.getGate().canStartNewTransaction, true);
  }

  // 打印小票、上传订单这类几秒就过的忙碌不放行，否则连续收银时永远停不下来。
  const transient: readonly Partial<AppUpdateRestartSafetySnapshot>[] = [
    { hasActiveCart: true },
    { hasFulfilmentInFlight: true },
    { hasSyncOrAuditInFlight: true },
    { hasPendingDurableWrite: true },
    { hasCatalogRefreshInFlight: true },
  ];
  for (const blocker of transient) {
    state.snapshot = { ...safeSnapshot(), ...blocker };
    await orchestrator.refreshSafety();
    assert.equal(orchestrator.getGate().canStartNewTransaction, false);
  }

  state.snapshot = safeSnapshot();
  await orchestrator.refreshSafety();
  assert.equal(orchestrator.getPresentation().phase, "blocking");
  orchestrator.dispose();
});

test("强制 OTA 的推迟不影响 App Store 强制更新", async () => {
  const { native, orchestrator } = requiredOtaHarness({ android: false });
  await orchestrator.refreshSafety();
  assert.equal(orchestrator.postponeRequiredUpdate(), true);
  native.setPolicy(nativeRequired);
  assert.equal(orchestrator.getPresentation().kind, "native");
  assert.equal(orchestrator.getPresentation().requirement, "required");
  assert.equal(orchestrator.getPresentation().postponesLeft, undefined);
  assert.equal(orchestrator.postponeRequiredUpdate(), false);
  assert.equal(orchestrator.getGate().canStartNewTransaction, false);
  orchestrator.dispose();
});

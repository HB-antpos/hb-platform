import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { derivePendingWorkBlockers } from "@hb/pos-domain";

import type {
  SettingsDangerousConfirmation,
  SettingsPendingDataSnapshot,
} from "../../features/settings/settings-presenter";

import {
  ProductionSettingsControl,
  type ProductionSettingsControlDependencies,
} from "./production-settings-control";

import type { AuditEventDraft, AuditScope } from "@/core/contracts";
import type { SettingsSystemAuditPort } from "@/features/settings/settings-system-audit";

const CLEAR: SettingsPendingDataSnapshot = {
  hasActiveCart: false,
  hasFulfilmentInFlight: false,
  hasSyncOrAuditInFlight: false,
  paymentConfigurationSensitiveOrderCount: 0,
  pendingDurableWriteCount: 0,
  pendingReturnCount: 0,
  pendingSaleCount: 0,
  unresolvedPaymentCount: 0,
};

const DEVICE_ACTIVATION_CODE =
  "HBDEV1-0123456789ABCDEFGHJKMNPQRS-STVWXYZ0123456789ABCDEFGHJ";

test("支付方式在全局保护内保存；提交后页面取消不伪报失败，也不依赖重启", async () => {
  const events: string[] = [];
  const controller = new AbortController();
  const subject = new ProductionSettingsControl(deps({
    pendingData: { read: async () => CLEAR },
    paymentConfigurationTransition: { run: async (operation) => {
      events.push("enter");
      try { return await operation(); } finally { events.push("exit"); }
    } },
    paymentMethods: { save: async (value) => {
      assert.deepEqual(value, { useManualCard: true, giftCardEnabled: false });
      events.push("save");
      controller.abort();
    } },
    runtimeReload: { reload: async () => { throw new Error("must not reload"); } },
  }));
  await subject.savePaymentMethods({ useManualCard: true, giftCardEnabled: false }, controller.signal, () => events.push("lease"));
  assert.deepEqual(events, ["enter", "lease", "lease", "save", "exit"]);
});

test("支付方式保存复核未决数据与等待期间会话，任何失败都不写设置", async () => {
  for (const pending of [{ ...CLEAR, hasActiveCart: true }, { ...CLEAR, unresolvedPaymentCount: 1 }, { ...CLEAR, paymentConfigurationSensitiveOrderCount: 1 }]) {
    let saves = 0;
    const subject = new ProductionSettingsControl(deps({
      pendingData: { read: async () => pending },
      paymentMethods: { save: async () => { saves++; } },
    }));
    await assert.rejects(subject.savePaymentMethods({ useManualCard: true, giftCardEnabled: true }, new AbortController().signal), /PAYMENT_METHOD_SETTINGS_BLOCKED/);
    assert.equal(saves, 0);
  }
  let active = true;
  let saves = 0;
  const subject = new ProductionSettingsControl(deps({
    pendingData: { read: async () => { active = false; return CLEAR; } },
    paymentMethods: { save: async () => { saves++; } },
  }));
  await assert.rejects(subject.savePaymentMethods({ useManualCard: true, giftCardEnabled: true }, new AbortController().signal, () => {
    if (!active) throw new Error("SESSION_REPLACED");
  }), /SESSION_REPLACED/);
  assert.equal(saves, 0);
});

test("Square 直连开关和支付方式用同一套保护：封门内保存，有未决支付或换了收银员都不写", async () => {
  const events: string[] = [];
  const allowed = new ProductionSettingsControl(deps({
    pendingData: { read: async () => CLEAR },
    paymentConfigurationTransition: { run: async (operation) => {
      events.push("enter");
      try { return await operation(); } finally { events.push("exit"); }
    } },
    squareDirectSwitch: { save: async (enabled) => { events.push(`save:${String(enabled)}`); } },
  }));
  await allowed.setSquareDirectEnabled(true, new AbortController().signal, () => events.push("lease"));
  assert.deepEqual(events, ["enter", "lease", "lease", "save:true", "exit"]);

  let saves = 0;
  const squareDirectSwitch = { save: async () => { saves++; } };
  for (const pending of [{ ...CLEAR, hasActiveCart: true }, { ...CLEAR, unresolvedPaymentCount: 1 }]) {
    const blocked = new ProductionSettingsControl(deps({ pendingData: { read: async () => pending }, squareDirectSwitch }));
    await assert.rejects(blocked.setSquareDirectEnabled(false, new AbortController().signal), /PAYMENT_METHOD_SETTINGS_BLOCKED/);
  }
  let active = true;
  const replaced = new ProductionSettingsControl(deps({
    pendingData: { read: async () => { active = false; return CLEAR; } },
    squareDirectSwitch,
  }));
  await assert.rejects(replaced.setSquareDirectEnabled(true, new AbortController().signal, () => {
    if (!active) throw new Error("SESSION_REPLACED");
  }), /SESSION_REPLACED/);
  assert.equal(saves, 0);

  const unavailable = new ProductionSettingsControl(deps({ pendingData: { read: async () => CLEAR } }));
  await assert.rejects(unavailable.setSquareDirectEnabled(true, new AbortController().signal), /PAYMENT_METHOD_SETTINGS_UNAVAILABLE/);
});

function pendingBlocked(pending: SettingsPendingDataSnapshot) {
  return {
    status: "blocked" as const,
    reason: "pending-local-data" as const,
    blockers: derivePendingWorkBlockers(pending),
  };
}

test("测试 API 连接只探测候选 health，不保存、不重载", async () => {
  const events: string[] = [];
  const subject = new ProductionSettingsControl(
    deps({
      apiConfiguration: {
        probe: async (url: string) => {
          events.push(`probe:${url}`);
          return true;
        },
        save: async (url: string) => {
          events.push(`save:${url}`);
        },
      },
      runtimeReload: {
        reload: async () => {
          events.push("reload");
        },
      },
    }),
  );

  assert.equal(
    await subject.testApiAddress(
      "http://localhost:5159",
      new AbortController().signal,
    ),
    true,
  );
  assert.deepEqual(events, [
    "probe:http://localhost:5159/api/v1/health",
  ]);
});

test("API 切换先探测候选 health；失败不保存，成功只保存规范地址", async () => {
  const events: string[] = [];
  let reachable = false;
  const subject = new ProductionSettingsControl(
    deps({
      pendingData: { read: async () => CLEAR },
      apiConfiguration: {
        probe: async (url: string) => {
          events.push(`probe:${url}`);
          return reachable;
        },
        save: async (url: string) => {
          events.push(`save:${url}`);
        },
      },
      runtimeReload: {
        reload: async () => {
          events.push("reload");
        },
      },
    }),
  );

  const blocked = await subject.executeDangerousAction(
    {
      kind: "change-api-address",
      apiBaseUrl: "https://next.example.test/pos",
    },
    new AbortController().signal,
  );
  assert.deepEqual(blocked, {
    status: "blocked",
    reason: "candidate-unreachable",
  });
  assert.deepEqual(events, [
    "probe:https://next.example.test/pos/api/v1/health",
  ]);

  reachable = true;
  const completed = await subject.executeDangerousAction(
    {
      kind: "change-api-address",
      apiBaseUrl: "https://next.example.test/pos",
    },
    new AbortController().signal,
  );
  assert.equal(completed.status, "completed");
  assert.deepEqual(events.slice(-2), [
    "save:https://next.example.test/pos",
    "reload",
  ]);
});

test("API 切换缺少分区门闩或恢复风险读取能力时 fail closed 且零写入", async () => {
  const events: string[] = [];
  const base = deps({
    pendingData: {
      read: async () => {
        events.push("pending");
        return CLEAR;
      },
    },
    runtimeReload: {
      reload: async () => {
        events.push("reload");
      },
    },
  });
  const apiConfiguration = {
    probe: async () => {
      events.push("probe");
      return true;
    },
    save: async () => {
      events.push("save");
    },
  };
  const action = {
    kind: "change-api-address" as const,
    apiBaseUrl: "https://next.example.test/pos",
  };

  const withoutSwitchGuard = new ProductionSettingsControl({
    ...base,
    apiConfiguration,
  });
  assert.deepEqual(
    await withoutSwitchGuard.executeDangerousAction(
      action,
      new AbortController().signal,
    ),
    { status: "blocked", reason: "safety-check-failed" },
  );

  const withoutRecoveryReader = new ProductionSettingsControl({
    ...base,
    apiConfiguration: {
      ...apiConfiguration,
      runSwitchGuarded: async (operation) => ({
        blocked: false as const,
        value: await operation(),
      }),
    },
    device: {
      reregister: async () => undefined,
      resetRegistration: async () => "completed" as const,
    },
  });
  assert.deepEqual(
    await withoutRecoveryReader.executeDangerousAction(
      action,
      new AbortController().signal,
    ),
    { status: "blocked", reason: "safety-check-failed" },
  );

  const unreadableRecoveryState = new ProductionSettingsControl(
    deps({
      apiConfiguration: {
        ...apiConfiguration,
      },
      device: {
        reregister: async () => undefined,
        resetRegistration: async () => "completed" as const,
        hasRegistrationRecoveryRisk: async () => {
          throw new Error("secure store unavailable");
        },
      },
    }),
  );
  assert.deepEqual(
    await unreadableRecoveryState.executeDangerousAction(
      action,
      new AbortController().signal,
    ),
    { status: "blocked", reason: "safety-check-failed" },
  );
  assert.deepEqual(events, []);
});

test("目录刷新中 API 切换与目录重置均 fail closed，控制面透传共享状态订阅", async () => {
  const events: string[] = [];
  let refreshState: ReturnType<
    ProductionSettingsControl["getCatalogRefreshState"]
  > = { kind: "idle" };
  const listeners = new Set<() => void>();
  const subject = new ProductionSettingsControl(
    deps({
      pendingData: {
        read: async () => {
          events.push("pending");
          return CLEAR;
        },
      },
      apiConfiguration: {
        probe: async () => {
          events.push("probe");
          return true;
        },
        save: async () => {
          events.push("save");
        },
      },
      catalog: {
        getRefreshState: () => refreshState,
        subscribeRefresh: (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        runExclusive: (operation) => operation(),
        download: async () => {
          throw new Error("not implemented");
        },
        reset: async () => {
          events.push("reset");
          return {
            snapshotId: null,
            itemCount: 0,
            activatedAt: null,
          };
        },
      },
    }),
  );
  let notifications = 0;
  const unsubscribe = subject.subscribeCatalogRefresh(() => {
    notifications += 1;
  });
  refreshState = {
    kind: "running",
    storeCode: "S1",
    progress: {
      currentStep: "prepare",
      overallPercent: 0,
      elapsedMilliseconds: 12_000,
      steps: [
        { step: "prepare", percent: 0 },
        { step: "products", percent: 0 },
        { step: "promotions", percent: 0 },
        { step: "activate", percent: 0 },
      ],
    },
  };
  for (const listener of listeners) listener();

  assert.equal(subject.getCatalogRefreshState().kind, "running");
  assert.equal(notifications, 1);
  assert.deepEqual(
    await subject.executeDangerousAction(
      {
        kind: "change-api-address",
        apiBaseUrl: "https://next.example.test/pos",
      },
      new AbortController().signal,
    ),
    { status: "blocked", reason: "safety-check-failed" },
  );
  assert.deepEqual(
    await subject.executeDangerousAction(
      { kind: "reset-catalog" },
      new AbortController().signal,
    ),
    { status: "blocked", reason: "safety-check-failed" },
  );
  assert.deepEqual(events, []);

  unsubscribe();
  assert.equal(listeners.size, 0);
});

test("安全检查期间目录刷新启动时，API 保存与目录重置仍不会穿过竞态窗口", async () => {
  let refreshRunning = false;
  const events: string[] = [];
  const subject = new ProductionSettingsControl(
    deps({
      pendingData: {
        read: async () => {
          events.push("pending");
          return CLEAR;
        },
      },
      catalog: {
        getRefreshState: () =>
          refreshRunning
            ? {
                kind: "running",
                storeCode: "S1",
                progress: {
                  currentStep: "prepare",
                  overallPercent: 0,
                  elapsedMilliseconds: 1_000,
                  steps: [
                    { step: "prepare", percent: 0 },
                    { step: "products", percent: 0 },
                    { step: "promotions", percent: 0 },
                    { step: "activate", percent: 0 },
                  ],
                },
              }
            : { kind: "idle" },
        subscribeRefresh: () => () => undefined,
        runExclusive: (operation) => operation(),
        download: async () => {
          throw new Error("not implemented");
        },
        reset: async () => {
          events.push("reset");
          return {
            snapshotId: null,
            itemCount: 0,
            activatedAt: null,
          };
        },
      },
      apiConfiguration: {
        probe: async () => {
          events.push("probe");
          refreshRunning = true;
          return true;
        },
        save: async () => {
          events.push("save");
        },
      },
      runtimeReload: {
        reload: async () => {
          events.push("reload");
        },
      },
    }),
  );

  assert.deepEqual(
    await subject.executeDangerousAction(
      {
        kind: "change-api-address",
        apiBaseUrl: "https://next.example.test/pos",
      },
      new AbortController().signal,
    ),
    { status: "blocked", reason: "safety-check-failed" },
  );
  assert.deepEqual(events, ["pending", "probe"]);

  refreshRunning = false;
  events.length = 0;
  const subjectReset = new ProductionSettingsControl(
    deps({
      pendingData: {
        read: async () => {
          events.push("pending");
          refreshRunning = true;
          return CLEAR;
        },
      },
      catalog: {
        getRefreshState: () =>
          refreshRunning
            ? {
                kind: "running",
                storeCode: "S1",
                progress: {
                  currentStep: "prepare",
                  overallPercent: 0,
                  elapsedMilliseconds: 1_000,
                  steps: [
                    { step: "prepare", percent: 0 },
                    { step: "products", percent: 0 },
                    { step: "promotions", percent: 0 },
                    { step: "activate", percent: 0 },
                  ],
                },
              }
            : { kind: "idle" },
        subscribeRefresh: () => () => undefined,
        runExclusive: (operation) => operation(),
        download: async () => {
          throw new Error("not implemented");
        },
        reset: async () => {
          events.push("reset");
          return {
            snapshotId: null,
            itemCount: 0,
            activatedAt: null,
          };
        },
      },
    }),
  );
  assert.deepEqual(
    await subjectReset.executeDangerousAction(
      { kind: "reset-catalog" },
      new AbortController().signal,
    ),
    { status: "blocked", reason: "safety-check-failed" },
  );
  assert.deepEqual(events, ["pending"]);
});

test("任一活动购物车、未决支付或耐久队列都会原子阻断危险动作", async () => {
  let executed = false;
  const subject = new ProductionSettingsControl(
    deps({
      pendingData: {
        read: async () => ({
          ...CLEAR,
          unresolvedPaymentCount: 1,
        }),
      },
      device: {
        reregister: async () => {
          executed = true;
        },
        resetRegistration: async () => "completed",
      },
    }),
  );

  const result = await subject.executeDangerousAction(
    {
      kind: "reregister-device",
      activationCode: "S2",
      currentStoreCode: "S1",
      preview: {
        activationCode: "S2",
        storeCode: "S2",
        storeName: "Target store",
        deviceSystem: "iPadOS",
        expiresAtUtc: "2026-08-28T00:00:00.000Z",
      },
    },
    new AbortController().signal,
  );

  assert.deepEqual(result, {
    status: "blocked",
    reason: "pending-local-data",
    blockers: [
      { kind: "count", code: "unresolved-payments", count: 1 },
    ],
  });
  assert.equal(executed, false);
});

test("设备换店只读预检返回稳定脱敏 blocker，读取失败则 fail closed", async () => {
  let shouldFail = false;
  const pending = {
    ...CLEAR,
    hasActiveCart: true,
    pendingReturnCount: 2,
    pendingSaleCount: 3,
  };
  const subject = new ProductionSettingsControl(
    deps({
      pendingData: {
        read: async () => {
          if (shouldFail) throw new Error("database unavailable");
          return pending;
        },
      },
    }),
  );

  assert.deepEqual(
    await (
      subject as unknown as {
        preflightDeviceReregistration(
          signal: AbortSignal,
        ): Promise<unknown>;
      }
    ).preflightDeviceReregistration(new AbortController().signal),
    {
      status: "blocked",
      reason: "pending-local-data",
      blockers: [
        { kind: "in-progress", code: "active-cart" },
        { kind: "count", code: "pending-returns", count: 2 },
        { kind: "count", code: "pending-sales", count: 3 },
      ],
    },
  );

  shouldFail = true;
  assert.deepEqual(
    await (
      subject as unknown as {
        preflightDeviceReregistration(
          signal: AbortSignal,
        ): Promise<unknown>;
      }
    ).preflightDeviceReregistration(new AbortController().signal),
    { status: "blocked", reason: "safety-check-failed" },
  );
});

test("设备换店预检读取期间若目录刷新启动，不得短暂返回 ready", async () => {
  let refreshRunning = false;
  const subject = new ProductionSettingsControl(
    deps({
      pendingData: {
        read: async () => {
          refreshRunning = true;
          return CLEAR;
        },
      },
      catalog: {
        getRefreshState: () =>
          refreshRunning
            ? {
                kind: "running",
                storeCode: "S1",
                progress: {
                  currentStep: "prepare",
                  overallPercent: 0,
                  elapsedMilliseconds: 1,
                  steps: [
                    { step: "prepare", percent: 0 },
                    { step: "products", percent: 0 },
                    { step: "promotions", percent: 0 },
                    { step: "activate", percent: 0 },
                  ],
                },
              }
            : { kind: "idle" },
        subscribeRefresh: () => () => undefined,
        runExclusive: (operation) => operation(),
        download: async () => {
          throw new Error("not implemented");
        },
        reset: async () => {
          throw new Error("not implemented");
        },
      },
    }),
  );

  assert.deepEqual(
    await subject.preflightDeviceReregistration(
      new AbortController().signal,
    ),
    { status: "blocked", reason: "safety-check-failed" },
  );
});

test("设备换店预检先立即上传一轮，传完才读待处理快照", async () => {
  const events: string[] = [];
  let pending: SettingsPendingDataSnapshot = {
    ...CLEAR,
    pendingDurableWriteCount: 1,
  };
  const subject = new ProductionSettingsControl(
    deps({
      pendingUploads: {
        drain: async () => {
          events.push("drain:start");
          await Promise.resolve();
          // 上传成功后耐久写入清零。
          pending = CLEAR;
          events.push("drain:end");
        },
      },
      pendingData: {
        read: async () => {
          events.push("pending:read");
          return pending;
        },
      },
    }),
  );

  assert.deepEqual(
    await subject.preflightDeviceReregistration(new AbortController().signal),
    { status: "ready" },
  );
  assert.deepEqual(events, ["drain:start", "drain:end", "pending:read"]);
});

test("设备换店预检的上传失败或超时都不挡检查，快照如实反映剩余阻断", async () => {
  const pending: SettingsPendingDataSnapshot = {
    ...CLEAR,
    pendingDurableWriteCount: 1,
  };
  const failing = new ProductionSettingsControl(
    deps({
      pendingUploads: {
        drain: async () => {
          throw new Error("offline");
        },
      },
      pendingData: { read: async () => pending },
    }),
  );
  assert.deepEqual(
    await failing.preflightDeviceReregistration(new AbortController().signal),
    {
      status: "blocked",
      reason: "pending-local-data",
      blockers: [{ kind: "count", code: "pending-durable-writes", count: 1 }],
    },
  );

  const hanging = new ProductionSettingsControl(
    deps({
      pendingUploads: {
        drain: () => new Promise<never>(() => undefined),
        timeoutMs: 5,
      },
      pendingData: {
        read: async () => ({ ...pending, hasSyncOrAuditInFlight: true }),
      },
    }),
  );
  const result = await hanging.preflightDeviceReregistration(
    new AbortController().signal,
  );
  assert.equal(result.status, "blocked");

  // 页面取消：不再等上传，直接抛出取消。
  const controller = new AbortController();
  const aborted = new ProductionSettingsControl(
    deps({
      pendingUploads: { drain: () => new Promise<never>(() => undefined) },
      pendingData: { read: async () => CLEAR },
    }),
  );
  const preflight = aborted.preflightDeviceReregistration(controller.signal);
  controller.abort();
  await assert.rejects(preflight);
});

test("强行换店跳过全部本地阻断，审计记 ACTIVATION_REBIND_FORCED 与跳过明细", async () => {
  const log: string[] = [];
  const audit = systemAuditPort({ log });
  const pending: SettingsPendingDataSnapshot = {
    ...CLEAR,
    hasActiveCart: true,
    pendingSaleCount: 2,
    pendingDurableWriteCount: 1,
    unresolvedPaymentCount: 1,
  };
  const subject = new ProductionSettingsControl(
    deps({
      systemAudit: audit,
      pendingData: { read: async () => pending },
      device: {
        reregister: async (_request, _signal, onCredentialsCommitted) => {
          log.push("device:committed");
          onCredentialsCommitted();
        },
        resetRegistration: async () => "completed",
      },
      runtimeReload: {
        reload: async () => {
          log.push("reload");
        },
      },
    }),
  );

  // 不带 force：照旧被挡，不提交凭据。
  const blocked = await subject.executeDangerousAction(
    reregisterAction(),
    new AbortController().signal,
  );
  assert.equal(blocked.status, "blocked");
  // 只有被拒审计，没有提交凭据或重载。
  assert.deepEqual(log, ["audit:DEVICE_REREGISTER"]);
  log.length = 0;
  audit.appends.length = 0;

  const forced = await subject.executeDangerousAction(
    {
      ...reregisterAction(),
      force: { blockers: derivePendingWorkBlockers(pending) },
    },
    new AbortController().signal,
  );
  assert.deepEqual(forced, { status: "completed", kind: "reregister-device" });
  assert.deepEqual(log, ["device:committed", "audit:rebound", "reload"]);
  const event = onlyEvent(audit.appends);
  assertSystemAuditEnvelope(event, "DEVICE_REREGISTER");
  assert.equal(event.payload.reasonCode, "ACTIVATION_REBIND_FORCED");
  assert.equal(
    event.payload.safeMessage,
    "S1/IPAD-1 -> S2/IPAD-9; skipped=" +
      derivePendingWorkBlockers(pending)
        .map((blocker) =>
          blocker.kind === "count" ? `${blocker.code}:${blocker.count}` : blocker.code,
        )
        .join(","),
  );
  assert.match(String(event.payload.safeMessage), /pending-sales:2/u);
  assert.match(String(event.payload.safeMessage), /active-cart/u);
});

test("强行换店仍不跨过目录刷新中的安全阻断", async () => {
  let reregistered = false;
  const subject = new ProductionSettingsControl(
    deps({
      pendingData: { read: async () => ({ ...CLEAR, pendingSaleCount: 1 }) },
      catalog: {
        getRefreshState: () => ({
          kind: "running",
          storeCode: "S1",
          progress: {
            currentStep: "prepare",
            overallPercent: 0,
            elapsedMilliseconds: 1,
            steps: [
              { step: "prepare", percent: 0 },
              { step: "products", percent: 0 },
              { step: "promotions", percent: 0 },
              { step: "activate", percent: 0 },
            ],
          },
        }),
        subscribeRefresh: () => () => undefined,
        runExclusive: (operation) => operation(),
        download: async () => {
          throw new Error("not implemented");
        },
        reset: async () => {
          throw new Error("not implemented");
        },
      },
      device: {
        reregister: async () => {
          reregistered = true;
        },
        resetRegistration: async () => "completed",
      },
    }),
  );
  assert.deepEqual(
    await subject.executeDangerousAction(
      {
        ...reregisterAction(),
        force: {
          blockers: [{ kind: "count", code: "pending-sales", count: 1 }],
        },
      },
      new AbortController().signal,
    ),
    { status: "blocked", reason: "safety-check-failed" },
  );
  assert.equal(reregistered, false);
});

test("设备换店已在全局 transition 内时不重复申请目录锁，并在写入前重读 pending", async () => {
  const events: string[] = [];
  const subject = new ProductionSettingsControl(
    deps({
      pendingData: {
        read: async () => {
          events.push("pending:read");
          return CLEAR;
        },
      },
      catalog: {
        getRefreshState: () => ({ kind: "idle" }),
        subscribeRefresh: () => () => undefined,
        runExclusive: async () => {
          events.push("catalog:exclusive");
          throw new Error("reregister must not reacquire catalog lock");
        },
        download: async () => {
          throw new Error("not implemented");
        },
        reset: async () => {
          throw new Error("not implemented");
        },
      },
      device: {
        reregister: async (_request, _signal, onCredentialsCommitted) => {
          events.push("device:reregister");
          onCredentialsCommitted();
        },
        resetRegistration: async () => "completed",
      },
      runtimeReload: {
        reload: async () => {
          events.push("runtime:reload");
        },
      },
    }),
  );

  assert.deepEqual(
    await subject.executeDangerousAction(
      {
        kind: "reregister-device",
        activationCode: DEVICE_ACTIVATION_CODE,
        currentStoreCode: "S1",
        preview: {
          activationCode: DEVICE_ACTIVATION_CODE,
          storeCode: "S2",
          storeName: "Target store",
          deviceSystem: "iPadOS",
          expiresAtUtc: "2026-08-28T00:00:00.000Z",
        },
      },
      new AbortController().signal,
    ),
    { status: "completed", kind: "reregister-device" },
  );
  assert.deepEqual(events, [
    "pending:read",
    "device:reregister",
    "runtime:reload",
  ]);
});

test("换店凭据提交后 signal 中止仍进入不可重放的 terminal reload", async () => {
  const controller = new AbortController();
  const events: string[] = [];
  const subject = new ProductionSettingsControl(
    deps({
      pendingData: { read: async () => CLEAR },
      device: {
        reregister: async (_request, _signal, onCredentialsCommitted) => {
          events.push("device:committed");
          onCredentialsCommitted();
          controller.abort();
        },
        resetRegistration: async () => "completed",
      },
      runtimeReload: {
        reload: async (signal) => {
          events.push(`runtime:reload:${signal.aborted}`);
        },
      },
    }),
  );
  const action = {
    kind: "reregister-device" as const,
    activationCode: DEVICE_ACTIVATION_CODE,
    currentStoreCode: "S1",
    preview: {
      activationCode: DEVICE_ACTIVATION_CODE,
      storeCode: "S2",
      storeName: "Target store",
      deviceSystem: "iPadOS" as const,
      expiresAtUtc: "2026-08-28T00:00:00.000Z",
    },
  };

  assert.deepEqual(
    await subject.executeDangerousAction(action, controller.signal),
    { status: "completed", kind: "reregister-device" },
  );
  assert.deepEqual(events, [
    "device:committed",
    "runtime:reload:false",
  ]);

  const preAborted = new AbortController();
  preAborted.abort();
  const preCommitSubject = new ProductionSettingsControl(
    deps({
      pendingData: { read: async () => CLEAR },
      device: {
        reregister: async () => {
          events.push("unexpected-pre-commit");
        },
        resetRegistration: async () => "completed",
      },
    }),
  );
  await assert.rejects(
    () => preCommitSubject.executeDangerousAction(action, preAborted.signal),
    /abort/i,
  );
  assert.deepEqual(events, [
    "device:committed",
    "runtime:reload:false",
  ]);
});

test("换店凭据已提交但 reload 失败时保持 terminal fence 且禁止二次提交", async () => {
  let reregisterCalls = 0;
  let reloadCalls = 0;
  const committedNotifications: unknown[][] = [];
  let notifyReloadAttempted!: () => void;
  const reloadAttempted = new Promise<void>((resolve) => {
    notifyReloadAttempted = resolve;
  });
  const subject = new ProductionSettingsControl(
    deps({
      pendingData: { read: async () => CLEAR },
      device: {
        reregister: async (_request, _signal, onCredentialsCommitted) => {
          reregisterCalls += 1;
          onCredentialsCommitted();
          throw new Error("post-save cleanup failed");
        },
        resetRegistration: async () => "completed",
      },
      runtimeReload: {
        reload: async () => {
          reloadCalls += 1;
          notifyReloadAttempted();
          throw new Error("terminal reload failed");
        },
      },
    }),
  );
  const unsubscribe = subject.subscribeDeviceReregistrationCommitted(
    (...payload) => { committedNotifications.push(payload); },
  );
  const action = {
    kind: "reregister-device" as const,
    activationCode: DEVICE_ACTIVATION_CODE,
    currentStoreCode: "S1",
    preview: {
      activationCode: DEVICE_ACTIVATION_CODE,
      storeCode: "S2",
      storeName: "Target store",
      deviceSystem: "iPadOS" as const,
      expiresAtUtc: "2026-08-28T00:00:00.000Z",
    },
  };

  const expected = {
    status: "committed-reload-required" as const,
    kind: "reregister-device" as const,
  };
  let committedActionSettled = false;
  const committedAction = subject.executeDangerousAction(
    action,
    new AbortController().signal,
  );
  void committedAction.then(
    () => { committedActionSettled = true; },
    () => { committedActionSettled = true; },
  );
  await reloadAttempted;
  await new Promise<void>((resolve) => { setImmediate(resolve); });

  assert.equal(
    committedActionSettled,
    false,
    "凭据已提交后 reload 失败必须继续持有外层 transition",
  );
  assert.deepEqual(
    await (() => {
      const repeated = new AbortController();
      repeated.abort();
      return subject.executeDangerousAction(action, repeated.signal);
    })(),
    expected,
  );
  assert.equal(reregisterCalls, 1);
  assert.equal(reloadCalls, 1);
  assert.deepEqual(committedNotifications, [[]]);
  unsubscribe();
});

test("最终换店安全快照读取失败时返回 safety-check-failed 且零写入", async () => {
  let reregisterCalls = 0;
  const subject = new ProductionSettingsControl(
    deps({
      pendingData: {
        read: async () => {
          throw new Error("database unavailable");
        },
      },
      device: {
        reregister: async () => {
          reregisterCalls += 1;
        },
        resetRegistration: async () => "completed",
      },
    }),
  );

  assert.deepEqual(
    await subject.executeDangerousAction(
      {
        kind: "reregister-device",
        activationCode: "S2",
        currentStoreCode: "S1",
        preview: {
          activationCode: "S2",
          storeCode: "S2",
          storeName: "Target store",
          deviceSystem: "iPadOS",
          expiresAtUtc: "2026-08-28T00:00:00.000Z",
        },
      },
      new AbortController().signal,
    ),
    { status: "blocked", reason: "safety-check-failed" },
  );
  assert.equal(reregisterCalls, 0);
});

test("开发豁免只允许 API 切换跨过待处理门禁，其他危险动作仍阻断", async () => {
  const events: string[] = [];
  const subject = new ProductionSettingsControl(
    deps({
      pendingData: {
        read: async () => ({
          ...CLEAR,
          pendingDurableWriteCount: 3,
        }),
      },
      apiConfiguration: {
        allowSwitchWithPendingLocalData: true,
        probe: async (url: string) => {
          events.push(`probe:${url}`);
          return true;
        },
        save: async (url: string) => {
          events.push(`save:${url}`);
        },
      },
      runtimeReload: {
        reload: async () => {
          events.push("reload");
        },
      },
      catalog: {
        getRefreshState: () => ({ kind: "idle" }),
        subscribeRefresh: () => () => undefined,
        runExclusive: (operation) => operation(),
        download: async () => {
          throw new Error("not implemented");
        },
        reset: async () => {
          events.push("catalog:reset");
          return {
            snapshotId: null,
            itemCount: 0,
            activatedAt: null,
          };
        },
      },
    }),
  );

  assert.deepEqual(
    await subject.executeDangerousAction(
      {
        kind: "change-api-address",
        apiBaseUrl: "http://localhost:5159",
      },
      new AbortController().signal,
    ),
    { status: "completed", kind: "change-api-address" },
  );
  assert.deepEqual(events, [
    "probe:http://localhost:5159/api/v1/health",
    "save:http://localhost:5159",
    "reload",
  ]);

  assert.deepEqual(
    await subject.executeDangerousAction(
      { kind: "reset-catalog" },
      new AbortController().signal,
    ),
    pendingBlocked({ ...CLEAR, pendingDurableWriteCount: 3 }),
  );
  assert.equal(events.includes("catalog:reset"), false);
});

test("普通危险动作持有目录独占门，支付配置与换店由外层全局 transition 包裹", async () => {
  let exclusiveCalls = 0;
  let paymentTransitionCalls = 0;
  const subject = new ProductionSettingsControl(
    deps({
      pendingData: { read: async () => CLEAR },
      catalog: {
        getRefreshState: () => ({ kind: "idle" }),
        subscribeRefresh: () => () => undefined,
        runExclusive: async (operation) => {
          exclusiveCalls += 1;
          return operation();
        },
        download: async () => {
          throw new Error("not implemented");
        },
        reset: async () => ({
          snapshotId: "catalog-reset",
          itemCount: 1,
          activatedAt: "2026-07-29T00:00:00.000Z",
        }),
      },
      apiConfiguration: {
        probe: async () => true,
        save: async () => undefined,
      },
      paymentConfiguration: {
        save: async () => undefined,
      },
      paymentConfigurationTransition: {
        run: async (operation) => {
          paymentTransitionCalls += 1;
          return operation();
        },
      },
      device: {
        reregister: async (_request, _signal, onCredentialsCommitted) => {
          onCredentialsCommitted();
        },
        resetRegistration: async () => "completed",
      },
      appUpdate: {
        check: async () => {
          throw new Error("not implemented");
        },
        restart: async () => true,
      },
    }),
  );
  const signal = new AbortController().signal;

  await subject.executeDangerousAction(
    {
      kind: "change-api-address",
      apiBaseUrl: "https://next.example.test/pos",
    },
    signal,
  );
  await subject.executeDangerousAction(
    {
      kind: "change-payment-settings",
      input: {
        provider: "linkly",
        square: null,
        linkly: { environment: "Sandbox" },
      },
    },
    signal,
  );
  await subject.executeDangerousAction(
    {
      kind: "reregister-device",
      activationCode: "S2",
      currentStoreCode: "S1",
      preview: {
        activationCode: "S2",
        storeCode: "S2",
        storeName: "Target store",
        deviceSystem: "iPadOS",
        expiresAtUtc: "2026-08-28T00:00:00.000Z",
      },
    },
    signal,
  );
  await subject.executeDangerousAction({ kind: "restart-app" }, signal);
  await subject.executeDangerousAction({ kind: "reset-catalog" }, signal);

  assert.equal(exclusiveCalls, 1);
  assert.equal(paymentTransitionCalls, 1);
});

test("App 重启不预拿普通目录门，避免 transition 等待自身 operation 自锁", async () => {
  let restartCalls = 0;
  const subject = new ProductionSettingsControl(
    deps({
      pendingData: { read: async () => CLEAR },
      catalog: {
        getRefreshState: () => ({ kind: "idle" }),
        subscribeRefresh: () => () => undefined,
        runExclusive: async () => {
          throw new Error("restart must not acquire ordinary catalog lease");
        },
        download: async () => {
          throw new Error("not implemented");
        },
        reset: async () => {
          throw new Error("not implemented");
        },
      },
      appUpdate: {
        check: async () => {
          throw new Error("not implemented");
        },
        restart: async () => {
          restartCalls += 1;
          return true;
        },
      },
    }),
  );

  assert.deepEqual(
    await subject.executeDangerousAction(
      { kind: "restart-app" },
      new AbortController().signal,
    ),
    { status: "completed", kind: "restart-app" },
  );
  assert.equal(restartCalls, 1);
});

test("支付配置由 transition 直接进入 guarded 路径，不嵌套普通目录门", async () => {
  const events: string[] = [];
  const dependencies = deps({
    pendingData: {
      read: async () => {
        events.push("pending");
        return CLEAR;
      },
    },
    catalog: {
      getRefreshState: () => ({ kind: "idle" }),
      subscribeRefresh: () => () => undefined,
      runExclusive: async () => {
        throw new Error("payment transition must not nest catalog lease");
      },
      download: async () => {
        throw new Error("not implemented");
      },
      reset: async () => {
        throw new Error("not implemented");
      },
    },
    paymentConfiguration: {
      save: async () => {
        events.push("save");
      },
    },
    runtimeReload: {
      reload: async () => {
        events.push("reload");
      },
    },
  }) as ProductionSettingsControlDependencies & {
    paymentConfigurationTransition: Readonly<{
      run<T>(operation: () => Promise<T>): Promise<T>;
    }>;
  };
  dependencies.paymentConfigurationTransition = {
    run: async (operation) => {
      events.push("transition:start");
      const result = await operation();
      events.push("transition:end");
      return result;
    },
  };
  const subject = new ProductionSettingsControl(dependencies);

  assert.deepEqual(
    await subject.executeDangerousAction(
      paymentSettingsAction(),
      new AbortController().signal,
    ),
    { status: "completed", kind: "change-payment-settings" },
  );
  assert.deepEqual(events, [
    "transition:start",
    "pending",
    "save",
    "reload",
    "transition:end",
  ]);
});

test("transition 等待后 cashier 已替换时，支付配置在保存前 fail closed", async () => {
  const events: string[] = [];
  let sessionActive = true;
  const dependencies = deps({
    pendingData: {
      read: async () => {
        events.push("pending");
        sessionActive = false;
        return CLEAR;
      },
    },
    paymentConfiguration: {
      save: async () => {
        events.push("save");
      },
    },
    runtimeReload: {
      reload: async () => {
        events.push("reload");
      },
    },
  }) as ProductionSettingsControlDependencies & {
    paymentConfigurationTransition: Readonly<{
      run<T>(operation: () => Promise<T>): Promise<T>;
    }>;
  };
  dependencies.paymentConfigurationTransition = {
    run: (operation) => operation(),
  };
  const subject = new ProductionSettingsControl(dependencies);
  const executeWithLeaseCheck = subject.executeDangerousAction.bind(
    subject,
  ) as (
    action: SettingsDangerousConfirmation,
    signal: AbortSignal,
    assertActive: () => void,
  ) => Promise<unknown>;

  await assert.rejects(
    () =>
      executeWithLeaseCheck(
        paymentSettingsAction(),
        new AbortController().signal,
        () => {
          if (!sessionActive) throw new Error("SESSION_REPLACED");
        },
      ),
    /SESSION_REPLACED/u,
  );
  assert.deepEqual(events, ["pending"]);
});

test("支付配置只把公开白名单传给保存端，Abort 后不执行", async () => {
  const saved: unknown[] = [];
  const subject = new ProductionSettingsControl(
    deps({
      pendingData: { read: async () => CLEAR },
      paymentConfiguration: {
        save: async (input: unknown) => {
          saved.push(input);
        },
      },
    }),
  );
  const action = {
    kind: "change-payment-settings",
    input: {
      provider: "square",
      square: {
        environment: "Sandbox",
        deviceId: "SQ-1",
        locationId: "LOC-1",
      },
      linkly: null,
    },
  } satisfies SettingsDangerousConfirmation;

  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(
    () => subject.executeDangerousAction(action, aborted.signal),
    /abort/i,
  );
  assert.deepEqual(saved, []);

  await subject.executeDangerousAction(
    action,
    new AbortController().signal,
  );
  assert.deepEqual(saved, [action.input]);
});

test("支付配置变更允许与通道无关的销售、退货或耐久写入待处理", async (t) => {
  const cases = [
    {
      name: "待同步销售",
      pending: { ...CLEAR, pendingSaleCount: 1 },
    },
    {
      name: "待同步退货",
      pending: { ...CLEAR, pendingReturnCount: 1 },
    },
    {
      name: "待完成耐久写入",
      pending: { ...CLEAR, pendingDurableWriteCount: 1 },
    },
  ] as const;

  for (const { name, pending } of cases) {
    await t.test(name, async () => {
      const events: string[] = [];
      const subject = new ProductionSettingsControl(
        deps({
          pendingData: { read: async () => pending },
          paymentConfiguration: {
            save: async () => {
              events.push("save");
            },
          },
          runtimeReload: {
            reload: async () => {
              events.push("reload");
            },
          },
        }),
      );

      assert.deepEqual(
        await subject.executeDangerousAction(
          {
            kind: "change-payment-settings",
            input: {
              provider: "square",
              square: {
                environment: "Sandbox",
                deviceId: "SQ-1",
                locationId: "LOC-1",
              },
              linkly: null,
            },
          },
          new AbortController().signal,
        ),
        { status: "completed", kind: "change-payment-settings" },
      );
      assert.deepEqual(events, ["save", "reload"]);
    });
  }
});

test("支付配置变更仍被内存交易、通道敏感订单或在途外部动作阻断", async (t) => {
  const cases = [
    {
      name: "活动购物车",
      pending: { ...CLEAR, hasActiveCart: true },
    },
    {
      name: "未决支付",
      pending: { ...CLEAR, unresolvedPaymentCount: 1 },
    },
    {
      name: "依赖当前支付环境的待同步订单",
      pending: {
        ...CLEAR,
        paymentConfigurationSensitiveOrderCount: 1,
      },
    },
    {
      name: "同步或审计正在执行",
      pending: { ...CLEAR, hasSyncOrAuditInFlight: true },
    },
    {
      name: "履约硬件正在执行",
      pending: { ...CLEAR, hasFulfilmentInFlight: true },
    },
  ] as const;

  for (const { name, pending } of cases) {
    await t.test(name, async () => {
      const events: string[] = [];
      const subject = new ProductionSettingsControl(
        deps({
          pendingData: { read: async () => pending },
          paymentConfiguration: {
            save: async () => {
              events.push("save");
            },
          },
          runtimeReload: {
            reload: async () => {
              events.push("reload");
            },
          },
        }),
      );

      assert.deepEqual(
        await subject.executeDangerousAction(
          {
            kind: "change-payment-settings",
            input: {
              provider: "square",
              square: {
                environment: "Sandbox",
                deviceId: "SQ-1",
                locationId: "LOC-1",
              },
              linkly: null,
            },
          },
          new AbortController().signal,
        ),
        pendingBlocked(pending),
      );
      assert.deepEqual(events, []);
    });
  }
});

test("支付配置之外的危险动作仍由完整待处理数据门禁阻断", async () => {
  const events: string[] = [];
  const subject = new ProductionSettingsControl(
    deps({
      pendingData: {
        read: async () => ({
          ...CLEAR,
          pendingSaleCount: 1,
        }),
      },
      apiConfiguration: {
        probe: async () => {
          events.push("api:probe");
          return true;
        },
        save: async () => {
          events.push("api:save");
        },
      },
      catalog: {
        getRefreshState: () => ({ kind: "idle" }),
        subscribeRefresh: () => () => undefined,
        runExclusive: (operation) => operation(),
        download: async () => {
          throw new Error("not implemented");
        },
        reset: async () => {
          events.push("catalog:reset");
          return {
            snapshotId: null,
            itemCount: 0,
            activatedAt: null,
          };
        },
      },
      device: {
        reregister: async () => {
          events.push("device:reregister");
        },
        resetRegistration: async () => "completed",
      },
      appUpdate: {
        check: async () => {
          throw new Error("not implemented");
        },
        restart: async () => {
          events.push("app:restart");
          return true;
        },
      },
    }),
  );
  const signal = new AbortController().signal;
  const actions = [
    {
      kind: "change-api-address",
      apiBaseUrl: "https://next.example.test/pos",
    },
    { kind: "reset-catalog" },
    {
      kind: "reregister-device",
      activationCode: "S2",
      currentStoreCode: "S1",
      preview: {
        activationCode: "S2",
        storeCode: "S2",
        storeName: "Target store",
        deviceSystem: "iPadOS",
        expiresAtUtc: "2026-08-28T00:00:00.000Z",
      },
    },
    { kind: "restart-app" },
  ] satisfies readonly SettingsDangerousConfirmation[];

  for (const action of actions) {
    assert.deepEqual(
      await subject.executeDangerousAction(action, signal),
      pendingBlocked({ ...CLEAR, pendingSaleCount: 1 }),
    );
  }
  assert.deepEqual(events, []);
});

test("Linkly 配对复用 payment configuration transition、pending-data gate，且不重试 unknown", async () => {
  const events: string[] = [];
  let pairResult: "completed" | "unknown" = "completed";
  const subject = new ProductionSettingsControl(
    deps({
      linklySetup: {
        pair: async (
          environment: "Sandbox" | "Production",
          terminalId: string,
          pairCode: string,
        ) => {
          events.push(`pair:${environment}:${terminalId}:${pairCode}`);
          return { status: pairResult };
        },
      },
      paymentConfigurationTransition: {
        run: async (operation) => {
          events.push("transition:start");
          const result = await operation();
          events.push("transition:end");
          return result;
        },
      },
      pendingData: {
        read: async () => {
          events.push("pending");
          return CLEAR;
        },
      },
    }),
  );
  const action = {
    kind: "pair-linkly" as const,
    environment: "Sandbox" as const,
    terminalId: "terminal-1",
    pairCode: "123456",
  };

  assert.deepEqual(
    await subject.executeDangerousAction(
      action,
      new AbortController().signal,
    ),
    { status: "completed", kind: "pair-linkly" },
  );
  assert.deepEqual(events, [
    "transition:start",
    "pending",
    "pair:Sandbox:terminal-1:123456",
    "transition:end",
  ]);

  events.length = 0;
  pairResult = "unknown";
  assert.deepEqual(
    await subject.executeDangerousAction(
      { ...action, pairCode: "654321" },
      new AbortController().signal,
    ),
    { status: "unknown", kind: "pair-linkly" },
  );
  assert.deepEqual(events, [
    "transition:start",
    "pending",
    "pair:Sandbox:terminal-1:654321",
    "transition:end",
  ]);

  events.length = 0;
  const blocked = new ProductionSettingsControl(
    deps({
      linklySetup: {
        pair: async () => {
          events.push("unexpected-pair");
          return { status: "completed" as const };
        },
      },
      pendingData: {
        read: async () => ({
          ...CLEAR,
          paymentConfigurationSensitiveOrderCount: 1,
        }),
      },
    }),
  );
  assert.deepEqual(
    await blocked.executeDangerousAction(
      action,
      new AbortController().signal,
    ),
    pendingBlocked({
      ...CLEAR,
      paymentConfigurationSensitiveOrderCount: 1,
    }),
  );
  assert.deepEqual(events, []);
});

test("Linkly 配对和支付切换允许普通耐久队列但阻断敏感订单", async () => {
  let pending: SettingsPendingDataSnapshot = {
    ...CLEAR,
    pendingDurableWriteCount: 1,
    pendingReturnCount: 1,
    pendingSaleCount: 1,
  };
  let pairCalls = 0;
  let saveCalls = 0;
  const subject = new ProductionSettingsControl(
    deps({
      linklySetup: {
        pair: async () => {
          pairCalls += 1;
          return { status: "completed" as const };
        },
      },
      paymentConfiguration: {
        save: async () => {
          saveCalls += 1;
        },
      },
      pendingData: { read: async () => pending },
    }),
  );
  const signal = new AbortController().signal;

  assert.deepEqual(
    await subject.executeDangerousAction(
      {
        kind: "pair-linkly",
        environment: "Production",
        terminalId: "terminal-1",
        pairCode: "123456",
      },
      signal,
    ),
    { status: "completed", kind: "pair-linkly" },
  );
  assert.deepEqual(
    await subject.executeDangerousAction(paymentSettingsAction(), signal),
    { status: "completed", kind: "change-payment-settings" },
  );
  assert.equal(pairCalls, 1);
  assert.equal(saveCalls, 1);

  pending = { ...CLEAR, paymentConfigurationSensitiveOrderCount: 1 };
  assert.deepEqual(
    await subject.executeDangerousAction(
      {
        kind: "pair-linkly",
        environment: "Production",
        terminalId: "terminal-1",
        pairCode: "654321",
      },
      signal,
    ),
    pendingBlocked(pending),
  );
  assert.deepEqual(
    await subject.executeDangerousAction(paymentSettingsAction(), signal),
    pendingBlocked(pending),
  );
  assert.equal(pairCalls, 1);
  assert.equal(saveCalls, 1);
});

test("Linkly 远程线路分配复用 payment transition 且不受本地未完成支付阻断", async () => {
  const events: string[] = [];
  const terminalSnapshot = {
    environment: "Production" as const,
    mode: "Active" as const,
    selectedTerminalId: "terminal-2",
    selectionRevision: 5,
    terminals: [],
    devices: [],
    lineManagementSupported: true,
  };
  let pending: SettingsPendingDataSnapshot = CLEAR;
  const subject = new ProductionSettingsControl(
    deps({
      linklySetup: {
        pair: async () => ({ status: "completed" as const }),
        assignTerminal: async (_environment, input) => {
          events.push(`assign:${input.terminalId}:${input.targetDeviceCode}`);
          return terminalSnapshot;
        },
      },
      paymentConfigurationTransition: {
        run: async (operation) => {
          events.push("transition:start");
          const result = await operation();
          events.push("transition:end");
          return result;
        },
      },
      pendingData: {
        read: async () => {
          events.push("pending");
          return pending;
        },
      },
    }),
  );
  const action = {
    kind: "assign-linkly-terminal" as const,
    environment: "Production" as const,
    input: {
      terminalId: "terminal-2",
      terminalVersion: "v4",
      assignedDeviceCode: null,
      assignmentRevision: 4,
      targetDeviceCode: "IPAD-01",
      expectedTargetTerminalId: "terminal-1",
      expectedTargetSelectionRevision: 4,
    },
    terminalLabel: "Returns · Lane 2",
    targetDeviceCode: "IPAD-01",
    replacedTerminalLabel: "Front · Lane 1",
    affectsCurrentDevice: false,
  };

  assert.deepEqual(
    await subject.executeDangerousAction(action, new AbortController().signal),
    { status: "completed", kind: "assign-linkly-terminal", terminals: terminalSnapshot },
  );
  assert.deepEqual(events, [
    "transition:start",
    "pending",
    "assign:terminal-2:IPAD-01",
    "transition:end",
  ]);

  events.length = 0;
  pending = { ...CLEAR, unresolvedPaymentCount: 1 };
  assert.deepEqual(
    await subject.executeDangerousAction(action, new AbortController().signal),
    { status: "completed", kind: "assign-linkly-terminal", terminals: terminalSnapshot },
  );
  assert.deepEqual(events, ["transition:start", "pending", "assign:terminal-2:IPAD-01", "transition:end"]);
});

test("Linkly 本机切线保留本地业务，购物车、支付和待同步记录均不阻断线路选择", async () => {
  const events: string[] = [];
  let pending: SettingsPendingDataSnapshot = { ...CLEAR, pendingDurableWriteCount: 7 };
  const terminalSnapshot = linklyAssignmentSnapshot();
  const subject = new ProductionSettingsControl(deps({
    linklySetup: {
      pair: async () => ({ status: "completed" as const }),
      assignTerminal: async () => { events.push("assign"); return terminalSnapshot; },
    },
    pendingData: { read: async () => pending },
  }));
  const action = linklyAssignmentAction({ affectsCurrentDevice: true });
  assert.deepEqual(await subject.executeDangerousAction(action, new AbortController().signal), {
    status: "completed", kind: "assign-linkly-terminal", terminals: terminalSnapshot,
  });
  assert.equal(pending.pendingDurableWriteCount, 7);
  assert.deepEqual(events, ["assign"]);
  for (const remaining of [
    { hasActiveCart: true },
    { hasFulfilmentInFlight: true },
    { hasSyncOrAuditInFlight: true },
    { pendingSaleCount: 1 },
    { pendingReturnCount: 1 },
    { unresolvedPaymentCount: 1 },
    { paymentConfigurationSensitiveOrderCount: 1 },
  ]) {
    pending = { ...CLEAR, pendingDurableWriteCount: 7, ...remaining };
    assert.deepEqual(await subject.executeDangerousAction(action, new AbortController().signal),
      { status: "completed", kind: "assign-linkly-terminal", terminals: terminalSnapshot });
    assert.deepEqual(pending, { ...CLEAR, pendingDurableWriteCount: 7, ...remaining });
  }
  assert.deepEqual(events, Array(8).fill("assign"));
});

test("Linkly 本机线路分配在全局 transition 内保留待处理订单并更新线路", async () => {
  const events: string[] = [];
  const subject = new ProductionSettingsControl(
    deps({
      linklySetup: {
        pair: async () => ({ status: "completed" as const }),
        assignTerminal: async () => {
          events.push("assign");
          return linklyAssignmentSnapshot();
        },
      },
      paymentConfigurationTransition: {
        run: async (operation) => {
          events.push("transition:start");
          const result = await operation();
          events.push("transition:end");
          return result;
        },
      },
      pendingData: {
        read: async () => {
          events.push("pending");
          return { ...CLEAR, pendingSaleCount: 1 };
        },
      },
    }),
  );

  const result = await subject.executeDangerousAction(
    linklyAssignmentAction({ affectsCurrentDevice: true }),
    new AbortController().signal,
  );

  assert.deepEqual(
    result,
    { status: "completed", kind: "assign-linkly-terminal", terminals: linklyAssignmentSnapshot() },
  );
  assert.deepEqual(events, ["transition:start", "pending", "assign", "transition:end"]);
});

test("Linkly 本机线路分配等待全局 transition 中的在途交易释放", async () => {
  const events: string[] = [];
  let releaseTransaction!: () => void;
  const transactionReleased = new Promise<void>((resolve) => {
    releaseTransaction = resolve;
  });
  let transitionEntered!: () => void;
  const entered = new Promise<void>((resolve) => {
    transitionEntered = resolve;
  });
  const subject = new ProductionSettingsControl(
    deps({
      linklySetup: {
        pair: async () => ({ status: "completed" as const }),
        assignTerminal: async () => {
          events.push("assign");
          return linklyAssignmentSnapshot();
        },
      },
      paymentConfigurationTransition: {
        run: async (operation) => {
          events.push("transition:requested");
          transitionEntered();
          await transactionReleased;
          events.push("transaction:released");
          return operation();
        },
      },
      pendingData: {
        read: async () => {
          events.push("pending");
          return CLEAR;
        },
      },
    }),
  );

  const assignment = subject.executeDangerousAction(
    linklyAssignmentAction({ affectsCurrentDevice: true }),
    new AbortController().signal,
  );
  await entered;
  assert.deepEqual(events, ["transition:requested"]);

  releaseTransaction();
  assert.deepEqual(await assignment, {
    status: "completed",
    kind: "assign-linkly-terminal",
    terminals: linklyAssignmentSnapshot(),
  });
  assert.deepEqual(events, [
    "transition:requested",
    "transaction:released",
    "pending",
    "assign",
  ]);
});

test("Linkly 配对 POST 返回后 signal 取消仍保留不可逆 completed 终态", async () => {
  const controller = new AbortController();
  let releasePair!: () => void;
  const pairStarted = new Promise<void>((resolve) => {
    releasePair = resolve;
  });
  const subject = new ProductionSettingsControl(
    deps({
      linklySetup: {
        pair: async () => {
          await pairStarted;
          controller.abort();
          return { status: "completed" as const };
        },
      },
      pendingData: { read: async () => CLEAR },
    }),
  );

  const resultPromise = subject.executeDangerousAction(
    {
      kind: "pair-linkly",
      environment: "Production",
      terminalId: "terminal-1",
      pairCode: "123456",
    },
    controller.signal,
  );
  releasePair();

  assert.deepEqual(await resultPromise, {
    status: "completed",
    kind: "pair-linkly",
  });
});

test("重启安全决策失败时映射 safety-check-failed", async () => {
  const subject = new ProductionSettingsControl(
    deps({
      pendingData: { read: async () => CLEAR },
      appUpdate: {
        check: async () => {
          throw new Error("not implemented");
        },
        restart: async () => false,
      },
    }),
  );

  assert.deepEqual(
    await subject.executeDangerousAction(
      { kind: "restart-app" },
      new AbortController().signal,
    ),
    { status: "blocked", reason: "safety-check-failed" },
  );
});

test("清除设备注册必须通过全量待处理门禁且不会调用重置服务", async () => {
  let resetCalls = 0;
  const subject = new ProductionSettingsControl(
    deps({
      pendingData: {
        read: async () => ({ ...CLEAR, pendingSaleCount: 1 }),
      },
      device: {
        reregister: async () => undefined,
        resetRegistration: async () => {
          resetCalls += 1;
          return "completed" as const;
        },
      },
    }),
  );

  assert.deepEqual(
    await subject.executeDangerousAction(
      { kind: "reset-device-registration" },
      new AbortController().signal,
      "EMPLOYEE-BARCODE",
    ),
    pendingBlocked({ ...CLEAR, pendingSaleCount: 1 }),
  );
  assert.equal(resetCalls, 0);
});

test("清除设备注册仅把瞬时员工条码交给重置协调器，成功后重载运行时", async () => {
  const events: string[] = [];
  const subject = new ProductionSettingsControl(
    deps({
      pendingData: { read: async () => CLEAR },
      device: {
        reregister: async () => undefined,
        resetRegistration: async (barcode) => {
          events.push(`reset:${barcode}`);
          return "completed" as const;
        },
      },
      runtimeReload: {
        reload: async () => {
          events.push("reload");
        },
      },
    }),
  );

  assert.deepEqual(
    await subject.executeDangerousAction(
      { kind: "reset-device-registration" },
      new AbortController().signal,
      "EMPLOYEE-BARCODE",
    ),
    { status: "completed", kind: "reset-device-registration" },
  );
  assert.deepEqual(events, ["reset:EMPLOYEE-BARCODE", "reload"]);
});

type DependencyOverrides = Partial<ProductionSettingsControlDependencies>;

function deps(
  overrides: DependencyOverrides = {},
): ProductionSettingsControlDependencies {
  const unavailable = async (): Promise<never> => {
    throw new Error("not implemented");
  };
  const { apiConfiguration, device, ...otherOverrides } = overrides;
  return {
    readSnapshot: unavailable,
    catalog: {
      getRefreshState: () => ({ kind: "idle" }),
      subscribeRefresh: () => () => undefined,
      runExclusive: (operation) => operation(),
      download: unavailable,
      reset: unavailable,
    },
    payments: {
      test: unavailable,
    },
    paymentConfiguration: {
      save: unavailable,
    },
    paymentConfigurationTransition: {
      run: (operation) => operation(),
    },
    runtimeReload: {
      reload: async () => undefined,
    },
    printer: {
      saveSettings: unavailable,
      scan: unavailable,
      connect: unavailable,
      test: unavailable,
    },
    receiptProfile: {
      load: unavailable,
    },
    scanner: {
      test: unavailable,
    },
    display: {
      setEnabled: unavailable,
      test: unavailable,
    },
    appUpdate: {
      check: unavailable,
      restart: unavailable,
    },
    pendingData: {
      read: unavailable,
    },
    apiConfiguration: {
      probe: unavailable,
      save: unavailable,
      runSwitchGuarded: async (operation) => ({
        blocked: false as const,
        value: await operation(),
      }),
      ...apiConfiguration,
    },
    device: {
      reregister: unavailable,
      resetRegistration: unavailable,
      hasRegistrationRecoveryRisk: async () => false,
      ...device,
    },
    ...otherOverrides,
  };
}

function paymentSettingsAction(): SettingsDangerousConfirmation {
  return {
    kind: "change-payment-settings",
    input: {
      provider: "square",
      square: {
        environment: "Sandbox",
        deviceId: "SQ-1",
        locationId: "LOC-1",
      },
      linkly: null,
    },
  };
}

function linklyAssignmentAction(
  overrides: Partial<
    Extract<SettingsDangerousConfirmation, { kind: "assign-linkly-terminal" }>
  > = {},
): Extract<SettingsDangerousConfirmation, { kind: "assign-linkly-terminal" }> {
  return {
    kind: "assign-linkly-terminal",
    environment: "Production",
    input: {
      terminalId: "terminal-2",
      terminalVersion: "v4",
      assignedDeviceCode: null,
      assignmentRevision: 4,
      targetDeviceCode: "IPAD-01",
      expectedTargetTerminalId: "terminal-1",
      expectedTargetSelectionRevision: 4,
    },
    terminalLabel: "Returns · Lane 2",
    targetDeviceCode: "IPAD-01",
    replacedTerminalLabel: "Front · Lane 1",
    affectsCurrentDevice: true,
    ...overrides,
  };
}

function linklyAssignmentSnapshot() {
  return {
    environment: "Production" as const,
    mode: "Active" as const,
    selectedTerminalId: "terminal-2",
    selectionRevision: 5,
    terminals: [],
    devices: [],
    lineManagementSupported: true,
  };
}

// ───────────────────────── 设置页系统操作员工审计 ─────────────────────────

const UUID_SHAPE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

type RecordedAppend = Readonly<{
  events: readonly AuditEventDraft[];
  requestUpload: boolean | "rebound";
  scope?: AuditScope;
}>;

function systemAuditPort(
  overrides: Partial<SettingsSystemAuditPort> & {
    log?: string[];
    failAppend?: boolean;
    nextScope?: AuditScope | null;
  } = {},
): SettingsSystemAuditPort & { appends: RecordedAppend[] } {
  const appends: RecordedAppend[] = [];
  const { log, failAppend, nextScope, ...rest } = overrides;
  return {
    appends,
    createId: () => randomUUID(),
    nowIso: () => "2026-12-02T01:02:03.000Z",
    readActor: () => ({
      cashierId: "C-1",
      cashierName: "Alice",
      userGuid: "U-1",
    }),
    currentApiBaseUrl: "https://user:pw@old.example.test/pos-api?x=1",
    append: async (events, options) => {
      log?.push(`audit:${events.map((event) => event.eventType).join(",")}`);
      if (failAppend) throw new Error("AUDIT_SCOPE_REQUIRED");
      appends.push({ events, requestUpload: options.requestUpload });
    },
    appendAfterDeviceRebind: async (build) => {
      log?.push("audit:rebound");
      if (failAppend) throw new Error("audit store unavailable");
      if (nextScope === null) throw new Error("SETTINGS_AUDIT_REBOUND_SCOPE_UNAVAILABLE");
      const next = nextScope ?? { storeCode: "S2", deviceCode: "IPAD-9" };
      appends.push({
        events: build({
          previous: { storeCode: "S1", deviceCode: "IPAD-1" },
          next,
        }),
        requestUpload: "rebound",
        scope: next,
      });
    },
    ...rest,
  };
}

function onlyEvent(appends: readonly RecordedAppend[]): AuditEventDraft {
  assert.equal(appends.length, 1);
  assert.equal(appends[0]!.events.length, 1);
  return appends[0]!.events[0]!;
}

function assertSystemAuditEnvelope(
  event: AuditEventDraft,
  eventType: string,
): void {
  assert.equal(event.eventType, eventType);
  assert.equal(event.orderGuid, null);
  assert.match(event.eventId, UUID_SHAPE);
  assert.match(event.correlationId, UUID_SHAPE);
  assert.notEqual(event.eventId, event.correlationId);
  assert.equal(event.occurredAtIso, "2026-12-02T01:02:03.000Z");
  assert.equal(event.payload.source, "ipad-pos");
  assert.equal(event.payload.screen, "settings");
  assert.equal(event.payload.requestingCashierId, "C-1");
  assert.equal(event.payload.requestingCashierName, "Alice");
  assert.equal(event.payload.requestingUserGuid, "U-1");
}

test("系统审计：重置目录成功记 CATALOG_RESET 并唤醒上传，被待处理数据拦下记 Denied", async () => {
  const audit = systemAuditPort();
  let pending: SettingsPendingDataSnapshot = { ...CLEAR, pendingSaleCount: 2 };
  const subject = new ProductionSettingsControl(
    deps({
      systemAudit: audit,
      pendingData: { read: async () => pending },
      catalog: {
        getRefreshState: () => ({ kind: "idle" }),
        subscribeRefresh: () => () => undefined,
        runExclusive: (operation) => operation(),
        download: async () => {
          throw new Error("not implemented");
        },
        reset: async () => ({
          snapshotId: "snap-1",
          itemCount: 42,
          activatedAt: null,
        }),
      },
    }),
  );

  const blocked = await subject.executeDangerousAction(
    { kind: "reset-catalog" },
    new AbortController().signal,
  );
  assert.equal(blocked.status, "blocked");
  const denied = onlyEvent(audit.appends);
  assertSystemAuditEnvelope(denied, "CATALOG_RESET");
  assert.equal(denied.payload.outcome, "Denied");
  assert.equal(denied.payload.reasonCode, "PENDING_LOCAL_DATA");
  assert.equal(denied.payload.result, "blocked");
  assert.equal(denied.payload.safeMessage, "blockers=pending-sales");
  assert.equal(audit.appends[0]!.requestUpload, true);

  audit.appends.length = 0;
  pending = CLEAR;
  const completedReset = await subject.executeDangerousAction(
    { kind: "reset-catalog" },
    new AbortController().signal,
  );
  assert.equal(completedReset.status, "completed");
  const succeeded = onlyEvent(audit.appends);
  assertSystemAuditEnvelope(succeeded, "CATALOG_RESET");
  assert.equal(succeeded.payload.outcome, "Succeeded");
  assert.equal(succeeded.payload.reasonCode, "SETTINGS");
  assert.equal(succeeded.payload.action, "reset-catalog");
  assert.equal(succeeded.payload.result, "completed");
  assert.equal(succeeded.payload.itemCount, 42);
  assert.equal(audit.appends[0]!.requestUpload, true);
});

test("系统审计：改服务器地址在保存后、重载前写入，只记 host，不唤醒上传", async () => {
  const log: string[] = [];
  const audit = systemAuditPort({ log });
  const subject = new ProductionSettingsControl(
    deps({
      systemAudit: audit,
      pendingData: { read: async () => CLEAR },
      apiConfiguration: {
        probe: async () => true,
        save: async (url: string) => {
          log.push(`save:${url}`);
        },
      },
      runtimeReload: {
        reload: async () => {
          log.push("reload");
        },
      },
    }),
  );

  const result = await subject.executeDangerousAction(
    {
      kind: "change-api-address",
      apiBaseUrl: "https://New.Example.test:8443/pos-api",
    },
    new AbortController().signal,
  );
  assert.equal(result.status, "completed");
  assert.deepEqual(log, [
    "save:https://New.Example.test:8443/pos-api",
    "audit:API_SERVER_CHANGE",
    "reload",
  ]);
  const event = onlyEvent(audit.appends);
  assertSystemAuditEnvelope(event, "API_SERVER_CHANGE");
  assert.equal(event.payload.outcome, "Succeeded");
  assert.equal(event.payload.reasonCode, "RUNTIME_SWITCH");
  assert.equal(
    event.payload.safeMessage,
    "old.example.test -> new.example.test:8443",
  );
  assert.equal(audit.appends[0]!.requestUpload, false);
  assert.doesNotMatch(JSON.stringify(event.payload), /pw|pos-api|x=1/u);
});

test("系统审计：候选地址不可达记 Failed，保存失败记 PRE_COMMIT_FAILED 且原错误照抛", async () => {
  const audit = systemAuditPort();
  let reachable = false;
  const subject = new ProductionSettingsControl(
    deps({
      systemAudit: audit,
      pendingData: { read: async () => CLEAR },
      apiConfiguration: {
        probe: async () => reachable,
        save: async () => {
          throw new Error("keychain write failed: https://secret.example.test");
        },
      },
    }),
  );
  const action = {
    kind: "change-api-address" as const,
    apiBaseUrl: "https://next.example.test/pos",
  };

  assert.deepEqual(
    await subject.executeDangerousAction(action, new AbortController().signal),
    { status: "blocked", reason: "candidate-unreachable" },
  );
  const unreachable = onlyEvent(audit.appends);
  assert.equal(unreachable.payload.outcome, "Failed");
  assert.equal(unreachable.payload.reasonCode, "CANDIDATE_UNREACHABLE");

  audit.appends.length = 0;
  reachable = true;
  await assert.rejects(
    () => subject.executeDangerousAction(action, new AbortController().signal),
    /keychain write failed/u,
  );
  const failed = onlyEvent(audit.appends);
  assert.equal(failed.payload.outcome, "Failed");
  assert.equal(failed.payload.reasonCode, "PRE_COMMIT_FAILED");
  assert.equal(failed.payload.safeMessage, "Error");
  assert.doesNotMatch(JSON.stringify(failed.payload), /secret|keychain/u);
});

test("系统审计：换绑提交后按新终端身份写入（重载前），旧 scope 零写入", async () => {
  const log: string[] = [];
  const audit = systemAuditPort({ log });
  const subject = new ProductionSettingsControl(
    deps({
      systemAudit: audit,
      pendingData: { read: async () => CLEAR },
      device: {
        reregister: async (_request, _signal, onCredentialsCommitted) => {
          log.push("device:committed");
          onCredentialsCommitted();
        },
        resetRegistration: async () => "completed",
      },
      runtimeReload: {
        reload: async () => {
          log.push("reload");
        },
      },
    }),
  );

  const result = await subject.executeDangerousAction(
    reregisterAction(),
    new AbortController().signal,
  );
  assert.deepEqual(result, { status: "completed", kind: "reregister-device" });
  assert.deepEqual(log, ["device:committed", "audit:rebound", "reload"]);
  const event = onlyEvent(audit.appends);
  assert.equal(audit.appends[0]!.requestUpload, "rebound");
  assert.deepEqual(audit.appends[0]!.scope, {
    storeCode: "S2",
    deviceCode: "IPAD-9",
  });
  assertSystemAuditEnvelope(event, "DEVICE_REREGISTER");
  assert.equal(event.payload.outcome, "Succeeded");
  assert.equal(event.payload.reasonCode, "ACTIVATION_REBIND");
  assert.equal(event.payload.action, "reregister-device");
  assert.equal(event.payload.safeMessage, "S1/IPAD-1 -> S2/IPAD-9");
  assert.doesNotMatch(JSON.stringify(event.payload), /HBDEV1/u);
});

test("系统审计：换绑拿不到新身份时放弃审计但照常重载；提交前失败按旧 scope 记 Failed", async () => {
  const log: string[] = [];
  const audit = systemAuditPort({ log, nextScope: null });
  const subject = new ProductionSettingsControl(
    deps({
      systemAudit: audit,
      pendingData: { read: async () => CLEAR },
      device: {
        reregister: async (_request, _signal, onCredentialsCommitted) => {
          onCredentialsCommitted();
        },
        resetRegistration: async () => "completed",
      },
      runtimeReload: {
        reload: async () => {
          log.push("reload");
        },
      },
    }),
  );
  assert.equal(
    (
      await subject.executeDangerousAction(
        reregisterAction(),
        new AbortController().signal,
      )
    ).status,
    "completed",
  );
  assert.deepEqual(log, ["audit:rebound", "reload"]);
  assert.equal(audit.appends.length, 0);

  const rejectedAudit = systemAuditPort();
  const rejected = new ProductionSettingsControl(
    deps({
      systemAudit: rejectedAudit,
      pendingData: { read: async () => CLEAR },
      device: {
        reregister: async () => {
          throw new Error("SETTINGS_DEVICE_REREGISTRATION_REJECTED");
        },
        resetRegistration: async () => "completed",
      },
    }),
  );
  await assert.rejects(
    () =>
      rejected.executeDangerousAction(
        reregisterAction(),
        new AbortController().signal,
      ),
    /SETTINGS_DEVICE_REREGISTRATION_REJECTED/u,
  );
  const failed = onlyEvent(rejectedAudit.appends);
  assert.equal(rejectedAudit.appends[0]!.requestUpload, true);
  assert.equal(failed.eventType, "DEVICE_REREGISTER");
  assert.equal(failed.payload.outcome, "Failed");
  assert.equal(
    failed.payload.reasonCode,
    "SETTINGS_DEVICE_REREGISTRATION_REJECTED",
  );
});

test("系统审计：清除注册完成 / 待恢复不按旧 scope 写；被拒记 Failed 且不含员工码", async () => {
  for (const outcome of ["completed", "pending-recovery"] as const) {
    const audit = systemAuditPort();
    const subject = new ProductionSettingsControl(
      deps({
        systemAudit: audit,
        pendingData: { read: async () => CLEAR },
        device: {
          reregister: async () => undefined,
          resetRegistration: async () => outcome,
        },
        runtimeReload: {
          reload: async () => {
            throw new Error("reload failed");
          },
        },
      }),
    );
    const run = subject.executeDangerousAction(
      { kind: "reset-device-registration" },
      new AbortController().signal,
      "EMP-SECRET-77",
    );
    if (outcome === "completed") {
      await assert.rejects(() => run, /reload failed/u);
    } else {
      assert.deepEqual(await run, {
        status: "pending-recovery",
        kind: "reset-device-registration",
      });
    }
    assert.equal(audit.appends.length, 0, outcome);
  }

  const audit = systemAuditPort();
  const subject = new ProductionSettingsControl(
    deps({
      systemAudit: audit,
      pendingData: { read: async () => CLEAR },
      device: {
        reregister: async () => undefined,
        resetRegistration: async () => {
          throw Object.assign(new Error("EMP-SECRET-77 rejected"), {
            name: "HbposApiError",
            code: "CASHIER_LOGIN_FAILED",
          });
        },
      },
    }),
  );
  await assert.rejects(() =>
    subject.executeDangerousAction(
      { kind: "reset-device-registration" },
      new AbortController().signal,
      "EMP-SECRET-77",
    ),
  );
  const failed = onlyEvent(audit.appends);
  assertSystemAuditEnvelope(failed, "DEVICE_REREGISTER");
  assert.equal(failed.payload.action, "reset-device-registration");
  assert.equal(failed.payload.outcome, "Failed");
  assert.equal(failed.payload.reasonCode, "CASHIER_LOGIN_FAILED");
  assert.equal(failed.payload.safeMessage, "HbposApiError: CASHIER_LOGIN_FAILED");
  assert.doesNotMatch(JSON.stringify(failed), /EMP-SECRET-77/u);
});

test("系统审计：重启先写 INITIATED 再触发；被拦追加 Skipped，命令失败追加 Failed", async () => {
  const log: string[] = [];
  const audit = systemAuditPort({ log });
  let restartResult: boolean | Error = true;
  const subject = new ProductionSettingsControl(
    deps({
      systemAudit: audit,
      pendingData: { read: async () => CLEAR },
      appUpdate: {
        check: async () => {
          throw new Error("not implemented");
        },
        restart: async () => {
          log.push("restart");
          if (restartResult instanceof Error) throw restartResult;
          return restartResult;
        },
      },
    }),
  );
  const restart = () =>
    subject.executeDangerousAction(
      { kind: "restart-app" },
      new AbortController().signal,
    );

  assert.deepEqual(await restart(), {
    status: "completed",
    kind: "restart-app",
  });
  assert.deepEqual(log, ["audit:SYSTEM_RESTART", "restart"]);
  const initiated = onlyEvent(audit.appends);
  assertSystemAuditEnvelope(initiated, "SYSTEM_RESTART");
  assert.equal(initiated.payload.outcome, "Succeeded");
  assert.equal(initiated.payload.reasonCode, "INITIATED");
  assert.equal(audit.appends[0]!.requestUpload, false);

  audit.appends.length = 0;
  restartResult = false;
  assert.deepEqual(await restart(), {
    status: "blocked",
    reason: "safety-check-failed",
  });
  assert.deepEqual(
    audit.appends.map((entry) => [
      entry.events[0]!.payload.outcome,
      entry.events[0]!.payload.reasonCode,
    ]),
    [
      ["Succeeded", "INITIATED"],
      ["Skipped", "SAFETY_CHECK_FAILED"],
    ],
  );
  assert.equal(
    audit.appends[0]!.events[0]!.correlationId,
    audit.appends[1]!.events[0]!.correlationId,
  );

  audit.appends.length = 0;
  restartResult = new Error("reload unavailable");
  await assert.rejects(restart, /reload unavailable/u);
  assert.deepEqual(
    audit.appends.map((entry) => entry.events[0]!.payload.reasonCode),
    ["INITIATED", "COMMAND_FAILED"],
  );
  assert.equal(audit.appends[1]!.events[0]!.payload.outcome, "Failed");
});

test("系统审计：重启被待处理数据拦下记 Skipped，不触发重启", async () => {
  let restartCalls = 0;
  const audit = systemAuditPort();
  const subject = new ProductionSettingsControl(
    deps({
      systemAudit: audit,
      pendingData: { read: async () => ({ ...CLEAR, hasActiveCart: true }) },
      appUpdate: {
        check: async () => {
          throw new Error("not implemented");
        },
        restart: async () => {
          restartCalls += 1;
          return true;
        },
      },
    }),
  );
  const result = await subject.executeDangerousAction(
    { kind: "restart-app" },
    new AbortController().signal,
  );
  assert.equal(result.status, "blocked");
  assert.equal(restartCalls, 0);
  const skipped = onlyEvent(audit.appends);
  assert.equal(skipped.eventType, "SYSTEM_RESTART");
  assert.equal(skipped.payload.outcome, "Skipped");
  assert.equal(skipped.payload.reasonCode, "PENDING_LOCAL_DATA");
  assert.equal(skipped.payload.safeMessage, "blockers=active-cart");
});

test("系统审计：写入失败、没有可信收银员都不改变危险动作结果", async () => {
  const log: string[] = [];
  const audit = systemAuditPort({
    log,
    failAppend: true,
    readActor: () => {
      throw new Error("CURRENT_CASHIER_REQUIRED");
    },
  });
  const subject = new ProductionSettingsControl(
    deps({
      systemAudit: audit,
      pendingData: { read: async () => CLEAR },
      apiConfiguration: {
        probe: async () => true,
        save: async () => {
          log.push("save");
        },
      },
      runtimeReload: {
        reload: async () => {
          log.push("reload");
        },
      },
      catalog: {
        getRefreshState: () => ({ kind: "idle" }),
        subscribeRefresh: () => () => undefined,
        runExclusive: (operation) => operation(),
        download: async () => {
          throw new Error("not implemented");
        },
        reset: async () => ({ snapshotId: "s", itemCount: 1, activatedAt: null }),
      },
      appUpdate: {
        check: async () => {
          throw new Error("not implemented");
        },
        restart: async () => {
          log.push("restart");
          return true;
        },
      },
    }),
  );

  assert.equal(
    (
      await subject.executeDangerousAction(
        { kind: "change-api-address", apiBaseUrl: "https://n.example.test" },
        new AbortController().signal,
      )
    ).status,
    "completed",
  );
  assert.equal(
    (
      await subject.executeDangerousAction(
        { kind: "reset-catalog" },
        new AbortController().signal,
      )
    ).status,
    "completed",
  );
  assert.equal(
    (
      await subject.executeDangerousAction(
        { kind: "restart-app" },
        new AbortController().signal,
      )
    ).status,
    "completed",
  );
  assert.deepEqual(log, [
    "save",
    "audit:API_SERVER_CHANGE",
    "reload",
    "audit:CATALOG_RESET",
    "audit:SYSTEM_RESTART",
    "restart",
  ]);
  assert.equal(audit.appends.length, 0);

  // 没有可信收银员时事件不带 actor 字段，但仍记录动作本身。
  const anonymous = systemAuditPort({
    readActor: () => null,
  });
  const anonymousSubject = new ProductionSettingsControl(
    deps({
      systemAudit: anonymous,
      pendingData: { read: async () => ({ ...CLEAR, pendingSaleCount: 1 }) },
    }),
  );
  await anonymousSubject.executeDangerousAction(
    { kind: "reset-catalog" },
    new AbortController().signal,
  );
  const event = onlyEvent(anonymous.appends);
  assert.equal("requestingCashierId" in event.payload, false);
});

test("系统审计只覆盖系统操作：付款设置保存不写审计", async () => {
  const audit = systemAuditPort();
  const subject = new ProductionSettingsControl(
    deps({
      systemAudit: audit,
      pendingData: { read: async () => CLEAR },
      paymentConfiguration: { save: async () => undefined },
    }),
  );
  assert.equal(
    (
      await subject.executeDangerousAction(
        paymentSettingsAction(),
        new AbortController().signal,
      )
    ).status,
    "completed",
  );
  assert.equal(audit.appends.length, 0);
});

test("系统审计：远程协助安装记 REMOTE_MAINTENANCE_INSTALL，失败只写错误码；写入失败不抛", async () => {
  const audit = systemAuditPort();
  const subject = new ProductionSettingsControl(deps({ systemAudit: audit }));

  await subject.recordRemoteMaintenanceInstall({
    outcome: "Succeeded",
    result: "installer-opened",
  });
  await subject.recordRemoteMaintenanceInstall({
    outcome: "Failed",
    result: "failed",
    error: Object.assign(new Error("download https://rd.example.test/x.apk failed"), {
      code: "REMOTE_ASSIST_DOWNLOAD_FAILED",
    }),
  });
  assert.deepEqual(
    audit.appends.map((entry) => [
      entry.events[0]!.eventType,
      entry.events[0]!.payload.outcome,
      entry.events[0]!.payload.reasonCode,
      entry.events[0]!.payload.result,
      entry.events[0]!.payload.safeMessage,
      entry.requestUpload,
    ]),
    [
      ["REMOTE_MAINTENANCE_INSTALL", "Succeeded", "SETTINGS", "installer-opened", "installer-opened", true],
      [
        "REMOTE_MAINTENANCE_INSTALL",
        "Failed",
        "REMOTE_ASSIST_DOWNLOAD_FAILED",
        "failed",
        "Error: REMOTE_ASSIST_DOWNLOAD_FAILED",
        true,
      ],
    ],
  );
  for (const entry of audit.appends) {
    assertSystemAuditEnvelope(entry.events[0]!, "REMOTE_MAINTENANCE_INSTALL");
    assert.equal(entry.events[0]!.payload.action, "remote-maintenance-install");
  }
  assert.doesNotMatch(JSON.stringify(audit.appends), /rd\.example|\.apk/u);

  const failing = new ProductionSettingsControl(
    deps({ systemAudit: systemAuditPort({ failAppend: true }) }),
  );
  await failing.recordRemoteMaintenanceInstall({
    outcome: "Succeeded",
    result: "installer-opened",
  });
  // 未注入审计端口时是空操作。
  await new ProductionSettingsControl(deps()).recordRemoteMaintenanceInstall({
    outcome: "Succeeded",
    result: "installer-opened",
  });
});

function reregisterAction(): Extract<
  SettingsDangerousConfirmation,
  { kind: "reregister-device" }
> {
  return {
    kind: "reregister-device",
    activationCode: DEVICE_ACTIVATION_CODE,
    currentStoreCode: "S1",
    preview: {
      activationCode: DEVICE_ACTIVATION_CODE,
      storeCode: "S2",
      storeName: "Target store",
      deviceSystem: "iPadOS",
      expiresAtUtc: "2026-08-28T00:00:00.000Z",
    },
  };
}

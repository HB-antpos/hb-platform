import assert from "node:assert/strict";
import test from "node:test";

import { RuntimeWorkController } from "./runtime-work-controller";

test("启动和前台同时触发时外设 drain 单飞，同步各走对应耐久入口", async () => {
  const calls: string[] = [];
  let releaseHardware: (() => void) | undefined;
  const hardwarePending = new Promise<void>((resolve) => {
    releaseHardware = resolve;
  });
  const controller = new RuntimeWorkController({
    sync: {
      async onApplicationStarted() {
        calls.push("sync-start");
      },
      async onForeground() {
        calls.push("sync-foreground");
      },
      async onNetworkChanged(isOnline) {
        calls.push(`sync-network:${isOnline}`);
      },
    },
    fulfilment: {
      async drainAutomaticQueue() {
        calls.push("hardware");
        await hardwarePending;
      },
    },
    appUpdates: {
      async refreshOnStartup() {
        calls.push("updates-start");
      },
      async refreshOnForeground() {
        calls.push("updates-foreground");
      },
      async refreshOnNetworkAvailable() {
        calls.push("updates-network");
      },
    },
  });

  const started = controller.onApplicationStarted();
  const foreground = controller.onForeground();
  await Promise.resolve();

  assert.deepEqual(calls, [
    "sync-start",
    "hardware",
    "sync-foreground",
  ]);
  releaseHardware?.();
  await Promise.all([started, foreground]);
  assert.deepEqual(calls, [
    "sync-start",
    "hardware",
    "sync-foreground",
    "updates-start",
    "updates-foreground",
  ]);
});

test("联网变化只触发同步协调器，不把打印或钱箱与网络状态错误绑定", async () => {
  const calls: string[] = [];
  const controller = new RuntimeWorkController({
    sync: {
      async onApplicationStarted() {},
      async onForeground() {},
      async onNetworkChanged(isOnline) {
        calls.push(`network:${isOnline}`);
      },
    },
    fulfilment: {
      async drainAutomaticQueue() {
        calls.push("hardware");
      },
    },
    appUpdates: {
      async refreshOnStartup() {
        calls.push("updates-start");
      },
      async refreshOnForeground() {
        calls.push("updates-foreground");
      },
      async refreshOnNetworkAvailable() {
        calls.push("updates-network");
      },
    },
  });

  await controller.onNetworkChanged(false);
  await controller.onNetworkChanged(true);

  assert.deepEqual(calls, [
    "network:false",
    "network:true",
    "updates-network",
  ]);
});

function basePort(calls: string[]) {
  return {
    sync: {
      async onApplicationStarted() {
        calls.push("sync-start");
      },
      async onForeground() {
        calls.push("sync-foreground");
      },
      async onNetworkChanged(isOnline: boolean) {
        calls.push(`sync-network:${isOnline}`);
      },
    },
    fulfilment: {
      async drainAutomaticQueue() {
        calls.push("hardware");
      },
    },
  };
}

test("总部下发小票资料同步：启动、回前台、联网恢复、定时各带对应触发源；断网不发请求", async () => {
  const calls: string[] = [];
  const triggers: string[] = [];
  const controller = new RuntimeWorkController({
    ...basePort(calls),
    receiptProfileSync: {
      async requestSync(trigger) {
        triggers.push(trigger);
      },
    },
  });

  await controller.onApplicationStarted();
  await controller.onForeground();
  await controller.onNetworkChanged(false);
  await controller.onNetworkChanged(true);
  controller.onReceiptProfileTimer();

  assert.deepEqual(triggers, ["startup", "foreground", "network", "timer"]);
});

test("下发资料同步不阻塞也不拖累订单同步、外设队列与更新检查：它挂起时其余流程照常完成", async () => {
  const calls: string[] = [];
  const controller = new RuntimeWorkController({
    ...basePort(calls),
    appUpdates: {
      async refreshOnStartup() {
        calls.push("updates-start");
      },
      async refreshOnForeground() {},
      async refreshOnNetworkAvailable() {},
    },
    // 永不返回：模拟一次卡住的 HTTP 请求
    receiptProfileSync: { requestSync: () => new Promise(() => undefined) },
  });

  await controller.onApplicationStarted();

  assert.deepEqual(calls, ["sync-start", "hardware", "updates-start"]);
});

test("下发资料同步入口同步抛错或返回 rejected Promise，都不影响启动、前台与联网流程", async () => {
  const calls: string[] = [];
  const throwing = new RuntimeWorkController({
    ...basePort(calls),
    receiptProfileSync: {
      requestSync() {
        throw new Error("sync entry crashed");
      },
    },
  });
  await throwing.onApplicationStarted();
  await throwing.onForeground();
  await throwing.onNetworkChanged(true);
  throwing.onReceiptProfileTimer();

  const rejecting = new RuntimeWorkController({
    ...basePort(calls),
    receiptProfileSync: { requestSync: async () => { throw new Error("rejected"); } },
  });
  await rejecting.onApplicationStarted();
  await rejecting.onForeground();
  await rejecting.onNetworkChanged(true);
  rejecting.onReceiptProfileTimer();
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(calls.filter((call) => call.startsWith("sync-")), [
    "sync-start", "sync-foreground", "sync-network:true",
    "sync-start", "sync-foreground", "sync-network:true",
  ]);
});

test("未提供下发资料同步入口（设备未就绪或旧组合）时全部触发静默跳过", async () => {
  const calls: string[] = [];
  const controller = new RuntimeWorkController(basePort(calls));
  await controller.onApplicationStarted();
  await controller.onForeground();
  await controller.onNetworkChanged(true);
  controller.onReceiptProfileTimer();
  assert.deepEqual(calls, [
    "sync-start", "hardware", "sync-foreground", "hardware", "sync-network:true",
  ]);
});

test("促销规则后台刷新：回前台、联网恢复、定时各带对应触发源；启动（尚无收银员）与断网不发请求", async () => {
  const calls: string[] = [];
  const triggers: string[] = [];
  const controller = new RuntimeWorkController({
    ...basePort(calls),
    promotionSync: {
      async requestSync(trigger) {
        triggers.push(trigger);
      },
    },
  });

  await controller.onApplicationStarted();
  await controller.onForeground();
  await controller.onNetworkChanged(false);
  await controller.onNetworkChanged(true);
  controller.onPromotionTimer();

  assert.deepEqual(triggers, ["foreground", "network", "timer"]);
});

test("促销刷新入口挂起、同步抛错或返回 rejected Promise，都不影响订单同步与外设队列", async () => {
  const calls: string[] = [];
  const pending = new RuntimeWorkController({
    ...basePort(calls),
    promotionSync: { requestSync: () => new Promise(() => undefined) },
  });
  await pending.onForeground();

  const throwing = new RuntimeWorkController({
    ...basePort(calls),
    promotionSync: {
      requestSync() {
        throw new Error("promotion entry crashed");
      },
    },
  });
  await throwing.onForeground();
  await throwing.onNetworkChanged(true);
  throwing.onPromotionTimer();

  const rejecting = new RuntimeWorkController({
    ...basePort(calls),
    promotionSync: { requestSync: async () => { throw new Error("rejected"); } },
  });
  await rejecting.onForeground();
  await rejecting.onNetworkChanged(true);
  rejecting.onPromotionTimer();
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(calls.filter((call) => call.startsWith("sync-")), [
    "sync-foreground",
    "sync-foreground", "sync-network:true",
    "sync-foreground", "sync-network:true",
  ]);
});

test("未提供促销刷新入口（设备未就绪或旧组合）时全部触发静默跳过", async () => {
  const calls: string[] = [];
  const controller = new RuntimeWorkController(basePort(calls));
  await controller.onForeground();
  await controller.onNetworkChanged(true);
  controller.onPromotionTimer();
  assert.deepEqual(calls, [
    "sync-foreground", "hardware", "sync-network:true",
  ]);
});

test("收银端设置同步：启动、回前台、联网恢复、定时各带对应触发源（与小票资料同节奏）；断网不触发同步", async () => {
  const calls: string[] = [];
  const triggers: string[] = [];
  const controller = new RuntimeWorkController({
    ...basePort(calls),
    posSettingsSync: {
      async requestSync(trigger) {
        triggers.push(trigger);
      },
    },
  });

  await controller.onApplicationStarted();
  await controller.onForeground();
  await controller.onNetworkChanged(false);
  await controller.onNetworkChanged(true);
  controller.onReceiptProfileTimer();

  assert.deepEqual(triggers, ["startup", "foreground", "network", "timer"]);
});

test("收银端设置同步：联网变化先报告 online / offline，再触发同步（恢复联网时先报在线）", async () => {
  const events: string[] = [];
  const controller = new RuntimeWorkController({
    ...basePort([]),
    posSettingsSync: {
      async requestSync(trigger) {
        events.push(`sync:${trigger}`);
      },
      reportConnectivity(isOnline) {
        events.push(`connectivity:${isOnline}`);
      },
    },
  });

  await controller.onNetworkChanged(false);
  await controller.onNetworkChanged(true);

  assert.deepEqual(events, ["connectivity:false", "connectivity:true", "sync:network"]);
});

test("收银端设置同步挂起、同步抛错或 reject，都不影响订单同步与外设队列；联网报告抛错同样被隔离", async () => {
  const calls: string[] = [];
  const hanging = new RuntimeWorkController({
    ...basePort(calls),
    posSettingsSync: { requestSync: () => new Promise(() => undefined) },
  });
  await hanging.onApplicationStarted();
  assert.deepEqual(calls, ["sync-start", "hardware"]);

  const crashing = new RuntimeWorkController({
    ...basePort(calls),
    posSettingsSync: {
      requestSync() {
        throw new Error("entry crashed");
      },
      reportConnectivity() {
        throw new Error("report crashed");
      },
    },
  });
  await crashing.onApplicationStarted();
  await crashing.onForeground();
  await crashing.onNetworkChanged(true);
  crashing.onReceiptProfileTimer();

  const rejecting = new RuntimeWorkController({
    ...basePort(calls),
    posSettingsSync: { requestSync: async () => { throw new Error("rejected"); } },
  });
  await rejecting.onApplicationStarted();
  await rejecting.onNetworkChanged(true);
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(calls.filter((call) => call === "sync-network:true").length, 2);
});

test("未提供收银端设置同步入口（设备未就绪或旧组合）时全部静默跳过", async () => {
  const calls: string[] = [];
  const controller = new RuntimeWorkController(basePort(calls));
  await controller.onApplicationStarted();
  await controller.onNetworkChanged(false);
  controller.onReceiptProfileTimer();
  assert.deepEqual(calls, ["sync-start", "hardware", "sync-network:false"]);
});

test("套装码清单：启动、回前台、联网恢复、定时都来叫，断网不叫；挂起、reject 不影响订单同步", async () => {
  const calls: string[] = [];
  let requests = 0;
  const controllerWith = (requestSync: () => Promise<unknown>) =>
    new RuntimeWorkController({
      ...basePort(calls),
      setCodeSync: {
        requestSync: () => {
          requests += 1;
          return requestSync();
        },
      },
    });
  const hanging = controllerWith(() => new Promise(() => undefined));

  await hanging.onApplicationStarted();
  assert.equal(requests, 1);
  await hanging.onForeground();
  assert.equal(requests, 2);
  await hanging.onNetworkChanged(false);
  assert.equal(requests, 2);
  await hanging.onNetworkChanged(true);
  assert.equal(requests, 3);
  hanging.onReceiptProfileTimer();
  assert.equal(requests, 4);

  const rejecting = controllerWith(() => Promise.reject(new Error("rejected")));
  await rejecting.onNetworkChanged(true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.filter((call) => call === "sync-network:true").length, 2);
});

function updateWorkPort(
  overrides: {
    timerResult?: () => Promise<"fresh" | "refreshed" | "stale">;
    apkCheck?: (reason: "network" | "timer") => Promise<unknown>;
  } = {},
) {
  const calls: string[] = [];
  const controller = new RuntimeWorkController({
    sync: {
      async onApplicationStarted() {},
      async onForeground() {},
      async onNetworkChanged(isOnline) {
        calls.push(`sync-network:${isOnline}`);
      },
    },
    fulfilment: {
      async drainAutomaticQueue() {
        calls.push("hardware");
      },
    },
    appUpdates: {
      async refreshOnStartup() {},
      async refreshOnForeground() {},
      async refreshOnNetworkAvailable() {
        calls.push("updates-network");
      },
      async refreshOnTimer(minimumIntervalMs) {
        calls.push(`updates-timer:${minimumIntervalMs}`);
        return overrides.timerResult ? overrides.timerResult() : "refreshed";
      },
    },
    apkUpdates: {
      async check(reason) {
        calls.push(`apk-${reason}`);
        return overrides.apkCheck ? overrides.apkCheck(reason) : "checked";
      },
    },
  });
  return { controller, calls };
}

test("定时检查更新：OTA / 原生策略与 APK 并行检查，不跑同步也不清外设队列", async () => {
  const { controller, calls } = updateWorkPort();
  assert.equal(await controller.onAppUpdateTimer(1_800_000), "ok");
  assert.deepEqual(calls, ["updates-timer:1800000", "apk-timer"]);
});

test("定时检查更新：策略没连上、APK 版本中心读不到或任一边抛错时返回 retry", async () => {
  assert.equal(
    await updateWorkPort({ timerResult: async () => "stale" }).controller.onAppUpdateTimer(1),
    "retry",
  );
  assert.equal(
    await updateWorkPort({ apkCheck: async () => "unreachable" }).controller.onAppUpdateTimer(1),
    "retry",
  );
  assert.equal(
    await updateWorkPort({
      timerResult: async () => {
        throw new Error("boom");
      },
    }).controller.onAppUpdateTimer(1),
    "retry",
  );
  assert.equal(
    await updateWorkPort({ timerResult: async () => "fresh" }).controller.onAppUpdateTimer(1),
    "ok",
  );
});

test("联网恢复时补查 APK 且不等它（可能在长时间下载）；断网不查；APK 检查失败不影响同步", async () => {
  let release!: () => void;
  const pending = new Promise<unknown>((resolve) => {
    release = () => resolve("checked");
  });
  const { controller, calls } = updateWorkPort({ apkCheck: () => pending });
  await controller.onNetworkChanged(true);
  assert.deepEqual(calls, ["apk-network", "sync-network:true", "updates-network"]);
  release();

  const offline = updateWorkPort();
  await offline.controller.onNetworkChanged(false);
  assert.deepEqual(offline.calls, ["sync-network:false"]);

  const failing = updateWorkPort({
    apkCheck: async () => {
      throw new Error("apk down");
    },
  });
  await failing.controller.onNetworkChanged(true);
  assert.ok(failing.calls.includes("updates-network"));
});

test("没有 APK 服务（iPad）或旧组合没有定时入口时，定时检查静默返回 ok", async () => {
  const controller = new RuntimeWorkController({
    sync: {
      async onApplicationStarted() {},
      async onForeground() {},
      async onNetworkChanged() {},
    },
    fulfilment: { async drainAutomaticQueue() {} },
    appUpdates: {
      async refreshOnStartup() {},
      async refreshOnForeground() {},
      async refreshOnNetworkAvailable() {},
    },
    apkUpdates: null,
  });
  assert.equal(await controller.onAppUpdateTimer(1), "ok");
});

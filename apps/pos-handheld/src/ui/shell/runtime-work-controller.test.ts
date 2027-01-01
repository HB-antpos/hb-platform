import assert from "node:assert/strict";
import test from "node:test";

import { RuntimeWorkController, type RuntimeBackgroundWorkPort } from "./runtime-work-controller";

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

test("总部设置同步：启动、回前台、联网恢复、定时各带对应触发源；断网不发请求", async () => {
  const calls: string[] = [];
  const triggers: string[] = [];
  const controller = new RuntimeWorkController({
    ...basePort(calls),
    posSettingsSync: {
      async requestSync(trigger) {
        triggers.push(trigger);
      },
      reportConnectivity() {},
    },
  });

  await controller.onApplicationStarted();
  await controller.onForeground();
  await controller.onNetworkChanged(false);
  await controller.onNetworkChanged(true);
  controller.onReceiptProfileTimer();

  assert.deepEqual(triggers, ["startup", "foreground", "network", "timer"]);
});

test("总部设置同步：联网状态先于同步触发上报，离线也上报", async () => {
  const events: string[] = [];
  const controller = new RuntimeWorkController({
    ...basePort([]),
    posSettingsSync: {
      async requestSync(trigger) {
        events.push(`sync:${trigger}`);
      },
      reportConnectivity(isOnline) {
        events.push(`online:${isOnline}`);
      },
    },
  });

  await controller.onNetworkChanged(false);
  await controller.onNetworkChanged(true);

  // 恢复联网时必须先告知在线，再发起同步，否则第一次同步仍按离线处理。
  assert.deepEqual(events, ["online:false", "online:true", "sync:network"]);
});

test("总部设置同步挂起、抛错、reject 或上报联网时抛错，都不影响订单同步与更新检查", async () => {
  const calls: string[] = [];
  const makeController = (posSettingsSync: RuntimeBackgroundWorkPort["posSettingsSync"]) =>
    new RuntimeWorkController({
      ...basePort(calls),
      appUpdates: {
        async refreshOnStartup() {
          calls.push("updates-start");
        },
        async refreshOnForeground() {},
        async refreshOnNetworkAvailable() {
          calls.push("updates-network");
        },
      },
      posSettingsSync,
    });

  await makeController({
    requestSync: () => new Promise(() => undefined),
    reportConnectivity() {},
  }).onApplicationStarted();
  await makeController({
    requestSync() {
      throw new Error("sync entry crashed");
    },
    reportConnectivity() {
      throw new Error("report crashed");
    },
  }).onNetworkChanged(true);
  await makeController({
    requestSync: async () => {
      throw new Error("rejected");
    },
    reportConnectivity() {},
  }).onForeground();
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(calls, [
    "sync-start", "hardware", "updates-start",
    "sync-network:true", "updates-network",
    "sync-foreground", "hardware",
  ]);
});

test("未提供总部设置同步入口时静默跳过", async () => {
  const controller = new RuntimeWorkController(basePort([]));
  await controller.onApplicationStarted();
  await controller.onForeground();
  await controller.onNetworkChanged(true);
  await controller.onNetworkChanged(false);
  controller.onReceiptProfileTimer();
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

import assert from "node:assert/strict";
import test from "node:test";

import type { BleScannerStorage } from "../ble/ble-scanner-controller";
import { BLE_FRAME_IDLE_MS, type SavedBleScanner } from "../ble/ble-scanner-core";
import { BleScannerService } from "../ble/ble-scanner-service";
import { HidScannerRouter } from "../hid-scanner";

import {
  SPP_ATTENTION_AFTER_MS,
  SPP_IDLE_RETRY_AFTER_MS,
  SPP_IDLE_RETRY_DELAY_MS,
  SPP_RECONNECT_DELAYS_MS,
  SPP_SERVICE_UUID,
  SppScannerController,
  type SppScannerTransport,
} from "./spp-scanner-controller";

const ADDRESS = "AA:BB:CC:DD:EE:01";

const savedScanner: SavedBleScanner = {
  version: 1,
  peripheralId: ADDRESS,
  name: "SPP Gun",
  alias: null,
  profileId: null,
  serviceUuid: SPP_SERVICE_UUID,
  notifyUuid: SPP_SERVICE_UUID,
  autoReconnect: true,
  savedAt: "2026-12-03T00:00:00.000Z",
};

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

function failure(code: string) {
  return Object.assign(new Error(code), { code });
}

function harness(initial: SavedBleScanner | null = savedScanner) {
  let clock = 1_000;
  let stored = initial;
  const timers = new Map<number, { callback: () => void; ms: number }>();
  let timerId = 0;
  const dataListeners = new Set<Parameters<SppScannerTransport["onData"]>[0]>();
  const lostListeners = new Set<(address: string) => void>();
  const connects: string[] = [];
  let disconnects = 0;
  let permission = true;
  /** 下一次 connect 的结果；取完后默认成功。 */
  const outcomes: (Error | "hang")[] = [];
  let releaseHang: (() => void) | null = null;

  const transport: SppScannerTransport = {
    ensurePermission: async () => permission,
    listPairedDevices: async () => [
      { address: "aa:bb:cc:dd:ee:02", name: "Zed" },
      { address: ADDRESS, name: "SPP Gun" },
      { address: "AA:BB:CC:DD:EE:03", name: "Receipt Printer" },
    ],
    connect: async (address) => {
      connects.push(address);
      const outcome = outcomes.shift();
      if (outcome === "hang") {
        await new Promise<void>((resolve) => {
          releaseHang = resolve;
        });
      } else if (outcome) {
        throw outcome;
      }
    },
    disconnect: async () => {
      disconnects += 1;
    },
    onData: (listener) => {
      dataListeners.add(listener);
      return () => dataListeners.delete(listener);
    },
    onDisconnected: (listener) => {
      lostListeners.add(listener);
      return () => lostListeners.delete(listener);
    },
  };
  const storage: BleScannerStorage = {
    load: async () => stored,
    save: async (value) => {
      stored = value;
    },
  };
  const controller = new SppScannerController({
    transport,
    storage,
    now: () => clock,
    setTimer: (callback, ms) => {
      timerId += 1;
      timers.set(timerId, { callback, ms });
      return timerId;
    },
    clearTimer: (handle) => void timers.delete(handle as number),
  });

  return {
    controller,
    transport,
    connects,
    outcomes,
    timers,
    get stored() {
      return stored;
    },
    get disconnects() {
      return disconnects;
    },
    set permission(value: boolean) {
      permission = value;
    },
    releaseHang: () => releaseHang?.(),
    /** 触发所有该间隔的定时器（用来跑拼帧器的空闲超时）。 */
    fireTimersOf: (ms: number) => {
      for (const [id, timer] of [...timers]) {
        if (timer.ms !== ms) continue;
        timers.delete(id);
        timer.callback();
      }
    },
    advance: (ms: number) => {
      clock += ms;
    },
    /** 触发唯一待定的重连定时器，返回它的间隔。 */
    fireRetry: async () => {
      const entry = [...timers.entries()].at(-1);
      assert.ok(entry, "没有待定定时器");
      timers.delete(entry[0]);
      entry[1].callback();
      await settle();
      return entry[1].ms;
    },
    send: (text: string, address = ADDRESS) =>
      dataListeners.forEach((listener) =>
        listener(address, [...Buffer.from(text, "latin1")], clock),
      ),
    drop: (address = ADDRESS) => lostListeners.forEach((listener) => listener(address)),
    listenerCount: () => dataListeners.size + lostListeners.size,
  };
}

test("a saved scanner connects on start and bytes become whole codes", async () => {
  const spp = harness();
  const scans: [string, string][] = [];
  spp.controller.subscribeScans((scan) => scans.push([scan.frame.value, scan.kind]));

  await spp.controller.start();
  assert.equal(spp.controller.getStatus().state, "ready");
  spp.send("93000000");
  spp.send("12345\r\n");
  spp.send("%%SpecCodeAC\r");
  spp.send("999\r", "11:22:33:44:55:66");

  assert.deepEqual(scans, [
    ["9300000012345", "barcode"],
    ["%%SpecCodeAC", "setting-code"],
  ]);
  assert.equal(spp.controller.getStatus().lastScanValue, "%%SpecCodeAC");
});

test("without a saved scanner nothing connects", async () => {
  const spp = harness(null);

  await spp.controller.start();

  assert.equal(spp.controller.getStatus().state, "not-paired");
  assert.deepEqual(spp.connects, []);
});

test("a dropped link retries with growing delays until the scanner returns", async () => {
  const spp = harness();
  await spp.controller.start();
  spp.outcomes.push(failure("SPP_CONNECT_FAILED"), failure("SPP_CONNECT_FAILED"));

  spp.drop();
  assert.equal(spp.controller.getStatus().state, "reconnecting");
  const delays = [await spp.fireRetry(), await spp.fireRetry(), await spp.fireRetry()];

  assert.deepEqual(delays, SPP_RECONNECT_DELAYS_MS.slice(0, 3));
  assert.equal(spp.controller.getStatus().state, "ready");
  assert.equal(spp.timers.size, 0);
});

// 扫码枪睡着时每次连接尝试本身要等约 6.5 秒超时，间隔越短，唤醒后等得越少。
test("a sleeping scanner is retried every few seconds, and slowly only after a long absence", async () => {
  const spp = harness();
  await spp.controller.start();
  for (let index = 0; index < 20; index += 1) spp.outcomes.push(failure("SPP_CONNECT_FAILED"));
  spp.drop();

  const delays: number[] = [];
  for (let index = 0; index < 5; index += 1) delays.push(await spp.fireRetry());
  assert.deepEqual(delays, [1_000, 2_000, 3_000, 3_000, 3_000]);

  spp.advance(SPP_IDLE_RETRY_AFTER_MS);
  await spp.fireRetry();
  assert.equal(await spp.fireRetry(), SPP_IDLE_RETRY_DELAY_MS);

  // 回到前台说明有人在用这台平板：重新按快节奏找枪。
  spp.controller.resume();
  await settle();
  assert.equal([...spp.timers.values()].at(-1)?.ms, 1_000);
});

test("a half code is discarded with the link instead of joining the next scan", async () => {
  const spp = harness();
  const values: string[] = [];
  spp.controller.subscribeScans((scan) => values.push(scan.frame.value));
  await spp.controller.start();

  spp.send("1111");
  spp.drop();
  // 拼帧器的空闲超时在掉线后仍可能到点，不能把半截码当整码发出去。
  spp.fireTimersOf(BLE_FRAME_IDLE_MS);
  await spp.fireRetry();
  spp.send("2222\r");

  assert.deepEqual(values, ["2222"]);
});

test("attention is raised only after a long outage", async () => {
  const spp = harness();
  await spp.controller.start();
  spp.outcomes.push(failure("SPP_CONNECT_FAILED"), failure("SPP_CONNECT_FAILED"));
  spp.drop();
  await spp.fireRetry();
  assert.equal(spp.controller.getStatus().attention, false);

  spp.advance(SPP_ATTENTION_AFTER_MS);
  await spp.fireRetry();

  assert.equal(spp.controller.getStatus().attention, true);
});

test("bluetooth off keeps retrying; an unpaired or unauthorised scanner does not", async () => {
  const off = harness();
  off.outcomes.push(failure("SPP_BLUETOOTH_OFF"));
  await off.controller.start();
  assert.equal(off.controller.getStatus().state, "bluetooth-off");
  assert.equal(off.timers.size, 1);

  const unpaired = harness();
  unpaired.outcomes.push(failure("SPP_NOT_PAIRED"));
  await unpaired.controller.start();
  assert.equal(unpaired.controller.getStatus().state, "disconnected");
  assert.equal(unpaired.timers.size, 0);

  const denied = harness();
  denied.permission = false;
  await denied.controller.start();
  assert.equal(denied.controller.getStatus().state, "unauthorized");
  assert.deepEqual(denied.connects, []);
  assert.equal(denied.timers.size, 0);
});

test("a manual disconnect stays disconnected until the cashier reconnects", async () => {
  const spp = harness();
  await spp.controller.start();

  await spp.controller.disconnect();
  spp.controller.resume();
  await settle();
  assert.equal(spp.controller.getStatus().state, "disconnected");
  assert.equal(spp.connects.length, 1);

  await spp.controller.reconnect();
  assert.equal(spp.controller.getStatus().state, "ready");
  assert.equal(spp.connects.length, 2);
});

test("background stops retrying and returning to the foreground retries at once", async () => {
  const spp = harness();
  spp.outcomes.push(failure("SPP_CONNECT_FAILED"));
  await spp.controller.start();

  spp.controller.pause();
  assert.equal(spp.timers.size, 0);
  spp.controller.resume();
  await settle();

  assert.equal(spp.controller.getStatus().state, "ready");
});

test("a connection that resolves after a disconnect is ignored", async () => {
  const spp = harness();
  spp.outcomes.push("hang");
  const started = spp.controller.start();
  await settle();

  const disconnected = spp.controller.disconnect();
  spp.releaseHang();
  await Promise.all([started, disconnected]);

  assert.equal(spp.controller.getStatus().state, "disconnected");
  assert.ok(spp.disconnects >= 1);
});

test("pairing saves only after a successful connection", async () => {
  const spp = harness(null);
  await spp.controller.start();
  const device = { id: "aa:bb:cc:dd:ee:02", name: "Zed", rssi: null, serviceUuids: [] };

  spp.outcomes.push(failure("SPP_CONNECT_FAILED"));
  // 经函数读取：直接断言 spp.stored 为 null 会让类型一路收窄下去。
  const stored = (): SavedBleScanner | null => spp.stored;
  await assert.rejects(spp.controller.pair(device), { code: "SPP_CONNECT_FAILED" });
  assert.equal(stored(), null);
  assert.equal(spp.controller.getStatus().state, "not-paired");

  await spp.controller.pair(device);
  assert.equal(stored()?.peripheralId, "AA:BB:CC:DD:EE:02");
  assert.equal(spp.controller.getStatus().state, "ready");

  await spp.controller.setAlias("Counter 1");
  assert.equal(stored()?.alias, "Counter 1");

  await spp.controller.forget();
  assert.equal(stored(), null);
  assert.equal(spp.controller.getStatus().state, "not-paired");
});

test("discovery lists paired devices by name and leaves out excluded ones", async () => {
  const spp = harness(null);
  const lists: string[][] = [];

  spp.controller.startDiscovery((devices) => lists.push(devices.map((device) => device.id)), {
    excludeIds: ["aa:bb:cc:dd:ee:03"],
  });
  await settle();

  assert.deepEqual(lists, [[ADDRESS, "AA:BB:CC:DD:EE:02"]]);
});

test("dispose releases the link and every subscription", async () => {
  const spp = harness();
  spp.outcomes.push(failure("SPP_CONNECT_FAILED"));
  await spp.controller.start();

  spp.controller.dispose();

  assert.equal(spp.listenerCount(), 0);
  assert.equal(spp.timers.size, 0);
  assert.ok(spp.disconnects >= 1);
});

test("through the shared scanner service a code reaches the page that holds the scan context", async () => {
  const spp = harness();
  const router = new HidScannerRouter();
  const service = new BleScannerService({ controller: spp.controller, router });
  const received: [string, string][] = [];
  let undelivered = 0;
  router.subscribeRouted((event) => received.push([event.value, event.source]));
  service.subscribeUndelivered(() => {
    undelivered += 1;
  });
  service.start();
  await settle();

  // 没有页面持有扫码场景（付款中等）：丢弃并提示一次。
  spp.send("1111\r");
  const release = router.acquireContext("product");
  spp.send("2222\r");
  release();

  assert.deepEqual(received, [["2222", "ble"]]);
  assert.equal(undelivered, 1);
  service.dispose();
});

import assert from "node:assert/strict";
import test from "node:test";

import type { BleScannerStatus } from "../ble/ble-scanner-controller";
import type { SavedBleScanner } from "../ble/ble-scanner-core";

import {
  isPausedForSerial,
  isSameScanner,
  pauseBleWhileSerial,
} from "./pause-ble-while-serial";

const saved = (peripheralId: string) => ({ peripheralId }) as SavedBleScanner;

function port(initial: Pick<BleScannerStatus, "saved" | "state">) {
  let status = initial;
  const listeners = new Set<() => void>();
  const calls: string[] = [];
  const publish = (next: Partial<typeof initial>) => {
    status = { ...status, ...next };
    listeners.forEach((listener) => listener());
  };
  return {
    calls,
    publish,
    listenerCount: () => listeners.size,
    getStatus: () => status,
    subscribeStatus: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    disconnect: async () => {
      calls.push("disconnect");
      publish({ state: "disconnected" });
    },
    reconnect: async () => {
      calls.push("reconnect");
      publish({ state: "connecting" });
    },
  };
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

// 0047 实测 EY-016Z：低功耗地址 AA:FC:97:2F:18:30，经典蓝牙地址 AA:FD:97:2F:18:30，只差第二段。
test("a dual-mode scanner is matched although its two addresses differ near the front", () => {
  assert.equal(isSameScanner(saved("aa:fc:97:2f:18:30"), saved("AA:FD:97:2F:18:30")), true);
  assert.equal(isSameScanner(saved("AA:FD:97:2F:18:30"), saved("aa:fd:97:2f:18:30")), true);
  assert.equal(isSameScanner(null, saved("AA:FD:97:2F:18:30")), false);
});

test("another unit of the same model is not mistaken for this one", () => {
  // 同批次的另一把枪差在后四段。
  assert.equal(isSameScanner(saved("AA:FC:97:2F:18:31"), saved("AA:FD:97:2F:18:30")), false);
  assert.equal(isSameScanner(saved("AA:FC:97:2E:18:30"), saved("AA:FD:97:2F:18:30")), false);
  // iOS 的外设 ID 是 UUID，不按地址段比较。
  assert.equal(
    isSameScanner(saved("D2DA1459-BCE1-0B6C-B7A7-8DE157AA9C2E"), saved("AA:FD:97:2F:18:30")),
    false,
  );
});

test("the BLE link of a scanner now used over serial is stopped, and restored once forgotten", async () => {
  const ble = port({ saved: saved("AA:FC:97:2F:18:30"), state: "reconnecting" });
  const serial = port({ saved: null, state: "not-paired" });
  const stop = pauseBleWhileSerial(ble, serial);
  assert.deepEqual(ble.calls, []);
  assert.equal(isPausedForSerial(ble), false);

  serial.publish({ saved: saved("AA:FD:97:2F:18:30"), state: "ready" });
  await settle();
  // 卡片据此说明为什么停了、并禁用「重新连接」。
  assert.equal(isPausedForSerial(ble), true);
  // 回到前台时 BLE 控制器会自己再试：再停一次。
  ble.publish({ state: "connecting" });
  await settle();
  assert.deepEqual(ble.calls, ["disconnect", "disconnect"]);

  serial.publish({ saved: null, state: "not-paired" });
  await settle();
  assert.deepEqual(ble.calls, ["disconnect", "disconnect", "reconnect"]);
  assert.equal(isPausedForSerial(ble), false);

  stop();
  assert.equal(ble.listenerCount() + serial.listenerCount(), 0);
});

test("another scanner, or one the cashier already disconnected, is left alone", async () => {
  const other = port({ saved: saved("11:22:33:44:55:66"), state: "ready" });
  const serial = port({ saved: saved("AA:FD:97:2F:18:30"), state: "ready" });
  pauseBleWhileSerial(other, serial);

  const manual = port({ saved: saved("AA:FD:97:2F:18:30"), state: "disconnected" });
  pauseBleWhileSerial(manual, serial);
  serial.publish({ saved: null, state: "not-paired" });
  await settle();

  assert.deepEqual(other.calls, []);
  assert.deepEqual(manual.calls, []);
  assert.equal(isPausedForSerial(other), false);
});

test("without both services there is nothing to coordinate", () => {
  const ble = port({ saved: saved("AA:FD:97:2F:18:30"), state: "ready" });
  pauseBleWhileSerial(ble, null)();
  pauseBleWhileSerial(null, ble)();
  assert.equal(ble.listenerCount(), 0);
});

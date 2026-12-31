import { afterEach, expect, jest, test } from "@jest/globals";
import { act, cleanup, render } from "@testing-library/react-native";

import { BleScannerStatusBridge } from "./ble-scanner-status-bridge";
import { usePosShellStore } from "./pos-shell-store";

import type { BleScannerStatus } from "@/core/peripherals/scanner/ble/ble-scanner-controller";

let mockRuntime: any;

jest.mock("@/core/runtime/pos-runtime-context", () => ({
  usePosRuntime: () => mockRuntime,
}));

function status(overrides: Partial<BleScannerStatus> = {}): BleScannerStatus {
  return {
    state: "ready",
    saved: null,
    batteryLevel: 80,
    rssi: -55,
    lastScanAt: null,
    lastScanValue: null,
    attention: false,
    lastErrorCode: null,
    ...overrides,
  };
}

/** 假 BLE 服务：getStatus 给初值，subscribeStatus 记录监听器，测试里手动推送。 */
function fakeBle(initial: BleScannerStatus) {
  let listener: ((next: BleScannerStatus) => void) | null = null;
  const unsubscribe = jest.fn(() => {
    listener = null;
  });
  return {
    getStatus: jest.fn(() => initial),
    subscribeStatus: jest.fn((next: (value: BleScannerStatus) => void) => {
      listener = next;
      return unsubscribe;
    }),
    push: (next: BleScannerStatus) => listener?.(next),
    reconnect: jest.fn(async () => undefined),
    unsubscribe,
  };
}

afterEach(() => {
  cleanup();
  mockRuntime = null;
  usePosShellStore.getState().reset();
});

test("挂载时先读一次初值（subscribeStatus 不会立即回调），之后跟随推送更新", async () => {
  const ble = fakeBle(status({ state: "connecting", batteryLevel: null }));
  mockRuntime = { services: { scanner: { ble } } };

  await render(<BleScannerStatusBridge />);
  expect(usePosShellStore.getState().bleScanner).toEqual({
    state: "connecting",
    batteryLevel: null,
    attention: false,
    transport: "ble",
  });

  await act(async () => {
    ble.push(status({ state: "ready", batteryLevel: 90 }));
  });
  expect(usePosShellStore.getState().bleScanner).toEqual({
    state: "ready",
    batteryLevel: 90,
    attention: false,
    transport: "ble",
  });
});

test("只有 RSSI / 最近扫码时间变化时不重写 store，避免顶栏无意义重渲染", async () => {
  const ble = fakeBle(status());
  mockRuntime = { services: { scanner: { ble } } };
  await render(<BleScannerStatusBridge />);

  const before = usePosShellStore.getState().bleScanner;
  await act(async () => {
    ble.push(status({ rssi: -80, lastScanAt: 123, lastScanValue: "9300000000000" }));
  });
  expect(usePosShellStore.getState().bleScanner).toBe(before);
});

test("没有 BLE 服务（旧原生包）时状态保持 null；卸载时退订并清空", async () => {
  mockRuntime = { services: { scanner: { ble: null } } };
  const none = await render(<BleScannerStatusBridge />);
  expect(usePosShellStore.getState().bleScanner).toBeNull();
  await none.unmount();

  const ble = fakeBle(status());
  mockRuntime = { services: { scanner: { ble } } };
  const screen = await render(<BleScannerStatusBridge />);
  expect(usePosShellStore.getState().bleScanner).not.toBeNull();
  await screen.unmount();
  expect(ble.unsubscribe).toHaveBeenCalledTimes(1);
  expect(usePosShellStore.getState().bleScanner).toBeNull();
});

test("注册顶栏重连入口：调用即转给 BLE 服务；重连失败不抛出；卸载时清空", async () => {
  const ble = fakeBle(status({ state: "sleeping", batteryLevel: null }));
  mockRuntime = { services: { scanner: { ble } } };
  const screen = await render(<BleScannerStatusBridge />);

  const reconnect = usePosShellStore.getState().bleScannerReconnect;
  expect(reconnect).not.toBeNull();
  reconnect?.();
  expect(ble.reconnect).toHaveBeenCalledTimes(1);

  ble.reconnect.mockImplementationOnce(async () => {
    throw new Error("connect-timeout");
  });
  expect(() => reconnect?.()).not.toThrow();
  await act(async () => {
    await Promise.resolve();
  });

  await screen.unmount();
  expect(usePosShellStore.getState().bleScannerReconnect).toBeNull();
});

test("没有 BLE 服务时不注册重连入口", async () => {
  mockRuntime = { services: { scanner: { ble: null } } };
  await render(<BleScannerStatusBridge />);
  expect(usePosShellStore.getState().bleScannerReconnect).toBeNull();
});

test("保存了经典蓝牙串口枪时顶栏以它为准，重连也走它；忘记后回到 BLE", async () => {
  const saved = { peripheralId: "AA:BB:CC:DD:EE:FF" } as BleScannerStatus["saved"];
  const ble = fakeBle(status({ state: "not-paired", batteryLevel: null }));
  let sppStatus = status({ state: "reconnecting", batteryLevel: null, saved });
  let sppListener: (() => void) | null = null;
  const spp = {
    getStatus: () => sppStatus,
    subscribeStatus: (listener: () => void) => {
      sppListener = listener;
      return () => {
        sppListener = null;
      };
    },
    reconnect: jest.fn(async () => undefined),
  };
  mockRuntime = { services: { scanner: { ble, spp } } };

  await render(<BleScannerStatusBridge />);
  expect(usePosShellStore.getState().bleScanner?.state).toBe("reconnecting");
  // 顶栏显示串口枪时连接方式是经典蓝牙，图标随之换成经典蓝牙。
  expect(usePosShellStore.getState().bleScanner?.transport).toBe("spp");
  usePosShellStore.getState().bleScannerReconnect?.();
  expect(spp.reconnect).toHaveBeenCalledTimes(1);
  expect(ble.reconnect).not.toHaveBeenCalled();

  await act(async () => {
    sppStatus = status({ state: "not-paired", batteryLevel: null });
    sppListener?.();
  });
  expect(usePosShellStore.getState().bleScanner?.state).toBe("not-paired");
  // 忘记串口枪后回到 BLE 枪，连接方式也跟着回到低功耗蓝牙。
  expect(usePosShellStore.getState().bleScanner?.transport).toBe("ble");
});

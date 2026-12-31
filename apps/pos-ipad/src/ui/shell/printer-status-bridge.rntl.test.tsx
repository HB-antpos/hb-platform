import { afterEach, expect, jest, test } from "@jest/globals";
import { act, cleanup, render } from "@testing-library/react-native";

import { usePosShellStore } from "./pos-shell-store";
import { PrinterStatusBridge } from "./printer-status-bridge";

import type { PrinterStatus } from "@/core/contracts";

let mockRuntime: any;

jest.mock("@/core/runtime/pos-runtime-context", () => ({
  usePosRuntime: () => mockRuntime,
}));

/** 假打印机状态观察者：记录监听器，测试里手动推送状态。 */
function fakeObserver() {
  let listener: ((status: PrinterStatus) => void) | null = null;
  const unsubscribe = jest.fn(() => {
    listener = null;
  });
  return {
    observeStatus: jest.fn((next: (status: PrinterStatus) => void) => {
      listener = next;
      return unsubscribe;
    }),
    push: (status: PrinterStatus) => listener?.(status),
    unsubscribe,
  };
}

afterEach(() => {
  cleanup();
  mockRuntime = null;
  usePosShellStore.getState().reset();
});

test("打印机连接状态推送到顶栏：就绪 → 断开都跟随", async () => {
  const observer = fakeObserver();
  mockRuntime = { services: { printerStatus: observer } };

  await render(<PrinterStatusBridge />);
  expect(observer.observeStatus).toHaveBeenCalledTimes(1);
  expect(usePosShellStore.getState().printer).toBe("disconnected");

  await act(async () => observer.push("ready"));
  expect(usePosShellStore.getState().printer).toBe("ready");

  await act(async () => observer.push("disconnected"));
  expect(usePosShellStore.getState().printer).toBe("disconnected");
});

test("卸载时退订并把顶栏打印机恢复为未连接", async () => {
  const observer = fakeObserver();
  mockRuntime = { services: { printerStatus: observer } };

  const view = await render(<PrinterStatusBridge />);
  await act(async () => observer.push("ready"));
  expect(usePosShellStore.getState().printer).toBe("ready");

  await view.unmount();
  expect(observer.unsubscribe).toHaveBeenCalledTimes(1);
  expect(usePosShellStore.getState().printer).toBe("disconnected");
});

test("运行时尚未就绪或旧桩没有 printerStatus 时保持未连接、不报错", async () => {
  mockRuntime = { services: null };
  await render(<PrinterStatusBridge />);
  expect(usePosShellStore.getState().printer).toBe("disconnected");
});

/** 假小票设置：get 返回当前已保存的设备 ID，emit 模拟设置页保存后的推送。 */
function fakeReceiptSettings(peripheralId: string | null) {
  let current = peripheralId;
  const listeners = new Set<(settings: { peripheralId: string | null }) => void>();
  return {
    get: jest.fn(async () => ({ peripheralId: current })),
    subscribe: jest.fn((listener: (settings: { peripheralId: string | null }) => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    }),
    emit(next: string | null) {
      current = next;
      for (const listener of listeners) listener({ peripheralId: next });
    },
    listenerCount: () => listeners.size,
  };
}

test("启动时读出已保存打印机的连接方式，设置页保存后跟着换", async () => {
  // jest-expo 默认按 iOS 运行：本机只有低功耗蓝牙，usb: / spp: 前缀也按低功耗蓝牙算。
  const settings = fakeReceiptSettings("spp:00:11:22:33:44:55");
  mockRuntime = { services: { printerStatus: fakeObserver(), receiptSettings: settings } };

  const view = await render(<PrinterStatusBridge />);
  expect(settings.get).toHaveBeenCalled();
  expect(usePosShellStore.getState().printerConnection).toBe("ble");

  // 清除已保存打印机：顶栏只剩打印机图标。
  await act(async () => settings.emit(null));
  expect(usePosShellStore.getState().printerConnection).toBeNull();

  await view.unmount();
  expect(settings.listenerCount()).toBe(0);
  expect(usePosShellStore.getState().printerConnection).toBeNull();
});

test("打印机状态变化时补读设置", async () => {
  const observer = fakeObserver();
  const settings = fakeReceiptSettings(null);
  mockRuntime = { services: { printerStatus: observer, receiptSettings: settings } };

  await render(<PrinterStatusBridge />);
  expect(usePosShellStore.getState().printerConnection).toBeNull();

  // 没经过 subscribe 的写入（例如换店时重置）：下次打印机状态变化时补读出来。
  settings.emit("printer-uuid");
  settings.get.mockClear();
  await act(async () => observer.push("ready"));
  expect(settings.get).toHaveBeenCalledTimes(1);
  expect(usePosShellStore.getState().printerConnection).toBe("ble");
});

test("旧桩没有 receiptSettings 时连接方式为空、不报错", async () => {
  mockRuntime = { services: { printerStatus: fakeObserver() } };
  await render(<PrinterStatusBridge />);
  expect(usePosShellStore.getState().printerConnection).toBeNull();
});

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

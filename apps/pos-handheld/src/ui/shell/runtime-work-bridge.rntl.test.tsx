import { afterEach, describe, expect, jest, test } from "@jest/globals";
import { act, cleanup, render, waitFor } from "@testing-library/react-native";
import { AppState } from "react-native";

import { RuntimeWorkBridge } from "./runtime-work-bridge";

let mockRuntime: any;

jest.mock("@/core/runtime/pos-runtime-context", () => ({
  usePosRuntime: () => mockRuntime,
}));

// 变量名必须以 mock 开头，jest 才允许 mock 工厂引用；各用例按需切换联网状态。
let mockConnectivity = "online";

jest.mock("./pos-shell-store", () => ({
  usePosShellStore: (selector: (state: { connectivity: string }) => unknown) =>
    selector({ connectivity: mockConnectivity }),
}));

afterEach(async () => {
  await cleanup();
  jest.restoreAllMocks();
  jest.useRealTimers();
  mockRuntime = null;
  mockConnectivity = "online";
});

test("常驻前台每 30 分钟检查更新，后台和卸载后不检查", async () => {
  jest.useFakeTimers();
  const refresh = jest.fn(async () => undefined);
  const previous = AppState.currentState;
  mockRuntime = { services: {
    sync: { onApplicationStarted: async () => {}, onForeground: async () => {}, onNetworkChanged: async () => {} },
    fulfilment: { drainAutomaticQueue: async () => {} },
    appUpdates: { refreshOnStartup: async () => {}, refreshOnNetworkAvailable: async () => {}, refreshOnForeground: refresh },
  } };
  try {
    AppState.currentState = "active";
    const screen = await render(<RuntimeWorkBridge />);
    await act(async () => { jest.advanceTimersByTime(30 * 60 * 1_000); });
    expect(refresh).toHaveBeenCalledTimes(1);
    AppState.currentState = "background";
    await act(async () => { jest.advanceTimersByTime(30 * 60 * 1_000); });
    expect(refresh).toHaveBeenCalledTimes(1);
    await screen.unmount();
    AppState.currentState = "active";
    await act(async () => { jest.advanceTimersByTime(30 * 60 * 1_000); });
    expect(refresh).toHaveBeenCalledTimes(1);
  } finally { AppState.currentState = previous; }
});

test("程序日志缺失或 SQLite 日志失败时，启动与联网同步仍照常运行", async () => {
  const started = jest.fn(async () => undefined);
  const network = jest.fn(async (_isOnline: boolean) => undefined);
  mockRuntime = {
    services: {
      sync: {
        onApplicationStarted: started,
        onForeground: async () => undefined,
        onNetworkChanged: network,
      },
      fulfilment: { drainAutomaticQueue: async () => undefined },
    },
  };

  await act(async () => {
    await render(<RuntimeWorkBridge />);
  });
  await waitFor(() => {
    expect(started).toHaveBeenCalledTimes(1);
    expect(network).toHaveBeenCalledWith(true);
  });
});

test("后台同步失败时只 best-effort 记录程序日志，不让 bridge 抛出", async () => {
  const record = jest.fn();
  mockRuntime = {
    services: {
      sync: {
        onApplicationStarted: async () => { throw new Error("sync failure"); },
        onForeground: async () => undefined,
        onNetworkChanged: async () => undefined,
      },
      fulfilment: { drainAutomaticQueue: async () => undefined },
      applicationLog: {
        onApplicationStarted: jest.fn(),
        onForeground: jest.fn(),
        onNetworkChanged: jest.fn(),
        record,
      },
    },
  };

  await act(async () => {
    await render(<RuntimeWorkBridge />);
    await new Promise((resolve) => setImmediate(resolve));
  });
  await waitFor(() => {
    expect(record).toHaveBeenCalledWith(expect.objectContaining({
      level: "Error",
      category: "runtime.background-work",
    }));
  });
});

function receiptProfileServices(
  overrides: Readonly<Record<string, unknown>> = {},
) {
  const requestSync = jest.fn(async (_trigger: string) => undefined);
  return {
    requestSync,
    services: {
      device: "authorized-online",
      sync: {
        onApplicationStarted: async () => undefined,
        onForeground: async () => undefined,
        onNetworkChanged: async () => undefined,
      },
      fulfilment: { drainAutomaticQueue: async () => undefined },
      receiptProfileSync: { requestSync },
      ...overrides,
    },
  };
}

test("设备认证就绪后立即同步一次下发资料，之后前台在线每 60 秒一次，后台与卸载后不再轮询", async () => {
  // 固定为白天：夜间窗口会把周期放慢到 5 分钟，测试不能依赖运行时刻。
  jest.useFakeTimers({ now: new Date(2026, 9, 27, 12, 0, 0) });
  const { requestSync, services } = receiptProfileServices();
  mockRuntime = { services };
  const previous = AppState.currentState;
  try {
    AppState.currentState = "active";
    const screen = await render(<RuntimeWorkBridge />);
    await act(async () => { await Promise.resolve(); });
    // 启动 + 在线（网络状态变化）各触发一次，控制器内部单飞合并
    expect(requestSync).toHaveBeenCalledWith("startup");
    expect(requestSync).toHaveBeenCalledWith("network");
    requestSync.mockClear();

    await act(async () => { jest.advanceTimersByTime(59_000); });
    expect(requestSync).not.toHaveBeenCalled();
    await act(async () => { jest.advanceTimersByTime(1_000); });
    expect(requestSync).toHaveBeenCalledTimes(1);
    expect(requestSync).toHaveBeenLastCalledWith("timer");
    await act(async () => { jest.advanceTimersByTime(60_000); });
    expect(requestSync).toHaveBeenCalledTimes(2);

    // 后台不轮询
    AppState.currentState = "background";
    await act(async () => { jest.advanceTimersByTime(180_000); });
    expect(requestSync).toHaveBeenCalledTimes(2);

    // 卸载后停止
    AppState.currentState = "active";
    await screen.unmount();
    await act(async () => { jest.advanceTimersByTime(180_000); });
    expect(requestSync).toHaveBeenCalledTimes(2);
  } finally {
    AppState.currentState = previous;
  }
});

test("夜间（22:00–06:00）小票资料周期检查放慢到 5 分钟（对齐 WPF #926）", async () => {
  jest.useFakeTimers({ now: new Date(2026, 9, 27, 23, 0, 0) });
  const { requestSync, services } = receiptProfileServices();
  mockRuntime = { services };
  const previous = AppState.currentState;
  try {
    AppState.currentState = "active";
    const screen = await render(<RuntimeWorkBridge />);
    await act(async () => { await Promise.resolve(); });
    requestSync.mockClear();

    await act(async () => { jest.advanceTimersByTime(4 * 60_000); });
    expect(requestSync).not.toHaveBeenCalledWith("timer");
    await act(async () => { jest.advanceTimersByTime(70_000); });
    expect(requestSync).toHaveBeenCalledWith("timer");
    await screen.unmount();
  } finally {
    AppState.currentState = previous;
  }
});

describe("设备运行状态心跳（对齐 WPF #613）", () => {
  function heartbeatServices(
    overrides: Readonly<Record<string, unknown>> = {},
  ) {
    const report = jest.fn(async () => undefined);
    const { services } = receiptProfileServices();
    return { report, services: { ...services, runtimeStatus: { report }, ...overrides } };
  }

  test("设备已认证且在线：立即上报一次，白天每 30 秒一次，卸载后停止", async () => {
    jest.useFakeTimers({ now: new Date(2026, 9, 27, 12, 0, 0) });
    const { report, services } = heartbeatServices();
    mockRuntime = { services };
    const previous = AppState.currentState;
    try {
      AppState.currentState = "active";
      const screen = await render(<RuntimeWorkBridge />);
      await act(async () => { await Promise.resolve(); });
      expect(report).toHaveBeenCalledTimes(1);
      await act(async () => { jest.advanceTimersByTime(30_000); });
      expect(report).toHaveBeenCalledTimes(2);
      await screen.unmount();
      await act(async () => { jest.advanceTimersByTime(120_000); });
      expect(report).toHaveBeenCalledTimes(2);
    } finally {
      AppState.currentState = previous;
    }
  });

  test("夜间放慢到 5 分钟；后台不发；设备未认证或离线不发；上报失败被吞掉", async () => {
    jest.useFakeTimers({ now: new Date(2026, 9, 27, 23, 0, 0) });
    const { report, services } = heartbeatServices();
    report.mockRejectedValue(new Error("offline"));
    mockRuntime = { services };
    const previous = AppState.currentState;
    try {
      AppState.currentState = "active";
      const screen = await render(<RuntimeWorkBridge />);
      await act(async () => { await Promise.resolve(); });
      expect(report).toHaveBeenCalledTimes(1);
      await act(async () => { jest.advanceTimersByTime(4 * 60_000); });
      expect(report).toHaveBeenCalledTimes(1);
      await act(async () => { jest.advanceTimersByTime(70_000); });
      expect(report).toHaveBeenCalledTimes(2);
      AppState.currentState = "background";
      await act(async () => { jest.advanceTimersByTime(10 * 60_000); });
      expect(report).toHaveBeenCalledTimes(2);
      await screen.unmount();

      for (const device of ["registration-required", "pending-approval", "locked"]) {
        const locked = heartbeatServices({ device });
        mockRuntime = { services: locked.services };
        AppState.currentState = "active";
        const view = await render(<RuntimeWorkBridge />);
        await act(async () => { jest.advanceTimersByTime(10 * 60_000); });
        expect(locked.report).not.toHaveBeenCalled();
        await view.unmount();
      }
    } finally {
      AppState.currentState = previous;
    }
  });
});

test("设备尚未认证（待注册、待审批、已锁定）时不暴露下发资料同步：启动与定时都不请求", async () => {
  // 固定为白天：夜间周期是 5 分钟，180 秒内本来就不会触发定时同步，断言会失去意义。
  jest.useFakeTimers({ now: new Date(2026, 9, 27, 12, 0, 0) });
  for (const device of ["registration-required", "pending-approval", "locked"]) {
    const { requestSync, services } = receiptProfileServices({ device });
    mockRuntime = { services };
    const previous = AppState.currentState;
    try {
      AppState.currentState = "active";
      const screen = await render(<RuntimeWorkBridge />);
      await act(async () => { await Promise.resolve(); });
      await act(async () => { jest.advanceTimersByTime(180_000); });
      expect(requestSync).not.toHaveBeenCalled();
      await screen.unmount();
    } finally {
      AppState.currentState = previous;
    }
  }
});

test("离线时不轮询下发资料（继续使用本机资料），联网状态恢复后立即补一次并恢复定时", async () => {
  // 固定为白天：夜间窗口会把 60 秒周期放慢到 5 分钟，不固定时间时 CI 在 22:00–06:00 跑必挂。
  jest.useFakeTimers({ now: new Date(2026, 9, 27, 12, 0, 0) });
  const { requestSync, services } = receiptProfileServices();
  mockRuntime = { services };
  mockConnectivity = "offline";
  const previous = AppState.currentState;
  try {
    AppState.currentState = "active";
    const screen = await render(<RuntimeWorkBridge />);
    await act(async () => { await Promise.resolve(); });
    requestSync.mockClear();
    await act(async () => { jest.advanceTimersByTime(180_000); });
    expect(requestSync).not.toHaveBeenCalledWith("timer");
    expect(requestSync).not.toHaveBeenCalledWith("network");

    mockConnectivity = "online";
    await screen.rerender(<RuntimeWorkBridge />);
    await act(async () => { await Promise.resolve(); });
    expect(requestSync).toHaveBeenCalledWith("network");
    requestSync.mockClear();
    await act(async () => { jest.advanceTimersByTime(60_000); });
    expect(requestSync).toHaveBeenCalledWith("timer");
  } finally {
    AppState.currentState = previous;
  }
});

test("回到前台立即触发一次下发资料同步", async () => {
  const { requestSync, services } = receiptProfileServices();
  mockRuntime = { services };
  const previous = AppState.currentState;
  const listeners: ((state: string) => void)[] = [];
  jest.spyOn(AppState, "addEventListener").mockImplementation(((
    _event: string,
    listener: (state: string) => void,
  ) => {
    listeners.push(listener);
    return { remove: jest.fn() };
  }) as never);
  try {
    AppState.currentState = "background";
    await render(<RuntimeWorkBridge />);
    await act(async () => { await Promise.resolve(); });
    requestSync.mockClear();

    await act(async () => { listeners.forEach((listener) => listener("active")); });
    expect(requestSync).toHaveBeenCalledWith("foreground");
  } finally {
    AppState.currentState = previous;
  }
});

function posSettingsServices(
  overrides: Readonly<Record<string, unknown>> = {},
) {
  const requestSync = jest.fn(async (_trigger: string) => undefined);
  const reportConnectivity = jest.fn((_isOnline: boolean) => undefined);
  const { services } = receiptProfileServices();
  return {
    requestSync,
    reportConnectivity,
    services: {
      ...services,
      posSettingsSync: { requestSync, reportConnectivity },
      ...overrides,
    },
  };
}

test("总部设置：联网状态 online / offline 变化都同步给服务，checking 不报告", async () => {
  jest.useFakeTimers({ now: new Date(2026, 9, 27, 12, 0, 0) });
  const { reportConnectivity, services } = posSettingsServices();
  mockRuntime = { services };
  mockConnectivity = "checking";
  const previous = AppState.currentState;
  try {
    AppState.currentState = "active";
    const screen = await render(<RuntimeWorkBridge />);
    await act(async () => { await Promise.resolve(); });
    expect(reportConnectivity).not.toHaveBeenCalled();

    mockConnectivity = "online";
    await screen.rerender(<RuntimeWorkBridge />);
    await act(async () => { await Promise.resolve(); });
    expect(reportConnectivity).toHaveBeenLastCalledWith(true);

    mockConnectivity = "offline";
    await screen.rerender(<RuntimeWorkBridge />);
    await act(async () => { await Promise.resolve(); });
    expect(reportConnectivity).toHaveBeenLastCalledWith(false);

    mockConnectivity = "checking";
    reportConnectivity.mockClear();
    await screen.rerender(<RuntimeWorkBridge />);
    await act(async () => { await Promise.resolve(); });
    expect(reportConnectivity).not.toHaveBeenCalled();
  } finally {
    AppState.currentState = previous;
  }
});

test("总部设置：启动、联网、定时、回前台都触发同步；离线不轮询；后台不轮询", async () => {
  jest.useFakeTimers({ now: new Date(2026, 9, 27, 12, 0, 0) });
  const { requestSync, services } = posSettingsServices();
  mockRuntime = { services };
  const previous = AppState.currentState;
  try {
    AppState.currentState = "active";
    const screen = await render(<RuntimeWorkBridge />);
    await act(async () => { await Promise.resolve(); });
    expect(requestSync).toHaveBeenCalledWith("startup");
    expect(requestSync).toHaveBeenCalledWith("network");
    requestSync.mockClear();

    await act(async () => { jest.advanceTimersByTime(60_000); });
    expect(requestSync).toHaveBeenCalledWith("timer");
    requestSync.mockClear();

    AppState.currentState = "background";
    await act(async () => { jest.advanceTimersByTime(180_000); });
    expect(requestSync).not.toHaveBeenCalled();

    AppState.currentState = "active";
    mockConnectivity = "offline";
    await screen.rerender(<RuntimeWorkBridge />);
    await act(async () => { await Promise.resolve(); });
    requestSync.mockClear();
    await act(async () => { jest.advanceTimersByTime(180_000); });
    expect(requestSync).not.toHaveBeenCalled();
    await screen.unmount();
  } finally {
    AppState.currentState = previous;
  }
});

test("总部设置：设备尚未认证时不暴露同步入口，也不上报联网状态", async () => {
  jest.useFakeTimers({ now: new Date(2026, 9, 27, 12, 0, 0) });
  for (const device of ["registration-required", "pending-approval", "locked"]) {
    const { requestSync, reportConnectivity, services } = posSettingsServices({ device });
    mockRuntime = { services };
    const previous = AppState.currentState;
    try {
      AppState.currentState = "active";
      const screen = await render(<RuntimeWorkBridge />);
      await act(async () => { await Promise.resolve(); });
      await act(async () => { jest.advanceTimersByTime(180_000); });
      expect(requestSync).not.toHaveBeenCalled();
      expect(reportConnectivity).not.toHaveBeenCalled();
      await screen.unmount();
    } finally {
      AppState.currentState = previous;
    }
  }
});

test("总部设置：回到前台立即触发一次同步", async () => {
  const { requestSync, services } = posSettingsServices();
  mockRuntime = { services };
  const previous = AppState.currentState;
  const listeners: ((state: string) => void)[] = [];
  jest.spyOn(AppState, "addEventListener").mockImplementation(((
    _event: string,
    listener: (state: string) => void,
  ) => {
    listeners.push(listener);
    return { remove: jest.fn() };
  }) as never);
  try {
    AppState.currentState = "background";
    await render(<RuntimeWorkBridge />);
    await act(async () => { await Promise.resolve(); });
    requestSync.mockClear();

    await act(async () => { listeners.forEach((listener) => listener("active")); });
    expect(requestSync).toHaveBeenCalledWith("foreground");
  } finally {
    AppState.currentState = previous;
  }
});

test("套装码清单：设备认证好了才去问，没认证的不问", async () => {
  const previous = AppState.currentState;
  try {
    AppState.currentState = "active";
    for (const [device, asks] of [
      ["authorized-online", true],
      ["pending-approval", false],
      ["locked", false],
    ] as const) {
      const requestSync = jest.fn(async () => undefined);
      mockRuntime = {
        services: receiptProfileServices({
          device,
          setCodeSync: { requestSync },
        }).services,
      };
      const screen = await render(<RuntimeWorkBridge />);
      await act(async () => { await Promise.resolve(); });
      expect(requestSync.mock.calls.length > 0).toBe(asks);
      await screen.unmount();
    }
  } finally {
    AppState.currentState = previous;
  }
});

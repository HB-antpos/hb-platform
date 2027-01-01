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

test("促销规则搭同一个前台定时器：联网与定时都触发，后台不轮询；设备未认证时不暴露", async () => {
  // 固定为白天：夜间周期是 5 分钟，不固定时间时 CI 在 22:00–06:00 跑会失败。
  jest.useFakeTimers({ now: new Date(2026, 9, 27, 12, 0, 0) });
  const promotionRequest = jest.fn(async (_trigger: string) => undefined);
  const { services } = receiptProfileServices({
    promotionSync: { requestSync: promotionRequest },
  });
  mockRuntime = { services };
  const previous = AppState.currentState;
  try {
    AppState.currentState = "active";
    const screen = await render(<RuntimeWorkBridge />);
    await act(async () => { await Promise.resolve(); });
    // 联网（含启动时的在线状态）触发一次；启动本身没有收银员，不单独触发。
    expect(promotionRequest).toHaveBeenCalledWith("network");
    expect(promotionRequest).not.toHaveBeenCalledWith("startup");
    promotionRequest.mockClear();

    await act(async () => { jest.advanceTimersByTime(59_000); });
    expect(promotionRequest).not.toHaveBeenCalled();
    await act(async () => { jest.advanceTimersByTime(1_000); });
    expect(promotionRequest).toHaveBeenCalledTimes(1);
    expect(promotionRequest).toHaveBeenLastCalledWith("timer");

    // 后台不轮询
    AppState.currentState = "background";
    await act(async () => { jest.advanceTimersByTime(180_000); });
    expect(promotionRequest).toHaveBeenCalledTimes(1);
    await screen.unmount();

    // 设备尚未认证：不暴露促销刷新入口
    for (const device of ["registration-required", "pending-approval", "locked"]) {
      const locked = jest.fn(async (_trigger: string) => undefined);
      mockRuntime = {
        services: receiptProfileServices({
          device,
          promotionSync: { requestSync: locked },
        }).services,
      };
      AppState.currentState = "active";
      const view = await render(<RuntimeWorkBridge />);
      await act(async () => { jest.advanceTimersByTime(180_000); });
      expect(locked).not.toHaveBeenCalled();
      await view.unmount();
    }
  } finally {
    AppState.currentState = previous;
  }
});

test("收银端设置同步：启动、联网、定时（60 秒）各带触发源，后台不轮询；联网状态 online / offline 变化报告给服务，checking 不报告", async () => {
  jest.useFakeTimers({ now: new Date(2026, 9, 27, 12, 0, 0) });
  const requestSync = jest.fn(async (_trigger: string) => undefined);
  const reportConnectivity = jest.fn((_isOnline: boolean) => undefined);
  const { services } = receiptProfileServices({
    posSettingsSync: { requestSync, reportConnectivity },
  });
  mockRuntime = { services };
  const previous = AppState.currentState;
  try {
    AppState.currentState = "active";
    const screen = await render(<RuntimeWorkBridge />);
    await act(async () => { await Promise.resolve(); });
    expect(requestSync).toHaveBeenCalledWith("startup");
    expect(requestSync).toHaveBeenCalledWith("network");
    expect(reportConnectivity).toHaveBeenLastCalledWith(true);
    requestSync.mockClear();

    await act(async () => { jest.advanceTimersByTime(59_000); });
    expect(requestSync).not.toHaveBeenCalled();
    await act(async () => { jest.advanceTimersByTime(1_000); });
    expect(requestSync).toHaveBeenCalledTimes(1);
    expect(requestSync).toHaveBeenLastCalledWith("timer");

    // 转离线：报告 false，不再轮询；checking 不报告。
    reportConnectivity.mockClear();
    mockConnectivity = "offline";
    await screen.rerender(<RuntimeWorkBridge />);
    await act(async () => { await Promise.resolve(); });
    expect(reportConnectivity).toHaveBeenCalledTimes(1);
    expect(reportConnectivity).toHaveBeenLastCalledWith(false);
    requestSync.mockClear();
    await act(async () => { jest.advanceTimersByTime(180_000); });
    expect(requestSync).not.toHaveBeenCalled();

    reportConnectivity.mockClear();
    mockConnectivity = "checking";
    await screen.rerender(<RuntimeWorkBridge />);
    await act(async () => { await Promise.resolve(); });
    expect(reportConnectivity).not.toHaveBeenCalled();

    // 恢复在线：先报在线，再补一次 network 同步。
    mockConnectivity = "online";
    await screen.rerender(<RuntimeWorkBridge />);
    await act(async () => { await Promise.resolve(); });
    expect(reportConnectivity).toHaveBeenLastCalledWith(true);
    expect(requestSync).toHaveBeenCalledWith("network");

    // 后台不轮询
    requestSync.mockClear();
    AppState.currentState = "background";
    await act(async () => { jest.advanceTimersByTime(180_000); });
    expect(requestSync).not.toHaveBeenCalled();
    await screen.unmount();
  } finally {
    AppState.currentState = previous;
  }
});

test("设备未认证时不暴露收银端设置同步：启动、联网、定时都不请求也不报告联网状态", async () => {
  jest.useFakeTimers({ now: new Date(2026, 9, 27, 12, 0, 0) });
  for (const device of ["registration-required", "pending-approval", "locked"]) {
    const requestSync = jest.fn(async (_trigger: string) => undefined);
    const reportConnectivity = jest.fn((_isOnline: boolean) => undefined);
    mockRuntime = {
      services: receiptProfileServices({
        device,
        posSettingsSync: { requestSync, reportConnectivity },
      }).services,
    };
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

test("回到前台立即触发一次收银端设置同步", async () => {
  const requestSync = jest.fn(async (_trigger: string) => undefined);
  const { services } = receiptProfileServices({
    posSettingsSync: { requestSync, reportConnectivity: jest.fn() },
  });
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

function appUpdateServices(device = "authorized-online") {
  const refreshOnTimer = jest.fn(
    async (_minimumIntervalMs: number): Promise<"fresh" | "refreshed" | "stale"> =>
      "refreshed",
  );
  const apkCheck = jest.fn(async (_reason: string): Promise<unknown> => "checked");
  return {
    refreshOnTimer,
    apkCheck,
    services: {
      device,
      sync: {
        onApplicationStarted: async () => undefined,
        onForeground: async () => undefined,
        onNetworkChanged: async () => undefined,
      },
      fulfilment: { drainAutomaticQueue: async () => undefined },
      appUpdates: {
        refreshOnStartup: async () => undefined,
        refreshOnForeground: async () => undefined,
        refreshOnNetworkAvailable: async () => undefined,
        refreshOnTimer,
      },
      apkUpdates: { check: apkCheck },
    },
  };
}

test("前台在线时每 30 分钟（加随机延迟）定时后台检查更新；没连上改 5 分钟重试；后台与离线不检查", async () => {
  jest.useFakeTimers({ now: new Date(2026, 11, 2, 12, 0, 0) });
  jest.spyOn(Math, "random").mockReturnValue(0);
  const { refreshOnTimer, apkCheck, services } = appUpdateServices();
  mockRuntime = { services };
  const previous = AppState.currentState;
  try {
    AppState.currentState = "active";
    const screen = await render(<RuntimeWorkBridge />);
    await act(async () => { await Promise.resolve(); });
    apkCheck.mockClear();

    await act(async () => { jest.advanceTimersByTime(29 * 60_000); });
    expect(refreshOnTimer).not.toHaveBeenCalled();
    await act(async () => { jest.advanceTimersByTime(60_000); });
    expect(refreshOnTimer).toHaveBeenCalledWith(30 * 60_000);
    expect(apkCheck).toHaveBeenCalledWith("timer");

    // 没连上：5 分钟后快速重试。
    refreshOnTimer.mockClear();
    refreshOnTimer.mockResolvedValueOnce("stale");
    await act(async () => { jest.advanceTimersByTime(30 * 60_000); });
    expect(refreshOnTimer).toHaveBeenCalledTimes(1);
    await act(async () => { jest.advanceTimersByTime(5 * 60_000); });
    expect(refreshOnTimer).toHaveBeenCalledTimes(2);

    // 切到后台：到点也不检查。
    refreshOnTimer.mockClear();
    AppState.currentState = "background";
    await act(async () => { jest.advanceTimersByTime(60 * 60_000); });
    expect(refreshOnTimer).not.toHaveBeenCalled();
    await screen.unmount();
  } finally {
    AppState.currentState = previous;
  }
});

test("设备未认证时定时检查仍会进行，但没连上不做 5 分钟快速重试；离线时不计时", async () => {
  jest.useFakeTimers({ now: new Date(2026, 11, 2, 12, 0, 0) });
  jest.spyOn(Math, "random").mockReturnValue(0);
  const { refreshOnTimer, services } = appUpdateServices("pending-registration");
  refreshOnTimer.mockResolvedValue("stale");
  mockRuntime = { services };
  const previous = AppState.currentState;
  try {
    AppState.currentState = "active";
    const screen = await render(<RuntimeWorkBridge />);
    await act(async () => { jest.advanceTimersByTime(30 * 60_000); });
    expect(refreshOnTimer).toHaveBeenCalledTimes(1);
    await act(async () => { jest.advanceTimersByTime(10 * 60_000); });
    expect(refreshOnTimer).toHaveBeenCalledTimes(1);
    await screen.unmount();

    mockConnectivity = "offline";
    refreshOnTimer.mockClear();
    const offline = await render(<RuntimeWorkBridge />);
    await act(async () => { jest.advanceTimersByTime(60 * 60_000); });
    expect(refreshOnTimer).not.toHaveBeenCalled();
    await offline.unmount();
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

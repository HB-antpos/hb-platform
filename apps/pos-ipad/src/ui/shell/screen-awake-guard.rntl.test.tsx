import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render } from "@testing-library/react-native";
import { AppState, type AppStateStatus, DeviceEventEmitter, Text } from "react-native";

import {
  SCREEN_AWAKE_CHECK_INTERVAL_MS,
  SCREEN_AWAKE_TAG,
  ScreenAwakeGuard,
  UNPLUGGED_SCREEN_IDLE_TIMEOUT_MS,
  isRunningOnBattery,
  isScreenIdleExpired,
} from "./screen-awake-guard";
import { loadPowerStateSource, type PowerStateSource } from "./screen-power-state";

const mockActivate = jest.fn<(tag?: string) => Promise<void>>();
const mockDeactivate = jest.fn<(tag?: string) => Promise<void>>();
jest.mock("expo-keep-awake", () => ({
  activateKeepAwakeAsync: (tag?: string) => mockActivate(tag),
  deactivateKeepAwake: (tag?: string) => mockDeactivate(tag),
}));

// 扫码路由：只用到全局订阅，记下监听器供测试触发。
let mockScanListeners: (() => void)[] = [];
let mockServices: {
  scanner: { router: { subscribe(listener: () => void): () => void } };
} | null = null;
jest.mock("@/core/runtime/pos-runtime-context", () => ({
  usePosRuntime: () => ({ services: mockServices }),
}));

const mockReportSwallowedError = jest.fn();
jest.mock("@/core/logging/swallowed-error-log", () => ({
  reportSwallowedError: (event: unknown) => mockReportSwallowedError(event),
}));

const START = 1_000_000;
let clock = START;
const now = () => clock;
let appStateListeners: ((state: AppStateStatus) => void)[] = [];

beforeEach(() => {
  jest.useFakeTimers();
  clock = START;
  mockScanListeners = [];
  mockServices = {
    scanner: {
      router: {
        subscribe(listener) {
          mockScanListeners.push(listener);
          return () => {
            mockScanListeners = mockScanListeners.filter((item) => item !== listener);
          };
        },
      },
    },
  };
  mockActivate.mockReset();
  mockActivate.mockResolvedValue(undefined);
  mockDeactivate.mockReset();
  mockDeactivate.mockResolvedValue(undefined);
  mockReportSwallowedError.mockReset();
  appStateListeners = [];
  jest.spyOn(AppState, "addEventListener").mockImplementation((_type, listener) => {
    appStateListeners.push(listener as (state: AppStateStatus) => void);
    return {
      remove: () => {
        appStateListeners = appStateListeners.filter((item) => item !== listener);
      },
    } as ReturnType<typeof AppState.addEventListener>;
  });
});

afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

/** 假的电源状态来源：initial 是第一次读到的状态，plug() 模拟之后的插电 / 拔电通知。 */
function createPowerSource(initial: string | undefined) {
  let listeners: ((batteryState: string | undefined) => void)[] = [];
  const source: PowerStateSource = {
    read: async () => initial,
    subscribe(listener) {
      listeners.push(listener);
      return () => {
        listeners = listeners.filter((item) => item !== listener);
      };
    },
  };
  return {
    source,
    async plug(batteryState: string) {
      await act(async () => {
        for (const listener of listeners) listener(batteryState);
      });
    },
    listenerCount: () => listeners.length,
  };
}

function guard(source: PowerStateSource | null) {
  return (
    <ScreenAwakeGuard now={now} powerStateSource={source}>
      <Text testID="content">content</Text>
    </ScreenAwakeGuard>
  );
}

/** 渲染并等第一次电源状态读完。 */
async function renderGuard(source: PowerStateSource | null) {
  const screen = await render(guard(source));
  await act(async () => undefined);
  return screen;
}

/** 把时钟拨到距开始 offsetMs 处，再让定时器查一次。 */
async function advanceTo(offsetMs: number) {
  clock = START + offsetMs;
  await act(async () => {
    jest.advanceTimersByTime(SCREEN_AWAKE_CHECK_INTERVAL_MS);
  });
}

test("判断口径：只有明确读到没接电源才算用电池；满 30 分钟整算到点", () => {
  expect(isRunningOnBattery("unplugged")).toBe(true);
  expect(isRunningOnBattery("charging")).toBe(false);
  expect(isRunningOnBattery("full")).toBe(false);
  // 插着电但没在充（满电保护）系统报未知；读不到状态时也一样，都按接着电处理。
  expect(isRunningOnBattery("unknown")).toBe(false);
  expect(isRunningOnBattery(undefined)).toBe(false);

  expect(UNPLUGGED_SCREEN_IDLE_TIMEOUT_MS).toBe(30 * 60_000);
  expect(isScreenIdleExpired(START, START + UNPLUGGED_SCREEN_IDLE_TIMEOUT_MS - 1)).toBe(false);
  expect(isScreenIdleExpired(START, START + UNPLUGGED_SCREEN_IDLE_TIMEOUT_MS)).toBe(true);
});

test("接着电、读不到电源状态、旧安装包没有电源模块：一直常亮，闲置多久都不放开", async () => {
  const sources = [
    createPowerSource("charging").source,
    createPowerSource("full").source,
    createPowerSource("unknown").source,
    createPowerSource(undefined).source,
    { read: () => Promise.reject(new Error("native-failed")), subscribe: () => () => undefined },
    null,
  ];
  for (const source of sources) {
    mockActivate.mockClear();
    mockDeactivate.mockClear();
    const screen = await renderGuard(source);

    expect(mockActivate).toHaveBeenCalledTimes(1);
    expect(mockActivate).toHaveBeenCalledWith(SCREEN_AWAKE_TAG);
    await advanceTo(4 * UNPLUGGED_SCREEN_IDLE_TIMEOUT_MS);
    expect(mockDeactivate).not.toHaveBeenCalled();
    // 接着电时不需要计时，也不监听前后台切换。
    expect(appStateListeners).toHaveLength(0);

    await screen.unmount();
    clock = START;
  }
});

test("没接电源：满 30 分钟没人操作才放开常亮，之后碰一下屏幕立即恢复", async () => {
  const screen = await renderGuard(createPowerSource("unplugged").source);
  expect(mockActivate).toHaveBeenCalledTimes(1);

  await advanceTo(UNPLUGGED_SCREEN_IDLE_TIMEOUT_MS - 1);
  expect(mockDeactivate).not.toHaveBeenCalled();

  await advanceTo(UNPLUGGED_SCREEN_IDLE_TIMEOUT_MS);
  expect(mockDeactivate).toHaveBeenCalledTimes(1);
  expect(mockDeactivate).toHaveBeenCalledWith(SCREEN_AWAKE_TAG);

  // 到点后不会反复放开。
  await advanceTo(UNPLUGGED_SCREEN_IDLE_TIMEOUT_MS + 5 * 60_000);
  expect(mockDeactivate).toHaveBeenCalledTimes(1);
  expect(mockActivate).toHaveBeenCalledTimes(1);

  await act(async () => {
    fireEvent(screen.getByTestId("content"), "startShouldSetResponderCapture");
  });
  expect(mockActivate).toHaveBeenCalledTimes(2);
});

test("没接电源：触摸和扫码都重新计时", async () => {
  const power = createPowerSource("unplugged");
  const screen = await renderGuard(power.source);

  // 第 29 分钟碰了一下屏幕：原本第 30 分钟到点，现在顺延到第 59 分钟。
  clock = START + 29 * 60_000;
  await act(async () => {
    fireEvent(screen.getByTestId("content"), "startShouldSetResponderCapture");
  });
  await advanceTo(58 * 60_000);
  expect(mockDeactivate).not.toHaveBeenCalled();

  // 第 58 分钟扫了一个码：再顺延到第 88 分钟。
  expect(mockScanListeners).toHaveLength(1);
  await act(async () => {
    for (const listener of mockScanListeners) listener();
  });
  await advanceTo(87 * 60_000);
  expect(mockDeactivate).not.toHaveBeenCalled();
  await advanceTo(88 * 60_000);
  expect(mockDeactivate).toHaveBeenCalledTimes(1);

  await screen.unmount();
  expect(mockScanListeners).toHaveLength(0);
  expect(power.listenerCount()).toBe(0);
});

test("拔掉电源那一刻才开始计时；插回电源立即恢复常亮", async () => {
  const power = createPowerSource("charging");
  await renderGuard(power.source);

  // 接着电闲置了两小时再拔电：不会马上熄，从拔电起再等 30 分钟。
  await advanceTo(120 * 60_000);
  await power.plug("unplugged");
  await advanceTo(120 * 60_000 + UNPLUGGED_SCREEN_IDLE_TIMEOUT_MS - 1);
  expect(mockDeactivate).not.toHaveBeenCalled();
  await advanceTo(120 * 60_000 + UNPLUGGED_SCREEN_IDLE_TIMEOUT_MS);
  expect(mockDeactivate).toHaveBeenCalledTimes(1);
  expect(mockActivate).toHaveBeenCalledTimes(1);

  await power.plug("charging");
  expect(mockActivate).toHaveBeenCalledTimes(2);

  // 再次拔电：上一次的到点状态不能带过来，仍要重新等满 30 分钟。
  const secondUnplugAt = 200 * 60_000;
  await advanceTo(secondUnplugAt);
  await power.plug("unplugged");
  await advanceTo(secondUnplugAt + UNPLUGGED_SCREEN_IDLE_TIMEOUT_MS - 1);
  expect(mockDeactivate).toHaveBeenCalledTimes(1);
  await advanceTo(secondUnplugAt + UNPLUGGED_SCREEN_IDLE_TIMEOUT_MS);
  expect(mockDeactivate).toHaveBeenCalledTimes(2);
});

test("屏幕熄灭后再点亮（App 回到前台）：恢复常亮并重新计时", async () => {
  await renderGuard(createPowerSource("unplugged").source);
  await advanceTo(UNPLUGGED_SCREEN_IDLE_TIMEOUT_MS);
  expect(mockDeactivate).toHaveBeenCalledTimes(1);

  const wakeAt = 90 * 60_000;
  clock = START + wakeAt;
  await act(async () => {
    for (const listener of appStateListeners) listener("background");
  });
  expect(mockActivate).toHaveBeenCalledTimes(1);
  await act(async () => {
    for (const listener of appStateListeners) listener("active");
  });
  expect(mockActivate).toHaveBeenCalledTimes(2);

  await advanceTo(wakeAt + UNPLUGGED_SCREEN_IDLE_TIMEOUT_MS - 1);
  expect(mockDeactivate).toHaveBeenCalledTimes(1);
  await advanceTo(wakeAt + UNPLUGGED_SCREEN_IDLE_TIMEOUT_MS);
  expect(mockDeactivate).toHaveBeenCalledTimes(2);
});

test("运行时还没就绪、申请常亮失败都不影响页面：照常渲染，失败记一条诊断", async () => {
  mockServices = null;
  const failure = new Error("no-activity");
  mockActivate.mockRejectedValue(failure);
  mockDeactivate.mockRejectedValue(new Error("gone"));

  const screen = await renderGuard(createPowerSource("charging").source);
  expect(screen.getByTestId("content")).toBeTruthy();
  expect(mockReportSwallowedError).toHaveBeenCalledWith({
    area: "screen-awake",
    action: "activate",
    error: failure,
  });

  // 卸载时放开常亮失败也不抛。
  await screen.unmount();
  expect(mockDeactivate).toHaveBeenCalledTimes(1);
});

test("电源状态来源：旧安装包没有原生模块时返回空；有模块时能读当前状态并收到插拔通知", async () => {
  expect(loadPowerStateSource(null)).toBeNull();
  expect(loadPowerStateSource(undefined)).toBeNull();

  const native = {
    getPowerState: jest.fn(async () => ({ batteryState: "unplugged", batteryLevel: 0.8 })),
    addListener: jest.fn(),
    removeListeners: jest.fn(),
  };
  const source = loadPowerStateSource(native);
  expect(source).not.toBeNull();
  expect(await source?.read()).toBe("unplugged");

  const seen: (string | undefined)[] = [];
  const unsubscribe = source?.subscribe((batteryState) => seen.push(batteryState));
  DeviceEventEmitter.emit("RNDeviceInfo_powerStateDidChange", { batteryState: "charging" });
  // 原生给了看不懂的内容时按「不知道」处理，不把怪值传下去。
  DeviceEventEmitter.emit("RNDeviceInfo_powerStateDidChange", { batteryState: 2 });
  unsubscribe?.();
  DeviceEventEmitter.emit("RNDeviceInfo_powerStateDidChange", { batteryState: "unplugged" });
  expect(seen).toEqual(["charging", undefined]);
});

test("插拔通知比第一次读取先到时以通知为准", async () => {
  let resolveRead: (value: string | undefined) => void = () => undefined;
  const power = createPowerSource("charging");
  const slowSource: PowerStateSource = {
    read: () => new Promise((resolve) => (resolveRead = resolve)),
    subscribe: power.source.subscribe,
  };
  await renderGuard(slowSource);

  // 先收到「已拔电」，随后才读完较旧的「充电中」：仍按没接电源计时。
  await power.plug("unplugged");
  await act(async () => resolveRead("charging"));
  await advanceTo(UNPLUGGED_SCREEN_IDLE_TIMEOUT_MS);
  expect(mockDeactivate).toHaveBeenCalledTimes(1);
});

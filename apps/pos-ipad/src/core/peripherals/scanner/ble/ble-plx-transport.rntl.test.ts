/**
 * ble-plx 适配层：订阅事务号必须按「每次 JS 运行」唯一。
 *
 * 中文注释：安卓应用内重载后，旧原生客户端的订阅仍在往新 JS 派发数据，库只按事务号匹配监听。
 * 库默认事务号每次运行从 1 递增，会新旧撞号，表现为扫一次码购物车加两件（2026-12-01 真机）。
 */
import { describe, expect, it, jest } from "@jest/globals";

const mockMonitor = jest.fn((..._args: unknown[]) => ({ remove: () => undefined }));

jest.mock("react-native-ble-plx", () => ({
  BleManager: jest.fn(() => ({ monitorCharacteristicForDevice: mockMonitor })),
  State: {},
}));

type TransportModule = typeof import("./ble-plx-transport");

/** 模拟一次全新的 JS 运行（相当于应用内重载），返回订阅两次时传给库的事务号。 */
function monitorTwiceInFreshRuntime(): unknown[] {
  mockMonitor.mockClear();
  jest.isolateModules(() => {
    const { createBlePlxTransport } = jest.requireActual<TransportModule>("./ble-plx-transport");
    const transport = createBlePlxTransport();
    const ignore = () => undefined;
    transport.monitor("scanner-1", "fff0", "fff1", ignore, ignore);
    transport.monitor("scanner-1", "fff0", "fff2", ignore, ignore);
  });
  return mockMonitor.mock.calls.map((call) => call[4]);
}

describe("ble-plx 订阅事务号", () => {
  it("每个订阅都显式带事务号，且不是库默认的纯数字", () => {
    const ids = monitorTwiceInFreshRuntime();
    expect(ids).toHaveLength(2);
    for (const id of ids) {
      expect(typeof id).toBe("string");
      expect(id).not.toMatch(/^\d+$/);
    }
    expect(new Set(ids).size).toBe(2);
  });

  it("重载前后的事务号互不相同，旧订阅的数据对不上新监听", () => {
    const before = monitorTwiceInFreshRuntime();
    const after = monitorTwiceInFreshRuntime();
    expect(new Set([...before, ...after]).size).toBe(4);
  });
});

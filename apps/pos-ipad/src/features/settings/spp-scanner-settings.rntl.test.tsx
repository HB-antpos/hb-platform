import { beforeEach, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, waitFor, within } from "@testing-library/react-native";
import { Linking } from "react-native";

import { SppScannerCard } from "./spp-scanner-settings";

import { HidScannerRouter } from "@/core/peripherals/scanner";
import type {
  BleDiscoveredDevice,
  BleScannerScan,
  BleScannerStatus,
} from "@/core/peripherals/scanner/ble/ble-scanner-controller";
import {
  type BleScannerControllerPort,
  BleScannerService,
} from "@/core/peripherals/scanner/ble/ble-scanner-service";
import { usePosSound } from "@/ui/feedback/pos-sound-context";

jest.mock("@/ui/feedback/pos-sound-context", () => ({ usePosSound: jest.fn() }));

const mockUsePosSound = jest.mocked(usePosSound);

const DEVICE: BleDiscoveredDevice = {
  id: "AA:BB:CC:DD:EE:01",
  name: "SPP Gun",
  rssi: null,
  serviceUuids: [],
};

function status(overrides: Partial<BleScannerStatus> = {}): BleScannerStatus {
  return {
    state: "not-paired",
    saved: null,
    batteryLevel: null,
    rssi: null,
    lastScanAt: null,
    lastScanValue: null,
    attention: false,
    lastErrorCode: null,
    ...overrides,
  };
}

const connected = status({
  state: "ready",
  saved: {
    version: 1,
    peripheralId: DEVICE.id,
    name: "SPP Gun",
    alias: null,
    profileId: null,
    serviceUuid: "00001101-0000-1000-8000-00805f9b34fb",
    notifyUuid: "00001101-0000-1000-8000-00805f9b34fb",
    autoReconnect: true,
    savedAt: "2026-12-03T00:00:00.000Z",
  },
});

function harness(initial: BleScannerStatus = status()) {
  const scanListeners = new Set<(scan: BleScannerScan) => void>();
  const controller = {
    start: jest.fn(async () => undefined),
    resume: jest.fn(),
    pause: jest.fn(),
    dispose: jest.fn(),
    getStatus: () => initial,
    subscribeStatus: () => () => undefined,
    subscribeScans: (listener: (scan: BleScannerScan) => void) => {
      scanListeners.add(listener);
      return () => scanListeners.delete(listener);
    },
    startDiscovery: jest.fn((onDevices: (devices: readonly BleDiscoveredDevice[]) => void) => {
      onDevices([DEVICE]);
      return () => undefined;
    }),
    stopDiscovery: jest.fn(),
    pair: jest.fn(async (_device: BleDiscoveredDevice) => undefined),
    forget: jest.fn(async () => undefined),
    disconnect: jest.fn(async () => undefined),
    reconnect: jest.fn(async () => undefined),
    setAlias: jest.fn(async () => undefined),
  } satisfies BleScannerControllerPort;
  const router = new HidScannerRouter();
  const service = new BleScannerService({ controller, router });
  service.start();
  return {
    controller,
    router,
    service,
    scan: (value: string) =>
      scanListeners.forEach((listener) =>
        listener({
          frame: {
            value,
            rawHex: "",
            packetCount: 1,
            durationMs: 0,
            terminator: "CR",
            receivedAt: 0,
          },
          kind: "barcode",
          characteristicUuid: "spp",
        }),
      ),
  };
}

beforeEach(() => {
  mockUsePosSound.mockReturnValue({ play: jest.fn() } as never);
});

function renderCard(setup: ReturnType<typeof harness>) {
  return render(
    <SppScannerCard
      disabled={false}
      locale="zh"
      router={setup.router}
      service={setup.service}
      testDisabled={false}
    />,
  );
}

test("没选扫码枪时只能选择已配对设备或打开系统蓝牙设置", async () => {
  const sendIntent = jest.spyOn(Linking, "sendIntent").mockResolvedValue(undefined);
  const setup = harness();
  const screen = await renderCard(setup);

  expect(screen.queryByTestId("settings-spp-scanner-forget")).toBeNull();
  expect(screen.queryByTestId("settings-spp-scanner-test")).toBeNull();
  await fireEvent.press(
    screen.getByTestId("settings-spp-scanner-open-bluetooth-settings"),
  );
  expect(sendIntent).toHaveBeenCalledWith("android.settings.BLUETOOTH_SETTINGS");

  await fireEvent.press(screen.getByTestId("settings-spp-scanner-choose"));
  await fireEvent.press(screen.getByTestId(`settings-spp-scanner-connect-${DEVICE.id}`));
  await waitFor(() => expect(setup.controller.pair).toHaveBeenCalledWith(DEVICE));
  await waitFor(() => expect(screen.queryByTestId("settings-spp-scanner-picker")).toBeNull());
  sendIntent.mockRestore();
});

test("没选扫码枪时给三步引导，先打开蓝牙设置、再选择已配对设备", async () => {
  const screen = await renderCard(harness());

  const steps = within(screen.getByTestId("settings-spp-scanner-steps"));
  expect(steps.getByText("把扫码枪切到 SPP 串口模式")).toBeTruthy();
  expect(steps.getByText(/蓝牙设置里配对/u)).toBeTruthy();
  expect(steps.getByText("回到这里选择它")).toBeTruthy();
  // 已选好扫码枪后的「配对在系统蓝牙设置里完成」说明此时不出现。
  expect(screen.queryByText(/配对与取消配对都在/u)).toBeNull();
});

test("一把都没配对时，选择框里直接给打开系统蓝牙设置的入口", async () => {
  const sendIntent = jest.spyOn(Linking, "sendIntent").mockResolvedValue(undefined);
  const setup = harness();
  setup.controller.startDiscovery.mockImplementation((onDevices) => {
    onDevices([]);
    return () => undefined;
  });
  const screen = await renderCard(setup);

  await fireEvent.press(screen.getByTestId("settings-spp-scanner-choose"));
  expect(await screen.findByText(/没有找到已配对设备/u)).toBeTruthy();
  await fireEvent.press(
    screen.getByTestId("settings-spp-scanner-picker-open-bluetooth-settings"),
  );
  expect(sendIntent).toHaveBeenCalledWith("android.settings.BLUETOOTH_SETTINGS");
  // 回来后刷新列表即可，选择框还开着。
  expect(screen.getByTestId("settings-spp-scanner-picker-refresh")).toBeTruthy();
  sendIntent.mockRestore();
});

test("连接失败时留在选择框并提示检查串口模式", async () => {
  const setup = harness();
  setup.controller.pair.mockRejectedValueOnce(new Error("SPP_CONNECT_FAILED"));
  const screen = await renderCard(setup);

  await fireEvent.press(screen.getByTestId("settings-spp-scanner-choose"));
  await fireEvent.press(screen.getByTestId(`settings-spp-scanner-connect-${DEVICE.id}`));

  expect(await screen.findByText(/连接失败：请确认扫码枪已唤醒/u)).toBeTruthy();
  expect(screen.getByTestId("settings-spp-scanner-picker")).toBeTruthy();
});

test("已连接时可断开、忘记；测试扫码期间读到的码只显示、不进业务页面", async () => {
  const setup = harness(connected);
  const business: string[] = [];
  setup.router.subscribeRouted((event) => {
    if (event.context !== "scanner-test") business.push(event.value);
  });
  const screen = await renderCard(setup);

  // 已选好扫码枪：不再显示三步引导，蓝牙设置入口与说明仍在。
  expect(screen.queryByTestId("settings-spp-scanner-steps")).toBeNull();
  expect(screen.getByText(/配对与取消配对都在/u)).toBeTruthy();
  expect(
    screen.getByTestId("settings-spp-scanner-open-bluetooth-settings"),
  ).toBeTruthy();

  await fireEvent.press(screen.getByTestId("settings-spp-scanner-disconnect"));
  expect(setup.controller.disconnect).toHaveBeenCalledTimes(1);
  await fireEvent.press(screen.getByTestId("settings-spp-scanner-forget"));
  expect(setup.controller.forget).toHaveBeenCalledTimes(1);

  await fireEvent.press(screen.getByTestId("settings-spp-scanner-test"));
  await act(async () => {
    setup.scan("9300000000001");
  });

  expect(screen.getByText(/9300000000001/u)).toBeTruthy();
  expect(business).toEqual([]);
});

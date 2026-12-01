import { beforeEach, expect, jest, test } from "@jest/globals";
import { act, render } from "@testing-library/react-native";

import OrderingRoute from "../../../app/ordering";
import OrderingLoginRoute from "../../../app/ordering-login";

import { usePosShellStore } from "@/ui/shell/pos-shell-store";

let mockRuntime: any;
let mockUser: unknown = null;
let mockWorkbenchProps: any;
let mockLoginProps: any;
let mockBleScanOptions: any;
let mockBlePanelProps: any;
let mockIsFocused = true;

jest.mock("expo-router", () => {
  const React = jest.requireActual<typeof import("react")>("react");
  const { Text } = jest.requireActual<typeof import("react-native")>("react-native");
  return {
    Redirect: ({ href }: { href: string }) => React.createElement(Text, { testID: "redirect" }, href),
    router: { dismissTo: jest.fn(), replace: jest.fn() },
  };
});

jest.mock("react-i18next", () => ({
  useTranslation: () => ({ i18n: { language: "zh", resolvedLanguage: "zh" } }),
}));

jest.mock("@/i18n", () => ({ toggleAppLanguage: jest.fn() }));

jest.mock("@react-navigation/native", () => ({ useIsFocused: () => mockIsFocused }));

jest.mock("@/core/runtime/pos-runtime-context", () => ({
  usePosRuntime: () => mockRuntime,
}));

jest.mock("@/features/ordering", () => {
  const React = jest.requireActual<typeof import("react")>("react");
  const { Text } = jest.requireActual<typeof import("react-native")>("react-native");
  return {
    OrderingWorkbenchScreen: (props: unknown) => {
      mockWorkbenchProps = props;
      return React.createElement(Text, { testID: "ordering-workbench" }, "workbench");
    },
    OrderingLoginScreen: (props: unknown) => {
      mockLoginProps = props;
      return React.createElement(Text, { testID: "ordering-login" }, "login");
    },
    signInOrdering: jest.fn(),
    signOutOrderingNative: jest.fn(),
    useOrderingSessionStore: (selector: (state: unknown) => unknown) =>
      selector({ user: mockUser, signIn: () => undefined, signOut: () => undefined }),
  };
});

jest.mock("@/features/ordering/ordering-crypto", () => ({ expoOrderingCrypto: {} }));

jest.mock("@/ui/scanner/scanner-route-bridge", () => ({
  useRouteBleScan: (options: unknown) => {
    mockBleScanOptions = options;
  },
}));

jest.mock("@/features/settings/ble-scanner-settings", () => {
  const React = jest.requireActual<typeof import("react")>("react");
  const { Text } = jest.requireActual<typeof import("react-native")>("react-native");
  return {
    BleScannerLoginPanel: (props: unknown) => {
      mockBlePanelProps = props;
      return React.createElement(Text, { testID: "ordering-ble-panel" }, "panel");
    },
  };
});

const BLE = { id: "ble-service" };
const SCANNER_ROUTER = { id: "scanner-router" };

function runtimeWith(withBle: boolean) {
  return {
    state: { phase: "ready", device: "unregistered" },
    services: { scanner: { router: SCANNER_ROUTER, ...(withBle ? { ble: BLE } : {}) } },
  };
}

beforeEach(() => {
  mockWorkbenchProps = null;
  mockLoginProps = null;
  mockBleScanOptions = null;
  mockBlePanelProps = null;
  mockIsFocused = true;
  usePosShellStore.getState().setBleScannerOpenPairing(null);
});

test("订货工作台：带 BLE 服务时有扫码枪入口，状态条「未配对」也能打开；面板打开期间让出扫码租约", async () => {
  mockRuntime = runtimeWith(true);
  mockUser = { userGuid: "G1", username: "sean", displayName: "Sean" };
  const screen = await render(<OrderingRoute />);

  expect(typeof mockWorkbenchProps.onOpenBleScanner).toBe("function");
  expect(mockBleScanOptions).toMatchObject({ path: "/ordering", enabled: true });
  // 顶栏按钮与状态条「未配对」是同一个入口。
  expect(usePosShellStore.getState().bleScannerOpenPairing).toBe(mockWorkbenchProps.onOpenBleScanner);
  expect(screen.queryByTestId("ordering-ble-panel")).toBeNull();

  await act(async () => mockWorkbenchProps.onOpenBleScanner());
  expect(screen.getByTestId("ordering-ble-panel")).toBeTruthy();
  expect(mockBlePanelProps).toMatchObject({ locale: "zh", router: SCANNER_ROUTER, service: BLE });
  // 面板里测试扫码的码不能再被送进网页搜索。
  expect(mockBleScanOptions.enabled).toBe(false);

  await act(async () => mockBlePanelProps.onClose());
  expect(screen.queryByTestId("ordering-ble-panel")).toBeNull();
  expect(mockBleScanOptions.enabled).toBe(true);

  await screen.unmount();
  expect(usePosShellStore.getState().bleScannerOpenPairing).toBeNull();
});

test("旧原生包没有 BLE 服务：订货页不显示入口，也不登记状态条配对入口", async () => {
  mockRuntime = runtimeWith(false);
  mockUser = { userGuid: "G1", username: "sean", displayName: "Sean" };
  const workbench = await render(<OrderingRoute />);
  expect(mockWorkbenchProps.onOpenBleScanner).toBeUndefined();
  expect(usePosShellStore.getState().bleScannerOpenPairing).toBeNull();
  await workbench.unmount();

  mockUser = null;
  const login = await render(<OrderingLoginRoute />);
  expect(mockLoginProps.onOpenBleScanner).toBeUndefined();
  expect(usePosShellStore.getState().bleScannerOpenPairing).toBeNull();
  await login.unmount();
});

test("订货登录页：登录前就能从按钮或状态条「未配对」打开配对面板", async () => {
  mockRuntime = runtimeWith(true);
  mockUser = null;
  const screen = await render(<OrderingLoginRoute />);

  expect(typeof mockLoginProps.onOpenBleScanner).toBe("function");
  const fromStatusStrip = usePosShellStore.getState().bleScannerOpenPairing;
  expect(fromStatusStrip).toBe(mockLoginProps.onOpenBleScanner);

  await act(async () => fromStatusStrip?.());
  expect(screen.getByTestId("ordering-ble-panel")).toBeTruthy();
  await act(async () => mockBlePanelProps.onClose());
  expect(screen.queryByTestId("ordering-ble-panel")).toBeNull();
  await screen.unmount();
});

test("离开订货页只清自己登记的配对入口；页面没获得焦点时不登记", async () => {
  mockRuntime = runtimeWith(true);
  mockUser = null;
  const screen = await render(<OrderingLoginRoute />);
  // 模拟 replace 跳到下一页：新页先登记了自己的入口，旧页随后才卸载。
  const nextPage = () => undefined;
  usePosShellStore.getState().setBleScannerOpenPairing(nextPage);
  await screen.unmount();
  expect(usePosShellStore.getState().bleScannerOpenPairing).toBe(nextPage);

  usePosShellStore.getState().setBleScannerOpenPairing(null);
  mockIsFocused = false;
  const unfocused = await render(<OrderingLoginRoute />);
  expect(usePosShellStore.getState().bleScannerOpenPairing).toBeNull();
  // 没获得焦点不影响页面自己的按钮入口。
  expect(typeof mockLoginProps.onOpenBleScanner).toBe("function");
  await unfocused.unmount();
});

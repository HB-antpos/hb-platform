import { beforeEach, expect, jest, test } from "@jest/globals";
import { render } from "@testing-library/react-native";

import RootLayout from "../../../app/_layout";

// 常亮守卫有自己的测试（screen-awake-guard.rntl.test.tsx）；这里只验证根布局挂了它。
const mockScreenAwakeGuard = jest.fn();
jest.mock("@/ui/shell/screen-awake-guard", () => ({
  ScreenAwakeGuard: ({ children }: { children: React.ReactNode }) => {
    mockScreenAwakeGuard();
    return children;
  },
}));

jest.mock("expo-splash-screen", () => ({
  hideAsync: jest.fn(() => Promise.reject(new Error("native-hide-failed"))),
}));

const mockStackProps = jest.fn();
jest.mock("expo-router", () => {
  const React = jest.requireActual<typeof import("react")>("react");
  const { Text } =
    jest.requireActual<typeof import("react-native")>("react-native");
  return {
    Stack: (props: unknown) => {
      mockStackProps(props);
      return React.createElement(Text, { testID: "root-stack" }, "stack");
    },
  };
});

// 本机是否由设备管家管理：默认 null，等同 iPad / 没有这个原生模块的旧包。
let mockRemoteAssistModule: {
  getClientStatus(): Promise<{ managedByDeviceAgent: boolean }>;
} | null = null;
jest.mock("@/features/remote-assist/remote-assist-native", () => ({
  loadRemoteAssistNativeModule: () => mockRemoteAssistModule,
}));

jest.mock("@/app-providers", () => ({
  AppProviders: ({ children }: { children: React.ReactNode }) => children,
}));

jest.mock("@/core/peripherals/customer-display/native", () => ({}));

// Zeller 的根挂载点只负责按需加载 SDK（读构建环境变量、原生库），与根布局本身的行为无关，这里原样透传。
jest.mock("@/features/zeller-terminal/zeller-app-boundary", () => ({
  ZellerAppBoundary: ({ children }: { children: React.ReactNode }) => children,
}));

jest.mock("@/ui/scanner/scanner-route-bridge", () => ({
  ScannerRouteProvider: ({ children }: { children: React.ReactNode }) =>
    children,
}));

// 导航桥依赖路由、收银员会话和各页面权限；这里只验证根布局的装配顺序。
jest.mock("@/features/navigation/pos-navigation-bridge", () => ({
  PosNavigationBridge: ({ children }: { children: React.ReactNode }) =>
    children,
}));

// 订货闲置守卫有自己的测试（ordering-idle-guard.rntl.test.tsx）；这里同样只验证装配。
jest.mock("@/features/ordering/ordering-idle-guard", () => ({
  OrderingIdleGuard: () => null,
}));

const mockedSplashScreen = jest.requireMock<{ hideAsync: jest.Mock }>(
  "expo-splash-screen",
);

beforeEach(() => {
  mockRemoteAssistModule = null;
  mockStackProps.mockClear();
  mockScreenAwakeGuard.mockClear();
});

test("启动遮罩关闭失败也不阻断根路由与常亮能力", async () => {
  expect(mockedSplashScreen.hideAsync).toHaveBeenCalledTimes(1);

  const screen = await render(<RootLayout />);

  expect(mockScreenAwakeGuard).toHaveBeenCalledTimes(1);
  expect(screen.getByTestId("root-stack")).toBeTruthy();
});

test("系统导航栏：默认连选项都不传给路由栈，只有受管平板才请求隐藏", async () => {
  const plain = await render(<RootLayout />);
  expect(mockStackProps).toHaveBeenLastCalledWith({
    screenOptions: { headerShown: false },
  });
  await plain.unmount();

  mockRemoteAssistModule = {
    getClientStatus: () => Promise.resolve({ managedByDeviceAgent: true }),
  };
  await render(<RootLayout />);
  expect(mockStackProps).toHaveBeenLastCalledWith({
    screenOptions: { headerShown: false, navigationBarHidden: true },
  });
});

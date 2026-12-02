import { beforeEach, expect, jest, test } from "@jest/globals";
import { render } from "@testing-library/react-native";

import { HidScannerRouter } from "@/core/peripherals/scanner";
import {
  createNativeHidKeyCapture,
  type HidKeysNativeModule,
  type NativeHidKeyCapture,
} from "@/core/peripherals/scanner/native-hid-keys";
import {
  RouteHidScannerCapture,
  ScannerRouteProvider,
} from "@/ui/scanner/scanner-route-bridge";
import { usePosShellStore } from "@/ui/shell/pos-shell-store";

let mockRuntime: any;
let mockPathname = "/sales";
let mockNativeCapture: NativeHidKeyCapture | null = null;

jest.mock("expo-router", () => ({
  usePathname: () => mockPathname,
}));

jest.mock("@react-navigation/native", () => ({
  useIsFocused: () => true,
}));

jest.mock("@/core/runtime/pos-runtime-context", () => ({
  usePosRuntime: () => mockRuntime,
}));

// 模拟安卓平板原生包：带 HBHidKeys 时扫码捕获走原生按键拦截（与 Kotara 现场的 vc11 一致）。
jest.mock("@/core/peripherals/scanner/native-hid-keys", () => {
  const actual = jest.requireActual<
    typeof import("@/core/peripherals/scanner/native-hid-keys")
  >("@/core/peripherals/scanner/native-hid-keys");
  return { ...actual, getNativeHidKeyCapture: () => mockNativeCapture };
});

const fakeNativeModule: HidKeysNativeModule = {
  setCaptureEnabled: () => undefined,
  addListener: () => ({ remove: () => undefined }),
};

const onScan = jest.fn<(value: string) => void>();
const shellScanner = () => usePosShellStore.getState().scanner;

/** 收银页与付款页同时挂着（付款页压在收银页上面），pathname 决定哪一个在收码。 */
function routes(salesEnabled = true) {
  return (
    <ScannerRouteProvider>
      <RouteHidScannerCapture
        context="product"
        enabled={salesEnabled}
        onScan={onScan}
        path="/sales"
      />
      <RouteHidScannerCapture context="product" onScan={onScan} path="/payment" />
    </ScannerRouteProvider>
  );
}

beforeEach(() => {
  mockPathname = "/sales";
  mockNativeCapture = createNativeHidKeyCapture(fakeNativeModule);
  mockRuntime = {
    services: {
      operationAuthorization: { status: "unavailable" },
      scanner: { router: new HidScannerRouter() },
    },
  };
  usePosShellStore.getState().reset();
});

test("收银页扫码捕获启用时，顶栏显示 HID 就绪；搜索框接管输入时回到未聚焦", async () => {
  const screen = await render(routes());
  // 以前收银页从不上报，这里恒为默认的 inactive（顶栏「Unfocused」）。
  expect(shellScanner()).toBe("capturing");

  // 搜索框 / 数量框拿到光标时收银页让出扫码捕获。
  await screen.rerender(routes(false));
  expect(shellScanner()).toBe("inactive");

  await screen.rerender(routes(true));
  expect(shellScanner()).toBe("capturing");

  await screen.unmount();
  expect(shellScanner()).toBe("inactive");
});

test("收银页与付款页来回切换，顶栏始终是 HID 就绪", async () => {
  const screen = await render(routes());
  expect(shellScanner()).toBe("capturing");

  mockPathname = "/payment";
  await screen.rerender(routes());
  expect(shellScanner()).toBe("capturing");

  mockPathname = "/sales";
  await screen.rerender(routes());
  expect(shellScanner()).toBe("capturing");

  await screen.unmount();
  expect(shellScanner()).toBe("inactive");
});

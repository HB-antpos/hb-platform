import { beforeEach, expect, jest, test } from "@jest/globals";
import { act, render, waitFor } from "@testing-library/react-native";

import { HidScannerRouter } from "@/core/peripherals/scanner";
import { OperationAuthorizationModal } from "@/features/operation-authorization/operation-authorization-modal";
import { OperationAuthorizationService } from "@/features/operation-authorization/operation-authorization-service";
import {
  RouteHidScannerCapture,
  ScannerRouteProvider,
  useRouteBleScan,
} from "@/ui/scanner/scanner-route-bridge";

let mockRuntime: any;
let mockPathname = "/sales";
let mockIsFocused = true;

jest.mock("expo-router", () => ({
  usePathname: () => mockPathname,
}));

jest.mock("@react-navigation/native", () => ({
  useIsFocused: () => mockIsFocused,
}));

jest.mock("@/core/runtime/pos-runtime-context", () => ({
  usePosRuntime: () => mockRuntime,
}));

beforeEach(() => {
  mockPathname = "/sales";
  mockIsFocused = true;
});

test("同 pathname 的保留路由只让聚焦实例订阅，切焦点后订阅随之转移", async () => {
  const scanner = new HidScannerRouter();
  const subscribeRouted = jest.spyOn(scanner, "subscribeRouted");
  const hiddenOnScan =
    jest.fn<(value: string, source?: "hid" | "camera") => void>();
  const visibleOnScan =
    jest.fn<(value: string, source?: "hid" | "camera") => void>();
  mockRuntime = {
    services: {
      operationAuthorization: {
        status: "available",
        getState: () => ({ kind: "idle" }),
        subscribe: () => () => undefined,
      },
      scanner: { router: scanner },
    },
  };

  const route = (onScan: typeof hiddenOnScan) => (
    <ScannerRouteProvider>
      <RouteHidScannerCapture
        context="product"
        onScan={onScan}
        path="/sales"
      />
    </ScannerRouteProvider>
  );
  mockIsFocused = false;
  const hiddenScreen = await render(route(hiddenOnScan));
  mockIsFocused = true;
  const visibleScreen = await render(route(visibleOnScan));

  expect(subscribeRouted).toHaveBeenCalledTimes(1);
  scanner.setCaptureActive(true);
  scanner.acceptHidText("VISIBLE-SKU\n");
  expect(hiddenOnScan).not.toHaveBeenCalled();
  expect(visibleOnScan).toHaveBeenCalledWith("VISIBLE-SKU", "hid");

  mockIsFocused = false;
  await visibleScreen.rerender(route(visibleOnScan));
  mockIsFocused = true;
  await hiddenScreen.rerender(route(hiddenOnScan));
  await waitFor(() => {
    expect(subscribeRouted).toHaveBeenCalledTimes(2);
  });
  scanner.setCaptureActive(true);
  scanner.acceptHidText("NEXT-SKU\n");
  expect(hiddenOnScan).toHaveBeenCalledWith("NEXT-SKU", "hid");
  expect(visibleOnScan).toHaveBeenCalledTimes(1);

  await hiddenScreen.unmount();
  await visibleScreen.unmount();
});

test("路由切换和主管弹窗只把完整 HID 条码交给当前 context，并在关闭后恢复销售焦点", async () => {
  const scanner = new HidScannerRouter();
  const listeners = new Set<() => void>();
  let authorizationState: { kind: "awaiting-supervisor" | "idle" } = {
    kind: "idle",
  };
  const onScan =
    jest.fn<(value: string, source?: "hid" | "camera") => void>();
  const onHidTextChange = jest.fn();
  mockRuntime = {
    services: {
      operationAuthorization: {
        status: "available",
        getState: () => authorizationState,
        subscribe: (listener: () => void) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
      scanner: { router: scanner },
    },
  };

  const screen = await render(
    <ScannerRouteProvider>
      <RouteHidScannerCapture
        context="product"
        onHidTextChange={onHidTextChange}
        onScan={onScan}
        path="/sales"
      />
    </ScannerRouteProvider>,
  );

  await waitFor(() => {
    scanner.setCaptureActive(true);
    scanner.acceptHidText("SKU-1\n");
    expect(onScan).toHaveBeenLastCalledWith("SKU-1", "hid");
  });

  await act(async () => {
    authorizationState = { kind: "awaiting-supervisor" };
    listeners.forEach((listener) => listener());
  });
  scanner.setCaptureActive(true);
  scanner.acceptHidText("SUPERVISOR-1\n");
  expect(onScan).toHaveBeenCalledTimes(1);

  await act(async () => {
    authorizationState = { kind: "idle" };
    listeners.forEach((listener) => listener());
  });
  await waitFor(() => {
    scanner.setCaptureActive(true);
    scanner.acceptHidText("SKU-2\n");
    expect(onScan).toHaveBeenLastCalledWith("SKU-2", "hid");
  });

  await scanner.startCamera();
  scanner.acceptCameraText("CAMERA-SKU");
  expect(onScan).toHaveBeenLastCalledWith("CAMERA-SKU", "camera");
  await scanner.stopCamera();

  await screen.unmount();
  scanner.acceptHidText("SKU-3\n");
  expect(onScan).toHaveBeenCalledTimes(3);
});

test("同一次 HID 回车同时触发 keyPress 和 submitEditing 时只提交一次条码", async () => {
  // 可控时钟：第二次扫同款前要停顿超过扫码枪连读过滤窗口（默认 600ms），才是真实的第二件。
  let now = 50_000;
  const scanner = new HidScannerRouter({ now: () => now });
  const onScan =
    jest.fn<(value: string, source?: "hid" | "camera") => void>();
  const onHidTextChange = jest.fn();
  mockRuntime = {
    services: {
      operationAuthorization: {
        status: "available",
        getState: () => ({ kind: "idle" }),
        subscribe: () => () => undefined,
      },
      scanner: { router: scanner },
    },
  };

  const screen = await render(
    <ScannerRouteProvider>
      <RouteHidScannerCapture
        context="product"
        onHidTextChange={onHidTextChange}
        onScan={onScan}
        path="/sales"
      />
    </ScannerRouteProvider>,
  );

  const hidInput = () => {
    const matches = screen.container.queryAll(
      (instance) => instance.props.caretHidden === true,
      { matchDeepestOnly: true },
    );
    expect(matches).toHaveLength(1);
    return matches[0]!;
  };
  scanner.setCaptureActive(true);
  await act(async () => {
    hidInput().props.onChangeText("930000000001");
  });
  expect(onHidTextChange).toHaveBeenCalledTimes(1);
  await act(async () => {
    hidInput().props.onKeyPress({
      nativeEvent: { key: "Enter" },
    });
    hidInput().props.onSubmitEditing({
      nativeEvent: { text: "930000000001" },
    });
  });

  expect(onScan).toHaveBeenCalledTimes(1);
  expect(onScan).toHaveBeenCalledWith("930000000001", "hid");

  now += 1_000;
  await act(async () => {
    hidInput().props.onChangeText("930000000001");
  });
  await act(async () => {
    hidInput().props.onKeyPress({
      nativeEvent: { key: "Enter" },
    });
    hidInput().props.onSubmitEditing({
      nativeEvent: { text: "930000000001" },
    });
  });
  expect(onScan).toHaveBeenCalledTimes(2);
  await screen.unmount();
});

/** 渲染只挂一个隐藏 HID 输入框的销售路由，返回该输入框的取值函数。 */
async function renderHidRoute(
  onScan: (value: string, source?: "hid" | "camera") => void,
) {
  const scanner = new HidScannerRouter();
  mockRuntime = {
    services: {
      operationAuthorization: {
        status: "available",
        getState: () => ({ kind: "idle" }),
        subscribe: () => () => undefined,
      },
      scanner: { router: scanner },
    },
  };
  const screen = await render(
    <ScannerRouteProvider>
      <RouteHidScannerCapture context="product" onScan={onScan} path="/sales" />
    </ScannerRouteProvider>,
  );
  const hidInput = () => {
    const matches = screen.container.queryAll(
      (instance) => instance.props.caretHidden === true,
      { matchDeepestOnly: true },
    );
    expect(matches).toHaveLength(1);
    return matches[0]!;
  };
  scanner.setCaptureActive(true);
  return { hidInput, scanner, screen };
}

test("隐藏 HID 输入框是非受控的：JS 不回写 value，避免新架构下回写被原生丢弃后两边错位", async () => {
  const onScan =
    jest.fn<(value: string, source?: "hid" | "camera") => void>();
  const { hidInput, screen } = await renderHidRoute(onScan);

  await act(async () => {
    hidInput().props.onChangeText("930000000001");
  });
  expect(hidInput().props.value).toBeUndefined();
  await screen.unmount();
});

test("原生清空被丢弃、下一枪接在上一枪残留后面时，只提交新增的条码", async () => {
  const onScan =
    jest.fn<(value: string, source?: "hid" | "camera") => void>();
  const { hidInput, screen } = await renderHidRoute(onScan);

  await act(async () => {
    hidInput().props.onChangeText("930000000001");
  });
  await act(async () => {
    hidInput().props.onSubmitEditing({
      nativeEvent: { text: "930000000001" },
    });
  });
  expect(onScan).toHaveBeenLastCalledWith("930000000001", "hid");

  // 清空命令被原生按事件计数丢弃：原生里仍是上一枪，下一枪逐字追加在后面。
  for (const typed of ["9300000000019", "93000000000193", "930000000001930000000002"]) {
    await act(async () => {
      hidInput().props.onChangeText(typed);
    });
  }
  await act(async () => {
    hidInput().props.onKeyPress({ nativeEvent: { key: "Enter" } });
    hidInput().props.onSubmitEditing({
      nativeEvent: { text: "930000000001930000000002" },
    });
  });

  expect(onScan).toHaveBeenCalledTimes(2);
  expect(onScan).toHaveBeenLastCalledWith("930000000002", "hid");
  await screen.unmount();
});

test("回车时 JS 还没处理完最后几个字符，也按原生回传的全文提交完整条码", async () => {
  const onScan =
    jest.fn<(value: string, source?: "hid" | "camera") => void>();
  const { hidInput, screen } = await renderHidRoute(onScan);

  await act(async () => {
    hidInput().props.onChangeText("93000");
  });
  await act(async () => {
    hidInput().props.onKeyPress({ nativeEvent: { key: "Enter" } });
    hidInput().props.onSubmitEditing({
      nativeEvent: { text: "930000000003" },
    });
  });

  expect(onScan).toHaveBeenCalledTimes(1);
  expect(onScan).toHaveBeenCalledWith("930000000003", "hid");
  await screen.unmount();
});

test("未带回车的残段停顿后丢弃，不会拼到下一枪前面；没有 submitEditing 时 keyPress 回车兜底提交", async () => {
  jest.useFakeTimers();
  try {
    const onScan =
      jest.fn<(value: string, source?: "hid" | "camera") => void>();
    const { hidInput, screen } = await renderHidRoute(onScan);

    await act(async () => {
      hidInput().props.onChangeText("STRAY");
    });
    await act(async () => {
      jest.advanceTimersByTime(600);
    });
    // 原生清空同样被丢弃：残段仍在原生里，下一枪接在后面。
    await act(async () => {
      hidInput().props.onChangeText("STRAY930000000004");
    });
    await act(async () => {
      hidInput().props.onKeyPress({ nativeEvent: { key: "Enter" } });
    });
    expect(onScan).not.toHaveBeenCalled();
    await act(async () => {
      jest.advanceTimersByTime(120);
    });

    expect(onScan).toHaveBeenCalledTimes(1);
    expect(onScan).toHaveBeenCalledWith("930000000004", "hid");
    await screen.unmount();
  } finally {
    jest.useRealTimers();
  }
});

test("BLE 扫码枪的码只投给聚焦路由，不依赖隐藏输入框焦点；主管授权弹窗优先", async () => {
  const scanner = new HidScannerRouter();
  const listeners = new Set<() => void>();
  let authorizationState: { kind: "awaiting-supervisor" | "idle" } = {
    kind: "idle",
  };
  const onScan =
    jest.fn<(value: string, source?: "hid" | "camera" | "ble") => void>();
  mockRuntime = {
    services: {
      operationAuthorization: {
        status: "available",
        getState: () => authorizationState,
        subscribe: (listener: () => void) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
      scanner: { router: scanner },
    },
  };

  const screen = await render(
    <ScannerRouteProvider>
      <RouteHidScannerCapture context="product" onScan={onScan} path="/sales" />
    </ScannerRouteProvider>,
  );

  // 隐藏输入框没有焦点（captureActive=false）时 BLE 码照样投给当前路由。
  scanner.setCaptureActive(false);
  await waitFor(() => {
    expect(scanner.acceptBleText("BLE-SKU-1")).toBe(true);
    expect(onScan).toHaveBeenLastCalledWith("BLE-SKU-1", "ble");
  });

  await act(async () => {
    authorizationState = { kind: "awaiting-supervisor" };
    listeners.forEach((listener) => listener());
  });
  // 路由让出租约；这里没有挂授权弹窗，所以没有人收码（接收由弹窗自己登记，见下方端到端用例）。
  expect(scanner.acceptBleText("BLE-SUPERVISOR")).toBe(false);
  expect(onScan).toHaveBeenCalledTimes(1);

  await act(async () => {
    authorizationState = { kind: "idle" };
    listeners.forEach((listener) => listener());
  });
  await screen.unmount();
  expect(scanner.acceptBleText("BLE-AFTER-UNMOUNT")).toBe(false);
  expect(onScan).toHaveBeenCalledTimes(1);
});

function BleScanProbe(props: Readonly<{
  path: string;
  enabled?: boolean;
  onScan: (value: string) => void;
}>) {
  useRouteBleScan(props);
  return null;
}

function bleRuntime(scanner: HidScannerRouter) {
  return {
    services: {
      operationAuthorization: {
        status: "available",
        getState: () => ({ kind: "idle" }),
        subscribe: () => () => undefined,
      },
      scanner: { router: scanner },
    },
  };
}

test("useRouteBleScan：页面聚焦时申请租约，只把 BLE 来源的整码交给页面；HID / 相机来源不处理", async () => {
  const scanner = new HidScannerRouter();
  const onScan = jest.fn<(value: string) => void>();
  mockRuntime = bleRuntime(scanner);
  mockPathname = "/returns";

  const screen = await render(
    <ScannerRouteProvider>
      <BleScanProbe onScan={onScan} path="/returns" />
    </ScannerRouteProvider>,
  );

  // 有租约：BLE 码投递成功，页面收到整码。
  expect(scanner.acceptBleText("6E0F13AB\n")).toBe(true);
  expect(onScan).toHaveBeenCalledWith("6E0F13AB");
  // 键盘模式 / 相机的码不归这个 hook 管（HID 仍打进页面自己的输入框）。
  scanner.setCaptureActive(true);
  scanner.acceptHidText("HID-CODE\n");
  scanner.setCaptureActive(false);
  await scanner.startCamera();
  scanner.acceptCameraText("CAMERA-CODE");
  expect(onScan).toHaveBeenCalledTimes(1);

  await screen.unmount();
  // 页面卸载后租约释放：BLE 码重新变成「没人收」，由调用方轻提示后丢弃。
  expect(scanner.acceptBleText("AFTER-UNMOUNT")).toBe(false);
  expect(onScan).toHaveBeenCalledTimes(1);
});

test("useRouteBleScan：失焦、路径不符、被禁用或主管授权弹窗期间不申请租约，BLE 码无人接收", async () => {
  const scanner = new HidScannerRouter();
  const onScan = jest.fn<(value: string) => void>();
  const listeners = new Set<() => void>();
  let authorizationState: { kind: "awaiting-supervisor" | "idle" } = {
    kind: "idle",
  };
  mockRuntime = {
    services: {
      operationAuthorization: {
        status: "available",
        getState: () => authorizationState,
        subscribe: (listener: () => void) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
      scanner: { router: scanner },
    },
  };
  const tree = (enabled: boolean) => (
    <ScannerRouteProvider>
      <BleScanProbe enabled={enabled} onScan={onScan} path="/returns" />
    </ScannerRouteProvider>
  );

  // 路径不符。
  mockPathname = "/sales";
  const screen = await render(tree(true));
  expect(scanner.acceptBleText("WRONG-PATH")).toBe(false);
  // 失焦。
  mockPathname = "/returns";
  mockIsFocused = false;
  await screen.rerender(tree(true));
  expect(scanner.acceptBleText("UNFOCUSED")).toBe(false);
  // 被禁用。
  mockIsFocused = true;
  await screen.rerender(tree(false));
  expect(scanner.acceptBleText("DISABLED")).toBe(false);
  expect(onScan).not.toHaveBeenCalled();

  // 恢复后可收；主管授权弹窗出现时让出租约（由弹窗独占扫码），关闭后恢复。
  await screen.rerender(tree(true));
  expect(scanner.acceptBleText("ACTIVE")).toBe(true);
  expect(onScan).toHaveBeenLastCalledWith("ACTIVE");
  authorizationState = { kind: "awaiting-supervisor" };
  await act(async () => {
    listeners.forEach((listener) => listener());
  });
  // 主管码不会进页面回调；本用例没挂授权弹窗，所以路由让出后无人接收。
  expect(scanner.acceptBleText("SUPERVISOR-BARCODE")).toBe(false);
  expect(onScan).toHaveBeenCalledTimes(1);
  authorizationState = { kind: "idle" };
  await act(async () => {
    listeners.forEach((listener) => listener());
  });
  expect(scanner.acceptBleText("RESTORED")).toBe(true);
  expect(onScan).toHaveBeenLastCalledWith("RESTORED");

  await screen.unmount();
});

test("端到端：授权弹窗出现时蓝牙主管码进弹窗并提交，收银页收不到；关闭后恢复加购", async () => {
  const scanner = new HidScannerRouter();
  const submitted: string[] = [];
  const service = new OperationAuthorizationService({
    audit: { append: async () => {} },
    cashierAuthentication: {
      login: async (input) => {
        submitted.push(input.userBarcode);
        return {
          session: {
            authorizationExpiresAtUtc: "2026-07-28T07:00:00.000Z",
            authorizationToken: "must-never-render",
            cashierId: "SUPERVISOR",
            cashierName: "Supervisor",
            deviceCode: "IPAD-1",
            isEmergencyOverride: false,
            permissionCodes: ["Permissions.PosTerminal.Sales.ChangePrice"],
            storeCode: "STORE-1",
            userGuid: "supervisor-guid",
          },
          source: "online",
        };
      },
    },
    createId: () => "00000000-0000-4000-8000-000000000001",
    nowIso: () => "2026-07-28T06:00:00.000Z",
  });
  service.activateRequestingCashier({
    cashierId: "REQUESTER",
    cashierName: "Requester",
    deviceCode: "IPAD-1",
    permissions: [],
    storeCode: "STORE-1",
    userGuid: "requester-guid",
  });
  mockRuntime = {
    services: {
      operationAuthorization: {
        status: "available",
        getState: () => service.getState(),
        subscribe: (listener: () => void) => service.subscribe(() => listener()),
      },
      scanner: { router: scanner },
    },
  };
  const onScan = jest.fn<(value: string) => void>();

  // 挂载顺序与 app-providers 一致：授权弹窗在页面之前。
  const screen = await render(
    <ScannerRouteProvider>
      <OperationAuthorizationModal scanner={scanner} service={service} />
      <BleScanProbe onScan={onScan} path="/sales" />
    </ScannerRouteProvider>,
  );
  expect(scanner.acceptBleText("SKU-1")).toBe(true);
  expect(onScan).toHaveBeenLastCalledWith("SKU-1");

  let authorization!: Promise<unknown>;
  await act(async () => {
    authorization = service.authorizeAndRun(
      {
        action: "change-price",
        actionId: "00000000-0000-4000-8000-000000000101",
        permissionCode: "Permissions.PosTerminal.Sales.ChangePrice",
        screen: "PosTerminal",
      },
      () => "completed",
    );
    await Promise.resolve();
  });
  await act(async () => {
    expect(scanner.acceptBleText("SUPERVISOR-BARCODE\r")).toBe(true);
    await Promise.resolve();
  });
  await expect(authorization).resolves.toEqual({
    authorized: true,
    value: "completed",
  });
  expect(submitted).toEqual(["SUPERVISOR-BARCODE"]);
  expect(onScan).toHaveBeenCalledTimes(1);

  await waitFor(() => {
    expect(scanner.acceptBleText("SKU-2")).toBe(true);
    expect(onScan).toHaveBeenLastCalledWith("SKU-2");
  });
  await screen.unmount();
});

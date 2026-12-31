import { beforeEach, expect, jest, test } from "@jest/globals";
import {
  act,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react-native";
import { StyleSheet } from "react-native";

import ReturnsRoute from "../../../app/(pos)/returns";

import {
  createTestBalloonBookingService,
  testBooking,
} from "@/features/balloon-booking/balloon-booking-test-service";
import type { BalloonBookingRuntimeService } from "@/features/balloon-booking/balloon-booking-runtime";

import type { PosNavModel } from "@/ui/shell/pos-app-rail";
import {
  PosNavigationContext,
  type PosNavigationContextValue,
} from "@/ui/shell/pos-navigation-context";
import { PosShellChromeStore, PosShellHost } from "@/ui/shell/pos-shell-host";

let mockRuntime: any;
let mockActiveCashier: any;
let mockReturnScreenProps: any;
let mockSearchParams: Record<string, string | string[]>;
const mockClearActiveCashier = jest.fn();
const mockSignOut = jest.fn();
const mockCreatePresenter = jest.fn<() => Promise<any>>();
const mockDestroyPresenter = jest.fn();
const mockRouterDismissTo = jest.fn();

let mockBleScanOptions: any;
let mockHidCaptureProps: any;
// 扫码路由桥依赖真实导航容器；路由测试只关心页面把码交给了谁，所以替换成可调用的 mock。
jest.mock("@/ui/scanner/scanner-route-bridge", () => ({
  RouteHidScannerCapture: (props: unknown) => {
    mockHidCaptureProps = props;
    return null;
  },
  useRouteBleScan: (options: unknown) => {
    mockBleScanOptions = options;
  },
}));

// 外壳的侧栏 / 顶栏换成假组件：这里只验证出错页向常驻外壳登记了什么。
jest.mock("@/ui/shell/pos-app-rail", () => {
  const { Text: MockText } =
    jest.requireActual<typeof import("react-native")>("react-native");
  return {
    PosAppRail: (props: { active: string }) => (
      <MockText testID="mock-rail">{`rail:${props.active}`}</MockText>
    ),
  };
});
jest.mock("@/ui/shell/status-strip", () => {
  const { Text: MockText } =
    jest.requireActual<typeof import("react-native")>("react-native");
  return { PosStatusStrip: () => <MockText testID="mock-status-strip" /> };
});

jest.mock("expo-router", () => {
  const React = jest.requireActual<typeof import("react")>("react");
  const { Text } =
    jest.requireActual<typeof import("react-native")>("react-native");
  return {
    Redirect: ({ href }: { href: string }) =>
      React.createElement(Text, { testID: "redirect" }, href),
    useRouter: () => ({ dismissTo: mockRouterDismissTo }),
    useLocalSearchParams: () => mockSearchParams,
  };
});

jest.mock("react-i18next", () => ({
  useTranslation: () => ({
    i18n: { language: "zh", resolvedLanguage: "zh" },
  }),
}));

jest.mock("@/core/runtime/pos-runtime-context", () => ({
  usePosRuntime: () => mockRuntime,
}));

jest.mock("@/features/cashier-login", () => ({
  resolveProtectedSalesRouteGate: (
    runtime: Readonly<{ phase: string; device: string }>,
    cashier: unknown,
  ) => {
    if (
      !["ready", "ready-offline"].includes(runtime.phase) ||
      !["authorized-local", "authorized-online"].includes(runtime.device)
    ) {
      return "redirect-index";
    }
    return cashier ? "check-device-identity" : "redirect-login";
  },
  useCashierLoginStore: (selector: (state: unknown) => unknown) =>
    selector({
      activeCashier: mockActiveCashier,
      clearActiveCashier: mockClearActiveCashier,
      signOut: mockSignOut,
    }),
}));

jest.mock("@/features/returns", () => {
  const React = jest.requireActual<typeof import("react")>("react");
  const { Text } =
    jest.requireActual<typeof import("react-native")>("react-native");
  return {
    RETURN_MIN_TOUCH_TARGET: 44,
    ReturnScreen: (props: unknown) => {
      mockReturnScreenProps = props;
      return React.createElement(
        Text,
        { testID: "return-screen" },
        "returns",
      );
    },
  };
});

jest.mock("@/ui/screens/pos-route-loading-screen", () => {
  const React = jest.requireActual<typeof import("react")>("react");
  const { Text } =
    jest.requireActual<typeof import("react-native")>("react-native");
  return {
    PosRouteLoadingScreen: ({ active }: { active: string }) =>
      React.createElement(Text, { testID: "route-loading" }, active),
  };
});

beforeEach(() => {
  jest.clearAllMocks();
  mockReturnScreenProps = null;
  mockHidCaptureProps = undefined;
  mockBleScanOptions = undefined;
  mockSearchParams = {};
  mockActiveCashier = {
    cashierId: "C1",
    cashierName: "Cashier",
    userGuid: "user-1",
    storeCode: "S1",
    deviceCode: "IPAD-1",
    permissions: [],
    source: "online",
  };
  mockCreatePresenter.mockResolvedValue({
    destroy: mockDestroyPresenter,
  });
  mockRuntime = readyRuntime();
});

test("available 时保持稳定加载占位，异步创建窄 presenter 并在返回或卸载时销毁", async () => {
  const pending = deferred<{ destroy(): void }>();
  mockCreatePresenter.mockReturnValueOnce(pending.promise);
  const screen = await render(<ReturnsRoute />);

  // 占位提前高亮「退货」：外壳左侧栏不会在 presenter 建好前消失。
  expect(screen.getByTestId("route-loading").props.children).toBe("returns");
  pending.resolve({ destroy: mockDestroyPresenter });
  await waitFor(() => {
    expect(screen.getByTestId("return-screen")).toBeTruthy();
  });
  expect(mockCreatePresenter).toHaveBeenCalledTimes(1);
  expect(mockCreatePresenter).toHaveBeenCalledWith();
  expect(Object.keys(mockReturnScreenProps).sort()).toEqual([
    "onBack",
    "onManualInputFocusChange",
    "presenter",
  ]);

  mockReturnScreenProps.onBack();
  expect(mockRouterDismissTo).toHaveBeenCalledWith("/sales");

  await screen.unmount();
  expect(mockDestroyPresenter).toHaveBeenCalledTimes(1);
});

test("在常驻外壳里退货出错页仍登记左侧栏并高亮退货，侧栏不会消失", async () => {
  mockRuntime = readyRuntime({
    status: "unavailable",
    reason: "SUPERVISOR_AUTHENTICATION_MISSING",
  });
  const model: PosNavModel = { entries: [], pinned: [] };
  const navigation: PosNavigationContextValue = {
    appVersionLabel: null,
    language: "zh",
    model,
    openSales: () => undefined,
    switchLanguage: () => undefined,
  };
  const store = new PosShellChromeStore();
  const screen = await render(
    <PosNavigationContext.Provider value={navigation}>
      <PosShellHost store={store}>
        <ReturnsRoute />
      </PosShellHost>
    </PosNavigationContext.Provider>,
  );

  await waitFor(() => {
    expect(screen.getByTestId("returns-route-error")).toBeTruthy();
  });
  expect(store.getSnapshot()).toMatchObject({ active: "returns", model });
  expect(screen.getByTestId("mock-rail")).toHaveTextContent("rail:returns");
  await screen.unmount();
});

test("returns unavailable 时显示可恢复错误并允许返回销售", async () => {
  mockRuntime = readyRuntime({
    status: "unavailable",
    reason: "SUPERVISOR_AUTHENTICATION_MISSING",
  });
  const screen = await render(<ReturnsRoute />);

  await waitFor(() => {
    expect(screen.getByTestId("returns-route-error")).toBeTruthy();
  });
  expect(mockCreatePresenter).not.toHaveBeenCalled();
  expect(screen.queryByTestId("returns-route-retry")).toBeNull();

  const back = screen.getByTestId("returns-route-back");
  expect(StyleSheet.flatten(back.props.style).minHeight).toBeGreaterThanOrEqual(
    44,
  );
  await fireEvent.press(back);
  expect(mockRouterDismissTo).toHaveBeenCalledWith("/sales");
});

test("orderRef 路由参数只作为既有小票查询预载值传给 ReturnScreen", async () => {
  mockSearchParams = {
    orderRef: "10000000-0000-4000-8000-000000000001",
  };
  const screen = await render(<ReturnsRoute />);

  await waitFor(() => {
    expect(screen.getByTestId("return-screen")).toBeTruthy();
  });
  expect(mockReturnScreenProps.initialReceiptQuery).toBe(
    "10000000-0000-4000-8000-000000000001",
  );
});

test("普通创建失败可原地重试，失败期间不清空收银员", async () => {
  mockCreatePresenter
    .mockRejectedValueOnce(new Error("temporary return setup failure"))
    .mockResolvedValueOnce({ destroy: mockDestroyPresenter });
  const screen = await render(<ReturnsRoute />);

  await waitFor(() => {
    expect(screen.getByTestId("returns-route-error")).toBeTruthy();
  });
  expect(mockClearActiveCashier).not.toHaveBeenCalled();

  await fireEvent.press(screen.getByTestId("returns-route-retry"));
  await waitFor(() => {
    expect(screen.getByTestId("return-screen")).toBeTruthy();
  });
  expect(mockCreatePresenter).toHaveBeenCalledTimes(2);
});

test("presenter 工厂同步抛错也进入可重试状态，不使 route 崩溃", async () => {
  mockCreatePresenter.mockImplementationOnce(() => {
    throw new Error("synchronous return setup failure");
  });
  const screen = await render(<ReturnsRoute />);

  await waitFor(() => {
    expect(screen.getByTestId("returns-route-error")).toBeTruthy();
  });
  expect(screen.getByTestId("returns-route-retry")).toBeTruthy();
  expect(mockClearActiveCashier).not.toHaveBeenCalled();
});

test("Returns.View 明确拒绝时退回既有销售页，不清空 cashier 或 signOut", async () => {
  mockCreatePresenter.mockRejectedValueOnce({
    code: "RETURN_VIEW_FORBIDDEN",
  });
  const screen = await render(<ReturnsRoute />);

  await waitFor(() => {
    expect(mockRouterDismissTo).toHaveBeenCalledWith("/sales");
  });
  expect(mockClearActiveCashier).not.toHaveBeenCalled();
  expect(mockSignOut).not.toHaveBeenCalled();
  expect(screen.queryByTestId("returns-route-error")).toBeNull();
});

test("route 只向 ReturnScreen 传 presenter/back/输入框焦点回调，不读取或泄露私有依赖", async () => {
  const privateAccess = jest.fn();
  const returns = {
    status: "available",
    createPresenter: mockCreatePresenter,
    hasRecoveryRequired: jest.fn(async () => false),
  };
  for (const key of [
    "database",
    "ledger",
    "authorization",
    "provider",
    "protectedRecoveryKey",
  ]) {
    Object.defineProperty(returns, key, {
      configurable: true,
      get: privateAccess,
    });
  }
  mockRuntime = readyRuntime(returns);
  const screen = await render(<ReturnsRoute />);

  await waitFor(() => {
    expect(screen.getByTestId("return-screen")).toBeTruthy();
  });
  expect(privateAccess).not.toHaveBeenCalled();
  expect(mockCreatePresenter).toHaveBeenCalledWith();
  expect(mockReturnScreenProps).toEqual({
    onBack: expect.any(Function),
    onManualInputFocusChange: expect.any(Function),
    presenter: expect.objectContaining({
      destroy: mockDestroyPresenter,
    }),
  });
});

const BALLOON_ORDER = "11111111-2222-3333-4444-55558f2c41d7";

test("查到的单还有没充的气球预定时提醒一句；取消以后、换了没有预定的单就不再提醒", async () => {
  const booking = testBooking({ orderGuid: BALLOON_ORDER });
  const bookings = createTestBalloonBookingService([booking]);
  const order = await renderReturnsWithBookings(bookings.service);
  expect(mockReturnScreenProps.orderNotice).toBeUndefined();

  await act(async () => order.show("#8F2C41D7"));
  expect(mockReturnScreenProps.orderNotice).toMatch(/^这张单有还没充的预定：.+ · Sarah Chen。/);
  await act(async () => order.show("#00000000"));
  expect(mockReturnScreenProps.orderNotice).toBeUndefined();

  await act(async () => order.show("#8F2C41D7"));
  expect(mockReturnScreenProps.orderNotice).toBeDefined();
  await act(async () => bookings.patch(booking.bookingGuid, { status: "Cancelled" }));
  expect(mockReturnScreenProps.orderNotice).toBeUndefined();
});

test("本机没有的预定问服务器；本机刚取消的不听服务器的；断网、没开这项功能时不提醒", async () => {
  const booking = testBooking({ orderGuid: BALLOON_ORDER });
  const search = jest.fn<BalloonBookingRuntimeService["search"]>(async () => ({
    // 关键字也会匹配到姓名、电话，别的单不能算进来。
    bookings: [testBooking({ bookingGuid: "other", customerName: "Tom", orderGuid: "order-2" }), booking],
    hasMore: false,
    serverTimeMs: Date.now(),
  }));
  const remote = await renderReturnsWithBookings(
    createTestBalloonBookingService([], { search }).service,
  );
  await act(async () => remote.show("#8F2C41D7"));
  expect(search).toHaveBeenCalledWith({ keyword: "8F2C41D7", status: "Pending" });
  expect(mockReturnScreenProps.orderNotice).toContain("Sarah Chen");
  await remote.unmount();

  const cancelledHere = await renderReturnsWithBookings(
    createTestBalloonBookingService([{ ...booking, status: "Cancelled" }], { search }).service,
  );
  await act(async () => cancelledHere.show("#8F2C41D7"));
  expect(mockReturnScreenProps.orderNotice).toBeUndefined();
  await cancelledHere.unmount();

  const offline = await renderReturnsWithBookings(
    createTestBalloonBookingService([], {
      search: async () => {
        throw new Error("offline");
      },
    }).service,
  );
  await act(async () => offline.show("#8F2C41D7"));
  expect(mockReturnScreenProps.orderNotice).toBeUndefined();
  await offline.unmount();

  search.mockClear();
  const disabled = createTestBalloonBookingService([booking], { search });
  disabled.setEnabled(false);
  const off = await renderReturnsWithBookings(disabled.service);
  await act(async () => off.show("#8F2C41D7"));
  expect(mockReturnScreenProps.orderNotice).toBeUndefined();
  expect(search).not.toHaveBeenCalled();
});

/** 打开退货页，并能控制退货流程查到的是哪张单。 */
async function renderReturnsWithBookings(balloonBooking: BalloonBookingRuntimeService) {
  let orderSummary: string | null = null;
  const listeners = new Set<() => void>();
  mockCreatePresenter.mockResolvedValueOnce({
    ...bleReturnPresenter({}),
    getState: () => ({ busy: false, phase: "search", mode: "receipt", orderSummary }),
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
  const runtime = readyRuntime();
  mockRuntime = { ...runtime, services: { ...runtime.services, balloonBooking } };
  mockReturnScreenProps = null;
  const screen = await render(<ReturnsRoute />);
  await waitFor(() => expect(mockReturnScreenProps).not.toBeNull());
  return {
    show(next: string | null) {
      orderSummary = next;
      for (const listener of [...listeners]) listener();
    },
    unmount: () => screen.unmount(),
  };
}

function readyRuntime(
  returns: Readonly<Record<string, unknown>> = {
    status: "available",
    createPresenter: mockCreatePresenter,
    hasRecoveryRequired: jest.fn(async () => false),
  },
) {
  return {
    state: { phase: "ready", device: "authorized-online" },
    services: { returns },
  };
}

function deferred<T>(): Readonly<{
  promise: Promise<T>;
  resolve(value: T): void;
}> {
  let resolvePromise: (value: T) => void = () => undefined;
  const promise = new Promise<T>((resolve) => {
    resolvePromise = resolve;
  });
  return {
    promise,
    resolve: resolvePromise,
  };
}

function bleReturnPresenter(state: Record<string, unknown>) {
  return {
    destroy: mockDestroyPresenter,
    getState: () => ({ busy: false, phase: "search", mode: "receipt", ...state }),
    loadReceipt: jest.fn(async (_query: string) => true),
    addNoReceiptProduct: jest.fn(async (_query: string) => true),
  };
}

test("BLE 扫码枪：有小票模式扫小票条码直接查单，无小票模式扫商品码直接加行", async () => {
  for (const [mode, expectLoad] of [["receipt", true], ["no-receipt", false]] as const) {
    const presenter = bleReturnPresenter({ mode });
    mockCreatePresenter.mockResolvedValueOnce(presenter);
    mockBleScanOptions = undefined;
    const screen = await render(<ReturnsRoute />);
    await waitFor(() => {
      expect(screen.getByTestId("return-screen")).toBeTruthy();
    });

    expect(mockBleScanOptions.path).toBe("/returns");
    // 没有输入框聚焦时由 RouteHidScannerCapture 统一收码（含 BLE 来源），BLE 单独订阅此时关闭，避免一个码处理两次。
    expect(mockBleScanOptions.enabled).toBe(false);
    // 输入框聚焦（HID 让位）后，BLE 订阅接手：蓝牙数据模式的枪仍能扫进来。
    await act(async () => {
      mockReturnScreenProps.onManualInputFocusChange(true);
    });
    expect(mockBleScanOptions.enabled).toBe(true);
    mockBleScanOptions.onScan("6E0F13AB");
    expect(presenter.loadReceipt).toHaveBeenCalledTimes(expectLoad ? 1 : 0);
    expect(presenter.addNoReceiptProduct).toHaveBeenCalledTimes(expectLoad ? 0 : 1);
    expect(
      (expectLoad ? presenter.loadReceipt : presenter.addNoReceiptProduct).mock.calls[0]?.[0],
    ).toBe("6E0F13AB");
    await screen.unmount();
  }
});

test("BLE 扫码枪：提交中 / 结果页 / 处理中的退货页不处理扫码，避免打断正在进行的退款", async () => {
  for (const state of [
    { busy: true },
    { phase: "submitting" },
    { phase: "unknown" },
    { phase: "success" },
    { phase: "failed" },
  ]) {
    const presenter = bleReturnPresenter(state);
    mockCreatePresenter.mockResolvedValueOnce(presenter);
    const screen = await render(<ReturnsRoute />);
    await waitFor(() => {
      expect(screen.getByTestId("return-screen")).toBeTruthy();
    });

    mockBleScanOptions.onScan("6E0F13AB");
    expect(presenter.loadReceipt).not.toHaveBeenCalled();
    expect(presenter.addNoReceiptProduct).not.toHaveBeenCalled();
    await screen.unmount();
  }
});

test("HID 扫码枪：不要求光标在输入框内，全局捕获整码后有小票查单、无小票加行", async () => {
  for (const [mode, expectLoad] of [["receipt", true], ["no-receipt", false]] as const) {
    const presenter = bleReturnPresenter({ mode });
    mockCreatePresenter.mockResolvedValueOnce(presenter);
    mockHidCaptureProps = undefined;
    const screen = await render(<ReturnsRoute />);
    await waitFor(() => {
      expect(screen.getByTestId("return-screen")).toBeTruthy();
    });

    // 没有任何输入框聚焦：HID 全局捕获开着，用 product 场景，只挂在 /returns。
    expect(mockHidCaptureProps.path).toBe("/returns");
    expect(mockHidCaptureProps.context).toBe("product");
    expect(mockHidCaptureProps.enabled).toBe(true);
    mockHidCaptureProps.onScan("6E0F13AB", "hid");
    expect(presenter.loadReceipt).toHaveBeenCalledTimes(expectLoad ? 1 : 0);
    expect(presenter.addNoReceiptProduct).toHaveBeenCalledTimes(expectLoad ? 0 : 1);
    expect(
      (expectLoad ? presenter.loadReceipt : presenter.addNoReceiptProduct).mock.calls[0]?.[0],
    ).toBe("6E0F13AB");
    await screen.unmount();
  }
});

test("HID 扫码枪：提交中 / 结果页 / 处理中的退货页同样不处理全局捕获到的码", async () => {
  for (const state of [
    { busy: true },
    { phase: "submitting" },
    { phase: "unknown" },
    { phase: "success" },
    { phase: "failed" },
  ]) {
    const presenter = bleReturnPresenter(state);
    mockCreatePresenter.mockResolvedValueOnce(presenter);
    const screen = await render(<ReturnsRoute />);
    await waitFor(() => {
      expect(screen.getByTestId("return-screen")).toBeTruthy();
    });

    mockHidCaptureProps.onScan("6E0F13AB", "hid");
    expect(presenter.loadReceipt).not.toHaveBeenCalled();
    expect(presenter.addNoReceiptProduct).not.toHaveBeenCalled();
    await screen.unmount();
  }
});

test("输入框聚焦时 HID 全局捕获让位、BLE 订阅接手；失焦后恢复，两者任何时刻只开一个", async () => {
  jest.useFakeTimers();
  try {
    const presenter = bleReturnPresenter({ mode: "receipt" });
    mockCreatePresenter.mockResolvedValueOnce(presenter);
    const screen = await render(<ReturnsRoute />);
    await waitFor(() => {
      expect(screen.getByTestId("return-screen")).toBeTruthy();
    });
    expect(typeof mockReturnScreenProps.onManualInputFocusChange).toBe("function");
    expect(mockHidCaptureProps.enabled).toBe(true);
    expect(mockBleScanOptions.enabled).toBe(false);

    // 光标进入输入框：键盘模式的枪直接往输入框打字，隐藏输入让位；蓝牙枪仍要有租约才收得到码。
    await act(async () => {
      mockReturnScreenProps.onManualInputFocusChange(true);
    });
    expect(mockHidCaptureProps.enabled).toBe(false);
    expect(mockBleScanOptions.enabled).toBe(true);
    mockBleScanOptions.onScan("6E0F13AB");
    expect(presenter.loadReceipt).toHaveBeenCalledTimes(1);

    // 失焦要等下一轮事件循环才恢复：输入框之间交接（先 blur 再 focus）时不让隐藏输入抢焦点。
    await act(async () => {
      mockReturnScreenProps.onManualInputFocusChange(false);
    });
    expect(mockHidCaptureProps.enabled).toBe(false);
    await act(async () => {
      mockReturnScreenProps.onManualInputFocusChange(true);
      jest.runOnlyPendingTimers();
    });
    expect(mockHidCaptureProps.enabled).toBe(false);
    await act(async () => {
      mockReturnScreenProps.onManualInputFocusChange(false);
      jest.runOnlyPendingTimers();
    });
    expect(mockHidCaptureProps.enabled).toBe(true);
    expect(mockBleScanOptions.enabled).toBe(false);
    await screen.unmount();
  } finally {
    jest.useRealTimers();
  }
});

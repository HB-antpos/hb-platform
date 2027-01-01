import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, waitFor } from "@testing-library/react-native";

import SalesRoute from "../../../app/(pos)/sales";
import {
  offerPendingSalesScan,
  PENDING_SALES_SCAN_MAX_AGE_MS,
  takePendingSalesScan,
} from "@/ui/scanner/pending-scan-handoff";

import { createProductionInstallmentRuntime } from "@/core/runtime/production-installment-runtime";
import {
  createTestBalloonBookingService,
  testBooking,
} from "@/features/balloon-booking/balloon-booking-test-service";
import { InstallmentParkError } from "@/features/installments/installment-parking";
import { passesPosDestinationGuard } from "@/features/navigation/pos-destination-access";
import {
  clearPaymentComplete,
  getPaymentComplete,
  offerPaymentComplete,
  type PaymentCompleteResult,
} from "@/features/payments/payment-complete-handoff";
import { PosNavigationContext } from "@/ui/shell/pos-navigation-context";

let mockRuntime: any;
let mockActiveCashier: any;
let mockSalesScreenProps: any;
let mockRouteCaptureProps: any;
let mockRouteBleScanOptions: any;
let mockUpdateGate: any;
let mockUpdatePolicy: any;
// 路由里有多个 useFocusEffect（结账冻结释放、考勤码），这里全部记下，聚焦时逐个执行。
const mockSalesRouteFocusEffects = new Set<() => unknown>();
let mockAuthorizationState: Readonly<{ kind: string }>;
let mockAuthorizationListener: (() => void) | null;
let mockPresenterState: any;
let mockPresenterListener: (() => void) | null;
type MockSalesFeedbackEvent = Readonly<{ kind: string }>;
const mockSalesFeedbackSubscription: {
  listener?: (event: MockSalesFeedbackEvent) => void;
} = {};
const mockClearActiveCashier = jest.fn();
const mockCreatePresenter = jest.fn();
// 一码多商品待选日志：路由创建 presenter 时绑定到中心程序日志。
let mockLookupSelectionLogListener:
  | ((event: Readonly<Record<string, unknown>>) => void)
  | null = null;
const mockSubscribeLookupSelectionLog = jest.fn(
  (listener: (event: Readonly<Record<string, unknown>>) => void) => {
    mockLookupSelectionLogListener = listener;
    return () => {
      mockLookupSelectionLogListener = null;
    };
  },
);
const mockDestroyPresenter = jest.fn();
const mockUnsubscribeSalesFeedback = jest.fn();
const mockSubscribeSalesFeedback = jest.fn<
  (listener: (event: MockSalesFeedbackEvent) => void) => () => void
>();
const mockUnsubscribePresenter = jest.fn();
const mockSubscribePresenter = jest.fn<(listener: () => void) => () => void>();
const mockMarkSalesFirstFrameCommitted = jest.fn();
const mockMarkSalesInteractive = jest.fn();
const mockBusinessStartupFail = jest.fn();
const mockPlaySound = jest.fn();
const mockRouterPush = jest.fn();
const mockRouterReplace = jest.fn();
const mockHasRecoveryRequired = jest.fn<() => Promise<boolean>>();
const mockInstallmentHasRecoveryRequired =
  jest.fn<() => Promise<boolean>>();
/** 退货恢复探针：销售页启动检查绝不能咨询它（未结退货不得把人送回付款页或让销售页失败）。 */
const mockReturnHasRecoveryRequired = jest.fn<() => Promise<boolean>>();
const mockRandomUUID = jest.fn();
const mockAddLookupCode = jest.fn<() => Promise<boolean>>();
const mockAddScannedLookupCode =
  jest.fn<(barcode: string, source: "hid" | "camera") => Promise<boolean>>();
const mockPrepareOnlineCheckout = jest.fn<() => Promise<any>>();
const mockReleasePreparedCheckout = jest.fn();
const mockCatalogFindExact =
  jest.fn<(lookupCode: string) => Promise<any>>();
const mockReprintReceipt = jest.fn<() => Promise<any>>();
const mockOpenCashDrawer = jest.fn<() => Promise<any>>();
const mockPerformSelectedUpdate = jest.fn<() => Promise<any>>();
const mockRecordApplicationLog = jest.fn();
const mockSetQuery = jest.fn();
const mockToggleAppLanguage = jest.fn<() => Promise<"en" | "zh">>();
const mockReadCameraScanMode = jest.fn<() => "single" | "continuous">();
const mockSaveCameraScanMode =
  jest.fn<(mode: "single" | "continuous") => Promise<void>>();
const mockRequireNoPendingLookupSelections = jest.fn<() => boolean>();
const mockReleaseCameraContext = jest.fn();
const mockAcquireScannerContext = jest.fn(
  (_context: string) => mockReleaseCameraContext,
);
const mockAcceptCameraText = jest.fn();
const mockUnsubscribeAuthorization = jest.fn();
const mockSubscribeAuthorization = jest.fn<
  (listener: () => void) => () => void
>();
const mockGetAuthorizationState = jest.fn(() => mockAuthorizationState);


jest.mock("@/features/scanner-camera/camera-scanner-modal", () => ({
  CameraScannerModal: () => null,
}));

jest.mock("expo-router", () => {
  const React = jest.requireActual<typeof import("react")>("react");
  const { Text } =
    jest.requireActual<typeof import("react-native")>("react-native");
  return {
    Redirect: ({ href }: { href: string }) =>
      React.createElement(Text, { testID: "redirect" }, href),
    useFocusEffect: (effect: () => void) => {
      React.useEffect(() => {
        mockSalesRouteFocusEffects.add(effect);
        return () => {
          mockSalesRouteFocusEffects.delete(effect);
        };
      }, [effect]);
    },
    useRouter: () => ({ push: mockRouterPush, replace: mockRouterReplace }),
  };
});

jest.mock("expo-crypto", () => ({
  randomUUID: () => mockRandomUUID(),
}));

jest.mock("react-i18next", () => ({
  useTranslation: () => ({
    i18n: { language: "en", resolvedLanguage: "en" },
  }),
}));

jest.mock("@/i18n", () => ({
  toggleAppLanguage: () => mockToggleAppLanguage(),
}));

jest.mock("@/ui/feedback/pos-sound-context", () => ({
  usePosSound: () => ({ play: mockPlaySound }),
}));

jest.mock("@/core/runtime/pos-runtime-context", () => ({
  usePosRuntime: () => mockRuntime,
}));

jest.mock("@/core/performance/business-startup-clock", () => ({
  businessStartupClock: {
    markSalesFirstFrameCommitted: () => mockMarkSalesFirstFrameCommitted(),
    markSalesInteractive: () => mockMarkSalesInteractive(),
    fail: () => mockBusinessStartupFail(),
  },
}));

jest.mock("@/features/cashier-login", () => {
  const cashierStoreState = () => ({
    activeCashier: mockActiveCashier,
    clearActiveCashier: mockClearActiveCashier,
  });
  return {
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
    useCashierLoginStore: Object.assign(
      (selector: (state: unknown) => unknown) => selector(cashierStoreState()),
      { getState: cashierStoreState },
    ),
  };
});

jest.mock("@/features/sales/ui", () => {
  const React = jest.requireActual<typeof import("react")>("react");
  const { Text } =
    jest.requireActual<typeof import("react-native")>("react-native");
  return {
    resolveSalesLocale: () => "en",
    SalesScreen: (props: unknown) => {
      mockSalesScreenProps = props;
      return React.createElement(Text, { testID: "sales-screen" }, "sales");
    },
  };
});

jest.mock("@/ui/preferences/terminal-ui-preferences", () => ({
  readCameraScanMode: () => mockReadCameraScanMode(),
  saveCameraScanMode: (mode: "single" | "continuous") =>
    mockSaveCameraScanMode(mode),
}));

jest.mock("@/ui/scanner/scanner-route-bridge", () => {
  const React = jest.requireActual<typeof import("react")>("react");
  const { Text } =
    jest.requireActual<typeof import("react-native")>("react-native");
  return {
    RouteHidScannerCapture: (props: unknown) => {
      mockRouteCaptureProps = props;
      return React.createElement(
        Text,
        { testID: "hid-scanner-capture-mock" },
        String((props as { enabled?: boolean }).enabled ?? true),
      );
    },
    useRouteBleScan: (options: unknown) => {
      mockRouteBleScanOptions = options;
    },
  };
});

jest.mock("@/features/catalog/maintenance", () => ({
  canDownloadCatalog: (permissions: readonly string[]) =>
    permissions.includes("Permissions.PosTerminal.Settings.CatalogDownload"),
}));

jest.mock("@/ui/screens/bootstrap-screen", () => {
  const React = jest.requireActual<typeof import("react")>("react");
  const { Text } =
    jest.requireActual<typeof import("react-native")>("react-native");
  return {
    BootstrapScreen: () =>
      React.createElement(Text, { testID: "bootstrap" }, "bootstrap"),
  };
});

jest.mock("@/ui/shell/status-strip", () => {
  const React = jest.requireActual<typeof import("react")>("react");
  const { Text } =
    jest.requireActual<typeof import("react-native")>("react-native");
  return {
    PosStatusStrip: () =>
      React.createElement(Text, { testID: "status-strip" }, "status"),
  };
});

beforeEach(() => {
  jest.clearAllMocks();
  clearPaymentComplete();
  mockSalesScreenProps = null;
  mockRouteCaptureProps = null;
  mockRouteBleScanOptions = null;
  mockSalesRouteFocusEffects.clear();
  mockAuthorizationListener = null;
  mockPresenterListener = null;
  mockAuthorizationState = { kind: "idle" };
  mockSubscribeAuthorization.mockImplementation((listener) => {
    mockAuthorizationListener = listener;
    return mockUnsubscribeAuthorization;
  });
  delete mockSalesFeedbackSubscription.listener;
  mockSubscribeSalesFeedback.mockImplementation((listener) => {
    mockSalesFeedbackSubscription.listener = listener;
    return mockUnsubscribeSalesFeedback;
  });
  mockSubscribePresenter.mockImplementation((listener) => {
    mockPresenterListener = listener;
    return mockUnsubscribePresenter;
  });
  mockHasRecoveryRequired.mockResolvedValue(false);
  mockInstallmentHasRecoveryRequired.mockResolvedValue(false);
  mockReturnHasRecoveryRequired.mockResolvedValue(false);
  mockAddLookupCode.mockResolvedValue(true);
  mockAddScannedLookupCode.mockResolvedValue(true);
  mockPrepareOnlineCheckout.mockResolvedValue({
    revision: 7,
    lines: [{ lineId: "line-1" }],
    actualAmount: { currency: "AUD", cents: 1_250 },
  });
  mockCatalogFindExact.mockResolvedValue(null);
  mockReprintReceipt.mockResolvedValue({
    state: "Printed",
    errorCode: null,
  });
  mockOpenCashDrawer.mockResolvedValue({
    state: "Completed",
    errorCode: null,
  });
  mockPerformSelectedUpdate.mockResolvedValue({
    action: "open-app-store",
    url: "https://apps.apple.com/au/app/hb-pos/id123456789",
  });
  mockRandomUUID.mockReturnValue("123e4567-e89b-42d3-a456-426614174000");
  mockToggleAppLanguage.mockResolvedValue("zh");
  mockReadCameraScanMode.mockReturnValue("single");
  mockSaveCameraScanMode.mockResolvedValue(undefined);
  mockRequireNoPendingLookupSelections.mockReturnValue(true);
  mockActiveCashier = {
    cashierId: "C1",
    cashierName: "Cashier",
    userGuid: "user-1",
    storeCode: "S1",
    deviceCode: "IPAD-1",
    permissions: [
      "Permissions.PosTerminal.CashDrawer.Open",
      "Permissions.PosTerminal.History.View",
      "Permissions.PosTerminal.SpecialProducts.View",
      "Permissions.PosTerminal.DailyClose.View",
      "Permissions.PosTerminal.Installments.View",
      "Permissions.PosTerminal.Settings.View",
    ],
    source: "online",
  };
  mockPresenterState = {
    phase: "selling",
    cart: {
      revision: 7,
      lines: [{ lineId: "line-1" }],
      actualAmount: { currency: "AUD", cents: 1_250 },
    },
    capabilities: {
      catalog: true,
      cartEditing: true,
    },
  };
  mockCreatePresenter.mockReturnValue({
    addLookupCode: mockAddLookupCode,
    addScannedLookupCode: mockAddScannedLookupCode,
    destroy: mockDestroyPresenter,
    getState: () => mockPresenterState,
    prepareOnlineCheckout: mockPrepareOnlineCheckout,
    releasePreparedCheckout: mockReleasePreparedCheckout,
    requireNoPendingLookupSelections: mockRequireNoPendingLookupSelections,
    setQuery: mockSetQuery,
    subscribe: mockSubscribePresenter,
    subscribeFeedback: mockSubscribeSalesFeedback,
    subscribeLookupSelectionLog: mockSubscribeLookupSelectionLog,
  });
  mockUpdateGate = {
    state: "enabled",
    canStartNewTransaction: true,
    canContinueRecovery: true,
  };
  mockUpdatePolicy = {
    enabled: true,
    minimumSupportedVersion: null,
    latestVersion: null,
    forceUpdate: false,
    appStoreUrl: null,
    releaseMessage: null,
  };
  mockRuntime = readyRuntime();
});

afterEach(() => {
  jest.useRealTimers();
});

test("销售路由零参数创建生产 presenter，并在卸载时销毁", async () => {
  const screen = await render(<SalesRoute />);

  await waitFor(() => {
    expect(screen.getByTestId("sales-screen")).toBeTruthy();
  });

  expect(mockCreatePresenter).toHaveBeenCalledTimes(1);
  expect(mockCreatePresenter).toHaveBeenCalledWith();
  expect(mockSubscribeLookupSelectionLog).toHaveBeenCalledTimes(1);
  mockRecordApplicationLog.mockClear();
  mockLookupSelectionLogListener?.({
    action: "abandoned",
    choiceId: 1,
    selectionId: "lookup-1",
    source: "hid",
    lookupCodeTail: "1470",
    lookupCodeLength: 13,
    candidateCount: 2,
    candidateProducts: "P-FLY,P-FLOWER",
    queueLength: 0,
    waitedMs: 800,
    sameLookupCodeAsPrevious: false,
    reason: "cart-cleared",
    productCode: null,
  });
  expect(mockRecordApplicationLog).toHaveBeenCalledWith(
    expect.objectContaining({
      level: "Warning",
      category: "sales.scan-choice",
      message: "Pending scan choice abandoned.",
    }),
  );

  // 运行时 mock 未提供 nativeAppVersion / updateIdentity：路由仍传版本行并回退 unknown。
  expect(mockSalesScreenProps.appVersionLabel).toBe(
    "vunknown (unknown)",
  );

  mockSalesScreenProps.onOpenHeldOrders();
  expect(mockRouterPush).toHaveBeenCalledWith("/held-orders");
  mockSalesScreenProps.onOpenDailyClose();
  expect(mockRouterPush).toHaveBeenCalledWith("/daily-close");
  mockSalesScreenProps.onOpenReturns();
  expect(mockRouterPush).toHaveBeenCalledWith("/returns");
  mockSalesScreenProps.onOpenRemoteHistory();
  expect(mockRouterPush).toHaveBeenCalledWith("/remote-history");
  mockSalesScreenProps.onOpenLocalHistory();
  expect(mockRouterPush).toHaveBeenCalledWith("/local-history");
  mockSalesScreenProps.onOpenSpecialProducts();
  expect(mockRouterPush).toHaveBeenCalledWith("/special-products");
  mockSalesScreenProps.onOpenInstallments();
  expect(mockRouterPush).toHaveBeenCalledWith("/installments");
  mockSalesScreenProps.onOpenSettings();
  expect(mockRouterPush).toHaveBeenCalledWith("/settings");
  mockSalesScreenProps.onOpenSyncHistory();
  expect(mockRouterPush).toHaveBeenCalledWith("/sync-history");
  mockSalesScreenProps.onOpenPayment({
    revision: 7,
    lines: [{ lineId: "line-1" }],
    actualAmount: { currency: "AUD", cents: 1_250 },
  });
  expect(mockPrepareOnlineCheckout).not.toHaveBeenCalled();
  expect(mockRouterPush).toHaveBeenCalledWith({
    pathname: "/payment",
    params: {
      checkoutIntentId: "123e4567-e89b-42d3-a456-426614174000",
      revision: "7",
      totalCents: "1250",
    },
  });
  expect(mockSalesScreenProps.onOpenCatalogMaintenance).toBeUndefined();
  expect(mockSalesScreenProps.newTransactionGate).toEqual(mockUpdateGate);
  mockSalesScreenProps.onSwitchLanguage();
  expect(mockToggleAppLanguage).toHaveBeenCalledTimes(1);

  await screen.unmount();
  expect(mockDestroyPresenter).toHaveBeenCalledTimes(1);
});

test("销售首帧提交后仍等待目录与销售录入实际可交互", async () => {
  mockPresenterState = {
    ...mockPresenterState,
    capabilities: {
      ...mockPresenterState.capabilities,
      catalog: false,
    },
  };
  const screen = await render(<SalesRoute />);

  await waitFor(() => {
    expect(screen.getByTestId("sales-screen")).toBeTruthy();
    expect(mockMarkSalesFirstFrameCommitted).toHaveBeenCalledTimes(1);
  });
  expect(mockMarkSalesInteractive).not.toHaveBeenCalled();

  await act(async () => {
    mockPresenterState = {
      ...mockPresenterState,
      capabilities: {
        ...mockPresenterState.capabilities,
        catalog: true,
      },
    };
    mockPresenterListener?.();
    await Promise.resolve();
  });

  expect(mockMarkSalesInteractive).toHaveBeenCalledTimes(1);
});

test("销售反馈逐项映射声音 cue，并在路由卸载时解除订阅", async () => {
  const screen = await render(<SalesRoute />);
  await waitFor(() => {
    expect(screen.getByTestId("sales-screen")).toBeTruthy();
  });
  expect(mockSubscribeSalesFeedback).toHaveBeenCalledTimes(1);

  const cases = [
    ["query-found", "query-found"],
    ["query-empty", "query-empty"],
    ["query-error", "query-error"],
    ["choice-needed", "choice-needed"],
    ["added", "cart-added"],
    ["incremented", "cart-incremented"],
    ["not-found", "cart-not-found"],
    ["failed-blocked", "cart-failed-blocked"],
  ] as const;
  for (const [kind] of cases) {
    mockSalesFeedbackSubscription.listener?.({ kind });
  }

  expect(mockPlaySound.mock.calls).toEqual(
    cases.map(([, cue]) => [cue]),
  );
  await screen.unmount();
  expect(mockUnsubscribeSalesFeedback).toHaveBeenCalledTimes(1);
});

test("本机历史与分期入口分别使用 History.View 和 Installments.View", async () => {
  mockActiveCashier = {
    ...mockActiveCashier,
    permissions: ["Permissions.PosTerminal.History.View"],
  };
  const historyOnly = await render(<SalesRoute />);
  await waitFor(() => {
    expect(historyOnly.getByTestId("sales-screen")).toBeTruthy();
  });
  expect(mockSalesScreenProps.onOpenRemoteHistory).toBeInstanceOf(Function);
  expect(mockSalesScreenProps.onOpenLocalHistory).toBeInstanceOf(Function);
  expect(mockSalesScreenProps.onOpenInstallments).toBeUndefined();
  await historyOnly.unmount();

  mockActiveCashier = {
    ...mockActiveCashier,
    permissions: ["Permissions.PosTerminal.Installments.View"],
  };
  const installmentsOnly = await render(<SalesRoute />);
  await waitFor(() => {
    expect(installmentsOnly.getByTestId("sales-screen")).toBeTruthy();
  });
  expect(mockSalesScreenProps.onOpenRemoteHistory).toBeUndefined();
  expect(mockSalesScreenProps.onOpenLocalHistory).toBeUndefined();
  expect(mockSalesScreenProps.onOpenInstallments).toBeInstanceOf(Function);
  await installmentsOnly.unmount();
});

test("销售功能按钮只调用受保护履约 facade，并完整映射终态", async () => {
  const screen = await render(<SalesRoute />);
  await waitFor(() => {
    expect(screen.getByTestId("sales-screen")).toBeTruthy();
  });

  const cases = [
    ["Printed", "completed"],
    ["Completed", "completed"],
    ["not-found", "not-found"],
    ["denied", "denied"],
    ["not-retryable", "unavailable"],
    ["Ambiguous", "unknown"],
    ["Unknown", "unknown"],
    ["recovery-required", "unknown"],
    ["Failed", "failed"],
  ] as const;
  for (const [state, kind] of cases) {
    mockReprintReceipt.mockResolvedValueOnce({
      state,
      errorCode: state === "denied" ? "PERMISSION_DENIED" : null,
    });
    assertUtilityResult(
      await mockSalesScreenProps.onReprintReceipt(),
      kind,
    );
  }
  assertUtilityResult(
    await mockSalesScreenProps.onOpenCashDrawer(),
    "completed",
  );
  expect(mockReprintReceipt).toHaveBeenCalledTimes(cases.length);
  expect(mockOpenCashDrawer).toHaveBeenCalledTimes(1);

  // 手动开箱被本机设置挡住时，原因码要带回收银页；其他 not-found 不带原因。
  const drawerBlocks = [
    ["DRAWER_DISABLED", { kind: "not-found", drawerBlock: "disabled" }],
    [
      "DRAWER_PRINTER_NOT_CONFIGURED",
      { kind: "not-found", drawerBlock: "printer-missing" },
    ],
    [null, { kind: "not-found" }],
  ] as const;
  for (const [errorCode, expected] of drawerBlocks) {
    mockOpenCashDrawer.mockResolvedValueOnce({
      state: "not-found",
      errorCode,
    });
    expect(await mockSalesScreenProps.onOpenCashDrawer()).toEqual(expected);
  }
  await screen.unmount();
});

test("购物车商品详情返回真实条码，并接受目录复核后的可信图片地址", async () => {
  const screen = await render(<SalesRoute />);
  await waitFor(() => {
    expect(screen.getByTestId("sales-screen")).toBeTruthy();
  });
  const identity = {
    productCode: "P-1",
    lookupCode: "930000000001",
  };
  mockCatalogFindExact.mockResolvedValue({
    ...identity,
    barcode: "934000000001",
    productImage: "/media/products/milk.png",
  });

  await expect(
    mockSalesScreenProps.resolveCartProductDetails(identity),
  ).resolves.toEqual({
    barcode: "934000000001",
    imageUri: "https://pos.example.test/media/products/milk.png",
  });

  await expect(
    mockSalesScreenProps.resolveCartProductImage(identity),
  ).resolves.toBe(
    "https://pos.example.test/media/products/milk.png",
  );
  expect(mockCatalogFindExact).toHaveBeenLastCalledWith(
    identity.lookupCode,
  );

  mockCatalogFindExact.mockResolvedValue({
    ...identity,
    productImage: "https://cdn.example.test/milk.png",
  });
  await expect(
    mockSalesScreenProps.resolveCartProductImage(identity),
  ).resolves.toBe("https://cdn.example.test/milk.png");

  mockCatalogFindExact.mockResolvedValue({
    ...identity,
    productImage:
      "https://user:password@pos.example.test/milk.png",
  });
  await expect(
    mockSalesScreenProps.resolveCartProductImage(identity),
  ).resolves.toBeNull();

  mockCatalogFindExact.mockResolvedValue({
    ...identity,
    productCode: "P-OTHER",
    productImage: "/media/products/other.png",
  });
  await expect(
    mockSalesScreenProps.resolveCartProductImage(identity),
  ).resolves.toBeNull();

  mockCatalogFindExact.mockClear();
  await expect(
    mockSalesScreenProps.resolveCartProductImage({
      productCode: " ",
      lookupCode: identity.lookupCode,
    }),
  ).resolves.toBeNull();
  expect(mockCatalogFindExact).not.toHaveBeenCalled();
  await screen.unmount();
});

test("一码多商品时按商品编码在同码候选中取图，非胜出商品行也能显示自己的图片", async () => {
  const findExactCandidates = jest.fn(async (_lookupCode: string) => [
    {
      productCode: "P-FLY",
      lookupCode: "6405090401470",
      barcode: "9300000000017",
      productImage: "/media/products/fly.png",
    },
    {
      productCode: "P-FLOWER",
      lookupCode: "6405090401470",
      barcode: "6405090401470",
      productImage: "/media/products/flower.png",
    },
  ]);
  mockRuntime.services.catalog.findExactCandidates = findExactCandidates;
  const screen = await render(<SalesRoute />);
  await waitFor(() => {
    expect(screen.getByTestId("sales-screen")).toBeTruthy();
  });

  await expect(
    mockSalesScreenProps.resolveCartProductDetails({
      productCode: "P-FLOWER",
      lookupCode: "6405090401470",
    }),
  ).resolves.toEqual({
    barcode: "6405090401470",
    imageUri: "https://pos.example.test/media/products/flower.png",
  });
  await expect(
    mockSalesScreenProps.resolveCartProductImage({
      productCode: "P-GONE",
      lookupCode: "6405090401470",
    }),
  ).resolves.toBeNull();
  expect(findExactCandidates).toHaveBeenLastCalledWith("6405090401470");
  expect(mockCatalogFindExact).not.toHaveBeenCalled();
  await screen.unmount();
});

test("购物车查套装子项直接用目录服务的入口；没有这个入口就不传", async () => {
  const findSetSale = jest.fn(async () => null);
  mockRuntime.services.catalog.findSetSale = findSetSale;
  const screen = await render(<SalesRoute />);
  await waitFor(() => {
    expect(screen.getByTestId("sales-screen")).toBeTruthy();
  });
  expect(mockSalesScreenProps.resolveCartSetSale).toBe(findSetSale);
  await screen.unmount();

  delete mockRuntime.services.catalog.findSetSale;
  const legacy = await render(<SalesRoute />);
  await waitFor(() => {
    expect(legacy.getByTestId("sales-screen")).toBeTruthy();
  });
  expect("resolveCartSetSale" in mockSalesScreenProps).toBe(false);
  await legacy.unmount();
});

test("销售页只结算一次，路由直接使用已核验快照且不重复调用 Presenter", async () => {
  const screen = await render(<SalesRoute />);
  await waitFor(() => {
    expect(screen.getByTestId("sales-screen")).toBeTruthy();
  });

  mockSalesScreenProps.onOpenPayment({
    revision: 9,
    lines: [{ lineId: "line-latest" }],
    actualAmount: { currency: "AUD", cents: 1_875 },
  });

  expect(mockPrepareOnlineCheckout).not.toHaveBeenCalled();
  expect(mockRouterPush).toHaveBeenCalledWith({
    pathname: "/payment",
    params: {
      checkoutIntentId: "123e4567-e89b-42d3-a456-426614174000",
      revision: "9",
      totalCents: "1875",
    },
  });
  await screen.unmount();
});

test("从统一支付页返回收银时释放已核验 checkout，使商品录入恢复可用", async () => {
  const screen = await render(<SalesRoute />);
  await waitFor(() => {
    expect(screen.getByTestId("sales-screen")).toBeTruthy();
  });

  mockSalesScreenProps.onOpenPayment({
    revision: 9,
    lines: [{ lineId: "line-square" }],
    actualAmount: { currency: "AUD", cents: 1_875 },
  });
  expect(mockRouterPush).toHaveBeenCalledWith({
    pathname: "/payment",
    params: {
      checkoutIntentId: "123e4567-e89b-42d3-a456-426614174000",
      revision: "9",
      totalCents: "1875",
    },
  });
  expect(mockReleasePreparedCheckout).not.toHaveBeenCalled();
  expect(mockSalesRouteFocusEffects.size).toBeGreaterThan(0);

  await act(async () => {
    for (const effect of mockSalesRouteFocusEffects) effect();
    await Promise.resolve();
  });

  expect(mockReleasePreparedCheckout).toHaveBeenCalledTimes(1);
  await screen.unmount();
});

test("已核验快照失效时释放结账租约且不进入支付页", async () => {
  const screen = await render(<SalesRoute />);
  await waitFor(() => {
    expect(screen.getByTestId("sales-screen")).toBeTruthy();
  });

  mockSalesScreenProps.onOpenPayment({
    revision: 9,
    lines: [],
    actualAmount: { currency: "AUD", cents: 0 },
  });

  expect(mockReleasePreparedCheckout).toHaveBeenCalledTimes(1);
  expect(mockRouterPush).not.toHaveBeenCalled();
  await screen.unmount();
});

test("扫码回调不等待后台在线查询，并把实际 HID/相机来源传给 Presenter", async () => {
  mockAddScannedLookupCode.mockImplementation(
    () => new Promise<boolean>(() => undefined),
  );
  const screen = await render(<SalesRoute />);
  await waitFor(() => {
    expect(screen.getByTestId("sales-screen")).toBeTruthy();
  });

  const firstResult = mockRouteCaptureProps.onScan("930000000001");
  const secondResult = mockRouteCaptureProps.onScan(
    "930000000002",
    "camera",
  );

  expect(firstResult).toBeUndefined();
  expect(secondResult).toBeUndefined();
  expect(mockSetQuery).not.toHaveBeenCalled();
  expect(mockAddScannedLookupCode.mock.calls).toEqual([
    ["930000000001", "hid"],
    ["930000000002", "camera"],
  ]);
  await screen.unmount();
});

test("侧栏固定项来自导航桥；没有导航桥时不传，由页面使用默认值", async () => {
  const withoutBridge = await render(<SalesRoute />);
  await waitFor(() => {
    expect(withoutBridge.getByTestId("sales-screen")).toBeTruthy();
  });
  expect(mockSalesScreenProps.pinnedDestinations).toBeUndefined();
  expect(mockSalesScreenProps.onPinnedDestinationsChange).toBeUndefined();
  await withoutBridge.unmount();

  const onPinnedChange = jest.fn();
  const screen = await render(
    <PosNavigationContext.Provider
      value={{
        appVersionLabel: null,
        language: "zh",
        model: { entries: [], onPinnedChange, pinned: ["settings", "returns"] },
        openSales: jest.fn(),
        switchLanguage: jest.fn(),
      }}
    >
      <SalesRoute />
    </PosNavigationContext.Provider>,
  );
  await waitFor(() => {
    expect(screen.getByTestId("sales-screen")).toBeTruthy();
  });

  expect(mockSalesScreenProps.pinnedDestinations).toEqual([
    "settings",
    "returns",
  ]);
  mockSalesScreenProps.onPinnedDestinationsChange(["returns"]);
  expect(onPinnedChange).toHaveBeenCalledWith(["returns"]);

  await screen.unmount();
});

test("收银页在场时登记取单前检查，离开后撤销", async () => {
  expect(passesPosDestinationGuard("held-orders")).toBe(true);
  expect(mockRequireNoPendingLookupSelections).not.toHaveBeenCalled();

  const screen = await render(<SalesRoute />);
  await waitFor(() => {
    expect(screen.getByTestId("sales-screen")).toBeTruthy();
  });

  // 有一码多商品待选时，从任何页面去「挂单管理」都会被拦下
  mockRequireNoPendingLookupSelections.mockReturnValue(false);
  expect(passesPosDestinationGuard("held-orders")).toBe(false);
  expect(mockRequireNoPendingLookupSelections).toHaveBeenCalledTimes(1);
  // 其他入口不受影响
  expect(passesPosDestinationGuard("returns")).toBe(true);

  await screen.unmount();
  expect(passesPosDestinationGuard("held-orders")).toBe(true);
  expect(mockRequireNoPendingLookupSelections).toHaveBeenCalledTimes(1);
});

test("相机模式按终端偏好恢复，活动期间独占商品上下文并只提交一次", async () => {
  mockReadCameraScanMode.mockReturnValue("continuous");
  const screen = await render(<SalesRoute />);

  await waitFor(() => {
    expect(screen.getByTestId("sales-screen")).toBeTruthy();
  });
  expect(mockReadCameraScanMode).toHaveBeenCalledTimes(1);
  expect(mockSalesScreenProps.cameraScanner).toMatchObject({
    active: false,
    mode: "continuous",
  });
  expect(mockRouteCaptureProps.enabled).toBe(true);

  await act(async () => {
    mockSalesScreenProps.cameraScanner.onModeChange("single");
    await Promise.resolve();
  });
  expect(mockSaveCameraScanMode).toHaveBeenCalledWith("single");
  expect(mockSalesScreenProps.cameraScanner.mode).toBe("single");

  await act(async () => {
    mockSalesScreenProps.cameraScanner.onOpen();
  });
  expect(mockSalesScreenProps.cameraScanner.active).toBe(true);
  expect(mockRouteCaptureProps.enabled).toBe(false);
  expect(mockAcquireScannerContext).toHaveBeenCalledWith("product");

  await act(async () => {
    mockSalesScreenProps.cameraScanner.onModeChange("continuous");
    await Promise.resolve();
  });
  expect(mockSalesScreenProps.cameraScanner.mode).toBe("single");
  expect(mockSaveCameraScanMode).toHaveBeenCalledTimes(1);

  await expect(
    mockSalesScreenProps.cameraScanner.onScan("9300000000012"),
  ).resolves.toBe(true);
  expect(mockAddScannedLookupCode).toHaveBeenCalledWith(
    "9300000000012",
    "camera",
  );
  expect(mockAddScannedLookupCode).toHaveBeenCalledTimes(1);

  await act(async () => {
    mockSalesScreenProps.cameraScanner.onClose();
  });
  expect(mockSalesScreenProps.cameraScanner.active).toBe(false);
  expect(mockRouteCaptureProps.enabled).toBe(true);
  expect(mockReleaseCameraContext).toHaveBeenCalledTimes(1);

  await screen.unmount();
});

test("主管授权开始时关闭相机会话并恢复 HID", async () => {
  const screen = await render(<SalesRoute />);

  await waitFor(() => {
    expect(mockSalesScreenProps.cameraScanner).toBeTruthy();
  });
  await act(async () => {
    mockSalesScreenProps.cameraScanner.onOpen();
  });
  expect(mockSalesScreenProps.cameraScanner.active).toBe(true);
  expect(mockRouteCaptureProps.enabled).toBe(false);

  mockAuthorizationState = { kind: "awaiting-supervisor" };
  await act(async () => {
    mockAuthorizationListener?.();
  });

  expect(mockSalesScreenProps.cameraScanner.active).toBe(false);
  expect(mockRouteCaptureProps.enabled).toBe(true);
  expect(mockReleaseCameraContext).toHaveBeenCalledTimes(1);

  await screen.unmount();
});

test("手动输入失焦后延后恢复 HID，焦点交接会取消恢复", async () => {
  const screen = await render(<SalesRoute />);

  await waitFor(() => {
    expect(screen.getByTestId("sales-screen")).toBeTruthy();
  });
  jest.useFakeTimers();
  try {
    expect(mockRouteCaptureProps.enabled).toBe(true);

    await act(async () => {
      mockSalesScreenProps.onManualInputFocusChange(true);
    });
    expect(mockRouteCaptureProps.enabled).toBe(false);

    await act(async () => {
      mockSalesScreenProps.onManualInputFocusChange(false);
    });
    expect(mockRouteCaptureProps.enabled).toBe(false);

    await act(async () => {
      mockSalesScreenProps.onManualInputFocusChange(true);
      jest.runOnlyPendingTimers();
    });
    expect(mockRouteCaptureProps.enabled).toBe(false);

    await act(async () => {
      mockSalesScreenProps.onManualInputFocusChange(false);
      jest.runOnlyPendingTimers();
    });
    expect(mockRouteCaptureProps.enabled).toBe(true);
  } finally {
    jest.useRealTimers();
  }
});

test("可见输入框有光标时由 BLE 租约接手收码，与隐藏 HID 输入互斥且按扫码加购", async () => {
  const screen = await render(<SalesRoute />);

  await waitFor(() => {
    expect(screen.getByTestId("sales-screen")).toBeTruthy();
  });
  // 默认隐藏 HID 输入持有 product 租约（BLE 码经它的 onScan 进来），单独的 BLE 租约必须关着，
  // 否则同一个码会被两个 product 订阅各加购一次。
  expect(mockRouteCaptureProps.enabled).toBe(true);
  expect(mockRouteBleScanOptions).toMatchObject({
    enabled: false,
    path: "/sales",
  });

  await act(async () => {
    mockSalesScreenProps.onManualInputFocusChange(true);
  });
  expect(mockRouteCaptureProps.enabled).toBe(false);
  expect(mockRouteBleScanOptions.enabled).toBe(true);

  mockRouteBleScanOptions.onScan("9300000000029");
  expect(mockAddScannedLookupCode).toHaveBeenCalledWith("9300000000029", "hid");
  expect(mockAddScannedLookupCode).toHaveBeenCalledTimes(1);

  // 相机打开时相机独占商品上下文，BLE 租约同样让出。
  await act(async () => {
    mockSalesScreenProps.cameraScanner.onOpen();
  });
  expect(mockRouteBleScanOptions.enabled).toBe(false);

  await screen.unmount();
});

test("销售路由卸载时清理待恢复的 HID 定时器", async () => {
  const screen = await render(<SalesRoute />);

  await waitFor(() => {
    expect(screen.getByTestId("sales-screen")).toBeTruthy();
  });
  jest.useFakeTimers();
  const clearTimeoutSpy = jest.spyOn(global, "clearTimeout");
  try {
    await act(async () => {
      mockSalesScreenProps.onManualInputFocusChange(true);
      mockSalesScreenProps.onManualInputFocusChange(false);
    });

    await screen.unmount();
    expect(clearTimeoutSpy).toHaveBeenCalledTimes(1);

    await act(async () => {
      jest.runOnlyPendingTimers();
    });
  } finally {
    clearTimeoutSpy.mockRestore();
    jest.useRealTimers();
  }
});

test("只有冻结权限摘要包含目录下载权限时才暴露维护入口", async () => {
  mockActiveCashier.permissions = [
    "Permissions.PosTerminal.Settings.CatalogDownload",
  ];
  const screen = await render(<SalesRoute />);

  await waitFor(() => {
    expect(screen.getByTestId("sales-screen")).toBeTruthy();
  });
  mockSalesScreenProps.onOpenCatalogMaintenance();
  expect(mockRouterPush).toHaveBeenCalledWith("/catalog-maintenance");
  expect(mockSalesScreenProps.onOpenRemoteHistory).toBeUndefined();
  expect(mockSalesScreenProps.onOpenLocalHistory).toBeUndefined();
  expect(mockSalesScreenProps.onOpenSpecialProducts).toBeUndefined();
  expect(mockSalesScreenProps.onOpenInstallments).toBeUndefined();
  expect(mockSalesScreenProps.onOpenSettings).toBeUndefined();
});

test("presenter 初始化失败保留活动收银员，展示可重试诊断并在重试后进入销售", async () => {
  mockCreatePresenter.mockImplementationOnce(() => {
    throw new Error("current cashier is invalid");
  });
  const screen = await render(<SalesRoute />);

  await waitFor(() => {
    expect(
      screen.getByTestId("sales-bootstrap-failed-presenter"),
    ).toBeTruthy();
  });
  expect(mockClearActiveCashier).not.toHaveBeenCalled();
  expect(mockRecordApplicationLog).toHaveBeenCalledWith(
    expect.objectContaining({
      category: "sales.bootstrap",
      error: expect.any(Error),
      properties: { stage: "presenter" },
    }),
  );
  expect(screen.getByTestId("status-strip")).toBeTruthy();
  expect(screen.queryByTestId("redirect")).toBeNull();
  expect(mockCreatePresenter).toHaveBeenCalledWith();
  expect(mockBusinessStartupFail).toHaveBeenCalledTimes(1);

  await act(async () => {
    fireEvent.press(screen.getByTestId("sales-bootstrap-retry"));
  });
  await waitFor(() => {
    expect(screen.getByTestId("sales-screen")).toBeTruthy();
  });
  expect(mockCreatePresenter).toHaveBeenCalledTimes(2);
});

test("普通支付恢复检查异常保留会话并显示对应的可重试诊断", async () => {
  mockHasRecoveryRequired.mockRejectedValueOnce(
    new Error("payment recovery storage unavailable"),
  );
  const screen = await render(<SalesRoute />);

  await waitFor(() => {
    expect(
      screen.getByTestId("sales-bootstrap-failed-payment-recovery"),
    ).toBeTruthy();
  });
  expect(mockClearActiveCashier).not.toHaveBeenCalled();
  expect(mockRecordApplicationLog).toHaveBeenCalledWith(
    expect.objectContaining({
      category: "sales.bootstrap",
      error: expect.any(Error),
      properties: { stage: "payment-recovery" },
    }),
  );
  expect(mockCreatePresenter).not.toHaveBeenCalled();
  expect(screen.queryByTestId("redirect")).toBeNull();
});

test("可信收银员已失效时清除残留登录投影并返回登录", async () => {
  mockHasRecoveryRequired.mockRejectedValueOnce(
    Object.assign(new Error("CURRENT_CASHIER_REQUIRED"), {
      code: "CURRENT_CASHIER_REQUIRED",
    }),
  );
  const screen = await render(<SalesRoute />);

  await waitFor(() => {
    expect(mockClearActiveCashier).toHaveBeenCalledTimes(1);
  });
  expect(mockRecordApplicationLog).not.toHaveBeenCalled();
  expect(mockCreatePresenter).not.toHaveBeenCalled();
  expect(
    screen.queryByTestId("sales-bootstrap-failed-payment-recovery"),
  ).toBeNull();
});

test("旧会话恢复检查迟到失效时不会清除已建立的新收银员投影", async () => {
  let rejectOldRecovery!: (reason: unknown) => void;
  mockHasRecoveryRequired
    .mockImplementationOnce(
      () =>
        new Promise<boolean>((_resolve, reject) => {
          rejectOldRecovery = reject;
        }),
    )
    .mockResolvedValueOnce(false);
  const firstCashier = mockActiveCashier;
  const screen = await render(<SalesRoute />);
  await waitFor(() => {
    expect(mockHasRecoveryRequired).toHaveBeenCalledTimes(1);
  });

  mockActiveCashier = { ...firstCashier, cashierId: "C2", userGuid: "user-2" };
  await screen.rerender(<SalesRoute />);
  await waitFor(() => {
    expect(mockHasRecoveryRequired).toHaveBeenCalledTimes(2);
  });

  await act(async () => {
    rejectOldRecovery(
      Object.assign(new Error("CURRENT_CASHIER_REQUIRED"), {
        code: "CURRENT_CASHIER_REQUIRED",
      }),
    );
    await Promise.resolve();
  });
  expect(mockClearActiveCashier).not.toHaveBeenCalled();
});

test("分期恢复检查确认当前收银员已失效时清除残留登录投影", async () => {
  mockInstallmentHasRecoveryRequired.mockRejectedValueOnce(
    Object.assign(new Error("CURRENT_CASHIER_REQUIRED"), {
      code: "CURRENT_CASHIER_REQUIRED",
    }),
  );
  await render(<SalesRoute />);

  await waitFor(() => {
    expect(mockClearActiveCashier).toHaveBeenCalledTimes(1);
  });
  expect(mockRecordApplicationLog).not.toHaveBeenCalled();
  expect(mockCreatePresenter).not.toHaveBeenCalled();
});

test("分期恢复检查异常保留会话并显示对应的可重试诊断", async () => {
  mockInstallmentHasRecoveryRequired.mockRejectedValueOnce(
    new Error("installment recovery storage unavailable"),
  );
  const screen = await render(<SalesRoute />);

  await waitFor(() => {
    expect(
      screen.getByTestId("sales-bootstrap-failed-installment-recovery"),
    ).toBeTruthy();
  });
  expect(mockClearActiveCashier).not.toHaveBeenCalled();
  expect(mockRecordApplicationLog).toHaveBeenCalledWith(
    expect.objectContaining({
      category: "sales.bootstrap",
      error: expect.any(Error),
      properties: { stage: "installment-recovery" },
    }),
  );
  expect(mockCreatePresenter).not.toHaveBeenCalled();
  expect(screen.queryByTestId("redirect")).toBeNull();
});

test("恢复检查等待期间会话失效时立即回登录，迟到异常不再覆盖路由状态", async () => {
  let rejectRecovery!: (reason: unknown) => void;
  mockHasRecoveryRequired.mockImplementationOnce(
    () =>
      new Promise<boolean>((_resolve, reject) => {
        rejectRecovery = reject;
      }),
  );
  const screen = await render(<SalesRoute />);
  await waitFor(() => {
    expect(mockHasRecoveryRequired).toHaveBeenCalledTimes(1);
  });

  mockActiveCashier = null;
  await screen.rerender(<SalesRoute />);
  expect(screen.getByTestId("redirect").props.children).toBe("/login");

  await act(async () => {
    rejectRecovery(new Error("late recovery failure"));
    await Promise.resolve();
  });
  expect(mockRecordApplicationLog).not.toHaveBeenCalled();
  expect(mockCreatePresenter).not.toHaveBeenCalled();
});

test("销售直链没有收银员会话时返回登录页", async () => {
  mockActiveCashier = null;
  const screen = await render(<SalesRoute />);

  expect(screen.getByTestId("redirect").props.children).toBe("/login");
  expect(mockCreatePresenter).not.toHaveBeenCalled();
});

test("检测到冷恢复时先转到支付页，不创建销售 presenter", async () => {
  mockUpdateGate = {
    state: "force-update",
    canStartNewTransaction: false,
    canContinueRecovery: true,
  };
  mockHasRecoveryRequired.mockResolvedValue(true);
  const screen = await render(<SalesRoute />);

  await waitFor(() => {
    expect(mockRouterReplace).toHaveBeenCalledWith("/payment");
  });
  expect(mockCreatePresenter).not.toHaveBeenCalled();
  expect(mockInstallmentHasRecoveryRequired).not.toHaveBeenCalled();
  expect(screen.getByTestId("bootstrap")).toBeTruthy();
});

test("销售页强制升级入口只触发 orchestrator，不在 route 内旁路打开 App Store", async () => {
  mockUpdateGate = {
    state: "force-update",
    canStartNewTransaction: false,
    canContinueRecovery: true,
  };
  mockUpdatePolicy = {
    ...mockUpdatePolicy,
    forceUpdate: true,
    appStoreUrl:
      "https://apps.apple.com/au/app/hb-pos/id123456789",
  };
  await render(<SalesRoute />);
  await waitFor(() => {
    expect(mockSalesScreenProps).not.toBeNull();
  });

  await act(async () => {
    mockSalesScreenProps.onOpenRequiredUpdate();
    await Promise.resolve();
  });
  expect(mockPerformSelectedUpdate).toHaveBeenCalledTimes(1);
});

// 新硬要求：「退货等任何未处理订单都不能影响继续下一个收银」。销售页启动检查只看付款与分期恢复，
// 不含退货：本机有未结退货（任何收银员留下的）时，销售页照常打开，不重定向到 /payment，也不进入失败页。
test("存在未结退货时销售页照常打开：不重定向到 /payment，不进入失败页，启动检查不咨询退货探针", async () => {
  mockReturnHasRecoveryRequired.mockResolvedValue(true);
  const screen = await render(<SalesRoute />);

  await waitFor(() => {
    expect(screen.getByTestId("sales-screen")).toBeTruthy();
  });
  expect(mockCreatePresenter).toHaveBeenCalledTimes(1);
  expect(mockRouterReplace).not.toHaveBeenCalledWith("/payment");
  expect(mockReturnHasRecoveryRequired).not.toHaveBeenCalled();
  expect(screen.queryByTestId("bootstrap")).toBeNull();
});

/**
 * 分期移交：这里用真实的分期运行时工厂（createProductionInstallmentRuntime）加一个只实现阻断 / 移交语义的内存存储，
 * 验证销售页启动检查的真实判定：移交前被拉回 /payment，移交（续付 / 取消退款 / 作废 / 提货）后不再重定向；
 * 新建分期首付（create）无法移交，始终继续拉回 /payment。
 */
function installRealInstallmentFactory(kind: "create" | "repayment" | "cancel-refund") {
  let current: unknown = {
    action: { actionId: "10000000-0000-4000-8000-000000000001", kind },
    command: { cashierId: "C1" },
  };
  let parked: unknown = null;
  const terminal = { storeCode: "S001", deviceCode: "IPAD-1" };
  const store = {
    async loadBlocking() { return current; },
    async loadLifecycleBlocking() { return null; },
    async loadProviderAcknowledgementPending() { return null; },
    async park() {
      if (kind === "create") throw new InstallmentParkError("INSTALLMENT_PARK_CREATE_NOT_ALLOWED");
      parked = current;
      current = null;
    },
  };
  const factory = createProductionInstallmentRuntime({
    currentCashier: {
      createLease: () => ({ get: () => ({ ...terminal, cashierId: "C1", permissionCodes: [] }) }),
    },
    terminal,
    actionStore: store,
  } as never);
  mockRuntime.services.installments = factory;
  return {
    park: () => store.park(),
    isParked: () => parked !== null,
  };
}

test("分期移交：续付移交前销售页被拉回 /payment，移交到恢复中心后不再重定向、销售页照常打开", async () => {
  const fixture = installRealInstallmentFactory("repayment");
  const before = await render(<SalesRoute />);
  await waitFor(() => {
    expect(mockRouterReplace).toHaveBeenCalledWith("/payment");
  });
  expect(mockCreatePresenter).not.toHaveBeenCalled();
  await before.unmount();

  mockRouterReplace.mockClear();
  await fixture.park();
  expect(fixture.isParked()).toBe(true);
  const after = await render(<SalesRoute />);
  await waitFor(() => {
    expect(after.getByTestId("sales-screen")).toBeTruthy();
  });
  expect(mockCreatePresenter).toHaveBeenCalledTimes(1);
  expect(mockRouterReplace).not.toHaveBeenCalledWith("/payment");
  await after.unmount();
});

test("分期移交：取消退款同样移交后不再重定向", async () => {
  const fixture = installRealInstallmentFactory("cancel-refund");
  await fixture.park();
  const screen = await render(<SalesRoute />);
  await waitFor(() => {
    expect(screen.getByTestId("sales-screen")).toBeTruthy();
  });
  expect(mockRouterReplace).not.toHaveBeenCalledWith("/payment");
  await screen.unmount();
});

test("分期移交：新建分期首付（create）移交被拒，销售页始终被拉回 /payment", async () => {
  const fixture = installRealInstallmentFactory("create");
  await expect(fixture.park()).rejects.toBeInstanceOf(InstallmentParkError);
  expect(fixture.isParked()).toBe(false);
  const screen = await render(<SalesRoute />);
  await waitFor(() => {
    expect(mockRouterReplace).toHaveBeenCalledWith("/payment");
  });
  expect(mockCreatePresenter).not.toHaveBeenCalled();
  await screen.unmount();
});

test("普通支付稳定后检测到分期恢复时转到统一支付页", async () => {
  mockInstallmentHasRecoveryRequired.mockResolvedValue(true);
  const screen = await render(<SalesRoute />);

  await waitFor(() => {
    expect(mockRouterReplace).toHaveBeenCalledWith("/payment");
  });
  expect(mockHasRecoveryRequired).toHaveBeenCalledTimes(1);
  expect(mockInstallmentHasRecoveryRequired).toHaveBeenCalledTimes(1);
  expect(mockCreatePresenter).not.toHaveBeenCalled();
  expect(screen.getByTestId("bootstrap")).toBeTruthy();
});

function readyRuntime() {
  return {
    state: { phase: "ready", device: "authorized-online" },
    services: {
      apiBaseUrl: "https://pos.example.test/api",
      catalog: {
        findExact: mockCatalogFindExact,
      },
      fulfilment: {
        reprint: {
          status: "available",
          execute: mockReprintReceipt,
        },
        openCashDrawer: {
          status: "available",
          execute: mockOpenCashDrawer,
        },
      },
      sales: { createPresenter: mockCreatePresenter },
      returns: {
        status: "available",
        createPresenter: jest.fn(),
        hasRecoveryRequired: mockReturnHasRecoveryRequired,
      },
      payments: {
        status: "available",
        createPresenter: jest.fn(),
        hasRecoveryRequired: mockHasRecoveryRequired,
      },
      installments: {
        createPresenter: jest.fn(),
        prepareCreateCheckout: jest.fn(),
        createCheckoutPresenter: jest.fn(),
        hasRecoveryRequired: mockInstallmentHasRecoveryRequired,
      },
      scanner: {
        router: {
          acceptCameraText: mockAcceptCameraText,
          acquireContext: mockAcquireScannerContext,
          startCamera: jest.fn(),
          stopCamera: jest.fn(),
        },
      },
      operationAuthorization: {
        status: "available",
        getState: mockGetAuthorizationState,
        subscribe: mockSubscribeAuthorization,
      },
      applicationLog: {
        record: mockRecordApplicationLog,
      },
      appUpdates: {
        getGate: () => mockUpdateGate,
        getPolicy: () => mockUpdatePolicy,
        performSelectedUpdate: mockPerformSelectedUpdate,
        subscribe: (listener: (gate: unknown) => void) => {
          listener(mockUpdateGate);
          return () => undefined;
        },
      },
    },
  };
}

function assertUtilityResult(
  result: Readonly<{ kind: string }>,
  expectedKind: string,
): void {
  expect(result).toEqual({ kind: expectedKind });
}

test("考勤码只在收银页聚焦时运行：聚焦创建并启动，失焦销毁并从页面撤下", async () => {
  const source = {
    destroy: jest.fn(),
    getState: jest.fn(),
    start: jest.fn(),
    subscribe: jest.fn(() => () => undefined),
  };
  const createQrController = jest.fn(() => source);
  mockRuntime.services.attendanceAudit = {
    createPresenter: jest.fn(),
    createQrController,
  };
  const screen = await render(<SalesRoute />);
  await waitFor(() => {
    expect(screen.getByTestId("sales-screen")).toBeTruthy();
  });
  // 还没聚焦：不创建考勤码。
  expect(createQrController).not.toHaveBeenCalled();
  expect(mockSalesScreenProps.attendanceQr).toBeNull();

  const cleanups: unknown[] = [];
  await act(async () => {
    for (const effect of mockSalesRouteFocusEffects) cleanups.push(effect());
    await Promise.resolve();
  });
  expect(createQrController).toHaveBeenCalledTimes(1);
  expect(createQrController).toHaveBeenCalledWith();
  expect(source.start).toHaveBeenCalledTimes(1);
  expect(mockSalesScreenProps.attendanceQr).toBe(source);

  // 失焦（进考勤页 / 付款页 / 锁屏）：销毁控制器，页面不再持有。
  await act(async () => {
    for (const cleanup of cleanups) {
      if (typeof cleanup === "function") cleanup();
    }
    await Promise.resolve();
  });
  expect(source.destroy).toHaveBeenCalledTimes(1);
  expect(mockSalesScreenProps.attendanceQr).toBeNull();
  await screen.unmount();
});

test("考勤服务创建失败（例如没有可用的收银员 lease）时不显示考勤码，收银照常", async () => {
  mockRuntime.services.attendanceAudit = {
    createPresenter: jest.fn(),
    createQrController: jest.fn(() => {
      throw new Error("CURRENT_CASHIER_REQUIRED");
    }),
  };
  const screen = await render(<SalesRoute />);
  await waitFor(() => {
    expect(screen.getByTestId("sales-screen")).toBeTruthy();
  });

  await act(async () => {
    for (const effect of mockSalesRouteFocusEffects) effect();
    await Promise.resolve();
  });
  expect(mockSalesScreenProps.attendanceQr).toBeNull();
  expect(screen.getByTestId("sales-screen")).toBeTruthy();
  await screen.unmount();
});

// ───────────────────────── 现金存入 / 取出入口（钱箱） ─────────────────────────

function cashMovementService(initialEnabled: boolean) {
  const listeners = new Set<() => void>();
  const runtime = {
    listToday: jest.fn(async () => ({
      businessDate: "2026-11-14",
      businessTimeZone: "Australia/Brisbane",
      movements: [],
      latestDailyCloseSavedAtIso: null,
      cashInCents: 0,
      cashOutCents: 0,
    })),
    submit: jest.fn(),
    voidMovement: jest.fn(),
    reprint: jest.fn(),
  };
  const state = { enabled: initialEnabled };
  const service = {
    isCashMovementEnabled: () => state.enabled,
    subscribeCashMovementEnabled: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    createRuntime: jest.fn(() => runtime),
  };
  return {
    service,
    runtime,
    setEnabled(next: boolean) {
      state.enabled = next;
      for (const listener of [...listeners]) listener();
    },
  };
}

test("services 没有 cashMovement 字段（旧 mock）或开关关闭：不传钱箱入口，原开箱回调不变", async () => {
  await render(<SalesRoute />);
  await waitFor(() => {
    expect(mockSalesScreenProps).not.toBeNull();
  });
  expect(mockSalesScreenProps.onOpenCashMovement).toBeUndefined();
  expect(typeof mockSalesScreenProps.onOpenCashDrawer).toBe("function");

  const disabled = cashMovementService(false);
  mockRuntime.services.cashMovement = disabled.service;
  mockSalesScreenProps = null;
  const screen = await render(<SalesRoute />);
  await waitFor(() => {
    expect(mockSalesScreenProps).not.toBeNull();
  });
  expect(mockSalesScreenProps.onOpenCashMovement).toBeUndefined();
  expect(typeof mockSalesScreenProps.onOpenCashDrawer).toBe("function");
  expect(screen.queryByTestId("cash-movement-screen")).toBeNull();
});

test("开关开启：传入钱箱入口，点击后创建运行时并打开弹窗，HID 扫码暂停；关闭后恢复", async () => {
  const enabled = cashMovementService(true);
  mockRuntime.services.cashMovement = enabled.service;
  const screen = await render(<SalesRoute />);
  await waitFor(() => {
    expect(typeof mockSalesScreenProps?.onOpenCashMovement).toBe("function");
  });
  expect(screen.queryByTestId("cash-movement-screen")).toBeNull();
  expect(mockRouteCaptureProps.enabled).toBe(true);

  await act(async () => {
    mockSalesScreenProps.onOpenCashMovement();
    await Promise.resolve();
  });
  expect(enabled.service.createRuntime).toHaveBeenCalledTimes(1);
  expect(screen.getByTestId("cash-movement-screen")).toBeTruthy();
  expect(screen.getByTestId("cash-movement-tab-in")).toBeTruthy();
  expect(screen.getByTestId("cash-movement-tab-out")).toBeTruthy();
  expect(screen.getByTestId("cash-movement-tab-records")).toBeTruthy();
  // 弹窗里有输入框：路由的隐藏 HID 输入必须让出焦点。
  expect(mockRouteCaptureProps.enabled).toBe(false);
  await waitFor(() => {
    expect(enabled.runtime.listToday).toHaveBeenCalled();
  });

  await fireEvent.press(screen.getByTestId("cash-movement-close"));
  expect(screen.queryByTestId("cash-movement-screen")).toBeNull();
  expect(mockRouteCaptureProps.enabled).toBe(true);
});

test("开关被总部关闭时入口消失，打开着的弹窗随之关闭；没有可信会话（createRuntime 抛错）时不打开弹窗", async () => {
  const toggle = cashMovementService(true);
  mockRuntime.services.cashMovement = toggle.service;
  const screen = await render(<SalesRoute />);
  await waitFor(() => {
    expect(typeof mockSalesScreenProps?.onOpenCashMovement).toBe("function");
  });
  await act(async () => {
    mockSalesScreenProps.onOpenCashMovement();
    await Promise.resolve();
  });
  expect(screen.getByTestId("cash-movement-screen")).toBeTruthy();

  await act(async () => {
    toggle.setEnabled(false);
    await Promise.resolve();
  });
  expect(mockSalesScreenProps.onOpenCashMovement).toBeUndefined();
  expect(screen.queryByTestId("cash-movement-screen")).toBeNull();

  await act(async () => {
    toggle.setEnabled(true);
    await Promise.resolve();
  });
  toggle.service.createRuntime.mockImplementationOnce(() => {
    throw new Error("CURRENT_CASHIER_REQUIRED");
  });
  await act(async () => {
    mockSalesScreenProps.onOpenCashMovement();
    await Promise.resolve();
  });
  expect(screen.queryByTestId("cash-movement-screen")).toBeNull();
});

test("主管授权弹窗出现时临时隐藏钱箱弹窗，授权结束后恢复（表单状态在 presenter 里不丢）", async () => {
  const enabled = cashMovementService(true);
  mockRuntime.services.cashMovement = enabled.service;
  const screen = await render(<SalesRoute />);
  await waitFor(() => {
    expect(typeof mockSalesScreenProps?.onOpenCashMovement).toBe("function");
  });
  await act(async () => {
    mockSalesScreenProps.onOpenCashMovement();
    await Promise.resolve();
  });
  await fireEvent.press(screen.getByTestId("cash-movement-key-7"));
  expect(screen.getByTestId("cash-movement-amount").props.children).toBe("$7");

  await act(async () => {
    mockAuthorizationState = { kind: "awaiting-supervisor" };
    mockAuthorizationListener?.();
    await Promise.resolve();
  });
  expect(screen.queryByTestId("cash-movement-screen")).toBeNull();

  await act(async () => {
    mockAuthorizationState = { kind: "idle" };
    mockAuthorizationListener?.();
    await Promise.resolve();
  });
  expect(screen.getByTestId("cash-movement-amount").props.children).toBe("$7");
});

test("付款成功页交接来的商品码：收银页聚焦并释放结账冻结后自动加购一次；没有交接码或已过期不加购", async () => {
  takePendingSalesScan();
  mockAddScannedLookupCode.mockImplementation(async () => true);
  const screen = await render(<SalesRoute />);
  await waitFor(() => {
    expect(screen.getByTestId("sales-screen")).toBeTruthy();
  });
  const focus = async () => {
    await act(async () => {
      for (const effect of mockSalesRouteFocusEffects) effect();
      await Promise.resolve();
    });
  };

  // 没有交接码：普通聚焦（例如从历史页返回）不会加购任何商品。
  await focus();
  expect(mockAddScannedLookupCode).not.toHaveBeenCalled();

  // 有交接码：BLE 来源与键盘模式扫码枪同属「扫码枪」，查码来源记为 hid；先释放冻结再加购，且只加购一次。
  offerPendingSalesScan("9313559558795", "ble");
  mockReleasePreparedCheckout.mockClear();
  await focus();
  expect(mockAddScannedLookupCode.mock.calls).toEqual([["9313559558795", "hid"]]);
  expect(mockReleasePreparedCheckout.mock.invocationCallOrder[0]).toBeLessThan(
    mockAddScannedLookupCode.mock.invocationCallOrder[0]!,
  );
  await focus();
  expect(mockAddScannedLookupCode).toHaveBeenCalledTimes(1);

  // 过期的交接码不再自动加购，避免很久以后回到收银页时误加商品。
  offerPendingSalesScan(
    "9300000000000",
    "ble",
    Date.now() - PENDING_SALES_SCAN_MAX_AGE_MS - 1,
  );
  await focus();
  expect(mockAddScannedLookupCode).toHaveBeenCalledTimes(1);
  await screen.unmount();
});

test("手动刷卡移交：移交前销售页被拉回 /payment；移交后付款恢复探针转 false，销售页照常打开且不再重定向", async () => {
  // 移交前：手动刷卡未决，付款恢复探针为 true，销售页重定向 /payment、不创建销售 presenter。
  mockHasRecoveryRequired.mockResolvedValueOnce(true);
  const before = await render(<SalesRoute />);
  await waitFor(() => {
    expect(mockRouterReplace).toHaveBeenCalledWith("/payment");
  });
  expect(mockCreatePresenter).not.toHaveBeenCalled();
  await before.unmount();

  // 移交恢复中心后：探针为 false，销售页直接开始下一笔销售。
  mockRouterReplace.mockClear();
  mockHasRecoveryRequired.mockResolvedValue(false);
  const after = await render(<SalesRoute />);
  await waitFor(() => {
    expect(after.getByTestId("sales-screen")).toBeTruthy();
  });
  expect(mockCreatePresenter).toHaveBeenCalledTimes(1);
  expect(mockRouterReplace).not.toHaveBeenCalledWith("/payment");
});

/**
 * 自动暂存：销售页入口检测到「中断遗留」的未结付款 / 分期时，先自动移交到恢复中心，再继续创建销售 presenter，
 * 不再强制 replace("/payment")。暂存失败、必须保持阻塞（新建分期首付）、移交后复核仍阻断时回落旧行为并写日志。
 */
function autoParkLogCalls() {
  return mockRecordApplicationLog.mock.calls
    .map(([draft]) => draft as { level: string; category?: string; properties?: Record<string, unknown> })
    .filter((draft) => draft.category === "recovery.auto-park");
}

test("自动暂存：付款侧中断遗留可移交 → 不 replace /payment，创建销售 presenter，并写 Information 日志", async () => {
  const autoPark = jest.fn(async () => ({ parked: true, kind: "payment" as const }));
  mockRuntime.services.payments.autoParkInterrupted = autoPark;
  // 第一次探测（销售页入口）有阻断；移交后复核无阻断。
  mockHasRecoveryRequired.mockResolvedValueOnce(true).mockResolvedValue(false);
  const screen = await render(<SalesRoute />);

  await waitFor(() => {
    expect(screen.getByTestId("sales-screen")).toBeTruthy();
  });
  expect(autoPark).toHaveBeenCalledTimes(1);
  expect(mockCreatePresenter).toHaveBeenCalledTimes(1);
  expect(mockRouterReplace).not.toHaveBeenCalledWith("/payment");
  const logs = autoParkLogCalls();
  expect(logs).toHaveLength(1);
  expect(logs[0]).toMatchObject({
    level: "Information",
    properties: { stage: "parked", kinds: "payment" },
  });
  await screen.unmount();
});

test("自动暂存：付款侧暂存失败（如 prepared-only 手动刷卡无 attempt）→ 回落 replace /payment，不创建销售 presenter，日志含原因", async () => {
  const autoPark = jest.fn(async () => ({
    parked: false,
    kind: "payment" as const,
    reason: "PAYMENT_RECOVERY_PARKED_LEASE_MISMATCH",
  }));
  mockRuntime.services.payments.autoParkInterrupted = autoPark;
  mockHasRecoveryRequired.mockResolvedValue(true);
  const screen = await render(<SalesRoute />);

  await waitFor(() => {
    expect(mockRouterReplace).toHaveBeenCalledWith("/payment");
  });
  expect(mockCreatePresenter).not.toHaveBeenCalled();
  const logs = autoParkLogCalls();
  expect(logs).toHaveLength(1);
  expect(logs[0]).toMatchObject({
    level: "Warning",
    properties: {
      stage: "park",
      kind: "payment",
      reason: "PAYMENT_RECOVERY_PARKED_LEASE_MISMATCH",
    },
  });
  // 日志只含阶段 / 类型 / 原因，不含金额与凭据。
  expect(JSON.stringify(logs[0])).not.toMatch(/amount|cents|token|voucher/iu);
  await screen.unmount();
});

test("自动暂存：付款侧暂存方法抛异常同样回落旧行为并记原因", async () => {
  mockRuntime.services.payments.autoParkInterrupted = jest.fn(async () => {
    throw new Error("SQLITE_BUSY_SIMULATED");
  });
  mockHasRecoveryRequired.mockResolvedValue(true);
  const screen = await render(<SalesRoute />);

  await waitFor(() => {
    expect(mockRouterReplace).toHaveBeenCalledWith("/payment");
  });
  expect(mockCreatePresenter).not.toHaveBeenCalled();
  expect(autoParkLogCalls()[0]).toMatchObject({
    level: "Warning",
    properties: { stage: "park", kind: "payment", reason: "SQLITE_BUSY_SIMULATED" },
  });
  await screen.unmount();
});

test("自动暂存：移交方法返回成功但付款复核仍有阻断（现金 / 券未结没有移交路径）→ 回落旧行为", async () => {
  mockRuntime.services.payments.autoParkInterrupted = jest.fn(async () => ({ parked: true, kind: "payment" as const }));
  mockHasRecoveryRequired.mockResolvedValue(true);
  const screen = await render(<SalesRoute />);

  await waitFor(() => {
    expect(mockRouterReplace).toHaveBeenCalledWith("/payment");
  });
  expect(mockCreatePresenter).not.toHaveBeenCalled();
  expect(autoParkLogCalls()[0]).toMatchObject({
    level: "Warning",
    properties: { stage: "recheck", kind: "payment", reason: "AUTO_PARK_STILL_BLOCKING" },
  });
  await screen.unmount();
});

test("自动暂存：旧运行时没有自动移交能力（缺 autoParkInterrupted）→ 保持旧行为 replace /payment", async () => {
  mockHasRecoveryRequired.mockResolvedValue(true);
  const screen = await render(<SalesRoute />);

  await waitFor(() => {
    expect(mockRouterReplace).toHaveBeenCalledWith("/payment");
  });
  expect(mockCreatePresenter).not.toHaveBeenCalled();
  expect(autoParkLogCalls()[0]).toMatchObject({
    level: "Warning",
    properties: { stage: "unsupported", reason: "AUTO_PARK_UNSUPPORTED" },
  });
  await screen.unmount();
});

test("自动暂存：移交时收银员会话失效 → 清登录投影回登录，不当作移交失败回落 /payment", async () => {
  mockRuntime.services.payments.autoParkInterrupted = jest.fn(async () => {
    throw Object.assign(new Error("CURRENT_CASHIER_REQUIRED"), {
      code: "CURRENT_CASHIER_REQUIRED",
    });
  });
  mockHasRecoveryRequired.mockResolvedValue(true);
  const screen = await render(<SalesRoute />);

  await waitFor(() => {
    expect(mockClearActiveCashier).toHaveBeenCalledTimes(1);
  });
  expect(mockRouterReplace).not.toHaveBeenCalledWith("/payment");
  expect(mockCreatePresenter).not.toHaveBeenCalled();
  expect(autoParkLogCalls()).toHaveLength(0);
  await screen.unmount();
});

test("自动暂存：分期侧续付 / 取消退款等可移交类型未结 → 自动移交，销售页照常打开，不再 replace /payment（路由接线；真实账本见分期运行时测试）", async () => {
  const autoPark = jest.fn(async () => ({ parked: true, kind: "installment" as const }));
  mockRuntime.services.installments.autoParkInterrupted = autoPark;
  // 付款侧无阻断；分期入口探测有阻断，移交后复核无阻断。
  mockInstallmentHasRecoveryRequired.mockResolvedValueOnce(true).mockResolvedValue(false);
  const screen = await render(<SalesRoute />);

  await waitFor(() => {
    expect(screen.getByTestId("sales-screen")).toBeTruthy();
  });
  expect(autoPark).toHaveBeenCalledTimes(1);
  expect(mockCreatePresenter).toHaveBeenCalledTimes(1);
  expect(mockRouterReplace).not.toHaveBeenCalledWith("/payment");
  // 付款端口只在入口探测时问一次，不因分期而重复探测。
  expect(mockHasRecoveryRequired).toHaveBeenCalledTimes(1);
  expect(autoParkLogCalls()[0]).toMatchObject({
    level: "Information",
    properties: { stage: "parked", kinds: "installment" },
  });
  await screen.unmount();
});

test("自动暂存：分期侧新建分期首付（create）必须保持阻塞 → 不移交、回落 replace /payment，日志含 create 拒绝原因", async () => {
  mockRuntime.services.installments.autoParkInterrupted = jest.fn(async () => ({
    parked: false,
    kind: "installment" as const,
    reason: "INSTALLMENT_PARK_CREATE_NOT_ALLOWED",
  }));
  mockInstallmentHasRecoveryRequired.mockResolvedValue(true);
  const screen = await render(<SalesRoute />);

  await waitFor(() => {
    expect(mockRouterReplace).toHaveBeenCalledWith("/payment");
  });
  expect(mockCreatePresenter).not.toHaveBeenCalled();
  expect(autoParkLogCalls()[0]).toMatchObject({
    level: "Warning",
    properties: {
      stage: "park",
      kind: "installment",
      reason: "INSTALLMENT_PARK_CREATE_NOT_ALLOWED",
    },
  });
  await screen.unmount();
});

// ───────────────────────── 恢复中心角标 ─────────────────────────

test("恢复中心角标：销售页就绪后读取未结合计并传给销售屏；聚焦（处理后回到销售页）重新读取", async () => {
  const countPending = jest.fn<() => Promise<number>>().mockResolvedValue(3);
  (mockRuntime.services as { recoveryCenterSummary?: unknown }).recoveryCenterSummary = { countPending };
  const screen = await render(<SalesRoute />);
  await waitFor(() => {
    expect(screen.getByTestId("sales-screen")).toBeTruthy();
  });
  // 测试里的 useFocusEffect 只登记回调，需手动触发「聚焦」（真机进入销售页时自动触发）。
  await act(async () => {
    for (const effect of mockSalesRouteFocusEffects) effect();
    await Promise.resolve();
  });
  await waitFor(() => {
    expect(mockSalesScreenProps.recoveryPendingCount).toBe(3);
  });

  // 在恢复中心处理完后回到销售页：聚焦时重新读取，数字随之变化；为 0 时角标消失（销售屏收到 0）。
  countPending.mockResolvedValue(0);
  await act(async () => {
    for (const effect of mockSalesRouteFocusEffects) effect();
    await Promise.resolve();
  });
  await waitFor(() => {
    expect(mockSalesScreenProps.recoveryPendingCount).toBe(0);
  });
  // 入口本身不受角标影响：仍然是普通的进入恢复中心，没有任何阻断弹窗。
  mockSalesScreenProps.onOpenPaymentRecovery();
  expect(mockRouterPush).toHaveBeenCalledWith("/payment-recovery");
  await screen.unmount();
});

test("恢复中心角标：停在销售页时后台查到迟到的批准，角标跟着更新；离开页面后取消订阅", async () => {
  const countPending = jest.fn<() => Promise<number>>().mockResolvedValue(0);
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  (mockRuntime.services as { recoveryCenterSummary?: unknown }).recoveryCenterSummary = { countPending, subscribe };
  const screen = await render(<SalesRoute />);
  await waitFor(() => {
    expect(screen.getByTestId("sales-screen")).toBeTruthy();
  });
  const cleanups: unknown[] = [];
  await act(async () => {
    for (const effect of mockSalesRouteFocusEffects) cleanups.push(effect());
    await Promise.resolve();
  });
  await waitFor(() => {
    expect(listeners.size).toBeGreaterThan(0);
  });

  countPending.mockResolvedValue(1);
  await act(async () => {
    for (const listener of [...listeners]) listener();
    await Promise.resolve();
  });
  await waitFor(() => {
    expect(mockSalesScreenProps.recoveryPendingCount).toBe(1);
  });

  await act(async () => {
    for (const cleanup of cleanups) if (typeof cleanup === "function") cleanup();
    await Promise.resolve();
  });
  expect(listeners.size).toBe(0);
  await screen.unmount();
});

test("恢复中心角标：读取失败时不显示角标、不抛错、销售页照常可用", async () => {
  const countPending = jest
    .fn<() => Promise<number>>()
    .mockRejectedValue(new Error("RETURN_RECOVERY_STATE_INVALID"));
  (mockRuntime.services as { recoveryCenterSummary?: unknown }).recoveryCenterSummary = { countPending };
  const screen = await render(<SalesRoute />);
  await waitFor(() => {
    expect(screen.getByTestId("sales-screen")).toBeTruthy();
  });
  await act(async () => {
    for (const effect of mockSalesRouteFocusEffects) effect();
    await Promise.resolve();
  });
  await waitFor(() => {
    expect(countPending).toHaveBeenCalled();
  });
  expect(mockSalesScreenProps.recoveryPendingCount ?? 0).toBe(0);
  await screen.unmount();
});

test("恢复中心角标：旧运行时没有 recoveryCenterSummary 时不显示角标", async () => {
  const screen = await render(<SalesRoute />);
  await waitFor(() => {
    expect(screen.getByTestId("sales-screen")).toBeTruthy();
  });
  expect(mockSalesScreenProps.recoveryPendingCount ?? 0).toBe(0);
  await screen.unmount();
});

// ---- 付款完成后收银页上的「支付完成」卡片 ----

const COMPLETED_ORDER_GUID = "6f1d2c4e-8a3b-4f7e-9c21-5b0e7f3a9c2e";

function completedPayment(
  overrides: Partial<PaymentCompleteResult> = {},
): PaymentCompleteResult {
  return {
    orderGuid: COMPLETED_ORDER_GUID,
    ledger: "regular",
    cashier: mockActiveCashier,
    totalCents: 4_780,
    summary: {
      paidCents: 4_780,
      tenderedCents: 5_000,
      changeCents: 220,
      methods: ["cash"],
    },
    ...overrides,
  };
}

/** 卡片由路由组装后作为插槽传给收银页；这里直接看它收到的 props。 */
const cardProps = () => mockSalesScreenProps.paymentCompleteCard?.props;

async function renderSalesWithEmptyCart() {
  mockPresenterState = {
    ...mockPresenterState,
    cart: { ...mockPresenterState.cart, revision: 8, lines: [] },
  };
  const screen = await render(<SalesRoute />);
  await waitFor(() => {
    expect(screen.getByTestId("sales-screen")).toBeTruthy();
  });
  return screen;
}

async function changeCart(cart: Record<string, unknown>) {
  await act(async () => {
    mockPresenterState = {
      ...mockPresenterState,
      cart: { ...mockPresenterState.cart, ...cart },
    };
    mockPresenterListener?.();
  });
}

test("支付完成卡片：付款页交接后出现；加入下一件商品就关掉，空购物车的变化不关", async () => {
  const screen = await renderSalesWithEmptyCart();
  expect(mockSalesScreenProps.paymentCompleteCard).toBeUndefined();

  await act(async () => offerPaymentComplete(completedPayment()));
  expect(cardProps()).toMatchObject({
    locale: "en",
    orderGuid: COMPLETED_ORDER_GUID,
    summary: { tenderedCents: 5_000, changeCents: 220 },
  });
  // 付款页的清车通知可能稍后才到：购物车还是空的，找零不能消失。
  await changeCart({ revision: 9, lines: [] });
  expect(cardProps()).toBeTruthy();

  // 直接扫下一件。
  await changeCart({ revision: 10, lines: [{ lineId: "line-next" }] });
  expect(mockSalesScreenProps.paymentCompleteCard).toBeUndefined();
  expect(getPaymentComplete()).toBeNull();
  await screen.unmount();
});

test("支付完成卡片：分期续付时购物车里还有别的商品也照样显示找零，购物车再变化才关", async () => {
  const screen = await render(<SalesRoute />);
  await waitFor(() => {
    expect(screen.getByTestId("sales-screen")).toBeTruthy();
  });
  expect(mockPresenterState.cart.lines).toHaveLength(1);
  await act(async () =>
    offerPaymentComplete(completedPayment({ ledger: "installment" })),
  );
  expect(cardProps()).toBeTruthy();
  // 与购物车无关的状态通知（例如搜索）不关卡片。
  await act(async () => mockPresenterListener?.());
  expect(cardProps()).toBeTruthy();
  await changeCart({ revision: 9, lines: [{ lineId: "line-1" }, { lineId: "line-2" }] });
  expect(mockSalesScreenProps.paymentCompleteCard).toBeUndefined();
  await screen.unmount();
});

test("支付完成卡片：离开收银页就清掉；换了收银员不显示上一位的找零", async () => {
  const screen = await renderSalesWithEmptyCart();
  const cleanups: (() => void)[] = [];
  await act(async () => {
    for (const effect of mockSalesRouteFocusEffects) {
      const cleanup = effect();
      if (typeof cleanup === "function") cleanups.push(cleanup as () => void);
    }
    await Promise.resolve();
  });
  await act(async () => offerPaymentComplete(completedPayment()));
  expect(cardProps()).toBeTruthy();
  await act(async () => cleanups.forEach((cleanup) => cleanup()));
  expect(getPaymentComplete()).toBeNull();
  expect(mockSalesScreenProps.paymentCompleteCard).toBeUndefined();

  await act(async () =>
    offerPaymentComplete(completedPayment({ cashier: { cashierId: "C2" } })),
  );
  expect(mockSalesScreenProps.paymentCompleteCard).toBeUndefined();
  await screen.unmount();
});

/** 有充气商品的一单；刚收完的订单号固定是 COMPLETED_ORDER_GUID。 */
function balloonFixture(items = testBooking().items) {
  return createTestBalloonBookingService([], {
    loadOrder: async (orderGuid) => ({
      items,
      orderGuid,
      orderNo: "6F1D2C4E",
      soldAtMs: Date.now(),
      totalCents: 4_780,
    }),
  });
}

async function focusSales() {
  const cleanups: (() => void)[] = [];
  await act(async () => {
    for (const effect of mockSalesRouteFocusEffects) {
      const cleanup = effect();
      if (typeof cleanup === "function") cleanups.push(cleanup as () => void);
    }
    await Promise.resolve();
  });
  return () => act(async () => cleanups.forEach((cleanup) => cleanup()));
}

test("支付完成卡片的「充气预定」：去登记时卡片留着，回来还能看找零；登记好以后变成查看", async () => {
  const { publish, service } = balloonFixture();
  mockRuntime.services.balloonBooking = service;
  const screen = await renderSalesWithEmptyCart();
  let blur = await focusSales();
  await act(async () => offerPaymentComplete(completedPayment()));
  expect(cardProps().balloonBooking).toMatchObject({
    booked: false,
    message: "2 to inflate. Book a pick-up time?",
  });

  await act(async () => cardProps().balloonBooking.onPress());
  expect(mockRouterPush).toHaveBeenCalledWith(
    `/balloon-booking-new?orderGuid=${COMPLETED_ORDER_GUID}`,
  );
  await blur();
  expect(getPaymentComplete()).not.toBeNull();

  blur = await focusSales();
  await act(async () =>
    publish({
      records: [
        { booking: testBooking({ orderGuid: COMPLETED_ORDER_GUID }), sync: "synced" },
      ],
    }),
  );
  expect(cardProps().balloonBooking).toMatchObject({ booked: true });
  // 顾客的姓名和电话不进网址。
  await act(async () => cardProps().balloonBooking.onPress());
  expect(mockRouterPush).toHaveBeenLastCalledWith(
    "/balloon-bookings?bookingGuid=booking-1",
  );
  await blur();
  // 只留这一次：之后从收银页去别的页面照常清掉。
  blur = await focusSales();
  await blur();
  expect(getPaymentComplete()).toBeNull();
  await screen.unmount();
});

test("支付完成卡片：没有充气商品、开关关着、分期单，都不出现「充气预定」", async () => {
  const plates = testBooking().items.filter((item) => item.productCode === "plates");
  mockRuntime.services.balloonBooking = balloonFixture(plates).service;
  const screen = await renderSalesWithEmptyCart();
  await act(async () => offerPaymentComplete(completedPayment()));
  expect(cardProps()).toBeTruthy();
  expect(cardProps().balloonBooking).toBeUndefined();
  await screen.unmount();

  const closed = balloonFixture();
  mockRuntime.services.balloonBooking = closed.service;
  const next = await renderSalesWithEmptyCart();
  await act(async () => offerPaymentComplete(completedPayment()));
  expect(cardProps().balloonBooking).toBeTruthy();
  await act(async () => closed.setEnabled(false));
  expect(cardProps().balloonBooking).toBeUndefined();
  await act(async () => closed.setEnabled(true));
  await act(async () =>
    offerPaymentComplete(completedPayment({ ledger: "installment" })),
  );
  expect(cardProps().balloonBooking).toBeUndefined();
  await next.unmount();
});

test("支付完成卡片的「打印小票」：普通订单按订单补打，分期走分期补打；没有能力时不传", async () => {
  const reprintCurrentReceipt = jest.fn<(guid: string) => Promise<any>>();
  const reprintInstallmentReceipt = jest.fn<(guid: string) => Promise<void>>();
  const screen = await renderSalesWithEmptyCart();
  await act(async () => offerPaymentComplete(completedPayment()));
  expect(cardProps().onPrintReceipt).toBeUndefined();

  mockRuntime.services.fulfilment.reprintCurrentReceipt = reprintCurrentReceipt;
  mockRuntime.services.installments.reprintInstallmentReceipt =
    reprintInstallmentReceipt;
  await act(async () => offerPaymentComplete(completedPayment()));
  for (const [state, outcome] of [
    ["Printed", "completed"],
    ["Ambiguous", "unknown"],
    ["recovery-required", "unknown"],
    ["Failed", "failed"],
    ["denied", "failed"],
  ] as const) {
    reprintCurrentReceipt.mockResolvedValueOnce({ state, errorCode: null });
    await expect(
      cardProps().onPrintReceipt(COMPLETED_ORDER_GUID),
    ).resolves.toBe(outcome);
  }
  expect(reprintCurrentReceipt).toHaveBeenCalledWith(COMPLETED_ORDER_GUID);

  reprintCurrentReceipt.mockClear();
  reprintInstallmentReceipt.mockResolvedValue(undefined);
  await act(async () =>
    offerPaymentComplete(
      completedPayment({ ledger: "installment", orderGuid: "installment-1" }),
    ),
  );
  await expect(cardProps().onPrintReceipt("installment-1")).resolves.toBe(
    "completed",
  );
  expect(reprintInstallmentReceipt).toHaveBeenCalledWith("installment-1");
  expect(reprintCurrentReceipt).not.toHaveBeenCalled();
  await screen.unmount();
});

/** 小票二维码运行时服务替身：开关 / 显示状态可变并通知订阅方。 */
function createReceiptQrService(initial: { enabled: boolean }) {
  const enabledListeners = new Set<() => void>();
  const showingListeners = new Set<() => void>();
  const state = { enabled: initial.enabled, showing: false };
  const service = {
    show: jest.fn<(input: unknown) => Promise<"shown" | "unavailable">>(),
    hide: jest.fn<() => Promise<void>>(),
    isEnabled: () => state.enabled,
    subscribeEnabled: (listener: () => void) => {
      enabledListeners.add(listener);
      return () => enabledListeners.delete(listener);
    },
    isShowing: () => state.showing,
    subscribeShowing: (listener: () => void) => {
      showingListeners.add(listener);
      return () => showingListeners.delete(listener);
    },
    setEnabled(next: boolean) {
      state.enabled = next;
      enabledListeners.forEach((listener) => listener());
    },
    setShowing(next: boolean) {
      state.showing = next;
      showingListeners.forEach((listener) => listener());
    },
  };
  service.show.mockImplementation(async () => {
    service.setShowing(true);
    return "shown";
  });
  service.hide.mockImplementation(async () => {
    service.setShowing(false);
  });
  return service;
}

function createDisplayStatus(initial: string) {
  const listeners = new Set<(status: string) => void>();
  return {
    status: "available",
    getStatus: jest.fn(async () => initial),
    subscribe: (listener: (status: string) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    emit(status: string) {
      listeners.forEach((listener) => listener(status));
    },
  };
}

test("小票二维码：没有卡片、没有该服务或开关关闭时不带按钮，也不读客显状态；开关打开后随即出现", async () => {
  const service = createReceiptQrService({ enabled: false });
  const display = createDisplayStatus("ready");
  mockRuntime.services.receiptQr = service;
  mockRuntime.services.customerDisplay = display;
  const screen = await renderSalesWithEmptyCart();
  await act(async () => offerPaymentComplete(completedPayment()));
  expect(cardProps().receiptQr).toBeUndefined();
  expect(display.getStatus).not.toHaveBeenCalled();

  await act(async () => service.setEnabled(true));
  await waitFor(() => expect(cardProps().receiptQr?.displayAvailable).toBe(true));

  // 分期的「订单号」是分期单号，没有小票链接：不提供按钮。
  await act(async () =>
    offerPaymentComplete(
      completedPayment({ ledger: "installment", orderGuid: "installment-1" }),
    ),
  );
  expect(cardProps().receiptQr).toBeUndefined();
  expect(service.show).not.toHaveBeenCalled();
  await screen.unmount();
});

test("小票二维码：按本单 GUID / 找零 / 总额显示，再点收起；开始下一单会收起客显", async () => {
  const service = createReceiptQrService({ enabled: true });
  mockRuntime.services.receiptQr = service;
  mockRuntime.services.customerDisplay = createDisplayStatus("ready");
  const screen = await renderSalesWithEmptyCart();
  await act(async () => offerPaymentComplete(completedPayment()));
  await waitFor(() => expect(cardProps().receiptQr?.displayAvailable).toBe(true));

  await act(async () => cardProps().receiptQr.onToggle());
  expect(service.show).toHaveBeenCalledWith({
    orderGuid: COMPLETED_ORDER_GUID,
    changeCents: 220,
    totalCents: 4_780,
  });
  await waitFor(() => expect(cardProps().receiptQr.showing).toBe(true));
  await act(async () => cardProps().receiptQr.onToggle());
  expect(service.hide).toHaveBeenCalledTimes(1);
  expect(cardProps().receiptQr.showing).toBe(false);

  // 60 秒自动收起由协调器触发：按钮状态跟随订阅回到「显示」。
  await act(async () => cardProps().receiptQr.onToggle());
  await waitFor(() => expect(cardProps().receiptQr.showing).toBe(true));
  await act(async () => service.setShowing(false));
  expect(cardProps().receiptQr.showing).toBe(false);

  service.hide.mockClear();
  await changeCart({ revision: 11, lines: [{ lineId: "line-next" }] });
  expect(service.hide).toHaveBeenCalledTimes(1);
  await screen.unmount();
});

test("小票二维码：客显没切过去时标记失败、下次点击清除；客显未连接不可用，显示期间断开自动收起", async () => {
  const service = createReceiptQrService({ enabled: true });
  const display = createDisplayStatus("disconnected");
  mockRuntime.services.receiptQr = service;
  mockRuntime.services.customerDisplay = display;
  const screen = await renderSalesWithEmptyCart();
  await act(async () => offerPaymentComplete(completedPayment()));
  await waitFor(() => expect(display.getStatus).toHaveBeenCalledTimes(1));
  expect(cardProps().receiptQr).toMatchObject({
    displayAvailable: false,
    showing: false,
  });

  await act(async () => display.emit("ready"));
  expect(cardProps().receiptQr.displayAvailable).toBe(true);
  service.show.mockResolvedValueOnce("unavailable");
  await act(async () => cardProps().receiptQr.onToggle());
  await waitFor(() => expect(cardProps().receiptQr.failed).toBe(true));
  await act(async () => cardProps().receiptQr.onToggle());
  await waitFor(() => expect(cardProps().receiptQr.showing).toBe(true));
  expect(cardProps().receiptQr.failed).toBe(false);

  service.hide.mockClear();
  await act(async () => display.emit("disconnected"));
  expect(service.hide).toHaveBeenCalledTimes(1);
  expect(cardProps().receiptQr).toMatchObject({
    displayAvailable: false,
    showing: false,
  });
  await screen.unmount();
});

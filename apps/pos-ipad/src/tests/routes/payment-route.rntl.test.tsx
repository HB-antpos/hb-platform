import { beforeEach, expect, jest, test } from "@jest/globals";
import { act, render, waitFor } from "@testing-library/react-native";

import PaymentRoute from "../../../app/payment";

import type { PosAuthorizedFulfilmentActionResult } from "@/core/runtime/production-pos-service-composition";
import {
  clearPaymentComplete,
  getPaymentComplete,
} from "@/features/payments/payment-complete-handoff";
import { takePendingSalesScan } from "@/ui/scanner/pending-scan-handoff";

let mockRuntime: any;
let mockActiveCashier: any;
let mockParams: any;
let mockPaymentScreenProps: any;
const mockClearActiveCashier = jest.fn();
const mockScannerRouter = Object.freeze({ kind: "scanner-router" });
const mockCreateRegularPresenter = jest.fn();
const mockCreateInstallmentPresenter = jest.fn();
const mockPrepareInstallmentCreate = jest.fn();
const mockRegularRecoveryRequired = jest.fn<() => Promise<boolean>>();
const mockInstallmentRecoveryRequired =
  jest.fn<() => Promise<boolean>>();
const mockDestroyRegularPresenter = jest.fn();
const mockDestroyInstallmentPresenter = jest.fn();
const mockRouterDismissTo = jest.fn();
const mockReprintCurrentReceipt = jest.fn<
  (orderGuid: string) => Promise<PosAuthorizedFulfilmentActionResult>
>();
let mockRegularPresenters: any[];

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

jest.mock("expo-router", () => {
  const React = jest.requireActual<typeof import("react")>("react");
  const { Text } =
    jest.requireActual<typeof import("react-native")>("react-native");
  return {
    Redirect: ({ href }: { href: string }) =>
      React.createElement(Text, { testID: "redirect" }, href),
    // Expo Router 每次 render 都会 Object.fromEntries；返回新对象以锁住 effect 稳定性。
    useLocalSearchParams: () =>
      Object.fromEntries(
        Object.entries(mockParams).map(([key, value]) => [
          key,
          Array.isArray(value) ? [...value] : value,
        ]),
      ),
    useRouter: () => ({ dismissTo: mockRouterDismissTo }),
  };
});

jest.mock("react-i18next", () => ({
  useTranslation: () => ({
    i18n: { language: "en", resolvedLanguage: "en" },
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
    }),
}));

jest.mock("@/features/installments", () => ({
  INSTALLMENTS_CREATE_PERMISSION:
    "Permissions.PosTerminal.Installments.Create",
  resolveInstallmentsRuntimeFactory: (services: any) => {
    const candidate = services.installments;
    return candidate &&
      typeof candidate.prepareCreateCheckout === "function" &&
      typeof candidate.createCheckoutPresenter === "function" &&
      typeof candidate.hasRecoveryRequired === "function"
      ? candidate
      : null;
  },
}));

jest.mock("@/features/payments/ui", () => {
  const React = jest.requireActual<typeof import("react")>("react");
  const { Text } =
    jest.requireActual<typeof import("react-native")>("react-native");
  const actual =
    jest.requireActual<typeof import("@/features/payments/ui")>(
      "@/features/payments/ui",
    );
  return {
    ...actual,
    resolvePaymentLocale: () => "en",
    PaymentScreen: (props: unknown) => {
      mockPaymentScreenProps = props;
      return React.createElement(
        Text,
        { testID: "payment-screen" },
        "payment",
      );
    },
  };
});

jest.mock("@/ui/screens/bootstrap-screen", () => {
  const React = jest.requireActual<typeof import("react")>("react");
  const { Text } =
    jest.requireActual<typeof import("react-native")>("react-native");
  return {
    BootstrapScreen: () =>
      React.createElement(Text, { testID: "bootstrap" }, "bootstrap"),
  };
});

beforeEach(() => {
  jest.clearAllMocks();
  clearPaymentComplete();
  mockParams = {
    checkoutIntentId: "123e4567-e89b-42d3-a456-426614174000",
    revision: "7",
    totalCents: "1250",
  };
  mockPaymentScreenProps = null;
  mockActiveCashier = {
    cashierId: "C1",
    cashierName: "Cashier",
    userGuid: "user-1",
    storeCode: "S1",
    deviceCode: "IPAD-1",
    permissions: [],
    source: "online",
  };
  mockRegularRecoveryRequired.mockResolvedValue(false);
  mockInstallmentRecoveryRequired.mockResolvedValue(false);
  mockReprintCurrentReceipt.mockResolvedValue({
    state: "Printed",
    errorCode: null,
  });
  mockPrepareInstallmentCreate.mockReturnValue({
    kind: "installment-create",
    checkoutIntentId: "123e4567-e89b-42d3-a456-426614174000",
    expectedCartRevision: 7,
  });
  mockRegularPresenters = [];
  mockCreateRegularPresenter.mockImplementation(() => {
    const presenter = createMockPresenter(mockDestroyRegularPresenter);
    mockRegularPresenters.push(presenter);
    return presenter;
  });
  mockCreateInstallmentPresenter.mockImplementation(() =>
    createMockPresenter(mockDestroyInstallmentPresenter),
  );
  mockRuntime = readyRuntime();
});

test("付款页拿到扫码路由器：购物券码弹窗靠它接收蓝牙扫码枪", async () => {
  const screen = await render(<PaymentRoute />);

  await waitFor(() =>
    expect(mockPaymentScreenProps?.scanner).toBe(mockScannerRouter),
  );
  await screen.unmount();
});

test("分期移交：付款页把未结分期动作移交到恢复中心后回到收银页继续下一单", async () => {
  const screen = await render(<PaymentRoute />);
  await waitFor(() => {
    expect(screen.getByTestId("payment-screen")).toBeTruthy();
  });
  expect(typeof mockPaymentScreenProps.onParkedForRecovery).toBe("function");
  mockRouterDismissTo.mockClear();
  mockPaymentScreenProps.onParkedForRecovery();
  expect(mockRouterDismissTo).toHaveBeenCalledTimes(1);
  expect(mockRouterDismissTo).toHaveBeenCalledWith("/sales");
  await screen.unmount();
});

test("普通交易经统一 facade 只传最小 checkout entry", async () => {
  const screen = await render(<PaymentRoute />);

  await waitFor(() => {
    expect(screen.getByTestId("payment-screen")).toBeTruthy();
  });
  expect(mockRegularRecoveryRequired).toHaveBeenCalledTimes(1);
  expect(mockInstallmentRecoveryRequired).toHaveBeenCalledTimes(1);
  expect(mockCreateRegularPresenter).toHaveBeenCalledWith({
    kind: "regular",
    checkoutIntentId: "123e4567-e89b-42d3-a456-426614174000",
    expectedCartRevision: 7,
    total: { currency: "AUD", cents: 1_250 },
    lines: [],
  });
  expect(mockCreateRegularPresenter).toHaveBeenCalledTimes(1);
  expect(mockRuntime.services.payments.attempts).toBeUndefined();
  expect(mockRuntime.services.payments.providers).toBeUndefined();

  mockPaymentScreenProps.onBack();
  mockPaymentScreenProps.onComplete("order-not-used-by-route");
  expect(mockRouterDismissTo).toHaveBeenNthCalledWith(1, "/sales");
  expect(mockRouterDismissTo).toHaveBeenNthCalledWith(2, "/sales");
});

test.each([
  ["Printed", "completed"],
  ["Ambiguous", "unknown"],
  ["recovery-required", "unknown"],
  ["Completed", "failed"],
  ["Unknown", "failed"],
  ["Failed", "failed"],
] as const)("成功页打印把 %s 映射为 %s 并传入精确订单号", async (state, expected) => {
  mockReprintCurrentReceipt.mockResolvedValueOnce({
    state,
    errorCode: state === "Printed" ? null : "PRINT_RESULT",
  });
  const screen = await render(<PaymentRoute />);

  await waitFor(() => {
    expect(mockPaymentScreenProps.onPrintReceipt).toEqual(
      expect.any(Function),
    );
  });
  await expect(
    mockPaymentScreenProps.onPrintReceipt("order-guid-exact"),
  ).resolves.toBe(expected);
  expect(mockReprintCurrentReceipt).toHaveBeenCalledTimes(1);
  expect(mockReprintCurrentReceipt).toHaveBeenCalledWith("order-guid-exact");
  await screen.unmount();
});

// 分期支付完成页：成功页上的「订单号」是分期单号，按订单补打必然查不到订单 → 打印失败。
// 分期入口必须走分期自己的补打（2026-12-02 POS_1042_0047 分期续付「小票打印失败」）。
test("分期支付成功页打印走分期补打，不走按订单补打；失败映射为 failed", async () => {
  mockParams = {
    flow: "installment-repayment",
    installmentGuid: "dbcbda80-82dc-4b87-852e-1ceff0aec7fe",
  };
  const reprintInstallmentReceipt = jest.fn<(guid: string) => Promise<void>>();
  reprintInstallmentReceipt.mockResolvedValue(undefined);
  mockRuntime.services.installments.reprintInstallmentReceipt = reprintInstallmentReceipt;
  const screen = await render(<PaymentRoute />);
  await waitFor(() => {
    expect(screen.getByTestId("payment-screen")).toBeTruthy();
  });

  expect(typeof mockPaymentScreenProps.onPrintReceipt).toBe("function");
  await expect(
    mockPaymentScreenProps.onPrintReceipt("dbcbda80-82dc-4b87-852e-1ceff0aec7fe"),
  ).resolves.toBe("completed");
  expect(reprintInstallmentReceipt).toHaveBeenCalledWith(
    "dbcbda80-82dc-4b87-852e-1ceff0aec7fe",
  );
  expect(mockReprintCurrentReceipt).not.toHaveBeenCalled();

  reprintInstallmentReceipt.mockRejectedValueOnce(
    Object.assign(new Error("offline"), { code: "PRINTER_OFFLINE" }),
  );
  await expect(
    mockPaymentScreenProps.onPrintReceipt("dbcbda80-82dc-4b87-852e-1ceff0aec7fe"),
  ).resolves.toBe("failed");
  await screen.unmount();
});

test("分期入口但运行时没有分期补打能力时，成功页保持打印禁用（不退回按订单补打）", async () => {
  mockParams = {
    flow: "installment-repayment",
    installmentGuid: "dbcbda80-82dc-4b87-852e-1ceff0aec7fe",
  };
  const screen = await render(<PaymentRoute />);
  await waitFor(() => {
    expect(screen.getByTestId("payment-screen")).toBeTruthy();
  });
  expect(mockPaymentScreenProps.onPrintReceipt).toBeUndefined();
  expect(mockReprintCurrentReceipt).not.toHaveBeenCalled();
  await screen.unmount();
});

test("运行时缺少当前订单重打回调时成功页保持打印禁用", async () => {
  delete mockRuntime.services.fulfilment.reprintCurrentReceipt;
  const screen = await render(<PaymentRoute />);

  await waitFor(() => {
    expect(screen.getByTestId("payment-screen")).toBeTruthy();
  });
  expect(mockPaymentScreenProps.onPrintReceipt).toBeUndefined();
  expect(mockReprintCurrentReceipt).not.toHaveBeenCalled();
  await screen.unmount();
});

test("新建分期和续付参数分别创建对应统一支付 presenter", async () => {
  mockParams = {
    flow: "installment-create",
    checkoutIntentId: "223e4567-e89b-42d3-a456-426614174000",
    revision: "8",
  };
  const create = await render(<PaymentRoute />);
  await waitFor(() => {
    expect(create.getByTestId("payment-screen")).toBeTruthy();
  });
  expect(mockCreateInstallmentPresenter).toHaveBeenCalledWith({
    kind: "installment-create",
    checkoutIntentId: "223e4567-e89b-42d3-a456-426614174000",
    expectedCartRevision: 8,
  });
  await create.unmount();

  jest.clearAllMocks();
  mockRegularRecoveryRequired.mockResolvedValue(false);
  mockInstallmentRecoveryRequired.mockResolvedValue(false);
  mockCreateInstallmentPresenter.mockImplementation(() =>
    createMockPresenter(mockDestroyInstallmentPresenter),
  );
  mockParams = {
    flow: "installment-repayment",
    installmentGuid: "323e4567-e89b-42d3-a456-426614174000",
  };
  const repayment = await render(<PaymentRoute />);
  await waitFor(() => {
    expect(repayment.getByTestId("payment-screen")).toBeTruthy();
  });
  expect(mockCreateInstallmentPresenter).toHaveBeenCalledWith({
    kind: "installment-repayment",
    installmentGuid: "323e4567-e89b-42d3-a456-426614174000",
  });
  await repayment.unmount();
});

test("两账本同时阻塞时固定优先恢复普通支付", async () => {
  mockRegularRecoveryRequired.mockResolvedValue(true);
  mockInstallmentRecoveryRequired.mockResolvedValue(true);
  const screen = await render(<PaymentRoute />);

  await waitFor(() => {
    expect(screen.getByTestId("payment-screen")).toBeTruthy();
  });
  expect(mockCreateRegularPresenter).toHaveBeenCalledWith(null);
  expect(mockCreateInstallmentPresenter).not.toHaveBeenCalled();
});

test("只有分期阻塞时恢复分期账本，无恢复且无参数则返回销售页", async () => {
  mockParams = {};
  mockInstallmentRecoveryRequired.mockResolvedValue(true);
  const recovery = await render(<PaymentRoute />);
  await waitFor(() => {
    expect(recovery.getByTestId("payment-screen")).toBeTruthy();
  });
  expect(mockCreateInstallmentPresenter).toHaveBeenCalledWith(null);
  expect(mockCreateRegularPresenter).not.toHaveBeenCalled();
  await recovery.unmount();

  jest.clearAllMocks();
  mockRegularRecoveryRequired.mockResolvedValue(false);
  mockInstallmentRecoveryRequired.mockResolvedValue(false);
  const none = await render(<PaymentRoute />);
  await waitFor(() => {
    expect(none.getByTestId("redirect").props.children).toBe("/sales");
  });
  expect(mockCreateRegularPresenter).not.toHaveBeenCalled();
  expect(mockCreateInstallmentPresenter).not.toHaveBeenCalled();
});

test.each([
  [
    "未知参数",
    {
      checkoutIntentId: "123e4567-e89b-42d3-a456-426614174000",
      revision: "7",
      totalCents: "1250",
      injected: "true",
    },
  ],
  [
    "数组参数",
    {
      flow: ["regular", "installment-create"],
      checkoutIntentId: "123e4567-e89b-42d3-a456-426614174000",
      revision: "7",
      totalCents: "1250",
    },
  ],
  [
    "不安全整数",
    {
      checkoutIntentId: "123e4567-e89b-42d3-a456-426614174000",
      revision: "9007199254740992",
      totalCents: "1250",
    },
  ],
  [
    "非 UUID",
    {
      flow: "installment-repayment",
      installmentGuid: "../../payment",
    },
  ],
])("严格拒绝%s并且不读取任何恢复账本", async (_label, params) => {
  mockParams = params;
  const screen = await render(<PaymentRoute />);

  expect(screen.getByTestId("redirect").props.children).toBe("/sales");
  expect(mockRegularRecoveryRequired).not.toHaveBeenCalled();
  expect(mockInstallmentRecoveryRequired).not.toHaveBeenCalled();
  expect(mockCreateRegularPresenter).not.toHaveBeenCalled();
  expect(mockCreateInstallmentPresenter).not.toHaveBeenCalled();
});

test("两条 capability 独立降级，不因另一账本缺失禁用可用入口", async () => {
  delete mockRuntime.services.installments;
  const regular = await render(<PaymentRoute />);
  await waitFor(() => {
    expect(regular.getByTestId("payment-screen")).toBeTruthy();
  });
  expect(mockCreateRegularPresenter).toHaveBeenCalledTimes(1);
  await regular.unmount();

  jest.clearAllMocks();
  mockParams = {
    flow: "installment-create",
    checkoutIntentId: "223e4567-e89b-42d3-a456-426614174000",
    revision: "8",
  };
  mockRuntime = readyRuntime();
  mockRuntime.services.payments = {
    status: "unavailable",
    blockers: ["PAYMENTS_DISABLED"],
  };
  mockInstallmentRecoveryRequired.mockResolvedValue(false);
  const installment = await render(<PaymentRoute />);
  await waitFor(() => {
    expect(installment.getByTestId("payment-screen")).toBeTruthy();
  });
  expect(mockCreateInstallmentPresenter).toHaveBeenCalledTimes(1);
  await installment.unmount();
});

test("普通支付可切换为分期并恢复一份新的普通 presenter", async () => {
  grantInstallmentModePermissions();
  const screen = await render(<PaymentRoute />);

  await waitFor(() => {
    expect(mockPaymentScreenProps.installmentModeControl).toMatchObject({
      enabled: false,
      locked: false,
      issue: null,
    });
  });

  await act(async () => {
    mockPaymentScreenProps.installmentModeControl.onToggle(true);
  });
  await waitFor(() => {
    expect(mockCreateInstallmentPresenter).toHaveBeenCalledWith({
      kind: "installment-create",
      checkoutIntentId: "123e4567-e89b-42d3-a456-426614174000",
      expectedCartRevision: 7,
    });
    expect(mockDestroyRegularPresenter).toHaveBeenCalledTimes(1);
    expect(mockPaymentScreenProps.installmentModeControl).toMatchObject({
      enabled: true,
      locked: false,
      issue: null,
    });
  });

  await act(async () => {
    mockPaymentScreenProps.installmentModeControl.onToggle(false);
  });
  await waitFor(() => {
    expect(mockDestroyInstallmentPresenter).toHaveBeenCalledTimes(1);
    expect(mockCreateRegularPresenter).toHaveBeenCalledTimes(2);
    expect(mockCreateRegularPresenter).toHaveBeenLastCalledWith({
      kind: "regular",
      checkoutIntentId: "123e4567-e89b-42d3-a456-426614174000",
      expectedCartRevision: 7,
      total: { currency: "AUD", cents: 1_250 },
      lines: [],
    });
    expect(mockPaymentScreenProps.installmentModeControl).toMatchObject({
      enabled: false,
      locked: false,
      issue: null,
    });
  });

  await screen.unmount();
});

test.each([
  ["缺少分期新建权限", ["Permissions.PosTerminal.Payment.View", "Permissions.PosTerminal.Payment.Confirm"]],
  ["缺少付款查看权限", ["Permissions.PosTerminal.Installments.Create", "Permissions.PosTerminal.Payment.Confirm"]],
  ["缺少付款确认权限", ["Permissions.PosTerminal.Installments.Create", "Permissions.PosTerminal.Payment.View"]],
])("普通支付%s时不显示分期开关", async (_label, permissions) => {
  mockActiveCashier.permissions = permissions;
  const screen = await render(<PaymentRoute />);

  await waitFor(() => {
    expect(screen.getByTestId("payment-screen")).toBeTruthy();
  });
  expect(mockPaymentScreenProps.installmentModeControl).toBeUndefined();
  await screen.unmount();
});

test("分期运行时不可用时普通支付不显示分期开关", async () => {
  grantInstallmentModePermissions();
  delete mockRuntime.services.installments;
  const screen = await render(<PaymentRoute />);

  await waitFor(() => {
    expect(screen.getByTestId("payment-screen")).toBeTruthy();
  });
  expect(mockPaymentScreenProps.installmentModeControl).toBeUndefined();
  await screen.unmount();
});

test("分期还款和无普通 fallback 的分期新建均保持开启且锁定", async () => {
  mockParams = {
    flow: "installment-repayment",
    installmentGuid: "323e4567-e89b-42d3-a456-426614174000",
  };
  const repayment = await render(<PaymentRoute />);
  await waitFor(() => {
    expect(mockPaymentScreenProps.installmentModeControl).toMatchObject({
      enabled: true,
      locked: true,
      issue: null,
    });
  });
  await repayment.unmount();

  jest.clearAllMocks();
  mockParams = {
    flow: "installment-create",
    checkoutIntentId: "223e4567-e89b-42d3-a456-426614174000",
    revision: "8",
  };
  mockRegularRecoveryRequired.mockResolvedValue(false);
  mockInstallmentRecoveryRequired.mockResolvedValue(false);
  mockPrepareInstallmentCreate.mockReturnValue({
    kind: "installment-create",
    checkoutIntentId: "223e4567-e89b-42d3-a456-426614174000",
    expectedCartRevision: 8,
  });
  mockCreateRegularPresenter.mockImplementation(() => createMockPresenter(mockDestroyRegularPresenter));
  mockCreateInstallmentPresenter.mockImplementation(() => createMockPresenter(mockDestroyInstallmentPresenter));
  const create = await render(<PaymentRoute />);
  await waitFor(() => {
    expect(mockPaymentScreenProps.installmentModeControl).toMatchObject({
      enabled: true,
      locked: true,
      issue: null,
    });
  });
  await create.unmount();
});

test("恢复支付隐藏分期开关，进入分期失败仍停在普通支付并返回稳定问题", async () => {
  grantInstallmentModePermissions();
  mockRegularRecoveryRequired.mockResolvedValue(true);
  const recovery = await render(<PaymentRoute />);
  await waitFor(() => {
    expect(recovery.getByTestId("payment-screen")).toBeTruthy();
  });
  expect(mockPaymentScreenProps.installmentModeControl).toBeUndefined();
  await recovery.unmount();

  jest.clearAllMocks();
  mockRegularRecoveryRequired.mockResolvedValue(false);
  mockInstallmentRecoveryRequired.mockResolvedValue(false);
  mockPrepareInstallmentCreate.mockImplementation(() => {
    throw new Error("installment runtime unavailable");
  });
  mockCreateRegularPresenter.mockImplementation(() => createMockPresenter(mockDestroyRegularPresenter));
  mockCreateInstallmentPresenter.mockImplementation(() => createMockPresenter(mockDestroyInstallmentPresenter));
  const screen = await render(<PaymentRoute />);
  await waitFor(() => {
    expect(mockPaymentScreenProps.installmentModeControl).toMatchObject({
      enabled: false,
      locked: false,
      issue: null,
    });
  });

  await act(async () => {
    mockPaymentScreenProps.installmentModeControl.onToggle(true);
  });
  await waitFor(() => {
    expect(mockCreateInstallmentPresenter).not.toHaveBeenCalled();
    expect(mockDestroyRegularPresenter).not.toHaveBeenCalled();
    expect(mockPaymentScreenProps.installmentModeControl).toMatchObject({
      enabled: false,
      locked: false,
      issue: "unavailable",
    });
  });
  await screen.unmount();
});

test("支付方尝试、恢复或提交阶段锁定分期开关", async () => {
  grantInstallmentModePermissions();
  const screen = await render(<PaymentRoute />);

  await waitFor(() => {
    expect(mockPaymentScreenProps.installmentModeControl).toMatchObject({
      enabled: false,
      locked: false,
    });
  });

  for (const state of [
    { attemptId: "attempt-1", phase: "awaiting-terminal" },
    {
      allowedActions: { recover: true },
      attemptId: null,
      phase: "recovery-required",
    },
    {
      allowedActions: { recover: false },
      attemptId: null,
      busy: true,
      phase: "submitting",
    },
  ]) {
    await act(async () => {
      mockRegularPresenters[0].setState(state);
    });
    await waitFor(() => {
      expect(mockPaymentScreenProps.installmentModeControl).toMatchObject({
        enabled: false,
        locked: true,
      });
    });
  }
  await act(async () => {
    mockPaymentScreenProps.installmentModeControl.onToggle(true);
  });
  expect(mockCreateInstallmentPresenter).not.toHaveBeenCalled();

  await act(async () => {
    mockRegularPresenters[0].setState({
      initialized: true,
      allowedActions: { recover: false },
      attemptId: null,
      orderGuid: null,
      busy: false,
      phase: "recovery-required",
    });
  });
  await waitFor(() => {
    expect(mockPaymentScreenProps.installmentModeControl).toMatchObject({
      enabled: false,
      locked: false,
    });
  });

  await screen.unmount();
});

test("未登录直链返回登录，且不会读取支付运行时", async () => {
  mockActiveCashier = null;
  const screen = await render(<PaymentRoute />);

  expect(screen.getByTestId("redirect").props.children).toBe("/login");
  expect(mockRegularRecoveryRequired).not.toHaveBeenCalled();
  expect(mockInstallmentRecoveryRequired).not.toHaveBeenCalled();
  expect(mockCreateRegularPresenter).not.toHaveBeenCalled();
});

test("请求的账本不可用时 fail closed 回销售页", async () => {
  mockRuntime.services.payments = {
    status: "unavailable",
    blockers: ["PAYMENTS_DISABLED"],
  };
  const screen = await render(<PaymentRoute />);

  await waitFor(() => {
    expect(screen.getByTestId("redirect").props.children).toBe("/sales");
  });
  expect(mockCreateRegularPresenter).not.toHaveBeenCalled();
});

function readyRuntime() {
  return {
    state: { phase: "ready", device: "authorized-online" },
    services: {
      scanner: { router: mockScannerRouter },
      payments: {
        status: "available",
        createPresenter: mockCreateRegularPresenter,
        hasRecoveryRequired: mockRegularRecoveryRequired,
      },
      installments: {
        prepareCreateCheckout: mockPrepareInstallmentCreate,
        createCheckoutPresenter: mockCreateInstallmentPresenter,
        hasRecoveryRequired: mockInstallmentRecoveryRequired,
      },
      fulfilment: {
        reprintCurrentReceipt: mockReprintCurrentReceipt,
      },
    },
  };
}

function grantInstallmentModePermissions(): void {
  mockActiveCashier.permissions = [
    "Permissions.PosTerminal.Installments.Create",
    "Permissions.PosTerminal.Payment.View",
    "Permissions.PosTerminal.Payment.Confirm",
  ];
}

function createMockPresenter(destroy: jest.Mock): any {
  let state = {
    phase: "ready",
    busy: false,
    initialized: true,
    attemptId: null,
    orderGuid: null,
    allowedActions: { recover: false },
  };
  const listeners = new Set<() => void>();
  return {
    destroy,
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setState: (patch: Record<string, unknown>) => {
      state = { ...state, ...patch };
      listeners.forEach((listener) => listener());
    },
  };
}

test("付款完成、切回收银页途中扫到商品码：交给收银页自动加购；支付进行中不启用扫码捕获", async () => {
  takePendingSalesScan();
  const screen = await render(<PaymentRoute />);
  await waitFor(() => {
    expect(screen.getByTestId("payment-screen")).toBeTruthy();
  });

  // 支付进行中有金额 / 礼券输入框，隐藏的扫码输入框不能抢焦点。
  expect(mockHidCaptureProps.path).toBe("/payment");
  expect(mockHidCaptureProps.context).toBe("product");
  expect(mockHidCaptureProps.enabled).toBe(false);

  await act(async () => {
    mockRegularPresenters[0].setState(successState({ orderGuid: "order-1" }));
  });
  expect(mockHidCaptureProps.enabled).toBe(true);

  const onScan = mockHidCaptureProps.onScan;
  onScan("9313559558795", "ble");
  expect(mockRouterDismissTo).toHaveBeenCalledWith("/sales");
  expect(takePendingSalesScan()).toMatchObject({
    value: "9313559558795",
    source: "ble",
  });
  // 回调引用在重渲染间保持稳定，否则每次渲染都会释放 / 重新申请扫码租约。
  await act(async () => {
    mockRegularPresenters[0].setState({ busy: false });
  });
  expect(mockHidCaptureProps.onScan).toBe(onScan);
  await screen.unmount();
});

// ---- 付款完成：交给收银页并立即返回 ----

const COMPLETED_ORDER_GUID = "6f1d2c4e-8a3b-4f7e-9c21-5b0e7f3a9c2e";
const INSTALLMENT_GUID = "dbcbda80-82dc-4b87-852e-1ceff0aec7fe";

function successState(overrides: Record<string, unknown> = {}) {
  return {
    phase: "success",
    orderGuid: COMPLETED_ORDER_GUID,
    total: { currency: "AUD", cents: 4_780 },
    remaining: { currency: "AUD", cents: 0 },
    tenders: [{ tenderGuid: "t1", method: "cash" }],
    checkout: {
      cash: { tenderedCents: 5_000, appliedCents: 4_780, changeCents: 220 },
    },
    ...overrides,
  };
}

test("付款完成：把金额和找零交给收银页并立即返回；同一单后续状态更新不重复交接", async () => {
  const screen = await render(<PaymentRoute />);
  await waitFor(() => {
    expect(screen.getByTestId("payment-screen")).toBeTruthy();
  });
  // 付款进行中：不交接、不跳转。
  expect(getPaymentComplete()).toBeNull();
  expect(mockRouterDismissTo).not.toHaveBeenCalled();

  await act(async () => {
    // 成功状态先到、busy 稍后才复位：不等 busy。
    mockRegularPresenters[0].setState(successState({ busy: true }));
  });
  expect(getPaymentComplete()).toEqual({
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
  });
  expect(getPaymentComplete()?.cashier).toBe(mockActiveCashier);
  expect(mockRouterDismissTo.mock.calls).toEqual([["/sales"]]);

  // 收银员已经在收银页关掉卡片，付款页迟到的状态更新不能把它又叫出来。
  clearPaymentComplete();
  await act(async () => {
    mockRegularPresenters[0].setState({ busy: false });
  });
  expect(getPaymentComplete()).toBeNull();
  expect(mockRouterDismissTo).toHaveBeenCalledTimes(1);
  await screen.unmount();
});

test("分期付款完成：按分期账本交接（打印走分期补打、没有小票二维码）", async () => {
  mockParams = {
    flow: "installment-repayment",
    installmentGuid: INSTALLMENT_GUID,
  };
  let installmentPresenter: any;
  mockCreateInstallmentPresenter.mockImplementation(() => {
    installmentPresenter = createMockPresenter(mockDestroyInstallmentPresenter);
    return installmentPresenter;
  });
  const screen = await render(<PaymentRoute />);
  await waitFor(() => {
    expect(screen.getByTestId("payment-screen")).toBeTruthy();
  });
  await act(async () => {
    installmentPresenter.setState(
      successState({
        orderGuid: INSTALLMENT_GUID,
        // 首付 / 续付后仍有余额：已收金额只算这次付掉的部分。
        remaining: { currency: "AUD", cents: 2_780 },
        tenders: [{ tenderGuid: "t1", method: "card" }],
        checkout: {
          cash: { tenderedCents: 0, appliedCents: 0, changeCents: 0 },
        },
      }),
    );
  });
  expect(getPaymentComplete()).toMatchObject({
    orderGuid: INSTALLMENT_GUID,
    ledger: "installment",
    summary: {
      paidCents: 2_000,
      tenderedCents: 0,
      changeCents: 0,
      methods: ["card"],
    },
  });
  expect(mockRouterDismissTo).toHaveBeenCalledWith("/sales");
  await screen.unmount();
});

test("没有订单号的成功状态不交接，也不离开付款页", async () => {
  const screen = await render(<PaymentRoute />);
  await waitFor(() => {
    expect(screen.getByTestId("payment-screen")).toBeTruthy();
  });
  await act(async () => {
    mockRegularPresenters[0].setState(successState({ orderGuid: null }));
  });
  expect(getPaymentComplete()).toBeNull();
  expect(mockRouterDismissTo).not.toHaveBeenCalled();
  await screen.unmount();
});

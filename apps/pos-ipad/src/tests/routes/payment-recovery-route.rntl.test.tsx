import { beforeEach, expect, jest, test } from "@jest/globals";
import { render, waitFor } from "@testing-library/react-native";

import PaymentRecoveryRoute from "../../../app/(pos)/payment-recovery";

jest.mock("react-i18next", () => ({ useTranslation: () => ({ i18n: { language: "en" }, t: (key: string) => key }) }));

let mockRuntime: any;
let mockActiveCashier: any;
let mockScreenProps: any;
const mockClearActiveCashier = jest.fn();
const mockPark = jest.fn<() => Promise<void>>();
const mockList = jest.fn<() => Promise<readonly unknown[]>>();
const mockRouterDismissTo = jest.fn();
const mockRouterReplace = jest.fn();
const mockRouterPush = jest.fn();

jest.mock("expo-router", () => {
  const React = jest.requireActual<typeof import("react")>("react");
  const { Text } =
    jest.requireActual<typeof import("react-native")>("react-native");
  return {
    Redirect: ({ href }: { href: string }) =>
      React.createElement(Text, { testID: "redirect" }, href),
    useRouter: () => ({
      dismissTo: mockRouterDismissTo,
      push: mockRouterPush,
      replace: mockRouterReplace,
    }),
  };
});

jest.mock("@/core/runtime/pos-runtime-context", () => ({
  usePosRuntime: () => mockRuntime,
}));

jest.mock("@/features/cashier-login", () => ({
  isActiveCashierBoundToDevice: (
    cashier: Readonly<{ storeCode: string; deviceCode: string }>,
    identity: Readonly<{ storeCode: string; deviceCode: string }>,
  ) =>
    cashier.storeCode === identity.storeCode &&
    cashier.deviceCode === identity.deviceCode,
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

jest.mock("@/features/payment-recovery/payment-recovery-screen", () => {
  const React = jest.requireActual<typeof import("react")>("react");
  const { Text } = jest.requireActual<typeof import("react-native")>("react-native");
  return { PaymentRecoveryScreen: (props: unknown) => {
    mockScreenProps = props;
    return React.createElement(Text, { testID: "recovery-screen" }, "recovery");
  }};
});
jest.mock("@/features/payments/runtime/payment-checkout-runtime", () => ({
  PAYMENT_PERMISSION: { view: "Permissions.PosTerminal.Payment.View" },
}));
jest.mock("@/ui/screens/pos-route-loading-screen", () => {
  const React = jest.requireActual<typeof import("react")>("react");
  const { Text } = jest.requireActual<typeof import("react-native")>("react-native");
  return { PosRouteLoadingScreen: ({ active }: { active: string }) =>
      React.createElement(Text, { testID: "route-loading" }, active) };
});
beforeEach(() => {
  jest.clearAllMocks();
  mockScreenProps = null;
  mockPark.mockResolvedValue(undefined);
  mockList.mockResolvedValue([]);
  mockActiveCashier = { cashierId: "C1", cashierName: "Cashier", storeCode: "S1", deviceCode: "IPAD-1",
    permissions: ["Permissions.PosTerminal.Payment.View"], source: "online" };
  mockRuntime = { state: { phase: "ready", backend: "reachable", device: "authorized-online" },
    services: { deviceSession: { getDeviceIdentity: async () => ({ storeCode: "S1", deviceCode: "IPAD-1" }) },
      payments: { recoveryCenter: { list: mockList, parkCurrent: mockPark,
        recoverOriginalPayment: async () => undefined, submitManualVerification: async () => undefined } } } };
});
test("保存异常并释放购物车成功后才返回下一单", async () => {
  const screen = await render(<PaymentRecoveryRoute />);
  await waitFor(() => expect(screen.getByTestId("recovery-screen")).toBeTruthy());
  await mockScreenProps.onBack();
  expect(mockPark).toHaveBeenCalledTimes(1);
  expect(mockRouterDismissTo).toHaveBeenCalledWith("/sales");
});
test("保存失败留在恢复中心，不导航或丢失当前交易", async () => {
  mockPark.mockRejectedValue(new Error("DISK_FULL"));
  const screen = await render(<PaymentRecoveryRoute />);
  await waitFor(() => expect(screen.getByTestId("recovery-screen")).toBeTruthy());
  await mockScreenProps.onBack();
  expect(mockRouterDismissTo).not.toHaveBeenCalled();
  expect(mockScreenProps.service.getState().errorCode).toBe("RECOVERY_ACTION_FAILED");
});
test("离线仍允许查看和保留本机异常", async () => {
  mockRuntime.state = { phase: "ready-offline", backend: "offline", device: "authorized-local" };
  const screen = await render(<PaymentRecoveryRoute />);
  await waitFor(() => expect(screen.getByTestId("recovery-screen")).toBeTruthy());
});
test("没有付款查看权限时不创建恢复服务", async () => {
  mockActiveCashier.permissions = [];
  const screen = await render(<PaymentRecoveryRoute />);
  expect(screen.getByTestId("redirect").props.children).toBe("/sales");
  expect(mockScreenProps).toBeNull();
});
test("设备作用域变化清除收银会话", async () => {
  mockRuntime.services.deviceSession.getDeviceIdentity = async () => ({ storeCode: "OTHER", deviceCode: "IPAD-1" });
  await render(<PaymentRecoveryRoute />);
  await waitFor(() => expect(mockClearActiveCashier).toHaveBeenCalledTimes(1));
  expect(mockScreenProps).toBeNull();
});
test("服务不可用时显示保留异常提示", async () => {
  delete mockRuntime.services.payments.recoveryCenter;
  const screen = await render(<PaymentRecoveryRoute />);
  await waitFor(() => expect(screen.queryByTestId("route-loading")).toBeNull());
  // 不可用页走 PosScreenFrame（在常驻外壳里会登记侧栏），不再是裸 View。
  expect(screen.getByTestId("payment-recovery-unavailable")).toBeTruthy();
  expect(mockScreenProps).toBeNull();
  expect(mockPark).not.toHaveBeenCalled();
});

test("恢复原单成功后打开付款页", async () => {
  const screen = await render(<PaymentRecoveryRoute />);
  await waitFor(() => expect(screen.getByTestId("recovery-screen")).toBeTruthy());
  await mockScreenProps.service.recoverOriginalPayment("record-1");
  expect(mockRouterPush).toHaveBeenCalledWith("/payment");
});

test("首次读取移交当前异常，后续刷新不重复清车", async () => {
  const screen = await render(<PaymentRecoveryRoute />);
  await waitFor(() => expect(screen.getByTestId("recovery-screen")).toBeTruthy());
  await mockScreenProps.service.refresh();
  await mockScreenProps.service.refresh();
  expect(mockPark).toHaveBeenCalledTimes(1);
  expect(mockList).toHaveBeenCalledTimes(2);
});
test("首次移交失败可重试且不会先读取假空列表", async () => {
  mockPark.mockRejectedValueOnce(new Error("DISK_FULL"));
  const screen = await render(<PaymentRecoveryRoute />);
  await waitFor(() => expect(screen.getByTestId("recovery-screen")).toBeTruthy());
  await mockScreenProps.service.refresh();
  expect(mockList).not.toHaveBeenCalled();
  await mockScreenProps.service.refresh();
  expect(mockPark).toHaveBeenCalledTimes(2);
  expect(mockList).toHaveBeenCalledTimes(1);
});
test("人工已收款补齐订单后留在恢复中心，不打开空付款页", async () => {
  mockRuntime.services.payments.recoveryCenter.recoverOriginalPayment = async () => "completed";
  const screen = await render(<PaymentRecoveryRoute />);
  await waitFor(() => expect(screen.getByTestId("recovery-screen")).toBeTruthy());
  await mockScreenProps.service.recoverOriginalPayment("record-1");
  expect(mockRouterPush).not.toHaveBeenCalled();
});

// 分期移交：恢复中心「分期」分组由分期运行时工厂的 parkedRecovery 提供；
// 取回成功（onRecovered）后进入付款页，由付款页既有恢复入口继续（不绕过任何守卫）。
test("分期移交：运行时提供 parkedRecovery 时把分组服务交给页面，取回成功后打开付款页", async () => {
  const parkedRecovery = { list: async () => [], recover: async () => undefined };
  mockRuntime.services.installments = {
    createPresenter: jest.fn(),
    prepareCreateCheckout: jest.fn(),
    createCheckoutPresenter: jest.fn(),
    hasRecoveryRequired: async () => false,
    parkedRecovery,
  };
  const screen = await render(<PaymentRecoveryRoute />);
  await waitFor(() => expect(screen.getByTestId("recovery-screen")).toBeTruthy());
  expect(mockScreenProps.parkedInstallments.service).toBe(parkedRecovery);
  mockScreenProps.parkedInstallments.onRecovered();
  expect(mockRouterPush).toHaveBeenCalledWith("/payment");
});

test("分期移交：旧运行时没有 parkedRecovery 时不传分期分组", async () => {
  const screen = await render(<PaymentRecoveryRoute />);
  await waitFor(() => expect(screen.getByTestId("recovery-screen")).toBeTruthy());
  expect(mockScreenProps.parkedInstallments).toBeUndefined();
});

// 恢复中心「退货」分组：只读列表来自退货运行时，点「处理退货」深链 /returns（恢复 / 结案仍在退货页完成）。
test("恢复中心退货：退货运行时提供只读列表时交给页面，点处理退货深链到 /returns", async () => {
  const entries = [{ displayId: "abcd1234", initiatorName: "Cashier One", initiatedByCurrentCashier: false, totalRefundCents: 1250, status: "unknown" }];
  const listUnfinishedForRecoveryCenter = jest.fn(async () => entries);
  mockRuntime.services.returns = { status: "available", listUnfinishedForRecoveryCenter };
  const screen = await render(<PaymentRecoveryRoute />);
  await waitFor(() => expect(screen.getByTestId("recovery-screen")).toBeTruthy());
  expect(await mockScreenProps.unfinishedReturns.service.list()).toBe(entries);
  expect(listUnfinishedForRecoveryCenter).toHaveBeenCalledTimes(1);
  mockScreenProps.unfinishedReturns.onOpen();
  expect(mockRouterPush).toHaveBeenCalledWith("/returns");
});

test("恢复中心退货：旧运行时 / 退货不可用时不传退货分组", async () => {
  const legacy = await render(<PaymentRecoveryRoute />);
  await waitFor(() => expect(legacy.getByTestId("recovery-screen")).toBeTruthy());
  expect(mockScreenProps.unfinishedReturns).toBeUndefined();
  await legacy.unmount();

  mockScreenProps = null;
  mockRuntime.services.returns = { status: "unavailable", reason: "SUPERVISOR_AUTHENTICATION_MISSING" };
  const unavailable = await render(<PaymentRecoveryRoute />);
  await waitFor(() => expect(unavailable.getByTestId("recovery-screen")).toBeTruthy());
  expect(mockScreenProps.unfinishedReturns).toBeUndefined();
});

// 恢复中心「迟到的刷卡结果」分组：读取和主管结案都走付款运行时的恢复中心服务。
test("迟到的批准：把恢复中心服务的读取和结案交给页面，重新渲染时引用不变", async () => {
  const listLateApprovals = jest.fn(async () => []);
  const acknowledgeLateApproval = jest.fn(async (_input: { attemptId: string; note: string }) => undefined);
  Object.assign(mockRuntime.services.payments.recoveryCenter, { listLateApprovals, acknowledgeLateApproval });
  const screen = await render(<PaymentRecoveryRoute />);
  await waitFor(() => expect(screen.getByTestId("recovery-screen")).toBeTruthy());
  const first = mockScreenProps.lateApprovals;
  await first.list();
  await first.acknowledge({ attemptId: "attempt-1", note: "refunded" });
  expect(listLateApprovals).toHaveBeenCalledTimes(1);
  expect(acknowledgeLateApproval).toHaveBeenCalledWith({ attemptId: "attempt-1", note: "refunded" });
  await screen.rerender(<PaymentRecoveryRoute />);
  expect(mockScreenProps.lateApprovals).toBe(first);
});

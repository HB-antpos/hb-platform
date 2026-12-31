import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import { act, cleanup, render } from "@testing-library/react-native";

import { BalloonBookingBridge } from "./balloon-booking-bridge";
import {
  createTestBalloonBookingService,
  testBooking,
} from "./balloon-booking-test-service";

import { useCashierLoginStore } from "@/features/cashier-login/cashier-login-store";
import {
  clearPaymentComplete,
  offerPaymentComplete,
} from "@/features/payments/payment-complete-handoff";
import { usePosShellStore } from "@/ui/shell/pos-shell-store";

let mockRuntime: any;
let mockPathname = "/sales";
const mockPlay = jest.fn();

jest.mock("@/core/runtime/pos-runtime-context", () => ({
  usePosRuntime: () => mockRuntime,
}));
jest.mock("expo-router", () => ({ usePathname: () => mockPathname }));
jest.mock("@/ui/feedback/pos-sound-context", () => ({
  usePosSound: () => ({ play: mockPlay }),
}));
jest.mock("react-i18next", () => ({
  useTranslation: () => ({
    i18n: { language: "zh", resolvedLanguage: "zh" },
    t: (key: string) => key,
  }),
}));

const CASHIER = {
  cashierId: "1001",
  cashierName: "Mia Wong",
  deviceCode: "POS_1042_0001",
  displayName: "Mia",
  permissions: [],
  source: "online" as const,
  storeCode: "1042",
  userGuid: null,
};
let safety: Readonly<{ canRestart: boolean; detail?: string; reason: string | null }>;
let fixture: ReturnType<typeof createTestBalloonBookingService>;

beforeEach(() => {
  jest.useFakeTimers({ now: new Date("2027-01-02T03:33:00Z") });
  mockPathname = "/sales";
  mockPlay.mockReset();
  safety = { canRestart: true, reason: null };
  fixture = createTestBalloonBookingService([testBooking()]);
  mockRuntime = {
    services: {
      appUpdates: { readApplySafety: async () => safety },
      balloonBooking: fixture.service,
      device: "authorized-online",
      fulfilment: {},
    },
  };
  useCashierLoginStore.getState().setActiveCashier(CASHIER);
  usePosShellStore.getState().setTerminalPresentation({
    deviceCode: "POS_1042_0001",
    storeName: "Test",
  });
});

afterEach(async () => {
  await cleanup();
  jest.useRealTimers();
  clearPaymentComplete();
  useCashierLoginStore.getState().clearActiveCashier();
  usePosShellStore.getState().reset();
});

async function advance(ms: number) {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
}

test("开关关着、设备没认证：什么都不显示；开关打开后马上弹", async () => {
  fixture.setEnabled(false);
  const screen = await render(<BalloonBookingBridge />);
  await advance(2_000);
  expect(screen.queryByTestId("balloon-reminder-layer")).toBeNull();
  await act(async () => fixture.setEnabled(true));
  await advance(0);
  expect(screen.getByTestId("balloon-reminder-card")).toBeTruthy();
  expect(mockPlay).toHaveBeenCalledWith("choice-needed");
  mockRuntime = {
    ...mockRuntime,
    services: { ...mockRuntime.services, device: "locked" },
  };
  await screen.rerender(<BalloonBookingBridge />);
  expect(screen.queryByTestId("balloon-reminder-layer")).toBeNull();
});

test("刷卡失败留在付款页：绝不弹；付款完成马上弹，找零和刚收那一单一致", async () => {
  mockPathname = "/payment";
  safety = { canRestart: false, reason: "unresolved-payment" };
  const screen = await render(<BalloonBookingBridge />);
  await advance(0);
  // 刷卡失败后没有未结清的付款了，但人还在付款页。
  safety = { canRestart: true, reason: null };
  await advance(30_000);
  expect(screen.getByTestId("balloon-reminder-strip")).toBeTruthy();

  // 打印小票还在进行，不用等它。
  safety = { canRestart: false, reason: "fulfilment-in-flight" };
  mockPathname = "/sales";
  await act(async () =>
    offerPaymentComplete({
      cashier: useCashierLoginStore.getState().activeCashier as never,
      ledger: "regular",
      orderGuid: "order-9",
      summary: {
        changeCents: 1150,
        methods: ["cash"],
        paidCents: 850,
        tenderedCents: 2000,
      },
      totalCents: 850,
    }),
  );
  await screen.rerender(<BalloonBookingBridge />);
  await advance(0);
  expect(screen.getByTestId("balloon-reminder-card")).toBeTruthy();
  expect(screen.getByTestId("screen-message-completed-change")).toHaveTextContent("$11.50");
});

test("有移交恢复中心的分期、后台在写库：不算在收银，照样弹；挂单或清空购物车后 3 秒内弹", async () => {
  safety = {
    canRestart: false,
    detail: "installment-parked",
    reason: "unresolved-payment",
  };
  const screen = await render(<BalloonBookingBridge />);
  await advance(0);
  expect(screen.getByTestId("balloon-reminder-card")).toBeTruthy();
  safety = { canRestart: false, reason: "active-cart" };
  await advance(1_000);
  expect(screen.getByTestId("balloon-reminder-strip")).toBeTruthy();
  safety = { canRestart: false, reason: "pending-durable-write" };
  await advance(3_000);
  expect(screen.getByTestId("balloon-reminder-card")).toBeTruthy();
});

test("锁屏时购物车里还有商品：在登录页照样弹，回到收银页收成提示条", async () => {
  safety = { canRestart: false, reason: "active-cart" };
  mockPathname = "/login";
  useCashierLoginStore.getState().clearActiveCashier();
  const screen = await render(<BalloonBookingBridge />);
  await advance(0);
  expect(screen.getByTestId("balloon-reminder-card")).toBeTruthy();
  mockPathname = "/sales";
  await screen.rerender(<BalloonBookingBridge />);
  await advance(0);
  expect(screen.getByTestId("balloon-reminder-strip")).toBeTruthy();
});

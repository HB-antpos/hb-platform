import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import { act, cleanup, render } from "@testing-library/react-native";

import BalloonBookingNewRoute from "../../../app/(pos)/balloon-booking-new";
import BalloonBookingsRoute from "../../../app/(pos)/balloon-bookings";

import {
  createTestBalloonBookingService,
  testBooking,
} from "@/features/balloon-booking/balloon-booking-test-service";
import type { BalloonBookingOrder } from "@/features/balloon-booking/balloon-booking-types";
import {
  clearPaymentComplete,
  getPaymentComplete,
  offerPaymentComplete,
} from "@/features/payments/payment-complete-handoff";

let mockRuntime: any;
let mockActiveCashier: any;
let mockParams: Record<string, string>;
let mockScreen: Readonly<{ name: string; props: any }> | null;
const mockFocusEffects = new Set<() => unknown>();
const mockRouter = {
  back: jest.fn(),
  canGoBack: jest.fn(() => true),
  dismissTo: jest.fn(),
  push: jest.fn(),
};

jest.mock("expo-router", () => {
  const React = jest.requireActual<typeof import("react")>("react");
  const { Text } =
    jest.requireActual<typeof import("react-native")>("react-native");
  return {
    Redirect: ({ href }: { href: string }) =>
      React.createElement(Text, { testID: "redirect" }, href),
    useFocusEffect: (effect: () => unknown) => {
      React.useEffect(() => {
        mockFocusEffects.add(effect);
        return () => {
          mockFocusEffects.delete(effect);
        };
      }, [effect]);
    },
    useLocalSearchParams: () => mockParams,
    useRouter: () => mockRouter,
  };
});
jest.mock("react-i18next", () => ({
  useTranslation: () => ({ i18n: { language: "zh", resolvedLanguage: "zh" } }),
}));
jest.mock("@/core/runtime/pos-runtime-context", () => ({
  usePosRuntime: () => mockRuntime,
}));
jest.mock("@/features/cashier-login", () => ({
  resolveProtectedSalesRouteGate: (state: { phase: string }, cashier: unknown) =>
    state.phase !== "ready"
      ? "redirect-index"
      : cashier
        ? "check-device-identity"
        : "redirect-login",
  useCashierLoginStore: (selector: (state: unknown) => unknown) =>
    selector({ activeCashier: mockActiveCashier }),
}));
jest.mock("@/ui/screens/pos-route-loading-screen", () => ({
  PosRouteLoadingScreen: () => null,
}));
jest.mock("@/features/balloon-booking/ui/balloon-booking-list-screen", () => ({
  BalloonBookingListScreen: (props: unknown) => {
    mockScreen = { name: "list", props };
    return null;
  },
}));
jest.mock("@/features/balloon-booking/ui/balloon-booking-register-screen", () => ({
  BalloonBookingRegisterScreen: (props: unknown) => {
    mockScreen = { name: "register", props };
    return null;
  },
}));
jest.mock(
  "@/features/balloon-booking/ui/balloon-booking-order-picker-screen",
  () => ({
    BalloonBookingOrderPickerScreen: (props: unknown) => {
      mockScreen = { name: "picker", props };
      return null;
    },
  }),
);

const ORDER: BalloonBookingOrder = {
  items: [],
  orderGuid: "order-1",
  orderNo: "8F2C41D7",
  soldAtMs: 0,
  totalCents: 1950,
};
let fixture: ReturnType<typeof createTestBalloonBookingService>;

beforeEach(() => {
  jest.clearAllMocks();
  mockFocusEffects.clear();
  mockScreen = null;
  mockParams = {};
  mockActiveCashier = { cashierId: "C1", cashierName: "Mia Wong", displayName: "Mia" };
  fixture = createTestBalloonBookingService([], {
    loadOrder: async (orderGuid) => (orderGuid === "order-1" ? ORDER : null),
  });
  mockRuntime = {
    services: { balloonBooking: fixture.service },
    state: { phase: "ready" },
  };
  offerPaymentComplete({
    cashier: mockActiveCashier,
    ledger: "regular",
    orderGuid: "order-1",
    summary: { changeCents: 50, methods: ["cash"], paidCents: 1950, tenderedCents: 2000 },
    totalCents: 1950,
  });
});

afterEach(async () => {
  await cleanup();
  clearPaymentComplete();
});

/** 页面获得焦点；返回的函数让它失去焦点。 */
async function focus() {
  const cleanups = [...mockFocusEffects].map((effect) => effect());
  return () =>
    act(async () => {
      for (const stop of cleanups) if (typeof stop === "function") stop();
    });
}

test("门禁：运行时没就绪、没登录、本店没开这项功能，都进不来；用着用着被关掉也回收银页", async () => {
  mockRuntime.state.phase = "starting";
  const screen = await render(<BalloonBookingsRoute />);
  expect(screen.getByTestId("redirect")).toHaveTextContent("/");
  mockRuntime = { ...mockRuntime, state: { phase: "ready" } };
  mockActiveCashier = null;
  await screen.rerender(<BalloonBookingsRoute />);
  expect(screen.getByTestId("redirect")).toHaveTextContent("/login");
  mockActiveCashier = { cashierId: "C1", cashierName: "Mia" };
  await screen.rerender(<BalloonBookingsRoute />);
  expect(mockScreen?.name).toBe("list");
  await act(async () => fixture.setEnabled(false));
  expect(screen.getByTestId("redirect")).toHaveTextContent("/sales");
  await screen.unmount();

  mockRuntime = { ...mockRuntime, services: {} };
  const old = await render(<BalloonBookingNewRoute />);
  expect(old.getByTestId("redirect")).toHaveTextContent("/sales");
});

test("从付款完成卡片进来：直接登记这一单；登记完原路返回，卡片还在", async () => {
  mockParams = { orderGuid: "order-1" };
  await render(<BalloonBookingNewRoute />);
  expect(mockScreen).toMatchObject({
    name: "register",
    props: { cashierName: "Mia", order: ORDER },
  });
  const blur = await focus();
  await act(async () => mockScreen?.props.onDone(testBooking()));
  expect(mockRouter.back).toHaveBeenCalledTimes(1);
  await blur();
  expect(getPaymentComplete()).not.toBeNull();
});

test("从登记页去了别的页面：付款完成卡片和平时一样清掉", async () => {
  mockParams = { orderGuid: "order-1" };
  await render(<BalloonBookingNewRoute />);
  const blur = await focus();
  await blur();
  expect(getPaymentComplete()).toBeNull();
});

test("从列表新建：先选订单，登记页返回时回到选订单；登记完回列表并选中刚登记的", async () => {
  await render(<BalloonBookingNewRoute />);
  expect(mockScreen?.name).toBe("picker");
  await act(async () => mockScreen?.props.onPick(ORDER));
  expect(mockScreen?.name).toBe("register");
  await act(async () => mockScreen?.props.onBack());
  expect(mockScreen?.name).toBe("picker");
  await act(async () => mockScreen?.props.onPick(ORDER));
  await act(async () => mockScreen?.props.onDone(testBooking()));
  expect(mockRouter.dismissTo).toHaveBeenCalledWith({
    params: { bookingGuid: "booking-1" },
    pathname: "/balloon-bookings",
  });
});

test("带来的订单本机读不到：退回选订单，仍可扫小票", async () => {
  mockParams = { orderGuid: "missing" };
  await render(<BalloonBookingNewRoute />);
  expect(mockScreen?.name).toBe("picker");
});

test("列表：带着预定号进来时传下去；没有上一页时返回收银页", async () => {
  mockParams = { bookingGuid: "booking-1" };
  mockRouter.canGoBack.mockReturnValueOnce(false);
  await render(<BalloonBookingsRoute />);
  expect(mockScreen?.props.initialBookingGuid).toBe("booking-1");
  await act(async () => mockScreen?.props.onNew());
  expect(mockRouter.push).toHaveBeenCalledWith("/balloon-booking-new");
  await act(async () => mockScreen?.props.onBack());
  expect(mockRouter.dismissTo).toHaveBeenCalledWith("/sales");
});

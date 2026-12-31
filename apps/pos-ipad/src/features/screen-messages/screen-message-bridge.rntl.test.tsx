import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import { act, cleanup, fireEvent, render } from "@testing-library/react-native";
import { AppState } from "react-native";

import { SCREEN_MESSAGE_HOLD_MS } from "./hold-to-confirm-button";
import type { ScreenMessageSync } from "./screen-message-api";
import { ScreenMessageBridge } from "./screen-message-bridge";

import { useCashierLoginStore } from "@/features/cashier-login/cashier-login-store";
import {
  clearPaymentComplete,
  offerPaymentComplete,
} from "@/features/payments/payment-complete-handoff";
import { usePosSound } from "@/ui/feedback/pos-sound-context";
import { usePosShellStore } from "@/ui/shell/pos-shell-store";

let mockRuntime: any;
let mockPathname = "/sales";

jest.mock("@/core/runtime/pos-runtime-context", () => ({
  usePosRuntime: () => mockRuntime,
}));

jest.mock("expo-router", () => ({
  usePathname: () => mockPathname,
}));

jest.mock("@/ui/feedback/pos-sound-context", () => ({ usePosSound: jest.fn() }));

jest.mock("react-i18next", () => ({
  useTranslation: () => ({
    i18n: { language: "zh", resolvedLanguage: "zh" },
    t: (key: string, values?: Record<string, unknown>) =>
      jest
        .requireActual<typeof import("./screen-message-test-translation")>(
          "./screen-message-test-translation",
        )
        .translateForTest("zh", key, values),
  }),
}));

const NOON = new Date(2026, 11, 9, 12, 0, 0);
const play = jest.fn();
let previousAppState: typeof AppState.currentState;

type Safety = { canRestart: boolean; reason: string | null; detail?: string };

function pending(isUrgent = false): ScreenMessageSync {
  return {
    changed: true,
    hash: "h1",
    serverTimeMs: Date.now(),
    messages: [
      {
        id: "m1",
        body: "下午 2 点 Toll 送货 3 板",
        isUrgent,
        senderName: "Sean（总部）",
        targetAllDevices: true,
        createdAtMs: NOON.getTime() - 60_000,
        expiresAtMs: NOON.getTime() + 3_600_000,
        images: [],
      },
    ],
  };
}

function runtimeWith(safety: Safety, device = "authorized-online") {
  const fetchPending = jest.fn(async (_knownHash: string) => pending());
  const acknowledge = jest.fn(
    async (_id: string, _input: unknown) => "acked" as const,
  );
  const readApplySafety = jest.fn(async () => safety);
  mockRuntime = {
    services: {
      appUpdates: { readApplySafety },
      device,
      screenMessages: { acknowledge, appVersion: "0.2.0 (22)", fetchPending },
    },
  };
  return { acknowledge, fetchPending, readApplySafety };
}

async function advance(ms: number) {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  jest.useFakeTimers({ now: NOON });
  previousAppState = AppState.currentState;
  AppState.currentState = "active";
  play.mockReset();
  jest.mocked(usePosSound).mockReturnValue({
    buttonSoundEnabled: true,
    play,
    setButtonSoundEnabled: jest.fn(),
    setSpecialNodeSoundEnabled: jest.fn(),
    specialNodeSoundEnabled: true,
  });
  usePosShellStore.getState().setConnectivity("online");
  usePosShellStore.getState().setTerminalPresentation({
    deviceCode: "POS_1013_0256",
    storeName: "Kotara",
  });
});

afterEach(async () => {
  await cleanup();
  AppState.currentState = previousAppState;
  jest.useRealTimers();
  mockRuntime = null;
  mockPathname = "/sales";
  usePosShellStore.getState().reset();
  useCashierLoginStore.getState().clearActiveCashier();
  clearPaymentComplete();
});

test("空闲（可以安全装更新、不在付款页）：弹大卡片，响现成的「需要处理」提示音；确认带顶栏同源的收银员和设备", async () => {
  const { acknowledge, fetchPending } = runtimeWith({
    canRestart: true,
    reason: null,
  });
  useCashierLoginStore.getState().setActiveCashier({
    cashierId: "1001",
    cashierName: "Amy Zhang",
    deviceCode: "POS_1013_0256",
    displayName: "Amy",
    permissions: [],
    source: "online",
    storeCode: "1013",
    userGuid: null,
  });

  const screen = await render(<ScreenMessageBridge />);
  await advance(0);

  expect(fetchPending).toHaveBeenCalledWith("");
  expect(screen.getByTestId("screen-message-card")).toBeTruthy();
  expect(play).toHaveBeenCalledTimes(1);
  expect(play).toHaveBeenCalledWith("choice-needed");
  // 昵称优先，和顶栏一致。
  expect(screen.getByTestId("screen-message-receipt")).toHaveTextContent(
    "确认后告诉发送人：Amy 在 POS_1013_0256 看到了",
  );

  await act(async () => {
    fireEvent(screen.getByTestId("screen-message-hold"), "pressIn");
  });
  await advance(SCREEN_MESSAGE_HOLD_MS);
  expect(acknowledge).toHaveBeenCalledWith("m1", {
    appVersion: "0.2.0 (22)",
    cashierId: "1001",
    cashierName: "Amy",
    minimizeCount: 0,
  });
  expect(screen.queryByTestId("screen-message-layer")).toBeNull();
});

test("购物车里有商品：只显示消息条", async () => {
  runtimeWith({ canRestart: false, reason: "active-cart" });
  const screen = await render(<ScreenMessageBridge />);
  await advance(0);
  expect(screen.getByTestId("screen-message-strip")).toBeTruthy();
  expect(screen.queryByTestId("screen-message-card")).toBeNull();
});

test("在付款页：即使安全判定说空闲也只显示消息条；离开付款页后按空闲处理", async () => {
  mockPathname = "/payment";
  runtimeWith({ canRestart: true, reason: null });
  const screen = await render(<ScreenMessageBridge />);
  await advance(0);
  expect(screen.getByTestId("screen-message-strip")).toBeTruthy();

  mockPathname = "/sales";
  await screen.rerender(<ScreenMessageBridge />);
  // 换页后立即重新核一次空闲：付款已经结束，马上弹。
  await advance(0);
  expect(screen.getByTestId("screen-message-card")).toBeTruthy();
});

test("付款一完成就弹：小票还在打印也不等，卡片顶上带刚收那单的找零；扫下一件商品就让开", async () => {
  mockPathname = "/payment";
  const printing = { canRestart: false, reason: "fulfilment-in-flight" };
  const { readApplySafety } = runtimeWith(printing);
  mockRuntime.services.fulfilment = { reprintCurrentReceipt: jest.fn() };
  useCashierLoginStore.getState().setActiveCashier({
    cashierId: "1001",
    cashierName: "Amy Zhang",
    deviceCode: "POS_1013_0256",
    displayName: "Amy",
    permissions: [],
    source: "online",
    storeCode: "1013",
    userGuid: null,
  });
  const screen = await render(<ScreenMessageBridge />);
  await advance(0);
  expect(screen.getByTestId("screen-message-strip")).toBeTruthy();

  // 付款页交接这一单并回到收银页。
  await act(async () => {
    offerPaymentComplete({
      orderGuid: "order-1",
      ledger: "regular",
      cashier: useCashierLoginStore.getState().activeCashier!,
      totalCents: 4_780,
      summary: {
        paidCents: 4_780,
        tenderedCents: 5_000,
        changeCents: 220,
        methods: ["cash"],
      },
    });
  });
  mockPathname = "/sales";
  await screen.rerender(<ScreenMessageBridge />);
  await advance(0);
  expect(screen.getByTestId("screen-message-card")).toBeTruthy();
  expect(
    screen.getByTestId("screen-message-completed-change"),
  ).toHaveTextContent("$2.20");

  // 扫了下一件商品：收银页清掉刚收那单，购物车不再为空。
  readApplySafety.mockResolvedValue({ canRestart: false, reason: "active-cart" });
  await act(async () => clearPaymentComplete());
  await advance(0);
  expect(screen.getByTestId("screen-message-strip")).toBeTruthy();
});

test("没有刚收完的单时，小票在打印仍算不空闲", async () => {
  runtimeWith({ canRestart: false, reason: "fulfilment-in-flight" });
  const screen = await render(<ScreenMessageBridge />);
  await advance(0);
  expect(screen.getByTestId("screen-message-strip")).toBeTruthy();
});

test("登录页没人登录也照常显示，回执只写设备", async () => {
  mockPathname = "/login";
  runtimeWith({ canRestart: true, reason: null }, "authorized-local");
  const screen = await render(<ScreenMessageBridge />);
  await advance(0);
  expect(screen.getByTestId("screen-message-card")).toBeTruthy();
  expect(screen.getByTestId("screen-message-receipt")).toHaveTextContent(
    "确认后告诉发送人：POS_1013_0256 已看到",
  );
});

test("设备没认证、离线、运行时还没就绪：都不拉取也不显示", async () => {
  const pendingApproval = runtimeWith(
    { canRestart: true, reason: null },
    "pending-approval",
  );
  const screen = await render(<ScreenMessageBridge />);
  await advance(60_000);
  expect(pendingApproval.fetchPending).not.toHaveBeenCalled();
  expect(screen.queryByTestId("screen-message-layer")).toBeNull();

  const offline = runtimeWith({ canRestart: true, reason: null });
  await act(async () => {
    usePosShellStore.getState().setConnectivity("offline");
  });
  await screen.rerender(<ScreenMessageBridge />);
  await advance(60_000);
  expect(offline.fetchPending).not.toHaveBeenCalled();

  mockRuntime = { services: null };
  await screen.rerender(<ScreenMessageBridge />);
  await advance(60_000);
  expect(screen.queryByTestId("screen-message-layer")).toBeNull();
});

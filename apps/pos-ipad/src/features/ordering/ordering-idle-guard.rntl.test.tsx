import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import { act, render } from "@testing-library/react-native";
import { AppState, type AppStateStatus } from "react-native";

import { ORDERING_IDLE_TIMEOUT_MS } from "./ordering-config";
import { ORDERING_AWAY_CHECK_INTERVAL_MS, OrderingIdleGuard } from "./ordering-idle-guard";
import { useOrderingSessionStore } from "./ordering-session-store";

let mockPathname = "/sales";
jest.mock("expo-router", () => ({ usePathname: () => mockPathname }));

const USER = { userGuid: "G1", username: "sean", displayName: "Sean Pan" };
const START = 1_000_000;

let clock = START;
const now = () => clock;
let signOutNative: jest.Mock<() => Promise<void>>;
let appStateListeners: ((state: AppStateStatus) => void)[] = [];

beforeEach(() => {
  jest.useFakeTimers();
  clock = START;
  mockPathname = "/sales";
  signOutNative = jest.fn(async () => undefined);
  appStateListeners = [];
  jest.spyOn(AppState, "addEventListener").mockImplementation((_type, listener) => {
    appStateListeners.push(listener as (state: AppStateStatus) => void);
    return { remove: () => undefined } as ReturnType<typeof AppState.addEventListener>;
  });
  useOrderingSessionStore.getState().signIn(USER);
  useOrderingSessionStore.getState().touch(START);
});

afterEach(() => {
  useOrderingSessionStore.getState().signOut();
  jest.restoreAllMocks();
  jest.useRealTimers();
});

async function tick() {
  await act(async () => {
    jest.advanceTimersByTime(ORDERING_AWAY_CHECK_INTERVAL_MS);
  });
}

test("去了收银以后订货账号接着计时：满 60 分钟自动退出并尽力作废服务器会话", async () => {
  const screen = await render(<OrderingIdleGuard now={now} signOutNative={signOutNative} />);

  clock = START + ORDERING_IDLE_TIMEOUT_MS - 1;
  await tick();
  expect(useOrderingSessionStore.getState().user).toEqual(USER);
  expect(signOutNative).not.toHaveBeenCalled();

  clock = START + ORDERING_IDLE_TIMEOUT_MS;
  await tick();
  expect(useOrderingSessionStore.getState().user).toBeNull();
  expect(signOutNative).toHaveBeenCalledTimes(1);

  // 已经退出后不再重复作废。
  await tick();
  expect(signOutNative).toHaveBeenCalledTimes(1);
  await screen.unmount();
});

test("人在订货页时守卫不工作：计时和退出都交给订货工作台", async () => {
  mockPathname = "/ordering";
  const screen = await render(<OrderingIdleGuard now={now} signOutNative={signOutNative} />);

  clock = START + ORDERING_IDLE_TIMEOUT_MS * 2;
  await tick();
  expect(useOrderingSessionStore.getState().user).toEqual(USER);
  expect(signOutNative).not.toHaveBeenCalled();
  expect(appStateListeners).toHaveLength(0);
  await screen.unmount();
});

test("App 在后台放过了期限：回到前台立刻退出，不等下一次定时检查", async () => {
  const screen = await render(<OrderingIdleGuard now={now} signOutNative={signOutNative} />);
  expect(appStateListeners).toHaveLength(1);

  clock = START + ORDERING_IDLE_TIMEOUT_MS + 5_000;
  await act(async () => appStateListeners[0]!("active"));
  expect(useOrderingSessionStore.getState().user).toBeNull();
  expect(signOutNative).toHaveBeenCalledTimes(1);
  await screen.unmount();
});

test("期间有过操作就按最后一次操作重新算", async () => {
  const screen = await render(<OrderingIdleGuard now={now} signOutNative={signOutNative} />);

  // 第 50 分钟回订货页点过一下（工作台会把时间写进同一个登录状态）。
  useOrderingSessionStore.getState().touch(START + 50 * 60_000);
  clock = START + ORDERING_IDLE_TIMEOUT_MS + 60_000;
  await tick();
  expect(useOrderingSessionStore.getState().user).toEqual(USER);

  clock = START + 50 * 60_000 + ORDERING_IDLE_TIMEOUT_MS;
  await tick();
  expect(useOrderingSessionStore.getState().user).toBeNull();
  await screen.unmount();
});

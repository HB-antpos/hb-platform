import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import { act, cleanup, fireEvent, render } from "@testing-library/react-native";
import { AppState, StyleSheet } from "react-native";

import { SCREEN_MESSAGE_HOLD_MS } from "./hold-to-confirm-button";
import type {
  ScreenMessagePort,
  ScreenMessageSync,
} from "./screen-message-api";
import type { ScreenMessageEnvironment } from "./screen-message-environment";
import {
  SCREEN_MESSAGE_LAYER_Z_INDEX,
  SCREEN_MESSAGE_POLL_INTERVAL_MS,
  ScreenMessageHost,
  type ScreenMessageHostProps,
} from "./screen-message-host";
import {
  SCREEN_MESSAGE_IDLE_REBOUND_MS,
  SCREEN_MESSAGE_URGENT_CHIME_INTERVAL_MS,
  type ScreenMessage,
} from "./screen-message-state";

import { useFloatingBoardSlot } from "@/ui/shell/floating-board-slot";

jest.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      jest
        .requireActual<typeof import("./screen-message-test-translation")>(
          "./screen-message-test-translation",
        )
        .translateForTest("zh", key, values),
  }),
}));

// 固定为白天：夜间窗口会把拉取放慢到 5 分钟，测试不能依赖运行时刻。
const NOON = new Date(2026, 11, 9, 12, 0, 0);

const IDLE: ScreenMessageEnvironment = {
  idle: true,
  cardBusy: false,
  selling: false,
};
const SELLING: ScreenMessageEnvironment = {
  idle: false,
  cardBusy: false,
  selling: true,
};
const CARD_IN_PROGRESS: ScreenMessageEnvironment = {
  idle: false,
  cardBusy: true,
  selling: true,
};

let previousAppState: typeof AppState.currentState;
let environment: ScreenMessageEnvironment;
let fetchPending: jest.Mock<ScreenMessagePort["fetchPending"]>;
let acknowledge: jest.Mock<ScreenMessagePort["acknowledge"]>;
let playChime: jest.Mock<() => void>;
let readEnvironment: jest.Mock<() => Promise<ScreenMessageEnvironment>>;
// 接口对象在一次测试里保持同一个引用（真实运行时里它也是固定的），
// 否则每次重渲染都会被当成换了接口而立刻重拉一次。
let port: ScreenMessagePort;

beforeEach(() => {
  jest.useFakeTimers({ now: NOON });
  previousAppState = AppState.currentState;
  AppState.currentState = "active";
  environment = IDLE;
  fetchPending = jest.fn<ScreenMessagePort["fetchPending"]>();
  acknowledge = jest.fn<ScreenMessagePort["acknowledge"]>();
  playChime = jest.fn<() => void>();
  readEnvironment = jest.fn(async () => environment);
  port = { acknowledge, fetchPending };
});

afterEach(async () => {
  await cleanup();
  AppState.currentState = previousAppState;
  jest.useRealTimers();
});

function message(id: string, overrides: Partial<ScreenMessage> = {}): ScreenMessage {
  return {
    id,
    body: `正文 ${id}`,
    isUrgent: false,
    senderName: "Sean（总部）",
    targetAllDevices: true,
    createdAtMs: NOON.getTime() - 3 * 60_000,
    expiresAtMs: NOON.getTime() + 3_600_000,
    images: [],
    ...overrides,
  };
}

function listed(messages: readonly ScreenMessage[], hash: string): ScreenMessageSync {
  return { changed: true, hash, messages, serverTimeMs: Date.now() };
}

function unchanged(hash: string): ScreenMessageSync {
  return { changed: false, hash, messages: null, serverTimeMs: Date.now() };
}

function props(overrides: Partial<ScreenMessageHostProps> = {}): ScreenMessageHostProps {
  return {
    appVersion: "0.2.0 (22)",
    authorized: true,
    cashier: { id: "1001", name: "Amy" },
    deviceCode: "POS_1013_0256",
    identityKey: "POS_1013_0256",
    online: true,
    playChime,
    port,
    readEnvironment,
    ...overrides,
  };
}

/** 推进假时钟，并让期间完成的请求、状态更新都落地。 */
async function advance(ms: number) {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
}

async function hold(screen: Awaited<ReturnType<typeof render>>) {
  await act(async () => {
    fireEvent(screen.getByTestId("screen-message-hold"), "pressIn");
  });
  await advance(SCREEN_MESSAGE_HOLD_MS);
}

test("充气提醒的大卡片正开着：消息先不出来，等它处理完马上出来", async () => {
  function Balloon({ form }: Readonly<{ form: "card" | "none" }>) {
    useFloatingBoardSlot("balloon", form);
    return null;
  }
  const view = (form: "card" | "none") => (
    <>
      <Balloon form={form} />
      <ScreenMessageHost {...props()} />
    </>
  );
  fetchPending.mockResolvedValue(unchanged("h1"));
  fetchPending.mockResolvedValueOnce(listed([message("m1")], "h1"));
  const screen = await render(view("card"));
  await advance(0);
  expect(screen.queryByTestId("screen-message-layer")).toBeNull();
  await screen.rerender(view("none"));
  expect(screen.getByTestId("screen-message-card")).toBeTruthy();
});

test("启动后第一次用空指纹拉取，之后带上次的指纹，每 30 秒一次；后台不拉，回前台立即补一次", async () => {
  fetchPending.mockResolvedValue(unchanged("h0"));
  fetchPending.mockResolvedValueOnce(listed([], "h0"));
  const screen = await render(<ScreenMessageHost {...props()} />);
  await advance(0);

  expect(fetchPending).toHaveBeenCalledTimes(1);
  expect(fetchPending).toHaveBeenLastCalledWith("");
  expect(screen.queryByTestId("screen-message-layer")).toBeNull();

  await advance(SCREEN_MESSAGE_POLL_INTERVAL_MS - 1_000);
  expect(fetchPending).toHaveBeenCalledTimes(1);
  await advance(1_000);
  expect(fetchPending).toHaveBeenCalledTimes(2);
  expect(fetchPending).toHaveBeenLastCalledWith("h0");

  AppState.currentState = "background";
  await advance(5 * SCREEN_MESSAGE_POLL_INTERVAL_MS);
  expect(fetchPending).toHaveBeenCalledTimes(2);

  AppState.currentState = "active";
  await screen.unmount();
  await advance(5 * SCREEN_MESSAGE_POLL_INTERVAL_MS);
  expect(fetchPending).toHaveBeenCalledTimes(2);
});

test("夜间（22:00–06:00）跟随现有节奏放慢到 5 分钟一次", async () => {
  jest.setSystemTime(new Date(2026, 11, 9, 23, 0, 0));
  fetchPending.mockResolvedValue(unchanged("h0"));
  await render(<ScreenMessageHost {...props()} />);
  await advance(0);
  expect(fetchPending).toHaveBeenCalledTimes(1);

  await advance(4 * 60_000);
  expect(fetchPending).toHaveBeenCalledTimes(1);
  await advance(60_000);
  expect(fetchPending).toHaveBeenCalledTimes(2);
});

test("设备没认证不拉取也不显示；离线不拉取", async () => {
  fetchPending.mockResolvedValue(listed([message("a")], "h1"));
  const screen = await render(
    <ScreenMessageHost {...props({ authorized: false })} />,
  );
  await advance(2 * SCREEN_MESSAGE_POLL_INTERVAL_MS);
  expect(fetchPending).not.toHaveBeenCalled();
  expect(screen.queryByTestId("screen-message-layer")).toBeNull();

  await screen.rerender(<ScreenMessageHost {...props({ online: false })} />);
  await advance(2 * SCREEN_MESSAGE_POLL_INTERVAL_MS);
  expect(fetchPending).not.toHaveBeenCalled();

  // 认证就绪且在线后立即拉一次。
  await screen.rerender(<ScreenMessageHost {...props()} />);
  await advance(0);
  expect(fetchPending).toHaveBeenCalledTimes(1);
  expect(screen.getByTestId("screen-message-card")).toBeTruthy();
});

test("空闲时来新消息：弹大卡片并响一声；浮层低于更新提示且不设 elevation", async () => {
  fetchPending.mockResolvedValue(unchanged("h1"));
  fetchPending.mockResolvedValueOnce(listed([message("a"), message("b")], "h1"));
  const screen = await render(<ScreenMessageHost {...props()} />);
  await advance(0);

  expect(screen.getByTestId("screen-message-card")).toBeTruthy();
  expect(screen.queryByTestId("screen-message-strip")).toBeNull();
  expect(playChime).toHaveBeenCalledTimes(1);
  expect(screen.getByTestId("screen-message-body").props.children).toBe("正文 a");
  expect(screen.getByTestId("screen-message-position").props.children).toBe(
    "1 / 2",
  );
  expect(screen.getByTestId("screen-message-age").props.children).toBe(
    "3 分钟前",
  );

  const layer = screen.getByTestId("screen-message-layer");
  const layerStyle = StyleSheet.flatten(layer.props.style);
  expect(layerStyle.zIndex).toBe(SCREEN_MESSAGE_LAYER_Z_INDEX);
  // 可选更新提示是 900，强制更新门是 1000 / 1100。
  expect(SCREEN_MESSAGE_LAYER_Z_INDEX).toBeLessThan(900);
  expect(layerStyle.elevation).toBeUndefined();
  expect(layer.props.pointerEvents).toBe("box-none");

  // 同一条消息后续轮询不再响。
  await advance(SCREEN_MESSAGE_POLL_INTERVAL_MS);
  expect(playChime).toHaveBeenCalledTimes(1);
});

test("收银中来新消息：只显示消息条并响一声；这一单收完马上弹大卡片，不再响", async () => {
  environment = SELLING;
  fetchPending.mockResolvedValue(unchanged("h1"));
  fetchPending.mockResolvedValueOnce(listed([message("a")], "h1"));
  const screen = await render(<ScreenMessageHost {...props()} />);
  await advance(0);

  expect(screen.getByTestId("screen-message-strip")).toBeTruthy();
  expect(screen.queryByTestId("screen-message-card")).toBeNull();
  expect(playChime).toHaveBeenCalledTimes(1);

  // 一直在收银：过多久都还是消息条。
  await advance(2 * SCREEN_MESSAGE_IDLE_REBOUND_MS);
  expect(screen.getByTestId("screen-message-strip")).toBeTruthy();

  environment = IDLE;
  // 消息条状态每 3 秒核一次空闲：核到空闲就弹，不再等 30 秒。
  await advance(3_000);
  expect(screen.getByTestId("screen-message-card")).toBeTruthy();
  expect(playChime).toHaveBeenCalledTimes(1);
});

test("空闲时点「先收银」、之后没有下一单：满 30 秒才弹回大卡片", async () => {
  fetchPending.mockResolvedValue(unchanged("h1"));
  fetchPending.mockResolvedValueOnce(listed([message("a")], "h1"));
  const screen = await render(<ScreenMessageHost {...props()} />);
  await advance(0);
  await act(async () => {
    fireEvent.press(screen.getByTestId("screen-message-later"));
  });

  await advance(SCREEN_MESSAGE_IDLE_REBOUND_MS - 1_000);
  expect(screen.getByTestId("screen-message-strip")).toBeTruthy();
  await advance(1_000);
  expect(screen.getByTestId("screen-message-card")).toBeTruthy();
});

test("大卡片显示中扫了第一件商品（变成不空闲）：自动变消息条，不计入收起次数", async () => {
  fetchPending.mockResolvedValue(unchanged("h1"));
  fetchPending.mockResolvedValueOnce(listed([message("a")], "h1"));
  acknowledge.mockResolvedValue("acked");
  const screen = await render(<ScreenMessageHost {...props()} />);
  await advance(0);
  expect(screen.getByTestId("screen-message-card")).toBeTruthy();

  environment = SELLING;
  // 大卡片显示中每秒核一次。
  await advance(1_000);
  expect(screen.getByTestId("screen-message-strip")).toBeTruthy();

  await act(async () => {
    fireEvent.press(screen.getByTestId("screen-message-strip"));
  });
  // 店员自己点开的卡片，收银中也保持展开。
  await advance(5_000);
  expect(screen.getByTestId("screen-message-card")).toBeTruthy();
  await hold(screen);
  expect(acknowledge).toHaveBeenCalledWith(
    "a",
    expect.objectContaining({ minimizeCount: 0 }),
  );
});

test("先收银两次后确认：回执带收银员、收起次数和版本号；确认后自动显示下一条", async () => {
  fetchPending.mockResolvedValue(unchanged("h1"));
  fetchPending.mockResolvedValueOnce(listed([message("a"), message("b")], "h1"));
  acknowledge.mockResolvedValue("acked");
  const screen = await render(<ScreenMessageHost {...props()} />);
  await advance(0);

  for (let round = 0; round < 2; round += 1) {
    await act(async () => {
      fireEvent.press(screen.getByTestId("screen-message-later"));
    });
    expect(screen.getByTestId("screen-message-strip")).toBeTruthy();
    await act(async () => {
      fireEvent.press(screen.getByTestId("screen-message-strip"));
    });
    expect(screen.getByTestId("screen-message-card")).toBeTruthy();
  }
  // 点「先收银」、点消息条都不响提示音。
  expect(playChime).toHaveBeenCalledTimes(1);

  // 单击确认按钮没有用。
  await act(async () => {
    fireEvent.press(screen.getByTestId("screen-message-hold"));
  });
  expect(acknowledge).not.toHaveBeenCalled();

  await hold(screen);
  expect(acknowledge).toHaveBeenCalledTimes(1);
  expect(acknowledge).toHaveBeenCalledWith("a", {
    appVersion: "0.2.0 (22)",
    cashierId: "1001",
    cashierName: "Amy",
    minimizeCount: 2,
  });
  expect(screen.getByTestId("screen-message-body").props.children).toBe("正文 b");
  expect(screen.queryByTestId("screen-message-position")).toBeNull();
  expect(playChime).toHaveBeenCalledTimes(1);
});

test("没人登录（收银员登录页）也能确认：收银员两项传 null", async () => {
  fetchPending.mockResolvedValue(unchanged("h1"));
  fetchPending.mockResolvedValueOnce(listed([message("a")], "h1"));
  acknowledge.mockResolvedValue("acked");
  const screen = await render(
    <ScreenMessageHost {...props({ cashier: null })} />,
  );
  await advance(0);
  expect(screen.getByTestId("screen-message-receipt")).toHaveTextContent(
    "确认后告诉发送人：POS_1013_0256 已看到",
  );

  await hold(screen);
  expect(acknowledge).toHaveBeenCalledWith("a", {
    appVersion: "0.2.0 (22)",
    cashierId: null,
    cashierName: null,
    minimizeCount: 0,
  });
  expect(screen.queryByTestId("screen-message-layer")).toBeNull();
});

test("确认时服务端说消息已不存在（404）：同样撤掉卡片", async () => {
  fetchPending.mockResolvedValue(unchanged("h1"));
  fetchPending.mockResolvedValueOnce(listed([message("a")], "h1"));
  acknowledge.mockResolvedValue("gone");
  const screen = await render(<ScreenMessageHost {...props()} />);
  await advance(0);

  await hold(screen);
  expect(screen.queryByTestId("screen-message-layer")).toBeNull();
});

test("确认时网络不通：卡片留着并提示，不自动重试；再按一次成功后撤掉", async () => {
  fetchPending.mockResolvedValue(unchanged("h1"));
  fetchPending.mockResolvedValueOnce(listed([message("a")], "h1"));
  acknowledge.mockRejectedValueOnce(new Error("offline"));
  acknowledge.mockResolvedValueOnce("acked");
  const screen = await render(<ScreenMessageHost {...props()} />);
  await advance(0);

  await hold(screen);
  expect(screen.getByTestId("screen-message-card")).toBeTruthy();
  expect(
    screen.getByTestId("screen-message-network-error").props.children,
  ).toBe("网络不通，稍后再按一次");

  await advance(10 * 60_000);
  expect(acknowledge).toHaveBeenCalledTimes(1);
  expect(screen.getByTestId("screen-message-card")).toBeTruthy();

  await hold(screen);
  expect(acknowledge).toHaveBeenCalledTimes(2);
  expect(screen.queryByTestId("screen-message-layer")).toBeNull();
});

test("拉取失败时保留屏幕上已有的消息；下一次列表里没有了才直接撤掉", async () => {
  fetchPending.mockResolvedValueOnce(listed([message("a")], "h1"));
  fetchPending.mockRejectedValueOnce(new Error("offline"));
  fetchPending.mockResolvedValueOnce(unchanged("h1"));
  fetchPending.mockResolvedValueOnce(listed([], "h2"));
  const screen = await render(<ScreenMessageHost {...props()} />);
  await advance(0);
  expect(screen.getByTestId("screen-message-card")).toBeTruthy();

  await advance(SCREEN_MESSAGE_POLL_INTERVAL_MS);
  expect(fetchPending).toHaveBeenCalledTimes(2);
  expect(screen.getByTestId("screen-message-card")).toBeTruthy();

  await advance(SCREEN_MESSAGE_POLL_INTERVAL_MS);
  // 失败那次不改指纹：仍带着上次成功的。
  expect(fetchPending).toHaveBeenLastCalledWith("h1");
  expect(screen.getByTestId("screen-message-card")).toBeTruthy();

  await advance(SCREEN_MESSAGE_POLL_INTERVAL_MS);
  expect(screen.queryByTestId("screen-message-layer")).toBeNull();
  expect(playChime).toHaveBeenCalledTimes(1);
});

test("离线后屏幕上的消息保留，联网后带着原指纹接着拉", async () => {
  fetchPending.mockResolvedValue(unchanged("h1"));
  fetchPending.mockResolvedValueOnce(listed([message("a")], "h1"));
  const screen = await render(<ScreenMessageHost {...props()} />);
  await advance(0);

  await screen.rerender(<ScreenMessageHost {...props({ online: false })} />);
  await advance(3 * SCREEN_MESSAGE_POLL_INTERVAL_MS);
  expect(fetchPending).toHaveBeenCalledTimes(1);
  expect(screen.getByTestId("screen-message-card")).toBeTruthy();

  await screen.rerender(<ScreenMessageHost {...props()} />);
  await advance(0);
  expect(fetchPending).toHaveBeenCalledTimes(2);
  expect(fetchPending).toHaveBeenLastCalledWith("h1");
  expect(playChime).toHaveBeenCalledTimes(1);
});

test("紧急消息：没确认前每 60 秒响一次，刷卡进行中不响，刷完补响", async () => {
  fetchPending.mockResolvedValue(unchanged("h1"));
  fetchPending.mockResolvedValueOnce(
    listed([message("a", { isUrgent: true })], "h1"),
  );
  const screen = await render(<ScreenMessageHost {...props()} />);
  await advance(0);
  expect(screen.getByTestId("screen-message-urgent")).toBeTruthy();
  expect(playChime).toHaveBeenCalledTimes(1);

  await advance(SCREEN_MESSAGE_URGENT_CHIME_INTERVAL_MS - 1_000);
  expect(playChime).toHaveBeenCalledTimes(1);
  await advance(1_000);
  expect(playChime).toHaveBeenCalledTimes(2);

  environment = CARD_IN_PROGRESS;
  await advance(2 * SCREEN_MESSAGE_URGENT_CHIME_INTERVAL_MS);
  expect(playChime).toHaveBeenCalledTimes(2);

  environment = SELLING;
  await advance(3_000);
  expect(playChime).toHaveBeenCalledTimes(3);
});

test("读不到空闲判定时按不空闲处理：只显示消息条", async () => {
  readEnvironment.mockRejectedValue(new Error("safety unreadable"));
  fetchPending.mockResolvedValue(unchanged("h1"));
  fetchPending.mockResolvedValueOnce(listed([message("a")], "h1"));
  const screen = await render(<ScreenMessageHost {...props()} />);
  await advance(0);
  expect(screen.getByTestId("screen-message-strip")).toBeTruthy();
  await advance(2 * SCREEN_MESSAGE_IDLE_REBOUND_MS);
  expect(screen.getByTestId("screen-message-strip")).toBeTruthy();
});

test("换了设备身份（重新注册 / 换店）：清掉屏幕上的消息，用空指纹从头拉", async () => {
  fetchPending.mockResolvedValueOnce(listed([message("a")], "h1"));
  fetchPending.mockResolvedValueOnce(listed([], "h9"));
  const screen = await render(<ScreenMessageHost {...props()} />);
  await advance(0);
  expect(screen.getByTestId("screen-message-card")).toBeTruthy();

  // 身份暂时读不到（运行时重建时会先清成 null）不算换。
  await screen.rerender(<ScreenMessageHost {...props({ identityKey: null })} />);
  await advance(0);
  expect(screen.getByTestId("screen-message-card")).toBeTruthy();
  expect(fetchPending).toHaveBeenCalledTimes(1);

  await screen.rerender(
    <ScreenMessageHost
      {...props({ deviceCode: "POS_2015_0001", identityKey: "POS_2015_0001" })}
    />,
  );
  await advance(0);
  expect(fetchPending).toHaveBeenCalledTimes(2);
  expect(fetchPending).toHaveBeenLastCalledWith("");
  expect(screen.queryByTestId("screen-message-layer")).toBeNull();
});

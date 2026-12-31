import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import { act, cleanup, fireEvent, render } from "@testing-library/react-native";
import { AppState } from "react-native";

import { ScreenMessageCard } from "./screen-message-card";
import { ScreenMessageHost } from "./screen-message-host";
import type { ScreenMessagePhotoLoader } from "./screen-message-photo-loader";
import type { ScreenMessage, ScreenMessageView } from "./screen-message-state";
import { ScreenMessageStrip } from "./screen-message-strip";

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

const NOW = new Date(2026, 11, 24, 14, 32, 0).getTime();
const REFERENCE_URL = "https://api.example.test/photos/a/token-a";
const CAPTURE_URL = "https://api.example.test/photos/b/token-b";

const MESSAGE: ScreenMessage = {
  id: "f1",
  body: "Possible match. Please check the two photos.",
  isUrgent: true,
  senderName: "HB",
  targetAllDevices: true,
  createdAtMs: NOW,
  expiresAtMs: NOW + 1_800_000,
  images: [
    { id: "a", url: REFERENCE_URL, width: null, height: null, role: "reference" },
    { id: "b", url: CAPTURE_URL, width: null, height: null, role: "capture" },
  ],
  faceHit: { scorePercent: 97, capturedAtMs: NOW - 12_000 },
};

const VIEW: ScreenMessageView = {
  message: MESSAGE,
  form: "card",
  position: 1,
  total: 1,
  minimizeCount: 0,
  ackStatus: "idle",
};

let previousAppState: typeof AppState.currentState;

beforeEach(() => {
  previousAppState = AppState.currentState;
  AppState.currentState = "active";
});

afterEach(async () => {
  await cleanup();
  AppState.currentState = previousAppState;
  jest.useRealTimers();
});

function card(loadPhoto: ScreenMessagePhotoLoader) {
  return (
    <ScreenMessageCard
      ageMinutes={0}
      cashierName="Amy"
      deviceCode="POS_1013_0256"
      loadPhoto={loadPhoto}
      onConfirm={jest.fn()}
      onMinimize={jest.fn()}
      view={VIEW}
    />
  );
}

test("并排两张照片：只用内存里的数据显示，下载地址不交给图片组件；点图放大也一样", async () => {
  const loadPhoto = jest.fn<ScreenMessagePhotoLoader>(async (url) =>
    url === REFERENCE_URL ? "data:image/jpeg;base64,AAAA" : "data:image/jpeg;base64,BBBB",
  );
  const screen = await render(card(loadPhoto));
  await act(async () => undefined);

  expect(screen.getByText("疑似匹配，请核对照片")).toBeTruthy();
  expect(screen.getByText("名单原始照片")).toBeTruthy();
  expect(screen.getByText("当前抓拍照片")).toBeTruthy();
  expect(screen.getByText("相似度 97%")).toBeTruthy();
  expect(screen.getByText("不等于是同一个人的概率")).toBeTruthy();
  expect(screen.getByText("系统不会自动拒绝服务。")).toBeTruthy();
  expect(screen.getByText("12-24 14:31:48")).toBeTruthy();
  expect(screen.getByText("按住 2 秒，确认已看到")).toBeTruthy();
  // 收银员只确认看到，卡片上没有判断按钮，也不显示服务端给旧版用的正文。
  expect(screen.queryByText("是同一个人")).toBeNull();
  expect(screen.queryByText(MESSAGE.body)).toBeNull();
  expect(screen.getByTestId("screen-message-face-reference-image").props.source).toEqual({
    uri: "data:image/jpeg;base64,AAAA",
  });
  expect(screen.getByTestId("screen-message-face-capture-image").props.source).toEqual({
    uri: "data:image/jpeg;base64,BBBB",
  });
  expect(JSON.stringify(screen.toJSON())).not.toContain("https://");

  await act(async () => {
    fireEvent.press(screen.getByTestId("screen-message-face-capture"));
  });
  expect(screen.getByTestId("screen-message-viewer-image").props.source).toEqual({
    uri: "data:image/jpeg;base64,BBBB",
  });
  expect(loadPhoto).toHaveBeenCalledTimes(2);
});

test("照片没取到：点一下重试；卡片收起时取消还在路上的请求", async () => {
  const signals: AbortSignal[] = [];
  let failing = true;
  const loadPhoto = jest.fn<ScreenMessagePhotoLoader>(async (_url, signal) => {
    signals.push(signal);
    if (failing) throw new Error("offline");
    return "data:image/jpeg;base64,AAAA";
  });
  const screen = await render(card(loadPhoto));
  await act(async () => undefined);
  expect(screen.getAllByText("照片没加载出来，点一下重试")).toHaveLength(2);

  failing = false;
  await act(async () => {
    fireEvent.press(screen.getByTestId("screen-message-face-reference"));
  });
  expect(screen.getByTestId("screen-message-face-reference-image")).toBeTruthy();
  expect(loadPhoto).toHaveBeenCalledTimes(4);

  await screen.unmount();
  expect(signals.every((signal) => signal.aborted)).toBe(true);
});

test("提示条只写中性文字：不写原因、发送人和照片张数", async () => {
  const screen = await render(
    <ScreenMessageStrip
      ageMinutes={0}
      onExpand={jest.fn()}
      view={{ ...VIEW, form: "strip" }}
    />,
  );
  expect(screen.getByText("门店提醒")).toBeTruthy();
  expect(screen.getByText("有一条提醒需要核对，方便时点开")).toBeTruthy();
  const text = JSON.stringify(screen.toJSON());
  expect(text).not.toContain("匹配");
  expect(text).not.toContain("张图");
  expect(text).not.toContain(MESSAGE.body);
});

test("没人登录：空闲也只出提示条、点不开；登录后才弹出照片", async () => {
  jest.useFakeTimers({ now: NOW });
  const port = {
    acknowledge: jest.fn(async () => "acked" as const),
    fetchPending: jest.fn(async () => ({
      changed: true,
      hash: "h",
      messages: [MESSAGE],
      serverTimeMs: NOW,
    })),
  };
  const readEnvironment = async () => ({ idle: true, cardBusy: false, selling: false });
  const host = (cashier: { id: string; name: string } | null) => (
    <ScreenMessageHost
      appVersion="test"
      authorized
      cashier={cashier}
      deviceCode="POS_1013_0256"
      identityKey="POS_1013_0256"
      online
      playChime={jest.fn()}
      port={port}
      readEnvironment={readEnvironment}
    />
  );
  const screen = await render(host(null));
  await act(async () => {
    await jest.advanceTimersByTimeAsync(10);
  });
  expect(screen.getByText("登录后查看")).toBeTruthy();
  expect(screen.queryByTestId("screen-message-card")).toBeNull();
  await act(async () => {
    fireEvent.press(screen.getByTestId("screen-message-strip"));
  });
  expect(screen.queryByTestId("screen-message-card")).toBeNull();

  await screen.rerender(host({ id: "1001", name: "Amy" }));
  expect(screen.getByTestId("screen-message-face-hit")).toBeTruthy();
});

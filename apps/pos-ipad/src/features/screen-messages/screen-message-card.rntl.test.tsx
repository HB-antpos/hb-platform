import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import { act, cleanup, fireEvent, render } from "@testing-library/react-native";
import { StyleSheet } from "react-native";

import { SCREEN_MESSAGE_HOLD_MS } from "./hold-to-confirm-button";
import {
  SCREEN_MESSAGE_THUMBNAIL_HEIGHT,
  SCREEN_MESSAGE_THUMBNAIL_WIDTH,
  ScreenMessageCard,
} from "./screen-message-card";
import type {
  ScreenMessage,
  ScreenMessageView,
} from "./screen-message-state";
import { ScreenMessageStrip } from "./screen-message-strip";

import { POS_TOP_BAR_HEIGHT } from "@/ui/shell/status-strip";

let mockLanguage = "zh";

jest.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      jest
        .requireActual<typeof import("./screen-message-test-translation")>(
          "./screen-message-test-translation",
        )
        .translateForTest(mockLanguage, key, values),
  }),
}));

const SENT_AT = new Date(2026, 11, 9, 14, 5, 0).getTime();

function view(
  message: Partial<ScreenMessage> = {},
  overrides: Partial<ScreenMessageView> = {},
): ScreenMessageView {
  return {
    message: {
      id: "m1",
      body: "电话打了三次没人接。下午 2 点 Toll 送货 3 板，请留一个人在后门收货。",
      isUrgent: false,
      senderName: "Sean（总部）",
      targetAllDevices: true,
      createdAtMs: SENT_AT,
      expiresAtMs: SENT_AT + 3_600_000,
      images: [],
      ...message,
    },
    form: "card",
    position: 1,
    total: 1,
    minimizeCount: 0,
    ackStatus: "idle",
    ...overrides,
  };
}

const IMAGES = [
  { id: "i1", url: "https://files.example.test/a.jpg", width: 1200, height: 900 },
  { id: "i2", url: "https://files.example.test/b.jpg", width: 900, height: 1200 },
];

beforeEach(() => {
  mockLanguage = "zh";
});

afterEach(async () => {
  await cleanup();
  jest.useRealTimers();
});

test("卡片文字：标题、紧急标记、发给谁、发送时间、按钮与两行说明", async () => {
  const screen = await render(
    <ScreenMessageCard
      ageMinutes={3}
      cashierName="Amy"
      deviceCode="POS_1013_0256"
      onConfirm={jest.fn()}
      onMinimize={jest.fn()}
      view={view({ isUrgent: true })}
    />,
  );

  expect(screen.getByText("总部消息")).toBeTruthy();
  expect(screen.getByTestId("screen-message-urgent")).toBeTruthy();
  expect(screen.getByText("紧急")).toBeTruthy();
  expect(screen.getByTestId("screen-message-subtitle").props.children).toBe(
    "Sean（总部）发给本店全部收银设备",
  );
  expect(screen.getByTestId("screen-message-sent-at").props.children).toBe(
    "14:05",
  );
  expect(screen.getByTestId("screen-message-age").props.children).toBe(
    "3 分钟前",
  );
  expect(screen.getByText("先收银")).toBeTruthy();
  expect(screen.getByText("缩到顶栏，收完下一单再弹")).toBeTruthy();
  expect(screen.getByText("按住 2 秒，确认已看到")).toBeTruthy();
  expect(screen.getByTestId("screen-message-receipt")).toHaveTextContent(
    "确认后告诉发送人：Amy 在 POS_1013_0256 看到了",
  );
  expect(
    screen.getByText("点空白处、按返回键都不会关掉这条消息"),
  ).toBeTruthy();
  // 只有一条时不显示「1 / N」。
  expect(screen.queryByTestId("screen-message-position")).toBeNull();
});

test("刚收完一单：卡片最上面显示已收金额、找零，并能打印小票；没收现金不显示找零", async () => {
  const onPrintReceipt = jest.fn(
    async (_orderGuid: string) => "completed" as const,
  );
  const sale = {
    locale: "zh" as const,
    onPrintReceipt,
    orderGuid: "order-1",
    summary: {
      paidCents: 4_780,
      tenderedCents: 5_000,
      changeCents: 220,
      methods: ["cash" as const],
    },
  };
  const card = (completedSale: typeof sale | null) => (
    <ScreenMessageCard
      ageMinutes={0}
      cashierName="Amy"
      completedSale={completedSale}
      deviceCode="POS_1013_0256"
      onConfirm={jest.fn()}
      onMinimize={jest.fn()}
      view={view()}
    />
  );
  const screen = await render(card(sale));

  expect(screen.getByTestId("screen-message-completed-paid")).toHaveTextContent(
    "$47.80",
  );
  expect(
    screen.getByTestId("screen-message-completed-change"),
  ).toHaveTextContent("$2.20");
  await act(async () => {
    fireEvent.press(screen.getByTestId("screen-message-completed-print"));
  });
  expect(onPrintReceipt).toHaveBeenCalledWith("order-1");
  expect(
    screen.getByTestId("screen-message-completed-print-status"),
  ).toHaveTextContent("小票打印完成。");
  // 和另外两个按钮一样不拿键盘焦点：扫码枪的回车不会触发打印。
  expect(
    screen.getByTestId("screen-message-completed-print").props.focusable,
  ).toBe(false);

  await screen.rerender(
    card({
      ...sale,
      summary: { ...sale.summary, tenderedCents: 0, changeCents: 0 },
    }),
  );
  expect(screen.queryByTestId("screen-message-completed-change")).toBeNull();

  await screen.rerender(card(null));
  expect(screen.queryByTestId("screen-message-completed-sale")).toBeNull();
});

test("只发给指定设备、没人登录、多条排队时的文字", async () => {
  const screen = await render(
    <ScreenMessageCard
      ageMinutes={0}
      cashierName={null}
      deviceCode="POS_1013_0256"
      onConfirm={jest.fn()}
      onMinimize={jest.fn()}
      view={view({ targetAllDevices: false }, { total: 3 })}
    />,
  );

  expect(screen.queryByTestId("screen-message-urgent")).toBeNull();
  expect(screen.getByTestId("screen-message-subtitle").props.children).toBe(
    "Sean（总部）发给这台收银设备",
  );
  expect(screen.getByTestId("screen-message-receipt")).toHaveTextContent(
    "确认后告诉发送人：POS_1013_0256 已看到",
  );
  expect(screen.getByTestId("screen-message-position").props.children).toBe(
    "1 / 3",
  );
  expect(screen.getByTestId("screen-message-age").props.children).toBe("刚刚");
});

test("英文文案齐全，设备编号不会被换成设备称呼", async () => {
  mockLanguage = "en";
  const screen = await render(
    <ScreenMessageCard
      ageMinutes={12}
      cashierName="Amy"
      deviceCode="POS_1013_0256"
      onConfirm={jest.fn()}
      onMinimize={jest.fn()}
      view={view({ isUrgent: true })}
    />,
  );

  expect(screen.getByText("Head office message")).toBeTruthy();
  expect(screen.getByText("Urgent")).toBeTruthy();
  expect(screen.getByTestId("screen-message-subtitle").props.children).toBe(
    "Sean（总部） sent this to every POS terminal in this store",
  );
  expect(screen.getByTestId("screen-message-age").props.children).toBe(
    "12 min ago",
  );
  expect(screen.getByText("Checkout first")).toBeTruthy();
  expect(screen.getByText("Hold 2 seconds to confirm you saw it")).toBeTruthy();
  expect(screen.getByTestId("screen-message-receipt")).toHaveTextContent(
    "The sender will be told: Amy saw it on POS_1013_0256",
  );
});

test("关不掉：点遮罩没有任何效果，卡片里没有输入框，可按的东西都不参与键盘焦点", async () => {
  const onConfirm = jest.fn();
  const onMinimize = jest.fn();
  const screen = await render(
    <ScreenMessageCard
      ageMinutes={3}
      cashierName="Amy"
      deviceCode="POS_1013_0256"
      onConfirm={onConfirm}
      onMinimize={onMinimize}
      view={view({ images: IMAGES })}
    />,
  );

  await act(async () => {
    fireEvent.press(screen.getByTestId("screen-message-scrim"));
  });
  expect(onConfirm).not.toHaveBeenCalled();
  expect(onMinimize).not.toHaveBeenCalled();
  expect(screen.getByTestId("screen-message-card")).toBeTruthy();

  // 渲染结果里没有任何输入框（宿主元素类型里找不到 TextInput）。
  expect(JSON.stringify(screen.toJSON())).not.toContain('"type":"TextInput"');
  for (const testID of [
    "screen-message-scrim",
    "screen-message-later",
    "screen-message-hold",
    "screen-message-thumbnail",
  ]) {
    expect(screen.getByTestId(testID).props.focusable).toBe(false);
  }
});

test("先收银：单击即收起；确认：单击无效，按住满 2 秒才触发", async () => {
  jest.useFakeTimers();
  const onConfirm = jest.fn();
  const onMinimize = jest.fn();
  const screen = await render(
    <ScreenMessageCard
      ageMinutes={3}
      cashierName="Amy"
      deviceCode="POS_1013_0256"
      onConfirm={onConfirm}
      onMinimize={onMinimize}
      view={view()}
    />,
  );

  const hold = screen.getByTestId("screen-message-hold");
  await act(async () => {
    fireEvent.press(hold);
  });
  expect(onConfirm).not.toHaveBeenCalled();

  await act(async () => {
    fireEvent(hold, "pressIn");
  });
  expect(screen.getByText("继续按住…")).toBeTruthy();
  await act(async () => {
    jest.advanceTimersByTime(SCREEN_MESSAGE_HOLD_MS);
  });
  expect(onConfirm).toHaveBeenCalledTimes(1);

  await act(async () => {
    fireEvent.press(screen.getByTestId("screen-message-later"));
  });
  expect(onMinimize).toHaveBeenCalledTimes(1);
});

test("确认请求在路上：两个按钮都按不动；网络不通时按钮下方给出提示", async () => {
  const onMinimize = jest.fn();
  const screen = await render(
    <ScreenMessageCard
      ageMinutes={3}
      cashierName="Amy"
      deviceCode="POS_1013_0256"
      onConfirm={jest.fn()}
      onMinimize={onMinimize}
      view={view({}, { ackStatus: "sending" })}
    />,
  );
  expect(screen.getByText("正在确认…")).toBeTruthy();
  await act(async () => {
    fireEvent.press(screen.getByTestId("screen-message-later"));
  });
  expect(onMinimize).not.toHaveBeenCalled();
  expect(screen.queryByTestId("screen-message-network-error")).toBeNull();

  await screen.rerender(
    <ScreenMessageCard
      ageMinutes={3}
      cashierName="Amy"
      deviceCode="POS_1013_0256"
      onConfirm={jest.fn()}
      onMinimize={onMinimize}
      view={view({}, { ackStatus: "network-error" })}
    />,
  );
  expect(
    screen.getByTestId("screen-message-network-error").props.children,
  ).toBe("网络不通，稍后再按一次");
  // 卡片还在，可以再按一次。
  expect(screen.getByText("按住 2 秒，确认已看到")).toBeTruthy();
});

test("图片：260×195 缩略图裁切填满，点图在同一浮层里看大图，可左右切换，关闭回到卡片", async () => {
  const screen = await render(
    <ScreenMessageCard
      ageMinutes={3}
      cashierName="Amy"
      deviceCode="POS_1013_0256"
      onConfirm={jest.fn()}
      onMinimize={jest.fn()}
      view={view({ images: IMAGES })}
    />,
  );

  const thumbnail = screen.getByTestId("screen-message-thumbnail");
  expect(StyleSheet.flatten(thumbnail.props.style)).toMatchObject({
    height: SCREEN_MESSAGE_THUMBNAIL_HEIGHT,
    width: SCREEN_MESSAGE_THUMBNAIL_WIDTH,
  });
  expect(SCREEN_MESSAGE_THUMBNAIL_WIDTH).toBe(260);
  expect(SCREEN_MESSAGE_THUMBNAIL_HEIGHT).toBe(195);
  const thumbnailImage = screen.getByTestId("screen-message-thumbnail-image");
  expect(thumbnailImage.props.resizeMode).toBe("cover");
  expect(thumbnailImage.props.source).toEqual({ uri: IMAGES[0]?.url });
  expect(screen.getByTestId("screen-message-zoom-hint").props.children).toBe(
    "点图放大 · 1 / 2",
  );

  await act(async () => {
    fireEvent.press(thumbnail);
  });
  // 大图盖在同一个浮层里，卡片暂时让位。
  expect(screen.getByTestId("screen-message-image-viewer")).toBeTruthy();
  expect(screen.queryByTestId("screen-message-card")).toBeNull();
  const large = screen.getByTestId("screen-message-viewer-image");
  expect(large.props.resizeMode).toBe("contain");
  expect(large.props.source).toEqual({ uri: IMAGES[0]?.url });
  expect(screen.getByTestId("screen-message-viewer-counter").props.children).toBe(
    "1 / 2",
  );
  for (const testID of [
    "screen-message-viewer-close",
    "screen-message-viewer-previous",
    "screen-message-viewer-next",
  ]) {
    expect(screen.getByTestId(testID).props.focusable).toBe(false);
  }

  await act(async () => {
    fireEvent.press(screen.getByTestId("screen-message-viewer-next"));
  });
  expect(screen.getByTestId("screen-message-viewer-image").props.source).toEqual({
    uri: IMAGES[1]?.url,
  });
  expect(screen.getByTestId("screen-message-viewer-counter").props.children).toBe(
    "2 / 2",
  );

  await act(async () => {
    fireEvent.press(screen.getByTestId("screen-message-viewer-close"));
  });
  expect(screen.queryByTestId("screen-message-image-viewer")).toBeNull();
  expect(screen.getByTestId("screen-message-card")).toBeTruthy();
  // 回到卡片后缩略图停在刚才看的那一张。
  expect(screen.getByTestId("screen-message-zoom-hint").props.children).toBe(
    "点图放大 · 2 / 2",
  );
});

test("图片下载失败：显示占位和「图片没下载下来」，不影响确认", async () => {
  jest.useFakeTimers();
  const onConfirm = jest.fn();
  const screen = await render(
    <ScreenMessageCard
      ageMinutes={3}
      cashierName="Amy"
      deviceCode="POS_1013_0256"
      onConfirm={onConfirm}
      onMinimize={jest.fn()}
      view={view({ images: [IMAGES[0]!] })}
    />,
  );
  expect(screen.getByTestId("screen-message-zoom-hint").props.children).toBe(
    "点图放大",
  );

  await act(async () => {
    fireEvent(screen.getByTestId("screen-message-thumbnail-image"), "error");
  });
  expect(screen.getByTestId("screen-message-thumbnail-failed")).toBeTruthy();
  expect(screen.getByText("图片没下载下来")).toBeTruthy();

  await act(async () => {
    fireEvent(screen.getByTestId("screen-message-hold"), "pressIn");
  });
  await act(async () => {
    jest.advanceTimersByTime(SCREEN_MESSAGE_HOLD_MS);
  });
  expect(onConfirm).toHaveBeenCalledTimes(1);
});

test("没有图片时不留图片区", async () => {
  const screen = await render(
    <ScreenMessageCard
      ageMinutes={3}
      cashierName="Amy"
      deviceCode="POS_1013_0256"
      onConfirm={jest.fn()}
      onMinimize={jest.fn()}
      view={view()}
    />,
  );
  expect(screen.queryByTestId("screen-message-thumbnail")).toBeNull();
  expect(screen.queryByTestId("screen-message-zoom-hint")).toBeNull();
});

test("消息条：盖在顶栏那一行（高 52，全宽），显示标签、发送人和时间、单行正文、图片数、多久没人确认、查看", async () => {
  const onExpand = jest.fn();
  const screen = await render(
    <ScreenMessageStrip
      ageMinutes={12}
      onExpand={onExpand}
      view={view(
        { body: "第一行\n第二行", images: IMAGES },
        { form: "strip" },
      )}
    />,
  );

  const strip = screen.getByTestId("screen-message-strip");
  expect(StyleSheet.flatten(strip.props.style)).toMatchObject({
    height: POS_TOP_BAR_HEIGHT,
    left: 0,
    position: "absolute",
    right: 0,
    top: 0,
  });
  expect(POS_TOP_BAR_HEIGHT).toBe(52);
  expect(strip.props.focusable).toBe(false);
  // 外层铺满全屏但不拦触摸，页面上的按钮照常可点。
  expect(screen.getByTestId("screen-message-strip-layer").props.pointerEvents).toBe(
    "box-none",
  );

  expect(screen.getByText("总部消息")).toBeTruthy();
  expect(screen.getByTestId("screen-message-strip-who").props.children).toBe(
    "Sean（总部） 14:05",
  );
  const body = screen.getByTestId("screen-message-strip-body");
  expect(body.props.children).toBe("第一行 第二行");
  expect(body.props.numberOfLines).toBe(1);
  expect(screen.getByTestId("screen-message-strip-meta").props.children).toBe(
    "2 张图 · 12 分钟没人确认",
  );
  expect(screen.getByText("查看")).toBeTruthy();

  await act(async () => {
    fireEvent.press(strip);
  });
  expect(onExpand).toHaveBeenCalledTimes(1);
});

test("消息条：没有图片时不显示图片数；英文按单复数显示", async () => {
  const screen = await render(
    <ScreenMessageStrip
      ageMinutes={0}
      onExpand={jest.fn()}
      view={view({}, { form: "strip" })}
    />,
  );
  expect(screen.getByTestId("screen-message-strip-meta").props.children).toBe(
    "刚收到，还没人确认",
  );

  mockLanguage = "en";
  await screen.rerender(
    <ScreenMessageStrip
      ageMinutes={5}
      onExpand={jest.fn()}
      view={view({ images: [IMAGES[0]!] }, { form: "strip" })}
    />,
  );
  expect(screen.getByTestId("screen-message-strip-meta").props.children).toBe(
    "1 photo · 5 min unconfirmed",
  );
});

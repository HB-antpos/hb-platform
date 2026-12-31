import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import { act, cleanup, fireEvent, render } from "@testing-library/react-native";

import { beginBalloonBookingEditing } from "./balloon-booking-editing";
import {
  BalloonBookingReminderHost,
  type BalloonBookingReminderHostProps,
} from "./balloon-booking-reminder-host";
import {
  createTestBalloonBookingService,
  testBooking,
} from "./balloon-booking-test-service";

import { SCREEN_MESSAGE_HOLD_MS } from "@/features/screen-messages/hold-to-confirm-button";
import { useFloatingBoardSlot } from "@/ui/shell/floating-board-slot";

// 悉尼时间 2027-01-02 14:33；57 分钟后是 3:30 PM。
const NOW = new Date("2027-01-02T03:33:00Z");
const MINUTE = 60_000;

let selling: boolean;
let playChime: jest.Mock<() => void>;
let base: Omit<BalloonBookingReminderHostProps, "service">;

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
  selling = false;
  playChime = jest.fn();
  base = {
    cashier: { name: "Mia" },
    completedSale: null,
    deviceCode: "POS_1042_0001",
    locale: "zh",
    playChime,
    readSelling: async () => selling,
  };
});

afterEach(async () => {
  await cleanup();
  jest.useRealTimers();
});

async function advance(ms: number) {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
}

async function press(element: Parameters<typeof fireEvent.press>[0]) {
  await act(async () => {
    fireEvent.press(element);
  });
}

async function hold(element: Parameters<typeof fireEvent.press>[0]) {
  await act(async () => {
    fireEvent(element, "pressIn");
  });
  await advance(SCREEN_MESSAGE_HOLD_MS);
}

test("没在收银：到点弹大卡片，写清是谁、几点取、充什么；按住 2 秒「已充好」后收起", async () => {
  const { service } = createTestBalloonBookingService([
    testBooking({ pickupAtMs: NOW.getTime() + 121 * MINUTE }),
  ]);
  const complete = jest.spyOn(service, "complete");
  const screen = await render(<BalloonBookingReminderHost {...base} service={service} />);
  await advance(0);
  expect(screen.queryByTestId("balloon-reminder-layer")).toBeNull();

  await advance(MINUTE);
  expect(screen.getByTestId("balloon-reminder-name")).toHaveTextContent("Sarah Chen");
  expect(screen.getByTestId("balloon-dialog-title")).toHaveTextContent(
    "充气预定 · 还有 2 小时",
  );
  expect(screen.getByText("0412 345 678")).toBeTruthy();
  // 只数要充气的；纸盘照样列出来，但不算进去。
  expect(screen.getByText("要充气 2 件")).toBeTruthy();
  expect(screen.getByText("PARTY PLATES")).toBeTruthy();
  expect(playChime).toHaveBeenCalledTimes(1);

  await hold(screen.getByTestId("balloon-reminder-done"));
  expect(complete).toHaveBeenCalledTimes(1);
  expect(screen.queryByTestId("balloon-reminder-layer")).toBeNull();
});

test("正在收银：只出提示条；刚收完就弹，顶部带金额、找零和打印小票；扫下一件又让出屏幕", async () => {
  selling = true;
  const { service } = createTestBalloonBookingService([testBooking()]);
  const screen = await render(<BalloonBookingReminderHost {...base} service={service} />);
  await advance(0);
  expect(screen.getByTestId("balloon-reminder-strip")).toBeTruthy();
  expect(screen.queryByTestId("balloon-reminder-card")).toBeNull();
  expect(playChime).toHaveBeenCalledTimes(1);
  await advance(10_000);
  expect(screen.queryByTestId("balloon-reminder-card")).toBeNull();
  expect(playChime).toHaveBeenCalledTimes(1);

  // 收完：readSelling 换了引用，马上重读，不等 3 秒。
  selling = false;
  const onPrintReceipt = jest.fn(async () => "printed" as const);
  const sold = {
    ...base,
    completedSale: {
      locale: "zh" as const,
      onPrintReceipt,
      orderGuid: "order-9",
      summary: { changeCents: 1150, paidCents: 850, tenderedCents: 2000 },
    } as unknown as NonNullable<BalloonBookingReminderHostProps["completedSale"]>,
    readSelling: async () => selling,
  };
  await screen.rerender(<BalloonBookingReminderHost {...sold} service={service} />);
  await advance(0);
  expect(screen.getByTestId("balloon-reminder-card")).toBeTruthy();
  expect(screen.getByTestId("screen-message-completed-paid")).toHaveTextContent("$8.50");
  expect(screen.getByTestId("screen-message-completed-change")).toHaveTextContent("$11.50");
  expect(playChime).toHaveBeenCalledTimes(2);

  selling = true;
  await advance(1_000);
  expect(screen.queryByTestId("balloon-reminder-card")).toBeNull();
  expect(screen.getByText("收完这单就弹窗")).toBeTruthy();
  selling = false;
  await advance(3_000);
  expect(screen.getByTestId("balloon-reminder-card")).toBeTruthy();
});

test("点「先收银」只收起这一台；提示条点开又回来；读不到收银状态时沿用上一次的", async () => {
  const { service } = createTestBalloonBookingService([testBooking()]);
  const readSelling = jest.fn(async () => selling);
  const screen = await render(
    <BalloonBookingReminderHost {...base} readSelling={readSelling} service={service} />,
  );
  await advance(0);
  await press(screen.getByTestId("balloon-reminder-checkout-first"));
  expect(screen.getByTestId("balloon-reminder-strip")).toBeTruthy();
  readSelling.mockRejectedValue(new Error("db"));
  await advance(5_000);
  expect(screen.getByTestId("balloon-reminder-strip")).toBeTruthy();
  await press(screen.getByTestId("balloon-reminder-strip"));
  expect(screen.getByTestId("balloon-reminder-card")).toBeTruthy();
  await advance(5_000);
  expect(screen.getByTestId("balloon-reminder-card")).toBeTruthy();
});

test("第一次就读不到收银状态：按正在收银处理，只出提示条", async () => {
  const { service } = createTestBalloonBookingService([testBooking()]);
  const screen = await render(
    <BalloonBookingReminderHost
      {...base}
      readSelling={async () => {
        throw new Error("db");
      }}
      service={service}
    />,
  );
  await advance(0);
  expect(screen.getByTestId("balloon-reminder-strip")).toBeTruthy();
});

test("正在登记预定：只出提示条；登记完马上弹", async () => {
  const { service } = createTestBalloonBookingService([testBooking()]);
  const end = beginBalloonBookingEditing();
  const screen = await render(<BalloonBookingReminderHost {...base} service={service} />);
  await advance(0);
  expect(screen.getByTestId("balloon-reminder-strip")).toBeTruthy();
  await act(async () => end());
  await advance(3_000);
  expect(screen.getByTestId("balloon-reminder-card")).toBeTruthy();
});

test("几个同时到点：按取货时间翻页；别的收银机处理掉一个，接着显示下一个", async () => {
  const { patch, service } = createTestBalloonBookingService([
    testBooking(),
    testBooking({
      bookingGuid: "booking-2",
      customerName: "Tom Lee",
      orderGuid: "order-2",
      pickupAtMs: NOW.getTime() - 10 * MINUTE,
    }),
  ]);
  const screen = await render(<BalloonBookingReminderHost {...base} service={service} />);
  await advance(0);
  // 已经过点的排最前，标题变成「已过」。
  expect(screen.getByTestId("balloon-reminder-name")).toHaveTextContent("Tom Lee");
  expect(screen.getByTestId("balloon-dialog-title")).toHaveTextContent(
    "充气预定 · 已过 10 分钟",
  );
  expect(screen.getByTestId("balloon-reminder-position")).toHaveTextContent("1 / 2");
  await press(screen.getByTestId("balloon-reminder-next"));
  expect(screen.getByTestId("balloon-reminder-name")).toHaveTextContent("Sarah Chen");
  await act(async () => patch("booking-1", { status: "Completed" }));
  await advance(0);
  expect(screen.getByTestId("balloon-reminder-name")).toHaveTextContent("Tom Lee");
  expect(screen.queryByTestId("balloon-reminder-position")).toBeNull();
});

test("延后到下一次提醒：全店的取货时间不变，弹窗收起，到时候再弹", async () => {
  const { service } = createTestBalloonBookingService([testBooking()]);
  const snooze = jest.spyOn(service, "snooze");
  const screen = await render(<BalloonBookingReminderHost {...base} service={service} />);
  await advance(0);
  await press(screen.getByTestId("balloon-reminder-snooze"));
  await press(screen.getByTestId("balloon-snooze-next"));
  // 57 分钟后取货，下一次是提前 30 分钟那次，也就是 27 分钟后。
  expect(snooze).toHaveBeenCalledWith(
    expect.objectContaining({ bookingGuid: "booking-1" }),
    NOW.getTime() + 27 * MINUTE,
  );
  await advance(1_000);
  expect(screen.queryByTestId("balloon-reminder-layer")).toBeNull();
  await advance(27 * MINUTE);
  expect(screen.getByTestId("balloon-reminder-card")).toBeTruthy();
  expect(playChime).toHaveBeenCalledTimes(2);
});

test("延后时间过了取货点的那一档不能选", async () => {
  const { service } = createTestBalloonBookingService([
    testBooking({ pickupAtMs: NOW.getTime() + 12 * MINUTE }),
  ]);
  const snooze = jest.spyOn(service, "snooze");
  const screen = await render(<BalloonBookingReminderHost {...base} service={service} />);
  await advance(0);
  await press(screen.getByTestId("balloon-reminder-snooze"));
  await press(screen.getByTestId("balloon-snooze-15"));
  expect(snooze).not.toHaveBeenCalled();
  await press(screen.getByTestId("balloon-snooze-10"));
  expect(snooze).toHaveBeenCalledTimes(1);
});

test("取消要先选原因；没人登录不能取消", async () => {
  const { service } = createTestBalloonBookingService([testBooking()]);
  const cancel = jest.spyOn(service, "cancel");
  const screen = await render(
    <BalloonBookingReminderHost {...base} cashier={null} service={service} />,
  );
  await advance(0);
  await press(screen.getByTestId("balloon-reminder-cancel"));
  await press(screen.getByTestId("balloon-cancel-reason-WrongEntry"));
  await press(screen.getByTestId("balloon-cancel-confirm"));
  expect(cancel).not.toHaveBeenCalled();
  expect(screen.getByTestId("balloon-dialog-error")).toHaveTextContent("要先登录收银员才能操作。");

  await screen.rerender(<BalloonBookingReminderHost {...base} service={service} />);
  await press(screen.getByTestId("balloon-cancel-confirm"));
  expect(cancel).toHaveBeenCalledWith(
    expect.objectContaining({ bookingGuid: "booking-1" }),
    "WrongEntry",
  );
  expect(screen.queryByTestId("balloon-reminder-layer")).toBeNull();
});

test("改了取货时间但没打印出来：提醒已经不到点了，面板仍留着让人再打一次", async () => {
  const print = jest
    .fn<ReturnType<typeof createTestBalloonBookingService>["service"]["print"]>()
    .mockResolvedValueOnce("failed")
    .mockResolvedValueOnce("printed");
  const { service } = createTestBalloonBookingService([testBooking()], { print });
  const reschedule = jest.spyOn(service, "reschedule");
  const screen = await render(<BalloonBookingReminderHost {...base} service={service} />);
  await advance(0);
  await press(screen.getByTestId("balloon-reminder-snooze"));
  await press(screen.getByTestId("balloon-snooze-reschedule"));
  // 时间没变之前不能确认。
  await press(screen.getByTestId("balloon-reschedule-confirm"));
  expect(reschedule).not.toHaveBeenCalled();
  await press(screen.getByTestId("pickup-hour-17"));
  await press(screen.getByTestId("balloon-reschedule-confirm"));
  expect(reschedule).toHaveBeenCalledWith(
    expect.objectContaining({ bookingGuid: "booking-1" }),
    NOW.getTime() + 177 * MINUTE,
  );
  await advance(2_000);
  expect(screen.getByTestId("balloon-dialog-title")).toHaveTextContent(
    "预定已登记，但没有打印出来",
  );
  await press(screen.getByTestId("balloon-dialog-print-again"));
  await advance(0);
  expect(print).toHaveBeenCalledTimes(2);
  expect(screen.queryByTestId("balloon-reminder-layer")).toBeNull();
});

test("延后面板开着时开始扫码：收成提示条；别的收银机处理掉：直接收起", async () => {
  const { patch, service } = createTestBalloonBookingService([testBooking()]);
  const screen = await render(<BalloonBookingReminderHost {...base} service={service} />);
  await advance(0);
  await press(screen.getByTestId("balloon-reminder-snooze"));
  selling = true;
  await advance(1_000);
  expect(screen.queryByTestId("balloon-snooze-dialog")).toBeNull();
  expect(screen.getByTestId("balloon-reminder-strip")).toBeTruthy();
  selling = false;
  await advance(3_000);
  // 弹回来的是提醒本身，不是上次开到一半的延后面板。
  expect(screen.getByTestId("balloon-reminder-card")).toBeTruthy();
  await press(screen.getByTestId("balloon-reminder-cancel"));
  await act(async () => patch("booking-1", { status: "Completed" }));
  await advance(0);
  expect(screen.queryByTestId("balloon-reminder-layer")).toBeNull();
});

test("收银屏消息的大卡片开着时不出现，关掉以后马上出来", async () => {
  function Message({ form }: Readonly<{ form: "card" | "none" }>) {
    useFloatingBoardSlot("message", form);
    return null;
  }
  const { service } = createTestBalloonBookingService([testBooking()]);
  const view = (form: "card" | "none") => (
    <>
      <Message form={form} />
      <BalloonBookingReminderHost {...base} service={service} />
    </>
  );
  const screen = await render(view("card"));
  await advance(2_000);
  expect(screen.queryByTestId("balloon-reminder-layer")).toBeNull();
  await screen.rerender(view("none"));
  expect(screen.getByTestId("balloon-reminder-card")).toBeTruthy();
});

test("别的收银机先处理了：顶栏说明是哪台处理的，点「知道了」收起", async () => {
  const { publish, service } = createTestBalloonBookingService();
  const screen = await render(<BalloonBookingReminderHost {...base} service={service} />);
  await act(async () =>
    publish({
      notice: {
        booking: testBooking({ updatedByDeviceCode: "POS_1042_0002" }),
        id: 1,
        kind: "conflict",
      },
    }),
  );
  expect(
    screen.getByText("「Sarah Chen」的预定已经由 POS_1042_0002 先处理了，这台的操作没有生效。"),
  ).toBeTruthy();
  await press(screen.getByTestId("balloon-notice-strip"));
  expect(screen.queryByTestId("balloon-reminder-layer")).toBeNull();
});

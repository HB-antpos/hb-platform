import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import { act, cleanup, fireEvent, render } from "@testing-library/react-native";

import { isBalloonBookingEditing } from "../balloon-booking-editing";
import type { BalloonBookingRuntimeService } from "../balloon-booking-runtime";
import {
  createTestBalloonBookingService,
  testBooking,
} from "../balloon-booking-test-service";
import type { BalloonBookingOrder } from "../balloon-booking-types";

import { BalloonBookingEntryButton } from "./balloon-booking-entry-button";
import { BalloonBookingListScreen } from "./balloon-booking-list-screen";
import { BalloonBookingOrderPickerScreen } from "./balloon-booking-order-picker-screen";
import { BalloonBookingRegisterScreen } from "./balloon-booking-register-screen";

import { SCREEN_MESSAGE_HOLD_MS } from "@/features/screen-messages/hold-to-confirm-button";

let mockScan: ((code: string) => void) | null = null;

jest.mock("@/ui/scanner/scanner-route-bridge", () => ({
  RouteHidScannerCapture: ({ onScan }: { onScan(code: string): void }) => {
    mockScan = onScan;
    return null;
  },
}));

// 顶栏要读当前语言。
jest.mock("react-i18next", () => ({
  useTranslation: () => ({
    i18n: { language: "zh", resolvedLanguage: "zh" },
    t: (key: string) => key,
  }),
}));

// 悉尼时间 2027-01-02 14:33。
const NOW = new Date("2027-01-02T03:33:00Z");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
  mockScan = null;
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

function order(change: Partial<BalloonBookingOrder> = {}): BalloonBookingOrder {
  return {
    items: testBooking().items,
    orderGuid: "order-1",
    orderNo: "8F2C41D7",
    soldAtMs: NOW.getTime() - 5 * MINUTE,
    totalCents: 1950,
    ...change,
  };
}

type Register = BalloonBookingRuntimeService["register"];
type Print = BalloonBookingRuntimeService["print"];

async function renderRegister(overrides: Partial<BalloonBookingRuntimeService>) {
  const onBack = jest.fn();
  const onDone = jest.fn();
  const { service } = createTestBalloonBookingService([], overrides);
  const screen = await render(
    <BalloonBookingRegisterScreen
      cashierName="Mia"
      locale="zh"
      onBack={onBack}
      onDone={onDone}
      order={order()}
      service={service}
    />,
  );
  /** 依次填完：今天 5 点零 7 分、姓名、电话。 */
  const fill = async () => {
    await press(screen.getByTestId("pickup-hour-17"));
    await press(screen.getByTestId("pickup-minute-other"));
    await press(screen.getByTestId("pickup-minute-pad-7"));
    await press(screen.getByTestId("pickup-minute-entry-ok"));
    await press(screen.getByTestId("balloon-register-next"));
    for (const key of ["T", "O", "M"]) {
      await press(screen.getByTestId(`balloon-key-${key}`));
    }
    await press(screen.getByTestId("balloon-register-next"));
    for (const digit of "0412345678") {
      await press(screen.getByTestId(`balloon-phone-pad-${digit}`));
    }
  };
  return { fill, onBack, onDone, screen };
}

test("登记：精确到分钟，填完姓名和电话才能确认；存好并打印后直接返回", async () => {
  const saved = testBooking();
  const register = jest
    .fn<Register>()
    .mockResolvedValue({ booking: saved, status: "saved", synced: true });
  const print = jest.fn<Print>().mockResolvedValue("printed");
  const { fill, onDone, screen } = await renderRegister({ print, register });
  expect(isBalloonBookingEditing()).toBe(true);
  await press(screen.getByTestId("balloon-register-confirm"));
  expect(register).not.toHaveBeenCalled();

  await fill();
  expect(screen.getByTestId("balloon-phone-value")).toHaveTextContent("0412 345 678|");
  await press(screen.getByTestId("balloon-register-next"));
  await press(screen.getByTestId("balloon-phrase-Pink ribbon"));
  await press(screen.getByTestId("balloon-register-confirm"));

  expect(register).toHaveBeenCalledWith({
    customerName: "Tom",
    customerPhone: "0412345678",
    note: "Pink ribbon",
    order: order(),
    // 悉尼 17:07。
    pickupAtMs: Date.parse("2027-01-02T06:07:00Z"),
  });
  expect(print).toHaveBeenCalledWith({
    booking: saved,
    reprint: false,
    soldAtMs: order().soldAtMs,
  });
  expect(onDone).toHaveBeenCalledWith(saved);
  await screen.unmount();
  expect(isBalloonBookingEditing()).toBe(false);
});

test("登记：没打印出来时留在页面说明，断网也说清楚；再打一次成功才返回", async () => {
  const saved = testBooking();
  const print = jest
    .fn<Print>()
    .mockResolvedValueOnce("failed")
    .mockResolvedValueOnce("printed");
  const { fill, onDone, screen } = await renderRegister({
    print,
    register: async () => ({ booking: saved, status: "saved", synced: false }),
  });
  await fill();
  await press(screen.getByTestId("balloon-register-confirm"));
  expect(screen.getByText("预定已登记，但没有打印出来")).toBeTruthy();
  expect(screen.getByText(/现在没连上服务器/u)).toBeTruthy();
  expect(onDone).not.toHaveBeenCalled();
  await press(screen.getByTestId("balloon-register-print-again"));
  expect(onDone).toHaveBeenCalledWith(saved);
});

test("登记：已经登记过、没登录、没存上，都留在原地说明原因，填的内容还在", async () => {
  const register = jest
    .fn<Register>()
    .mockResolvedValueOnce({ booking: testBooking(), status: "already-booked" })
    .mockResolvedValueOnce({ status: "cashier-required" })
    .mockRejectedValueOnce(new Error("disk"));
  const { fill, onDone, screen } = await renderRegister({ register });
  await fill();
  for (const text of [
    "这一单已经登记过了：今天 3:30 PM · Sarah Chen",
    "要先登录收银员才能操作。",
    "没有存上，请再试一次。",
  ]) {
    await press(screen.getByTestId("balloon-register-confirm"));
    expect(screen.getByTestId("balloon-register-error")).toHaveTextContent(text);
  }
  expect(screen.getByTestId("balloon-phone-value")).toHaveTextContent("0412 345 678|");
  expect(onDone).not.toHaveBeenCalled();
});

test("登记：填表拖太久、选的时间已经不到 30 分钟，回到选时间那一步", async () => {
  const register = jest.fn<Register>();
  const { fill, screen } = await renderRegister({ register });
  await fill();
  await advance(3 * HOUR);
  await press(screen.getByTestId("balloon-register-confirm"));
  expect(register).not.toHaveBeenCalled();
  expect(screen.getByTestId("balloon-register-error")).toHaveTextContent(
    "刚才选的时间已经不到 30 分钟了，请重新选。",
  );
  expect(screen.getByTestId("pickup-time-picker")).toBeTruthy();
});

test("选订单：点今天的订单或扫小票都行；已预定的点不了；找不到和断网分开说明", async () => {
  const onPick = jest.fn();
  const findOrderByReceiptCode = jest
    .fn<BalloonBookingRuntimeService["findOrderByReceiptCode"]>()
    .mockResolvedValueOnce({ status: "not-found" })
    .mockResolvedValueOnce({ status: "offline" })
    .mockResolvedValueOnce({ order: order(), status: "found" })
    .mockResolvedValueOnce({
      order: order({ orderGuid: "order-3", orderNo: "CC33DD44" }),
      status: "found",
    });
  const free = order({ orderGuid: "order-2", orderNo: "AA11BB22" });
  const { service } = createTestBalloonBookingService([testBooking()], {
    findOrderByReceiptCode,
    listTodayOrders: async () => [order(), free],
  });
  const screen = await render(
    <BalloonBookingOrderPickerScreen
      locale="zh"
      onBack={jest.fn()}
      onPick={onPick}
      service={service}
    />,
  );
  await advance(0);
  await press(screen.getByTestId("balloon-picker-order-8F2C41D7"));
  expect(onPick).not.toHaveBeenCalled();
  await press(screen.getByTestId("balloon-picker-order-AA11BB22"));
  expect(onPick).toHaveBeenCalledWith(free);

  for (const text of [
    "没找到这张小票。请确认是本店的小票，再扫一次。",
    "这台机器上没有这张单，又连不上服务器。请到收这一单的收银机上登记。",
    "这一单已经登记过了：今天 3:30 PM · Sarah Chen",
  ]) {
    await act(async () => mockScan?.("8F2C41D7"));
    expect(screen.getByTestId("balloon-picker-message")).toHaveTextContent(text);
  }
  expect(onPick).toHaveBeenCalledTimes(1);
  await act(async () => mockScan?.("CC33DD44"));
  expect(onPick).toHaveBeenLastCalledWith(
    expect.objectContaining({ orderGuid: "order-3" }),
  );
});

const offline: Partial<BalloonBookingRuntimeService> = {
  search: async () => {
    throw new Error("offline");
  },
};

const later = () =>
  testBooking({
    bookingGuid: "booking-2",
    customerName: "Emma Wilson",
    customerPhone: "0499000321",
    orderGuid: "order-2",
    orderNo: "AA11BB22",
    pickupAtMs: NOW.getTime() + 24 * HOUR,
  });

async function renderList(
  fixture: ReturnType<typeof createTestBalloonBookingService>,
  initialBookingGuid: string | null = null,
) {
  const props = { onBack: jest.fn(), onNew: jest.fn() };
  const screen = await render(
    <BalloonBookingListScreen
      {...props}
      initialBookingGuid={initialBookingGuid}
      locale="zh"
      service={fixture.service}
    />,
  );
  await advance(0);
  return { ...props, screen };
}

test("列表：以服务器查到的为准，按今天和以后分组；点一条看明细", async () => {
  const search = jest
    .fn<BalloonBookingRuntimeService["search"]>()
    .mockResolvedValue({
      bookings: [testBooking(), later()],
      hasMore: false,
      serverTimeMs: null,
    });
  const { onNew, screen } = await renderList(
    createTestBalloonBookingService([testBooking()], { search }),
  );
  expect(search).toHaveBeenCalledWith({ limit: 200, status: "Pending" });
  expect(screen.getByText("今天 1月2日 周六 · 1")).toBeTruthy();
  expect(screen.getByText("以后 · 1")).toBeTruthy();
  expect(screen.getByTestId("balloon-detail-name")).toHaveTextContent("Sarah Chen");
  expect(screen.getByText("8F2C41D7 · $19.50")).toBeTruthy();
  // 下一次提醒：3:30 PM 取货，提前 30 分钟。
  expect(screen.getByText("今天 3:00 PM")).toBeTruthy();

  await press(screen.getByTestId("balloon-list-row-AA11BB22"));
  expect(screen.getByTestId("balloon-detail-name")).toHaveTextContent("Emma Wilson");
  await press(screen.getByTestId("balloon-list-new"));
  expect(onNew).toHaveBeenCalledTimes(1);
});

test("列表：停止打字后才搜索；断网时说明只有本机的，点重试再查", async () => {
  const search = jest
    .fn<BalloonBookingRuntimeService["search"]>()
    .mockRejectedValue(new Error("offline"));
  const { screen } = await renderList(
    createTestBalloonBookingService([testBooking(), later()], { search }),
  );
  expect(screen.getByTestId("balloon-list-offline")).toBeTruthy();
  expect(screen.getByTestId("balloon-list-row-8F2C41D7")).toBeTruthy();

  await act(async () => {
    fireEvent.changeText(screen.getByTestId("balloon-list-search"), "emma");
  });
  await advance(200);
  expect(search).toHaveBeenCalledTimes(1);
  await advance(100);
  expect(search).toHaveBeenLastCalledWith({
    keyword: "emma",
    limit: 200,
    status: "Pending",
  });
  expect(screen.queryByTestId("balloon-list-row-8F2C41D7")).toBeNull();
  expect(screen.getByTestId("balloon-list-row-AA11BB22")).toBeTruthy();

  search.mockResolvedValue({ bookings: [], hasMore: false, serverTimeMs: null });
  await press(screen.getByTestId("balloon-list-retry"));
  await advance(300);
  expect(screen.queryByTestId("balloon-list-offline")).toBeNull();
  expect(screen.getByTestId("balloon-list-empty")).toHaveTextContent("没有找到。");
});

test("列表：服务器说没有，本机也没有没传的操作：以服务器为准", async () => {
  const { screen } = await renderList(
    createTestBalloonBookingService([testBooking(), later()], {
      search: async () => ({ bookings: [], hasMore: false, serverTimeMs: null }),
    }),
  );
  expect(screen.getByTestId("balloon-list-empty")).toBeTruthy();
});

test("列表：断网时按住 2 秒「已充好」也马上消失；在「已充好」里可以改回来", async () => {
  const { screen } = await renderList(
    createTestBalloonBookingService([testBooking(), later()], offline),
  );
  await act(async () => {
    fireEvent(screen.getByTestId("balloon-detail-done"), "pressIn");
  });
  await advance(SCREEN_MESSAGE_HOLD_MS);
  expect(screen.queryByTestId("balloon-list-row-8F2C41D7")).toBeNull();
  expect(screen.getByTestId("balloon-detail-name")).toHaveTextContent("Emma Wilson");

  await press(screen.getByTestId("balloon-list-tab-Completed"));
  await advance(0);
  await press(screen.getByTestId("balloon-detail-reopen"));
  expect(screen.getByTestId("balloon-list-empty")).toHaveTextContent(
    "最近没有已充好的预定。",
  );
});

test("列表：补打按补打记录，打不出来要说；取消和改时间打开面板时不让提醒弹出来盖住", async () => {
  const print = jest.fn<Print>().mockResolvedValue("skipped");
  const fixture = createTestBalloonBookingService([testBooking()], {
    ...offline,
    print,
  });
  const { screen } = await renderList(fixture);
  await press(screen.getByTestId("balloon-detail-reprint"));
  expect(print).toHaveBeenCalledWith(expect.objectContaining({ reprint: true }));
  expect(screen.getByTestId("balloon-detail-feedback")).toHaveTextContent(
    "没有打印：还没有选小票打印机。请先到设置里选择。",
  );

  await press(screen.getByTestId("balloon-detail-reschedule"));
  expect(screen.getByTestId("balloon-reschedule-dialog")).toBeTruthy();
  expect(isBalloonBookingEditing()).toBe(true);
  await press(screen.getByTestId("balloon-dialog-back"));
  expect(isBalloonBookingEditing()).toBe(false);

  await press(screen.getByTestId("balloon-detail-cancel"));
  await press(screen.getByTestId("balloon-cancel-reason-CustomerDeclined"));
  await press(screen.getByTestId("balloon-cancel-confirm"));
  expect(screen.queryByTestId("balloon-cancel-dialog")).toBeNull();
  expect(screen.getByTestId("balloon-list-empty")).toHaveTextContent("没有待充气的预定。");
});

test("从「查看预定」进来：打开它所在的标签并选中", async () => {
  const fixture = createTestBalloonBookingService(
    [testBooking(), { ...later(), status: "Completed" }],
    offline,
  );
  const { screen } = await renderList(fixture, "booking-2");
  expect(screen.getByTestId("balloon-detail-name")).toHaveTextContent("Emma Wilson");
  expect(screen.queryByTestId("balloon-list-row-8F2C41D7")).toBeNull();
});

test("特殊商品页入口：开关关着不出现；红点只数今天和以前没充的", async () => {
  const onPress = jest.fn();
  const fixture = createTestBalloonBookingService([
    testBooking(),
    later(),
    testBooking({ bookingGuid: "old", pickupAtMs: NOW.getTime() - 24 * HOUR }),
    testBooking({ bookingGuid: "done", status: "Completed" }),
  ]);
  const screen = await render(
    <BalloonBookingEntryButton locale="zh" onPress={onPress} service={fixture.service} />,
  );
  expect(screen.getByTestId("balloon-bookings-badge")).toHaveTextContent("2");
  await press(screen.getByTestId("special-products-balloon-bookings"));
  expect(onPress).toHaveBeenCalledTimes(1);
  await act(async () => fixture.setEnabled(false));
  expect(screen.queryByTestId("special-products-balloon-bookings")).toBeNull();
});

import { beforeEach, expect, jest, test } from "@jest/globals";
import {
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react-native";
import { Platform, StyleSheet } from "react-native";

import {
  REMOTE_HISTORY_VIEW_PERMISSION,
  REMOTE_HISTORY_REPRINT_PERMISSION,
  RemoteHistoryPresenter,
  type RemoteHistoryReprintPort,
} from "@hb/pos-domain/features/remote-history/remote-history-presenter";
import {
  REMOTE_HISTORY_LIST_WIDTH,
  RemoteHistoryScreen,
} from "./remote-history-screen";

import type { RemoteOrderHistoryPort } from "@hb/pos-domain/core/contracts/remote-history";

jest.mock("react-i18next", () => ({
  useTranslation: () => ({
    i18n: { language: "en", resolvedLanguage: "en" },
    // 页面外壳自带的顶栏会调用 t()，这里原样返回键名即可。
    t: (key: string) => key,
  }),
}));

jest.mock("@react-native-community/datetimepicker");

const port: RemoteOrderHistoryPort = {
  async list() {
    return [
      {
        orderGuid: "10000000-0000-4000-8000-000000000001",
        storeCode: "S1",
        deviceCode: "IPAD-1",
        cashierName: "Alice",
        soldAtIso: "2026-07-27T01:02:03.000Z",
        totalCents: 1234,
        discountCents: 34,
        actualAmountCents: 1200,
        lineCount: 1,
        paymentSummary: "Card",
        statusLabel: "Synced",
      },
    ];
  },
  async getDetails() {
    return {
      orderGuid: "10000000-0000-4000-8000-000000000001",
      storeCode: "S1",
      deviceCode: "IPAD-1",
      cashierName: "Alice",
      soldAtIso: "2026-07-27T01:02:03.000Z",
      totalCents: 1234,
      discountCents: 34,
      actualAmountCents: 1200,
      lines: [
        {
          orderLineGuid: "20000000-0000-4000-8000-000000000001",
          productCode: "P1",
          referenceCode: null,
          displayName: "Tea",
          lookupCode: "930001",
          itemNumber: "I1",
          quantity: "1",
          unitPriceCents: 1234,
          discountCents: 34,
          actualAmountCents: 1200,
          kind: "sale",
        },
      ],
      payments: [
        {
          paymentGuid: "30000000-0000-4000-8000-000000000001",
          method: "card",
          amountCents: 1200,
          displayReference: null,
          cardType: "VISA",
          maskedCardNumber: "**** 1234",
        },
      ],
    };
  },
};

beforeEach(() => {
  jest.clearAllMocks();
});

test("横屏列表与详情可读，且不渲染退款、取单或重打入口", async () => {
  const presenter = new RemoteHistoryPresenter({
    port,
    trustedStoreCode: "S1",
    currentDeviceCode: "IPAD-1",
    online: true,
    permissionCodes: [REMOTE_HISTORY_VIEW_PERMISSION],
    now: () => new Date("2026-07-27T05:00:00Z"),
  });
  const screen = await render(
    <RemoteHistoryScreen onBack={jest.fn()} presenter={presenter} />,
  );

  await waitFor(() => {
    expect(screen.getByText("Tea")).toBeTruthy();
  });
  expect(screen.getByText("VISA · **** 1234")).toBeTruthy();
  expect(screen.queryByTestId("remote-history-refund")).toBeNull();
  expect(screen.queryByTestId("remote-history-recall")).toBeNull();
  expect(screen.queryByTestId("remote-history-reprint")).toBeNull();
  expect(screen.getByTestId("remote-history-readonly-note")).toBeTruthy();
  const keyboardScroll = screen.getByTestId(
    "remote-history-filters-keyboard-scroll",
  );
  expect(keyboardScroll.props.automaticallyAdjustKeyboardInsets).toBe(true);
  expect(keyboardScroll.props.keyboardDismissMode).toBe("interactive");
  expect(keyboardScroll.props.keyboardShouldPersistTaps).toBe("handled");

  for (const testID of [
    "remote-history-back",
    "remote-history-refresh",
    "remote-history-quick-today",
    "remote-history-date-from",
    "remote-history-date-to",
    "remote-history-apply-filters",
  ]) {
    const style = StyleSheet.flatten(screen.getByTestId(testID).props.style);
    expect(style.minHeight).toBeGreaterThanOrEqual(56);
  }

  // 与本机历史同一套布局：左列表固定 420 宽、行高不低于 84，右详情占满。
  expect(
    StyleSheet.flatten(screen.getByTestId("remote-history-list-pane").props.style)
      .width,
  ).toBe(REMOTE_HISTORY_LIST_WIDTH);
  expect(
    StyleSheet.flatten(screen.getByTestId("remote-history-details").props.style),
  ).toEqual(expect.objectContaining({ flex: 1, minWidth: 0 }));
  expect(
    StyleSheet.flatten(
      screen.getByTestId(
        "remote-history-order-10000000-0000-4000-8000-000000000001",
      ).props.style,
    ).minHeight,
  ).toBeGreaterThanOrEqual(84);
  // 列表和详情头部都显示后端给的状态标签；刷卡付款显示付款方式 + 卡种卡号。
  expect(screen.getAllByText("Synced")).toHaveLength(2);
  expect(screen.getAllByText("Card").length).toBeGreaterThan(0);
  // 终端、搜索框没有可见标签，用途写在无障碍标签里。
  expect(
    screen.getByTestId("remote-history-device").props.accessibilityLabel,
  ).toBe("Terminal");
  expect(
    screen.getByTestId("remote-history-keyword").props.accessibilityLabel,
  ).toBe("Order or product");
});

test("筛选只提交日期、终端和关键词，可信门店仍由 presenter 固定", async () => {
  const presenter = new RemoteHistoryPresenter({
    port,
    trustedStoreCode: "S1",
    currentDeviceCode: "IPAD-1",
    online: true,
    permissionCodes: [REMOTE_HISTORY_VIEW_PERMISSION],
    now: () => new Date("2026-07-27T05:00:00Z"),
  });
  const setFilters = jest.spyOn(presenter, "setFilters");
  const screen = await render(<RemoteHistoryScreen presenter={presenter} />);
  await waitFor(() => expect(screen.getByTestId("remote-history-list")).toBeTruthy());

  await fireEvent.changeText(
    screen.getByTestId("remote-history-device"),
    "",
  );
  await fireEvent.changeText(
    screen.getByTestId("remote-history-keyword"),
    "930001",
  );
  await fireEvent.press(
    screen.getByTestId("remote-history-apply-filters"),
  );

  expect(setFilters).toHaveBeenLastCalledWith(
    expect.objectContaining({
      deviceCode: null,
      keyword: "930001",
    }),
  );
});

test("快捷日期范围按设备本地日历日取今天 / 昨天 / 近 7 天并立即查询（对齐 WPF #608）", async () => {
  jest.useFakeTimers({
    now: new Date(2026, 6, 27, 12, 0, 0),
    doNotFake: [
      "setTimeout", "clearTimeout", "setInterval", "clearInterval",
      "setImmediate", "clearImmediate", "queueMicrotask", "nextTick",
      "requestAnimationFrame", "cancelAnimationFrame", "performance",
    ],
  });
  try {
    const presenter = new RemoteHistoryPresenter({
      port,
      trustedStoreCode: "S1",
      currentDeviceCode: "IPAD-1",
      online: true,
      permissionCodes: [REMOTE_HISTORY_VIEW_PERMISSION],
      now: () => new Date(2026, 6, 27, 12, 0, 0),
    });
    const setFilters = jest.spyOn(presenter, "setFilters");
    const screen = await render(<RemoteHistoryScreen presenter={presenter} />);
    await waitFor(() => expect(screen.getByTestId("remote-history-list")).toBeTruthy());

    const startOf = (day: number) => new Date(2026, 6, day, 0, 0, 0, 0).toISOString();
    const endOf = (day: number) => new Date(2026, 6, day, 23, 59, 59, 999).toISOString();
    await fireEvent.press(screen.getByTestId("remote-history-quick-yesterday"));
    expect(setFilters).toHaveBeenLastCalledWith(
      expect.objectContaining({ soldFromIso: startOf(26), soldToIso: endOf(26) }),
    );
    await fireEvent.press(screen.getByTestId("remote-history-quick-last7days"));
    expect(setFilters).toHaveBeenLastCalledWith(
      expect.objectContaining({ soldFromIso: startOf(21), soldToIso: endOf(27) }),
    );
    await fireEvent.press(screen.getByTestId("remote-history-quick-today"));
    expect(setFilters).toHaveBeenLastCalledWith(
      expect.objectContaining({ soldFromIso: startOf(27), soldToIso: endOf(27) }),
    );
  } finally {
    jest.useRealTimers();
  }
});

test("日期只能通过弹层选择，并按本地自然日边界提交", async () => {
  const presenter = new RemoteHistoryPresenter({
    port,
    trustedStoreCode: "S1",
    currentDeviceCode: "IPAD-1",
    online: true,
    permissionCodes: [REMOTE_HISTORY_VIEW_PERMISSION],
    now: () => new Date("2026-07-27T05:00:00Z"),
  });
  const setFilters = jest.spyOn(presenter, "setFilters");
  const screen = await render(<RemoteHistoryScreen presenter={presenter} />);
  await screen.findByTestId("remote-history-list");

  expect(
    screen.getByTestId("remote-history-date-from").props.onChangeText,
  ).toBeUndefined();
  expect(
    screen.getByTestId("remote-history-date-to").props.onChangeText,
  ).toBeUndefined();

  await fireEvent.press(screen.getByTestId("remote-history-date-from"));
  await fireEvent(
    screen.getByTestId("remote-history-date-from-picker"),
    "change",
    { type: "set" },
    new Date(2026, 6, 26, 12),
  );
  await fireEvent.press(
    screen.getByTestId("remote-history-date-from-confirm"),
  );
  await fireEvent.press(screen.getByTestId("remote-history-date-to"));
  await fireEvent(
    screen.getByTestId("remote-history-date-to-picker"),
    "change",
    { type: "set" },
    new Date(2026, 6, 28, 12),
  );
  await fireEvent.press(
    screen.getByTestId("remote-history-date-to-confirm"),
  );
  await fireEvent.press(
    screen.getByTestId("remote-history-apply-filters"),
  );

  expect(setFilters).toHaveBeenLastCalledWith(
    expect.objectContaining({
      soldFromIso: new Date(2026, 6, 26, 0, 0, 0, 0).toISOString(),
      soldToIso: new Date(2026, 6, 28, 23, 59, 59, 999).toISOString(),
    }),
  );

  await fireEvent.press(screen.getByTestId("remote-history-date-from"));
  await fireEvent(
    screen.getByTestId("remote-history-date-from-picker"),
    "change",
    { type: "set" },
    new Date(2026, 6, 29, 12),
  );
  await fireEvent.press(
    screen.getByTestId("remote-history-date-from-confirm"),
  );
  setFilters.mockClear();
  await fireEvent.press(
    screen.getByTestId("remote-history-apply-filters"),
  );

  expect(setFilters).not.toHaveBeenCalled();
  expect(screen.getByTestId("remote-history-date-invalid")).toBeTruthy();
});

test("离线状态明确说明远程历史只在线可用", async () => {
  const presenter = new RemoteHistoryPresenter({
    port,
    trustedStoreCode: "S1",
    currentDeviceCode: "IPAD-1",
    online: false,
    permissionCodes: [REMOTE_HISTORY_VIEW_PERMISSION],
    now: () => new Date("2026-07-27T05:00:00Z"),
  });
  const screen = await render(<RemoteHistoryScreen presenter={presenter} />);

  await waitFor(() => {
    expect(screen.getByTestId("remote-history-offline")).toBeTruthy();
  });
  expect(screen.getByText(/online only/i)).toBeTruthy();
  // 离线时筛选条与刷新整体置灰，只读说明仍然常驻。
  for (const testID of [
    "remote-history-refresh",
    "remote-history-quick-today",
    "remote-history-date-from",
    "remote-history-date-to",
    "remote-history-apply-filters",
  ]) {
    expect(
      screen.getByTestId(testID).props.accessibilityState.disabled,
    ).toBe(true);
  }
  expect(screen.getByTestId("remote-history-device").props.editable).toBe(
    false,
  );
  expect(screen.getByTestId("remote-history-keyword").props.editable).toBe(
    false,
  );
  expect(screen.getByTestId("remote-history-readonly-note")).toBeTruthy();
});

test("普通完成订单可从可信详情进入既有退款流程，重打权限仍独立", async () => {
  const reprintPort: RemoteHistoryReprintPort = {
    canReprint: () => true,
    reprintExistingOrder: jest.fn(async () => undefined),
  };
  const presenter = new RemoteHistoryPresenter({
    port,
    reprintPort,
    trustedStoreCode: "S1",
    currentDeviceCode: "IPAD-1",
    online: true,
    permissionCodes: [
      REMOTE_HISTORY_VIEW_PERMISSION,
      REMOTE_HISTORY_REPRINT_PERMISSION,
    ],
    now: () => new Date("2026-07-27T05:00:00Z"),
  });
  const onRefund = jest.fn();
  const screen = await render(
    <RemoteHistoryScreen onRefund={onRefund} presenter={presenter} />,
  );

  const reprint = await screen.findByTestId("remote-history-reprint");
  // 「退款此订单」「重打小票」并排各占一半，高度不低于 64。
  for (const testID of ["remote-history-refund", "remote-history-reprint"]) {
    const style = StyleSheet.flatten(screen.getByTestId(testID).props.style);
    expect(style.flex).toBe(1);
    expect(style.minHeight).toBeGreaterThanOrEqual(64);
  }
  await fireEvent.press(reprint);

  expect(reprintPort.reprintExistingOrder).toHaveBeenCalledWith(
    "10000000-0000-4000-8000-000000000001",
  );
  await fireEvent.press(screen.getByTestId("remote-history-refund"));
  expect(onRefund).toHaveBeenCalledWith(
    "10000000-0000-4000-8000-000000000001",
  );
});

test("BLE 扫码关键字：填入关键字框并立即按当前日期范围与设备筛选，id 递增才再次筛选", async () => {
  const presenter = new RemoteHistoryPresenter({
    port,
    trustedStoreCode: "S1",
    currentDeviceCode: "IPAD-1",
    online: true,
    permissionCodes: [REMOTE_HISTORY_VIEW_PERMISSION],
    now: () => new Date("2026-07-27T05:00:00Z"),
  });
  const setFilters = jest.spyOn(presenter, "setFilters");
  const screen = await render(<RemoteHistoryScreen presenter={presenter} />);
  await waitFor(() => expect(screen.getByTestId("remote-history-list")).toBeTruthy());
  setFilters.mockClear();

  await screen.rerender(
    <RemoteHistoryScreen
      presenter={presenter}
      scannedKeyword={{ id: 1, value: "6E0F13AB" }}
    />,
  );
  expect(setFilters).toHaveBeenCalledTimes(1);
  expect(setFilters).toHaveBeenLastCalledWith(
    expect.objectContaining({ keyword: "6E0F13AB" }),
  );
  expect(screen.getByTestId("remote-history-keyword").props.value).toBe("6E0F13AB");

  // 重渲染（id 不变）不会重复筛选；同一个码再扫一次（id 递增）才再次筛选。
  setFilters.mockClear();
  await screen.rerender(
    <RemoteHistoryScreen
      presenter={presenter}
      scannedKeyword={{ id: 1, value: "6E0F13AB" }}
    />,
  );
  expect(setFilters).not.toHaveBeenCalled();
  await screen.rerender(
    <RemoteHistoryScreen
      presenter={presenter}
      scannedKeyword={{ id: 2, value: "6E0F13AB" }}
    />,
  );
  expect(setFilters).toHaveBeenCalledTimes(1);
});

test("安卓平板：终端与关键字筛选框各有键盘图标，键盘改当前对准的框，「应用筛选」键按键盘内容查询", async () => {
  const original = Platform.OS;
  Platform.OS = "android";
  try {
    const presenter = new RemoteHistoryPresenter({
      port,
      trustedStoreCode: "S1",
      currentDeviceCode: "IPAD-1",
      online: true,
      permissionCodes: [REMOTE_HISTORY_VIEW_PERMISSION],
      now: () => new Date("2026-07-27T05:00:00Z"),
    });
    const setFilters = jest.spyOn(presenter, "setFilters");
    const screen = await render(<RemoteHistoryScreen presenter={presenter} />);
    await waitFor(() => expect(screen.getByTestId("remote-history-list")).toBeTruthy());

    await fireEvent.press(screen.getByTestId("remote-history-keyword-keyboard"));
    expect(screen.getByTestId("remote-history-manual-keyboard-dock")).toBeTruthy();
    for (const key of ["9", "3", "0"]) {
      await fireEvent.press(screen.getByTestId(`remote-history-manual-keyboard-key-${key}`));
    }
    expect(screen.getByTestId("remote-history-keyword").props.value).toBe("930");

    // 切到终端框：键盘改的是终端而不是关键字。
    await fireEvent.press(screen.getByTestId("remote-history-device-keyboard"));
    await fireEvent.press(screen.getByTestId("remote-history-manual-keyboard-key-clear"));
    await fireEvent.press(screen.getByTestId("remote-history-manual-keyboard-key-A"));
    expect(screen.getByTestId("remote-history-device").props.value).toBe("A");
    expect(screen.getByTestId("remote-history-keyword").props.value).toBe("930");

    await fireEvent.press(screen.getByTestId("remote-history-manual-keyboard-key-search"));
    expect(screen.queryByTestId("remote-history-manual-keyboard-dock")).toBeNull();
    expect(setFilters).toHaveBeenLastCalledWith(
      expect.objectContaining({ deviceCode: "A", keyword: "930" }),
    );
  } finally {
    Platform.OS = original;
  }
});

test("订单详情的套装商品带子项货号，没分出来的说明原因，不是套装的照旧", async () => {
  const presenter = new RemoteHistoryPresenter({
    port: {
      ...port,
      async getDetails(...input: Parameters<typeof port.getDetails>) {
        const details = await port.getDetails(...input);
        const [line] = details!.lines;
        return {
          ...details!,
          lines: [
            {
              ...line!,
              orderLineGuid: "child",
              setSale: { kind: "child", itemNumber: "KI093120-02" },
            },
            { ...line!, orderLineGuid: "unknown", setSale: { kind: "unknown" } },
            { ...line!, orderLineGuid: "plain" },
          ],
        };
      },
    },
    trustedStoreCode: "S1",
    currentDeviceCode: "IPAD-1",
    online: true,
    permissionCodes: [REMOTE_HISTORY_VIEW_PERMISSION],
    now: () => new Date("2026-07-27T05:00:00Z"),
  });
  const screen = await render(<RemoteHistoryScreen presenter={presenter} />);

  const child = await screen.findByTestId("remote-history-line-child-set-sale");
  expect(within(child).getByText("Set item")).toBeTruthy();
  expect(within(child).getByText("KI093120-02")).toBeTruthy();
  expect(
    within(screen.getByTestId("remote-history-line-unknown-set-sale")).getByText(
      "Items share a barcode or a price",
    ),
  ).toBeTruthy();
  expect(screen.queryByTestId("remote-history-line-plain-set-sale")).toBeNull();
});

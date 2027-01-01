import { beforeEach, expect, jest, test } from "@jest/globals";
import {
  fireEvent,
  render,
  within,
} from "@testing-library/react-native";
import { Dimensions, Platform, StyleSheet } from "react-native";

import {
  localHistoryText,
  resolveLocalHistoryLocale,
} from "./local-history-copy";
import { LOCAL_HISTORY_KEYWORD_MAX_LENGTH } from "./local-history-domain";
import type {
  LocalHistoryDetailsState,
  LocalHistoryPresenterState,
  LocalHistoryReceiptPreviewState,
  LocalHistoryReprintState,
} from "./local-history-presenter";
import {
  LOCAL_HISTORY_LIST_WIDTH,
  LOCAL_HISTORY_MIN_TOUCH_TARGET,
  LocalHistoryScreen,
  LocalHistoryUnavailableScreen,
  localHistoryLayoutForWidth,
  type LocalHistoryScreenPresenter,
} from "./local-history-screen";

import { posColors } from "@/ui/theme";

let mockLanguage = "en";

jest.mock("react-i18next", () => ({
  useTranslation: () => ({
    i18n: {
      language: mockLanguage,
      resolvedLanguage: mockLanguage,
    },
    // 页面外壳自带的顶栏会调用 t()，这里原样返回键名即可。
    t: (key: string) => key,
  }),
}));

jest.mock("@react-native-community/datetimepicker");

const orderGuid = "10000000-0000-4000-8000-000000000042";
const anotherOrderGuid = "10000000-0000-4000-8000-000000000043";

const readyState = {
  kind: "ready",
  filters: {
    soldFromIso: "2026-07-26T14:00:00.000Z",
    soldToIso: "2026-07-27T13:59:59.999Z",
    keyword: null,
  },
  businessTimeZone: "Australia/Brisbane",
  rows: [
    {
      orderGuid,
      localSequence: 42,
      soldAtIso: "2026-07-27T01:02:03.000Z",
      cashierName: "Alice",
      state: "PendingSync",
      totalCents: 1_234,
      discountCents: 34,
      actualAmountCents: 1_200,
      lineCount: 1,
      paymentSummary: "Card",
    },
  ],
  selectedOrderGuid: orderGuid,
  details: {
    kind: "ready",
    orderGuid,
    value: {
      orderGuid,
      localSequence: 42,
      soldAtIso: "2026-07-27T01:02:03.000Z",
      cashierName: "Alice",
      state: "PendingSync",
      totalCents: 1_234,
      discountCents: 34,
      actualAmountCents: 1_200,
      lines: [
        {
          lineId: "line-1",
          productCode: "P1",
          itemNumber: "I1",
          lookupCode: "930001",
          displayName: "Tea",
          quantity: "1",
          unitPriceCents: 1_234,
          discountCents: 34,
          actualAmountCents: 1_200,
          kind: "sale",
        },
      ],
      tenders: [
        {
          method: "card",
          amountCents: 1_200,
        },
      ],
    },
  },
  receiptPreview: { kind: "idle" },
  reprint: { kind: "idle" },
  loadingMore: false,
  hasMore: true,
  nextCursor: 41,
  errorCode: null,
} as const satisfies LocalHistoryPresenterState;

const pageStateCases = [
  {
    kind: "idle",
    testID: "local-history-loading",
    message: "Loading local history…",
  },
  {
    kind: "loading",
    testID: "local-history-loading",
    message: "Loading local history…",
  },
  {
    kind: "empty",
    testID: "local-history-empty",
    message: "No local orders match these filters.",
  },
  {
    kind: "failed",
    testID: "local-history-failed",
    message: "Local history could not be loaded.",
  },
  {
    kind: "unauthorized",
    testID: "local-history-unauthorized",
    message: "You do not have permission to view local history.",
  },
] as const;

const detailsStateCases = [
  [
    { kind: "idle" },
    "Select an order to inspect its items and payments.",
  ],
  [
    { kind: "loading", orderGuid },
    "Loading local history…",
  ],
  [
    { kind: "not-found", orderGuid },
    "This local order is no longer available.",
  ],
  [
    {
      kind: "failed",
      orderGuid,
      errorCode: "local-history-details-failed",
    },
    "Order details could not be loaded.",
  ],
] as const satisfies readonly (
  readonly [LocalHistoryDetailsState, string]
)[];

const receiptPreviewStateCases = [
  [
    { kind: "loading", orderGuid },
    "Loading receipt preview…",
  ],
  [
    { kind: "not-found", orderGuid },
    "This receipt preview is no longer available.",
  ],
  [
    {
      kind: "failed",
      orderGuid,
      errorCode: "local-history-receipt-preview-failed",
    },
    "Receipt preview could not be loaded.",
  ],
] as const satisfies readonly (
  readonly [LocalHistoryReceiptPreviewState, string]
)[];

const reprintResultCases = [
  [
    { kind: "succeeded", orderGuid },
    "Reprint sent to the configured terminal printer.",
  ],
  [
    {
      kind: "failed",
      orderGuid,
      errorCode: "local-history-reprint-failed",
    },
    "Receipt reprint could not be completed. Order details are unchanged.",
  ],
] as const satisfies readonly (
  readonly [LocalHistoryReprintState, string]
)[];

function createPresenter(
  state: LocalHistoryPresenterState = readyState,
  canReprint = true,
) {
  return {
    capabilities: {
      refund: false as const,
      recall: false as const,
      reprint: canReprint,
    },
    getState: jest.fn(() => state),
    subscribe: jest.fn((_listener: () => void) => () => undefined),
    setFilters: jest.fn((_filters: LocalHistoryPresenterState["filters"]) => {
      return undefined;
    }),
    refresh: jest.fn(async () => undefined),
    selectOrder: jest.fn(async (_selectedOrderGuid: string) => undefined),
    loadMore: jest.fn(async () => undefined),
    reprintSelected: jest.fn(async () => undefined),
  } satisfies LocalHistoryScreenPresenter;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockLanguage = "en";
  Dimensions.set({
    window: { width: 1_024, height: 768, scale: 2, fontScale: 1 },
    screen: { width: 1_024, height: 768, scale: 2, fontScale: 1 },
  });
});

test("本机历史左列表右详情，展示商品、付款、金额，主要操作不低于 56pt", async () => {
  const presenter = createPresenter();
  const onBack = jest.fn();
  const screen = await render(
    <LocalHistoryScreen
      onBack={onBack}
      presenter={presenter}
    />,
  );

  expect(screen.getByTestId("local-history-list")).toBeTruthy();
  expect(screen.getByTestId("local-history-details")).toBeTruthy();
  const keyboardScroll = screen.getByTestId(
    "local-history-filters-keyboard-scroll",
  );
  expect(keyboardScroll.props.automaticallyAdjustKeyboardInsets).toBe(true);
  expect(keyboardScroll.props.keyboardDismissMode).toBe("interactive");
  expect(keyboardScroll.props.keyboardShouldPersistTaps).toBe("handled");
  expect(screen.getByText("Tea")).toBeTruthy();
  expect(screen.getAllByText("Card").length).toBeGreaterThan(0);
  expect(screen.getAllByText("Pending sync").length).toBeGreaterThan(0);
  const order = screen.getByTestId(`local-history-order-${orderGuid}`);
  for (const expected of [
    "Local #42",
    "Alice",
    "Card",
    "Pending sync",
    "2026",
  ]) {
    expect(order.props.accessibilityLabel).toContain(expected);
  }
  // 同步状态用状态标签显示：待同步是黄底深黄字。
  expect(
    StyleSheet.flatten(screen.getAllByText("Pending sync")[0]?.props.style)
      .color,
  ).toBe(posColors.yellowInk);
  expect(
    StyleSheet.flatten(screen.getByTestId("local-history-workspace").props.style),
  ).toEqual(
    expect.objectContaining({
      flexDirection: "row",
      gap: 12,
      padding: 12,
    }),
  );
  // 左列表固定 420 宽，右详情占满剩余宽度。
  expect(
    StyleSheet.flatten(screen.getByTestId("local-history-list-pane").props.style)
      .width,
  ).toBe(LOCAL_HISTORY_LIST_WIDTH);
  expect(
    StyleSheet.flatten(screen.getByTestId("local-history-details").props.style),
  ).toEqual(expect.objectContaining({ flex: 1, minWidth: 0 }));
  // 列表行高不低于 84，整行可点。
  expect(
    StyleSheet.flatten(order.props.style).minHeight,
  ).toBeGreaterThanOrEqual(84);

  await fireEvent.press(screen.getByTestId("local-history-back"));
  await fireEvent.press(screen.getByTestId("local-history-refresh"));
  await fireEvent.press(screen.getByTestId("local-history-reprint"));

  expect(onBack).toHaveBeenCalledTimes(1);
  expect(presenter.refresh).toHaveBeenCalled();
  expect(presenter.reprintSelected).toHaveBeenCalledTimes(1);

  for (const testID of [
    "local-history-back",
    "local-history-refresh",
    "local-history-quick-today",
    "local-history-quick-yesterday",
    "local-history-quick-last7days",
    "local-history-date-from",
    "local-history-date-to",
    "local-history-apply-filters",
    "local-history-load-more",
    "local-history-reprint",
  ]) {
    const style = StyleSheet.flatten(screen.getByTestId(testID).props.style);
    expect(style.minHeight).toBeGreaterThanOrEqual(56);
  }
  // 「重打小票」固定在详情底部，宽 230。
  expect(
    StyleSheet.flatten(screen.getByTestId("local-history-reprint").props.style)
      .width,
  ).toBe(230);
});

test("筛选条一行排完：快捷范围高亮当前日期范围，搜索框留在键盘感知容器内", async () => {
  // 只伪造 Date：2026-07-27T05:00Z = 布里斯班 07-27 15:00，筛选默认就是“今天”。
  jest.useFakeTimers({
    now: new Date("2026-07-27T05:00:00.000Z"),
    doNotFake: [
      "setTimeout", "clearTimeout", "setInterval", "clearInterval",
      "setImmediate", "clearImmediate", "queueMicrotask", "nextTick",
      "requestAnimationFrame", "cancelAnimationFrame", "performance",
    ],
  });
  try {
    const screen = await render(
      <LocalHistoryScreen presenter={createPresenter()} />,
    );
    const filters = screen.getByTestId("local-history-filters-keyboard-scroll");

    expect(
      StyleSheet.flatten(filters.props.contentContainerStyle),
    ).toEqual(expect.objectContaining({ flexDirection: "row" }));
    expect(
      screen.getByTestId("local-history-quick-today").props.accessibilityState
        .selected,
    ).toBe(true);
    expect(
      screen.getByTestId("local-history-quick-yesterday").props
        .accessibilityState.selected,
    ).toBe(false);

    await fireEvent.press(screen.getByTestId("local-history-quick-yesterday"));
    expect(
      screen.getByTestId("local-history-quick-yesterday").props
        .accessibilityState.selected,
    ).toBe(true);
    expect(
      screen.getByTestId("local-history-quick-today").props.accessibilityState
        .selected,
    ).toBe(false);

    // 搜索框没有可见标签，靠无障碍标签说明用途。
    expect(
      screen.getByTestId("local-history-keyword").props.accessibilityLabel,
    ).toBe("Order or product");
    expect(screen.getByText("to")).toBeTruthy();
  } finally {
    jest.useRealTimers();
  }
});

test("1366×1024 横屏保持双栏，两个页签是整宽分段按钮（高 56）", async () => {
  Dimensions.set({
    window: { width: 1_366, height: 1_024, scale: 2, fontScale: 1 },
    screen: { width: 1_366, height: 1_024, scale: 2, fontScale: 1 },
  });
  const screen = await render(
    <LocalHistoryScreen presenter={createPresenter()} />,
  );

  expect(screen.getByTestId("local-history-list")).toBeTruthy();
  expect(screen.getByTestId("local-history-details")).toBeTruthy();
  for (const testID of [
    "local-history-details-tab",
    "local-history-receipt-preview-tab",
  ]) {
    const tab = screen.getByTestId(testID);
    const style = StyleSheet.flatten(tab.props.style);
    expect(style.minHeight).toBeGreaterThanOrEqual(56);
    // 两段平分整宽。
    expect(style.flex).toBe(1);
    expect(tab.props.accessibilityRole).toBe("radio");
  }
});

test("日期与订单或商品关键字按 presenter 业务时区边界提交", async () => {
  const presenter = createPresenter();
  const screen = await render(
    <LocalHistoryScreen presenter={presenter} />,
  );

  await fireEvent.changeText(
    screen.getByTestId("local-history-keyword"),
    "  930001  ",
  );
  await fireEvent.press(screen.getByTestId("local-history-date-from"));
  await fireEvent(
    screen.getByTestId("local-history-date-from-picker"),
    "change",
    { type: "set" },
    new Date(2026, 6, 26, 12),
  );
  await fireEvent.press(
    screen.getByTestId("local-history-date-from-confirm"),
  );
  await fireEvent.press(screen.getByTestId("local-history-date-to"));
  await fireEvent(
    screen.getByTestId("local-history-date-to-picker"),
    "change",
    { type: "set" },
    new Date(2026, 6, 28, 12),
  );
  await fireEvent.press(
    screen.getByTestId("local-history-date-to-confirm"),
  );
  await fireEvent.press(
    screen.getByTestId("local-history-apply-filters"),
  );

  expect(presenter.setFilters).toHaveBeenLastCalledWith({
    soldFromIso: "2026-07-25T14:00:00.000Z",
    soldToIso: "2026-07-28T13:59:59.999Z",
    keyword: "930001",
  });

  await fireEvent.press(screen.getByTestId("local-history-date-from"));
  await fireEvent(
    screen.getByTestId("local-history-date-from-picker"),
    "change",
    { type: "set" },
    new Date(2026, 6, 29, 12),
  );
  await fireEvent.press(
    screen.getByTestId("local-history-date-from-confirm"),
  );
  presenter.setFilters.mockClear();
  await fireEvent.press(
    screen.getByTestId("local-history-apply-filters"),
  );

  expect(presenter.setFilters).not.toHaveBeenCalled();
  expect(screen.getByTestId("local-history-date-invalid")).toBeTruthy();
});

test("快捷日期范围按分店营业时区取今天 / 昨天 / 近 7 天并立即查询（对齐 WPF #608）", async () => {
  // 只伪造 Date：2026-07-27T05:00Z = 布里斯班 07-27 15:00。
  jest.useFakeTimers({
    now: new Date("2026-07-27T05:00:00.000Z"),
    doNotFake: [
      "setTimeout", "clearTimeout", "setInterval", "clearInterval",
      "setImmediate", "clearImmediate", "queueMicrotask", "nextTick",
      "requestAnimationFrame", "cancelAnimationFrame", "performance",
    ],
  });
  try {
    const presenter = createPresenter();
    const screen = await render(<LocalHistoryScreen presenter={presenter} />);

    await fireEvent.press(screen.getByTestId("local-history-quick-today"));
    expect(presenter.setFilters).toHaveBeenLastCalledWith(
      expect.objectContaining({
        soldFromIso: "2026-07-26T14:00:00.000Z",
        soldToIso: "2026-07-27T13:59:59.999Z",
      }),
    );
    await fireEvent.press(screen.getByTestId("local-history-quick-yesterday"));
    expect(presenter.setFilters).toHaveBeenLastCalledWith(
      expect.objectContaining({
        soldFromIso: "2026-07-25T14:00:00.000Z",
        soldToIso: "2026-07-26T13:59:59.999Z",
      }),
    );
    await fireEvent.press(screen.getByTestId("local-history-quick-last7days"));
    expect(presenter.setFilters).toHaveBeenLastCalledWith(
      expect.objectContaining({
        soldFromIso: "2026-07-20T14:00:00.000Z",
        soldToIso: "2026-07-27T13:59:59.999Z",
      }),
    );
    expect(presenter.refresh).toHaveBeenCalled();
  } finally {
    jest.useRealTimers();
  }
});

test("关键词限制为查询边界长度，筛选同步拒绝时页面受控提示", async () => {
  const presenter = createPresenter();
  presenter.setFilters.mockImplementation(() => {
    throw new TypeError("invalid local history filters");
  });
  const screen = await render(
    <LocalHistoryScreen presenter={presenter} />,
  );
  const input = screen.getByTestId("local-history-keyword");

  expect(input.props.maxLength).toBe(LOCAL_HISTORY_KEYWORD_MAX_LENGTH);
  await fireEvent.changeText(
    input,
    "x".repeat(LOCAL_HISTORY_KEYWORD_MAX_LENGTH + 1),
  );
  await fireEvent.press(
    screen.getByTestId("local-history-apply-filters"),
  );

  expect(screen.getByTestId("local-history-query-invalid")).toBeTruthy();
});

test("订单列表和详情时间统一使用门店业务时区", async () => {
  const soldAtIso = "2026-07-27T01:02:03.000Z";
  const businessTimeZone = "Pacific/Honolulu";
  const state = {
    ...readyState,
    businessTimeZone,
    rows: [{ ...readyState.rows[0], soldAtIso }],
    details: {
      ...readyState.details,
      value: { ...readyState.details.value, soldAtIso },
    },
  } as const satisfies LocalHistoryPresenterState;
  const screen = await render(
    <LocalHistoryScreen presenter={createPresenter(state)} />,
  );
  const expected = new Intl.DateTimeFormat("en-AU", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: businessTimeZone,
  }).format(new Date(soldAtIso));

  expect(
    screen.getByTestId(`local-history-order-${orderGuid}`).props
      .accessibilityLabel,
  ).toContain(expected);
  expect(screen.getAllByText(new RegExp(expected, "u")).length).toBeGreaterThan(
    0,
  );
});

test("选择订单与加载更多只调用 presenter 的窄接口", async () => {
  const presenter = createPresenter();
  const screen = await render(
    <LocalHistoryScreen presenter={presenter} />,
  );

  await fireEvent.press(
    screen.getByTestId(`local-history-order-${orderGuid}`),
  );
  await fireEvent.press(screen.getByTestId("local-history-load-more"));

  expect(presenter.selectOrder).toHaveBeenCalledWith(orderGuid);
  expect(presenter.loadMore).toHaveBeenCalledTimes(1);
});

test("右栏默认显示订单详情，切换小票预览后选择另一单仍保留预览和重打门禁", async () => {
  let state = {
    ...readyState,
    rows: [
      ...readyState.rows,
      {
        ...readyState.rows[0],
        orderGuid: anotherOrderGuid,
        localSequence: 43,
      },
    ],
    receiptPreview: {
      kind: "ready",
      orderGuid,
      document: {
        paper: "58mm",
        lines: [
          { kind: "text", text: "HOT BARGAIN", align: "center", bold: true },
          { kind: "separator", text: "--------------------------------", align: "left", bold: false },
          { kind: "barcode", value: "HB-ORDER-42" },
          { kind: "qr", value: orderGuid },
        ],
      },
    },
  } as LocalHistoryPresenterState;
  const listeners = new Set<() => void>();
  const presenter = {
    ...createPresenter(),
    getState: jest.fn(() => state),
    subscribe: jest.fn((listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }),
    selectOrder: jest.fn(async (nextOrderGuid: string) => {
      state = {
        ...state,
        selectedOrderGuid: nextOrderGuid,
        receiptPreview: { kind: "loading", orderGuid: nextOrderGuid },
      };
      listeners.forEach((listener) => listener());
    }),
  } satisfies LocalHistoryScreenPresenter;
  const screen = await render(
    <LocalHistoryScreen presenter={presenter} />,
  );

  // 页签是分段按钮（radio），选中态用 checked 表达。
  expect(
    screen.getByTestId("local-history-details-tab").props
      .accessibilityState.checked,
  ).toBe(true);
  expect(screen.queryByTestId("local-history-receipt-paper")).toBeNull();

  const previewTab = screen.getByTestId("local-history-receipt-preview-tab");
  expect(
    StyleSheet.flatten(previewTab.props.style).minHeight,
  ).toBeGreaterThanOrEqual(LOCAL_HISTORY_MIN_TOUCH_TARGET);
  await fireEvent.press(previewTab);

  expect(
    screen.getByTestId("local-history-receipt-paper"),
  ).toBeTruthy();
  expect(screen.getByText("HOT BARGAIN")).toBeTruthy();
  expect(
    screen.getByTestId("local-history-receipt-barcode-2").props
      .accessibilityLabel,
  ).toContain("HB-ORDER-42");
  expect(screen.getByTestId("local-history-reprint")).toBeTruthy();

  await fireEvent.press(
    screen.getByTestId(`local-history-order-${anotherOrderGuid}`),
  );

  expect(presenter.selectOrder).toHaveBeenCalledWith(anotherOrderGuid);
  expect(
    screen.getByTestId("local-history-receipt-preview-tab").props
      .accessibilityState.checked,
  ).toBe(true);
  expect(screen.getByText("Loading receipt preview…")).toBeTruthy();
  expect(screen.getByTestId("local-history-reprint")).toBeTruthy();
});

test("目标横屏与较窄视口均保持双栏，窄视口压缩间距和筛选字段", async () => {
  expect(localHistoryLayoutForWidth(1_366)).toEqual({
    compact: false,
    workspaceGap: 12,
    workspacePadding: 12,
    filterWidth: 166,
    listWidth: LOCAL_HISTORY_LIST_WIDTH,
  });
  // 1024 宽时日期框收窄一档，筛选条仍能一行排完。
  expect(localHistoryLayoutForWidth(1_024)).toEqual({
    compact: false,
    workspaceGap: 12,
    workspacePadding: 12,
    filterWidth: 150,
    listWidth: LOCAL_HISTORY_LIST_WIDTH,
  });
  expect(localHistoryLayoutForWidth(760)).toEqual({
    compact: true,
    workspaceGap: 8,
    workspacePadding: 8,
    filterWidth: 142,
    listWidth: null,
  });

  Dimensions.set({
    window: { width: 760, height: 540, scale: 2, fontScale: 1 },
    screen: { width: 760, height: 540, scale: 2, fontScale: 1 },
  });
  const presenter = createPresenter();
  const screen = await render(
    <LocalHistoryScreen presenter={presenter} />,
  );
  expect(
    StyleSheet.flatten(screen.getByTestId("local-history-workspace").props.style),
  ).toEqual(
    expect.objectContaining({
      flexDirection: "row",
      gap: 8,
      padding: 8,
    }),
  );
  // 紧凑模式不再固定列表宽度，两栏按比例分并允许收窄。
  const listPaneStyle = StyleSheet.flatten(
    screen.getByTestId("local-history-list-pane").props.style,
  );
  expect(listPaneStyle.minWidth).toBe(0);
  expect(listPaneStyle.width).toBeUndefined();
  expect(
    StyleSheet.flatten(screen.getByTestId("local-history-details").props.style)
      .minWidth,
  ).toBe(0);
});

test.each(pageStateCases)(
  "页面状态 $kind 显示明确提示",
  async ({ kind, message, testID }) => {
    const presenter = createPresenter({
      ...readyState,
      kind,
      rows: [],
      selectedOrderGuid: null,
      details: { kind: "idle" },
      reprint: { kind: "idle" },
      loadingMore: false,
      hasMore: false,
      nextCursor: null,
      errorCode:
        kind === "failed" ? "local-history-load-failed" : null,
    });
    const screen = await render(
      <LocalHistoryScreen presenter={presenter} />,
    );

    expect(screen.getByTestId(testID)).toBeTruthy();
    expect(screen.getByText(message)).toBeTruthy();
  },
);

test.each(detailsStateCases)(
  "详情状态 %j 显示明确提示",
  async (details, message) => {
    const presenter = createPresenter({
      ...readyState,
      details,
    });
    const screen = await render(
      <LocalHistoryScreen presenter={presenter} />,
    );

    expect(screen.getByText(message)).toBeTruthy();
  },
);

test.each(receiptPreviewStateCases)(
  "小票预览状态 %j 不改变订单详情",
  async (receiptPreview, message) => {
    const screen = await render(
      <LocalHistoryScreen
        presenter={createPresenter({ ...readyState, receiptPreview })}
      />,
    );

    await fireEvent.press(
      screen.getByTestId("local-history-receipt-preview-tab"),
    );
    expect(screen.getByText(message)).toBeTruthy();

    await fireEvent.press(screen.getByTestId("local-history-details-tab"));
    expect(screen.getByText("Tea")).toBeTruthy();
  },
);

test("分页加载中禁用按钮，无后续页时移除 footer", async () => {
  const loadingPresenter = createPresenter({
    ...readyState,
    loadingMore: true,
  });
  const loadingScreen = await render(
    <LocalHistoryScreen presenter={loadingPresenter} />,
  );
  const loadMore = loadingScreen.getByTestId("local-history-load-more");

  expect(loadMore.props.accessibilityState.disabled).toBe(true);
  expect(loadingScreen.getByText("Loading…")).toBeTruthy();
  await fireEvent.press(loadMore);
  expect(loadingPresenter.loadMore).not.toHaveBeenCalled();
  await loadingScreen.unmount();

  const completePresenter = createPresenter({
    ...readyState,
    hasMore: false,
    nextCursor: null,
  });
  const completeScreen = await render(
    <LocalHistoryScreen presenter={completePresenter} />,
  );
  expect(
    completeScreen.queryByTestId("local-history-load-more"),
  ).toBeNull();
});

test("重打提交中禁用按钮，并渲染成功或失败结果", async () => {
  const submittingPresenter = createPresenter({
    ...readyState,
    reprint: { kind: "submitting", orderGuid },
  });
  const submittingScreen = await render(
    <LocalHistoryScreen presenter={submittingPresenter} />,
  );
  const reprint = submittingScreen.getByTestId("local-history-reprint");

  expect(reprint.props.accessibilityState.disabled).toBe(true);
  expect(submittingScreen.getByText("Reprinting…")).toBeTruthy();
  await fireEvent.press(reprint);
  expect(submittingPresenter.reprintSelected).not.toHaveBeenCalled();
  await submittingScreen.unmount();

  for (const [reprintState, message] of reprintResultCases) {
    const presenter = createPresenter({
      ...readyState,
      reprint: reprintState,
    });
    const screen = await render(
      <LocalHistoryScreen presenter={presenter} />,
    );
    expect(screen.getByText(message)).toBeTruthy();
    await screen.unmount();
  }
});

test("无重打能力时隐藏重打入口", async () => {
  const presenter = createPresenter(readyState, false);
  const screen = await render(
    <LocalHistoryScreen presenter={presenter} />,
  );

  expect(screen.queryByTestId("local-history-reprint")).toBeNull();
});

test("runtime 未接线时显示受控不可用页并提供 44pt 返回", async () => {
  const onBack = jest.fn();
  const screen = await render(
    <LocalHistoryUnavailableScreen onBack={onBack} />,
  );

  expect(screen.getByTestId("local-history-unavailable")).toBeTruthy();
  const back = screen.getByTestId("local-history-unavailable-back");
  expect(
    StyleSheet.flatten(back.props.style).minHeight,
  ).toBeGreaterThanOrEqual(LOCAL_HISTORY_MIN_TOUCH_TARGET);

  await fireEvent.press(back);
  expect(onBack).toHaveBeenCalledTimes(1);
});

test("中英文文案跟随 locale，不在同一页面混排", () => {
  expect(resolveLocalHistoryLocale("zh-CN")).toBe("zh");
  expect(resolveLocalHistoryLocale("en-AU")).toBe("en");
  expect(localHistoryText("zh", "title")).toBe("本机销售历史");
  expect(localHistoryText("en", "title")).toBe("Local sales history");
});

test("中文页面本地化付款摘要与订单状态", async () => {
  mockLanguage = "zh";
  const presenter = createPresenter({
    ...readyState,
    rows: [
      {
        ...readyState.rows[0],
        paymentSummary: "Cash, Card",
      },
    ],
  });
  const screen = await render(
    <LocalHistoryScreen presenter={presenter} />,
  );

  expect(screen.getByText("本机销售历史")).toBeTruthy();
  expect(screen.getByText("现金、银行卡")).toBeTruthy();
  expect(screen.getAllByText("待同步").length).toBeGreaterThan(0);
  expect(screen.queryByText("Cash, Card")).toBeNull();
  const order = screen.getByTestId(`local-history-order-${orderGuid}`);
  expect(order.props.accessibilityLabel).toContain("本机 #42");
  expect(order.props.accessibilityLabel).toContain("现金、银行卡");
  expect(order.props.accessibilityLabel).toContain("待同步");
});

test("BLE 扫码关键字：填入关键字框并立即按当前日期范围筛选；同一个码连扫两次（id 递增）会再次筛选", async () => {
  const presenter = createPresenter();
  const screen = await render(
    <LocalHistoryScreen presenter={presenter} scannedKeyword={null} />,
  );
  presenter.setFilters.mockClear();

  await screen.rerender(
    <LocalHistoryScreen
      presenter={presenter}
      scannedKeyword={{ id: 1, value: "6E0F13AB" }}
    />,
  );
  expect(presenter.setFilters).toHaveBeenCalledTimes(1);
  expect(presenter.setFilters).toHaveBeenLastCalledWith(
    expect.objectContaining({ keyword: "6E0F13AB" }),
  );
  expect(screen.getByTestId("local-history-keyword").props.value).toBe("6E0F13AB");
  expect(presenter.refresh).toHaveBeenCalled();

  // 重渲染（id 不变）不会重复筛选。
  presenter.setFilters.mockClear();
  await screen.rerender(
    <LocalHistoryScreen
      presenter={presenter}
      scannedKeyword={{ id: 1, value: "6E0F13AB" }}
    />,
  );
  expect(presenter.setFilters).not.toHaveBeenCalled();

  // 同一个码再扫一次：id 递增，再次筛选。
  await screen.rerender(
    <LocalHistoryScreen
      presenter={presenter}
      scannedKeyword={{ id: 2, value: "6E0F13AB" }}
    />,
  );
  expect(presenter.setFilters).toHaveBeenCalledTimes(1);
});

test("安卓平板：搜索框有键盘图标，App 内键盘改关键字并受长度上限约束，「应用筛选」键收起并查询", async () => {
  const original = Platform.OS;
  Platform.OS = "android";
  try {
    const presenter = createPresenter();
    const screen = await render(<LocalHistoryScreen presenter={presenter} />);
    expect(screen.queryByTestId("local-history-manual-keyboard-dock")).toBeNull();

    await fireEvent.press(screen.getByTestId("local-history-keyword-keyboard"));
    expect(screen.getByTestId("local-history-manual-keyboard-dock")).toBeTruthy();
    expect(screen.getByTestId("local-history-keyword").props.showSoftInputOnFocus).toBe(false);
    for (const key of ["9", "3", "0"]) {
      await fireEvent.press(screen.getByTestId(`local-history-manual-keyboard-key-${key}`));
    }
    expect(screen.getByTestId("local-history-keyword").props.value).toBe("930");

    await fireEvent.press(screen.getByTestId("local-history-manual-keyboard-key-search"));
    expect(screen.queryByTestId("local-history-manual-keyboard-dock")).toBeNull();
  } finally {
    Platform.OS = original;
  }
});

test("订单详情的套装商品带子项货号，整套的标「整套」，不是套装的照旧", async () => {
  const details = readyState.details.value;
  const [line] = details.lines;
  const screen = await render(
    <LocalHistoryScreen
      presenter={createPresenter({
        ...readyState,
        details: {
          ...readyState.details,
          value: {
            ...details,
            lines: [
              {
                ...line,
                lineId: "child",
                setSale: { kind: "child", itemNumber: "KI093120-02" },
              },
              {
                ...line,
                lineId: "whole",
                setSale: { kind: "whole-set", childCount: 3 },
              },
              { ...line, lineId: "plain" },
            ],
          },
        },
      })}
    />,
  );

  const child = screen.getByTestId("local-history-line-child-set-sale");
  expect(within(child).getByText("Set item")).toBeTruthy();
  expect(within(child).getByText("KI093120-02")).toBeTruthy();
  expect(
    within(screen.getByTestId("local-history-line-whole-set-sale")).getByText(
      "1 each of 3 items",
    ),
  ).toBeTruthy();
  expect(screen.queryByTestId("local-history-line-plain-set-sale")).toBeNull();
});

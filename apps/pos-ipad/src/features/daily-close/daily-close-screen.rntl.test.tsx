import { describe, expect, it, jest } from "@jest/globals";
import {
  act,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react-native";
import {
  Keyboard,
  Platform,
  ScrollView,
  StyleSheet,
  TextInput,
} from "react-native";

import {
  DAILY_CLOSE_KEYBOARD_AVOIDER_ENABLED,
  DAILY_CLOSE_KEYBOARD_AVOIDING_BEHAVIOR,
  DAILY_CLOSE_MIN_TOUCH_TARGET,
  DailyCloseScreen,
  resolveDailyCloseAccess,
  type DailyCloseScreenPresenter,
  type DailyCloseState,
} from "./index";

import type { DailyCloseArchive, DailyCloseSummary } from "@/core/contracts";
import { posColors } from "@/ui/theme";

let mockLanguage = "en";

jest.mock("react-i18next", () => ({
  useTranslation: () => ({
    i18n: { language: mockLanguage, resolvedLanguage: mockLanguage },
    // 页面外壳的顶栏用全局 t() 取状态文案，这里原样返回键即可。
    t: (key: string) => key,
  }),
}));

jest.mock("@react-native-community/datetimepicker");

describe("DailyCloseScreen", () => {
  it("英文界面只显示英文日结文案", async () => {
    mockLanguage = "en";
    const presenter = new ScreenPresenter();
    const screen = await render(<DailyCloseScreen presenter={presenter} />);

    expect(screen.getByText("Daily close")).toBeTruthy();
    expect(screen.getByText("Cash")).toBeTruthy();
    expect(screen.queryByText("日结")).toBeNull();
    expect(screen.queryByText("日结 / Daily close")).toBeNull();
    await screen.unmount();
  });

  it("中文界面只显示中文日结文案", async () => {
    mockLanguage = "zh";
    try {
      const presenter = new ScreenPresenter();
      const screen = await render(<DailyCloseScreen presenter={presenter} />);

      expect(screen.getByText("日结")).toBeTruthy();
      expect(screen.getByText("现金")).toBeTruthy();
      expect(screen.queryByText("Daily close")).toBeNull();
      expect(screen.queryByText("日结 / Daily close")).toBeNull();
      await screen.unmount();
    } finally {
      mockLanguage = "en";
    }
  });

  it("横屏操作台显示 11 种面额并把所有触控目标保持为至少 44pt", async () => {
    const presenter = new ScreenPresenter();
    const onBack = jest.fn();
    const screen = await render(
      <DailyCloseScreen onBack={onBack} presenter={presenter} />,
    );

    expect(screen.getByText("Daily close")).toBeTruthy();
    expect(
      StyleSheet.flatten(
        screen.getByTestId("daily-close-workspace").props.style,
      ).flexDirection,
    ).toBe("row");
    expect(screen.getAllByTestId(/^daily-close-count-/)).toHaveLength(11);
    for (const testID of [
      "daily-close-back",
      "daily-close-refresh",
      "daily-close-save",
      "daily-close-show-count",
      "daily-close-show-history",
    ]) {
      expect(
        StyleSheet.flatten(screen.getByTestId(testID).props.style).minHeight,
      ).toBeGreaterThanOrEqual(DAILY_CLOSE_MIN_TOUCH_TARGET);
    }

    await fireEvent.changeText(
      screen.getByTestId("daily-close-count-10000"),
      "2",
    );
    expect(presenter.counts).toEqual([
      { denominationCents: 10_000, quantity: 2 },
    ]);
    expect(screen.getByTestId("daily-close-count-10000").props.value).toBe("2");
    expect(presenter.countedCashCents).toBe(20_000);
    await fireEvent.press(screen.getByTestId("daily-close-save"));
    expect(presenter.saveCalls).toBe(1);
    await fireEvent.press(screen.getByTestId("daily-close-back"));
    expect(onBack).toHaveBeenCalledTimes(1);
    await screen.unmount();
  });

  it("切换点钞和历史时保留 Presenter 上下文，并允许面额输入唤起系统键盘", async () => {
    const presenter = new ScreenPresenter();
    const screen = await render(<DailyCloseScreen presenter={presenter} />);

    await waitFor(() => {
      expect(
        screen.getByTestId("daily-close-show-count").props.accessibilityState
          .selected,
      ).toBe(true);
    });

    expect(() =>
      fireEvent.press(screen.getByTestId("daily-close-show-history")),
    ).not.toThrow();
    await waitFor(() => {
      expect(
        screen.getByTestId("daily-close-show-history").props.accessibilityState
          .selected,
      ).toBe(true);
    });
    expect(
      screen.getByTestId("daily-close-show-count").props.accessibilityState
        .selected,
    ).toBe(false);

    expect(
      screen.getByTestId("daily-close-count-10000").props.showSoftInputOnFocus,
    ).toBe(true);
    expect(
      screen.getByText(
        /The numeric keyboard opens automatically for counting; the focused field stays visible above it/,
      ),
    ).toBeTruthy();

    expect(() =>
      fireEvent.press(screen.getByTestId("daily-close-show-count")),
    ).not.toThrow();
    await waitFor(() => {
      expect(
        screen.getByTestId("daily-close-show-count").props.accessibilityState
          .selected,
      ).toBe(true);
    });
    await screen.unmount();
  });

  it("首次进入自动请求 $100 键盘，History 收起键盘且再次 Count 重新聚焦", async () => {
    const presenter = new ScreenPresenter();
    const focusInput = jest.spyOn(TextInput.prototype, "focus");
    const dismissKeyboard = jest.spyOn(Keyboard, "dismiss");
    const screen = await render(<DailyCloseScreen presenter={presenter} />);

    const firstCountInput = screen.getByTestId("daily-close-count-10000");
    expect(firstCountInput.props.autoFocus).toBe(true);
    expect(firstCountInput.props.showSoftInputOnFocus).toBe(true);
    expect(screen.getByTestId("daily-close-count-5000").props.autoFocus).toBe(
      false,
    );

    focusInput.mockClear();
    dismissKeyboard.mockClear();
    await fireEvent.press(screen.getByTestId("daily-close-show-history"));
    expect(dismissKeyboard).toHaveBeenCalledTimes(1);
    expect(focusInput).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByTestId("daily-close-show-count"));
    expect(focusInput).toHaveBeenCalledTimes(1);
    expect(firstCountInput.props.showSoftInputOnFocus).toBe(true);

    await screen.unmount();
    focusInput.mockRestore();
    dismissKeyboard.mockRestore();
  });

  it("营业日打开日期弹层并关闭键盘，只有点钞输入需要滚动到可见区域", async () => {
    const presenter = new ScreenPresenter();
    const revealFocusedInput = jest.spyOn(
      ScrollView.prototype,
      "scrollResponderScrollNativeHandleToKeyboard",
    );
    const dismissKeyboard = jest.spyOn(Keyboard, "dismiss");
    const screen = await render(<DailyCloseScreen presenter={presenter} />);

    expect(DAILY_CLOSE_KEYBOARD_AVOIDER_ENABLED).toBe(Platform.OS !== "ios");
    expect(DAILY_CLOSE_KEYBOARD_AVOIDING_BEHAVIOR).toBe("height");
    if (Platform.OS === "ios") {
      expect(DAILY_CLOSE_KEYBOARD_AVOIDER_ENABLED).toBe(false);
    }
    expect(
      StyleSheet.flatten(
        screen.getByTestId("daily-close-keyboard-avoider").props.style,
      ).flex,
    ).toBe(1);

    const summaryScroll = screen.getByTestId("daily-close-summary-scroll");
    expect(summaryScroll.props.automaticallyAdjustKeyboardInsets).toBe(true);
    expect(summaryScroll.props.keyboardDismissMode).toBe("interactive");
    expect(summaryScroll.props.keyboardShouldPersistTaps).toBe("handled");

    dismissKeyboard.mockClear();
    await fireEvent.press(screen.getByTestId("daily-close-business-date"));
    expect(dismissKeyboard).toHaveBeenCalledTimes(1);
    expect(
      screen.getByTestId("daily-close-business-date-modal"),
    ).toBeTruthy();
    expect(
      screen.getByTestId("daily-close-business-date").props.onChangeText,
    ).toBeUndefined();

    await fireEvent(screen.getByTestId("daily-close-count-10000"), "focus", {
      target: 202,
    });
    expect(revealFocusedInput).toHaveBeenCalledTimes(1);
    expect(revealFocusedInput).toHaveBeenCalledWith(202, 16, true);

    await screen.unmount();
    revealFocusedInput.mockRestore();
    dismissKeyboard.mockRestore();
  });

  it("选择营业日后仍由刷新提交并重新加载汇总", async () => {
    const presenter = new ScreenPresenter();
    const screen = await render(<DailyCloseScreen presenter={presenter} />);
    await waitFor(() => expect(presenter.loadCalls).toBe(1));

    await fireEvent.press(screen.getByTestId("daily-close-business-date"));
    await fireEvent(
      screen.getByTestId("daily-close-business-date-picker"),
      "change",
      { type: "set" },
      new Date(2026, 6, 27, 12),
    );
    await fireEvent.press(
      screen.getByTestId("daily-close-business-date-confirm"),
    );
    expect(presenter.businessDates).toEqual([]);

    await fireEvent.press(screen.getByTestId("daily-close-refresh"));
    expect(presenter.businessDates).toEqual(["2026-07-27"]);
    expect(presenter.loadCalls).toBe(2);
  });

  it("仅 View 权限隐藏保存和补打，但仍显示汇总与历史归档", async () => {
    const presenter = new ScreenPresenter({
      permissions: ["Permissions.PosTerminal.DailyClose.View"],
    });
    const screen = await render(<DailyCloseScreen presenter={presenter} />);

    expect(screen.getByText("Cash")).toBeTruthy();
    // 付款方式表分三列：销售 / 退款 / 净额各占一格。
    const cashRow = within(screen.getByTestId("daily-close-tender-cash"));
    expect(cashRow.getByText("$12.00")).toBeTruthy();
    expect(cashRow.getByText("-$2.00")).toBeTruthy();
    expect(cashRow.getByText("$10.00")).toBeTruthy();
    expect(screen.getByText("Sales")).toBeTruthy();
    expect(screen.getByText("Refunds")).toBeTruthy();
    expect(screen.getByText("Net")).toBeTruthy();
    // 汇总里单独显示现金进位，应有现金在其后。
    expect(screen.getByText("Cash rounding")).toBeTruthy();
    expect(screen.getByText("Expected cash")).toBeTruthy();
    expect(screen.getByTestId("daily-close-history-close-old")).toBeTruthy();
    expect(screen.queryByTestId("daily-close-save")).toBeNull();
    expect(screen.queryByTestId("daily-close-reprint")).toBeNull();
    // 点钞区整体换成说明文字，不再出现面额输入框。
    expect(
      screen.getByText("View-only access: counting and saving are hidden."),
    ).toBeTruthy();
    expect(screen.queryAllByTestId(/^daily-close-count-/)).toHaveLength(0);
    await screen.unmount();
  });

  it("有分期付款时汇总区和归档详情单列分期，没有分期时不出现", async () => {
    const viewOnly = ["Permissions.PosTerminal.DailyClose.View"];
    const withInstallments = new ScreenPresenter({
      installments: true,
      permissions: viewOnly,
    });
    const screen = await render(
      <DailyCloseScreen presenter={withInstallments} />,
    );
    expect(screen.getByTestId("daily-close-installments")).toBeTruthy();
    expect(screen.getByText("Lay-by payments: 4")).toBeTruthy();
    // 三种方式各一行：现金 20.00 / -5.00 / 15.00，各占一列。
    const installmentCashRow = within(
      screen.getByTestId("daily-close-installment-cash"),
    );
    expect(installmentCashRow.getByText("$20.00")).toBeTruthy();
    expect(installmentCashRow.getByText("-$5.00")).toBeTruthy();
    expect(installmentCashRow.getByText("$15.00")).toBeTruthy();
    // 归档详情：左标签右数值，笔数 + 分期净额（15 + 8 - 3 = 20.00）。
    expect(screen.getByText("Lay-by")).toBeTruthy();
    expect(screen.getByText("4 payments · net $20.00")).toBeTruthy();
    await screen.unmount();

    const plain = new ScreenPresenter({ permissions: viewOnly });
    const plainScreen = await render(<DailyCloseScreen presenter={plain} />);
    expect(plainScreen.queryByTestId("daily-close-installments")).toBeNull();
    expect(plainScreen.queryByText(/Lay-by/)).toBeNull();
    await plainScreen.unmount();
  });

  it("新布局：面额格一行 4 个、张数框 74×52，保存键 72 高且固定在滚动区之外", async () => {
    const presenter = new ScreenPresenter();
    const screen = await render(<DailyCloseScreen presenter={presenter} />);

    const firstInput = screen.getByTestId("daily-close-count-10000");
    const inputStyle = StyleSheet.flatten(firstInput.props.style);
    expect(inputStyle.width).toBe(74);
    expect(inputStyle.height).toBe(52);
    // 面额格 72 高，外层按 25% 宽度排成一行 4 个。
    expect(
      StyleSheet.flatten(
        screen.getByTestId("daily-close-denomination-box-10000").props.style,
      ).height,
    ).toBe(72);
    expect(
      StyleSheet.flatten(
        screen.getByTestId("daily-close-denomination-10000").props.style,
      ).width,
    ).toBe("25%");
    // 聚焦的面额格用主操作色描边，失焦后恢复。
    await fireEvent(firstInput, "focus", { target: 1 });
    expect(
      StyleSheet.flatten(
        screen.getByTestId("daily-close-denomination-box-10000").props.style,
      ).borderColor,
    ).toBe(posColors.accent);
    await fireEvent(firstInput, "blur", { target: 1 });
    expect(
      StyleSheet.flatten(
        screen.getByTestId("daily-close-denomination-box-10000").props.style,
      ).borderColor,
    ).toBe(posColors.border);

    const save = screen.getByTestId("daily-close-save");
    const saveStyle = StyleSheet.flatten(save.props.style);
    expect(saveStyle.minHeight).toBe(72);
    expect(saveStyle.width).toBe(270);
    // 保存栏不在汇总滚动区里，内容再长也始终可见；面额输入框仍在滚动区内。
    const summaryScroll = within(
      screen.getByTestId("daily-close-summary-scroll"),
    );
    expect(summaryScroll.queryByTestId("daily-close-save")).toBeNull();
    expect(summaryScroll.getByTestId("daily-close-count-10000")).toBeTruthy();

    expect(
      StyleSheet.flatten(screen.getByTestId("daily-close-reprint").props.style)
        .minHeight,
    ).toBe(64);
    // 实点现金与差额分开显示：未点钞时差额等于负的应有现金。
    expect(screen.getByText("Counted cash")).toBeTruthy();
    expect(screen.getAllByText("Variance").length).toBeGreaterThan(0);
    expect(screen.getAllByText("-$10.00").length).toBeGreaterThan(0);
    await screen.unmount();
  });

  it("已选中「点钞」时再点一次仍会重新聚焦第一个面额，不调用历史", async () => {
    const presenter = new ScreenPresenter();
    const focusInput = jest.spyOn(TextInput.prototype, "focus");
    const screen = await render(<DailyCloseScreen presenter={presenter} />);

    const count = screen.getByTestId("daily-close-show-count");
    expect(count.props.accessibilityState.checked).toBe(true);
    focusInput.mockClear();
    await fireEvent.press(count);
    expect(focusInput).toHaveBeenCalledTimes(1);
    expect(
      screen.getByTestId("daily-close-show-count").props.accessibilityState
        .checked,
    ).toBe(true);
    expect(
      screen.getByTestId("daily-close-show-history").props.accessibilityState
        .checked,
    ).toBe(false);

    await screen.unmount();
    focusInput.mockRestore();
  });
});

describe("DailyCloseScreen 日结收尾退回收银页", () => {
  it("展示器请求退回时只调用一次 onBack；后续刷新状态不会重复跳转", async () => {
    const presenter = new ScreenPresenter();
    const onBack = jest.fn();
    const screen = await render(
      <DailyCloseScreen onBack={onBack} presenter={presenter} />,
    );
    expect(onBack).not.toHaveBeenCalled();

    await act(async () => {
      presenter.requestReturnToSales();
    });
    expect(onBack).toHaveBeenCalledTimes(1);

    await act(async () => {
      presenter.requestReturnToSales();
    });
    expect(onBack).toHaveBeenCalledTimes(1);
    await screen.unmount();
  });
});

describe("DailyCloseScreen 现金存入 / 取出", () => {
  it("存入与取出都为 0 时汇总和存档详情都不显示这两行", async () => {
    mockLanguage = "en";
    const presenter = new ScreenPresenter();
    const screen = await render(<DailyCloseScreen presenter={presenter} />);

    expect(screen.queryByTestId("daily-close-metric-cash-in")).toBeNull();
    expect(screen.queryByTestId("daily-close-metric-cash-out")).toBeNull();
    await fireEvent.press(screen.getByTestId("daily-close-show-history"));
    expect(screen.queryByTestId("daily-close-archive-cash-in")).toBeNull();
    expect(screen.queryByTestId("daily-close-archive-cash-out")).toBeNull();
    await screen.unmount();
  });

  it("非 0 时汇总显示带正负号的金额，存档详情同样显示", async () => {
    mockLanguage = "en";
    const presenter = new ScreenPresenter({
      cashInCents: 7_050,
      cashOutCents: 1_250,
    });
    const screen = await render(<DailyCloseScreen presenter={presenter} />);

    const cashIn = screen.getByTestId("daily-close-metric-cash-in");
    expect(within(cashIn).getByText("Cash in")).toBeTruthy();
    expect(within(cashIn).getByText("+$70.50")).toBeTruthy();
    const cashOut = screen.getByTestId("daily-close-metric-cash-out");
    expect(within(cashOut).getByText("Cash out")).toBeTruthy();
    expect(within(cashOut).getByText("−$12.50")).toBeTruthy();

    await fireEvent.press(screen.getByTestId("daily-close-show-history"));
    expect(
      within(screen.getByTestId("daily-close-archive-cash-in")).getByText(
        "+$70.50",
      ),
    ).toBeTruthy();
    expect(
      within(screen.getByTestId("daily-close-archive-cash-out")).getByText(
        "−$12.50",
      ),
    ).toBeTruthy();
    await screen.unmount();
  });

  it("只有取出时只显示取出一行；中文界面使用中文文案", async () => {
    mockLanguage = "zh";
    try {
      const presenter = new ScreenPresenter({ cashOutCents: 300 });
      const screen = await render(<DailyCloseScreen presenter={presenter} />);

      expect(screen.queryByTestId("daily-close-metric-cash-in")).toBeNull();
      expect(
        within(screen.getByTestId("daily-close-metric-cash-out")).getByText(
          "现金取出",
        ),
      ).toBeTruthy();
      await screen.unmount();
    } finally {
      mockLanguage = "en";
    }
  });
});

const installmentPayments = [
  { method: "cash", salesCents: 2_000, refundCents: -500, netCents: 1_500 },
  { method: "card", salesCents: 800, refundCents: 0, netCents: 800 },
  { method: "voucher", salesCents: 0, refundCents: -300, netCents: -300 },
] as const;

class ScreenPresenter implements DailyCloseScreenPresenter {
  public readonly businessDates: string[] = [];
  public readonly counts: {
    denominationCents: number;
    quantity: number;
  }[] = [];
  public loadCalls = 0;
  public saveCalls = 0;
  private readonly listeners = new Set<() => void>();
  private state: DailyCloseState;

  public constructor(
    options: Partial<{
      cashInCents: number;
      cashOutCents: number;
      installments: boolean;
      permissions: readonly string[];
    }> = {},
  ) {
    // installments 为真时，汇总与归档都带 4 笔分期付款。
    const withInstallments = <T extends DailyCloseSummary>(value: T): T =>
      options.installments
        ? { ...value, installmentPayments, installmentPaymentCount: 4 }
        : value;
    // 现金存入 / 取出：汇总与归档都带同一份（应有现金公式的一部分，这里只验证展示）。
    const withCashMovements = <T extends DailyCloseSummary>(value: T): T => ({
      ...value,
      cashInCents: options.cashInCents ?? 0,
      cashOutCents: options.cashOutCents ?? 0,
    });
    const selectedArchive = withCashMovements(withInstallments(archive()));
    const summary = withCashMovements(withInstallments(closeSummary()));
    this.state = {
      access: resolveDailyCloseAccess(
        options.permissions ?? [
          "Permissions.PosTerminal.DailyClose.View",
          "Permissions.PosTerminal.DailyClose.Save",
          "Permissions.PosTerminal.DailyClose.Reprint",
        ],
      ),
      activePane: "count",
      archives: [selectedArchive],
      businessDate: "2026-07-28",
      busy: false,
      coinsSubtotalCents: 0,
      countedCashCents: 0,
      counts: selectedArchive.denominations.map((entry) => ({
        ...entry,
        quantity: 0,
        subtotalCents: 0,
      })),
      kind: "ready",
      notesSubtotalCents: 0,
      selectedArchive,
      statusCode: null,
      summary,
      varianceCents: -summary.expectedCashCents,
    };
  }

  public readonly getState = () => this.state;
  public get countedCashCents() {
    return this.state.countedCashCents;
  }
  public readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  public async load() {
    this.loadCalls += 1;
  }
  public destroy() {}
  public setBusinessDate(value: string) {
    this.businessDates.push(value);
    this.patch({ businessDate: value });
    return true;
  }
  public setCount(denominationCents: number, quantity: number) {
    this.counts.push({ denominationCents, quantity });
    const counts = this.state.counts.map((count) =>
      count.denominationCents === denominationCents
        ? {
            ...count,
            quantity,
            subtotalCents: count.denominationCents * quantity,
          }
        : count,
    );
    const countedCashCents = counts.reduce(
      (total, count) => total + count.subtotalCents,
      0,
    );
    this.patch({
      coinsSubtotalCents: counts
        .filter((count) => count.denominationCents < 100)
        .reduce((total, count) => total + count.subtotalCents, 0),
      countedCashCents,
      counts,
      notesSubtotalCents: counts
        .filter((count) => count.denominationCents >= 100)
        .reduce((total, count) => total + count.subtotalCents, 0),
      varianceCents: countedCashCents - this.state.summary!.expectedCashCents,
    });
    return true;
  }
  public async saveAndPrint() {
    this.saveCalls += 1;
  }
  public showCount() {
    this.patch({ activePane: "count" });
  }
  public showHistory() {
    this.patch({ activePane: "history" });
  }
  public selectArchive(closeId: string) {
    if (this.state.selectedArchive?.closeId === closeId) return;
  }
  public async reprintSelected() {}

  /** 模拟日结收尾后展示器请求页面退回收银页。 */
  public requestReturnToSales() {
    this.patch({ returnToSales: true });
  }

  private patch(patch: Partial<DailyCloseState>) {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }
}

function closeSummary(): DailyCloseSummary {
  return {
    businessDate: "2026-07-28",
    periodFromIso: "2026-07-27T14:00:00.000Z",
    periodToIso: "2026-07-28T14:00:00.000Z",
    storeCode: "S1",
    deviceCode: "IPAD-1",
    orderCount: 4,
    returnQuantity: "2",
    // 分期默认没有：与分期计入日结之前的口径一致。
    installmentPayments: [
      { method: "cash", salesCents: 0, refundCents: 0, netCents: 0 },
      { method: "card", salesCents: 0, refundCents: 0, netCents: 0 },
      { method: "voucher", salesCents: 0, refundCents: 0, netCents: 0 },
    ],
    installmentPaymentCount: 0,
    tenders: [
      {
        method: "cash",
        salesCents: 1_200,
        refundCents: -200,
        netCents: 1_000,
      },
      {
        method: "card",
        salesCents: 2_000,
        refundCents: 0,
        netCents: 2_000,
      },
      {
        method: "voucher",
        salesCents: 500,
        refundCents: -100,
        netCents: 400,
      },
    ],
    cashRoundingCents: 0,
    cashInCents: 0,
    cashOutCents: 0,
    expectedCashCents: 1_000,
  };
}

function archive(): DailyCloseArchive {
  return {
    ...closeSummary(),
    closeId: "close-old",
    savedCashierId: "C1",
    savedCashierName: "Alice",
    savedAtIso: "2026-07-28T08:00:00.000Z",
    denominations: [
      10_000, 5_000, 2_000, 1_000, 500, 200, 100, 50, 20, 10, 5,
    ].map((denominationCents) => ({
      denominationCents:
        denominationCents as DailyCloseArchive["denominations"][number]["denominationCents"],
      quantity: 0,
      subtotalCents: 0,
    })),
    notesSubtotalCents: 0,
    coinsSubtotalCents: 0,
    countedCashCents: 0,
    varianceCents: -1_000,
  };
}

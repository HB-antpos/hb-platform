import { describe, expect, it, jest } from "@jest/globals";
import {
  act,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react-native";
import { Keyboard, StyleSheet } from "react-native";

import {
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
      "daily-close-key-next",
    ]) {
      expect(
        StyleSheet.flatten(screen.getByTestId(testID).props.style).minHeight,
      ).toBeGreaterThanOrEqual(DAILY_CLOSE_MIN_TOUCH_TARGET);
    }

    // 默认键盘对准第一个面额（$100）：按 2 即写入张数。
    await fireEvent.press(screen.getByTestId("daily-close-key-2"));
    expect(presenter.counts).toEqual([
      { denominationCents: 10_000, quantity: 2 },
    ]);
    expect(
      within(screen.getByTestId("daily-close-count-10000")).getByText("2"),
    ).toBeTruthy();
    expect(presenter.countedCashCents).toBe(20_000);
    await fireEvent.press(screen.getByTestId("daily-close-save"));
    expect(presenter.saveCalls).toBe(1);
    await fireEvent.press(screen.getByTestId("daily-close-back"));
    expect(onBack).toHaveBeenCalledTimes(1);
    await screen.unmount();
  });

  it("点钞不再依赖系统键盘：页面里没有任何文本输入框，键盘常驻显示", async () => {
    const presenter = new ScreenPresenter();
    const screen = await render(<DailyCloseScreen presenter={presenter} />);

    // 回归保护：插 USB 扫码枪后安卓不弹系统软键盘，所以点钞输入必须走应用内键盘。
    expect(countTextInputs(screen.toJSON())).toBe(0);
    expect(screen.getByTestId("daily-close-keypad")).toBeTruthy();
    for (const key of [
      "0",
      "1",
      "2",
      "3",
      "4",
      "5",
      "6",
      "7",
      "8",
      "9",
      "clear",
      "backspace",
      "next",
    ]) {
      expect(screen.getByTestId(`daily-close-key-${key}`)).toBeTruthy();
    }
    await screen.unmount();
  });

  it("键盘逐位输入：先选格子，第一次按数字整体替换，之后追加；退格与清零可纠错", async () => {
    const presenter = new ScreenPresenter();
    const screen = await render(<DailyCloseScreen presenter={presenter} />);
    const press = async (key: string) =>
      fireEvent.press(screen.getByTestId(`daily-close-key-${key}`));

    await press("1");
    await press("2");
    expect(presenter.counts.at(-1)).toEqual({
      denominationCents: 10_000,
      quantity: 12,
    });

    // 切到 $50 再按 3；回到 $100 后第一次按 7 是整体替换（12 → 7），不是 127。
    await fireEvent.press(screen.getByTestId("daily-close-denomination-box-5000"));
    await press("3");
    expect(presenter.counts.at(-1)).toEqual({
      denominationCents: 5_000,
      quantity: 3,
    });
    await fireEvent.press(
      screen.getByTestId("daily-close-denomination-box-10000"),
    );
    await press("7");
    expect(presenter.counts.at(-1)).toEqual({
      denominationCents: 10_000,
      quantity: 7,
    });
    await press("5");
    expect(presenter.counts.at(-1)).toEqual({
      denominationCents: 10_000,
      quantity: 75,
    });

    await press("backspace");
    expect(presenter.counts.at(-1)).toEqual({
      denominationCents: 10_000,
      quantity: 7,
    });
    await press("clear");
    expect(presenter.counts.at(-1)).toEqual({
      denominationCents: 10_000,
      quantity: 0,
    });
    // 小计随之联动：$50 × 3 仍在。
    expect(presenter.countedCashCents).toBe(15_000);
    await screen.unmount();
  });

  it("「下一格」按面额顺序前进，最后一格回到第一格；键盘表头跟随当前面额", async () => {
    const presenter = new ScreenPresenter();
    const screen = await render(<DailyCloseScreen presenter={presenter} />);

    expect(
      screen.getByTestId("daily-close-keypad-denomination").props.children,
    ).toBe("$100");
    expect(screen.getByText("Next $50")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("daily-close-key-next"));
    expect(
      screen.getByTestId("daily-close-keypad-denomination").props.children,
    ).toBe("$50");
    expect(
      StyleSheet.flatten(
        screen.getByTestId("daily-close-denomination-box-5000").props.style,
      ).borderColor,
    ).toBe(posColors.accent);
    expect(
      StyleSheet.flatten(
        screen.getByTestId("daily-close-denomination-box-10000").props.style,
      ).borderColor,
    ).toBe(posColors.border);

    // 直接点最后一格（5c），「下一格」绕回 $100。
    await fireEvent.press(screen.getByTestId("daily-close-denomination-box-5"));
    expect(screen.getByText("Next $100")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("daily-close-key-next"));
    expect(
      screen.getByTestId("daily-close-keypad-denomination").props.children,
    ).toBe("$100");
    await screen.unmount();
  });

  it("处理中（保存 / 加载）时键盘与面额格全部禁用，按键不写入张数", async () => {
    const presenter = new ScreenPresenter();
    const screen = await render(<DailyCloseScreen presenter={presenter} />);

    await act(async () => {
      presenter.setBusy(true);
    });
    await fireEvent.press(screen.getByTestId("daily-close-key-5"));
    expect(presenter.counts).toEqual([]);
    expect(
      screen.getByTestId("daily-close-key-5").props.accessibilityState.disabled,
    ).toBe(true);
    expect(
      screen.getByTestId("daily-close-denomination-box-10000").props
        .accessibilityState.disabled,
    ).toBe(true);
    await screen.unmount();
  });

  it("中文界面的键盘文案", async () => {
    mockLanguage = "zh";
    try {
      const presenter = new ScreenPresenter();
      const screen = await render(<DailyCloseScreen presenter={presenter} />);
      expect(screen.getByText("正在输入")).toBeTruthy();
      expect(screen.getByText("清零")).toBeTruthy();
      expect(screen.getByText("下一格 $50")).toBeTruthy();
      expect(screen.getByText("纸币")).toBeTruthy();
      expect(screen.getByText("硬币")).toBeTruthy();
      await screen.unmount();
    } finally {
      mockLanguage = "en";
    }
  });

  it("营业日打开日期弹层并关闭键盘", async () => {
    const presenter = new ScreenPresenter();
    const dismissKeyboard = jest.spyOn(Keyboard, "dismiss");
    const screen = await render(<DailyCloseScreen presenter={presenter} />);

    dismissKeyboard.mockClear();
    await fireEvent.press(screen.getByTestId("daily-close-business-date"));
    expect(dismissKeyboard).toHaveBeenCalledTimes(1);
    expect(
      screen.getByTestId("daily-close-business-date-modal"),
    ).toBeTruthy();
    expect(
      screen.getByTestId("daily-close-business-date").props.onChangeText,
    ).toBeUndefined();

    await screen.unmount();
    dismissKeyboard.mockRestore();
  });

  it("选好营业日立即打开那一天，不用再点刷新；日期框始终等于正在看的那天", async () => {
    const presenter = new ScreenPresenter();
    const screen = await render(<DailyCloseScreen presenter={presenter} />);
    await waitFor(() => expect(presenter.loadCalls).toBe(1));
    expect(screen.queryByTestId("daily-close-today")).toBeNull();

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
    expect(presenter.businessDates).toEqual(["2026-07-27"]);

    // 不在今天时才出现「回到今天」。
    await fireEvent.press(screen.getByTestId("daily-close-today"));
    expect(presenter.businessDates).toEqual(["2026-07-27", "2026-07-28"]);
    expect(screen.queryByTestId("daily-close-today")).toBeNull();

    // 刷新只重读，不改日期。
    await fireEvent.press(screen.getByTestId("daily-close-refresh"));
    expect(presenter.loadCalls).toBe(2);
    expect(presenter.businessDates).toHaveLength(2);
    await screen.unmount();
  });

  it("仅 View 权限：还没日结时只看汇总，没有点钞和保存", async () => {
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
    expect(screen.queryByTestId("daily-close-save")).toBeNull();
    expect(screen.queryByTestId("daily-close-reprint")).toBeNull();
    // 点钞区整体换成说明文字，不再出现面额输入框。
    expect(
      screen.getByText("View-only access: counting and saving are hidden."),
    ).toBeTruthy();
    expect(screen.queryAllByTestId(/^daily-close-count-/)).toHaveLength(0);
    expect(screen.queryByTestId("daily-close-keypad")).toBeNull();
    await screen.unmount();
  });

  it("有分期付款时点钞页汇总和结果页都单列分期，没有分期时不出现", async () => {
    const screen = await render(
      <DailyCloseScreen presenter={new ScreenPresenter({ installments: true })} />,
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
    await screen.unmount();

    const closed = await render(
      <DailyCloseScreen
        presenter={new ScreenPresenter({ closed: true, installments: true })}
      />,
    );
    // 结果页：分期净额 15 + 8 - 3 = 20.00。
    const row = within(closed.getByTestId("daily-close-archive-installments"));
    expect(row.getByText("Lay-by payments: 4")).toBeTruthy();
    expect(row.getByText("$20.00")).toBeTruthy();
    await closed.unmount();

    for (const isClosed of [false, true]) {
      const plain = await render(
        <DailyCloseScreen presenter={new ScreenPresenter({ closed: isClosed })} />,
      );
      expect(plain.queryByText(/Lay-by/)).toBeNull();
      await plain.unmount();
    }
  });

  it("一屏布局：纸币 / 硬币各一行等分，键盘与保存栏固定在滚动区之外", async () => {
    const presenter = new ScreenPresenter();
    const screen = await render(<DailyCloseScreen presenter={presenter} />);

    // 11 个面额分两组：纸币 5 个、硬币 6 个，各自一行等分（flex: 1）。
    expect(screen.getByText("Notes")).toBeTruthy();
    expect(screen.getByText("Coins")).toBeTruthy();
    const cellStyle = StyleSheet.flatten(
      screen.getByTestId("daily-close-denomination-10000").props.style,
    );
    expect(cellStyle.flex).toBe(1);
    expect(cellStyle.minHeight).toBeGreaterThanOrEqual(
      DAILY_CLOSE_MIN_TOUCH_TARGET,
    );
    expect(
      StyleSheet.flatten(screen.getByTestId("daily-close-count-10000").props.style)
        .height,
    ).toBe(40);
    // 整个格子都是点选目标，选中的格子用主操作色描边。
    expect(
      StyleSheet.flatten(
        screen.getByTestId("daily-close-denomination-box-10000").props.style,
      ).borderColor,
    ).toBe(posColors.accent);

    const save = screen.getByTestId("daily-close-save");
    const saveStyle = StyleSheet.flatten(save.props.style);
    expect(saveStyle.minHeight).toBe(72);
    expect(saveStyle.width).toBe(270);
    // 保存栏、键盘都不在汇总滚动区里，内容再长也始终可见；面额格在滚动区内。
    const summaryScroll = within(
      screen.getByTestId("daily-close-summary-scroll"),
    );
    expect(summaryScroll.queryByTestId("daily-close-save")).toBeNull();
    expect(summaryScroll.queryByTestId("daily-close-keypad")).toBeNull();
    expect(summaryScroll.getByTestId("daily-close-count-10000")).toBeTruthy();
    // 日结记录常驻左侧，与点钞同屏，不在汇总滚动区里。
    expect(screen.getByTestId("daily-close-day-list")).toBeTruthy();
    expect(summaryScroll.queryByTestId("daily-close-day-list")).toBeNull();
    // 还没点钞时不显示差额：那时差额必然是「负的应有现金」，红字会误导。
    expect(screen.getByText("Counted cash")).toBeTruthy();
    expect(screen.getByText("Shown once you count")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("daily-close-denomination-box-500"));
    await fireEvent.press(screen.getByTestId("daily-close-key-1"));
    expect(screen.queryByText("Shown once you count")).toBeNull();
    expect(screen.getByText("Short -$5.00")).toBeTruthy();
    await screen.unmount();
  });
});

describe("DailyCloseScreen 已日结", () => {
  it("已日结再进来先看到结果：谁几点存的、应有实点差额、点钞明细，没有空白点钞表", async () => {
    const presenter = new ScreenPresenter({ closed: true });
    const screen = await render(<DailyCloseScreen presenter={presenter} />);

    expect(screen.getByText("Today is closed")).toBeTruthy();
    expect(
      within(screen.getByTestId("daily-close-closed-banner")).getByText(
        /Saved by Alice · No\. CLOSE-OL/,
      ),
    ).toBeTruthy();
    expect(screen.getByTestId("daily-close-no-new-sales")).toBeTruthy();
    expect(
      within(screen.getByTestId("daily-close-result-expected")).getByText("$10.00"),
    ).toBeTruthy();
    expect(
      within(screen.getByTestId("daily-close-result-counted")).getByText("$5.00"),
    ).toBeTruthy();
    const variance = within(screen.getByTestId("daily-close-result-variance"));
    expect(variance.getByText("Short")).toBeTruthy();
    expect(variance.getByText("-$5.00")).toBeTruthy();
    expect(screen.getAllByTestId(/^daily-close-archive-count-/)).toHaveLength(11);
    expect(
      within(screen.getByTestId("daily-close-archive-count-500")).getByText("× 1"),
    ).toBeTruthy();

    expect(screen.queryByTestId("daily-close-keypad")).toBeNull();
    expect(screen.queryByTestId("daily-close-save")).toBeNull();
    for (const testID of ["daily-close-recount", "daily-close-reprint"]) {
      expect(
        StyleSheet.flatten(screen.getByTestId(testID).props.style).minHeight,
      ).toBeGreaterThanOrEqual(DAILY_CLOSE_MIN_TOUCH_TARGET);
    }
    await fireEvent.press(screen.getByTestId("daily-close-reprint"));
    expect(presenter.reprintCalls).toBe(1);
    await screen.unmount();
  });

  it("重新点钞：写明是第几次、上一份会保留；取消回到结果", async () => {
    const presenter = new ScreenPresenter({ closed: true });
    const screen = await render(<DailyCloseScreen presenter={presenter} />);

    await fireEvent.press(screen.getByTestId("daily-close-recount"));
    expect(screen.getByText("Count no. 2")).toBeTruthy();
    expect(screen.getByText(/close is kept\. This saves a new one/)).toBeTruthy();
    expect(
      within(screen.getByTestId("daily-close-save")).getByText(
        "Save no. 2 & print",
      ),
    ).toBeTruthy();
    expect(screen.getByTestId("daily-close-keypad")).toBeTruthy();

    await fireEvent.press(screen.getByTestId("daily-close-cancel-recount"));
    expect(screen.queryByTestId("daily-close-keypad")).toBeNull();
    expect(screen.getByText("Today is closed")).toBeTruthy();
    await screen.unmount();
  });

  it("日结后又有新交易：显示差多少和对比表，左侧今天那行同步标出", async () => {
    const presenter = new ScreenPresenter({ closed: true, extraOrders: 3 });
    const screen = await render(<DailyCloseScreen presenter={presenter} />);

    expect(screen.queryByText("Today is closed")).toBeNull();
    expect(screen.getByText("New sales since the last close")).toBeTruthy();
    expect(
      screen.getByText(
        /3 more orders since .+; expected cash is up \$30\.00\. .+please recount\./,
      ),
    ).toBeTruthy();
    const orders = within(screen.getByTestId("daily-close-change-orders"));
    expect(orders.getByText("4")).toBeTruthy();
    expect(orders.getByText("7")).toBeTruthy();
    expect(orders.getByText("+3")).toBeTruthy();
    const expected = within(screen.getByTestId("daily-close-change-expectedCash"));
    expect(expected.getByText("$10.00")).toBeTruthy();
    expect(expected.getByText("$40.00")).toBeTruthy();
    expect(expected.getByText("+$30.00")).toBeTruthy();
    expect(
      within(screen.getByTestId("daily-close-day-tag-2026-07-28")).getByText(
        "New sales",
      ),
    ).toBeTruthy();
    // 上一份日结的三行对账仍在。
    expect(screen.getByTestId("daily-close-result-variance")).toBeTruthy();
    await screen.unmount();
  });

  it("只有查看权限时，结果页不出现重新点钞和补打，也不叫人重新点钞", async () => {
    const presenter = new ScreenPresenter({
      closed: true,
      extraOrders: 1,
      permissions: ["Permissions.PosTerminal.DailyClose.View"],
    });
    const screen = await render(<DailyCloseScreen presenter={presenter} />);
    expect(screen.queryByTestId("daily-close-recount")).toBeNull();
    expect(screen.queryByTestId("daily-close-reprint")).toBeNull();
    expect(screen.getByText(/1 more order since/)).toBeTruthy();
    expect(screen.queryByText(/please recount/)).toBeNull();
    await screen.unmount();
  });

  it("左侧按营业日列出记录：今天单独一组，点以前的日期即打开那天", async () => {
    const presenter = new ScreenPresenter({
      recentArchives: [
        { ...archive(), businessDate: "2026-07-27", closeId: "b2" },
        { ...archive(), businessDate: "2026-07-27", closeId: "b1" },
        {
          ...archive(),
          businessDate: "2026-07-26",
          closeId: "a1",
          varianceCents: 0,
        },
      ],
    });
    const screen = await render(<DailyCloseScreen presenter={presenter} />);

    const today = within(screen.getByTestId("daily-close-day-2026-07-28"));
    expect(today.getByText("Not closed")).toBeTruthy();
    expect(today.getByText("Orders: 4")).toBeTruthy();
    expect(today.getByText("Expected $10.00")).toBeTruthy();
    const monday = within(screen.getByTestId("daily-close-day-2026-07-27"));
    expect(monday.getByText("2 saves")).toBeTruthy();
    expect(monday.getByText("Short -$5.00")).toBeTruthy();
    expect(
      within(screen.getByTestId("daily-close-day-2026-07-26")).getByText(
        "Balanced",
      ),
    ).toBeTruthy();

    await fireEvent.press(screen.getByTestId("daily-close-day-2026-07-27"));
    expect(presenter.businessDates).toEqual(["2026-07-27"]);
    await screen.unmount();
  });

  it("没有任何记录、记录读取失败各有说明，当天日结照常可用", async () => {
    const empty = await render(
      <DailyCloseScreen presenter={new ScreenPresenter()} />,
    );
    expect(empty.getByTestId("daily-close-earlier-empty")).toBeTruthy();
    expect(empty.getByTestId("daily-close-save")).toBeTruthy();
    await empty.unmount();

    const failed = await render(
      <DailyCloseScreen presenter={new ScreenPresenter({ recentFailed: true })} />,
    );
    expect(failed.getByText(/Could not load earlier closes/)).toBeTruthy();
    expect(failed.getByTestId("daily-close-save")).toBeTruthy();
    await failed.unmount();
  });

  it("同一天多份：分段切换到较早的一份，并说明以最后一份为准", async () => {
    const presenter = new ScreenPresenter({ closed: true, secondClose: true });
    const screen = await render(<DailyCloseScreen presenter={presenter} />);
    expect(screen.getByText(/^No\. 2 .+\(latest\)$/)).toBeTruthy();
    await fireEvent.press(screen.getByTestId("daily-close-history-close-old"));
    expect(screen.getByText(/This is not the latest close/)).toBeTruthy();
    await screen.unmount();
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
    const screen = await render(
      <DailyCloseScreen presenter={new ScreenPresenter()} />,
    );
    expect(screen.queryByTestId("daily-close-metric-cash-in")).toBeNull();
    expect(screen.queryByTestId("daily-close-metric-cash-out")).toBeNull();
    await screen.unmount();

    const closed = await render(
      <DailyCloseScreen presenter={new ScreenPresenter({ closed: true })} />,
    );
    expect(closed.queryByTestId("daily-close-archive-cash-in")).toBeNull();
    expect(closed.queryByTestId("daily-close-archive-cash-out")).toBeNull();
    await closed.unmount();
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
    await screen.unmount();

    const closed = await render(
      <DailyCloseScreen
        presenter={
          new ScreenPresenter({
            cashInCents: 7_050,
            cashOutCents: 1_250,
            closed: true,
          })
        }
      />,
    );
    expect(
      within(closed.getByTestId("daily-close-archive-cash-in")).getByText(
        "+$70.50",
      ),
    ).toBeTruthy();
    expect(
      within(closed.getByTestId("daily-close-archive-cash-out")).getByText(
        "−$12.50",
      ),
    ).toBeTruthy();
    await closed.unmount();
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

  it("$0 保存确认框：写明已有几份归档；返回不保存，确认才保存", async () => {
    const presenter = new ScreenPresenter({ closed: true });
    const screen = await render(<DailyCloseScreen presenter={presenter} />);
    expect(screen.queryByTestId("daily-close-zero-count-modal")).toBeNull();

    await act(async () => presenter.requestZeroCountConfirm());
    expect(screen.getByTestId("daily-close-zero-count-modal")).toBeTruthy();
    expect(screen.getByText(/already has saved closes: 1\./)).toBeTruthy();
    for (const testID of [
      "daily-close-zero-count-cancel",
      "daily-close-zero-count-confirm",
    ]) {
      expect(
        StyleSheet.flatten(screen.getByTestId(testID).props.style).minHeight,
      ).toBeGreaterThanOrEqual(DAILY_CLOSE_MIN_TOUCH_TARGET);
    }

    await fireEvent.press(screen.getByTestId("daily-close-zero-count-cancel"));
    expect(screen.queryByTestId("daily-close-zero-count-modal")).toBeNull();
    expect(presenter.confirmZeroCountCalls).toBe(0);

    await act(async () => presenter.requestZeroCountConfirm());
    await fireEvent.press(screen.getByTestId("daily-close-zero-count-confirm"));
    expect(presenter.confirmZeroCountCalls).toBe(1);
    await screen.unmount();
  });

  it("没选打印机时提示写明原因和下一步，不再只说打印失败", async () => {
    const presenter = new ScreenPresenter();
    const screen = await render(<DailyCloseScreen presenter={presenter} />);
    await act(async () => presenter.showStatus("saved-printer-not-selected"));
    expect(
      screen.getByText(/no receipt printer is selected\. Choose one in Settings/),
    ).toBeTruthy();
    await screen.unmount();
  });
});

/** 遍历渲染树，统计 TextInput 宿主节点（系统输入框）的数量。 */
function countTextInputs(node: unknown): number {
  if (Array.isArray(node)) {
    return node.reduce<number>((sum, child) => sum + countTextInputs(child), 0);
  }
  if (node === null || typeof node !== "object") return 0;
  const { children, type } = node as { children?: unknown; type?: unknown };
  return (type === "TextInput" ? 1 : 0) + countTextInputs(children);
}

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
  public reprintCalls = 0;
  public saveCalls = 0;
  private readonly listeners = new Set<() => void>();
  private state: DailyCloseState;

  public constructor(
    options: Partial<{
      cashInCents: number;
      cashOutCents: number;
      /** 当天已经日结过：默认显示结果。 */
      closed: boolean;
      /** 日结之后又多了几单，每单现金 $10。 */
      extraOrders: number;
      installments: boolean;
      permissions: readonly string[];
      recentArchives: readonly DailyCloseArchive[];
      recentFailed: boolean;
      /** 当天有第 2 份日结。 */
      secondClose: boolean;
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
    const extra = options.extraOrders ?? 0;
    const base = withCashMovements(withInstallments(closeSummary()));
    const summary: DailyCloseSummary = {
      ...base,
      expectedCashCents: base.expectedCashCents + extra * 1_000,
      orderCount: base.orderCount + extra,
      tenders: base.tenders.map((tender) =>
        tender.method === "cash"
          ? {
              ...tender,
              netCents: tender.netCents + extra * 1_000,
              salesCents: tender.salesCents + extra * 1_000,
            }
          : tender,
      ),
    };
    const archives = options.closed
      ? options.secondClose
        ? [
            {
              ...selectedArchive,
              closeId: "close-new",
              savedAtIso: "2026-07-28T08:30:00.000Z",
            },
            selectedArchive,
          ]
        : [selectedArchive]
      : [];
    this.state = {
      access: resolveDailyCloseAccess(
        options.permissions ?? [
          "Permissions.PosTerminal.DailyClose.View",
          "Permissions.PosTerminal.DailyClose.Save",
          "Permissions.PosTerminal.DailyClose.Reprint",
        ],
      ),
      activePane: options.closed ? "history" : "count",
      archives,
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
      recentArchives: options.recentArchives ?? archives,
      recentStatus: options.recentFailed ? "failed" : "ready",
      selectedArchive: archives[0] ?? null,
      statusCode: null,
      summary,
      today: "2026-07-28",
      todaySummary: summary,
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
  public async openBusinessDate(value: string) {
    this.businessDates.push(value);
    this.patch({ businessDate: value });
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
  public confirmZeroCountCalls = 0;
  public async confirmZeroCountSave() {
    this.confirmZeroCountCalls += 1;
    this.patch({ zeroCountConfirmOpen: false });
  }
  public cancelZeroCountSave() {
    this.patch({ zeroCountConfirmOpen: false });
  }

  /** 模拟展示器要求先确认 $0 保存。 */
  public requestZeroCountConfirm() {
    this.patch({ zeroCountConfirmOpen: true });
  }

  public showStatus(statusCode: DailyCloseState["statusCode"]) {
    this.patch({ statusCode });
  }
  public startRecount() {
    this.patch({ activePane: "count" });
  }
  public cancelRecount() {
    this.patch({ activePane: "history" });
  }
  public selectArchive(closeId: string) {
    this.patch({
      selectedArchive:
        this.state.archives.find((entry) => entry.closeId === closeId) ?? null,
    });
  }
  public async reprintSelected() {
    this.reprintCalls += 1;
  }

  /** 模拟保存 / 加载进行中。 */
  public setBusy(busy: boolean) {
    this.patch({ busy });
  }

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
      quantity: denominationCents === 500 ? 1 : 0,
      subtotalCents: denominationCents === 500 ? 500 : 0,
    })),
    notesSubtotalCents: 500,
    coinsSubtotalCents: 0,
    countedCashCents: 500,
    varianceCents: -500,
  };
}

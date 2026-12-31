import { beforeEach, expect, jest, test } from "@jest/globals";
import { fireEvent, render, waitFor, within } from "@testing-library/react-native";
import { Dimensions, StyleSheet } from "react-native";

import {
  PAYMENT_RECOVERY_MIN_TOUCH_TARGET,
  PaymentRecoveryScreen,
} from "./payment-recovery-screen";
import type { ReturnRecoveryCenterEntry, UnfinishedReturnsListService } from "@/features/returns/return-recovery-center-entry";
import { InstallmentParkError, type InstallmentParkedRecoveryService, type ParkedInstallmentRecord } from "@/features/installments/installment-parking";
import type {
  ManualPaymentVerificationInput,
  PaymentRecoveryCenterService,
  PaymentRecoveryCenterState,
  PaymentRecoveryRecord,
} from "./payment-recovery-types";
import { posColors } from "@/ui/theme";

let mockLanguage = "en";
jest.mock("react-i18next", () => ({
  useTranslation: () => ({
    i18n: { language: mockLanguage, resolvedLanguage: mockLanguage },
    // 页面外壳的顶栏用 t() 取状态文案；这里原样返回键名即可。
    t: (key: string) => key,
  }),
}));

const pendingRecord: PaymentRecoveryRecord = {
  id: "attempt-1",
  orderGuid: "11854d1a-9c27-4a04-86e1-b7f8f606c688",
  occurredAtIso: "2026-09-10T13:17:49.000Z",
  amountCents: 99,
  status: "result-unknown",
  terminalName: "745710984001 · Lane 1",
  transactionReference: "2609101317495BC4",
  receiptReference: null,
  lines: [{ id: "line-1", name: "OPEN ITEM", quantity: "1", amountCents: 99 }],
  events: [
    {
      id: "event-1",
      occurredAtIso: "2026-09-10T13:17:49.000Z",
      code: "attempt-created",
      source: "system",
    },
  ],
};

test("已有付款待补订单时保留恢复入口，不允许再次人工改写", async () => {
  const { service } = createService({ ...pendingRecord, status: "charged-order-incomplete" });
  const screen = await render(<PaymentRecoveryScreen service={service} />);
  expect(screen.getByTestId("payment-recovery-recover-original")).toBeTruthy();
  expect(screen.queryByTestId("payment-recovery-open-manual")).toBeNull();
});

function createService(
  record: PaymentRecoveryRecord = pendingRecord,
  refundSettlements: PaymentRecoveryCenterState["refundSettlements"] = [],
  action: PaymentRecoveryCenterState["action"] = "idle",
) {
  let state: PaymentRecoveryCenterState = {
    filter: "pending",
    keyword: "",
    records: [record],
    selectedRecordId: record.id,
    refundSettlements,
    loading: false,
    refreshing: false,
    action,
    errorCode: null,
  };
  const listeners = new Set<() => void>();
  const submissions: ManualPaymentVerificationInput[] = [];
  const recoveries: string[] = [];
  const refundResolutions: { attemptId: string; note: string }[] = [];
  const service: PaymentRecoveryCenterService = {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setFilter(filter) {
      state = { ...state, filter };
      listeners.forEach((listener) => listener());
    },
    setKeyword(keyword) {
      state = { ...state, keyword };
      listeners.forEach((listener) => listener());
    },
    selectRecord(selectedRecordId) {
      state = { ...state, selectedRecordId };
      listeners.forEach((listener) => listener());
    },
    refresh: jest.fn(async () => undefined),
    recoverOriginalPayment: jest.fn(async (recordId: string) => {
      recoveries.push(recordId);
    }),
    submitManualVerification: jest.fn(async (input: ManualPaymentVerificationInput) => {
      submissions.push(input);
    }),
    checkRefundSettlements: jest.fn(async () => undefined),
    acknowledgeRefundSettlementFailure: jest.fn(async (input: { attemptId: string; note: string }) => {
      refundResolutions.push(input);
    }),
  };
  return { service, submissions, recoveries, refundResolutions };
}

beforeEach(() => {
  mockLanguage = "en";
  Dimensions.set({
    window: { width: 1_024, height: 768, scale: 2, fontScale: 1 },
    screen: { width: 1_024, height: 768, scale: 2, fontScale: 1 },
  });
});

test("恢复中心按设计展示双栏、原支付证据、历史和不阻断下一单入口", async () => {
  const { service, recoveries } = createService();
  const onBack = jest.fn();
  const screen = await render(<PaymentRecoveryScreen onBack={onBack} service={service} />);

  expect(screen.getByText("Payment recovery centre")).toBeTruthy();
  expect(screen.getByTestId("payment-recovery-list-pane")).toBeTruthy();
  expect(screen.getByTestId("payment-recovery-details-pane")).toBeTruthy();
  expect(screen.getAllByText("AU$0.99").length).toBeGreaterThan(0);
  expect(screen.getByText("2609101317495BC4")).toBeTruthy();
  expect(screen.getByText("Card payment attempt saved")).toBeTruthy();
  expect(screen.getByText("Do not charge again. Check the original provider attempt first.")).toBeTruthy();

  await fireEvent.press(screen.getByTestId("payment-recovery-recover-original"));
  await waitFor(() => expect(recoveries).toEqual([pendingRecord.id]));
  await fireEvent.press(screen.getByTestId("payment-recovery-back-to-sale"));
  expect(onBack).toHaveBeenCalledTimes(1);

  for (const testID of [
    "payment-recovery-back-to-sale",
    "payment-recovery-filter-pending",
    "payment-recovery-filter-failed",
    "payment-recovery-filter-resolved",
    "payment-recovery-refresh",
    "payment-recovery-recover-original",
    "payment-recovery-open-manual",
  ]) {
    expect(StyleSheet.flatten(screen.getByTestId(testID).props.style).minHeight)
      .toBeGreaterThanOrEqual(PAYMENT_RECOVERY_MIN_TOUCH_TARGET);
  }
});

test("新布局：左栏固定 410 宽，分段与按钮 56 高，记录行 92 高，底部两个动作 72 高", async () => {
  const { service } = createService();
  const screen = await render(<PaymentRecoveryScreen service={service} />);
  const minHeightOf = (testID: string) =>
    StyleSheet.flatten(screen.getByTestId(testID).props.style).minHeight;

  expect(StyleSheet.flatten(screen.getByTestId("payment-recovery-list-pane").props.style).width).toBe(410);
  for (const testID of [
    "payment-recovery-back-to-sale",
    "payment-recovery-filter-pending",
    "payment-recovery-filter-failed",
    "payment-recovery-filter-resolved",
    "payment-recovery-refresh",
  ]) {
    expect(minHeightOf(testID)).toBeGreaterThanOrEqual(56);
  }
  expect(minHeightOf(`payment-recovery-record-${pendingRecord.id}`)).toBeGreaterThanOrEqual(92);
  // 详情底部：恢复原支付是唯一的主按钮，人工核实在它右边，同为 72 高。
  expect(minHeightOf("payment-recovery-recover-original")).toBe(72);
  expect(minHeightOf("payment-recovery-open-manual")).toBe(72);
  // 动作固定在详情底部，不在可滚动的明细里。
  const scroll = screen.getByTestId("payment-recovery-details-scroll");
  expect(within(scroll).queryByTestId("payment-recovery-recover-original")).toBeNull();
  expect(within(scroll).queryByTestId("payment-recovery-open-manual")).toBeNull();
  expect(within(scroll).getByText("Card payment attempt saved")).toBeTruthy();
});

test("待恢复分段带数量角标，只统计尚未处理且不是明确失败的记录", async () => {
  const { service } = createService();
  const screen = await render(<PaymentRecoveryScreen service={service} />);
  expect(within(screen.getByTestId("payment-recovery-filter-pending")).getByText("1")).toBeTruthy();
  expect(within(screen.getByTestId("payment-recovery-filter-failed")).queryByText("1")).toBeNull();
  await screen.unmount();

  const failed = createService({ ...pendingRecord, status: "payment-failed" });
  const failedScreen = await render(<PaymentRecoveryScreen service={failed.service} />);
  expect(within(failedScreen.getByTestId("payment-recovery-filter-pending")).queryByText("1")).toBeNull();
});

test("三类分段切换仍然调用筛选并刷新", async () => {
  const { service } = createService();
  const screen = await render(<PaymentRecoveryScreen service={service} />);
  await waitFor(() => expect(service.refresh).toHaveBeenCalledTimes(1));
  await fireEvent.press(screen.getByTestId("payment-recovery-filter-failed"));
  expect(service.getState().filter).toBe("failed");
  expect(service.refresh).toHaveBeenCalledTimes(2);
  await fireEvent.press(screen.getByTestId("payment-recovery-filter-resolved"));
  expect(service.getState().filter).toBe("resolved");
  expect(service.refresh).toHaveBeenCalledTimes(3);
});

test("有操作进行中时返回键与两个处理动作一起禁用", async () => {
  const onBack = jest.fn();
  const { service, recoveries } = createService(pendingRecord, [], "recovering");
  const screen = await render(<PaymentRecoveryScreen onBack={onBack} service={service} />);

  const back = screen.getByTestId("payment-recovery-back-to-sale");
  expect(back.props.accessibilityState.disabled).toBe(true);
  await fireEvent.press(back);
  expect(onBack).not.toHaveBeenCalled();

  const recover = screen.getByTestId("payment-recovery-recover-original");
  expect(recover.props.accessibilityState.disabled).toBe(true);
  expect(recover).toHaveTextContent("Checking original payment…");
  await fireEvent.press(recover);
  expect(recoveries).toEqual([]);
  expect(screen.getByTestId("payment-recovery-open-manual").props.accessibilityState.disabled).toBe(true);
});

test("较窄横屏收窄左栏并保留可触达的恢复操作", async () => {
  Dimensions.set({
    window: { width: 834, height: 1_194, scale: 2, fontScale: 1 },
    screen: { width: 834, height: 1_194, scale: 2, fontScale: 1 },
  });
  const { service } = createService();
  const screen = await render(<PaymentRecoveryScreen service={service} />);
  expect(StyleSheet.flatten(screen.getByTestId("payment-recovery-list-pane").props.style).width).toBe(330);
  expect(screen.getByTestId("payment-recovery-recover-original")).toBeTruthy();
  expect(screen.getByTestId("payment-recovery-open-manual")).toBeTruthy();
});

test("人工核实弹窗的选项卡片、输入、预设、勾选和提交按钮按新尺寸放大", async () => {
  const { service } = createService();
  const screen = await render(<PaymentRecoveryScreen service={service} />);
  await fireEvent.press(screen.getByTestId("payment-recovery-open-manual"));
  await fireEvent.press(screen.getByTestId("payment-recovery-finding-paid"));
  const minHeightOf = (testID: string) =>
    StyleSheet.flatten(screen.getByTestId(testID).props.style).minHeight;

  expect(screen.getByTestId("payment-recovery-manual-modal")).toBeTruthy();
  expect(minHeightOf("payment-recovery-finding-paid")).toBeGreaterThanOrEqual(96);
  expect(minHeightOf("payment-recovery-manual-amount")).toBeGreaterThanOrEqual(56);
  expect(minHeightOf("payment-recovery-manual-note")).toBeGreaterThanOrEqual(56);
  expect(minHeightOf("payment-recovery-manual-preset-paidTerminalSuccess")).toBeGreaterThanOrEqual(48);
  expect(minHeightOf("payment-recovery-manual-confirmation")).toBeGreaterThanOrEqual(56);
  expect(minHeightOf("payment-recovery-manual-cancel")).toBeGreaterThanOrEqual(64);
  expect(minHeightOf("payment-recovery-manual-submit")).toBe(72);
});

test("核实结果：已扣款实心绿、未扣款实心红，选中一个后另一个退成浅底，仍无法确认只描边且更窄", async () => {
  const { service } = createService();
  const screen = await render(<PaymentRecoveryScreen service={service} />);
  await fireEvent.press(screen.getByTestId("payment-recovery-open-manual"));
  const styleOf = (finding: string) =>
    StyleSheet.flatten(screen.getByTestId(`payment-recovery-finding-${finding}`).props.style);
  const labelColor = (label: string) => StyleSheet.flatten(screen.getByText(label).props.style).color;

  // 都没选时两个结论都是实心，字色用 surface（深色主题下白字会看不清）。
  expect(styleOf("paid").backgroundColor).toBe(posColors.green);
  expect(styleOf("unpaid").backgroundColor).toBe(posColors.red);
  expect(labelColor("Confirmed unpaid")).toBe(posColors.surface);
  expect(styleOf("uncertain").backgroundColor).toBe(posColors.surface);
  expect(Number(styleOf("uncertain").flex)).toBeLessThan(Number(styleOf("paid").flex));
  expect(styleOf("unpaid").flex).toBe(styleOf("paid").flex);

  await fireEvent.press(screen.getByTestId("payment-recovery-finding-paid"));
  expect(styleOf("paid").backgroundColor).toBe(posColors.green);
  expect(styleOf("unpaid").backgroundColor).toBe(posColors.redSoft);
  expect(labelColor("Confirmed unpaid")).toBe(posColors.red);

  await fireEvent.press(screen.getByTestId("payment-recovery-finding-unpaid"));
  expect(styleOf("paid").backgroundColor).toBe(posColors.greenSoft);
  expect(styleOf("unpaid").backgroundColor).toBe(posColors.red);

  await fireEvent.press(screen.getByTestId("payment-recovery-finding-uncertain"));
  expect(styleOf("paid").backgroundColor).toBe(posColors.greenSoft);
  expect(styleOf("unpaid").backgroundColor).toBe(posColors.redSoft);
  expect(styleOf("uncertain").borderColor).toBe(posColors.accent);
});

test("人工核实默认三项未选且未确认，不需要证据，选好结果并确认后即可提交（已扣款还须等额金额）", async () => {
  const { service, submissions } = createService();
  const screen = await render(<PaymentRecoveryScreen service={service} />);
  await fireEvent.press(screen.getByTestId("payment-recovery-open-manual"));

  for (const finding of ["paid", "unpaid", "uncertain"]) {
    expect(screen.getByTestId(`payment-recovery-finding-${finding}`).props.accessibilityState.selected).toBe(false);
  }
  expect(screen.getByTestId("payment-recovery-manual-confirmation").props.accessibilityState.checked).toBe(false);
  expect(screen.getByTestId("payment-recovery-manual-submit").props.accessibilityState.disabled).toBe(true);
  expect(screen.getByText("Manual verification is kept separate from provider approval.", { exact: false })).toBeTruthy();

  await fireEvent.press(screen.getByTestId("payment-recovery-finding-paid"));
  await fireEvent.changeText(screen.getByTestId("payment-recovery-manual-amount"), "1.00");
  expect(screen.getByText("The verified amount must match AU$0.99.")).toBeTruthy();
  await fireEvent.changeText(screen.getByTestId("payment-recovery-manual-amount"), "0.99");
  await fireEvent.changeText(screen.getByTestId("payment-recovery-manual-note"), "  Checked terminal journal  ");
  await fireEvent.press(screen.getByTestId("payment-recovery-manual-confirmation"));

  const submit = screen.getByTestId("payment-recovery-manual-submit");
  expect(submit.props.accessibilityState.disabled).toBe(false);
  expect(screen.getByText("Verify supervisor and confirm payment")).toBeTruthy();
  await fireEvent.press(submit);

  await waitFor(() => expect(submissions).toEqual([{
    recordId: pendingRecord.id,
    finding: "paid",
    verifiedAmountCents: 99,
    note: "Checked terminal journal",
  }]));
});

test("确认未扣款不提交伪造金额，并显示完整中文主管验证文案", async () => {
  mockLanguage = "zh-CN";
  const { service, submissions } = createService();
  const screen = await render(<PaymentRecoveryScreen service={service} />);
  expect(screen.getByText("支付恢复中心")).toBeTruthy();
  expect(screen.getByText("禁止再次扣款，请先查询原支付尝试。")).toBeTruthy();
  await fireEvent.press(screen.getByTestId("payment-recovery-open-manual"));
  await fireEvent.press(screen.getByTestId("payment-recovery-finding-unpaid"));
  expect(screen.queryByTestId("payment-recovery-manual-amount")).toBeNull();
  await fireEvent.changeText(screen.getByTestId("payment-recovery-manual-note"), "核对终端流水未扣款");
  await fireEvent.press(screen.getByTestId("payment-recovery-manual-confirmation"));
  expect(screen.getByText("验证主管并确认未收款")).toBeTruthy();
  expect(screen.getByText("提交后将打开主管身份验证，只有授权成功才会保存处理结果。")).toBeTruthy();
  await fireEvent.press(screen.getByTestId("payment-recovery-manual-submit"));
  await waitFor(() => expect(submissions[0]?.verifiedAmountCents).toBeNull());
});

test("提交时隐藏人工面板让主管原生弹窗显示，授权失败后保留草稿重新打开", async () => {
  const { service } = createService();
  let rejectAuthorization: ((reason: Error) => void) | undefined;
  service.submitManualVerification = jest.fn(() => new Promise<void>((_resolve, reject) => {
    rejectAuthorization = reject;
  }));
  const screen = await render(<PaymentRecoveryScreen service={service} />);
  await fireEvent.press(screen.getByTestId("payment-recovery-open-manual"));
  await fireEvent.press(screen.getByTestId("payment-recovery-finding-paid"));
  await fireEvent.changeText(screen.getByTestId("payment-recovery-manual-amount"), "0.99");
  await fireEvent.changeText(screen.getByTestId("payment-recovery-manual-note"), "Retain this note");
  await fireEvent.press(screen.getByTestId("payment-recovery-manual-confirmation"));
  await fireEvent.press(screen.getByTestId("payment-recovery-manual-submit"));

  await waitFor(() => expect(screen.queryByTestId("payment-recovery-manual-modal")).toBeNull());
  rejectAuthorization?.(new Error("SUPERVISOR_CANCELLED"));
  await waitFor(() => expect(screen.getByTestId("payment-recovery-manual-modal")).toBeTruthy());
  expect(screen.getByTestId("payment-recovery-manual-amount").props.value).toBe("0.99");
  expect(screen.getByTestId("payment-recovery-manual-note").props.value).toBe("Retain this note");
});

test("人工未扣款与明确失败可继续原单，中英文动作准确", async () => {
  for (const language of ["en", "zh"]) {
    mockLanguage = language;
    for (const status of ["manual-unpaid", "payment-failed"] as const) {
      const { service, recoveries } = createService({ ...pendingRecord, status });
      service.setFilter(status === "manual-unpaid" ? "resolved" : "failed");
      const screen = await render(<PaymentRecoveryScreen service={service} />);
      expect(screen.getByText(language === "en" ? "Continue payment for original order" : "继续原订单付款")).toBeTruthy();
      await fireEvent.press(screen.getByTestId("payment-recovery-recover-original"));
      expect(recoveries).toEqual([pendingRecord.id]);
      if (status === "manual-unpaid") expect(screen.queryByTestId("payment-recovery-open-manual")).toBeNull();
      await screen.unmount();
    }
  }
});


test("证据输入已取消：表单里没有证据框，备注选填，不写备注也能提交", async () => {
  const { service, submissions } = createService();
  const screen = await render(<PaymentRecoveryScreen service={service} />);
  await fireEvent.press(screen.getByTestId("payment-recovery-open-manual"));
  await fireEvent.press(screen.getByTestId("payment-recovery-finding-unpaid"));
  expect(screen.queryByTestId("payment-recovery-manual-evidence")).toBeNull();
  expect(screen.getByText("Verification note (optional)")).toBeTruthy();
  await fireEvent.press(screen.getByTestId("payment-recovery-manual-confirmation"));
  const submit = screen.getByTestId("payment-recovery-manual-submit");
  expect(submit.props.accessibilityState.disabled).toBe(false);
  await fireEvent.press(submit);
  await waitFor(() => expect(submissions).toEqual([{
    recordId: pendingRecord.id,
    finding: "unpaid",
    verifiedAmountCents: null,
    note: "",
  }]));
});

test("备注预设：已扣款 2 个、未扣款 3 个、仍无法确认没有；点击追加到备注且不重复", async () => {
  const { service } = createService();
  const screen = await render(<PaymentRecoveryScreen service={service} />);
  await fireEvent.press(screen.getByTestId("payment-recovery-open-manual"));
  expect(screen.queryByTestId("payment-recovery-manual-presets")).toBeNull();

  await fireEvent.press(screen.getByTestId("payment-recovery-finding-paid"));
  expect(screen.getByText("Terminal shows payment successful")).toBeTruthy();
  expect(screen.getByText("Customer showed payment record")).toBeTruthy();
  expect(screen.queryByTestId("payment-recovery-manual-preset-unpaidTerminalOffline")).toBeNull();
  await fireEvent.press(screen.getByTestId("payment-recovery-manual-preset-paidTerminalSuccess"));
  await fireEvent.press(screen.getByTestId("payment-recovery-manual-preset-paidCustomerRecord"));
  await fireEvent.press(screen.getByTestId("payment-recovery-manual-preset-paidTerminalSuccess"));
  expect(screen.getByTestId("payment-recovery-manual-note").props.value)
    .toBe("Terminal shows payment successful; Customer showed payment record");

  await fireEvent.press(screen.getByTestId("payment-recovery-finding-unpaid"));
  for (const id of ["unpaidTerminalFailed", "unpaidTerminalOffline", "unpaidTerminalStuck"]) {
    expect(screen.getByTestId(`payment-recovery-manual-preset-${id}`)).toBeTruthy();
  }
  expect(screen.queryByTestId("payment-recovery-manual-preset-paidTerminalSuccess")).toBeNull();

  await fireEvent.press(screen.getByTestId("payment-recovery-finding-uncertain"));
  expect(screen.queryByTestId("payment-recovery-manual-presets")).toBeNull();
});

test("中文预设：刷卡机显示支付成功 / 顾客提供支付记录；未扣款：显示失败 / 离线 / 卡住了，用中文分号连接", async () => {
  mockLanguage = "zh-CN";
  const { service } = createService();
  const screen = await render(<PaymentRecoveryScreen service={service} />);
  await fireEvent.press(screen.getByTestId("payment-recovery-open-manual"));
  await fireEvent.press(screen.getByTestId("payment-recovery-finding-paid"));
  expect(screen.getByText("刷卡机显示支付成功")).toBeTruthy();
  expect(screen.getByText("顾客提供支付记录")).toBeTruthy();
  await fireEvent.press(screen.getByTestId("payment-recovery-manual-preset-paidTerminalSuccess"));
  await fireEvent.press(screen.getByTestId("payment-recovery-manual-preset-paidCustomerRecord"));
  expect(screen.getByTestId("payment-recovery-manual-note").props.value).toBe("刷卡机显示支付成功；顾客提供支付记录");
  await fireEvent.press(screen.getByTestId("payment-recovery-finding-unpaid"));
  expect(screen.getByText("刷卡机显示失败")).toBeTruthy();
  expect(screen.getByText("刷卡机离线")).toBeTruthy();
  expect(screen.getByText("刷卡机卡住了")).toBeTruthy();
});

test("M34：终端批准不同金额时展示实扣金额，禁用已收款，未收款需确认冲正后才提交", async () => {
  const record: PaymentRecoveryRecord = { ...pendingRecord, amountCents: 1_000, terminalAmountMismatchCents: 1_500 };
  const { service, submissions } = createService(record);
  const screen = await render(<PaymentRecoveryScreen service={service} />);

  expect(screen.getByTestId("payment-recovery-mismatch-warning")).toBeTruthy();
  expect(screen.getByText("Terminal charged")).toBeTruthy();
  expect(screen.getAllByText("AU$15.00").length).toBeGreaterThan(0);
  await fireEvent.press(screen.getByTestId("payment-recovery-open-manual"));

  expect(screen.getByTestId("payment-recovery-finding-paid").props.accessibilityState.disabled).toBe(true);
  // 不能选的「已扣款」必须是灰的，不能还是实心绿。
  expect(StyleSheet.flatten(screen.getByTestId("payment-recovery-finding-paid").props.style).backgroundColor)
    .toBe(posColors.disabledSurface);
  expect(screen.getByText("Register reversal required")).toBeTruthy();
  await fireEvent.press(screen.getByTestId("payment-recovery-finding-unpaid"));
  await fireEvent.changeText(screen.getByTestId("payment-recovery-manual-note"), "Terminal shows AU$15.00");
  await fireEvent.press(screen.getByTestId("payment-recovery-manual-confirmation"));
  // 缺少“终端已扣款需冲正”确认时不能提交。
  expect(screen.getByTestId("payment-recovery-manual-submit").props.accessibilityState.disabled).toBe(true);
  await fireEvent.press(screen.getByTestId("payment-recovery-manual-terminal-charge"));
  expect(screen.getByTestId("payment-recovery-manual-submit").props.accessibilityState.disabled).toBe(false);
  await fireEvent.press(screen.getByTestId("payment-recovery-manual-submit"));
  await waitFor(() => expect(submissions).toEqual([{
    recordId: pendingRecord.id,
    finding: "unpaid",
    verifiedAmountCents: null,
    note: "Terminal shows AU$15.00",
    terminalChargeAcknowledged: true,
  }]));
});

test("M34：无金额不符的记录不显示实扣警告与冲正确认", async () => {
  const { service } = createService();
  const screen = await render(<PaymentRecoveryScreen service={service} />);

  expect(screen.queryByTestId("payment-recovery-mismatch-warning")).toBeNull();
  await fireEvent.press(screen.getByTestId("payment-recovery-open-manual"));
  await fireEvent.press(screen.getByTestId("payment-recovery-finding-unpaid"));
  expect(screen.queryByTestId("payment-recovery-manual-terminal-charge")).toBeNull();
  expect(screen.getByTestId("payment-recovery-finding-paid").props.accessibilityState.disabled).toBeFalsy();
});

test("Square 退款结算：只展示结算中与被拒的退款；可立即检查，被拒的须填写退款方式后才能主管结案", async () => {
  const { service, refundResolutions } = createService(pendingRecord, [
    {
      attemptId: "refund-settling",
      returnOrderGuid: "return-order-settling",
      amountCents: 1_250,
      status: "settling",
      squareStatus: "PENDING",
      lastCheckedAtIso: null,
      registeredAtIso: "2026-10-22T01:00:00.000Z",
    },
    {
      attemptId: "refund-rejected",
      returnOrderGuid: "return-order-rejected",
      amountCents: 500,
      status: "rejected",
      squareStatus: "REJECTED",
      lastCheckedAtIso: "2026-10-22T02:00:00.000Z",
      registeredAtIso: "2026-10-22T01:30:00.000Z",
    },
  ]);
  const screen = await render(<PaymentRecoveryScreen service={service} />);

  expect(screen.getByTestId("payment-recovery-refund-settlements")).toBeTruthy();
  expect(screen.getByText("Settling · accepted by Square")).toBeTruthy();
  expect(screen.getByText("Rejected by Square · refund the customer another way")).toBeTruthy();
  expect(screen.getByText("Not checked yet")).toBeTruthy();

  await fireEvent.press(screen.getByTestId("payment-recovery-refund-check"));
  await waitFor(() => expect(service.checkRefundSettlements).toHaveBeenCalledTimes(1));

  // 没填实际退款方式时不能结案。
  await fireEvent.press(screen.getByTestId("payment-recovery-refund-resolve-refund-rejected"));
  expect(service.acknowledgeRefundSettlementFailure).not.toHaveBeenCalled();
  await fireEvent.changeText(screen.getByTestId("payment-recovery-refund-note-refund-rejected"), "  Refunded $5.00 cash  ");
  await fireEvent.press(screen.getByTestId("payment-recovery-refund-resolve-refund-rejected"));
  await waitFor(() => expect(refundResolutions).toEqual([{ attemptId: "refund-rejected", note: "Refunded $5.00 cash" }]));
  // 结算中的退款没有结案入口。
  expect(screen.queryByTestId("payment-recovery-refund-resolve-refund-settling")).toBeNull();
});

test("没有需关注的 Square 退款时不显示结算区块", async () => {
  const { service } = createService();
  const screen = await render(<PaymentRecoveryScreen service={service} />);
  expect(screen.queryByTestId("payment-recovery-refund-settlements")).toBeNull();
});

// ---- 手动刷卡移交：恢复中心对手动刷卡的强提示与入口收口 ----

const manualCardRecord: PaymentRecoveryRecord = {
  ...pendingRecord,
  id: "attempt-manual-card",
  transactionReference: "MANUAL:attempt-manual-card",
  terminalName: null,
  manualCard: true,
};

test("手动刷卡移交：手动刷卡记录显示强提示（核对刷卡机小票），不出现「人工核实付款」入口，主按钮改为补记刷卡付款", async () => {
  const { service, recoveries } = createService(manualCardRecord);
  const screen = await render(<PaymentRecoveryScreen service={service} />);

  const notice = screen.getByTestId("payment-recovery-manual-card-notice");
  expect(String(notice.props.children)).toMatch(/separate card machine/u);
  expect(String(notice.props.children)).toMatch(/Check the card machine receipt/u);
  // 没有 provider 可查：人工核实（含「已付款」）入口整体不出现。
  expect(screen.queryByTestId("payment-recovery-open-manual")).toBeNull();
  expect(screen.getByText("Record card payment and continue original order")).toBeTruthy();
  expect(screen.queryByText("Check and recover original payment")).toBeNull();

  await fireEvent.press(screen.getByTestId("payment-recovery-recover-original"));
  await waitFor(() => expect(recoveries).toEqual([manualCardRecord.id]));
});

test("手动刷卡移交：中文强提示与按钮文案", async () => {
  mockLanguage = "zh-CN";
  const { service } = createService(manualCardRecord);
  const screen = await render(<PaymentRecoveryScreen service={service} />);

  const notice = screen.getByTestId("payment-recovery-manual-card-notice");
  expect(String(notice.props.children)).toMatch(/独立刷卡机/u);
  expect(String(notice.props.children)).toMatch(/核对刷卡机小票/u);
  expect(screen.getByText("补记刷卡付款并继续原订单")).toBeTruthy();
  expect(screen.queryByTestId("payment-recovery-open-manual")).toBeNull();
});

test("手动刷卡移交：非手动刷卡记录不显示强提示，仍保留人工核实入口", async () => {
  const { service } = createService(pendingRecord);
  const screen = await render(<PaymentRecoveryScreen service={service} />);

  expect(screen.queryByTestId("payment-recovery-manual-card-notice")).toBeNull();
  expect(screen.getByTestId("payment-recovery-open-manual")).toBeTruthy();
});

// ───────────────────────── 分期移交：恢复中心「分期」分组 ─────────────────────────

const parkedRepayment: ParkedInstallmentRecord = {
  id: "10000000-0000-4000-8000-000000000001",
  ledger: "payment",
  kind: "repayment",
  amountCents: 1_000,
  method: "cash",
  cashierName: "Cashier One",
  createdAtIso: "2026-12-02T01:00:00.000Z",
};
const parkedVoid: ParkedInstallmentRecord = {
  id: "10000000-0000-4000-8000-000000000002",
  ledger: "lifecycle",
  kind: "void",
  amountCents: null,
  method: null,
  cashierName: "Cashier Two",
  createdAtIso: "2026-12-02T02:00:00.000Z",
};

function parkedService(
  records: readonly ParkedInstallmentRecord[],
  recover: (id: string) => Promise<void> = async () => undefined,
) {
  const recoverSpy = jest.fn(recover);
  const service: InstallmentParkedRecoveryService = {
    list: jest.fn(async () => records),
    recover: recoverSpy,
  };
  return { service, recoverSpy };
}

test("分期移交：恢复中心「分期」分组列出被移交的动作（类型 / 金额 / 原收银员 / 日期），不含敏感材料", async () => {
  mockLanguage = "zh";
  const { service } = parkedService([parkedRepayment, parkedVoid]);
  const { service: center } = createService();
  const screen = await render(
    <PaymentRecoveryScreen
      parkedInstallments={{ service, onRecovered: jest.fn() }}
      service={center}
    />,
  );
  await waitFor(() => {
    expect(screen.getByTestId("payment-recovery-parked-installments")).toBeTruthy();
  });
  const row = screen.getByTestId(`payment-recovery-parked-installment-${parkedRepayment.id}`);
  expect(within(row).getByText("分期续付 · 现金")).toBeTruthy();
  expect(within(row).getByText("发起人：Cashier One")).toBeTruthy();
  expect(within(row).getByText("AU$10.00")).toBeTruthy();
  const voidRow = screen.getByTestId(`payment-recovery-parked-installment-${parkedVoid.id}`);
  expect(within(voidRow).getByText("作废分期")).toBeTruthy();
  mockLanguage = "en";
});

test("分期移交：没有被移交的分期动作（或旧运行时不支持）时不显示分组", async () => {
  const { service: center } = createService();
  const { service } = parkedService([]);
  const empty = await render(
    <PaymentRecoveryScreen parkedInstallments={{ service, onRecovered: jest.fn() }} service={center} />,
  );
  await waitFor(() => {
    expect(service.list).toHaveBeenCalled();
  });
  expect(empty.queryByTestId("payment-recovery-parked-installments")).toBeNull();
  await empty.unmount();

  const legacy = await render(<PaymentRecoveryScreen service={center} />);
  expect(legacy.queryByTestId("payment-recovery-parked-installments")).toBeNull();
});

test("分期移交：点「恢复」取回成功后交给父页进入付款页既有恢复流程", async () => {
  const onRecovered = jest.fn();
  const { service, recoverSpy } = parkedService([parkedRepayment]);
  const { service: center } = createService();
  const screen = await render(
    <PaymentRecoveryScreen parkedInstallments={{ service, onRecovered }} service={center} />,
  );
  await waitFor(() => {
    expect(screen.getByTestId(`payment-recovery-parked-installment-recover-${parkedRepayment.id}`)).toBeTruthy();
  });
  await fireEvent.press(screen.getByTestId(`payment-recovery-parked-installment-recover-${parkedRepayment.id}`));
  await waitFor(() => {
    expect(onRecovered).toHaveBeenCalledTimes(1);
  });
  expect(recoverSpy).toHaveBeenCalledWith(parkedRepayment.id);
});

test("分期移交：本机已有另一笔未结分期动作时取回被拒，提示先完成当前那一笔，不进入付款页", async () => {
  mockLanguage = "zh";
  const onRecovered = jest.fn();
  const { service } = parkedService([parkedRepayment], async () => {
    throw new InstallmentParkError("INSTALLMENT_UNPARK_BLOCKED_BY_ACTIVE");
  });
  const { service: center } = createService();
  const screen = await render(
    <PaymentRecoveryScreen parkedInstallments={{ service, onRecovered }} service={center} />,
  );
  await waitFor(() => {
    expect(screen.getByTestId(`payment-recovery-parked-installment-recover-${parkedRepayment.id}`)).toBeTruthy();
  });
  await fireEvent.press(screen.getByTestId(`payment-recovery-parked-installment-recover-${parkedRepayment.id}`));
  await waitFor(() => {
    expect(screen.getByTestId("payment-recovery-parked-installments-error")).toBeTruthy();
  });
  expect(screen.getByText("本机还有另一笔未完成的分期操作，请先完成那一笔。")).toBeTruthy();
  expect(onRecovered).not.toHaveBeenCalled();
  mockLanguage = "en";
});

test("分期移交：权限不足时取回给出权限提示", async () => {
  const onRecovered = jest.fn();
  const { service } = parkedService([parkedRepayment], async () => {
    throw Object.assign(new Error("Installment permission was revoked."), { code: "authorization-declined" });
  });
  const { service: center } = createService();
  const screen = await render(
    <PaymentRecoveryScreen parkedInstallments={{ service, onRecovered }} service={center} />,
  );
  await waitFor(() => {
    expect(screen.getByTestId(`payment-recovery-parked-installment-recover-${parkedRepayment.id}`)).toBeTruthy();
  });
  await fireEvent.press(screen.getByTestId(`payment-recovery-parked-installment-recover-${parkedRepayment.id}`));
  await waitFor(() => {
    expect(screen.getByText(/do not have permission to recover/)).toBeTruthy();
  });
  expect(onRecovered).not.toHaveBeenCalled();
});

// ───────────────────────── 恢复中心「退货」分组 ─────────────────────────

const unfinishedReturn: ReturnRecoveryCenterEntry = {
  displayId: "abcd1234",
  initiatorName: "Cashier One",
  initiatedByCurrentCashier: false,
  totalRefundCents: 1250,
  status: "unknown",
};

function returnsService(entries: readonly ReturnRecoveryCenterEntry[]): UnfinishedReturnsListService {
  return { list: jest.fn(async () => entries) };
}

test("恢复中心退货：列出本机未结退货（状态 / 发起人 / 金额），点「处理退货」深链到退货页，不含敏感材料", async () => {
  mockLanguage = "zh";
  const service = returnsService([unfinishedReturn]);
  const onOpen = jest.fn();
  const { service: center } = createService();
  const screen = await render(
    <PaymentRecoveryScreen service={center} unfinishedReturns={{ service, onOpen }} />,
  );
  await waitFor(() => {
    expect(screen.getByTestId("payment-recovery-unfinished-returns")).toBeTruthy();
  });
  const row = screen.getByTestId("payment-recovery-unfinished-return-abcd1234");
  expect(within(row).getByText("退款结果未知，需要核实")).toBeTruthy();
  expect(within(row).getByText("发起人：Cashier One · #abcd1234")).toBeTruthy();
  expect(within(row).getByText("AU$12.50")).toBeTruthy();
  await fireEvent.press(screen.getByTestId("payment-recovery-unfinished-return-open-abcd1234"));
  expect(onOpen).toHaveBeenCalledTimes(1);
  mockLanguage = "en";
});

test("恢复中心退货：处理中状态与本人发起的文案（英文）", async () => {
  const service = returnsService([
    { ...unfinishedReturn, status: "processing", initiatedByCurrentCashier: true },
  ]);
  const { service: center } = createService();
  const screen = await render(
    <PaymentRecoveryScreen service={center} unfinishedReturns={{ service, onOpen: jest.fn() }} />,
  );
  await waitFor(() => {
    expect(screen.getByTestId("payment-recovery-unfinished-returns")).toBeTruthy();
  });
  expect(screen.getByText("Refund in progress")).toBeTruthy();
  expect(screen.getByText("Started by you · #abcd1234")).toBeTruthy();
  expect(screen.getByText("Handle return")).toBeTruthy();
});

test("恢复中心退货：没有未结退货（或旧运行时不支持）时不显示分组；读取失败显示提示", async () => {
  const { service: center } = createService();
  const none = returnsService([]);
  const empty = await render(
    <PaymentRecoveryScreen service={center} unfinishedReturns={{ service: none, onOpen: jest.fn() }} />,
  );
  await waitFor(() => {
    expect(none.list).toHaveBeenCalled();
  });
  expect(empty.queryByTestId("payment-recovery-unfinished-returns")).toBeNull();
  await empty.unmount();

  const legacy = await render(<PaymentRecoveryScreen service={center} />);
  expect(legacy.queryByTestId("payment-recovery-unfinished-returns")).toBeNull();
  await legacy.unmount();

  const failing: UnfinishedReturnsListService = { list: jest.fn(async () => { throw new Error("RETURN_RECOVERY_STATE_INVALID"); }) };
  const failed = await render(
    <PaymentRecoveryScreen service={center} unfinishedReturns={{ service: failing, onOpen: jest.fn() }} />,
  );
  await waitFor(() => {
    expect(failed.getByTestId("payment-recovery-unfinished-returns-error")).toBeTruthy();
  });
});

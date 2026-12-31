import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import { fireEvent, render } from "@testing-library/react-native";
import { Dimensions, StyleSheet } from "react-native";

import {
  PaymentCompleteCard,
  paymentCompleteSummary,
  type PaymentCompleteSummary,
  type PaymentReceiptQrControl,
} from "./payment-complete-card";

import { posColors } from "@/ui/theme";

jest.mock("@/ui/feedback", () => ({
  usePosSound: () => ({
    buttonSoundEnabled: false,
    play: jest.fn(),
    setButtonSoundEnabled: jest.fn(),
  }),
}));

const ORDER = "6f1d2c4e-8a3b-4f7e-9c21-5b0e7f3a9c2e";
const CASH: PaymentCompleteSummary = {
  paidCents: 3_950,
  tenderedCents: 5_000,
  changeCents: 1_050,
  methods: ["cash"],
};
const CARD: PaymentCompleteSummary = {
  paidCents: 3_950,
  tenderedCents: 0,
  changeCents: 0,
  methods: ["card", "voucher"],
};

function setWindow(width: number, height: number): void {
  const metrics = { width, height, scale: 2, fontScale: 1 };
  Dimensions.set({ window: metrics, screen: metrics });
}

beforeEach(() => setWindow(1440, 900));
afterEach(() => setWindow(750, 1334));

function card(
  summary: PaymentCompleteSummary,
  receiptQr?: PaymentReceiptQrControl,
) {
  return (
    <PaymentCompleteCard
      locale="zh"
      onPrintReceipt={jest.fn(async () => "completed" as const)}
      orderGuid={ORDER}
      {...(receiptQr ? { receiptQr } : {})}
      summary={summary}
    />
  );
}

const styleOf = (node: { props: { style?: unknown } }) =>
  StyleSheet.flatten(node.props.style as never) as Record<string, unknown>;

test("现金：找零是卡片上最大的数字；「扫码继续」只是文字提示，不能点", async () => {
  const screen = await render(card(CASH));

  const change = screen.getByTestId("payment-success-change");
  expect(change).toHaveTextContent("$10.50");
  expect(styleOf(change)).toMatchObject({
    color: posColors.accent,
    fontSize: 88,
  });
  for (const amount of ["$50.00", "$39.50"]) {
    expect(styleOf(screen.getByText(amount)).fontSize).toBeLessThan(88);
  }
  expect(styleOf(screen.getByTestId("payment-status-success"))).toMatchObject({
    backgroundColor: posColors.greenSoft,
  });
  expect(styleOf(screen.getByTestId("payment-success-print")).minHeight).toBe(72);
  expect(screen.getByTestId("payment-success-scan-hint")).toHaveTextContent(
    "扫码继续",
  );
  // 卡片上唯一的按钮是「打印小票」。
  expect(screen.getAllByRole("button")).toEqual([
    screen.getByTestId("payment-success-print"),
  ]);
  await screen.unmount();
});

test("没有现金：不显示找零，放大已收金额并列出付款方式", async () => {
  const screen = await render(card(CARD));
  expect(screen.queryByTestId("payment-success-change")).toBeNull();
  expect(screen.queryByText("应找零")).toBeNull();
  const paid = screen.getByTestId("payment-success-paid");
  expect(paid).toHaveTextContent("$39.50");
  expect(styleOf(paid).fontSize).toBe(64);
  expect(screen.getByText("银行卡")).toBeTruthy();
  expect(screen.getByText("购物券")).toBeTruthy();
  await screen.unmount();
});

test("矮屏（iPad 1180×820、安卓 1280×800）用紧凑尺寸，按钮仍不小于 64", async () => {
  setWindow(1180, 820);
  const screen = await render(card(CASH));
  expect(styleOf(screen.getByTestId("payment-success-change")).fontSize).toBe(72);
  expect(styleOf(screen.getByTestId("payment-success-print")).minHeight).toBe(64);
  await screen.unmount();
});

test("小票二维码：开关关闭时没有按钮；打开后与打印并排，显示中变绿并带状态行", async () => {
  const onToggle = jest.fn();
  const control = (patch: Partial<PaymentReceiptQrControl>) => ({
    displayAvailable: true,
    showing: false,
    failed: false,
    onToggle,
    ...patch,
  });
  const screen = await render(card(CASH));
  expect(screen.queryByTestId("payment-success-receipt-qr")).toBeNull();
  expect(screen.queryByText("客显未连接")).toBeNull();

  await screen.rerender(card(CASH, control({})));
  const button = screen.getByTestId("payment-success-receipt-qr");
  expect(screen.getByText("显示小票二维码")).toBeTruthy();
  expect(button.parent).toBe(screen.getByTestId("payment-success-print").parent);
  await fireEvent.press(button);
  expect(onToggle).toHaveBeenCalledTimes(1);

  await screen.rerender(card(CASH, control({ showing: true })));
  expect(screen.getByText("隐藏小票二维码")).toBeTruthy();
  expect(styleOf(screen.getByTestId("payment-success-receipt-qr"))).toMatchObject({
    backgroundColor: posColors.greenSoft,
  });
  expect(
    screen.getByTestId("payment-success-receipt-qr-showing"),
  ).toHaveTextContent("客显正在显示小票二维码");

  // 正在显示时客显断开：仍要能点「隐藏」。
  await screen.rerender(
    card(CASH, control({ showing: true, displayAvailable: false })),
  );
  expect(
    screen.getByTestId("payment-success-receipt-qr").props.accessibilityState,
  ).toEqual({ disabled: false });
  await screen.unmount();
});

test("小票二维码：客显未连接时置灰并说明原因；没显示成功给红色提示", async () => {
  const onToggle = jest.fn();
  const screen = await render(
    card(CASH, { displayAvailable: false, showing: false, failed: false, onToggle }),
  );
  const button = screen.getByTestId("payment-success-receipt-qr");
  expect(button.props.accessibilityState).toEqual({ disabled: true });
  expect(screen.getByText("客显未连接")).toBeTruthy();
  await fireEvent.press(button);
  expect(onToggle).not.toHaveBeenCalled();

  await screen.rerender(
    card(CASH, { displayAvailable: true, showing: false, failed: true, onToggle }),
  );
  expect(screen.queryByText("客显未连接")).toBeNull();
  expect(
    styleOf(screen.getByText("客显未能显示小票二维码，请重试。")).color,
  ).toBe(posColors.red);
  await screen.unmount();
});

test("充气预定：没传就完全不出现；传了排在「打印小票」前面，已登记的改成查看", async () => {
  const onPress = jest.fn();
  const withBalloon = (booked: boolean) => (
    <PaymentCompleteCard
      balloonBooking={{
        booked,
        label: booked ? "查看预定" : "充气预定",
        message: booked ? "已预定充气" : "这一单有 4 件要充气，要预约取货时间吗？",
        onPress,
      }}
      locale="zh"
      onPrintReceipt={jest.fn(async () => "completed" as const)}
      orderGuid={ORDER}
      summary={CASH}
    />
  );
  const screen = await render(card(CASH));
  expect(screen.queryByTestId("payment-success-balloon")).toBeNull();
  expect(screen.queryByTestId("payment-success-balloon-booking")).toBeNull();

  await screen.rerender(withBalloon(false));
  expect(screen.getByTestId("payment-success-balloon")).toHaveTextContent(
    "这一单有 4 件要充气，要预约取货时间吗？",
  );
  // 找零仍然是最大的数字，不被提示条挤小。
  expect(styleOf(screen.getByTestId("payment-success-change")).fontSize).toBe(88);
  expect(screen.getAllByRole("button")).toEqual([
    screen.getByTestId("payment-success-balloon-booking"),
    screen.getByTestId("payment-success-print"),
  ]);
  await fireEvent.press(screen.getByTestId("payment-success-balloon-booking"));
  expect(onPress).toHaveBeenCalledTimes(1);

  await screen.rerender(withBalloon(true));
  expect(screen.getByText("查看预定")).toBeTruthy();
  await screen.unmount();
});

test("金额口径：已收 = 应付 − 剩余；没有现金实收时找零按 0；付款方式去重", () => {
  const aud = (cents: number) => ({ currency: "AUD" as const, cents });
  const tender = (tenderGuid: string, method: "cash" | "card") => ({
    tenderGuid,
    method,
    amount: aud(1_000),
    reversible: false,
  });
  const state = (cash: {
    tenderedCents: number;
    appliedCents: number;
    changeCents: number;
  }) =>
    ({
      total: aud(5_000),
      remaining: aud(1_000),
      tenders: [tender("a", "card"), tender("b", "card"), tender("c", "cash")],
      checkout: { cash },
    }) as unknown as Parameters<typeof paymentCompleteSummary>[0];

  expect(
    paymentCompleteSummary(
      state({ tenderedCents: 2_000, appliedCents: 1_000, changeCents: 1_000 }),
    ),
  ).toEqual({
    paidCents: 4_000,
    tenderedCents: 2_000,
    changeCents: 1_000,
    methods: ["card", "cash"],
  });
  expect(
    paymentCompleteSummary(
      state({ tenderedCents: 0, appliedCents: 0, changeCents: 300 }),
    ).changeCents,
  ).toBe(0);
});

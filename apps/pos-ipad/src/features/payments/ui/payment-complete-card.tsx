import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useEffect, useRef, useState } from "react";
import {
  Text,
  View,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from "react-native";

import {
  paymentText,
  type PaymentCopyKey,
  type PaymentLocale,
} from "./payment-copy";
import type { PaymentPresenterState } from "./payment-presenter";

import type { TenderMethod } from "@/core/contracts";
import { reportSwallowedError } from "@/core/logging/swallowed-error-log";
// 卡片长在收银页上：金额写法跟收银页一致（中文也是「$」，不是付款页的「AU$」）。
import { formatAud } from "@/features/sales/ui/sales-presenter";
import { PosButton } from "@/ui/controls/pos-button";
import { usePosViewport } from "@/ui/shell/pos-viewport-fit";
import { createPosStyles, posColors, usePosThemeVersion } from "@/ui/theme";

export type PaymentReceiptPrintOutcome = "completed" | "unknown" | "failed";

export type PaymentReceiptPrintState = "idle" | "printing" | PaymentReceiptPrintOutcome;

/**
 * 「显示小票二维码」按钮的控制面（由路由层接好开关、客显状态与运行时服务后传入）。
 * 不传 = 开关关闭或这张单不适用：卡片上完全不出现这个按钮。
 */
export type PaymentReceiptQrControl = Readonly<{
  /** 外接客显已连接且就绪；否则按钮置灰并提示「客显未连接」。 */
  displayAvailable: boolean;
  /** 客显此刻正在显示这张单的小票二维码。 */
  showing: boolean;
  /** 上一次点「显示」后客显没能切过去（发布失败 / 明细对不上）。 */
  failed: boolean;
  onToggle(): void;
}>;

/**
 * 「充气预定」按钮（由收银页按开关和这一单的商品算好后传入）。
 * 不传 = 开关关闭或这一单没有要充气的商品：卡片上完全不出现。
 */
export type PaymentBalloonBookingControl = Readonly<{
  /** 「这一单有 4 件要充气……」或「已预定充气：……」。 */
  message: string;
  label: string;
  /** 已经登记过：按钮变成「查看预定」，不再是主按钮。 */
  booked: boolean;
  onPress(): void;
}>;

/** 卡片上的金额；付款页与收银页共用同一口径。 */
export type PaymentCompleteSummary = Readonly<{
  paidCents: number;
  /** 实收现金；没收现金为 0，这时不显示找零。 */
  tenderedCents: number;
  changeCents: number;
  /** 用到的付款方式（去重、按付款顺序）。 */
  methods: readonly TenderMethod[];
}>;

export function paymentCompleteSummary(
  state: Pick<
    PaymentPresenterState,
    "checkout" | "remaining" | "tenders" | "total"
  >,
): PaymentCompleteSummary {
  const { cash } = state.checkout;
  return {
    paidCents: Math.max(0, state.total.cents - state.remaining.cents),
    tenderedCents: cash.tenderedCents,
    // 有现金实收才有找零。
    changeCents: cash.tenderedCents > 0 ? cash.changeCents : 0,
    methods: [...new Set(state.tenders.map((tender) => tender.method))],
  };
}

/** 矮于这个高度（iPad 横屏、1280×800 安卓）购物车位置放不下大号，改用紧凑尺寸。 */
const COMPACT_VIEWPORT_HEIGHT = 860;

const METHOD_ICON: Record<
  TenderMethod,
  "cash" | "credit-card-outline" | "ticket-percent-outline"
> = {
  cash: "cash",
  card: "credit-card-outline",
  voucher: "ticket-percent-outline",
};

/**
 * 「打印小票」按钮的状态：同一时间只发一次；换单或卸载后，迟到的结果一律作废。
 * 「支付完成」卡片和收银屏消息卡片顶部的「刚收那单」共用。
 */
export function useCompletedReceiptPrint(
  orderGuid: string,
  onPrintReceipt?: (orderGuid: string) => Promise<PaymentReceiptPrintOutcome>,
): Readonly<{
  printState: PaymentReceiptPrintState;
  printReceipt(): Promise<void>;
}> {
  const [printState, setPrintState] = useState<PaymentReceiptPrintState>("idle");
  const printInFlightRef = useRef(false);
  const printGenerationRef = useRef(0);

  useEffect(() => {
    printGenerationRef.current += 1;
    printInFlightRef.current = false;
    setPrintState("idle");
    return () => {
      // 订单切换或卸载时使在途结果失效，禁止迟到 Promise 写回旧卡片。
      printGenerationRef.current += 1;
      printInFlightRef.current = false;
    };
  }, [orderGuid]);

  const handlePrintReceipt = async () => {
    if (!onPrintReceipt || printInFlightRef.current) return;
    printInFlightRef.current = true;
    const generation = printGenerationRef.current;
    setPrintState("printing");
    try {
      const result = await onPrintReceipt(orderGuid);
      if (generation === printGenerationRef.current) {
        setPrintState(result);
      }
    } catch (error) {
      // 「打印小票」只显示失败；记下补打异常（打印机 / 查单 / 渲染）便于远程定位。
      reportSwallowedError({
        area: "payment",
        action: "success-print-receipt",
        error,
        context: { orderGuid },
      });
      if (generation === printGenerationRef.current) {
        setPrintState("failed");
      }
    } finally {
      if (generation === printGenerationRef.current) {
        printInFlightRef.current = false;
      }
    }
  };
  return { printState, printReceipt: handlePrintReceipt };
}

/**
 * 「支付完成」卡片：付款完成后盖在收银页购物车的位置，键盘和功能键照常可用。
 * 只放收银员当下要用的：找零、已收金额、打印小票、小票二维码、扫码继续。
 */
export function PaymentCompleteCard({
  balloonBooking,
  locale,
  onPrintReceipt,
  orderGuid,
  receiptQr,
  style,
  summary,
}: Readonly<{
  balloonBooking?: PaymentBalloonBookingControl;
  locale: PaymentLocale;
  onPrintReceipt?(orderGuid: string): Promise<PaymentReceiptPrintOutcome>;
  orderGuid: string;
  receiptQr?: PaymentReceiptQrControl;
  style?: StyleProp<ViewStyle>;
  summary: PaymentCompleteSummary;
}>) {
  usePosThemeVersion();
  const compact = usePosViewport().height < COMPACT_VIEWPORT_HEIGHT;
  const t = (key: PaymentCopyKey) => paymentText(locale, key);
  const { printReceipt, printState } = useCompletedReceiptPrint(
    orderGuid,
    onPrintReceipt,
  );

  const hasCash = summary.tenderedCents > 0;
  const buttonSize = compact ? "button" : "large";

  return (
    <View style={[styles.card, style]} testID="payment-complete-card">
      <View
        accessibilityRole="summary"
        style={[styles.header, compact && styles.headerCompact]}
        testID="payment-status-success"
      >
        <MaterialCommunityIcons
          accessible={false}
          color={posColors.green}
          name="check-circle"
          size={compact ? 38 : 48}
        />
        <Text style={[styles.title, compact && styles.titleCompact]}>
          {t("status.success.title")}
        </Text>
        {hasCash ? (
          <View style={styles.headerAmount}>
            <Text style={styles.label}>{t("success.paidTotal")}</Text>
            <Text
              adjustsFontSizeToFit
              numberOfLines={1}
              style={[styles.paid, compact && styles.paidCompact]}
              testID="payment-success-paid"
            >
              {formatAud(summary.paidCents, locale)}
            </Text>
          </View>
        ) : null}
      </View>

      <View style={[styles.body, compact && styles.bodyCompact]}>
        {hasCash ? (
          <View style={styles.amounts} testID="payment-success-settlement">
            <View style={styles.amountsSide}>
              <Text style={styles.label}>{t("success.cashTendered")}</Text>
              <Text
                adjustsFontSizeToFit
                numberOfLines={1}
                style={[styles.tendered, compact && styles.tenderedCompact]}
              >
                {formatAud(summary.tenderedCents, locale)}
              </Text>
            </View>
            <View style={styles.amountsMain}>
              <Text style={styles.changeLabel}>{t("success.changeDue")}</Text>
              {/* 找零是整个屏幕最大的数字，收银员低头找钱时不用找。 */}
              <Text
                adjustsFontSizeToFit
                numberOfLines={1}
                style={[styles.change, compact && styles.changeCompact]}
                testID="payment-success-change"
              >
                {formatAud(summary.changeCents, locale)}
              </Text>
            </View>
          </View>
        ) : (
          <View style={styles.amounts} testID="payment-success-settlement">
            <View style={[styles.amountsSide, styles.methods]}>
              {summary.methods.map((method) => (
                <View key={method} style={styles.method}>
                  <MaterialCommunityIcons
                    accessible={false}
                    color={posColors.mutedInk}
                    name={METHOD_ICON[method]}
                    size={24}
                  />
                  <Text style={styles.methodText}>{t(`method.${method}`)}</Text>
                </View>
              ))}
            </View>
            <View style={styles.amountsMain}>
              <Text style={styles.label}>{t("success.paidTotal")}</Text>
              <Text
                adjustsFontSizeToFit
                numberOfLines={1}
                style={[styles.paidLarge, compact && styles.paidLargeCompact]}
                testID="payment-success-paid"
              >
                {formatAud(summary.paidCents, locale)}
              </Text>
            </View>
          </View>
        )}

        {receiptQr ? (
          // 点了客显才显示二维码；再点一次收起。客显没连上时按钮置灰并说明原因。
          receiptQr.showing ? (
            <StatusLine
              color={posColors.green}
              icon="monitor-eye"
              testID="payment-success-receipt-qr-showing"
              text={t("success.receiptQr.showing")}
            />
          ) : !receiptQr.displayAvailable ? (
            <StatusLine
              color={posColors.mutedInk}
              testID="payment-success-receipt-qr-disconnected"
              text={t("success.receiptQr.displayDisconnected")}
            />
          ) : receiptQr.failed ? (
            <StatusLine
              color={posColors.red}
              testID="payment-success-receipt-qr-failed"
              text={t("success.receiptQr.failed")}
            />
          ) : null
        ) : null}
        {printState !== "idle" ? (
          <StatusLine
            color={printStateColor(printState)}
            testID="payment-success-print-status"
            text={t(`success.print.${printState}`)}
          />
        ) : null}

        {balloonBooking ? (
          <View
            style={[
              styles.balloon,
              balloonBooking.booked && styles.balloonBooked,
            ]}
            testID="payment-success-balloon"
          >
            <MaterialCommunityIcons
              accessible={false}
              color={balloonBooking.booked ? posColors.green : posColors.accent}
              name={balloonBooking.booked ? "check-circle" : "balloon"}
              size={22}
            />
            <Text
              style={[
                styles.balloonText,
                balloonBooking.booked && styles.balloonTextBooked,
              ]}
            >
              {balloonBooking.message}
            </Text>
          </View>
        ) : null}

        <View style={styles.actions}>
          {balloonBooking ? (
            <PosButton
              fill
              icon="balloon"
              label={balloonBooking.label}
              onPress={balloonBooking.onPress}
              size={buttonSize}
              sound="navigate"
              testID="payment-success-balloon-booking"
              tone={balloonBooking.booked ? "secondary" : "primary"}
            />
          ) : null}
          <PosButton
            disabled={!onPrintReceipt || printState === "printing"}
            fill
            icon="printer-outline"
            label={t("action.printReceipt")}
            onPress={() => {
              void printReceipt();
            }}
            size={buttonSize}
            sound="tap"
            testID="payment-success-print"
          />
          {receiptQr ? (
            <PosButton
              // 正在显示时始终可点（要能收起）；没显示时客显不可用就置灰。
              disabled={!receiptQr.showing && !receiptQr.displayAvailable}
              fill
              icon={receiptQr.showing ? "eye-off-outline" : "qrcode"}
              label={t(
                receiptQr.showing
                  ? "action.hideReceiptQr"
                  : "action.showReceiptQr",
              )}
              onPress={receiptQr.onToggle}
              size={buttonSize}
              sound="tap"
              testID="payment-success-receipt-qr"
              tone={receiptQr.showing ? "success" : "secondary"}
            />
          ) : null}
        </View>
        {/* 只是提示，不是按钮（2026-12-19 用户要求）：直接扫下一件商品，卡片会自动关闭。 */}
        <View style={styles.scanHint} testID="payment-success-scan-hint">
          <MaterialCommunityIcons
            accessible={false}
            color={posColors.mutedInk}
            name="barcode-scan"
            size={26}
          />
          <Text style={styles.scanHintText}>
            {t("success.scanToContinue")}
          </Text>
        </View>
      </View>
    </View>
  );
}

function StatusLine({
  color,
  icon,
  testID,
  text,
}: Readonly<{
  color: string;
  icon?: "monitor-eye";
  testID: string;
  text: string;
}>) {
  const textStyle: StyleProp<TextStyle> = [styles.status, { color }];
  return (
    <View style={styles.statusRow} testID={testID}>
      {icon ? (
        <MaterialCommunityIcons
          accessible={false}
          color={color}
          name={icon}
          size={20}
        />
      ) : null}
      <Text accessibilityLiveRegion="polite" style={textStyle}>
        {text}
      </Text>
    </View>
  );
}

export function printStateColor(
  state: Exclude<PaymentReceiptPrintState, "idle">,
): string {
  switch (state) {
    case "printing":
      return posColors.blue;
    case "completed":
      return posColors.green;
    case "unknown":
      return posColors.yellowInk;
    case "failed":
      return posColors.red;
  }
}

const styles = createPosStyles((colors) => ({
  card: {
    backgroundColor: colors.surface,
    borderColor: colors.greenBorder,
    borderRadius: 16,
    borderWidth: 1,
    overflow: "hidden",
  },
  header: {
    alignItems: "center",
    backgroundColor: colors.greenSoft,
    borderBottomColor: colors.greenBorder,
    borderBottomWidth: 1,
    flexDirection: "row",
    gap: 16,
    minHeight: 84,
    paddingHorizontal: 24,
    paddingVertical: 14,
  },
  headerCompact: {
    gap: 12,
    minHeight: 64,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  title: {
    color: colors.green,
    flex: 1,
    fontSize: 28,
    fontWeight: "900",
  },
  titleCompact: {
    fontSize: 24,
  },
  headerAmount: {
    alignItems: "flex-end",
    flexShrink: 1,
  },
  label: {
    color: colors.mutedInk,
    fontSize: 15,
    fontWeight: "800",
  },
  paid: {
    color: colors.ink,
    fontSize: 28,
    fontVariant: ["tabular-nums"],
    fontWeight: "900",
    lineHeight: 34,
  },
  paidCompact: {
    fontSize: 24,
    lineHeight: 29,
  },
  body: {
    gap: 12,
    padding: 24,
  },
  bodyCompact: {
    gap: 10,
    padding: 16,
  },
  amounts: {
    alignItems: "flex-end",
    flexDirection: "row",
    gap: 16,
    justifyContent: "space-between",
    paddingBottom: 8,
  },
  amountsSide: {
    flex: 1,
    minWidth: 0,
    paddingBottom: 8,
  },
  amountsMain: {
    alignItems: "flex-end",
    flex: 2,
    minWidth: 0,
  },
  tendered: {
    color: colors.ink,
    fontSize: 30,
    fontVariant: ["tabular-nums"],
    fontWeight: "900",
    lineHeight: 38,
  },
  tenderedCompact: {
    fontSize: 26,
    lineHeight: 32,
  },
  changeLabel: {
    color: colors.accent,
    fontSize: 20,
    fontWeight: "900",
  },
  change: {
    color: colors.accent,
    fontSize: 88,
    fontVariant: ["tabular-nums"],
    fontWeight: "900",
    letterSpacing: -2,
    lineHeight: 94,
  },
  changeCompact: {
    fontSize: 72,
    lineHeight: 78,
  },
  paidLarge: {
    color: colors.ink,
    fontSize: 64,
    fontVariant: ["tabular-nums"],
    fontWeight: "900",
    letterSpacing: -1.5,
    lineHeight: 72,
  },
  paidLargeCompact: {
    fontSize: 56,
    lineHeight: 62,
  },
  methods: {
    gap: 6,
  },
  method: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
  },
  methodText: {
    color: colors.ink,
    flexShrink: 1,
    fontSize: 20,
    fontWeight: "800",
  },
  statusRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
  },
  status: {
    flexShrink: 1,
    fontSize: 15,
    fontWeight: "800",
    lineHeight: 21,
  },
  balloon: {
    alignItems: "center",
    backgroundColor: colors.accentSoft,
    borderRadius: 12,
    flexDirection: "row",
    gap: 12,
    minHeight: 46,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  balloonBooked: {
    backgroundColor: colors.greenSoft,
  },
  balloonText: {
    color: colors.accent,
    flexShrink: 1,
    fontSize: 17,
    fontWeight: "800",
    lineHeight: 23,
  },
  balloonTextBooked: {
    color: colors.green,
  },
  actions: {
    flexDirection: "row",
    gap: 12,
  },
  scanHint: {
    alignItems: "center",
    flexDirection: "row",
    gap: 10,
    justifyContent: "center",
    paddingTop: 8,
  },
  scanHintText: {
    color: colors.mutedInk,
    flexShrink: 1,
    fontSize: 22,
    fontWeight: "800",
    lineHeight: 30,
  },
}));

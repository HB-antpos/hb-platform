import { MaterialCommunityIcons } from "@expo/vector-icons";
import { Text, View } from "react-native";

import {
  printStateColor,
  useCompletedReceiptPrint,
  type PaymentCompleteSummary,
  type PaymentReceiptPrintOutcome,
} from "@/features/payments/ui/payment-complete-card";
import {
  paymentText,
  type PaymentCopyKey,
  type PaymentLocale,
} from "@/features/payments/ui/payment-copy";
import { formatAud } from "@/features/sales/ui/sales-presenter";
import { PosButton } from "@/ui/controls/pos-button";
import { createPosStyles, posColors, usePosThemeVersion } from "@/ui/theme";

/** 刚收完的那一单：和收银页「支付完成」卡片同一份数据。 */
export type ScreenMessageCompletedSale = Readonly<{
  orderGuid: string;
  summary: PaymentCompleteSummary;
  locale: PaymentLocale;
  /** 没有补打能力时为 undefined，按钮置灰。 */
  onPrintReceipt:
    | ((orderGuid: string) => Promise<PaymentReceiptPrintOutcome>)
    | undefined;
}>;

/**
 * 消息卡片最上面的「刚收那单」。
 * 收完就弹的卡片会盖住收银页的「支付完成」卡片，找零和打印小票必须在这里照样看得到、点得到。
 */
export function ScreenMessageCompletedSaleBar({
  sale,
}: Readonly<{ sale: ScreenMessageCompletedSale }>) {
  usePosThemeVersion();
  const { locale, onPrintReceipt, orderGuid, summary } = sale;
  const { printReceipt, printState } = useCompletedReceiptPrint(
    orderGuid,
    onPrintReceipt,
  );
  const t = (key: PaymentCopyKey) => paymentText(locale, key);

  return (
    <View style={styles.bar} testID="screen-message-completed-sale">
      <View style={styles.row}>
        <MaterialCommunityIcons
          accessible={false}
          color={posColors.green}
          name="check-circle"
          size={28}
        />
        <View style={styles.paid}>
          <Text style={styles.title}>{t("status.success.title")}</Text>
          <Text style={styles.amount} testID="screen-message-completed-paid">
            {formatAud(summary.paidCents, locale)}
          </Text>
        </View>
        {/* 没收现金就没有找零。 */}
        {summary.tenderedCents > 0 ? (
          <View style={styles.changeGroup}>
            <Text style={styles.changeLabel}>{t("success.changeDue")}</Text>
            <Text style={styles.change} testID="screen-message-completed-change">
              {formatAud(summary.changeCents, locale)}
            </Text>
          </View>
        ) : null}
        <PosButton
          disabled={!onPrintReceipt || printState === "printing"}
          // 和卡片上另外两个按钮一样不参与键盘焦点，扫码枪的回车不会误触发打印。
          focusable={false}
          icon="printer-outline"
          label={t("action.printReceipt")}
          onPress={() => {
            void printReceipt();
          }}
          size="medium"
          sound="tap"
          testID="screen-message-completed-print"
        />
      </View>
      {printState !== "idle" ? (
        <Text
          accessibilityLiveRegion="polite"
          style={[styles.status, { color: printStateColor(printState) }]}
          testID="screen-message-completed-print-status"
        >
          {t(`success.print.${printState}`)}
        </Text>
      ) : null}
    </View>
  );
}

const styles = createPosStyles((colors) => ({
  bar: {
    backgroundColor: colors.greenSoft,
    borderBottomColor: colors.greenBorder,
    borderBottomWidth: 1,
    gap: 6,
    paddingHorizontal: 26,
    paddingVertical: 10,
  },
  row: { alignItems: "center", flexDirection: "row", gap: 14 },
  paid: {
    alignItems: "baseline",
    flex: 1,
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
    minWidth: 0,
  },
  title: { color: colors.green, fontSize: 18, fontWeight: "800" },
  amount: {
    color: colors.ink,
    fontSize: 18,
    fontVariant: ["tabular-nums"],
    fontWeight: "800",
  },
  changeGroup: { alignItems: "baseline", flexDirection: "row", gap: 10 },
  changeLabel: { color: colors.ink, fontSize: 17, fontWeight: "700" },
  // 找零是这一条里最大的字：收银员低头找钱时一眼看到。
  change: {
    color: colors.accent,
    fontSize: 34,
    fontVariant: ["tabular-nums"],
    fontWeight: "900",
  },
  status: { fontSize: 14, fontWeight: "700" },
}));

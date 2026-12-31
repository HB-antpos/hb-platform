import { Text, View } from "react-native";

import { dailyCloseText, type DailyCloseLocale } from "./daily-close-copy";
import { money, tenderName } from "./daily-close-format";

import type { DailyCloseTenderBreakdown } from "@/core/contracts";
import { createPosStyles, usePosThemeVersion } from "@/ui/theme";

/** 付款方式表：销售 / 退款 / 净额三列；点钞页的汇总和结果页共用。 */
export function TenderTable({
  compact,
  firstColumnLabel,
  locale,
  rowTestIDPrefix,
  tenders,
  testID,
}: Readonly<{
  compact: boolean;
  firstColumnLabel: string;
  locale: DailyCloseLocale;
  rowTestIDPrefix: string;
  tenders: readonly DailyCloseTenderBreakdown[];
  testID?: string;
}>) {
  usePosThemeVersion();
  return (
    <View testID={testID}>
      <View style={styles.tenderHeader}>
        <Text
          numberOfLines={2}
          style={[styles.tenderHeadText, styles.tenderMethodCell]}
        >
          {firstColumnLabel}
        </Text>
        <Text
          numberOfLines={1}
          style={[styles.tenderHeadText, styles.tenderSalesCell]}
        >
          {dailyCloseText(locale, "tender.sales")}
        </Text>
        <Text
          numberOfLines={1}
          style={[styles.tenderHeadText, styles.tenderRefundCell]}
        >
          {dailyCloseText(locale, "tender.refunds")}
        </Text>
        <Text
          numberOfLines={1}
          style={[styles.tenderHeadText, styles.tenderNetCell]}
        >
          {dailyCloseText(locale, "tender.net")}
        </Text>
      </View>
      {tenders.map((tender) => (
        <TenderRow
          compact={compact}
          key={tender.method}
          locale={locale}
          tender={tender}
          testID={`${rowTestIDPrefix}-${tender.method}`}
        />
      ))}
    </View>
  );
}

function TenderRow({
  compact,
  locale,
  tender,
  testID,
}: Readonly<{
  compact: boolean;
  locale: DailyCloseLocale;
  tender: DailyCloseTenderBreakdown;
  testID: string;
}>) {
  usePosThemeVersion();
  return (
    <View
      style={[styles.tenderRow, compact && styles.tenderRowCompact]}
      testID={testID}
    >
      <Text
        numberOfLines={2}
        style={[styles.tenderText, styles.tenderMethodCell]}
      >
        {tenderName(tender.method, locale)}
      </Text>
      <Text
        adjustsFontSizeToFit
        numberOfLines={1}
        style={[styles.tenderText, styles.tenderAmount, styles.tenderSalesCell]}
      >
        {money(tender.salesCents)}
      </Text>
      <Text
        adjustsFontSizeToFit
        numberOfLines={1}
        style={[
          styles.tenderText,
          styles.tenderAmount,
          styles.tenderRefundCell,
          // 有退款时标红，没有退款的 $0.00 保持普通颜色。
          tender.refundCents !== 0 && styles.tenderRefunded,
        ]}
      >
        {money(tender.refundCents)}
      </Text>
      <Text
        adjustsFontSizeToFit
        numberOfLines={1}
        style={[
          styles.tenderText,
          styles.tenderAmount,
          styles.tenderNetCell,
          styles.tenderNet,
        ]}
      >
        {money(tender.netCents)}
      </Text>
    </View>
  );
}

const styles = createPosStyles((colors) => ({
  tenderHeader: {
    alignItems: "center",
    flexDirection: "row",
    minHeight: 24,
  },
  tenderRow: {
    alignItems: "center",
    borderTopColor: colors.border,
    borderTopWidth: 1,
    flexDirection: "row",
    minHeight: 32,
  },
  tenderHeadText: {
    color: colors.mutedInk,
    fontSize: 12.5,
    fontWeight: "800",
  },
  tenderRowCompact: {
    minHeight: 26,
  },
  tenderText: {
    color: colors.ink,
    fontSize: 15,
    fontWeight: "700",
  },
  tenderAmount: {
    fontVariant: ["tabular-nums"],
  },
  tenderMethodCell: {
    flex: 1,
    minWidth: 0,
  },
  tenderSalesCell: {
    textAlign: "right",
    width: 84,
  },
  tenderRefundCell: {
    textAlign: "right",
    width: 66,
  },
  tenderNetCell: {
    textAlign: "right",
    // 净额字重最大、也最宽：多留一点，不和退款列贴在一起。
    width: 90,
  },
  tenderRefunded: {
    color: colors.red,
  },
  tenderNet: {
    fontWeight: "900",
  },
}));

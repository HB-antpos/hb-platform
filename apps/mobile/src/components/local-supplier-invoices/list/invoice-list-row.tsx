import type { ReactNode } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { Text } from "react-native-paper";
import { formatDateTime } from "@/components/local-supplier-invoices/invoice-detail-format";
import { getCreatedLocalDate, getOrderDate, getSupplierDisplayName } from "@/modules/local-supplier-invoices/list-view";
import { getInvoiceInboundStatusLabel, type LocalSupplierInvoice } from "@/modules/local-supplier-invoices/types";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS } from "@/shared/theme/tokens";

export function formatListMoney(value?: number | null) {
  if (value == null || Number.isNaN(value)) return "--";
  const text = Math.abs(value).toLocaleString("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${value < 0 ? "-" : ""}$${text}`;
}

/** 同一年只显示月-日；跨年带上年份，避免把明年 1 月的单看成今年的。 */
function shortDate(date: string, year: number) {
  return date.startsWith(`${year}-`) ? date.slice(5) : date;
}

/**
 * 列表的一行：供应商 + 金额、分店 + 单号，第三行只放需要注意的信息。
 * 「未入库」是绝大多数单据的状态，不显示；只有部分入库 / 已入库才标出来。
 */
export function InvoiceListRow({ invoice, dateBy, timeOnly, onPress }: {
  invoice: LocalSupplierInvoice;
  /** 右侧显示哪个日期，与列表分组一致；另一个日期不同时放到第三行。 */
  dateBy: "createdAt" | "orderDate";
  /** 今天 / 昨天组的标题已经写了日期，行内只显示时间。 */
  timeOnly: boolean;
  onPress: () => void;
}) {
  const { t } = useAppTranslation("localSupplierInvoices");
  const year = new Date().getFullYear();
  const created = getCreatedLocalDate(invoice.createdAt);
  const ordered = getOrderDate(invoice.orderDate);
  const supplierName = getSupplierDisplayName(invoice) || "--";
  const right = dateBy === "orderDate"
    ? (ordered ? shortDate(ordered, year) : "--")
    : timeOnly ? formatDateTime(invoice.createdAt).slice(11) : created ? shortDate(created, year) : "--";
  const inbound = getInvoiceInboundStatusLabel(invoice.inboundStatus);
  const showsInbound = inbound === "partial" || inbound === "received";

  const meta: ReactNode[] = [];
  const push = (key: string, text: string, style?: object) => meta.push(
    <Text key={key} style={[styles.meta, style]}>{text}</Text>,
  );
  if (invoice.isProductChecked === false) {
    push("check", invoice.uncheckedDetailCount > 0
      ? t("labels.checkPendingCount", { count: invoice.uncheckedDetailCount })
      : t("labels.checkPending"), styles.warning);
  }
  if (invoice.newProductDetailCount > 0) push("new", t("labels.newProductCount", { count: invoice.newProductDetailCount }), styles.info);
  if (created !== ordered) {
    if (dateBy === "createdAt" && ordered) push("order", t("list.orderedOn", { date: shortDate(ordered, year) }));
    if (dateBy === "orderDate" && created) push("created", t("list.createdOn", { date: shortDate(created, year) }));
  }
  if (invoice.priceIncreaseItemCount > 0) push("up", `${t("labels.priceIncrease")} ${invoice.priceIncreaseItemCount}`, styles.danger);
  if (invoice.priceDecreaseItemCount > 0) push("down", `${t("labels.priceDecrease")} ${invoice.priceDecreaseItemCount}`, styles.success);
  if (showsInbound) push("inbound", t(`labels.inboundStatusValues.${inbound}`), inbound === "received" ? styles.success : styles.warning);
  if (showsInbound && invoice.receivedTotalAmount != null) push("received", `${t("labels.receivedAmount")} ${formatListMoney(invoice.receivedTotalAmount)}`);

  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
      <View style={styles.line}>
        <Text style={styles.supplier} numberOfLines={1}>{supplierName}</Text>
        <Text style={styles.amount}>{formatListMoney(invoice.totalAmount)}</Text>
      </View>
      <View style={styles.line}>
        <Text style={[styles.secondary, styles.flex]} numberOfLines={1}>
          {invoice.storeName || invoice.storeCode || "--"} · {invoice.invoiceNo || invoice.invoiceGuid}
        </Text>
        <Text style={styles.secondary}>{right}</Text>
      </View>
      {meta.length ? <View style={styles.metaRow}>{meta}</View> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { minHeight: 68, justifyContent: "center", gap: 3, paddingHorizontal: 16, paddingVertical: 11, backgroundColor: HB_COLORS.white, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: HB_COLORS.outline },
  pressed: { backgroundColor: HB_COLORS.surfaceMuted },
  line: { flexDirection: "row", alignItems: "baseline", gap: 12 },
  flex: { flex: 1 },
  supplier: { flex: 1, fontSize: 16, lineHeight: 22, fontWeight: "600", color: HB_COLORS.textPrimary },
  amount: { fontSize: 16, lineHeight: 22, fontWeight: "600", color: HB_COLORS.textPrimary, fontVariant: ["tabular-nums"] },
  secondary: { fontSize: 13.5, lineHeight: 19, color: HB_COLORS.textSecondary, fontVariant: ["tabular-nums"] },
  metaRow: { flexDirection: "row", flexWrap: "wrap", columnGap: 12, rowGap: 2, marginTop: 2 },
  meta: { fontSize: 13, lineHeight: 18, color: HB_COLORS.textSecondary, fontVariant: ["tabular-nums"] },
  warning: { color: HB_COLORS.warning, fontWeight: "600" },
  info: { color: HB_COLORS.action, fontWeight: "600" },
  danger: { color: HB_COLORS.danger, fontWeight: "600" },
  success: { color: HB_COLORS.success, fontWeight: "600" },
});

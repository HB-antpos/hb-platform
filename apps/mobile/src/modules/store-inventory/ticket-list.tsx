// 某一天卖这个商品的小票。有「POS 订单」权限的可以点开整张小票，没有权限的只看时间、数量和卖的是哪个子项。
import { useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, View } from "react-native";
import { Button, Text } from "react-native-paper";
import { useQuery } from "@tanstack/react-query";
import { SalesOrderDetailSheet } from "@/components/sales-orders";
import { PACK_COLORS } from "@/modules/packing/components/pack-ui";
import { fetchSalesOrderDetail } from "@/modules/sales-orders/api";
import { downloadTaxInvoice, openTaxInvoice, type InvoiceAction } from "@/modules/sales-orders/invoice";
import { canViewSalesOrders } from "@/modules/sales-orders/logic";
import { resolveLocalizedErrorMessage } from "@/shared/i18n/error-message";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { useAuthStore } from "@/store/auth-store";
import { joinParts, ticketLabel } from "./labels";
import { barcodeTail, formatSigned, timeOf } from "./logic";
import { storeInventoryKeys } from "./query-keys";
import type { InventoryStore, StockTicket } from "./types";
import { useInventoryText } from "./ui";
import { useStockTickets } from "./use-store-inventory";

export function TicketList({ store, productCode, setCodeId, date }: {
  store: InventoryStore;
  productCode: string;
  setCodeId: string;
  date: string;
}) {
  const { t, errorText } = useInventoryText();
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const hasPermission = useAuthStore((state) => state.access.hasPermission);
  const isReview = useAuthStore((state) => state.iosReviewOfflineGuardActive);
  const canOpenOrder = canViewSalesOrders(isAuthenticated, hasPermission, isReview);
  const query = useStockTickets(store.storeCode, productCode, setCodeId, date);
  const [opened, setOpened] = useState<StockTicket | null>(null);

  if (!query.data) {
    return (
      <View style={styles.box}>
        {query.isError ? (
          <>
            <Text style={styles.detail}>{errorText(query.error)}</Text>
            <Button compact onPress={() => void query.refetch()}>{t("common:actions.retry")}</Button>
          </>
        ) : (
          <ActivityIndicator />
        )}
      </View>
    );
  }
  if (query.data.length === 0) {
    return <View style={styles.box}><Text style={styles.detail}>{t("tickets.empty")}</Text></View>;
  }
  return (
    <View style={styles.box}>
      {query.data.map((ticket, index) => {
        const tail = barcodeTail(ticket.barcode);
        const content = (
          <>
            <Text style={styles.time}>{timeOf(ticket.soldAt)}</Text>
            <Text style={styles.detail}>
              {joinParts(ticketLabel(ticket, t), tail && t("stocks.barcodeTail", { digits: tail }))}
            </Text>
            {canOpenOrder ? <Text style={styles.link}>{t("tickets.open")}</Text> : null}
            <Text style={styles.quantity}>{formatSigned(-ticket.quantity)}</Text>
          </>
        );
        const key = `${ticket.orderGuid}-${index}`;
        return canOpenOrder ? (
          <Pressable key={key} accessibilityRole="button" onPress={() => setOpened(ticket)} style={styles.ticket}>{content}</Pressable>
        ) : (
          <View key={key} style={styles.ticket}>{content}</View>
        );
      })}
      {canOpenOrder && opened ? <TicketOrderSheet ticket={opened} store={store} onClose={() => setOpened(null)} /> : null}
    </View>
  );
}

/** 直接用「POS 订单」页的订单弹层，只看这一张。 */
function TicketOrderSheet({ ticket, store, onClose }: { ticket: StockTicket; store: InventoryStore; onClose: () => void }) {
  const { t, language } = useAppTranslation("salesOrders");
  const { orderGuid } = ticket;
  const query = useQuery({
    queryKey: storeInventoryKeys.order(orderGuid),
    queryFn: ({ signal }) => fetchSalesOrderDetail(orderGuid, signal),
  });
  const [invoiceBusy, setInvoiceBusy] = useState<InvoiceAction | null>(null);
  const [invoiceError, setInvoiceError] = useState<string | null>(null);
  const errorText = (error: unknown, fallbackKey: string) =>
    resolveLocalizedErrorMessage(error, { t, language, fallbackKey, allowRawMessageInChinese: false });

  const openInvoice = async (action: InvoiceAction) => {
    setInvoiceBusy(action);
    setInvoiceError(null);
    try {
      const file = await downloadTaxInvoice(orderGuid);
      await openTaxInvoice(file.fileUri, action);
    } catch (error) {
      setInvoiceError(errorText(error, "salesOrders:messages.invoiceFailed"));
    } finally {
      setInvoiceBusy(null);
    }
  };

  return (
    <SalesOrderDetailSheet
      visible
      // 明细取到之前先把已经知道的写上，小票也能同时去取。
      summary={{
        orderGuid,
        branchCode: store.storeCode,
        branchName: store.storeName,
        deviceCode: null,
        orderTime: ticket.soldAt,
        skuCount: null,
        itemCount: null,
        quantityTotal: null,
        totalAmount: null,
        discountAmount: null,
        actualAmount: null,
        status: null,
        hasRefundItems: false,
        matchedProducts: [],
      }}
      detail={query.data ?? null}
      loading={query.isFetching && !query.data}
      error={query.isError ? errorText(query.error, "salesOrders:messages.detailFailed") : null}
      invoiceBusy={invoiceBusy}
      invoiceError={invoiceError}
      onRetry={() => void query.refetch()}
      onInvoice={(action) => void openInvoice(action)}
      onClose={onClose}
    />
  );
}

const styles = StyleSheet.create({
  box: {
    gap: 2,
    marginLeft: 64,
    marginBottom: 10,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: PACK_COLORS.neutralChipBg,
  },
  ticket: { minHeight: 40, flexDirection: "row", alignItems: "center", gap: 10 },
  time: { fontSize: 13, lineHeight: 18, color: PACK_COLORS.ink, fontVariant: ["tabular-nums"] },
  detail: { flex: 1, minWidth: 0, fontSize: 12, lineHeight: 17, color: PACK_COLORS.textSecondary },
  link: { fontSize: 12.5, lineHeight: 18, fontWeight: "600", color: PACK_COLORS.action },
  quantity: { minWidth: 28, fontSize: 13, lineHeight: 18, fontWeight: "700", color: PACK_COLORS.ink, textAlign: "right", fontVariant: ["tabular-nums"] },
});

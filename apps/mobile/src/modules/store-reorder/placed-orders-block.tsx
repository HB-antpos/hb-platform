// 这家供应商还在等货的「已下单」：哪天下的、几个商品、谁点的、哪天失效。点错了可以取消。
// 平时收着，展开的时候才去取。
import { useState } from "react";
import { ActivityIndicator, Alert, Pressable, StyleSheet, View } from "react-native";
import { Button, Text } from "react-native-paper";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useQueryClient } from "@tanstack/react-query";
import { InlineAction, PACK_COLORS, packStyles } from "@/modules/packing/components/pack-ui";
import { useSubmitLock } from "@/modules/store-cash/use-submit-lock";
import { cancelPlacedOrder } from "./api";
import { isChangedElsewhere } from "./errors";
import { openPlacedLabel, placedOrderLine } from "./labels";
import type { PlacedOrder, ReorderSupplier } from "./types";
import { useReorderText } from "./ui";
import { refreshReorder, usePlacedOrders } from "./use-store-reorder";

export function PlacedOrdersBlock({ storeCode, supplier, today, onMessage, onCancelled }: {
  storeCode: string;
  supplier: ReorderSupplier;
  today: string;
  /** 取消成了、没成，都交给页面底下的提示条去说 */
  onMessage: (message: string) => void;
  /** 取消成了，这一笔里有哪些商品：页面上因为下过单归了零的数量，要跟着恢复成建议量 */
  onCancelled: (productCodes: string[]) => void;
}) {
  const { t, errorText } = useReorderText();
  const queryClient = useQueryClient();
  const { busy, run } = useSubmitLock();
  const [expanded, setExpanded] = useState(false);
  const query = usePlacedOrders(storeCode, supplier.supplierCode, expanded);
  const label = openPlacedLabel(supplier, today, t);
  if (!label) return null;

  // 接口还会带上近期已经到货、失效、取消的，这里只看还在等货的。
  const openOrders = (query.data ?? []).filter((order) => order.status === "open");

  const cancel = (order: PlacedOrder) => run(async () => {
    const productCodes = order.lines.map((line) => line.productCode);
    try {
      await cancelPlacedOrder(order.placedOrderGuid);
      onCancelled(productCodes);
      await refreshReorder(queryClient);
      onMessage(t("placed.cancelled"));
    } catch (error) {
      onMessage(errorText(error));
      if (isChangedElsewhere(error)) {
        // 这一笔已经不在等货了：别人先取消了、到货了，或者上一次其实取消成了只是没收到回应。
        onCancelled(productCodes);
        await refreshReorder(queryClient);
      }
    }
  });

  const confirmCancel = (order: PlacedOrder) => {
    Alert.alert(t("placed.cancelTitle"), t("placed.cancelMessage", { count: order.lineCount }), [
      { text: t("placed.keep"), style: "cancel" },
      { text: t("placed.cancelConfirm"), style: "destructive", onPress: () => void cancel(order) },
    ]);
  };

  return (
    <View style={packStyles.cardList}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ expanded }}
        onPress={() => setExpanded((current) => !current)}
        style={styles.head}
      >
        <MaterialCommunityIcons name="truck-delivery-outline" size={20} color={PACK_COLORS.action} />
        <Text style={styles.headText}>{label}</Text>
        <MaterialCommunityIcons name={expanded ? "chevron-up" : "chevron-down"} size={20} color={PACK_COLORS.inkMuted} />
      </Pressable>
      {!expanded ? null : query.data ? (
        openOrders.length === 0 ? (
          <View style={styles.row}>
            <Text style={styles.rowText}>{t("placed.empty")}</Text>
          </View>
        ) : (
          openOrders.map((order) => (
            <View key={order.placedOrderGuid} style={styles.row}>
              <Text style={styles.rowText}>{placedOrderLine(order, today, t)}</Text>
              <InlineAction
                danger
                icon="close-circle-outline"
                label={t("placed.cancel")}
                disabled={busy}
                onPress={() => confirmCancel(order)}
              />
            </View>
          ))
        )
      ) : query.isError ? (
        <View style={styles.row}>
          <Text style={[packStyles.errorText, styles.rowText]}>{errorText(query.error)}</Text>
          <Button compact onPress={() => void query.refetch()}>{t("common:actions.retry")}</Button>
        </View>
      ) : (
        <ActivityIndicator style={styles.loading} />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  head: { minHeight: 48, flexDirection: "row", alignItems: "center", gap: 8 },
  headText: { flex: 1, minWidth: 0, fontSize: 14, lineHeight: 20, fontWeight: "600", color: PACK_COLORS.ink, fontVariant: ["tabular-nums"] },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingVertical: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: PACK_COLORS.outlineMuted,
  },
  rowText: { flex: 1, minWidth: 0, fontSize: 13, lineHeight: 19, color: PACK_COLORS.textSecondary, fontVariant: ["tabular-nums"] },
  loading: { marginVertical: 12 },
});

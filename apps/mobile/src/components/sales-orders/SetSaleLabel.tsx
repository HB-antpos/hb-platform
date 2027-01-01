import { StyleSheet, View } from "react-native";
import { Text } from "react-native-paper";
import { SET_SALE_KIND, type SalesOrderLine } from "@/modules/sales-orders/types";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS } from "@/shared/theme/tokens";

/** 套装行卖的是哪个子项，还是一整套。不是套装、或者旧小票还没认过的，什么都不显示，和原来一样。 */
export function SetSaleLabel({ line }: { line: SalesOrderLine }) {
  const { t } = useAppTranslation("salesOrders");
  switch (line.setSaleKind) {
    case SET_SALE_KIND.child: {
      const digits = line.barcode?.trim().slice(-4);
      return (
        <View style={styles.row}>
          <Text style={[styles.tag, styles.child]}>{t("setSale.child")}</Text>
          <Text style={styles.code}>{line.setItemNumber}</Text>
          {digits ? <Text style={styles.note}>{t("setSale.barcodeTail", { digits })}</Text> : null}
        </View>
      );
    }
    case SET_SALE_KIND.wholeSet:
      return (
        <View style={styles.row}>
          <Text style={styles.tag}>{t("setSale.whole")}</Text>
          {line.setChildCount ? (
            <Text style={styles.note}>{t("setSale.wholeNote", { total: line.setChildCount })}</Text>
          ) : null}
        </View>
      );
    case SET_SALE_KIND.unresolved:
      return (
        <View style={styles.row}>
          <Text style={[styles.tag, styles.unresolved]}>{t("setSale.unresolved")}</Text>
          <Text style={styles.note}>{t("setSale.unresolvedNote")}</Text>
        </View>
      );
    default:
      return null;
  }
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 6, rowGap: 2 },
  tag: {
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 6,
    overflow: "hidden",
    fontSize: 11,
    fontWeight: "700",
    color: HB_COLORS.textSecondary,
    backgroundColor: HB_COLORS.surfaceMuted,
  },
  child: { color: "#175CD3", backgroundColor: "#EFF8FF" },
  unresolved: { color: HB_COLORS.warning, backgroundColor: "#FFFAEB" },
  code: { fontSize: 12, fontWeight: "700", color: HB_COLORS.textPrimary },
  note: { fontSize: 12, color: HB_COLORS.textSecondary },
});

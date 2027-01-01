import { Pressable, StyleSheet, View } from "react-native";
import { Text } from "react-native-paper";
import { Chevron, PACK_COLORS, packStyles } from "@/modules/packing/components/pack-ui";
import { childName, coverLabel, joinParts } from "./labels";
import { barcodeTail, coverOf, formatAverage } from "./logic";
import type { StockChild } from "./types";
import { StockNumber, useInventoryText } from "./ui";

/** 套装里的一个子项：货号、条码尾号、日均，右边是它自己的库存和还能卖几天。 */
export function StockChildRow({ child, divider, onPress }: { child: StockChild; divider: boolean; onPress: () => void }) {
  const { t } = useInventoryText();
  const tail = barcodeTail(child.barcode);
  const cover = coverOf(child);
  const isUrgent = child.isOversold || cover.kind === "out" || (cover.kind === "days" && cover.isLow);
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [styles.row, divider ? styles.divider : null, pressed ? styles.pressed : null]}
    >
      <View style={packStyles.flex}>
        <Text style={styles.name}>{childName(child)}</Text>
        <Text style={packStyles.muted}>
          {joinParts(
            tail && t("stocks.barcodeTail", { digits: tail }),
            // 没有库存数据的子项，接口没有它自己的销量。
            child.source !== "none" && t("stocks.average", { value: formatAverage(child.averageDailySales) }),
          )}
        </Text>
      </View>
      <View style={styles.right}>
        <StockNumber figures={child} size="row" />
        <Text style={[packStyles.muted, isUrgent ? styles.danger : null]}>
          {child.isOversold ? t("source.oversold") : child.source === "none" ? t("source.none") : coverLabel(child, t)}
        </Text>
      </View>
      <Chevron />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { minHeight: 60, flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 10 },
  divider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: PACK_COLORS.outlineMuted },
  pressed: { opacity: 0.6 },
  name: { fontSize: 15, lineHeight: 20, fontWeight: "600", color: PACK_COLORS.ink },
  right: { alignItems: "flex-end" },
  danger: { color: PACK_COLORS.danger },
});

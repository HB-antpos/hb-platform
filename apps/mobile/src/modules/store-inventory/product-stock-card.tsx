// 商品查询页里的库存：分店启用了库存、这个商品有库存数据才显示，点进去看怎么算的和流水。
import { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { Text } from "react-native-paper";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useRouter, type Href } from "expo-router";
import { Chevron, PACK_COLORS, packStyles } from "@/modules/packing/components/pack-ui";
import { StockChildRow } from "./child-row";
import { asOfLabel, childName, coverLabel, joinParts, structureLabel } from "./labels";
import { barcodeTail, formatAverage, formatStock } from "./logic";
import { productHref } from "./routes";
import type { StockFigures } from "./types";
import { SourceMark, StockNumber, useInventoryText } from "./ui";
import { useHasInventoryMenu, useInventoryStores, useProductStock } from "./use-store-inventory";

export function ProductStockCard({ storeCode, productCode, focusSetCodeId, enabled }: {
  storeCode: string | null;
  productCode: string;
  /** 扫到的子码的编号。是套装里的某个子项时，直接显示这个子项的库存；一品多码扫哪个码都是同一个库存。 */
  focusSetCodeId: string | null;
  enabled: boolean;
}) {
  const { t } = useInventoryText();
  const router = useRouter();
  // 菜单里没有「库存管理」的账号、没启用库存的分店，一个请求都不多发，页面和原来一样。
  const canView = useHasInventoryMenu() && enabled;
  const stores = useInventoryStores(canView).data?.stores;
  const store = canView ? stores?.find((item) => item.isEnabled && item.storeCode === storeCode) : undefined;
  const query = useProductStock(store?.storeCode ?? "", productCode, Boolean(store));
  const [isExpanded, setIsExpanded] = useState(false);
  if (!store) return null;

  const item = query.data?.items[0];
  if (!item) {
    return query.isError ? (
      <Pressable accessibilityRole="button" onPress={() => void query.refetch()} style={packStyles.card}>
        <Text style={packStyles.muted}>{t("brief.loadFailed")}</Text>
      </Pressable>
    ) : null;
  }

  const child = focusSetCodeId ? item.children.find((option) => option.setCodeId === focusSetCodeId) : undefined;
  const isSet = !child && item.children.length > 0;
  const figures: StockFigures = child ?? item;
  const tail = barcodeTail(child?.barcode);
  const go = (setCodeId?: string) => router.push(productHref(store.storeCode, productCode, setCodeId) as Href);
  const pace = joinParts(
    isSet && typeof item.setQuantity === "number"
      && t("brief.sets", { count: item.setQuantity, quantity: formatStock(item.source, item.setQuantity) }),
    figures.source !== "none" && t("stocks.average", { value: formatAverage(figures.averageDailySales) }),
    figures.isOversold ? null : coverLabel(figures, t),
  );
  return (
    <View style={packStyles.card}>
      <Pressable
        accessibilityRole="button"
        accessibilityHint={t("brief.open")}
        onPress={() => go(child?.setCodeId)}
        style={({ pressed }) => [styles.main, pressed ? styles.pressed : null]}
      >
        <View style={packStyles.flex}>
          <View style={styles.head}>
            <Text style={styles.title}>
              {child ? t("product.childItemNumber", { itemNumber: childName(child) }) : t("brief.title")}
            </Text>
            <Text style={packStyles.muted}>{asOfLabel(query.data?.salesSyncedAt, store.today, t)}</Text>
          </View>
          <View style={styles.figures}>
            <StockNumber figures={figures} size="row" />
            <SourceMark figures={figures} today={store.today} />
          </View>
          <Text style={packStyles.muted}>{joinParts(tail && t("stocks.barcodeTail", { digits: tail }), pace)}</Text>
          {item.outOfStockChildCount > 0 && isSet ? (
            <Text style={[packStyles.muted, styles.danger]}>{t("stocks.childrenOut", { count: item.outOfStockChildCount })}</Text>
          ) : null}
        </View>
        <Chevron />
      </Pressable>
      {isSet ? (
        <>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: isExpanded }}
            onPress={() => setIsExpanded(!isExpanded)}
            style={styles.toggle}
          >
            <Text style={styles.toggleText}>{structureLabel(item, t)}</Text>
            <MaterialCommunityIcons name={isExpanded ? "chevron-up" : "chevron-down"} size={20} color={PACK_COLORS.action} />
          </Pressable>
          {isExpanded ? item.children.map((option) => (
            <StockChildRow key={option.setCodeId} child={option} divider onPress={() => go(option.setCodeId)} />
          )) : null}
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  main: { flexDirection: "row", alignItems: "center", gap: 8 },
  pressed: { opacity: 0.6 },
  head: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  title: { flexShrink: 1, fontSize: 13, lineHeight: 19, fontWeight: "600", color: PACK_COLORS.ink },
  figures: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 10, rowGap: 2 },
  danger: { color: PACK_COLORS.danger },
  toggle: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: 8,
    marginBottom: -8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: PACK_COLORS.outlineMuted,
  },
  toggleText: { fontSize: 13, lineHeight: 18, fontWeight: "600", color: PACK_COLORS.action },
});

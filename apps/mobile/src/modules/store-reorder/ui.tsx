// 订货推荐各页共用的小组件。页面框架、提示条、小标沿用库存页的（store-inventory/ui.tsx），
// 卡片、胶囊沿用打包页的（packing/components/pack-ui.tsx），这里只放订货推荐自己的。
import { useCallback, type ReactNode } from "react";
import { ActivityIndicator, Pressable, StyleSheet, View } from "react-native";
import { Text } from "react-native-paper";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useLocalSearchParams } from "expo-router";
import { EmptyState } from "@/components/ui/EmptyState";
import { MONO_FONT, PACK_COLORS, packStyles } from "@/modules/packing/components/pack-ui";
import type { Tr } from "@/modules/store-inventory/labels";
import { firstParam } from "@/modules/store-inventory/routes";
import { InventoryFrame } from "@/modules/store-inventory/ui";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { reorderErrorMessage } from "./errors";
import type { ReorderStore } from "./types";
import { useHasReorderMenu, useReorderStores } from "./use-store-reorder";

/**
 * 订货推荐的文案。不带前缀的键都在 storeReorder 里找（useTranslation 只认第一个命名空间）；
 * 后两个是给 common: 前缀和库存的标签函数（labels.ts 的 inventoryTr）用的。
 */
export function useReorderText() {
  const { t, language } = useAppTranslation(["storeReorder", "storeInventory", "common"]);
  const tr = t as unknown as Tr;
  const errorText = useCallback((error: unknown) => reorderErrorMessage(error, tr, language), [language, tr]);
  return { t: tr, errorText };
}

export function LoadFailed({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const { t, errorText } = useReorderText();
  return <EmptyState title={errorText(error)} actionLabel={t("common:actions.retry")} onAction={onRetry} />;
}

/**
 * 供应商明细的入口：按路由里的分店去找，没启用库存或者看不到这家店就说清楚，不悄悄换成别家。
 * 找到之后才画里面的页面，页面里的 store 一定有。
 */
export function ReorderStoreGate({ title, children }: { title: string; children: (store: ReorderStore) => ReactNode }) {
  const { t } = useReorderText();
  const params = useLocalSearchParams<{ storeCode?: string }>();
  // 店员下班、闭店后菜单先没了：里面的页面马上收起来，不再去问。
  const hasMenu = useHasReorderMenu();
  const storesQuery = useReorderStores(hasMenu);
  const storeCode = firstParam(params.storeCode);
  const store = hasMenu
    ? storesQuery.data?.stores.find((item) => item.isEnabled && item.storeCode === storeCode)
    : undefined;
  if (store) return <>{children(store)}</>;
  return (
    <InventoryFrame title={title} fullScreen>
      {!hasMenu ? (
        <EmptyState title={t("errors.notAllowed")} />
      ) : storesQuery.data ? (
        <EmptyState title={t("storeNotEnabled")} />
      ) : storesQuery.isError ? (
        <LoadFailed error={storesQuery.error} onRetry={() => void storesQuery.refetch()} />
      ) : (
        <ActivityIndicator style={packStyles.loading} />
      )}
    </InventoryFrame>
  );
}

/**
 * 订货数量的加减器。一页里要连着点很多个商品，所以两个按钮都留足 44 的按下区域
 * （打包页的紧凑步进器只有 36，是给弹层里偶尔点一下用的）。
 */
export function QuantityStepper({ value, onDecrease, onIncrease, decreaseLabel, increaseLabel, valueLabel, canDecrease, disabled = false }: {
  value: string;
  onDecrease: () => void;
  onIncrease: () => void;
  decreaseLabel: string;
  increaseLabel: string;
  valueLabel: string;
  /** 已经到下限了：减号变灰、点不动 */
  canDecrease: boolean;
  disabled?: boolean;
}) {
  const decreaseOff = disabled || !canDecrease;
  return (
    <View style={styles.stepper}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={decreaseLabel}
        accessibilityState={{ disabled: decreaseOff }}
        disabled={decreaseOff}
        onPress={onDecrease}
        style={({ pressed }) => [styles.stepButton, pressed ? styles.pressed : null]}
      >
        <MaterialCommunityIcons name="minus" size={20} color={decreaseOff ? PACK_COLORS.inkMuted : PACK_COLORS.ink} />
      </Pressable>
      <Text accessibilityLabel={valueLabel} numberOfLines={1} style={styles.stepValue}>{value}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={increaseLabel}
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={onIncrease}
        style={({ pressed }) => [styles.stepButton, pressed ? styles.pressed : null]}
      >
        <MaterialCommunityIcons name="plus" size={20} color={disabled ? PACK_COLORS.inkMuted : PACK_COLORS.ink} />
      </Pressable>
    </View>
  );
}

/** 卡片里的一行小字；isLow 的标红（库存紧、没货）。 */
export function CardLine({ children, isLow = false }: { children: string; isLow?: boolean }) {
  return <Text style={[styles.line, isLow ? styles.lineLow : null]}>{children}</Text>;
}

export const reorderStyles = StyleSheet.create({
  /** 和 packStyles.card 叠着用：卡片里各行之间的间距 */
  cardBody: { gap: 4 },
  titleRow: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 8 },
  title: { flex: 1, minWidth: 0, fontSize: 15, lineHeight: 21, fontWeight: "700", color: PACK_COLORS.ink },
  /** 库存、预计日均、还能卖几天那一行：比别的小字深一号 */
  figures: { fontSize: 13, lineHeight: 19, color: PACK_COLORS.ink, fontVariant: ["tabular-nums"] },
  marks: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6, marginTop: 2 },
  footRow: { minHeight: 44, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, marginTop: 4 },
  link: { minHeight: 44, flexShrink: 1, flexDirection: "row", alignItems: "center", gap: 2 },
  linkText: { flexShrink: 1, fontSize: 13, lineHeight: 18, fontWeight: "700", color: PACK_COLORS.action, fontVariant: ["tabular-nums"] },
  pressed: { opacity: 0.6 },
  low: { color: PACK_COLORS.danger, fontWeight: "600" },
});

const styles = StyleSheet.create({
  stepper: { flexDirection: "row", alignItems: "center", gap: 4 },
  stepButton: {
    width: 44,
    height: 44,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: PACK_COLORS.outline,
    backgroundColor: PACK_COLORS.white,
    alignItems: "center",
    justifyContent: "center",
  },
  stepValue: {
    minWidth: 52,
    textAlign: "center",
    fontFamily: MONO_FONT,
    fontSize: 17,
    lineHeight: 24,
    fontWeight: "700",
    color: PACK_COLORS.ink,
  },
  pressed: { opacity: 0.6 },
  line: { fontSize: 13, lineHeight: 19, color: PACK_COLORS.textSecondary, fontVariant: ["tabular-nums"] },
  lineLow: { color: PACK_COLORS.danger, fontWeight: "600" },
});

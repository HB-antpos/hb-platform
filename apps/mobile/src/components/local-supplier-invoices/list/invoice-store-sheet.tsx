import { useMemo } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { Icon, Text } from "react-native-paper";
import { AdminBottomSheet } from "@/modules/identity-admin/admin-bottom-sheet";
import type { Store } from "@/modules/shop/types";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_RADIUS } from "@/shared/theme/tokens";
import { sortStoresByName } from "@/shared/utils/name-sort";
import { SELECTED_TEXT, SELECTED_TINT } from "./list-colors";

/** 分店选择：两列排开，常见的二三十家店一屏看全；点一下立即生效，没有确认按钮。 */
export function InvoiceStoreSheet({ stores, selectedStoreCode, onSelect, onDismiss }: {
  stores: Store[];
  selectedStoreCode?: string;
  onSelect: (storeCode?: string) => void;
  onDismiss: () => void;
}) {
  const { t, language } = useAppTranslation(["localSupplierInvoices", "common"]);
  const sorted = useMemo(() => sortStoresByName(stores, language), [language, stores]);
  return (
    <AdminBottomSheet title={t("filters.storePickerTitle")} closeLabel={t("common:actions.close")} onDismiss={onDismiss}>
      <View accessibilityRole="radiogroup" style={styles.grid}>
        <Option wide label={t("filters.allStores")} hint={t("list.storeCount", { count: stores.length })} selected={!selectedStoreCode} onPress={() => onSelect()} />
        {sorted.map((store) => (
          <Option
            key={store.storeCode}
            label={store.storeName || store.storeCode}
            selected={store.storeCode === selectedStoreCode}
            onPress={() => onSelect(store.storeCode)}
          />
        ))}
      </View>
    </AdminBottomSheet>
  );
}

function Option({ label, hint, selected, wide = false, onPress }: {
  label: string;
  hint?: string;
  selected: boolean;
  wide?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked: selected }}
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => [styles.option, wide ? styles.wide : styles.half, selected && styles.selected, pressed && !selected && styles.pressed]}
    >
      <Text numberOfLines={2} style={[styles.label, selected && styles.labelSelected]}>{label}</Text>
      {hint ? <Text style={styles.hint}>{hint}</Text> : null}
      {selected ? <Icon source="check" size={20} color={HB_COLORS.brand} /> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  grid: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between" },
  option: { minHeight: 44, flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 10, paddingVertical: 4, borderRadius: HB_RADIUS.control },
  wide: { width: "100%" },
  half: { width: "49%" },
  selected: { backgroundColor: SELECTED_TINT },
  pressed: { backgroundColor: HB_COLORS.surfaceMuted },
  label: { flex: 1, fontSize: 15, lineHeight: 18, color: HB_COLORS.textPrimary },
  labelSelected: { color: SELECTED_TEXT, fontWeight: "600" },
  hint: { fontSize: 13, color: HB_COLORS.textSecondary },
});

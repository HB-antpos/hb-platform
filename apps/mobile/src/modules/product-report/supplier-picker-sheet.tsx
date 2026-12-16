import { useMemo, useState } from "react";
import { FlatList, Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import { ActivityIndicator, Button, Icon, Text } from "react-native-paper";
import { AdminBottomSheet } from "@/modules/identity-admin/admin-bottom-sheet";
import { SearchField } from "@/modules/identity-admin/ui";
import { LINKED_COLORS } from "@/modules/product-report/linked-colors";
import {
  filterSupplierPickerOptions,
  isSupplierSelected,
  toggleSupplierSelection,
  type SupplierPickerOption,
} from "@/modules/product-report/supplier-selection";
import { formatWholeMoney } from "@/modules/reports/format";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS } from "@/shared/theme/tokens";

export type SupplierPickerState = "ready" | "loading" | "error";

/**
 * 商品报告的供应商多选弹层，交互与分店选择弹层一致：点选只改草稿，按「确认」才一次性回传，中途关闭不改变原选择。
 * 供应商可能上百家，所以多了搜索框并使用虚拟列表；弹层固定高度，结果变少时搜索框不会跟着往下掉。
 * 调用方用条件渲染控制显示，每次打开都从已选值重新开始。
 */
export function SupplierPickerSheet({
  state,
  options,
  selectedCodes,
  scopeLabel,
  onRetry,
  onDismiss,
  onApply,
}: {
  state: SupplierPickerState;
  options: readonly SupplierPickerOption[];
  selectedCodes: readonly string[];
  /** 列表的数据范围（日期 · 分店），说明为什么只列出这些供应商。 */
  scopeLabel: string;
  onRetry: () => void;
  onDismiss: () => void;
  onApply: (supplierCodes: string[]) => void;
}) {
  const { t } = useAppTranslation("common");
  const { height } = useWindowDimensions();
  const [keyword, setKeyword] = useState("");
  const [draftCodes, setDraftCodes] = useState<string[]>(() => [...selectedCodes]);
  const filtered = useMemo(() => filterSupplierPickerOptions(options, keyword), [keyword, options]);
  const searching = keyword.trim().length > 0;
  const allLabel = t("productReport.filters.allSuppliers");

  return (
    <AdminBottomSheet
      title={t("productReport.supplierPicker.title")}
      subtitle={scopeLabel}
      closeLabel={t("actions.close")}
      onDismiss={onDismiss}
      fullHeight
      scroll={false}
      header={(
        <SearchField value={keyword} onChange={setKeyword} placeholder={t("productReport.supplierPicker.searchPlaceholder")} />
      )}
      footer={(
        <View style={styles.footer}>
          <Text variant="bodySmall" style={styles.summary} numberOfLines={1}>
            {draftCodes.length === 0 ? allLabel : t("productReport.supplierPicker.selectedCount", { count: draftCodes.length })}
          </Text>
          <View style={styles.actions}>
            <Button mode="outlined" style={styles.cancel} contentStyle={styles.buttonContent} onPress={onDismiss}>
              {t("actions.cancel")}
            </Button>
            <Button
              mode="contained"
              style={styles.confirm}
              contentStyle={styles.buttonContent}
              onPress={() => onApply(draftCodes)}
            >
              {t("actions.confirm")}
            </Button>
          </View>
        </View>
      )}
    >
      {/* 先按整屏高度撑开，再由弹层收缩到剩余空间：确认按钮始终贴底，不随结果条数上下跳。 */}
      <View style={[styles.body, { height }]}>
        {state === "loading" ? (
          <View style={styles.stateBox}>
            <ActivityIndicator />
            <Text>{t("productReport.states.loading")}</Text>
          </View>
        ) : state === "error" ? (
          <View style={styles.stateBox}>
            <Text variant="bodyMedium" style={styles.stateText}>{t("productReport.states.error")}</Text>
            <Button mode="contained" onPress={onRetry}>{t("actions.retry")}</Button>
          </View>
        ) : (
          <FlatList
            style={styles.list}
            data={filtered}
            extraData={draftCodes}
            keyExtractor={(option) => option.code}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            ListHeaderComponent={searching || options.length === 0 ? undefined : (
              <PickerRow label={allLabel} checked={draftCodes.length === 0} onPress={() => setDraftCodes([])} />
            )}
            ListEmptyComponent={(
              <Text style={[styles.stateBox, styles.stateText]}>
                {searching
                  ? t("productReport.supplierPicker.noMatch")
                  : t("productReport.supplierPicker.empty")}
              </Text>
            )}
            renderItem={({ item }) => (
              <PickerRow
                label={item.name}
                // 没有名称（或没有查看名称的权限）时名称已经退回代码，不再重复显示一遍。
                code={item.name === item.code ? undefined : item.code}
                trailing={item.revenue === null ? t("productReport.supplierPicker.noSales") : formatWholeMoney(item.revenue)}
                checked={isSupplierSelected(draftCodes, item.code)}
                onPress={() => setDraftCodes((current) => toggleSupplierSelection(current, item.code))}
              />
            )}
          />
        )}
      </View>
    </AdminBottomSheet>
  );
}

function PickerRow({
  label,
  code,
  trailing,
  checked,
  onPress,
}: {
  label: string;
  code?: string;
  trailing?: string;
  checked: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel={[label, code, trailing].filter(Boolean).join(" ")}
      accessibilityState={{ checked }}
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed ? styles.rowPressed : null]}
    >
      <Icon
        source={checked ? "checkbox-marked" : "checkbox-blank-outline"}
        size={22}
        color={checked ? LINKED_COLORS.supplier : HB_COLORS.outline}
      />
      <View style={styles.rowText}>
        {/* 供应商长名称前缀相同的很多，允许两行，避免截断后分不清。 */}
        <Text variant="bodyLarge" numberOfLines={2} style={checked ? styles.labelChecked : null}>{label}</Text>
        {code ? <Text variant="bodySmall" style={styles.secondary}>{code}</Text> : null}
      </View>
      {trailing ? <Text variant="bodySmall" style={[styles.secondary, styles.trailing]}>{trailing}</Text> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  body: { flexShrink: 1, minHeight: 0 },
  list: { flex: 1 },
  row: {
    alignItems: "center",
    flexDirection: "row",
    gap: 12,
    minHeight: 52,
    paddingHorizontal: 16,
    paddingVertical: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: HB_COLORS.outlineMuted,
  },
  rowPressed: { backgroundColor: HB_COLORS.surfaceMuted },
  rowText: { flex: 1, minWidth: 0 },
  labelChecked: { color: LINKED_COLORS.supplierText, fontWeight: "700" },
  secondary: { color: HB_COLORS.textSecondary },
  trailing: { fontVariant: ["tabular-nums"] },
  stateBox: { alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 32 },
  stateText: { color: HB_COLORS.textSecondary, textAlign: "center" },
  footer: { flex: 1, gap: 8 },
  summary: { color: HB_COLORS.textSecondary },
  actions: { flexDirection: "row", gap: 8 },
  cancel: { flex: 1 },
  confirm: { flex: 2 },
  buttonContent: { minHeight: 44 },
});

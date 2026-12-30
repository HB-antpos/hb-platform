import { useState } from "react";
import { Pressable, StyleSheet, TextInput, View, type TextInputInstance } from "react-native";
import { Button, Text } from "react-native-paper";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useBufferedSearchText } from "@/modules/identity-admin/use-buffered-search-text";
import { useScannerGuardedInput } from "@/modules/scanner/use-scanner-guarded-input";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";

// 停手后才通知页面：一页最多 200 张带条码的卡片，逐键重绘会让低端安卓机输入发卡。
// 要比扫码枪逐键写入的判定时间（300 毫秒，见 visibleInputBurstSettleMs）长，否则条码会先被当成货号筛一下
const EMIT_DELAY_MS = 320;

/** 标题下方常驻的货号搜索框 + 扫码键。文字由输入框自己持有，页面只收停手后的结果。 */
export function ItemNumberSearchBar({ value, onChange, onEdit, onOpenCamera, onScannerInput, message }: {
  value: string;
  onChange: (value: string) => void;
  /** 用户点进输入框或点清除：页面据此收起上次扫码的提示（不能放在 onChange 里，扫码后恢复原文也会触发它） */
  onEdit: () => void;
  onOpenCamera: () => void;
  /** 扫码枪把条码打进搜索框时：框里恢复原文，条码交给页面换成货号 */
  onScannerInput: (barcode: string) => void;
  /** 扫码枪没扫到本期商品等提示；相机扫码的提示显示在相机弹层里 */
  message: string | null;
}) {
  const { t } = useAppTranslation("containerNewProducts");
  const [focused, setFocused] = useState(false);
  const { text, handleChange, clear } = useBufferedSearchText(value, onChange, EMIT_DELAY_MS);
  const guard = useScannerGuardedInput<TextInputInstance>({ value: text, onChangeText: handleChange, onScan: onScannerInput });

  return <View style={styles.container}>
    <View style={styles.row}>
      <View style={[styles.box, focused && styles.boxFocused]}>
        <MaterialCommunityIcons name="magnify" size={20} color={focused ? HB_COLORS.action : HB_COLORS.textSecondary} />
        <TextInput
          ref={guard.inputRef}
          testID="container-new-products-item-number"
          value={text}
          onChangeText={guard.onChangeText}
          onFocus={() => { setFocused(true); onEdit(); }}
          onBlur={() => setFocused(false)}
          onSubmitEditing={guard.guardSubmit()}
          placeholder={t("itemNumberSearch.placeholder")}
          placeholderTextColor={HB_COLORS.textSecondary}
          accessibilityLabel={t("itemNumberSearch.placeholder")}
          autoCapitalize="characters"
          autoCorrect={false}
          returnKeyType="search"
          style={styles.input}
        />
        {text ? <Pressable testID="container-new-products-item-number-clear" accessibilityRole="button" accessibilityLabel={t("itemNumberSearch.clear")} hitSlop={12} onPress={() => { onEdit(); clear(); }}>
          <MaterialCommunityIcons name="close-circle" size={20} color={HB_COLORS.textSecondary} />
        </Pressable> : null}
      </View>
      <Pressable testID="container-new-products-scan" accessibilityRole="button" accessibilityLabel={t("itemNumberSearch.scan")} onPress={onOpenCamera} style={styles.scanButton}>
        <MaterialCommunityIcons name="barcode-scan" size={22} color={HB_COLORS.action} />
      </Pressable>
    </View>
    {message ? <Text style={styles.message} accessibilityLiveRegion="polite">{message}</Text> : null}
  </View>;
}

/** 按货号没搜到：分清是被其他筛选挡住（给一键放开），还是本期真的没有。 */
export function ItemNumberEmpty({ keyword, hiddenCount, onShowHidden, onClear }: {
  keyword: string;
  /** 放开其他筛选后能找到的品种数；0 = 本期没有 */
  hiddenCount: number;
  onShowHidden: () => void;
  onClear: () => void;
}) {
  const { t } = useAppTranslation("containerNewProducts");
  const hidden = hiddenCount > 0;
  return <View style={styles.empty} accessibilityLiveRegion="polite">
    <Text style={styles.emptyTitle}>{t(hidden ? "itemNumberSearch.hiddenTitle" : "itemNumberSearch.noneTitle", { keyword })}</Text>
    <Text style={styles.emptyHint}>{hidden ? t("itemNumberSearch.hiddenHint", { count: hiddenCount }) : t("itemNumberSearch.noneHint")}</Text>
    <View style={styles.emptyActions}>
      {hidden ? <Button mode="contained" onPress={onShowHidden}>{t("itemNumberSearch.showHidden", { count: hiddenCount })}</Button> : null}
      <Button onPress={onClear}>{t("itemNumberSearch.clear")}</Button>
    </View>
  </View>;
}

const styles = StyleSheet.create({
  container: { paddingHorizontal: HB_SPACING.md, paddingBottom: HB_SPACING.sm, gap: HB_SPACING.xs },
  row: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.xs },
  // 与货柜弹层里的柜号搜索框同一套尺寸；聚焦时边框加粗 1，内边距相应减 1，文字不会跳动
  box: { flex: 1, minWidth: 0, height: 44, flexDirection: "row", alignItems: "center", gap: HB_SPACING.xs, paddingHorizontal: HB_SPACING.sm, borderWidth: 1, borderColor: HB_COLORS.outline, borderRadius: HB_RADIUS.surface, backgroundColor: HB_COLORS.surface },
  boxFocused: { borderWidth: 2, borderColor: HB_COLORS.action, paddingHorizontal: HB_SPACING.sm - 1, backgroundColor: HB_COLORS.white },
  input: { flex: 1, minWidth: 0, height: "100%", fontSize: 15, color: HB_COLORS.textPrimary, paddingVertical: 0 },
  scanButton: { width: 44, height: 44, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: HB_COLORS.outline, borderRadius: HB_RADIUS.surface, backgroundColor: HB_COLORS.white },
  message: { color: HB_COLORS.warning, fontSize: 13 },
  empty: { alignItems: "center", paddingHorizontal: HB_SPACING.sm, paddingVertical: 40, gap: HB_SPACING.xs },
  emptyTitle: { color: HB_COLORS.textPrimary, fontSize: 16, lineHeight: 24, fontWeight: "600", textAlign: "center" },
  emptyHint: { color: HB_COLORS.textSecondary, lineHeight: 21, textAlign: "center" },
  emptyActions: { alignItems: "center", gap: HB_SPACING.xxs, marginTop: HB_SPACING.xs },
});

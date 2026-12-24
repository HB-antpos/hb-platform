import { Pressable, StyleSheet, View } from "react-native";
import { Icon, Text } from "react-native-paper";
import { HB_COLORS } from "@/shared/theme/tokens";
import { SELECTED_TEXT, SELECTED_TINT } from "./list-colors";

const TOUCH_SLOP = { top: 6, bottom: 6 };

/** 列表顶部的筛选按钮：没选时点开弹窗；已选时变蓝，名称点开弹窗重选，× 直接取消。 */
export function InvoiceFilterPill({ label, active, locked = false, wide = false, clearLabel, onPress, onClear }: {
  label: string;
  active: boolean;
  /** 设备绑定的分店：只展示，不能改也不能清。 */
  locked?: boolean;
  /** 日期区间比名称长，放宽到能写全「10-01 ~ 10-15」。 */
  wide?: boolean;
  clearLabel?: string;
  onPress: () => void;
  onClear?: () => void;
}) {
  const color = active ? SELECTED_TEXT : HB_COLORS.textSecondary;
  const clearable = active && !locked && Boolean(onClear);
  return (
    <View style={[styles.pill, active && styles.active]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ selected: active, disabled: locked }}
        disabled={locked}
        hitSlop={TOUCH_SLOP}
        onPress={onPress}
        style={[styles.main, clearable && styles.mainClearable]}
      >
        <Text numberOfLines={1} maxFontSizeMultiplier={1.4} style={[styles.label, wide && styles.labelWide, active && styles.labelActive]}>{label}</Text>
        {clearable ? null : <Icon source={locked ? "lock-outline" : "chevron-down"} size={locked ? 14 : 18} color={color} />}
      </Pressable>
      {clearable ? (
        <Pressable accessibilityRole="button" accessibilityLabel={clearLabel} hitSlop={{ ...TOUCH_SLOP, right: 4 }} onPress={onClear} style={styles.clear}>
          <Icon source="close" size={16} color={color} />
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  pill: { flexDirection: "row", minHeight: 36, borderRadius: 18, borderWidth: 1, borderColor: HB_COLORS.outline, backgroundColor: HB_COLORS.white },
  active: { borderColor: HB_COLORS.brand, backgroundColor: SELECTED_TINT },
  main: { flexDirection: "row", alignItems: "center", gap: 3, paddingLeft: 13, paddingRight: 8 },
  mainClearable: { paddingRight: 4 },
  // 限宽：分店和供应商都选中时，两个按钮连同 × 要在 390 宽的手机上同时露出来。
  label: { fontSize: 14, color: HB_COLORS.textPrimary, maxWidth: 108 },
  labelWide: { maxWidth: 200 },
  labelActive: { color: SELECTED_TEXT, fontWeight: "600" },
  clear: { justifyContent: "center", paddingLeft: 4, paddingRight: 11 },
});

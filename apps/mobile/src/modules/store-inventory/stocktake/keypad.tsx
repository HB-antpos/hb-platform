// 录数量的数字键盘。画在页面上，不弹系统键盘：扫码枪靠一个隐藏的输入框收码，系统键盘一弹它就丢焦点。
import { Pressable, StyleSheet, View } from "react-native";
import { Text } from "react-native-paper";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { PACK_COLORS } from "@/modules/packing/components/pack-ui";

const ROWS = [[1, 2, 3], [4, 5, 6], [7, 8, 9]] as const;
const KEYPAD_COLORS = { background: "#D5D9E0", erase: "#B4BBC7", shadow: "#98A2B3" } as const;

export function Keypad({ eraseLabel, confirmLabel, canConfirm, onDigit, onErase, onClear, onConfirm }: {
  eraseLabel: string;
  confirmLabel: string;
  canConfirm: boolean;
  onDigit: (digit: number) => void;
  onErase: () => void;
  /** 长按退格 */
  onClear: () => void;
  onConfirm: () => void;
}) {
  const digit = (value: number) => (
    <Pressable
      key={value}
      accessibilityRole="button"
      onPress={() => onDigit(value)}
      style={({ pressed }) => [styles.key, pressed ? styles.pressed : null]}
    >
      <Text style={styles.digit}>{value}</Text>
    </Pressable>
  );
  return (
    <View style={styles.keypad}>
      {ROWS.map((row) => <View key={row[0]} style={styles.row}>{row.map(digit)}</View>)}
      <View style={styles.row}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={eraseLabel}
          onPress={onErase}
          onLongPress={onClear}
          style={({ pressed }) => [styles.key, styles.erase, pressed ? styles.pressed : null]}
        >
          <MaterialCommunityIcons name="backspace-outline" size={22} color={PACK_COLORS.ink} />
        </Pressable>
        {digit(0)}
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: !canConfirm }}
          disabled={!canConfirm}
          onPress={onConfirm}
          style={({ pressed }) => [styles.key, styles.confirm, !canConfirm ? styles.confirmDisabled : null, pressed ? styles.pressed : null]}
        >
          <Text numberOfLines={1} adjustsFontSizeToFit style={styles.confirmText}>{confirmLabel}</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  keypad: { gap: 6, padding: 6, backgroundColor: KEYPAD_COLORS.background },
  row: { flexDirection: "row", gap: 6 },
  key: {
    flex: 1,
    height: 46,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 6,
    borderBottomWidth: 1,
    borderBottomColor: KEYPAD_COLORS.shadow,
    backgroundColor: PACK_COLORS.white,
  },
  pressed: { opacity: 0.6 },
  digit: { fontSize: 22, lineHeight: 28, color: PACK_COLORS.ink, fontVariant: ["tabular-nums"] },
  erase: { backgroundColor: KEYPAD_COLORS.erase },
  confirm: { paddingHorizontal: 4, borderBottomColor: PACK_COLORS.action, backgroundColor: PACK_COLORS.action },
  confirmDisabled: { opacity: 0.4 },
  confirmText: { fontSize: 15, lineHeight: 20, fontWeight: "700", color: PACK_COLORS.white },
});

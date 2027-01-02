import { Keyboard, Pressable, StyleSheet, TextInput, View } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { PACK_COLORS, packStyles } from "@/modules/packing/components/pack-ui";
import type { IconName } from "../ui";
import { useAdjustText } from "./text";

const SIZE = 52;

/** 数量：两边加减，中间也能直接打。样子和打包页的步进一样，多的是打字时要告诉页面，好让扫码枪的隐藏输入框让开。 */
export function QuantityField({ label, text, onChangeText, onStep, onTyping }: {
  label: string;
  text: string;
  onChangeText: (text: string) => void;
  onStep: (change: 1 | -1) => void;
  onTyping: (isTyping: boolean) => void;
}) {
  const { t } = useAdjustText();
  return (
    <View style={styles.row}>
      <StepButton icon="minus" label={t("decrease", { item: label })} onPress={() => onStep(-1)} />
      <TextInput
        accessibilityLabel={label}
        value={text}
        onChangeText={onChangeText}
        onSubmitEditing={() => Keyboard.dismiss()}
        onFocus={() => onTyping(true)}
        onBlur={() => onTyping(false)}
        keyboardType="decimal-pad"
        selectTextOnFocus
        style={[styles.box, styles.input, packStyles.mono]}
      />
      <StepButton icon="plus" label={t("increase", { item: label })} onPress={() => onStep(1)} />
    </View>
  );
}

function StepButton({ icon, label, onPress }: { icon: IconName; label: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={[styles.box, styles.button]}>
      <MaterialCommunityIcons name={icon} size={22} color={PACK_COLORS.ink} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { height: SIZE, flexDirection: "row", gap: 8 },
  box: { height: SIZE, borderRadius: 8, borderWidth: 1, borderColor: PACK_COLORS.outline, backgroundColor: PACK_COLORS.white },
  button: { width: SIZE, alignItems: "center", justifyContent: "center" },
  input: { flex: 1, minWidth: 0, paddingVertical: 0, textAlign: "center", fontSize: 24, fontWeight: "700", color: PACK_COLORS.ink },
});

// 换群图标的弹层：文字或图案选一样，再选颜色。上面的大图标跟着变，点「保存」才生效。
import { useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { Button } from "react-native-paper";
import { BusinessSheet } from "@/components/ui/BusinessSheet";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import { titleOf } from "./display";
import { defaultIconOf, GROUP_ICON_COLORS, GROUP_ICON_SYMBOLS, iconOf, isSameIcon, toIconText } from "./group-icon";
import type { ConversationSummary, GroupIcon } from "./types";
import { GroupIconView } from "./ui";

const EMPTY_ICON: GroupIcon = { text: null, symbol: null, color: null };

export function GroupIconSheet({ conversation, onSave, onDismiss }: {
  conversation: ConversationSummary;
  /** 三项都空是恢复默认。 */
  onSave: (icon: GroupIcon) => void;
  onDismiss: () => void;
}) {
  const { t } = useAppTranslation(["chat", "common"]);
  const current = iconOf(conversation);
  const initial = defaultIconOf(conversation);
  const [usesSymbol, setUsesSymbol] = useState(current.symbol !== null);
  // 输入框里原样留着打的字：边打边截成两个字的话，中文输入法的拼音会被切断。
  const [input, setInput] = useState(current.text ?? initial.text ?? "");
  const [symbol, setSymbol] = useState<string>(
    current.symbol ?? (conversation.kind === "store" ? "storefront-outline" : "account-group-outline"),
  );
  const [color, setColor] = useState(current.color);
  const text = toIconText(input);
  const icon: GroupIcon = usesSymbol ? { text: null, symbol, color } : { text, symbol: null, color };
  const isDefault = isSameIcon(icon, initial);

  const reset = () => {
    setUsesSymbol(false);
    setInput(initial.text ?? "");
    setColor(initial.color);
  };

  return (
    <BusinessSheet
      visible
      title={t("info.icon.title")}
      subtitle={t("info.icon.hint")}
      onDismiss={onDismiss}
      keepBelowStatusBar
      footer={
        <Button
          mode="contained"
          disabled={isSameIcon(icon, current) || (!usesSymbol && !text)}
          onPress={() => {
            onDismiss();
            // 改回和默认一样时存成「没换过」，以后分店改名图标才会跟着变。
            onSave(isDefault ? EMPTY_ICON : icon);
          }}
        >
          {t("common:actions.save")}
        </Button>
      }
    >
      <View style={styles.preview}>
        <GroupIconView icon={icon} size={72} />
        <View style={styles.grow}>
          <Text style={styles.name} numberOfLines={2}>{titleOf(t, conversation)}</Text>
          {isDefault ? null : (
            <Pressable accessibilityRole="button" onPress={reset} style={({ pressed }) => [styles.reset, pressed && styles.pressed]}>
              <Text style={styles.resetText}>{t("info.icon.reset")}</Text>
            </Pressable>
          )}
        </View>
      </View>

      <View style={styles.segment} accessibilityRole="radiogroup">
        {[false, true].map((value) => {
          const selected = value === usesSymbol;
          return (
            <Pressable
              key={String(value)}
              accessibilityRole="radio"
              accessibilityState={{ checked: selected }}
              onPress={() => setUsesSymbol(value)}
              style={[styles.segmentItem, selected && styles.segmentSelected]}
            >
              <Text style={[styles.segmentText, selected && styles.segmentTextSelected]}>{t(value ? "info.icon.symbol" : "info.icon.text")}</Text>
            </Pressable>
          );
        })}
      </View>

      {usesSymbol ? (
        <View style={styles.symbols} accessibilityRole="radiogroup">
          {GROUP_ICON_SYMBOLS.map((name) => {
            const selected = name === symbol;
            return (
              <Pressable
                key={name}
                accessibilityRole="radio"
                accessibilityLabel={t(`info.icon.symbols.${name}`)}
                accessibilityState={{ checked: selected }}
                onPress={() => setSymbol(name)}
                style={styles.symbolCell}
              >
                <View style={[styles.symbol, selected && styles.symbolSelected]}>
                  <MaterialCommunityIcons name={name} size={24} color={selected ? HB_COLORS.action : HB_COLORS.textSecondary} />
                </View>
              </Pressable>
            );
          })}
        </View>
      ) : (
        <View style={styles.field}>
          <TextInput
            value={input}
            onChangeText={setInput}
            onBlur={() => setInput(text)}
            accessibilityLabel={t("info.icon.text")}
            accessibilityHint={t("info.icon.textHint")}
            autoCapitalize="characters"
            autoCorrect={false}
            returnKeyType="done"
            style={styles.input}
          />
          <Text style={styles.hint}>{t("info.icon.textHint")}</Text>
        </View>
      )}

      <Text style={styles.label}>{t("info.icon.color")}</Text>
      <View style={styles.colors} accessibilityRole="radiogroup">
        {GROUP_ICON_COLORS.map(({ name, value }) => {
          const selected = name === color;
          return (
            <Pressable
              key={name}
              accessibilityRole="radio"
              accessibilityLabel={t(`info.icon.colors.${name}`)}
              accessibilityState={{ checked: selected }}
              onPress={() => setColor(name)}
              style={styles.colorCell}
            >
              <View style={[styles.ring, selected && styles.ringSelected]}>
                <View style={[styles.color, { backgroundColor: value }]}>
                  {selected ? <MaterialCommunityIcons name="check" size={20} color={HB_COLORS.white} /> : null}
                </View>
              </View>
            </Pressable>
          );
        })}
      </View>
    </BusinessSheet>
  );
}

const styles = StyleSheet.create({
  grow: { flex: 1, minWidth: 0 },
  preview: { flexDirection: "row", alignItems: "center", gap: 14 },
  name: { fontSize: 16, lineHeight: 22, fontWeight: "600", color: HB_COLORS.textPrimary },
  reset: { alignSelf: "flex-start", minHeight: 44, justifyContent: "center" },
  resetText: { fontSize: 14, lineHeight: 20, fontWeight: "600", color: HB_COLORS.action },
  segment: { flexDirection: "row", padding: 3, borderRadius: HB_RADIUS.control, backgroundColor: HB_COLORS.surfaceMuted },
  segmentItem: { flex: 1, minHeight: 44, alignItems: "center", justifyContent: "center", borderRadius: 6 },
  segmentSelected: { backgroundColor: HB_COLORS.white },
  segmentText: { fontSize: 15, lineHeight: 20, color: HB_COLORS.textSecondary },
  segmentTextSelected: { fontWeight: "700", color: HB_COLORS.action },
  field: { gap: HB_SPACING.xxs },
  input: {
    minHeight: 48,
    paddingHorizontal: HB_SPACING.sm,
    paddingVertical: 10,
    borderWidth: 1,
    borderColor: HB_COLORS.outline,
    borderRadius: HB_RADIUS.control,
    fontSize: 18,
    fontWeight: "600",
    color: HB_COLORS.textPrimary,
  },
  hint: { fontSize: 12, lineHeight: 18, color: HB_COLORS.textSecondary },
  label: { fontSize: 14, lineHeight: 20, fontWeight: "600", color: HB_COLORS.textPrimary },
  // 间距放在格子里面，不用 gap：百分比宽度加 gap 会超出一行。
  symbols: { flexDirection: "row", flexWrap: "wrap", margin: -4 },
  symbolCell: { width: `${100 / 6}%`, padding: 4 },
  symbol: {
    height: 46,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: HB_RADIUS.control,
    borderWidth: 2,
    borderColor: "transparent",
    backgroundColor: HB_COLORS.surfaceMuted,
  },
  symbolSelected: { borderColor: HB_COLORS.brand, backgroundColor: "#EAF2FF" },
  colors: { flexDirection: "row", flexWrap: "wrap", rowGap: HB_SPACING.xs },
  colorCell: { width: "20%", alignItems: "center" },
  ring: { width: 48, height: 48, alignItems: "center", justifyContent: "center", borderRadius: 24, borderWidth: 2, borderColor: "transparent" },
  ringSelected: { borderColor: HB_COLORS.textPrimary },
  color: { width: 36, height: 36, alignItems: "center", justifyContent: "center", borderRadius: 18 },
  pressed: { opacity: 0.6 },
});

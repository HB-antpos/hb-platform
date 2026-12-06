// 策略编辑各弹层共用的零件：底部「取消 / 完成」的外壳、单选 / 多选行、数字加减框、时间加减框。
// 时间和数字都用加减按钮（数字也能直接输入），不引入新的原生选择器，保证能走热更新。
import type { ReactNode } from "react";
import { Pressable, StyleSheet, TextInput as NativeTextInput, View } from "react-native";
import { Icon, Text } from "react-native-paper";
import { BusinessSheet } from "@/components/ui/BusinessSheet";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import { formatDeviceAgentMinutes } from "./logic";
import { MINUTES_PER_DAY } from "./policy-model";
import { ActionButton, deviceAgentStyles } from "./ui";

/** 字段弹层：「完成」只把值放进草稿，还要在页面上核对并保存才下发。每次打开都重新挂载，从当前值开始。 */
export function PolicyFieldSheet({
  title,
  subtitle,
  children,
  doneDisabled,
  onDone,
  onDismiss,
}: {
  title: string;
  subtitle?: string;
  children: ReactNode;
  doneDisabled?: boolean;
  onDone: () => void;
  onDismiss: () => void;
}) {
  const { t } = useAppTranslation("deviceAgentPolicy");
  return (
    <BusinessSheet
      visible
      title={title}
      subtitle={subtitle}
      onDismiss={onDismiss}
      keepBelowStatusBar
      footer={(
        <View style={deviceAgentStyles.buttonRow}>
          <View style={deviceAgentStyles.buttonCell}>
            <ActionButton label={t("sheet.cancel")} onPress={onDismiss} />
          </View>
          <View style={deviceAgentStyles.buttonCell}>
            <ActionButton label={t("sheet.done")} variant="primary" disabled={doneDisabled} onPress={onDone} />
          </View>
        </View>
      )}
    >
      {children}
    </BusinessSheet>
  );
}

/** 带边框的选项行：单选（radio）或多选（checkbox），选中时蓝边浅蓝底。 */
export function PolicyOption({
  role,
  selected,
  title,
  hint,
  badge,
  onPress,
}: {
  role: "radio" | "checkbox";
  selected: boolean;
  title: string;
  hint?: string | null;
  badge?: string | null;
  onPress: () => void;
}) {
  const icon = role === "radio"
    ? (selected ? "radiobox-marked" : "radiobox-blank")
    : (selected ? "checkbox-marked" : "checkbox-blank-outline");
  return (
    <Pressable
      accessibilityRole={role}
      accessibilityLabel={[title, badge, hint].filter(Boolean).join("，")}
      accessibilityState={role === "radio" ? { selected } : { checked: selected }}
      onPress={onPress}
      style={({ pressed }) => [styles.option, selected && styles.optionSelected, pressed && styles.pressed]}
    >
      <Icon source={icon} size={20} color={selected ? HB_COLORS.action : HB_COLORS.textSecondary} />
      <View style={styles.optionBody}>
        <View style={styles.optionTitleRow}>
          <Text style={[styles.optionTitle, selected && styles.optionTitleSelected]}>{title}</Text>
          {badge ? <Text style={styles.badge}>{badge}</Text> : null}
        </View>
        {hint ? <Text style={styles.hint}>{hint}</Text> : null}
      </View>
    </Pressable>
  );
}

/** 数字：减、可直接输入的数、加。text 由调用方保存原文，输入到一半（空、超范围）也能留在框里并标红。 */
export function PolicyNumberField({
  label,
  range,
  text,
  unit,
  step,
  min,
  max,
  error,
  onChange,
}: {
  label: string;
  range: string;
  text: string;
  unit: string;
  step: number;
  min: number;
  max: number;
  error?: string | null;
  onChange: (text: string) => void;
}) {
  const { t } = useAppTranslation("deviceAgentPolicy");
  const value = parsePolicyInteger(text);
  const move = (delta: number) => {
    // 框里不是数时从最小值开始；超出范围时拉回范围内。
    const next = Number.isNaN(value) ? min : value + delta;
    onChange(String(Math.min(max, Math.max(min, next))));
  };
  const button = (icon: "minus" | "plus", delta: number, disabled: boolean) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t(delta < 0 ? "numberSheet.decrease" : "numberSheet.increase", { label })}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={() => move(delta)}
      style={({ pressed }) => [styles.stepButton, disabled && styles.disabled, pressed && styles.pressed]}
    >
      <Icon source={icon} size={18} color={HB_COLORS.textPrimary} />
    </Pressable>
  );
  return (
    <View style={styles.numberRow}>
      <View style={styles.numberText}>
        <Text style={styles.numberLabel}>{label}</Text>
        <Text style={styles.hint}>{range}</Text>
        {error ? <Text style={styles.error}>{error}</Text> : null}
      </View>
      <View style={[styles.numberBox, error ? styles.numberBoxError : null]}>
        {button("minus", -step, value <= min)}
        <View style={styles.numberInputWrap}>
          <NativeTextInput
            value={text}
            onChangeText={(next) => onChange(next.replace(/[^0-9]/g, "").slice(0, 6))}
            keyboardType="number-pad"
            selectTextOnFocus
            accessibilityLabel={`${label}，${unit}`}
            style={styles.numberInput}
          />
          <Text style={styles.numberUnit}>{unit}</Text>
        </View>
        {button("plus", step, value >= max)}
      </View>
    </View>
  );
}

/** 只认纯数字；空或别的内容返回 NaN，校验会当成超范围。 */
export function parsePolicyInteger(text: string): number {
  return /^\d+$/.test(text) ? Number(text) : Number.NaN;
}

const TIME_STEPS = [
  { key: "minusHour", delta: -60 },
  { key: "minusFive", delta: -5 },
  { key: "plusFive", delta: 5 },
  { key: "plusHour", delta: 60 },
] as const;

/** 一天里的时刻（从零点算起的分钟数），过了午夜绕回来。 */
export function PolicyTimeStepper({ label, value, onChange }: { label: string; value: number; onChange: (value: number) => void }) {
  const { t } = useAppTranslation("deviceAgentPolicy");
  const buttons = (steps: readonly (typeof TIME_STEPS)[number][]) =>
    steps.map(({ key, delta }) => (
      <Pressable
        key={key}
        accessibilityRole="button"
        accessibilityLabel={t(`windowSheet.${key}A11y`, { label })}
        onPress={() => onChange((value + delta + MINUTES_PER_DAY) % MINUTES_PER_DAY)}
        style={({ pressed }) => [styles.timeButton, pressed && styles.pressed]}
      >
        <Text style={styles.timeButtonText}>{t(`windowSheet.${key}`)}</Text>
      </Pressable>
    ));
  return (
    <View style={styles.time}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <View style={styles.timeRow}>
        {buttons(TIME_STEPS.slice(0, 2))}
        <Text style={styles.timeValue} accessibilityLabel={`${label} ${formatDeviceAgentMinutes(value)}`}>{formatDeviceAgentMinutes(value)}</Text>
        {buttons(TIME_STEPS.slice(2))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  pressed: { opacity: 0.72 },
  disabled: { opacity: 0.35 },
  hint: { fontSize: 12.5, lineHeight: 18, color: HB_COLORS.textSecondary },
  error: { fontSize: 12.5, lineHeight: 18, fontWeight: "600", color: HB_COLORS.danger },
  option: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "flex-start",
    gap: HB_SPACING.xs,
    paddingHorizontal: HB_SPACING.sm,
    paddingVertical: 10,
    borderWidth: 1,
    borderColor: HB_COLORS.outline,
    borderRadius: HB_RADIUS.control,
    backgroundColor: HB_COLORS.white,
  },
  optionSelected: { borderColor: HB_COLORS.action, backgroundColor: "#EAF2FF" },
  optionBody: { flex: 1, gap: 2 },
  optionTitleRow: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.xs },
  optionTitle: { flexShrink: 1, fontSize: 15, lineHeight: 21, color: HB_COLORS.textPrimary },
  optionTitleSelected: { color: HB_COLORS.action, fontWeight: "700" },
  badge: {
    paddingHorizontal: 6,
    borderRadius: 4,
    overflow: "hidden",
    fontSize: 11.5,
    lineHeight: 17,
    color: HB_COLORS.textSecondary,
    backgroundColor: HB_COLORS.surfaceMuted,
  },
  fieldLabel: { fontSize: 13, lineHeight: 18, fontWeight: "600", color: HB_COLORS.textSecondary },
  numberRow: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.sm },
  numberText: { flex: 1, minWidth: 0, gap: 1 },
  numberLabel: { fontSize: 14, lineHeight: 20, fontWeight: "600", color: HB_COLORS.textPrimary },
  numberBox: {
    flexDirection: "row",
    alignItems: "stretch",
    height: 44,
    borderWidth: 1,
    borderColor: HB_COLORS.outline,
    borderRadius: HB_RADIUS.control,
    overflow: "hidden",
  },
  numberBoxError: { borderColor: HB_COLORS.danger, borderWidth: 1.5 },
  stepButton: { width: 42, alignItems: "center", justifyContent: "center" },
  numberInputWrap: {
    minWidth: 82,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    paddingHorizontal: 6,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderColor: HB_COLORS.outlineMuted,
  },
  numberInput: {
    minWidth: 30,
    paddingVertical: 0,
    textAlign: "center",
    fontSize: 17,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
    color: HB_COLORS.textPrimary,
  },
  numberUnit: { fontSize: 12.5, lineHeight: 18, color: HB_COLORS.textSecondary },
  time: { gap: HB_SPACING.xs },
  timeRow: { flexDirection: "row", alignItems: "center", gap: HB_SPACING.xs },
  timeButton: {
    width: 48,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: HB_COLORS.outline,
    borderRadius: HB_RADIUS.control,
    backgroundColor: HB_COLORS.white,
  },
  timeButtonText: { fontSize: 14, lineHeight: 20, fontWeight: "600", color: HB_COLORS.textPrimary },
  timeValue: {
    flex: 1,
    textAlign: "center",
    fontSize: 26,
    lineHeight: 34,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
    color: HB_COLORS.textPrimary,
  },
});

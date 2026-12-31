// 丢失模式几个弹层（标记丢失 / 改留言 / 已找回）共用的表单部件：单选、勾选、带字数的多行输入、电话与留言。
// 样子照 photo-sheet.tsx，不引入新风格。
import type { ReactNode } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { HelperText, Icon, Text, TextInput } from "react-native-paper";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import type { useAppTranslation } from "@/shared/i18n/use-app-translation";
import type { DeviceAgentLostContactError } from "./lost-logic";
import { DEVICE_AGENT_LOST_MESSAGE_MAX_LENGTH, DEVICE_AGENT_LOST_PHONE_MAX_LENGTH } from "./lost-notice";
import { HintText } from "./ui";

type Translate = ReturnType<typeof useAppTranslation>["t"];

export function FieldLabel({ children }: { children: ReactNode }) {
  return <Text style={styles.label}>{children}</Text>;
}

export function FieldError({ children }: { children: ReactNode }) {
  return <HelperText type="error" visible padding="none">{children}</HelperText>;
}

/** 单选：一行一个选项，可带一句说明。 */
export function RadioOptions<T extends string>({
  options,
  value,
  onChange,
}: {
  options: { value: T; label: string; hint?: string }[];
  value: T | null;
  onChange: (value: T) => void;
}) {
  return (
    <View style={styles.options} accessibilityRole="radiogroup">
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <Pressable
            key={option.value}
            accessibilityRole="radio"
            accessibilityState={{ selected }}
            onPress={() => onChange(option.value)}
            style={({ pressed }) => [styles.option, selected && styles.optionSelected, pressed && styles.pressed]}
          >
            <Icon source={selected ? "radiobox-marked" : "radiobox-blank"} size={20} color={selected ? HB_COLORS.action : HB_COLORS.textSecondary} />
            <View style={styles.flex}>
              <Text style={[styles.optionText, selected && styles.optionTextSelected]}>{option.label}</Text>
              {option.hint ? <HintText>{option.hint}</HintText> : null}
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}

/** 勾选行。strong：红字（「很可能正在使用」这种要多想一下的确认）。 */
export function CheckRow({
  label,
  checked,
  disabled,
  strong,
  onToggle,
}: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  strong?: boolean;
  onToggle: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityState={{ checked, disabled: Boolean(disabled) }}
      disabled={disabled}
      onPress={onToggle}
      style={({ pressed }) => [styles.check, disabled && styles.disabled, pressed && styles.pressed]}
    >
      <Icon
        source={checked ? "checkbox-marked" : "checkbox-blank-outline"}
        size={22}
        color={checked ? HB_COLORS.action : HB_COLORS.textSecondary}
      />
      <Text style={[styles.checkText, strong && styles.danger]}>{label}</Text>
    </Pressable>
  );
}

/** 红底提示（设不了 PIN、很可能正在使用）：标记前必须先让人看到。 */
export function DangerNote({ children }: { children: ReactNode }) {
  return (
    <View style={styles.dangerBox} accessible accessibilityRole="alert">
      <Icon source="alert-circle-outline" size={18} color={HB_COLORS.danger} />
      <Text style={styles.dangerText}>{children}</Text>
    </View>
  );
}

/** 多行输入 + 右下角字数；左下角放错误或提示。 */
export function CountedTextField({
  label,
  value,
  maxLength,
  placeholder,
  error,
  hint,
  countText,
  onChange,
}: {
  label: string;
  value: string;
  maxLength: number;
  placeholder?: string;
  error?: string | null;
  hint?: string | null;
  countText: string;
  onChange: (value: string) => void;
}) {
  return (
    <>
      <FieldLabel>{label}</FieldLabel>
      <TextInput
        mode="outlined"
        value={value}
        onChangeText={onChange}
        placeholder={placeholder}
        multiline
        maxLength={maxLength}
        error={Boolean(error)}
        accessibilityLabel={label}
        contentStyle={styles.multiline}
      />
      <View style={styles.meta}>
        <View style={styles.flex}>{error ? <FieldError>{error}</FieldError> : hint ? <HintText>{hint}</HintText> : null}</View>
        <Text style={styles.counter}>{countText}</Text>
      </View>
    </>
  );
}

/** 联系电话 + 锁屏留言（标记丢失与改留言共用，校验见 lost-logic.ts）。 */
export function ContactFields({
  phone,
  message,
  messageHint,
  errors,
  t,
  onPhoneChange,
  onMessageChange,
}: {
  phone: string;
  message: string;
  messageHint?: string;
  errors: readonly string[];
  t: Translate;
  onPhoneChange: (value: string) => void;
  onMessageChange: (value: string) => void;
}) {
  const errorText = (keys: DeviceAgentLostContactError[]) => {
    const found = keys.find((key) => errors.includes(key));
    return found ? t(`lost.sheet.errors.${found}`, { max: DEVICE_AGENT_LOST_MESSAGE_MAX_LENGTH }) : null;
  };
  const phoneError = errorText(["phoneRequired", "phoneInvalid"]);
  return (
    <>
      <FieldLabel>{t("lost.sheet.phone")}</FieldLabel>
      <TextInput
        mode="outlined"
        value={phone}
        onChangeText={onPhoneChange}
        placeholder={t("lost.sheet.phonePlaceholder")}
        keyboardType="phone-pad"
        autoComplete="off"
        maxLength={DEVICE_AGENT_LOST_PHONE_MAX_LENGTH}
        error={Boolean(phoneError)}
        accessibilityLabel={t("lost.sheet.phone")}
      />
      {phoneError ? <FieldError>{phoneError}</FieldError> : <HintText>{t("lost.sheet.phoneHint")}</HintText>}
      <CountedTextField
        label={t("lost.sheet.message")}
        value={message}
        maxLength={DEVICE_AGENT_LOST_MESSAGE_MAX_LENGTH}
        error={errorText(["messageRequired", "messageTooLong"])}
        hint={messageHint}
        countText={t("lost.sheet.count", { count: message.trim().length, max: DEVICE_AGENT_LOST_MESSAGE_MAX_LENGTH })}
        onChange={onMessageChange}
      />
    </>
  );
}

export const lostFormStyles = StyleSheet.create({
  body: { gap: HB_SPACING.xs, paddingBottom: HB_SPACING.sm },
  intro: { fontSize: 14, lineHeight: 21, color: HB_COLORS.textPrimary },
});

const styles = StyleSheet.create({
  pressed: { opacity: 0.72 },
  disabled: { opacity: 0.45 },
  flex: { flex: 1 },
  label: { marginTop: HB_SPACING.xs, fontSize: 13, lineHeight: 18, fontWeight: "600", color: HB_COLORS.textPrimary },
  options: { gap: HB_SPACING.xxs },
  option: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: HB_SPACING.xs,
    paddingHorizontal: HB_SPACING.sm,
    paddingVertical: 6,
    borderWidth: 1,
    borderColor: HB_COLORS.outline,
    borderRadius: HB_RADIUS.control,
    backgroundColor: HB_COLORS.white,
  },
  optionSelected: { borderWidth: 1.5, borderColor: HB_COLORS.action, backgroundColor: "#EAF2FF" },
  optionText: { fontSize: 14, lineHeight: 20, color: HB_COLORS.textPrimary },
  optionTextSelected: { color: HB_COLORS.action, fontWeight: "700" },
  check: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "flex-start",
    gap: HB_SPACING.xs,
    paddingVertical: HB_SPACING.xxs,
  },
  checkText: { flex: 1, fontSize: 14, lineHeight: 21, color: HB_COLORS.textPrimary },
  danger: { color: HB_COLORS.danger, fontWeight: "600" },
  dangerBox: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 6,
    padding: HB_SPACING.xs,
    borderRadius: HB_RADIUS.control,
    backgroundColor: "#FEE4E2",
  },
  dangerText: { flex: 1, fontSize: 13, lineHeight: 19, fontWeight: "600", color: HB_COLORS.danger },
  multiline: { minHeight: 72, fontSize: 14, lineHeight: 20 },
  meta: { flexDirection: "row", alignItems: "flex-start", gap: HB_SPACING.xs },
  counter: { fontSize: 12, lineHeight: 18, color: HB_COLORS.textSecondary, fontVariant: ["tabular-nums"] },
});

// 加班时长：小时 + 分钟两个输入框（精确到分钟）加一排快捷时长。创建 / 修改加班与加班待审详情共用。
import { Pressable, StyleSheet, View } from "react-native";
import { Text, TextInput } from "react-native-paper";
import { parseOvertimeDuration, quickOvertimeOptions, splitOvertimeDuration, type OvertimeQuickOption } from "@/modules/attendance/manager-overtime";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";

export interface OvertimeDurationText {
  hours: string;
  minutes: string;
}

/** 「45 分」「1 小时」「1 小时 30 分」。 */
export function useOvertimeDurationLabel() {
  const { t } = useAppTranslation("attendance");
  return (minutes: number) => {
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    if (!hours) return t("managerOvertime.duration.minutes", { minutes: rest });
    return rest
      ? t("managerOvertime.duration.hoursMinutes", { hours, minutes: rest })
      : t("managerOvertime.duration.hours", { count: hours });
  };
}

export function OvertimeDurationInput({
  value,
  onChange,
  leadingOptions,
  maxMinutes,
  disabled,
  error,
}: {
  value: OvertimeDurationText;
  onChange: (value: OvertimeDurationText) => void;
  /** 排在固定时长前面的快捷项：创建时是早到 / 晚走 / 合计，审核时是申请的时长。 */
  leadingOptions: OvertimeQuickOption[];
  maxMinutes: number;
  disabled?: boolean;
  error?: boolean;
}) {
  const { t } = useAppTranslation("attendance");
  const durationLabel = useOvertimeDurationLabel();
  const selected = parseOvertimeDuration(value.hours, value.minutes);
  const digits = (text: string) => text.replace(/\D/g, "").slice(0, 3);
  return (
    <>
      <View style={styles.inputs}>
        <TextInput
          mode="outlined"
          style={styles.input}
          value={value.hours}
          onChangeText={(text) => onChange({ ...value, hours: digits(text) })}
          placeholder="0"
          keyboardType="number-pad"
          selectTextOnFocus
          disabled={disabled}
          error={error}
          accessibilityLabel={t("managerOvertime.hoursUnit")}
          right={<TextInput.Affix text={t("managerOvertime.hoursUnit")} />}
        />
        <TextInput
          mode="outlined"
          style={styles.input}
          value={value.minutes}
          onChangeText={(text) => onChange({ ...value, minutes: digits(text) })}
          placeholder="0"
          keyboardType="number-pad"
          selectTextOnFocus
          disabled={disabled}
          error={error}
          accessibilityLabel={t("managerOvertime.minutesUnit")}
          right={<TextInput.Affix text={t("managerOvertime.minutesUnit")} />}
        />
      </View>
      <View style={styles.quickRow}>
        {quickOvertimeOptions(leadingOptions, maxMinutes).map(({ kind, minutes }) => {
          const isSelected = minutes === selected;
          const label = durationLabel(minutes);
          return (
            <Pressable
              key={kind + minutes}
              accessibilityRole="button"
              accessibilityState={{ selected: isSelected, disabled }}
              disabled={disabled}
              onPress={() => onChange(splitOvertimeDuration(minutes))}
              style={[styles.quick, isSelected ? styles.quickSelected : null]}
            >
              <Text variant="labelLarge" style={isSelected ? styles.quickTextSelected : null} numberOfLines={1}>
                {kind === "fixed" ? label : t(`managerOvertime.quick.${kind}`, { duration: label })}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  input: { backgroundColor: HB_COLORS.white, flex: 1, fontVariant: ["tabular-nums"] },
  inputs: { flexDirection: "row", gap: HB_SPACING.xs },
  quick: {
    alignItems: "center",
    borderColor: HB_COLORS.outline,
    borderRadius: HB_RADIUS.control,
    borderWidth: 1,
    justifyContent: "center",
    minHeight: 44,
    paddingHorizontal: HB_SPACING.sm,
  },
  quickRow: { flexDirection: "row", flexWrap: "wrap", gap: HB_SPACING.xs },
  quickSelected: { backgroundColor: "#EFF8FF", borderColor: HB_COLORS.action },
  quickTextSelected: { color: HB_COLORS.action, fontWeight: "700" },
});

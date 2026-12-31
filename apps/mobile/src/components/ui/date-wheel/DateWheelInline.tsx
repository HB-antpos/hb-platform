import { useEffect, useMemo, useState, type ReactNode } from "react";
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { Button, Text } from "react-native-paper";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_SPACING } from "@/shared/theme/tokens";
import { DateWheel } from "./DateWheel";
import { BRAND, DateWheelFieldButton, useWheelWeekdayLabel } from "./DateWheelSheets";
import {
  clampWheelDate,
  countWheelRangeDays,
  getWheelToday,
  pickWheelRangeEdge,
  widenWheelBounds,
  type WheelDateRange,
  type WheelRangeEdge,
} from "./wheel-date";

export interface InlineWheelField {
  key: string;
  label: string;
  /** YYYY-MM-DD；空串表示还没填。 */
  value: string;
  /** 空值时字段里的灰字。 */
  placeholder?: string;
  /** 可留空的日期：展开后显示「清除日期」。 */
  allowClear?: boolean;
}

interface DateWheelInlineGroupProps {
  fields: InlineWheelField[];
  minDate: string;
  maxDate: string;
  /** 滚动即回传（不另设确定）：外层弹层 / 对话框自己的「应用 / 保存」才真正生效。 */
  onChange: (key: string, value: string) => void;
  /** 与字段同一行的附加控件（如「应用」按钮）。 */
  trailing?: ReactNode;
  /** 展开时滚轮下方的说明；不传则显示当前字段「日期（星期）」。 */
  summary?: (activeKey: string) => string;
  /** 字段红框（校验不通过时）。 */
  error?: boolean;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
}

/**
 * 弹层 / 对话框里用的日期字段组：一排字段，点哪个就在下面原地展开年月日滚轮改哪个，
 * 再点一次或点「完成」收起。不再叠一层弹层（iOS 上原生弹层套弹层容易出问题），也不弹键盘。
 */
export function DateWheelInlineGroup({
  fields,
  minDate,
  maxDate,
  onChange,
  trailing,
  summary,
  error = false,
  disabled = false,
  style,
}: DateWheelInlineGroupProps) {
  const { t } = useAppTranslation("common");
  const weekdayLabel = useWheelWeekdayLabel();
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const valuesKey = fields.map((field) => field.value).join("|");
  const bounds = useMemo(
    () => widenWheelBounds({ minDate, maxDate }, valuesKey.split("|")),
    [maxDate, minDate, valuesKey],
  );
  const active = fields.find((field) => field.key === activeKey) ?? null;

  // 禁用（如保存中）时收起滚轮。
  useEffect(() => {
    if (disabled) setActiveKey(null);
  }, [disabled]);

  const toggle = (field: InlineWheelField) => {
    if (activeKey === field.key) {
      setActiveKey(null);
      return;
    }
    setActiveKey(field.key);
    // 空字段一展开就先填上今天（收进范围），滚轮和字段显示一致；不想要可点「清除日期」。
    if (!field.value) onChange(field.key, clampWheelDate(getWheelToday(), bounds));
  };

  return (
    <View style={[styles.group, style]}>
      <View style={styles.row}>
        {fields.map((field) => (
          <DateWheelFieldButton
            key={field.key}
            label={field.label}
            value={field.value}
            placeholder={field.placeholder}
            active={activeKey === field.key}
            error={error}
            disabled={disabled}
            onPress={() => toggle(field)}
            style={styles.field}
          />
        ))}
        {trailing}
      </View>
      {active && active.value ? (
        <View style={styles.panel}>
          {/* 换字段时重建滚轮，直接停在该字段的日期上。 */}
          <DateWheel
            key={active.key}
            value={active.value}
            minDate={bounds.minDate}
            maxDate={bounds.maxDate}
            onChange={(date) => onChange(active.key, date)}
          />
          <View style={styles.panelFooter}>
            <Text style={styles.summary} numberOfLines={2}>
              {summary
                ? summary(active.key)
                : t("dateWheel.valueWithWeekday", { date: active.value, weekday: weekdayLabel(active.value) })}
            </Text>
            {active.allowClear ? (
              <Button
                compact
                textColor={HB_COLORS.danger}
                onPress={() => {
                  onChange(active.key, "");
                  setActiveKey(null);
                }}
              >
                {t("dateWheel.clear")}
              </Button>
            ) : null}
            <Button compact textColor={BRAND} onPress={() => setActiveKey(null)}>
              {t("dateWheel.done")}
            </Button>
          </View>
        </View>
      ) : null}
    </View>
  );
}

interface DateRangeWheelInlineProps {
  startDate: string;
  endDate: string;
  startLabel: string;
  endLabel: string;
  minDate: string;
  maxDate: string;
  onChange: (range: WheelDateRange) => void;
  trailing?: ReactNode;
  error?: boolean;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
}

/** 开始 / 结束日期的内嵌滚轮：开始晚于结束时另一头跟到同一天，滚轮下方显示「起止 · 共 N 天」。 */
export function DateRangeWheelInline({
  startDate,
  endDate,
  startLabel,
  endLabel,
  minDate,
  maxDate,
  onChange,
  trailing,
  error,
  disabled,
  style,
}: DateRangeWheelInlineProps) {
  const { t } = useAppTranslation("common");
  const weekdayLabel = useWheelWeekdayLabel();
  return (
    <DateWheelInlineGroup
      fields={[
        { key: "start", label: startLabel, value: startDate },
        { key: "end", label: endLabel, value: endDate },
      ]}
      minDate={minDate}
      maxDate={maxDate}
      onChange={(key, value) => onChange(pickWheelRangeEdge(key as WheelRangeEdge, value, { startDate, endDate }))}
      summary={() => t("dateWheel.rangeSummary", {
        start: startDate,
        startWeekday: weekdayLabel(startDate),
        end: endDate,
        endWeekday: weekdayLabel(endDate),
        count: countWheelRangeDays(startDate, endDate),
      })}
      trailing={trailing}
      error={error}
      disabled={disabled}
      style={style}
    />
  );
}

const styles = StyleSheet.create({
  group: {
    gap: HB_SPACING.xs,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: HB_SPACING.xs,
  },
  field: {
    flex: 1,
    minWidth: 0,
  },
  panel: {
    gap: 4,
  },
  panelFooter: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  summary: {
    flex: 1,
    minWidth: 0,
    fontSize: 13,
    lineHeight: 18,
    color: HB_COLORS.textSecondary,
    fontVariant: ["tabular-nums"],
  },
});

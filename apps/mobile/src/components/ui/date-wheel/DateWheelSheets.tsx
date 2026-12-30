import { useMemo, useState } from "react";
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { Button, Icon, Text } from "react-native-paper";
import { BusinessSheet } from "@/components/ui/BusinessSheet";
import { BUSINESS_UI } from "@/components/ui/business-ui";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_SPACING } from "@/shared/theme/tokens";
import { DateWheel } from "./DateWheel";
import {
  clampWheelDate,
  countWheelRangeDays,
  getWheelWeekday,
  pickWheelRangeEdge,
  type WheelDateRange,
  type WheelRangeEdge,
} from "./wheel-date";

export const BRAND = "#0958D9";
export const BRAND_SOFT = "#EAF2FF";

/** 日期 → 「周二」这类短星期文案；无法解析时为空串。 */
export function useWheelWeekdayLabel() {
  const { t } = useAppTranslation("common");
  return (date: string) => {
    const weekday = getWheelWeekday(date);
    return weekday === null ? "" : t(`dateWheel.weekdays.${weekday}`);
  };
}

interface DateWheelFieldButtonProps {
  /** 字段上方的小标题；紧凑模式不显示。 */
  label?: string;
  value: string;
  /** 跟在日期后面的灰色小字（如星期）。 */
  suffix?: string;
  compact?: boolean;
  disabled?: boolean;
  /** 值为空时显示的灰字（可留空的日期用）。 */
  placeholder?: string;
  /** 下方滚轮正在改这个字段：蓝框高亮、箭头朝上。 */
  active?: boolean;
  /** 校验不通过时红框。 */
  error?: boolean;
  accessibilityLabel?: string;
  onPress: () => void;
  style?: StyleProp<ViewStyle>;
}

/** 日期字段：只显示、不能打字，点开后从底部弹出滚轮；右侧向下箭头表示从底部弹出。 */
export function DateWheelFieldButton({
  label,
  value,
  suffix,
  compact = false,
  disabled = false,
  placeholder,
  active = false,
  error = false,
  accessibilityLabel,
  onPress,
  style,
}: DateWheelFieldButtonProps) {
  const empty = !value;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[accessibilityLabel ?? label, value || placeholder, suffix].filter(Boolean).join(" ")}
      accessibilityState={{ disabled, expanded: active }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.field,
        compact ? styles.fieldCompact : null,
        error ? styles.fieldError : null,
        active ? styles.fieldActive : null,
        disabled ? styles.fieldDisabled : null,
        pressed && !disabled ? styles.fieldPressed : null,
        style,
      ]}
    >
      <View style={styles.fieldText}>
        {!compact && label ? <Text variant="labelMedium" style={styles.fieldLabel}>{label}</Text> : null}
        {/* 日期 + 星期放一行；窄屏（如 iPhone SE、中文「周五」较宽）放不下时整体缩小字号，不截断成省略号。 */}
        <Text
          variant={compact ? "bodyMedium" : "bodyLarge"}
          numberOfLines={1}
          adjustsFontSizeToFit
          minimumFontScale={0.75}
          style={empty ? styles.fieldPlaceholder : styles.fieldValue}
        >
          {empty ? placeholder ?? "--" : value}
          {suffix && !empty ? <Text style={styles.fieldSuffix}>{` ${suffix}`}</Text> : null}
        </Text>
      </View>
      <Icon source={active ? "chevron-up" : "chevron-down"} size={18} color={active ? BRAND : HB_COLORS.textSecondary} />
    </Pressable>
  );
}

function SheetFooter({ onCancel, onConfirm }: { onCancel: () => void; onConfirm: () => void }) {
  const { t } = useAppTranslation("common");
  return (
    <View style={styles.footer}>
      <Button mode="outlined" style={styles.footerButton} contentStyle={BUSINESS_UI.buttonContent} onPress={onCancel}>
        {t("actions.cancel")}
      </Button>
      <Button mode="contained" buttonColor={BRAND} style={styles.footerButton} contentStyle={BUSINESS_UI.buttonContent} onPress={onConfirm}>
        {t("dateWheel.confirm")}
      </Button>
    </View>
  );
}

interface DateWheelSheetProps {
  visible: boolean;
  title: string;
  value: string;
  minDate: string;
  maxDate: string;
  /** 点「确定」才回传；取消、× 或点空白处不改外部状态。 */
  onConfirm: (date: string) => void;
  onDismiss: () => void;
}

/** 选一个日期的滚轮弹层（营业额报告用）。 */
export function DateWheelSheet(props: DateWheelSheetProps) {
  // 关闭即卸载：每次打开都从当前生效的日期开始。
  return props.visible ? <DateWheelSheetBody {...props} /> : null;
}

function DateWheelSheetBody({ title, value, minDate, maxDate, onConfirm, onDismiss }: DateWheelSheetProps) {
  const { t } = useAppTranslation("common");
  const weekdayLabel = useWheelWeekdayLabel();
  const bounds = useMemo(() => ({ minDate, maxDate }), [minDate, maxDate]);
  const [draft, setDraft] = useState(() => clampWheelDate(value, bounds));

  return (
    <BusinessSheet
      visible
      title={title}
      onDismiss={onDismiss}
      footer={<SheetFooter onCancel={onDismiss} onConfirm={() => onConfirm(draft)} />}
    >
      <DateWheel value={draft} minDate={minDate} maxDate={maxDate} onChange={setDraft} />
      <Text style={styles.summary}>{t("dateWheel.valueWithWeekday", { date: draft, weekday: weekdayLabel(draft) })}</Text>
    </BusinessSheet>
  );
}

interface DateRangeWheelSheetProps {
  visible: boolean;
  /** 打开时先改哪一头（点了哪个字段）。 */
  initialEdge: WheelRangeEdge;
  startDate: string;
  endDate: string;
  minDate: string;
  maxDate: string;
  /** 点「确定」后两个日期一起回传，只触发一次查询；取消、× 或点空白处不改。 */
  onConfirm: (range: WheelDateRange) => void;
  onDismiss: () => void;
}

/** 选开始 + 结束日期的滚轮弹层（商品报告用）：上方两格切换正在改哪一头，下方三列滚轮。 */
export function DateRangeWheelSheet(props: DateRangeWheelSheetProps) {
  return props.visible ? <DateRangeWheelSheetBody {...props} /> : null;
}

function DateRangeWheelSheetBody({
  initialEdge,
  startDate,
  endDate,
  minDate,
  maxDate,
  onConfirm,
  onDismiss,
}: DateRangeWheelSheetProps) {
  const { t } = useAppTranslation("common");
  const weekdayLabel = useWheelWeekdayLabel();
  const bounds = useMemo(() => ({ minDate, maxDate }), [minDate, maxDate]);
  const [edge, setEdge] = useState<WheelRangeEdge>(initialEdge);
  const [draft, setDraft] = useState<WheelDateRange>(() => {
    const start = clampWheelDate(startDate, bounds);
    const end = clampWheelDate(endDate, bounds);
    return start <= end ? { startDate: start, endDate: end } : { startDate: start, endDate: start };
  });
  const editingDate = edge === "start" ? draft.startDate : draft.endDate;

  const renderEdge = (key: WheelRangeEdge, label: string, date: string) => {
    const active = edge === key;
    return (
      <Pressable
        key={key}
        accessibilityRole="tab"
        accessibilityState={{ selected: active }}
        accessibilityLabel={`${label} ${date} ${weekdayLabel(date)}`}
        onPress={() => setEdge(key)}
        style={[styles.edge, active ? styles.edgeActive : null]}
      >
        <Text style={[styles.edgeLabel, active ? styles.edgeLabelActive : null]}>{label}</Text>
        <Text numberOfLines={1} style={[styles.edgeValue, active ? styles.edgeValueActive : null]}>
          {date}
          <Text style={styles.edgeWeekday}>{` ${weekdayLabel(date)}`}</Text>
        </Text>
      </Pressable>
    );
  };

  return (
    <BusinessSheet
      visible
      title={t("dateWheel.title")}
      onDismiss={onDismiss}
      footer={<SheetFooter onCancel={onDismiss} onConfirm={() => onConfirm(draft)} />}
    >
      <View style={styles.edges} accessibilityRole="tablist">
        {renderEdge("start", t("dateWheel.start"), draft.startDate)}
        {renderEdge("end", t("dateWheel.end"), draft.endDate)}
      </View>
      {/* 切换开始 / 结束时重建滚轮，直接停在那一头的日期上。 */}
      <DateWheel
        key={edge}
        value={editingDate}
        minDate={minDate}
        maxDate={maxDate}
        onChange={(date) => setDraft((current) => pickWheelRangeEdge(edge, date, current))}
      />
      <Text style={styles.summary}>
        {t("dateWheel.rangeSummary", {
          start: draft.startDate,
          startWeekday: weekdayLabel(draft.startDate),
          end: draft.endDate,
          endWeekday: weekdayLabel(draft.endDate),
          count: countWheelRangeDays(draft.startDate, draft.endDate),
        })}
      </Text>
    </BusinessSheet>
  );
}

interface WheelDateFieldProps {
  value: string;
  minDate: string;
  maxDate: string;
  /** 弹层标题；非紧凑模式也作字段小标题。 */
  label: string;
  compact?: boolean;
  valueSuffix?: string;
  disabled?: boolean;
  onChange: (date: string) => void;
  style?: StyleProp<ViewStyle>;
}

/** 日期字段 + 单日期滚轮弹层；日期没变时点「确定」不回调。 */
export function WheelDateField({
  value,
  minDate,
  maxDate,
  label,
  compact = false,
  valueSuffix,
  disabled = false,
  onChange,
  style,
}: WheelDateFieldProps) {
  const [visible, setVisible] = useState(false);
  return (
    <>
      <DateWheelFieldButton
        label={label}
        accessibilityLabel={label}
        value={value}
        suffix={valueSuffix}
        compact={compact}
        disabled={disabled}
        onPress={() => setVisible(true)}
        style={style}
      />
      <DateWheelSheet
        visible={visible}
        title={label}
        value={value}
        minDate={minDate}
        maxDate={maxDate}
        onDismiss={() => setVisible(false)}
        onConfirm={(date) => {
          setVisible(false);
          if (date !== value) onChange(date);
        }}
      />
    </>
  );
}

const styles = StyleSheet.create({
  // 外观沿用原日历字段（MonthDatePickerField）：日期卡和工具栏换组件后尺寸不变。
  field: {
    minHeight: 56,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingLeft: 14,
    paddingRight: 10,
    borderWidth: 1,
    borderColor: "#D1D5DB",
    borderRadius: 8,
    backgroundColor: HB_COLORS.white,
  },
  fieldCompact: {
    minHeight: 44,
    paddingLeft: 12,
  },
  fieldActive: {
    borderWidth: 2,
    borderColor: BRAND,
    backgroundColor: BRAND_SOFT,
  },
  fieldError: {
    borderColor: HB_COLORS.danger,
  },
  fieldPlaceholder: {
    color: "#9CA3AF",
  },
  fieldDisabled: {
    backgroundColor: HB_COLORS.surfaceMuted,
    opacity: 0.7,
  },
  fieldPressed: {
    backgroundColor: HB_COLORS.surfaceMuted,
  },
  fieldText: {
    flex: 1,
    minWidth: 0,
    gap: 2,
    paddingVertical: 8,
  },
  fieldLabel: {
    color: "#6B7280",
  },
  fieldValue: {
    color: "#111827",
    fontVariant: ["tabular-nums"],
  },
  fieldSuffix: {
    fontSize: 12,
    color: "#6B7280",
  },
  edges: {
    flexDirection: "row",
    gap: HB_SPACING.xs,
  },
  edge: {
    flex: 1,
    minWidth: 0,
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderWidth: 1.5,
    borderColor: HB_COLORS.outline,
    borderRadius: 10,
    backgroundColor: HB_COLORS.white,
  },
  edgeActive: {
    borderWidth: 2,
    borderColor: BRAND,
    backgroundColor: BRAND_SOFT,
  },
  edgeLabel: {
    fontSize: 12,
    lineHeight: 16,
    color: "#6B7280",
  },
  edgeLabelActive: {
    color: BRAND,
    fontWeight: "600",
  },
  edgeValue: {
    marginTop: 2,
    fontSize: 17,
    lineHeight: 24,
    fontWeight: "600",
    color: "#344054",
    fontVariant: ["tabular-nums"],
  },
  edgeValueActive: {
    color: HB_COLORS.textPrimary,
  },
  edgeWeekday: {
    fontSize: 12,
    fontWeight: "400",
    color: "#6B7280",
  },
  summary: {
    fontSize: 13,
    lineHeight: 18,
    textAlign: "center",
    color: HB_COLORS.textSecondary,
    fontVariant: ["tabular-nums"],
  },
  footer: {
    flexDirection: "row",
    gap: HB_SPACING.sm,
  },
  footerButton: {
    flex: 1,
  },
});

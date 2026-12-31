import { useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";

import type { BalloonBookingText } from "../balloon-booking-copy";
import {
  isPickupDateEnabled,
  isPickupHourEnabled,
  isPickupMinuteEnabled,
  PICKUP_ADJUST_MINUTES,
  PICKUP_HOURS,
  PICKUP_MINUTES,
  pickupDateKeys,
  pickupWindow,
  selectionToMs,
  shiftPickup,
  withPickupDate,
  withPickupHour,
  type PickupSelection,
} from "../balloon-booking-pickup";
import { balloonBookingReminderTimes } from "../balloon-booking-reminders";
import {
  addDays,
  dateKeyOf,
  formatClock,
  formatDayClock,
  formatDuration,
  minutesUntil,
  monthDayLabel,
  weekdayLabel,
  type BalloonBookingLocale,
} from "../balloon-booking-time";

import { BalloonBookingNumberPad } from "./balloon-booking-keyboard";

import { PosButton } from "@/ui/controls/pos-button";
import { PosPill } from "@/ui/controls/pos-pill";
import { PosPressable } from "@/ui/controls/pos-pressable";
import { usePosViewport } from "@/ui/shell/pos-viewport-fit";
import { createPosStyles, posRadius, posTouch, usePosThemeVersion } from "@/ui/theme";

const COLUMNS = 8;
/** 比这矮的屏（iPad mini 横屏 744）格子收紧一档，日期、点、分才能一屏放完，不用滚动。 */
const COMPACT_VIEWPORT_HEIGHT = 780;

/** 12 点制的钟点：7 AM、12 PM。 */
function hourLabel(hour: number): string {
  return `${hour % 12 === 0 ? 12 : hour % 12} ${hour < 12 ? "AM" : "PM"}`;
}

export type PickupTimePickerProps = Readonly<{
  locale: BalloonBookingLocale;
  nowMs: number;
  onChange(selection: PickupSelection): void;
  selection: PickupSelection;
  t: BalloonBookingText;
  timeZone: string;
}>;

/**
 * 选取货时间：日期、点、分各点一下；−10 分 / +10 分微调；「其他」直接输入 0 到 59 分。
 * 登记和「改取货时间」共用。能不能选全部由 balloon-booking-pickup 判断。
 */
export function PickupTimePicker({
  locale,
  nowMs,
  onChange,
  selection,
  t,
  timeZone,
}: PickupTimePickerProps) {
  usePosThemeVersion();
  const compact = usePosViewport().height < COMPACT_VIEWPORT_HEIGHT;
  const cellHeight = compact ? posTouch.small : 54;
  const [enteringMinute, setEnteringMinute] = useState(false);
  const pickupAtMs = selectionToMs(selection, timeZone);
  const today = dateKeyOf(nowMs, timeZone);
  const customMinute =
    selection.minute !== null && selection.minute % 5 !== 0
      ? selection.minute
      : null;
  const earlier = shiftPickup(selection, -PICKUP_ADJUST_MINUTES, nowMs, timeZone);
  const later = shiftPickup(selection, PICKUP_ADJUST_MINUTES, nowMs, timeZone);
  const anyMinuteEnabled =
    selection.hour !== null &&
    isPickupHourEnabled(selection.dateKey, selection.hour, nowMs, timeZone);

  const dayNote = (dateKey: string) =>
    dateKey === today
      ? locale === "zh" ? "今天" : "Today"
      : dateKey === addDays(today, 1)
        ? locale === "zh" ? "明天" : "Tmrw"
        : weekdayLabel(dateKey, locale);

  return (
    <View style={styles.root} testID="pickup-time-picker">
      <ScrollView
        contentContainerStyle={[styles.content, compact && styles.contentCompact]}
        focusable={false}
      >
        <View style={styles.head}>
          <View style={styles.headCopy}>
            <Text style={styles.label}>{t("pickup.label")}</Text>
            <View style={styles.valueRow}>
              <Text
                adjustsFontSizeToFit
                numberOfLines={1}
                style={[styles.value, pickupAtMs === null && styles.valueEmpty]}
                testID="pickup-time-value"
              >
                {pickupAtMs === null
                  ? t("field.pickup.empty")
                  : formatDayClock(pickupAtMs, nowMs, timeZone, locale)}
              </Text>
              {pickupAtMs !== null ? (
                <PosPill
                  label={t("pickup.after", {
                    duration: formatDuration(minutesUntil(pickupAtMs, nowMs), locale),
                  })}
                  testID="pickup-time-after"
                  tone="accent"
                />
              ) : null}
            </View>
          </View>
          <PosButton
            disabled={earlier === null}
            label={t("pickup.minus")}
            onPress={() => earlier && onChange(earlier)}
            size="medium"
            testID="pickup-minus-10"
            tone="quiet"
          />
          <PosButton
            disabled={later === null}
            label={t("pickup.plus")}
            onPress={() => later && onChange(later)}
            size="medium"
            testID="pickup-plus-10"
            tone="quiet"
          />
        </View>

        <Text style={styles.label}>{t("pickup.date")}</Text>
        <Grid
          cells={pickupDateKeys(nowMs, timeZone).map((dateKey) => ({
            id: dateKey,
            enabled: isPickupDateEnabled(dateKey, nowMs, timeZone),
            label: monthDayLabel(dateKey, locale),
            note: dayNote(dateKey),
            selected: selection.dateKey === dateKey,
            onPress: () =>
              onChange(withPickupDate(selection, dateKey, nowMs, timeZone)),
          }))}
          columns={COLUMNS}
          height={compact ? posTouch.small : 56}
          testIDPrefix="pickup-date"
        />

        <Text style={styles.label}>{t("pickup.hour")}</Text>
        <Grid
          cells={PICKUP_HOURS.map((hour) => ({
            id: String(hour),
            enabled: isPickupHourEnabled(selection.dateKey, hour, nowMs, timeZone),
            label: hourLabel(hour),
            selected: selection.hour === hour,
            onPress: () =>
              onChange(withPickupHour(selection, hour, nowMs, timeZone)),
          }))}
          columns={COLUMNS}
          height={cellHeight}
          testIDPrefix="pickup-hour"
        />

        <Text style={styles.label}>{t("pickup.minute")}</Text>
        <Grid
          cells={[
            ...PICKUP_MINUTES.map((minute) => ({
              id: String(minute),
              enabled: isPickupMinuteEnabled(selection, minute, nowMs, timeZone),
              label: String(minute).padStart(2, "0"),
              selected: selection.minute === minute,
              onPress: () => onChange({ ...selection, minute }),
            })),
            {
              id: "other",
              enabled: anyMinuteEnabled,
              flex: 1.5,
              label:
                customMinute === null
                  ? t("pickup.other")
                  : String(customMinute).padStart(2, "0"),
              ...(customMinute === null ? {} : { note: t("pickup.other") }),
              selected: customMinute !== null,
              onPress: () => setEnteringMinute(true),
            },
          ]}
          columns={PICKUP_MINUTES.length + 1}
          height={cellHeight}
          testIDPrefix="pickup-minute"
        />
      </ScrollView>

      {enteringMinute && selection.hour !== null ? (
        <MinuteEntry
          compact={compact}
          hour={selection.hour}
          initialMinute={selection.minute}
          isAllowed={(minute) =>
            isPickupMinuteEnabled(selection, minute, nowMs, timeZone)
          }
          onClose={() => setEnteringMinute(false)}
          onSubmit={(minute) => {
            setEnteringMinute(false);
            onChange({ ...selection, minute });
          }}
          t={t}
        />
      ) : null}
    </View>
  );
}

/** 「现在 10:44 AM，最早可选 11:14 AM。会在 12:17 PM、1:17 PM、1:47 PM 提醒全店收银机。」 */
export function pickupHint(
  selection: PickupSelection,
  nowMs: number,
  timeZone: string,
  locale: BalloonBookingLocale,
  t: BalloonBookingText,
): string {
  const { earliestMs } = pickupWindow(nowMs);
  const earliest = t("pickup.earliest", {
    now: formatClock(nowMs, timeZone),
    earliest: formatClock(earliestMs, timeZone),
  });
  const pickupAtMs = selectionToMs(selection, timeZone);
  if (pickupAtMs === null) return earliest;
  const times = balloonBookingReminderTimes({
    pickupAtMs,
    scheduledAtMs: nowMs,
    snoozedUntilMs: null,
    status: "Pending",
  }).map((time) => formatClock(time, timeZone));
  const separator = locale === "zh" ? "、" : ", ";
  const reminders = t("pickup.reminders", { times: times.join(separator) });
  return locale === "zh" ? `${earliest}${reminders}` : `${earliest} ${reminders}`;
}

type Cell = Readonly<{
  id: string;
  enabled: boolean;
  flex?: number;
  label: string;
  note?: string;
  selected: boolean;
  onPress(): void;
}>;

function Grid({
  cells,
  columns,
  height,
  testIDPrefix,
}: Readonly<{
  cells: readonly Cell[];
  columns: number;
  height: number;
  testIDPrefix: string;
}>) {
  const rows = Array.from(
    { length: Math.ceil(cells.length / columns) },
    (_, index) => cells.slice(index * columns, (index + 1) * columns),
  );
  return (
    <View style={styles.grid}>
      {rows.map((row, rowIndex) => (
        <View key={rowIndex} style={styles.gridRow}>
          {row.map((cell) => (
            <PosPressable
              accessibilityLabel={cell.note ? `${cell.label} ${cell.note}` : cell.label}
              accessibilityRole="button"
              accessibilityState={{ disabled: !cell.enabled, selected: cell.selected }}
              disabled={!cell.enabled}
              key={cell.id}
              onPress={cell.onPress}
              style={({ pressed }) => [
                styles.cell,
                { flex: cell.flex ?? 1, height },
                !cell.enabled && styles.cellDisabled,
                cell.selected && styles.cellSelected,
                pressed && cell.enabled && styles.cellPressed,
              ]}
              testID={`${testIDPrefix}-${cell.id}`}
            >
              <Text
                adjustsFontSizeToFit
                numberOfLines={1}
                style={[
                  styles.cellText,
                  !cell.enabled && styles.cellTextDisabled,
                  cell.selected && styles.cellTextSelected,
                ]}
              >
                {cell.label}
              </Text>
              {cell.note ? (
                <Text
                  numberOfLines={1}
                  style={[
                    styles.cellNote,
                    !cell.enabled && styles.cellTextDisabled,
                    cell.selected && styles.cellTextSelected,
                  ]}
                >
                  {cell.note}
                </Text>
              ) : null}
            </PosPressable>
          ))}
          {/* 最后一行不满时补空位，格子和上一行对齐。 */}
          {Array.from({ length: columns - row.length }, (_, index) => (
            <View key={`empty-${index}`} style={styles.cellEmpty} />
          ))}
        </View>
      ))}
    </View>
  );
}

function MinuteEntry({
  compact,
  hour,
  initialMinute,
  isAllowed,
  onClose,
  onSubmit,
  t,
}: Readonly<{
  compact: boolean;
  hour: number;
  initialMinute: number | null;
  isAllowed(minute: number): boolean;
  onClose(): void;
  onSubmit(minute: number): void;
  t: BalloonBookingText;
}>) {
  const initial =
    initialMinute === null ? "" : String(initialMinute).padStart(2, "0");
  const [digits, setDigits] = useState(initial);
  // 打开时显示的是现在的分钟；第一次按数字就从头输入，不用先清空。
  const [pristine, setPristine] = useState(true);
  const minute = digits === "" ? null : Number(digits);
  const allowed = minute !== null && isAllowed(minute);
  // 只按了 0 到 5 时后面多半还有一位（15 分先按 1），先不报「不能选」；「确定」仍是灰的。
  const finished = digits.length === 2 || Number(digits) > 5;
  const [clock, period] = hourLabel(hour).split(" ");

  return (
    <View style={styles.entryLayer} testID="pickup-minute-entry">
      <View style={styles.entry}>
        <View style={[styles.entryBody, compact && styles.entryBodyCompact]}>
          <Text style={styles.label}>{t("pickup.enterMinute")}</Text>
          <View style={styles.entryValueRow}>
            <Text style={styles.entryValue}>{clock}:</Text>
            <View style={styles.entryMinute}>
              <Text
                style={[styles.entryValue, styles.entryMinuteText]}
                testID="pickup-minute-entry-value"
              >
                {digits === "" ? "--" : digits}
              </Text>
            </View>
            <Text style={styles.entryValue}>{period}</Text>
            {/* 放在同一行右边：出现和消失时键盘不会上下跳。 */}
            {finished && !allowed ? (
              <Text
                accessibilityRole="alert"
                style={styles.entryError}
                testID="pickup-minute-entry-error"
              >
                {t("pickup.minuteUnavailable")}
              </Text>
            ) : null}
          </View>
          <BalloonBookingNumberPad
            keyHeight={compact ? posTouch.small : 60}
            onKey={(key) => {
              setPristine(false);
              if (key === "clear") return setDigits("");
              if (key === "backspace") return setDigits((current) => current.slice(0, -1));
              setDigits((current) => {
                const next = pristine ? key : `${current}${key}`;
                // 第三位或超过 59 的按键不收，已经输入的不变。
                return next.length > 2 || Number(next) > 59 ? current : next;
              });
            }}
            t={t}
            testIDPrefix="pickup-minute-pad"
          />
        </View>
        <View style={[styles.entryFooter, compact && styles.entryFooterCompact]}>
          <PosButton
            fill
            label={t("back")}
            onPress={onClose}
            sound="navigate"
            testID="pickup-minute-entry-back"
            tone="quiet"
          />
          <PosButton
            disabled={!allowed}
            fill
            label={t("ok")}
            onPress={() => {
              if (minute !== null && allowed) onSubmit(minute);
            }}
            testID="pickup-minute-entry-ok"
            tone="primary"
          />
        </View>
      </View>
    </View>
  );
}

const styles = createPosStyles((colors) => ({
  root: { flex: 1, minHeight: 0 },
  content: { gap: 8, paddingBottom: 4 },
  contentCompact: { gap: 6, paddingBottom: 0 },
  head: { alignItems: "center", flexDirection: "row", gap: 10 },
  headCopy: { flex: 1, minWidth: 0 },
  label: { color: colors.mutedInk, fontSize: 14, fontWeight: "700" },
  valueRow: { alignItems: "center", flexDirection: "row", gap: 12 },
  value: {
    color: colors.ink,
    flexShrink: 1,
    fontSize: 32,
    fontVariant: ["tabular-nums"],
    fontWeight: "900",
    lineHeight: 40,
  },
  valueEmpty: { color: colors.placeholder },
  grid: { gap: 8, marginBottom: 4 },
  gridRow: { flexDirection: "row", gap: 8 },
  cell: {
    alignItems: "center",
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderRadius: posRadius.medium,
    borderWidth: 1.5,
    justifyContent: "center",
    minWidth: 0,
    paddingHorizontal: 2,
  },
  // 边框和内边距要和真格子一样，否则最后一行的格子会比上一行宽一点点。
  cellEmpty: { borderColor: "transparent", borderWidth: 1.5, flex: 1, paddingHorizontal: 2 },
  cellDisabled: {
    backgroundColor: colors.disabledSurface,
    borderColor: colors.disabledBorder,
  },
  cellSelected: { backgroundColor: colors.accent, borderColor: colors.accent },
  cellPressed: { opacity: 0.72 },
  cellText: {
    color: colors.ink,
    fontSize: 17,
    fontVariant: ["tabular-nums"],
    fontWeight: "800",
  },
  cellNote: { color: colors.mutedInk, fontSize: 12, fontWeight: "600" },
  cellTextDisabled: { color: colors.disabledInk },
  cellTextSelected: { color: colors.onAccent },
  entryLayer: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    backgroundColor: colors.surface,
    justifyContent: "center",
  },
  entry: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderRadius: posRadius.sheet,
    borderWidth: 1.5,
    maxHeight: "100%",
    maxWidth: 440,
    overflow: "hidden",
    width: "100%",
  },
  entryBody: { gap: 10, padding: 20 },
  entryBodyCompact: { gap: 6, padding: 12 },
  entryValueRow: { alignItems: "center", flexDirection: "row", gap: 8 },
  entryValue: {
    color: colors.ink,
    fontSize: 38,
    fontVariant: ["tabular-nums"],
    fontWeight: "900",
  },
  entryMinute: {
    alignItems: "center",
    backgroundColor: colors.accentSoft,
    borderColor: colors.accent,
    borderRadius: posRadius.medium,
    borderWidth: 1.5,
    minWidth: 76,
    paddingHorizontal: 12,
  },
  entryMinuteText: { color: colors.accent },
  entryError: {
    color: colors.red,
    flex: 1,
    fontSize: 14,
    fontWeight: "700",
    lineHeight: 19,
    marginLeft: 6,
  },
  entryFooter: {
    backgroundColor: colors.surfaceAlt,
    borderTopColor: colors.border,
    borderTopWidth: 1,
    flexDirection: "row",
    gap: 12,
    padding: 16,
  },
  entryFooterCompact: { padding: 10 },
}));

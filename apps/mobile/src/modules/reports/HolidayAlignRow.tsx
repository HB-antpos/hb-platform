import { StyleSheet, View } from "react-native";
import { Switch, Text } from "react-native-paper";
import {
  getPlainCompareNote,
  type HolidayAlignment,
  type HolidayCompareNote,
  type ReportDateSpan,
} from "@/modules/reports/holiday-alignment";
import { parseDateKey } from "@/modules/reports/periods";
import { REPORT_UI } from "@/modules/reports/report-card-parts";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";

/** 同期说明的文案（「同为圣诞节前 1 天」「按圣诞节倒推」等），开关行与每日明细共用。 */
export function useHolidayCompareText() {
  const { t } = useAppTranslation("common");
  const noteText = (note: HolidayCompareNote) =>
    t(`reports.holidayAlign.notes.${note.key}`, {
      holiday: t(`reports.holidayAlign.holidays.${note.holiday}`),
      count: note.count,
    });
  const weekdayText = (dateKey: string) => t(`reports.weekdaysShort.${parseDateKey(dateKey).getDay()}`);
  const spanText = ({ startDate, endDate }: ReportDateSpan) =>
    startDate === endDate
      ? t("reports.holidayAlign.compareDay", { date: startDate, weekday: weekdayText(startDate) })
      : t("reports.holidayAlign.compareRange", {
          start: startDate,
          // 同一年只写月日，保证中文一行放得下。
          end: startDate.slice(0, 4) === endDate.slice(0, 4) ? endDate.slice(5) : endDate,
        });
  const pairedDayText = (dateKey: string) =>
    t("reports.holidayAlign.pairedDay", { date: dateKey.slice(5), weekday: weekdayText(dateKey) });
  return { noteText, spanText, pairedDayText };
}

/**
 * 日期筛选卡底部的「按节日对比同期」开关行，营业额报告与商品报告共用。
 * 第二行始终写出实际对比的日期；月视图由调用方不渲染本行。
 */
export function HolidayAlignRow({
  compare,
  alignment,
  value,
  onValueChange,
}: {
  /** 当前实际查询的同期。 */
  compare: ReportDateSpan;
  /** 打开时的对齐结果；关闭时为 null。 */
  alignment: HolidayAlignment | null;
  value: boolean;
  onValueChange: (value: boolean) => void;
}) {
  const { t } = useAppTranslation("common");
  const { noteText, spanText } = useHolidayCompareText();
  const note = alignment ? alignment.note : getPlainCompareNote(compare);
  const description = note ? `${spanText(compare)} · ${noteText(note)}` : spanText(compare);
  return (
    <View style={styles.row}>
      <View style={styles.textBlock}>
        <Text style={styles.title}>{t("reports.holidayAlign.title")}</Text>
        <Text style={[styles.description, alignment ? styles.descriptionOn : null]}>{description}</Text>
      </View>
      <Switch
        value={value}
        onValueChange={onValueChange}
        color={REPORT_UI.accent}
        accessibilityLabel={t("reports.holidayAlign.title")}
        accessibilityHint={description}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingTop: 9,
    borderTopWidth: 1,
    borderTopColor: REPORT_UI.divider,
  },
  textBlock: {
    flex: 1,
    minWidth: 0,
    gap: 1,
  },
  title: {
    color: REPORT_UI.text,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
  },
  description: {
    color: REPORT_UI.muted,
    fontSize: 12,
    lineHeight: 17,
    fontVariant: ["tabular-nums"],
  },
  descriptionOn: {
    color: REPORT_UI.accent,
    fontWeight: "600",
  },
});

// 整周补工时共用部件：每日明细和合计。店长审核详情、员工「本周补工时」、工时明细都用。
// 分钟全部由后端算好，这里只排版。
import { StyleSheet, View } from "react-native";
import { Text } from "react-native-paper";
import {
  makeupMinutesStillNeeded,
  pairRawPunches,
  summarizeMakeupDays,
  type WeeklyMakeup,
  type WeeklyMakeupDay,
} from "@/modules/attendance/work-time-review";
import type { AttendanceStatusTone } from "../AdjustmentFormControls";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_SPACING } from "@/shared/theme/tokens";
import { DetailCard } from "../approvals/approval-ui";
import { useApprovalDateLabels } from "../approvals/use-approval-labels";

const STATUS_TONES: Record<string, AttendanceStatusTone> = {
  Pending: "warning",
  Approved: "success",
  Declined: "neutral",
  NotEnough: "danger",
};

export function weeklyMakeupTone(status: string): AttendanceStatusTone {
  return STATUS_TONES[status] ?? "neutral";
}

function DayRow({ day }: { day: WeeklyMakeupDay }) {
  const { t } = useAppTranslation(["attendance", "common"]);
  const { weekdayDate } = useApprovalDateLabels();
  const punches = pairRawPunches(day.rawPunches)
    .map((pair) => `${pair.rawIn ?? "--:--"}–${pair.rawOut ?? "--:--"}`)
    .join(" · ");
  return (
    <View style={styles.day}>
      <View style={styles.dayText}>
        <Text variant="bodyMedium" style={styles.strong}>{weekdayDate(day.workDate)}</Text>
        <Text variant="bodySmall" style={styles.muted}>
          {punches || (day.isCompleted ? t("workTime.notPunched") : t("weeklyMakeup.upcoming"))}
        </Text>
      </View>
      <View style={styles.dayMinutes}>
        {day.availableMinutes > 0 ? <Text variant="bodySmall" style={styles.extra}>{t("weeklyMakeup.extra", { minutes: day.availableMinutes })}</Text> : null}
        {day.shortMinutes > 0 ? <Text variant="bodySmall" style={styles.short}>{t("weeklyMakeup.short", { minutes: day.shortMinutes })}</Text> : null}
      </View>
    </View>
  );
}

export function WeeklyMakeupDays({ week }: { week: WeeklyMakeup }) {
  const { t } = useAppTranslation(["attendance", "common"]);
  const { weekdayDate } = useApprovalDateLabels();
  return (
    <DetailCard title={t("weeklyMakeup.daily")}>
      {week.days.map((day) => <DayRow key={day.scheduleGuid} day={day} />)}
      {summarizeMakeupDays(week.days).overtimeDays.map((day) => (
        <Text key={day.scheduleGuid} variant="bodySmall" style={styles.muted}>
          {t("weeklyMakeup.usedByOvertime", { date: weekdayDate(day.workDate), minutes: day.usedByOvertimeMinutes })}
        </Text>
      ))}
    </DetailCard>
  );
}

export function WeeklyMakeupTotals({ week }: { week: WeeklyMakeup }) {
  const { t } = useAppTranslation(["attendance", "common"]);
  const totals = summarizeMakeupDays(week.days);
  const row = (label: string, minutes: number) => (
    <View style={styles.total}>
      <Text variant="bodyMedium" style={styles.totalLabel}>{label}</Text>
      <Text variant="bodyMedium" style={styles.totalValue}>{t("weeklyMakeup.minutes", { minutes })}</Text>
    </View>
  );
  return (
    <DetailCard title={t("weeklyMakeup.totals")}>
      {row(t("weeklyMakeup.shortLine", { late: totals.lateMinutes, early: totals.earlyLeaveMinutes }), week.shortMinutes)}
      {row(t("weeklyMakeup.availableLine", { arrival: totals.earlyArrivalMinutes, departure: totals.lateDepartureMinutes }), week.availableMinutes)}
      {week.shortMinutes > 0 && makeupMinutesStillNeeded(week) === 0 ? (
        <View style={styles.enough}>
          {row(t("weeklyMakeup.enough", { available: week.availableMinutes, short: week.shortMinutes }), week.makeupMinutes)}
        </View>
      ) : null}
    </DetailCard>
  );
}

const styles = StyleSheet.create({
  day: { alignItems: "center", flexDirection: "row", gap: HB_SPACING.sm, justifyContent: "space-between" },
  dayMinutes: { alignItems: "flex-end" },
  dayText: { flex: 1, gap: 2 },
  enough: { backgroundColor: "#ECFDF3", borderRadius: 10, padding: HB_SPACING.sm },
  extra: { color: HB_COLORS.success, fontVariant: ["tabular-nums"], fontWeight: "600" },
  muted: { color: HB_COLORS.textSecondary, fontVariant: ["tabular-nums"] },
  short: { color: HB_COLORS.danger, fontVariant: ["tabular-nums"], fontWeight: "600" },
  strong: { color: HB_COLORS.textPrimary, fontWeight: "600" },
  total: { flexDirection: "row", gap: HB_SPACING.sm, justifyContent: "space-between" },
  totalLabel: { color: HB_COLORS.textPrimary, flex: 1 },
  totalValue: { color: HB_COLORS.textPrimary, fontVariant: ["tabular-nums"], fontWeight: "700" },
});

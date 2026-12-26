// 迟到早退记录：按周汇总次数，下面逐条列出。员工看自己的；店长从工时明细进来，看这个人在本店的。
// 补工时或修改计入工时只改工时，这里的记录一直保留。
import { StyleSheet, View } from "react-native";
import { ActivityIndicator, Text } from "react-native-paper";
import { useQuery } from "@tanstack/react-query";
import { BusinessSheet } from "@/components/ui/BusinessSheet";
import {
  groupLatenessByWeek,
  weekEndOf,
  type LatenessRecord,
  type LatenessWeek,
} from "@/modules/attendance/work-time-review";
import { getLatenessReport, latenessQueryKey, type LatenessScope } from "@/modules/attendance/work-time-review-api";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import type { AttendanceStatusTone } from "../AdjustmentFormControls";
import { DetailCard, TypeTag } from "../approvals/approval-ui";
import { useApprovalDateLabels } from "../approvals/use-approval-labels";
import { LeaveNotice } from "../leave/leave-ui";

const OUTCOME_TONES: Record<string, AttendanceStatusTone> = { MadeUp: "success", Corrected: "accent", Pending: "warning" };

function WeekSummary({ week, showStore }: { week: LatenessWeek; showStore: boolean }) {
  const { t } = useAppTranslation(["attendance", "common"]);
  const row = (key: string, count: number, minutes: number, frequentKey?: string) => (
    <View key={key} style={styles.row}>
      <Text variant="bodyMedium" style={styles.flex}>{t(`lateness.${key}`)}</Text>
      {frequentKey ? <TypeTag label={t(frequentKey)} tone="warning" /> : null}
      <Text variant="bodyMedium" style={styles.value}>{t("lateness.countMinutes", { count, minutes })}</Text>
    </View>
  );
  return (
    <DetailCard title={showStore ? week.storeName ?? week.storeCode : undefined}>
      {row("late", week.lateCount, week.lateMinutes)}
      {row("earlyLeave", week.earlyLeaveCount, week.earlyLeaveMinutes)}
      {row("minorLate", week.minorLateCount, week.minorLateMinutes, week.isFrequentMinorLate ? "lateness.frequentLate" : undefined)}
      {row("minorEarlyLeave", week.minorEarlyLeaveCount, week.minorEarlyLeaveMinutes, week.isFrequentMinorEarlyLeave ? "lateness.frequentEarlyLeave" : undefined)}
    </DetailCard>
  );
}

function RecordRow({ record }: { record: LatenessRecord }) {
  const { t } = useAppTranslation(["attendance", "common"]);
  const { weekdayDate } = useApprovalDateLabels();
  const kind = record.isEarlyLeave
    ? record.isMinor ? "minorEarlyLeave" : "earlyLeave"
    : record.isMinor ? "minorLate" : "late";
  return (
    <View style={styles.record}>
      <View style={styles.row}>
        <Text variant="titleSmall" style={styles.flex}>
          {`${weekdayDate(record.workDate)} ${t(`lateness.${kind}`)} ${t("weeklyMakeup.minutes", { minutes: record.minutes })}`}
        </Text>
        {/* 小迟到只记录，没有「处理结果」可言。 */}
        {record.isMinor ? null : (
          <TypeTag label={t(`lateness.outcome.${record.outcome}`, record.outcome)} tone={OUTCOME_TONES[record.outcome] ?? "neutral"} />
        )}
      </View>
      <Text variant="bodySmall" style={styles.muted}>
        {t("lateness.recordLine", { start: record.scheduleStart, end: record.scheduleEnd, time: record.punchTime })}
      </Text>
      {record.correctionReason || record.correctedByName ? (
        <Text variant="bodySmall" style={styles.muted}>
          {[record.correctionReason, record.correctedByName].filter(Boolean).join(" · ")}
        </Text>
      ) : null}
    </View>
  );
}

export function LatenessRecordsSheet({ scope, employeeName, onDismiss }: {
  /** 不传 = 看自己的。 */
  scope?: LatenessScope;
  employeeName?: string;
  onDismiss: () => void;
}) {
  const { t } = useAppTranslation(["attendance", "common"]);
  const { weekdayDate } = useApprovalDateLabels();
  const query = useQuery({ queryKey: latenessQueryKey(scope), queryFn: () => getLatenessReport(scope) });
  const groups = query.data ? groupLatenessByWeek(query.data) : [];
  return (
    <BusinessSheet
      visible
      title={t("lateness.title")}
      subtitle={[
        employeeName,
        query.data?.fromDate ? t("weeklyMakeup.weekRange", { from: query.data.fromDate.slice(5), to: query.data.toDate.slice(5) }) : "",
      ].filter(Boolean).join(" · ")}
      onDismiss={onDismiss}
    >
      <View style={styles.body}>
        {query.isLoading ? <ActivityIndicator /> : null}
        {query.isError ? (
          <LeaveNotice text={t("lateness.loadFailed")} actionLabel={t("common:actions.retry")} onAction={() => void query.refetch()} />
        ) : null}
        {query.isSuccess && !groups.length ? <Text style={styles.muted}>{t("lateness.empty")}</Text> : null}
        {groups.map((group) => (
          <View key={group.weekStart} style={styles.body}>
            <Text variant="labelLarge" style={styles.muted}>
              {t("weeklyMakeup.weekRange", { from: weekdayDate(group.weekStart), to: weekdayDate(weekEndOf(group.weekStart)) })}
            </Text>
            {group.summaries.map((week) => (
              <WeekSummary key={`${week.storeCode}-${week.userGuid}`} week={week} showStore={group.summaries.length > 1} />
            ))}
            {group.records.map((record) => <RecordRow key={record.recordGuid} record={record} />)}
          </View>
        ))}
        {query.data ? (
          <LeaveNotice tone="info" text={t("lateness.note", { count: query.data.frequentMinorCount })} />
        ) : null}
      </View>
    </BusinessSheet>
  );
}

const styles = StyleSheet.create({
  body: { gap: HB_SPACING.sm },
  flex: { color: HB_COLORS.textPrimary, flex: 1 },
  muted: { color: HB_COLORS.textSecondary },
  record: {
    borderColor: HB_COLORS.outlineMuted,
    borderRadius: HB_RADIUS.surface,
    borderWidth: 1,
    gap: 4,
    padding: HB_SPACING.sm,
  },
  row: { alignItems: "center", flexDirection: "row", gap: HB_SPACING.xs },
  value: { color: HB_COLORS.textPrimary, fontVariant: ["tabular-nums"], fontWeight: "600" },
});

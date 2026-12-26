// 「补工时」弹层：合计、还差多少分钟、每日明细和规则。员工看自己的；店长从工时明细进来，看这个人在本店的，
// 处理过的可以重新审核。只在打开时查，不提醒、不推送。员工可能在两家店上班，每家店各算各的。
import { StyleSheet, View } from "react-native";
import { ActivityIndicator, Button, Text } from "react-native-paper";
import { useQuery } from "@tanstack/react-query";
import { BusinessSheet } from "@/components/ui/BusinessSheet";
import { makeupMinutesStillNeeded, weekEndOf, type WeeklyMakeup } from "@/modules/attendance/work-time-review";
import { getWeeklyMakeups, weeklyMakeupQueryKey, type EmployeeScope } from "@/modules/attendance/work-time-review-api";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_SPACING } from "@/shared/theme/tokens";
import { TypeTag } from "../approvals/approval-ui";
import { useApprovalDateLabels } from "../approvals/use-approval-labels";
import { LeaveNotice } from "../leave/leave-ui";
import { WeeklyMakeupDays, WeeklyMakeupTotals, weeklyMakeupTone } from "./weekly-makeup-ui";

function MakeupWeek({ week, isReopening, onReopen }: { week: WeeklyMakeup; isReopening?: boolean; onReopen?: (approvalGuid: string) => void }) {
  const { t } = useAppTranslation(["attendance", "common"]);
  const needed = makeupMinutesStillNeeded(week);
  const reviewedGuid = week.status === "Approved" || week.status === "Declined" ? week.approvalGuid : undefined;
  return (
    <View style={styles.week}>
      <View style={styles.head}>
        <Text variant="titleSmall">{week.storeName ?? week.storeCode}</Text>
        <TypeTag label={t(`weeklyMakeup.status.${week.status}`, week.status)} tone={weeklyMakeupTone(week.status)} />
      </View>
      {week.status === "InProgress" && needed > 0 ? (
        <LeaveNotice tone="info" text={t("weeklyMakeup.needMore", { minutes: needed })} />
      ) : week.status === "Approved" ? (
        <LeaveNotice tone="info" text={t("weeklyMakeup.approvedNote", { minutes: week.makeupMinutes, name: week.reviewedByName ?? "" })} />
      ) : null}
      {week.blockers.length ? (
        <LeaveNotice tone="warning" text={t("weeklyMakeup.blockedCount", { count: week.blockers.length })} />
      ) : null}
      <WeeklyMakeupTotals week={week} />
      <WeeklyMakeupDays week={week} />
      {week.reviewRemark ? (
        <Text variant="bodySmall" style={styles.muted}>{t("approvals.board.reasonLine", { reason: week.reviewRemark })}</Text>
      ) : null}
      {reviewedGuid && onReopen ? (
        <Button mode="outlined" loading={isReopening} disabled={isReopening} onPress={() => onReopen(reviewedGuid)}>
          {t("weeklyMakeup.reopen")}
        </Button>
      ) : null}
    </View>
  );
}

export function WeeklyMakeupSheet({ weekStart, title, scope, isReopening, onReopen, onDismiss }: {
  weekStart: string;
  title: string;
  /** 不传 = 看自己的。 */
  scope?: EmployeeScope;
  isReopening?: boolean;
  /** 店长有权限时传：把已处理的补工时重新打开。 */
  onReopen?: (approvalGuid: string) => void;
  onDismiss: () => void;
}) {
  const { t } = useAppTranslation(["attendance", "common"]);
  const { weekdayDate } = useApprovalDateLabels();
  const query = useQuery({
    queryKey: weeklyMakeupQueryKey(weekStart, 1, scope),
    queryFn: () => getWeeklyMakeups(weekStart, 1, scope),
  });
  return (
    <BusinessSheet
      visible
      title={title}
      subtitle={t("weeklyMakeup.weekRange", { from: weekdayDate(weekStart), to: weekdayDate(weekEndOf(weekStart)) })}
      onDismiss={onDismiss}
    >
      <View style={styles.body}>
        {query.isLoading ? <ActivityIndicator /> : null}
        {query.isError ? (
          <LeaveNotice text={t("weeklyMakeup.loadFailed")} actionLabel={t("common:actions.retry")} onAction={() => void query.refetch()} />
        ) : null}
        {query.data?.map((week) => <MakeupWeek key={week.storeCode} week={week} isReopening={isReopening} onReopen={onReopen} />)}
        {query.isSuccess && !query.data.length ? <Text style={styles.muted}>{t("weeklyMakeup.empty")}</Text> : null}
        <Text variant="bodySmall" style={styles.muted}>{t("weeklyMakeup.rules")}</Text>
      </View>
    </BusinessSheet>
  );
}

const styles = StyleSheet.create({
  body: { gap: HB_SPACING.sm },
  head: { alignItems: "center", flexDirection: "row", gap: HB_SPACING.xs, justifyContent: "space-between" },
  muted: { color: HB_COLORS.textSecondary },
  week: { gap: HB_SPACING.sm },
});

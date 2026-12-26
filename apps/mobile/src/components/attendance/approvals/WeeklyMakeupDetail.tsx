// 整周补工时审核：每日明细、整周合计、全周计薪前后。批准走原批准接口，「不补」走原拒绝接口。
// 这一周还有别的待审（blockers）时合计还会变，先不让批准。
import { useState } from "react";
import { StyleSheet } from "react-native";
import { ActivityIndicator, Button } from "react-native-paper";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { AttendanceApproval, AttendanceApprovalPayload } from "@/modules/attendance/types";
import { findWeeklyMakeup, weekEndOf } from "@/modules/attendance/work-time-review";
import { getWeeklyMakeups, weeklyMakeupQueryKey, type EmployeeScope } from "@/modules/attendance/work-time-review-api";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS } from "@/shared/theme/tokens";
import { LeaveNotice } from "../leave/leave-ui";
import { WeeklyMakeupDays, WeeklyMakeupTotals } from "../work-time/weekly-makeup-ui";
import { ApprovalPersonHeader, PaidHoursCard, ReasonCard } from "../work-time/work-time-ui";
import { ApprovalDetailFrame } from "./approval-ui";
import { useApprovalDateLabels } from "./use-approval-labels";

export function WeeklyMakeupDetail({
  approval,
  storeCode,
  canReview,
  isBusy,
  onClose,
  onApprove,
  onReject,
}: {
  approval: AttendanceApproval;
  storeCode?: string;
  canReview: boolean;
  isBusy: boolean;
  onClose: () => void;
  onApprove: (payload: AttendanceApprovalPayload) => Promise<void>;
  onReject: (payload: AttendanceApprovalPayload) => Promise<void>;
}) {
  const { t } = useAppTranslation(["attendance", "common"]);
  const { weekdayDate } = useApprovalDateLabels();
  const queryClient = useQueryClient();
  const [remark, setRemark] = useState("");
  const weekStart = approval.makeupWeekStart ?? approval.workDate?.slice(0, 10) ?? "";
  const scope: EmployeeScope = { storeCode: approval.storeCode ?? storeCode ?? "", userGuid: approval.applicantUserGuid ?? "" };
  const weekQuery = useQuery({
    queryKey: weeklyMakeupQueryKey(weekStart, 1, scope),
    queryFn: () => getWeeklyMakeups(weekStart, 1, scope),
    enabled: Boolean(weekStart && scope.storeCode && scope.userGuid),
    // 批准的就是眼前这组数字，每次打开都重新取。
    staleTime: 0,
  });
  const week = findWeeklyMakeup(weekQuery.data, approval);
  const blocked = Boolean(week?.blockers.length);
  // 只有合计仍是待审才能批准；刷新中先锁住，免得按旧数字批准。
  const canApprove = week?.status === "Pending" && !blocked && !weekQuery.isFetching && !weekQuery.isError;

  const submit = async (action: "approve" | "reject") => {
    const payload = { approvalGuid: approval.approvalGuid, remark };
    try {
      await (action === "approve" ? onApprove(payload) : onReject(payload));
      onClose();
    } catch {
      // 失败提示由列表页统一弹出；合计可能已变，重新取一次让店长核对。
      void queryClient.invalidateQueries({ queryKey: ["attendance", "weekly-makeups"] });
    }
  };

  return (
    <ApprovalDetailFrame
      visible
      title={t("weeklyMakeup.reviewTitle")}
      statusLabel={t("approvals.board.statusPending")}
      onClose={onClose}
      footer={canReview ? (
        <>
          <Button mode="outlined" textColor={HB_COLORS.danger} style={[styles.button, styles.declineButton]} disabled={isBusy} onPress={() => void submit("reject")}>
            {t("weeklyMakeup.decline")}
          </Button>
          <Button mode="contained" style={styles.approveButton} disabled={isBusy || !canApprove} loading={isBusy} onPress={() => void submit("approve")}>
            {t("weeklyMakeup.approve", { minutes: week?.makeupMinutes ?? approval.makeupMinutes ?? 0 })}
          </Button>
        </>
      ) : undefined}
    >
      <ApprovalPersonHeader
        approval={approval}
        dateText={weekStart ? t("weeklyMakeup.weekRange", { from: weekdayDate(weekStart), to: weekdayDate(weekEndOf(weekStart)) }) : undefined}
      />
      {weekQuery.isLoading ? <ActivityIndicator /> : null}
      {weekQuery.isError || (weekQuery.isSuccess && !week) ? (
        <LeaveNotice text={t("weeklyMakeup.loadFailed")} actionLabel={t("common:actions.retry")} onAction={() => void weekQuery.refetch()} />
      ) : null}
      {week ? (
        <>
          <WeeklyMakeupDays week={week} />
          <WeeklyMakeupTotals week={week} />
          {blocked ? (
            <LeaveNotice
              tone="warning"
              text={t("weeklyMakeup.blocked", {
                items: week.blockers.map((item) => `${weekdayDate(item.workDate)} ${t(`sourceTypes.${item.sourceType}`, item.sourceType)}`).join(" · "),
              })}
            />
          ) : week.status !== "Pending" ? (
            <LeaveNotice tone="warning" text={t(`weeklyMakeup.status.${week.status}`, week.status)} />
          ) : null}
          <PaidHoursCard label={t("weeklyMakeup.weekPaid")} before={week.paidMinutesBefore} after={week.paidMinutesAfter} />
        </>
      ) : null}
      <LeaveNotice tone="info" text={t("weeklyMakeup.recordsKept")} />
      {canReview ? <ReasonCard value={remark} required={false} disabled={isBusy} onChange={setRemark} /> : null}
    </ApprovalDetailFrame>
  );
}

const styles = StyleSheet.create({
  approveButton: { flex: 1.8 },
  button: { flex: 1 },
  declineButton: { borderColor: "#FDA29B" },
});

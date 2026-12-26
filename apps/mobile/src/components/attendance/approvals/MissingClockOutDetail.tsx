// 漏下班处理：左边原始打卡只读，右边填计入工时的下班时间（默认排班结束，提示核实），原因必填。
// 走审核的 resolve 接口：只改计入工时，不会补出一张下班卡；「这段不计」由后端按驳回结案。
import { useState } from "react";
import { StyleSheet } from "react-native";
import { ActivityIndicator, Button, Text } from "react-native-paper";
import { useQuery } from "@tanstack/react-query";
import { getManagedAttendanceRecords } from "@/modules/attendance/api";
import { clockToMinutes } from "@/modules/attendance/approval-board";
import type { AttendanceApproval } from "@/modules/attendance/types";
import {
  buildWorkTimeRows,
  changedWorkTime,
  clockPart,
  currentWorkTime,
  defaultWorkTimeDraft,
  punchStoreClock,
  validateWorkTimeDraft,
  type WorkTimeDraft,
  type WorkTimeRow,
} from "@/modules/attendance/work-time-review";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS } from "@/shared/theme/tokens";
import { LeaveNotice } from "../leave/leave-ui";
import { useApprovalResolve } from "../work-time/use-approval-resolve";
import {
  ApprovalPersonHeader,
  MakeupLostNotice,
  PaidHoursCard,
  ReasonCard,
  TimeBox,
  WorkTimeStepper,
  WorkTimeTable,
  type WorkTimeSide,
} from "../work-time/work-time-ui";
import { ApprovalDetailFrame, DetailCard } from "./approval-ui";

export function MissingClockOutDetail({
  approval,
  storeCode,
  canReview,
  canAdjust,
  isBusy,
  onClose,
  onResolved,
}: {
  approval: AttendanceApproval;
  storeCode?: string;
  canReview: boolean;
  /** 录入计入工时需要 Attendance.Punch.AdjustManagedStore；没有时只能选「这段不计」。 */
  canAdjust: boolean;
  isBusy: boolean;
  onClose: () => void;
  /** 处理完，或这张卡已被别人处理：列表页弹提示。 */
  onResolved: (message: string) => void;
}) {
  const { t } = useAppTranslation(["attendance", "common"]);
  const workDate = approval.workDate?.slice(0, 10) ?? "";
  const effectiveStore = storeCode ?? approval.storeCode;
  const recordsQuery = useQuery({
    queryKey: ["attendance", "managed", "records", effectiveStore ?? "", workDate],
    queryFn: () => getManagedAttendanceRecords({ storeCode: effectiveStore!, workDate }),
    enabled: Boolean(effectiveStore && workDate),
  });
  // 漏下班审批的 sourceGuid 是排班 GUID。
  const session = recordsQuery.data?.find((item) => item.scheduleGuid === approval.sourceGuid);
  const segments = session?.segments ?? [];
  const lastClockIn = punchStoreClock(segments[segments.length - 1]?.clockIn) ?? clockPart(approval.clockInTime);
  const current: WorkTimeDraft = { clockIn: currentWorkTime(segments).clockIn ?? lastClockIn };
  const scheduleEnd = clockPart(approval.scheduleEndTime ?? session?.endTime);
  const scheduleStart = clockPart(approval.scheduleStartTime ?? session?.startTime);
  // 排班结束早于最后一张上班卡时没法预填，留空让店长自己填。
  const canPrefill = (clockToMinutes(scheduleEnd) ?? 0) > (clockToMinutes(lastClockIn) ?? 0);
  const [edits, setEdits] = useState<WorkTimeDraft>({});
  const draft: WorkTimeDraft = {
    ...defaultWorkTimeDraft({ ...approval, scheduleEndTime: canPrefill ? scheduleEnd : undefined }, current),
    ...edits,
  };
  const [side, setSide] = useState<WorkTimeSide>("clockOut");
  const [reason, setReason] = useState("");
  const [reasonError, setReasonError] = useState(false);

  // 打卡还没读到就不预览：先让店长看清原始打卡再算。
  const invalidKey = recordsQuery.isLoading ? undefined : validateWorkTimeDraft(approval.sourceType, draft, current);
  const request = canAdjust && !recordsQuery.isLoading && !invalidKey
    ? { approvalGuid: approval.approvalGuid, action: "SetWorkTime" as const, ...changedWorkTime(draft, current) }
    : undefined;
  const resolve = useApprovalResolve(request);
  const busy = isBusy || resolve.isSaving;

  const submit = async (exclude: boolean) => {
    if (!reason.trim()) {
      setReasonError(true);
      return;
    }
    const result = await resolve.submit(
      reason.trim(),
      exclude ? { approvalGuid: approval.approvalGuid, action: "ExcludeSegment" } : undefined,
    );
    if (result.status === "failed") return;
    onResolved(result.message
      ?? (exclude ? t("workTime.messages.excluded") : t("workTime.messages.saved")));
    onClose();
  };

  const rows: WorkTimeRow[] = segments.length
    ? buildWorkTimeRows(segments, session?.workTime)
    : [{ rawIn: current.clockIn, workIn: current.clockIn, isInEdited: false, isOutEdited: false }];
  // 只有整班的第一个上班、最后一个下班能改，中间的段照打卡显示。
  const renderWork = (row: WorkTimeRow, index: number) => {
    // 当天打卡没读到时，不知道第一张上班卡是几点，只让填下班。
    const editableIn = canReview && canAdjust && index === 0 && Boolean(session);
    const editableOut = canReview && canAdjust && index === rows.length - 1;
    return (
      <>
        <TimeBox
          label={t("workTime.clockIn")}
          value={index === 0 ? draft.clockIn : row.workIn}
          active={editableIn && side === "clockIn"}
          edited={row.isInEdited || (index === 0 && draft.clockIn !== current.clockIn)}
          onPress={editableIn ? () => setSide("clockIn") : undefined}
        />
        <Text style={styles.dash}>–</Text>
        <TimeBox
          label={t("workTime.clockOut")}
          value={index === rows.length - 1 ? draft.clockOut : row.workOut}
          active={editableOut && side === "clockOut"}
          edited={row.isOutEdited || index === rows.length - 1}
          onPress={editableOut ? () => setSide("clockOut") : undefined}
        />
      </>
    );
  };
  const startsEarly = scheduleStart && draft.clockIn && draft.clockIn < scheduleStart;
  const hint = [
    canAdjust && draft.clockOut && draft.clockOut === scheduleEnd ? t("workTime.checkScheduleEnd", { time: scheduleEnd }) : "",
    startsEarly ? t("workTime.countedFrom", { time: draft.clockIn, start: scheduleStart }) : "",
  ].filter(Boolean).join(" ");

  return (
    <ApprovalDetailFrame
      visible
      title={t("approvals.board.missingClockOut.title")}
      statusLabel={t("approvals.board.statusNeedsAction")}
      statusTone="danger"
      onClose={onClose}
      footer={canReview ? (
        <>
          <Button mode="outlined" textColor={HB_COLORS.danger} style={[styles.secondaryButton, styles.rejectButton]} disabled={busy} onPress={() => void submit(true)}>
            {t("approvals.board.missingClockOut.exclude")}
          </Button>
          <Button
            mode="contained"
            style={styles.primaryButton}
            disabled={busy || !resolve.ready}
            loading={resolve.isSaving}
            onPress={() => void submit(false)}
          >
            {t("approvals.board.missingClockOut.resolve", { time: draft.clockOut ?? "--:--" })}
          </Button>
        </>
      ) : undefined}
    >
      <ApprovalPersonHeader approval={approval} />
      {recordsQuery.isLoading ? <ActivityIndicator /> : <WorkTimeTable rows={rows} renderWork={renderWork} />}
      {recordsQuery.isError ? (
        <LeaveNotice tone="warning" text={t("managedRecords.loadFailed")} actionLabel={t("common:actions.retry")} onAction={() => void recordsQuery.refetch()} />
      ) : null}
      {canReview && canAdjust ? (
        <DetailCard>
          <WorkTimeStepper
            workDate={workDate}
            draft={draft}
            side={side}
            fallback={lastClockIn}
            onChange={(next) => { setEdits(next); resolve.clearSaveError(); }}
          />
        </DetailCard>
      ) : null}
      {hint ? <Text variant="bodySmall" style={styles.muted}>{hint}</Text> : null}
      {!canAdjust ? <LeaveNotice tone="warning" text={t("approvals.board.missingClockOut.needsAdjustPermission")} /> : null}
      {canReview ? (
        <ReasonCard
          value={reason}
          placeholder={t("approvals.board.missingClockOut.reasonPlaceholder")}
          error={reasonError ? t("workTime.errors.reasonRequired") : undefined}
          disabled={busy}
          onChange={(value) => { setReason(value); setReasonError(false); }}
        />
      ) : null}
      {resolve.shown ? (
        <PaidHoursCard label={t("workTime.dayPaid")} before={resolve.shown.paidMinutesBefore} after={resolve.shown.paidMinutesAfter} />
      ) : null}
      <MakeupLostNotice preview={resolve.shown} />
      {invalidKey && canAdjust ? <LeaveNotice tone="warning" text={t(invalidKey)} /> : null}
      {resolve.previewError ? (
        <LeaveNotice text={resolve.previewError} actionLabel={t("common:actions.retry")} onAction={resolve.retryPreview} />
      ) : null}
      {resolve.saveError ? <LeaveNotice text={resolve.saveError} /> : null}
    </ApprovalDetailFrame>
  );
}

const styles = StyleSheet.create({
  dash: { color: HB_COLORS.textSecondary },
  muted: { color: HB_COLORS.textSecondary },
  primaryButton: { flex: 1.8 },
  rejectButton: { borderColor: "#FDA29B" },
  secondaryButton: { flex: 1 },
});

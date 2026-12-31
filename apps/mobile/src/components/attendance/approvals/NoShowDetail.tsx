import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { Button } from "react-native-paper";
import type { AttendanceApproval, AttendanceApprovalPayload } from "@/modules/attendance/types";
import {
  canOfferSickLeave,
  changedWorkTime,
  clockPart,
  defaultWorkTimeDraft,
  validateWorkTimeDraft,
  type WorkTimeDraft,
} from "@/modules/attendance/work-time-review";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { LeaveNotice } from "../leave/leave-ui";
import { useApprovalResolve } from "../work-time/use-approval-resolve";
import {
  ApprovalPersonHeader,
  hoursText,
  MakeupLostNotice,
  OptionCard,
  PaidHoursCard,
  RawPunchRow,
  ReasonCard,
  WorkTimeInputs,
} from "../work-time/work-time-ui";
import { ApprovalDetailFrame } from "./approval-ui";

type NoShowChoice = "confirm" | "workTime" | "sickLeave";

/**
 * 缺勤处理（有排班但整班一次卡都没打），三选一：
 * 确认缺勤 = 走批准，按 0 工时计；录入计入工时 / 转病假 = 走 resolve，处理完这张卡结案。
 * 临时工不能转病假，资格由后端判断。
 */
export function NoShowDetail({
  approval,
  canReview,
  canAdjust,
  isBusy,
  onClose,
  onApprove,
  onResolved,
}: {
  approval: AttendanceApproval;
  canReview: boolean;
  /** 录入工时和转病假需要 Attendance.Punch.AdjustManagedStore；没有时只能确认缺勤。 */
  canAdjust: boolean;
  isBusy: boolean;
  onClose: () => void;
  onApprove: (payload: AttendanceApprovalPayload) => Promise<void>;
  onResolved: (message: string) => void;
}) {
  const { t } = useAppTranslation(["attendance", "common"]);
  // 不预选：三种结果差别很大，让店长自己选。没有录入权限时只剩确认缺勤。
  const [choice, setChoice] = useState<NoShowChoice | undefined>(canAdjust ? undefined : "confirm");
  const [draft, setDraft] = useState<WorkTimeDraft>(() => defaultWorkTimeDraft(approval, {}));
  const [reason, setReason] = useState("");
  const [reasonError, setReasonError] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const workDate = approval.workDate?.slice(0, 10) ?? "";
  const rejectedScan = clockPart(approval.rejectedScanAtLocal);

  const invalidKey = choice === "workTime" ? validateWorkTimeDraft(approval.sourceType, draft, {}) : undefined;
  const request = choice === "workTime" && !invalidKey
    ? { approvalGuid: approval.approvalGuid, action: "SetWorkTime" as const, ...changedWorkTime(draft, {}) }
    : choice === "sickLeave"
      ? { approvalGuid: approval.approvalGuid, action: "ConvertSickLeave" as const }
      : undefined;
  const resolve = useApprovalResolve(request);
  const busy = isBusy || submitting || resolve.isSaving;

  const select = (next: NoShowChoice) => {
    setChoice(next);
    setReasonError(false);
    resolve.clearSaveError();
  };

  const handleConfirm = async () => {
    setSubmitting(true);
    try {
      await onApprove({ approvalGuid: approval.approvalGuid, remark: reason });
      onClose();
    } catch {
      // 列表页统一提示失败；NO_SHOW_RESOLVED 时列表刷新后这条消失，详情随之关闭。
    } finally {
      setSubmitting(false);
    }
  };

  const handleResolve = async () => {
    if (!reason.trim()) {
      setReasonError(true);
      return;
    }
    const result = await resolve.submit(reason.trim());
    if (result.status === "failed") return;
    onResolved(result.message ?? t(choice === "sickLeave" ? "workTime.messages.sickLeave" : "workTime.messages.saved"));
    onClose();
  };

  const buttonLabel = choice === "workTime"
    ? t("workTime.saveRange", { start: draft.clockIn ?? "--:--", end: draft.clockOut ?? "--:--" })
    : choice === "sickLeave"
      ? resolve.shown
        ? t("workTime.toSickLeaveHours", { hours: hoursText(resolve.shown.paidMinutesAfter) })
        : t("workTime.toSickLeave")
      : t("approvals.board.noShow.confirm");

  return (
    <ApprovalDetailFrame
      visible
      title={t("approvals.board.noShow.title")}
      statusLabel={t("approvals.board.statusNeedsAction")}
      statusTone="danger"
      onClose={onClose}
      footer={canReview ? (
        <Button
          mode="contained"
          style={styles.primaryButton}
          disabled={busy || !choice || (choice !== "confirm" && !resolve.ready)}
          loading={submitting || resolve.isSaving}
          onPress={() => void (choice === "confirm" ? handleConfirm() : handleResolve())}
        >
          {buttonLabel}
        </Button>
      ) : undefined}
    >
      <ApprovalPersonHeader approval={approval} />
      <RawPunchRow />
      {rejectedScan ? (
        <LeaveNotice tone="warning" text={t("approvals.board.noShow.rejectedScan", { time: rejectedScan })} />
      ) : null}

      {canReview ? (
        <View style={styles.options} accessibilityRole="radiogroup">
          <OptionCard
            title={t("approvals.board.noShow.confirm")}
            description={t("approvals.board.noShow.confirmHint")}
            selected={choice === "confirm"}
            disabled={busy}
            onSelect={() => select("confirm")}
          />
          <OptionCard
            title={t("workTime.enter")}
            description={t("approvals.board.noShow.enterHint")}
            selected={choice === "workTime"}
            disabled={busy || !canAdjust}
            onSelect={() => select("workTime")}
          >
            <WorkTimeInputs
              workDate={workDate}
              draft={draft}
              scheduleEnd={clockPart(approval.scheduleEndTime)}
              disabled={busy}
              onChange={(next) => { setDraft(next); resolve.clearSaveError(); }}
            />
          </OptionCard>
          {canOfferSickLeave(approval.employmentType) ? (
            <OptionCard
              title={t("workTime.toSickLeave")}
              description={t("approvals.board.noShow.sickHint")}
              selected={choice === "sickLeave"}
              disabled={busy || !canAdjust}
              onSelect={() => select("sickLeave")}
            />
          ) : null}
        </View>
      ) : null}
      {canReview && !canAdjust ? <LeaveNotice tone="warning" text={t("approvals.board.noShow.needsAdjustPermission")} /> : null}

      {canReview && choice ? (
        <ReasonCard
          value={reason}
          required={choice !== "confirm"}
          error={reasonError ? t("workTime.errors.reasonRequired") : undefined}
          disabled={busy}
          onChange={(value) => { setReason(value); setReasonError(false); }}
        />
      ) : null}
      {resolve.shown && choice === "workTime" ? (
        <PaidHoursCard label={t("workTime.paid")} before={resolve.shown.paidMinutesBefore} after={resolve.shown.paidMinutesAfter} />
      ) : null}
      {resolve.shown && choice === "sickLeave" ? (
        <PaidHoursCard label={t("leaveTypes.PaidSick")} after={resolve.shown.paidMinutesAfter} />
      ) : null}
      <MakeupLostNotice preview={resolve.shown} />
      {invalidKey ? <LeaveNotice tone="warning" text={t(invalidKey)} /> : null}
      {resolve.previewError ? (
        <LeaveNotice text={resolve.previewError} actionLabel={t("common:actions.retry")} onAction={resolve.retryPreview} />
      ) : null}
      {resolve.saveError ? <LeaveNotice text={resolve.saveError} /> : null}
    </ApprovalDetailFrame>
  );
}

const styles = StyleSheet.create({
  options: { gap: 8 },
  primaryButton: { flex: 1 },
});

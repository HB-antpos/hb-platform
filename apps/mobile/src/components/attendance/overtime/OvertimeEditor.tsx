// 创建 / 修改加班：时长自己填（精确到分钟），服务端预览计薪前后，原因必填。
import { useCallback, useEffect, useRef, useState } from "react";
import { Keyboard, type ScrollViewInstance, StyleSheet, View } from "react-native";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Text, TextInput } from "react-native-paper";
import { getAttendancePunchErrorCode } from "@/modules/attendance/attendance-qr";
import {
  initialOvertimeMinutes,
  isOvertimeDurationValid,
  MANAGER_OVERTIME_REASON_MAX_LENGTH,
  parseOvertimeDuration,
  punchedOvertimeOptions,
  remainingOvertimeMinutes,
  splitOvertimeDuration,
  type ManagerOvertimePreview,
  type ManagerOvertimeShift,
} from "@/modules/attendance/manager-overtime";
import { invalidateAfterOvertimeChange, previewManagerOvertime, saveManagerOvertime } from "@/modules/attendance/manager-overtime-api";
import { formatHours } from "@/modules/attendance/payroll-hours";
import type { PayrollDayOvertime } from "@/modules/attendance/payroll-hours-types";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_SPACING } from "@/shared/theme/tokens";
import { LeaveCard, LeaveCardHeader, LeaveNotice, LeaveScreenFrame, PrimaryBottomButton } from "../leave/leave-ui";
import { OvertimeDurationInput, useOvertimeDurationLabel } from "./OvertimeDurationInput";
import { OvertimeShiftCard } from "./OvertimeShiftCard";
import { useOvertimeErrorMessage } from "./use-overtime-guard";

const PREVIEW_DEBOUNCE_MS = 300;

export function OvertimeEditor({
  shift,
  storeName,
  replacing,
  onBack,
  onSaved,
}: {
  shift: ManagerOvertimeShift;
  storeName?: string;
  /** 修改时是被替换的那条；新建不传。 */
  replacing?: PayrollDayOvertime;
  onBack: () => void;
  onSaved: (saved: PayrollDayOvertime, preview: ManagerOvertimePreview) => void;
}) {
  const { t } = useAppTranslation(["attendance", "common"]);
  const queryClient = useQueryClient();
  const durationLabel = useOvertimeDurationLabel();
  const errorMessage = useOvertimeErrorMessage();
  const replaceApprovalGuid = replacing?.approvalGuid;
  const maxMinutes = remainingOvertimeMinutes(shift, replaceApprovalGuid);
  const [duration, setDuration] = useState(() => splitOvertimeDuration(initialOvertimeMinutes(shift, replaceApprovalGuid)));
  const [reason, setReason] = useState(replacing?.reason ?? "");
  const [reasonError, setReasonError] = useState(false);

  // 小屏上键盘加底部按钮会盖住原因框：页框只会压缩可视区，要自己把这张卡滚上来。
  // 键盘弹完才有最终高度，所以听 keyboardDidShow；从时长框直接切过来时键盘已经在，聚焦时也滚一次。
  const scrollRef = useRef<ScrollViewInstance>(null);
  const reasonTop = useRef(0);
  const reasonFocused = useRef(false);
  const revealReason = useCallback(() => scrollRef.current?.scrollTo({ y: reasonTop.current, animated: true }), []);
  useEffect(() => {
    const shown = Keyboard.addListener("keyboardDidShow", () => {
      if (reasonFocused.current) revealReason();
    });
    return () => shown.remove();
  }, [revealReason]);

  const minutes = parseOvertimeDuration(duration.hours, duration.minutes);
  const validMinutes = isOvertimeDurationValid(minutes, maxMinutes) ? minutes : undefined;
  // 输入停下来再请求预览，避免每敲一个数字打一次接口。
  const [previewMinutes, setPreviewMinutes] = useState(validMinutes);
  useEffect(() => {
    const timer = setTimeout(() => setPreviewMinutes(validMinutes), PREVIEW_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [validMinutes]);

  const preview = useQuery({
    queryKey: ["attendance", "overtime", "preview", shift.scheduleGuid, replaceApprovalGuid ?? "", previewMinutes ?? 0],
    queryFn: () => previewManagerOvertime({ scheduleGuid: shift.scheduleGuid, minutes: previewMinutes!, replaceApprovalGuid }),
    enabled: previewMinutes !== undefined,
    // 预览版本号随打卡和加班变化，不能用旧缓存；请求期间先留着上一次的数字，免得页面跳动。
    staleTime: 0,
    gcTime: 0,
    retry: false,
    placeholderData: keepPreviousData,
  });
  // 只有「当前填的分钟」对应的预览才能用来保存。
  const readyPreview =
    validMinutes !== undefined && preview.data?.minutes === validMinutes && !preview.isPlaceholderData && !preview.isFetching && !preview.isError
      ? preview.data
      : undefined;
  const shownPreview = validMinutes !== undefined && !preview.isError ? preview.data : undefined;

  const save = useMutation({
    mutationFn: async (ready: ManagerOvertimePreview) => ({
      ready,
      saved: await saveManagerOvertime({
        scheduleGuid: shift.scheduleGuid,
        minutes: ready.minutes,
        reason: reason.trim(),
        replaceApprovalGuid,
        previewRevision: ready.previewRevision,
      }),
    }),
    retry: false,
    onSuccess: ({ ready, saved }) => onSaved(saved, ready),
    onError: (error) => {
      // 打卡、排班或加班刚被别人改过：重新取班次和预览，让店长核对后再提交。
      if (getAttendancePunchErrorCode(error)) {
        void invalidateAfterOvertimeChange(queryClient);
        void preview.refetch();
      }
    },
  });

  const submit = () => {
    if (!reason.trim()) {
      setReasonError(true);
      return;
    }
    if (readyPreview) save.mutate(readyPreview);
  };

  const label = validMinutes !== undefined ? durationLabel(validMinutes) : "";
  const requiresApproval = shownPreview?.requiresApproval ?? false;
  const buttonLabel = !label
    ? t(replacing ? "managerOvertime.saveEmpty" : "managerOvertime.title")
    : t(requiresApproval ? "managerOvertime.submit" : replacing ? "managerOvertime.save" : "managerOvertime.create", { duration: label });

  return (
    <LeaveScreenFrame
      title={t(replacing ? "managerOvertime.editTitle" : "managerOvertime.title")}
      onBack={onBack}
      scrollRef={scrollRef}
      footer={
        <PrimaryBottomButton label={buttonLabel} disabled={!readyPreview} loading={save.isPending} onPress={submit} />
      }
    >
      <OvertimeShiftCard shift={shift} storeName={storeName} />

      <LeaveCard>
        <LeaveCardHeader title={t("managerOvertime.durationTitle")} aside={t("managerOvertime.durationHint", { duration: durationLabel(maxMinutes) })} />
        <OvertimeDurationInput
          value={duration}
          onChange={(next) => { setDuration(next); save.reset(); }}
          leadingOptions={punchedOvertimeOptions(shift)}
          maxMinutes={maxMinutes}
          disabled={save.isPending}
          error={minutes !== undefined && validMinutes === undefined}
        />
        {minutes !== undefined && validMinutes === undefined ? (
          <Text variant="bodySmall" style={styles.error}>{t("managerOvertime.durationInvalid", { duration: durationLabel(maxMinutes) })}</Text>
        ) : null}
      </LeaveCard>

      <View onLayout={(event) => { reasonTop.current = event.nativeEvent.layout.y; }}>
        <LeaveCard>
          <LeaveCardHeader title={t("managerOvertime.reasonTitle")} />
          <TextInput
            mode="outlined"
            style={styles.input}
            value={reason}
            onChangeText={(value) => { setReason(value); setReasonError(false); }}
            onFocus={() => { reasonFocused.current = true; revealReason(); }}
            onBlur={() => { reasonFocused.current = false; }}
            placeholder={t("managerOvertime.reasonPlaceholder")}
            maxLength={MANAGER_OVERTIME_REASON_MAX_LENGTH}
            multiline
            disabled={save.isPending}
            error={reasonError}
          />
          {reasonError ? <Text variant="bodySmall" style={styles.error}>{t("managerOvertime.errors.reasonRequired")}</Text> : null}
        </LeaveCard>
      </View>

      {shownPreview ? (
        <LeaveCard>
          <View style={styles.paidRow}>
            <Text variant="bodyMedium">{t("managerOvertime.paidHours")}</Text>
            <Text variant="bodyMedium" style={styles.paidBefore}>
              {`${formatHours(shownPreview.paidMinutesBefore / 60)} h → `}
              <Text variant="bodyMedium" style={styles.paidAfter}>{`${formatHours(shownPreview.paidMinutesAfter / 60)} h`}</Text>
            </Text>
          </View>
        </LeaveCard>
      ) : null}
      {shownPreview?.exceedsPunch ? (
        <LeaveNotice tone="warning" text={t("managerOvertime.exceedsPunch", { minutes: shownPreview.outsideScheduleMinutes })} />
      ) : null}
      {/* 早到、晚走算成加班后，就不能再拿来补这一周的工时。 */}
      {shownPreview && shownPreview.makeupMinutesLost > 0 ? (
        <LeaveNotice tone="warning" text={t("workTime.makeupLost", { minutes: shownPreview.makeupMinutesLost })} />
      ) : null}
      {preview.isError && validMinutes !== undefined ? (
        <LeaveNotice
          text={errorMessage(preview.error, "attendance:managerOvertime.errors.previewFailed")}
          actionLabel={t("common:actions.retry")}
          onAction={() => void preview.refetch()}
        />
      ) : null}
      {save.isError ? <LeaveNotice text={errorMessage(save.error, "attendance:messages.saveFailed")} /> : null}
      <LeaveNotice tone="info" text={t(requiresApproval ? "managerOvertime.needsApprovalHint" : "managerOvertime.effectiveHint")} />
    </LeaveScreenFrame>
  );
}

const styles = StyleSheet.create({
  error: { color: HB_COLORS.danger },
  input: { backgroundColor: HB_COLORS.white },
  paidAfter: { color: HB_COLORS.textPrimary, fontVariant: ["tabular-nums"], fontWeight: "700" },
  paidBefore: { color: HB_COLORS.textSecondary, fontVariant: ["tabular-nums"] },
  paidRow: { alignItems: "center", flexDirection: "row", gap: HB_SPACING.xs, justifyContent: "space-between" },
});

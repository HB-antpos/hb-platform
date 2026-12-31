// 加班页顶部的班次卡：员工、日期、门店，排班与实际打卡两条时间轴，橙色斜纹是超出排班的部分。
import { useMemo } from "react";
import { StyleSheet, View } from "react-native";
import { Text } from "react-native-paper";
import { buildOvertimeShiftTimeline, formatOvertimeSegments, punchedOvertimeOptions, type ManagerOvertimeShift } from "@/modules/attendance/manager-overtime";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_SPACING } from "@/shared/theme/tokens";
import { ApprovalTimelineBar } from "../approvals/ApprovalTimelineBar";
import { PersonAvatar } from "../approvals/approval-ui";
import { useApprovalDateLabels } from "../approvals/use-approval-labels";
import { LeaveCard } from "../leave/leave-ui";
import { useOvertimeDurationLabel } from "./OvertimeDurationInput";

export function OvertimeShiftCard({ shift, storeName }: { shift: ManagerOvertimeShift; storeName?: string }) {
  const { t } = useAppTranslation("attendance");
  const { weekdayDate } = useApprovalDateLabels();
  const durationLabel = useOvertimeDurationLabel();
  const timeline = useMemo(() => buildOvertimeShiftTimeline(shift), [shift]);
  // 「早到 20 分钟 · 晚走 45 分钟」：合计由两项相加看得出，不再单独写
  const outside = punchedOvertimeOptions(shift)
    .filter((option) => option.kind !== "total")
    .map((option) => t(`managerOvertime.quick.${option.kind}`, { duration: durationLabel(option.minutes) }))
    .join(" · ");
  return (
    <LeaveCard>
      <View style={styles.person}>
        <PersonAvatar userGuid={shift.userGuid} name={shift.userName} size={44} />
        <View style={styles.personBody}>
          <Text variant="titleMedium" style={styles.name} numberOfLines={1}>{shift.userName ?? shift.userGuid}</Text>
          <Text variant="bodySmall" style={styles.muted} numberOfLines={1}>
            {[weekdayDate(shift.workDate), storeName ?? shift.storeCode].filter(Boolean).join(" · ")}
          </Text>
        </View>
      </View>
      <ApprovalTimelineBar
        timeline={timeline}
        mode="overtime"
        scheduleLabel={`${t("approvals.board.timelineSchedule")} ${shift.scheduleStart}–${shift.scheduleEnd}`}
        actualLabel={`${t("approvals.board.timelineActual")} ${formatOvertimeSegments(shift.segments) || "--"}`}
      />
      {outside ? (
        <Text variant="bodySmall" style={styles.muted}>
          {shift.overtimeMinutes > 0
            ? t("managerOvertime.legendCreated", { detail: outside, overtime: shift.overtimeMinutes })
            : t("managerOvertime.legendUnpaid", { detail: outside })}
        </Text>
      ) : null}
    </LeaveCard>
  );
}

const styles = StyleSheet.create({
  muted: { color: HB_COLORS.textSecondary },
  name: { color: HB_COLORS.textPrimary, fontWeight: "600" },
  person: { alignItems: "center", flexDirection: "row", gap: HB_SPACING.sm },
  personBody: { flex: 1, minWidth: 0 },
});

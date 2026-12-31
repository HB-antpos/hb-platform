// 班次上已有加班时的页面：工时汇总、每条加班的时长 / 原因 / 创建人；周期锁定后只读，不显示按钮。
import { Alert, StyleSheet, View } from "react-native";
import { Button, Text } from "react-native-paper";
import { toAttendanceDeviceLocalTime } from "@/modules/attendance/attendance-device-time";
import { isOvertimeEditable, remainingOvertimeMinutes, type ManagerOvertimeShift } from "@/modules/attendance/manager-overtime";
import { formatHours } from "@/modules/attendance/payroll-hours";
import type { PayrollDayOvertime } from "@/modules/attendance/payroll-hours-types";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_SPACING } from "@/shared/theme/tokens";
import { StatusPill } from "../AdjustmentFormControls";
import { SummaryTiles } from "../hours/hours-ui";
import { LeaveCard, LeaveNotice, LeaveScreenFrame, PrimaryBottomButton } from "../leave/leave-ui";
import { useOvertimeDurationLabel } from "./OvertimeDurationInput";
import { OvertimeShiftCard } from "./OvertimeShiftCard";

export function OvertimeDetail({
  shift,
  storeName,
  isBusy,
  errorText,
  onBack,
  onEdit,
  onCreate,
  onRevoke,
}: {
  shift: ManagerOvertimeShift;
  storeName?: string;
  isBusy: boolean;
  errorText?: string;
  onBack: () => void;
  onEdit: (record: PayrollDayOvertime) => void;
  onCreate: () => void;
  onRevoke: (record: PayrollDayOvertime) => void;
}) {
  const { t } = useAppTranslation(["attendance", "common"]);
  const durationLabel = useOvertimeDurationLabel();
  const editable = shift.overtimes.filter((record) => isOvertimeEditable(shift, record));
  const isPending = shift.overtimes.some((record) => record.status === "Pending");
  // 只有改版前的历史加班时没有可改的记录，仍允许在剩余额度内再创建一条。
  const canCreateMore = shift.canCreateOvertime && editable.length === 0 && remainingOvertimeMinutes(shift) > 0;

  const confirmRevoke = (record: PayrollDayOvertime) =>
    Alert.alert(t("managerOvertime.revokeConfirmTitle"), t("managerOvertime.revokeConfirmMessage", { duration: durationLabel(record.minutes) }), [
      { text: t("common:actions.cancel"), style: "cancel" },
      { text: t("managerOvertime.revoke"), style: "destructive", onPress: () => onRevoke(record) },
    ]);

  const actions = (record: PayrollDayOvertime) => (
    <View style={styles.actions}>
      <Button mode="outlined" textColor={HB_COLORS.danger} style={[styles.action, styles.revoke]} disabled={isBusy} loading={isBusy} onPress={() => confirmRevoke(record)}>
        {t("managerOvertime.revoke")}
      </Button>
      <Button mode="outlined" textColor={HB_COLORS.textPrimary} style={styles.action} disabled={isBusy} onPress={() => onEdit(record)}>
        {t("managerOvertime.edit")}
      </Button>
    </View>
  );

  return (
    <LeaveScreenFrame
      title={t("managerOvertime.detailTitle")}
      onBack={onBack}
      right={
        <StatusPill
          label={t(isPending ? "managerOvertime.statusPending" : "managerOvertime.statusEffective")}
          tone={isPending ? "warning" : "success"}
        />
      }
      footer={
        editable.length === 1
          ? actions(editable[0])
          : canCreateMore
            ? <PrimaryBottomButton label={t("managerOvertime.title")} onPress={onCreate} />
            : undefined
      }
    >
      <OvertimeShiftCard shift={shift} storeName={storeName} />
      <SummaryTiles
        items={[
          { label: t("managerOvertime.statInSchedule"), value: `${formatHours((shift.paidMinutes - shift.overtimeMinutes) / 60)} h` },
          { label: t("managerOvertime.statOvertime"), value: `${formatHours(shift.overtimeMinutes / 60)} h` },
          { label: t("managerOvertime.statPaid"), value: `${formatHours(shift.paidMinutes / 60)} h` },
        ]}
      />
      {shift.overtimes.map((record) => (
        <LeaveCard key={record.approvalGuid}>
          <DetailRow label={t("managerOvertime.durationTitle")} value={durationLabel(record.minutes)} strong />
          {/* 多条时页头标签只能说总体，逐条再写状态。 */}
          {shift.overtimes.length > 1 ? (
            <DetailRow
              label={t("managerOvertime.statusTitle")}
              value={t(record.status === "Pending" ? "managerOvertime.statusPending" : "managerOvertime.statusEffective")}
            />
          ) : null}
          <DetailRow label={t("managerOvertime.reason")} value={record.reason ?? "--"} />
          <DetailRow
            label={t("managerOvertime.createdBy")}
            value={
              record.isManagerCreated
                ? [record.createdByName, toAttendanceDeviceLocalTime(record.createdAt)?.slice(5, 16).replace("T", " ")].filter(Boolean).join(" · ")
                : t("managerOvertime.legacyRecord")
            }
          />
          {editable.length > 1 && editable.includes(record) ? actions(record) : null}
        </LeaveCard>
      ))}
      {shift.isPeriodLocked ? <LeaveNotice tone="info" text={t("managerOvertime.errors.periodLocked")} /> : null}
      {errorText ? <LeaveNotice text={errorText} /> : null}
    </LeaveScreenFrame>
  );
}

function DetailRow({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <View style={styles.row}>
      <Text variant="bodyMedium" style={styles.muted}>{label}</Text>
      <Text variant="bodyMedium" style={[styles.value, strong ? styles.strong : null]}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  action: { borderRadius: 8, flex: 1 },
  actions: { flexDirection: "row", gap: HB_SPACING.sm },
  muted: { color: HB_COLORS.textSecondary },
  revoke: { borderColor: "#FDA29B" },
  row: { flexDirection: "row", gap: HB_SPACING.md, justifyContent: "space-between" },
  strong: { fontWeight: "700" },
  value: { color: HB_COLORS.textPrimary, flexShrink: 1, fontVariant: ["tabular-nums"], textAlign: "right" },
});

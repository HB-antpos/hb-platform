// 创建加班先选员工和班次：/(shell)/attendance-overtime-shifts?storeCode&storeName[&userGuid&date]
// 默认只列近 28 天「超出排班、还没创建加班」的班次；选了员工再列他全部可创建的班次。
// 带 userGuid + date 时是从工时明细进来的（同一天有多个班），只列那一天。
import { useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { useQuery } from "@tanstack/react-query";
import { useLocalSearchParams, useRouter } from "expo-router";
import { ActivityIndicator, Text } from "react-native-paper";
import {
  formatOvertimeSegments,
  overtimeShiftEmployees,
  selectOvertimeShifts,
  type ManagerOvertimeShift,
} from "@/modules/attendance/manager-overtime";
import { getManagerOvertimeShifts, managerOvertimeShiftsQueryKey } from "@/modules/attendance/manager-overtime-api";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_SPACING } from "@/shared/theme/tokens";
import { PersonAvatar, TypeTag } from "../approvals/approval-ui";
import { useApprovalDateLabels } from "../approvals/use-approval-labels";
import { firstParam } from "../hours/hours-params";
import { LeaveCard, LeaveNotice, LeaveScreenFrame, LeaveScreenMessage } from "../leave/leave-ui";
import { useOvertimeErrorMessage, useOvertimeGuard } from "./use-overtime-guard";

export function OvertimeShiftPickerScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ storeCode?: string; storeName?: string; userGuid?: string; date?: string }>();
  const { t } = useAppTranslation("attendance");
  const blocked = useOvertimeGuard();
  const goBack = () => (router.canGoBack() ? router.back() : router.replace("/(shell)/attendance-management"));
  const storeCode = firstParam(params.storeCode);
  const storeName = firstParam(params.storeName);
  if (blocked || !storeCode) {
    return <LeaveScreenMessage title={t("managerOvertime.title")} message={blocked ?? t("managerOvertime.noStore")} onBack={goBack} />;
  }
  return (
    <OvertimeShiftPickerContent
      key={storeCode}
      storeCode={storeCode}
      fixedUserGuid={firstParam(params.userGuid)}
      date={firstParam(params.date)}
      onBack={goBack}
      onOpenShift={(shift) =>
        router.push({
          pathname: "/(shell)/attendance-overtime",
          params: { storeCode, scheduleGuid: shift.scheduleGuid, ...(storeName ? { storeName } : {}) },
        })
      }
    />
  );
}

export function OvertimeShiftPickerContent({
  storeCode,
  fixedUserGuid,
  date,
  onBack,
  onOpenShift,
}: {
  storeCode: string;
  fixedUserGuid?: string;
  date?: string;
  onBack: () => void;
  onOpenShift: (shift: ManagerOvertimeShift) => void;
}) {
  const { t } = useAppTranslation(["attendance", "common"]);
  const errorMessage = useOvertimeErrorMessage();
  const { weekdayDate } = useApprovalDateLabels();
  const [selectedUserGuid, setSelectedUserGuid] = useState<string>();
  const query = { storeCode, userGuid: fixedUserGuid, date };
  const shiftsQuery = useQuery({
    queryKey: managerOvertimeShiftsQueryKey(query),
    queryFn: () => getManagerOvertimeShifts(query),
  });
  const shifts = shiftsQuery.data;
  const employees = useMemo(() => overtimeShiftEmployees(shifts ?? []), [shifts]);
  const userGuid = fixedUserGuid ?? selectedUserGuid;
  const visible = selectOvertimeShifts(shifts ?? [], userGuid);

  const chip = (key: string, label: string, selected: boolean, onPress: () => void) => (
    <Pressable
      key={key}
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onPress={onPress}
      style={[styles.chip, selected ? styles.chipSelected : null]}
    >
      <Text variant="labelLarge" style={selected ? styles.chipTextSelected : null}>{label}</Text>
    </Pressable>
  );

  return (
    <LeaveScreenFrame title={t("managerOvertime.title")} onBack={onBack}>
      {!fixedUserGuid && employees.length > 0 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips} accessibilityLabel={t("managerOvertime.picker.employeeA11y")}>
          {chip("suggested", t("managerOvertime.picker.suggested"), !selectedUserGuid, () => setSelectedUserGuid(undefined))}
          {employees.map((employee) =>
            chip(employee.userGuid, employee.name, selectedUserGuid === employee.userGuid, () => setSelectedUserGuid(employee.userGuid)),
          )}
        </ScrollView>
      ) : null}
      {shiftsQuery.isPending ? <ActivityIndicator /> : null}
      {shiftsQuery.isError ? (
        <LeaveNotice
          text={errorMessage(shiftsQuery.error, "attendance:messages.loadFailed")}
          actionLabel={t("common:actions.retry")}
          onAction={() => void shiftsQuery.refetch()}
        />
      ) : null}
      {shifts && !date ? (
        <Text variant="bodySmall" style={styles.muted}>
          {t(userGuid ? "managerOvertime.picker.employeeHint" : "managerOvertime.picker.suggestedHint")}
        </Text>
      ) : null}
      {visible.map((shift) => (
        <Pressable key={shift.scheduleGuid} accessibilityRole="button" onPress={() => onOpenShift(shift)}>
          <LeaveCard style={styles.shift}>
            <PersonAvatar userGuid={shift.userGuid} name={shift.userName} />
            <View style={styles.shiftBody}>
              <Text variant="titleMedium" style={styles.name} numberOfLines={1}>{shift.userName ?? shift.userGuid}</Text>
              <Text variant="bodySmall" style={styles.muted}>
                {`${weekdayDate(shift.workDate)} · ${t("approvals.board.scheduleWindow", { start: shift.scheduleStart, end: shift.scheduleEnd })}`}
              </Text>
              <Text variant="bodySmall" style={styles.segments}>{formatOvertimeSegments(shift.segments)}</Text>
              <View style={styles.tags}>
                {shift.suggestOvertime ? (
                  <TypeTag label={t("managerOvertime.tagOutside", { minutes: shift.outsideScheduleMinutes })} tone="neutral" />
                ) : null}
                {shift.overtimes.map((record) => (
                  <TypeTag
                    key={record.approvalGuid}
                    label={t(record.status === "Pending" ? "managerOvertime.tagPending" : "managerOvertime.tagOvertime", { minutes: record.minutes })}
                    tone={record.status === "Pending" ? "warning" : "accent"}
                  />
                ))}
              </View>
            </View>
            <MaterialCommunityIcons name="chevron-right" size={20} color={HB_COLORS.textSecondary} />
          </LeaveCard>
        </Pressable>
      ))}
      {shifts && visible.length === 0 ? (
        <LeaveCard>
          <Text variant="bodyMedium" style={styles.empty}>
            {t(userGuid ? "managerOvertime.picker.employeeEmpty" : "managerOvertime.picker.suggestedEmpty")}
          </Text>
        </LeaveCard>
      ) : null}
    </LeaveScreenFrame>
  );
}

const styles = StyleSheet.create({
  chip: {
    alignItems: "center",
    backgroundColor: HB_COLORS.white,
    borderColor: HB_COLORS.outline,
    borderRadius: 999,
    borderWidth: 1,
    justifyContent: "center",
    minHeight: 40,
    paddingHorizontal: 14,
  },
  chipSelected: { backgroundColor: HB_COLORS.textPrimary, borderColor: HB_COLORS.textPrimary },
  chipTextSelected: { color: HB_COLORS.white },
  chips: { gap: HB_SPACING.xs },
  empty: { color: HB_COLORS.textSecondary, textAlign: "center" },
  muted: { color: HB_COLORS.textSecondary },
  name: { color: HB_COLORS.textPrimary, fontWeight: "600" },
  segments: { color: HB_COLORS.textPrimary, fontVariant: ["tabular-nums"] },
  shift: { alignItems: "center", flexDirection: "row" },
  shiftBody: { flex: 1, gap: 2, minWidth: 0 },
  tags: { flexDirection: "row", flexWrap: "wrap", gap: HB_SPACING.xxs },
});

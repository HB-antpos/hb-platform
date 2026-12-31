// 某个班次的加班页：/(shell)/attendance-overtime?storeCode&scheduleGuid&storeName
// 没有加班 → 创建；已有加班 → 详情，可修改 / 撤销；两个状态同一路由，返回后回到来源页。
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocalSearchParams, useRouter } from "expo-router";
import { ActivityIndicator, Portal, Snackbar } from "react-native-paper";
import { applySavedOvertime, type ManagerOvertimePreview, type ManagerOvertimeShift } from "@/modules/attendance/manager-overtime";
import {
  getManagerOvertimeShifts,
  invalidateAfterOvertimeChange,
  managerOvertimeShiftsQueryKey,
  revokeManagerOvertime,
} from "@/modules/attendance/manager-overtime-api";
import type { PayrollDayOvertime } from "@/modules/attendance/payroll-hours-types";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { firstParam } from "../hours/hours-params";
import { LeaveNotice, LeaveScreenFrame, LeaveScreenMessage } from "../leave/leave-ui";
import { OvertimeDetail } from "./OvertimeDetail";
import { OvertimeEditor } from "./OvertimeEditor";
import { OvertimeShiftCard } from "./OvertimeShiftCard";
import { useOvertimeErrorMessage, useOvertimeGuard } from "./use-overtime-guard";

export function ManagerOvertimeScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ storeCode?: string; scheduleGuid?: string; storeName?: string }>();
  const { t } = useAppTranslation("attendance");
  const blocked = useOvertimeGuard();
  const goBack = () => (router.canGoBack() ? router.back() : router.replace("/(shell)/attendance-management"));
  const storeCode = firstParam(params.storeCode);
  const scheduleGuid = firstParam(params.scheduleGuid);
  if (blocked || !storeCode || !scheduleGuid) {
    return (
      <LeaveScreenMessage
        title={t("managerOvertime.detailTitle")}
        message={blocked ?? t("managerOvertime.errors.shiftNotFound")}
        onBack={goBack}
      />
    );
  }
  return (
    <ManagerOvertimeContent
      key={`${storeCode}:${scheduleGuid}`}
      storeCode={storeCode}
      scheduleGuid={scheduleGuid}
      storeName={firstParam(params.storeName)}
      onBack={goBack}
    />
  );
}

export function ManagerOvertimeContent({
  storeCode,
  scheduleGuid,
  storeName,
  onBack,
}: {
  storeCode: string;
  scheduleGuid: string;
  storeName?: string;
  onBack: () => void;
}) {
  const { t } = useAppTranslation(["attendance", "common"]);
  const queryClient = useQueryClient();
  const errorMessage = useOvertimeErrorMessage();
  // "new" = 在历史加班之外再创建一条；其他值是正在修改的 approvalGuid。
  const [editing, setEditing] = useState<string>();
  const [message, setMessage] = useState("");
  const query = { storeCode, scheduleGuid };
  const queryKey = managerOvertimeShiftsQueryKey(query);
  const shiftQuery = useQuery({ queryKey, queryFn: () => getManagerOvertimeShifts(query) });
  const shift = shiftQuery.data?.[0];

  const revoke = useMutation({
    mutationFn: (record: PayrollDayOvertime) => revokeManagerOvertime(record.approvalGuid),
    retry: false,
    onSuccess: () => {
      // 先返回再刷新：否则班次一变成「没有加班」，这一页会闪成创建页。
      onBack();
      void invalidateAfterOvertimeChange(queryClient);
    },
    onError: () => void invalidateAfterOvertimeChange(queryClient),
  });

  const handleSaved = (saved: PayrollDayOvertime, preview: ManagerOvertimePreview, replaceApprovalGuid?: string) => {
    queryClient.setQueryData<ManagerOvertimeShift[]>(queryKey, (current) =>
      current?.map((item) => (item.scheduleGuid === scheduleGuid ? applySavedOvertime(item, saved, preview, replaceApprovalGuid) : item)),
    );
    setEditing(undefined);
    setMessage(t(saved.status === "Pending" ? "managerOvertime.savedPending" : "managerOvertime.saved"));
    void invalidateAfterOvertimeChange(queryClient);
  };

  if (!shift) {
    return (
      <LeaveScreenFrame title={t("managerOvertime.detailTitle")} onBack={onBack}>
        {shiftQuery.isPending ? (
          <ActivityIndicator />
        ) : (
          <LeaveNotice
            text={shiftQuery.isError ? errorMessage(shiftQuery.error, "attendance:messages.loadFailed") : t("managerOvertime.errors.shiftNotFound")}
            actionLabel={t("common:actions.retry")}
            onAction={() => void shiftQuery.refetch()}
          />
        )}
      </LeaveScreenFrame>
    );
  }

  const replacing = shift.overtimes.find((record) => record.approvalGuid === editing);
  const showEditor = shift.canCreateOvertime && (replacing || editing === "new" || shift.overtimes.length === 0);
  let body;
  if (showEditor) {
    body = (
      <OvertimeEditor
        key={replacing?.approvalGuid ?? "new"}
        shift={shift}
        storeName={storeName}
        replacing={replacing}
        onBack={shift.overtimes.length > 0 ? () => setEditing(undefined) : onBack}
        onSaved={(saved, preview) => handleSaved(saved, preview, replacing?.approvalGuid)}
      />
    );
  } else if (shift.overtimes.length > 0) {
    body = (
      <OvertimeDetail
        shift={shift}
        storeName={storeName}
        isBusy={revoke.isPending}
        errorText={revoke.isError ? errorMessage(revoke.error, "attendance:managerOvertime.errors.revokeFailed") : undefined}
        onBack={onBack}
        onEdit={(record) => setEditing(record.approvalGuid)}
        onCreate={() => setEditing("new")}
        onRevoke={(record) => revoke.mutate(record)}
      />
    );
  } else {
    // 周期已锁定，或班次还没有完整的上下班卡：说明原因，不给按钮。
    body = (
      <LeaveScreenFrame title={t("managerOvertime.detailTitle")} onBack={onBack}>
        <OvertimeShiftCard shift={shift} storeName={storeName} />
        <LeaveNotice tone="info" text={t(shift.isPeriodLocked ? "managerOvertime.errors.periodLocked" : "managerOvertime.errors.shiftIncomplete")} />
      </LeaveScreenFrame>
    );
  }
  return (
    <>
      {body}
      <Portal>
        <Snackbar visible={Boolean(message)} onDismiss={() => setMessage("")} duration={3000}>{message}</Snackbar>
      </Portal>
    </>
  );
}

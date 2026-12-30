// 恢复按打卡计算 / 补工时重新审核：会撤掉处理结果，那条要重新审核，所以先二次确认。
import { useCallback } from "react";
import { Alert } from "react-native";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { invalidateAfterWorkTimeChange, restoreManagedWorkTime } from "@/modules/attendance/work-time-review-api";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { useWorkTimeErrorMessage } from "./use-approval-resolve";

export function useRestoreWorkTime(onMessage: (message: string) => void) {
  const { t } = useAppTranslation(["attendance", "common"]);
  const queryClient = useQueryClient();
  const errorMessage = useWorkTimeErrorMessage();
  const { mutate, isPending } = useMutation({
    mutationFn: restoreManagedWorkTime,
    retry: false,
    onSuccess: (_result, target) => {
      onMessage(t("approvalGuid" in target ? "weeklyMakeup.reopened" : "workTime.restored"));
    },
    onError: (error) => onMessage(errorMessage(error)),
    // 失败也刷新：多半是别人刚处理过，或打卡已经变了。
    onSettled: () => { void invalidateAfterWorkTimeChange(queryClient); },
  });

  const confirmSchedule = useCallback((scheduleGuid: string) => {
    Alert.alert(t("workTime.restore"), t("workTime.restoreConfirm"), [
      { text: t("common:actions.cancel"), style: "cancel" },
      { text: t("workTime.restore"), onPress: () => mutate({ scheduleGuid }) },
    ]);
  }, [mutate, t]);
  const confirmMakeup = useCallback((approvalGuid: string) => {
    Alert.alert(t("weeklyMakeup.reopen"), t("weeklyMakeup.reopenConfirm"), [
      { text: t("common:actions.cancel"), style: "cancel" },
      { text: t("weeklyMakeup.reopen"), onPress: () => mutate({ approvalGuid }) },
    ]);
  }, [mutate, t]);

  return { confirmSchedule, confirmMakeup, isPending };
}

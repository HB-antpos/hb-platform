// 创建加班两页的入口守卫与错误文案。权限与后端 managed/overtime/* 一致，只认「审核管理分店考勤」。
import { useCallback } from "react";
import { getAttendancePunchErrorCode } from "@/modules/attendance/attendance-qr";
import { getManagerOvertimeErrorKey } from "@/modules/attendance/manager-overtime";
import { resolveLocalizedErrorMessage } from "@/shared/i18n/error-message";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { useAuthStore } from "@/store/auth-store";

export function useOvertimeGuard(): string | null {
  const { t } = useAppTranslation("attendance");
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const canReview = useAuthStore((state) => state.access.canReviewAttendance);
  return isAuthenticated && canReview ? null : t("managerOvertime.notAllowed");
}

export function useOvertimeErrorMessage() {
  const { t, language } = useAppTranslation(["attendance", "common"]);
  return useCallback(
    (error: unknown, fallbackKey: string) => {
      const key = getManagerOvertimeErrorKey(getAttendancePunchErrorCode(error));
      return key ? t(key) : resolveLocalizedErrorMessage(error, { language, t, fallbackKey });
    },
    [language, t],
  );
}

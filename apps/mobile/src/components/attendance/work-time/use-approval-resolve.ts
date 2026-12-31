// 审核时录入计入工时 / 转病假：输入停下来先请后端预览，带着预览版本保存。
// 打卡或排班中途变了（RESOLVE_PREVIEW_STALE）就重新预览，让店长核对新数字后再点一次。
import { useCallback, useEffect, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getAttendancePunchErrorCode } from "@/modules/attendance/attendance-qr";
import { getWorkTimeErrorKey, type ResolveApprovalPayload } from "@/modules/attendance/work-time-review";
import {
  invalidateAfterWorkTimeChange,
  previewApprovalResolution,
  resolveApproval,
} from "@/modules/attendance/work-time-review-api";
import { resolveLocalizedErrorMessage } from "@/shared/i18n/error-message";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";

const PREVIEW_DEBOUNCE_MS = 300;

export type ResolveRequest = Omit<ResolveApprovalPayload, "reason" | "previewRevision">;

export function useWorkTimeErrorMessage() {
  const { t, language } = useAppTranslation(["attendance", "common"]);
  return useCallback(
    (error: unknown, fallbackKey = "attendance:messages.saveFailed") => {
      const key = getWorkTimeErrorKey(getAttendancePunchErrorCode(error));
      return key ? t(key) : resolveLocalizedErrorMessage(error, { language, t, fallbackKey });
    },
    [language, t],
  );
}

function isGone(code?: string) {
  return code === "APPROVAL_ALREADY_REVIEWED" || code === "NO_SHOW_RESOLVED";
}

/** request 为空表示当前不需要预览（选了「按打卡计算」，或时间还没填对）。 */
export function useApprovalResolve(request: ResolveRequest | undefined) {
  const queryClient = useQueryClient();
  const errorMessage = useWorkTimeErrorMessage();
  const requestKey = request ? JSON.stringify(request) : "";
  // 连点步进器时不必每一下都请求。
  const [previewKey, setPreviewKey] = useState(requestKey);
  useEffect(() => {
    const timer = setTimeout(() => setPreviewKey(requestKey), PREVIEW_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [requestKey]);

  const preview = useQuery({
    queryKey: ["attendance", "approval-resolve-preview", previewKey],
    queryFn: async () => ({
      requestKey: previewKey,
      result: await previewApprovalResolution(JSON.parse(previewKey) as ResolveRequest),
    }),
    enabled: previewKey !== "",
    // 预览版本随打卡变化，不能用旧缓存；请求期间先留着上一次的数字，免得页面跳动。
    staleTime: 0,
    gcTime: 0,
    retry: false,
    placeholderData: keepPreviousData,
  });
  // 只有和当前填写内容一致的预览才能用来保存。
  const ready =
    requestKey !== "" && preview.data?.requestKey === requestKey && !preview.isFetching && !preview.isError
      ? preview.data.result
      : undefined;

  const save = useMutation({
    mutationFn: resolveApproval,
    retry: false,
    onSuccess: () => { void invalidateAfterWorkTimeChange(queryClient); },
    onError: (error) => {
      const code = getAttendancePunchErrorCode(error);
      if (code === "RESOLVE_PREVIEW_STALE") {
        void queryClient.invalidateQueries({ queryKey: ["attendance", "managed", "records"] });
        void preview.refetch();
      } else if (isGone(code)) {
        void invalidateAfterWorkTimeChange(queryClient);
      }
    },
  });

  return {
    /** 可以保存的预览。 */
    ready,
    /** 展示用：重新计算时先留着上一次的数字。 */
    shown: requestKey !== "" && !preview.isError ? preview.data?.result : undefined,
    previewError: requestKey !== "" && preview.isError ? errorMessage(preview.error, "attendance:workTime.errors.previewFailed") : undefined,
    retryPreview: () => void preview.refetch(),
    saveError: save.isError ? errorMessage(save.error) : undefined,
    clearSaveError: save.reset,
    isSaving: save.isPending,
    /**
     * saved = 已保存；gone = 这张卡已被别人处理或自动取消，列表正在刷新，详情应关闭并提示；
     * failed = 提示已放进 saveError，详情保持打开。
     */
    submit: async (reason: string, override?: ResolveRequest): Promise<{ status: "saved" | "gone" | "failed"; message?: string }> => {
      const payload = override ?? request;
      if (!payload || (!override && !ready)) return { status: "failed" };
      try {
        await save.mutateAsync({ ...payload, reason, previewRevision: override ? undefined : ready?.previewRevision });
        return { status: "saved" };
      } catch (error) {
        return isGone(getAttendancePunchErrorCode(error))
          ? { status: "gone", message: errorMessage(error) }
          : { status: "failed" };
      }
    },
  };
}

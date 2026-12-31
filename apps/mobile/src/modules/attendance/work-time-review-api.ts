// 审核时录入计入工时、恢复按打卡计算、整周补工时、迟到早退记录的接口。
// apiClient 拦截器已解包 ApiResponse 信封；归一化在 work-time-review.ts（纯函数，有测试）。
import type { QueryClient } from "@tanstack/react-query";
import { apiClient } from "@/shared/api/client";
import { invalidateAfterOvertimeChange } from "./manager-overtime-api";
import {
  normalizeLatenessReport,
  normalizeResolvePreview,
  normalizeWeeklyMakeups,
  type ApprovalResolvePreview,
  type LatenessReport,
  type ResolveApprovalPayload,
  type WeeklyMakeup,
} from "./work-time-review";

const ATTENDANCE_BASE = "/react/v1/attendance";

function resolvePath(approvalGuid: string) {
  return `${ATTENDANCE_BASE}/approvals/${encodeURIComponent(approvalGuid)}/resolve`;
}

function resolveBody({ approvalGuid: _approvalGuid, ...body }: ResolveApprovalPayload) {
  return { ...body, reason: body.reason?.trim() || undefined };
}

export async function previewApprovalResolution(payload: ResolveApprovalPayload): Promise<ApprovalResolvePreview> {
  const response = await apiClient.post(`${resolvePath(payload.approvalGuid)}/preview`, resolveBody(payload));
  return normalizeResolvePreview(response.data);
}

export async function resolveApproval(payload: ResolveApprovalPayload): Promise<void> {
  await apiClient.post(resolvePath(payload.approvalGuid), resolveBody(payload));
}

/** 恢复按打卡计算（scheduleGuid），或把已处理的补工时重新打开（approvalGuid）。 */
export async function restoreManagedWorkTime(payload: { scheduleGuid: string } | { approvalGuid: string }): Promise<void> {
  await apiClient.post(`${ATTENDANCE_BASE}/managed/work-time/restore`, payload);
}

/** 传 userGuid + storeCode 走店长接口；都不传就是看自己。 */
export interface EmployeeScope {
  storeCode: string;
  userGuid: string;
}

/** 迟到早退记录可另外指定日期（最多 92 天）；不传由后端取最近约 4 周。 */
export interface LatenessScope extends EmployeeScope {
  fromDate?: string;
  toDate?: string;
}

export function latenessQueryKey(scope?: LatenessScope) {
  return ["attendance", "lateness", scope?.storeCode ?? "my", scope?.userGuid ?? "", scope?.fromDate ?? "", scope?.toDate ?? ""] as const;
}

export async function getLatenessReport(scope?: LatenessScope): Promise<LatenessReport> {
  const response = scope
    ? await apiClient.get(`${ATTENDANCE_BASE}/managed/lateness-records`, { params: scope })
    : await apiClient.get(`${ATTENDANCE_BASE}/my/lateness-records`);
  return normalizeLatenessReport(response.data);
}

export function weeklyMakeupQueryKey(weekStart: string, weeks: 1 | 2, scope?: EmployeeScope) {
  return ["attendance", "weekly-makeups", scope?.storeCode ?? "my", scope?.userGuid ?? "", weekStart, weeks] as const;
}

export async function getWeeklyMakeups(weekStart: string, weeks: 1 | 2, scope?: EmployeeScope): Promise<WeeklyMakeup[]> {
  const response = await apiClient.get(`${ATTENDANCE_BASE}/${scope ? "managed" : "my"}/weekly-makeups`, {
    params: { ...scope, weekStart, weeks },
  });
  return normalizeWeeklyMakeups(response.data);
}

/** 计入工时变了：工时统计、审核列表、打卡记录、员工今日页，以及补工时合计和迟到早退记录一起刷新。 */
export async function invalidateAfterWorkTimeChange(queryClient: QueryClient) {
  await Promise.all([
    invalidateAfterOvertimeChange(queryClient),
    queryClient.invalidateQueries({ queryKey: ["attendance", "weekly-makeups"] }),
    queryClient.invalidateQueries({ queryKey: ["attendance", "lateness"] }),
  ]);
}

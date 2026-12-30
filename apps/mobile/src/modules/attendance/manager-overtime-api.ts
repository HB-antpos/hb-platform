// 店长创建加班的接口：managed/overtime/*（权限 Attendance.Approval.ReviewManagedStore）。
// apiClient 拦截器已解包 ApiResponse 信封；归一化在 manager-overtime.ts（纯函数，有测试）。
import type { QueryClient } from "@tanstack/react-query";
import { apiClient } from "@/shared/api/client";
import {
  normalizeManagerOvertimePreview,
  normalizeManagerOvertimeShifts,
  type ManagerOvertimePreview,
  type ManagerOvertimeShift,
  type SaveManagerOvertimePayload,
} from "./manager-overtime";
import { normalizeOvertimeRecords } from "./payroll-hours";
import type { PayrollDayOvertime } from "./payroll-hours-types";

const OVERTIME_BASE = "/react/v1/attendance/managed/overtime";

export interface ManagerOvertimeShiftQuery {
  storeCode: string;
  userGuid?: string;
  /** 只取一个班次；给了就不看日期。 */
  scheduleGuid?: string;
  /** 只看某一天；不传由后端取近 28 天。 */
  date?: string;
}

export function managerOvertimeShiftsQueryKey(query: ManagerOvertimeShiftQuery) {
  return [
    "attendance",
    "overtime",
    "shifts",
    query.storeCode,
    query.scheduleGuid ?? "",
    query.userGuid ?? "",
    query.date ?? "",
  ] as const;
}

export async function getManagerOvertimeShifts(query: ManagerOvertimeShiftQuery): Promise<ManagerOvertimeShift[]> {
  const response = await apiClient.get(`${OVERTIME_BASE}/shifts`, {
    params: {
      storeCode: query.storeCode,
      userGuid: query.userGuid || undefined,
      scheduleGuid: query.scheduleGuid || undefined,
      fromDate: query.date || undefined,
      toDate: query.date || undefined,
    },
  });
  return normalizeManagerOvertimeShifts(response.data);
}

export async function previewManagerOvertime(payload: SaveManagerOvertimePayload): Promise<ManagerOvertimePreview> {
  const response = await apiClient.post(`${OVERTIME_BASE}/preview`, payload);
  return normalizeManagerOvertimePreview(response.data);
}

export async function saveManagerOvertime(payload: SaveManagerOvertimePayload): Promise<PayrollDayOvertime> {
  const response = await apiClient.post(OVERTIME_BASE, payload);
  const [saved] = normalizeOvertimeRecords([response.data]);
  if (!saved) throw new Error("INVALID_OVERTIME_RESPONSE");
  return saved;
}

export async function revokeManagerOvertime(approvalGuid: string): Promise<void> {
  await apiClient.post(`${OVERTIME_BASE}/revoke`, { approvalGuid });
}

/** 加班变动会影响工时统计、审核列表、打卡记录、员工今日页和选班次列表，一起刷新。 */
export async function invalidateAfterOvertimeChange(queryClient: QueryClient) {
  await Promise.all(
    [
      ["attendance", "overtime", "shifts"],
      ["attendance", "payroll", "hours"],
      ["attendance", "approvals"],
      ["attendance", "managed", "records"],
      ["attendance", "my"],
    ].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
  );
}

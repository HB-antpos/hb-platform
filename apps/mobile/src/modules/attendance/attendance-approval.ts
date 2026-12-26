import type { AttendanceApprovalPayload } from "./types";

export type OvertimeApprovalAction = "approve" | "reject";

export type KnownAttendanceApprovalSourceType =
  | "Punch"
  | "Leave"
  | "PunchAdjustment"
  | "Overtime"
  | "MissingClockOut"
  | "MealBreak"
  | "PublicHolidayPay"
  | "NoShow"
  | "WeeklyMakeup";

export type OvertimeApprovalValidationError =
  | "outOfRange"
  | "remarkRequired";

const knownSourceTypes = new Set<KnownAttendanceApprovalSourceType>([
  "Punch",
  "Leave",
  "PunchAdjustment",
  "Overtime",
  "MissingClockOut",
  "MealBreak",
  // 带薪公假确认（卡 B）：批准体带 approvedPaidHours，拒绝＝不适用。
  "PublicHolidayPay",
  // 缺勤（有排班但整班没打卡）：确认缺勤走批准，录入工时 / 转病假走 resolve，后端不允许直接驳回。
  "NoShow",
  // 整周补工时：批准走原批准接口，「不补」走原拒绝接口。
  "WeeklyMakeup",
]);

export function isKnownAttendanceApprovalSourceType(
  value: string,
): value is KnownAttendanceApprovalSourceType {
  return knownSourceTypes.has(value as KnownAttendanceApprovalSourceType);
}

/** 缺勤待审不能驳回：卡片 / 详情都不显示驳回按钮（后端驳回返回 NO_SHOW_REJECT_NOT_ALLOWED）。 */
export function canRejectAttendanceApproval(sourceType: string) {
  return sourceType !== "NoShow";
}

/** 审核接口错误码 → 文案 key（attendance:approvals.board.*）；不认识的返回 undefined，沿用后端 message。 */
const APPROVAL_ERROR_KEYS: Record<string, string> = {
  NO_SHOW_RESOLVED: "approvals.board.noShow.resolvedError",
  NO_SHOW_REJECT_NOT_ALLOWED: "approvals.board.noShow.rejectNotAllowed",
  OVERTIME_APPROVAL_STALE: "approvals.board.overtimeStaleError",
  APPROVAL_ALREADY_REVIEWED: "workTime.errors.alreadyReviewed",
  MAKEUP_BLOCKED: "weeklyMakeup.errors.blocked",
  MAKEUP_CHANGED: "weeklyMakeup.errors.changed",
  MAKEUP_NOT_ENOUGH: "weeklyMakeup.errors.notEnough",
};

export function getAttendanceApprovalErrorKey(errorCode?: string) {
  return errorCode ? APPROVAL_ERROR_KEYS[errorCode] : undefined;
}

/** 这些错误码表示待审已被取消、处理过或合计变了：提示后要刷新列表，按最新内容核对。 */
const REFRESH_ERROR_CODES = new Set([
  "NO_SHOW_RESOLVED",
  "OVERTIME_APPROVAL_STALE",
  "APPROVAL_ALREADY_REVIEWED",
  "RESOLVE_PREVIEW_STALE",
  "MAKEUP_BLOCKED",
  "MAKEUP_CHANGED",
  "MAKEUP_NOT_ENOUGH",
]);

export function shouldRefreshAfterApprovalError(errorCode?: string) {
  return errorCode !== undefined && REFRESH_ERROR_CODES.has(errorCode);
}

export function getSupplementalAttendanceApprovalDetail(input: {
  sourceType: string;
  detail?: string;
  displayedTitle: string;
}): string | undefined {
  if (input.sourceType !== "Punch" && input.sourceType !== "Leave") return undefined;
  const detail = input.detail?.trim();
  if (!detail || detail === input.displayedTitle.trim()) return undefined;
  return detail;
}

export function buildAttendanceApprovalReviewRequest(
  payload: AttendanceApprovalPayload,
) {
  return {
    reviewRemark: payload.remark?.trim() || undefined,
    ...(payload.approvedOvertimeMinutes !== undefined
      ? { approvedOvertimeMinutes: payload.approvedOvertimeMinutes }
      : {}),
    ...(payload.approvedPaidHours !== undefined
      ? { approvedPaidHours: payload.approvedPaidHours }
      : {}),
  };
}

/** 带薪公假确认工时：0 < h ≤ 24，最多 2 位小数（与后端 INVALID_PAID_HOURS 一致）。 */
export function parsePublicHolidayPayHours(input: string): number | null {
  const value = Number(input.trim());
  if (!input.trim() || !Number.isFinite(value) || value <= 0 || value > 24) return null;
  return Math.round(value * 100) / 100;
}

/** 用餐未休息加工时：批准按申请分钟全额加回，拒绝必须填写审核备注（与后端 REVIEW_REMARK_REQUIRED 一致）。 */
export function validateAttendanceMealBreakApproval(input: {
  action: OvertimeApprovalAction;
  remark?: string;
}): "remarkRequired" | null {
  return input.action === "reject" && !input.remark?.trim() ? "remarkRequired" : null;
}

export function validateAttendanceOvertimeApproval(input: {
  candidateMinutes: number;
  approvedMinutes: number;
  action: OvertimeApprovalAction;
  remark?: string;
}): OvertimeApprovalValidationError | null {
  if (
    !Number.isInteger(input.approvedMinutes)
    // 批准至少 1 分钟；一分钟都不给就是拒绝。
    || input.approvedMinutes < (input.action === "approve" ? 1 : 0)
    || input.approvedMinutes > input.candidateMinutes
  ) {
    return "outOfRange";
  }
  if (
    (input.action === "reject" || input.approvedMinutes < input.candidateMinutes)
    && !input.remark?.trim()
  ) {
    return "remarkRequired";
  }
  return null;
}

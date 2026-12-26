import { apiClient } from "@/shared/api/client";
import { DeviceStorage } from "@/modules/device/storage";
import type { StoreUserListItem } from "@/modules/users/types";
import {
  normalizeAttendancePunchMutationResult,
  normalizeAttendanceQrResolveResult,
} from "@/modules/attendance/attendance-qr";
import type {
  AttendanceApproval,
  AttendanceApprovalLeaveDetail,
  AttendanceApprovalPublicHolidayPay,
  AttendanceApprovalPunch,
  AttendanceApprovalPayload,
  AttendanceApprovalReconcileSummary,
  AttendancePendingApprovalBoard,
  AttendanceDirectUploadRequest,
  AttendanceDirectUploadSignature,
  AttendanceAvailability,
  AttendanceAvailabilityBatchPayload,
  AttendanceAvailabilityPayload,
  AttendanceHolidayQueryParams,
  AttendanceHolidaySyncPayload,
  AttendanceHolidaySyncResult,
  AttendanceLeaveRequest,
  AttendanceLeaveRequestPayload,
  AttendanceLocationSamplePayload,
  AttendanceManagedPunchAdjustmentPayload,
  AttendanceMealState,
  AttendancePublishWeekPayload,
  AttendancePunch,
  AttendancePunchMutationResult,
  AttendancePunchAdjustment,
  AttendancePunchAdjustmentPayload,
  AttendanceAdjustmentPreview,
  AttendancePunchPayload,
  AttendanceQrResolveResult,
  AttendancePunchType,
  MinorEmploymentComplianceEvaluation,
  AttendanceSchedule,
  AttendanceScheduleSession,
  AttendanceSchedulePayload,
  AttendanceScheduleUpdatePayload,
  AttendanceScheduleWeekParams,
  AttendanceStoreHoliday,
  AttendanceStoreHolidayPayload,
  AttendanceToday,
  AttendanceWeek,
  AttendanceWeekDay,
} from "@/modules/attendance/types";
import {
  buildPublicHolidaySyncWindow,
  normalizeAustralianHolidayJurisdiction,
  resolveAustralianHolidayJurisdiction,
} from "@/modules/attendance/public-holiday-sync";
import { normalizeAttendanceToday } from "@/modules/attendance/attendance-today-normalization";
import {
  normalizeAttendanceMealClaim,
  normalizeAttendanceMealState,
} from "@/modules/attendance/attendance-meal-break";
import {
  normalizeAttendancePunchAdjustment,
  normalizeAttendancePunchAdjustmentPreview,
} from "@/modules/attendance/attendance-punch-adjustment";
import { buildAttendanceApprovalReviewRequest } from "@/modules/attendance/attendance-approval";
import { asStringArray } from "@/modules/attendance/raw-fields";
import { normalizeApprovalWorkTimeFields } from "@/modules/attendance/work-time-review";
import { normalizeStoreWeek, type StoreWeek } from "@/modules/attendance/store-week";
import {
  createAvailabilityBatch as runAvailabilityBatch,
  verifyAvailabilityBatch as runVerifyAvailabilityBatch,
  type AvailabilityBatchWeekPayload,
} from "@/modules/attendance/availability-batch";
export { AvailabilityBatchSaveError } from "@/modules/attendance/availability-batch";

type ApiRecord = Record<string, unknown>;

const ATTENDANCE_BASE = "/react/v1/attendance";

function isRecord(value: unknown): value is ApiRecord {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function pick(raw: ApiRecord, ...keys: string[]) {
  for (const key of keys) {
    if (raw[key] !== undefined && raw[key] !== null) {
      return raw[key];
    }
  }
  return undefined;
}

function asString(value: unknown, fallback = ""): string {
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return fallback;
}

function asOptionalString(value: unknown): string | undefined {
  const normalized = asString(value).trim();
  return normalized ? normalized : undefined;
}

function asDateString(value: unknown): string {
  const normalized = asString(value);
  return normalized.includes("T") ? normalized.slice(0, 10) : normalized;
}

function asBoolean(value: unknown, fallback = false): boolean {
  if (typeof value === "boolean") {
    return value;
  }
  if (typeof value === "string") {
    const normalized = value.toLowerCase();
    if (normalized === "true") return true;
    if (normalized === "false") return false;
  }
  return fallback;
}

function asNumber(value: unknown, fallback = 0): number {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
  }
  return fallback;
}

function asOptionalNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function formatDateOnly(date: Date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function parseDateOnly(value: string) {
  const normalized = value.slice(0, 10);
  const parsed = new Date(`${normalized}T00:00:00`);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function addDays(value: string, days: number) {
  const parsed = parseDateOnly(value);
  if (!parsed) {
    return value;
  }
  parsed.setDate(parsed.getDate() + days);
  return formatDateOnly(parsed);
}

function getArray(payload: unknown): ApiRecord[] {
  const candidate = Array.isArray(payload)
    ? payload
    : isRecord(payload)
      ? pick(payload, "items", "Items", "rows", "Rows", "list", "List", "data", "Data")
      : [];

  return Array.isArray(candidate) ? candidate.filter(isRecord) : [];
}

function normalizeMinorCompliance(raw: unknown): MinorEmploymentComplianceEvaluation | undefined {
  if (!isRecord(raw)) return undefined;
  const rawFindings = pick(raw, "findings", "Findings");
  const findings = Array.isArray(rawFindings) ? rawFindings.filter(isRecord).map((finding) => ({
    ruleId: asString(pick(finding, "ruleId", "RuleId")), severity: asString(pick(finding, "severity", "Severity"), "review"), message: asString(pick(finding, "message", "Message")),
    workDate: asOptionalString(pick(finding, "workDate", "WorkDate")), actualMinutes: asOptionalNumber(pick(finding, "actualMinutes", "ActualMinutes")), limitMinutes: asOptionalNumber(pick(finding, "limitMinutes", "LimitMinutes")),
    ruleCategory: asOptionalString(pick(finding, "ruleCategory", "RuleCategory")), sourceUrl: asOptionalString(pick(finding, "sourceUrl", "SourceUrl")),
  })) : [];
  return { findings, hasFindings: asBoolean(pick(raw, "hasFindings", "HasFindings"), findings.length > 0) };
}

function normalizeSchedule(raw: ApiRecord): AttendanceSchedule {
  return {
    scheduleGuid: asString(pick(raw, "scheduleGuid", "ScheduleGuid", "guid", "Guid")),
    storeCode: asString(pick(raw, "storeCode", "StoreCode")),
    storeName: asOptionalString(pick(raw, "storeName", "StoreName")),
    userGuid: asString(pick(raw, "userGuid", "UserGuid", "employeeGuid", "EmployeeGuid")),
    employeeName: asOptionalString(pick(raw, "employeeName", "EmployeeName", "userName", "UserName")),
    workDate: asDateString(pick(raw, "workDate", "WorkDate", "date", "Date")),
    startTime: asString(pick(raw, "startTime", "StartTime")),
    endTime: asString(pick(raw, "endTime", "EndTime")),
    status: asString(pick(raw, "status", "Status"), "Scheduled"),
    isPublishedWeekLocked: asBoolean(pick(raw, "isPublishedWeekLocked", "IsPublishedWeekLocked")),
    remark: asOptionalString(pick(raw, "remark", "Remark", "note", "Note")),
    mealBreakCount: asOptionalNumber(pick(raw, "mealBreakCount", "MealBreakCount")) ?? null,
    effectiveMealBreakCount: asOptionalNumber(pick(raw, "effectiveMealBreakCount", "EffectiveMealBreakCount")),
    minorCompliance: normalizeMinorCompliance(pick(raw, "minorCompliance", "MinorCompliance")),
    isMine: asBoolean(pick(raw, "isMine", "IsMine", "mine", "Mine")),
    holidayName: asOptionalString(pick(raw, "holidayName", "HolidayName")),
    holidayBusinessStatus: asOptionalString(pick(raw, "holidayBusinessStatus", "HolidayBusinessStatus")),
    leaveType: asOptionalString(pick(raw, "leaveType", "LeaveType")),
    leaveGuid: asOptionalString(pick(raw, "leaveGuid", "LeaveGuid")),
  };
}

function normalizePunch(raw: ApiRecord): AttendancePunch {
  return {
    punchGuid: asString(pick(raw, "punchGuid", "PunchGuid", "guid", "Guid")),
    scheduleGuid: asOptionalString(pick(raw, "scheduleGuid", "ScheduleGuid")),
    storeCode: asOptionalString(pick(raw, "storeCode", "StoreCode")),
    storeName: asOptionalString(pick(raw, "storeName", "StoreName")),
    workDate: asDateString(pick(raw, "workDate", "WorkDate")),
    punchType: asString(pick(raw, "punchType", "PunchType"), "ClockIn"),
    punchTimeUtc: asOptionalString(pick(raw, "punchTimeUtc", "PunchTimeUtc")),
    punchTimeLocal: asOptionalString(pick(raw, "punchTimeLocal", "PunchTimeLocal")),
    status: asString(pick(raw, "status", "Status"), "Normal"),
    statusReason: asOptionalString(pick(raw, "statusReason", "StatusReason", "reason", "Reason")),
    locationLatitude: asOptionalNumber(pick(raw, "locationLatitude", "LocationLatitude")),
    locationLongitude: asOptionalNumber(pick(raw, "locationLongitude", "LocationLongitude")),
    locationAccuracy: asOptionalNumber(pick(raw, "locationAccuracy", "LocationAccuracy", "locationAccuracyMeters", "LocationAccuracyMeters")),
    locationPermissionStatus: asOptionalString(pick(raw, "locationPermissionStatus", "LocationPermissionStatus")),
    locationCapturedAtUtc: asOptionalString(pick(raw, "locationCapturedAtUtc", "LocationCapturedAtUtc")),
    userGuid: asOptionalString(pick(raw, "userGuid", "UserGuid")),
    employeeName: asOptionalString(pick(raw, "employeeName", "EmployeeName")),
    posDeviceCode: asOptionalString(pick(raw, "posDeviceCode", "PosDeviceCode")),
    serverTimeUtc: asOptionalString(pick(raw, "serverTimeUtc", "ServerTimeUtc")),
    minorCompliance: normalizeMinorCompliance(pick(raw, "minorCompliance", "MinorCompliance")),
    // 最后一次下班带了用餐声明时，打卡响应里才有 mealClaim。
    mealClaim: normalizeAttendanceMealClaim(pick(raw, "mealClaim", "MealClaim")),
  };
}

function normalizeApprovalLeave(value: unknown): AttendanceApprovalLeaveDetail | undefined {
  if (!isRecord(value)) return undefined;
  const schedules = pick(value, "schedules", "Schedules");
  return {
    leaveType: asString(pick(value, "leaveType", "LeaveType"), "AnnualLeave"),
    startDate: asOptionalString(pick(value, "startDate", "StartDate"))?.slice(0, 10),
    endDate: asOptionalString(pick(value, "endDate", "EndDate"))?.slice(0, 10),
    paidHours: asOptionalNumber(pick(value, "paidHours", "PaidHours")),
    reason: asOptionalString(pick(value, "reason", "Reason")),
    attachmentUrls: (() => {
      const urls = asStringArray(pick(value, "attachmentUrls", "AttachmentUrls"));
      const single = asOptionalString(pick(value, "attachmentUrl", "AttachmentUrl"));
      return single && !urls.includes(single) ? [single, ...urls] : urls;
    })(),
    attachmentTakenAt: asOptionalString(pick(value, "attachmentTakenAt", "AttachmentTakenAt")),
    schedules: (Array.isArray(schedules) ? schedules.filter(isRecord) : []).map((item) => ({
      scheduleGuid: asOptionalString(pick(item, "scheduleGuid", "ScheduleGuid")),
      workDate: asDateString(pick(item, "workDate", "WorkDate")),
      startTime: asOptionalString(pick(item, "startTime", "StartTime")),
      endTime: asOptionalString(pick(item, "endTime", "EndTime")),
      hasPunch: asBoolean(pick(item, "hasPunch", "HasPunch")),
    })),
  };
}

/** 对账摘要：后端放在列表信封的 reconcile 字段；旧后端没有时返回 undefined（不显示提示条）。 */
function normalizeApprovalReconcile(value: unknown): AttendanceApprovalReconcileSummary | undefined {
  if (!isRecord(value)) return undefined;
  return {
    createdMissingClockOutCount: asNumber(pick(value, "createdMissingClockOutCount", "CreatedMissingClockOutCount")),
    createdOvertimeCount: asNumber(pick(value, "createdOvertimeCount", "CreatedOvertimeCount")),
    lookbackDays: asNumber(pick(value, "lookbackDays", "LookbackDays"), 14),
    reconciledAt: asOptionalString(pick(value, "reconciledAt", "ReconciledAt")),
    failed: asBoolean(pick(value, "failed", "Failed")),
  };
}

export function normalizeHoliday(payload: unknown): AttendanceStoreHoliday {
  const raw = isRecord(payload) ? payload : {};
  return {
    holidayGuid: asString(pick(raw, "holidayGuid", "HolidayGuid", "guid", "Guid")),
    storeCode: asString(pick(raw, "storeCode", "StoreCode")),
    storeName: asOptionalString(pick(raw, "storeName", "StoreName")),
    holidayDate: asDateString(pick(raw, "holidayDate", "HolidayDate", "date", "Date")),
    holidayName: asString(pick(raw, "holidayName", "HolidayName", "name", "Name")),
    businessStatus: asString(pick(raw, "businessStatus", "BusinessStatus"), "Open"),
    openTime: asOptionalString(pick(raw, "openTime", "OpenTime")),
    closeTime: asOptionalString(pick(raw, "closeTime", "CloseTime")),
    isPaidHoliday: asBoolean(pick(raw, "isPaidHoliday", "IsPaidHoliday")),
    remark: asOptionalString(pick(raw, "remark", "Remark", "note", "Note")),
  };
}

function normalizeStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }

  const items = value.map((item) => asString(item).trim()).filter(Boolean);
  return items.length ? items : undefined;
}

function normalizeHolidaySyncResult(
  payload: unknown,
  fallback: AttendanceHolidaySyncPayload,
): AttendanceHolidaySyncResult {
  const raw = isRecord(payload) ? payload : {};
  const fallbackWindow = buildPublicHolidaySyncWindow(new Date(), fallback.daysAhead);
  const holidays = (
    Array.isArray(payload)
      ? getArray(payload)
      : getArray(pick(raw, "holidays", "Holidays", "items", "Items", "created", "Created"))
  ).map(normalizeHoliday);
  const syncedCount =
    asNumber(pick(raw, "syncedCount", "SyncedCount", "totalCount", "TotalCount"), holidays.length) ||
    holidays.length;

  return {
    storeCode: asOptionalString(pick(raw, "storeCode", "StoreCode")) ?? fallback.storeCode,
    jurisdiction:
      normalizeAustralianHolidayJurisdiction(
        asOptionalString(pick(raw, "jurisdiction", "Jurisdiction", "state", "State", "stateCode", "StateCode")),
      ) ?? fallback.jurisdiction,
    fromDate: asDateString(pick(raw, "fromDate", "FromDate")) || fallback.fromDate || fallbackWindow.fromDate,
    toDate: asDateString(pick(raw, "toDate", "ToDate")) || fallback.toDate || fallbackWindow.toDate,
    syncedCount,
    createdCount: asNumber(pick(raw, "createdCount", "CreatedCount"), syncedCount),
    updatedCount: asNumber(pick(raw, "updatedCount", "UpdatedCount"), 0),
    skippedCount: asNumber(pick(raw, "skippedCount", "SkippedCount"), 0),
    holidays,
    skippedStores: normalizeStringArray(pick(raw, "skippedStores", "SkippedStores")),
    syncedAt: asOptionalString(pick(raw, "syncedAt", "SyncedAt")),
  };
}

function normalizeToday(payload: unknown): AttendanceToday {
  return normalizeAttendanceToday(payload);
}

function normalizeWeekDay(raw: ApiRecord): AttendanceWeekDay {
  return {
    workDate: asDateString(pick(raw, "workDate", "WorkDate", "date", "Date")),
    dayOfWeek: asNumber(pick(raw, "dayOfWeek", "DayOfWeek"), 0),
    holidayName: asOptionalString(pick(raw, "holidayName", "HolidayName")),
    holidayBusinessStatus: asOptionalString(pick(raw, "holidayBusinessStatus", "HolidayBusinessStatus")),
    schedules: getArray(pick(raw, "schedules", "Schedules")).map(normalizeSchedule),
  };
}

function normalizeWeek(payload: unknown, fallbackWeekStart?: string): AttendanceWeek {
  const raw = isRecord(payload) ? payload : {};
  const rawDays = getArray(pick(raw, "days", "Days"));
  const rawSchedules = Array.isArray(payload) ? getArray(payload).map(normalizeSchedule) : [];
  if (!rawDays.length && (rawSchedules.length || fallbackWeekStart)) {
    const dates = rawSchedules.map((item) => item.workDate).filter(Boolean).sort();
    const weekStart = fallbackWeekStart ?? dates[0] ?? "";
    const grouped = rawSchedules.reduce<Record<string, AttendanceSchedule[]>>((current, schedule) => {
      const key = schedule.workDate;
      current[key] = [...(current[key] ?? []), schedule];
      return current;
    }, {});
    const days = Array.from({ length: 7 }).map((_, index) => {
      const workDate = weekStart ? addDays(weekStart, index) : dates[index] ?? "";
      return {
        workDate,
        dayOfWeek: index,
        schedules: grouped[workDate] ?? grouped[`${workDate}T00:00:00`] ?? [],
      };
    });
    return {
      weekStart,
      weekEnd: days[6]?.workDate ?? (weekStart ? addDays(weekStart, 6) : dates[dates.length - 1] ?? ""),
      days,
    };
  }
  return {
    weekStart: asDateString(pick(raw, "weekStart", "WeekStart")),
    weekEnd: asDateString(pick(raw, "weekEnd", "WeekEnd")),
    days: rawDays.length ? rawDays.map(normalizeWeekDay) : getArray(payload).map(normalizeWeekDay),
  };
}

function normalizeAvailability(raw: ApiRecord): AttendanceAvailability {
  return {
    availabilityGuid: asString(pick(raw, "availabilityGuid", "AvailabilityGuid", "guid", "Guid")),
    userGuid: asOptionalString(pick(raw, "userGuid", "UserGuid")),
    storeCode: asOptionalString(pick(raw, "storeCode", "StoreCode")),
    storeName: asOptionalString(pick(raw, "storeName", "StoreName")),
    workDate: asDateString(pick(raw, "workDate", "WorkDate", "availableDate", "AvailableDate")),
    startTime: asString(pick(raw, "startTime", "StartTime")),
    endTime: asString(pick(raw, "endTime", "EndTime")),
    note: asOptionalString(pick(raw, "note", "Note", "remark", "Remark")),
    status: asString(pick(raw, "status", "Status"), "Submitted"),
    isUnavailable: asBoolean(pick(raw, "isUnavailable", "IsUnavailable")),
  };
}

function normalizeLeaveRequest(raw: ApiRecord): AttendanceLeaveRequest {
  return {
    leaveGuid: asString(pick(raw, "leaveGuid", "LeaveGuid", "guid", "Guid")),
    storeCode: asOptionalString(pick(raw, "storeCode", "StoreCode")),
    storeName: asOptionalString(pick(raw, "storeName", "StoreName")),
    leaveType: asString(pick(raw, "leaveType", "LeaveType"), "AnnualLeave"),
    startDate: asDateString(pick(raw, "startDate", "StartDate")),
    endDate: asDateString(pick(raw, "endDate", "EndDate")),
    startTime: asOptionalString(pick(raw, "startTime", "StartTime")),
    endTime: asOptionalString(pick(raw, "endTime", "EndTime")),
    reason: asOptionalString(pick(raw, "reason", "Reason")),
    attachmentUrl: asOptionalString(pick(raw, "attachmentUrl", "AttachmentUrl")),
    attachmentUrls: (() => {
      // 新字段为数组（或 JSON 字符串）；旧数据只有单字段时也并进来，界面统一按多张处理。
      const urls = asStringArray(pick(raw, "attachmentUrls", "AttachmentUrls"));
      const single = asOptionalString(pick(raw, "attachmentUrl", "AttachmentUrl"));
      return single && !urls.includes(single) ? [single, ...urls] : urls;
    })(),
    paidHours: asOptionalNumber(pick(raw, "paidHours", "PaidHours")),
    approvedPaidHours: asOptionalNumber(pick(raw, "approvedPaidHours", "ApprovedPaidHours", "approvedHours", "ApprovedHours")),
    status: asString(pick(raw, "status", "Status"), "Pending"),
    submittedAt: asOptionalString(pick(raw, "submittedAt", "SubmittedAt", "createdAt", "CreatedAt")),
    reviewedAt: asOptionalString(pick(raw, "reviewedAt", "ReviewedAt")),
    reviewedByName: asOptionalString(pick(raw, "reviewedByName", "ReviewedByName")),
    reviewRemark: asOptionalString(pick(raw, "reviewRemark", "ReviewRemark")),
  };
}

function normalizeDirectUploadSignature(payload: unknown): AttendanceDirectUploadSignature {
  const data = isRecord(payload) ? payload : {};
  const headersValue = pick(data, "headers", "Headers");
  const headers =
    headersValue && typeof headersValue === "object"
      ? Object.fromEntries(
          Object.entries(headersValue as Record<string, unknown>).map(([key, value]) => [
            key,
            typeof value === "string" ? value : String(value ?? ""),
          ])
        )
      : {};

  return {
    url: asString(pick(data, "url", "Url")),
    objectKey: asString(pick(data, "objectKey", "ObjectKey")),
    headers,
  };
}

function normalizeApproval(raw: ApiRecord): AttendanceApproval {
  const sourceType = asString(pick(raw, "sourceType", "SourceType"), "Punch");
  const status = asString(
    pick(raw, "status", "Status", "reviewStatus", "ReviewStatus"),
    "Pending",
  );
  const publicHolidayPay = normalizeApprovalPublicHolidayPay(pick(raw, "publicHolidayPay", "PublicHolidayPay"));
  return {
    approvalGuid: asString(pick(raw, "approvalGuid", "ApprovalGuid", "guid", "Guid")),
    sourceGuid: asString(pick(raw, "sourceGuid", "SourceGuid", "punchGuid", "PunchGuid", "leaveGuid", "LeaveGuid")),
    sourceType,
    employeeName: asOptionalString(pick(raw, "employeeName", "EmployeeName", "userName", "UserName")),
    storeCode: asOptionalString(pick(raw, "storeCode", "StoreCode")),
    storeName: asOptionalString(pick(raw, "storeName", "StoreName")),
    workDate: asOptionalString(pick(raw, "workDate", "WorkDate", "startDate", "StartDate")),
    title: asString(pick(raw, "title", "Title"), sourceType),
    detail: asOptionalString(pick(raw, "detail", "Detail", "reason", "Reason", "statusReason", "StatusReason")),
    status,
    submittedAt: asOptionalString(pick(raw, "submittedAt", "SubmittedAt", "createdAt", "CreatedAt")),
    candidateOvertimeMinutes: asOptionalNumber(pick(raw, "candidateOvertimeMinutes", "CandidateOvertimeMinutes")),
    approvedOvertimeMinutes: asOptionalNumber(pick(raw, "approvedOvertimeMinutes", "ApprovedOvertimeMinutes")),
    isManagerCreated: asBoolean(pick(raw, "isManagerCreated", "IsManagerCreated")),
    adjustment: isRecord(pick(raw, "adjustment", "Adjustment"))
      ? normalizeAttendancePunchAdjustment(pick(raw, "adjustment", "Adjustment"))
      : undefined,
    mealClaim: normalizeAttendanceMealClaim(pick(raw, "mealClaim", "MealClaim")),
    applicantUserGuid: asOptionalString(pick(raw, "applicantUserGuid", "ApplicantUserGuid")),
    isSelf: pick(raw, "isSelf", "IsSelf") === undefined ? undefined : asBoolean(pick(raw, "isSelf", "IsSelf")),
    isStoreManager: asBoolean(pick(raw, "isStoreManager", "IsStoreManager", "applicantIsStoreManager", "ApplicantIsStoreManager")),
    employmentType: asOptionalString(pick(raw, "employmentType", "EmploymentType")),
    scheduleStartTime: asOptionalString(pick(raw, "scheduleStartTime", "ScheduleStartTime")),
    scheduleEndTime: asOptionalString(pick(raw, "scheduleEndTime", "ScheduleEndTime")),
    clockInTime: asOptionalString(pick(raw, "clockInTime", "ClockInTime", "lastClockInTime", "LastClockInTime")),
    // 带薪公假确认没有顶层公假名，从 publicHolidayPay 里取，分组头才能显示「公假时薪」。
    holidayName: asOptionalString(pick(raw, "holidayName", "HolidayName")) ?? publicHolidayPay?.holidayName,
    reviewedByName: asOptionalString(pick(raw, "reviewedByName", "ReviewedByName", "reviewerName", "ReviewerName")),
    reviewedAt: asOptionalString(pick(raw, "reviewedAt", "ReviewedAt")),
    reviewRemark: asOptionalString(pick(raw, "reviewRemark", "ReviewRemark")),
    isSelfReview: asBoolean(pick(raw, "isSelfReview", "IsSelfReview")),
    leave: normalizeApprovalLeave(pick(raw, "leave", "Leave")),
    publicHolidayPay,
    punch: normalizeApprovalPunch(pick(raw, "punch", "Punch")),
    ...normalizeApprovalWorkTimeFields(raw),
  };
}

function normalizeApprovalPunch(value: unknown): AttendanceApprovalPunch | undefined {
  if (!isRecord(value)) return undefined;
  return {
    punchGuid: asString(pick(value, "punchGuid", "PunchGuid")),
    punchType: asString(pick(value, "punchType", "PunchType")),
    punchTimeLocal: asOptionalString(pick(value, "punchTimeLocal", "PunchTimeLocal")),
    status: asString(pick(value, "status", "Status")),
    lateMinutes: asOptionalNumber(pick(value, "lateMinutes", "LateMinutes")),
    earlyLeaveMinutes: asOptionalNumber(pick(value, "earlyLeaveMinutes", "EarlyLeaveMinutes")),
    source: asOptionalString(pick(value, "source", "Source")),
    posDeviceCode: asOptionalString(pick(value, "posDeviceCode", "PosDeviceCode")),
    hasLocation: asBoolean(pick(value, "hasLocation", "HasLocation")),
    locationAccuracy: asOptionalNumber(pick(value, "locationAccuracy", "LocationAccuracy")),
    mayHaveMissedClockIn: asBoolean(pick(value, "mayHaveMissedClockIn", "MayHaveMissedClockIn")),
  };
}

function normalizeApprovalPublicHolidayPay(value: unknown): AttendanceApprovalPublicHolidayPay | undefined {
  if (!isRecord(value)) return undefined;
  return {
    holidayDate: asDateString(pick(value, "holidayDate", "HolidayDate")),
    holidayName: asOptionalString(pick(value, "holidayName", "HolidayName")),
    ordinaryCount: asNumber(pick(value, "ordinaryCount", "OrdinaryCount")),
    lookbackWeeks: asNumber(pick(value, "lookbackWeeks", "LookbackWeeks")),
    suggestedHours: asOptionalNumber(pick(value, "suggestedHours", "SuggestedHours")),
    hours: asOptionalNumber(pick(value, "hours", "Hours")),
    status: asOptionalString(pick(value, "status", "Status")),
  };
}

function sanitizePayload<T extends Record<string, unknown>>(payload: T): T {
  return Object.fromEntries(
    Object.entries(payload).map(([key, value]) => [
      key,
      typeof value === "string" ? value.trim() || undefined : value,
    ])
  ) as T;
}

function weekStartFromDate(value: string) {
  const parsed = parseDateOnly(value);
  if (!parsed) {
    return value;
  }
  const diff = (parsed.getDay() + 6) % 7;
  parsed.setDate(parsed.getDate() - diff);
  return formatDateOnly(parsed);
}

function toCreateAvailabilityPayload(payload: AttendanceAvailabilityPayload) {
  return {
    storeCode: payload.storeCode,
    weekStartDate: weekStartFromDate(payload.workDate),
    segments: [
      {
        availableDate: payload.workDate,
        startTime: payload.startTime,
        endTime: payload.endTime,
        remark: payload.note,
        isUnavailable: Boolean(payload.isUnavailable),
      },
    ],
  };
}

function toUpdateAvailabilityPayload(payload: AttendanceAvailabilityPayload) {
  return {
    availableDate: payload.workDate,
    startTime: payload.startTime,
    endTime: payload.endTime,
    remark: payload.note,
    isUnavailable: Boolean(payload.isUnavailable),
  };
}

function toCreateSchedulePayload(payload: AttendanceSchedulePayload) {
  return sanitizePayload({
    storeCode: payload.storeCode,
    userGuid: payload.userGuid,
    workDate: payload.workDate,
    startTime: payload.startTime,
    endTime: payload.endTime,
    status: payload.status ?? "Draft",
    remark: payload.remark,
    mealBreakCount: payload.mealBreakCount ?? undefined,
  });
}

function toUpdateSchedulePayload(payload: AttendanceScheduleUpdatePayload) {
  return sanitizePayload({
    workDate: payload.workDate,
    startTime: payload.startTime,
    endTime: payload.endTime,
    status: payload.status,
    remark: payload.remark,
    mealBreakCount: payload.mealBreakCount ?? undefined,
    resetMealBreakCount: payload.resetMealBreakCount || undefined,
  });
}

function toHolidayPayload(payload: AttendanceStoreHolidayPayload) {
  return sanitizePayload({
    storeCode: payload.storeCode,
    holidayDate: payload.holidayDate,
    holidayName: payload.holidayName,
    businessStatus: payload.businessStatus,
    openTime: payload.openTime,
    closeTime: payload.closeTime,
    isPaidHoliday: payload.isPaidHoliday,
    remark: payload.remark,
  });
}

function toHolidaySyncPayload(payload: AttendanceHolidaySyncPayload) {
  const storeCode = payload.storeCode?.trim();
  const jurisdiction =
    normalizeAustralianHolidayJurisdiction(payload.jurisdiction) ??
    resolveAustralianHolidayJurisdiction(payload.postcode) ??
    undefined;

  if (!storeCode) {
    throw new Error("Store code is required to sync public holidays.");
  }

  const range =
    payload.fromDate && payload.toDate
      ? {
          fromDate: payload.fromDate,
          toDate: payload.toDate,
          daysAhead: payload.daysAhead,
        }
      : buildPublicHolidaySyncWindow(new Date(), payload.daysAhead);

  return sanitizePayload({
    storeCode,
    postcode: payload.postcode,
    jurisdiction,
    stateCode: jurisdiction,
    fromDate: range.fromDate,
    toDate: range.toDate,
    daysAhead: range.daysAhead,
  });
}

function toLeaveRequestPayload(payload: AttendanceLeaveRequestPayload) {
  return sanitizePayload({
    userGuid: payload.userGuid,
    storeCode: payload.storeCode,
    leaveType: payload.leaveType,
    startDate: payload.startDate,
    endDate: payload.endDate,
    startTime: payload.startTime,
    endTime: payload.endTime,
    reason: payload.reason,
    attachmentUrl: payload.attachmentUrl,
    // 数组字段不经过字符串修剪；空数组不发送，旧后端保持原样。
    ...(payload.attachmentUrls?.length ? { attachmentUrls: payload.attachmentUrls } : {}),
    ...(payload.scheduleGuids?.length ? { scheduleGuids: payload.scheduleGuids } : {}),
  });
}

export async function getMyAttendanceToday(storeCode?: string, workDate?: string): Promise<AttendanceToday> {
  const response = await apiClient.get(`${ATTENDANCE_BASE}/my/today`, { params: { storeCode, workDate } });
  const today = normalizeToday(response.data);
  return {
    ...today,
    schedules: today.schedules.filter((item) => item.status.toLowerCase() === "active"),
  };
}

export async function getMyAttendanceWeek(storeCode?: string, weekStartDate?: string): Promise<AttendanceWeek> {
  const response = await apiClient.get(`${ATTENDANCE_BASE}/my/week`, { params: { storeCode, weekStartDate } });
  const week = normalizeWeek(response.data, weekStartDate);
  return {
    ...week,
    days: week.days.map((day) => ({
      ...day,
      schedules: day.schedules.filter((item) => item.status.toLowerCase() === "active"),
    })),
  };
}

/** 员工查看自己关联分店的整周排班（只读）：只含已发布班次的姓名与起止时间，同事的工时 / 请假 / 备注不下发。 */
export async function getMyStoreWeek(storeCode?: string, weekStartDate?: string): Promise<StoreWeek> {
  const response = await apiClient.get(`${ATTENDANCE_BASE}/my/store-week`, { params: { storeCode, weekStartDate } });
  return normalizeStoreWeek(response.data, weekStartDate ?? "");
}

export async function getMyAvailability(storeCode?: string, weekStartDate?: string): Promise<AttendanceAvailability[]> {
  const response = await apiClient.get(`${ATTENDANCE_BASE}/my/availability`, { params: { storeCode, weekStartDate } });
  return getArray(response.data).map(normalizeAvailability);
}

export async function createAvailability(payload: AttendanceAvailabilityPayload): Promise<AttendanceAvailability> {
  const response = await apiClient.post(`${ATTENDANCE_BASE}/my/availability`, sanitizePayload(toCreateAvailabilityPayload(payload)));
  const rows = getArray(response.data);
  return normalizeAvailability(rows[0] ?? {});
}

export function createAvailabilityBatch(
  payload: AttendanceAvailabilityBatchPayload,
): Promise<AttendanceAvailability[]> {
  return runAvailabilityBatch(payload, {
    getWeek: getMyAvailability,
    createWeek: createAvailabilityWeek,
  });
}

export function verifyAvailabilityBatch(
  payload: AttendanceAvailabilityBatchPayload,
): Promise<string[]> {
  return runVerifyAvailabilityBatch(payload, {
    getWeek: getMyAvailability,
    createWeek: createAvailabilityWeek,
  });
}

async function createAvailabilityWeek(
  payload: AvailabilityBatchWeekPayload,
): Promise<AttendanceAvailability[]> {
  const response = await apiClient.post(
    `${ATTENDANCE_BASE}/my/availability`,
    sanitizePayload({
      storeCode: payload.storeCode,
      weekStartDate: payload.weekStartDate,
      segments: payload.segments,
    }),
  );
  return getArray(response.data).map(normalizeAvailability);
}

export async function updateAvailability(
  availabilityGuid: string,
  payload: AttendanceAvailabilityPayload
): Promise<AttendanceAvailability> {
  const response = await apiClient.put(
    `${ATTENDANCE_BASE}/my/availability/${encodeURIComponent(availabilityGuid)}`,
    sanitizePayload(toUpdateAvailabilityPayload(payload))
  );
  return normalizeAvailability(isRecord(response.data) ? response.data : {});
}

export async function cancelAvailability(availabilityGuid: string): Promise<void> {
  await apiClient.post(`${ATTENDANCE_BASE}/my/availability/${encodeURIComponent(availabilityGuid)}/cancel`);
}

/**
 * 打卡时带上本机安装 ID：后端用它反查「这台手机近期登录过几个账号」，给店长复核借账号代打卡。
 * 读取失败（钥匙串异常等）只影响这条线索，绝不能挡住员工打卡，所以吞掉错误、不带该字段。
 */
async function resolvePunchDeviceId(explicitDeviceId?: string): Promise<string | undefined> {
  const explicit = explicitDeviceId?.trim();
  if (explicit) return explicit;
  try {
    const installationId = (await DeviceStorage.getInstallationId())?.trim();
    return installationId || undefined;
  } catch {
    return undefined;
  }
}

export async function punchAttendance(
  payload: AttendancePunchPayload,
): Promise<AttendancePunchMutationResult> {
  const deviceId = await resolvePunchDeviceId(payload.deviceId);
  const response = await apiClient.post(
    `${ATTENDANCE_BASE}/punch`,
    sanitizePayload({ ...payload, deviceId }),
  );
  return normalizeAttendancePunchMutationResult(
    response.data,
    normalizePunch(isRecord(response.data) ? response.data : {}),
  );
}

/** 当班一键开始休息：不扫码、不要求定位；只在进行中的班段里有效。 */
export async function startMyMealBreak(storeCode: string): Promise<AttendanceMealState | undefined> {
  const response = await apiClient.post(`${ATTENDANCE_BASE}/my/meal-breaks/start`, { storeCode });
  return normalizeAttendanceMealState(response.data);
}

/** 结束进行中的休息。 */
export async function endMyMealBreak(storeCode: string): Promise<AttendanceMealState | undefined> {
  const response = await apiClient.post(`${ATTENDANCE_BASE}/my/meal-breaks/end`, { storeCode });
  return normalizeAttendanceMealState(response.data);
}

export async function resolveAttendanceQr(
  qrToken: string,
): Promise<AttendanceQrResolveResult> {
  const response = await apiClient.post(
    `${ATTENDANCE_BASE}/qr/resolve`,
    { qrToken },
  );
  return normalizeAttendanceQrResolveResult(response.data);
}

export async function createAttendanceLocationSample(
  payload: AttendanceLocationSamplePayload,
  options?: { skipAuthRedirect?: boolean },
): Promise<void> {
  await apiClient.post(
    `${ATTENDANCE_BASE}/location-samples`,
    sanitizePayload({ ...payload }),
    options?.skipAuthRedirect
      ? { headers: { "X-Skip-Auth-Redirect": "1" } }
      : undefined,
  );
}

export async function getMyLeaveRequests(): Promise<AttendanceLeaveRequest[]> {
  const response = await apiClient.get(`${ATTENDANCE_BASE}/my/leave-requests`);
  return getArray(response.data).map(normalizeLeaveRequest);
}

export async function getMyAttendancePunchAdjustments(): Promise<AttendancePunchAdjustment[]> {
  const response = await apiClient.get(`${ATTENDANCE_BASE}/my/punch-adjustments`);
  return getArray(response.data).map(normalizeAttendancePunchAdjustment);
}

export async function previewMyAttendancePunchAdjustment(
  payload: AttendancePunchAdjustmentPayload,
): Promise<AttendanceAdjustmentPreview> {
  const response = await apiClient.post(
    `${ATTENDANCE_BASE}/my/punch-adjustments/preview`,
    sanitizePayload({ ...payload, reason: payload.reason.trim() }),
  );
  return normalizeAttendancePunchAdjustmentPreview(response.data);
}

export async function createMyAttendancePunchAdjustment(
  payload: AttendancePunchAdjustmentPayload,
): Promise<AttendancePunchAdjustment> {
  const response = await apiClient.post(
    `${ATTENDANCE_BASE}/my/punch-adjustments`,
    sanitizePayload({ ...payload, reason: payload.reason.trim() }),
  );
  const rows = getArray(response.data);
  return normalizeAttendancePunchAdjustment(rows[0] ?? response.data);
}

/**
 * 考勤用的本店员工列表（排班、登记请假）。后端只返回身份与用工类型，
 * 这里补齐为 StoreUserListItem 形状，便于沿用现有组件。
 */
export async function getAttendanceEmployees(storeCode: string): Promise<StoreUserListItem[]> {
  const response = await apiClient.get(`${ATTENDANCE_BASE}/employees`, { params: { storeCode } });
  return getArray(response.data).map((raw) => ({
    userGUID: asString(pick(raw, "userGuid", "UserGuid", "userGUID")),
    username: asString(pick(raw, "username", "Username")),
    fullName: asOptionalString(pick(raw, "fullName", "FullName")),
    // 姓名拆分字段（后端本就返回，旧后端缺省）：排班看板「昵称 / 全名」切换要用，缺了就永远回落到全名。
    givenName: asOptionalString(pick(raw, "givenName", "GivenName")),
    middleName: asOptionalString(pick(raw, "middleName", "MiddleName")),
    familyName: asOptionalString(pick(raw, "familyName", "FamilyName")),
    nickname: asOptionalString(pick(raw, "nickname", "Nickname")),
    employmentType: asOptionalString(pick(raw, "employmentType", "EmploymentType")),
    age: asOptionalNumber(pick(raw, "age", "Age")),
    isStoreManager: asBoolean(pick(raw, "isStoreManager", "IsStoreManager")),
    managesStore: asBoolean(pick(raw, "managesStore", "ManagesStore")),
    status: 1,
    storeCode,
    roleNames: [],
  }));
}

/** 店长查看一段日期（如一周）的打卡记录，只保留生效排班；用于周日期条的异常红点。 */
export async function getManagedAttendanceRecordsRange(params: {
  storeCode: string;
  fromDate: string;
  toDate: string;
}): Promise<AttendanceScheduleSession[]> {
  const response = await apiClient.get(`${ATTENDANCE_BASE}/records`, {
    params: { storeCode: params.storeCode, fromDate: params.fromDate, toDate: params.toDate, page: 1, pageSize: 200 },
  });
  return normalizeAttendanceToday({ schedules: getArray(response.data) }).scheduleSessions
    .filter((session) => session.status.toLowerCase() === "active");
}

/** 店长查看某天管理分店的打卡记录（含班段打卡），只保留生效排班。 */
export async function getManagedAttendanceRecords(params: {
  storeCode: string;
  workDate: string;
}): Promise<AttendanceScheduleSession[]> {
  const response = await apiClient.get(`${ATTENDANCE_BASE}/records`, {
    params: {
      storeCode: params.storeCode,
      fromDate: params.workDate,
      toDate: params.workDate,
      page: 1,
      pageSize: 200,
    },
  });
  return normalizeAttendanceToday({ schedules: getArray(response.data) }).scheduleSessions
    .filter((session) => session.status.toLowerCase() === "active");
}

export async function previewManagedAttendancePunchAdjustment(
  payload: AttendanceManagedPunchAdjustmentPayload,
): Promise<AttendanceAdjustmentPreview> {
  const response = await apiClient.post(
    `${ATTENDANCE_BASE}/managed/punch-adjustments/preview`,
    sanitizePayload({ ...payload, reason: payload.reason.trim() }),
  );
  return normalizeAttendancePunchAdjustmentPreview(response.data);
}

export async function createManagedAttendancePunchAdjustment(
  payload: AttendanceManagedPunchAdjustmentPayload,
): Promise<AttendancePunchAdjustment> {
  const response = await apiClient.post(
    `${ATTENDANCE_BASE}/managed/punch-adjustments`,
    sanitizePayload({ ...payload, reason: payload.reason.trim() }),
  );
  const rows = getArray(response.data);
  return normalizeAttendancePunchAdjustment(rows[0] ?? response.data);
}

export async function createLeaveRequest(payload: AttendanceLeaveRequestPayload): Promise<AttendanceLeaveRequest> {
  const response = await apiClient.post(`${ATTENDANCE_BASE}/my/leave-requests`, toLeaveRequestPayload(payload));
  return normalizeLeaveRequest(isRecord(response.data) ? response.data : {});
}

export async function createManagedLeaveRequest(payload: AttendanceLeaveRequestPayload): Promise<AttendanceLeaveRequest> {
  const response = await apiClient.post(`${ATTENDANCE_BASE}/managed/leave-requests`, toLeaveRequestPayload(payload));
  return normalizeLeaveRequest(isRecord(response.data) ? response.data : {});
}

export async function cancelLeaveRequest(leaveGuid: string): Promise<void> {
  await apiClient.post(`${ATTENDANCE_BASE}/my/leave-requests/${encodeURIComponent(leaveGuid)}/cancel`);
}

export async function getAttendanceLeaveAttachmentUploadSignature(
  request: AttendanceDirectUploadRequest
): Promise<AttendanceDirectUploadSignature> {
  const response = await apiClient.post(`${ATTENDANCE_BASE}/leave-attachments/upload-signature`, sanitizePayload({ ...request }));
  return normalizeDirectUploadSignature(response.data);
}

export async function getPendingApprovals(storeCode?: string): Promise<AttendanceApproval[]> {
  return (await getPendingApprovalBoard(storeCode)).items;
}

/**
 * 待审列表 + 打开时对账结果。后端 A 卡把列表包成 { items, reconcile }；
 * 旧后端仍直接返回数组，getArray 两种都能读。
 */
export async function getPendingApprovalBoard(storeCode?: string): Promise<AttendancePendingApprovalBoard> {
  const response = await apiClient.get(`${ATTENDANCE_BASE}/approvals/pending`, { params: { storeCode } });
  return {
    items: getArray(response.data).map(normalizeApproval),
    reconcile: isRecord(response.data)
      ? normalizeApprovalReconcile(pick(response.data, "reconcile", "Reconcile"))
      : undefined,
  };
}

/** 「已处理」页签：本店已批准 / 已拒绝的审批，按审核时间倒序。 */
export async function getProcessedApprovals(storeCode?: string): Promise<AttendanceApproval[]> {
  const response = await apiClient.get(`${ATTENDANCE_BASE}/approvals`, { params: { storeCode } });
  return getArray(response.data)
    .map(normalizeApproval)
    .filter((item) => item.status.toLowerCase() !== "pending")
    .sort((left, right) => (right.reviewedAt ?? "").localeCompare(left.reviewedAt ?? ""));
}

export async function approveAttendanceApproval(payload: AttendanceApprovalPayload): Promise<void> {
  await apiClient.post(
    `${ATTENDANCE_BASE}/approvals/${encodeURIComponent(payload.approvalGuid)}/approve`,
    buildAttendanceApprovalReviewRequest(payload),
  );
}

export async function rejectAttendanceApproval(payload: AttendanceApprovalPayload): Promise<void> {
  await apiClient.post(
    `${ATTENDANCE_BASE}/approvals/${encodeURIComponent(payload.approvalGuid)}/reject`,
    buildAttendanceApprovalReviewRequest(payload),
  );
}

/** 店长查看本店员工某周填报的可上班时间，用于排班网格叠加显示。 */
export async function getManagedAvailability(params: {
  storeCode: string;
  weekStartDate: string;
}): Promise<AttendanceAvailability[]> {
  const response = await apiClient.get(`${ATTENDANCE_BASE}/availability`, {
    params: { storeCode: params.storeCode, weekStartDate: params.weekStartDate },
  });
  return getArray(response.data).map(normalizeAvailability);
}

/** 复制来源周排班到目标周（草稿），返回新建与跳过的班次数。 */
export async function copyAttendanceScheduleWeek(params: {
  storeCode: string;
  sourceWeekStartDate: string;
  targetWeekStartDate: string;
}): Promise<{ createdCount: number; skippedCount: number }> {
  const response = await apiClient.post(`${ATTENDANCE_BASE}/schedules/copy-week`, params);
  const raw = isRecord(response.data)
    ? (isRecord(pick(response.data, "data", "Data")) ? pick(response.data, "data", "Data") as ApiRecord : response.data)
    : {};
  return {
    createdCount: Number(pick(raw, "createdCount", "CreatedCount") ?? 0),
    skippedCount: Number(pick(raw, "skippedCount", "SkippedCount") ?? 0),
  };
}

export async function getAttendanceSchedulesWeek(params: AttendanceScheduleWeekParams): Promise<AttendanceSchedule[]> {
  const response = await apiClient.get(`${ATTENDANCE_BASE}/schedules/week`, {
    params: {
      storeCode: params.storeCode,
      weekStartDate: params.weekStartDate,
    },
  });
  return getArray(response.data).map(normalizeSchedule);
}

export async function getAttendanceHolidays(params: AttendanceHolidayQueryParams = {}): Promise<AttendanceStoreHoliday[]> {
  const response = await apiClient.get(`${ATTENDANCE_BASE}/holidays`, {
    params: {
      storeCode: params.storeCode,
      fromDate: params.fromDate,
      toDate: params.toDate,
    },
  });
  return getArray(response.data).map(normalizeHoliday);
}

export async function syncAttendanceHolidays(payload: AttendanceHolidaySyncPayload): Promise<AttendanceHolidaySyncResult> {
  const requestPayload = toHolidaySyncPayload(payload);
  const response = await apiClient.post(`${ATTENDANCE_BASE}/holidays/sync`, requestPayload);
  return normalizeHolidaySyncResult(response.data, requestPayload);
}

export async function createAttendanceHoliday(payload: AttendanceStoreHolidayPayload): Promise<AttendanceStoreHoliday> {
  const response = await apiClient.post(`${ATTENDANCE_BASE}/holidays`, toHolidayPayload(payload));
  return normalizeHoliday(response.data);
}

export async function updateAttendanceHoliday(
  holidayGuid: string,
  payload: AttendanceStoreHolidayPayload
): Promise<AttendanceStoreHoliday> {
  const response = await apiClient.put(
    `${ATTENDANCE_BASE}/holidays/${encodeURIComponent(holidayGuid)}`,
    toHolidayPayload(payload)
  );
  return normalizeHoliday(response.data);
}

export async function deleteAttendanceHoliday(holidayGuid: string): Promise<void> {
  await apiClient.delete(`${ATTENDANCE_BASE}/holidays/${encodeURIComponent(holidayGuid)}`);
}

export async function createAttendanceSchedule(payload: AttendanceSchedulePayload): Promise<AttendanceSchedule> {
  const response = await apiClient.post(`${ATTENDANCE_BASE}/schedules`, toCreateSchedulePayload(payload));
  return normalizeSchedule(isRecord(response.data) ? response.data : {});
}

export async function updateAttendanceSchedule(
  scheduleGuid: string,
  payload: AttendanceScheduleUpdatePayload
): Promise<AttendanceSchedule> {
  const response = await apiClient.put(
    `${ATTENDANCE_BASE}/schedules/${encodeURIComponent(scheduleGuid)}`,
    toUpdateSchedulePayload(payload)
  );
  return normalizeSchedule(isRecord(response.data) ? response.data : {});
}

export async function deleteAttendanceSchedule(scheduleGuid: string): Promise<void> {
  await apiClient.delete(`${ATTENDANCE_BASE}/schedules/${encodeURIComponent(scheduleGuid)}`);
}

/** 恢复已删除排班（后端恢复成草稿；有打卡的才恢复成有效）。 */
export async function restoreAttendanceSchedule(scheduleGuid: string): Promise<void> {
  await apiClient.post(`${ATTENDANCE_BASE}/schedules/${encodeURIComponent(scheduleGuid)}/restore`);
}

/**
 * 本周打卡里出现过的排班 GUID：周排班接口不带打卡汇总，店长要靠它判断「哪些班次已有打卡、不能移动」。
 * 需要打卡查看权限，没有权限 / 失败由调用方按「无法确认」处理。
 */
export async function getAttendancePunchScheduleGuids(params: {
  storeCode: string;
  fromDate: string;
  toDate: string;
}): Promise<string[]> {
  const response = await apiClient.get(`${ATTENDANCE_BASE}/punches`, {
    params: { storeCode: params.storeCode, fromDate: params.fromDate, toDate: params.toDate },
  });
  return getArray(response.data)
    .map((item) => asString(pick(item, "scheduleGuid", "ScheduleGuid")))
    .filter(Boolean);
}

export async function publishAttendanceSchedulesWeek(payload: AttendancePublishWeekPayload): Promise<void> {
  await apiClient.post(`${ATTENDANCE_BASE}/schedules/publish-week`, sanitizePayload({ ...payload }));
}

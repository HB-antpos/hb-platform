// 店长主动创建加班：接口归一化与页面用到的纯函数（时长解析、上限、快捷时长、时间轴、保存后的本地更新）。
// 计薪口径全部以后端为准，这里只做输入校验和展示换算。
import { buildApprovalTimeline, clockToMinutes, type ApprovalTimeline } from "./approval-board";
import { addDays, normalizeOvertimeRecords, normalizePayrollSegments } from "./payroll-hours";
import type { PayrollDayOvertime, PayrollDaySegment } from "./payroll-hours-types";
import {
  asBoolean,
  asDateOnly,
  asNumber,
  asOptionalString,
  asRecordArray,
  asString,
  isRecord,
  pick,
  type RawRecord,
} from "./raw-fields";

/** 每个班次的加班合计上限（分钟），与后端 ManagerOvertimeMaxMinutes 一致。 */
export const MANAGER_OVERTIME_MAX_MINUTES = 240;
/** 原因长度上限，与后端 REASON_TOO_LONG 一致。 */
export const MANAGER_OVERTIME_REASON_MAX_LENGTH = 300;

export interface ManagerOvertimeShift {
  scheduleGuid: string;
  storeCode: string;
  userGuid: string;
  userName?: string;
  workDate: string;
  scheduleStart: string;
  scheduleEnd: string;
  segments: PayrollDaySegment[];
  /** 打卡落在排班时段外的分钟，不计薪。 */
  outsideScheduleMinutes: number;
  /** 其中早到 / 晚走的分钟，相加等于 outsideScheduleMinutes；只用于显示，计薪不区分。 */
  earlyOutsideMinutes: number;
  lateOutsideMinutes: number;
  /** 已计入工时的加班分钟。 */
  overtimeMinutes: number;
  paidMinutes: number;
  canCreateOvertime: boolean;
  suggestOvertime: boolean;
  isPeriodLocked: boolean;
  overtimes: PayrollDayOvertime[];
}

export interface ManagerOvertimePreview {
  previewRevision: string;
  scheduleGuid: string;
  minutes: number;
  outsideScheduleMinutes: number;
  otherOvertimeMinutes: number;
  maxMinutes: number;
  paidMinutesBefore: number;
  paidMinutesAfter: number;
  /** 比打卡超出的多：只提示，不拦。 */
  exceedsPunch: boolean;
  /** 给自己创建又没有「审核本人申请」权限：保存后待审。 */
  requiresApproval: boolean;
  /** 保存后会失效的已批准补工时分钟；0 表示不受影响。 */
  makeupMinutesLost: number;
}

export interface SaveManagerOvertimePayload {
  scheduleGuid: string;
  minutes: number;
  reason?: string;
  /** 修改时填被替换的那条。 */
  replaceApprovalGuid?: string;
  previewRevision?: string;
}

// ───────────────────────── 归一化 ─────────────────────────

function normalizeShift(raw: RawRecord): ManagerOvertimeShift {
  return {
    scheduleGuid: asString(pick(raw, "scheduleGuid", "ScheduleGuid")),
    storeCode: asString(pick(raw, "storeCode", "StoreCode")),
    userGuid: asString(pick(raw, "userGuid", "UserGuid")),
    userName: asOptionalString(pick(raw, "userName", "UserName")),
    workDate: asDateOnly(pick(raw, "workDate", "WorkDate")),
    scheduleStart: asString(pick(raw, "scheduleStart", "ScheduleStart")).slice(0, 5),
    scheduleEnd: asString(pick(raw, "scheduleEnd", "ScheduleEnd")).slice(0, 5),
    segments: normalizePayrollSegments(pick(raw, "segments", "Segments")) ?? [],
    outsideScheduleMinutes: asNumber(pick(raw, "outsideScheduleMinutes", "OutsideScheduleMinutes")),
    earlyOutsideMinutes: asNumber(pick(raw, "earlyOutsideMinutes", "EarlyOutsideMinutes")),
    lateOutsideMinutes: asNumber(pick(raw, "lateOutsideMinutes", "LateOutsideMinutes")),
    overtimeMinutes: asNumber(pick(raw, "overtimeMinutes", "OvertimeMinutes")),
    paidMinutes: asNumber(pick(raw, "paidMinutes", "PaidMinutes")),
    canCreateOvertime: asBoolean(pick(raw, "canCreateOvertime", "CanCreateOvertime")),
    suggestOvertime: asBoolean(pick(raw, "suggestOvertime", "SuggestOvertime")),
    isPeriodLocked: asBoolean(pick(raw, "isPeriodLocked", "IsPeriodLocked")),
    overtimes: normalizeOvertimeRecords(pick(raw, "overtimes", "Overtimes")),
  };
}

export function normalizeManagerOvertimeShifts(payload: unknown): ManagerOvertimeShift[] {
  return asRecordArray(payload).map(normalizeShift).filter((shift) => Boolean(shift.scheduleGuid));
}

export function normalizeManagerOvertimePreview(payload: unknown): ManagerOvertimePreview {
  const raw: RawRecord = isRecord(payload) ? payload : {};
  return {
    previewRevision: asString(pick(raw, "previewRevision", "PreviewRevision")),
    scheduleGuid: asString(pick(raw, "scheduleGuid", "ScheduleGuid")),
    minutes: asNumber(pick(raw, "minutes", "Minutes")),
    outsideScheduleMinutes: asNumber(pick(raw, "outsideScheduleMinutes", "OutsideScheduleMinutes")),
    otherOvertimeMinutes: asNumber(pick(raw, "otherOvertimeMinutes", "OtherOvertimeMinutes")),
    maxMinutes: asNumber(pick(raw, "maxMinutes", "MaxMinutes"), MANAGER_OVERTIME_MAX_MINUTES),
    paidMinutesBefore: asNumber(pick(raw, "paidMinutesBefore", "PaidMinutesBefore")),
    paidMinutesAfter: asNumber(pick(raw, "paidMinutesAfter", "PaidMinutesAfter")),
    exceedsPunch: asBoolean(pick(raw, "exceedsPunch", "ExceedsPunch")),
    requiresApproval: asBoolean(pick(raw, "requiresApproval", "RequiresApproval")),
    makeupMinutesLost: asNumber(pick(raw, "makeupMinutesLost", "MakeupMinutesLost")),
  };
}

// ───────────────────────── 时长输入 ─────────────────────────

/** 「小时 + 分钟」两个输入框转总分钟；两格都空返回 undefined，非数字视为没填。 */
export function parseOvertimeDuration(hoursText: string, minutesText: string): number | undefined {
  const hours = hoursText.trim();
  const minutes = minutesText.trim();
  if (!hours && !minutes) return undefined;
  if (!/^\d*$/.test(hours) || !/^\d*$/.test(minutes)) return undefined;
  return Number(hours || "0") * 60 + Number(minutes || "0");
}

export function splitOvertimeDuration(minutes: number): { hours: string; minutes: string } {
  if (minutes <= 0) return { hours: "", minutes: "" };
  return { hours: String(Math.floor(minutes / 60)), minutes: String(minutes % 60) };
}

/** 本次还能填多少分钟：扣掉同班次其他已计薪和待审的加班（与后端 MaxMinutes 同口径）。 */
export function remainingOvertimeMinutes(shift: ManagerOvertimeShift, replaceApprovalGuid?: string): number {
  const replaced = shift.overtimes.find((item) => item.approvalGuid === replaceApprovalGuid);
  const approvedOther = Math.max(0, shift.overtimeMinutes - (replaced?.status === "Approved" ? replaced.minutes : 0));
  const pendingOther = shift.overtimes
    .filter((item) => item.isManagerCreated && item.status === "Pending" && item !== replaced)
    .reduce((sum, item) => sum + item.minutes, 0);
  return Math.max(0, MANAGER_OVERTIME_MAX_MINUTES - approvedOther - pendingOther);
}

/** 打开创建 / 修改页时带出的分钟：修改用原值，新建用打卡超出的分钟，都不超过上限。 */
export function initialOvertimeMinutes(shift: ManagerOvertimeShift, replaceApprovalGuid?: string): number {
  const replaced = shift.overtimes.find((item) => item.approvalGuid === replaceApprovalGuid);
  return Math.min(replaced?.minutes ?? shift.outsideScheduleMinutes, remainingOvertimeMinutes(shift, replaceApprovalGuid));
}

const QUICK_MINUTES = [30, 60, 120];

export interface OvertimeQuickOption {
  /** early / late / total = 打卡超出的早到、晚走、合计；requested = 审核时按申请；fixed = 固定时长。 */
  kind: "early" | "late" | "total" | "requested" | "fixed";
  minutes: number;
}

/** 打卡超出排班的快捷项：早到、晚走分开给；两者都有时再给合计，只有一项时不重复。 */
export function punchedOvertimeOptions(shift: ManagerOvertimeShift): OvertimeQuickOption[] {
  const { earlyOutsideMinutes: early, lateOutsideMinutes: late } = shift;
  const options: OvertimeQuickOption[] = [];
  if (early > 0) options.push({ kind: "early", minutes: early });
  if (late > 0) options.push({ kind: "late", minutes: late });
  if (early > 0 && late > 0) options.push({ kind: "total", minutes: shift.outsideScheduleMinutes });
  return options;
}

/** 快捷时长：前面是带名称的项，后面是 30 分、1 小时、2 小时；时长重复的固定项和超上限的不出现。 */
export function quickOvertimeOptions(leading: OvertimeQuickOption[], maxMinutes: number): OvertimeQuickOption[] {
  const fixed = QUICK_MINUTES
    .filter((minutes) => !leading.some((option) => option.minutes === minutes))
    .map((minutes): OvertimeQuickOption => ({ kind: "fixed", minutes }));
  return [...leading, ...fixed].filter((option) => option.minutes > 0 && option.minutes <= maxMinutes);
}

export function isOvertimeDurationValid(minutes: number | undefined, maxMinutes: number): minutes is number {
  return minutes !== undefined && Number.isInteger(minutes) && minutes >= 1 && minutes <= maxMinutes;
}

// ───────────────────────── 展示 ─────────────────────────

/** 店长创建的才能改；周期锁定后不给按钮（canCreateOvertime 已含「未锁定」）。 */
export function isOvertimeEditable(shift: ManagerOvertimeShift, record: PayrollDayOvertime): boolean {
  return shift.canCreateOvertime && record.isManagerCreated;
}

/** 选班次列表：没选员工时只列「超出排班」的；选了员工就列他所有能创建或已有加班的班次。 */
export function selectOvertimeShifts(shifts: ManagerOvertimeShift[], userGuid?: string): ManagerOvertimeShift[] {
  if (!userGuid) return shifts.filter((shift) => shift.suggestOvertime);
  return shifts.filter(
    (shift) => shift.userGuid === userGuid && (shift.canCreateOvertime || shift.overtimes.length > 0),
  );
}

/** 选员工的选项：近期有可创建班次的人，按姓名排序。 */
export function overtimeShiftEmployees(shifts: ManagerOvertimeShift[]): { userGuid: string; name: string }[] {
  const names = new Map<string, string>();
  for (const shift of shifts) {
    if (shift.canCreateOvertime && !names.has(shift.userGuid)) names.set(shift.userGuid, shift.userName ?? shift.userGuid);
  }
  return [...names].map(([userGuid, name]) => ({ userGuid, name })).sort((a, b) => a.name.localeCompare(b.name));
}

export function formatOvertimeSegments(segments: PayrollDaySegment[]): string {
  return segments.map((segment) => `${segment.start}–${segment.end ?? "?"}`).join(" · ");
}

/** 接口只给 HH:mm：时刻比前一个小就说明过了午夜，日期进一天，再交给审核页同一套时间轴。 */
export function buildOvertimeShiftTimeline(shift: ManagerOvertimeShift): ApprovalTimeline {
  let previous = -1;
  let dayOffset = 0;
  const toPunch = (time: string | undefined, punchType: "ClockIn" | "ClockOut") => {
    const minutes = clockToMinutes(time);
    if (minutes === undefined) return undefined;
    if (minutes < previous) dayOffset += 1;
    previous = minutes;
    return {
      punchGuid: "",
      workDate: shift.workDate,
      punchType,
      punchTimeLocal: `${addDays(shift.workDate, dayOffset)}T${time}`,
      status: "Normal" as const,
    };
  };
  return buildApprovalTimeline({
    workDate: shift.workDate,
    startTime: shift.scheduleStart,
    endTime: shift.scheduleEnd,
    segments: shift.segments.map((segment, index) => ({
      segmentIndex: index,
      segmentNumber: index + 1,
      clockIn: toPunch(segment.start, "ClockIn"),
      clockOut: toPunch(segment.end, "ClockOut"),
    })),
  });
}

/**
 * 保存成功后先用返回值更新本地班次，再后台刷新：
 * 否则刷新失败时页面仍显示「没有加班」，店长会再点一次，造成重复创建。
 */
export function applySavedOvertime(
  shift: ManagerOvertimeShift,
  saved: PayrollDayOvertime,
  preview: ManagerOvertimePreview,
  replaceApprovalGuid?: string,
): ManagerOvertimeShift {
  const next: ManagerOvertimeShift = {
    ...shift,
    suggestOvertime: false,
    overtimes: [...shift.overtimes.filter((item) => item.approvalGuid !== replaceApprovalGuid), saved],
  };
  // 待审的还没计薪，工时等刷新结果。
  if (saved.status !== "Approved") return next;
  return {
    ...next,
    paidMinutes: preview.paidMinutesAfter,
    overtimeMinutes: Math.max(0, shift.overtimeMinutes + preview.paidMinutesAfter - preview.paidMinutesBefore),
  };
}

/** 加班接口错误码 → 文案 key（attendance:managerOvertime.errors.*）；不认识的返回 undefined，沿用后端 message。 */
const ERROR_KEYS: Record<string, string> = {
  REASON_REQUIRED: "reasonRequired",
  REASON_TOO_LONG: "reasonTooLong",
  INVALID_OVERTIME_MINUTES: "invalidMinutes",
  SCHEDULE_NOT_FOUND: "shiftNotFound",
  OVERTIME_SHIFT_INCOMPLETE: "shiftIncomplete",
  OVERTIME_NOT_EDITABLE: "notEditable",
  OVERTIME_NOT_FOUND: "notEditable",
  OVERTIME_LIMIT_EXCEEDED: "limitExceeded",
  OVERTIME_PENDING_EXISTS: "pendingExists",
  OVERTIME_PREVIEW_STALE: "previewStale",
  PERIOD_LOCKED: "periodLocked",
};

export function getManagerOvertimeErrorKey(errorCode?: string): string | undefined {
  const key = errorCode ? ERROR_KEYS[errorCode] : undefined;
  return key ? `managerOvertime.errors.${key}` : undefined;
}

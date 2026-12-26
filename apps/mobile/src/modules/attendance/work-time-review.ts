// 原始打卡与「计入工时」：审核时录入时间、处理结果、整周补工时、迟到早退记录的归一化与纯逻辑。
// 规则：员工扫过的卡谁都不能改，店长只改计入工时；分钟和计薪一律以后端为准，这里只做展示换算和输入校验。
import { clockToMinutes, formatClockMinutes, shiftDateOnly } from "./approval-board";
import {
  asBoolean,
  asDateOnly,
  asNumber,
  asOptionalNumber,
  asOptionalString,
  asRecordArray,
  asString,
  isRecord,
  pick,
  type RawRecord,
} from "./raw-fields";
import type { AttendanceApproval, AttendancePunch, AttendancePunchSegment, AttendanceToday } from "./types";

// ───────────────────────── 类型 ─────────────────────────

/** 员工真正扫过的一次卡。 */
export interface AttendanceRawPunch {
  punchGuid: string;
  punchType: string;
  /** 门店本地 HH:mm。 */
  time: string;
}

/** 现在生效的一处「计入工时」修改。 */
export interface AttendanceWorkTimeEdit {
  punchType: string;
  time: string;
  /** 对应的原始打卡；没打过这张卡为空。 */
  originalTime?: string;
  reason?: string;
  byName?: string;
  at?: string;
}

/** 一个班的原始打卡、店长改过的时间和处理结果。 */
export interface AttendanceWorkTimeTrace {
  rawPunches: AttendanceRawPunch[];
  edits: AttendanceWorkTimeEdit[];
  /** 漏打下班卡、店长选了「这段不计工时」。 */
  isSegmentExcluded: boolean;
  excludedReason?: string;
  canRestore: boolean;
}

export type ApprovalResolveAction = "SetWorkTime" | "ExcludeSegment" | "ConvertSickLeave";

export interface ResolveApprovalPayload {
  approvalGuid: string;
  action: ApprovalResolveAction;
  /** HH:mm；没改的不传，后端按「不改」处理。 */
  clockInTime?: string;
  clockOutTime?: string;
  reason?: string;
  previewRevision?: string;
}

export interface ApprovalResolvePreview {
  previewRevision: string;
  scheduleGuid: string;
  paidMinutesBefore: number;
  paidMinutesAfter: number;
  /** 保存后会失效的已批准补工时分钟；0 表示不受影响。 */
  makeupMinutesLost: number;
}

/** MadeUp 已补工时 / Corrected 已改计入工时 / Pending 待审核 / ByPunch 按打卡计算。 */
export type LatenessOutcome = "MadeUp" | "Corrected" | "Pending" | "ByPunch" | string;

export interface LatenessRecord {
  recordGuid: string;
  storeCode: string;
  storeName?: string;
  userGuid: string;
  userName?: string;
  workDate: string;
  scheduleStart: string;
  scheduleEnd: string;
  punchTime: string;
  minutes: number;
  isEarlyLeave: boolean;
  /** 小迟到 / 小早退：只记录，不审核。 */
  isMinor: boolean;
  isBackfilled: boolean;
  outcome: LatenessOutcome;
  correctionReason?: string;
  correctedByName?: string;
}

export interface LatenessWeek {
  storeCode: string;
  storeName?: string;
  userGuid: string;
  userName?: string;
  weekStart: string;
  lateCount: number;
  lateMinutes: number;
  earlyLeaveCount: number;
  earlyLeaveMinutes: number;
  minorLateCount: number;
  minorLateMinutes: number;
  minorEarlyLeaveCount: number;
  minorEarlyLeaveMinutes: number;
  isFrequentMinorLate: boolean;
  isFrequentMinorEarlyLeave: boolean;
}

export interface LatenessReport {
  fromDate: string;
  toDate: string;
  /** 一周满几次算「经常」。 */
  frequentMinorCount: number;
  records: LatenessRecord[];
  weeks: LatenessWeek[];
}

export type WeeklyMakeupStatus =
  | "InProgress"
  | "Pending"
  | "Approved"
  | "Declined"
  | "NotEnough"
  | "Equal"
  | "NotStarted"
  | "Locked"
  | string;

export interface WeeklyMakeupDay {
  scheduleGuid: string;
  workDate: string;
  scheduleStart: string;
  scheduleEnd: string;
  rawPunches: AttendanceRawPunch[];
  workStart?: string;
  workEnd?: string;
  isCompleted: boolean;
  lateMinutes: number;
  earlyLeaveMinutes: number;
  earlyArrivalMinutes: number;
  lateDepartureMinutes: number;
  /** 已经算成加班、不能再拿来补的分钟。 */
  usedByOvertimeMinutes: number;
  shortMinutes: number;
  availableMinutes: number;
  makeupMinutes: number;
}

export interface WeeklyMakeupBlocker {
  approvalGuid: string;
  sourceType: string;
  workDate: string;
}

export interface WeeklyMakeup {
  approvalGuid?: string;
  storeCode: string;
  storeName?: string;
  userGuid: string;
  userName?: string;
  weekStart: string;
  status: WeeklyMakeupStatus;
  shortMinutes: number;
  availableMinutes: number;
  makeupMinutes: number;
  paidMinutesBefore: number;
  paidMinutesAfter: number;
  blockers: WeeklyMakeupBlocker[];
  days: WeeklyMakeupDay[];
  reviewRemark?: string;
  reviewedByName?: string;
  reviewedAt?: string;
}

// ───────────────────────── 归一化 ─────────────────────────

function asClock(value: unknown): string {
  return asString(value).slice(0, 5);
}

function asOptionalClock(value: unknown): string | undefined {
  return asClock(value) || undefined;
}

function normalizeRawPunches(value: unknown): AttendanceRawPunch[] {
  return asRecordArray(value).map((raw) => ({
    punchGuid: asString(pick(raw, "punchGuid", "PunchGuid")),
    punchType: asString(pick(raw, "punchType", "PunchType")),
    time: asClock(pick(raw, "time", "Time")),
  }));
}

/** 旧后端没有这个字段时返回 undefined，页面不出现对照。 */
export function normalizeWorkTimeTrace(value: unknown): AttendanceWorkTimeTrace | undefined {
  if (!isRecord(value)) return undefined;
  return {
    rawPunches: normalizeRawPunches(pick(value, "rawPunches", "RawPunches")),
    edits: asRecordArray(pick(value, "edits", "Edits")).map((raw) => ({
      punchType: asString(pick(raw, "punchType", "PunchType")),
      time: asClock(pick(raw, "time", "Time")),
      originalTime: asOptionalClock(pick(raw, "originalTime", "OriginalTime")),
      reason: asOptionalString(pick(raw, "reason", "Reason")),
      byName: asOptionalString(pick(raw, "byName", "ByName")),
      at: asOptionalString(pick(raw, "at", "At")),
    })),
    isSegmentExcluded: asBoolean(pick(value, "isSegmentExcluded", "IsSegmentExcluded")),
    excludedReason: asOptionalString(pick(value, "excludedReason", "ExcludedReason")),
    canRestore: asBoolean(pick(value, "canRestore", "CanRestore")),
  };
}

export function normalizeResolvePreview(payload: unknown): ApprovalResolvePreview {
  const raw: RawRecord = isRecord(payload) ? payload : {};
  return {
    previewRevision: asString(pick(raw, "previewRevision", "PreviewRevision")),
    scheduleGuid: asString(pick(raw, "scheduleGuid", "ScheduleGuid")),
    paidMinutesBefore: asNumber(pick(raw, "paidMinutesBefore", "PaidMinutesBefore")),
    paidMinutesAfter: asNumber(pick(raw, "paidMinutesAfter", "PaidMinutesAfter")),
    makeupMinutesLost: asNumber(pick(raw, "makeupMinutesLost", "MakeupMinutesLost")),
  };
}

export function normalizeLatenessReport(payload: unknown): LatenessReport {
  const raw: RawRecord = isRecord(payload) ? payload : {};
  return {
    fromDate: asDateOnly(pick(raw, "fromDate", "FromDate")),
    toDate: asDateOnly(pick(raw, "toDate", "ToDate")),
    frequentMinorCount: asNumber(pick(raw, "frequentMinorCount", "FrequentMinorCount"), 3),
    records: asRecordArray(pick(raw, "records", "Records")).map((item) => ({
      recordGuid: asString(pick(item, "recordGuid", "RecordGuid")),
      storeCode: asString(pick(item, "storeCode", "StoreCode")),
      storeName: asOptionalString(pick(item, "storeName", "StoreName")),
      userGuid: asString(pick(item, "userGuid", "UserGuid")),
      userName: asOptionalString(pick(item, "userName", "UserName")),
      workDate: asDateOnly(pick(item, "workDate", "WorkDate")),
      scheduleStart: asClock(pick(item, "scheduleStart", "ScheduleStart")),
      scheduleEnd: asClock(pick(item, "scheduleEnd", "ScheduleEnd")),
      punchTime: asClock(pick(item, "punchTime", "PunchTime")),
      minutes: asNumber(pick(item, "minutes", "Minutes")),
      isEarlyLeave: asBoolean(pick(item, "isEarlyLeave", "IsEarlyLeave")),
      isMinor: asBoolean(pick(item, "isMinor", "IsMinor")),
      isBackfilled: asBoolean(pick(item, "isBackfilled", "IsBackfilled")),
      outcome: asString(pick(item, "outcome", "Outcome"), "ByPunch"),
      correctionReason: asOptionalString(pick(item, "correctionReason", "CorrectionReason")),
      correctedByName: asOptionalString(pick(item, "correctedByName", "CorrectedByName")),
    })),
    weeks: asRecordArray(pick(raw, "weeks", "Weeks")).map((item) => ({
      storeCode: asString(pick(item, "storeCode", "StoreCode")),
      storeName: asOptionalString(pick(item, "storeName", "StoreName")),
      userGuid: asString(pick(item, "userGuid", "UserGuid")),
      userName: asOptionalString(pick(item, "userName", "UserName")),
      weekStart: asDateOnly(pick(item, "weekStart", "WeekStart")),
      lateCount: asNumber(pick(item, "lateCount", "LateCount")),
      lateMinutes: asNumber(pick(item, "lateMinutes", "LateMinutes")),
      earlyLeaveCount: asNumber(pick(item, "earlyLeaveCount", "EarlyLeaveCount")),
      earlyLeaveMinutes: asNumber(pick(item, "earlyLeaveMinutes", "EarlyLeaveMinutes")),
      minorLateCount: asNumber(pick(item, "minorLateCount", "MinorLateCount")),
      minorLateMinutes: asNumber(pick(item, "minorLateMinutes", "MinorLateMinutes")),
      minorEarlyLeaveCount: asNumber(pick(item, "minorEarlyLeaveCount", "MinorEarlyLeaveCount")),
      minorEarlyLeaveMinutes: asNumber(pick(item, "minorEarlyLeaveMinutes", "MinorEarlyLeaveMinutes")),
      isFrequentMinorLate: asBoolean(pick(item, "isFrequentMinorLate", "IsFrequentMinorLate")),
      isFrequentMinorEarlyLeave: asBoolean(pick(item, "isFrequentMinorEarlyLeave", "IsFrequentMinorEarlyLeave")),
    })),
  };
}

export function normalizeWeeklyMakeups(payload: unknown): WeeklyMakeup[] {
  return asRecordArray(payload).map((raw) => ({
    approvalGuid: asOptionalString(pick(raw, "approvalGuid", "ApprovalGuid")),
    storeCode: asString(pick(raw, "storeCode", "StoreCode")),
    storeName: asOptionalString(pick(raw, "storeName", "StoreName")),
    userGuid: asString(pick(raw, "userGuid", "UserGuid")),
    userName: asOptionalString(pick(raw, "userName", "UserName")),
    weekStart: asDateOnly(pick(raw, "weekStart", "WeekStart")),
    status: asString(pick(raw, "status", "Status"), "InProgress"),
    shortMinutes: asNumber(pick(raw, "shortMinutes", "ShortMinutes")),
    availableMinutes: asNumber(pick(raw, "availableMinutes", "AvailableMinutes")),
    makeupMinutes: asNumber(pick(raw, "makeupMinutes", "MakeupMinutes")),
    paidMinutesBefore: asNumber(pick(raw, "paidMinutesBefore", "PaidMinutesBefore")),
    paidMinutesAfter: asNumber(pick(raw, "paidMinutesAfter", "PaidMinutesAfter")),
    blockers: asRecordArray(pick(raw, "blockers", "Blockers")).map((item) => ({
      approvalGuid: asString(pick(item, "approvalGuid", "ApprovalGuid")),
      sourceType: asString(pick(item, "sourceType", "SourceType")),
      workDate: asDateOnly(pick(item, "workDate", "WorkDate")),
    })),
    days: asRecordArray(pick(raw, "days", "Days")).map((item) => ({
      scheduleGuid: asString(pick(item, "scheduleGuid", "ScheduleGuid")),
      workDate: asDateOnly(pick(item, "workDate", "WorkDate")),
      scheduleStart: asClock(pick(item, "scheduleStart", "ScheduleStart")),
      scheduleEnd: asClock(pick(item, "scheduleEnd", "ScheduleEnd")),
      rawPunches: normalizeRawPunches(pick(item, "rawPunches", "RawPunches")),
      workStart: asOptionalClock(pick(item, "workStart", "WorkStart")),
      workEnd: asOptionalClock(pick(item, "workEnd", "WorkEnd")),
      isCompleted: asBoolean(pick(item, "isCompleted", "IsCompleted")),
      lateMinutes: asNumber(pick(item, "lateMinutes", "LateMinutes")),
      earlyLeaveMinutes: asNumber(pick(item, "earlyLeaveMinutes", "EarlyLeaveMinutes")),
      earlyArrivalMinutes: asNumber(pick(item, "earlyArrivalMinutes", "EarlyArrivalMinutes")),
      lateDepartureMinutes: asNumber(pick(item, "lateDepartureMinutes", "LateDepartureMinutes")),
      usedByOvertimeMinutes: asNumber(pick(item, "usedByOvertimeMinutes", "UsedByOvertimeMinutes")),
      shortMinutes: asNumber(pick(item, "shortMinutes", "ShortMinutes")),
      availableMinutes: asNumber(pick(item, "availableMinutes", "AvailableMinutes")),
      makeupMinutes: asNumber(pick(item, "makeupMinutes", "MakeupMinutes")),
    })),
    reviewRemark: asOptionalString(pick(raw, "reviewRemark", "ReviewRemark")),
    reviewedByName: asOptionalString(pick(raw, "reviewedByName", "ReviewedByName")),
    reviewedAt: asOptionalString(pick(raw, "reviewedAt", "ReviewedAt")),
  }));
}

/** 审核卡上新增的字段；旧后端缺字段时全部为空，卡片按原样显示。 */
export function normalizeApprovalWorkTimeFields(raw: RawRecord) {
  return {
    rejectedScanAtLocal: asOptionalString(pick(raw, "rejectedScanAtLocal", "RejectedScanAtLocal")),
    makeupWeekStart: asDateOnly(pick(raw, "makeupWeekStart", "MakeupWeekStart")) || undefined,
    makeupMinutes: asOptionalNumber(pick(raw, "makeupMinutes", "MakeupMinutes")),
    resolution: asOptionalString(pick(raw, "resolution", "Resolution")),
  };
}

// ───────────────────────── 原始打卡与计入工时对照 ─────────────────────────

export interface WorkTimeRow {
  /** 员工扫的卡；空 = 没打这张卡。 */
  rawIn?: string;
  rawOut?: string;
  /** 计入工时；空 = 这一侧没有时间（漏打且还没录入，或这段不计）。 */
  workIn?: string;
  workOut?: string;
  isInEdited: boolean;
  isOutEdited: boolean;
}

/** 打卡的门店本地 HH:mm：对照表两边必须同一口径，优先用后端给的门店时间。 */
export function punchStoreClock(punch?: AttendancePunch): string | undefined {
  const value = punch?.punchTimeLocal ?? punch?.effectivePunchTime;
  const match = value ? /(?:^|[T ])(\d{2}:\d{2})/.exec(value) : null;
  return match?.[1];
}

/**
 * 班段是「计入工时」口径，每一侧按 trace 里的修改还原出员工当时扫的时间。
 * 系统自动下班不是员工打的，两边都当作没有。
 */
export function buildWorkTimeRows(
  segments: AttendancePunchSegment[],
  trace?: AttendanceWorkTimeTrace,
): WorkTimeRow[] {
  const side = (punch: AttendancePunch | undefined, punchType: "ClockIn" | "ClockOut") => {
    const time = punch && !punch.isSystemAutoClockOut ? punchStoreClock(punch) : undefined;
    if (!time) return { raw: undefined, work: undefined, edited: false };
    const edit = trace?.edits.find((item) => item.punchType === punchType && item.time === time);
    if (edit) return { raw: edit.originalTime, work: time, edited: true };
    return { raw: punch?.isWorkTimeOnly ? undefined : time, work: time, edited: Boolean(punch?.isWorkTimeOnly) };
  };
  if (segments.length) {
    return segments.map((segment) => {
      const start = side(segment.clockIn, "ClockIn");
      const end = side(segment.clockOut, "ClockOut");
      return {
        rawIn: start.raw,
        rawOut: end.raw,
        workIn: start.work,
        workOut: end.work,
        isInEdited: start.edited,
        isOutEdited: end.edited,
      };
    });
  }
  return pairRawPunches(trace?.rawPunches ?? []).map((pair) => ({
    ...pair,
    isInEdited: false,
    isOutEdited: false,
  }));
}

/** 原始打卡两两成对：上班卡开一段，下班卡收尾；缺哪张就空着。 */
export function pairRawPunches(punches: AttendanceRawPunch[]): { rawIn?: string; rawOut?: string }[] {
  const pairs: { rawIn?: string; rawOut?: string }[] = [];
  for (const punch of punches) {
    const last = pairs[pairs.length - 1];
    if (punch.punchType === "ClockOut" && last && !last.rawOut) last.rawOut = punch.time;
    else pairs.push(punch.punchType === "ClockOut" ? { rawOut: punch.time } : { rawIn: punch.time });
  }
  return pairs;
}

/** 有改过的时间，或漏下班那段不计：员工当天明细和工时明细才显示对照。 */
export function hasWorkTimeChange(trace?: AttendanceWorkTimeTrace): boolean {
  return Boolean(trace && (trace.edits.length > 0 || trace.isSegmentExcluded));
}

// ───────────────────────── 审核时录入时间 ─────────────────────────

export interface WorkTimeDraft {
  clockIn?: string;
  clockOut?: string;
}

/** 打开审核时班里已有的计入时间：第一张上班卡、最后一张下班卡；最后一张是上班卡就算没有下班时间。 */
export function currentWorkTime(segments: AttendancePunchSegment[]): WorkTimeDraft {
  const last = segments[segments.length - 1]?.clockOut;
  return {
    clockIn: punchStoreClock(segments.find((segment) => segment.clockIn)?.clockIn),
    clockOut: last?.isSystemAutoClockOut ? undefined : punchStoreClock(last),
  };
}

/** 从后端时间里取 HH:mm（YYYY-MM-DDTHH:mm:ss 或 HH:mm:ss）。 */
export function clockPart(value?: string): string | undefined {
  const match = value ? /(?:^|[T ])(\d{2}:\d{2})/.exec(value) : null;
  return match?.[1];
}

/**
 * 各类审核预填的时间：
 * 漏下班 = 上班按打卡、下班填排班结束；缺勤 = 整个排班，下班后扫过码的按扫码时间预填下班；
 * 打卡异常 = 只把出问题的那一张改成排班时间，另一张保持原样。
 */
export function defaultWorkTimeDraft(approval: AttendanceApproval, current: WorkTimeDraft): WorkTimeDraft {
  const start = clockPart(approval.scheduleStartTime);
  const end = clockPart(approval.scheduleEndTime);
  if (approval.sourceType === "NoShow") {
    return { clockIn: start, clockOut: clockPart(approval.rejectedScanAtLocal) ?? end };
  }
  if (approval.sourceType === "MissingClockOut") return { clockIn: current.clockIn, clockOut: end };
  return approval.punch?.punchType === "ClockOut"
    ? { clockIn: current.clockIn, clockOut: end }
    : { clockIn: start, clockOut: current.clockOut };
}

/** 只把真正改过的时间发给后端；没动的不传，免得把带秒的原始打卡误当成修改。 */
export function changedWorkTime(draft: WorkTimeDraft, current: WorkTimeDraft): { clockInTime?: string; clockOutTime?: string } {
  return {
    ...(draft.clockIn && draft.clockIn !== current.clockIn ? { clockInTime: draft.clockIn } : {}),
    ...(draft.clockOut && draft.clockOut !== current.clockOut ? { clockOutTime: draft.clockOut } : {}),
  };
}

/** 提交前的本地校验，返回文案 key；通过返回 undefined。与后端 WORK_TIME_* 规则一致。 */
export function validateWorkTimeDraft(
  sourceType: string,
  draft: WorkTimeDraft,
  current: WorkTimeDraft,
): string | undefined {
  if (!draft.clockIn || (sourceType !== "Punch" && !draft.clockOut)) return "workTime.errors.required";
  const start = clockToMinutes(draft.clockIn);
  const end = clockToMinutes(draft.clockOut);
  if (start !== undefined && end !== undefined && end <= start) return "workTime.errors.range";
  const changed = changedWorkTime(draft, current);
  return changed.clockInTime || changed.clockOutTime ? undefined : "workTime.errors.unchanged";
}

/** 步进器可能拨到次日，而计入工时只能落在排班当天：越界时停在 00:00 / 23:59。 */
export function clampWorkClock(localDateTime: string, workDate: string): string {
  const date = localDateTime.slice(0, 10);
  if (date > workDate) return "23:59";
  if (date < workDate) return "00:00";
  return localDateTime.slice(11, 16);
}

/** 班次中点，「可能漏打上班卡」提示用。 */
export function scheduleMidpoint(startTime?: string, endTime?: string): string | undefined {
  const start = clockToMinutes(startTime);
  const end = clockToMinutes(endTime);
  return start === undefined || end === undefined || end <= start ? undefined : formatClockMinutes((start + end) / 2);
}

/** 能不能选「转病假」：只有明确是临时工才不给选，其余交给后端判断。 */
export function canOfferSickLeave(employmentType?: string): boolean {
  return employmentType?.toLowerCase() !== "casual";
}

// ───────────────────────── 审核列表 ─────────────────────────

/** 待审卡片底部的动作提示；没有「录入时间」这一步的类型返回 undefined。 */
export function approvalActionHintKey(item: AttendanceApproval): string | undefined {
  switch (item.sourceType) {
    case "MissingClockOut":
      return "workTime.hint.missingClockOut";
    case "NoShow":
      return canOfferSickLeave(item.employmentType) ? "workTime.hint.noShow" : "workTime.hint.noShowCasual";
    case "Punch":
      // 没有排班的打卡没法录入计入工时，仍在卡片上批准 / 拒绝。
      return item.punch && item.punch.status !== "NoSchedule" && item.scheduleStartTime ? "workTime.hint.punch" : undefined;
    case "WeeklyMakeup":
      return "workTime.hint.weeklyMakeup";
    default:
      return undefined;
  }
}

const RESOLUTION_TONES: Record<string, "success" | "danger" | "neutral" | "accent"> = {
  WorkTimeEdited: "success",
  ByPunch: "neutral",
  SegmentExcluded: "danger",
  NoShowConfirmed: "danger",
  SickLeave: "accent",
  NotAbsent: "neutral",
  MakeupApproved: "success",
  MakeupDeclined: "neutral",
};

/** 已处理卡片的结果标签；后端没给或不认识时返回 undefined，沿用「已批准 / 已拒绝」。 */
export function approvalResolutionTag(resolution?: string) {
  const tone = resolution ? RESOLUTION_TONES[resolution] : undefined;
  return resolution && tone ? { key: `workTime.resolution.${resolution}`, tone } : undefined;
}

// ───────────────────────── 扫码被拒 ─────────────────────────

/** 扫码被拒（班已结束、整天没打卡）时说的是哪个班：这家店最晚结束、且一次卡都没打的那个。 */
export function findEndedShift(
  today: Pick<AttendanceToday, "schedules" | "punches">,
  storeCode: string,
  nowClock: string,
): { startTime: string; endTime: string } | undefined {
  const ended = today.schedules
    .filter((item) => item.storeCode === storeCode
      && item.endTime.slice(0, 5) <= nowClock
      && !today.punches.some((punch) => punch.scheduleGuid === item.scheduleGuid))
    .sort((left, right) => right.endTime.localeCompare(left.endTime))[0];
  return ended ? { startTime: ended.startTime.slice(0, 5), endTime: ended.endTime.slice(0, 5) } : undefined;
}

// ───────────────────────── 错误码 ─────────────────────────

const WORK_TIME_ERROR_KEYS: Record<string, string> = {
  RESOLVE_PREVIEW_STALE: "workTime.errors.stale",
  APPROVAL_ALREADY_REVIEWED: "workTime.errors.alreadyReviewed",
  NO_SHOW_RESOLVED: "approvals.board.noShow.resolvedError",
  WORK_TIME_REQUIRED: "workTime.errors.required",
  WORK_TIME_UNCHANGED: "workTime.errors.unchanged",
  INVALID_WORK_TIME_RANGE: "workTime.errors.range",
  INVALID_PUNCH_TIME: "workTime.errors.invalidTime",
  PUNCH_TIME_INVALID: "workTime.errors.invalidTime",
  PUNCH_TIME_IN_FUTURE: "workTime.errors.future",
  PUNCH_TIME_OVERLAP: "workTime.errors.overlap",
  REASON_REQUIRED: "workTime.errors.reasonRequired",
  REASON_TOO_LONG: "workTime.errors.reasonTooLong",
  RESOLVE_NOT_SUPPORTED: "workTime.errors.notSupported",
  PAID_LEAVE_NOT_ELIGIBLE: "workTime.errors.sickNotEligible",
  SICK_LEAVE_SCHEDULE_PUNCHED: "workTime.errors.sickPunched",
  LEAVE_OVERLAP: "workTime.errors.leaveOverlap",
  SELF_REVIEW_FORBIDDEN: "workTime.errors.selfReview",
  FORBIDDEN: "workTime.errors.forbidden",
  PERIOD_LOCKED: "workTime.errors.periodLocked",
  NOTHING_TO_RESTORE: "workTime.errors.nothingToRestore",
  RESTORE_USE_REVOKE_ENTRY: "workTime.errors.useRevokeEntry",
};

export function getWorkTimeErrorKey(errorCode?: string): string | undefined {
  return errorCode ? WORK_TIME_ERROR_KEYS[errorCode] : undefined;
}

// ───────────────────────── 整周补工时 ─────────────────────────

export function weekEndOf(weekStart: string): string {
  return shiftDateOnly(weekStart, 6);
}

/** 可补的时间必须大于缺的时间：还差多少分钟才够；已经够了或没有缺的返回 0。 */
export function makeupMinutesStillNeeded(week: Pick<WeeklyMakeup, "shortMinutes" | "availableMinutes">): number {
  return week.shortMinutes > 0 ? Math.max(0, week.shortMinutes - week.availableMinutes + 1) : 0;
}

/** 合计的来龙去脉：迟到 / 早退合计，以及没被加班占用的早到 / 晚走每一笔。 */
export function summarizeMakeupDays(days: WeeklyMakeupDay[]) {
  const sum = (read: (day: WeeklyMakeupDay) => number) => days.reduce((total, day) => total + read(day), 0);
  return {
    lateMinutes: sum((day) => day.lateMinutes),
    earlyLeaveMinutes: sum((day) => day.earlyLeaveMinutes),
    earlyArrivalMinutes: sum((day) => day.earlyArrivalMinutes),
    lateDepartureMinutes: sum((day) => day.lateDepartureMinutes),
    overtimeDays: days.filter((day) => day.usedByOvertimeMinutes > 0),
  };
}

export function findWeeklyMakeup(weeks: WeeklyMakeup[] | undefined, approval: AttendanceApproval): WeeklyMakeup | undefined {
  const guid = approval.approvalGuid.toLowerCase();
  return weeks?.find((week) => week.approvalGuid?.toLowerCase() === guid)
    ?? weeks?.find((week) => week.weekStart === approval.makeupWeekStart);
}

// ───────────────────────── 迟到早退记录 ─────────────────────────

export interface LatenessWeekGroup {
  weekStart: string;
  summaries: LatenessWeek[];
  records: LatenessRecord[];
}

function mondayOfDate(date: string): string {
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  return shiftDateOnly(date, -((day + 6) % 7));
}

/** 按周分组，最近的一周在上；组内按日期倒序。 */
export function groupLatenessByWeek(report: Pick<LatenessReport, "records" | "weeks">): LatenessWeekGroup[] {
  const groups = new Map<string, LatenessWeekGroup>();
  const ensure = (weekStart: string) => {
    const group = groups.get(weekStart) ?? { weekStart, summaries: [], records: [] };
    groups.set(weekStart, group);
    return group;
  };
  for (const week of report.weeks) ensure(week.weekStart).summaries.push(week);
  for (const record of report.records) {
    if (record.workDate) ensure(mondayOfDate(record.workDate)).records.push(record);
  }
  return Array.from(groups.values())
    .sort((left, right) => right.weekStart.localeCompare(left.weekStart))
    .map((group) => ({
      ...group,
      records: [...group.records].sort((left, right) =>
        right.workDate.localeCompare(left.workDate) || right.punchTime.localeCompare(left.punchTime)),
    }));
}

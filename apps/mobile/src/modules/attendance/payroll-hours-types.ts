// 店长「工时统计」接口契约：GET payroll/hours?storeCode&periodStart&weeks&includePending&mergeStores
// （规格第 2、3 节）。工时一律十进制小时、最多 2 位小数，由后端算好，前端只展示不重算。

import type { AttendanceWorkTimeTrace } from "./work-time-review";

/**
 * 工时页显示年龄角标 / 生日核对时薪的门槛：21 岁以下显示周岁（澳洲青少年时薪按年龄逐年变）。
 * 后端 ResolveMinorAge 也只在 21 岁以下才下发 ageYears；与新建员工的监护人门槛（16 岁）不是一回事。
 */
export const PAYROLL_AGE_BADGE_LIMIT = 21;

export type PayrollTier = "weekday" | "saturday" | "sunday" | "publicHoliday";

export interface PayrollTierHours {
  weekday: number;
  saturday: number;
  sunday: number;
  publicHoliday: number;
}

/** 当天的带薪假：PaidSick / PaidAnnual / AnnualCashOut；hasCertificate 只对病假有意义。 */
export interface PayrollDayLeave {
  type: string;
  hours: number;
  hasCertificate: boolean;
}

/** 带薪公假确认（过去 10 周同一星期几排班 ≥ 7 次时生成）。 */
export interface PayrollPublicHolidayPay {
  state: "Pending" | "Confirmed" | "NotApplicable" | string;
  hours?: number;
  count?: number;
}

/** 当天未处理事项：PunchAdjustment / Overtime / MissingClockOut / MealBreak / Leave / PublicHolidayPay / NoShow 等。 */
export interface PayrollDayPending {
  type: string;
  sourceGuid?: string;
}

/** 当天已闭合（或待审）的打卡段，门店本地 HH:mm。规格表未列，单人明细需要。 */
export interface PayrollDaySegment {
  start: string;
  end?: string;
  isAutoClockOut?: boolean;
}

/** 班次上的一条加班：Approved 已生效 / Pending 待审；改版前系统生成的历史加班 isManagerCreated = false，只读。 */
export interface PayrollDayOvertime {
  approvalGuid: string;
  minutes: number;
  status: "Approved" | "Pending" | string;
  reason?: string;
  createdByName?: string;
  createdAt?: string;
  isManagerCreated: boolean;
}

/** 当天一个排班的加班情况；旧后端缺字段时分钟为 0、布尔为 false，页面不出现提示。 */
export interface PayrollDayShift {
  scheduleGuid: string;
  /** 打卡落在排班时段外的分钟，不计薪。 */
  outsideScheduleMinutes: number;
  /** 已计入工时的加班分钟。 */
  overtimeMinutes: number;
  /** 超出较多且还没有加班记录；门槛由后端定，前端不自己算。 */
  suggestOvertime: boolean;
  overtimes: PayrollDayOvertime[];
  /** 已批准的补工时里落在这个班的分钟，已含在当天工时里。 */
  makeupMinutes?: number;
  workTime?: AttendanceWorkTimeTrace;
}

export interface PayrollHoursDay {
  date: string;
  paidHours: number;
  byTier: PayrollTierHours;
  leave?: PayrollDayLeave;
  publicHolidayPay?: PayrollPublicHolidayPay;
  pending: PayrollDayPending[];
  /** 已批准的角标，如 AnnualCashOut（「发」）。 */
  approvedMarks: string[];
  otherStores: { storeCode: string; storeName?: string; hours: number }[];
  isBirthday: boolean;
  // ── 以下为移动端明细需要、规格表未列的补充字段（可空；缺省时按「休息」显示） ──
  isPublicHoliday?: boolean;
  holidayName?: string;
  /** 员工标了「不能上班」（含批准的年假休息）。 */
  isUnavailable?: boolean;
  /** 当天是否有有效排班。 */
  isScheduled?: boolean;
  segments?: PayrollDaySegment[];
  shifts?: PayrollDayShift[];
  /** 店长已确认缺勤（NoShow 待审已批准）：该班 0 工时，格子显示「缺勤」。 */
  noShowConfirmed?: boolean;
}

export interface PayrollHoursEmployee {
  userGuid: string;
  name: string;
  /** FullTime / PartTime / Casual。 */
  employmentType?: string;
  /** 21 岁以下才下发：显示周岁。 */
  ageYears?: number;
  birthday?: string;
  segmentLimit?: number;
  hasOtherStores: boolean;
  isStoreManager?: boolean;
  totalHours: number;
  byTier: PayrollTierHours;
  leaveHours: number;
  pendingCount: number;
  days: PayrollHoursDay[];
}

/** 顶部提醒条：生日 / 未成年生日核对时薪 / 待审没算进去 / 带薪公假待确认 / 其他分店有打卡。 */
export interface PayrollHoursAlert {
  type: "Birthday" | "MinorBirthday" | "Pending" | "PublicHolidayPay" | "OtherStores" | string;
  message?: string;
  userGuid?: string;
  employeeName?: string;
  date?: string;
  ageYears?: number;
  count?: number;
}

export interface PayrollHoursTotals {
  paidHours: number;
  weekendHours: number;
  publicHolidayHours: number;
  leaveHours: number;
  pendingCount: number;
}

export interface PayrollHoursReport {
  storeCode: string;
  storeName?: string;
  periodStart: string;
  periodEnd: string;
  weeks: 1 | 2;
  /** ISO 周序号（第 42 周）；后端不给时前端按 periodStart 算。 */
  weekNumber?: number;
  periodStatus?: "Open" | "Submitted" | string;
  totals: PayrollHoursTotals;
  alerts: PayrollHoursAlert[];
  employees: PayrollHoursEmployee[];
}

export interface PayrollHoursQuery {
  storeCode: string;
  periodStart?: string;
  weeks: 1 | 2;
  includePending?: boolean;
  mergeStores?: boolean;
}

import {
  formatDateKey,
  getCompareRevenuePeriod,
  getDefaultRevenuePeriod,
  getLastMonthRevenuePeriod,
  getLastWeekRevenuePeriod,
  getYesterdayRevenuePeriod,
  parseDateKey,
  type RevenueCompareMode,
  type RevenuePeriodMode,
} from "../reports/periods";
import { getHolidayAlignment, getSpanDays, type HolidayAlignRule } from "../reports/holiday-alignment";

export type ProductReportQuickRangeKey =
  | "today"
  | "yesterday"
  | "thisWeek"
  | "lastWeek"
  | "thisMonth"
  | "lastMonth";

export interface ProductReportDateRange {
  key: ProductReportQuickRangeKey | "custom";
  mode: RevenuePeriodMode;
  startDate: string;
  endDate: string;
}

const DATE_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export function getDefaultProductReportRange(anchor = new Date()): ProductReportDateRange {
  const period = getDefaultRevenuePeriod("day", anchor);
  return { key: "today", ...period };
}

export function getProductReportQuickRange(
  key: ProductReportQuickRangeKey,
  anchor = new Date()
): ProductReportDateRange {
  if (key === "today") {
    return getDefaultProductReportRange(anchor);
  }

  if (key === "yesterday") {
    return { key, ...getYesterdayRevenuePeriod(anchor) };
  }

  if (key === "thisWeek") {
    return { key, ...getDefaultRevenuePeriod("week", anchor) };
  }

  if (key === "lastWeek") {
    return { key, ...getLastWeekRevenuePeriod(anchor) };
  }

  if (key === "thisMonth") {
    return { key, ...getDefaultRevenuePeriod("month", anchor) };
  }

  return { key, ...getLastMonthRevenuePeriod(anchor) };
}

/**
 * 「按节日对比同期」在商品报告里按哪种规则：单日按日，本周 / 上周和 2–7 天区间按周，其余（含本月 / 上月）返回 null。
 * 必须传带快捷键的原始范围：月初点「本月」只有几天，不能误当成一周；周一点「本周」只有一天，仍按周。
 */
export function getProductReportHolidayRule(
  key: ProductReportDateRange["key"],
  range: Pick<ProductReportDateRange, "startDate" | "endDate">,
): HolidayAlignRule | null {
  if (key === "thisMonth" || key === "lastMonth") return null;
  if (key === "thisWeek" || key === "lastWeek") return "week";
  const days = getSpanDays(range);
  return days === 1 ? "day" : days <= 7 ? "week" : null;
}

export function getProductReportCompareRange(
  range: ProductReportDateRange,
  holidayRule: HolidayAlignRule | null = null,
) {
  if (holidayRule) {
    const { startDate, endDate } = getHolidayAlignment(range, holidayRule);
    return { mode: range.mode, startDate, endDate };
  }
  const compareMode: RevenueCompareMode =
    range.mode === "month"
      ? "lastYearSameMonth"
      : range.mode === "week"
        ? "lastYearIsoWeek"
        : "lastYearSameWeekday";
  return getCompareRevenuePeriod(range, compareMode);
}

export function getDashboardCompareMode(range: ProductReportDateRange): "ByDate" | "ByWeek" {
  return range.mode === "month" ? "ByDate" : "ByWeek";
}

function isExactDateKey(value: string) {
  if (!DATE_KEY_PATTERN.test(value)) {
    return false;
  }

  const parsed = parseDateKey(value);
  return formatDateKey(parsed) === value;
}

export function isValidProductReportDateRange(startDate: string, endDate: string) {
  if (!isExactDateKey(startDate) || !isExactDateKey(endDate)) {
    return false;
  }

  return parseDateKey(startDate).getTime() <= parseDateKey(endDate).getTime();
}

// 滚轮最晚只能选到今天：今天以后还没有销售，选了也只会是空报表。
export function getProductReportMaxDate(anchor = new Date()) {
  return formatDateKey(anchor);
}

// 滚轮最早年份从 2020 年起（2026-12-18 用户定）。
export const PRODUCT_REPORT_MIN_DATE = "2020-01-01";

export function getCustomProductReportRange(
  startDate: string,
  endDate: string
): ProductReportDateRange | null {
  if (!isValidProductReportDateRange(startDate, endDate)) {
    return null;
  }

  return {
    key: "custom",
    mode: startDate === endDate ? "day" : "day",
    startDate,
    endDate,
  };
}

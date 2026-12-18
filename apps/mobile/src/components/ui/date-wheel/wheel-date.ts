/**
 * 年 / 月 / 日滚轮的纯逻辑（不依赖 React，便于单测）。
 * 日期一律用 YYYY-MM-DD 字符串；月份按 1～12 计。
 * 规则（2026-12-18 设计稿定案）：
 * - 年只列 minDate～maxDate 覆盖的年份；某年里不在范围内的月份不列出；
 * - 日列出该月全部日期，范围外的日标为不可选（显示浅灰，停在上面会弹回）；
 * - 任意一列变化后整体收进 [minDate, maxDate]，日超出当月天数时落到月末。
 */

export interface WheelDateBounds {
  minDate: string;
  maxDate: string;
}

export interface WheelDateParts {
  year: number;
  month: number;
  day: number;
}

export type WheelDatePart = "year" | "month" | "day";

export interface WheelDayOption {
  day: number;
  disabled: boolean;
}

export type WheelRangeEdge = "start" | "end";

export interface WheelDateRange {
  startDate: string;
  endDate: string;
}

/** 各页滚轮默认最早年份：2020 年起（2026-12-18 用户定）。 */
export const DEFAULT_WHEEL_MIN_DATE = "2020-01-01";

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 24 * 60 * 60 * 1000;

function pad2(value: number) {
  return value.toString().padStart(2, "0");
}

export function daysInMonth(year: number, month: number) {
  // 下个月第 0 天即本月最后一天，自动处理闰年。
  return new Date(year, month, 0).getDate();
}

export function parseWheelDate(value: string): WheelDateParts | null {
  const match = DATE_PATTERN.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null;
  return { year, month, day };
}

export function formatWheelDate({ year, month, day }: WheelDateParts) {
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

/** 收进 [minDate, maxDate]；无法解析的值按 maxDate 处理。YYYY-MM-DD 等长零填充，字符串比较即先后。 */
export function clampWheelDate(value: string, bounds: WheelDateBounds) {
  if (!parseWheelDate(value)) return bounds.maxDate;
  if (value < bounds.minDate) return bounds.minDate;
  if (value > bounds.maxDate) return bounds.maxDate;
  return value;
}

export function getWheelYearOptions(bounds: WheelDateBounds) {
  const min = parseWheelDate(bounds.minDate);
  const max = parseWheelDate(bounds.maxDate);
  if (!min || !max || min.year > max.year) return [];
  return Array.from({ length: max.year - min.year + 1 }, (_, index) => min.year + index);
}

/** 某一年里与范围有交集的月份；范围外的月份不列出（例如今年还没到的月份）。 */
export function getWheelMonthOptions(year: number, bounds: WheelDateBounds) {
  const min = parseWheelDate(bounds.minDate);
  const max = parseWheelDate(bounds.maxDate);
  if (!min || !max || year < min.year || year > max.year) return [];
  const first = year === min.year ? min.month : 1;
  const last = year === max.year ? max.month : 12;
  return Array.from({ length: last - first + 1 }, (_, index) => first + index);
}

/** 某月的全部日期；范围外的日标为不可选。 */
export function getWheelDayOptions(year: number, month: number, bounds: WheelDateBounds): WheelDayOption[] {
  return Array.from({ length: daysInMonth(year, month) }, (_, index) => {
    const day = index + 1;
    const date = formatWheelDate({ year, month, day });
    return { day, disabled: date < bounds.minDate || date > bounds.maxDate };
  });
}

/**
 * 滚动某一列后的新日期：先换该列，日超过当月天数时落到月末（如 1-31 换到 2 月 → 2-28），
 * 再整体收进范围（如停在今天以后 → 回到今天）。
 */
export function changeWheelDatePart(
  value: string,
  part: WheelDatePart,
  next: number,
  bounds: WheelDateBounds,
) {
  const current = parseWheelDate(clampWheelDate(value, bounds));
  if (!current) return bounds.maxDate;
  const draft = { ...current, [part]: next };
  draft.day = Math.min(draft.day, daysInMonth(draft.year, draft.month));
  return clampWheelDate(formatWheelDate(draft), bounds);
}

/**
 * 改开始或结束日期后的新区间：改的那一头按所选日期；
 * 若因此开始晚于结束，另一头跟到同一天（变成单日），区间始终有效。
 */
export function pickWheelRangeEdge(
  edge: WheelRangeEdge,
  date: string,
  current: WheelDateRange,
): WheelDateRange {
  if (edge === "start") {
    return { startDate: date, endDate: current.endDate < date ? date : current.endDate };
  }
  return { startDate: current.startDate > date ? date : current.startDate, endDate: date };
}

/** 区间天数（含首尾两天）；按 UTC 计算，避开夏令时切换那天只有 23 / 25 小时。 */
export function countWheelRangeDays(startDate: string, endDate: string) {
  const start = parseWheelDate(startDate);
  const end = parseWheelDate(endDate);
  if (!start || !end) return 0;
  const startMs = Date.UTC(start.year, start.month - 1, start.day);
  const endMs = Date.UTC(end.year, end.month - 1, end.day);
  return Math.max(0, Math.round((endMs - startMs) / DAY_MS) + 1);
}

/** 星期几：0 = 周日 … 6 = 周六（与 Date#getDay 一致）。 */
export function getWheelWeekday(value: string) {
  const parts = parseWheelDate(value);
  if (!parts) return null;
  return new Date(parts.year, parts.month - 1, parts.day).getDay();
}

/** 今天（本机日期）。 */
export function getWheelToday(anchor = new Date()) {
  return formatWheelDate({ year: anchor.getFullYear(), month: anchor.getMonth() + 1, day: anchor.getDate() });
}

/**
 * 把可选范围放宽到包含已有的值：老单据日期早于 2020、或已存的日期晚于上限时，
 * 滚轮照样显示原值，不会因为收进范围而悄悄改掉用户没动过的日期。空值、坏值不参与。
 */
export function widenWheelBounds(bounds: WheelDateBounds, values: readonly string[]): WheelDateBounds {
  let { minDate, maxDate } = bounds;
  for (const value of values) {
    if (!parseWheelDate(value)) continue;
    if (value < minDate) minDate = value;
    if (value > maxDate) maxDate = value;
  }
  return { minDate, maxDate };
}

/** 本年往后再给一整年（如今年 2026 → 2027-12-31）：预计到港这类会填未来的日期用。 */
export function getWheelEndOfNextYear(anchor = new Date()) {
  return formatWheelDate({ year: anchor.getFullYear() + 1, month: 12, day: 31 });
}

// 工资单列表的日期口径：默认按上班日期（工资周期与区间有重叠）筛选，可切换成发薪日期（MYOB Payment Date）。
// 预设为上一周 / 本周 / 下一周（周一到周日；上一周 / 下一周以当前显示的那一周为基准翻页）、最近一周 / 最近两周 / 近 3 个月（90 天）/ 本财年；区间与口径无关，由后端按口径过滤。
// 澳洲财年 7/1 至次年 6/30。全部用 yyyy-MM-dd 字符串 + UTC 日历运算，不受设备时区与夏令时影响。

import type { PayslipDateBasis } from "./types";

export type PayslipPreset = "previousWeek" | "currentWeek" | "nextWeek" | "oneWeek" | "twoWeeks" | "threeMonths" | "fiscalYear" | "custom";

export interface PayslipDateRange {
  from: string;
  to: string;
}

/** 日期筛选方式，默认按上班日期（与 Web 一致）。 */
export const PAYSLIP_DATE_BASES: readonly PayslipDateBasis[] = ["period", "payment"];
export const DEFAULT_PAYSLIP_DATE_BASIS: PayslipDateBasis = "period";

/** 每种筛选方式的默认预设：上班日期看上周，发薪日期看本周。工资是本周发上一周的，所以两边打开看到的是同一期。 */
export const DEFAULT_PAYSLIP_PRESETS: Record<PayslipDateBasis, PayslipPreset> = { period: "previousWeek", payment: "currentWeek" };
export const PAYSLIP_PRESETS: readonly PayslipPreset[] = ["previousWeek", "currentWeek", "nextWeek", "oneWeek", "twoWeeks", "threeMonths", "fiscalYear", "custom"];

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

function pad2(value: number) {
  return String(value).padStart(2, "0");
}

function parseUtc(iso: string): Date | null {
  const match = iso.match(DATE_PATTERN);
  if (!match) return null;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  // 拒绝 2026-02-31 这类被 Date 自动进位的日期。
  return date.toISOString().slice(0, 10) === iso ? date : null;
}

export function isValidIsoDate(value: unknown): value is string {
  return typeof value === "string" && parseUtc(value) !== null;
}

/** 设备本地「今天」的 yyyy-MM-dd。 */
export function localTodayIso(now: Date = new Date()): string {
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
}

export function addDays(iso: string, days: number): string {
  const date = parseUtc(iso);
  if (!date) return iso;
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** 某一天所在周的周一。 */
function mondayOf(iso: string): string {
  const date = parseUtc(iso);
  return date ? addDays(iso, -((date.getUTCDay() + 6) % 7)) : iso;
}

/** 工资周期覆盖的 ISO 周（起止各一个；周薪两者相同）。 */
export interface PayslipWeekSpan {
  year: number;
  week: number;
  endYear: number;
  endWeek: number;
}

/**
 * 某一天所在的 ISO 周（周一为第一天），周号与店长「工时统计」一致。
 * 年份取该周周四所在的年：跨年那一周（如 2026-12-28 至 2027-01-03）整周都算 2026 年第 53 周，不能直接取日期自己的年份。
 */
function isoWeekOf(iso: string): { year: number; week: number } | null {
  const thursday = parseUtc(addDays(mondayOf(iso), 3));
  if (!thursday) return null;
  const year = thursday.getUTCFullYear();
  return { year, week: Math.floor((thursday.getTime() - Date.UTC(year, 0, 1)) / (7 * 86_400_000)) + 1 };
}

/** 工资周期（上班日期，不是发薪日期）→ 年周；只有一端有日期时按那一端算，都没有或不合法返回 null。 */
export function payslipWeekSpan(start: string | null, end: string | null): PayslipWeekSpan | null {
  const first = isoWeekOf(start ?? end ?? "");
  const last = isoWeekOf(end ?? start ?? "");
  if (!first || !last) return null;
  return { year: first.year, week: first.week, endYear: last.year, endWeek: last.week };
}

/** 年周文案（payslips 命名空间）：单周、同年多周、跨年各用一个键；没有周期日期返回空串。 */
export function formatPayslipWeeks(
  t: (key: string, options?: Record<string, unknown>) => string,
  start: string | null,
  end: string | null,
): string {
  const span = payslipWeekSpan(start, end);
  if (!span) return "";
  if (span.year !== span.endYear) return t("weeks.acrossYears", { ...span });
  return span.week === span.endWeek ? t("weeks.single", { ...span }) : t("weeks.range", { ...span });
}

/** 预设区间起始日所在的周号，写在「本周」按钮上；与列表里的年周同一算法。 */
export function payslipPresetWeek(preset: PayslipPreset, today: string): number | undefined {
  return isoWeekOf(resolvePreset(preset, today).from)?.week;
}

/** 往前一周 / 往后一周。 */
export type PayslipWeekStep = -1 | 1;

/** 「上一周 / 下一周」两个按钮占用 previousWeek / nextWeek 的位置；其余预设返回 null（与 Web 一致）。 */
export function payslipPresetStep(preset: PayslipPreset): PayslipWeekStep | null {
  return preset === "previousWeek" ? -1 : preset === "nextWeek" ? 1 : null;
}

/** 区间是否正好是一整周（周一到周日）。 */
function isWholeWeek(range: PayslipDateRange): boolean {
  return isValidIsoDate(range.from) && isValidIsoDate(range.to) && mondayOf(range.from) === range.from && addDays(range.from, 6) === range.to;
}

/**
 * 「上一周 / 下一周」按钮的目标区间（周一到周日）：
 * - 当前显示的正好是一整周时，以这一周为基准往前 / 往后一周，可以连着点、一周一周地翻；
 * - 其它区间（最近一周、最近两周、财年、自定义的非整周）以本周为基准，也就是日历上的上周 / 下周。
 */
export function stepPayslipWeek(range: PayslipDateRange, step: PayslipWeekStep, today: string): PayslipDateRange {
  const start = addDays(isWholeWeek(range) ? range.from : mondayOf(today), step * 7);
  return { from: start, to: addDays(start, 6) };
}

/** 区间起始日所在的周号，写在「上一周 / 下一周」按钮上。 */
export function payslipRangeWeek(range: PayslipDateRange): number | undefined {
  return isoWeekOf(range.from)?.week;
}

/** 目标那一周超过下周日就不能再往后翻：再往后不可能有工资单（与 Web 日期框上限一致）。 */
export function canStepPayslipWeek(target: PayslipDateRange, today: string): boolean {
  return target.to <= addDays(mondayOf(today), 13);
}

/** 区间正好等于某个预设时返回它（翻页后落在本周就高亮「本周」）；否则 null。 */
export function matchPreset(range: PayslipDateRange, today: string): PayslipPreset | null {
  return (
    PAYSLIP_PRESETS.find((preset) => {
      if (preset === "custom") return false;
      const resolved = resolvePreset(preset, today);
      return resolved.from === range.from && resolved.to === range.to;
    }) ?? null
  );
}

/** 今天所在澳洲财年的第一天（7 月 1 日）。 */
export function fiscalYearStart(today: string): string {
  const date = parseUtc(today);
  if (!date) return today;
  const year = date.getUTCMonth() + 1 >= 7 ? date.getUTCFullYear() : date.getUTCFullYear() - 1;
  return `${year}-07-01`;
}

/** 校验自定义区间：两端都要是合法日期；起止颠倒时自动对调；不合法返回 null。 */
export function normalizeCustomRange(from?: string | null, to?: string | null): PayslipDateRange | null {
  if (!isValidIsoDate(from) || !isValidIsoDate(to)) return null;
  return from <= to ? { from, to } : { from: to, to: from };
}

/** 预设 → 具体起止日（含首尾）。custom 取传入的自定义区间，缺失时退回默认筛选方式的默认预设（上周）。 */
export function resolvePreset(preset: PayslipPreset, today: string, custom?: PayslipDateRange | null): PayslipDateRange {
  switch (preset) {
    case "previousWeek":
      return { from: addDays(mondayOf(today), -7), to: addDays(mondayOf(today), -1) };
    case "currentWeek":
      return { from: mondayOf(today), to: addDays(mondayOf(today), 6) };
    case "nextWeek":
      return { from: addDays(mondayOf(today), 7), to: addDays(mondayOf(today), 13) };
    case "oneWeek":
      // 今天往前 7 天（含首尾 8 天）：把上周同一个星期几也包进来，发薪日当天工资还没跑完时周薪员工仍能看到上一期。
      return { from: addDays(today, -7), to: today };
    case "twoWeeks":
      return { from: addDays(today, -13), to: today };
    case "fiscalYear":
      return { from: fiscalYearStart(today), to: today };
    case "custom":
      if (custom) return custom;
      return resolvePreset(DEFAULT_PAYSLIP_PRESETS[DEFAULT_PAYSLIP_DATE_BASIS], today);
    case "threeMonths":
    default:
      return { from: addDays(today, -89), to: today };
  }
}

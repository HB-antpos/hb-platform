/**
 * 报表中心「按节日对比同期」的日期规则（2026-12-24 用户定）。
 * 两种规则都先找下一个节日，再平移「今年节日日期 − 去年节日日期」，得到去年离同一节日相同天数的那天：
 * - day：节日前 7 天内（含当天）严格倒数；更早的日子取离那天最近的同星期几，避免拿周六比周五。
 * - week：整周严格倒推，不调整星期几，同期始终是与本期等长的连续日期。
 * 月视图不使用本模块，仍走 periods.ts 的普通同期。
 */
export type HolidayAlignRule = "day" | "week";

export type ReportHoliday =
  | "newYear"
  | "australiaDay"
  | "valentinesDay"
  | "easter"
  | "mothersDay"
  | "fathersDay"
  | "halloween"
  | "christmas";

/** 有名字的日子：在节日之外，复活节长周末的另外三天也各有名称，提示里要写准。 */
export type ReportNamedDay = ReportHoliday | "goodFriday" | "easterSaturday" | "easterMonday";

export interface ReportDateSpan {
  startDate: string;
  endDate: string;
}

/** 开关第二行里日期后面的说明；文案键为 reports.holidayAlign.notes.<key>。 */
export interface HolidayCompareNote {
  key:
    | "lastYearHoliday"
    | "collision"
    | "sameDay"
    | "oneDayBefore"
    | "daysBefore"
    | "oneWeekBefore"
    | "weeksBefore"
    | "week";
  holiday: ReportNamedDay;
  count?: number;
}

export interface HolidayAlignment extends ReportDateSpan {
  note: HolidayCompareNote;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const STRICT_DAYS = 7;

// 日期统一换算成整数「天数编号」再加减，不受设备时区和夏令时影响。
function dayNumber(year: number, month: number, day: number) {
  return Math.round(Date.UTC(year, month - 1, day) / DAY_MS);
}

function toDayNumber(dateKey: string) {
  const [year, month, day] = dateKey.split("-").map(Number);
  return dayNumber(year, month, day);
}

function toDateKey(value: number) {
  return new Date(value * DAY_MS).toISOString().slice(0, 10);
}

/** 0 = 周日 … 6 = 周六，与 Date.getDay 一致。 */
function weekdayOf(value: number) {
  return new Date(value * DAY_MS).getUTCDay();
}

function nthSunday(year: number, month: number, nth: number) {
  const first = dayNumber(year, month, 1);
  return first + ((7 - weekdayOf(first)) % 7) + (nth - 1) * 7;
}

/** 公历复活节周日（Meeus/Jones/Butcher 算法）。 */
function easterSunday(year: number) {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return dayNumber(year, month, day);
}

function australiaDay(year: number) {
  const date = dayNumber(year, 1, 26);
  const weekday = weekdayOf(date);
  // 遇周末顺延到下周一（补假日）。
  return weekday === 6 ? date + 2 : weekday === 0 ? date + 1 : date;
}

const HOLIDAYS: readonly {
  holiday: ReportHoliday;
  dateIn: (year: number) => number;
  /** 节日过后仍算同一个节日的天数：复活节到周一才算过完。 */
  extraDays?: number;
}[] = [
  { holiday: "newYear", dateIn: (year) => dayNumber(year, 1, 1) },
  { holiday: "australiaDay", dateIn: australiaDay },
  { holiday: "valentinesDay", dateIn: (year) => dayNumber(year, 2, 14) },
  { holiday: "easter", dateIn: easterSunday, extraDays: 1 },
  { holiday: "mothersDay", dateIn: (year) => nthSunday(year, 5, 2) },
  { holiday: "fathersDay", dateIn: (year) => nthSunday(year, 9, 1) },
  { holiday: "halloween", dateIn: (year) => dayNumber(year, 10, 31) },
  { holiday: "christmas", dateIn: (year) => dayNumber(year, 12, 25) },
];

/** 从某天起（含当天）的下一个节日，以及该节日今年与去年相差的天数。 */
function findNextHoliday(value: number) {
  const year = new Date(value * DAY_MS).getUTCFullYear();
  for (const candidateYear of [year, year + 1]) {
    // HOLIDAYS 按一年内的先后排列，第一个尚未过完的就是下一个节日。
    for (const { holiday, dateIn, extraDays = 0 } of HOLIDAYS) {
      const date = dateIn(candidateYear);
      if (date + extraDays >= value) {
        return { holiday, daysUntil: date - value, shift: date - dateIn(candidateYear - 1) };
      }
    }
  }
  throw new Error(`No upcoming holiday for ${toDateKey(value)}`);
}

export function getReportNamedDay(dateKey: string): ReportNamedDay | null {
  const value = toDayNumber(dateKey);
  const year = Number(dateKey.slice(0, 4));
  const matched = HOLIDAYS.find(({ dateIn }) => dateIn(year) === value);
  if (matched) return matched.holiday;
  const offset = value - easterSunday(year);
  return offset === -2 ? "goodFriday" : offset === -1 ? "easterSaturday" : offset === 1 ? "easterMonday" : null;
}

function alignDay(dateKey: string): HolidayAlignment {
  const value = toDayNumber(dateKey);
  const { holiday, daysUntil, shift } = findNextHoliday(value);
  const strict = daysUntil <= STRICT_DAYS;
  let compare = value - shift;
  if (!strict) {
    // 挪到最近的同星期几：差值折到 -3…3 天，不会跨到另一周。
    compare += ((weekdayOf(value) - weekdayOf(compare) + 10) % 7) - 3;
  }
  const compareDate = toDateKey(compare);
  const currentName = getReportNamedDay(dateKey);
  const compareName = getReportNamedDay(compareDate);

  let note: HolidayCompareNote;
  if (compareName && compareName === currentName) {
    note = { key: "sameDay", holiday: compareName };
  } else if (compareName) {
    // 两个节日的间隔每年不同，倒推后可能碰到去年的另一个节日，必须写明。
    note = { key: "collision", holiday: compareName };
  } else if (strict) {
    note = daysUntil === 1
      ? { key: "oneDayBefore", holiday }
      : { key: "daysBefore", holiday, count: daysUntil };
  } else {
    const weeks = Math.round(daysUntil / 7);
    note = weeks === 1 ? { key: "oneWeekBefore", holiday } : { key: "weeksBefore", holiday, count: weeks };
  }
  return { startDate: compareDate, endDate: compareDate, note };
}

function alignWeek({ startDate, endDate }: ReportDateSpan): HolidayAlignment {
  const start = toDayNumber(startDate);
  // 从那一周的周一找节日，整周用同一个平移天数，不会被节日拆成两段。
  const monday = start - ((weekdayOf(start) + 6) % 7);
  const { holiday, shift } = findNextHoliday(monday);
  return {
    startDate: toDateKey(start - shift),
    endDate: toDateKey(toDayNumber(endDate) - shift),
    note: { key: "week", holiday },
  };
}

export function getHolidayAlignment(span: ReportDateSpan, rule: HolidayAlignRule): HolidayAlignment {
  return rule === "day" ? alignDay(span.startDate) : alignWeek(span);
}

/** 开关关闭时，同期那天恰好是节日也要提示，方便用户判断是否需要打开。 */
export function getPlainCompareNote(compare: ReportDateSpan): HolidayCompareNote | null {
  const holiday = compare.startDate === compare.endDate ? getReportNamedDay(compare.startDate) : null;
  return holiday ? { key: "lastYearHoliday", holiday } : null;
}

/** 每日明细里某一天对应的同期日期：后端按两段日期的起点偏移配对，这里用同一算法。 */
export function getPairedCompareDate(dateKey: string, startDate: string, compareStartDate: string) {
  return toDateKey(toDayNumber(dateKey) - toDayNumber(startDate) + toDayNumber(compareStartDate));
}

/** 本期天数（含首尾）。 */
export function getSpanDays({ startDate, endDate }: ReportDateSpan) {
  return toDayNumber(endDate) - toDayNumber(startDate) + 1;
}

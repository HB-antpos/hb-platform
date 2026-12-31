/**
 * 门店当地时间与 UTC 毫秒的互换（纯逻辑）。
 *
 * 不用平板自己的时区：昆士兰的店和悉尼夏令时差 1 小时，平板时区设错时也要显示对的取货时间。
 */

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

const WEEKDAYS_EN = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const MONTHS_EN = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
] as const;
const WEEKDAYS_ZH = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;

export type BalloonBookingLocale = "en" | "zh";

export type StoreLocalTime = Readonly<{
  year: number;
  /** 1–12。 */
  month: number;
  day: number;
  hour: number;
  minute: number;
}>;

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    const options: Intl.DateTimeFormatOptions = {
      calendar: "gregory",
      day: "2-digit",
      hour: "2-digit",
      hourCycle: "h23",
      minute: "2-digit",
      month: "2-digit",
      numberingSystem: "latn",
      year: "numeric",
    };
    // 认不出的时区按平板自己的时区显示：不能因为一条坏数据让整个收银界面打不开。
    formatter = isSupportedTimeZone(timeZone)
      ? new Intl.DateTimeFormat("en-CA", { ...options, timeZone })
      : new Intl.DateTimeFormat("en-CA", options);
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

export function isSupportedTimeZone(timeZone: string): boolean {
  if (!timeZone) return false;
  try {
    new Intl.DateTimeFormat("en-AU", { timeZone }).format(0);
    return true;
  } catch {
    return false;
  }
}

export function toStoreLocal(timeMs: number, timeZone: string): StoreLocalTime {
  const values = new Map(
    formatterFor(timeZone)
      .formatToParts(new Date(timeMs))
      .map((part) => [part.type, Number(part.value)]),
  );
  const read = (type: Intl.DateTimeFormatPartTypes) => values.get(type) ?? 0;
  return {
    year: read("year"),
    month: read("month"),
    day: read("day"),
    // 个别系统在 h23 下仍把午夜写成 24。
    hour: read("hour") % 24,
    minute: read("minute"),
  };
}

/** 当地时间换成 UTC 毫秒；夏令时跳过的那一小时里没有这个时刻，返回 null。 */
export function storeLocalToMs(
  local: StoreLocalTime,
  timeZone: string,
): number | null {
  const wall = Date.UTC(
    local.year, local.month - 1, local.day, local.hour, local.minute,
  );
  // 先按「当地时间就是 UTC」猜，再按那一刻的时差修正；跨夏令时边界时第二次才准。
  let guess = wall;
  for (let round = 0; round < 3; round += 1) {
    const difference = wall - wallClock(guess, timeZone);
    if (difference === 0) return guess;
    guess += difference;
  }
  return wallClock(guess, timeZone) === wall ? guess : null;
}

function wallClock(timeMs: number, timeZone: string): number {
  const local = toStoreLocal(timeMs, timeZone);
  return Date.UTC(
    local.year, local.month - 1, local.day, local.hour, local.minute,
  );
}

/** 日期键 yyyy-MM-dd（门店当地）。 */
export function dateKeyOf(timeMs: number, timeZone: string): string {
  const { day, month, year } = toStoreLocal(timeMs, timeZone);
  return formatDateKey(year, month, day);
}

function formatDateKey(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function parseDateKey(
  dateKey: string,
): Readonly<{ year: number; month: number; day: number }> {
  const [year = 0, month = 1, day = 1] = dateKey.split("-").map(Number);
  return { year, month, day };
}

/** 日期键往后推几天；只在日历上加，不受夏令时影响。 */
export function addDays(dateKey: string, days: number): string {
  const { day, month, year } = parseDateKey(dateKey);
  const next = new Date(Date.UTC(year, month - 1, day) + days * DAY_MS);
  return formatDateKey(
    next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(),
  );
}

function weekdayOf(dateKey: string): number {
  const { day, month, year } = parseDateKey(dateKey);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

export function weekdayLabel(
  dateKey: string,
  locale: BalloonBookingLocale,
): string {
  const weekday = weekdayOf(dateKey);
  return (locale === "zh" ? WEEKDAYS_ZH : WEEKDAYS_EN)[weekday] ?? "";
}

/** 日期格上的「1月2日」/「2 Jan」。 */
export function monthDayLabel(
  dateKey: string,
  locale: BalloonBookingLocale,
): string {
  const { day, month } = parseDateKey(dateKey);
  return locale === "zh"
    ? `${month}月${day}日`
    : `${day} ${MONTHS_EN[month - 1] ?? ""}`;
}

/** 3:30 PM。中英文界面同一种写法，和收银小票一致。 */
export function formatClock(timeMs: number, timeZone: string): string {
  const { hour, minute } = toStoreLocal(timeMs, timeZone);
  return `${hour % 12 === 0 ? 12 : hour % 12}:${String(minute).padStart(2, "0")} ${hour < 12 ? "AM" : "PM"}`;
}

/** 今天 / 明天 / 周六 1月2日。 */
export function formatDay(
  timeMs: number,
  nowMs: number,
  timeZone: string,
  locale: BalloonBookingLocale,
): string {
  const dateKey = dateKeyOf(timeMs, timeZone);
  const today = dateKeyOf(nowMs, timeZone);
  if (dateKey === today) return locale === "zh" ? "今天" : "Today";
  if (dateKey === addDays(today, 1)) return locale === "zh" ? "明天" : "Tomorrow";
  return `${weekdayLabel(dateKey, locale)} ${monthDayLabel(dateKey, locale)}`;
}

/** 今天 3:30 PM。 */
export function formatDayClock(
  timeMs: number,
  nowMs: number,
  timeZone: string,
  locale: BalloonBookingLocale,
): string {
  return `${formatDay(timeMs, nowMs, timeZone, locale)} ${formatClock(timeMs, timeZone)}`;
}

/** 登记时间用：12月31日 10:44 AM / 31 Dec 10:44 AM。 */
export function formatDateClock(
  timeMs: number,
  timeZone: string,
  locale: BalloonBookingLocale,
): string {
  return `${monthDayLabel(dateKeyOf(timeMs, timeZone), locale)} ${formatClock(timeMs, timeZone)}`;
}

/** 打印用的英文日期：Sat 2 Jan 2027。 */
export function formatSlipDate(timeMs: number, timeZone: string): string {
  const dateKey = dateKeyOf(timeMs, timeZone);
  return `${weekdayLabel(dateKey, "en")} ${monthDayLabel(dateKey, "en")} ${parseDateKey(dateKey).year}`;
}

/** 相差多久：向上取整到分钟，「还有 1 小时」不会在 59 分 58 秒时变成 59 分钟。 */
export function minutesUntil(targetMs: number, nowMs: number): number {
  return Math.ceil((targetMs - nowMs) / MINUTE_MS);
}

/** 3 小时 33 分 / 3 h 33 min；整小时不写分钟。minutes 取绝对值。 */
export function formatDuration(
  minutes: number,
  locale: BalloonBookingLocale,
): string {
  const total = Math.abs(Math.trunc(minutes));
  const days = Math.floor(total / 1440);
  const hours = Math.floor((total % 1440) / 60);
  const rest = total % 60;
  const zh = locale === "zh";
  if (days > 0) {
    const dayText = zh ? `${days} 天` : `${days} ${days === 1 ? "day" : "days"}`;
    return hours > 0 ? `${dayText} ${hours} ${zh ? "小时" : "h"}` : dayText;
  }
  if (hours === 0) return zh ? `${rest} 分钟` : `${rest} min`;
  const hourText = zh ? `${hours} 小时` : `${hours} h`;
  return rest === 0 ? hourText : `${hourText} ${rest} ${zh ? "分" : "min"}`;
}

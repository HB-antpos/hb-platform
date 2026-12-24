import { dailyCloseShortCode } from "@hb/pos-receipt-core/features/receipts/daily-close-receipt";

import { dailyCloseText, type DailyCloseLocale } from "./daily-close-copy";

import type {
  AudCashDenominationCents,
  DailyCloseArchive,
  DailyCloseTenderMethod,
} from "@/core/contracts";
import { formatStatusClock } from "@/ui/shell/status-clock-format";

export function tenderName(
  method: DailyCloseTenderMethod,
  locale: DailyCloseLocale,
): string {
  return dailyCloseText(locale, `method.${method}`);
}

export function denominationLabel(value: AudCashDenominationCents): string {
  return value >= 100 ? `$${value / 100}` : `${value}c`;
}

export function money(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const value = Math.abs(cents);
  return `${sign}$${Math.floor(value / 100)}.${String(value % 100).padStart(
    2,
    "0",
  )}`;
}

export function signedMoney(cents: number): string {
  return cents > 0 ? `+${money(cents)}` : money(cents);
}

/** 长短款文字：「短款 -$2.25」「长款 +$10.00」「已平」，与小票和 Web 后台同一套叫法。 */
export function varianceText(locale: DailyCloseLocale, cents: number): string {
  return cents === 0
    ? dailyCloseText(locale, "variance.balanced")
    : `${varianceLabel(locale, cents)} ${signedMoney(cents)}`;
}

/** 大数字上方的标签：短款 / 长款；没有差额时写「差额」。 */
export function varianceLabel(locale: DailyCloseLocale, cents: number): string {
  if (cents === 0) return dailyCloseText(locale, "count.varianceLabel");
  return dailyCloseText(
    locale,
    cents < 0 ? "variance.short" : "variance.over",
  );
}

/** 单号：与小票、WPF、Web 后台一致的 8 位短码；不是标准编号时取前 8 位。 */
export function closeCode(closeId: string): string {
  return dailyCloseShortCode(closeId) ?? closeId.slice(0, 8).toUpperCase();
}

/** 营业日的完整写法：中文「12月24日 周四」，英文「Thu 24 Dec」。 */
export function businessDateTitle(
  businessDate: string,
  locale: DailyCloseLocale,
): string {
  return formatStatusClock(noonOf(businessDate), locale).date;
}

/** 列表里的短写法：日期和星期分开，方便用不同字重。 */
export function businessDateParts(
  businessDate: string,
  locale: DailyCloseLocale,
): Readonly<{ day: string; weekday: string }> {
  const parts = businessDateTitle(businessDate, locale).split(" ");
  return locale === "zh"
    ? { day: businessDate.slice(5), weekday: parts[1] ?? "" }
    : { day: parts.slice(1).join(" "), weekday: parts[0] ?? "" };
}

/**
 * 保存时间，按平板本地时区、24 小时制，和顶栏时钟、小票一致。
 * 保存日不是营业日（隔天补做）时带上日期，否则看起来像当天保存的。
 */
export function savedTimeText(
  archive: Pick<DailyCloseArchive, "businessDate" | "savedAtIso">,
  locale: DailyCloseLocale,
): string {
  const saved = new Date(archive.savedAtIso);
  if (Number.isNaN(saved.getTime())) return "—";
  const { time } = formatStatusClock(saved, locale);
  const savedDate = localDateKey(saved);
  return savedDate === archive.businessDate
    ? time
    : dailyCloseText(locale, "saved.otherDay", {
        date: businessDateParts(savedDate, locale).day,
        time,
      });
}

/** 取当天正午，避免夏令时切换把日期推到前后一天。 */
function noonOf(businessDate: string): Date {
  const [year = 0, month = 1, day = 1] = businessDate.split("-").map(Number);
  return new Date(year, month - 1, day, 12);
}

function localDateKey(date: Date): string {
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

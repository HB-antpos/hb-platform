import type { BalloonBookingText } from "../balloon-booking-copy";
import {
  formatDuration,
  minutesUntil,
  type BalloonBookingLocale,
} from "../balloon-booking-time";
import type { BalloonBookingItem } from "../balloon-booking-types";

/** 「还有 1 小时」「现在取货」「已过 10 分钟」。 */
export function pickupState(
  pickupAtMs: number,
  nowMs: number,
  locale: BalloonBookingLocale,
  t: BalloonBookingText,
): Readonly<{ label: string; overdue: boolean }> {
  const minutes = minutesUntil(pickupAtMs, nowMs);
  if (minutes === 0) return { label: t("time.now"), overdue: false };
  const duration = formatDuration(minutes, locale);
  return minutes > 0
    ? { label: t("time.left", { duration }), overdue: false }
    : { label: t("time.late", { duration }), overdue: true };
}

/** 「86CM NUMBER FOIL ×2、3 LATEX BOUQUET ×2」。 */
export function itemSummary(
  items: readonly BalloonBookingItem[],
  locale: BalloonBookingLocale,
): string {
  return items
    .map((item) => `${item.name} ×${item.quantity}`)
    .join(locale === "zh" ? "、" : ", ");
}

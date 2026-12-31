import {
  BALLOON_BOOKING_MAX_OVERDUE_SNOOZE_MS,
  type BalloonBooking,
} from "./balloon-booking-types";

const MINUTE_MS = 60_000;

/** 取货前 2 小时、1 小时、30 分钟各提醒一次。 */
const REMINDER_LEADS_MS = [120, 60, 30].map((minutes) => minutes * MINUTE_MS);
/** 离取货不到 35 分钟才登记的：改为提前 15 分钟提醒一次，否则刚打完单就会弹。 */
const SHORT_NOTICE_MS = 35 * MINUTE_MS;
const SHORT_NOTICE_LEADS_MS = [15 * MINUTE_MS];

type ReminderSource = Pick<
  BalloonBooking,
  "pickupAtMs" | "scheduledAtMs" | "snoozedUntilMs" | "status"
>;

/**
 * 这个预定要在哪些时刻提醒（从早到晚）。
 * - 登记（或改时间）时已经错过的几次跳过；
 * - 延后过的：延后到的那一刻算一次提醒，它之前的都跳过。
 */
export function balloonBookingReminderTimes(
  booking: ReminderSource,
): readonly number[] {
  if (booking.status !== "Pending") return [];
  const leads =
    booking.pickupAtMs - booking.scheduledAtMs < SHORT_NOTICE_MS
      ? SHORT_NOTICE_LEADS_MS
      : REMINDER_LEADS_MS;
  const planned = leads
    .map((lead) => booking.pickupAtMs - lead)
    .filter((time) => time > booking.scheduledAtMs);
  const snoozed = booking.snoozedUntilMs;
  return snoozed === null
    ? planned
    : [snoozed, ...planned.filter((time) => time > snoozed)];
}

/** 已经到点的最近一次提醒；null = 还没到。没人处理就一直算到点。 */
export function currentBalloonBookingReminder(
  booking: ReminderSource,
  nowMs: number,
): number | null {
  // 平板刚开机或刚联网时只补最近一次，不会连弹三个。
  return (
    balloonBookingReminderTimes(booking)
      .filter((time) => time <= nowMs)
      .at(-1) ?? null
  );
}

/**
 * 「延后」里的「下一次提醒」是几点：下一个还没到的提醒，没有了就是取货时间。
 * 已经过了取货时间就没有下一次，返回 null。
 */
export function nextBalloonBookingReminder(
  booking: ReminderSource,
  nowMs: number,
): number | null {
  const next = balloonBookingReminderTimes(booking).find((time) => time > nowMs);
  if (next !== undefined) return next;
  return booking.pickupAtMs > nowMs ? booking.pickupAtMs : null;
}

export const BALLOON_BOOKING_SNOOZE_MINUTES = [5, 10, 15, 30] as const;

/** 延后到这一刻行不行：取货前不能延过取货时间；过点后一次最多 30 分钟。与服务端同一口径。 */
export function canSnoozeUntil(
  booking: Pick<BalloonBooking, "pickupAtMs">,
  untilMs: number,
  nowMs: number,
): boolean {
  if (untilMs <= nowMs) return false;
  return nowMs < booking.pickupAtMs
    ? untilMs <= booking.pickupAtMs
    : untilMs <= nowMs + BALLOON_BOOKING_MAX_OVERDUE_SNOOZE_MS;
}

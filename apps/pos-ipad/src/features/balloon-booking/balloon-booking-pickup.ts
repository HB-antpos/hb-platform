import {
  addDays,
  dateKeyOf,
  parseDateKey,
  storeLocalToMs,
  toStoreLocal,
} from "./balloon-booking-time";
import {
  BALLOON_BOOKING_MAX_LEAD_MS,
  BALLOON_BOOKING_MIN_LEAD_MS,
} from "./balloon-booking-types";

const MINUTE_MS = 60_000;

/** 小时格从 7 AM 到 10 PM。系统里没有各店营业时间，所以不按营业时间限制。 */
export const PICKUP_HOURS: readonly number[] = Array.from(
  { length: 16 },
  (_, index) => index + 7,
);
/** 分钟格每 5 分一格；其他分钟用「其他」直接输入。 */
export const PICKUP_MINUTES: readonly number[] = Array.from(
  { length: 12 },
  (_, index) => index * 5,
);
export const PICKUP_ADJUST_MINUTES = 10;
/** 今天加后面 14 天。 */
const PICKUP_DAYS = 15;

/** 选到一半的取货时间：日期先有默认值，点和分选了才有。 */
export type PickupSelection = Readonly<{
  dateKey: string;
  hour: number | null;
  minute: number | null;
}>;

/** 现在能选的最早、最晚时刻（都落在整分上）。 */
export function pickupWindow(
  nowMs: number,
): Readonly<{ earliestMs: number; latestMs: number }> {
  return {
    earliestMs:
      Math.ceil((nowMs + BALLOON_BOOKING_MIN_LEAD_MS) / MINUTE_MS) * MINUTE_MS,
    latestMs:
      Math.floor((nowMs + BALLOON_BOOKING_MAX_LEAD_MS) / MINUTE_MS) * MINUTE_MS,
  };
}

export function isPickupAllowed(pickupAtMs: number, nowMs: number): boolean {
  const { earliestMs, latestMs } = pickupWindow(nowMs);
  return pickupAtMs >= earliestMs && pickupAtMs <= latestMs;
}

/** 服务端给填表时间放宽 5 分钟；本机留 1 分钟余量，免得点了确认又被退回来。 */
const PICKUP_SUBMIT_GRACE_MS = 4 * MINUTE_MS;

/** 点「确认」时再核一次：选好以后填姓名电话又过了几分钟，仍然算数。 */
export function isPickupSubmittable(pickupAtMs: number, nowMs: number): boolean {
  const { earliestMs, latestMs } = pickupWindow(nowMs);
  return (
    pickupAtMs >= earliestMs - PICKUP_SUBMIT_GRACE_MS && pickupAtMs <= latestMs
  );
}

export function pickupDateKeys(
  nowMs: number,
  timeZone: string,
): readonly string[] {
  const today = dateKeyOf(nowMs, timeZone);
  return Array.from({ length: PICKUP_DAYS }, (_, index) => addDays(today, index));
}

/** 一开始停在今天；今天已经没有能选的钟点了（例如晚上 10 点半）就停在明天。 */
export function initialPickupSelection(
  nowMs: number,
  timeZone: string,
): PickupSelection {
  const dateKey =
    pickupDateKeys(nowMs, timeZone).find((key) =>
      isPickupDateEnabled(key, nowMs, timeZone),
    ) ?? dateKeyOf(nowMs, timeZone);
  return { dateKey, hour: null, minute: null };
}

export function selectionOf(
  pickupAtMs: number,
  timeZone: string,
): PickupSelection {
  const { hour, minute } = toStoreLocal(pickupAtMs, timeZone);
  return { dateKey: dateKeyOf(pickupAtMs, timeZone), hour, minute };
}

/** 选全了才有时刻；夏令时跳过的钟点也没有。 */
export function selectionToMs(
  selection: PickupSelection,
  timeZone: string,
): number | null {
  return selection.hour === null || selection.minute === null
    ? null
    : toMs(selection.dateKey, selection.hour, selection.minute, timeZone);
}

function toMs(
  dateKey: string,
  hour: number,
  minute: number,
  timeZone: string,
): number | null {
  return storeLocalToMs({ ...parseDateKey(dateKey), hour, minute }, timeZone);
}

export function isPickupMinuteEnabled(
  selection: PickupSelection,
  minute: number,
  nowMs: number,
  timeZone: string,
): boolean {
  if (selection.hour === null) return false;
  const time = toMs(selection.dateKey, selection.hour, minute, timeZone);
  return time !== null && isPickupAllowed(time, nowMs);
}

/** 这个钟点里只要有一分钟能选就是亮的。 */
export function isPickupHourEnabled(
  dateKey: string,
  hour: number,
  nowMs: number,
  timeZone: string,
): boolean {
  const start = toMs(dateKey, hour, 0, timeZone);
  if (start === null) return false;
  const { earliestMs, latestMs } = pickupWindow(nowMs);
  return start <= latestMs && start + 59 * MINUTE_MS >= earliestMs;
}

export function isPickupDateEnabled(
  dateKey: string,
  nowMs: number,
  timeZone: string,
): boolean {
  return PICKUP_HOURS.some((hour) =>
    isPickupHourEnabled(dateKey, hour, nowMs, timeZone),
  );
}

/** 换日期：已经选好的钟点不变，在新的一天里不能选时才清掉重选。 */
export function withPickupDate(
  selection: PickupSelection,
  dateKey: string,
  nowMs: number,
  timeZone: string,
): PickupSelection {
  if (selection.hour === null) return { ...selection, dateKey };
  return isPickupHourEnabled(dateKey, selection.hour, nowMs, timeZone)
    ? withPickupHour({ ...selection, dateKey }, selection.hour, nowMs, timeZone)
    : { dateKey, hour: null, minute: null };
}

/** 换钟点：分钟能留就留；不能留或还没选，取 5 分一格里最早能选的，一格都不行才取最早能选的那一分钟。 */
export function withPickupHour(
  selection: PickupSelection,
  hour: number,
  nowMs: number,
  timeZone: string,
): PickupSelection {
  const next = { ...selection, hour };
  const enabled = (minute: number) =>
    isPickupMinuteEnabled(next, minute, nowMs, timeZone);
  if (selection.minute !== null && enabled(selection.minute)) return next;
  const minute = [
    ...PICKUP_MINUTES,
    ...Array.from({ length: 60 }, (_, index) => index),
  ].find(enabled);
  return { ...next, minute: minute ?? null };
}

/** −10 分 / +10 分：可以跨小时、跨天；超出范围返回 null，按钮变灰。 */
export function shiftPickup(
  selection: PickupSelection,
  minutes: number,
  nowMs: number,
  timeZone: string,
): PickupSelection | null {
  const current = selectionToMs(selection, timeZone);
  if (current === null) return null;
  const next = current + minutes * MINUTE_MS;
  return isPickupAllowed(next, nowMs) ? selectionOf(next, timeZone) : null;
}

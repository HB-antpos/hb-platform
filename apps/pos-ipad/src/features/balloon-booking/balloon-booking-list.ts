import { normalizePhone } from "./balloon-booking-form";
import { dateKeyOf } from "./balloon-booking-time";
import type {
  BalloonBooking,
  BalloonBookingRecord,
  BalloonBookingStatus,
} from "./balloon-booking-types";

/** 电话至少输 3 位数字才拿去配，免得什么都匹配上；与服务端同一口径。 */
const MIN_PHONE_DIGITS = 3;

/**
 * 列表显示哪些：以服务器查到的为准，叠上本机更新的。
 * - 本机还没传上去的操作、比查询结果更新的版本：用本机的，刚点完「已充好」不会又冒出来；
 * - 断网（server 为 null）：只有本机存着的。
 */
export function mergeBalloonBookingList(
  server: readonly BalloonBooking[] | null,
  records: readonly BalloonBookingRecord[],
  query: Readonly<{ status: BalloonBookingStatus; keyword: string }>,
): readonly BalloonBookingRecord[] {
  const merged = new Map<string, BalloonBookingRecord>(
    (server ?? []).map((booking) => [
      booking.bookingGuid,
      { booking, sync: "synced" },
    ]),
  );
  for (const record of records) {
    const { bookingGuid, revision } = record.booking;
    const fromServer = merged.get(bookingGuid)?.booking;
    const localIsNewer =
      record.sync !== "synced" ||
      (fromServer ? revision > fromServer.revision : server === null);
    if (!localIsNewer) continue;
    if (matchesKeyword(record.booking, query.keyword)) {
      merged.set(bookingGuid, record);
    } else {
      merged.delete(bookingGuid);
    }
  }
  const direction = query.status === "Pending" ? 1 : -1;
  return [...merged.values()]
    .filter(({ booking }) => booking.status === query.status)
    .sort(
      (left, right) =>
        direction * (left.booking.pickupAtMs - right.booking.pickupAtMs),
    );
}

function matchesKeyword(booking: BalloonBooking, value: string): boolean {
  const keyword = value.trim().toLowerCase();
  if (!keyword) return true;
  const digits = normalizePhone(keyword);
  return (
    booking.customerName.toLowerCase().includes(keyword) ||
    booking.orderNo.toLowerCase().includes(keyword) ||
    (digits.length >= MIN_PHONE_DIGITS &&
      /^\d+$/u.test(digits) &&
      booking.customerPhone.includes(digits))
  );
}

export type BalloonBookingDayGroup = "earlier" | "today" | "later";

/** 待充气的按「以前没处理的 / 今天 / 以后」分组；传入的已经按取货时间排好。 */
export function groupBalloonBookingsByDay(
  records: readonly BalloonBookingRecord[],
  nowMs: number,
  timeZone: string,
): readonly Readonly<{
  group: BalloonBookingDayGroup;
  records: readonly BalloonBookingRecord[];
}>[] {
  const today = dateKeyOf(nowMs, timeZone);
  const groupOf = (record: BalloonBookingRecord): BalloonBookingDayGroup => {
    const day = dateKeyOf(record.booking.pickupAtMs, timeZone);
    return day === today ? "today" : day < today ? "earlier" : "later";
  };
  return (["earlier", "today", "later"] as const)
    .map((group) => ({
      group,
      records: records.filter((record) => groupOf(record) === group),
    }))
    .filter((section) => section.records.length > 0);
}

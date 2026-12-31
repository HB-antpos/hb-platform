import type { BalloonBookingText } from "../balloon-booking-copy";
import type { BalloonBookingLocale } from "../balloon-booking-time";
import type { BalloonBookingRecord } from "../balloon-booking-types";

import { pickupState } from "./balloon-booking-format";

import { PosPill } from "@/ui/controls/pos-pill";

/** 2 小时以内开始提醒，列表里也从这时起标黄。 */
const SOON_MS = 2 * 60 * 60_000;

/** 列表和明细共用的状态标签。没传上去的优先说明；还早的不加标签。 */
export function BalloonBookingStatePill({
  locale,
  nowMs,
  record,
  t,
}: Readonly<{
  locale: BalloonBookingLocale;
  nowMs: number;
  record: BalloonBookingRecord;
  t: BalloonBookingText;
}>) {
  const { booking, sync } = record;
  if (sync !== "synced") {
    return (
      <PosPill
        label={t(sync === "rejected" ? "list.rejected" : "list.unsynced")}
        tone={sync === "rejected" ? "danger" : "warning"}
      />
    );
  }
  if (booking.status !== "Pending") {
    return (
      <PosPill
        label={t(booking.status === "Completed" ? "list.completed" : "list.cancelled")}
        tone={booking.status === "Completed" ? "good" : "neutral"}
      />
    );
  }
  if (booking.pickupAtMs - nowMs > SOON_MS) return null;
  const { label, overdue } = pickupState(booking.pickupAtMs, nowMs, locale, t);
  return <PosPill label={label} tone={overdue ? "danger" : "warning"} />;
}

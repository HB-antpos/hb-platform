import { useCallback, useEffect, useState, useSyncExternalStore } from "react";

import type { BalloonBookingRuntimeService } from "../balloon-booking-runtime";
import { formatDayClock, type BalloonBookingLocale } from "../balloon-booking-time";
import type { BalloonBooking } from "../balloon-booking-types";

import {
  useBalloonBookingEnabled,
  useBalloonBookingText,
} from "./use-balloon-booking";

import { reportSwallowedError } from "@/core/logging/swallowed-error-log";
import type { ReturnPresenter } from "@/features/returns";

const NEVER = () => () => undefined;

/**
 * 退货页上的一句提醒：查到的那张单还有没充的预定。只提醒，不拦退货；没有时返回 null。
 * 退货页只给出订单号末 8 位（完整编号不出退货流程），所以按这 8 位找预定。
 */
export function useReturnBalloonBookingNotice({
  locale,
  presenter,
  service,
}: Readonly<{
  locale: BalloonBookingLocale;
  presenter: Pick<ReturnPresenter, "getState" | "subscribe"> | null;
  service: BalloonBookingRuntimeService | null | undefined;
}>): string | null {
  const t = useBalloonBookingText(locale);
  const enabled = useBalloonBookingEnabled(service);
  // 没有这项服务，或总部没开，就完全不碰退货流程。
  const source = enabled ? presenter : null;
  const readOrder = useCallback(
    () => source?.getState().orderSummary ?? null,
    [source],
  );
  const orderCode =
    useSyncExternalStore(source?.subscribe ?? NEVER, readOrder, readOrder)
      ?.replace(/^#/, "") ?? null;
  const [found, setFound] = useState<BalloonBooking | null>(null);
  // 在别处取消、改了时间，这句话要跟着变。
  const [, setRevision] = useState(0);
  useEffect(
    () => service?.subscribe(() => setRevision((current) => current + 1)),
    [service],
  );

  useEffect(() => {
    setFound(null);
    if (!service || orderCode === null) return undefined;
    // 本机只有过点的和 48 小时内的，更远的要问服务器。
    if (knownBookings(service, orderCode).some(isPending)) return undefined;
    let cancelled = false;
    service.search({ keyword: orderCode, status: "Pending" }).then(
      ({ bookings }) => {
        if (!cancelled) {
          setFound(bookings.find((booking) => isOfOrder(booking, orderCode)) ?? null);
        }
      },
      (error: unknown) => {
        // 断网时查不到就不提醒，不影响退货。
        reportSwallowedError({
          area: "balloon-booking",
          action: "find-return-booking",
          error,
        });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [orderCode, service]);

  if (!service || orderCode === null) return null;
  const known = knownBookings(service, orderCode);
  // 本机有记录的以本机为准：刚取消、还没传上去的，服务器仍当它待充气。
  const pending =
    known.find(isPending) ??
    (found &&
    isOfOrder(found, orderCode) &&
    !known.some(({ bookingGuid }) => bookingGuid === found.bookingGuid)
      ? found
      : null);
  return pending
    ? t("return.notice", {
        name: pending.customerName,
        pickup: formatDayClock(
          pending.pickupAtMs, service.serverNow(), pending.timeZoneId, locale,
        ),
      })
    : null;
}

function knownBookings(
  service: BalloonBookingRuntimeService,
  orderCode: string,
): readonly BalloonBooking[] {
  return service
    .getSnapshot()
    .records.map(({ booking }) => booking)
    .filter((booking) => isOfOrder(booking, orderCode));
}

function isOfOrder(booking: BalloonBooking, orderCode: string): boolean {
  return booking.orderGuid.slice(-8).toUpperCase() === orderCode;
}

function isPending(booking: BalloonBooking): boolean {
  return booking.status === "Pending";
}

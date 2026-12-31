import { useEffect, useState } from "react";

import {
  inflationQuantity,
  type BalloonBookingRuntimeService,
} from "../balloon-booking-runtime";
import { formatDayClock, type BalloonBookingLocale } from "../balloon-booking-time";

import {
  useBalloonBookingEnabled,
  useBalloonBookingText,
} from "./use-balloon-booking";

import { reportSwallowedError } from "@/core/logging/swallowed-error-log";
import type { PaymentBalloonBookingControl } from "@/features/payments/ui/payment-complete-card";

/**
 * 「支付完成」卡片上的充气预定按钮。
 * 只有开关打开、刚收完的是普通订单、并且这一单里有充气商品清单上的商品才出现。
 */
export function useCompletedSaleBalloonBooking({
  locale,
  onBook,
  onView,
  orderGuid,
  service,
}: Readonly<{
  locale: BalloonBookingLocale;
  onBook(orderGuid: string): void;
  onView(bookingGuid: string): void;
  /** 刚收完的那一单；没有、或是分期付款时传 null。 */
  orderGuid: string | null;
  service: BalloonBookingRuntimeService | null | undefined;
}>): PaymentBalloonBookingControl | null {
  const t = useBalloonBookingText(locale);
  const enabled = useBalloonBookingEnabled(service);
  const [found, setFound] = useState<Readonly<{
    orderGuid: string;
    quantity: number;
  }> | null>(null);
  // 登记完回到收银页，或别的收银机登记了，文字和按钮要跟着换。
  const [, setRevision] = useState(0);
  useEffect(
    () => service?.subscribe(() => setRevision((current) => current + 1)),
    [service],
  );

  useEffect(() => {
    if (!service || !enabled || orderGuid === null) return undefined;
    let cancelled = false;
    service.loadOrder(orderGuid).then(
      (order) => {
        if (cancelled) return;
        const quantity = inflationQuantity(
          (order?.items ?? []).filter((item) =>
            service.isInflationItem(item.productCode),
          ),
        );
        setFound(quantity > 0 ? { orderGuid, quantity } : null);
      },
      (error: unknown) => {
        // 读不到订单就不出按钮，不影响收款；仍可从「充气预定」里扫小票登记。
        reportSwallowedError({
          area: "balloon-booking",
          action: "load-completed-order",
          error,
          context: { orderGuid },
        });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [enabled, orderGuid, service]);

  if (!service || !enabled || orderGuid === null || found?.orderGuid !== orderGuid) {
    return null;
  }
  const booking = service.findByOrder(orderGuid)?.booking;
  return booking
    ? {
        booked: true,
        label: t("entry.view"),
        message: t("entry.booked", {
          name: booking.customerName,
          pickup: formatDayClock(
            booking.pickupAtMs, service.serverNow(), booking.timeZoneId, locale,
          ),
        }),
        onPress: () => onView(booking.bookingGuid),
      }
    : {
        booked: false,
        label: t("entry.book"),
        message: t("entry.question", { count: found.quantity }),
        onPress: () => onBook(orderGuid),
      };
}

import { type Href, useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useState } from "react";

import { reportSwallowedError } from "@/core/logging/swallowed-error-log";
import type { BalloonBookingOrder } from "@/features/balloon-booking/balloon-booking-types";
import { BalloonBookingOrderPickerScreen } from "@/features/balloon-booking/ui/balloon-booking-order-picker-screen";
import { BalloonBookingRegisterScreen } from "@/features/balloon-booking/ui/balloon-booking-register-screen";
import {
  BalloonBookingRoute,
  type BalloonBookingRouteContext,
} from "@/features/balloon-booking/ui/balloon-booking-route";
import { useBalloonBookingLocale } from "@/features/balloon-booking/ui/use-balloon-booking";
import { PosRouteLoadingScreen } from "@/ui/screens/pos-route-loading-screen";

/**
 * 新建充气预定。
 * 带 orderGuid：从「支付完成」卡片进来，直接填；不带：先扫小票或选一张今天的订单。
 */
export default function BalloonBookingNewRoute() {
  return (
    <BalloonBookingRoute render={(context) => <NewBooking {...context} />} />
  );
}

function NewBooking({
  cashierName,
  goBack,
  service,
}: BalloonBookingRouteContext) {
  const router = useRouter();
  const locale = useBalloonBookingLocale();
  const { orderGuid } = useLocalSearchParams<{ orderGuid?: string }>();
  const [order, setOrder] = useState<BalloonBookingOrder | null>(null);
  const [loading, setLoading] = useState(Boolean(orderGuid));

  useEffect(() => {
    if (!orderGuid) return undefined;
    let cancelled = false;
    // 读不到这张单时退回选订单那一页，仍然可以扫小票。
    const settle = (next: BalloonBookingOrder | null) => {
      if (cancelled) return;
      setOrder(next);
      setLoading(false);
    };
    service.loadOrder(orderGuid).then(settle, (error: unknown) => {
      reportSwallowedError({ area: "balloon-booking", action: "load-order", error });
      settle(null);
    });
    return () => {
      cancelled = true;
    };
  }, [orderGuid, service]);

  if (loading) return <PosRouteLoadingScreen active="none" />;
  if (!order) {
    return (
      <BalloonBookingOrderPickerScreen
        locale={locale}
        onBack={goBack}
        onPick={setOrder}
        service={service}
      />
    );
  }
  return (
    <BalloonBookingRegisterScreen
      cashierName={cashierName}
      // 换了一张单就从头填。
      key={order.orderGuid}
      locale={locale}
      onBack={() => (orderGuid ? goBack() : setOrder(null))}
      onDone={(booking) => {
        // 从付款完成进来的回到那张卡片；从列表进来的回列表，并选中刚登记的这条。
        if (orderGuid) goBack();
        else {
          router.dismissTo({
            params: { bookingGuid: booking.bookingGuid },
            pathname: "/balloon-bookings",
          } as unknown as Href);
        }
      }}
      order={order}
      service={service}
    />
  );
}

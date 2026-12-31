import { type Href, useLocalSearchParams, useRouter } from "expo-router";

import { BalloonBookingListScreen } from "@/features/balloon-booking/ui/balloon-booking-list-screen";
import {
  BalloonBookingRoute,
  type BalloonBookingRouteContext,
} from "@/features/balloon-booking/ui/balloon-booking-route";
import { useBalloonBookingLocale } from "@/features/balloon-booking/ui/use-balloon-booking";

/** 充气预定列表：从特殊商品页页头、或「支付完成」卡片的「查看预定」进来。 */
export default function BalloonBookingsRoute() {
  return (
    <BalloonBookingRoute render={(context) => <BookingList {...context} />} />
  );
}

function BookingList({ goBack, service }: BalloonBookingRouteContext) {
  const router = useRouter();
  const locale = useBalloonBookingLocale();
  const { bookingGuid } = useLocalSearchParams<{ bookingGuid?: string }>();
  return (
    <BalloonBookingListScreen
      initialBookingGuid={bookingGuid ?? null}
      // 新建完带着新预定回来时重新挂载，选中它。
      key={bookingGuid ?? "all"}
      locale={locale}
      onBack={goBack}
      onNew={() => router.push("/balloon-booking-new" as Href)}
      service={service}
    />
  );
}

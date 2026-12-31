import { Redirect, type Href, useFocusEffect, useRouter } from "expo-router";
import { useCallback, useRef, type ReactElement } from "react";

import type { BalloonBookingRuntimeService } from "../balloon-booking-runtime";

import { useBalloonBookingEnabled } from "./use-balloon-booking";

import { usePosRuntime } from "@/core/runtime/pos-runtime-context";
import {
  resolveProtectedSalesRouteGate,
  useCashierLoginStore,
} from "@/features/cashier-login";
import { clearPaymentComplete } from "@/features/payments/payment-complete-handoff";
import { usePosThemeVersion } from "@/ui/theme";

export type BalloonBookingRouteContext = Readonly<{
  cashierName: string;
  service: BalloonBookingRuntimeService;
  /** 回上一页。 */
  goBack(): void;
}>;

/**
 * 充气预定两个页面共用的门禁：设备就绪、有收银员登录、本店开了这项功能才进得来。
 * 用着用着被总部关掉，也马上回收银页。
 */
export function BalloonBookingRoute({
  render,
}: Readonly<{ render(context: BalloonBookingRouteContext): ReactElement }>) {
  usePosThemeVersion();
  const router = useRouter();
  const runtime = usePosRuntime();
  const activeCashier = useCashierLoginStore((state) => state.activeCashier);
  const service = runtime.services?.balloonBooking ?? null;
  const enabled = useBalloonBookingEnabled(service);
  const gate = resolveProtectedSalesRouteGate(runtime.state, activeCashier);

  // 从「支付完成」卡片进来的，原路返回时卡片还在；从这里去了别的页面，就和平时一样不再保留。
  const returning = useRef(false);
  useFocusEffect(
    useCallback(() => {
      returning.current = false;
      return () => {
        if (!returning.current) clearPaymentComplete();
      };
    }, []),
  );
  const goBack = useCallback(() => {
    returning.current = true;
    if (router.canGoBack()) router.back();
    else router.dismissTo("/sales" as Href);
  }, [router]);

  if (gate === "redirect-index") return <Redirect href={"/" as Href} />;
  if (gate === "redirect-login" || !activeCashier) {
    return <Redirect href={"/login" as Href} />;
  }
  if (!service || !enabled) return <Redirect href={"/sales" as Href} />;
  return render({
    cashierName: activeCashier.displayName ?? activeCashier.cashierName,
    goBack,
    service,
  });
}

import { useCallback } from "react";

import { BalloonBookingReminderHost } from "./balloon-booking-reminder-host";
import { useBalloonBookingEnabled } from "./ui/use-balloon-booking";

import { UNKNOWN_SCREEN_MESSAGE_ENVIRONMENT } from "@/features/screen-messages/screen-message-environment";
import { useFloatingBoardContext } from "@/features/screen-messages/use-floating-board-context";

/**
 * 充气预定提醒：挂在根路由栈之外，登录页、付款页和各业务页都盖得到，切页不卸载。
 * 这里只做接线；忙不忙、刚收完的那一单、提示音和收银屏消息共用同一套判断。
 */
export function BalloonBookingBridge() {
  const board = useFloatingBoardContext();
  const service = board.services?.balloonBooking ?? null;
  const enabled = useBalloonBookingEnabled(service);
  const { pathname, readEnvironment } = board;
  const readSelling = useCallback(async () => {
    // 锁屏或换班时购物车可能还留着商品，但没人在收银：照样弹。
    if (pathname === "/login") return false;
    const environment = await readEnvironment();
    return (
      environment === UNKNOWN_SCREEN_MESSAGE_ENVIRONMENT || environment.selling
    );
  }, [pathname, readEnvironment]);

  if (!service || !enabled || !board.authorized) return null;
  return (
    <BalloonBookingReminderHost
      cashier={board.cashier}
      completedSale={board.completedSale}
      deviceCode={board.deviceCode}
      locale={board.locale}
      playChime={board.playChime}
      readSelling={readSelling}
      service={service}
    />
  );
}

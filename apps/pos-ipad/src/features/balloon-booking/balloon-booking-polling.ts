import { normalizeBalloonBookings } from "./balloon-booking-api";
import type { BalloonBookingRuntimeService } from "./balloon-booking-runtime";

import type { ScreenMessageSync } from "@/features/screen-messages/screen-message-api";

/**
 * 预定搭收银屏消息的轮询一起拉（30 秒一次，夜里 5 分钟一次），不另开一条线。
 * 预定没存成时抛错：收银屏消息会保留旧指纹，下一轮重新拉整份，不会漏掉。
 */
export function createBalloonBookingPolling(
  options: Readonly<{
    fetchPending(
      knownHash: string,
      input: Readonly<{ balloonBookings: boolean }>,
    ): Promise<ScreenMessageSync>;
    balloonBooking: Pick<
      BalloonBookingRuntimeService,
      "acceptServerList" | "isEnabled" | "syncInBackground"
    >;
    now(): number;
  }>,
): (knownHash: string) => Promise<ScreenMessageSync> {
  const { balloonBooking } = options;
  return async (knownHash) => {
    const enabled = balloonBooking.isEnabled();
    const requestedAtMs = options.now();
    const sync = await options.fetchPending(knownHash, {
      balloonBookings: enabled,
    });
    if (enabled) {
      await balloonBooking.acceptServerList(
        sync.changed ? normalizeBalloonBookings(sync.balloonBookings) : null,
        requestedAtMs,
        sync.serverTimeMs,
      );
    }
    // 开关刚关掉时，之前没传完的操作也要传完。
    balloonBooking.syncInBackground();
    return sync;
  };
}

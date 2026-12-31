import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";

import {
  balloonBookingCopy,
  type BalloonBookingText,
} from "../balloon-booking-copy";
import type { BalloonBookingRuntimeService } from "../balloon-booking-runtime";
import type { BalloonBookingSnapshot } from "../balloon-booking-service";
import type { BalloonBookingLocale } from "../balloon-booking-time";

import { resolveSalesLocale } from "@/features/sales/ui/sales-copy";

const NEVER = () => () => undefined;

/** 总部按店下发的开关；运行时没就绪、旧构建没有这项服务时都算关。 */
export function useBalloonBookingEnabled(
  service: BalloonBookingRuntimeService | null | undefined,
): boolean {
  const read = useCallback(() => service?.isEnabled() ?? false, [service]);
  return useSyncExternalStore(service?.subscribeEnabled ?? NEVER, read, read);
}

export function useBalloonBookingSnapshot(
  service: BalloonBookingRuntimeService,
): BalloonBookingSnapshot {
  return useSyncExternalStore(
    service.subscribe,
    service.getSnapshot,
    service.getSnapshot,
  );
}

/** 服务器时间，每隔几秒重读一次：「还有 1 小时」「最早可选」都跟着走。 */
export function useServerNow(
  service: Pick<BalloonBookingRuntimeService, "serverNow">,
  intervalMs = 5_000,
): number {
  const [nowMs, setNowMs] = useState(() => service.serverNow());
  useEffect(() => {
    const update = () => setNowMs(service.serverNow());
    update();
    const timer = setInterval(update, intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs, service]);
  return nowMs;
}

export function useBalloonBookingLocale(): BalloonBookingLocale {
  const { i18n } = useTranslation();
  return resolveSalesLocale(i18n.resolvedLanguage ?? i18n.language);
}

export function useBalloonBookingText(
  locale: BalloonBookingLocale,
): BalloonBookingText {
  return useCallback(
    (key, values) => balloonBookingCopy(locale)(key, values),
    [locale],
  );
}

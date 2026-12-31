import { usePathname } from "expo-router";
import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";

import type { ScreenMessageCompletedSale } from "./screen-message-completed-sale-bar";
import {
  classifyScreenMessageEnvironment,
  UNKNOWN_SCREEN_MESSAGE_ENVIRONMENT,
} from "./screen-message-environment";
import { isPaymentPath } from "./screen-message-format";

import { usePosRuntime } from "@/core/runtime/pos-runtime-context";
import { useCashierLoginStore } from "@/features/cashier-login/cashier-login-store";
import { createCompletedReceiptPrinter } from "@/features/payments/completed-receipt-printer";
import { usePaymentComplete } from "@/features/payments/payment-complete-handoff";
import { resolveSalesLocale } from "@/features/sales/ui/sales-copy";
import { usePosSound } from "@/ui/feedback/pos-sound-context";
import { usePosShellStore } from "@/ui/shell/pos-shell-store";

/**
 * 盖在所有页面之上的浮层（收银屏消息、充气预定提醒）共用的接线：
 * 设备是否已认证、谁在收银、刚收完的那一单、现在忙不忙、提示音。
 */
export function useFloatingBoardContext() {
  const runtime = usePosRuntime();
  const pathname = usePathname();
  const services = runtime.services;
  const updates = services?.appUpdates ?? null;
  const authorized =
    services?.device === "authorized-online" ||
    services?.device === "authorized-local";
  const deviceCode = usePosShellStore(
    (state) => state.terminalPresentation?.deviceCode ?? null,
  );
  const activeCashier = useCashierLoginStore((state) => state.activeCashier);
  const { play } = usePosSound();
  const { i18n } = useTranslation();
  const locale = resolveSalesLocale(i18n.resolvedLanguage ?? i18n.language);

  const onPaymentPage = isPaymentPath(pathname);
  // 只在收银页、同一位收银员名下才算「刚收完」，和收银页那张卡片的条件一致。
  const offeredPayment = usePaymentComplete();
  const completedPayment =
    pathname === "/sales" && offeredPayment?.cashier === activeCashier
      ? offeredPayment
      : null;
  const saleJustCompleted = completedPayment !== null;
  const completedSale = useMemo<ScreenMessageCompletedSale | null>(
    () =>
      completedPayment && services
        ? {
            orderGuid: completedPayment.orderGuid,
            summary: completedPayment.summary,
            locale,
            onPrintReceipt: createCompletedReceiptPrinter(
              services,
              completedPayment.ledger,
            ),
          }
        : null,
    [completedPayment, locale, services],
  );
  const readEnvironment = useCallback(async () => {
    // 没有更新服务（不该出现）就无从证明空闲：只显示提示条。
    if (!updates) return UNKNOWN_SCREEN_MESSAGE_ENVIRONMENT;
    return classifyScreenMessageEnvironment(
      await updates.readApplySafety(),
      onPaymentPage,
      saleJustCompleted,
    );
  }, [onPaymentPage, saleJustCompleted, updates]);

  // 和顶栏显示的收银员同一个取法：昵称优先，名字兜底。
  const cashier = useMemo(
    () =>
      activeCashier
        ? {
            id: activeCashier.cashierId,
            name: activeCashier.displayName ?? activeCashier.cashierName,
          }
        : null,
    [activeCashier],
  );
  const playChime = useCallback(() => play("choice-needed"), [play]);

  return {
    authorized,
    cashier,
    completedSale,
    deviceCode,
    locale,
    pathname,
    playChime,
    readEnvironment,
    services,
  };
}

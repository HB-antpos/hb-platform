import { usePathname } from "expo-router";
import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";

import {
  classifyScreenMessageEnvironment,
  UNKNOWN_SCREEN_MESSAGE_ENVIRONMENT,
} from "./screen-message-environment";
import { isPaymentPath } from "./screen-message-format";
import { ScreenMessageHost } from "./screen-message-host";

import { usePosRuntime } from "@/core/runtime/pos-runtime-context";
import { useCashierLoginStore } from "@/features/cashier-login/cashier-login-store";
import { createCompletedReceiptPrinter } from "@/features/payments/completed-receipt-printer";
import { usePaymentComplete } from "@/features/payments/payment-complete-handoff";
import { resolveSalesLocale } from "@/features/sales/ui/sales-copy";
import { usePosSound } from "@/ui/feedback/pos-sound-context";
import { usePosShellStore } from "@/ui/shell/pos-shell-store";

/**
 * 收银屏消息：总部 / 店长在员工 App 发给本店收银设备的文字和图片，常驻在收银屏上，
 * 店员按住 2 秒确认、发送人撤回或到期才消失。
 *
 * 挂在根路由栈之外（app-providers）：登录页、首页入口、订货页、付款页、(pos) 各页都盖得到，切页不卸载。
 * 这里只做接线，把运行时里的东西交给 ScreenMessageHost：
 * - 接口：runtime.services.screenMessages（只认设备凭据，没人登录也能拉）；
 * - 空闲判定：沿用「可以安全装更新」的只读判定 appUpdates.readApplySafety()，再加上「不在付款页」；
 * - 刚收完的那一单：和收银页「支付完成」卡片同一个来源（usePaymentComplete）；付款一完成就弹消息，
 *   消息卡片会盖住找零，所以把金额、找零和打印小票一起带过去；
 * - 收银员 / 设备编号：和顶栏同一个来源；
 * - 提示音：现成的「需要处理」提示音（choice-needed），不加新音频。
 *
 * 不写客显快照、不开原生 Modal、不放输入框、不申请扫码租约，所以不会上客显，也不影响扫码。
 */
export function ScreenMessageBridge() {
  const runtime = usePosRuntime();
  const pathname = usePathname();
  const services = runtime.services;
  const port = services?.screenMessages ?? null;
  const updates = services?.appUpdates ?? null;
  const authorized =
    services?.device === "authorized-online" ||
    services?.device === "authorized-local";
  const connectivity = usePosShellStore((state) => state.connectivity);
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
  const completedSale = useMemo(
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
    // 没有更新服务（不该出现）就无从证明空闲：只显示消息条。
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

  return (
    <ScreenMessageHost
      appVersion={port?.appVersion ?? null}
      authorized={authorized}
      cashier={cashier}
      completedSale={completedSale}
      deviceCode={deviceCode}
      identityKey={deviceCode}
      online={connectivity === "online"}
      playChime={playChime}
      port={port}
      readEnvironment={readEnvironment}
    />
  );
}

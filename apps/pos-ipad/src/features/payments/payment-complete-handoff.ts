import { useSyncExternalStore } from "react";

import type { PaymentCompleteSummary } from "@/features/payments/ui/payment-complete-card";

/**
 * 付款页交给收银页的「刚完成的这一单」。
 * 付款完成后付款页立即关闭，找零、打印小票、小票二维码都在收银页的卡片上继续。
 */
export type PaymentCompleteResult = Readonly<{
  /** 普通订单是订单号；分期是分期单号（打印走分期补打，没有小票二维码）。 */
  orderGuid: string;
  ledger: "regular" | "installment";
  /** 收这笔款的收银员会话；换人后不再显示上一位的找零。 */
  cashier: object;
  totalCents: number;
  summary: PaymentCompleteSummary;
}>;

let current: PaymentCompleteResult | null = null;
const listeners = new Set<() => void>();

function publish(next: PaymentCompleteResult | null): void {
  if (current === next) return;
  current = next;
  for (const listener of [...listeners]) listener();
}

/**
 * 模块级单例而不是路由参数：收银页一直挂在导航栈底部，不会重新挂载，参数传不过去
 * （与 pending-scan-handoff 同一做法）。只保留最近一单。
 */
export function offerPaymentComplete(result: PaymentCompleteResult): void {
  publish(result);
}

export function clearPaymentComplete(): void {
  publish(null);
}

let keepOnNextLeave = false;

/** 从「支付完成」卡片点进充气预定：这一次离开收银页先不清，办完回来找零和打印小票还在。 */
export function keepPaymentCompleteOnNextLeave(): void {
  keepOnNextLeave = current !== null;
}

/** 收银页失去焦点时调用：除非刚打过上面的招呼，否则不再保留上一单的卡片。 */
export function clearPaymentCompleteOnLeave(): void {
  if (keepOnNextLeave) {
    keepOnNextLeave = false;
    return;
  }
  clearPaymentComplete();
}

export function getPaymentComplete(): PaymentCompleteResult | null {
  return current;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function usePaymentComplete(): PaymentCompleteResult | null {
  return useSyncExternalStore(subscribe, getPaymentComplete, getPaymentComplete);
}

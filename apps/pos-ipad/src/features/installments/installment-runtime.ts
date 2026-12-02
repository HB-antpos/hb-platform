import type { InstallmentCheckoutPresenter } from "./installment-checkout-presenter";
import type { InstallmentPresenter } from "./installment-presenter";

import type { AutoParkOutcome } from "@/core/runtime/interrupted-recovery-auto-park";
import type { InstallmentParkedRecoveryService } from "./installment-parking";
import type {
  InstallmentCreatePaymentEntry,
  InstallmentRepaymentPaymentEntry,
} from "@/features/payments/ui/unified-payment-entry";

/**
 * 组合根持有可信 cashier lease、活动购物车、SQLCipher 缓存和支付恢复账本；
 * React 路由只取得零参数工厂，不能构造身份、门店或支付证据。
 */
export interface InstallmentsRuntimeFactory {
  createPresenter(): InstallmentPresenter;
  prepareCreateCheckout(): InstallmentCreatePaymentEntry;
  createCheckoutPresenter(
    entry:
      | InstallmentCreatePaymentEntry
      | InstallmentRepaymentPaymentEntry
      | null,
  ): InstallmentCheckoutPresenter;
  hasRecoveryRequired(): Promise<boolean>;
  /** 恢复中心「分期」分组使用；旧实现可省略（页面不显示该分组）。 */
  parkedRecovery?: InstallmentParkedRecoveryService;
  /**
   * 销售页入口专用：自动移交「中断遗留」的未结分期动作；create / 进行中 / 无权限返回 parked:false 与原因。
   * 旧实现可省略（销售页按旧行为回落到付款页）。
   */
  autoParkInterrupted?(): Promise<AutoParkOutcome>;
  /**
   * 分期支付完成页「打印小票」专用。成功页上的「订单号」其实是分期单号，不是销售订单号，
   * 不能走通用的「按订单补打」（查不到订单 → 必然失败）；这里走分期自己的补打：
   * 重新读取服务端分期事实、按冻结设置打印，失败抛出带稳定错误码的异常。旧实现可省略（成功页保持打印禁用）。
   */
  reprintInstallmentReceipt?(installmentGuid: string): Promise<void>;
}

export function resolveInstallmentsRuntimeFactory(
  services: object,
): InstallmentsRuntimeFactory | null {
  if (!("installments" in services)) return null;
  const candidate = services.installments;
  if (
    typeof candidate !== "object" ||
    candidate === null ||
    !("createPresenter" in candidate) ||
    typeof candidate.createPresenter !== "function" ||
    !("prepareCreateCheckout" in candidate) ||
    typeof candidate.prepareCreateCheckout !== "function" ||
    !("createCheckoutPresenter" in candidate) ||
    typeof candidate.createCheckoutPresenter !== "function" ||
    !("hasRecoveryRequired" in candidate) ||
    typeof candidate.hasRecoveryRequired !== "function"
  ) {
    return null;
  }
  return candidate as InstallmentsRuntimeFactory;
}

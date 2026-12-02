import type { PaymentRecoveryStatus } from "./payment-recovery-types";

/**
 * 恢复中心里「已处理完」的付款状态（人工核实已付 / 未付、provider 已确认）。
 * 页面的「已处理」分段与待办角标共用这一份，避免两处各写一套归类。
 */
export function isResolvedPaymentRecoveryStatus(
  status: PaymentRecoveryStatus,
): boolean {
  return (
    status === "manual-paid" ||
    status === "manual-unpaid" ||
    status === "provider-recovered"
  );
}

/**
 * 「待恢复」：尚未处理且不是明确失败的付款记录。
 * 恢复中心「待恢复」分段的数量、以及销售页「恢复中心」入口的未结角标都按这条规则统计。
 */
export function isPendingPaymentRecoveryStatus(
  status: PaymentRecoveryStatus,
): boolean {
  return (
    !isResolvedPaymentRecoveryStatus(status) && status !== "payment-failed"
  );
}

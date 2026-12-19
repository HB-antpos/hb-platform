import { reportSwallowedError } from "@/core/logging/swallowed-error-log";
import type { PosAuthorizedFulfilmentActionResult } from "@/core/runtime/production-pos-service-composition";
import { resolveInstallmentsRuntimeFactory } from "@/features/installments";
import type { PaymentReceiptPrintOutcome } from "@/features/payments/ui/payment-complete-card";

type CompletedReceiptServices = Readonly<{
  fulfilment: Readonly<{
    reprintCurrentReceipt?(
      orderGuid: string,
    ): Promise<PosAuthorizedFulfilmentActionResult>;
  }>;
}>;

/**
 * 「支付完成」上的「打印小票」：付款页与收银页的卡片共用。
 * 返回 undefined = 运行时没有对应的补打能力，按钮保持禁用。
 *
 * 分期支付（新建 / 续付 / 恢复的分期账本）的「订单号」是分期单号，不能走按订单补打，
 * 改走分期自己的补打；否则按订单查不到 → 小票打印必然失败（2026-12-02 POS_1042_0047 分期续付）。
 */
export function createCompletedReceiptPrinter(
  services: CompletedReceiptServices,
  ledger: "regular" | "installment",
): ((orderGuid: string) => Promise<PaymentReceiptPrintOutcome>) | undefined {
  if (ledger === "installment") {
    const factory = resolveInstallmentsRuntimeFactory(services);
    if (!factory?.reprintInstallmentReceipt) return undefined;
    return async (installmentGuid) => {
      try {
        await factory.reprintInstallmentReceipt?.(installmentGuid);
        return "completed";
      } catch (error) {
        // 分期补打失败界面只显示「打印失败」；记下原始异常（查分期 / 渲染 / 打印机）。
        reportSwallowedError({
          area: "payment",
          action: "installment-reprint-receipt",
          error,
          context: { installmentGuid },
        });
        return "failed";
      }
    };
  }
  const { fulfilment } = services;
  if (!fulfilment.reprintCurrentReceipt) return undefined;
  return async (orderGuid) => {
    const result = await fulfilment.reprintCurrentReceipt?.(orderGuid);
    return result ? mapReceiptPrintResult(result) : "failed";
  };
}

function mapReceiptPrintResult(
  result: PosAuthorizedFulfilmentActionResult,
): PaymentReceiptPrintOutcome {
  switch (result.state) {
    case "Printed":
      return "completed";
    case "Ambiguous":
    case "recovery-required":
      return "unknown";
    case "Completed":
    case "Unknown":
    case "Failed":
    case "denied":
    case "not-found":
    case "not-retryable":
    default:
      return "failed";
  }
}

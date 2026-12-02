import type {
  PaymentAttemptTransition,
  PaymentAttemptTransitionObserver,
} from "@hb/pos-payments-core/features/payments/payment-attempt-service";

import { auditActorPayload, type AuditRepositoryPort } from "@/core/contracts";

/** 本地事实类型；上传时由同步适配器翻译为 WPF 同口径的 PAYMENT_TENDER_ADD。 */
export const PAYMENT_ATTEMPT_RESULT_EVENT_TYPE = "PAYMENT_ATTEMPT_RESULT";

/** 只有这些终态（含「结果未知」）对收银员是一次有结论的收款操作；Submitted / Pending 只是过程。 */
const AUDITED_STATES = new Set(["Approved", "Declined", "Cancelled", "Unknown"]);

export type PaymentAttemptAuditDependencies = Readonly<{
  audit: Pick<AuditRepositoryPort, "append">;
  createId(): string;
  nowIso(): string;
}>;

/**
 * 卡 / 手动刷卡 / 礼券每次付款尝试进入终态时写一条员工操作审计（批准、拒绝、取消、结果未知）。
 *
 * - 挂在 PaymentAttemptService 的 CAS 之后：发起、付款页恢复查询、取消、恢复中心只读查询
 *   各条路径都只会在状态真正变化时记一次，后台反复轮询不会刷出重复记录。
 * - 只写本地事实（provider、operation、state、金额、错误码、冻结的收银员），不含任何
 *   provider 引用、回单、卡号或券码；后端原因码与付款方式在上传时推导。
 * - 退款批准不在这里记：退款完成已有 RETURN_REFUND_COMPLETE；再记一条成功收款会成为后台
 *   「收款后删除」规则的锚点，而退款完成不会解除该锚点，下一单删商品就可能被误报。
 *   退款的拒绝 / 取消 / 结果未知仍然记录。
 */
export function createPaymentAttemptAuditObserver(
  dependencies: PaymentAttemptAuditDependencies,
): PaymentAttemptTransitionObserver {
  return async (transition: PaymentAttemptTransition) => {
    const { before, after, actor } = transition;
    if (before.state === after.state || !AUDITED_STATES.has(after.state)) {
      return;
    }
    if (after.operation === "refund" && after.state === "Approved") return;
    await dependencies.audit.append([
      {
        eventId: dependencies.createId(),
        eventType: PAYMENT_ATTEMPT_RESULT_EVENT_TYPE,
        occurredAtIso: dependencies.nowIso(),
        // attempt 只能绑定本机 local_orders 里的订单，审计 scope 由订单账本冻结。
        orderGuid: after.orderGuid,
        correlationId: after.attemptId,
        payload: {
          source: "ipad-pos",
          action:
            after.operation === "refund" ? "payment-refund" : "payment-purchase",
          provider: after.provider,
          operation: after.operation,
          state: after.state,
          previousState: before.state,
          amountCents: after.amount.cents,
          ...(after.lastErrorCode ? { errorCode: after.lastErrorCode } : {}),
          ...(after.responseCode ? { responseCode: after.responseCode } : {}),
          // 读不到冻结身份时不写 actor，上传回退到订单收银员，绝不猜当前登录者。
          ...(actor ? auditActorPayload(actor) : {}),
        },
      },
    ]);
  };
}

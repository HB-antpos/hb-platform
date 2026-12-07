import type { ApplicationLogDraft } from "@/core/logging/application-log";

/**
 * 直连 Square 的中心日志：看直连成功多少、改走 POS API 多少、归属登记有没有卡住。
 *
 * 安全约束：只记动作、结果、状态码、结账号和退款号。绝不放令牌、请求头、卡资料或 Square 的原始响应；
 * 异常对象也不放进来，只记归类后的原因。
 */
export type SquareDirectEvent = Readonly<{
  /** 动作：create / get-checkout / get-payment / cancel / dismiss / refresh / origin / payment-link / refund / refund-check / claim。 */
  operation: string;
  /** 结果：succeeded / fallback（改走 POS API）/ failed / disabled / dropped。 */
  outcome: "succeeded" | "fallback" | "failed" | "disabled" | "dropped";
  environment?: string;
  /** 归类后的原因，如 network、timeout、http、unreadable-response，或 POS API 的错误码。 */
  reason?: string | null;
  httpStatus?: number | null;
  checkoutId?: string | null;
  refundId?: string | null;
}>;

export type SquareDirectReporter = (event: SquareDirectEvent) => void;

export function toSquareDirectLogDraft(event: SquareDirectEvent): ApplicationLogDraft {
  return {
    level: event.outcome === "succeeded" ? "Information" : "Warning",
    message: `Square direct ${event.operation} ${event.outcome}.`,
    category: "payments.square-direct",
    properties: {
      operation: event.operation,
      outcome: event.outcome,
      ...(event.environment ? { environment: event.environment } : {}),
      ...(event.reason ? { reason: event.reason.slice(0, 128) } : {}),
      ...(event.httpStatus ? { httpStatus: event.httpStatus } : {}),
      ...(event.checkoutId ? { checkoutId: event.checkoutId.slice(0, 128) } : {}),
      ...(event.refundId ? { refundId: event.refundId.slice(0, 128) } : {}),
    },
  };
}

/** 日志旁路绝不能影响收款。 */
export function reportSquareDirect(
  reporter: SquareDirectReporter | undefined,
  event: SquareDirectEvent,
): void {
  try {
    reporter?.(event);
  } catch {
    // 中文注释：日志写入失败只丢这一条，不影响付款、登记和令牌处理。
  }
}

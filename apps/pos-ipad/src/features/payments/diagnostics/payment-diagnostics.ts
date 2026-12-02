import type { ApplicationLogDraft } from "@/core/logging/application-log";

/**
 * 付款诊断旁路。
 *
 * 用途：付款协调器有几处「捕获异常 → 改报成固定错误码」（例如恢复失败只显示 PAYMENT_RECOVERY_FAILED），
 * 原始异常被吞掉后，门店卡单时远程完全看不到是哪一步、因为什么失败（2026-12-02 Kotara 平板手动刷卡卡单）。
 * 这里把原始异常与付款尝试的状态写进中心日志，界面行为保持不变。
 *
 * 安全约束：只记录订单 / 尝试的内部 ID、付款方式、状态与异常类型和消息；
 * 不记录金额以外的付款资料（手动刷卡本身没有卡号），异常消息由中心日志统一脱敏、截断。
 */
export type PaymentDiagnosticStage =
  /** 发起付款尝试（startAttempt）抛错。 */
  | "start-attempt"
  /** 恢复已有付款尝试（recoverAttempt）抛错，界面显示 PAYMENT_RECOVERY_FAILED。 */
  | "recover-attempt"
  /** 付款已批准，写入本地订单（approvedCompletion）抛错。 */
  | "approved-completion"
  /** 写入后回读的订单与付款记录对不上。 */
  | "approved-truth";

export type PaymentDiagnosticEvent = Readonly<{
  stage: PaymentDiagnosticStage;
  /** 本次返回给界面的错误码；在分支确定前为 null。 */
  errorCode: string | null;
  orderGuid: string;
  attemptId: string | null;
  provider: string | null;
  attemptState: string | null;
  error: unknown;
}>;

export type PaymentDiagnosticReporter = (event: PaymentDiagnosticEvent) => void;

/** 诊断旁路绝不能影响付款流程：上报自身抛出的任何异常都在这里吞掉。 */
export function reportPaymentDiagnostic(
  reporter: PaymentDiagnosticReporter | undefined,
  event: PaymentDiagnosticEvent,
): void {
  if (!reporter) return;
  try {
    reporter(event);
  } catch {
    // 中文注释：日志写入失败只丢这条诊断，付款结果照常返回。
  }
}

/** 异常上自带的字符串错误码（如 PaymentCheckoutRuntimeError.code），没有则为 none。 */
function errorOwnCode(error: unknown): string {
  if (error && typeof error === "object" && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && code.trim()) return code.trim().slice(0, 120);
  }
  return "none";
}

function errorName(error: unknown): string {
  if (error instanceof Error) return error.name || "Error";
  return error === null ? "null" : typeof error;
}

/**
 * 「支付恢复中心」入口诊断：付款页点了「Payment recovery」后，恢复中心可能因为这些原因立即把人送走
 * （送去销售页又会因存在待恢复付款被送回付款页，门店看起来就是「点了没反应」）。
 */
export type PaymentRecoveryCenterDiagnosticReason =
  /** 付款页确实发出了打开恢复中心的请求（用来区分按钮被禁用与跳转后被送回）。 */
  | "open-requested"
  | "runtime-not-ready"
  | "no-active-cashier"
  | "missing-payment-view-permission"
  | "cashier-not-bound-to-device"
  | "recovery-center-unavailable"
  | "device-identity-failed"
  /** 进入恢复中心时把当前异常单耐久移交失败。 */
  | "initial-park-failed";

export function toPaymentRecoveryCenterLogDraft(
  reason: PaymentRecoveryCenterDiagnosticReason,
  error?: unknown,
): ApplicationLogDraft {
  return {
    level: reason === "open-requested" ? "Information" : "Warning",
    message: `Payment recovery center: ${reason}.`,
    category: "payment.recovery-center",
    ...(error === undefined ? {} : { error }),
    properties: {
      reason,
      errorName: error === undefined ? "none" : errorName(error),
      errorOwnCode: error === undefined ? "none" : errorOwnCode(error),
    },
  };
}

export function toPaymentDiagnosticLogDraft(
  event: PaymentDiagnosticEvent,
): ApplicationLogDraft {
  return {
    level: "Warning",
    message: `Payment ${event.stage} failed.`,
    category: "payment.diagnostic",
    // 原始异常交给中心日志：exceptionType / exceptionMessage / stackTrace 会在那里统一脱敏与截断。
    error: event.error,
    properties: {
      stage: event.stage,
      errorCode: event.errorCode ?? "none",
      orderGuid: event.orderGuid,
      attemptId: event.attemptId ?? "none",
      provider: event.provider ?? "unknown",
      attemptState: event.attemptState ?? "unknown",
      errorName: errorName(event.error),
      errorOwnCode: errorOwnCode(event.error),
    },
  };
}

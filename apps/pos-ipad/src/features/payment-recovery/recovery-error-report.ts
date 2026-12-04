import {
  reportSwallowedError,
  type SwallowedErrorEvent,
} from "@/core/logging/swallowed-error-log";

/**
 * 恢复中心诊断旁路。
 *
 * 共享的 PaymentRecoveryCenterAdapter（pos-domain，不能改）会把业务接口抛出的异常吞成固定错误码
 * （RECOVERY_LOAD_FAILED / RECOVERY_ACTION_FAILED 等）或静默退回旧值，页面上的按钮回调再 `.catch(() => undefined)`。
 * 这里在 App 侧给传进适配器的业务接口包一层：抛错时先写中心日志（payment-recovery.diagnostic），再原样抛出，
 * 返回值原样透传，所以适配器与页面的行为完全不变。
 *
 * 同一个异常对象会先经过接口包装、再冒泡到页面回调：用 WeakSet 记住已上报过的异常，页面处不再重复记一条；
 * 适配器自己抛的（RECOVERY_BUSY、未提供结算接口等）没经过接口包装，仍由页面处补报。
 */
const reportedErrors = new WeakSet<object>();

export type RecoveryErrorReport = Omit<SwallowedErrorEvent, "area">;

/** 写一条 payment-recovery.diagnostic；同一异常对象只记一次。绝不抛出。 */
export function reportRecoveryError(event: RecoveryErrorReport): void {
  const { error } = event;
  if (typeof error === "object" && error !== null) {
    if (reportedErrors.has(error)) return;
    reportedErrors.add(error);
  }
  reportSwallowedError({ area: "payment-recovery", ...event });
}

/**
 * 各业务接口失败时适配器显示的错误码与级别。
 * - list：适配器显示 RECOVERY_LOAD_FAILED，恢复中心列表打不开，按 Error 记。
 * - listRefundSettlements：适配器静默保留旧列表，按 Warning 记。
 * - 其余处理动作：错误码由适配器内部映射（未导出），这里不填，靠 errorOwnCode 还原。
 */
const OPERATION_POLICY: Readonly<Record<string, Pick<RecoveryErrorReport, "errorCode" | "level">>> = {
  list: { errorCode: "RECOVERY_LOAD_FAILED", level: "Error" },
  listRefundSettlements: { level: "Warning" },
  recoverOriginalPayment: { level: "Error" },
  submitManualVerification: { level: "Error" },
  parkCurrent: { level: "Error" },
  checkRefundSettlements: { level: "Warning" },
  acknowledgeRefundSettlementFailure: { level: "Warning" },
};

/**
 * 给恢复中心业务接口包一层「先上报、再原样抛出」。只包函数属性；可选方法缺省时仍返回 undefined，
 * 适配器的「未提供则不展示」判断不受影响。上下文只带 recordId（内部记录 id），不带核实凭证、备注或金额。
 */
export function observeRecoveryOperations<T extends object>(operations: T): T {
  return new Proxy(operations, {
    get(target, property) {
      const value: unknown = Reflect.get(target, property);
      if (typeof value !== "function" || typeof property !== "string") return value;
      const policy = OPERATION_POLICY[property] ?? { level: "Warning" as const };
      return (...args: unknown[]): unknown => {
        const failed = (error: unknown): never => {
          reportRecoveryError({
            action: `operations.${property}`,
            ...policy,
            error,
            context: recordContextOf(args[0]),
          });
          throw error;
        };
        let result: unknown;
        try {
          result = (value as (...a: unknown[]) => unknown).apply(target, args);
        } catch (error) {
          return failed(error);
        }
        return isThenable(result) ? result.then((resolved) => resolved, failed) : result;
      };
    },
  });
}

/** 只取内部记录 id：recoverOriginalPayment(recordId) 或 submitManualVerification({ recordId, ... })。 */
function recordContextOf(first: unknown): Readonly<Record<string, string>> | undefined {
  if (typeof first === "string") return { recordId: first.slice(0, 64) };
  if (first && typeof first === "object") {
    const source = first as Record<string, unknown>;
    if (typeof source.recordId === "string") return { recordId: source.recordId.slice(0, 64) };
    if (typeof source.attemptId === "string") return { attemptId: source.attemptId.slice(0, 64) };
  }
  return undefined;
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

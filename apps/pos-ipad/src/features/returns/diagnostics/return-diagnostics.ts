import type { ApplicationLogDraft } from "@/core/logging/application-log";

/**
 * 退货诊断旁路。
 *
 * 用途：退货执行器有十来处「捕获异常 → 改判成『结果未知』/ 固定错误码」（现金退款、在线退款、账本写入、
 * 落退货单、主管结案落库等），原始异常被吞掉后，门店「退款结果未知、恢复也失败」时远程完全看不到是哪一步、
 * 因为什么失败（2026-12-02 POS_1042_0047 退货卡在未知、恢复与主管结案都失败）。
 *
 * 做法：不改共享的执行器，而是在组装处给传进执行器的各个端口包一层代理——端口抛错时先上报、再原样抛出，
 * 所以执行器照常把它吞成「未知」，界面行为不变，但中心日志里有了原始异常。
 *
 * 安全约束：只上报「端口.方法」名、异常类型 / 自带错误码 / 消息（消息由中心日志统一脱敏、截断），
 * 以及白名单内的内部 ID 与状态；不记录金额、受保护的恢复密钥、卡片或凭据资料。
 */
export type ReturnDiagnosticEvent = Readonly<{
  /** 「端口.方法」，如 cashRefund.submit、ledger.recordAllocationOutcome、execution.recover。 */
  stage: string;
  /** 端口抛出的原始异常；端口正常返回「未知 / 被拒」结果时为 undefined。 */
  error?: unknown;
  /** 端口没抛错、但返回了非成功结果（unknown / declined）时的结果状态。 */
  outcomeStatus?: string;
  /** 白名单内的内部 ID 与状态（actionId、allocationId、status 等）。 */
  context: Readonly<Record<string, string>>;
}>;

export type ReturnDiagnosticReporter = (event: ReturnDiagnosticEvent) => void;

/** 只取这几个键：全是内部 ID 或枚举状态，不含金额、恢复密钥、凭据。 */
const CONTEXT_KEYS = [
  "actionId",
  "allocationId",
  "status",
  "finding",
  "executionKind",
  "method",
] as const;

/** 端口返回这些状态时也值得记一笔（没抛错，但不是成功）。 */
const NOTABLE_OUTCOME_STATUSES = new Set(["unknown", "declined"]);

/** 诊断旁路绝不能影响退货流程：上报自身抛出的任何异常都在这里吞掉。 */
export function reportReturnDiagnostic(
  reporter: ReturnDiagnosticReporter | undefined,
  event: ReturnDiagnosticEvent,
): void {
  if (!reporter) return;
  try {
    reporter(event);
  } catch {
    // 中文注释：日志写入失败只丢这条诊断，退货结果照常返回。
  }
}

export type ObservePortOptions = Readonly<{
  /** 端口返回 status 为 unknown / declined 的结果时也上报（用于现金 / 在线退款与整体执行）。 */
  watchOutcome?: boolean;
}>;

/**
 * 给端口包一层「先上报、再原样抛出」的代理。函数属性被包装，其余属性原样透传；
 * 调用时 this 仍是原对象，所以带私有字段的类实例也能正常工作。
 */
export function observeReturnPort<T extends object>(
  portName: string,
  port: T,
  reporter: ReturnDiagnosticReporter | undefined,
  options: ObservePortOptions = {},
): T {
  if (!reporter) return port;
  return new Proxy(port, {
    get(target, property) {
      // 不把代理当 receiver：带私有字段的 getter / 方法必须在原对象上执行。
      const value: unknown = Reflect.get(target, property);
      if (typeof value !== "function" || typeof property !== "string") {
        return value;
      }
      const stage = `${portName}.${property}`;
      return (...args: unknown[]): unknown => {
        const context = contextOf(args[0]);
        const failed = (error: unknown): never => {
          reportReturnDiagnostic(reporter, { stage, error, context });
          throw error;
        };
        const observed = <R>(result: R): R => {
          if (options.watchOutcome) {
            const status = outcomeStatusOf(result);
            if (status !== null) {
              reportReturnDiagnostic(reporter, {
                stage,
                outcomeStatus: status,
                context,
              });
            }
          }
          return result;
        };
        let result: unknown;
        try {
          result = (value as (...a: unknown[]) => unknown).apply(target, args);
        } catch (error) {
          return failed(error);
        }
        if (isThenable(result)) {
          return result.then(observed, failed);
        }
        return observed(result);
      };
    },
  });
}

/** 异常上自带的字符串错误码（如 ReturnFeatureError.code），没有则为 none。 */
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

export function toReturnDiagnosticLogDraft(
  event: ReturnDiagnosticEvent,
): ApplicationLogDraft {
  const failed = event.outcomeStatus === undefined;
  return {
    level: "Warning",
    message: failed
      ? `Return ${event.stage} failed.`
      : `Return ${event.stage} returned ${event.outcomeStatus}.`,
    category: "return.diagnostic",
    // 原始异常交给中心日志：exceptionType / exceptionMessage / stackTrace 会在那里统一脱敏与截断。
    ...(failed ? { error: event.error } : {}),
    properties: {
      stage: event.stage,
      outcomeStatus: event.outcomeStatus ?? "none",
      errorName: failed ? errorName(event.error) : "none",
      errorOwnCode: failed ? errorOwnCode(event.error) : "none",
      ...event.context,
    },
  };
}

function contextOf(first: unknown): Readonly<Record<string, string>> {
  if (!first || typeof first !== "object") return {};
  const source = first as Record<string, unknown>;
  const context: Record<string, string> = {};
  for (const key of CONTEXT_KEYS) {
    const value = source[key];
    if (typeof value === "string" || typeof value === "number") {
      context[key] = String(value).slice(0, 64);
    }
  }
  return context;
}

function outcomeStatusOf(result: unknown): string | null {
  if (!result || typeof result !== "object") return null;
  const status = (result as { status?: unknown }).status;
  return typeof status === "string" && NOTABLE_OUTCOME_STATUSES.has(status)
    ? status
    : null;
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

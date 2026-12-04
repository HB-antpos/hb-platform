import { reportSwallowedError } from "../logging/swallowed-error-log";

/**
 * 「中断遗留」的未结付款 / 分期自动移交到恢复中心（销售页入口使用）。
 *
 * 用户总原则：有问题的订单异常进入恢复中心暂存和处理，收银员可以直接继续下一笔收银，
 * 不再被强制留在付款页。销售页启动 / 回到销售页时，若检测到上次中断留下的可移交未结付款或分期，
 * 就先自动移交，再放行销售页；只有「必须保持阻塞」或「移交失败」时才回落到旧行为（replace 付款页）。
 *
 * 本文件刻意不依赖 React / 路由 / 数据库，只编排两个端口，逻辑与测试集中在这里：
 * - 付款端口：production-payment-runtime 的 service.autoParkInterrupted（内含「正在进行 vs 中断遗留」保护）。
 * - 分期端口：production-installment-runtime 的 factory.autoParkInterrupted（create 永远不移交）。
 *
 * 约束：幂等（无阻断时什么都不做）、先付款后分期、任何失败都返回「需回落」而不是抛出
 * （唯一例外：收银员会话失效必须原样抛出，交给销售页走回登录流程）。
 */

export type AutoParkKind = "payment" | "installment";

/** 单个端口的移交结论；reason 只放稳定错误码 / 错误名，不含金额与凭据。 */
export type AutoParkOutcome = Readonly<{
  parked: boolean;
  kind?: AutoParkKind;
  reason?: string;
}>;

export interface AutoParkParticipant {
  hasRecoveryRequired(): Promise<boolean>;
  /** 缺省表示该端口不支持自动移交（旧实现 / 手持），按需回落。 */
  autoParkInterrupted?(): Promise<AutoParkOutcome>;
}

export type AutoParkStage =
  | "unsupported"
  | "park"
  | "recheck"
  | "probe";

export type AutoParkResult = Readonly<{
  /** true = 所有阻断都已移交且复核通过，销售页可继续；false = 需回落旧行为。 */
  parked: boolean;
  /** 失败的类型，或（成功时）最后一个被移交的类型。 */
  kind?: AutoParkKind;
  /** 失败原因（稳定错误码 / 错误名）。 */
  reason?: string;
  /** 失败所处阶段。 */
  stage?: AutoParkStage;
  /** 本次实际移交成功的类型（可能为空：并发下已被别处处理）。 */
  parkedKinds: readonly AutoParkKind[];
}>;

/** 把任意异常压成可入日志的稳定原因：优先错误码，其次大写下划线风格的 message，最后错误名。 */
export function autoParkReasonOf(error: unknown): string {
  if (typeof error === "object" && error !== null) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && /^[A-Za-z0-9_.:-]{1,96}$/u.test(code)) {
      return code;
    }
    const message = (error as { message?: unknown }).message;
    if (
      typeof message === "string" &&
      /^[A-Z][A-Z0-9_]{2,95}$/u.test(message)
    ) {
      return message;
    }
    const name = (error as { name?: unknown }).name;
    if (typeof name === "string" && name.length > 0) return name.slice(0, 96);
  }
  return "UNKNOWN_ERROR";
}

/** 收银员会话失效：必须向上抛，由销售页清登录投影回登录页，不能当成「移交失败」回落。 */
export function isCurrentCashierRequiredError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  if ((error as { code?: unknown }).code === "CURRENT_CASHIER_REQUIRED") {
    return true;
  }
  return (
    error instanceof Error && error.message === "CURRENT_CASHIER_REQUIRED"
  );
}

export async function autoParkInterruptedRecovery(
  ports: Readonly<{
    payments: AutoParkParticipant | null;
    installments: AutoParkParticipant | null;
  }>,
  /**
   * 调用方刚探测过的结论：known = 已确认阻断的类型。
   * 先付款后分期，所以 known = installment 意味着付款刚探测为「无阻断」，直接跳过付款，避免重复探测。
   * 省略时两类都自己探测（完全幂等）。
   */
  known?: AutoParkKind,
): Promise<AutoParkResult> {
  const parkedKinds: AutoParkKind[] = [];
  const fail = (
    kind: AutoParkKind,
    stage: AutoParkStage,
    reason: string,
  ): AutoParkResult =>
    Object.freeze({
      parked: false,
      kind,
      stage,
      reason,
      parkedKinds: Object.freeze([...parkedKinds]),
    });
  // 先付款后分期：与销售页原有检查顺序一致，付款稳定之前不碰分期账本。
  const ordered: ReadonlyArray<readonly [AutoParkKind, AutoParkParticipant | null]> = [
    ["payment", ports.payments],
    ["installment", ports.installments],
  ];
  for (const [kind, port] of ordered) {
    if (!port) continue;
    if (known === "installment" && kind === "payment") continue;
    let blocking = known === kind;
    if (!blocking) {
      try {
        blocking = await port.hasRecoveryRequired();
      } catch (error: unknown) {
        if (isCurrentCashierRequiredError(error)) throw error;
        reportAutoParkError(kind, "probe", error);
        return fail(kind, "probe", autoParkReasonOf(error));
      }
    }
    // 幂等：这一类已经没有阻断（并发已处理 / 已移交过）就什么都不做。
    if (!blocking) continue;
    if (!port.autoParkInterrupted) {
      return fail(kind, "unsupported", "AUTO_PARK_UNSUPPORTED");
    }
    let outcome: AutoParkOutcome;
    try {
      outcome = await port.autoParkInterrupted();
    } catch (error: unknown) {
      if (isCurrentCashierRequiredError(error)) throw error;
      reportAutoParkError(kind, "park", error);
      return fail(kind, "park", autoParkReasonOf(error));
    }
    if (!outcome.parked) {
      return fail(kind, "park", outcome.reason ?? "AUTO_PARK_REJECTED");
    }
    // 复核：移交方法「没抛错」不等于阻断消失（例如现金 / 券未结没有移交路径）；仍阻断必须回落。
    let stillBlocking: boolean;
    try {
      stillBlocking = await port.hasRecoveryRequired();
    } catch (error: unknown) {
      if (isCurrentCashierRequiredError(error)) throw error;
      reportAutoParkError(kind, "recheck", error);
      return fail(kind, "recheck", autoParkReasonOf(error));
    }
    if (stillBlocking) {
      return fail(kind, "recheck", "AUTO_PARK_STILL_BLOCKING");
    }
    parkedKinds.push(kind);
  }
  const last = parkedKinds.length > 0 ? parkedKinds[parkedKinds.length - 1] : undefined;
  return Object.freeze({
    parked: true,
    ...(last ? { kind: last } : {}),
    parkedKinds: Object.freeze([...parkedKinds]),
  });
}

/**
 * 调用方（销售页）只记录了稳定原因码；这里补上原始异常对象（类型 / 消息 / 堆栈由中心日志统一脱敏、截断）。
 * 收银员会话失效会原样抛出，不走这里。
 */
function reportAutoParkError(kind: AutoParkKind, stage: AutoParkStage, error: unknown): void {
  reportSwallowedError({
    area: "payment-recovery",
    action: `auto-park-${stage}`,
    errorCode: autoParkReasonOf(error),
    error,
    context: { kind },
  });
}

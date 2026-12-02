import type { ApplicationLogDraft } from "./application-log";

/**
 * 「分期移交」中心日志：收银员把未结的分期续付 / 取消退款 / 作废 / 提货移交到恢复中心，或从恢复中心取回。
 * 用于事后核对「谁在什么时候把哪一笔挪开 / 取回」，门店反馈「分期单不见了」时能直接对上。
 *
 * 安全约束：只记阶段、动作类型、内部 actionId 与收银员 id，不含金额、客户资料、凭据或冻结命令。
 */
export type InstallmentParkEvent = Readonly<{
  /** park = 移交到恢复中心；unpark = 从恢复中心取回（随后进入原恢复流程）。 */
  stage: "park" | "unpark";
  /** repayment / cancel-refund / void / pickup。 */
  actionKind: string;
  /** 被移交记录的内部 id（actionId / operationGuid）。 */
  actionId: string;
  /** 当前实际操作的收银员 id。 */
  cashierId: string;
}>;

export type InstallmentParkReporter = (event: InstallmentParkEvent) => void;

export function toInstallmentParkLogDraft(
  event: InstallmentParkEvent,
): ApplicationLogDraft {
  return {
    level: "Information",
    message:
      event.stage === "park"
        ? "Installment action parked to the recovery center."
        : "Installment action taken back from the recovery center.",
    category: "installment.park",
    properties: {
      stage: event.stage,
      actionKind: event.actionKind.slice(0, 64),
      actionId: event.actionId.slice(0, 128),
      cashierId: event.cashierId.slice(0, 128),
    },
  };
}

/** 日志旁路绝不能影响分期流程：上报自身抛出的任何异常都在这里吞掉。 */
export function reportInstallmentPark(
  reporter: InstallmentParkReporter | undefined,
  event: InstallmentParkEvent,
): void {
  if (!reporter) return;
  try {
    reporter(event);
  } catch {
    // 中文注释：日志写入失败只丢这条移交记录，不影响移交 / 取回本身。
  }
}

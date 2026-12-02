import type { ApplicationLogDraft } from "./application-log";

/**
 * 「接管」中心日志：换班后，另一位收银员接手前一位收银员留下的未结退货 / 分期续付。
 *
 * 背景（2026-12-02 POS_1042_0047）：每台机器同时只允许一笔未结记录，换了收银员后旧人留下的那笔要能被
 * 有权限的新收银员恢复 / 结案；款项与单据仍记在原收银员名下，实际操作人只留在审计与这条日志里，
 * 以便事后核对「谁接手了谁的哪一笔」。
 *
 * 安全约束：只记内部 ID 与阶段名，不含金额、恢复密钥、卡片或凭据资料。
 */
export type TakeoverEvent = Readonly<{
  /** 业务域，决定中心日志类别：return → return.takeover、installment → installment.takeover。 */
  domain: "return" | "installment";
  /** 接管的动作阶段，如 recover、resolve:not-refunded、inspect-cash-repayment、confirm-cash-repayment。 */
  stage: string;
  /** 被接管记录的 id（退货 actionId / 分期续付 operationGuid 等内部 id）。 */
  actionId: string;
  /** 当前实际操作的收银员 id。 */
  takeoverCashierId: string;
  /** 原发起人（记录冻结的收银员）id。 */
  initiatorCashierId: string;
}>;

export type TakeoverReporter = (event: TakeoverEvent) => void;

export function toTakeoverLogDraft(event: TakeoverEvent): ApplicationLogDraft {
  return {
    level: "Information",
    message: `${event.domain === "return" ? "Return" : "Installment"} record taken over by another cashier.`,
    category: `${event.domain}.takeover`,
    properties: {
      stage: event.stage,
      actionId: event.actionId.slice(0, 128),
      takeoverCashierId: event.takeoverCashierId.slice(0, 128),
      initiatorCashierId: event.initiatorCashierId.slice(0, 128),
    },
  };
}

/** 日志旁路绝不能影响退货 / 分期流程：上报自身抛出的任何异常都在这里吞掉。 */
export function reportTakeover(
  reporter: TakeoverReporter | undefined,
  event: TakeoverEvent,
): void {
  if (!reporter) return;
  try {
    reporter(event);
  } catch {
    // 中文注释：日志写入失败只丢这条接管记录，不影响恢复 / 结案 / 续付本身。
  }
}

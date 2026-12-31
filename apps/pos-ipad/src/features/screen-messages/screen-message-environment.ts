import type { AppUpdateRestartDecision } from "@/features/app-updates/app-update-coordinator";

/** 一次环境采样：状态机据此决定大卡片还是消息条、紧急提示音响不响。 */
export type ScreenMessageEnvironment = Readonly<{
  /** 空闲：可以安全装更新（购物车为空、没有付款 / 刷卡 / 恢复在进行），并且不在付款页。 */
  idle: boolean;
  /** 刷卡 / 付款在进行：紧急消息的定时提示音此时不响。 */
  cardBusy: boolean;
  /**
   * 真的在收银：购物车有商品、在付款页或有没结清的付款。
   * 和「不空闲」不同：后台写库、打印小票、恢复未完都不算。点「先收银」之后只有它出现过，才算又收了一单。
   */
  selling: boolean;
}>;

/** 读不到交易安全判定时：按不空闲处理（只显示消息条，不弹大卡片）。 */
export const UNKNOWN_SCREEN_MESSAGE_ENVIRONMENT: ScreenMessageEnvironment =
  Object.freeze({ idle: false, cardBusy: false, selling: false });

/**
 * 只是后台在同步 / 更新目录：不算收银进行中（和「可选更新交易结束后再弹卡」同一口径）。
 * 每天的目录刷新可能跑几分钟，不能因此让一台没人用的收银机只显示消息条。
 */
const BACKGROUND_SYNC_REASONS = new Set<string>([
  "catalog-refresh-in-flight",
  "sync-audit-in-flight",
]);

/** 款已收完，只剩收尾：小票在打、钱箱在开、本机在落盘。能不能装更新要等它们，弹消息不用等。 */
const SALE_WRAP_UP_REASONS = new Set<string>([
  "pending-durable-write",
  "fulfilment-in-flight",
]);

/**
 * 把「可以安全装更新」的判定换算成收银屏消息要用的三个开关。
 *
 * - 空闲 = 判定安全（或只被后台同步拦着），并且不在付款页。
 *   收银页上正显示着刚收完的那一单（saleJustCompleted）时，收尾动作和已移交恢复中心的分期也不拦，
 *   这样付款一完成消息就弹，不会晚几秒、也不会因为一笔挂着的分期永远不弹。
 * - 刷卡进行中 = 在付款页，或有没结清的付款（待确认的刷卡、礼券撤销、分期扣款等）。
 *   已移交恢复中心的分期动作（installment-parked）会挂很多天，不算刷卡进行中，否则紧急消息永远不响。
 * - 在收银 = 购物车有商品，或刷卡 / 付款在进行。
 */
export function classifyScreenMessageEnvironment(
  decision: AppUpdateRestartDecision,
  onPaymentPage: boolean,
  saleJustCompleted = false,
): ScreenMessageEnvironment {
  const parkedInstallment =
    !decision.canRestart &&
    decision.reason === "unresolved-payment" &&
    decision.detail === "installment-parked";
  const unresolvedPayment =
    !decision.canRestart &&
    decision.reason === "unresolved-payment" &&
    !parkedInstallment;
  const safe =
    decision.canRestart ||
    BACKGROUND_SYNC_REASONS.has(decision.reason) ||
    (saleJustCompleted &&
      (parkedInstallment || SALE_WRAP_UP_REASONS.has(decision.reason)));
  const cardBusy = onPaymentPage || unresolvedPayment;
  return {
    idle: safe && !onPaymentPage,
    cardBusy,
    selling: cardBusy || decision.reason === "active-cart",
  };
}

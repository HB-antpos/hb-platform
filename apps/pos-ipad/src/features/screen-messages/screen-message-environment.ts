import type { AppUpdateRestartDecision } from "@/features/app-updates/app-update-coordinator";

/** 一次环境采样：状态机据此决定大卡片还是消息条、紧急提示音响不响。 */
export type ScreenMessageEnvironment = Readonly<{
  /** 空闲：可以安全装更新（购物车为空、没有付款 / 刷卡 / 恢复在进行），并且不在付款页。 */
  idle: boolean;
  /** 刷卡 / 付款在进行：紧急消息的定时提示音此时不响。 */
  cardBusy: boolean;
}>;

/** 读不到交易安全判定时：按不空闲处理（只显示消息条，不弹大卡片）。 */
export const UNKNOWN_SCREEN_MESSAGE_ENVIRONMENT: ScreenMessageEnvironment =
  Object.freeze({ idle: false, cardBusy: false });

/**
 * 只是后台在同步 / 更新目录：不算收银进行中（和「可选更新交易结束后再弹卡」同一口径）。
 * 每天的目录刷新可能跑几分钟，不能因此让一台没人用的收银机只显示消息条。
 */
const BACKGROUND_SYNC_REASONS = new Set<string>([
  "catalog-refresh-in-flight",
  "sync-audit-in-flight",
]);

/**
 * 把「可以安全装更新」的判定换算成收银屏消息要用的两个开关。
 *
 * - 空闲 = 判定安全（或只被后台同步拦着），并且不在付款页。
 * - 刷卡进行中 = 在付款页，或有没结清的付款（待确认的刷卡、礼券撤销、分期扣款等）。
 *   已移交恢复中心的分期动作（installment-parked）会挂很多天，不算刷卡进行中，否则紧急消息永远不响。
 */
export function classifyScreenMessageEnvironment(
  decision: AppUpdateRestartDecision,
  onPaymentPage: boolean,
): ScreenMessageEnvironment {
  const safe =
    decision.canRestart || BACKGROUND_SYNC_REASONS.has(decision.reason);
  const unresolvedPayment =
    !decision.canRestart &&
    decision.reason === "unresolved-payment" &&
    decision.detail !== "installment-parked";
  return {
    idle: safe && !onPaymentPage,
    cardBusy: onPaymentPage || unresolvedPayment,
  };
}

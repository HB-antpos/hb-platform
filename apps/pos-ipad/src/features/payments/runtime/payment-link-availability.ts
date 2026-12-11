import type { PaymentProvider } from "@/core/contracts";
import type { PosLinkState } from "@/core/runtime/pos-link-state";

/** 支付方式因联网状态暂时不能用的原因。 */
export type PaymentLinkBlocker = "SERVER_UNREACHABLE" | "NETWORK_UNAVAILABLE";

/**
 * 联网状态对新付款的限制（只拦新发起的付款，已经发出去的付款照常恢复）：
 *
 * | 状态                         | 能用                                       | 不能用                         |
 * | 有网络、连不上我们的服务器   | 现金、手动刷卡、Zeller、Square 直连        | 购物券、Linkly、没开直连的 Square |
 * | 完全没有网络                 | 现金、手动刷卡                             | 其余全部                       |
 *
 * 为什么要提前拦：购物券和经服务器的刷卡在服务器断开时照样能点，请求发出去才失败，
 * 这时已经分不清对方收没收到，付款会被判成「结果未知」，收银员被锁进恢复流程。
 *
 * `squareDirectReady`：本机此刻能不能绕过我们的服务器直接向 Square 收款（开关打开且令牌有效）。
 */
export function paymentLinkBlocker(
  provider: PaymentProvider,
  link: PosLinkState,
  squareDirectReady: () => boolean,
): PaymentLinkBlocker | null {
  // 检查中不拦：探测几秒内就有结果，不能因为还没探测完就把刷卡全部禁掉。
  if (link === "online" || link === "checking") return null;
  // 手动刷卡在独立刷卡机上完成，收银端只记账，任何联网状态都能用。
  if (provider === "manual-card") return null;
  if (link === "no-network") return "NETWORK_UNAVAILABLE";
  // 以下是「有网络、连不上我们的服务器」。
  if (provider === "zeller") return null;
  if (provider === "square") {
    return squareDirectReady() ? null : "SERVER_UNREACHABLE";
  }
  return "SERVER_UNREACHABLE";
}

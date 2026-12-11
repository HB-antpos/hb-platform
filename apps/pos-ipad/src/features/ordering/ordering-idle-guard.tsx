import { usePathname } from "expo-router";
import { useEffect } from "react";
import { AppState } from "react-native";

import { signOutOrderingNative } from "./ordering-auth";
import { ORDERING_IDLE_TIMEOUT_MS } from "./ordering-config";
import { useOrderingSessionStore } from "./ordering-session-store";

/** 订货工作台的路由；人在这一页时由工作台自己计时（它能在网页窗口里作废会话，并显示倒计时）。 */
const ORDERING_WORKBENCH_PATH = "/ordering";

/** 不在订货页时多久查一次：到点后最多晚这么久退出，对 60 分钟的期限可以忽略。 */
export const ORDERING_AWAY_CHECK_INTERVAL_MS = 15_000;

/** 距上次操作是否已满闲置期限。 */
export function isOrderingIdleExpired(lastActivityAt: number, nowMs: number): boolean {
  return nowMs - lastActivityAt >= ORDERING_IDLE_TIMEOUT_MS;
}

export type OrderingIdleGuardProps = Readonly<{
  /** 测试注入。 */
  now?: () => number;
  signOutNative?: () => Promise<void>;
}>;

/**
 * 订货账号的全局闲置守卫：员工点「去收银」离开订货页后账号还留着，这里接着计时。
 *
 * 中文注释：
 * 1. 只在「订货已登录、且当前不在订货页」时工作；在订货页时什么也不做，避免和工作台重复退出。
 * 2. 到点只清本机的订货登录、尽力作废服务器会话，**不跳转页面**：这时员工多半正在收银，不能打断。
 *    首页的订货卡片读同一个登录状态，会自己变回「订货账号登录」。
 * 3. 网页窗口这时已经关掉，只能走原生兜底作废（网页轮换过的 Cookie 原生这份可能偏旧，作废不掉时
 *    服务器会话等自然过期）；本机登录已清，再进订货必须重新输账号密码。
 * 4. App 切到后台时定时器可能被系统暂停，回到前台时按真实时间再查一次。
 */
export function OrderingIdleGuard({
  now = Date.now,
  signOutNative = signOutOrderingNative,
}: OrderingIdleGuardProps) {
  const signedIn = useOrderingSessionStore((state) => state.user !== null);
  const pathname = usePathname();
  const away = signedIn && pathname !== ORDERING_WORKBENCH_PATH;

  useEffect(() => {
    if (!away) return undefined;
    const check = () => {
      const session = useOrderingSessionStore.getState();
      if (!session.user || !isOrderingIdleExpired(session.lastActivityAt, now())) return;
      session.signOut();
      void signOutNative();
    };
    check();
    const timer = setInterval(check, ORDERING_AWAY_CHECK_INTERVAL_MS);
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") check();
    });
    return () => {
      clearInterval(timer);
      subscription.remove();
    };
  }, [away, now, signOutNative]);

  return null;
}

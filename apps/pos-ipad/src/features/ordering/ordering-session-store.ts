import { create } from "zustand";

import type { OrderingUser } from "./ordering-auth";

/**
 * 订货模式当前登录的员工（只在内存里）。
 *
 * 中文注释：
 * - 故意不落盘——App 被划掉或重启后必须重新登录，共用的 iPad 上不会一直挂着某个员工的账号。
 * - 收银员登录状态在 cashier-login-store，两边互不影响。
 * - lastActivityAt 记员工最后一次操作订货的时间（毫秒）：订货工作台有操作时写入；
 *   员工点「去收银」离开订货页后，全局闲置守卫（ordering-idle-guard）拿它接着算 60 分钟。
 *   没人订阅这个字段，写入不会引起界面重绘。
 */
type OrderingSessionState = Readonly<{
  user: OrderingUser | null;
  lastActivityAt: number;
  signIn(user: OrderingUser): void;
  signOut(): void;
  /** 记一次操作；at 缺省取当前时间。没登录时不记。 */
  touch(at?: number): void;
}>;

export const useOrderingSessionStore = create<OrderingSessionState>((set, get) => ({
  user: null,
  lastActivityAt: 0,
  signIn: (user) => set({ user, lastActivityAt: Date.now() }),
  signOut: () => set({ user: null, lastActivityAt: 0 }),
  touch: (at) => {
    if (get().user) set({ lastActivityAt: at ?? Date.now() });
  },
}));

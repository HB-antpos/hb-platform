/**
 * 离开订货页（去收银 / 退出 / 登录页点返回）时该回到哪一页。纯函数，不依赖路由库，方便单测。
 *
 * 中文注释：
 * 1. 订货页有两种进法：从首页进（下面没有收银页），或从收银页「更多 › 订货」进（收银页还压在下面）。
 * 2. 只要收银页还压在下面，一律回到它：不能再开一个新的收银页盖上去，否则会有两个收银页同时挂着。
 *    那时收银员要是已经被退出，收银页自己会在重新显示时跳去登录页，这里不用管。
 * 3. 下面没有收银页时：「去收银」按收银入口的判定走（收银员登录页或收银页）；退出 / 返回回首页。
 */

/** 带侧栏的收银页面分组在根路由栈里的名字（app/(pos)）。 */
export const POS_SHELL_ROUTE_NAME = "(pos)";

export type OrderingLeaveIntent = "cashier" | "sign-out" | "back";

export type OrderingLeaveHref = "/" | "/sales" | "/login";

type RootStackStateLike = Readonly<{
  routes?: readonly Readonly<{ name: string }>[];
}>;

/** 根路由栈里是否还压着收银页面分组。拿不到路由状态（测试、单独渲染）时按没有处理。 */
export function isSalesShellMounted(state: RootStackStateLike | null | undefined): boolean {
  return state?.routes?.some((route) => route.name === POS_SHELL_ROUTE_NAME) ?? false;
}

/**
 * @param cashierRoute 收银入口的判定结果（resolvePosEntryRoute）：
 *   "/sales" 收银员已登录、"/login" 待收银员登录、"/registration" 设备还没注册好、null 运行环境没就绪。
 * @returns 要去的页面；null 表示没有收银可去（只订货的平板），调用方不显示「去收银」。
 */
export function resolveOrderingLeaveHref(
  input: Readonly<{
    intent: OrderingLeaveIntent;
    salesShellMounted: boolean;
    cashierRoute: string | null;
  }>,
): OrderingLeaveHref | null {
  if (input.salesShellMounted) return "/sales";
  if (input.intent !== "cashier") return "/";
  return input.cashierRoute === "/sales" || input.cashierRoute === "/login" ? input.cashierRoute : null;
}

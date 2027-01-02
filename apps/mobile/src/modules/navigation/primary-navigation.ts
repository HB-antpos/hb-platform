import type { LogBadgeLevel } from "../legacy-employee-logs/types";
import { FACE_HUB_ROUTE_NAME, isLegacyFaceRouteName } from "./face-hub";

export type PrimaryNavigationKey =
  | "workbench"
  | "scan"
  | "attendance"
  | "chat"
  | "reports"
  | "me";

export interface PrimaryNavigationItem {
  key: PrimaryNavigationKey;
  targetRouteName:
    | "workbench"
    | "product-query"
    | "attendance-personal"
    | "chat"
    | "reports"
    | "settings";
  labelKey:
    | "tabs.workbench"
    | "tabs.scan"
    | "tabs.checkIn"
    | "tabs.chat"
    | "tabs.reports"
    | "tabs.me";
  icon:
    | "view-dashboard-outline"
    | "barcode-scan"
    | "clock-outline"
    | "forum-outline"
    | "chart-box-outline"
    | "account-circle-outline";
  active: boolean;
}

export type PrimaryNavigationAction = "none" | "dismiss-to" | "navigate";

export function resolvePrimaryNavigationAction(
  activeRouteName: string | undefined,
  item: PrimaryNavigationItem
): PrimaryNavigationAction {
  if (activeRouteName === item.targetRouteName) {
    return "none";
  }

  if (item.key === "workbench" || item.active) {
    return "dismiss-to";
  }

  return "navigate";
}

interface BuildPrimaryNavigationOptions {
  activeRouteName?: string;
  visibleRouteNames: Iterable<string>;
  isDeviceMode?: boolean;
}

const ATTENDANCE_CONTEXT_ROUTE_NAMES = new Set([
  "attendance",
  "attendance-personal",
  "attendance-management",
  // 工时统计与其单人明细、申请假期都是考勤子页，继续高亮「考勤」。
  "attendance-hours",
  "attendance-hours-detail",
  "attendance-overtime",
  "attendance-overtime-shifts",
  "attendance-leave",
  "attendance-leave-paid",
]);
const ME_CONTEXT_ROUTE_NAMES = new Set(["employee-profile", "settings"]);
// 促销海报编辑 / 待打印都从扫码查询页进入，属于扫码子页，继续高亮「扫码查询」。
const SCAN_CONTEXT_ROUTE_NAMES = new Set([
  "product-query",
  "promo-poster-editor",
  "promo-poster-queue",
]);

function resolveActivePrimaryKey(routeName: string | undefined): PrimaryNavigationKey {
  if (routeName && SCAN_CONTEXT_ROUTE_NAMES.has(routeName)) {
    return "scan";
  }

  // 商品进销、仓库商品进销、订单拣货、POS 订单查询、员工操作日志、日结记录、自动价格策略、特殊商品分类、收银端设置、收银屏消息、人脸比对（合并入口 face-hub 与保留的旧三个路由）与通知收件箱都从工作台进入，是子页，不额外占用一级导航。
  if (
    routeName === "product-insights" ||
    routeName === "warehouse-picking" ||
    routeName === "packing" ||
    routeName === "warehouse-packing" ||
    routeName === "warehouse-product-insights" ||
    routeName === "sales-orders" ||
    routeName === "legacy-employee-logs" ||
    routeName === "daily-closes" ||
    routeName === "pricing-strategies" ||
    routeName === "special-product-categories" ||
    routeName === "pos-settings" ||
    routeName === "pos-messages" ||
    routeName === "mail" ||
    routeName === "supplier-assistant" ||
    routeName === FACE_HUB_ROUTE_NAME ||
    isLegacyFaceRouteName(routeName) ||
    routeName === "notifications"
  ) {
    return "workbench";
  }

  if (routeName && ATTENDANCE_CONTEXT_ROUTE_NAMES.has(routeName)) {
    return "attendance";
  }

  if (routeName === "chat") {
    return "chat";
  }

  if (routeName === "reports") {
    return "reports";
  }

  if (routeName && ME_CONTEXT_ROUTE_NAMES.has(routeName)) {
    return "me";
  }

  return "workbench";
}

// 全屏作业页：PDA 小屏上底部留给页面自己的操作栏（如“完成拣货”），不显示全局底栏。
// 创建 / 修改加班页底部是固定的提交、撤销按钮；选班次页没有，仍显示全局底栏。
// 申请假期的两个子页底部有固定的提交按钮，与拣货一样隐藏一级导航，避免按钮被压住。
// 扫码打包同样是 PDA 全屏作业（底部是「封箱并打印标签」等操作栏）。
// 订货助手整页是供应商网页，手机屏幕上把底栏的高度也留给网页。
// 设备管家的策略编辑底部是「未保存 N 处 / 核对并保存」栏；开通新平板的填写页底部是「生成开通码」按钮。
// 收银屏消息的三个页面底部都是固定按钮（发新消息 / 发送到 N 台设备 / 撤回消息 · 再发一次），整个栈都不显示全局底栏。
// 群聊的聊天页底部是输入栏；群聊列表仍显示全局底栏。
// 拍本人头像是全屏相机；审核头像底部是退回、通过。
// 贺卡填数量页底部是合计和提交按钮；任务列表仍显示全局底栏。
// 分店库存：录数量页底部是数字键盘，提交前核对、自用损耗登记底部是提交按钮；盘点区域和盘点记录仍显示全局底栏。
// 订货推荐的供应商明细底部是合计和「已下单 / 加进购物车」；供应商列表仍显示全局底栏。
const FULL_SCREEN_TASK_ROUTE_PREFIXES = ["/warehouse-picking", "/packing", "/warehouse-packing", "/attendance-leave", "/attendance-leave-paid", "/attendance-overtime", "/supplier-assistant", "/device-agent/policy", "/device-agent/enroll", "/pos-messages", "/mail", "/chat/room", "/chat/new", "/chat/info", "/chat/members", "/chat/add-members", "/chat/call-people", "/chat/calls", "/chat/call-check", "/chat/new-direct", "/chat/direct-info", "/chat/history", "/employee-avatar", "/employee-avatar-review", "/seasonal-card-count", "/store-inventory/receipt", "/store-inventory/count", "/store-inventory/count-review", "/store-inventory/adjust", "/store-reorder/supplier"] as const;

export function shouldHidePrimaryTabBar(pathname: string | null | undefined) {
  if (!pathname) return false;
  return FULL_SCREEN_TASK_ROUTE_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
  );
}

export function buildPrimaryNavigation({
  activeRouteName,
  visibleRouteNames,
  isDeviceMode = false,
}: BuildPrimaryNavigationOptions): PrimaryNavigationItem[] {
  const visibleRoutes = new Set(visibleRouteNames);
  const visiblePrimaryKeys = new Set<PrimaryNavigationKey>(["workbench", "me"]);

  if (visibleRoutes.has("product-query")) {
    visiblePrimaryKeys.add("scan");
  }
  if (!isDeviceMode && visibleRoutes.has("attendance-personal")) {
    visiblePrimaryKeys.add("attendance");
  }
  if (!isDeviceMode && visibleRoutes.has("chat")) {
    visiblePrimaryKeys.add("chat");
  }
  if (!isDeviceMode && visibleRoutes.has("reports")) {
    visiblePrimaryKeys.add("reports");
  }

  const requestedActiveKey = resolveActivePrimaryKey(activeRouteName);
  const activeKey = visiblePrimaryKeys.has(requestedActiveKey)
    ? requestedActiveKey
    : "workbench";
  const items: PrimaryNavigationItem[] = [
    {
      key: "workbench",
      targetRouteName: "workbench",
      labelKey: "tabs.workbench",
      icon: "view-dashboard-outline",
      active: activeKey === "workbench",
    },
  ];

  // 底栏只呈现当前会话真正可进入的主入口；工作台和我的保留为本地安全壳。
  if (visiblePrimaryKeys.has("scan")) {
    items.push({
      key: "scan",
      targetRouteName: "product-query",
      labelKey: "tabs.scan",
      icon: "barcode-scan",
      active: activeKey === "scan",
    });
  }

  if (visiblePrimaryKeys.has("attendance")) {
    items.push({
      key: "attendance",
      targetRouteName: "attendance-personal",
      labelKey: "tabs.checkIn",
      icon: "clock-outline",
      active: activeKey === "attendance",
    });
  }

  if (visiblePrimaryKeys.has("chat")) {
    items.push({
      key: "chat",
      targetRouteName: "chat",
      labelKey: "tabs.chat",
      icon: "forum-outline",
      active: activeKey === "chat",
    });
  }

  if (visiblePrimaryKeys.has("reports")) {
    items.push({
      key: "reports",
      targetRouteName: "reports",
      labelKey: "tabs.reports",
      icon: "chart-box-outline",
      active: activeKey === "reports",
    });
  }

  items.push({
    key: "me",
    targetRouteName: "settings",
    labelKey: "tabs.me",
    icon: "account-circle-outline",
    active: activeKey === "me",
  });

  return items;
}

interface ResolveMeTabLabelOptions {
  fullName?: string | null;
  username?: string | null;
  isDeviceMode?: boolean;
  fallbackLabel: string;
}

/**
 * 底栏「我的」直接显示当前登录人，方便在共用设备上一眼确认账号。
 * 优先姓名，其次用户名；设备模式没有个人账号，或两者都为空时回落到「我的」。
 */
export function resolveMeTabLabel({
  fullName,
  username,
  isDeviceMode = false,
  fallbackLabel,
}: ResolveMeTabLabelOptions): string {
  if (isDeviceMode) {
    return fallbackLabel;
  }

  return fullName?.trim() || username?.trim() || fallbackLabel;
}

// ───────────── 底部导航徽标（红色数字） ─────────────

/** 徽标封顶值：超过显示「99+」（与设计稿、工作台入口角标一致）。 */
export const PRIMARY_TAB_BADGE_MAX = 99;

/** 供底部导航徽标使用的各类计数：「工作台」页签挂「黑名单命中未读数」，「群聊」页签挂未读消息数。 */
export interface PrimaryTabBadgeCounts {
  /** 当前登录人还没看的「不受欢迎命中」通知数（只有持 FaceMatch.Unwelcome.Notify 的人才会 > 0）。 */
  faceHitUnreadCount: number;
  /** 员工操作日志圆点级别（红 = 有危险操作待核查，橙 = 有异常待核查）；没有权限或没有待核查时为 null / 缺省。 */
  legacyLogBadgeLevel?: LogBadgeLevel | null;
  /** 群聊未读消息数，不含开了免打扰的群。 */
  chatUnreadCount?: number;
}

/** 把计数规整成非负整数：负数、NaN、Infinity 一律按 0。 */
function normalizeBadgeCount(count: number): number {
  return Number.isFinite(count) && count > 0 ? Math.trunc(count) : 0;
}

/** 徽标文字：> 0 才有；超过 99 显示「99+」；否则 null（不显示徽标）。 */
export function formatUnreadBadgeText(count: number, max: number = PRIMARY_TAB_BADGE_MAX): string | null {
  const safe = normalizeBadgeCount(count);
  if (safe <= 0) return null;
  return safe > max ? `${max}+` : String(safe);
}

export interface PrimaryTabBadge {
  /** 真实数字（给无障碍标签读，不封顶）。 */
  count: number;
  /** 徽标上显示的文字（已封顶）。 */
  text: string;
}

/**
 * 某个一级页签要不要挂徽标、挂什么。
 * 「工作台」：工作台里的「人脸比对」入口行有同一个数字，底部导航把它带到每个页面上。
 * 「群聊」：未读消息数，和群聊列表里「未读」的数字一致。
 */
export function resolvePrimaryTabBadge(
  key: PrimaryNavigationKey,
  counts: PrimaryTabBadgeCounts,
): PrimaryTabBadge | null {
  if (key !== "workbench" && key !== "chat") return null;
  const count = normalizeBadgeCount(key === "chat" ? counts.chatUnreadCount ?? 0 : counts.faceHitUnreadCount);
  const text = formatUnreadBadgeText(count);
  return text ? { count, text } : null;
}

/**
 * 「工作台」页签的圆点（无数字）：员工操作日志是工作台子页，不进工作台也要能看到提醒。
 * 数字徽标优先——已有人脸命中未读数字时不叠加圆点（数字在先，进入工作台后再看日志入口的圆点）。
 */
export function resolvePrimaryTabDot(
  key: PrimaryNavigationKey,
  counts: PrimaryTabBadgeCounts,
): LogBadgeLevel | null {
  if (key !== "workbench") return null;
  if (resolvePrimaryTabBadge(key, counts)) return null;
  return counts.legacyLogBadgeLevel ?? null;
}

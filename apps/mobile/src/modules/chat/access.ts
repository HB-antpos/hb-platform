// 谁能用群聊：个人账号、有「使用群聊」权限、装的是带群聊的安装包。
import { compareVersions } from "@/modules/device-management/version-state";
import { CHAT_ROUTE_NAME } from "./routes";

export const CHAT_USE_PERMISSION = "Chat.Use";

/** 从这个安装包版本起才有群聊：它是第一个声明了麦克风用途的包（语音消息要用）。 */
export const CHAT_MIN_PACKAGE_VERSION = "1.0.17";

/** 版本号读不到或认不出来时按旧包处理。 */
export const isChatPackageVersion = (version: string | null | undefined): boolean =>
  (compareVersions(version, CHAT_MIN_PACKAGE_VERSION) ?? -1) >= 0;

export interface ChatAccessInput {
  isAuthenticated: boolean;
  sessionKind: string | null;
  isReviewGuard: boolean;
  hasPermission: (permission: string) => boolean;
  isAvailable: boolean;
}

/** 设备会话和设备绑定账号都不行：群聊服务只收个人账号的令牌。审核会话完全离线，也不行。 */
export function canUseChat({ isAuthenticated, sessionKind, isReviewGuard, hasPermission, isAvailable }: ChatAccessInput): boolean {
  return isAuthenticated && sessionKind === "account" && !isReviewGuard && isAvailable && hasPermission(CHAT_USE_PERMISSION);
}

/** 后端菜单只看权限，不知道这台手机装的是哪个安装包、是哪种会话，所以在本机再筛一次。 */
export const filterChatRoutes = (routeNames: readonly string[], allowed: boolean): string[] =>
  routeNames.filter((routeName) => allowed || routeName !== CHAT_ROUTE_NAME);

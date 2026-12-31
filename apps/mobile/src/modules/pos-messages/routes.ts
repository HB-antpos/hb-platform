// 收银屏消息子页面的路径与参数、react-query 键、通知类型。纯字符串拼装，不依赖 expo-router。
import type { PosMessageListStatus } from "./types";

export const POS_MESSAGES_ROUTES = {
  home: "/pos-messages",
  compose: "/pos-messages/new",
  detail: "/pos-messages/detail",
} as const;

/**
 * 后端 AppNotificationTypes 里「收银设备上有人确认了你发的消息」的类型（发给发送人）。
 * 站内通知与系统推送的 data 都带 messageId；去向判定见 notifications/logic.ts 与 push/push-routing.ts。
 */
export const POS_MESSAGE_NOTIFICATION_TYPE_ACKNOWLEDGED = "pos-message.acknowledged";

const MESSAGE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * 消息编号是小写 guid（36 位，带连字符）。路由参数、通知 data 都按不可信输入处理：
 * 去空白、转小写后必须是 guid 才用，否则返回 null，不拼进请求路径。
 */
export function normalizePosMessageId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  return MESSAGE_ID_PATTERN.test(normalized) ? normalized : null;
}

export function buildPosMessageDetailHref(messageId: string): string {
  return `${POS_MESSAGES_ROUTES.detail}?id=${encodeURIComponent(messageId)}`;
}

/** 写消息页；from 给了原消息编号 = 「再发一次」，页面会带上原消息的内容（图片不带）。 */
export function buildPosMessageComposeHref(fromMessageId?: string | null): string {
  return fromMessageId ? `${POS_MESSAGES_ROUTES.compose}?from=${encodeURIComponent(fromMessageId)}` : POS_MESSAGES_ROUTES.compose;
}

/** expo-router 的搜索参数可能是 string | string[] | undefined，统一取第一个非空值。 */
export function firstParam(value: string | string[] | undefined): string {
  const candidate = Array.isArray(value) ? value[0] : value;
  return typeof candidate === "string" ? candidate : "";
}

// react-query 键：收银屏消息的数据都挂在 ["pos-messages"] 下，发送 / 撤回后整组失效。
export const posMessageKeys = {
  all: ["pos-messages"] as const,
  stores: () => ["pos-messages", "stores"] as const,
  devices: (storeCode: string) => ["pos-messages", "devices", storeCode] as const,
  lists: () => ["pos-messages", "list"] as const,
  list: (status: PosMessageListStatus) => ["pos-messages", "list", status] as const,
  detail: (messageId: string) => ["pos-messages", "detail", messageId] as const,
};

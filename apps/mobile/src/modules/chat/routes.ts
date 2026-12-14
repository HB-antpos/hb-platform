// 群聊页面的路径、react-query 键。纯字符串拼装，不依赖 expo-router。
export const CHAT_ROUTE_NAME = "chat";

export const CHAT_ROUTES = {
  list: "/chat",
  room: "/chat/room",
} as const;

const CONVERSATION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** 路由参数按不可信输入处理：必须是 guid 才用，否则返回 null，不拼进请求路径。 */
export function normalizeConversationId(value: string | string[] | undefined): string | null {
  const candidate = Array.isArray(value) ? value[0] : value;
  const normalized = candidate?.trim().toLowerCase() ?? "";
  return CONVERSATION_ID_PATTERN.test(normalized) ? normalized : null;
}

export function buildChatRoomHref(conversationId: string): string {
  return `${CHAT_ROUTES.room}?id=${encodeURIComponent(conversationId)}`;
}

/**
 * 键里带账号编号：退出登录和换账号会清空全部缓存，但正在路上的请求可能在清空之后才回来，
 * 带上账号编号就不会写进下一个人的数据里。
 */
export const chatKeys = {
  all: (userGuid: string) => ["chat", userGuid] as const,
  conversations: (userGuid: string) => ["chat", userGuid, "conversations"] as const,
  search: (userGuid: string, keyword: string) => ["chat", userGuid, "search", keyword] as const,
  detail: (userGuid: string, conversationId: string) => ["chat", userGuid, "detail", conversationId] as const,
  messages: (userGuid: string, conversationId: string) => ["chat", userGuid, "messages", conversationId] as const,
  outbox: (userGuid: string, conversationId: string) => ["chat", userGuid, "outbox", conversationId] as const,
};

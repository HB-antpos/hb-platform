// 群聊页面的路径、react-query 键。纯字符串拼装，不依赖 expo-router。
export const CHAT_ROUTE_NAME = "chat";

export const CHAT_ROUTES = {
  list: "/chat",
  room: "/chat/room",
  create: "/chat/new",
  info: "/chat/info",
  members: "/chat/members",
  addMembers: "/chat/add-members",
  callPeople: "/chat/call-people",
  calls: "/chat/calls",
  callCheck: "/chat/call-check",
  newDirect: "/chat/new-direct",
  directInfo: "/chat/direct-info",
  history: "/chat/history",
} as const;

const CONVERSATION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** 路由参数按不可信输入处理：必须是 guid 才用，否则返回 null，不拼进请求路径。 */
export function normalizeConversationId(value: string | string[] | undefined): string | null {
  const candidate = Array.isArray(value) ? value[0] : value;
  const normalized = candidate?.trim().toLowerCase() ?? "";
  return CONVERSATION_ID_PATTERN.test(normalized) ? normalized : null;
}

/** 和服务端 ConversationService 的上限一致。 */
export const MAX_NAME_LENGTH = 50;
export const MAX_NOTICE_LENGTH = 2000;

const withId = (route: string) => (conversationId: string) => `${route}?id=${encodeURIComponent(conversationId)}`;

export const buildChatRoomHref = withId(CHAT_ROUTES.room);
export const buildChatInfoHref = withId(CHAT_ROUTES.info);
export const buildChatMembersHref = withId(CHAT_ROUTES.members);
export const buildChatAddMembersHref = withId(CHAT_ROUTES.addMembers);
export const buildChatCallPeopleHref = withId(CHAT_ROUTES.callPeople);
export const buildDirectInfoHref = withId(CHAT_ROUTES.directInfo);
export const buildChatHistoryHref = withId(CHAT_ROUTES.history);
/** 打开聊天页并跳到第几条。 */
export const buildChatRoomAtHref = (conversationId: string, seq: number) => `${buildChatRoomHref(conversationId)}&seq=${seq}`;

/** 同样按不可信输入处理：不是正整数就当没有。 */
export function normalizeSeq(value: string | string[] | undefined): number | null {
  const seq = Number(Array.isArray(value) ? value[0] : value);
  return Number.isSafeInteger(seq) && seq > 0 ? seq : null;
}

/**
 * 键里带账号编号：退出登录和换账号会清空全部缓存，但正在路上的请求可能在清空之后才回来，
 * 带上账号编号就不会写进下一个人的数据里。
 */
export const chatKeys = {
  all: (userGuid: string) => ["chat", userGuid] as const,
  conversations: (userGuid: string) => ["chat", userGuid, "conversations"] as const,
  search: (userGuid: string, keyword: string, includeOthers: boolean) => ["chat", userGuid, "search", keyword, includeOthers] as const,
  detail: (userGuid: string, conversationId: string) => ["chat", userGuid, "detail", conversationId] as const,
  messages: (userGuid: string, conversationId: string) => ["chat", userGuid, "messages", conversationId] as const,
  me: (userGuid: string) => ["chat", userGuid, "me"] as const,
  /** conversationId 为空是建群时选人。 */
  directory: (userGuid: string, conversationId: string | null) => ["chat", userGuid, "directory", conversationId] as const,
  stores: (userGuid: string) => ["chat", userGuid, "stores"] as const,
  directPeople: (userGuid: string) => ["chat", userGuid, "directPeople"] as const,
  /** 对讲状态放在 all 下面：重新连上时跟着一起重取。 */
  intercom: (userGuid: string) => ["chat", userGuid, "intercom"] as const,
  intercomMembers: (userGuid: string) => ["chat", userGuid, "intercomMembers"] as const,
  /** 这个群里每个人能不能打。放在 all 下面：重新连上时跟着一起重取。 */
  callPeople: (userGuid: string, conversationId: string) => ["chat", userGuid, "callPeople", conversationId] as const,
  callRecords: (userGuid: string) => ["chat", userGuid, "callRecords"] as const,
  /** 不放在 all 下面：重新连上时会把 all 全部重取，图片换了新地址就会整屏重新加载一遍。 */
  attachment: (userGuid: string, attachmentId: string) => ["chatAttachment", userGuid, attachmentId] as const,
  outbox: (userGuid: string, conversationId: string) => ["chat", userGuid, "outbox", conversationId] as const,
  /** 门店群顶上的排班。放在 all 下面：重新连上时跟着一起重取。 */
  roster: (userGuid: string, conversationId: string) => ["chat", userGuid, "roster", conversationId] as const,
  /** 点过翻译的消息，按消息编号放；只在本机内存里，退出登录跟着全部缓存一起清掉。 */
  translations: (userGuid: string, conversationId: string) => ["chat", userGuid, "translations", conversationId] as const,
  /** 跳到以前的消息时另开的那一段，只在本机内存里；撤回和已读事件会一并改它。 */
  history: (userGuid: string, conversationId: string) => ["chat", userGuid, "history", conversationId] as const,
  /** 查找聊天记录：选的条件和找到的消息都放在它下面。 */
  lookup: (userGuid: string, conversationId: string) => ["chat", userGuid, "lookup", conversationId] as const,
};

// 群聊接口的错误。错误码来自 BlazorApp.Chat 的 ChatErrorCodes，界面按错误码显示中英文提示，不直接显示后端文案。
import { unwrapApiEnvelope } from "@/shared/api/api-envelope";

/** 没收到群聊服务的回答：断网、超时、线路故障。 */
export const CHAT_NETWORK_ERROR = "CHAT_NETWORK";
/** 请求发出后登录的账号变了，结果作废。 */
export const ACCOUNT_SESSION_CHANGED = "ACCOUNT_SESSION_CHANGED";

export class ChatError extends Error {
  constructor(readonly code: string, readonly status: number | null = null) {
    super(code);
    this.name = "ChatError";
  }
}

export interface HttpFailure {
  status: number | null;
  data: unknown;
}

/** 错误内容不带消息正文和令牌，只留错误码和状态码。 */
export function toChatError(failure: HttpFailure): ChatError {
  if (failure.status === null) return new ChatError(CHAT_NETWORK_ERROR);
  try {
    unwrapApiEnvelope(failure.data);
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string") return new ChatError(code, failure.status);
  }
  // 不是群聊服务自己的回答，比如 Nginx 连不上群聊机器时的 502。
  return new ChatError(failure.status >= 500 ? "CHAT_UNAVAILABLE" : "CHAT_SERVER_ERROR", failure.status);
}

const ERROR_KEYS: Record<string, string> = {
  [CHAT_NETWORK_ERROR]: "errors.network",
  CHAT_UNAVAILABLE: "errors.unavailable",
  CHAT_AUTH_UNAVAILABLE: "errors.unavailable",
  CHAT_UNAUTHORIZED: "errors.unauthorized",
  CHAT_FORBIDDEN: "errors.forbidden",
  CHAT_CONVERSATION_NOT_FOUND: "errors.conversationNotFound",
  CHAT_MESSAGE_NOT_FOUND: "errors.messageNotFound",
  CHAT_SEND_NOT_ALLOWED: "errors.sendNotAllowed",
  CHAT_RECALL_EXPIRED: "errors.recallExpired",
  CHAT_TOO_MANY_REQUESTS: "errors.tooManyRequests",
};

export const chatErrorKeyOfCode = (code: string | null): string => (code && ERROR_KEYS[code]) || "errors.generic";

export const chatErrorKey = (error: unknown): string => chatErrorKeyOfCode(error instanceof ChatError ? error.code : null);

/** 群不存在、已解散，或者自己已经不在群里。 */
export const isConversationGone = (error: unknown) =>
  error instanceof ChatError && error.code === "CHAT_CONVERSATION_NOT_FOUND";

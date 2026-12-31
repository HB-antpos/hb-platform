// 群聊接口的错误。错误码来自 BlazorApp.Chat 的 ChatErrorCodes，界面按错误码显示中英文提示，不直接显示后端文案。
import { unwrapApiEnvelope } from "@/shared/api/api-envelope";

/** 没收到群聊服务的回答：断网、超时、线路故障。 */
export const CHAT_NETWORK_ERROR = "CHAT_NETWORK";
/** 图片、语音或文件没传上去，消息也就没有发。 */
export const UPLOAD_FAILED = "CHAT_UPLOAD_FAILED";
/** 请求发出后登录的账号变了，结果作废。 */
export const ACCOUNT_SESSION_CHANGED = "ACCOUNT_SESSION_CHANGED";

export class ChatError extends Error {
  constructor(readonly code: string, readonly status: number | null = null) {
    super(code);
    this.name = "ChatError";
  }
}

/** 服务端已经明确回答的错误（没权限、群不存在）不用再试。 */
export const retryUnlessAnswered = (count: number, error: unknown) =>
  count < 1 && !(error instanceof ChatError && error.status !== null && error.status < 500);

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
  CHAT_INVALID_REQUEST: "errors.invalidRequest",
  CHAT_STORE_GROUP_EXISTS: "errors.storeGroupExists",
  CHAT_STORAGE_UNAVAILABLE: "errors.storageUnavailable",
  CHAT_ATTACHMENT_GONE: "errors.attachmentGone",
  CHAT_ATTACHMENT_NOT_FOUND: "errors.uploadFailed",
  CHAT_TRANSLATE_FAILED: "translate.failed",
  CHAT_TRANSLATE_LIMIT: "translate.limit",
  CHAT_TRANSLATE_NOT_ALLOWED: "translate.notAllowed",
  [UPLOAD_FAILED]: "errors.uploadFailed",
};

export const chatErrorKeyOfCode = (code: string | null): string => (code && ERROR_KEYS[code]) || "errors.generic";

export const chatErrorKey = (error: unknown): string => chatErrorKeyOfCode(error instanceof ChatError ? error.code : null);

/** 文件已经撤回或过期，再试也没用。 */
export const isAttachmentGone = (error: unknown) =>
  error instanceof ChatError && (error.code === "CHAT_ATTACHMENT_GONE" || error.code === "CHAT_ATTACHMENT_NOT_FOUND");

/** 服务端明确拒绝了，再发一模一样的也没用；断网和服务器出错不算。 */
export const isRejected = (error: unknown) =>
  error instanceof ChatError && error.status !== null && error.status < 500 && error.status !== 429;

/** 建群请求发出去了但没等到回答：可能已经建成，不能让人直接再点一次。 */
export const isUnanswered = (error: unknown) =>
  error instanceof ChatError && (error.code === CHAT_NETWORK_ERROR || error.code === "CHAT_UNAVAILABLE");

/** 置顶满了。提示里要带上最多几条，所以不走通用的错误文案，由聊天页自己提示并打开置顶列表。 */
export const isPinLimit = (error: unknown) => error instanceof ChatError && error.code === "CHAT_PIN_LIMIT";

/** 写在译文那一行的原因。翻得太快另有一句：通用的那句说的是「发得太快」。其余（断网、超时、外部服务出错）都只说没翻译成。 */
export function translateErrorKey(error: unknown): string {
  const code = error instanceof ChatError ? error.code : null;
  if (code === "CHAT_TOO_MANY_REQUESTS") return "translate.tooFast";
  return code === "CHAT_TRANSLATE_LIMIT" ? "translate.limit" : "translate.failed";
}

/** 翻译没开放，或者刚被关掉：入口要收起来。 */
export const isTranslateClosed = (error: unknown) => error instanceof ChatError && error.code === "CHAT_TRANSLATE_NOT_ALLOWED";

/** 要翻的那条已经撤回，或者自己已经看不到这个聊天。 */
export const isTranslateSourceGone = (error: unknown) =>
  error instanceof ChatError && (error.code === "CHAT_MESSAGE_NOT_FOUND" || error.code === "CHAT_CONVERSATION_NOT_FOUND");

/** 没有权限做这件事。 */
export const isForbidden = (error: unknown) => error instanceof ChatError && error.code === "CHAT_FORBIDDEN";

/** 群不存在、已解散，或者自己已经不在群里。 */
export const isConversationGone = (error: unknown) =>
  error instanceof ChatError && error.code === "CHAT_CONVERSATION_NOT_FOUND";

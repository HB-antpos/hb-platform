// 群聊接口。路径对应 services/backend/BlazorApp.Chat/ChatEndpoints.cs。
import type { ChatHttp } from "./http";
import type { FetchMessagePage } from "./messages";
import {
  normalizeConversationDetail,
  normalizeConversationList,
  normalizeMarkReadResult,
  normalizeMessagePage,
  normalizeSentMessage,
} from "./normalize";
import type { ChatMessage, ConversationDetail, ConversationSummary, MarkReadResult, MessagePage, SendTextRequest } from "./types";

export type ChatApi = ReturnType<typeof createChatApi>;

export function createChatApi(http: ChatHttp) {
  const room = (conversationId: string) => `/conversations/${encodeURIComponent(conversationId)}`;
  return {
    /** 确认登录有效。令牌过期时会顺带续好，建实时连接前用。 */
    async checkSession(): Promise<void> {
      await http({ method: "get", path: "/me" });
    },

    /** 我在的群。带 keyword 时按群名和成员姓名搜。 */
    async conversations(keyword: string, signal?: AbortSignal): Promise<ConversationSummary[]> {
      const params = keyword ? { keyword } : undefined;
      return normalizeConversationList(await http({ method: "get", path: "/conversations", params, signal }));
    },

    async detail(conversationId: string, signal?: AbortSignal): Promise<ConversationDetail> {
      return normalizeConversationDetail(await http({ method: "get", path: room(conversationId), signal }));
    },

    async messages(conversationId: string, query: Parameters<FetchMessagePage>[0], signal?: AbortSignal): Promise<MessagePage> {
      return normalizeMessagePage(
        await http({ method: "get", path: `${room(conversationId)}/messages`, params: { ...query }, signal }),
      );
    },

    async sendText(conversationId: string, request: SendTextRequest): Promise<ChatMessage> {
      const data = { ...request, kind: "text" };
      return normalizeSentMessage(await http({ method: "post", path: `${room(conversationId)}/messages`, data }));
    },

    async markRead(conversationId: string, seq: number): Promise<MarkReadResult> {
      return normalizeMarkReadResult(await http({ method: "post", path: `${room(conversationId)}/read`, data: { seq } }));
    },

    async recall(messageId: string): Promise<ChatMessage> {
      return normalizeSentMessage(await http({ method: "post", path: `/messages/${encodeURIComponent(messageId)}/recall` }));
    },
  };
}

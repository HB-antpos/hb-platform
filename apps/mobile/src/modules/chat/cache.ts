// 把实时事件和接口结果写进 react-query 缓存。列表页、聊天页、底部页签都读同一份缓存，所以只在这里改。
import type { QueryClient } from "@tanstack/react-query";
import { applyMyRead, applyNewMessage, applyRecallToList, mergeConversations } from "./conversations";
import { appendMessage, applyOthersRead, applyRecall, isSameUser, type RoomMessages } from "./messages";
import { normalizeConversationEvent, normalizeMessage, normalizeReadEvent, normalizeRecalledEvent } from "./normalize";
import type { ChatEventName } from "./realtime";
import { chatKeys } from "./routes";
import type { ChatMessage, ConversationSummary, PendingMessage } from "./types";

export type ChatCache = ReturnType<typeof createChatCache>;

export function createChatCache(queryClient: QueryClient, userGuid: string) {
  const conversationsKey = chatKeys.conversations(userGuid);
  const getConversations = () => queryClient.getQueryData<ConversationSummary[]>(conversationsKey);
  const updateConversations = (change: (current: ConversationSummary[]) => ConversationSummary[]) =>
    queryClient.setQueryData<ConversationSummary[]>(conversationsKey, (current) => (current ? change(current) : undefined));
  const updateRoom = (conversationId: string, change: (current: RoomMessages) => RoomMessages) =>
    queryClient.setQueryData<RoomMessages>(chatKeys.messages(userGuid, conversationId), (current) =>
      current ? change(current) : undefined,
    );
  const refresh = (queryKey: readonly unknown[]) => queryClient.invalidateQueries({ queryKey });

  const cache = {
    getConversation: (conversationId: string) => getConversations()?.find((item) => item.id === conversationId),

    /** 新消息，或者自己刚发成功的消息。需要重新同步时，等同步完才返回。 */
    async addMessage(incoming: ChatMessage): Promise<void> {
      // 实时事件不带已读人数；自己发的从 0 开始，后面靠「已读」事件往上加。
      const message = isSameUser(incoming.sender?.userGuid, userGuid)
        ? { ...incoming, readCount: incoming.readCount ?? 0 }
        : incoming;
      const conversations = getConversations();
      if (conversations) {
        const next = applyNewMessage(conversations, message, userGuid);
        if (next) queryClient.setQueryData(conversationsKey, next);
        else void refresh(conversationsKey);
      }
      const roomKey = chatKeys.messages(userGuid, message.conversationId);
      const room = queryClient.getQueryData<RoomMessages>(roomKey);
      if (!room) return;
      const next = appendMessage(room, message);
      // 中间缺了消息：重新同步，不硬接。
      if (next) queryClient.setQueryData(roomKey, next);
      else await refresh(roomKey);
    },

    /** 撤回接口返回的是完整的消息，直接替换；引用过它的消息也一起改。 */
    markRecalled(event: { conversationId: string; seq: number; recalledAt: string; recalledBy: ChatMessage["recalledBy"] }) {
      updateRoom(event.conversationId, (room) => applyRecall(room, event));
      const mentioned = cache.getConversation(event.conversationId)?.firstUnreadMentionSeq === event.seq;
      updateConversations((current) => applyRecallToList(current, event));
      // 撤回的正好是 @我 的那条：后面还有没有别的 @我，只有服务端知道。
      if (mentioned) void refresh(conversationsKey);
    },

    markMyRead(conversationId: string, seq: number) {
      updateConversations((current) => applyMyRead(current, conversationId, seq));
    },

    setPending(conversationId: string, change: (current: PendingMessage[]) => PendingMessage[]) {
      const queryKey = chatKeys.outbox(userGuid, conversationId);
      // 默认离开页面 5 分钟后缓存就被回收；没发出去的消息要一直留着，直到重发、删除或退出登录。
      queryClient.setQueryDefaults(queryKey, { gcTime: Infinity });
      queryClient.setQueryData<PendingMessage[]>(queryKey, (current) => change(current ?? []));
    },

    /** 取回列表时和现有的合并：请求路上可能又来了新消息。 */
    mergeFetchedConversations: (fetched: ConversationSummary[]) => mergeConversations(getConversations(), fetched),

    /** 重新连上、或断线轮询时用：正在看的马上重取，没在看的标成过期，下次打开再取。 */
    refreshAll: () => void refresh(chatKeys.all(userGuid)),

    handleEvent(name: ChatEventName, payload: unknown) {
      switch (name) {
        case "message": {
          const message = normalizeMessage(payload);
          if (message) void cache.addMessage(message);
          return;
        }
        case "messageRecalled": {
          const event = normalizeRecalledEvent(payload);
          if (event) cache.markRecalled(event);
          return;
        }
        case "read": {
          const event = normalizeReadEvent(payload);
          if (!event) return;
          if (isSameUser(event.userGuid, userGuid)) cache.markMyRead(event.conversationId, event.toSeq);
          else updateRoom(event.conversationId, (room) => applyOthersRead(room, event));
          return;
        }
        case "conversationChanged": {
          const conversationId = normalizeConversationEvent(payload);
          void refresh(conversationsKey);
          if (conversationId) void refresh(chatKeys.detail(userGuid, conversationId));
          return;
        }
        case "conversationRemoved": {
          const conversationId = normalizeConversationEvent(payload);
          if (!conversationId) return;
          updateConversations((current) => current.filter((conversation) => conversation.id !== conversationId));
          // 正开着这个群的话，重取会得到「群不存在」，聊天页据此提示并退出。
          void refresh(chatKeys.detail(userGuid, conversationId));
        }
      }
    },
  };
  return cache;
}

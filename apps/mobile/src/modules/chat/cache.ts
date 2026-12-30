// 把实时事件和接口结果写进 react-query 缓存。列表页、聊天页、底部页签都读同一份缓存，所以只在这里改。
import type { QueryClient } from "@tanstack/react-query";
import type { LocalHistory } from "./local-history";
import { applyMyRead, applyNewMessage, applyRecallToList, mergeConversations } from "./conversations";
import { appendMessage, applyOthersRead, applyRecall, hasContentOf, isSameUser, keepLatestPage, mergeItems, type RoomMessages } from "./messages";
import { normalizeConversationEvent, normalizeMessage, normalizeReadEvent, normalizeRecalledEvent } from "./normalize";
import { removePin } from "./pins";
import type { ChatEventName } from "./realtime";
import { chatKeys } from "./routes";
import type { MessageTranslation, RoomTranslations } from "./translation";
import type { ChatMessage, ConversationDetail, ConversationSummary, MessageChanges, PendingMessage } from "./types";

export type ChatCache = ReturnType<typeof createChatCache>;

/** history：手机上存着的聊天记录，内存里删掉的、撤回的，那边也要跟着改。 */
export function createChatCache(
  queryClient: QueryClient,
  userGuid: string,
  history: Pick<LocalHistory, "writer" | "recall" | "forget" | "keepOnly">,
) {
  const conversationsKey = chatKeys.conversations(userGuid);
  const getConversations = () => queryClient.getQueryData<ConversationSummary[]>(conversationsKey);
  const updateConversations = (change: (current: ConversationSummary[]) => ConversationSummary[]) =>
    queryClient.setQueryData<ConversationSummary[]>(conversationsKey, (current) => (current ? change(current) : undefined));
  /** 撤回、已读要改两份：连到最新的那份，和跳到以前的消息时另开的那一段（没开着就什么也不做）。 */
  const updateRoom = (conversationId: string, change: <T extends RoomMessages>(current: T) => T) => {
    for (const queryKey of [chatKeys.messages(userGuid, conversationId), chatKeys.history(userGuid, conversationId)]) {
      queryClient.setQueryData<RoomMessages>(queryKey, (current) => (current ? change(current) : undefined));
    }
  };
  const isRoomOpen = (conversationId: string) =>
    Boolean(queryClient.getQueryCache().find({ queryKey: chatKeys.messages(userGuid, conversationId) })?.getObserversCount());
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
      if (cache.getConversation(message.conversationId)?.isMember) void history.writer(message.conversationId).save([message]);
      // 改了排班，打卡卡片会用原来的序号再来一次：跳到以前的消息时另开的那一段里有它，也要换掉。
      queryClient.setQueryData<RoomMessages>(chatKeys.history(userGuid, message.conversationId), (current) =>
        current?.items.some((item) => item.seq === message.seq) ? { ...current, items: mergeItems(current.items, [message]) } : undefined,
      );
      const roomKey = chatKeys.messages(userGuid, message.conversationId);
      const room = queryClient.getQueryData<RoomMessages>(roomKey);
      if (!room) return;
      const next = appendMessage(room, message);
      // 中间缺了消息：重新同步，不硬接。
      if (!next) return refresh(roomKey);
      queryClient.setQueryData(roomKey, next);
      // 没开着的聊天页也一直留在内存里，来多少条都只留最新一页。
      cache.trimMessages(message.conversationId);
    },

    /** 撤回接口返回的是完整的消息，直接替换；引用过它的消息也一起改。 */
    markRecalled(event: { conversationId: string; seq: number; recalledAt: string; recalledBy: ChatMessage["recalledBy"] }) {
      history.recall(event.conversationId, [event]);
      updateRoom(event.conversationId, (room) => applyRecall(room, event));
      // 撤回了，译文也不能留着；正在翻的那次回来以后认不上，也就不会再写进来。
      cache.setTranslation(event.conversationId, event.seq, null);
      // 查找聊天记录的结果里也不能留着原文。
      void refresh(chatKeys.lookup(userGuid, event.conversationId));
      // 撤回的是置顶消息：服务端会同时取消置顶，本机先从置顶里去掉，不等「群有变化」那次重取。
      queryClient.setQueryData<ConversationDetail>(chatKeys.detail(userGuid, event.conversationId), (current) =>
        current ? removePin(current, event.seq) : undefined,
      );
      const mentioned = cache.getConversation(event.conversationId)?.firstUnreadMentionSeq === event.seq;
      updateConversations((current) => applyRecallToList(current, event));
      // 撤回的正好是 @我 的那条：后面还有没有别的 @我，只有服务端知道。
      if (mentioned) void refresh(conversationsKey);
    },

    /** 重新连上时补来的撤回：很多是早就知道的，只改内存里还留着原文的。手机上存的由调用方改。 */
    applyMissedRecalls(changes: MessageChanges["conversations"]) {
      for (const { conversationId, recalled } of changes) {
        for (const event of recalled) updateRoom(conversationId, (room) => (hasContentOf(room, event.seq) ? applyRecall(room, event) : room));
      }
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

    getTranslation: (conversationId: string, seq: number): MessageTranslation | undefined =>
      queryClient.getQueryData<RoomTranslations>(chatKeys.translations(userGuid, conversationId))?.[seq],

    /** 译文只放在这里，不写进手机存储。传空就是去掉。 */
    setTranslation(conversationId: string, seq: number, next: MessageTranslation | null) {
      const queryKey = chatKeys.translations(userGuid, conversationId);
      if (!next && !cache.getTranslation(conversationId, seq)) return;
      // 同「没发出去的消息」：离开聊天页再回来，翻过的还在。
      queryClient.setQueryDefaults(queryKey, { gcTime: Infinity });
      queryClient.setQueryData<RoomTranslations>(queryKey, (current) => {
        const { [seq]: _replaced, ...others } = current ?? {};
        return next ? { ...others, [seq]: next } : others;
      });
    },

    /** 建群、拉人、改群信息的接口直接返回最新的群信息，不用再取一次；列表由服务端发的「群有变化」事件刷新，断线时在这里补一次。 */
    setDetail(detail: ConversationDetail) {
      queryClient.setQueryData(chatKeys.detail(userGuid, detail.conversation.id), detail);
      void refresh(conversationsKey);
    },

    /** 免打扰、置顶：先改界面，接口失败时再改回去。 */
    patchConversation(conversationId: string, change: Partial<Pick<ConversationSummary, "notifyMuted" | "pinned">>) {
      const patch = (item: ConversationSummary) => (item.id === conversationId ? { ...item, ...change } : item);
      updateConversations((current) => current.map(patch));
      queryClient.setQueryData<ConversationDetail>(chatKeys.detail(userGuid, conversationId), (current) =>
        current ? { ...current, conversation: patch(current.conversation) } : undefined,
      );
    },

    /** 自己退群、解散群，或者被移出去。 */
    removeConversation(conversationId: string) {
      history.forget(conversationId);
      updateConversations((current) => current.filter((conversation) => conversation.id !== conversationId));
    },

    /**
     * 离开聊天页：翻出来的旧消息不留在内存里，再进来只核对最新一页。同一个群还开着另一页时不动，免得它正看着的消息突然没了。
     * 不在列表里的（刚被移出、刚退出，或者总部看的是自己不在的群）整份丢掉。
     */
    trimMessages(conversationId: string) {
      const queryKey = chatKeys.messages(userGuid, conversationId);
      if (isRoomOpen(conversationId)) return;
      if (getConversations() && !cache.getConversation(conversationId)) return cache.dropRoom(conversationId);
      const room = queryClient.getQueryData<RoomMessages>(queryKey);
      const kept = room && keepLatestPage(room);
      if (kept !== room) queryClient.setQueryData(queryKey, kept);
    },

    /** 已经不在这个群里：内存里的消息和群信息（里面有置顶的原文）都丢掉。正开着的先不动，由重取的结果提示，离开时再丢。 */
    dropRoom(conversationId: string) {
      if (isRoomOpen(conversationId)) return;
      for (const queryKey of [chatKeys.messages(userGuid, conversationId), chatKeys.detail(userGuid, conversationId)]) {
        // 只丢没有页面在用的；还在路上的请求一起取消，不会再写回来。
        queryClient.removeQueries({ queryKey, exact: true, type: "inactive" });
      }
    },

    /** 刚取回完整的列表：不在里面的会话，说明断网期间被移出或者解散了。 */
    dropUnlisted(listed: readonly ConversationSummary[]) {
      history.keepOnly(listed.filter((conversation) => conversation.isMember).map((conversation) => conversation.id));
      const kept = new Set(listed.map((conversation) => conversation.id));
      for (const { queryKey } of queryClient.getQueryCache().findAll({ queryKey: chatKeys.all(userGuid) })) {
        const [, , part, conversationId] = queryKey;
        if ((part === "messages" || part === "detail") && typeof conversationId === "string" && !kept.has(conversationId)) {
          cache.dropRoom(conversationId);
        }
      }
    },

    /** 删除了私聊的记录（在这台或另一台手机上）：本机已经取下来的消息、没发出去的也一起清掉。正开着的会重取，只剩新的。 */
    forgetMessages(conversationId: string) {
      history.forget(conversationId);
      for (const queryKey of [chatKeys.messages(userGuid, conversationId), chatKeys.history(userGuid, conversationId)]) {
        void queryClient.resetQueries({ queryKey });
      }
      void queryClient.resetQueries({ queryKey: chatKeys.lookup(userGuid, conversationId) });
      cache.setPending(conversationId, () => []);
      queryClient.setQueryData<RoomTranslations>(chatKeys.translations(userGuid, conversationId), (current) => (current ? {} : undefined));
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
          // 私聊只有「删除了自己这边的记录」会走到这里，会话还在，所以要自己把旧消息清掉。
          const detail = queryClient.getQueryData<ConversationDetail>(chatKeys.detail(userGuid, conversationId));
          if ((cache.getConversation(conversationId) ?? detail?.conversation)?.kind === "direct") cache.forgetMessages(conversationId);
          cache.removeConversation(conversationId);
          cache.dropRoom(conversationId);
          // 正开着这个群的话，重取会得到「群不存在」，聊天页据此提示并退出。
          void refresh(chatKeys.detail(userGuid, conversationId));
          return;
        }
        case "rosterChanged": {
          // 正开着这个门店群就马上重取，顶上那一行跟着变；没开着的标成过期，下次进群再取。
          const conversationId = normalizeConversationEvent(payload);
          if (conversationId) void refresh(chatKeys.roster(userGuid, conversationId));
        }
      }
    },
  };
  return cache;
}

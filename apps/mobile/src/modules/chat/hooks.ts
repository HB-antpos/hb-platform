// 群聊页面用的数据和操作。列表、聊天页和底部页签读同一份缓存；实时事件写缓存在 session.ts。
import * as Crypto from "expo-crypto";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useIsFocused } from "expo-router";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuthStore } from "@/store/auth-store";
import { canUseChat } from "./access";
import { releaseAttachmentFile, uploadAttachment } from "./attachment-files";
import { isChatAvailable } from "./availability";
import { createChatCache } from "./cache";
import { chatApi } from "./client";
import { useChatConnectionStore } from "./connection-store";
import { totalUnread } from "./conversations";
import { isAttachmentGone, retryUnlessAnswered } from "./errors";
import { lastSeqOf, MESSAGE_PAGE_SIZE, prependOlder, type RoomMessages } from "./messages";
import { conversationDetailOptions, createRoomLoader, createRoomWarmer, roomMessagesOptions, type RoomLoadingDeps, type RoomWarmer } from "./room-loading";
import { chatKeys } from "./routes";
import { createChatSender } from "./sender";
import type { ChatMessage, ConversationSummary, PendingMessage } from "./types";

/** 没连上实时通道时退回轮询：列表 30 秒、正在看的群 5 秒。 */
const LIST_POLL_MS = 30_000;
const ROOM_POLL_MS = 5_000;

export function useChatAccess(): boolean {
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const sessionKind = useAuthStore((state) => state.sessionKind);
  const isReviewGuard = useAuthStore((state) => state.iosReviewOfflineGuardActive);
  const hasPermission = useAuthStore((state) => state.access.hasPermission);
  return canUseChat({ isAuthenticated, sessionKind, isReviewGuard, hasPermission, isAvailable: isChatAvailable });
}

export const useMyGuid = () => useAuthStore((state) => state.user?.userGUID) ?? "";

export function useChatCache() {
  const queryClient = useQueryClient();
  const myGuid = useMyGuid();
  return useMemo(() => createChatCache(queryClient, myGuid), [queryClient, myGuid]);
}

export const useShouldPoll = () => useChatConnectionStore((state) => state.foreground && state.connection === "offline");

/** 几个页面同时用这份列表；靠实时事件更新，所以短时间内再打开不重取。 */
function useConversationsOptions() {
  const myGuid = useMyGuid();
  const cache = useChatCache();
  return {
    queryKey: chatKeys.conversations(myGuid),
    enabled: Boolean(myGuid),
    queryFn: async ({ signal }: { signal: AbortSignal }) => {
      const fetched = await chatApi.conversations("", signal);
      // 断网期间被移出、解散的群收不到通知，靠这里把留在内存里的消息清掉。
      cache.dropUnlisted(fetched);
      return cache.mergeFetchedConversations(fetched);
    },
    retry: retryUnlessAnswered,
    staleTime: 30_000,
  };
}

export const useConversations = () => useQuery(useConversationsOptions());

/**
 * 底部页签的未读数。外壳一直挂着，断线时的列表轮询也只放在这里，避免每个页面各轮询一份。
 * 用 select 只取总数：外壳和所有页面共用一个上下文，不能每来一条消息就整个重画。
 */
export function useChatUnreadTotal(enabled: boolean): number {
  const options = useConversationsOptions();
  const shouldPoll = useShouldPoll();
  const { data } = useQuery({
    ...options,
    enabled: enabled && options.enabled,
    select: totalUnread,
    refetchInterval: shouldPoll ? LIST_POLL_MS : false,
  });
  return enabled ? data ?? 0 : 0;
}

/** 按群名和成员姓名搜，由服务端查（成员不在列表数据里）。 */
export function useConversationSearch(keyword: string, includeOthers: boolean) {
  const myGuid = useMyGuid();
  return useQuery({
    queryKey: chatKeys.search(myGuid, keyword, includeOthers),
    enabled: Boolean(myGuid && keyword),
    queryFn: ({ signal }) => chatApi.conversations(keyword, signal, includeOthers),
    retry: retryUnlessAnswered,
    staleTime: 30_000,
    // 改关键字时先留着上一次的结果，列表不闪空白。
    placeholderData: keepPreviousData,
  });
}

function useRoomLoadingDeps(): RoomLoadingDeps {
  const queryClient = useQueryClient();
  const myGuid = useMyGuid();
  return useMemo(
    () => ({
      queryClient,
      api: chatApi,
      myGuid,
      isOffline: () => useChatConnectionStore.getState().connection === "offline",
    }),
    [myGuid, queryClient],
  );
}

/**
 * 列表页开着、App 在前台时，把前几个会话的消息提前取好，点进去就不用等网络。
 * 返回的函数在手指按到某一行时调用：还没取好的马上先取这一个。
 */
export function useWarmRooms(conversations: readonly ConversationSummary[] | undefined) {
  const deps = useRoomLoadingDeps();
  const cache = useChatCache();
  const focused = useIsFocused();
  const foreground = useChatConnectionStore((state) => state.foreground);
  const active = focused && foreground && Boolean(deps.myGuid);
  const warmer = useRef<RoomWarmer | null>(null);

  useEffect(() => {
    if (!active) return undefined;
    const { queryClient, myGuid } = deps;
    const current = createRoomWarmer({
      loadedSeq: (id) => {
        const room = queryClient.getQueryData<RoomMessages>(chatKeys.messages(myGuid, id));
        return room ? lastSeqOf(room.items) : null;
      },
      load: createRoomLoader({ ...deps, cache, isCurrent: () => useAuthStore.getState().user?.userGUID === myGuid }),
    });
    warmer.current = current;
    return () => {
      current.stop();
      warmer.current = null;
    };
  }, [active, cache, deps]);
  // 要放在上面那段后面：回到列表页时先建好，再把现在的列表交给它。
  useEffect(() => {
    if (conversations) warmer.current?.update(conversations);
  }, [active, cache, conversations, deps]);

  return useCallback((conversation: ConversationSummary) => warmer.current?.press(conversation), []);
}

export function useChatRoom(conversationId: string) {
  const queryClient = useQueryClient();
  const myGuid = useMyGuid();
  const cache = useChatCache();
  const deps = useRoomLoadingDeps();
  const shouldPoll = useShouldPoll();
  const messagesKey = useMemo(() => chatKeys.messages(myGuid, conversationId), [myGuid, conversationId]);

  const detail = useConversationDetail(conversationId);

  const messages = useQuery({
    ...roomMessagesOptions(deps, conversationId),
    enabled: Boolean(myGuid),
    refetchInterval: shouldPoll ? ROOM_POLL_MS : false,
  });
  // 要放在上面的 useQuery 后面：离开时按先后顺序清理，轮到这里时本页已经不算「还开着」。
  useEffect(() => () => cache.trimMessages(conversationId), [cache, conversationId]);

  const outbox = useQuery<PendingMessage[]>({
    queryKey: chatKeys.outbox(myGuid, conversationId),
    // 只在本机内存里，没有接口可取。
    enabled: false,
    queryFn: () => [],
    gcTime: Infinity,
  });

  const [loadingOlder, setLoadingOlder] = useState(false);
  const loadOlder = useCallback(async () => {
    const room = queryClient.getQueryData<RoomMessages>(messagesKey);
    if (loadingOlder || !room?.hasOlder || room.items.length === 0) return;
    const first = room.items[0].seq;
    setLoadingOlder(true);
    try {
      const page = await chatApi.messages(conversationId, { beforeSeq: first, limit: MESSAGE_PAGE_SIZE });
      // 请求期间开头变了（离开聊天页时裁短了、断线太久换成了最新一页）：这一页接不上，作废。
      queryClient.setQueryData<RoomMessages>(messagesKey, (current) =>
        current?.items[0]?.seq === first ? prependOlder(current, page) : undefined,
      );
    } catch {
      // 翻历史失败不打断聊天，再往上滑会重试。
    } finally {
      setLoadingOlder(false);
    }
  }, [conversationId, loadingOlder, messagesKey, queryClient]);

  const sender = useMemo(
    () =>
      createChatSender({
        api: chatApi,
        cache,
        upload: uploadAttachment,
        releaseFile: releaseAttachmentFile,
        createId: () => Crypto.randomUUID(),
        now: () => new Date(),
      }),
    [cache],
  );

  const recall = useCallback(
    async (message: ChatMessage) => {
      const { conversationId: id, seq, recalledAt, recalledBy } = await chatApi.recall(message.id);
      if (recalledAt) cache.markRecalled({ conversationId: id, seq, recalledAt, recalledBy });
    },
    [cache],
  );

  return { detail, messages, pending: outbox.data, loadOlder, loadingOlder, sender, recall };
}

const ATTACHMENT_URL_STALE_MS = 50 * 60_000;

/** 图片和语音的地址，1 小时有效，提前 10 分钟换新的。 */
function attachmentUrlOptions(myGuid: string, attachmentId: string) {
  return {
    queryKey: chatKeys.attachment(myGuid, attachmentId),
    queryFn: ({ signal }: { signal: AbortSignal }) => chatApi.attachmentUrl(attachmentId, signal),
    staleTime: ATTACHMENT_URL_STALE_MS,
    gcTime: ATTACHMENT_URL_STALE_MS,
    retry: (count: number, error: unknown) => !isAttachmentGone(error) && retryUnlessAnswered(count, error),
  };
}

export function useAttachmentUrl(attachmentId: string, enabled: boolean) {
  const myGuid = useMyGuid();
  return useQuery({ ...attachmentUrlOptions(myGuid, attachmentId), enabled: enabled && Boolean(myGuid) });
}

/** 点播放时才要语音的地址。 */
export function useLoadAttachmentUrl() {
  const queryClient = useQueryClient();
  const myGuid = useMyGuid();
  return useCallback(
    (attachmentId: string) => queryClient.fetchQuery(attachmentUrlOptions(myGuid, attachmentId)),
    [myGuid, queryClient],
  );
}

/** 我在群聊里的身份：只有总部能建群。 */
export function useChatMe() {
  const myGuid = useMyGuid();
  return useQuery({
    queryKey: chatKeys.me(myGuid),
    enabled: Boolean(myGuid),
    queryFn: ({ signal }) => chatApi.me(signal),
    retry: retryUnlessAnswered,
    staleTime: 5 * 60_000,
  });
}

/** 能不能用私聊。没开放时「发消息」「发起私聊」「私聊」筛选都不出现。 */
export const useCanDirect = (): boolean => useChatMe().data?.canDirect === true;

/** 我能发消息的人；没开通群聊的也在里面。 */
export function useDirectPeople(enabled: boolean) {
  const myGuid = useMyGuid();
  return useQuery({
    queryKey: chatKeys.directPeople(myGuid),
    enabled: enabled && Boolean(myGuid),
    queryFn: ({ signal }) => chatApi.directPeople(signal),
    retry: retryUnlessAnswered,
    // 谁在同一个群、谁刚开通随时会变，每次打开都重取；先显示上一次的。
    staleTime: 0,
  });
}

/** 能选的人，一次全取回来，分店和姓名在本机筛。 */
export function useDirectoryUsers(conversationId: string | null) {
  const myGuid = useMyGuid();
  return useQuery({
    queryKey: chatKeys.directory(myGuid, conversationId),
    enabled: Boolean(myGuid),
    queryFn: ({ signal }) => chatApi.directoryUsers(conversationId, signal),
    retry: retryUnlessAnswered,
    // 谁在群里随时会变，每次打开都重取。
    staleTime: 0,
  });
}

export function useDirectoryStores() {
  const myGuid = useMyGuid();
  return useQuery({
    queryKey: chatKeys.stores(myGuid),
    enabled: Boolean(myGuid),
    queryFn: ({ signal }) => chatApi.directoryStores(signal),
    retry: retryUnlessAnswered,
    staleTime: 0,
  });
}

/** 群信息；和聊天页读同一份缓存。 */
export function useConversationDetail(conversationId: string) {
  const myGuid = useMyGuid();
  const cache = useChatCache();
  const detail = useQuery({ ...conversationDetailOptions({ api: chatApi, myGuid }, conversationId), enabled: Boolean(myGuid) });
  // 聊天页和它上面的群信息页谁先关不一定（退群时一起关），最后关的那个负责把已经不在的群清掉。要放在 useQuery 后面，同 useChatRoom。
  useEffect(() => () => cache.trimMessages(conversationId), [cache, conversationId]);
  return detail;
}

/**
 * 门店群顶上的排班，只有门店群有。排班有变化时服务端发 rosterChanged，缓存据此重取（cache.ts）。
 * 旧版群聊服务没有这个接口：取不到就当没有排班，聊天页不显示那一行，也不提示。
 */
export function useRoster(conversationId: string, enabled: boolean) {
  const myGuid = useMyGuid();
  return useQuery({
    queryKey: chatKeys.roster(myGuid, conversationId),
    enabled: enabled && Boolean(myGuid),
    queryFn: ({ signal }) => chatApi.roster(conversationId, signal),
    retry: retryUnlessAnswered,
    staleTime: 5 * 60_000,
  });
}

/** 正看着这个群、App 也在前台时，把显示出来的最新一条标成已读。 */
export function useMarkRoomRead(conversationId: string, messages: readonly ChatMessage[] | undefined) {
  const focused = useIsFocused();
  const foreground = useChatConnectionStore((state) => state.foreground);
  const cache = useChatCache();
  const conversations = useConversations();
  const conversation = conversations.data?.find((item) => item.id === conversationId);
  const online = useChatConnectionStore((state) => state.connection === "online");
  const latestSeq = messages ? lastSeqOf(messages) : 0;
  const unread = Boolean(conversation?.isMember && latestSeq > conversation.lastReadSeq);

  useEffect(() => {
    if (!focused || !foreground || !unread) return;
    chatApi
      .markRead(conversationId, latestSeq)
      .then((result) => cache.markMyRead(conversationId, result.lastReadSeq))
      // 没标上不提示：重新连上、来了下一条、或下次进群时会再标。
      .catch(() => undefined);
  }, [cache, conversationId, focused, foreground, latestSeq, online, unread]);
}

// 一个会话的消息和群信息怎么取，以及在列表页提前取。网络、登录状态由 hooks.ts 传进来，方便单测。
//
// 慢在到服务器的来回，不在服务器：在列表页就把前几个会话取好，点进去先显示，后台照旧核对一遍。
// 只放内存，不写进手机存储。提前取只读消息和群信息，绝不标已读。
import type { QueryClient } from "@tanstack/react-query";
import type { ChatApi } from "./api";
import type { ChatCache } from "./cache";
import { sortConversations } from "./conversations";
import { retryUnlessAnswered } from "./errors";
import { combineRooms, syncRoomMessages, type RoomMessages } from "./messages";
import { chatKeys } from "./routes";
import type { ConversationDetail, ConversationSummary } from "./types";

export const WARM_ROOM_LIMIT = 10;
/** 同时最多取几个：留出连接给用户正在点的那一个。 */
const WARM_CONCURRENCY = 2;

export interface RoomLoadingDeps {
  queryClient: QueryClient;
  api: Pick<ChatApi, "messages" | "detail">;
  myGuid: string;
  /** 连不上实时通道，正在靠轮询。 */
  isOffline: () => boolean;
}

/** 聊天页和提前取用同一份：键一样，还在路上时点进去就接着等同一个请求。 */
export function roomMessagesOptions({ queryClient, api, myGuid, isOffline }: RoomLoadingDeps, conversationId: string) {
  const queryKey = chatKeys.messages(myGuid, conversationId);
  return {
    queryKey,
    queryFn: async ({ signal }: { signal: AbortSignal }): Promise<RoomMessages> => {
      const latest = () => queryClient.getQueryData<RoomMessages>(queryKey);
      // 连不上实时通道时每 5 秒取一次，只核对最近一页；重新连上时会再完整核对一遍（session.ts）。
      const fetched = await syncRoomMessages((query) => api.messages(conversationId, query, signal), latest(), isOffline());
      return combineRooms(latest(), fetched);
    },
    retry: retryUnlessAnswered,
    // 全 App 默认 5 分钟内不重取；聊天页每次打开都要核对一遍。
    staleTime: 0,
    // 离开以后一直留在内存里，再进来马上能看到。退出登录会全部清空；离开后只留 50 条、不在群里了就丢掉，见 cache.ts。
    gcTime: Infinity,
  };
}

export function conversationDetailOptions({ api, myGuid }: Pick<RoomLoadingDeps, "api" | "myGuid">, conversationId: string) {
  return {
    queryKey: chatKeys.detail(myGuid, conversationId),
    queryFn: ({ signal }: { signal: AbortSignal }): Promise<ConversationDetail> => api.detail(conversationId, signal),
    retry: retryUnlessAnswered,
    staleTime: 30_000,
    // 和消息一起留着，不然先看到消息，置顶那一行晚一步才冒出来。
    gcTime: Infinity,
  };
}

/** 提前取一个会话：先消息，再群信息（已经有了就不取，变了会有事件通知）。isCurrent 为 false 是已经退出登录或换了账号。 */
export function createRoomLoader(deps: RoomLoadingDeps & { cache: Pick<ChatCache, "trimMessages">; isCurrent: () => boolean }) {
  return async (conversationId: string): Promise<void> => {
    if (!deps.isCurrent()) return;
    await deps.queryClient.fetchQuery(roomMessagesOptions(deps, conversationId));
    // 补上缺的以后可能超过一页，没点进去的只留最新一页。
    deps.cache.trimMessages(conversationId);
    const detail = conversationDetailOptions(deps, conversationId);
    if (!deps.isCurrent() || deps.queryClient.getQueryData(detail.queryKey)) return;
    await deps.queryClient.fetchQuery(detail);
  };
}

export type RoomWarmer = ReturnType<typeof createRoomWarmer>;

/** 列表页开着期间用一个，离开就 stop，不和刚点开的聊天页抢网络。 */
export function createRoomWarmer({ loadedSeq, load }: {
  /** 内存里已经有到第几条；没取过为 null。 */
  loadedSeq: (conversationId: string) => number | null;
  load: (conversationId: string) => Promise<void>;
}) {
  /** 每个会话已经为哪一条取过。没取成也不反复重试：点进去时聊天页自己会取。 */
  const tried = new Map<string, number>();
  let queue: ConversationSummary[] = [];
  let running = 0;
  let stopped = false;

  // 总部看自己不在的群会留一条查看记录，不能替他提前取。
  const isNeeded = ({ id, isMember, lastSeq }: ConversationSummary) =>
    !stopped && isMember && (tried.get(id) ?? -1) < lastSeq && (loadedSeq(id) ?? -1) < lastSeq;
  const start = async ({ id, lastSeq }: ConversationSummary) => {
    tried.set(id, lastSeq);
    // 没取成不提示：点进去时会再取，那时再提示。
    await load(id).catch(() => undefined);
  };
  const pump = () => {
    while (running < WARM_CONCURRENCY) {
      const next = queue.shift();
      if (!next) return;
      if (!isNeeded(next)) continue;
      running += 1;
      void start(next).then(() => {
        running -= 1;
        pump();
      });
    }
  };

  return {
    /** 列表取到了或者有变化：按列表顺序看前几个，缺的补上。 */
    update(conversations: readonly ConversationSummary[]) {
      queue = sortConversations(conversations).slice(0, WARM_ROOM_LIMIT);
      pump();
    },
    /** 手指按到某一行：不排队，马上取。 */
    press(conversation: ConversationSummary) {
      if (isNeeded(conversation)) void start(conversation);
    },
    stop() {
      stopped = true;
      queue = [];
    },
  };
}

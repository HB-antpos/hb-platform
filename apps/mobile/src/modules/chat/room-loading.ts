// 一个会话的消息和群信息怎么取，以及在列表页提前取。网络、登录状态由 hooks.ts 传进来，方便单测。
//
// 慢在到服务器的来回，不在服务器：在列表页就把前几个会话取好，点进去先显示，后台照旧核对一遍。
// 手机上存着的先显示（local-history.ts），再向服务器核对。提前取只读消息和群信息，绝不标已读。
import type { QueryClient } from "@tanstack/react-query";
import type { ChatApi } from "./api";
import type { ChatCache } from "./cache";
import { sortConversations } from "./conversations";
import { retryUnlessAnswered } from "./errors";
import type { LocalHistory } from "./local-history";
import { combineRooms, firstSeqOf, MESSAGE_PAGE_SIZE, prependOlder, syncRoomMessages, type RoomMessages } from "./messages";
import { chatKeys } from "./routes";
import type { ConversationDetail, ConversationSummary, MessagePage } from "./types";

export const WARM_ROOM_LIMIT = 10;
/** 同时最多取几个：留出连接给用户正在点的那一个。 */
const WARM_CONCURRENCY = 2;

export interface RoomLoadingDeps {
  queryClient: QueryClient;
  api: Pick<ChatApi, "messages" | "detail">;
  myGuid: string;
  /** 连不上实时通道，正在靠轮询。 */
  isOffline: () => boolean;
  /** 手机上存着的聊天记录。 */
  history: Pick<LocalHistory, "latest" | "older" | "writer">;
}

/** 手机上只存自己在的群。还不知道在不在时先不存，之后会慢慢补上（local-history-sync.ts）。 */
function isMemberOf({ queryClient, myGuid }: Pick<RoomLoadingDeps, "queryClient" | "myGuid">, conversationId: string): boolean {
  const listed = queryClient.getQueryData<ConversationSummary[]>(chatKeys.conversations(myGuid));
  return listed?.some((conversation) => conversation.id === conversationId && conversation.isMember) ?? false;
}

/** 聊天页和提前取用同一份：键一样，还在路上时点进去就接着等同一个请求。 */
export function roomMessagesOptions(deps: RoomLoadingDeps, conversationId: string) {
  const { queryClient, api, myGuid, isOffline, history } = deps;
  const queryKey = chatKeys.messages(myGuid, conversationId);
  return {
    queryKey,
    queryFn: async ({ signal }: { signal: AbortSignal }): Promise<RoomMessages> => {
      const latest = () => queryClient.getQueryData<RoomMessages>(queryKey);
      const writer = history.writer(conversationId);
      if (!latest()) {
        const stored = await history.latest(conversationId);
        // 读的时候可能已经退出登录、换了账号，请求作废就不能再写回去。时间写成很早以前：还没核对过，不算新的。
        if (stored && !signal.aborted && !latest()) queryClient.setQueryData<RoomMessages>(queryKey, stored, { updatedAt: 1 });
      }
      // 连不上实时通道时每 5 秒取一次，只核对最近一页；重新连上时会再完整核对一遍（session.ts）。
      const fetched = await syncRoomMessages((query) => api.messages(conversationId, query, signal), latest(), isOffline());
      if (isMemberOf(deps, conversationId)) void writer.save(fetched.items, fetched.visibleFrom);
      return combineRooms(latest(), fetched);
    },
    retry: retryUnlessAnswered,
    // 全 App 默认 5 分钟内不重取；聊天页每次打开都要核对一遍。
    staleTime: 0,
    // 离开以后一直留在内存里，再进来马上能看到。退出登录会全部清空；离开后只留 50 条、不在群里了就丢掉，见 cache.ts。
    gcTime: Infinity,
  };
}

/**
 * 往前翻一页。手机上有就马上显示，再向服务器核对这一页（已读人数、改过的名字）；没有才等服务器。
 * 取失败会抛错；手机上有的那一页已经显示了，核对失败不算失败。
 */
export async function loadOlderMessages(deps: Omit<RoomLoadingDeps, "isOffline">, conversationId: string): Promise<void> {
  const { queryClient, api, myGuid, history } = deps;
  const queryKey = chatKeys.messages(myGuid, conversationId);
  const room = queryClient.getQueryData<RoomMessages>(queryKey);
  if (!room?.hasOlder || !room.items.length) return;
  const first = firstSeqOf(room.items);
  const update = (change: (current: RoomMessages) => RoomMessages | undefined) =>
    queryClient.setQueryData<RoomMessages>(queryKey, (current) => (current ? change(current) : undefined));
  // 等的时候开头变了（离开聊天页时裁短了、断线太久换成了最新一页）：这一页接不上，作废。
  const prepend = (page: MessagePage) => update((current) => (firstSeqOf(current.items) === first ? prependOlder(current, page) : undefined));
  const writer = history.writer(conversationId);
  const fetchPage = async (limit: number) => {
    const page = await api.messages(conversationId, { beforeSeq: first, limit });
    // 没有更早的了：手机上比这一页还早的，都是已经看不到的。
    const visibleFrom = page.hasMore ? undefined : page.items[0]?.seq ?? first;
    if (isMemberOf(deps, conversationId)) void writer.save(page.items, visibleFrom);
    return { page, visibleFrom };
  };

  const stored = await history.older(conversationId, first);
  if (!stored) return void prepend((await fetchPage(MESSAGE_PAGE_SIZE)).page);
  prepend(stored);
  // 手机上那一页可能跳过了以前的打卡卡片，跨的序号比条数多，核对时要整段取回来。
  void fetchPage(Math.max(MESSAGE_PAGE_SIZE, first - firstSeqOf(stored.items)))
    .then(({ page, visibleFrom }) =>
      // 这一页已经不在了（离开时裁掉了）就不用改。
      update((current) =>
        firstSeqOf(current.items) < first
          ? combineRooms(current, { items: page.items, hasOlder: page.hasMore, ...(visibleFrom === undefined ? {} : { visibleFrom }) })
          : undefined,
      ),
    )
    .catch(() => undefined);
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

// 一个群的消息列表：合并、补缺、撤回、已读。纯计算，不碰网络和界面。
//
// 服务端保证群内序号没有空号，所以列表始终是连续的一段。收到的序号对不上「最后一条 + 1」，就说明中间丢了，
// 由调用方重新同步，不把断开的消息硬接上去。
import type { ChatMessage, MessagePage, PendingMessage, ReadEvent, RecalledMessage } from "./types";

export interface RoomMessages {
  /** 按序号从小到大，连续。 */
  items: ChatMessage[];
  /** 前面还有没加载的。 */
  hasOlder: boolean;
  /** 每个人的「已读」事件已经算到哪条（键是小写的用户编号）。同一事件收到两遍时靠它不多算。 */
  countedReads?: Readonly<Record<string, number>>;
}

export type FetchMessagePage = (query: { beforeSeq?: number; afterSeq?: number; limit: number }) => Promise<MessagePage>;

export const MESSAGE_PAGE_SIZE = 50;
const SYNC_PAGE_SIZE = 100;
/** 断线太久、缺得太多时不再一页页补，直接回到最新一页。 */
const MAX_SYNC_PAGES = 5;

export const isSameUser = (left: string | null | undefined, right: string | null | undefined) =>
  Boolean(left && right && left.toLowerCase() === right.toLowerCase());

export const firstSeqOf = (items: readonly ChatMessage[]) => items[0]?.seq ?? 0;
export const lastSeqOf = (items: readonly ChatMessage[]) => items[items.length - 1]?.seq ?? 0;

/** 同一条消息的新旧两份：以新的为准，但撤回不会变回没撤回，已读人数不会变少（事件和接口返回可能先后颠倒）。 */
function mergeOne(current: ChatMessage, incoming: ChatMessage): ChatMessage {
  if (current.recalledAt && !incoming.recalledAt) return current;
  const readCount =
    current.readCount === null || incoming.readCount === null
      ? incoming.readCount ?? current.readCount
      : Math.max(current.readCount, incoming.readCount);
  // 引用的那条已经撤回：晚到的旧内容里还带着原文，不能盖回来。
  const replyTo = current.replyTo?.recalled ? current.replyTo : incoming.replyTo;
  return { ...incoming, readCount, replyTo };
}

export function mergeItems(current: readonly ChatMessage[], incoming: readonly ChatMessage[]): ChatMessage[] {
  const bySeq = new Map(current.map((message) => [message.seq, message]));
  for (const message of incoming) {
    const existing = bySeq.get(message.seq);
    bySeq.set(message.seq, existing ? mergeOne(existing, message) : message);
  }
  return [...bySeq.values()].sort((left, right) => left.seq - right.seq);
}

/** 加入一条新消息；和现有的接不上时返回 null，由调用方重新同步。 */
export function appendMessage(room: RoomMessages, message: ChatMessage): RoomMessages | null {
  const last = lastSeqOf(room.items);
  if (message.seq > last + 1) return null;
  // 比已加载的第一条还早：那一段还没翻到，翻到时自然会取。
  if (message.seq < firstSeqOf(room.items)) return room;
  return { ...room, items: mergeItems(room.items, [message]) };
}

export function prependOlder<T extends RoomMessages>(room: T, page: MessagePage): T {
  return { ...room, items: mergeItems(page.items, room.items), hasOlder: page.hasMore };
}

/** 重新同步的结果。 */
export interface SyncedRoom extends RoomMessages {
  /** 比这一条更早的已经看不到了（在另一台手机上删了私聊记录，或者被移出后又拉回来），本机留着的也要丢掉。 */
  visibleFrom?: number;
}

/** 请求期间列表可能又变了（来了新消息、往前翻了一页），把两边合起来；接不上时以刚取到的为准。 */
export function combineRooms(current: RoomMessages | undefined, { visibleFrom, ...fetched }: SyncedRoom): RoomMessages {
  const latest =
    current && visibleFrom !== undefined
      ? { ...current, items: current.items.filter((message) => message.seq >= visibleFrom), hasOlder: false }
      : current;
  if (!latest?.items.length) return fetched;
  if (!fetched.items.length) return latest;
  const touching =
    firstSeqOf(fetched.items) <= lastSeqOf(latest.items) + 1 && firstSeqOf(latest.items) <= lastSeqOf(fetched.items) + 1;
  if (!touching) return { ...fetched, countedReads: latest.countedReads };
  return {
    ...latest,
    items: mergeItems(latest.items, fetched.items),
    hasOlder: firstSeqOf(latest.items) < firstSeqOf(fetched.items) ? latest.hasOlder : fetched.hasOlder,
  };
}

/** 只留最新一页，前面的要看时再翻。本来就没超过一页的原样返回。 */
export function keepLatestPage(room: RoomMessages): RoomMessages {
  return room.items.length > MESSAGE_PAGE_SIZE ? { ...room, items: room.items.slice(-MESSAGE_PAGE_SIZE), hasOlder: true } : room;
}

/**
 * 第一次进群取最新一页。已经有消息时，从已显示的第一条重新取到最新：
 * 既补上断线期间缺的，也把断线期间的撤回带回来（撤回不会出现在「最后一条之后」里）。
 *
 * recentOnly：断线轮询每 5 秒一次，只从最近一页的第一条取起，翻出来再多也不整段重取。
 * 更早的那些消息有没有撤回，等重新连上时的完整核对带回来。
 *
 * 只有一页（没往前翻过）又缺得多时不一页页补：每补一页都是一次来回，直接换成最新一页更快看到新消息。
 */
export async function syncRoomMessages(
  fetchPage: FetchMessagePage,
  current: RoomMessages | undefined,
  recentOnly = false,
): Promise<SyncedRoom> {
  let visibleFrom: number | undefined;
  if (current?.items.length) {
    const collected: ChatMessage[] = [];
    const known = recentOnly ? keepLatestPage(current) : current;
    let afterSeq = firstSeqOf(known.items) - 1;
    const maxPages = current.items.length > MESSAGE_PAGE_SIZE ? MAX_SYNC_PAGES : 1;
    for (let index = 0; index < maxPages; index += 1) {
      const page = await fetchPage({ afterSeq, limit: SYNC_PAGE_SIZE });
      // 序号没有空号：要的是从已有的第一条起，回来的却更靠后（或者什么都没有），说明前面那段已经看不到了。
      if (index === 0 && firstSeqOf(page.items) !== afterSeq + 1) {
        visibleFrom = page.items.length ? firstSeqOf(page.items) : lastSeqOf(known.items) + 1;
      }
      collected.push(...page.items);
      if (!page.hasMore || page.items.length === 0) {
        return visibleFrom === undefined
          ? { items: collected, hasOlder: known.hasOlder }
          : { items: collected, hasOlder: false, visibleFrom };
      }
      afterSeq = lastSeqOf(page.items);
    }
  }
  const page = await fetchPage({ limit: MESSAGE_PAGE_SIZE });
  return { items: page.items, hasOlder: page.hasMore, ...(visibleFrom === undefined ? {} : { visibleFrom }) };
}

// ---- 跳到以前的消息（点置顶）。
// 目标离最新的可能隔着几千条，不能把中间的全取回来接到上面那份列表上，所以另开一段「窗口」单独显示：
// 窗口也是连续的一段，但不一定连到最新，往后还有没有靠 hasNewer。上面那份「连到最新」的列表原样不动，
// 发消息、补缺、已读照旧，点「回到最新」就换回去。

export interface RoomWindow extends RoomMessages {
  /** 后面还有没加载的（更新的消息）。 */
  hasNewer: boolean;
}

const hasSeq = (items: readonly ChatMessage[], seq: number) =>
  items.length > 0 && seq >= firstSeqOf(items) && seq <= lastSeqOf(items);

/**
 * 已经加载过的一段里有目标：截到目标为止当窗口，不用再取。
 * 倒序列表的第一行在最下面，所以窗口一打开，目标就在最下面那一行，不用再算滚到哪里。
 */
export function openWindowFromLoaded(loaded: RoomMessages | null | undefined, seq: number): RoomWindow | null {
  if (!loaded || !hasSeq(loaded.items, seq)) return null;
  return { items: loaded.items.filter((message) => message.seq <= seq), hasOlder: loaded.hasOlder, hasNewer: true };
}

/**
 * 用「目标及更早的一页」开窗口（beforeSeq 传目标序号 + 1）。
 * 最后一条不是目标：消息已经不在了，或者是临时进群之前的、看不到，返回 null。
 */
export function openWindowFromPage(page: MessagePage, seq: number): RoomWindow | null {
  if (lastSeqOf(page.items) !== seq) return null;
  return { items: page.items, hasOlder: page.hasMore, hasNewer: true };
}

/** 窗口往后接一页（afterSeq 取回来的）。 */
export function appendNewer(current: RoomWindow, page: MessagePage): RoomWindow {
  return { ...current, items: mergeItems(current.items, page.items), hasNewer: page.hasMore };
}

/**
 * 窗口往后要接的那一页，如果「连到最新」的那份里正好有，就直接拿，不走网络。
 * 接不上（中间还隔着没加载的）返回 null，由调用方去取。
 */
export function takeNewerFromLive(live: RoomMessages | null | undefined, afterSeq: number, limit: number): MessagePage | null {
  if (!live || !live.items.length || firstSeqOf(live.items) > afterSeq + 1) return null;
  const newer = live.items.filter((message) => message.seq > afterSeq);
  return { items: newer.slice(0, limit), hasMore: newer.length > limit };
}

/** 这一段里还留着第几条的原文：它自己，或者引用了它的。 */
export const hasContentOf = (room: RoomMessages, seq: number) =>
  room.items.some((message) => (message.seq === seq && !message.recalledAt) || (message.replyTo?.seq === seq && !message.replyTo.recalled));

/** 原消息清空内容；引用过它的消息也不再显示原文。 */
export function applyRecall<T extends RoomMessages>(room: T, event: RecalledMessage): T {
  return {
    ...room,
    items: room.items.map((message) => {
      if (message.seq === event.seq) {
        return { ...message, body: null, payload: null, mentions: [], recalledAt: event.recalledAt, recalledBy: event.recalledBy };
      }
      return message.replyTo?.seq === event.seq
        ? { ...message, replyTo: { ...message.replyTo, text: null, recalled: true } }
        : message;
    }),
  };
}

/** 别人读到了新位置。只有自己发的消息带已读人数，别人的不用管。 */
export function applyOthersRead<T extends RoomMessages>(room: T, event: ReadEvent): T {
  const reader = event.userGuid.toLowerCase();
  // 外壳叠了两层时会有两条实时连接，同一个事件处理两遍：算过的那一段跳过。
  const fromSeq = Math.max(event.fromSeq, room.countedReads?.[reader] ?? 0);
  if (event.toSeq <= fromSeq) return room;
  return {
    ...room,
    countedReads: { ...room.countedReads, [reader]: event.toSeq },
    items: room.items.map((message) =>
      message.readCount !== null && message.seq > fromSeq && message.seq <= event.toSeq
        ? { ...message, readCount: message.readCount + 1 }
        : message,
    ),
  };
}

/** 已经发成功的不再当「发送中」显示：实时事件可能比发送接口的返回先到。 */
export function visiblePending(pending: readonly PendingMessage[], items: readonly ChatMessage[]): PendingMessage[] {
  if (pending.length === 0) return [];
  const sent = new Set(items.map((message) => message.clientMessageId).filter(Boolean));
  return pending.filter((message) => !sent.has(message.clientMessageId));
}

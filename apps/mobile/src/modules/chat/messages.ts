// 一个群的消息列表：合并、补缺、撤回、已读。纯计算，不碰网络和界面。
//
// 服务端保证群内序号没有空号，所以列表始终是连续的一段。收到的序号对不上「最后一条 + 1」，就说明中间丢了，
// 由调用方重新同步，不把断开的消息硬接上去。
import type { ChatMessage, MessagePage, MessageRecalledEvent, PendingMessage, ReadEvent } from "./types";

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

const firstSeq = (items: readonly ChatMessage[]) => items[0]?.seq ?? 0;
export const lastSeqOf = (items: readonly ChatMessage[]) => items[items.length - 1]?.seq ?? 0;

/** 同一条消息的新旧两份：以新的为准，但撤回不会变回没撤回，已读人数不会变少（事件和接口返回可能先后颠倒）。 */
function mergeOne(current: ChatMessage, incoming: ChatMessage): ChatMessage {
  if (current.recalledAt && !incoming.recalledAt) return current;
  const readCount =
    current.readCount === null || incoming.readCount === null
      ? incoming.readCount ?? current.readCount
      : Math.max(current.readCount, incoming.readCount);
  return { ...incoming, readCount };
}

function mergeItems(current: readonly ChatMessage[], incoming: readonly ChatMessage[]): ChatMessage[] {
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
  if (message.seq < firstSeq(room.items)) return room;
  return { ...room, items: mergeItems(room.items, [message]) };
}

export function prependOlder(room: RoomMessages, page: MessagePage): RoomMessages {
  return { ...room, items: mergeItems(page.items, room.items), hasOlder: page.hasMore };
}

/** 请求期间列表可能又变了（来了新消息、往前翻了一页），把两边合起来；接不上时以刚取到的为准。 */
export function combineRooms(latest: RoomMessages | undefined, fetched: RoomMessages): RoomMessages {
  if (!latest?.items.length) return fetched;
  if (!fetched.items.length) return latest;
  const touching =
    firstSeq(fetched.items) <= lastSeqOf(latest.items) + 1 && firstSeq(latest.items) <= lastSeqOf(fetched.items) + 1;
  if (!touching) return { ...fetched, countedReads: latest.countedReads };
  return {
    ...latest,
    items: mergeItems(latest.items, fetched.items),
    hasOlder: firstSeq(latest.items) < firstSeq(fetched.items) ? latest.hasOlder : fetched.hasOlder,
  };
}

/**
 * 第一次进群取最新一页。已经有消息时，从已显示的第一条重新取到最新：
 * 既补上断线期间缺的，也把断线期间的撤回带回来（撤回不会出现在「最后一条之后」里）。
 */
export async function syncRoomMessages(fetchPage: FetchMessagePage, current: RoomMessages | undefined): Promise<RoomMessages> {
  if (current?.items.length) {
    const collected: ChatMessage[] = [];
    let afterSeq = firstSeq(current.items) - 1;
    for (let index = 0; index < MAX_SYNC_PAGES; index += 1) {
      const page = await fetchPage({ afterSeq, limit: SYNC_PAGE_SIZE });
      collected.push(...page.items);
      if (!page.hasMore || page.items.length === 0) return { items: collected, hasOlder: current.hasOlder };
      afterSeq = lastSeqOf(page.items);
    }
  }
  const page = await fetchPage({ limit: MESSAGE_PAGE_SIZE });
  return { items: page.items, hasOlder: page.hasMore };
}

/** 原消息清空内容；引用过它的消息也不再显示原文。 */
export function applyRecall(room: RoomMessages, event: Omit<MessageRecalledEvent, "conversationId">): RoomMessages {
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
export function applyOthersRead(room: RoomMessages, event: ReadEvent): RoomMessages {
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

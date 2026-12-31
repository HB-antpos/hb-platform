// 群聊列表的计算：新消息、已读、撤回怎么改列表，排序，未读汇总。纯计算，不碰网络和界面。
import { isSameUser } from "./messages";
import type { ChatMessage, ConversationSummary, MessageRecalledEvent } from "./types";

export type ConversationFilter = "all" | "unread" | "mentioned" | "direct";

export const unreadCountOf = (conversation: ConversationSummary) => (conversation.isMember ? conversation.unreadCount : 0);

/** 读到 lastReadSeq 以后最多还剩几条未读。没读完时分不清剩下的有几张打卡卡片，先按多的算，下次取列表时以服务端为准。 */
const unreadAfter = (conversation: ConversationSummary, lastReadSeq: number) =>
  Math.max(0, Math.min(conversation.unreadCount, conversation.lastSeq - lastReadSeq));

const byActivity = (left: ConversationSummary, right: ConversationSummary) =>
  Number(right.pinned) - Number(left.pinned) || Date.parse(right.lastActivityAt) - Date.parse(left.lastActivityAt) || 0;

/** 置顶的在前，其余按最后活动时间。 */
export const sortConversations = (conversations: readonly ConversationSummary[]) => [...conversations].sort(byActivity);

export function filterConversations(conversations: readonly ConversationSummary[], filter: ConversationFilter): ConversationSummary[] {
  if (filter === "unread") return conversations.filter((conversation) => unreadCountOf(conversation) > 0);
  if (filter === "mentioned") return conversations.filter((conversation) => conversation.firstUnreadMentionSeq !== null);
  if (filter === "direct") return conversations.filter((conversation) => conversation.kind === "direct");
  return [...conversations];
}

/** 底部页签的数字：不算开了免打扰的群，和服务端的未读汇总同一口径。 */
export const totalUnread = (conversations: readonly ConversationSummary[]) =>
  conversations.reduce((total, conversation) => total + (conversation.notifyMuted ? 0 : unreadCountOf(conversation)), 0);

/** 有人 @我 还没读的群数，开了免打扰的也算。 */
export const mentionedCount = (conversations: readonly ConversationSummary[]) =>
  conversations.filter((conversation) => conversation.firstUnreadMentionSeq !== null).length;

function update(
  conversations: readonly ConversationSummary[],
  conversationId: string,
  change: (conversation: ConversationSummary) => ConversationSummary,
): ConversationSummary[] {
  return conversations.map((conversation) => (conversation.id === conversationId ? change(conversation) : conversation));
}

/** 读到了某一条。位置只往前走；@我 的那条读过了就去掉提示。 */
export function applyMyRead(conversations: readonly ConversationSummary[], conversationId: string, seq: number): ConversationSummary[] {
  return update(conversations, conversationId, (conversation) => {
    const lastReadSeq = Math.max(conversation.lastReadSeq, Math.min(seq, conversation.lastSeq));
    return {
      ...conversation,
      lastReadSeq,
      unreadCount: unreadAfter(conversation, lastReadSeq),
      firstUnreadMentionSeq:
        conversation.firstUnreadMentionSeq !== null && conversation.firstUnreadMentionSeq <= seq
          ? null
          : conversation.firstUnreadMentionSeq,
    };
  });
}

/** 来了一条新消息。列表里没有这个群时返回 null，由调用方重新取列表。 */
export function applyNewMessage(
  conversations: readonly ConversationSummary[],
  message: ChatMessage,
  myGuid: string,
): ConversationSummary[] | null {
  const conversation = conversations.find((item) => item.id === message.conversationId);
  if (!conversation) return null;
  if (message.seq <= conversation.lastSeq) {
    // 改了排班，打卡卡片会用原来的序号再来一次：正好是最后一条的，列表上那行字也要跟着换。
    return message.kind === "punch" && conversation.lastMessage?.seq === message.seq
      ? update(conversations, conversation.id, (current) => ({ ...current, lastMessage: message }))
      : [...conversations];
  }

  // 断线漏了几条时，漏的先都算未读，重连后取到的列表以服务端为准。
  const arrived = message.seq - conversation.lastSeq;
  // 发消息的人前面的都算已读；改群名这类系统消息，只有操作的人本来就没有未读时才算他读过。和服务端同一规则。
  const actor = (message.payload?.actor as { userGuid?: string } | undefined)?.userGuid;
  const readByMe =
    isSameUser(message.sender?.userGuid, myGuid)
    || (message.kind === "system" && isSameUser(actor, myGuid) && conversation.unreadCount === 0 && arrived === 1);
  const mentionsMe = message.mentions.some((person) => isSameUser(person.userGuid, myGuid));
  return update(conversations, conversation.id, (current) => ({
    ...current,
    lastSeq: message.seq,
    lastReadSeq: readByMe ? message.seq : current.lastReadSeq,
    unreadCount: readByMe ? 0 : current.unreadCount + arrived - (message.kind === "punch" ? 1 : 0),
    firstUnreadMentionSeq: readByMe ? null : current.firstUnreadMentionSeq ?? (mentionsMe ? message.seq : null),
    lastActivityAt: message.createdAt,
    lastMessage: message,
  }));
}

/** 撤回的正好是最后一条时，列表上的那行字也要换掉。 */
export function applyRecallToList(
  conversations: readonly ConversationSummary[],
  event: MessageRecalledEvent,
): ConversationSummary[] {
  return update(conversations, event.conversationId, (conversation) =>
    conversation.lastMessage?.seq === event.seq
      ? {
          ...conversation,
          lastMessage: {
            ...conversation.lastMessage,
            body: null,
            payload: null,
            recalledAt: event.recalledAt,
            recalledBy: event.recalledBy,
          },
        }
      : conversation,
  );
}

/** 取列表期间又来了新消息或标了已读：刚取到的那份可能更旧，不能把更新的盖掉。有哪些群以刚取到的为准。 */
export function mergeConversations(
  latest: readonly ConversationSummary[] | undefined,
  fetched: readonly ConversationSummary[],
): ConversationSummary[] {
  if (!latest?.length) return [...fetched];
  const byId = new Map(latest.map((conversation) => [conversation.id, conversation]));
  return fetched.map((conversation) => {
    const current = byId.get(conversation.id);
    if (!current) return conversation;
    const newer = current.lastSeq > conversation.lastSeq ? current : conversation;
    const lastReadSeq = Math.max(current.lastReadSeq, conversation.lastReadSeq);
    const mention = newer.firstUnreadMentionSeq;
    return {
      ...conversation,
      lastSeq: newer.lastSeq,
      lastMessage: newer.lastMessage,
      lastActivityAt: newer.lastActivityAt,
      lastReadSeq,
      unreadCount: unreadAfter(newer, lastReadSeq),
      firstUnreadMentionSeq: mention !== null && mention <= lastReadSeq ? null : mention,
    };
  });
}

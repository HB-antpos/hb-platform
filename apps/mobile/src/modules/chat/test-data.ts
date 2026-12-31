// 测试用的消息和群，只给本目录的 *.test.ts 用。
import type {
  ChatMessage,
  ChatPerson,
  ConversationDetail,
  ConversationMember,
  ConversationSummary,
  DirectPeer,
  PendingMessage,
  PinnedMessage,
} from "./types";

export const ME: ChatPerson = { userGuid: "AAAA-1", displayName: "Amy" };
export const BEN: ChatPerson = { userGuid: "bbbb-2", displayName: "Ben" };
export const ROOM_ID = "11111111-1111-1111-1111-111111111111";

export const messageOf = (seq: number, change: Partial<ChatMessage> = {}): ChatMessage => ({
  id: `m${seq}`,
  conversationId: ROOM_ID,
  seq,
  kind: "text",
  sender: BEN,
  clientMessageId: null,
  body: `第 ${seq} 条`,
  payload: null,
  replyTo: null,
  mentions: [],
  createdAt: new Date(Date.UTC(2026, 11, 14, 1, 0, seq)).toISOString(),
  recalledAt: null,
  recalledBy: null,
  readCount: null,
  ...change,
});

export const conversationOf = (change: Partial<ConversationSummary> = {}): ConversationSummary => ({
  id: ROOM_ID,
  kind: "group",
  storeCode: null,
  storeName: null,
  name: "周末排班",
  mutedAll: false,
  isMember: true,
  lastSeq: 5,
  lastReadSeq: 5,
  // 默认没有打卡卡片，未读就是两个序号的差。
  unreadCount: (change.lastSeq ?? 5) - (change.lastReadSeq ?? 5),
  firstUnreadMentionSeq: null,
  notifyMuted: false,
  pinned: false,
  memberCount: 3,
  lastActivityAt: "2026-12-14T01:00:05Z",
  lastMessage: null,
  peer: null,
  icon: null,
  ...change,
});

export const pendingOf = (clientMessageId: string, change: Partial<PendingMessage> = {}): PendingMessage => ({
  clientMessageId,
  body: "在路上",
  attachment: null,
  attachmentId: null,
  replyTo: null,
  mentions: [],
  createdAt: "2026-12-14T01:00:30Z",
  status: "sending",
  errorCode: null,
  ...change,
});

export const memberOf = (person: ChatPerson, change: Partial<ConversationMember> = {}): ConversationMember => ({
  ...person,
  isManager: false,
  notInStore: false,
  canRemove: false,
  canMute: false,
  mute: null,
  ...change,
});

/** 置顶的一条消息，默认是 Amy 置顶的。 */
export const pinOf = (seq: number, change: Partial<ChatMessage> = {}): PinnedMessage => ({
  message: messageOf(seq, change),
  pinnedBy: ME,
  pinnedAt: "2026-12-14T01:05:00Z",
});

/** 群信息，默认是普通成员看到的：能发言，不能管群，没有置顶和禁言。 */
export const detailOf = (change: Partial<ConversationDetail> = {}): ConversationDetail => ({
  conversation: conversationOf(),
  notice: null,
  members: [memberOf(ME), memberOf(BEN)],
  permissions: { canSend: true, canManage: false, canAddMembers: false, canLeave: true, canDissolve: false, canPin: false, canSetIcon: false },
  myMute: null,
  pins: [],
  pinLimit: 5,
  direct: null,
  ...change,
});

/** 私聊的对方，默认是 Kotara 的普通店员 Ben。 */
export const peerOf = (change: Partial<DirectPeer> = {}): DirectPeer => ({
  ...BEN,
  isAdmin: false,
  isManager: false,
  stores: [{ storeCode: "1028", storeName: "Kotara" }],
  ...change,
});

/** 和 Ben 的私聊。 */
export const directOf = (change: Partial<ConversationSummary> = {}): ConversationSummary =>
  conversationOf({ kind: "direct", name: BEN.displayName, memberCount: 2, peer: peerOf(), ...change });

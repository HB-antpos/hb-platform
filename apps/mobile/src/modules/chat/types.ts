// 群聊服务返回的数据，字段与 services/backend/BlazorApp.Chat 的 ConversationDtos.cs、MessageDtos.cs 一一对应。

/** store 门店群、group 普通群、announcement 公司公告。 */
export type ConversationKind = "store" | "group" | "announcement";

/** unsupported：以后新加的消息类型，这个版本的 App 还不认识，提示去更新。 */
export type MessageKind = "text" | "image" | "voice" | "product" | "order" | "system" | "unsupported";

export interface ChatPerson {
  userGuid: string;
  displayName: string;
}

export interface ChatReply {
  seq: number;
  kind: MessageKind;
  sender: ChatPerson | null;
  /** 文字的前 100 个字，或商品名称；撤回后为空。 */
  text: string | null;
  recalled: boolean;
}

export interface ChatMessage {
  id: string;
  conversationId: string;
  /** 群内序号，从 1 开始，中间没有空号。 */
  seq: number;
  kind: MessageKind;
  sender: ChatPerson | null;
  clientMessageId: string | null;
  body: string | null;
  payload: Record<string, unknown> | null;
  replyTo: ChatReply | null;
  mentions: ChatPerson[];
  createdAt: string;
  recalledAt: string | null;
  recalledBy: ChatPerson | null;
  /** 多少人已读，只有自己发的消息才有。 */
  readCount: number | null;
}

/** 按序号从小到大。 */
export interface MessagePage {
  items: ChatMessage[];
  hasMore: boolean;
}

export interface ConversationSummary {
  id: string;
  kind: ConversationKind;
  storeCode: string | null;
  storeName: string | null;
  name: string;
  mutedAll: boolean;
  /** 总部看自己不在的群时为 false。 */
  isMember: boolean;
  lastSeq: number;
  lastReadSeq: number;
  /** 第一条还没读的 @我；没有时为空。 */
  firstUnreadMentionSeq: number | null;
  notifyMuted: boolean;
  pinned: boolean;
  memberCount: number;
  /** 普通群拼头像用的前 4 个成员。 */
  avatarNames: string[];
  lastActivityAt: string;
  lastMessage: ChatMessage | null;
}

export interface ConversationMember extends ChatPerson {
  /** 能管这个群的人，显示「店长」标记用。 */
  isManager: boolean;
}

export interface ConversationPermissions {
  canSend: boolean;
  canManage: boolean;
}

export interface ConversationDetail {
  conversation: ConversationSummary;
  notice: string | null;
  /** 公司公告群只给总部看成员，其他人拿到的是空列表。 */
  members: ConversationMember[];
  permissions: ConversationPermissions;
}

export interface MarkReadResult {
  lastReadSeq: number;
}

export interface SendTextRequest {
  /** 重试时不变，服务端靠它认出是同一条。 */
  clientMessageId: string;
  body: string;
  replyToSeq: number | null;
  mentions: string[];
}

/** 还没发成功的消息，只在内存里。 */
export interface PendingMessage {
  clientMessageId: string;
  body: string;
  replyTo: ChatReply | null;
  mentions: ChatPerson[];
  createdAt: string;
  status: "sending" | "failed";
  /** 发送失败的原因（错误码），用来显示提示。 */
  errorCode: string | null;
}

export interface MessageRecalledEvent {
  conversationId: string;
  seq: number;
  recalledBy: ChatPerson | null;
  recalledAt: string;
}

/** 某人读到了新位置：自己发的、序号在 (fromSeq, toSeq] 之间的消息，已读人数各加一。 */
export interface ReadEvent {
  conversationId: string;
  userGuid: string;
  fromSeq: number;
  toSeq: number;
}

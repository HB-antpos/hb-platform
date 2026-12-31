// 群聊服务返回的数据，字段与 services/backend/BlazorApp.Chat 的 ConversationDtos.cs、MessageDtos.cs 一一对应。

/** store 门店群、group 普通群、announcement 公司公告、direct 两个人的私聊。 */
export type ConversationKind = "store" | "group" | "announcement" | "direct";

/** unsupported：以后新加的消息类型，这个版本的 App 还不认识，提示去更新。 */
export type MessageKind = "text" | "image" | "voice" | "file" | "product" | "order" | "system" | "punch" | "unsupported";

export interface ChatPerson {
  userGuid: string;
  displayName: string;
}

export interface DirectStore {
  storeCode: string;
  storeName: string;
}

/** 私聊的对方。 */
export interface DirectPeer extends ChatPerson {
  /** 总部。 */
  isAdmin: boolean;
  /** 店长及以上。 */
  isManager: boolean;
  /** 主分店在前。 */
  stores: DirectStore[];
}

/** 私聊选人页上的一个人。 */
export interface DirectPerson extends DirectPeer {
  /** 没开通群聊的为 false：列出来，但选不了。 */
  canMessage: boolean;
}

/** 私聊现在为什么发不了：对方账号停用、对方没开通、我不接收对方的、对方不接收我的。 */
export type DirectBlock = "peerDisabled" | "peerNoAccess" | "refusedByMe" | "refusedByPeer";

export interface DirectInfo {
  /** 能发时为空。 */
  block: DirectBlock | null;
  /** 我接不接收对方的消息。 */
  receiving: boolean;
  /** 对方是店长或总部时为 false，信息页上没有「不接收」的开关。 */
  canRefuse: boolean;
}

export interface ChatReply {
  seq: number;
  kind: MessageKind;
  sender: ChatPerson | null;
  /** 文字的前 100 个字，或商品名称、文件名；撤回后为空。 */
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

/** 群图标。文字和图案二选一；颜色和图案存的是名称，见 group-icon.ts。 */
export interface GroupIcon {
  text: string | null;
  symbol: string | null;
  color: string | null;
}

export interface ConversationSummary {
  id: string;
  kind: ConversationKind;
  storeCode: string | null;
  storeName: string | null;
  /** 私聊时是对方的姓名。 */
  name: string;
  mutedAll: boolean;
  /** 总部看自己不在的群时为 false。 */
  isMember: boolean;
  lastSeq: number;
  lastReadSeq: number;
  /** 打卡卡片也占序号，但不算未读，所以不能用上面两个相减。 */
  unreadCount: number;
  /** 第一条还没读的 @我；没有时为空。 */
  firstUnreadMentionSeq: number | null;
  notifyMuted: boolean;
  pinned: boolean;
  memberCount: number;
  lastActivityAt: string;
  lastMessage: ChatMessage | null;
  /** 只有私聊有。 */
  peer: DirectPeer | null;
  /** 换过的群图标。没换过、或者旧版服务端不带时为空，显示默认的。 */
  icon: GroupIcon | null;
}

/** 禁言多久。forever = 直到有人解除。 */
export type MuteDuration = "10m" | "1h" | "24h" | "forever";

export interface MuteMemberRequest {
  duration: MuteDuration;
  /** 对讲也不让说；只对门店群有意义。 */
  intercom: boolean;
}

/** 我自己在这个群里被禁言的情况。 */
export interface MyMute {
  /** 几点解除；为空是直到有人解除。 */
  until: string | null;
  /** 对讲也不能说（别人说的照样听得到）。 */
  intercom: boolean;
}

/** 某个成员被禁言的情况。只有能管这个群的人拿得到。 */
export interface MemberMute extends MyMute {
  by: ChatPerson | null;
  at: string | null;
  /** 我能不能解除、改时长。总部禁的，店长不能动。 */
  canLift: boolean;
}

export interface ConversationMember extends ChatPerson {
  /** 能管这个群的人，显示「店长」标记用。 */
  isManager: boolean;
  /** 门店群里已经不属于这家店的人。 */
  notInStore: boolean;
  /** 我能不能把他移出去。 */
  canRemove: boolean;
  /** 我能不能禁言他。旧版服务端不带这一项，按不能算。 */
  canMute: boolean;
  /** 没被禁言、或者我无权看时为空。 */
  mute: MemberMute | null;
}

export interface ConversationPermissions {
  canSend: boolean;
  canManage: boolean;
  canAddMembers: boolean;
  canLeave: boolean;
  canDissolve: boolean;
  /** 能不能置顶、取消置顶消息。 */
  canPin: boolean;
  /** 能不能换群图标。 */
  canSetIcon: boolean;
}

/** 一条置顶的消息。 */
export interface PinnedMessage {
  message: ChatMessage;
  pinnedBy: ChatPerson | null;
  pinnedAt: string;
}

export interface ChatMe extends ChatPerson {
  /** 总部。只有总部能建群、改群名、解散群。 */
  isAdmin: boolean;
  /** 店长及以上。单指店长用 directory.ts 的 isStoreManager。 */
  canManageMembers: boolean;
  storeCodes: string[];
  /** 能不能用私聊：服务端的总开关开着，而且我的分店开放了。旧版服务端不带，按不能算。 */
  canDirect: boolean;
  /** 能不能打视频 / 语音通话。旧版服务端不带，按不能算。 */
  canCall: boolean;
  /** 一通电话最多几个人（连自己）。 */
  callMaxParticipants: number;
  /** 能不能用中英翻译。旧版服务端不带，按不能算。 */
  canTranslate: boolean;
  /** 能发多大的文件。0 表示不能发：旧版服务端不带，或者对象存储没配好。 */
  maxFileBytes: number;
}

/** 建群、拉人时能选的人。总部看得到全部，店长只看得到自己分店的。 */
export interface DirectoryUser extends ChatPerson {
  storeCodes: string[];
  isManager: boolean;
  inConversation: boolean;
}

export interface DirectoryStore {
  storeCode: string;
  storeName: string;
  /** 已经建了门店群，不能再建。 */
  hasStoreGroup: boolean;
}

export interface CreateConversationRequest {
  kind: "store" | "group";
  storeCode: string | null;
  name: string;
  memberGuids: string[];
}

/** 不传的项不改；群公告传空字符串表示清空，群图标三项都空表示恢复默认。 */
export interface UpdateConversationRequest {
  name?: string;
  notice?: string;
  mutedAll?: boolean;
  icon?: GroupIcon;
}

/** 我在这个群里的设置，不传的项不改。 */
export interface MyConversationSettings {
  notifyMuted?: boolean;
  pinned?: boolean;
}

export interface ConversationDetail {
  conversation: ConversationSummary;
  notice: string | null;
  /** 公司公告群只给总部看成员，其他人拿到的是空列表。 */
  members: ConversationMember[];
  permissions: ConversationPermissions;
  /** 我被禁言时才有。 */
  myMute: MyMute | null;
  /** 置顶的消息，新置顶的在前。 */
  pins: PinnedMessage[];
  /** 最多能置顶几条。 */
  pinLimit: number;
  /** 只有私聊有。 */
  direct: DirectInfo | null;
}

export interface MarkReadResult {
  lastReadSeq: number;
}

export interface SendMessageRequest {
  /** 重试时不变，服务端靠它认出是同一条。 */
  clientMessageId: string;
  kind: "text" | AttachmentKind;
  body: string | null;
  attachmentId: string | null;
  replyToSeq: number | null;
  mentions: string[];
}

export type AttachmentKind = "image" | "voice" | "file";

/** 手机上压缩好的照片、刚录好的语音，或选好的文件。 */
export interface AttachmentFile {
  kind: AttachmentKind;
  uri: string;
  /** 只有图片有。 */
  width: number | null;
  height: number | null;
  /** 只有语音有。 */
  durationMs: number | null;
  /** 这两项只有文件有。 */
  name?: string;
  sizeBytes?: number;
}

export interface PresignRequest extends Omit<AttachmentFile, "uri"> {
  conversationId: string;
  contentType: string;
  /** 必须和真正上传的大小一致，差一个字节都会被拒绝。 */
  sizeBytes: number;
}

export interface UploadTicket {
  attachmentId: string;
  uploadUrl: string;
  contentType: string;
}

/** 还没发成功的消息，只在内存里。 */
export interface PendingMessage {
  clientMessageId: string;
  /** 图片、语音和文件没有文字。 */
  body: string;
  attachment: AttachmentFile | null;
  /** 文件已经传上去了；重发时不用再传一遍。 */
  attachmentId: string | null;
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

export type RecalledMessage = Omit<MessageRecalledEvent, "conversationId">;

/** 离开期间，已经存在手机上的消息有哪些变化。 */
export interface MessageChanges {
  /** 下次从这一刻起问。 */
  cursor: string;
  /** 我现在所在的全部会话；不在里面的，手机上的记录要删掉。 */
  conversations: { conversationId: string; /** 只看得到这个序号之后的。 */ visibleAfterSeq: number; recalled: RecalledMessage[] }[];
}

/** 某人读到了新位置：自己发的、序号在 (fromSeq, toSeq] 之间的消息，已读人数各加一。 */
export interface ReadEvent {
  conversationId: string;
  userGuid: string;
  fromSeq: number;
  toSeq: number;
}

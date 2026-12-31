// 把接口和实时事件的原始数据变成 types.ts 里的类型。关键字段（编号、序号）不对的整条丢掉，其余缺省补安全值。
import type {
  ChatMe,
  ChatMessage,
  ChatPerson,
  ChatReply,
  ConversationDetail,
  ConversationKind,
  ConversationMember,
  ConversationSummary,
  DirectBlock,
  DirectInfo,
  DirectoryStore,
  DirectoryUser,
  DirectPeer,
  DirectPerson,
  MarkReadResult,
  MemberMute,
  MessageChanges,
  MessageKind,
  MessagePage,
  MessageRecalledEvent,
  MyMute,
  PinnedMessage,
  ReadEvent,
  UploadTicket,
  GroupIcon,
} from "./types";

type Raw = Record<string, unknown>;

const CONVERSATION_KINDS: ReadonlySet<string> = new Set(["store", "group", "announcement", "direct"]);
const DIRECT_BLOCKS: ReadonlySet<string> = new Set(["peerDisabled", "peerNoAccess", "refusedByMe", "refusedByPeer"]);
const MESSAGE_KINDS: ReadonlySet<string> = new Set(["text", "image", "voice", "file", "product", "order", "system", "punch"]);

const asRaw = (value: unknown): Raw | null =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Raw) : null;
const asText = (value: unknown): string | null => (typeof value === "string" && value ? value : null);
const asCount = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);

function mapList<T>(value: unknown, map: (item: unknown) => T | null): T[] {
  return Array.isArray(value) ? value.map(map).filter((item): item is T => item !== null) : [];
}

function normalizePerson(value: unknown): ChatPerson | null {
  const raw = asRaw(value);
  const userGuid = asText(raw?.userGuid);
  return userGuid ? { userGuid, displayName: asText(raw?.displayName) ?? "" } : null;
}

function normalizeDirectPeer(value: unknown): DirectPeer | null {
  const person = normalizePerson(value);
  const raw = asRaw(value);
  if (!person || !raw) return null;
  return {
    ...person,
    isAdmin: raw.isAdmin === true,
    isManager: raw.isManager === true,
    stores: mapList(raw.stores, (item) => {
      const store = asRaw(item);
      const storeCode = asText(store?.storeCode);
      return storeCode ? { storeCode, storeName: asText(store?.storeName) ?? storeCode } : null;
    }),
  };
}

export function normalizeDirectPeople(value: unknown): DirectPerson[] {
  return mapList(value, (item) => {
    const peer = normalizeDirectPeer(item);
    return peer ? { ...peer, canMessage: asRaw(item)?.canMessage === true } : null;
  });
}

function normalizeDirectInfo(value: unknown): DirectInfo | null {
  const raw = asRaw(value);
  if (!raw) return null;
  return {
    block: typeof raw.block === "string" && DIRECT_BLOCKS.has(raw.block) ? (raw.block as DirectBlock) : null,
    receiving: raw.receiving !== false,
    canRefuse: raw.canRefuse === true,
  };
}

const normalizeKind = (value: unknown): MessageKind =>
  typeof value === "string" && MESSAGE_KINDS.has(value) ? (value as MessageKind) : "unsupported";

function normalizeReply(value: unknown): ChatReply | null {
  const raw = asRaw(value);
  const seq = asCount(raw?.seq);
  if (!raw || seq === null) return null;
  return {
    seq,
    kind: normalizeKind(raw.kind),
    sender: normalizePerson(raw.sender),
    text: asText(raw.text),
    recalled: raw.recalled === true,
  };
}

export function normalizeMessage(value: unknown): ChatMessage | null {
  const raw = asRaw(value);
  const id = asText(raw?.id);
  const conversationId = asText(raw?.conversationId);
  const seq = asCount(raw?.seq);
  const createdAt = asText(raw?.createdAt);
  if (!raw || !id || !conversationId || seq === null || !createdAt) return null;
  return {
    id,
    conversationId,
    seq,
    kind: normalizeKind(raw.kind),
    sender: normalizePerson(raw.sender),
    clientMessageId: asText(raw.clientMessageId),
    body: asText(raw.body),
    payload: asRaw(raw.payload),
    replyTo: normalizeReply(raw.replyTo),
    mentions: mapList(raw.mentions, normalizePerson),
    createdAt,
    recalledAt: asText(raw.recalledAt),
    recalledBy: normalizePerson(raw.recalledBy),
    readCount: asCount(raw.readCount),
  };
}

export function normalizeMessagePage(value: unknown): MessagePage {
  const raw = asRaw(value);
  return {
    items: mapList(raw?.items, normalizeMessage).sort((left, right) => left.seq - right.seq),
    hasMore: raw?.hasMore === true,
  };
}

/** 颜色和图案认不认识由 group-icon.ts 管。 */
function normalizeIcon(value: unknown): GroupIcon | null {
  const raw = asRaw(value);
  const icon = { text: asText(raw?.text), symbol: asText(raw?.symbol), color: asText(raw?.color) };
  return icon.color && (icon.text || icon.symbol) ? icon : null;
}

export function normalizeConversation(value: unknown): ConversationSummary | null {
  const raw = asRaw(value);
  const id = asText(raw?.id);
  if (!raw || !id || typeof raw.kind !== "string" || !CONVERSATION_KINDS.has(raw.kind)) return null;
  return {
    id,
    kind: raw.kind as ConversationKind,
    storeCode: asText(raw.storeCode),
    storeName: asText(raw.storeName),
    name: asText(raw.name) ?? "",
    mutedAll: raw.mutedAll === true,
    isMember: raw.isMember !== false,
    lastSeq: asCount(raw.lastSeq) ?? 0,
    lastReadSeq: asCount(raw.lastReadSeq) ?? 0,
    unreadCount: asCount(raw.unreadCount) ?? 0,
    firstUnreadMentionSeq: asCount(raw.firstUnreadMentionSeq),
    notifyMuted: raw.notifyMuted === true,
    pinned: raw.pinned === true,
    memberCount: asCount(raw.memberCount) ?? 0,
    lastActivityAt: asText(raw.lastActivityAt) ?? "",
    lastMessage: normalizeMessage(raw.lastMessage),
    peer: normalizeDirectPeer(raw.peer),
    icon: normalizeIcon(raw.icon),
  };
}

export function normalizeConversationList(value: unknown): ConversationSummary[] {
  return mapList(value, normalizeConversation);
}

/** 服务端没说最多置顶几条时按这个数，和方案定的一致。 */
const DEFAULT_PIN_LIMIT = 5;

// ---- 按人禁言、置顶消息。
// App 的热更新可能比服务端先到手机：旧版服务端不带这些字段，一律当作「没有这个功能」，界面上不露出入口，也不报错。

function normalizeMyMute(value: unknown): MyMute | null {
  const raw = asRaw(value);
  return raw ? { until: asText(raw.until), intercom: raw.intercom === true } : null;
}

function normalizeMemberMute(value: unknown): MemberMute | null {
  const mute = normalizeMyMute(value);
  const raw = asRaw(value);
  return mute && raw ? { ...mute, by: normalizePerson(raw.by), at: asText(raw.at), canLift: raw.canLift === true } : null;
}

function normalizePin(value: unknown): PinnedMessage | null {
  const raw = asRaw(value);
  const message = normalizeMessage(raw?.message);
  // 撤回的消息服务端会同时取消置顶；万一还带着，也不显示。
  if (!raw || !message || message.recalledAt) return null;
  return { message, pinnedBy: normalizePerson(raw.pinnedBy), pinnedAt: asText(raw.pinnedAt) ?? "" };
}

function normalizeMember(value: unknown): ConversationMember | null {
  const person = normalizePerson(value);
  const raw = asRaw(value);
  return person && raw
    ? {
        ...person,
        isManager: raw.isManager === true,
        notInStore: raw.notInStore === true,
        canRemove: raw.canRemove === true,
        canMute: raw.canMute === true,
        mute: normalizeMemberMute(raw.mute),
      }
    : null;
}

export function normalizeConversationDetail(value: unknown): ConversationDetail {
  const raw = asRaw(value);
  const conversation = normalizeConversation(raw?.conversation);
  if (!conversation) throw new Error("CHAT_INVALID_RESPONSE");
  const permissions = asRaw(raw?.permissions);
  const pinLimit = asCount(raw?.pinLimit);
  return {
    conversation,
    notice: asText(raw?.notice),
    members: mapList(raw?.members, normalizeMember),
    permissions: {
      canSend: permissions?.canSend === true,
      canManage: permissions?.canManage === true,
      canAddMembers: permissions?.canAddMembers === true,
      canLeave: permissions?.canLeave === true,
      canDissolve: permissions?.canDissolve === true,
      canPin: permissions?.canPin === true,
      canSetIcon: permissions?.canSetIcon === true,
    },
    myMute: normalizeMyMute(raw?.myMute),
    pins: mapList(raw?.pins, normalizePin),
    pinLimit: pinLimit !== null && pinLimit > 0 ? Math.trunc(pinLimit) : DEFAULT_PIN_LIMIT,
    direct: normalizeDirectInfo(raw?.direct),
  };
}

export function normalizeMe(value: unknown): ChatMe {
  const person = normalizePerson(value);
  if (!person) throw new Error("CHAT_INVALID_RESPONSE");
  const raw = asRaw(value);
  return {
    ...person,
    isAdmin: raw?.isAdmin === true,
    canManageMembers: raw?.canManageMembers === true,
    storeCodes: mapList(raw?.storeCodes, asText),
    canDirect: raw?.canDirect === true,
    canCall: raw?.canCall === true,
    callMaxParticipants: asCount(raw?.callMaxParticipants) ?? 2,
    canTranslate: raw?.canTranslate === true,
    maxFileBytes: Math.max(0, asCount(raw?.maxFileBytes) ?? 0),
  };
}

export function normalizeDirectoryUsers(value: unknown): DirectoryUser[] {
  return mapList(value, (item) => {
    const person = normalizePerson(item);
    const raw = asRaw(item);
    return person && raw
      ? {
          ...person,
          storeCodes: mapList(raw.storeCodes, asText),
          isManager: raw.isManager === true,
          inConversation: raw.inConversation === true,
        }
      : null;
  });
}

export function normalizeDirectoryStores(value: unknown): DirectoryStore[] {
  return mapList(value, (item) => {
    const raw = asRaw(item);
    const storeCode = asText(raw?.storeCode);
    return raw && storeCode
      ? { storeCode, storeName: asText(raw.storeName) ?? storeCode, hasStoreGroup: raw.hasStoreGroup === true }
      : null;
  });
}

export function normalizeUploadTicket(value: unknown): UploadTicket {
  const raw = asRaw(value);
  const attachmentId = asText(raw?.attachmentId);
  const uploadUrl = asText(raw?.uploadUrl);
  const contentType = asText(raw?.contentType);
  if (!attachmentId || !uploadUrl || !contentType) throw new Error("CHAT_INVALID_RESPONSE");
  return { attachmentId, uploadUrl, contentType };
}

export function normalizeAttachmentUrl(value: unknown): string {
  const url = asText(asRaw(value)?.url);
  if (!url) throw new Error("CHAT_INVALID_RESPONSE");
  return url;
}

export function normalizeTranslation(value: unknown): string {
  const text = asText(asRaw(value)?.text);
  if (!text) throw new Error("CHAT_INVALID_RESPONSE");
  return text;
}

export function normalizeSentMessage(value: unknown): ChatMessage {
  const message = normalizeMessage(value);
  if (!message) throw new Error("CHAT_INVALID_RESPONSE");
  return message;
}

export function normalizeMarkReadResult(value: unknown): MarkReadResult {
  return { lastReadSeq: asCount(asRaw(value)?.lastReadSeq) ?? 0 };
}

export function normalizeConversationEvent(value: unknown): string | null {
  return asText(asRaw(value)?.conversationId);
}

export function normalizeRecalledEvent(value: unknown): MessageRecalledEvent | null {
  const raw = asRaw(value);
  const conversationId = asText(raw?.conversationId);
  const seq = asCount(raw?.seq);
  const recalledAt = asText(raw?.recalledAt);
  return conversationId && seq !== null && recalledAt
    ? { conversationId, seq, recalledAt, recalledBy: normalizePerson(raw?.recalledBy) }
    : null;
}

/** 没有起点就不能用：不知道下次从哪里问起。返回空由调用方当作取失败。 */
export function normalizeMessageChanges(value: unknown): MessageChanges | null {
  const raw = asRaw(value);
  const cursor = asText(raw?.cursor);
  if (!cursor || !Array.isArray(raw?.conversations)) return null;
  return {
    cursor,
    conversations: mapList(raw.conversations, (item) => {
      const conversation = asRaw(item);
      const conversationId = asText(conversation?.conversationId);
      if (!conversationId) return null;
      return {
        conversationId,
        visibleAfterSeq: asCount(conversation?.visibleAfterSeq) ?? 0,
        recalled: mapList(conversation?.recalled, (entry) => normalizeRecalledEvent({ ...asRaw(entry), conversationId })),
      };
    }),
  };
}

export function normalizeReadEvent(value: unknown): ReadEvent | null {
  const raw = asRaw(value);
  const conversationId = asText(raw?.conversationId);
  const userGuid = asText(raw?.userGuid);
  const fromSeq = asCount(raw?.fromSeq);
  const toSeq = asCount(raw?.toSeq);
  return conversationId && userGuid && fromSeq !== null && toSeq !== null
    ? { conversationId, userGuid, fromSeq, toSeq }
    : null;
}

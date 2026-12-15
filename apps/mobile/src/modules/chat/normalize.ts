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
  DirectoryStore,
  DirectoryUser,
  MarkReadResult,
  MessageKind,
  MessagePage,
  MessageRecalledEvent,
  ReadEvent,
  UploadTicket,
} from "./types";

type Raw = Record<string, unknown>;

const CONVERSATION_KINDS: ReadonlySet<string> = new Set(["store", "group", "announcement"]);
const MESSAGE_KINDS: ReadonlySet<string> = new Set(["text", "image", "voice", "product", "order", "system", "punch"]);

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
    avatarNames: mapList(raw.avatarNames, asText),
    lastActivityAt: asText(raw.lastActivityAt) ?? "",
    lastMessage: normalizeMessage(raw.lastMessage),
  };
}

export function normalizeConversationList(value: unknown): ConversationSummary[] {
  return mapList(value, normalizeConversation);
}

function normalizeMember(value: unknown): ConversationMember | null {
  const person = normalizePerson(value);
  const raw = asRaw(value);
  return person && raw
    ? { ...person, isManager: raw.isManager === true, notInStore: raw.notInStore === true, canRemove: raw.canRemove === true }
    : null;
}

export function normalizeConversationDetail(value: unknown): ConversationDetail {
  const raw = asRaw(value);
  const conversation = normalizeConversation(raw?.conversation);
  if (!conversation) throw new Error("CHAT_INVALID_RESPONSE");
  const permissions = asRaw(raw?.permissions);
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
    },
  };
}

export function normalizeMe(value: unknown): ChatMe {
  const person = normalizePerson(value);
  if (!person) throw new Error("CHAT_INVALID_RESPONSE");
  return { ...person, isAdmin: asRaw(value)?.isAdmin === true };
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

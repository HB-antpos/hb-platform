// 发消息：先显示「发送中」，成功后换成正式消息，失败留在原处等重发。图片、语音和文件先传上去，再发消息。
import type { ChatApi } from "./api";
import type { ChatCache } from "./cache";
import { ChatError, isRejected } from "./errors";
import type { AttachmentFile, ChatPerson, ChatReply, PendingMessage } from "./types";

export const MAX_BODY_LENGTH = 2000;

export interface TextDraft {
  body: string;
  replyTo: ChatReply | null;
  mentions: ChatPerson[];
}

interface SenderDeps {
  api: Pick<ChatApi, "send">;
  cache: Pick<ChatCache, "addMessage" | "setPending">;
  /** 把文件传上去，返回附件编号。 */
  upload: (conversationId: string, file: AttachmentFile) => Promise<string>;
  /** 消息已经发成功或被删掉，手机上的文件不用再留。 */
  releaseFile: (file: AttachmentFile, attachmentId: string | null) => void;
  createId: () => string;
  now: () => Date;
}

/** 每个群一条队伍：连着发几条时按顺序送达，不会因为网络快慢打乱。 */
const tails = new Map<string, Promise<void>>();

export function createChatSender({ api, cache, upload, releaseFile, createId, now }: SenderDeps) {
  const patch = (conversationId: string, message: PendingMessage, change: Partial<PendingMessage>) =>
    cache.setPending(conversationId, (current) =>
      current.map((item) => (item.clientMessageId === message.clientMessageId ? { ...item, ...change } : item)),
    );
  const remove = (conversationId: string, message: PendingMessage) =>
    cache.setPending(conversationId, (current) => current.filter((item) => item.clientMessageId !== message.clientMessageId));

  async function deliver(conversationId: string, message: PendingMessage) {
    const { attachment, clientMessageId } = message;
    try {
      let { attachmentId } = message;
      if (attachment && !attachmentId) {
        attachmentId = await upload(conversationId, attachment);
        // 马上记下来：后面发消息失败时，重发不用再传一遍。
        patch(conversationId, message, { attachmentId });
      }
      const sent = await api.send(conversationId, {
        clientMessageId,
        kind: attachment?.kind ?? "text",
        body: attachment ? null : message.body,
        attachmentId,
        replyToSeq: message.replyTo?.seq ?? null,
        mentions: message.mentions.map((person) => person.userGuid),
      });
      if (attachment) releaseFile(attachment, attachmentId);
      // 先放进消息列表再去掉「发送中」，中间不会闪一下。
      await cache.addMessage(sent);
      remove(conversationId, message);
    } catch (error) {
      patch(conversationId, message, {
        status: "failed",
        errorCode: error instanceof ChatError ? error.code : "CHAT_SERVER_ERROR",
        // 服务端不认这个文件（没传完整、放太久被清掉），重发时重新传；断网时留着，重发只补发消息。
        ...(isRejected(error) ? { attachmentId: null } : {}),
      });
    }
  }

  function enqueue(conversationId: string, message: PendingMessage): Promise<void> {
    const tail = (tails.get(conversationId) ?? Promise.resolve()).then(() => deliver(conversationId, message));
    tails.set(conversationId, tail);
    return tail;
  }

  function start(conversationId: string, draft: Pick<PendingMessage, "body" | "attachment" | "replyTo" | "mentions">) {
    const message: PendingMessage = {
      ...draft,
      attachmentId: null,
      clientMessageId: createId(),
      createdAt: now().toISOString(),
      status: "sending",
      errorCode: null,
    };
    cache.setPending(conversationId, (current) => [...current, message]);
    return enqueue(conversationId, message);
  }

  return {
    send: (conversationId: string, draft: TextDraft): Promise<void> => start(conversationId, { ...draft, attachment: null }),

    sendFile: (conversationId: string, attachment: AttachmentFile): Promise<void> =>
      start(conversationId, { body: "", attachment, replyTo: null, mentions: [] }),

    /** 编号不变：上一次其实已经送到时，服务端会认出来，不会发两遍。 */
    retry(conversationId: string, message: PendingMessage): Promise<void> {
      const sending: PendingMessage = { ...message, status: "sending", errorCode: null };
      patch(conversationId, message, sending);
      return enqueue(conversationId, sending);
    },

    discard(conversationId: string, message: PendingMessage) {
      if (message.attachment) releaseFile(message.attachment, null);
      remove(conversationId, message);
    },
  };
}

// 发文字消息：先显示「发送中」，成功后换成正式消息，失败留在原处等重发。
import type { ChatApi } from "./api";
import type { ChatCache } from "./cache";
import { ChatError } from "./errors";
import type { ChatPerson, ChatReply, PendingMessage } from "./types";

export const MAX_BODY_LENGTH = 2000;

export interface TextDraft {
  body: string;
  replyTo: ChatReply | null;
  mentions: ChatPerson[];
}

interface SenderDeps {
  api: Pick<ChatApi, "sendText">;
  cache: Pick<ChatCache, "addMessage" | "setPending">;
  createId: () => string;
  now: () => Date;
}

/** 每个群一条队伍：连着发几条时按顺序送达，不会因为网络快慢打乱。 */
const tails = new Map<string, Promise<void>>();

export function createChatSender({ api, cache, createId, now }: SenderDeps) {
  async function deliver(conversationId: string, message: PendingMessage) {
    try {
      const sent = await api.sendText(conversationId, {
        clientMessageId: message.clientMessageId,
        body: message.body,
        replyToSeq: message.replyTo?.seq ?? null,
        mentions: message.mentions.map((person) => person.userGuid),
      });
      // 先放进消息列表再去掉「发送中」，中间不会闪一下。
      await cache.addMessage(sent);
      cache.setPending(conversationId, (current) => current.filter((item) => item.clientMessageId !== message.clientMessageId));
    } catch (error) {
      const errorCode = error instanceof ChatError ? error.code : "CHAT_SERVER_ERROR";
      cache.setPending(conversationId, (current) =>
        current.map((item) =>
          item.clientMessageId === message.clientMessageId ? { ...item, status: "failed", errorCode } : item,
        ),
      );
    }
  }

  function enqueue(conversationId: string, message: PendingMessage): Promise<void> {
    const tail = (tails.get(conversationId) ?? Promise.resolve()).then(() => deliver(conversationId, message));
    tails.set(conversationId, tail);
    return tail;
  }

  return {
    send(conversationId: string, draft: TextDraft): Promise<void> {
      const message: PendingMessage = {
        ...draft,
        clientMessageId: createId(),
        createdAt: now().toISOString(),
        status: "sending",
        errorCode: null,
      };
      cache.setPending(conversationId, (current) => [...current, message]);
      return enqueue(conversationId, message);
    },

    /** 编号不变：上一次其实已经送到时，服务端会认出来，不会发两遍。 */
    retry(conversationId: string, message: PendingMessage): Promise<void> {
      const sending: PendingMessage = { ...message, status: "sending", errorCode: null };
      cache.setPending(conversationId, (current) =>
        current.map((item) => (item.clientMessageId === message.clientMessageId ? sending : item)),
      );
      return enqueue(conversationId, sending);
    },

    discard(conversationId: string, message: PendingMessage) {
      cache.setPending(conversationId, (current) => current.filter((item) => item.clientMessageId !== message.clientMessageId));
    },
  };
}
